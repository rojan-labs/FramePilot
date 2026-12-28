"""How the compiler opens a video source: one probe, one reader, no frame before one is asked for.

WHY one open. MoviePy's ``VideoFileClip`` probes the file (``ffmpeg -i``) and then starts a decoder
and reads frame 0 before it returns. The compiler used to open every source twice — once to learn
its size, again at the decode size the composite needs — and then stopped the second decoder to
restart it with capped threads (below). Every reader of every grab, scope and export therefore
paid two probes and two uncapped first-frame decodes it threw away, each an all-cores ffmpeg
burst: about 0.5 s a reader, measured on the captured travel reel (AL38). Here the probe is made
once (and remembered per file), the decode size is worked out from it, and the reader is built
from it without starting a decoder; the first ``get_frame`` starts one, capped from its first
frame.

WHY the export still reads frame 0 first. An eager MoviePy reader held frame 0 as ``last_read``:
its next seek either skipped forward to a frame within 100 of it or restarted ffmpeg at the new
time, and a read that came up short fell back to that frame. The export's reader (no thread cap)
reproduces that exactly — it starts at frame 0 whenever MoviePy would have skipped forward from
there — so the frames it produces are the ones the eager reader produced. (Which frame a time
means is not MoviePy's: see ``ProbedVideoReader.get_frame_number``.) A capped preview reader
starts at the first instant asked for, which is what the capped reader already did after it
stopped MoviePy's decoder.

WHY a decoder-thread cap for preview and evidence readers. A MoviePy reader is an ffmpeg process
that stays alive between frames, and the composition caches keep up to a dozen compositions'
readers alive at once. ffmpeg's default thread count (one frame thread per core) made each reader
of the run-3 media (1080p H.264, 26 Mb/s) peak at 431 MB decoding at full size and 217 MB at the
review's 960 px; some twenty of them made up most of the sidecar's footprint when the run's memory
watchdog killed it. Decoded frames do not depend on the thread count (H.264 decoding is exact):
five run-3 clips at eight instants each, seeks included, were identical at auto, four and two
threads, and the tests pin it on a B-frame source.

The value (``compiler.PREVIEW_DECODER_THREADS``) is four, not two. Measured over those reads:
four threads gave 259 / 118 MB per reader (full / 960 px) for 1.3x / 1.6x the get_frame time;
two gave 198 / 89 MB for 2.1x / 2.6x, which a model would pay on every look.

The export does not use the cap. It decodes every frame of every clip once and sequentially,
which is exactly what frame threads speed up, and it holds no cache of readers.
"""

from __future__ import annotations

import copy
import subprocess as sp
import threading
from pathlib import Path
from typing import Any

from moviepy.config import FFMPEG_BINARY
from moviepy.tools import cross_platform_popen_params, ffmpeg_escape_filename
from moviepy.video.io.ffmpeg_reader import FFMPEG_VideoReader, ffmpeg_parse_infos
from moviepy.video.io.VideoFileClip import VideoFileClip
from moviepy.video.VideoClip import VideoClip

# Imported for its effect: MoviePy's parser must survive iPhone HDR side data before any
# reader below is built (see the module).
import framepilot_engine.render.moviepy_compat  # noqa: F401
from framepilot_engine.render.audio_reader import LazyAudioFileClip
from framepilot_engine.render.frame_grid import source_frame_index
from framepilot_engine.render.frames_ahead import FramesAhead
from framepilot_engine.render.idle_decoders import current_idle_decoders
from framepilot_engine.render.lazy_frames import LazySize
from framepilot_engine.render.resources import release_reader_pipes

#: Frames MoviePy's reader reads through rather than restarting ffmpeg (``get_frame``'s window).
_SKIP_WINDOW_FRAMES = 100

#: Probes remembered per process. A probe is a few hundred bytes; a project has tens of sources.
_PROBE_CACHE_LIMIT = 512

#: NTSC rates are a whole rate slowed by this much: 59.94 is 60000/1001.
_NTSC_SLOWDOWN = 1000.0 / 1001.0

#: How much of a frame before the wanted one ffmpeg is told to start at. It drops every frame that
#: starts before its seek point, so the point has to clear any error in the rate and any
#: rounding in the file's clock. Under half a frame, or ffmpeg's constant-rate output would
#: count the wanted frame as the second one and send it twice.
_SEEK_LEAD_FRAMES = 0.25

_PROBES: dict[tuple[str, int, int], dict[str, Any]] = {}
_PROBES_LOCK = threading.Lock()


