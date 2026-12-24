"""An export keeps decoders for the clips it is playing, not one per cut."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from framepilot_engine.media.assets import index_assets
from framepilot_engine.render.audio_reader import LazyAudioFileClip, LazyAudioReader
from framepilot_engine.render.compiler import compile_timeline
from framepilot_engine.render.idle_decoders import IdleDecoders, close_idle_decoders
from framepilot_engine.render.presets import frame_target
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.render.video_reader import ProbedVideoReader, probe_video
from framepilot_engine.timeline.models import Project

FPS = 30
CUTS = 24
CUT_SECONDS = 1.0
SAMPLES_PER_BLOCK = 2000


@pytest.fixture(scope="module")
def footage(ffmpeg_bin: str, tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Eight seconds of a moving picture with sound that differs at every instant."""
    path = tmp_path_factory.mktemp("idle-decoders") / "shot.mp4"
    subprocess.run(
        [
            *(ffmpeg_bin, "-y", "-f", "lavfi", "-i", f"testsrc2=s=160x90:r={FPS}:d=8"),
            *("-f", "lavfi", "-i", "aevalsrc=0.5*sin(300*t*t):s=44100:d=8"),
            *("-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path)),
        ],
        check=True,
        capture_output=True,
    )
    return path


def _cuts(asset: str) -> Project:
    clips = [
        {
            "id": f"c{i}",
            "assetId": "shot",
            "trackId": "v",
            "start": i * CUT_SECONDS,
            "end": (i + 1) * CUT_SECONDS,
            "sourceStart": i % 7,
            "sourceEnd": i % 7 + CUT_SECONDS,
            "effects": [],
            "keyframes": [],
        }
        for i in range(CUTS)
    ]
    sound = [{**clip, "id": f"a{i}", "trackId": "a"} for i, clip in enumerate(clips)]
    return Project.model_validate(
        {
            "id": "cuts",
            "name": "cuts",
            "version": 1,
            "fps": FPS,
            "resolution": {"width": 160, "height": 90},
            "assets": [
                {"id": "shot", "path": asset, "kind": "video", "durationSeconds": 8},
            ],
            "timeline": {
                "tracks": [
                    {"id": "v", "type": "video", "clips": clips},
                    {"id": "a", "type": "audio", "clips": sound},
                ]
            },
            "transcript": [],
            "aiMemory": {},
            "history": [],
        }
    )


class _LiveDecoders:
    """How many reader processes are open, counted as they start."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.readers: list[Any] = []
        for reader_class in (ProbedVideoReader, LazyAudioReader):
            real = reader_class.initialize

            def initialize(reader: Any, start: float = 0, real: Any = real) -> None:
                if reader not in self.readers:
                    self.readers.append(reader)
                real(reader, start)

            monkeypatch.setattr(reader_class, "initialize", initialize)

    @property
    def open(self) -> int:
        return sum(1 for reader in self.readers if reader.proc is not None)


def _played_through(composite: Any, live: _LiveDecoders) -> tuple[list[Any], list[Any], int]:
    """The composite's sound then picture, read in order as the export reads them."""
    peak = 0
    sound, picture = [], []
    rate = 44100
    for start in range(0, int(CUTS * CUT_SECONDS * rate), SAMPLES_PER_BLOCK):
        times = np.arange(start, start + SAMPLES_PER_BLOCK) / rate
        sound.append(composite.audio.get_frame(times))
        peak = max(peak, live.open)
    for frame in range(int(CUTS * CUT_SECONDS * FPS)):
        picture.append(composite.get_frame(frame / FPS))
        peak = max(peak, live.open)
    return sound, picture, peak


def test_a_long_edit_opens_no_decoder_early_and_closes_the_ones_it_has_passed(
    footage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = _cuts(footage.name)
    index = index_assets(
        [asset.model_dump(by_alias=True) for asset in project.assets], footage.parent
    )
    live = _LiveDecoders(monkeypatch)
    kept = compile_timeline(project, index, frame_target(160, 90, FPS))
    try:
        assert live.open == 0
        expected_sound, expected_picture, unbounded = _played_through(kept, live)
    finally:
        close_clip_tree(kept)
    assert unbounded > CUTS

    live.readers.clear()
    with close_idle_decoders():
        bounded = compile_timeline(project, index, frame_target(160, 90, FPS))
    try:
        sound, picture, peak = _played_through(bounded, live)
    finally:
        close_clip_tree(bounded)

    assert peak <= 10
    assert live.open == 0
    np.testing.assert_array_equal(sound, expected_sound)
    np.testing.assert_array_equal(picture, expected_picture)


class _Reader:
    released = False

    def release(self) -> None:
        self.released = True


def test_layers_that_play_together_are_never_closed() -> None:
    decoders = IdleDecoders()
    layers = [_Reader() for _ in range(60)]
    for _frame in range(20):
        for layer in layers:
            decoders.used(layer)
    decoders.used(_Reader())

    assert not any(layer.released for layer in layers)


def test_the_sound_is_moviepys_and_the_same_after_a_release(footage: Path) -> None:
    from moviepy import AudioFileClip

    plain = AudioFileClip(str(footage))
    lazy = LazyAudioFileClip(str(footage), probe_video(footage))
    try:
        assert (lazy.duration, lazy.fps, lazy.nchannels) == (
            plain.duration,
            plain.fps,
            plain.nchannels,
        )
        assert lazy.reader.proc is None
        for start in (0.0, 0.05, 5.5, 1.0, 7.0):
            times = start + np.arange(SAMPLES_PER_BLOCK) / 44100
            np.testing.assert_array_equal(lazy.get_frame(times), plain.get_frame(times))
        lazy.reader.release()
        assert lazy.reader.proc is None
        times = np.arange(SAMPLES_PER_BLOCK) / 44100
        np.testing.assert_array_equal(lazy.get_frame(times), plain.get_frame(times))
    finally:
        plain.close()
        lazy.close()
