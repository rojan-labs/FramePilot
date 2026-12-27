"""What a clip's catalog transitions do to one of its frames."""

from __future__ import annotations

import numpy as np

from framepilot_engine.render import transition_passes, transitions
from framepilot_engine.render.frame_plan import exit_plays_reversed
from framepilot_engine.timeline.models import Clip


def transitioned_frame(
    rgb: np.ndarray,
    clip: Clip,
    live: list[tuple[str, transitions.Transition]],
    t: float,
) -> tuple[np.ndarray, np.ndarray]:
    """One float32 ``[0, 1]`` frame of ``clip`` with its live transitions applied.

    :param live: The clip's ``live_catalog_transitions``.
    :param t: Clip-local seconds.
    :returns: ``(rgb, alpha)``; alpha is ``(H, W)`` in ``[0, 1]``.
    """
    duration = float(clip.end - clip.start)
    alpha = np.ones(rgb.shape[:2], dtype=np.float32)
    for role, tr in live:
        progress = transitions.progress_at(role, t, tr, duration)
        if progress is None:
            continue
        # plan/elements EL7: a layer's exit of a kind that is not a closing mask plays the kind's
        # entrance backwards (a slide leaves the way it came); its mask alone would hide the layer
        # at once.
        if role == "out" and not exit_plays_reversed(clip, tr.render_kind):
            _, revealed = transition_passes.apply_transition_to_frame(
                rgb, tr, transitions.ease(tr, progress)
            )
            revealed = 1.0 - revealed
        else:
            entered = 1.0 - progress if role == "out" else progress
            rgb, revealed = transition_passes.apply_transition_to_frame(
                rgb, tr, transitions.ease(tr, entered)
            )
        alpha = np.asarray((alpha * revealed).astype(np.float32))
    return rgb, alpha
