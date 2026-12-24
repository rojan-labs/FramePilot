"""Typed, reversible timeline operations (PLAN §1.2, PRD §8.3).

WHY: every edit — human or AI — is one of these typed operations, never a raw
mutation. This module is the **Python mirror** of the TS ``@framepilot/editor-core``
operations (the source of truth), so the render engine and the editor share one
operation semantics. :func:`apply_operation` is a pure transform returning a new
immutable timeline; :func:`invert_operation` returns the operation(s) that undo it.

Reversibility design (mirrors ADR 0006): most operations are confined to a single
track, so their inverse is a lossless snapshot-restore of that track's clip list —
the internal :class:`RestoreClips`. ``trim_clip``/``move_clip`` and the
whole-value setters (``set_track_flags``, ``set_caption_style``, ``set_clip_speed``,
``set_clip_crop``, ``set_clip_blend_mode``, ``move_layer``) keep a readable
same-shape inverse because it is exact and small; the layer ops invert to each
other (``add_layer`` ⇄ ``remove_layer``, carrying type/z-order/clips); everything
else inverts to ``restore_clips``.
"""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import Annotated, Any, Literal, NamedTuple, cast

from pydantic import BaseModel, Field

from framepilot_engine.effects.keyframes import evaluate_keyframes
from framepilot_engine.effects.speed_curve import (
    clip_timeline_duration,
    has_speed_ramp,
    integrate_rate,
    normalize_ramp,
    rate_at,
    source_time_at,
)
from framepilot_engine.render.frame_grid import frame_to_seconds, seconds_to_frame
from framepilot_engine.render.shape_catalog import SHAPE_EFFECT_TYPE, shape_params_problem
from framepilot_engine.timeline.models import (
    AudioRole,
    BlendMode,
    CaptionStyle,
    Clip,
    CropRect,
    Effect,
    Keyframe,
    MaskLayer,
    SpeedPoint,
    Timeline,
    Track,
    TrackType,
)
from framepilot_engine.timeline.synthetic_assets import (
    CAPTION_ASSET_ID,
    SHAPE_ASSET_ID,
    TEXT_OVERLAY_ASSET_ID,
    has_time_based_source,
)
from framepilot_engine.timeline.transition_policy import transition_eligibility

# Floating-point slack for time comparisons (mirrors the TS EPSILON).
_EPSILON = 1e-9

# Effect types apply_color_grade is allowed to attach (mirrors TS).
SUPPORTED_COLOR_GRADE_EFFECTS = ("color_grade", "lut", "transform", "blur")


class _Operation(BaseModel):
    """Base for all operations. Subclasses set a literal ``type``."""

    model_config = {"populate_by_name": True}


class TrimClip(_Operation):
    """Adjust a clip's in/out 1:1 without moving neighbours."""

    type: Literal["trim_clip"] = "trim_clip"
    clip_id: str = Field(alias="clipId")
    start: float
    end: float


class SetClipSourceRange(_Operation):
    """Replace a clip's source in/out without moving its sequence boundaries."""

    type: Literal["set_clip_source_range"] = "set_clip_source_range"
    clip_id: str = Field(alias="clipId")
    source_start: float = Field(alias="sourceStart")
    source_end: float = Field(alias="sourceEnd")


class SetClipMedia(_Operation):
    """Replace media/source while preserving the clip's edit state and position."""

    type: Literal["set_clip_media"] = "set_clip_media"
    clip_id: str = Field(alias="clipId")
    asset_id: str = Field(alias="assetId")
    source_start: float = Field(alias="sourceStart")
    source_end: float = Field(alias="sourceEnd")


class SplitClip(_Operation):
    """Split one clip into two at ``at`` (timeline seconds)."""

    type: Literal["split_clip"] = "split_clip"
    clip_id: str = Field(alias="clipId")
    at: float


class DeleteRange(_Operation):
    """Delete a time range on a track, leaving a gap."""

    type: Literal["delete_range"] = "delete_range"
    track_id: str = Field(alias="trackId")
    start: float
    end: float


class MoveClip(_Operation):
    """Move a clip to a new track/position."""

    type: Literal["move_clip"] = "move_clip"
    clip_id: str = Field(alias="clipId")
    to_track_id: str = Field(alias="toTrackId")
    to_start: float = Field(alias="toStart")


class SetClipSpeedRamp(_Operation):
    """Replace a clip's speed CURVE and re-derive its timeline duration (schema v15, ADR 0090).

    Mirrors ``packages/editor-core/src/operations.ts#SetClipSpeedRampOp``. The renderer
    has understood ``Clip.speed_ramp`` since v15 (``render/compiler.py``,
    ``effects/speed_curve.py``); what was missing was the operation that puts one there,
    and the AI tool that reaches it — which is why run ``137d8fd0`` named "the speed ramp
    at the wipeout" as outstanding six times over 48 minutes and never produced one.

    ``ramp: None`` (or empty) clears the curve back to a constant speed.
    """

    type: Literal["set_clip_speed_ramp"] = "set_clip_speed_ramp"
    clip_id: str = Field(alias="clipId")
    ramp: list[SpeedPoint] | None = None
    #: Keep the clip's timeline length and fit the curve into it by moving the source out
    #: point (mirrors ``SetClipSpeedRampOp.keepDuration``; see that doc for why).
    keep_duration: bool | None = Field(default=None, alias="keepDuration")


class ReorderClips(_Operation):
    """Re-lay a track's clips in a given order, in ONE operation (ADR 0173).

    Mirrors ``packages/editor-core/src/operations.ts#ReorderClipsOp``; see that
    docstring for the runs this exists because of. ``clip_ids`` is a permutation of
    the track's clips, never a subset, and nothing is added or removed — which is
    what makes a reorder unable to lose footage even if the run stops right after it.
    """

    type: Literal["reorder_clips"] = "reorder_clips"
    track_id: str = Field(alias="trackId")
    clip_ids: list[str] = Field(alias="clipIds")


class RippleDelete(_Operation):
    """Delete a range and pull later clips left to close the gap."""

    type: Literal["ripple_delete"] = "ripple_delete"
    track_id: str = Field(alias="trackId")
    start: float
    end: float


class AddClip(_Operation):
    """Add a new clip from an asset onto a track."""

    type: Literal["add_clip"] = "add_clip"
    track_id: str = Field(alias="trackId")
    asset_id: str = Field(alias="assetId")
    start: float
    end: float
    source_start: float = Field(alias="sourceStart")
    source_end: float = Field(alias="sourceEnd")
    clip_id: str | None = Field(default=None, alias="clipId")


class AddTextOverlay(_Operation):
    """Add a text overlay element (PRD §6.1/§6.6)."""

    type: Literal["add_text_overlay"] = "add_text_overlay"
    track_id: str = Field(alias="trackId")
    text: str
    start: float
    end: float
    clip_id: str | None = Field(default=None, alias="clipId")


class AddShape(_Operation):
    """Add a shape (schema v25, plan/elements EL4a). Mirrors ``AddShapeOp``.

    ``params`` is a complete ``ShapeParams``; the op refuses params that cannot be drawn with the
    same sentence as TypeScript (``render/shape_catalog.shape_params_problem``).
    """

    type: Literal["add_shape"] = "add_shape"
    track_id: str = Field(alias="trackId")
    start: float
    end: float
    params: dict[str, Any]
    clip_id: str | None = Field(default=None, alias="clipId")


class AddCaptionLayer(_Operation):
    """Add a caption clip from a transcript (PRD §6.2)."""

    type: Literal["add_caption_layer"] = "add_caption_layer"
    track_id: str = Field(alias="trackId")
    start: float
    end: float
    clip_id: str | None = Field(default=None, alias="clipId")


class AddKeyframes(_Operation):
    """Append keyframes to a clip (PRD §6.3)."""

    type: Literal["add_keyframes"] = "add_keyframes"
    clip_id: str = Field(alias="clipId")
    keyframes: list[Keyframe] = Field(default_factory=list)
    #: Replace an existing keyframe with the same property at the same time
    #: (±1ms) instead of stacking a duplicate (mirrors TS; H4 transform controls).
    replace: bool = False


class RemoveKeyframeTarget(BaseModel):
    """One keyframe to remove: a property, and optionally a specific time.

    Matched by **property + time**, not by ``id``: ids are generated by whatever
    built the keyframe and are not a stable handle a UI can rely on, whereas
    property-and-time is what a user points at when they click a diamond. A target
    with no ``time`` clears the property entirely.
    """

    model_config = {"populate_by_name": True}

    property: str
    time: float | None = None


class RemoveKeyframes(_Operation):
    """Remove keyframes from a clip (revamp Phase 5a).

    Mirrors the TS ``remove_keyframes``. ``add_keyframes`` with ``replace`` only
    swaps a keyframe at the same property AND time, so it can neither delete one nor
    move one (a move is a delete plus an add) — hence this op.
    """

    type: Literal["remove_keyframes"] = "remove_keyframes"
    clip_id: str = Field(alias="clipId")
    targets: list[RemoveKeyframeTarget] = Field(default_factory=list)


class ApplyColorGrade(_Operation):
    """Attach a color-grade effect to a clip (PRD §6.7)."""

    type: Literal["apply_color_grade"] = "apply_color_grade"
    clip_id: str = Field(alias="clipId")
    effect: Effect


class AudioEqBand(BaseModel):
    """One band of a clip's corrective EQ (mirrors TS ``AudioEqBand``)."""

    model_config = {"populate_by_name": True}
    kind: Literal["low-shelf", "peaking", "high-shelf", "high-pass", "low-pass"]
    frequency_hz: float = Field(alias="frequencyHz")
    gain_db: float | None = Field(default=None, alias="gainDb")
    q: float | None = None


class AudioEq(BaseModel):
    """A clip's whole EQ curve. Present replaces it outright; absent leaves it alone."""

    model_config = {"populate_by_name": True}
    bands: list[AudioEqBand]


class AudioDynamics(BaseModel):
    """A clip's compressor settings (mirrors TS ``AudioDynamicsSettings``)."""

    model_config = {"populate_by_name": True}
    threshold_db: float = Field(alias="thresholdDb")
    ratio: float
    attack_ms: float = Field(alias="attackMs")
    release_ms: float = Field(alias="releaseMs")
    makeup_gain_db: float | None = Field(default=None, alias="makeupGainDb")


