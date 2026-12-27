"""The arrangement of a track: contiguous sections, each with how loud it is."""

from __future__ import annotations

from itertools import pairwise

import numpy as np
from numpy.typing import NDArray

from framepilot_engine.analysis.music.features import (
    BANDS,
    COARSE,
    FRAME_RATE,
    SILENCE_DB,
    Array,
    Features,
    decibels,
    span_means,
)
from framepilot_engine.analysis.music.models import LevelWord, MusicSection

_MIN_SECTION_SECONDS = 7.0
#: Cost of one more section, as a share of the track's total variation.
_SECTION_PENALTY = 0.012
#: The segmentation is quadratic in cells, so a long track gets coarser ones instead of more.
_MAX_UNITS = 900


def find_sections(
    features: Features, anchors: NDArray[np.intp], track_db: float
) -> tuple[list[MusicSection], int | None]:
    """Split the track where it changes; also return the loudest section's index.

    :param anchors: Frames a boundary may fall on: bar starts, else beats, else none.
    :param track_db: Level of the audible part of the track, which section levels are given against.
    """
    edges = _unit_edges(features.power.size, anchors)
    marks = _segment(_unit_features(features, edges, track_db), edges)
    return _describe_sections(features, edges[marks], track_db)


def _unit_edges(frames: int, anchors: NDArray[np.intp]) -> NDArray[np.intp]:
    """Cell boundaries for the segmentation: the musical anchors, or half seconds."""
    if anchors.size < 2:
        anchors = np.arange(0, frames, round(0.5 * FRAME_RATE), dtype=np.intp)
    anchors = anchors[:: int(np.ceil(anchors.size / _MAX_UNITS))]
    inner = anchors[(anchors > 0) & (anchors < frames)]
    return np.concatenate([[0], inner, [frames]]).astype(np.intp)


def _unit_features(features: Features, edges: NDArray[np.intp], track_db: float) -> Array:
    """What each cell sounds like: loudness, tone colour, harmony, on one scale."""
    level = decibels(span_means(features.power[:, None], edges))
    level = np.maximum(level, track_db - 40.0) / 5.0
    coarse = edges // COARSE
    timbre = span_means(features.timbre, coarse) / (0.5 * np.sqrt(BANDS))
    return np.hstack([level, timbre, 0.7 * span_means(features.chroma, coarse)])


def _segment_costs(cells: Array, weights: Array) -> Array:
    """``cost[i, j]``: variation left inside one section covering cells ``i..j-1``.

    This equals how dissimilar those cells are to each other, i.e. how badly the
    block ``i..j`` of the self-similarity matrix is filled.
    """
    mass = np.concatenate([[0.0], np.cumsum(weights)])
    first = np.vstack([np.zeros(cells.shape[1]), np.cumsum(cells * weights[:, None], axis=0)])
    second = np.concatenate([[0.0], np.cumsum(weights * np.sum(cells**2, axis=1))])
    gram = first @ first.T
    power = np.diag(gram)
    span = np.maximum(mass[None, :] - mass[:, None], 1e-9)
    squared = power[None, :] + power[:, None] - 2.0 * gram
    out: Array = np.maximum(0.0, second[None, :] - second[:, None] - squared / span)
    return out


def _segment(cells: Array, edges: NDArray[np.intp]) -> list[int]:
    """Globally best section boundaries, as indices into ``edges``.

    Choosing all boundaries together (rather than thresholding a novelty curve) lets
    the minimum length be a constraint, so a sliver cannot be produced at all.
    """
    seconds = np.diff(edges) / FRAME_RATE
    total = float(seconds.sum())
    cost = _segment_costs(cells, seconds)
    length = (edges[None, :] - edges[:, None]) / FRAME_RATE
    cost[length < min(_MIN_SECTION_SECONDS, total)] = np.inf
    fewest, most = _section_limits(total)
    best = cost[0].copy()
    backs: list[NDArray[np.intp]] = []
    totals = [float(best[-1])]
    for _ in range(1, most):
        options = best[:, None] + cost
        back = options.argmin(axis=0)
        best = options[back, np.arange(edges.size)]
        backs.append(back)
        totals.append(float(best[-1]))
    penalty = _SECTION_PENALTY * totals[0] * max(1.0, 180.0 / total)
    priced = [t + penalty * k if k + 1 >= fewest else np.inf for k, t in enumerate(totals)]
    marks = [edges.size - 1]
    for back in reversed(backs[: int(np.argmin(priced))]):
        marks.append(int(back[marks[-1]]))
    return [0, *marks[::-1]]


def _section_limits(seconds: float) -> tuple[int, int]:
    """Fewest and most sections worth naming: 4-12 at three minutes, up to 40."""
    most = min(40, max(1, round(seconds / 15.0)))
    return min(most, 4, max(1, round(seconds / 40.0))), most


def _describe_sections(
    features: Features, bounds: NDArray[np.intp], track_db: float
) -> tuple[list[MusicSection], int | None]:
    """Measure and name each section; also return the loudest one's index."""
    levels = decibels(span_means(features.power[:, None], bounds))[:, 0]
    loudest = int(np.argmax(levels))
    sections = []
    for index, (low, high) in enumerate(pairwise(bounds)):
        sections.append(
            MusicSection(
                start=round(low / FRAME_RATE, 3),
                end=round(high / FRAME_RATE, 3),
                level_db=round(float(levels[index]) - track_db, 1),
                level=_level_word(features.power[low:high], levels, index),
            )
        )
    return sections, loudest if levels[loudest] > SILENCE_DB else None


def _level_word(power: Array, levels: Array, index: int) -> LevelWord:
    """Name a section by its own trend first, then by how close it is to the loudest."""
    if levels[index] < SILENCE_DB:
        return "silent"
    thirds = [float(decibels(np.array([part.mean()]))[0]) for part in np.array_split(power, 3)]
    trend = thirds[2] - thirds[0]
    # The middle must lie on the way, or it is a bump and not a build.
    if abs(trend) >= 5.0 and min(thirds[0], thirds[2]) <= thirds[1] <= max(thirds[0], thirds[2]):
        return "building" if trend > 0 else "falling"
    below = float(np.max(levels) - levels[index])
    # "peak" needs something to stand out from; a level track has none.
    if below == 0.0 and np.max(levels) - np.median(levels) >= 1.5:
        return "peak"
    return "full" if below < 4.0 else "medium" if below < 9.0 else "quiet"
