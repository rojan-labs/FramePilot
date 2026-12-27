"""Transition passes — the catalog-era render stage.

WHAT IS NEW HERE: before the transition catalog there were seven kinds, and each
was expressed as a *property* of the incoming clip that the compiler already knew
how to set — an opacity ramp on its mask, a position on its placement, a blur pass.
That works beautifully for seven and not at all for seventy-seven: a glitch, a
page turn and a kaleidoscope are not properties of a clip, they are pictures.

So this package is a second, general path: a pass takes the incoming clip's frame
and returns ``(rgb, alpha)``. The compositor is unchanged — it draws that over
whatever is beneath, which is the outgoing clip where the two overlap and black
where they are sequential.

**The seven original kinds do NOT come through here.** They keep the exact path
they always had, which is how every project written before the catalog renders
byte-identically. See ``transitions.LEGACY_KINDS``.

THE DISPATCH CONTRACT: passes are registered against the catalog's ``renderKind``
— one of 29 closed values — and NEVER against a catalog entry id. That is what
makes the catalog pure data: 77 entries share these 29 passes, and adding entry
#78 costs nothing here.

A LAYER'S OWN SHAPE (letters, a logo, a cut-out) is the dispatcher's business too. A pass that
only recolours or reveals leaves every pixel where it was, so the layer's coverage stays with it.
A pass registered with ``resamples=True`` puts a pixel's colour together from other places; it is
handed the layer as four channels, colour weighed by coverage (``_common.weigh``), and reads,
averages and returns them alike, so the shape moves, turns and blurs exactly as the colour does.
An opaque frame has no shape to carry and reaches every pass as three channels.

WHAT EACH PASS IMPLEMENTS: its look at a given progress, given a float32 RGB frame
in ``[0, 1]``. It does not handle param clamping (the dispatcher clamps against
the catalog first, so a pass can divide by a param without guarding it) or unknown
kinds (the dispatcher skips and warns).

Unlike the effect-layer dispatcher, this one does NOT mix ``intensity`` for the
pass. At progress 0 there is no source to blend back towards, so a generic mix
would turn every transition into a hard cut at its own start. Intensity is each
pass's own business — how far it slides, how much it zooms — via ``ctx.rem``.

Parity: each pass has a GLSL twin in
``apps/web-editor/src/preview/transitions/glsl-transitions.ts``. Change together.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass

import numpy as np

from framepilot_engine.render.transition_catalog import clamp_params
from framepilot_engine.render.transitions import Transition

_log = logging.getLogger(__name__)

__all__ = [
    "NO_ROOM",
    "PASSES",
    "Room",
    "TransitionContext",
    "TransitionPass",
    "apply_transition_to_frame",
    "known_pass_kinds",
    "register",
]

#: Noise clock quantum. MUST equal the preview's — see ``deterministic.py``.
TIME_QUANTUM = 1.0 / 60.0


@dataclass(frozen=True)
class Room:
    """Transparent pixels around a layer, for a pass that reaches past the layer's own box.

    Letters that start larger than they end, or arrive from off frame, are drawn outside the box
    they rest in. The array a pass is handed is then the box plus this room, and the pass still
    measures everything from the box (``uv_grid``), except how far a picture travels to be off
    frame: that is the frame's size, not the layer's.
    """

    left: int = 0
    top: int = 0
    right: int = 0
    bottom: int = 0
    #: The frame's width and height in layer widths and heights: 1 for a layer that fills it.
    frame_across: float = 1.0
    frame_down: float = 1.0

    @property
    def across(self) -> bool:
        """Whether there is room at the left and right."""
        return self.left > 0

    @property
    def down(self) -> bool:
        """Whether there is room above and below."""
        return self.top > 0


#: A layer drawn within its own box.
NO_ROOM = Room()


class TransitionContext:
    """Everything a pass needs beyond the pixels themselves.

    ``progress`` is ALREADY EASED, so a pass never needs to know which curve it is
    on — the same split the shader uses, and the reason easing works identically
    for every kind without any of them implementing it.
    """

    __slots__ = (
        "aspect",
        "dir_sign",
        "direction",
        "height",
        "intensity",
        "noise_frame",
        "params",
        "progress",
        "room",
        "softness",
        "width",
    )

    def __init__(
        self,
        *,
        params: Mapping[str, float],
        progress: float,
        intensity: float,
        softness: float,
        direction: tuple[float, float],
        dir_sign: float,
        width: int,
        height: int,
        noise_frame: int,
        room: Room = NO_ROOM,
    ) -> None:
        self.params = params
        self.progress = progress
        self.intensity = intensity
        self.softness = softness
        self.direction = direction
        self.dir_sign = dir_sign
        self.width = width
        self.height = height
        self.noise_frame = noise_frame
        self.room = room
        self.aspect = width / max(1.0, height)

    def param(self, name: str, fallback: float = 0.0) -> float:
        """A clamped parameter. Present for every declared param of the kind."""
        return float(self.params.get(name, fallback))

    @property
    def rem(self) -> float:
        """How much of the effect is still to be undone: 1 at the start, 0 at the end."""
        return (1.0 - self.progress) * self.intensity

    @property
    def feather(self) -> float:
        """The mask feather as a frame fraction. Mirrors the shader's ``softness()``."""
        from framepilot_engine.render.transition_passes._common import SOFTNESS_MAX

        return max(1e-3, self.softness * SOFTNESS_MAX)


