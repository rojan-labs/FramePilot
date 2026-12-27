"""Map a piece of music: tempo, beats, bars, sections, accents and its real ending (ADR 0212).

WHY: an editor cuts to the *pulse* and to the *shape* of a track. An onset list answers
neither: strong off-beat notes look like beats, soft beats vanish, and nothing says where the
song builds. This package tracks the pulse through soft passages, then describes the
arrangement on top of it.

Pipeline (pure numpy, deterministic)::

    samples -> short-time features -> onset envelope -> tempogram -> tempo path
            -> beats (dynamic programming, after Ellis 2007) -> bars
            -> sections (optimal segmentation of the self-similarity) -> accents

This is an ANALYSIS capability: it returns data and never mutates the timeline. The maths is
pure, and the ffmpeg decode takes an injectable bytes runner.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from framepilot_engine.analysis.music.accents import find_hits, music_end, pick_onsets, sounding
from framepilot_engine.analysis.music.bars import BAR_CONFIDENCE, find_bars
from framepilot_engine.analysis.music.features import (
    FRAME_RATE,
    SAMPLE_RATE,
    extract,
    onset_envelope,
)
from framepilot_engine.analysis.music.models import MusicHit, MusicMap, MusicSection
from framepilot_engine.analysis.music.pulse import find_pulse
from framepilot_engine.analysis.music.sections import find_sections
from framepilot_engine.media.ffmpeg import (
    FFmpegError,
    NoAudioStreamError,
    find_ffmpeg,
    run_bytes,
)
from framepilot_engine.media.probe import inspect_media

__all__ = [
    "SAMPLE_RATE",
    "MusicHit",
    "MusicMap",
    "MusicSection",
    "analyze_music",
    "map_music",
]

#: Too little audio to hold a pulse or a shape.
_MIN_SECONDS = 2

#: Runs an argv and returns raw stdout bytes (injectable for tests).
BytesRunner = Callable[[Sequence[str]], bytes]


def map_music(samples: NDArray[np.generic]) -> MusicMap:
    """Describe a track's pulse, bars, arrangement and accents.

    :param samples: Mono audio at :data:`SAMPLE_RATE`, float in [-1, 1] or raw int16
        (pass int16 for long recordings: it is converted one block at a time).
    :returns: The map. Pulse fields are empty when the music has no steady beat.
    """
    result = MusicMap(duration=round(samples.size / SAMPLE_RATE, 3))
    if samples.size < _MIN_SECONDS * SAMPLE_RATE:
        return result
    features = extract(samples)
    audible, track_db = sounding(features.power)
    if not audible.any():
        return result
    envelope = onset_envelope(features.flux)
    pulse = find_pulse(envelope, audible)
    result.tempo_bpm, result.tempo_confidence = pulse.bpm, pulse.confidence
    result.beats = _seconds(pulse.frames)
    anchors = pulse.frames
    if pulse.frames.size:
        meter, phase, confidence = find_bars(features, pulse.frames)
        result.downbeat_confidence = round(confidence, 2)
        if confidence >= BAR_CONFIDENCE:
            anchors = pulse.frames[phase::meter]
            result.beats_per_bar, result.downbeats = meter, _seconds(anchors)
    result.sections, result.loudest_section = find_sections(features, anchors, track_db)
    # Frames are centred on multiples of the hop, so the last can overhang the audio.
    result.sections[-1].end = result.duration
    result.hits, result.final_hit = find_hits(features, pick_onsets(envelope, audible), track_db)
    result.music_end = music_end(audible, result.final_hit or 0.0)
    return result


def _seconds(frames: NDArray[np.intp]) -> list[float]:
    return [round(int(frame) / FRAME_RATE, 3) for frame in frames]


def analyze_music(
    path: Path, *, runner: BytesRunner | None = None, timeout: float | None = 60.0
) -> MusicMap:
    """Decode ``path``'s audio and map it.

    :param path: Media file to analyse (assumed already sandbox-resolved).
    :param runner: Injectable raw-stdout runner; defaults to the subprocess runner.
    :param timeout: Per-call timeout in seconds (bounds the subprocess).
    :raises NoAudioStreamError: If ``path`` carries no audio stream to analyse.
    :raises FFmpegError: If the decode fails for any other reason.
    """
    invoke = runner or (lambda argv: run_bytes(argv, timeout=timeout))
    output = ["-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "-"]
    try:
        pcm = invoke([find_ffmpeg(), "-hide_banner", "-nostats", "-i", str(path), *output])
    except FFmpegError as exc:
        # A silent clip is the overwhelmingly common cause: with `-vn` and no audio track there
        # is nothing to write, so ffmpeg exits non-zero. Probe rather than string-match its
        # stderr (the wording is version-specific, the stream list is not), and only on the
        # failure path, so the happy path pays no extra subprocess.
        raise _decode_failure(path, exc, timeout=timeout) from exc
    return map_music(np.frombuffer(pcm, dtype="<i2", count=len(pcm) // 2))


def _decode_failure(path: Path, exc: FFmpegError, *, timeout: float | None) -> FFmpegError:
    """The error worth reporting: no audio track when that is the cause, else ``exc``."""
    try:
        info = inspect_media(path, timeout=timeout)
    except (FFmpegError, FileNotFoundError):
        return exc
    if info.has_audio:
        return exc
    return NoAudioStreamError(
        f"{path.name} has no audio track, so there are no beats to detect. "
        "Run beat detection on a music or dialogue asset instead."
    )