class AudioAutomationPoint(BaseModel):
    """One authored point on a clip audio automation lane."""

    model_config = {"populate_by_name": True}
    time_seconds: float = Field(alias="timeSeconds")
    value: float
    easing: str | None = None


class AudioAutomation(BaseModel):
    """A clip audio automation lane. An empty ``points`` list clears it."""

    model_config = {"populate_by_name": True}
    property: Literal["gainDb"]
    points: list[AudioAutomationPoint]


class AdjustAudio(_Operation):
    """Set an audio gain (dB) effect on a clip (PRD §6.8).

    Also carries the rest of the clip's channel strip — EQ, compression, and a
    gain automation lane — because they live on the same canonical ``audio_gain``
    effect and a partial write would drop whichever half it did not mention.
    """

    type: Literal["adjust_audio"] = "adjust_audio"
    clip_id: str = Field(alias="clipId")
    gain_db: float = Field(alias="gainDb")
    fade_in_seconds: float | None = Field(default=None, alias="fadeInSeconds")
    fade_out_seconds: float | None = Field(default=None, alias="fadeOutSeconds")
    fade_curve: Literal["linear", "equal-power", "smooth"] | None = Field(
        default=None, alias="fadeCurve"
    )
    muted: bool | None = None
    normalize: bool | None = None
    # Every trigger track the clip ducks under (schema v26): the duck applies while ANY of
    # them has a clip. Duplicates collapse on apply; an empty list is refused (omit it).
    duck_under_track_ids: list[str] | None = Field(default=None, alias="duckUnderTrackIds")
    duck_amount_db: float | None = Field(default=None, alias="duckAmountDb")
    eq: AudioEq | None = None
    dynamics: AudioDynamics | None = None
    automation: AudioAutomation | None = None


class AddTransition(_Operation):
    """Add a catalog transition between two adjacent clips (PRD §6.9).

    ``kind`` is the catalog id. The generated catalog evolves as data, so Python
    intentionally accepts a string here just like editor-core and leaves catalog
    membership to the AI/catalog boundary. Timeline geometry is enforced by the
    canonical transition policy when the operation is applied.
    """

    type: Literal["add_transition"] = "add_transition"
    track_id: str = Field(alias="trackId")
    from_clip_id: str = Field(alias="fromClipId")
    to_clip_id: str = Field(alias="toClipId")
    kind: str
    duration_seconds: float = Field(alias="durationSeconds")


class MaskBounds(BaseModel):
    """Axis-aligned mask bounds, as fractions (0..1) of the clip frame."""

    model_config = {"populate_by_name": True}
    x: float = 0.0
    y: float = 0.0
    width: float = 1.0
    height: float = 1.0


class AddMask(_Operation):
    """Add one mask to a clip's mask stack (schema v22, ADR 0178).

    Mirrors the TS ``AddMaskOp``: ``mask`` is a whole :data:`MaskLayer` (source pixels,
    source-time keyframes) and ``index`` is its stack position (absent appends at the
    bottom). A duplicate mask id is refused rather than replacing a different mask.
    The v21 ``shape``/``bounds`` vocabulary lives on in the ``add_mask`` TOOL, which
    converts it through the asset's measured size.
    """

    type: Literal["add_mask"] = "add_mask"
    clip_id: str = Field(alias="clipId")
    mask: MaskLayer
    index: int | None = None


class TrackObject(_Operation):
    """Attach an object/face tracker to a clip (PRD §6.4).

    ``target='object'`` tracks any user-picked region (``region``); ``engine``
    names the tracker that produced/will produce it; ``keyframes`` carry the
    per-frame bounding box (x/y/width/height over clip time). Mirrors the TS
    ``TrackObjectOp``.
    """

    type: Literal["track_object"] = "track_object"
    clip_id: str = Field(alias="clipId")
    target: Literal["face", "bounding_box", "object"]
    region: MaskBounds | None = None
    engine: str | None = None
    keyframes: list[Keyframe] | None = None


class SetTrackFlags(_Operation):
    """Set a track's editing/render flags (schema v4). Mirrors the TS ``SetTrackFlagsOp``.

    Only provided flags change; omitted flags are left as-is. Operates on track
    metadata (not clips), so its inverse is a same-shape ``set_track_flags``
    carrying the flags' prior values.
    """

    type: Literal["set_track_flags"] = "set_track_flags"
    track_id: str = Field(alias="trackId")
    locked: bool | None = None
    hidden: bool | None = None
    muted: bool | None = None
    #: Mix role for an audio track (schema v17), or ``None`` to CLEAR it.
    #:
    #: Absent and explicit-null differ here and the distinction is read from
    #: ``model_fields_set``, not from the value: an omitted ``role`` leaves the label
    #: alone, ``"role": null`` removes it. That mirrors the TS ``SetTrackFlagsOp``, where
    #: ``undefined`` means "leave" and ``null`` means "clear".
    #:
    #: Without this field Pydantic would drop it silently (the default is ``ignore``), so
    #: the same patch would label a track in TypeScript and not label it here — the
    #: cross-runtime divergence the operation mirror exists to prevent.
    role: AudioRole | None = None


class SetEffectParams(_Operation):
    """Shallow-merge ``params`` into an existing effect on a clip.

    A key set to ``None`` clears it; id/type/keyframes are untouched. Mirrors the
    TS ``SetEffectParamsOp`` (which clears on ``undefined`` — JSON has no
    ``undefined``, so ``null`` is the cross-language "clear this key" marker).
    Inverse: the standard track snapshot restore.
    """

    type: Literal["set_effect_params"] = "set_effect_params"
    clip_id: str = Field(alias="clipId")
    effect_id: str = Field(alias="effectId")
    params: dict[str, Any] = Field(default_factory=dict)


class SetCaptionStyle(_Operation):
    """Set or clear a clip's rich caption style (schema v5). Mirrors ``SetCaptionStyleOp``.

    ``caption_style=None`` clears back to unstyled; a value replaces wholesale
    (never merged), so the same-shape inverse carries the clip's prior style.
    """

    type: Literal["set_caption_style"] = "set_caption_style"
    clip_id: str = Field(alias="clipId")
    caption_style: CaptionStyle | None = Field(alias="captionStyle")


class SetClipSpeed(_Operation):
    """Set (or reset with ``None``) a clip's constant playback rate (schema v6).

    Mirrors ``SetClipSpeedOp``: the asset range is unchanged; the timeline ``end``
    is recomputed so ``end - start == (source_end - source_start) / speed``.
    """

    type: Literal["set_clip_speed"] = "set_clip_speed"
    clip_id: str = Field(alias="clipId")
    speed: float | None


class SetClipCrop(_Operation):
    """Set or clear a clip's crop rect (schema v7). Mirrors ``SetClipCropOp``."""

    type: Literal["set_clip_crop"] = "set_clip_crop"
    clip_id: str = Field(alias="clipId")
    crop: CropRect | None


class SetClipBlendMode(_Operation):
    """Set or clear a clip's compositing blend mode (schema v8). Mirrors ``SetClipBlendModeOp``."""

    type: Literal["set_clip_blend_mode"] = "set_clip_blend_mode"
    clip_id: str = Field(alias="clipId")
    blend_mode: BlendMode | None = Field(alias="blendMode")


class AddLayer(_Operation):
    """Insert a new track/layer at a z-order slot (Phase 2). Mirrors ``AddLayerOp``.

    ``at_index`` 0 is the visual front; out-of-range indexes clamp to an edge.
    ``clips`` exists so ``remove_layer``'s inverse can restore a populated layer.
    """

    type: Literal["add_layer"] = "add_layer"
    layer_id: str = Field(alias="layerId")
    layer_type: TrackType = Field(alias="layerType")
    at_index: int = Field(alias="atIndex")
    clips: list[Clip] | None = None
    # Mix role (schema v17), set at creation by a caller that KNOWS — placing a
    # fetched music bed, say. Never inferred from a track name. Without this
    # field Pydantic silently dropped the TS side's ``role``, so a bed that
    # arrived labelled ``music`` applied as an unlabelled track and
    # ``remove_layer``'s inverse could not restore the label.
    role: AudioRole | None = None


class RemoveLayer(_Operation):
    """Remove a layer by id (lossless: inverse restores type, z-order, and clips)."""

    type: Literal["remove_layer"] = "remove_layer"
    layer_id: str = Field(alias="layerId")


class MoveLayer(_Operation):
    """Reorder a layer to a new z-order slot; clips are never touched."""

    type: Literal["move_layer"] = "move_layer"
    layer_id: str = Field(alias="layerId")
    to_index: int = Field(alias="toIndex")


class RestoreClips(_Operation):
    """Internal inverse primitive: replace a track's whole clip list with a snapshot."""

    type: Literal["restore_clips"] = "restore_clips"
    track_id: str = Field(alias="trackId")
    clips: list[Clip] = Field(default_factory=list)


# Discriminated union over ``type`` — the canonical operation type (PRD §8.4).
Operation = Annotated[
    TrimClip
    | SetClipSourceRange
    | SetClipMedia
    | SplitClip
    | DeleteRange
    | MoveClip
    | ReorderClips
    | SetClipSpeedRamp
    | RippleDelete
    | AddClip
    | AddTextOverlay
    | AddShape
    | AddCaptionLayer
    | AddKeyframes
    | RemoveKeyframes
    | ApplyColorGrade
    | AdjustAudio
    | AddTransition
    | AddMask
    | TrackObject
    | SetTrackFlags
    | SetEffectParams
    | SetCaptionStyle
    | SetClipSpeed
    | SetClipCrop
    | SetClipBlendMode
    | AddLayer
    | RemoveLayer
    | MoveLayer
    | RestoreClips,
    Field(discriminator="type"),
]

_OperationCode = Literal[
    "missing_clip",
    "missing_track",
    "missing_effect",
    "invalid_range",
    "invalid_split",
    "invalid_order",
    "invalid_transition",
    "duplicate_clip",
    "duplicate_layer",
    "duplicate_mask",
    "invalid_speed",
    "invalid_style",
    "broken_audio_link",
]


class OperationError(Exception):
    """Raised by :func:`apply_operation` when an op cannot be applied.

    The patch validator (PRD §8.5) is the gate that prevents these from reaching
    apply; this is the defensive last line. ``code`` mirrors the TS union.
    """

    def __init__(self, code: _OperationCode, message: str) -> None:
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------


