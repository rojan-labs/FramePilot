"""The composite that touches only what a layer covers draws MoviePy's frames.

The layer-by-layer cases (positions, masks, transparent backgrounds) are in
``test_element_layer_export.py``; here are the paths a frame kept as an array adds: a layer that
covers the frame, pictures that are not plain RGB, and burned captions joining the picture's stack.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from moviepy import CompositeVideoClip, ImageClip, VideoClip
from PIL import Image

from framepilot_engine.media.assets import index_assets
from framepilot_engine.render.bounded_composite import BoundedCompositeVideoClip, reads_only
from framepilot_engine.render.compiler import _caption_layers, compile_timeline
from framepilot_engine.render.presets import ExportPreset
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.timeline.models import SCHEMA_VERSION, Project

WIDTH, HEIGHT = 320, 180
FPS = 30


def _noise(seed: int, *shape: int) -> np.ndarray:
    return np.random.default_rng(seed).integers(0, 256, shape, dtype=np.uint8)


def _full(seed: int) -> Any:
    return ImageClip(_noise(seed, HEIGHT, WIDTH, 3), duration=1)


def _transparent(seed: int, height: int = 40, width: int = 60) -> Any:
    return ImageClip(_noise(seed, height, width, 4), duration=1)


def _own_alpha(seed: int) -> Any:
    """A picture that carries its alpha in its frame and has no mask clip."""
    picture = _noise(seed, 40, 60, 4)
    return VideoClip(lambda _t: picture).with_duration(1)


STACKS: dict[str, list[Any]] = {
    "nothing": [_full(1).with_start(0.5)],
    "one covering layer": [_full(1)],
    "covered by the layer above": [_full(1), _transparent(2), _full(3)],
    "larger than the frame": [
        ImageClip(_noise(4, 200, 340, 3), duration=1).with_position((-9, -7))
    ],
    "smaller than the frame": [_full(1), ImageClip(_noise(5, 40, 60, 3), duration=1)],
    "covering, then written on": [
        _full(1),
        _transparent(2),
        _transparent(3).with_position((30, 9)),
    ],
    "a covering layer with a mask": [_full(1), _transparent(6, HEIGHT, WIDTH)],
    "a grey still": [ImageClip(_noise(7, HEIGHT, WIDTH), duration=1), _transparent(2)],
    "its own alpha": [_full(1), _own_alpha(8).with_position((280, 150))],
}


@pytest.mark.parametrize("layers", STACKS.values(), ids=STACKS.keys())
def test_a_stack_is_drawn_as_moviepy_draws_it(layers: list[Any]) -> None:
    old = CompositeVideoClip(layers, size=(WIDTH, HEIGHT), bg_color=(12, 0, 200))
    new = BoundedCompositeVideoClip(layers, size=(WIDTH, HEIGHT), bg_color=(12, 0, 200))
    # Twice: a layer written into the frame must not reach the next one.
    for t in (0.0, 0.0, 0.6):
        drawn = new.get_frame(t)
        assert np.array_equal(drawn, old.get_frame(t))
        assert drawn.dtype == np.uint8
        assert drawn.flags["C_CONTIGUOUS"]


def test_a_layers_own_picture_cannot_be_written_through_the_frame() -> None:
    picture = _noise(9, HEIGHT, WIDTH, 3)
    frame = BoundedCompositeVideoClip(
        [ImageClip(picture, duration=1)], size=(WIDTH, HEIGHT), bg_color=(0, 0, 0)
    ).get_frame(0)
    with pytest.raises(ValueError, match="read-only"):
        frame[0, 0] = 0
    assert picture.flags.writeable


def test_no_whole_frame_is_converted_to_an_image(monkeypatch: pytest.MonkeyPatch) -> None:
    # MoviePy converts the background, every layer and the result: 25 MB each on a 4K export.
    composite = BoundedCompositeVideoClip(
        [_full(1), _transparent(2), _full(3), _transparent(4)],
        size=(WIDTH, HEIGHT),
        bg_color=(0, 0, 0),
    )
    converted: list[tuple[int, int]] = []
    from_array = Image.fromarray

    def recorded(pixels: Any, *args: Any) -> Image.Image:
        converted.append(pixels.shape[:2])
        return from_array(pixels, *args)

    monkeypatch.setattr(Image, "fromarray", recorded)
    composite.get_frame(0)
    assert converted
    assert set(converted) == {(40, 60)}


class _Video:
    """A picture that differs at every instant, counting how often it is read and drawn."""

    def __init__(self, seed: int) -> None:
        self.read: list[float] = []
        self.drawn: list[float] = []
        self._seed = seed

    def layer(self) -> Any:
        def frame(t: float) -> np.ndarray:
            self.drawn.append(t)
            return _noise(self._seed + round(t * FPS), HEIGHT, WIDTH, 3)

        clip = VideoClip(frame).with_duration(1)
        self.drawn.clear()
        return reads_only(clip, self.read.append)


def test_a_video_wholly_under_an_opaque_layer_is_read_but_not_drawn() -> None:
    hidden, shown = _Video(20), _Video(60)
    layers = [
        hidden.layer().with_start(0.25),
        _transparent(2),
        shown.layer().with_start(0.5).with_position("center"),
        _transparent(3),
    ]
    old = CompositeVideoClip(layers, size=(WIDTH, HEIGHT), bg_color=(0, 0, 0))
    new = BoundedCompositeVideoClip(layers, size=(WIDTH, HEIGHT), bg_color=(0, 0, 0))
    expected = [old.get_frame(t) for t in (0.25, 0.75)]
    hidden.drawn.clear()
    shown.drawn.clear()

    assert np.array_equal(new.get_frame(0.25), expected[0])
    assert (hidden.drawn, hidden.read) == ([0.0], [])
    assert np.array_equal(new.get_frame(0.75), expected[1])
    # Read at its own time, so its decoder is where it would be; the cover is drawn once.
    assert (hidden.drawn, hidden.read) == ([0.0], [0.5])
    assert (shown.drawn, shown.read) == ([0.25], [])


@pytest.mark.parametrize(
    "cover",
    [
        _transparent(2, HEIGHT, WIDTH),
        ImageClip(_noise(4, HEIGHT, WIDTH - 1, 3), duration=1),
        _full(5).with_position((1, 0)),
        VideoClip(lambda _t: _noise(6, HEIGHT, WIDTH, 4)).with_duration(1),
    ],
    ids=["masked", "narrower", "shifted", "its own alpha"],
)
def test_a_layer_that_lets_anything_through_hides_nothing(cover: Any) -> None:
    beneath = _Video(20)
    layers = [beneath.layer(), cover]
    old = CompositeVideoClip(layers, size=(WIDTH, HEIGHT), bg_color=(0, 0, 0))
    new = BoundedCompositeVideoClip(layers, size=(WIDTH, HEIGHT), bg_color=(0, 0, 0))
    assert np.array_equal(new.get_frame(0.5), old.get_frame(0.5))
    assert beneath.read == []


# --- Burned captions join the picture's own stack ------------------------------------------------


@pytest.fixture(scope="module")
def media(ffmpeg_bin: str, tmp_path_factory: pytest.TempPathFactory) -> Path:
    base = tmp_path_factory.mktemp("captioned")
    for name, source in (("talk", f"testsrc2=s={WIDTH}x{HEIGHT}"), ("roll", "testsrc=s=160x90")):
        subprocess.run(
            [
                *(ffmpeg_bin, "-y", "-f", "lavfi", "-i", f"{source}:r={FPS}:d=3"),
                *("-c:v", "libx264", "-pix_fmt", "yuv420p", str(base / f"{name}.mp4")),
            ],
            check=True,
            capture_output=True,
        )
    return base


def _clip(name: str, track: str, asset: str, start: float, end: float, **extra: Any) -> Any:
    timing = {"start": start, "end": end, "sourceStart": 0.0, "sourceEnd": end - start}
    return {
        **{"id": name, "assetId": asset, "trackId": track, **timing},
        **{"effects": [], "keyframes": [], **extra},
    }


def _captioned_project(with_effect_layer: bool) -> Project:
    """A graded shot, a zooming b-roll shot over it, and captions, one past the picture's end."""
    grade = {"id": "g", "type": "color_grade", "params": {"exposure": 0.2}, "keyframes": []}
    zoom = [
        {"id": f"z{t}", "property": "scale", "time": t, "value": value}
        for t, value in ((0.0, 0.5), (1.0, 1.4))
    ]
    captions = [
        _clip("one", "c", "__caption__", 0.1, 0.9, captionCue={"text": "first line"}),
        _clip("two", "c", "__caption__", 1.5, 2.5, captionCue={"text": "past the end"}),
    ]
    shots = [_clip("shot", "v", "talk", 0.0, 2.0, effects=[grade])]
    cutaways = [_clip("cutaway", "b", "roll", 0.5, 1.5, keyframes=zoom)]
    look = {
        **{"id": "look", "effectId": "vignette", "kind": "vignette", "trackId": "fx"},
        **{"start": 0.0, "end": 2.0, "params": {}, "intensity": 1.0},
    }
    effect_track = {"id": "fx", "type": "effect", "clips": [], "effectLayers": [look]}
    document = {
        **{"schemaVersion": SCHEMA_VERSION, "id": "p", "name": "p", "version": 1, "fps": FPS},
        "resolution": {"width": WIDTH, "height": HEIGHT},
        "assets": [
            {"id": name, "path": f"{name}.mp4", "kind": "video", "durationSeconds": 3}
            for name in ("talk", "roll")
        ],
        "timeline": {
            "tracks": [
                {"id": "c", "type": "caption", "clips": captions},
                *([effect_track] if with_effect_layer else []),
                {"id": "b", "type": "video", "clips": cutaways},
                {"id": "v", "type": "video", "clips": shots},
            ]
        },
        **{"folders": [], "transcript": [], "markers": [], "aiMemory": {}, "history": []},
    }
    return Project.model_validate(document)


