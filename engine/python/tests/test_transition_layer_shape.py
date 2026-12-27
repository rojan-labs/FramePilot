"""A layer's own shape goes through a transition exactly as its colour does.

A title zooming in used to leave a full-size black copy of its letters standing around it: the pass
scaled the colour, and the letters' coverage stayed where it was. Every registered pass is held to
the same three properties here, because any one that reads the picture from elsewhere can do it.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest
from moviepy import ImageClip

from framepilot_engine.render import transition_passes as passes
from framepilot_engine.render import transitions
from framepilot_engine.render.compiler import _apply_transitions
from framepilot_engine.render.frame_plan import legacy_transition, uses_legacy_transition_path
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.render.transition_catalog import load_catalog
from framepilot_engine.timeline.models import Clip

SIZE = (96, 64)
SECONDS = 4.0
RAMP = 1.0
INK = (0.9, 0.7, 0.2)
PROGRESS = (0.1, 0.35, 0.6, 0.85, 1.0)
VISIBLE = 1.0 / 255.0

KINDS = sorted(load_catalog().transitions)


def _coverage() -> np.ndarray:
    """A letter-like ring with a hole, a soft shadow beside it, and clear space all round."""
    width, height = SIZE
    ys, xs = np.meshgrid(np.arange(height), np.arange(width), indexing="ij")
    radius = np.hypot(xs - 44, ys - 32)
    ring = np.clip(18.5 - radius, 0, 1) * np.clip(radius - 8.5, 0, 1)
    shadow = 0.4 * np.clip(1 - np.hypot(xs - 62, ys - 38) / 16, 0, 1)
    return np.asarray(np.maximum(ring, shadow), dtype=np.float64)


def _painted(coverage: np.ndarray, hidden: tuple[float, float, float]) -> np.ndarray:
    """The ink where the layer shows, ``hidden`` behind its fully transparent pixels."""
    shown = coverage[..., None] > 0
    return np.where(shown, np.array(INK), np.array(hidden)).astype(np.float32)


def _resolve(kind: str, **params: Any) -> transitions.Transition:
    resolved = transitions.resolve_transition({"kind": kind, "durationSeconds": RAMP, **params})
    assert resolved is not None
    return resolved


@pytest.mark.parametrize("kind", KINDS)
def test_no_pass_shows_the_colour_behind_transparent_pixels(kind: str) -> None:
    coverage = _coverage()
    for progress in PROGRESS:
        drawn = []
        for hidden in ((0.0, 0.0, 0.0), (1.0, 0.0, 1.0)):
            rgb, alpha = passes.apply_transition_to_frame(
                _painted(coverage, hidden), _resolve(kind), progress, coverage
            )
            drawn.append(rgb * alpha[..., None])
        assert np.abs(drawn[0] - drawn[1]).max() < VISIBLE / 2, progress


@pytest.mark.parametrize("kind", KINDS)
def test_the_shape_lands_where_the_pass_puts_the_picture(kind: str) -> None:
    # The coverage painted as an opaque grey picture shows where the pass moves each pixel. Shading
    # would darken that picture, which says nothing about where it is.
    transition = _resolve(kind, shade=0)
    coverage = _coverage()
    painted = _painted(coverage, (0.0, 0.0, 0.0))
    for progress in PROGRESS:
        _, alpha = passes.apply_transition_to_frame(painted, transition, progress, coverage)
        if transition.render_kind in passes.RESAMPLING_KINDS:
            grey = np.repeat(coverage[..., None], 3, axis=-1).astype(np.float32)
            moved, reveal = passes.apply_transition_to_frame(grey, transition, progress)
            expected = moved.max(axis=-1) * reveal
        else:
            _, reveal = passes.apply_transition_to_frame(painted, transition, progress)
            expected = coverage * reveal
        assert np.abs(alpha - expected).max() < VISIBLE / 2, progress


@pytest.mark.parametrize("kind", KINDS)
def test_a_layer_opaque_everywhere_is_drawn_as_an_opaque_frame(kind: str) -> None:
    rng = np.random.default_rng(7)
    frame = rng.random((SIZE[1], SIZE[0], 3), dtype=np.float32)
    for progress in PROGRESS:
        rgb, alpha = passes.apply_transition_to_frame(frame, _resolve(kind), progress)
        layer_rgb, layer_alpha = passes.apply_transition_to_frame(
            frame, _resolve(kind), progress, np.ones(frame.shape[:2])
        )
        assert np.array_equal(rgb, layer_rgb)
        assert np.array_equal(alpha, layer_alpha)


def _clip(role: str, kind: str) -> Clip:
    effect: dict[str, Any] = {
        "id": "fx",
        "type": "transition" if role == "in" else "transition_out",
        "params": {
            "kind": kind,
            "durationSeconds": RAMP,
            "easing": "linear",
            "alignment": "start" if role == "in" else "end",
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


def _drawn(clip: Clip, t: float) -> tuple[np.ndarray, np.ndarray]:
    """The layer as the compiler hands it to placement: ``(rgb, alpha)`` in ``[0, 1]``."""
    coverage = _coverage()
    raster = np.dstack((_painted(coverage, (0.0, 0.0, 0.0)), coverage))
    layer = ImageClip((raster * 255).round().astype(np.uint8), transparent=True)
    rendered = _apply_transitions(
        layer.with_duration(SECONDS),
        clip,
        legacy_transition(clip),
        uses_legacy_transition_path(clip),
    )
    try:
        return rendered.get_frame(t) / 255.0, np.asarray(rendered.mask.get_frame(t))
    finally:
        close_clip_tree(rendered)


@pytest.mark.parametrize(
    ("role", "kind"),
    [("in", "blur")]
    + [
        (role, k)
        for role in ("in", "out")
        for k in ("zoom-out", "slide-left", "spin", "motion-blur")
    ],
)
def test_a_compiled_title_is_its_own_colour_wherever_it_shows(role: str, kind: str) -> None:
    t = 0.4 * RAMP if role == "in" else SECONDS - 0.4 * RAMP
    rgb, alpha = _drawn(_clip(role, kind), t)
    at_rest = _coverage()
    assert np.abs(alpha - at_rest).max() > 0.2, "the shape did not move"
    solid = alpha > 0.1
    assert solid.any()
    assert np.abs(rgb[solid] - np.array(INK)).max() < 0.06
