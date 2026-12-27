"""A small layer's transition is cut by the frame's edge, never by the layer's own box.

A title that starts larger than it ends used to lose its outer letters at the edge of the raster it
rests in. These place one small solid layer in a larger frame and look at the whole frame.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest
from moviepy import ImageClip
from PIL import Image

from framepilot_engine.render.bounded_composite import compose_layer_on
from framepilot_engine.render.compiler import (
    _apply_transitions,
    _place_video_clip,
    _place_with_transitions,
)
from framepilot_engine.render.frame_plan import legacy_transition, uses_legacy_transition_path
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.timeline.models import Clip

FRAME = (240, 160)
LAYER = (80, 48)
#: Off centre, so a pass measured from the frame instead of the layer shows.
CENTRE = (100.0, 70.0)
BOX = (60, 46, 140, 94)
SECONDS = 4.0
RAMP = 1.0


def _clip(kind: str, role: str = "in", **params: Any) -> Clip:
    effect: dict[str, Any] = {
        "id": "fx",
        "type": "transition" if role == "in" else "transition_out",
        "params": {
            "kind": kind,
            "durationSeconds": RAMP,
            "easing": "linear",
            "alignment": "start" if role == "in" else "end",
            **params,
        },
        "keyframes": [],
    }
    return Clip.model_validate(
        {
            "id": "title",
            "assetId": "png",
            "trackId": "o1",
            "start": 0,
            "end": SECONDS,
            "sourceStart": 0,
            "sourceEnd": SECONDS,
            "effects": [effect],
            "keyframes": [],
        }
    )


def _placed(clip: Clip, size: tuple[int, int] = LAYER) -> Any:
    white = np.full((size[1], size[0], 4), 255, dtype=np.uint8)
    return _place_with_transitions(
        ImageClip(white, transparent=True).with_duration(SECONDS),
        clip,
        FRAME,
        legacy_transition(clip),
        uses_legacy_transition_path(clip),
        fit_to_frame=False,
        centre=CENTRE if size == LAYER else (FRAME[0] / 2, FRAME[1] / 2),
        still=True,
        project_size=None,
    )


def _shown(clip: Clip, t: float) -> np.ndarray:
    """How much of the layer shows at each pixel of the frame, 0 to 1."""
    placed = _placed(clip)
    try:
        frame = compose_layer_on(placed, Image.new("RGBA", FRAME, (0, 0, 0, 255)), t)
        return np.asarray(np.asarray(frame.convert("L")) / 255.0)
    finally:
        close_clip_tree(placed)


def _bounds(shown: np.ndarray) -> tuple[int, int, int, int]:
    rows, columns = np.nonzero(shown > 0.5)
    left, top = int(np.min(columns)), int(np.min(rows))
    return left, top, int(np.max(columns)) + 1, int(np.max(rows)) + 1


@pytest.mark.parametrize("role", ["in", "out"])
def test_a_zoom_from_larger_grows_about_the_layer_past_its_box(role: str) -> None:
    clip = _clip("punch-zoom", role, scaleFrom=2.0, intensity=1.0)
    t = 0.5 * RAMP if role == "in" else SECONDS - 0.5 * RAMP
    # Half way from 2x to 1x: 1.5 times the box, about the layer's own centre.
    left, top, right, bottom = _bounds(_shown(clip, t))
    assert (left, top, right, bottom) == pytest.approx((40, 34, 160, 106), abs=2)


def test_a_layer_grown_past_the_frame_is_cut_by_the_frame_alone() -> None:
    shown = _shown(_clip("punch-zoom", scaleFrom=4.0, intensity=1.0), 0.0)
    assert shown.min() > 0.99


def test_a_slide_arrives_from_off_the_frame() -> None:
    clip = _clip("slide-left")
    assert _shown(clip, 0.0).max() == 0.0
    widths = []
    for t in (0.4, 0.6, 0.99):
        left, top, right, bottom = _bounds(_shown(clip, t))
        assert (top, bottom) == pytest.approx((BOX[1], BOX[3]), abs=1)
        assert left == pytest.approx(BOX[0] + (1.0 - t) * FRAME[0], abs=2)
        widths.append(right - left)
    assert widths[-1] == pytest.approx(LAYER[0], abs=1)


@pytest.mark.parametrize("kind", ["blur", "motion-blur", "spin", "stretch", "mosaic"])
def test_what_a_pass_draws_beyond_the_box_is_not_cut_at_it(kind: str) -> None:
    shown = _shown(_clip(kind), 0.1)
    left, top, right, bottom = BOX
    outside = shown.copy()
    outside[top:bottom, left:right] = 0.0
    assert outside.max() > 0.1


def test_blocks_larger_than_the_layer_keep_their_whole_spill() -> None:
    # 50 px blocks on a layer 80 x 48: the second across starts inside it and ends 20 px beyond.
    clip = _clip("mosaic", blockPx=62.5)
    assert _bounds(_shown(clip, 0.2))[2] == pytest.approx(BOX[0] + 100, abs=1)


@pytest.mark.parametrize("kind", ["punch-zoom", "spin", "blur", "wipe-left"])
def test_outside_its_transition_the_layer_costs_and_shows_what_it_always_did(kind: str) -> None:
    placed = _placed(_clip(kind))
    try:
        assert placed.get_frame(RAMP + 0.1).shape == (LAYER[1], LAYER[0], 3)
        assert np.asarray(placed.mask.get_frame(RAMP + 0.1)).min() == 1.0
    finally:
        close_clip_tree(placed)


def test_the_room_is_what_the_pass_reaches_not_the_frame() -> None:
    placed = _placed(_clip("camera-shake"))
    try:
        height, width = placed.get_frame(0.5).shape[:2]
        assert width < LAYER[0] + 60
        assert height < LAYER[1] + 60
    finally:
        close_clip_tree(placed)


@pytest.mark.parametrize("kind", ["punch-zoom", "slide-left", "motion-blur", "blur", "ripple"])
def test_a_picture_that_fills_the_frame_is_drawn_as_before(kind: str) -> None:
    clip = _clip(kind)
    pixels = np.random.default_rng(3).integers(0, 256, (FRAME[1], FRAME[0], 3), dtype=np.uint8)
    transition, use_legacy = legacy_transition(clip), uses_legacy_transition_path(clip)
    source = ImageClip(pixels).with_duration(SECONDS)
    placement: dict[str, Any] = {"still": True, "project_size": None}
    now = _place_with_transitions(source, clip, FRAME, transition, use_legacy, **placement)
    before = _place_video_clip(
        _apply_transitions(source, clip, transition, use_legacy),
        clip,
        FRAME,
        transition,
        **placement,
    )
    for t in (0.0, 0.3, 0.8, 2.0):
        frames = [
            np.asarray(compose_layer_on(c, Image.new("RGBA", FRAME, (0, 0, 0, 255)), t))
            for c in (now, before)
        ]
        assert np.array_equal(frames[0], frames[1])
