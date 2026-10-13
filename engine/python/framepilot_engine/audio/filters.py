"""Audio filtering through ffmpeg.

Master-bus and per-clip EQ/dynamics are standard deterministic ffmpeg filters. Keeping those
processors here avoids whole-program NumPy PCM materialization and keeps one supported DSP
implementation for both mastering and clip channel strips.
"""

from __future__ import annotations

import math
import re
import subprocess
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from framepilot_engine.media.ffmpeg import find_ffmpeg
from framepilot_engine.subprocess_safety import safe_operand, validate_safe_argv

LOUDNESS_PRESETS: dict[str, float] = {
    "social": -14.0,
    "podcast": -16.0,
    "broadcast": -23.0,
}

EQ_PRESETS: dict[str, tuple[tuple[float, float, float], ...]] = {
    "flat": (),
    "warm": ((150.0, 3.0, 1.0), (3000.0, -2.0, 1.0), (10000.0, -1.0, 1.0)),
    "bright": ((150.0, -2.0, 1.0), (4000.0, 3.0, 1.0), (10000.0, 2.0, 1.0)),
    "voice-clarity": ((100.0, -3.0, 1.0), (3500.0, 4.0, 1.0), (9000.0, 2.0, 1.0)),
}

COMPRESSION_PRESETS: dict[str, tuple[float, float, float, float, float]] = {
    "voice": (-18.0, 3.0, 20.0, 250.0, 4.0),
}

_TRUE_PEAK_DB = -1.5
_LOUDNESS_RANGE = 11.0
_LIMITER_CEILING = 0.95
_DENOISE_NR_DB = 12.0
_MAX_VOLUME = re.compile(r"max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB", re.IGNORECASE)


def _build_eq_filter(preset: str) -> list[str]:
    try:
        bands = EQ_PRESETS[preset]
    except KeyError as exc:
        raise ValueError(f"Unknown EQ preset {preset!r}. Known: {sorted(EQ_PRESETS)}.") from exc
    return [
        f"equalizer=f={freq}:width_type=o:w={octaves}:g={gain}" for freq, gain, octaves in bands
    ]


def _build_compression_filter(preset: str) -> str:
    try:
        threshold, ratio, attack, release, makeup = COMPRESSION_PRESETS[preset]
    except KeyError as exc:
        raise ValueError(
            f"Unknown compression preset {preset!r}. Known: {sorted(COMPRESSION_PRESETS)}."
        ) from exc
    return (
        f"acompressor=threshold={threshold}dB:ratio={ratio}:"
        f"attack={attack}:release={release}:makeup={makeup}dB"
    )


def _build_post_loudnorm_resample(sample_rate: int | None) -> str:
    # WHY: loudnorm upsamples to 192 kHz internally and emits at that rate, and its output
    # carries a timestamp gap. Encoded to AAC the export came back at 96 kHz and ~0.1 s
    # longer than the timeline (37.6 s for 37.5 s), so render validation's duration check
    # rejected EVERY export with a loudness preset. `async=1` repairs the timestamps; the
    # explicit rate restores the export's own. Runs before the limiter, so the ceiling is
    # enforced on the samples actually delivered.
    if sample_rate is not None and sample_rate > 0:
        return f"aresample={sample_rate}:async=1"
    return "aresample=async=1"


def _build_limiter_filter(*, loudness_set: bool) -> str:
    # WHY `level=false`: alimiter's auto-level (on by default) re-gains the output toward the
    # ceiling, so after loudnorm it spent the preset's true-peak headroom and pushed the
    # delivered loudness ~0.4 LU over target (-13.6 LUFS for a -14 preset). WHY
    # `latency=true`: without it the limiter's 5 ms lookahead delays the audio against the
    # picture. With a loudness preset the ceiling is that preset's true-peak target, so the
    # limiter guards the headroom loudnorm set instead of a looser one of its own. It is a
    # sample-peak limiter: the lossy encode after it overshoots by a few tenths of a dB at the
    # preset's bitrate, and by over 1 dB when the re-encode drops to ffmpeg's 128 kbps default
    # (which is why `apply_master_audio` re-applies the preset's bitrate).
    ceiling = 10.0 ** (_TRUE_PEAK_DB / 20.0) if loudness_set else _LIMITER_CEILING
    return f"alimiter=limit={ceiling:.6g}:level=false:latency=true"