def probe_video(path: str | Path) -> dict[str, Any]:
    """MoviePy's own probe of ``path`` (``ffmpeg -i``), made once per file version.

    The reader's frame arithmetic (fps, duration, frame count) must be MoviePy's, parsed from
    ffmpeg's banner exactly as ``VideoFileClip`` parses it, so this is MoviePy's
    ``ffmpeg_parse_infos`` with ``VideoFileClip``'s arguments rather than the asset's ffprobe
    metadata, with the one rate it leaves rounded put right (:func:`exact_rate`). Cached by path,
    size and modification time, like :func:`~framepilot_engine.render.pts_reader.video_timing`.

    :returns: A private copy of the probe; the caller may keep it.
    :raises OSError: ffmpeg cannot read the file (MoviePy's own error).
    """
    resolved = Path(path)
    stat = resolved.stat()
    key = (str(resolved), stat.st_size, stat.st_mtime_ns)
    with _PROBES_LOCK:
        cached = _PROBES.get(key)
    if cached is None:
        cached = ffmpeg_parse_infos(
            str(resolved), check_duration=True, fps_source="fps", decode_file=False
        )
        if "video_fps" in cached:
            cached["video_fps"] = exact_rate(cached["video_fps"])
        with _PROBES_LOCK:
            if len(_PROBES) >= _PROBE_CACHE_LIMIT:
                _PROBES.pop(next(iter(_PROBES)))
            _PROBES[key] = cached
    return copy.deepcopy(cached)


def exact_rate(banner_fps: float) -> float:
    """The rate ffmpeg's banner means by ``banner_fps``, which it prints at two decimals.

    WHY: MoviePy undoes that rounding for 23.98 and 29.97 only. 59.94 stayed 59.94, a millionth
    slow, and ten seconds into a file that is already longer than the seek allowed for: every
    decoder started later than that began on the frame after the one asked for.
    """
    whole = round(banner_fps)
    ntsc = whole * _NTSC_SLOWDOWN
    is_ntsc = banner_fps != whole and round(ntsc, 2) == round(banner_fps, 2)
    return ntsc if is_ntsc else banner_fps


def stored_size(infos: dict[str, Any]) -> tuple[int, int]:
    """The frame size MoviePy's reader decodes at natively: the probe's, turned upright.

    ffmpeg autorotates a quarter-turned source, so MoviePy swaps width and height (``reader.size``
    with no target resolution).
    """
    width, height = infos.get("video_size", (1, 1))
    if abs(infos.get("video_rotation", 0)) in (90, 270):
        return int(height), int(width)
    return int(width), int(height)