class _ClipLocation(NamedTuple):
    track: Track
    track_index: int
    clip: Clip
    clip_index: int


def _clone_clip(clip: Clip) -> Clip:
    """Deep copy a clip so the result never aliases the input."""
    return clip.model_copy(deep=True)


def _find_track(timeline: Timeline, track_id: str) -> tuple[Track, int]:
    for index, track in enumerate(timeline.tracks):
        if track.id == track_id:
            return track, index
    raise OperationError("missing_track", f"Track not found: {track_id}")


def _find_clip(timeline: Timeline, clip_id: str) -> _ClipLocation:
    for track_index, track in enumerate(timeline.tracks):
        for clip_index, clip in enumerate(track.clips):
            if clip.id == clip_id:
                return _ClipLocation(track, track_index, clip, clip_index)
    raise OperationError("missing_clip", f"Clip not found: {clip_id}")


def _with_track_clips(timeline: Timeline, track_index: int, clips: list[Clip]) -> Timeline:
    """Return a new timeline with ``track_index``'s clip list replaced."""
    tracks = list(timeline.tracks)
    tracks[track_index] = tracks[track_index].model_copy(update={"clips": list(clips)})
    return timeline.model_copy(update={"tracks": tracks})


def _sort_by_start(clips: list[Clip]) -> list[Clip]:
    return sorted(clips, key=lambda c: c.start)


def _derive_clip_id(prefix: str, *parts: str | float) -> str:
    """Deterministic clip id for ops that create clips without an explicit id."""
    rendered = [str(round(p * 1000)) if isinstance(p, (int, float)) else str(p) for p in parts]
    return f"{prefix}__{'_'.join(rendered)}"


#: Mirrors ``SAME_SPOT_SECONDS`` in ``packages/editor-core/src/operations.ts``: ids are
#: derived before starts snap to the frame grid, so a start within a frame is the same spot.
_SAME_SPOT_SECONDS = 0.05


def _free_clip_id(timeline: Timeline, track_id: str, start: float, clip_id: str) -> str:
    """``clip_id``, suffixed when a clip that moved away still holds it (``freeClipId``).

    A clip still on ``track_id`` at ``start`` keeps the plain id, so adding the same thing
    twice is still refused as a duplicate.
    """
    held = {
        clip.id: (track.id, clip.start)
        for track in timeline.tracks
        for clip in track.clips
        if clip.id.startswith(clip_id)
    }
    holder = held.get(clip_id)
    if holder is None or (holder[0] == track_id and abs(holder[1] - start) <= _SAME_SPOT_SECONDS):
        return clip_id
    suffix = 2
    while f"{clip_id}_{suffix}" in held:
        suffix += 1
    return f"{clip_id}_{suffix}"


def text_overlay_clip_id(timeline: Timeline, track_id: str, start: float) -> str:
    """The id ``add_text_overlay`` gives a text clip it creates on ``track_id``.

    Mirrors ``textOverlayClipId`` in ``packages/editor-core/src/operations.ts``. Exported
    so a caller that wants to style the overlay it just added can address the clip — and
    its ``text`` effect — without re-deriving the rule and drifting from it.
    """
    return _free_clip_id(timeline, track_id, start, _derive_clip_id("text", track_id, start))


def text_effect_id(clip_id: str) -> str:
    """The id of the ``text`` effect on a text overlay clip."""
    return f"{clip_id}__text"


def shape_clip_id(timeline: Timeline, track_id: str, start: float) -> str:
    """The id ``add_shape`` gives a shape it creates without an explicit id (``shapeClipId``)."""
    return _free_clip_id(timeline, track_id, start, _derive_clip_id("shape", track_id, start))


def shape_effect_id(clip_id: str) -> str:
    """The id of the ``shape`` effect on a shape clip (``shapeEffectId``)."""
    return f"{clip_id}__shape"


def _assert_positive_range(start: float, end: float, label: str) -> None:
    if end - start <= _EPSILON:
        raise OperationError(
            "invalid_range", f"{label}: end must be greater than start ({start} -> {end})"
        )


def _replace_clip_at(timeline: Timeline, loc: _ClipLocation, next_clip: Clip) -> Timeline:
    clips = list(loc.track.clips)
    clips[loc.clip_index] = next_clip
    return _with_track_clips(timeline, loc.track_index, clips)


def _clip_source_end(clip: Clip) -> float:
    """``clip.source_end``, defaulted to the 1:1 span the TS schema always stores."""
    return clip.source_end if clip.source_end is not None else clip.end - clip.start


def _rebase_speed_ramp(
    clip: Clip, consumed: float, span: float | None = None
) -> list[SpeedPoint] | None:
    """Re-base a speed ramp after ``consumed`` source seconds came off the head.

    Mirrors ``operations.ts#rebaseSpeedRamp`` (schema v15, ADR 0090). A ramp's points
    are anchored in clip-relative SOURCE time, so trimming the head without re-basing
    slides the whole curve along the footage — the slow-motion moment placed on a
    specific gesture drifts off it.

    Points now before the new origin become **one synthetic point at 0 carrying the
    rate at the cut**, not nothing: dropping them would leave :func:`rate_at` holding
    the first *surviving* point's rate across the head, silently changing the speed of
    footage the trim did not remove. Points past ``span`` (the piece's own source span)
    likewise collapse to one point at the span — the validator refuses a ramp point
    outside a clip's source range, which is how a split's left half used to be told its
    1.07s piece "has a speed-ramp point at source time 2.5s".
    """
    ramp = clip.speed_ramp
    if not ramp:
        return clip.speed_ramp
    head_trimmed = abs(consumed) >= _EPSILON

    def inside(point: SpeedPoint) -> bool:
        return point.source_time > consumed + _EPSILON and (
            span is None or point.source_time < consumed + span - _EPSILON
        )

    later = [
        point.model_copy(deep=True, update={"source_time": point.source_time - consumed})
        if head_trimmed
        else point.model_copy(deep=True)
        for point in ramp
        if inside(point)
    ]
    tail_cut: list[SpeedPoint] = []
    if span is not None and any(p.source_time >= consumed + span - _EPSILON for p in ramp):
        tail_cut = [
            SpeedPoint(
                id=f"{clip.id}__ramp_tail",
                source_time=span,
                rate=rate_at(ramp, consumed + span),
                easing="linear",
            )
        ]
    if not head_trimmed:
        kept = [p.model_copy(deep=True) for p in ramp if p.source_time <= consumed + _EPSILON]
        return [*kept, *later, *tail_cut]
    head = SpeedPoint(
        id=f"{clip.id}__ramp_head",
        source_time=0.0,
        rate=rate_at(ramp, consumed),
        # The easing of whichever segment the cut fell inside, so the surviving part of
        # that segment keeps its shape rather than reverting to linear.
        easing=next(
            (p.easing for p in reversed(ramp) if p.source_time <= consumed + _EPSILON),
            "linear",
        ),
    )
    return [head, *later, *tail_cut]


def _source_offset_for_timeline(clip: Clip, timeline_delta: float) -> float:
    """The **signed** source offset reached ``timeline_delta`` timeline seconds in.

    Mirrors ``operations.ts#sourceOffsetForTimeline``. Signed and deliberately
    unclamped, because a trim can also EXTEND an edge — a negative head delta, or a
    tail delta past the clip's own duration — where
    :func:`~framepilot_engine.effects.speed_curve.source_span_for_duration`'s clamping
    is wrong. Outside the clip's span the rate is HELD at the nearest end of the curve,
    matching :func:`rate_at`'s extrapolation exactly, so an extension never uses a rate
    the curve never states.
    """
    if not has_speed_ramp(clip):
        # ``_truncate_clip`` (the only caller) returns before this for a freeze frame
        # (no ramp and ``speed == 0``), so ``speed`` here is never 0.
        speed = clip.speed if clip.speed is not None else 1.0
        return timeline_delta * abs(speed)
    ramp = clip.speed_ramp or []
    if timeline_delta < 0:
        return timeline_delta * rate_at(ramp, 0.0)
    span = _clip_source_end(clip) - clip.source_start
    whole = integrate_rate(ramp, 0.0, span)
    if timeline_delta <= whole:
        return source_time_at(ramp, 0.0, timeline_delta, span)
    return span + (timeline_delta - whole) * rate_at(ramp, span)


def _rebase_keyframes(clip: Clip, head_seconds: float, clip_id: str) -> list[Keyframe]:
    """Re-base a clip's own keyframes; see :func:`_rebase_keyframe_list`."""
    return _rebase_keyframe_list(clip.keyframes, head_seconds, clip_id)


def _rebase_effects(clip: Clip, head_seconds: float, clip_id: str) -> list[Effect]:
    """Re-base every effect's keyframes for the same head trim (MK1.5).

    Mirrors ``operations.ts#rebaseEffects``. Effect keyframes share the clip's clock, so
    they need exactly the re-base clip keyframes get; cloning them verbatim slid a graded
    fade along the footage on every head trim, and made the right half of a split replay
    the left half's effect animation from its first frame.
    """
    return [
        effect.model_copy(
            deep=True,
            update={
                "keyframes": _rebase_keyframe_list(
                    effect.keyframes, head_seconds, f"{clip_id}_{effect.id}"
                )
            },
        )
        for effect in clip.effects
    ]