def build_master_filter(
    *,
    denoise: bool = False,
    eq: str | None = None,
    compression: str | None = None,
    loudness: str | None = None,
    limiter: bool = False,
    sample_rate: int | None = None,
) -> str | None:
    """Build the master-bus ``-af`` chain: denoise → EQ → compression → loudness → limiter.

    :param sample_rate: The export's audio sample rate (Hz), restored after ``loudnorm``.
        ``None`` when it is unknown: timestamps are still repaired, the rate is never guessed.
    :returns: The comma-joined filtergraph, or ``None`` when no option asks for a pass.
    """
    parts: list[str] = []
    if denoise:
        parts.append(f"afftdn=nr={_DENOISE_NR_DB}")
    if eq is not None:
        parts.extend(_build_eq_filter(eq))
    if compression is not None:
        parts.append(_build_compression_filter(compression))
    if loudness is not None:
        try:
            target = LOUDNESS_PRESETS[loudness]
        except KeyError as exc:
            raise ValueError(
                f"Unknown loudness preset {loudness!r}. Known: {sorted(LOUDNESS_PRESETS)}."
            ) from exc
        parts.append(f"loudnorm=I={target}:TP={_TRUE_PEAK_DB}:LRA={_LOUDNESS_RANGE}")
        parts.append(_build_post_loudnorm_resample(sample_rate))
    if limiter:
        parts.append(_build_limiter_filter(loudness_set=loudness is not None))
    return ",".join(parts) if parts else None


def build_clip_filter(
    *,
    eq_bands: Sequence[Mapping[str, Any]] = (),
    dynamics: Mapping[str, Any] | None = None,
    normalize_gain_db: float | None = None,
) -> str | None:
    """Build the per-clip channel-strip filtergraph.

    Order matches the compiler contract: peak normalize → EQ → compressor. The timeline fader,
    fades, ducking and automation remain MoviePy time-domain gain operations after this pass.
    """
    parts: list[str] = []
    if normalize_gain_db is not None and abs(normalize_gain_db) > 1e-9:
        parts.append(f"volume={normalize_gain_db:.9g}dB")
    for band in eq_bands:
        kind = str(band.get("kind", ""))
        frequency = float(band.get("frequencyHz", 0.0))
        q = float(band.get("q") or 0.707)
        gain = float(band.get("gainDb") or 0.0)
        if frequency <= 0.0:
            continue
        if kind == "peaking":
            parts.append(f"equalizer=f={frequency:.9g}:width_type=q:w={q:.9g}:g={gain:.9g}")
        elif kind == "low-shelf":
            parts.append(f"lowshelf=f={frequency:.9g}:width_type=q:w={q:.9g}:g={gain:.9g}")
        elif kind == "high-shelf":
            parts.append(f"highshelf=f={frequency:.9g}:width_type=q:w={q:.9g}:g={gain:.9g}")
        elif kind == "high-pass":
            parts.append(f"highpass=f={frequency:.9g}:width_type=q:w={q:.9g}")
        elif kind == "low-pass":
            parts.append(f"lowpass=f={frequency:.9g}:width_type=q:w={q:.9g}")
    if dynamics is not None:
        threshold = float(dynamics.get("thresholdDb", 0.0))
        ratio = max(1.0, float(dynamics.get("ratio", 1.0)))
        attack = float(dynamics.get("attackMs", 10.0))
        release = float(dynamics.get("releaseMs", 100.0))
        makeup = float(dynamics.get("makeupGainDb", 0.0) or 0.0)
        parts.append(
            f"acompressor=threshold={threshold:.9g}dB:ratio={ratio:.9g}:"
            f"attack={attack:.9g}:release={release:.9g}:makeup={makeup:.9g}dB"
        )
    return ",".join(parts) if parts else None