class ProbedVideoReader(FFMPEG_VideoReader):  # type: ignore[misc]
    """MoviePy's reader, built from a probe already made, that starts ffmpeg at the first frame.

    ``decoder_threads`` puts ``-threads`` on the input (preview and evidence readers); ``None``
    leaves it out (the export). The rest is MoviePy's command, but for where it seeks.
    Kept in step with upstream by ``test_the_probed_reader_is_moviepys_reader`` and
    ``test_the_capped_command_is_moviepys_plus_threads``.
    """

    def __init__(
        self,
        filename: str,
        infos: dict[str, Any],
        *,
        target_resolution: tuple[int | None, int | None] | None = None,
        decoder_threads: int | None = None,
        pixel_format: str = "rgb24",
        resize_algo: str = "bicubic",
    ) -> None:
        # MoviePy 2.1's FFMPEG_VideoReader.__init__, attribute for attribute, without its probe
        # (``infos`` is it) and without its ``self.initialize()`` (the first frame is lazy).
        self.filename = filename
        self.proc: Any = None
        self.fps = infos.get("video_fps", 1.0)
        self.size = infos.get("video_size", (1, 1))
        self.rotation = abs(infos.get("video_rotation", 0))
        if self.rotation in [90, 270]:
            self.size = [self.size[1], self.size[0]]
        if target_resolution:
            if None in target_resolution:
                ratio = 1.0
                for idx, target in enumerate(target_resolution):
                    if target:
                        ratio = target / self.size[idx]
                self.size = (int(self.size[0] * ratio), int(self.size[1] * ratio))
            else:
                self.size = target_resolution
        self.resize_algo = resize_algo
        self.duration = infos.get("video_duration", 0.0)
        self.ffmpeg_duration = infos.get("duration", 0.0)
        self.n_frames = infos.get("video_n_frames", 0)
        self.bitrate = infos.get("video_bitrate", 0)
        self.infos = infos
        self.pixel_format = pixel_format
        self.depth = 4 if pixel_format[-1] == "a" else 3
        width, height = self.size
        self.bufsize = self.depth * width * height + 100
        self.decoder_threads = None if decoder_threads is None else max(1, int(decoder_threads))
        self.pos = 0
        self.started = False
        self._idle_decoders = current_idle_decoders()
        #: The frame number the running decoder was started for but not yet asked for.
        self._opened_for: int | None = None
        self._reads_since_start = 0

    def get_frame_number(self, t: float) -> int:
        """The frame shown at ``t``, by the rule every reader of a source shares.

        MoviePy forgives float noise only (a hundred-thousandth of a frame), so an in-point
        written at three decimals opened on the frame before the cut it was copied from.
        """
        frame = source_frame_index(t, self.fps)
        assert frame is not None  # both are known here
        # In the last millisecond of the file there is no next frame to read a time as.
        return frame if frame < self.n_frames else int(self.fps * t + 0.00001)

    def initialize(self, start_time: float = 0) -> None:
        """MoviePy 2.1's ``initialize``, with our seek and, when capped, ``-threads``."""
        self._start_decoder(start_time)
        self.last_read = self.read_frame()

    def _start_decoder(self, start_time: float) -> None:
        """MoviePy's ``initialize`` up to its first read: ffmpeg is started, not waited for."""
        self.close(delete_lastread=False)
        self.pos = self.get_frame_number(start_time)
        # MoviePy seeks ten microseconds before the frame, less than a file's own clock can round
        # by, and then shows the next frame (once: the reads after it are right again).
        start_time = (self.pos - _SEEK_LEAD_FRAMES) / self.fps if self.pos != 0 else 0.0
        if start_time != 0:
            offset = min(1, start_time)
            i_arg = [
                "-ss",
                f"{start_time - offset:.6f}",
                "-i",
                ffmpeg_escape_filename(self.filename),
                "-ss",
                f"{offset:.6f}",
            ]
        else:
            i_arg = ["-i", ffmpeg_escape_filename(self.filename)]
        if self.depth == 4:
            codec_name = self.infos.get("video_codec_name")
            if codec_name == "vp9":
                i_arg = ["-c:v", "libvpx-vp9", *i_arg]
            elif codec_name == "vp8":
                i_arg = ["-c:v", "libvpx", *i_arg]
        if self.decoder_threads is not None:
            i_arg = ["-threads", str(int(self.decoder_threads)), *i_arg]
        cmd = [
            FFMPEG_BINARY,
            *i_arg,
            "-loglevel",
            "error",
            "-f",
            "image2pipe",
            "-vf",
            f"scale={int(self.size[0])}:{int(self.size[1])}",
            "-sws_flags",
            self.resize_algo,
            "-pix_fmt",
            self.pixel_format,
            "-vcodec",
            "rawvideo",
            "-",
        ]
        popen_params = cross_platform_popen_params(
            {"bufsize": self.bufsize, "stdout": sp.PIPE, "stderr": sp.PIPE, "stdin": sp.DEVNULL}
        )
        self.proc = sp.Popen(cmd, **popen_params)
        self._reads_since_start = 0

    def read_frame(self) -> Any:
        """MoviePy's ``read_frame``; an export reads the frames after a decoder's first ahead.

        Not the first: a clip played backwards starts a decoder for every frame and reads one.
        """
        if self._reads_since_start == 1 and self._idle_decoders is not None:
            self._read_ahead()
        self._reads_since_start += 1
        return super().read_frame()

    def _read_ahead(self, skipping: int = 0) -> None:
        if isinstance(self.proc.stdout, FramesAhead):
            return
        width, height = self.size
        self.proc.stdout = FramesAhead(self.proc, self.depth * width * height, skipping)

    def close(self, delete_lastread: bool = True) -> None:
        """MoviePy's ``close``, without waiting for ffmpeg to finish politely.

        A 4K decoder asked to terminate drains its threads for about 0.2 s, once a cut; it only
        reads the file, so there is nothing for it to finish.
        """
        self._opened_for = None
        if self.proc:
            self.proc.kill()
            release_reader_pipes(self)
        super().close(delete_lastread)

    def release(self) -> None:
        """Stop ffmpeg and forget the last frame; the next read opens the file again."""
        self.close(delete_lastread=True)
        self.pos = 0
        self.started = False

    def open_ahead(self, t: float) -> None:
        """Start the decoder the first ``get_frame(t)`` would start, without waiting for it.

        The read that follows takes its frame. If it turns out to ask for another one, this
        decoder is dropped and that read starts its own, as if this had never been called.
        """
        if self.proc or self.started:
            return
        frame = self.get_frame_number(t)
        from_the_start = self._reads_from_the_start(frame)
        self._start_decoder(0.0 if from_the_start else t)
        self._read_ahead(skipping=max(0, frame - 1) if from_the_start else 0)
        self._opened_for = frame

    def _reads_from_the_start(self, frame: int) -> bool:
        """Whether MoviePy's eager reader, holding frame 0, would have read forward to it."""
        return self.decoder_threads is None and 0 <= frame <= _SKIP_WINDOW_FRAMES

    def _first_frame_opened_ahead(self, frame: int) -> Any:
        """The first read of a decoder :meth:`open_ahead` started; ``None`` if it came up short."""
        started_at = self.pos
        try:
            self.last_read = self.read_frame()
        except OSError:
            return None
        if frame == started_at:
            return self.last_read
        # Frame 0 was read, and the decoder's thread has dropped those before the one asked for.
        self.pos = frame
        return self.read_frame()

    def get_frame(self, t: float) -> Any:
        if self._idle_decoders is not None:
            self._idle_decoders.used(self)
        if self._opened_for is not None:
            frame, opened_for = self.get_frame_number(t), self._opened_for
            self._opened_for = None
            picture = self._first_frame_opened_ahead(frame) if frame == opened_for else None
            if picture is not None:
                self.started = True
                return picture
            self.release()
        if self.proc:
            return super().get_frame(t)
        if not self.started and self.decoder_threads is None:
            self.started = True
            # The export's reader: where MoviePy's eager reader (at frame 0) would have read
            # forward, start at frame 0 and read forward the same way.
            if self._reads_from_the_start(self.get_frame_number(t)):
                self._start(0.0)
                return super().get_frame(t)
        # MoviePy restarts ffmpeg at `t` here too (it also prints, which the sidecar must not).
        self.started = True
        self._start(t)
        return self.last_read

    def _start(self, t: float) -> None:
        """Start ffmpeg at ``t``, with MoviePy's fallback for a read that comes up short.

        MoviePy answers a short read with the last frame it read and raises only when it has
        none. Its eager reader always had frame 0 by then, so a first read past the decodable
        end gave frame 0; this reader reads frame 0 first in that case and gives the same.
        """
        try:
            self.initialize(t)
        except OSError:
            if hasattr(self, "last_read") or t == 0:
                raise
            self.initialize(0.0)
            self.initialize(t)