def _rebase_keyframe_list(
    keyframes: list[Keyframe], head_seconds: float, clip_id: str
) -> list[Keyframe]:
    """Re-base a clip's keyframes for a head trim of ``head_seconds``, keeping the curve.

    Mirrors ``operations.ts#rebaseKeyframes``. Everything shifts by ``-head_seconds``.
    Points landing before the new start are replaced, per property, by ONE keyframe at
    time 0 carrying the value the animation actually had there — resampling the curve
    rather than discarding it. Keeping negative times is not an option (the schema's
    ``time`` is non-negative, so the whole patch would fail validation and the edit
    would be lost); dropping them is not either (the evaluator interpolates from the
    preceding point, so the clip would open on a flat value instead of partway along
    its ramp).
    """
    if head_seconds == 0 or not keyframes:
        return [k.model_copy(deep=True) for k in keyframes]
    shifted = [k.model_copy(deep=True, update={"time": k.time - head_seconds}) for k in keyframes]
    if all(k.time >= -_EPSILON for k in shifted):
        # Nothing crossed the new start; clamp away float dust and keep the rest.
        return [k.model_copy(update={"time": 0.0}) if k.time < 0 else k for k in shifted]

    kept: list[Keyframe] = []
    for prop in dict.fromkeys(k.property for k in shifted):
        points = sorted((k for k in shifted if k.property == prop), key=lambda k: k.time)
        before = [k for k in points if k.time < -_EPSILON]
        after = [k for k in points if k.time >= -_EPSILON]
        if not before:
            kept.extend(after)
            continue
        if not any(abs(k.time) <= _EPSILON for k in after):
            value = evaluate_keyframes(shifted, prop, 0.0)
            # Easing describes the segment LEAVING a keyframe, so the point governing
            # the segment running into 0 is the one still in force there.
            governing = before[-1]
            kept.append(
                governing.model_copy(
                    deep=True,
                    update={
                        "id": f"kf_{clip_id}_{prop}_0",
                        "time": 0.0,
                        "value": value if value is not None else governing.value,
                    },
                )
            )
        kept.extend(after)
    return kept


def _truncate_clip(clip: Clip, new_start: float, new_end: float, clip_id: str) -> Clip:
    """A clip spanning [new_start, new_end) with its source re-mapped THROUGH its speed.

    Mirrors ``operations.ts#truncateClip`` (schema v15, ADR 0090), and the single place
    ``trim_clip``, ``split_clip``, ``delete_range`` and ``ripple_delete`` get their edge
    arithmetic from, so they cannot disagree.

    This replaced a 1:1 re-map that ADR 0046 flagged as a known limitation: moving the
    source in/out by the same delta as the timeline edges breaks the duration invariant
    on a retimed clip, so the validator rejected an ordinary trim of a 2x clip. Four
    cases, all routed through :mod:`framepilot_engine.effects.speed_curve` so nothing
    here re-derives the arithmetic:

    - **No time-based source** (text/caption): the window is always the whole of
      itself, so the source range is rewritten rather than consumed — otherwise moving
      the left edge earlier drives ``source_start`` negative and the trim is rejected.
    - **Freeze** (``speed == 0``): the source range names a held frame, so it is left
      untouched; consuming it proportionally would shrink it to nothing.
    - **Reverse** (``speed < 0``): the clip plays ``source_end -> source_start``, so
      trimming the timeline HEAD consumes footage from the source END. Getting this
      backwards is invisible in the duration check and obvious in the picture.
    - **Forward, constant or ramped**: the integral mapping, with the ramp re-based.
    """
    if not has_time_based_source(clip):
        return _clone_clip(clip).model_copy(
            update={
                "id": clip_id,
                "start": new_start,
                "end": new_end,
                "source_start": 0.0,
                "source_end": new_end - new_start,
                "keyframes": _rebase_keyframes(clip, new_start - clip.start, clip_id),
                "effects": _rebase_effects(clip, new_start - clip.start, clip_id),
            }
        )
    head_seconds = new_start - clip.start
    tail_seconds = clip.end - new_end
    speed = clip.speed if clip.speed is not None else 1.0
    # Keyframe times are CLIP-relative, so a head trim has to re-base them or the
    # animation slides: a punch-in placed on a gesture drifted off it the moment the
    # clip was trimmed. The shift is ``head_seconds`` at any speed — including a
    # reverse clip, whose SOURCE mapping is inverted below while its keyframe times
    # are not.
    base = _clone_clip(clip).model_copy(
        update={
            "id": clip_id,
            "start": new_start,
            "end": new_end,
            "keyframes": _rebase_keyframes(clip, head_seconds, clip_id),
            "effects": _rebase_effects(clip, head_seconds, clip_id),
        }
    )
    ramped = has_speed_ramp(clip)
    if not ramped and speed == 0:
        return base
    if not ramped and speed < 0:
        magnitude = abs(speed)
        return base.model_copy(
            update={
                "source_start": clip.source_start + tail_seconds * magnitude,
                "source_end": _clip_source_end(clip) - head_seconds * magnitude,
            }
        )
    head_source = _source_offset_for_timeline(clip, head_seconds)
    end_source = _source_offset_for_timeline(clip, new_end - clip.start)
    update: dict[str, Any] = {
        "source_start": clip.source_start + head_source,
        "source_end": clip.source_start + end_source,
    }
    # Assigned only when the clip HAS a ramp, so an unramped clip does not grow an
    # explicit ``speed_ramp`` key that is unequal to a clip that never had one.
    rebased = _rebase_speed_ramp(clip, head_source, end_source - head_source)
    if rebased is not None:
        update["speed_ramp"] = rebased
    return base.model_copy(update=update)


def _without_text_reveal(clip: Clip) -> Clip:
    """The later part of a divided clip, without its text's typewriter reveal (v28, #152).

    The reveal is the text's entrance and the earlier part has played it; kept, a cut would type
    the same words a second time. Mirrors ``operations.ts#withoutTextReveal``.
    """
    if not any(effect.type == "text" and "reveal" in effect.params for effect in clip.effects):
        return clip
    effects = [
        effect.model_copy(
            update={"params": {k: v for k, v in effect.params.items() if k != "reveal"}}
        )
        if effect.type == "text"
        else effect
        for effect in clip.effects
    ]
    return clip.model_copy(update={"effects": effects})


def _subtract_range(clip: Clip, start: float, end: float) -> list[Clip]:
    """Remove timeline range [start, end) from a clip, returning 0-2 clips."""
    overlaps = clip.start < end - _EPSILON and clip.end > start + _EPSILON
    if not overlaps:
        return [clip]
    pieces: list[Clip] = []
    if clip.start < start - _EPSILON:
        pieces.append(_truncate_clip(clip, clip.start, start, f"{clip.id}__l"))
    if clip.end > end + _EPSILON:
        # With a left piece this is the rest of a clip that already played its start; without
        # one it is the clip itself, starting later.
        pieces.append(
            _without_text_reveal(_truncate_clip(clip, end, clip.end, f"{clip.id}__r"))
            if pieces
            else _truncate_clip(clip, end, clip.end, clip.id)
        )
    return pieces


def _insert_clip(timeline: Timeline, track_id: str, clip: Clip) -> Timeline:
    track, index = _find_track(timeline, track_id)
    if any(c.id == clip.id for c in track.clips):
        raise OperationError(
            "duplicate_clip", f"Clip id already exists on track {track_id}: {clip.id}"
        )
    return _with_track_clips(timeline, index, _sort_by_start([*track.clips, clip]))


# ---------------------------------------------------------------------------
# apply
# ---------------------------------------------------------------------------


def apply_operation(
    timeline: Timeline, operation: Operation, *, fps: float | None = None
) -> Timeline:
    """Apply ``operation`` to ``timeline``, returning a new immutable timeline.

    The input timeline is never mutated.

    :param timeline: The timeline to transform.
    :param operation: The operation to apply.
    :param fps: Project frame rate, when the caller knows it. Read by the two ops that
        carry no time field and therefore cannot be reached by ``normalize_operation_time``:
        ``set_clip_speed``, whose invented duration (``source_duration / speed``) is
        almost never a whole number of frames, and ``reorder_clips``, which derives every
        start by accumulation.
        ``None`` means "behave exactly as before" — mirrors
        ``packages/editor-core/src/operations.ts#ApplyContext``.
    :returns: A new :class:`Timeline`.
    :raises OperationError: If the op references missing entities or would
        produce an invalid timeline.
    """
    if fps is not None:
        if isinstance(operation, SetClipSpeed):
            return _apply_set_clip_speed(timeline, operation, fps=fps)
        if isinstance(operation, ReorderClips):
            return _apply_reorder_clips(timeline, operation, fps=fps)
        if isinstance(operation, SetClipSpeedRamp):
            return _apply_set_clip_speed_ramp(timeline, operation, fps=fps)
    handler = _APPLY[operation.type]
    return handler(timeline, operation)


def _snap_retimed_end(start: float, end: float, fps: float) -> float:
    """Resolve a retimed clip's ``end`` onto the project frame grid.

    Frame arithmetic rather than a bare snap, so an extreme rate can never collapse
    the clip onto its own start frame. Mirrors ``operations.ts#snapRetimedEnd``.
    """
    start_frame = seconds_to_frame(start, fps)
    end_frame = max(start_frame + 1, seconds_to_frame(end, fps))
    return frame_to_seconds(end_frame, fps)


def _source_range_rejection(label: str, clip: Clip, source_start: float, source_end: float) -> str:
    """Say WHICH numbers are wrong, and in which time domain.

    Mirrors ``packages/editor-core/src/operations.ts#sourceRangeRejection`` word for word;
    see that docstring for the runs this wording came from. Kept in step by
    ``tests/test_operations_parity.py``.
    """

    def r(value: float) -> str:
        return f"{round(value, 3):g}s"

    cause = (
        f"that needs source {r(source_start)}, which is before the media starts"
        if source_start < -_EPSILON
        else f"that needs source {r(source_start)} to {r(source_end)}, which occupies no time"
    )
    clip_source_end = clip.source_end if clip.source_end is not None else clip.end - clip.start
    return (
        f"{label} produces an invalid source range on {clip.id}: it sits at timeline "
        f"{r(clip.start)} to {r(clip.end)} playing source "
        f"{r(clip.source_start)} to {r(clip_source_end)}, and {cause}. "
        "Timeline times and source times are different domains; use get_clip to read both."
    )


def _apply_trim(timeline: Timeline, op: TrimClip) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    if op.end - op.start <= _EPSILON:
        raise OperationError(
            "invalid_range",
            f"trim_clip would leave clip {op.clip_id} with no duration: "
            f"{round(op.start, 3):g}s → {round(op.end, 3):g}s.",
        )
    clip = loc.clip
    # Speed-aware since schema v15 (ADR 0090). This used to move source in/out by the
    # same delta as the timeline edges regardless of ``speed`` — ADR 0046's documented
    # known limitation, which meant an ordinary trim of a 2x clip was rejected by
    # ``speed_duration_mismatch``. ``_truncate_clip`` owns the mapping for every speed
    # case, so trim, split, delete_range and ripple_delete cannot disagree.
    next_clip = _truncate_clip(clip, op.start, op.end, clip.id)
    new_source_start = next_clip.source_start
    new_source_end = _clip_source_end(next_clip)
    if new_source_start < -_EPSILON or new_source_end - new_source_start <= _EPSILON:
        raise OperationError(
            "invalid_range",
            _source_range_rejection("trim_clip", clip, new_source_start, new_source_end),
        )
    return _replace_clip_at(timeline, loc, next_clip)


