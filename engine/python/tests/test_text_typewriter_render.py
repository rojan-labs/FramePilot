"""A text overlay typing itself in, as the export draws it (schema v28, #152).

``test_text_reveal.py`` holds which characters are on screen when; these hold the picture: the
letters still to come leave the layout alone, the finished text is pixel for pixel the overlay
without a reveal, and the raster is drawn once per character and never again after the last.
"""

from __future__ import annotations

import io
from itertools import pairwise
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from framepilot_engine.media.assets import index_assets
from framepilot_engine.render import compiler
from framepilot_engine.render.compiler import compile_timeline
from framepilot_engine.render.frame_grab import grab_frame
from framepilot_engine.render.presets import ExportPreset
from framepilot_engine.render.text_overlay import (
    TextOverlayRaster,
    rasterize_text_overlay_layers,
)
from framepilot_engine.timeline.models import Project

WIDTH, HEIGHT = 640, 360
FPS = 30
TEXT = "Type it\nout now"
CHARACTERS = 12
PLAIN: dict[str, Any] = {"fontSizePercent": 14, "color": "#ff0000"}
LOOKS: dict[str, dict[str, Any]] = {
    "plain": PLAIN,
    "plain on a chip": {**PLAIN, "background": "#0000ff"},
    "typography": {
        **PLAIN,
        "fontFamily": "Anton",
        "align": "right",
        "typography": {"textTransform": "uppercase", "outlineColor": "#000000", "outlineWidth": 1},
    },
    "lockup": {
        **PLAIN,
        "fontFamily": "Anton",
        "typography": {
            "lines": [{"fontFamily": "Montserrat", "scale": 0.5, "letterSpacing": 0.3}, {}]
        },
    },
    "frosted chip": {
        **PLAIN,
        "background": "#ffffff40",
        "typography": {"background": {"blur": 0.4, "paddingX": 0.4, "paddingY": 0.2}},
    },
}


def _raster(params: dict[str, Any], revealed: int | None, **extra: Any) -> TextOverlayRaster:
    return rasterize_text_overlay_layers(TEXT, params, WIDTH, HEIGHT, revealed=revealed, **extra)


def _reds(image: np.ndarray) -> np.ndarray:
    """Where the letters are: strongly red pixels, opaque enough to see."""
    pixels = image.astype(np.int16)
    mask: np.ndarray = (pixels[..., 0] > 150) & (pixels[..., 2] < 90)
    return mask & (pixels[..., 3] > 128) if image.shape[-1] == 4 else mask


@pytest.mark.parametrize("look", LOOKS)
def test_the_layout_never_moves_while_it_types(look: str) -> None:
    whole = _raster(LOOKS[look], None)
    final = _reds(whole.image)
    typed = [_raster(LOOKS[look], count) for count in range(CHARACTERS + 1)]
    ink = [int(_reds(raster.image).sum()) for raster in typed]
    assert ink[0] == 0
    # Every character adds letters, and each lands where the finished text has it.
    assert all(later > earlier for earlier, later in pairwise(ink)), ink
    for raster in typed:
        assert raster.image.shape == whole.image.shape
        assert not np.any(_reds(raster.image) & ~final)
    assert np.array_equal(typed[-1].image, whole.image)


def test_the_chip_and_its_frost_are_whole_from_the_first_frame() -> None:
    whole = _raster(LOOKS["frosted chip"], None)
    first = _raster(LOOKS["frosted chip"], 0)
    assert whole.backdrop is not None and first.backdrop is not None
    assert np.array_equal(first.backdrop, whole.backdrop)
    assert first.backdrop_sigma_px == whole.backdrop_sigma_px
    chip = _raster(LOOKS["plain on a chip"], 0).image
    assert np.all(chip == (0, 0, 255, 255))


def test_a_turning_text_keeps_its_square_while_it_types() -> None:
    whole = _raster(PLAIN, None, rotates=True).image
    typed = _raster(PLAIN, 4, rotates=True).image
    assert typed.shape == whole.shape
    assert typed.shape[0] == typed.shape[1]


# --- the export ------------------------------------------------------------------------------


def _project(params: dict[str, Any], reveal: float | None, **clip: Any) -> Project:
    text = {
        "id": "t1__text",
        "type": "text",
        "params": {
            "text": TEXT,
            **params,
            **(
                {}
                if reveal is None
                else {"reveal": {"kind": "typewriter", "durationSeconds": reveal}}
            ),
        },
    }
    extra = clip.pop("effects", [])
    overlay = {
        "id": "t1",
        "assetId": "__text__",
        "trackId": "top",
        "start": 0.5,
        "end": 3.5,
        "sourceStart": 0.0,
        "sourceEnd": 3.0,
        "effects": [text, *extra],
        **clip,
    }
    background = {
        "id": "b",
        "assetId": "bg",
        "trackId": "v",
        "start": 0.0,
        "end": 4.0,
        "sourceStart": 0.0,
        "sourceEnd": 4.0,
    }
    return Project.model_validate(
        {
            "id": "p",
            "name": "p",
            "fps": FPS,
            "resolution": {"width": WIDTH, "height": HEIGHT},
            "assets": [
                {
                    "id": "bg",
                    "path": "bg.png",
                    "kind": "image",
                    "media": {"width": WIDTH, "height": HEIGHT},
                }
            ],
            "timeline": {
                "tracks": [
                    {"id": "top", "type": "overlay", "clips": [overlay]},
                    {"id": "v", "type": "video", "clips": [background]},
                ]
            },
        }
    )


