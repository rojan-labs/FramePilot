"""Where a recording's speech stops for long enough to cut in (ADR 0217)."""

from __future__ import annotations

import shutil
import wave
from pathlib import Path

import numpy as np
import pytest

from framepilot_engine.analysis.pauses import measure_pauses, pause_level_db

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")

_RATE = 16_000
_VOICE = 0.25
_ROOM = 0.0005


def _recording(path: Path, spans: list[tuple[float, bool]], gain: float = 1.0) -> Path:
    """Noise that is loud where somebody speaks and near-silent where nobody does."""
    rng = np.random.default_rng(7)
    parts = [
        rng.uniform(-1, 1, int(seconds * _RATE)) * (_VOICE if spoken else _ROOM)
        for seconds, spoken in spans
    ]
    samples = (np.concatenate(parts) * gain * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(_RATE)
        out.writeframes(samples.tobytes())
    return path


#: A word, the 0.12 s a mouth is closed for a "t", the rest of the word, a pause, a word.
_SPOKEN = [(1.0, True), (0.12, False), (1.0, True), (0.5, False), (1.0, True)]


@needs_ffmpeg
def test_a_pause_is_found_and_a_closed_mouth_inside_a_word_is_not(tmp_path: Path) -> None:
    pauses = measure_pauses(_recording(tmp_path / "a.wav", _SPOKEN), duration=3.62)

    assert len(pauses) == 1
    assert pauses[0] == pytest.approx((2.12, 2.62), abs=0.02)


@needs_ffmpeg
def test_quiet_speech_is_not_a_pause(tmp_path: Path) -> None:
    """The whole recording peaks under -30 dB, so a fixed floor calls all of it silent."""
    quiet = _recording(tmp_path / "quiet.wav", _SPOKEN, gain=0.08)

    pauses = measure_pauses(quiet, duration=3.62)

    assert len(pauses) == 1
    assert pauses[0] == pytest.approx((2.12, 2.62), abs=0.02)


def test_the_level_follows_a_quiet_recording_down_and_a_loud_one_not_up() -> None:
    assert pause_level_db(-34.0) == -41.0
    assert pause_level_db(-14.0) == -30.0
    assert pause_level_db(None) == -30.0