def _apply_set_clip_source_range(timeline: Timeline, op: SetClipSourceRange) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    if op.source_start < -_EPSILON or op.source_end - op.source_start <= _EPSILON:
        raise OperationError(
            "invalid_range",
            _source_range_rejection(
                "set_clip_source_range", loc.clip, op.source_start, op.source_end
            ),
        )
    clip = loc.clip
    speed = clip.speed if clip.speed is not None else 1.0
    if speed != 0:
        implied_duration = (op.source_end - op.source_start) / abs(speed)
        if abs(implied_duration - (clip.end - clip.start)) > 1e-6:
            raise OperationError(
                "invalid_range",
                f"set_clip_source_range would change the duration implied by {op.clip_id}'s speed",
            )
    return _replace_clip_at(
        timeline,
        loc,
        clip.model_copy(update={"source_start": op.source_start, "source_end": op.source_end}),
    )


def _apply_set_clip_media(timeline: Timeline, op: SetClipMedia) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    if not op.asset_id or op.source_start < -_EPSILON or op.source_end <= op.source_start:
        raise OperationError("invalid_range", f"set_clip_media is invalid for {op.clip_id}")
    clip = loc.clip
    speed = clip.speed if clip.speed is not None else 1.0
    if speed != 0:
        implied_duration = (op.source_end - op.source_start) / abs(speed)
        if abs(implied_duration - (clip.end - clip.start)) > 1e-6:
            raise OperationError(
                "invalid_range",
                f"set_clip_media would change the duration implied by {op.clip_id}'s speed",
            )
    return _replace_clip_at(
        timeline,
        loc,
        clip.model_copy(
            update={
                "asset_id": op.asset_id,
                "source_start": op.source_start,
                "source_end": op.source_end,
            }
        ),
    )


def _apply_split(timeline: Timeline, op: SplitClip) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    clip = loc.clip
    if op.at <= clip.start + _EPSILON or op.at >= clip.end - _EPSILON:
        raise OperationError(
            "invalid_split", f"split point {op.at} is not strictly inside clip {op.clip_id}"
        )
    offset = op.at - clip.start

    # Keyframes are clip-relative: partition by the split offset, re-base the right side.
    left_keyframes = [
        k.model_copy(deep=True) for k in clip.keyframes if k.time <= offset + _EPSILON
    ]
    right_keyframes = [
        k.model_copy(deep=True, update={"time": k.time - offset})
        for k in clip.keyframes
        if k.time > offset + _EPSILON
    ]

    # Speed-aware since schema v15 (ADR 0090). The old code took the LINEAR fraction of
    # the source span, which is right for a constant rate and wrong for a ramp: on a
    # clip that starts slow and ends fast, the halfway point in TIME is nowhere near the
    # halfway point in FOOTAGE, so a split placed on a gesture cut somewhere else
    # entirely. ``_truncate_clip`` also re-bases the right half's ramp, without which
    # both halves would carry the whole original curve.
    left = _truncate_clip(clip, clip.start, op.at, clip.id).model_copy(
        update={"keyframes": left_keyframes}
    )
    right = _without_text_reveal(
        _truncate_clip(clip, op.at, clip.end, _derive_clip_id(clip.id, "split", op.at))
    ).model_copy(update={"keyframes": right_keyframes})
    clips = list(loc.track.clips)
    clips[loc.clip_index : loc.clip_index + 1] = [left, right]
    return _with_track_clips(timeline, loc.track_index, clips)


def _apply_delete_range(timeline: Timeline, op: DeleteRange) -> Timeline:
    _assert_positive_range(op.start, op.end, "delete_range")
    track, index = _find_track(timeline, op.track_id)
    next_clips: list[Clip] = []
    for clip in track.clips:
        next_clips.extend(_subtract_range(clip, op.start, op.end))
    return _with_track_clips(timeline, index, next_clips)


def _apply_ripple_delete(timeline: Timeline, op: RippleDelete) -> Timeline:
    _assert_positive_range(op.start, op.end, "ripple_delete")
    track, index = _find_track(timeline, op.track_id)
    gap = op.end - op.start
    trimmed: list[Clip] = []
    for clip in track.clips:
        trimmed.extend(_subtract_range(clip, op.start, op.end))
    shifted = [
        clip.model_copy(update={"start": clip.start - gap, "end": clip.end - gap})
        if clip.start >= op.end - _EPSILON
        else clip
        for clip in trimmed
    ]
    return _with_track_clips(timeline, index, _sort_by_start(shifted))


def _apply_move(timeline: Timeline, op: MoveClip) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    _, dest_index = _find_track(timeline, op.to_track_id)
    duration = loc.clip.end - loc.clip.start
    moved = _clone_clip(loc.clip).model_copy(
        update={"track_id": op.to_track_id, "start": op.to_start, "end": op.to_start + duration}
    )
    after_removal = _with_track_clips(
        timeline, loc.track_index, [c for c in loc.track.clips if c.id != op.clip_id]
    )
    dest_clips = after_removal.tracks[dest_index].clips
    return _with_track_clips(after_removal, dest_index, _sort_by_start([*dest_clips, moved]))


def _apply_reorder_clips(
    timeline: Timeline, op: ReorderClips, *, fps: float | None = None
) -> Timeline:
    """Lay ``op.clip_ids`` out gaplessly on their track, preserving every duration.

    Frame-domain arithmetic when the caller knows the fps, seconds otherwise — laying
    five clips end to end in seconds accumulates float error into every boundary after
    the first. Mirrors ``operations.ts#applyReorderClips`` number for number.
    """
    track, track_index = _find_track(timeline, op.track_id)
    by_id = {c.id: c for c in track.clips}

    seen: set[str] = set()
    for clip_id in op.clip_ids:
        if clip_id not in by_id:
            raise OperationError(
                "missing_clip",
                f"reorder_clips: clip '{clip_id}' is not on track '{op.track_id}'. "
                f"List exactly that track's clips, each once, in the order you want them.",
            )
        if clip_id in seen:
            raise OperationError(
                "invalid_order",
                f"reorder_clips: clip '{clip_id}' is listed twice. Each clip appears exactly once.",
            )
        seen.add(clip_id)
    if len(seen) != len(track.clips):
        missing = [c.id for c in track.clips if c.id not in seen]
        shown = ", ".join(missing[:8])
        rest = f", and {len(missing) - 8} more" if len(missing) > 8 else ""
        raise OperationError(
            "invalid_order",
            f"reorder_clips lists {len(op.clip_ids)} of track '{op.track_id}''s "
            f"{len(track.clips)} clips; it must list them all. Missing: {shown}{rest}.",
        )

    anchor = min(c.start for c in track.clips)
    reordered: list[Clip] = []
    if fps is None:
        cursor = anchor
        for clip_id in op.clip_ids:
            clip = by_id[clip_id]
            duration = clip.end - clip.start
            reordered.append(
                _clone_clip(clip).model_copy(update={"start": cursor, "end": cursor + duration})
            )
            cursor += duration
    else:
        frame = seconds_to_frame(anchor, fps)
        for clip_id in op.clip_ids:
            clip = by_id[clip_id]
            # At least one frame: a sub-frame clip must still occupy a boundary, or the
            # next clip starts where this one does and the track acquires an overlap.
            frames = max(1, seconds_to_frame(clip.end, fps) - seconds_to_frame(clip.start, fps))
            reordered.append(
                _clone_clip(clip).model_copy(
                    update={
                        "start": frame_to_seconds(frame, fps),
                        "end": frame_to_seconds(frame + frames, fps),
                    }
                )
            )
            frame += frames
    return _with_track_clips(timeline, track_index, reordered)


def _apply_add_clip(timeline: Timeline, op: AddClip) -> Timeline:
    _assert_positive_range(op.start, op.end, "add_clip")
    _assert_positive_range(op.source_start, op.source_end, "add_clip source")
    clip_id = op.clip_id or _free_clip_id(
        timeline,
        op.track_id,
        op.start,
        _derive_clip_id("clip", op.track_id, op.asset_id, op.start),
    )
    clip = Clip(
        id=clip_id,
        asset_id=op.asset_id,
        track_id=op.track_id,
        start=op.start,
        end=op.end,
        source_start=op.source_start,
        source_end=op.source_end,
    )
    return _insert_clip(timeline, op.track_id, clip)


def _apply_add_text_overlay(timeline: Timeline, op: AddTextOverlay) -> Timeline:
    _assert_positive_range(op.start, op.end, "add_text_overlay")
    clip_id = op.clip_id or text_overlay_clip_id(timeline, op.track_id, op.start)
    clip = Clip(
        id=clip_id,
        asset_id=TEXT_OVERLAY_ASSET_ID,
        track_id=op.track_id,
        start=op.start,
        end=op.end,
        source_start=0.0,
        source_end=op.end - op.start,
        effects=[Effect(id=text_effect_id(clip_id), type="text", params={"text": op.text})],
    )
    return _insert_clip(timeline, op.track_id, clip)


def _apply_add_shape(timeline: Timeline, op: AddShape) -> Timeline:
    _assert_positive_range(op.start, op.end, "add_shape")
    problem = shape_params_problem(op.params)
    if problem is not None:
        raise OperationError("invalid_style", problem)
    clip_id = op.clip_id or shape_clip_id(timeline, op.track_id, op.start)
    clip = Clip(
        id=clip_id,
        asset_id=SHAPE_ASSET_ID,
        track_id=op.track_id,
        start=op.start,
        end=op.end,
        source_start=0.0,
        source_end=op.end - op.start,
        effects=[
            Effect(
                id=shape_effect_id(clip_id),
                type=SHAPE_EFFECT_TYPE,
                params=copy.deepcopy(op.params),
            )
        ],
    )
    return _insert_clip(timeline, op.track_id, clip)


