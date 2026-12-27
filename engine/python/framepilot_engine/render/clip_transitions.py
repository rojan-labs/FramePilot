"""What a clip's catalog transitions do to one of its frames."""

from __future__ import annotations

import math
from dataclasses import replace

import numpy as np

from framepilot_engine.render import transition_passes, transitions
from framepilot_engine.render.frame_plan import exit_plays_reversed
from framepilot_engine.render.transition_passes import NO_ROOM, RESAMPLING_KINDS, Room
from framepilot_engine.timeline.models import Clip


def transitioned_frame(
    rgb: np.ndarray,
    clip: Clip,
    live: list[tuple[str, transitions.Transition]],
    t: float,
    coverage: np.ndarray | None = None,
    room: Room = NO_ROOM,
) -> tuple[np.ndarray, np.ndarray]:
    """One float32 ``[0, 1]`` frame of ``clip`` with its live transitions applied.

    :param live: The clip's ``live_catalog_transitions``.
    :param t: Clip-local seconds.
    :param coverage: The layer's own alpha at ``t``; ``None`` for an opaque one.
    :param room: What ``rgb`` and ``coverage`` hold around the layer (:func:`room_for`).
    :returns: ``(rgb, alpha)``; alpha is ``(H, W)`` in ``[0, 1]``, the layer's own included.
    """
    duration = float(clip.end - clip.start)
    for role, tr in live:
        progress = transitions.progress_at(role, t, tr, duration)
        if progress is None:
            continue
        # plan/elements EL7: a layer's exit of a kind that is not a closing mask plays the kind's
        # entrance backwards (a slide leaves the way it came); its mask alone would hide the layer
        # at once.
        if role == "out" and not exit_plays_reversed(clip, tr.render_kind):
            _, revealed = transition_passes.apply_transition_to_frame(
                rgb, tr, transitions.ease(tr, progress), room=room
            )
            hidden = np.asarray((1.0 - revealed).astype(np.float32))
            coverage = hidden if coverage is None else coverage * hidden
        else:
            entered = 1.0 - progress if role == "out" else progress
            rgb, coverage = transition_passes.apply_transition_to_frame(
                rgb, tr, transitions.ease(tr, entered), coverage, room
            )
    if coverage is None:
        coverage = np.ones(rgb.shape[:2], dtype=np.float32)
    return rgb, coverage


def moves_layer(clip: Clip, role: str, tr: transitions.Transition) -> bool:
    """Whether this half redraws the layer from other pixels of it, so it can reach past its box.

    A closing mask and the outgoing half of a cut leave every pixel where it is.
    """
    return tr.render_kind in RESAMPLING_KINDS and (
        role == "in" or exit_plays_reversed(clip, tr.render_kind)
    )


#: How far short of the frame's edge a layer may stop and still count as reaching it: whole-pixel
#: rounding leaves a fitted picture a pixel narrow.
_EDGE_SLACK_PX = 2


def open_axes(
    at: tuple[int, int], size: tuple[int, int], target: tuple[int, int]
) -> tuple[bool, bool]:
    """``(across, down)``: the axes on which a placed layer leaves some of the frame uncovered.

    On the others the frame's own edges cut the picture, so it keeps the look of a full frame.
    """
    across, down = (
        start > _EDGE_SLACK_PX or start + length < extent - _EDGE_SLACK_PX
        for start, length, extent in zip(at, size, target, strict=True)
    )
    return across, down


