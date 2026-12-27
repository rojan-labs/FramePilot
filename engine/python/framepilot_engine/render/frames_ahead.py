"""Do an export's waiting side by side: decode, compose and encode at once, frame by frame in order.

WHY. A frame of an export is read from each source decoder, composed, and written to the encoder.
Every one of those is a wait on another process or on a C call, and one after another on one
thread they added up: at 4K a decoder's frame is 25 MB through a 64 KB pipe, and the encoder took
nothing while the next frame was being made.

Two places hold one finished frame each, so the next is made while the last is used:

* :class:`FramesAhead` stands in for a decoder's ``stdout`` and reads the next frame off the pipe
  while the current one is composed;
* :func:`composed_ahead` composes the next frame while the encoder takes the current one.

**Same bytes, by construction.** Only WHEN work happens moves. One thread reads a decoder's pipe,
in the pipe's order, and one thread composes, in the timeline's order, so every read, seek and
composite is the one that was made before, with the same arguments and in the same order.

**Nothing outlives the export.** Each thread belongs to the object that started it, and that
object's ``close`` ends and joins it. An error is raised at the read, or the frame, it belongs to.
"""

from __future__ import annotations

import contextvars
import queue
import subprocess
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import IO, Any

import numpy as np

from framepilot_engine.render.frame_grid import seconds_to_frame


class FramesAhead:
    """A decoder's ``stdout``, read one whole frame ahead on a thread of its own.

    It takes the place of ``proc.stdout`` (``read`` and ``close`` are all a frame reader uses), so
    the reader's own frame arithmetic is untouched.

    :param proc: The decoder. Closing this kills it: its thread may be waiting on it for a frame.
    :param frame_bytes: The size of a frame, the only size ``read`` is ever asked for.
    :param skipping: Frames to read and drop after the first: a decoder started before its clip
        plays reads on to the clip's in-point by itself.
    """

    def __init__(self, proc: subprocess.Popen[bytes], frame_bytes: int, skipping: int = 0) -> None:
        assert proc.stdout is not None
        self._proc = proc
        self._pipe: IO[bytes] = proc.stdout
        self._frame_bytes = frame_bytes
        self._skipping = skipping
        self._frames: queue.SimpleQueue[bytes | BaseException] = queue.SimpleQueue()
        self._room = threading.Semaphore(1)
        self._ended = False
        self.closed = False
        self._thread = threading.Thread(target=self._run, name="frames-ahead", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        try:
            first = True
            while True:
                self._room.acquire()
                if self.closed:
                    return
                frame = self._pipe.read(self._frame_bytes)
                self._frames.put(frame)
                if len(frame) < self._frame_bytes:
                    return
                if first:
                    first = False
                    for _ in range(self._skipping):
                        if self.closed:
                            return
                        self._pipe.read(self._frame_bytes)
        except BaseException as error:  # raised by the read it belongs to
            self._frames.put(error)

    def read(self, size: int) -> bytes:
        """The next frame; short, then empty, once the decoder has no more, as a pipe answers."""
        if size != self._frame_bytes:
            raise ValueError(f"read one frame of {self._frame_bytes} bytes at a time, not {size}")
        if self._ended:
            return b""
        frame = self._frames.get()
        self._ended = isinstance(frame, BaseException) or len(frame) < size
        if isinstance(frame, BaseException):
            raise frame
        self._room.release()
        return frame

    def close(self) -> None:
        if self.closed:
            return
        self.closed = self._ended = True
        self._proc.kill()
        self._room.release()
        self._thread.join()
        self._pipe.close()


class _LastFrame:
    """What the composing thread hands on after the last frame."""


def _lasting_whole_frames(composite: Any, fps: float) -> Any:
    """A copy of ``composite`` that MoviePy plays for the frame count nearest its length.

    MoviePy counts ``int(duration * fps)``. Thirty-six frames at 25 fps come out of the compiler as
    1.4399999999999993 s, which is 35, and the file ended a frame before the timeline did. Half a
    frame over the count leaves float error nothing to round down. Only the picture is counted this
    way: ``with_duration`` would lengthen the sound too.
    """
    counted = composite.copy()
    counted.duration = (seconds_to_frame(composite.duration, fps) + 0.5) / fps
    return counted


@contextmanager
def composed_ahead(composite: Any, fps: float, playhead: Callable[[float], None]) -> Iterator[Any]:
    """``composite``, to be played through once at ``fps``, composed one frame ahead of its reader.

    :param composite: The clip to play. Between the first frame asked for and the end of the block
        only the composing thread may read its picture.
    :param playhead: Told each instant the composing thread has reached, on that thread.
    :returns: A copy of ``composite``, lasting the frame count nearest its length, whose frames
        come from that thread, in the order and at the times MoviePy's ``iter_frames`` reads them.
    """
    counted = _lasting_whole_frames(composite, fps)
    frames: queue.SimpleQueue[tuple[float, np.ndarray] | BaseException | _LastFrame]
    frames = queue.SimpleQueue()
    room = threading.Semaphore(1)
    stopped = threading.Event()

    def compose() -> None:
        try:
            playhead(0.0)
            for t, frame in counted.iter_frames(fps=fps, with_times=True, dtype="uint8"):
                frames.put((t, frame))
                playhead(t)
                room.acquire()
                if stopped.is_set():
                    return
            frames.put(_LastFrame())
        except BaseException as error:  # raised by the frame it belongs to
            frames.put(error)

    context = contextvars.copy_context()
    thread = threading.Thread(
        target=context.run, args=(compose,), name="composed-ahead", daemon=True
    )

    def next_frame(t: float) -> np.ndarray:
        if thread.ident is None:
            thread.start()
        composed = frames.get()
        if isinstance(composed, BaseException):
            raise composed
        if isinstance(composed, _LastFrame) or composed[0] != t:
            raise RuntimeError(f"The export asked for the frame at {t:.4f}s out of order.")
        room.release()
        return composed[1]

    playing = counted.copy()
    playing.frame_function = next_frame
    try:
        yield playing
    finally:
        stopped.set()
        room.release()
        if thread.ident is not None:
            thread.join()


__all__ = ["FramesAhead", "composed_ahead"]