def _apply_add_caption_layer(timeline: Timeline, op: AddCaptionLayer) -> Timeline:
    _assert_positive_range(op.start, op.end, "add_caption_layer")
    clip_id = op.clip_id or _free_clip_id(
        timeline, op.track_id, op.start, _derive_clip_id("caption", op.track_id, op.start)
    )
    clip = Clip(
        id=clip_id,
        asset_id=CAPTION_ASSET_ID,
        track_id=op.track_id,
        start=op.start,
        end=op.end,
        source_start=0.0,
        source_end=op.end - op.start,
        effects=[Effect(id=f"{clip_id}__caption", type="caption", params={})],
    )
    return _insert_clip(timeline, op.track_id, clip)


_KEYFRAME_REPLACE_EPSILON = 0.001


def _apply_add_keyframes(timeline: Timeline, op: AddKeyframes) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    kept = (
        [
            existing
            for existing in loc.clip.keyframes
            if not any(
                incoming.property == existing.property
                and abs(incoming.time - existing.time) <= _KEYFRAME_REPLACE_EPSILON
                for incoming in op.keyframes
            )
        ]
        if op.replace
        else list(loc.clip.keyframes)
    )
    next_clip = loc.clip.model_copy(
        update={"keyframes": [*kept, *(k.model_copy(deep=True) for k in op.keyframes)]}
    )
    return _replace_clip_at(timeline, loc, next_clip)


def _apply_remove_keyframes(timeline: Timeline, op: RemoveKeyframes) -> Timeline:
    """Drop every keyframe matching one of ``op.targets``.

    Reuses ``_KEYFRAME_REPLACE_EPSILON`` so "the keyframe at this time" means exactly
    what it means for ``add_keyframes``' replace — the two must agree, or a
    set-then-clear on one diamond would leave a stray keyframe a millisecond away.
    """
    loc = _find_clip(timeline, op.clip_id)
    keyframes = [
        existing
        for existing in loc.clip.keyframes
        if not any(
            target.property == existing.property
            # No time on the target = clear the whole property.
            and (
                target.time is None or abs(target.time - existing.time) <= _KEYFRAME_REPLACE_EPSILON
            )
            for target in op.targets
        )
    ]
    if len(keyframes) == len(loc.clip.keyframes):
        # Nothing matched: return the SAME timeline so a no-op removal cannot
        # masquerade as a change to anything comparing by identity.
        return timeline
    next_clip = loc.clip.model_copy(update={"keyframes": keyframes})
    return _replace_clip_at(timeline, loc, next_clip)


def _apply_color_grade(timeline: Timeline, op: ApplyColorGrade) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    # Replace an effect with the same id rather than stacking (mirrors TS): an
    # interactive grade panel or re-applied preset updates in place so multiple
    # color_grade effects never compound at render. A distinct id still appends.
    effects = [e for e in loc.clip.effects if e.id != op.effect.id]
    effects.append(op.effect.model_copy(deep=True))
    next_clip = loc.clip.model_copy(update={"effects": effects})
    return _replace_clip_at(timeline, loc, next_clip)


#: EQ shapes that take a boost/cut. The pass filters cut a range outright, so a
#: gain on one is a setting the renderer has nowhere to apply.
_EQ_GAIN_KINDS = frozenset({"low-shelf", "peaking", "high-shelf"})
_EQ_MAX_BANDS = 8
_EQ_FREQUENCY_RANGE = (20.0, 20000.0)
#: The compressor detects peaks in 1 ms blocks, so a faster attack cannot be honoured.
_DYNAMICS_MIN_ATTACK_MS = 1.0
_AUTOMATION_MIN_POINTS = 2


def _validate_audio_chain(op: AdjustAudio, clip_duration: float) -> None:
    """Mirror the TS audio contract rules that decide whether a render is honest.

    Numeric taste ranges stay in the TS contract layer; what is restated here is
    every rule whose violation would otherwise render as *something else* —
    silently dropped bands, an unreachable automation point, an ambiguous curve.
    """
    # An empty band list is the documented "clear the EQ" instruction (mirrors TS).
    if op.eq is not None and op.eq.bands:
        if len(op.eq.bands) > _EQ_MAX_BANDS:
            raise OperationError(
                "broken_audio_link", f"An EQ may carry at most {_EQ_MAX_BANDS} bands"
            )
        low, high = _EQ_FREQUENCY_RANGE
        for index, band in enumerate(op.eq.bands):
            if not low <= band.frequency_hz <= high:
                raise OperationError(
                    "broken_audio_link",
                    f"eq.bands[{index}].frequencyHz must be within {low}..{high} Hz",
                )
            needs_gain = band.kind in _EQ_GAIN_KINDS
            if needs_gain and band.gain_db is None:
                raise OperationError("broken_audio_link", f"A {band.kind} band requires gainDb")
            if not needs_gain and band.gain_db is not None:
                raise OperationError(
                    "broken_audio_link",
                    f"A {band.kind} band cuts a range outright and takes no gainDb",
                )
    if op.dynamics is not None:
        if op.dynamics.ratio < 1.0:
            raise OperationError("broken_audio_link", "dynamics.ratio must be at least 1")
        if op.dynamics.attack_ms < _DYNAMICS_MIN_ATTACK_MS:
            raise OperationError(
                "broken_audio_link",
                f"dynamics.attackMs must be at least {_DYNAMICS_MIN_ATTACK_MS} ms",
            )
        if op.dynamics.release_ms <= 0.0:
            raise OperationError("broken_audio_link", "dynamics.releaseMs must be positive")
    # An empty lane is the documented "clear the automation" instruction.
    if op.automation is not None and op.automation.points:
        if len(op.automation.points) < _AUTOMATION_MIN_POINTS:
            raise OperationError(
                "broken_audio_link",
                f"An automation lane needs at least {_AUTOMATION_MIN_POINTS} points",
            )
        previous = float("-inf")
        for point in op.automation.points:
            if not 0.0 <= point.time_seconds <= clip_duration:
                raise OperationError(
                    "broken_audio_link",
                    f"Automation times must be inside the clip (0..{clip_duration}s)",
                )
            if point.time_seconds <= previous:
                raise OperationError("broken_audio_link", "Automation times must strictly increase")
            previous = point.time_seconds


def _validated_duck_tracks(timeline: Timeline, op: AdjustAudio, own_track_id: str) -> list[str]:
    """The op's trigger tracks, deduplicated in order, after the same checks as TS.

    Mirrors ``duckTriggerContractIssue`` in ``editor-core/src/operation-contract.ts``: each id
    must name an existing, audio-capable track other than the clip's own.
    """
    if op.duck_under_track_ids is None:
        if op.duck_amount_db is not None:
            raise OperationError("broken_audio_link", "duckAmountDb requires duckUnderTrackIds")
        return []
    if not op.duck_under_track_ids:
        raise OperationError(
            "broken_audio_link",
            "duckUnderTrackIds needs at least one track; omit it to remove the duck",
        )
    tracks = {track.id: track for track in timeline.tracks}
    unique = list(dict.fromkeys(op.duck_under_track_ids))
    for track_id in unique:
        sidechain = tracks.get(track_id)
        if sidechain is None:
            raise OperationError(
                "broken_audio_link", f"duckUnderTrackIds references missing track: {track_id}"
            )
        if sidechain.id == own_track_id:
            raise OperationError("broken_audio_link", "Audio cannot duck under its own track")
        if sidechain.type in (TrackType.CAPTION, TrackType.EFFECT):
            raise OperationError(
                "broken_audio_link",
                f"duckUnderTrackIds must reference audio-capable tracks: {track_id}",
            )
    return unique


def _apply_adjust_audio(timeline: Timeline, op: AdjustAudio) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    _validate_audio_chain(op, loc.clip.end - loc.clip.start)
    duck_track_ids = _validated_duck_tracks(timeline, op, loc.track.id)
    effects = [e for e in loc.clip.effects if e.type != "audio_gain"]
    # Only persist specified params, so a gain-only adjust stays minimal (mirrors TS).
    params: dict[str, object] = {"gainDb": op.gain_db}
    if op.fade_in_seconds is not None:
        params["fadeInSeconds"] = op.fade_in_seconds
    if op.fade_out_seconds is not None:
        params["fadeOutSeconds"] = op.fade_out_seconds
    if op.fade_curve is not None:
        params["fadeCurve"] = op.fade_curve
    if op.muted is not None:
        params["muted"] = op.muted
    if op.normalize is not None:
        params["normalize"] = op.normalize
    if duck_track_ids:
        params["duckUnderTrackIds"] = duck_track_ids
    if op.duck_amount_db is not None:
        params["duckAmountDb"] = op.duck_amount_db
    # EQ, compression, and the lane are carried forward when the op omits them
    # (mirrors TS): `adjust_audio` is the "set the level" verb, and rebuilding the
    # effect from the op alone made a gain-only edit silently delete processors
    # authored moments earlier. An omitted processor is not a removal instruction;
    # an empty band list or an empty point list is.
    prior = next((e for e in loc.clip.effects if e.type == "audio_gain"), None)
    prior_params = dict(prior.params) if prior is not None else {}
    if op.eq is not None:
        if op.eq.bands:
            params["eq"] = op.eq.model_dump(by_alias=True, exclude_none=True)
    elif "eq" in prior_params:
        params["eq"] = prior_params["eq"]
    if op.dynamics is not None:
        params["dynamics"] = op.dynamics.model_dump(by_alias=True, exclude_none=True)
    elif "dynamics" in prior_params:
        params["dynamics"] = prior_params["dynamics"]
    # The automation lane is keyframes on this same effect — the schema's own lane
    # shape, evaluated by the keyframe engine both runtimes share (mirrors TS).
    keyframes = (
        [k.model_copy(deep=True) for k in prior.keyframes]
        if op.automation is None and prior is not None
        else []
        if op.automation is None
        else [
            Keyframe(
                id=f"{op.clip_id}__{op.automation.property}__{round(point.time_seconds * 1000)}",
                time=point.time_seconds,
                property=op.automation.property,
                value=point.value,
                easing=point.easing or "linear",
            )
            for point in op.automation.points
        ]
    )
    effects.append(
        Effect(id=f"{op.clip_id}__gain", type="audio_gain", params=params, keyframes=keyframes)
    )
    return _replace_clip_at(timeline, loc, loc.clip.model_copy(update={"effects": effects}))