#: Wall-clock ceiling for a master-bus ffmpeg pass (P6.5).
#:
#: These run on the render path, over a file the export has just written, so an ffmpeg that
#: wedges here wedges the export — and before this there was no bound at all: the render
#: would sit in `subprocess.run` until someone killed the app. Generous, because a master
#: pass over a long programme is legitimately slow; the point is that it ENDS.
MASTER_PASS_TIMEOUT_SECONDS = 1800.0


def measure_peak_dbfs_file(src: Path, *, ffmpeg: str | None = None) -> float | None:
    """Measure a file's sample peak with ffmpeg `volumedetect`, without loading PCM in Python."""
    binary = ffmpeg or find_ffmpeg()
    # Argument-injection gate (PRD §18): `src` derives from user media paths.
    completed = subprocess.run(
        validate_safe_argv(
            [
                binary,
                "-hide_banner",
                "-nostdin",
                "-i",
                safe_operand(str(src)),
                "-af",
                "volumedetect",
                "-f",
                "null",
                "-",
            ]
        ),
        check=True,
        capture_output=True,
        text=True,
        timeout=MASTER_PASS_TIMEOUT_SECONDS,
    )
    matches = _MAX_VOLUME.findall(completed.stderr)
    if not matches:
        return None
    value = matches[-1].lower()
    if value == "-inf":
        return None
    parsed = float(value)
    return parsed if math.isfinite(parsed) else None


def peak_normalize_gain_db(src: Path, target_dbfs: float = -1.0) -> float:
    peak = measure_peak_dbfs_file(src)
    return 0.0 if peak is None else target_dbfs - peak


def _default_runner(args: Sequence[str]) -> None:
    # Never invoked with shell=True, so shell metacharacters are inert; every caller
    # in this module now routes its path operands through `safe_operand` before they
    # reach here, and `validate_safe_argv` closes the remaining type/NUL/argv[0] class.
    # codeql[py/command-line-injection]
    subprocess.run(
        validate_safe_argv(args),
        check=True,
        capture_output=True,
        timeout=MASTER_PASS_TIMEOUT_SECONDS,
    )


def apply_audio_filter(
    src: Path,
    dst: Path,
    filter_str: str,
    *,
    ffmpeg: str | None = None,
    run: Callable[[Sequence[str]], None] = _default_runner,
    audio_codec: str = "pcm_f32le",
) -> None:
    """Apply an audio-only filtergraph to a file using bounded ffmpeg streaming I/O."""
    binary = ffmpeg or find_ffmpeg()
    run(
        [
            binary,
            "-y",
            "-nostdin",
            "-i",
            safe_operand(str(src)),
            "-af",
            filter_str,
            "-vn",
            "-c:a",
            audio_codec,
            safe_operand(str(dst)),
        ]
    )


def apply_master_audio(
    src: Path,
    dst: Path,
    filter_str: str,
    *,
    ffmpeg: str | None = None,
    run: Callable[[Sequence[str]], None] = _default_runner,
    audio_codec: str = "aac",
    audio_bitrate_kbps: int | None = None,
) -> None:
    """Run a single ffmpeg pass applying ``filter_str`` to ``src``'s audio → ``dst``.

    :param audio_bitrate_kbps: The export preset's audio bitrate, re-applied to the re-encode.
        WHY: without it ffmpeg's AAC encoder falls back to its 128 kbps default, so a 256 kbps
        preset shipped 128 kbps audio after the pass, and at that rate the encoder overshot the
        limiter's ceiling by 1.1 dB on a brick-walled mix (-1.5 dBFS in, -0.4 dBFS delivered);
        at the preset's 256 kbps the same mix came back at -1.54 dBFS.
    """
    binary = ffmpeg or find_ffmpeg()
    bitrate = [] if audio_bitrate_kbps is None else ["-b:a", f"{audio_bitrate_kbps}k"]
    run(
        [
            binary,
            "-y",
            "-i",
            safe_operand(str(src)),
            "-af",
            filter_str,
            "-c:v",
            "copy",
            "-c:a",
            audio_codec,
            *bitrate,
            safe_operand(str(dst)),
        ]
    )
