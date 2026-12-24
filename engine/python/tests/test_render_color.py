"""Tests for deterministic color grading + .cube LUT (PRD §6.7, plan Phase 6)."""

from __future__ import annotations

from functools import partial
from typing import Any

import numpy as np
import pytest

from framepilot_engine.render import color
from framepilot_engine.render.color import (
    ColorGrade,
    CubeLut,
    apply_color_grade,
    apply_lut,
    color_grade_from_params,
    parse_cube_lut,
)
from framepilot_engine.render.frame_plan import picture_effects
from framepilot_engine.render.mask_stack import masked_pixels, mix_by_alpha
from framepilot_engine.timeline.models import Clip

W, H = 8, 8


def _solid(r: int, g: int, b: int) -> np.ndarray:
    frame = np.zeros((H, W, 3), dtype=np.uint8)
    frame[..., 0] = r
    frame[..., 1] = g
    frame[..., 2] = b
    return frame


# --- ColorGrade construction -------------------------------------------------


def test_identity_grade_is_a_noop() -> None:
    grade = ColorGrade()
    assert grade.is_identity
    frame = _solid(100, 120, 140)
    out = apply_color_grade(frame, grade)
    assert out is frame  # untouched fast-path


def test_from_params_reads_signed_offsets_and_defaults() -> None:
    grade = color_grade_from_params({"temperature": 0.2, "saturation": 0.1})
    assert grade.temperature == pytest.approx(0.2)
    assert grade.saturation == pytest.approx(0.1)
    assert grade.exposure == 0.0 and grade.contrast == 0.0  # unspecified → identity


def test_from_params_ignores_non_numeric() -> None:
    grade = color_grade_from_params({"exposure": None, "contrast": "nope"})
    assert grade.is_identity


# --- parametric grade behavior ----------------------------------------------


def test_bw_grade_desaturates_to_equal_channels() -> None:
    out = apply_color_grade(_solid(200, 100, 50), ColorGrade(saturation=-1.0))
    r, g, b = (int(out[0, 0, c]) for c in range(3))
    assert r == g == b  # fully desaturated → gray


def test_warm_temperature_raises_red_lowers_blue() -> None:
    base = _solid(120, 120, 120)
    out = apply_color_grade(base, ColorGrade(temperature=0.3))
    assert int(out[0, 0, 0]) > 120  # red up
    assert int(out[0, 0, 2]) < 120  # blue down


def test_tint_pushes_green() -> None:
    out = apply_color_grade(_solid(120, 120, 120), ColorGrade(tint=0.3))
    assert int(out[0, 0, 1]) > 120


def test_exposure_brightens() -> None:
    out = apply_color_grade(_solid(80, 80, 80), ColorGrade(exposure=0.5))
    assert int(out[0, 0, 0]) > 80


def test_contrast_pushes_away_from_mid_gray() -> None:
    dark = apply_color_grade(_solid(60, 60, 60), ColorGrade(contrast=0.5))
    bright = apply_color_grade(_solid(200, 200, 200), ColorGrade(contrast=0.5))
    assert int(dark[0, 0, 0]) < 60  # below mid → darker
    assert int(bright[0, 0, 0]) > 200  # above mid → brighter


def test_shadows_lift_darks_more_than_brights() -> None:
    grade = ColorGrade(shadows=0.5)
    dark = apply_color_grade(_solid(20, 20, 20), grade)
    bright = apply_color_grade(_solid(230, 230, 230), grade)
    assert int(dark[0, 0, 0]) - 20 > int(bright[0, 0, 0]) - 230


def test_highlights_lift_brights_more_than_darks() -> None:
    grade = ColorGrade(highlights=0.3)
    dark = apply_color_grade(_solid(20, 20, 20), grade)
    bright = apply_color_grade(_solid(200, 200, 200), grade)
    assert int(bright[0, 0, 0]) - 200 > int(dark[0, 0, 0]) - 20


def test_output_is_clamped_uint8() -> None:
    out = apply_color_grade(_solid(250, 250, 250), ColorGrade(exposure=2.0))
    assert out.dtype == np.uint8
    assert int(out.max()) == 255  # clamped, no overflow


# --- .cube LUT ---------------------------------------------------------------


def _identity_cube(size: int = 2) -> str:
    lines = [f"LUT_3D_SIZE {size}"]
    denom = size - 1
    # Red fastest, then green, then blue (per spec).
    for b in range(size):
        for g in range(size):
            for r in range(size):
                lines.append(f"{r / denom} {g / denom} {b / denom}")
    return "\n".join(lines)


