"""Keep an export's source decoders open for the clips it is playing, and not much longer.

WHY close. Every video and sound reader is an ffmpeg process, and MoviePy keeps it until the clip is
closed, which for an export is the end of the render. Sixty one-second cuts of 1080p footage with
sound held 120 processes and 3 GB; the same edit at a few hundred cuts exhausted the machine.

A reader nothing has asked for in a while goes back to its unopened state. That is safe for any
timeline because an unopened reader is what the compiler built in the first place: if the clip is
read again, it opens as it did the first time. "A while" is counted in reads, not seconds: with
``n`` decoders open, a layer still playing is read at least once every ``n`` reads, however many
layers play together, so only a clip the playhead has left can go unread for longer. A picture whose
place on the timeline is known (``expect``) is closed as soon as the playhead passes its end.

WHY open early. A decoder decodes from the keyframe before the clip's in-point up to it before it
has a frame to give, about 0.4 s for a 4K source, and the export stood still for that at every cut.
Started while the clip before is still playing, that time is not waited for. It is only a head
start: a reader asked for any other frame than the one it was started for starts again
(``open_ahead``), so a wrong guess costs time and never a pixel.
"""

from __future__ import annotations

import math
from bisect import insort
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, NamedTuple, Protocol
from weakref import WeakKeyDictionary

import numpy as np

#: Unread for this many reads per open decoder, plus the floor below, is idle. Twice the ``n`` a
#: playing layer needs, so a clip read a little unevenly is not closed under the playhead.
_IDLE_READS_PER_OPEN = 2
_IDLE_READS_FLOOR = 32

#: How far ahead of the playhead a clip's decoder is started: over twice what a 4K one needs, in an
#: export that runs at about the speed the timeline plays.
_OPEN_AHEAD_SECONDS = 1.0
#: Decoders started and not yet playing: a cut and a layer over it. Each is a whole ffmpeg, so a
#: run of very short cuts must not start one for every cut of the next second.
_MAX_OPENED_AHEAD = 2


class _Reader(Protocol):
    def release(self) -> None:
        """Stop the decoder and forget what it read, as if the reader had never been read."""


class _Upcoming(NamedTuple):
    """A clip still to play: its span on the timeline, and its reader seen through its timing."""

    start: float
    end: float
    reader: Any
    source: Any

    def first_read(self, fps: float) -> tuple[float, float] | None:
        """``(timeline time, source time)`` of the first frame an export at ``fps`` reads."""
        frame = max(0, math.floor(self.start * fps) - 1)
        while frame / fps < self.start:
            frame += 1
        at = frame / fps
        if at >= self.end:
            return None
        asked: list[float] = []

        def note(t: float) -> np.ndarray:
            asked.append(t)
            return np.zeros((1, 1, 3), np.uint8)

        # The clip's own chain (trim, crop, speed) says which source instant it reads.
        self.reader.get_frame = note
        try:
            self.source.get_frame(at - self.start)
        finally:
            del self.reader.get_frame
        return (at, asked[0]) if asked else None


class IdleDecoders:
    """The open readers of one composition, by the read that last used each."""

    def __init__(self) -> None:
        self._last_read: WeakKeyDictionary[_Reader, int] = WeakKeyDictionary()
        self._reads = 0
        self._upcoming: list[_Upcoming] = []
        self._opened_ahead: list[tuple[float, _Reader]] = []
        self._open_until: list[tuple[float, _Reader]] = []

    def used(self, reader: _Reader) -> None:
        """``reader`` is about to be read. A newly opened one closes those gone idle."""
        self._reads += 1
        opening = reader not in self._last_read
        self._last_read[reader] = self._reads
        if not opening:
            return
        allowed = _IDLE_READS_FLOOR + _IDLE_READS_PER_OPEN * len(self._last_read)
        for other, last in list(self._last_read.items()):
            if self._reads - last > allowed:
                del self._last_read[other]
                other.release()

    def expect(self, reader: Any, source: Any, start: float, end: float) -> None:
        """``reader`` will play from ``start`` to ``end``, read through ``source``.

        :param source: The reader's clip with its timing on (trim, crop, speed) and nothing that
            looks at the pixels.
        """
        insort(self._upcoming, _Upcoming(start, end, reader, source), key=lambda clip: clip.start)

    def playhead(self, t: float, fps: float) -> None:
        """The export has composed ``t``: close what has played, open what plays soon."""
        for end, reader in self._open_until:
            if end <= t:
                self._last_read.pop(reader, None)
                reader.release()
        self._open_until = [(end, reader) for end, reader in self._open_until if end > t]
        waiting = []
        for at, reader in self._opened_ahead:
            if reader in self._last_read:
                continue
            if at <= t:
                reader.release()
            else:
                waiting.append((at, reader))
        self._opened_ahead = waiting
        while (
            self._upcoming
            and self._upcoming[0].start <= t + _OPEN_AHEAD_SECONDS
            and len(self._opened_ahead) < _MAX_OPENED_AHEAD
        ):
            clip = self._upcoming.pop(0)
            self._open_until.append((clip.end, clip.reader))
            first = clip.first_read(fps)
            if first is None or first[0] <= t:
                continue
            clip.reader.open_ahead(first[1])
            self._opened_ahead.append((first[0], clip.reader))


_CURRENT: ContextVar[IdleDecoders | None] = ContextVar("idle_decoders", default=None)


@contextmanager
def close_idle_decoders() -> Iterator[IdleDecoders]:
    """Readers built inside this block share one :class:`IdleDecoders`.

    For a render that plays the timeline through (the export). A preview composition is read at
    scattered instants, where keeping a decoder open is what makes the next look fast.
    """
    decoders = IdleDecoders()
    token = _CURRENT.set(decoders)
    try:
        yield decoders
    finally:
        _CURRENT.reset(token)


def current_idle_decoders() -> IdleDecoders | None:
    """The group a reader being built now belongs to, or ``None`` to stay open until closed."""
    return _CURRENT.get()


__all__ = ["IdleDecoders", "close_idle_decoders", "current_idle_decoders"]