@pytest.mark.parametrize("with_effect_layer", [False, True], ids=["plain", "effect-layer"])
def test_captions_burn_onto_the_picture_as_a_second_composite_would(
    media: Path, with_effect_layer: bool
) -> None:
    project = _captioned_project(with_effect_layer)
    index = index_assets([asset.model_dump(by_alias=True) for asset in project.assets], media)
    preset = ExportPreset(id="t", label="t", width=WIDTH, height=HEIGHT, fps=FPS)
    picture = compile_timeline(project, index, preset)
    burned = compile_timeline(project, index, preset, burn_captions=True)
    captions = [caption.picture for caption in _caption_layers(project, (WIDTH, HEIGHT))]
    nested = CompositeVideoClip([picture, *captions], size=(WIDTH, HEIGHT), bg_color=(0, 0, 0))
    try:
        assert burned.duration == nested.duration == 2.5
        times = (0.0, 0.2, 0.6, 1.2, 1.6, 59 / FPS, 2.0, 2.2)
        for t in times:
            assert np.array_equal(burned.get_frame(t), nested.get_frame(t)), f"frame at {t} s"
        # Not vacuous: the captions are really on the picture, and past its end on black.
        assert not np.array_equal(burned.get_frame(1.6), picture.get_frame(1.6))
        assert burned.get_frame(2.2).any()
    finally:
        close_clip_tree(burned)
        close_clip_tree(nested)