@pytest.fixture
def media(tmp_path: Path) -> Path:
    ramp = np.linspace(0, 200, WIDTH, dtype=np.uint8)
    Image.fromarray(np.repeat(np.tile(ramp, (HEIGHT, 1))[..., None], 3, axis=2)).save(
        tmp_path / "bg.png"
    )
    return tmp_path


def _frame(project: Project, base: Path, t: float) -> np.ndarray:
    grabbed = grab_frame(project, base, t, image_format="png", lossless=True)
    return np.asarray(Image.open(io.BytesIO(grabbed.data)).convert("RGB"))


EDGE_STYLE = {
    "id": "t1__outline",
    "type": "edge_style",
    "params": {"kind": "stroke", "widthPx": 4, "red": 0, "green": 0, "blue": 255},
}
FADE_OUT = {
    "id": "t1__out",
    "type": "transition_out",
    "params": {"kind": "fade", "durationSeconds": 0.5},
}
GROW = [
    {"id": "k0", "time": 0.0, "property": "scale", "value": 0.8, "easing": "linear"},
    {"id": "k1", "time": 3.0, "property": "scale", "value": 1.2, "easing": "linear"},
]
DIM = [{"id": "o0", "time": 0.0, "property": "opacity", "value": 0.5, "easing": "linear"}]


@pytest.mark.parametrize(
    ("look", "clip"),
    [
        ("plain", {}),
        ("typography", {"effects": [EDGE_STYLE]}),
        ("lockup", {"keyframes": GROW}),
        ("frosted chip", {"effects": [FADE_OUT]}),
        ("plain on a chip", {"keyframes": DIM}),
    ],
    ids=["plain", "outlined", "growing lockup", "frosted, fading out", "half see-through"],
)
def test_the_finished_text_is_the_overlay_without_a_reveal(
    media: Path, look: str, clip: dict[str, Any]
) -> None:
    typed = _project(LOOKS[look], 1.0, **clip)
    still = _project(LOOKS[look], None, **clip)
    # Typing from 0.5 s to 1.5 s: part-way it is another picture, from its end the same one.
    assert not np.array_equal(_frame(typed, media, 1.0), _frame(still, media, 1.0))
    for t in (1.5, 2.0, 3.3):
        assert np.array_equal(_frame(typed, media, t), _frame(still, media, t)), t


def test_the_letters_appear_over_the_reveal(media: Path) -> None:
    project = _project(PLAIN, 1.0)
    ink = [int(_reds(_frame(project, media, 0.5 + k / 10)).sum()) for k in range(11)]
    assert ink[0] == 0
    assert all(later > earlier for earlier, later in pairwise(ink)), ink


def test_an_outline_follows_the_letters_as_they_appear(media: Path) -> None:
    """The outline is traced from the text's own shape, which a reveal changes."""
    project = _project(PLAIN, 1.0, effects=[EDGE_STYLE])

    def blues(t: float) -> int:
        frame = _frame(project, media, t).astype(np.int16)
        return int(((frame[..., 2] > 200) & (frame[..., 0] < 60)).sum())

    assert blues(0.5) == 0
    assert 0 < blues(0.8) < blues(1.2) < blues(2.0)


def test_a_reveal_longer_than_half_the_clip_ends_at_the_half(media: Path) -> None:
    long, still = _project(PLAIN, 30.0), _project(PLAIN, None)
    assert not np.array_equal(_frame(long, media, 1.8), _frame(still, media, 1.8))
    assert np.array_equal(_frame(long, media, 2.0), _frame(still, media, 2.0))


def _composition(project: Project, media: Path) -> Any:
    assets = index_assets([asset.model_dump(by_alias=True) for asset in project.assets], media)
    preset = ExportPreset(id="small", label="Small", width=WIDTH, height=HEIGHT, fps=FPS)
    return compile_timeline(project, assets, preset)


@pytest.mark.parametrize(
    "clip",
    [{"effects": [EDGE_STYLE]}, {"keyframes": DIM}, {"effects": [EDGE_STYLE], "keyframes": GROW}],
    ids=["outlined", "half see-through", "outlined and growing"],
)
def test_an_export_reads_the_typing_in_order_and_shows_each_frame_as_it_is(
    media: Path, clip: dict[str, Any]
) -> None:
    """Nothing the export keeps between frames may hold an earlier letter's picture."""
    project = _project(PLAIN, 1.0, **clip)
    exporting = _composition(project, media)
    for t in (0.5, 0.7, 0.72, 1.0, 1.3, 1.5, 2.0, 0.9):
        alone = _composition(project, media).get_frame(t)
        assert np.array_equal(exporting.get_frame(t), alone), t


def _drawn_rasters(project: Project, media: Path, monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The rasters a whole export of ``project`` draws for its text, in order."""
    counts: list[Any] = []

    def spy(*args: Any, **kwargs: Any) -> TextOverlayRaster:
        counts.append(kwargs.get("revealed"))
        return rasterize_text_overlay_layers(*args, **kwargs)

    monkeypatch.setattr(compiler, "rasterize_text_overlay_layers", spy)
    composition = _composition(project, media)
    for frame in range(4 * FPS):
        composition.get_frame(frame / FPS)
    return counts


def test_each_character_is_drawn_once_and_nothing_after_the_last(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    counts = _drawn_rasters(_project(PLAIN, 1.0), media, monkeypatch)
    # The finished text, then one raster for each state of the typing: 0 to 11 of 12 letters.
    assert counts == [None, *range(CHARACTERS)]


def test_a_text_without_a_reveal_is_still_drawn_once(
    media: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert _drawn_rasters(_project(PLAIN, None), media, monkeypatch) == [None]