def _apply_add_transition(timeline: Timeline, op: AddTransition) -> Timeline:
    eligibility = transition_eligibility(
        timeline,
        track_id=op.track_id,
        from_clip_id=op.from_clip_id,
        to_clip_id=op.to_clip_id,
        duration_seconds=op.duration_seconds,
    )
    if not eligibility.ok:
        raise OperationError("invalid_transition", f"add_transition: {eligibility.detail}")
    loc = _find_clip(timeline, op.to_clip_id)
    effect = Effect(
        id=f"{op.to_clip_id}__transition",
        type="transition",
        params={
            "kind": op.kind,
            "durationSeconds": op.duration_seconds,
            "fromClipId": op.from_clip_id,
        },
    )
    # Idempotent by transition id (one transition per incoming clip, id
    # ``{to_clip_id}__transition``): re-adding — e.g. a UI duration-resize or kind
    # swap — replaces in place rather than stacking duplicate transition effects.
    # Mirrors apply_color_grade's replace-by-id precedent.
    effects = [e for e in loc.clip.effects if e.id != effect.id]
    effects.append(effect)
    return _replace_clip_at(timeline, loc, loc.clip.model_copy(update={"effects": effects}))


def _apply_add_mask(timeline: Timeline, op: AddMask) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    masks = list(loc.clip.masks or [])
    if any(existing.id == op.mask.id for existing in masks):
        raise OperationError(
            "duplicate_mask",
            f"Mask id '{op.mask.id}' already exists on clip '{op.clip_id}'. "
            "Use update_mask to change it, or choose a new id.",
        )
    mask = op.mask.model_copy(deep=True)
    if op.index is None:
        masks.append(mask)
    else:
        masks.insert(max(0, min(len(masks), op.index)), mask)
    return _replace_clip_at(timeline, loc, loc.clip.model_copy(update={"masks": masks}))


def _apply_track_object(timeline: Timeline, op: TrackObject) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    params: dict[str, Any] = {"target": op.target}
    if op.region is not None:
        params["region"] = op.region.model_dump()
    if op.engine is not None:
        params["engine"] = op.engine
    keyframes = [k.model_copy(deep=True) for k in op.keyframes] if op.keyframes else []
    effect = Effect(
        id=f"{op.clip_id}__track",
        type="object_track",
        params=params,
        keyframes=keyframes,
    )
    effects = [existing for existing in loc.clip.effects if existing.id != effect.id]
    effects.append(effect)
    return _replace_clip_at(timeline, loc, loc.clip.model_copy(update={"effects": effects}))


def _apply_set_track_flags(timeline: Timeline, op: SetTrackFlags) -> Timeline:
    track, index = _find_track(timeline, op.track_id)
    # Only flags this op targets (value is not None) change; clips are untouched.
    update: dict[str, Any] = {
        flag: value
        for flag, value in (("locked", op.locked), ("hidden", op.hidden), ("muted", op.muted))
        if value is not None
    }
    # ``role`` is keyed on PRESENCE, not on truthiness: ``None`` is the clear instruction,
    # so "was it provided" is the only question, and the flags' ``is not None`` test would
    # read a clear as "leave alone".
    if "role" in op.model_fields_set:
        update["role"] = op.role
    tracks = list(timeline.tracks)
    tracks[index] = track.model_copy(update=update)
    return timeline.model_copy(update={"tracks": tracks})


def _apply_restore_clips(timeline: Timeline, op: RestoreClips) -> Timeline:
    _, index = _find_track(timeline, op.track_id)
    return _with_track_clips(timeline, index, [c.model_copy(deep=True) for c in op.clips])


# Dispatch table keyed on the operation discriminator.
def _apply_set_effect_params(timeline: Timeline, op: SetEffectParams) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    index = next((i for i, e in enumerate(loc.clip.effects) if e.id == op.effect_id), -1)
    if index == -1:
        raise OperationError(
            "missing_effect",
            f"set_effect_params references effect {op.effect_id} not on clip {op.clip_id}",
        )
    existing = loc.clip.effects[index]
    # Shallow-merge the new params over the existing ones (a key set to ``None``
    # clears it — the cross-language "clear" marker, see SetEffectParams). id/type/
    # keyframes are preserved — this edits params only.
    merged = dict(existing.params)
    for key, value in op.params.items():
        if value is None:
            merged.pop(key, None)
        else:
            merged[key] = value
    # A shape's params are re-validated whole, as in TypeScript: a merge that leaves an arrow
    # without a stroke would otherwise land and draw nothing (ADR 0144).
    if existing.type == SHAPE_EFFECT_TYPE:
        problem = shape_params_problem(merged)
        if problem is not None:
            raise OperationError("invalid_style", problem)
    effects = list(loc.clip.effects)
    effects[index] = existing.model_copy(deep=True, update={"params": merged})
    return _replace_clip_at(timeline, loc, loc.clip.model_copy(update={"effects": effects}))


def _apply_set_caption_style(timeline: Timeline, op: SetCaptionStyle) -> Timeline:
    # The typed ``CaptionStyle`` field makes an invalid style unrepresentable at
    # parse time (the Pydantic mirror of TS's defensive re-validation).
    loc = _find_clip(timeline, op.clip_id)
    style = op.caption_style.model_copy(deep=True) if op.caption_style is not None else None
    return _replace_clip_at(
        timeline, loc, _clone_clip(loc.clip).model_copy(update={"caption_style": style})
    )


def _apply_set_clip_speed(
    timeline: Timeline, op: SetClipSpeed, *, fps: float | None = None
) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    speed = op.speed if op.speed is not None else 1.0
    if not (speed == speed and abs(speed) != float("inf")) or speed <= 0:
        raise OperationError(
            "invalid_speed",
            f"set_clip_speed requires a positive, finite speed for clip "
            f"'{op.clip_id}' (got {op.speed}).",
        )
    clip = loc.clip
    source_end = clip.source_end if clip.source_end is not None else clip.end - clip.start
    source_duration = source_end - clip.source_start
    # Canonicalize 1x as *absent* (``None``): a reset lands on a timeline deep-equal
    # to a clip that never had a speed set (mirrors the TS canonical form).
    exact_end = clip.start + source_duration / speed
    end = exact_end if fps is None else _snap_retimed_end(clip.start, exact_end, fps)
    next_clip = _clone_clip(clip).model_copy(
        update={
            "end": end,
            "speed": None if abs(speed - 1.0) <= _EPSILON else speed,
        }
    )
    return _replace_clip_at(timeline, loc, next_clip)


def _fitted_source_span(points: list[SpeedPoint], slot: float, span: float) -> float:
    """Mirror of ``operations.ts#fittedSourceSpan``: the ``s`` where
    ``integrate_rate(points, 0, s) == slot``.

    The solve follows the written curve to its last point or the current span, whichever
    is later, and holds the rate only past both. Holding it from the current span was
    wrong whenever the curve kept changing past it (harness run 11, 2026-09-29: 2.5x to
    0.5x at 2.5 s over a 1.9 s slot overshot to 2.61 s of source that plays for 2.24 s).
    """
    ordered = normalize_ramp(points)
    last_point = ordered[-1].source_time if ordered else 0.0
    horizon = max(span, last_point)
    whole = integrate_rate(points, 0.0, horizon)
    if whole >= slot:
        return source_time_at(points, 0.0, slot, horizon)
    return horizon + (slot - whole) * rate_at(points, horizon)


def _apply_set_clip_speed_ramp(
    timeline: Timeline, op: SetClipSpeedRamp, *, fps: float | None = None
) -> Timeline:
    """Mirror of ``operations.ts#applySetClipSpeedRamp``, frame snap included."""
    loc = _find_clip(timeline, op.clip_id)
    clip = loc.clip
    points = list(op.ramp or [])
    for point in points:
        # A non-positive rate makes the integral divergent and the mapping
        # non-invertible, so it must never reach the render. Mirrors TS's defensive
        # re-validation; the typed model is the primary gate.
        if not (point.rate > 0.0) or point.rate != point.rate:
            raise OperationError(
                "invalid_speed",
                f"set_clip_speed_ramp received an invalid rate for clip '{op.clip_id}': "
                f"{point.rate}.",
            )
    update: dict[str, Any] = {}
    if not points:
        update["speed_ramp"] = None
    else:
        update["speed_ramp"] = [p.model_copy(deep=True) for p in points]
        # A ramp overrides the constant rate entirely; a stale ``speed`` would make the
        # clip's stored data claim two different rates.
        update["speed"] = None
    next_clip = _clone_clip(clip).model_copy(update=update)
    if op.keep_duration and points and clip.source_end is not None:
        # Fit the curve into the slot the clip occupies: the source span becomes what the
        # curve consumes over the current length, solved along the whole written curve
        # (``_fitted_source_span``). ``end`` is untouched.
        consumed = _fitted_source_span(
            points, clip.end - clip.start, clip.source_end - clip.source_start
        )
        # Points past the fitted span are never played and the fit never read them; cut
        # them as a split cuts a piece (mirrors operations.ts, harness run 4, 2026-09-28).
        fitted = next_clip.model_copy(update={"source_end": clip.source_start + consumed})
        fitted = fitted.model_copy(update={"speed_ramp": _rebase_speed_ramp(fitted, 0.0, consumed)})
        return _replace_clip_at(timeline, loc, fitted)
    duration = clip_timeline_duration(next_clip)
    if duration is not None:
        exact_end = clip.start + duration
        next_clip = next_clip.model_copy(
            update={
                "end": exact_end if fps is None else _snap_retimed_end(clip.start, exact_end, fps)
            }
        )
    return _replace_clip_at(timeline, loc, next_clip)


def _apply_set_clip_crop(timeline: Timeline, op: SetClipCrop) -> Timeline:
    # The typed ``CropRect`` field enforces bounds at parse time (Pydantic mirror
    # of TS's defensive ``CropRectSchema`` re-validation).
    loc = _find_clip(timeline, op.clip_id)
    crop = op.crop.model_copy(deep=True) if op.crop is not None else None
    return _replace_clip_at(timeline, loc, _clone_clip(loc.clip).model_copy(update={"crop": crop}))


def _apply_set_clip_blend_mode(timeline: Timeline, op: SetClipBlendMode) -> Timeline:
    loc = _find_clip(timeline, op.clip_id)
    # Canonicalize 'normal' (and None) as *absent*, mirroring set_clip_speed's 1x.
    mode = None if op.blend_mode is None or op.blend_mode == "normal" else op.blend_mode
    return _replace_clip_at(
        timeline, loc, _clone_clip(loc.clip).model_copy(update={"blend_mode": mode})
    )


