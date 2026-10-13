"""Tests for the master-bus ffmpeg audio filter builder (PRD §6.8, plan Phase 6)."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import pytest

from framepilot_engine.audio.filters import (
    COMPRESSION_PRESETS,
    EQ_PRESETS,
    LOUDNESS_PRESETS,
    apply_master_audio,
    build_master_filter,
)


def test_empty_filter_is_none() -> None:
    assert build_master_filter() is None


def test_denoise_only() -> None:
    assert build_master_filter(denoise=True) == "afftdn=nr=12.0"


def test_loudness_preset() -> None:
    filt = build_master_filter(loudness="social")
    assert filt is not None
    assert f"loudnorm=I={LOUDNESS_PRESETS['social']}" in filt


def test_limiter_only() -> None:
    """Without a loudness preset the limiter is a plain brick wall at its own ceiling."""
    assert build_master_filter(limiter=True) == "alimiter=limit=0.95:level=false:latency=true"


def test_limiter_never_auto_levels_and_guards_the_loudness_true_peak() -> None:
    """alimiter auto-levels by default, which re-gained the output after loudnorm: the delivered
    loudness drifted ~0.4 LU over the preset and its true-peak headroom was spent. With a
    loudness preset the ceiling is that preset's true-peak target (-1.5 dBFS = 0.841395)."""
    filt = build_master_filter(loudness="social", limiter=True, sample_rate=44100)
    assert filt == (
        "loudnorm=I=-14.0:TP=-1.5:LRA=11.0,aresample=44100:async=1,"
        "alimiter=limit=0.841395:level=false:latency=true"
    )


def test_order_is_denoise_loudness_limiter() -> None:
    filt = build_master_filter(denoise=True, loudness="podcast", limiter=True)
    assert filt is not None
    parts = filt.split(",")
    assert parts[0].startswith("afftdn")
    assert parts[1].startswith("loudnorm")
    assert parts[2] == "aresample=async=1"
    assert parts[3].startswith("alimiter")


def test_loudness_restores_known_sample_rate_before_limiter() -> None:
    """loudnorm emits 192 kHz with a timestamp gap: an export came back 96 kHz and 0.1 s long,
    so the duration check rejected every loudness export. The rate and timestamps are restored
    right after it, and the limiter runs on the delivered samples."""
    filt = build_master_filter(
        compression="voice", loudness="social", limiter=True, sample_rate=44100
    )
    assert filt is not None
    parts = filt.split(",")
    assert [p.split("=")[0] for p in parts] == ["acompressor", "loudnorm", "aresample", "alimiter"]
    assert parts[2] == "aresample=44100:async=1"


def test_unknown_sample_rate_only_repairs_timestamps() -> None:
    """The rate is never guessed: without one, only the timestamps are repaired."""
    assert build_master_filter(loudness="social") == (
        f"loudnorm=I={LOUDNESS_PRESETS['social']}:TP=-1.5:LRA=11.0,aresample=async=1"
    )
    assert build_master_filter(loudness="social", sample_rate=0) == build_master_filter(
        loudness="social"
    )


def test_sample_rate_without_loudness_adds_no_resample() -> None:
    assert (
        build_master_filter(limiter=True, sample_rate=48000)
        == "alimiter=limit=0.95:level=false:latency=true"
    )


def test_unknown_loudness_preset_raises() -> None:
    with pytest.raises(ValueError, match="Unknown loudness preset"):
        build_master_filter(loudness="cinema")


# --- EQ (plan H1.4) -----------------------------------------------------------


def test_eq_flat_is_explicit_noop() -> None:
    """``"flat"`` is a recognized preset that produces no filter parts (vs. ``None``)."""
    assert build_master_filter(eq="flat") is None


def test_eq_none_is_unset() -> None:
    assert build_master_filter(eq=None) is None


def test_eq_warm_preset_chains_three_bands() -> None:
    filt = build_master_filter(eq="warm")
    assert filt is not None
    parts = filt.split(",")
    assert len(parts) == 3
    assert all(p.startswith("equalizer=f=") for p in parts)
    low_freq, gain, _octaves = EQ_PRESETS["warm"][0]
    assert f"f={low_freq}" in parts[0] and f"g={gain}" in parts[0]


def test_eq_bright_and_voice_clarity_presets_are_distinct() -> None:
    bright = build_master_filter(eq="bright")
    clarity = build_master_filter(eq="voice-clarity")
    assert bright is not None and clarity is not None
    assert bright != clarity


def test_unknown_eq_preset_raises() -> None:
    with pytest.raises(ValueError, match="Unknown EQ preset"):
        build_master_filter(eq="cinema")


# --- Compression (plan H1.4) --------------------------------------------------


def test_compression_off_by_default() -> None:
    assert build_master_filter(compression=None) is None


def test_compression_voice_preset() -> None:
    filt = build_master_filter(compression="voice")
    assert filt is not None
    threshold, ratio, attack, release, makeup = COMPRESSION_PRESETS["voice"]
    assert filt == (
        f"acompressor=threshold={threshold}dB:ratio={ratio}:"
        f"attack={attack}:release={release}:makeup={makeup}dB"
    )


def test_unknown_compression_preset_raises() -> None:
    with pytest.raises(ValueError, match="Unknown compression preset"):
        build_master_filter(compression="extreme")


# --- Full chain order (plan H1.4: denoise -> EQ -> compression -> loudness -> limiter)


def test_full_chain_order() -> None:
    filt = build_master_filter(
        denoise=True, eq="warm", compression="voice", loudness="social", limiter=True
    )
    assert filt is not None
    parts = filt.split(",")
    # denoise(1) + eq(3 bands) + compression(1) + loudness(1) + aresample(1) + limiter(1) = 8
    assert len(parts) == 8
    assert parts[0].startswith("afftdn")
    assert all(p.startswith("equalizer") for p in parts[1:4])
    assert parts[4].startswith("acompressor")
    assert parts[5].startswith("loudnorm")
    assert parts[6].startswith("aresample")
    assert parts[7].startswith("alimiter")


def test_apply_master_audio_invokes_ffmpeg_with_filter() -> None:
    calls: list[Sequence[str]] = []
    apply_master_audio(
        Path("/in.mp4"),
        Path("/out.mp4"),
        "loudnorm=I=-14.0",
        ffmpeg="ffmpeg",
        run=calls.append,
    )
    assert len(calls) == 1
    args = list(calls[0])
    assert args[0] == "ffmpeg"
    assert "-af" in args and "loudnorm=I=-14.0" in args
    assert args[args.index("-i") + 1] == "/in.mp4"
    assert args[-1] == "/out.mp4"
    # Video is stream-copied; only audio is re-encoded.
    assert "copy" in args
    # No bitrate was given, so none is set (ffmpeg's encoder default applies).
    assert "-b:a" not in args


def test_apply_master_audio_reapplies_the_preset_bitrate() -> None:
    # WHY: the pass re-encodes the audio, and without the preset's bitrate ffmpeg's AAC
    # encoder fell back to 128 kbps, where it overshot the limiter ceiling by 1.1 dB.
    calls: list[Sequence[str]] = []
    apply_master_audio(
        Path("/in.mp4"),
        Path("/out.mp4"),
        "alimiter=limit=0.841395:level=false:latency=true",
        ffmpeg="ffmpeg",
        run=calls.append,
        audio_bitrate_kbps=256,
    )
    args = list(calls[0])
    assert args[args.index("-b:a") + 1] == "256k"
    # The bitrate follows the codec it applies to and precedes the output path.
    assert args.index("-c:a") < args.index("-b:a") < len(args) - 1
