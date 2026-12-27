"""The cast of what should be grey, by tonal zone (ADR 0220).

A frame's average colour mixes what the subject is with what the light or the camera did: a green
hillside cancels a magenta cast in the sand beside it. An editor reads the greys instead, meaning
gravel, cloud, water or a white shirt. This finds the crowd of pixels nearest grey in each zone and
says how far that crowd sits from grey.

It is a colour qualifier, not a recogniser. Past a certain lean a cast grey and a pale colour look
the same, so a crowd out there is no reading, and a zone without one is absent.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

_LUMA = np.array([0.2126, 0.7152, 0.0722])
#: Normalised light to the ledger's -1..1 cast units: 224 chroma codes over half the 8-bit range,
#: by the BT.709 divisors ``2 * (1 - Kr)`` and ``2 * (1 - Kb)``.
_CR_TO_FACT = 1.75 / 1.5748
_CB_TO_FACT = 1.75 / 1.8556

#: A cast is stated as a grey of this light would show it. White balance multiplies light, so a
#: cast's share of the light is the same in the shadows as in the highlights and its size is not.
REFERENCE_LIGHT = 0.5

#: Zone name, the light it runs over, and the furthest its greys may lean (chroma over light).
#: Dark greys are allowed more: lava and wet sand carry a cast the eye still reads as black.
_ZONES = (
    ("shadows", 0.05, 0.25, 0.17),
    ("mids", 0.25, 0.62, 0.125),
    ("highlights", 0.62, 0.96, 0.125),
)
#: Soil, dry grass and fur are everywhere and sit just this side of grey.
_MAX_WARM_LEAN = 0.10
#: A channel this full is clipped, and what is left of its colour is not the light's.
_CLIPPED = 0.985
#: Below this light one 8-bit code is a large part of the ratio.
_MIN_LIGHT = 0.08
#: How near grey the search starts, and the radius of the crowd it then walks to.
_START_RADIUS = 0.10
_CROWD_RADIUS = 0.045
_MEMBER_RADIUS = 1.5 * _CROWD_RADIUS
#: Less of the frame than this is a button or a logo.
_MIN_COVERAGE = 0.04
_MAX_STEPS = 30
_SETTLED = 1e-4
#: Rows and columns skipped: three frames at the check size hold far more pixels than a mode needs.
_STRIDE = 2


@dataclass(frozen=True)
class NeutralReading:
    """How far the greys of one zone lean, as a mid grey would show it, on the ledger's scale."""

    zone: str
    #: Positive is warm.
    warmth: float
    #: Positive is magenta, negative green.
    green_magenta: float
    #: The part of the frame it rests on.
    coverage: float


def _crowd_centre(leans: npt.NDArray[np.float64]) -> npt.NDArray[np.float64]:
    """Mean shift from grey to the nearest crowd of ``leans`` (``n x 2``).

    Every pixel of the zone takes part, coloured ones too: a pale blue sky then pulls the walk out
    to its own middle, past what a grey may lean, and is not taken for a grey by its near edge.
    """
    weights = np.exp(-0.5 * np.sum(leans**2, axis=1) / _START_RADIUS**2)
    centre: npt.NDArray[np.float64] = weights @ leans / weights.sum()
    for _ in range(_MAX_STEPS):
        weights = np.exp(-0.5 * np.sum((leans - centre) ** 2, axis=1) / _CROWD_RADIUS**2)
        moved = weights @ leans / weights.sum()
        settled = np.hypot(*(moved - centre)) < _SETTLED
        centre = moved
        if settled:
            break
    return centre


def read_neutrals(frames: Sequence[npt.NDArray[np.uint8]]) -> list[NeutralReading]:
    """The greys of a shot's sampled frames, darkest zone first; empty when it shows none.

    :param frames: ``HxWx3`` (or ``HxWx4``) RGB frames of one shot.
    """
    pixels = np.concatenate([frame[::_STRIDE, ::_STRIDE, :3].reshape(-1, 3) for frame in frames])
    rgb = pixels / 255.0
    light = rgb @ _LUMA
    red_lean = (rgb[:, 0] - light) * _CR_TO_FACT
    blue_lean = (rgb[:, 2] - light) * _CB_TO_FACT
    whole = rgb.max(axis=1) < _CLIPPED
    readings: list[NeutralReading] = []
    for zone, low, high, furthest in _ZONES:
        inside = whole & (light >= low) & (light < high)
        if np.count_nonzero(inside) < _MIN_COVERAGE * len(light):
            continue
        floor = np.maximum(light[inside], _MIN_LIGHT)
        leans = np.stack(
            [
                (red_lean[inside] - blue_lean[inside]) / floor,
                (red_lean[inside] + blue_lean[inside]) / floor,
            ],
            axis=1,
        )
        # Too few near grey to start from is a zone with no greys, and no weights to divide by.
        near = np.count_nonzero(np.hypot(*leans.T) < 2 * _START_RADIUS)
        if near < _MIN_COVERAGE * len(light):
            continue
        centre = _crowd_centre(leans)
        members = np.count_nonzero(np.hypot(*(leans - centre).T) < _MEMBER_RADIUS)
        coverage = float(members / len(light))
        warm, magenta = (float(lean) for lean in centre)
        if (
            coverage < _MIN_COVERAGE
            or np.hypot(warm, magenta) >= furthest
            or warm >= _MAX_WARM_LEAN
        ):
            continue
        readings.append(
            NeutralReading(zone, warm * REFERENCE_LIGHT, magenta * REFERENCE_LIGHT, coverage)
        )
    return readings