def test_parse_identity_cube_round_trips_colors() -> None:
    lut = parse_cube_lut(_identity_cube(2))
    assert lut.size == 2
    frame = _solid(10, 200, 130)
    out = apply_lut(frame, lut)
    # An identity LUT returns the input (within rounding for a 2-point grid that
    # is exact for the linear ramp).
    assert np.allclose(out, frame, atol=1)


def test_parse_cube_handles_comments_title_and_domain() -> None:
    text = '# a comment\nTITLE "x"\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n' + _identity_cube(2)
    lut = parse_cube_lut(text)
    assert isinstance(lut, CubeLut) and lut.size == 2


def test_invert_lut_maps_black_to_white() -> None:
    # A 2-point LUT that inverts: store 1-r, 1-g, 1-b at each node.
    lines = ["LUT_3D_SIZE 2"]
    for b in (0, 1):
        for g in (0, 1):
            for r in (0, 1):
                lines.append(f"{1 - r} {1 - g} {1 - b}")
    lut = parse_cube_lut("\n".join(lines))
    out = apply_lut(_solid(0, 0, 0), lut)
    assert int(out.min()) == 255  # black → white


def test_parse_cube_rejects_1d() -> None:
    with pytest.raises(ValueError, match="1D"):
        parse_cube_lut("LUT_1D_SIZE 16\n0 0 0\n1 1 1")


def test_parse_cube_requires_size() -> None:
    with pytest.raises(ValueError, match="LUT_3D_SIZE"):
        parse_cube_lut("0 0 0\n1 1 1")


def test_parse_cube_rejects_wrong_entry_count() -> None:
    with pytest.raises(ValueError, match="expected"):
        parse_cube_lut("LUT_3D_SIZE 2\n0 0 0\n1 1 1")


# --- The grade against its definition -------------------------------------------------------------


def _defined_grade(frame: np.ndarray, grade: ColorGrade) -> np.ndarray:
    """The grade written out whole-frame, step by step: what every faster path must reproduce."""
    luma = np.asarray((0.2126, 0.7152, 0.0722), dtype=np.float32)
    rgb = frame.astype(np.float32) / 255.0
    rgb = rgb * float(2.0**grade.exposure)
    rgb[..., 0] *= 1.0 + 0.3 * grade.temperature
    rgb[..., 2] *= 1.0 - 0.3 * grade.temperature
    rgb[..., 1] *= 1.0 + 0.3 * grade.tint
    if grade.contrast:
        rgb = (rgb - 0.5) * (1.0 + grade.contrast) + 0.5
    if grade.shadows or grade.highlights:
        lum = np.clip(np.clip(rgb, 0.0, 1.0) @ luma, 0.0, 1.0)
        delta = 0.5 * (grade.shadows * (1.0 - lum) ** 2 + grade.highlights * lum**2)
        rgb = rgb + delta[..., None]
    if grade.saturation:
        lum = (rgb @ luma)[..., None]
        rgb = lum + (rgb - lum) * (1.0 + grade.saturation)
    return np.asarray(np.round(np.clip(rgb, 0.0, 1.0) * 255.0), dtype=np.uint8)


@pytest.mark.parametrize(
    "grade",
    [
        ColorGrade(exposure=0.1, contrast=1.1),
        ColorGrade(exposure=-5.0),
        ColorGrade(exposure=5.0, contrast=-1.0),
        ColorGrade(contrast=-0.37),
        ColorGrade(temperature=0.2),
        ColorGrade(exposure=0.3, temperature=-1.0, tint=0.7, contrast=0.25),
        ColorGrade(saturation=0.3),
        ColorGrade(saturation=-1.0, tint=-0.4),
        ColorGrade(shadows=0.4, highlights=-0.6),
        ColorGrade(0.1, 0.2, 0.3, 0.15, -0.1, 0.2, -0.3),
    ],
    ids=str,
)
def test_a_grade_gives_the_bytes_of_its_definition(grade: ColorGrade) -> None:
    rng = np.random.default_rng(20261224)
    frame = rng.integers(0, 256, (64, 96, 3), dtype=np.uint8)
    # Every value of every channel, whatever the random pixels missed.
    frame[:4] = np.arange(4 * 96, dtype=np.uint16).astype(np.uint8).reshape(4, 96, 1)
    before = frame.copy()
    view_with_gaps = np.dstack([frame, frame])[:, :, :3]
    for source in (frame, view_with_gaps):
        graded = apply_color_grade(source, grade)
        assert graded.dtype == np.uint8
        assert np.array_equal(graded, _defined_grade(frame, grade))
        assert graded.flags.writeable
    assert np.array_equal(frame, before)