def room_for(
    clip: Clip,
    live: list[tuple[str, transitions.Transition]],
    t: float,
    at: tuple[int, int],
    size: tuple[int, int],
    target: tuple[int, int],
    blur_reach: int = 0,
) -> Room:
    """The room a placed layer's live transitions need at ``t``, never more than the frame shows.

    :param at: The layer's top-left corner on the frame.
    :param size: Its width and height there.
    :param blur_reach: How far a legacy blur spreads the layer first, in pixels.
    """
    across, down = open_axes(at, size, target)
    # One pixel at least on an open axis: the edge pixels a pass clamps to have to be transparent.
    left, right = _shown_beside(at[0], size[0], target[0]) if across else (0, 0)
    top, bottom = _shown_beside(at[1], size[1], target[1]) if down else (0, 0)
    spread = (blur_reach if across else 0, blur_reach if down else 0)
    whole = Room(
        left, top, right, bottom, max(1.0, target[0] / size[0]), max(1.0, target[1] / size[1])
    )
    drawing = [
        (tr, transitions.ease(tr, progress if role == "in" else 1.0 - progress))
        for role, tr in live
        if moves_layer(clip, role, tr)
        and (progress := transitions.progress_at(role, t, tr, clip.end - clip.start)) is not None
    ]
    if len(drawing) > 1:
        # Two halves at once compound; that is a clip shorter than its own ramps.
        moved = whole
    elif drawing:
        moved = _reached(*drawing[0], size, whole)
    else:
        moved = replace(whole, left=0, top=0, right=0, bottom=0)
    # Past the frame's edge too: what a blur spreads from there comes back into view.
    return replace(
        moved,
        left=moved.left + spread[0],
        top=moved.top + spread[1],
        right=moved.right + spread[0],
        bottom=moved.bottom + spread[1],
    )


def _shown_beside(start: int, length: int, extent: int) -> tuple[int, int]:
    return max(1, start), max(1, extent - start - length)


#: The pass is asked how far it reaches on a picture this many times smaller, and no smaller than
#: this many pixels a side; its answer is good to a couple of those larger pixels.
_REACH_SHRINK = 8
_REACH_MIN_SIDE_PX = 16
_REACH_SLACK_CELLS = 2


def _reached(tr: transitions.Transition, eased: float, size: tuple[int, int], whole: Room) -> Room:
    """The part of ``whole`` the pass draws in, found by running it on a small solid box.

    A pass over a 1080p frame costs many times one over a line of text, and most entrances stay
    near their layer for most of their length. Asking the pass itself keeps this true of every kind.
    """
    shrink = max(1, min(_REACH_SHRINK, min(size) // _REACH_MIN_SIDE_PX))

    def cells(pixels: int) -> int:
        return math.ceil(pixels / shrink)

    small = Room(
        cells(whole.left),
        cells(whole.top),
        cells(whole.right),
        cells(whole.bottom),
        whole.frame_across,
        whole.frame_down,
    )
    box = np.ones((cells(size[1]), cells(size[0]), 3), dtype=np.float32)
    canvas, coverage = with_room(box, None, small)
    _, alpha = transition_passes.apply_transition_to_frame(canvas, tr, eased, coverage, small)
    rows, columns = np.nonzero(alpha > 1.0 / 512.0)
    if rows.size == 0:
        rows, columns = np.array([small.top]), np.array([small.left])

    # A mosaic's blocks are sized in pixels, so they do not shrink with the box; a block that
    # starts inside the layer spills less than its own size.
    slack = _REACH_SLACK_CELLS * shrink + math.ceil(tr.params.get("blockPx", 0.0))

    def needed(before: int, most: int) -> int:
        return min(most, max(0, before) * shrink + slack) if most else 0

    return Room(
        needed(small.left - int(np.min(columns)), whole.left),
        needed(small.top - int(np.min(rows)), whole.top),
        needed(int(np.max(columns)) + 1 - small.left - box.shape[1], whole.right),
        needed(int(np.max(rows)) + 1 - small.top - box.shape[0], whole.bottom),
        whole.frame_across,
        whole.frame_down,
    )


def with_room(
    rgb: np.ndarray, coverage: np.ndarray | None, room: Room
) -> tuple[np.ndarray, np.ndarray]:
    """``(rgb, coverage)`` with ``room`` transparent pixels around them; opaque when unmasked."""
    if coverage is None:
        coverage = np.ones(rgb.shape[:2], dtype=np.float32)
    beside = ((room.top, room.bottom), (room.left, room.right))
    return np.pad(rgb, (*beside, (0, 0))), np.pad(coverage, beside)