#: A pass: ``(frame_float32_rgb01, ctx) -> (rgb, alpha)``. See the module note for the fourth
#: channel a resampling pass is handed and gives back.
TransitionPass = Callable[[np.ndarray, TransitionContext], tuple[np.ndarray, np.ndarray]]

#: Registered passes by render kind, populated by the family modules on import.
PASSES: dict[str, TransitionPass] = {}

#: The render kinds whose pass reads the picture anywhere but at the pixel it is drawing.
RESAMPLING_KINDS: set[str] = set()


def register(kind: str, *, resamples: bool = False) -> Callable[[TransitionPass], TransitionPass]:
    """Register a pass for a render kind. Duplicate registration is a bug.

    :param resamples: The pass moves, scales, bends or blurs the picture (it calls ``sample`` or
        ``gaussian_blur``), so a layer's own shape has to go through it with the colour.
    """

    def decorate(fn: TransitionPass) -> TransitionPass:
        if kind in PASSES:  # pragma: no cover - import-time programming error
            raise RuntimeError(f"Duplicate transition pass for kind {kind!r}")
        PASSES[kind] = fn
        if resamples:
            RESAMPLING_KINDS.add(kind)
        return fn

    return decorate


def known_pass_kinds() -> frozenset[str]:
    """Render kinds with a working pass. Guarded against the catalog by tests."""
    return frozenset(PASSES)


#: Unit travel vector per direction, in the passes' y-UP UV space.
_TRAVEL: dict[str, tuple[float, float]] = {
    "left": (-1.0, 0.0),
    "right": (1.0, 0.0),
    # Screen space is y-down and this space is y-up, so the vertical pair is
    # flipped HERE, once, exactly as the shader flips it once on upload.
    "up": (0.0, 1.0),
    "down": (0.0, -1.0),
}


def _dir_sign(direction: str) -> float:
    if direction == "in":
        return 1.0
    if direction == "out":
        return -1.0
    return 0.0


def apply_transition_to_frame(
    frame: np.ndarray,
    transition: Transition,
    progress: float,
    coverage: np.ndarray | None = None,
    room: Room = NO_ROOM,
) -> tuple[np.ndarray, np.ndarray]:
    """Run one transition pass over one frame.

    :param frame: float32 RGB frame in ``[0, 1]``, shape ``(H, W, 3)``.
    :param transition: A catalog-resolved transition (``resolve_transition``).
    :param progress: EASED progress through the ramp, 0 → 1.
    :param coverage: The layer's own alpha, ``(H, W)`` in ``[0, 1]``; ``None`` for an opaque frame.
    :param room: What ``frame`` and ``coverage`` hold around the layer.
    :returns: ``(rgb, alpha)``; alpha is ``(H, W)`` in ``[0, 1]``: the pass's reveal, times the
        coverage where the pass put it.
    """
    untouched = frame, np.ones(frame.shape[:2], dtype=np.float32) if coverage is None else coverage
    pass_fn = PASSES.get(transition.render_kind)
    if pass_fn is None:
        # Degrade, do not raise: an unknown kind means the project was written by a
        # newer FramePilot. A hard cut with a warning is the right outcome for a
        # render someone is waiting on; aborting is not.
        _log.warning(
            "apply_transition_to_frame ← unknown transition kind, transition skipped",
            extra={"kind": transition.kind, "renderKind": transition.render_kind},
        )
        return untouched

    height = frame.shape[0] - room.top - room.bottom
    width = frame.shape[1] - room.left - room.right
    ctx = TransitionContext(
        params=clamp_params(transition.render_kind, transition.params),
        progress=float(np.clip(progress, 0.0, 1.0)),
        intensity=transition.intensity,
        softness=transition.softness,
        direction=_TRAVEL.get(transition.direction, (0.0, 0.0)),
        dir_sign=_dir_sign(transition.direction),
        width=width,
        height=height,
        # Derived from PROGRESS, not from a clock: a transition's animated noise
        # must look the same scrubbed to as played through, and an export has no
        # wall clock at all.
        noise_frame=int(max(0.0, progress * transition.duration) / TIME_QUANTUM),
        room=room,
    )

    moved = coverage is not None and transition.render_kind in RESAMPLING_KINDS
    try:
        layer = frame.astype(np.float32)
        if coverage is not None and moved:
            layer = weigh(layer, coverage)
        rgb, alpha = pass_fn(layer, ctx)
        if moved:
            rgb, coverage = weighed_out(rgb)
    except Exception:  # pragma: no cover - defensive; a pass bug must not kill a render
        _log.exception(
            "apply_transition_to_frame ← pass raised, transition skipped",
            extra={"kind": transition.kind, "renderKind": transition.render_kind},
        )
        return untouched

    alpha = np.clip(alpha, 0.0, 1.0)
    return np.clip(rgb, 0.0, 1.0), alpha if coverage is None else alpha * coverage


# Family modules register their passes on import. Imported at the BOTTOM so the
# decorator and TransitionContext above are fully defined first.
from framepilot_engine.render.transition_passes import deform as _deform  # noqa: E402,F401
from framepilot_engine.render.transition_passes import dissolves as _dissolves  # noqa: E402,F401
from framepilot_engine.render.transition_passes import motion as _motion  # noqa: E402,F401
from framepilot_engine.render.transition_passes import optical as _optical  # noqa: E402,F401
from framepilot_engine.render.transition_passes import spatial as _spatial  # noqa: E402,F401
from framepilot_engine.render.transition_passes import wipes as _wipes  # noqa: E402,F401
from framepilot_engine.render.transition_passes._common import weigh, weighed_out  # noqa: E402