def _apply_add_layer(timeline: Timeline, op: AddLayer) -> Timeline:
    if any(t.id == op.layer_id for t in timeline.tracks):
        raise OperationError("duplicate_layer", f"Layer id already exists: {op.layer_id}")
    # Clamp the insertion index into [0, len] so an out-of-range z-order slot
    # appends rather than throwing (index 0 = visual front). Mirrors TS.
    at = max(0, min(len(timeline.tracks), op.at_index))
    layer = Track(
        id=op.layer_id,
        type=op.layer_type,
        clips=[c.model_copy(deep=True) for c in (op.clips or [])],
        role=op.role,
    )
    tracks = list(timeline.tracks)
    tracks.insert(at, layer)
    return timeline.model_copy(update={"tracks": tracks})


def _apply_remove_layer(timeline: Timeline, op: RemoveLayer) -> Timeline:
    _, index = _find_track(timeline, op.layer_id)
    tracks = list(timeline.tracks)
    del tracks[index]
    return timeline.model_copy(update={"tracks": tracks})


def _apply_move_layer(timeline: Timeline, op: MoveLayer) -> Timeline:
    _, index = _find_track(timeline, op.layer_id)
    tracks = list(timeline.tracks)
    layer = tracks.pop(index)
    # Clamp into [0, len] after removal so an out-of-range slot lands at an edge.
    to = max(0, min(len(tracks), op.to_index))
    tracks.insert(to, layer)
    return timeline.model_copy(update={"tracks": tracks})


_APPLY: dict[str, Callable[[Timeline, Any], Timeline]] = {
    "trim_clip": _apply_trim,
    "set_clip_source_range": _apply_set_clip_source_range,
    "set_clip_media": _apply_set_clip_media,
    "split_clip": _apply_split,
    "delete_range": _apply_delete_range,
    "ripple_delete": _apply_ripple_delete,
    "move_clip": _apply_move,
    "reorder_clips": _apply_reorder_clips,
    "add_clip": _apply_add_clip,
    "add_text_overlay": _apply_add_text_overlay,
    "add_shape": _apply_add_shape,
    "add_caption_layer": _apply_add_caption_layer,
    "add_keyframes": _apply_add_keyframes,
    "remove_keyframes": _apply_remove_keyframes,
    "apply_color_grade": _apply_color_grade,
    "adjust_audio": _apply_adjust_audio,
    "add_transition": _apply_add_transition,
    "add_mask": _apply_add_mask,
    "track_object": _apply_track_object,
    "set_track_flags": _apply_set_track_flags,
    "set_effect_params": _apply_set_effect_params,
    "set_caption_style": _apply_set_caption_style,
    "set_clip_speed": _apply_set_clip_speed,
    "set_clip_speed_ramp": _apply_set_clip_speed_ramp,
    "set_clip_crop": _apply_set_clip_crop,
    "set_clip_blend_mode": _apply_set_clip_blend_mode,
    "add_layer": _apply_add_layer,
    "remove_layer": _apply_remove_layer,
    "move_layer": _apply_move_layer,
    "restore_clips": _apply_restore_clips,
}


# ---------------------------------------------------------------------------
# invert
# ---------------------------------------------------------------------------

# Ops whose inverse is a snapshot-restore of the track holding ``clip_id``.
_CLIP_RESTORE_OPS = frozenset(
    {
        "split_clip",
        "add_keyframes",
        "remove_keyframes",
        "apply_color_grade",
        "set_effect_params",
        "adjust_audio",
        "add_mask",
        "track_object",
    }
)
# Ops whose inverse is a snapshot-restore of ``track_id``.
_TRACK_RESTORE_OPS = frozenset(
    {
        "delete_range",
        "ripple_delete",
        "add_clip",
        "add_text_overlay",
        "add_shape",
        "add_caption_layer",
        "restore_clips",
    }
)


def invert_operation(timeline_before: Timeline, operation: Operation) -> list[Operation]:
    """Compute the operation(s) that undo ``operation`` against ``timeline_before``.

    Reversibility is a hard requirement (PRD §8.5) and backs undo/redo (PLAN §1.3).

    :param timeline_before: The timeline state before ``operation`` is applied.
    :param operation: The operation to invert.
    :returns: Operations that, applied in order, restore ``timeline_before``.
    :raises OperationError: If ``operation`` references entities missing from
        ``timeline_before``.
    """
    if isinstance(operation, TrimClip):
        loc = _find_clip(timeline_before, operation.clip_id)
        clip = loc.clip
        # An ANIMATED clip inverts by restoring the track, not by trimming back.
        #
        # A head trim re-bases keyframes and resamples the curve at the new start (see
        # ``_rebase_keyframes``), which is deliberately lossy: the points that fell off
        # the front are replaced by one carrying their combined effect. Trimming back
        # out cannot invent them again, so the same-shape inverse would return a clip
        # that looks right and no longer holds the animation it had. This file's rule
        # for an inverse that cannot be exact is ``restore_clips``, and the cost is paid
        # only by clips that actually carry keyframes. Mirrors ``operations.ts``.
        if clip.keyframes:
            return [_restore_for(loc.track)]
        return [TrimClip(clip_id=operation.clip_id, start=clip.start, end=clip.end)]
    if isinstance(operation, SetClipSourceRange):
        clip = _find_clip(timeline_before, operation.clip_id).clip
        source_end = clip.source_end if clip.source_end is not None else clip.end - clip.start
        return [
            SetClipSourceRange(
                clip_id=operation.clip_id,
                source_start=clip.source_start,
                source_end=source_end,
            )
        ]
    if isinstance(operation, SetClipMedia):
        clip = _find_clip(timeline_before, operation.clip_id).clip
        source_end = clip.source_end if clip.source_end is not None else clip.end - clip.start
        return [
            SetClipMedia(
                clip_id=clip.id,
                asset_id=clip.asset_id,
                source_start=clip.source_start,
                source_end=source_end,
            )
        ]
    if isinstance(operation, MoveClip):
        clip = _find_clip(timeline_before, operation.clip_id).clip
        return [MoveClip(clip_id=operation.clip_id, to_track_id=clip.track_id, to_start=clip.start)]
    if isinstance(operation, SetClipSpeedRamp):
        # Same axis as ``set_clip_speed``: each clears the other, so the inverse has to
        # restore whichever the clip actually had. The track snapshot is the established
        # answer where a same-shape inverse cannot be exact (mirrors TS's
        # ``invertSpeedChange`` falling back to ``restore_clips``).
        return [_restore_for(_find_clip(timeline_before, operation.clip_id).track)]
    if isinstance(operation, ReorderClips):
        # The whole clip array is rewritten, so the array itself is the only honest
        # inverse — and it is cheap for exactly the same reason. Mirrors TS.
        return [_restore_for(_find_track(timeline_before, operation.track_id)[0])]
    if operation.type in _CLIP_RESTORE_OPS:
        clip_id = cast(str, operation.clip_id)  # type: ignore[union-attr]
        return [_restore_for(_find_clip(timeline_before, clip_id).track)]
    if isinstance(operation, AddTransition):
        return [_restore_for(_find_clip(timeline_before, operation.to_clip_id).track)]
    if isinstance(operation, SetCaptionStyle):
        # Same-shape inverse: the clip's prior style wholesale (None when unstyled).
        clip = _find_clip(timeline_before, operation.clip_id).clip
        return [SetCaptionStyle(clip_id=operation.clip_id, caption_style=clip.caption_style)]
    if isinstance(operation, SetClipSpeed):
        # Same-shape inverse: the prior speed (None ≡ 1x) deterministically
        # restores the prior ``end`` from the (untouched) source range.
        clip = _find_clip(timeline_before, operation.clip_id).clip
        return [SetClipSpeed(clip_id=operation.clip_id, speed=clip.speed)]
    if isinstance(operation, SetClipCrop):
        clip = _find_clip(timeline_before, operation.clip_id).clip
        return [SetClipCrop(clip_id=operation.clip_id, crop=clip.crop)]
    if isinstance(operation, SetClipBlendMode):
        clip = _find_clip(timeline_before, operation.clip_id).clip
        return [SetClipBlendMode(clip_id=operation.clip_id, blend_mode=clip.blend_mode)]
    if isinstance(operation, AddLayer):
        # Undo an insert by removing the layer it created.
        return [RemoveLayer(layer_id=operation.layer_id)]
    if isinstance(operation, RemoveLayer):
        # Lossless: re-insert the removed layer at its prior z-order with its clips.
        track, index = _find_track(timeline_before, operation.layer_id)
        return [
            AddLayer(
                layer_id=track.id,
                layer_type=track.type,
                at_index=index,
                clips=[c.model_copy(deep=True) for c in track.clips],
                # Lossless includes the mix role: without it, undoing the removal
                # of a music layer restored an unlabelled track and the duck that
                # depended on the label silently stopped applying.
                role=track.role,
            )
        ]
    if isinstance(operation, MoveLayer):
        # Same-shape inverse: move the layer back to the index it occupied before.
        _, index = _find_track(timeline_before, operation.layer_id)
        return [MoveLayer(layer_id=operation.layer_id, to_index=index)]
    if isinstance(operation, SetTrackFlags):
        # Same-shape inverse: restore the prior value of exactly the flags this op
        # touched. Track flags default to False, so an absent flag reads as False.
        track = _find_track(timeline_before, operation.track_id)[0]
        return [
            SetTrackFlags(
                trackId=operation.track_id,
                **({"locked": track.locked} if operation.locked is not None else {}),
                **({"hidden": track.hidden} if operation.hidden is not None else {}),
                **({"muted": track.muted} if operation.muted is not None else {}),
                # Passing it explicitly — even as ``None`` — is what puts ``role`` in
                # ``model_fields_set``, so undoing a label removes it rather than leaving
                # it behind on a track that never had one.
                **({"role": track.role} if "role" in operation.model_fields_set else {}),
            )
        ]
    # _TRACK_RESTORE_OPS — every remaining op carries a ``track_id``.
    track_id = cast(str, operation.track_id)  # type: ignore[union-attr]
    return [_restore_for(_find_track(timeline_before, track_id)[0])]


def _restore_for(track: Track) -> RestoreClips:
    return RestoreClips(track_id=track.id, clips=[c.model_copy(deep=True) for c in track.clips])
