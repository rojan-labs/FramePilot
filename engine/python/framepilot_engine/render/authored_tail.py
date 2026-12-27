"""How much of the end of the programme the edit itself takes to black.

An export that ends dark is only worth a note when the timeline did not ask for it. The whole
fade counts, not just the part below the black level: a dark shot reaches black well before its
opacity does.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Final

import numpy as np

from framepilot_engine.analysis.black import DEFAULT_PIXEL_THRESHOLD
from framepilot_engine.render.clip_transitions import transitioned_frame
from framepilot_engine.render.frame_plan import (
    PICTURE_KINDS,
    clip_kind,
    frame_plan_at,
    layer_matte_sources,
    live_catalog_transitions,
    uses_legacy_transition_path,
)
from framepilot_engine.timeline.models import Clip, Project

#: Well inside the slack the tail checks allow, so a fade is never measured short enough to warn.
_STEP_SECONDS: Final = 0.05
#: Rows and columns of the white stand-in for a shot: enough for a wipe or slide to move across.
_PROBE_SHAPE: Final = (36, 64)


def fall_start(level_at: Callable[[float], float], end: float, floor: float) -> float:
    """When the fall that brings a level to ``floor`` by ``end`` begins; ``end`` if there is none.

    A fade that finishes exactly at ``end`` reaches the floor on a frame that is never rendered,
    so a level whose next step would be at the floor has reached it.

    :param level_at: The level at a time in seconds.
    :param end: Where the content ends.
    :param floor: The level at or below which there is nothing to see (or hear).
    """
    t = end - _STEP_SECONDS
    later = level_at(t)
    if later > floor:
        before = level_at(t - _STEP_SECONDS)
        if before <= later or 2 * later - before > floor:
            return end
    while t >= _STEP_SECONDS:
        level = level_at(t - _STEP_SECONDS)
        if level <= later and max(level, later) > floor:
            break
        later = level
        t -= _STEP_SECONDS
    return max(0.0, t)


def authored_dark_tail(project: Project, duration: float) -> float:
    """Seconds at the end of the timeline that the edit draws dark on purpose.

    That is a fade or transition out to black and whatever black follows it, or black under a
    text overlay or shape (an end card). Picture that simply stops is not authored dark.
    """
    kinds = {asset.id: asset.kind for asset in project.assets}
    mattes = layer_matte_sources(project, kinds)
    clips = {clip.id: clip for track in project.timeline.tracks for clip in track.clips}
    shown = [
        (clip_kind(clip, track, kinds), clip)
        for track in project.timeline.tracks
        if not track.hidden
        for clip in track.clips
        if not mattes.consumes(track.id, clip.id, None)
    ]
    picture_end = max((clip.end for kind, clip in shown if kind in PICTURE_KINDS), default=0.0)
    if picture_end > 0.0:
        dark_from = fall_start(
            lambda t: _picture_level(project, clips, t), picture_end, DEFAULT_PIXEL_THRESHOLD
        )
        if dark_from < picture_end:
            return duration - dark_from
    has_card = any(kind in {"text", "shape"} and clip.end > picture_end for kind, clip in shown)
    return duration - picture_end if has_card else 0.0


def _picture_level(project: Project, clips: dict[str, Clip], t: float) -> float:
    """Mean brightness of the frame at ``t`` if every shot were white and filled the frame."""
    frame = np.zeros((*_PROBE_SHAPE, 3), dtype=np.float32)
    for layer in frame_plan_at(project, t).layers:
        if layer.kind != "picture" or layer.matte_only or layer.clip_id is None:
            continue
        rgb = np.ones_like(frame)
        alpha = np.ones(_PROBE_SHAPE, dtype=np.float32)
        if layer.role == "clip" and layer.transitions:
            clip = clips[layer.clip_id]
            live = live_catalog_transitions(clip, uses_legacy_transition_path(clip))
            rgb, alpha = transitioned_frame(rgb, clip, live, layer.local_time)
        cover = (alpha * layer.opacity)[..., None]
        frame = rgb * cover + frame * (1.0 - cover)
    return float(frame.mean())