def test_a_grey_still_grades_by_the_same_arithmetic() -> None:
    grey = np.arange(256, dtype=np.uint8).reshape(16, 16)
    grade = ColorGrade(exposure=0.5, contrast=0.2)
    assert np.array_equal(apply_color_grade(grey, grade), _defined_grade(grey, grade))


# --- masked corrections (#159) -----------------------------------------------


def _corrected_clip(effects: list[dict[str, Any]], masks: list[dict[str, Any]]) -> Clip:
    return Clip.model_validate(
        {
            "id": "c1",
            "assetId": "a1",
            "trackId": "v1",
            "start": 0,
            "end": 4,
            "sourceStart": 0,
            "sourceEnd": 4,
            "effects": [
                {"type": "color_grade", "keyframes": [], "params": {}, **effect}
                for effect in effects
            ],
            "keyframes": [],
            "masks": [
                {
                    "kind": "rectangle",
                    "cx": 32,
                    "cy": 24,
                    "width": 64,
                    "height": 48,
                    **mask,
                }
                for mask in masks
            ],
        }
    )


def _limits(mask_id: str, effect_id: str, **over: Any) -> dict[str, Any]:
    return {"id": mask_id, "target": {"kind": "effect", "effectId": effect_id}, **over}


def test_the_primary_draws_before_the_corrections_whatever_order_they_were_written_in() -> None:
    clip = _corrected_clip(
        [{"id": "sky"}, {"id": "face"}, {"id": "primary"}],
        [_limits("m_face", "face"), _limits("m_sky", "sky")],
    )
    assert [effect.id for effect in picture_effects(clip)] == ["primary", "sky", "face"]


def test_a_correction_with_its_mask_off_keeps_its_place() -> None:
    clip = _corrected_clip(
        [{"id": "sky"}, {"id": "primary"}], [_limits("m_sky", "sky", enabled=False)]
    )
    assert [effect.id for effect in picture_effects(clip)] == ["primary", "sky"]


@pytest.mark.parametrize(
    ("params", "box"),
    [
        ({"exposure": -0.6, "highlights": -0.1}, (0, 0, 24, 64)),
        ({"exposure": 0.5}, (10, 20, 30, 41)),
        ({"saturation": -1.0}, (0, 0, 48, 64)),
        ({"exposure": 1.0}, (0, 0, 0, 0)),
    ],
)
def test_a_masked_grade_gives_the_bytes_of_grading_and_mixing_the_whole_frame(
    params: dict[str, float], box: tuple[int, int, int, int]
) -> None:
    rng = np.random.default_rng(159)
    frame = rng.integers(0, 256, size=(48, 64, 3), dtype=np.uint8)
    alpha = np.zeros((48, 64), dtype=np.float64)
    top, left, bottom, right = box
    alpha[top:bottom, left:right] = rng.random((bottom - top, right - left))
    apply = partial(apply_color_grade, grade=color_grade_from_params(params))
    untouched = frame.copy()
    got = masked_pixels(frame, apply, alpha)
    np.testing.assert_array_equal(got, mix_by_alpha(frame, apply(frame), alpha))
    np.testing.assert_array_equal(frame, untouched)


# --- Large frames are graded in strips ---------------------------------------


@pytest.mark.parametrize("shape", [(1080, 1920, 3), (719, 1283, 3)])
def test_a_large_frame_is_graded_in_strips_to_the_same_bytes(shape: tuple[int, ...]) -> None:
    frame = np.random.default_rng(11).integers(0, 256, shape, dtype=np.uint8)
    grade = ColorGrade(exposure=0.2, tint=0.1, contrast=0.1, shadows=0.3, saturation=0.4)
    np.testing.assert_array_equal(apply_color_grade(frame, grade), color._graded(frame, grade))
    lut = parse_cube_lut(_identity_cube(5))
    table = np.random.default_rng(12).random(lut.table.shape, dtype=np.float32)
    lut = color.CubeLut(size=lut.size, table=table)
    np.testing.assert_array_equal(apply_lut(frame, lut), color._looked_up(frame, lut))
