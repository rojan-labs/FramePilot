"""The music map on synthetic signals whose beats, bars and shape are known exactly."""

from __future__ import annotations

import json
from collections.abc import Sequence
from itertools import pairwise
from pathlib import Path

import numpy as np
import pytest
from numpy.typing import NDArray

from framepilot_engine.analysis import music
from framepilot_engine.analysis.music import SAMPLE_RATE, MusicMap, analyze_music, map_music
from framepilot_engine.media.ffmpeg import FFmpegError, NoAudioStreamError
from framepilot_engine.media.probe import MediaInfo, StreamInfo

Signal = NDArray[np.float32]
CHORDS = (
    (220.0, 261.6, 329.6),
    (174.6, 220.0, 261.6),
    (261.6, 329.6, 392.0),
    (196.0, 246.9, 293.7),
)


def _tone(freq: float, amp: float, decay: float) -> Signal:
    t = np.arange(int(decay * 4 * SAMPLE_RATE)) / SAMPLE_RATE
    return (amp * np.sin(2 * np.pi * freq * t) * np.exp(-t / decay)).astype(np.float32)


def _mix(out: Signal, at: float, sound: Signal) -> None:
    start = round(at * SAMPLE_RATE)
    room = max(0, min(sound.size, out.size - start))
    out[start : start + room] += sound[:room]


