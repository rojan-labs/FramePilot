"""Where a recording's speech stops for long enough to cut in.

A transcript's word times are off by 0.17-0.48 s (median, next to a pause) for every
transcriber FramePilot uses, so whether a cut goes through a word is read from the sound
(ADR 0217). This is the sound's half of that: the same ``silencedetect`` pass
``analyze_silence`` runs, with two settings that make a gap mean "nobody is speaking" rather
than "this is quiet":

- the level follows the recording. -30 dB is right for speech at broadcast level. On a quiet
  radio recording at -34 LUFS the words themselves sit under it.
- a gap is at least :data:`MIN_PAUSE_SECONDS`. A mouth closed for the "t" in "waiting" is
  silent too, and a cut there does go through a word.
"""

from __future__ import annotations

from pathlib import Path

from framepilot_engine.analysis.loudness import measure_loudness
from framepilot_engine.analysis.silence import DEFAULT_NOISE_FLOOR_DB, detect_silence
from framepilot_engine.media.ffmpeg import Runner

__all__ = ["PAUSES_VERSION", "Pause", "measure_pauses", "pause_level_db"]

#: Part of what a stored measurement is keyed by: a change here measures again.
PAUSES_VERSION = 1

#: Longer than any stop consonant is held (0.05-0.15 s), shorter than a breath.
MIN_PAUSE_SECONDS = 0.2

#: The programme loudness speech is delivered at (EBU R128), which is the level the default
#: silence floor was chosen for.
_BROADCAST_LUFS = -23.0

#: One pause, ``(start, end)`` in the asset's own seconds.
Pause = tuple[float, float]


def pause_level_db(integrated_lufs: float | None) -> float:
    """The level under which nobody is speaking, for a recording this loud (dB).

    :param integrated_lufs: The recording's loudness, or ``None`` when it has none.
    :returns: The default silence floor, lowered by as much as the recording is under
        broadcast level. Never raised: a loud recording's pauses are no louder.
    """
    if integrated_lufs is None:
        return DEFAULT_NOISE_FLOOR_DB
    return DEFAULT_NOISE_FLOOR_DB + min(0.0, integrated_lufs - _BROADCAST_LUFS)


def measure_pauses(
    path: Path,
    *,
    duration: float | None,
    runner: Runner | None = None,
    timeout: float | None = 60.0,
) -> list[Pause]:
    """Find the pauses in one recording.

    :param path: Media with an audio stream (assumed already sandbox-resolved).
    :param duration: Its length, which closes a pause that runs to the end.
    :param runner: ffmpeg stderr runner; defaults to the real subprocess runner.
    :param timeout: Bound on each of the two whole-file passes, in seconds.
    :returns: The pauses in start order; empty when the sound never stops.
    :raises FFmpegError: When the audio cannot be decoded.
    """
    loudness = measure_loudness(path, runner=runner, timeout=timeout)
    level = pause_level_db(loudness.integrated_lufs if loudness else None)
    silences = detect_silence(
        path,
        noise_floor_db=level,
        min_silence_seconds=MIN_PAUSE_SECONDS,
        total_duration=duration,
        runner=runner,
        timeout=timeout,
    )
    return [(silence.start, silence.end) for silence in silences]
