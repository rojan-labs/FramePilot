"""How the compiler opens a source's sound: no decoder until a sample is asked for.

WHY. MoviePy's ``AudioFileClip`` probes the file, starts ffmpeg and fills a 200,000-sample buffer
before it returns. The compiler opens every cut's sound while it builds the composition, so an
edit of 900 cuts started 900 ffmpeg processes before its first frame. Here the probe is the one
the caller already has, and the first read starts the decoder and fills the buffer exactly as the
constructor did, so every sample is the one MoviePy's reader gives.
"""

from __future__ import annotations

from typing import Any

from moviepy.audio.AudioClip import AudioClip
from moviepy.audio.io.AudioFileClip import AudioFileClip
from moviepy.audio.io.readers import FFMPEG_AudioReader

from framepilot_engine.render.audio_reads import bound_audio_reads
from framepilot_engine.render.idle_decoders import current_idle_decoders
from framepilot_engine.render.resources import release_reader_pipes

_FPS = 44100
_SAMPLE_BYTES = 2
_CHANNELS = 2
#: ``AudioFileClip``'s default buffer, in samples.
_BUFFER_SAMPLES = 200_000


class LazyAudioReader(FFMPEG_AudioReader):  # type: ignore[misc]
    """MoviePy's reader, built from a probe already made, that starts ffmpeg at the first read."""

    def __init__(self, filename: str, infos: dict[str, Any]) -> None:
        # MoviePy 2.1's FFMPEG_AudioReader.__init__ with AudioFileClip's defaults, attribute for
        # attribute, without its probe and without opening the file.
        self.filename = filename
        self.nbytes = _SAMPLE_BYTES
        self.fps = _FPS
        self.format = f"s{8 * _SAMPLE_BYTES}le"
        self.codec = f"pcm_s{8 * _SAMPLE_BYTES}le"
        self.nchannels = _CHANNELS
        self.duration = infos["duration"]
        self.bitrate = infos["audio_bitrate"]
        self.infos = infos
        self.proc: Any = None
        self.n_frames = int(self.fps * self.duration)
        self.buffersize = min(self.n_frames + 1, _BUFFER_SAMPLES)
        self.buffer: Any = None
        self.buffer_startframe = 1
        self._idle_decoders = current_idle_decoders()

    def get_frame(self, tt: Any) -> Any:
        if self._idle_decoders is not None:
            self._idle_decoders.used(self)
        if self.buffer is None:
            self.initialize()
            self.buffer_around(1)
        return super().get_frame(tt)

    def release(self) -> None:
        """Stop ffmpeg and drop the buffer; the next read opens the file again."""
        release_reader_pipes(self)
        self.close()
        self.buffer = None
        self.buffer_startframe = 1


class LazyAudioFileClip(AudioFileClip):  # type: ignore[misc]
    """``AudioFileClip`` over a :class:`LazyAudioReader`, with its reads bounded (AL42).

    :param filename: The source.
    :param infos: Its probe (:func:`~framepilot_engine.render.video_reader.probe_video`).
    """

    def __init__(self, filename: str, infos: dict[str, Any]) -> None:
        AudioClip.__init__(self)
        self.filename = filename
        self.reader = LazyAudioReader(filename, infos)
        self.fps = self.reader.fps
        self.duration = self.reader.duration
        self.end = self.reader.duration
        self.buffersize = self.reader.buffersize
        self.nchannels = self.reader.nchannels
        bound_audio_reads(self)


__all__ = ["LazyAudioFileClip", "LazyAudioReader"]