def _song(beats: NDArray[np.float64], seconds: float, meter: int = 4) -> Signal:
    """Click on every beat, bass and a new chord on every bar."""
    out = np.random.default_rng(0).normal(0, 0.002, int(seconds * SAMPLE_RATE)).astype(np.float32)
    for index, at in enumerate(beats):
        first = index % meter == 0
        _mix(out, at, _tone(1800, 0.4 if first else 0.3, 0.03))
        if first:
            _mix(out, at, _tone(55, 0.5, 0.2))
            for freq in CHORDS[index // meter % len(CHORDS)]:
                _mix(out, at, _tone(freq, 0.08, 0.6))
    return out


def _grid(bpm: float, seconds: float, start: float = 0.4) -> NDArray[np.float64]:
    return np.arange(start, seconds - 0.1, 60.0 / bpm)


def _matched(found: list[float], truth: NDArray[np.float64], tolerance: float = 0.03) -> float:
    """Share of true beats found, times share of found beats that are true."""
    gaps = np.abs(np.array(found)[:, None] - truth[None, :])
    recall = np.mean(gaps.min(axis=0) <= tolerance)
    return float(recall * np.mean(gaps.min(axis=1) <= tolerance))


@pytest.mark.parametrize("bpm", [72, 100, 128, 174])
def test_finds_tempo_beats_and_bars(bpm: float) -> None:
    truth = _grid(bpm, 40)
    result = map_music(_song(truth, 40))
    assert result.tempo_bpm == pytest.approx(bpm, rel=0.005)
    assert _matched(result.beats, truth) > 0.95
    assert result.beats_per_bar == 4
    assert _matched(result.downbeats, truth[::4]) > 0.95


def test_loud_off_beat_beeps_do_not_move_the_beat() -> None:
    truth = _grid(100, 40)
    samples = _song(truth, 40)
    for at in np.arange(0.7, 39, 1.0):
        _mix(samples, at, _tone(1000, 0.8, 0.08))
    result = map_music(samples)
    assert result.tempo_bpm == pytest.approx(100, rel=0.005)
    assert _matched(result.beats, truth) > 0.95


def test_follows_tempo_drift() -> None:
    truth = 0.4 + np.cumsum(np.linspace(0.5, 0.515, 76))
    assert _matched(map_music(_song(truth, 40)).beats, truth) > 0.95


def test_keeps_the_grid_through_a_silent_breakdown_and_names_it() -> None:
    truth = _grid(120, 60)
    samples = _song(truth, 60)
    samples[int(24.3 * SAMPLE_RATE) : int(36.3 * SAMPLE_RATE)] *= 0.03
    result = map_music(samples)
    assert _matched(result.beats, truth) > 0.95
    quiet = [s for s in result.sections if s.level == "quiet"]
    assert len(quiet) == 1
    assert quiet[0].start == pytest.approx(24.4, abs=2.1)
    assert quiet[0].end == pytest.approx(36.4, abs=2.1)


def test_hears_three_beats_to_the_bar() -> None:
    truth = _grid(140, 40)
    result = map_music(_song(truth, 40, meter=3))
    assert result.beats_per_bar == 3
    assert _matched(result.downbeats, truth[::3]) > 0.95


def test_a_loud_backbeat_never_yields_confidently_wrong_bars() -> None:
    truth = _grid(120, 40)
    samples = _song(truth, 40)
    for at in truth[1::4]:
        _mix(samples, at, _tone(70, 0.9, 0.1))
        _mix(samples, at, _tone(2500, 0.8, 0.06))
    result = map_music(samples)
    assert _matched(result.beats, truth) > 0.95
    assert not result.downbeats or _matched(result.downbeats, truth[::4]) > 0.95


@pytest.mark.parametrize("kind", ["noise", "rubato", "speech_like"])
def test_admits_when_there_is_no_steady_beat(kind: str) -> None:
    rng = np.random.default_rng(5)
    if kind == "noise":
        samples = rng.normal(0, 0.1, 40 * SAMPLE_RATE).astype(np.float32)
    else:
        spread = 0.35 if kind == "rubato" else 0.7
        gaps = rng.lognormal(np.log(0.6 if kind == "rubato" else 0.25), spread, 200)
        samples = _song(np.cumsum(gaps)[np.cumsum(gaps) < 39], 40)
    result = map_music(samples)
    assert result.tempo_confidence < 0.5
    assert (result.tempo_bpm, result.beats, result.downbeats) == (None, [], [])
    assert result.hits and result.sections  # still useful to an editor


@pytest.mark.parametrize("seconds", [0.0, 0.5, 30.0])
def test_silence_and_scraps_yield_an_empty_map(seconds: float) -> None:
    result = map_music(np.zeros(int(seconds * SAMPLE_RATE), dtype=np.int16))
    assert result == MusicMap(duration=seconds)


def test_sections_cover_the_track_without_slivers() -> None:
    truth = _grid(120, 90)
    samples = _song(truth, 90)
    samples *= np.repeat([0.1, 0.5, 1.0], samples.size // 3).astype(np.float32)
    result = map_music(samples)
    sections = result.sections
    assert (sections[0].start, sections[-1].end) == (0.0, result.duration)
    assert all(a.end == b.start for a, b in pairwise(sections))
    assert min(s.end - s.start for s in sections) >= 6.9
    inner = [s.start for s in sections[1:]]
    assert set(inner) <= set(result.downbeats)
    assert result.loudest_section is not None
    assert sections[result.loudest_section].start >= 59.0


def test_final_hit_and_end_ignore_a_noise_after_the_song() -> None:
    truth = _grid(120, 30)
    samples = np.zeros(40 * SAMPLE_RATE, dtype=np.float32)
    samples[: 30 * SAMPLE_RATE] = _song(truth, 30)
    _mix(samples, 30.4, _tone(80, 0.9, 0.3))
    _mix(samples, 37.0, _tone(1000, 0.05, 0.02))
    result = map_music(samples)
    assert result.final_hit == pytest.approx(30.4, abs=0.03)
    assert result.music_end is not None and 30.5 < result.music_end < 33.0
    assert max(result.hits, key=lambda h: h.strength).time == pytest.approx(30.4, abs=0.03)


def test_int16_and_float_agree_and_repeat_exactly() -> None:
    samples = _song(_grid(110, 30), 30)
    pcm = (np.clip(samples, -1, 1) * 32_767).astype(np.int16)
    first = map_music(pcm)
    assert first == map_music(pcm)
    assert first.beats == pytest.approx(map_music(samples).beats, abs=0.013)


def test_the_payload_is_camel_case_and_small_enough_to_send_whole() -> None:
    payload = map_music(_song(_grid(100, 180), 180)).model_dump(mode="json", by_alias=True)
    assert set(payload) == {
        "duration",
        "tempoBpm",
        "tempoConfidence",
        "beats",
        "beatsPerBar",
        "downbeats",
        "downbeatConfidence",
        "sections",
        "loudestSection",
        "hits",
        "finalHit",
        "musicEnd",
    }
    assert set(payload["sections"][0]) == {"start", "end", "levelDb", "level"}
    assert set(payload["hits"][0]) == {"time", "strength"}
    assert len(json.dumps(payload)) < 6_000


# --- analyze_music: the ffmpeg decode around the map --------------------------


def test_analyze_music_decodes_with_ffmpeg_and_maps_the_result() -> None:
    seen: list[Sequence[str]] = []
    pcm = (np.clip(_song(_grid(100, 20), 20), -1, 1) * 32_767).astype("<i2")

    def runner(argv: Sequence[str]) -> bytes:
        seen.append(argv)
        # A decode cut off mid-sample must not break the analysis.
        return pcm.tobytes() + b"\x01"

    assert analyze_music(Path("/tmp/song.mp3"), runner=runner) == map_music(pcm)
    assert "/tmp/song.mp3" in seen[0]
    assert "s16le" in seen[0] and str(SAMPLE_RATE) in seen[0]


def _failing_runner(_argv: Sequence[str]) -> bytes:
    # What ffmpeg really returns for `-vn` against a video with no audio track.
    raise FFmpegError(
        "'ffmpeg' exited 234: Output #0, s16le, to 'pipe:':\n"
        "[out#0/s16le] Output file does not contain any stream\n"
        "Error opening output files: Invalid argument"
    )


def _media(*, audio: bool) -> MediaInfo:
    streams = [StreamInfo(index=0, codec_type="video", codec_name="h264")]
    if audio:
        streams.append(StreamInfo(index=1, codec_type="audio", codec_name="aac"))
    return MediaInfo(path="/tmp/clip.mp4", duration_seconds=6.0, streams=streams)


def test_a_silent_clip_says_so_instead_of_dumping_ffmpeg(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(music, "inspect_media", lambda _path, timeout=None: _media(audio=False))
    with pytest.raises(NoAudioStreamError) as raised:
        analyze_music(Path("/tmp/clip.mp4"), runner=_failing_runner)
    message = str(raised.value)
    assert "clip.mp4 has no audio track" in message
    assert "s16le" not in message and "exited 234" not in message


def test_a_real_decode_failure_is_reported_as_itself(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(music, "inspect_media", lambda _path, timeout=None: _media(audio=True))
    with pytest.raises(FFmpegError, match="exited 234") as raised:
        analyze_music(Path("/tmp/clip.mp4"), runner=_failing_runner)
    assert not isinstance(raised.value, NoAudioStreamError)


def test_the_original_error_stands_when_the_probe_cannot_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unprobeable(_path: Path, timeout: float | None = None) -> MediaInfo:
        raise FileNotFoundError("gone")

    monkeypatch.setattr(music, "inspect_media", unprobeable)
    with pytest.raises(FFmpegError, match="exited 234"):
        analyze_music(Path("/tmp/clip.mp4"), runner=_failing_runner)
