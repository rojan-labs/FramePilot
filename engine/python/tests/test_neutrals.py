"""What the greys of a shot say about its light, whatever its subject is (ADR 0220)."""

from __future__ import annotations

import numpy as np
import numpy.typing as npt
import pytest

from framepilot_engine.analysis.neutrals import NeutralReading, read_neutrals
from framepilot_engine.render.color import ColorGrade, apply_color_grade

Frame = npt.NDArray[np.uint8]

GRAVEL = (118, 118, 118)
CLOUD = (205, 205, 205)
BLACK_SAND = (40, 40, 40)
MOSS = (96, 130, 40)
SUNSET = (240, 150, 70)
SKY = (120, 160, 225)
SOIL = (112, 88, 66)


def _shot(*bands: tuple[tuple[int, int, int], int]) -> Frame:
    """Bands of colour top to bottom, each this many rows deep, with a sensor's grain."""
    rows = np.concatenate([np.full((depth, 160, 3), colour, float) for colour, depth in bands])
    grain = np.random.default_rng(7).normal(0, 2.0, rows.shape)
    return np.asarray(np.clip(rows + grain, 0, 255), dtype=np.uint8)


def _zones(frame: Frame) -> dict[str, NeutralReading]:
    return {reading.zone: reading for reading in read_neutrals([frame])}


def test_a_balanced_grey_reads_as_grey_beside_a_large_coloured_subject() -> None:
    zones = _zones(_shot((MOSS, 70), (GRAVEL, 20)))
    assert set(zones) == {"mids"}
    assert zones["mids"].warmth == pytest.approx(0, abs=0.01)
    assert zones["mids"].green_magenta == pytest.approx(0, abs=0.01)
    assert zones["mids"].coverage == pytest.approx(20 / 90, abs=0.03)


def test_a_magenta_cast_is_seen_in_the_gravel_the_moss_would_cancel() -> None:
    cast = apply_color_grade(_shot((MOSS, 70), (GRAVEL, 20)), ColorGrade(tint=-0.2))
    assert _zones(cast)["mids"].green_magenta > 0.02


def test_one_cast_reads_the_same_in_every_zone() -> None:
    """White balance multiplies light, so the reading is of the light and not of the brightness."""
    balanced = _shot((BLACK_SAND, 30), (GRAVEL, 30), (CLOUD, 30))
    zones = _zones(apply_color_grade(balanced, ColorGrade(temperature=0.1)))
    assert set(zones) == {"shadows", "mids", "highlights"}
    for reading in zones.values():
        assert reading.warmth == pytest.approx(zones["mids"].warmth, abs=0.012)
        assert reading.warmth > 0.02


@pytest.mark.parametrize("colour", [MOSS, SUNSET, SKY, SOIL])
def test_a_frame_with_nothing_grey_in_it_has_no_reading(colour: tuple[int, int, int]) -> None:
    assert read_neutrals([_shot((colour, 90))]) == []


def test_a_grey_button_is_not_the_light_of_the_shot() -> None:
    assert read_neutrals([_shot((MOSS, 88), (GRAVEL, 2))]) == []


def test_clipped_white_and_crushed_black_are_not_greys() -> None:
    assert read_neutrals([_shot(((255, 255, 255), 45), ((2, 2, 2), 45))]) == []