class ProbedVideoFileClip(LazySize, VideoFileClip):  # type: ignore[misc]
    """``VideoFileClip`` over a :class:`ProbedVideoReader`: no probe, no frame read, when built.

    Every clip MoviePy derives from it (subclip, speed, grade, placement...) is a copy of this
    class, so none renders a frame to learn its size either
    (:mod:`~framepilot_engine.render.lazy_frames`).

    :param filename: The source.
    :param infos: Its probe (:func:`probe_video`).
    :param target_resolution: The decode size, as ``VideoFileClip`` takes it (``None``: native).
    :param audio: Open the source's sound too (``VideoFileClip``'s default); a picture-only
        composite passes ``False``.
    :param decoder_threads: ffmpeg decoder threads (``None``: ffmpeg's default, the export's).
    """

    def __init__(
        self,
        filename: str | Path,
        *,
        infos: dict[str, Any],
        target_resolution: tuple[int | None, int | None] | None = None,
        audio: bool = True,
        decoder_threads: int | None = None,
    ) -> None:
        # MoviePy 2.1's VideoFileClip.__init__ with its defaults (no mask, rgb24, bicubic, audio
        # at 44.1 kHz), reading through the probed reader.
        filename = str(filename)
        VideoClip.__init__(self, is_mask=False)
        self.reader = ProbedVideoReader(
            filename, infos, target_resolution=target_resolution, decoder_threads=decoder_threads
        )
        self.duration = self.reader.duration
        self.end = self.reader.duration
        self.fps = self.reader.fps
        self.size = self.reader.size
        self.rotation = self.reader.rotation
        self.filename = filename
        self.frame_function = lambda t: self.reader.get_frame(t)
        if audio and self.reader.infos["audio_found"]:
            self.audio = LazyAudioFileClip(filename, infos)


__all__ = ["ProbedVideoFileClip", "ProbedVideoReader", "probe_video", "stored_size"]
