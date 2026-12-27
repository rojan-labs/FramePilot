"""What one exported frame is made of: the render compiler's decisions, without pixels (PX1).

WHY this exists: the export (``compile_timeline``) and the preview are two renderers, and
they drifted — text drawn above pictures it sits under, one picture shown where the export
stacks three, a sped-up clip routed to a renderer that ignores speed. Every one of those
is a disagreement about *what* to draw, not *how*. This module states the "what" once: an
ordered back-to-front list of layers at a sequence time, each with its source frame,
crop, geometry, opacity, blend mode, effects, mask and transition state.

The compiler **consumes** these helpers (track order, under-layer windows and handles,
placement arithmetic, opacity, picture-effect order, text/caption content), so there is
one copy of each decision on the Python side. ``packages/editor-core/src/frame-plan.ts`` is
the TypeScript twin, and ``tests/fixtures/frame-plan/*.json`` pins the two together field
by field (plan/background-removal-ai/09-PREVIEW-EXPORT-PARITY.md, PX1.3).

What this deliberately does NOT describe: raster sizes of text and captions (they depend
on font metrics, which only the pixel stage has), integer rounding MoviePy/ffmpeg apply to
a resized or cropped frame, and the decode-size caps of P7.5. Those are pixel concerns and
belong to the PX4 oracle. Geometry here is the exact float the compiler asks for.

Quirks of today's export are described, not fixed: burned captions sit above every track in
caption-track list order, and an effect layer applies to the finished frame whatever its lane
position. A plan that "corrected" them would stop being a description of the export. (A still's
crop, opacity and transitions used to be on this list; plan/elements EL2a made the export honour
them, and the plan describes that. Masks and edge styles on stills are still video-only.)
"""

from __future__ import annotations

import logging
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, NamedTuple

from framepilot_engine.effects.speed_curve import has_speed_ramp, rate_at, source_time_at
from framepilot_engine.effects.transform import (
    ROTATION,
    animated_properties,
    evaluate_clip_transform,
)
from framepilot_engine.render import transition_catalog, transitions
from framepilot_engine.render.captions import resolve_caption_cue
from framepilot_engine.render.edge_styles import EdgeStyleRefusal, clip_edge_styles
from framepilot_engine.render.frame_grid import SOURCE_FRAME_SLACK_SECONDS, source_frame_index
from framepilot_engine.render.shape_geometry import ShapeBounds, shape_bounds, shape_clip_params
from framepilot_engine.render.text_overlay import text_overlay_layout
from framepilot_engine.render.text_reveal import revealed_characters
from framepilot_engine.timeline.models import (
    Clip,
    Effect,
    EffectLayer,
    LayerMaskClipSource,
    MaskLayer,
    Project,
    Track,
    TrackType,
)
from framepilot_engine.timeline.synthetic_assets import clip_render_kind, synthetic_clip_kind

_log = logging.getLogger(__name__)

PICTURE_KINDS = frozenset({"video", "image"})

#: How close two clips must sit to count as one cut. See the compiler's note on ADR 0146.
CUT_ADJACENCY_TOLERANCE = 1e-3

#: How much of a neighbour's handle an under-layer may borrow, as a multiple of the ramp.
UNDERLAY_HANDLE_SLACK = 1.05

#: The export composites on black (``CompositeVideoClip(bg_color=(0, 0, 0))``).
BACKGROUND_RGB = (0, 0, 0)

#: How far a title's slide In/Out travels, as a fraction of the frame HEIGHT (plan/elements EL2a).
#: Frame-relative, not text-box-relative, so the frame plan can state the offset without the
#: raster's size — which only the pixel stage knows — and the preview and the export agree.
TITLE_SLIDE_TRAVEL = 0.05

#: The scale a title's pop In/Out starts from (and ends at, going out).
TITLE_POP_FROM = 0.7

#: What an absent ``animDurationSeconds`` means: the editor's default for a new title.
TITLE_ANIMATION_DEFAULT_SECONDS = 0.4

#: The In/Out presets a title can carry; anything else reads as ``none``.
TITLE_ANIMATIONS = frozenset({"none", "fade", "slide-up", "slide-down", "pop"})

#: The picture effects the compiler applies per clip, in the order it applies them. ``blur``
#: (``render/clip_blur.py``) runs last, so a blurred region carries the grade it would have had.
PICTURE_EFFECT_ORDER = ("color_grade", "lut", "blur")


class FramePlanError(ValueError):
    """A frame plan could not be derived (e.g. a sample time that is not finite)."""


# ---------------------------------------------------------------------------
# Decisions shared with the compiler
# ---------------------------------------------------------------------------


def clip_kind(clip: Clip, track: Track, asset_kinds: Mapping[str, str | None]) -> str:
    """Derive a clip's renderable kind from its asset (or synthetic id) and its track.

    ``timeline/synthetic_assets.py`` is the one definition; this keeps the renderer's name.
    """
    return clip_render_kind(clip.asset_id, asset_kinds.get(clip.asset_id), track.type)
    return "video"


def clips_in_sequence(track: Track) -> list[Clip]:
    """A track's clips in sequence order — the order the compiler places them in."""
    return sorted(track.clips, key=lambda entry: entry.start)


def uses_legacy_transition_path(clip: Clip) -> bool:
    """True when the incoming transition renders through the pre-catalog envelope path."""
    effect = next((e for e in clip.effects if e.type == "transition"), None)
    if effect is None or effect.params.get("disabled") is True:
        return False
    kind = str(effect.params.get("kind", ""))
    return transitions.is_legacy_kind(kind) and transitions.read_alignment(effect.params) == "start"


def legacy_transition(clip: Clip) -> transitions.Transition | None:
    """The envelope-path transition entering ``clip``; ``None`` when it takes the catalog path."""
    return transitions.transition_from_clip(clip) if uses_legacy_transition_path(clip) else None


def exit_plays_reversed(clip: Clip, render_kind: str) -> bool:
    """A layer's own exit (no partner clip after it) of a kind that is not a closing mask.

    plan/elements EL7: the renderers play such a kind's entrance backwards, so a slide leaves the
    way it came in. The outgoing half of a cut is not one: the next shot animates over it.
    """
    effect = next(
        (e for e in clip.effects if e.type == transitions.TRANSITION_OUT_EFFECT_TYPE), None
    )
    return (
        effect is not None
        and "toClipId" not in effect.params
        and not transition_catalog.exits_by_mask(render_kind)
    )


def live_catalog_transitions(
    clip: Clip, use_legacy: bool
) -> list[tuple[str, transitions.Transition]]:
    """The catalog-path transitions on ``clip``, ``(role, transition)``, outgoing first."""
    incoming = None if use_legacy else transitions.resolve_from_clip(clip, "in")
    outgoing = transitions.resolve_from_clip(clip, "out")
    return [
        (role, tr)
        for role, tr in (("out", outgoing), ("in", incoming))
        if tr is not None and not tr.is_cut and tr.duration > 0.0
    ]


def transition_underlay_window(
    clip: Clip, neighbour: Clip, role: str
) -> tuple[float, float] | None:
    """The sequence span a transition on ``clip`` needs picture underneath it.

    A transition is stamped on butt-joined clips as an effect, not as an overlap, so the
    reveal would composite over black without an under-layer borrowed from the neighbour.

    :param clip: The clip carrying the transition effect.
    :param neighbour: The clip on the other side of the cut.
    :param role: ``"in"`` (ramp after the cut, on the incoming clip) or ``"out"``.
    :returns: ``(start, end)`` in sequence seconds, or ``None`` when the two clips are not
        adjacent (a transition on a non-cut renders nothing and needs no underlay).
    """
    transition = transitions.resolve_from_clip(clip, role)
    if transition is None or transition.is_cut or transition.duration <= 0.0:
        return None
    in_seconds, out_seconds = transitions.transition_window(
        transition.alignment, transition.duration
    )
    span = in_seconds if role == "in" else out_seconds
    if span <= 0.0:
        return None
    if role == "in":
        if abs(neighbour.end - clip.start) > CUT_ADJACENCY_TOLERANCE:
            return None
        return (clip.start, min(clip.end, clip.start + span))
    if abs(clip.end - neighbour.start) > CUT_ADJACENCY_TOLERANCE:
        return None
    return (max(clip.start, clip.end - span), clip.end)


def transition_neighbour(
    clip: Clip,
    role: str,
    adjacent: Clip | None,
    by_id: Mapping[str, Clip],
) -> Clip | None:
    """The clip a transition on ``clip`` transitions with: the named one, else the adjacent one."""
    wanted = "transition" if role == "in" else transitions.TRANSITION_OUT_EFFECT_TYPE
    effect = next((entry for entry in clip.effects if entry.type == wanted), None)
    if effect is None:
        return None
    key = "fromClipId" if role == "in" else "toClipId"
    named = effect.params.get(key)
    if isinstance(named, str) and named in by_id:
        return by_id[named]
    return adjacent


@dataclass(frozen=True)
class Underlay:
    """A picture placed UNDER a transition ramp, borrowed from the neighbour's handle."""

    role: str
    neighbour: Clip
    window: tuple[float, float]


def transition_underlays(
    clip: Clip,
    track: Track,
    position: int,
    ordered: Sequence[Clip],
    asset_kinds: Mapping[str, str | None],
) -> list[Underlay]:
    """Every under-layer a video clip needs, in placement order (``in`` then ``out``)."""
    by_id = {entry.id: entry for entry in ordered}
    found: list[Underlay] = []
    for role, adjacent in (
        ("in", ordered[position - 1] if position > 0 else None),
        ("out", ordered[position + 1] if position + 1 < len(ordered) else None),
    ):
        neighbour = transition_neighbour(clip, role, adjacent, by_id)
        if neighbour is None or clip_kind(neighbour, track, asset_kinds) != "video":
            continue
        window = transition_underlay_window(clip, neighbour, role)
        if window is None:
            continue
        found.append(Underlay(role=role, neighbour=neighbour, window=window))
    return found


def underlay_clock_offset(neighbour: Clip, window: tuple[float, float]) -> float:
    """What an under-layer adds to its local time to read the neighbour's keyframes.

    An under-layer is the neighbour carried past its out-point (``in``) or before its in-point
    (``out``), so it is drawn as the neighbour draws itself: its reframe on its OWN clip clock,
    extended across the cut. Keyframes hold outside their span, so past the last one the
    transform holds its last value and before the first it holds the first. Mirrors
    ``underlayClipTime`` in ``frame-plan.ts``.
    """
    return window[0] - float(neighbour.start)


@dataclass(frozen=True)
class UnderlayMaterial:
    """Where an under-layer's picture comes from in the neighbour's asset.

    ``subclip`` plays from ``handle_start`` at ``rate`` source seconds a second (negative for a
    reversed neighbour); ``hold`` freezes the frame at ``edge_time`` because the neighbour is
    cut to the edge of its asset, or is itself a freeze.
    """

    mode: str
    handle_start: float
    span: float
    edge_time: float
    rate: float = 1.0
    #: How far the mask clock runs ahead of the picture's source time: one source frame for a
    #: reversed neighbour (:func:`video_source_time` against :func:`mask_source_time`), else 0.
    mask_lead: float = 0.0

    def source_time(self, local: float) -> float:
        """The source second shown ``local`` seconds into the ramp."""
        if self.mode != "subclip":
            return self.edge_time
        return (local if self.rate == 1.0 else self.rate * local) + self.handle_start

    def mask_time(self, local: float) -> float:
        """The source second the neighbour's mask stack is evaluated at (#161).

        The second of the picture shown, so a mask stays on what it was drawn on: moving on past
        the cut with a playing handle, still over a held frame. Keyframes and tracks hold outside
        their span as they do anywhere, so for a shape this is exact, not an approximation.
        """
        return self.source_time(local) + self.mask_lead


def underlay_rate(neighbour: Clip, role: str) -> float:
    """Source seconds a second the neighbour plays at on the side of the cut it is carried over.

    A ramp holds its end point's rate outside its own span, as ``rate_at`` does everywhere else.
    """
    if has_speed_ramp(neighbour):
        end = neighbour.source_end if neighbour.source_end is not None else neighbour.source_start
        edge = float(end) - float(neighbour.source_start) if role == "in" else 0.0
        return rate_at(list(neighbour.speed_ramp or []), edge)
    return 1.0 if neighbour.speed is None else float(neighbour.speed)


def underlay_material(
    neighbour: Clip,
    role: str,
    window: tuple[float, float],
    source_duration: float,
    source_fps: float | None = None,
) -> UnderlayMaterial | None:
    """Resolve what an under-layer shows, given the neighbour's asset duration.

    The neighbour goes on past its cut as it was playing (#161): slow motion stays slow, a
    reversed shot keeps going backwards, a freeze stays frozen.

    :param source_fps: The asset's rate, which a reversed clip's source time depends on (see
        :func:`video_source_time`).
    :returns: The material, or ``None`` for a reversed neighbour whose rate is unknown.
    """
    start, end = window
    span = end - start
    rate = underlay_rate(neighbour, role)
    source_start = float(neighbour.source_start)
    # An absent `source_end` means the clip plays to the END of its asset: no handle.
    source_end = float(neighbour.source_end) if neighbour.source_end is not None else None
    # Clear of the end by more than the slack, or the held frame would be the one after the last.
    last = source_duration - 2 * SOURCE_FRAME_SLACK_SECONDS

    def material(handle_start: float, available: float, edge: float) -> UnderlayMaterial:
        plays = rate != 0.0 and available >= abs(rate) * span
        return UnderlayMaterial(
            mode="subclip" if plays else "hold",
            handle_start=handle_start,
            span=span,
            edge_time=max(0.0, min(edge, last)),
            rate=rate,
            mask_lead=1 / source_fps if rate < 0.0 and source_fps is not None else 0.0,
        )

    if rate == 0.0:
        return material(source_start, 0.0, source_start)
    borrow = abs(rate) * span * UNDERLAY_HANDLE_SLACK
    if rate < 0.0:
        if source_fps is None:
            return None
        # Where `video_source_time` puts the reversed clip at its out-point and its in-point.
        frame = 1 / source_fps
        if role == "in":
            handle_start = source_start - frame
            return material(handle_start, handle_start, handle_start)
        first = min(source_duration if source_end is None else source_end, source_duration) - frame
        handle_start = min(source_duration - frame, first + borrow)
        return material(handle_start, handle_start - first, first)
    if role == "in":
        handle_start = source_duration if source_end is None else source_end
        return material(handle_start, max(0.0, source_duration - handle_start), handle_start)
    handle_start = max(0.0, source_start - borrow)
    return material(handle_start, source_start - handle_start, source_start)


def _grades_in_draw_order(clip: Clip) -> list[Effect]:
    """The clip's grades: unmasked first, then the masked ones, bottom of the mask list up."""
    grades = [effect for effect in clip.effects if effect.type == "color_grade"]
    targets = (mask.target for mask in reversed(clip.masks or []))
    # A dict and not a set: a grade two masks limit draws once, at its first place.
    limited = dict.fromkeys(target.effect_id for target in targets if target.kind == "effect")
    primary = [effect for effect in grades if effect.id not in limited]
    return primary + [effect for id_ in limited for effect in grades if effect.id == id_]


def picture_effects(clip: Clip) -> list[Effect]:
    """The per-clip picture effects the compiler applies, in apply order (grade, LUT, blur).

    EVERY ``color_grade`` applies: the ones no mask limits first (the primary), then each masked
    correction, from the bottom of the clip's mask list up (ADR 0208). A mask that is switched
    off still marks its grade as a correction, so the order does not move with the switch. The
    stored order cannot decide this: re-solving the primary puts it last on the clip, which drew
    the base grade on top of its corrections. The TypeScript twin is ``gradesInDrawOrder``
    (``clip-grades.ts``), held to this one by the frame-plan vectors.

    A LUT and a blur stay one per clip (the blur has one shared id; the first LUT is the one
    drawn).
    """
    found: list[Effect] = []
    for effect_type in PICTURE_EFFECT_ORDER:
        if effect_type == "color_grade":
            found.extend(_grades_in_draw_order(clip))
            continue
        effect = next((e for e in clip.effects if e.type == effect_type), None)
        if effect is not None:
            found.append(effect)
    return found


def enabled_masks(clip: Clip) -> list[MaskLayer]:
    """The clip's enabled mask layers, top first: the stack the export evaluates (schema v22)."""
    return [mask for mask in (clip.masks or []) if mask.enabled]


def mask_source_time(clip: Clip, local: float) -> float:
    """The ASSET source second a clip's mask stack is evaluated at, clip-local ``local``.

    Mask keyframes live on the source clock (ADR 0178). This is the continuous speed-stage
    mapping (``render.masks.clip_source_clock``): ramp, freeze, forward and reverse speed.
    Unlike :func:`video_source_time` it needs no probed fps, because the mask is attached
    after the speed stage and sampled at the clip's own time, not at a decoded frame.
    """
    start = float(clip.source_start)
    end = float(clip.source_end if clip.source_end is not None else clip.source_start)
    if has_speed_ramp(clip):
        span = max(0.0, end - start)
        return start + source_time_at(list(clip.speed_ramp or []), 0.0, float(local), span)
    speed = 1.0 if clip.speed is None else float(clip.speed)
    if speed == 0.0:
        return start
    if speed < 0.0:
        return end + local * speed
    return start + local * speed


#: What a ``matte`` layer of an under-layer reads when its artifact does not hold the picture's
#: frame: the nearest frame it does hold (#161). Only an under-layer carries it. A matte is made
#: with a handle a transition plays into (``sourceRangeWithHandles``), so this is what is left past
#: the handle: a matte made for a slower shot or a shorter transition. The held frame is exact for
#: a subject that stays still and an approximation for one that moves.
MATTE_HOLD_NEAREST = "hold-nearest"


def _mask_plan_json(
    clip: Clip, source_time: float, source_frame: int | None, *, under_layer: bool = False
) -> dict[str, Any] | None:
    """The clip's enabled mask stack at asset source second ``source_time``.

    A ``matte`` layer also names its artifact and the SOURCE FRAME its matte frame is read for:
    the picture's own decoded frame (BR2), never a frame derived from the mask clock. On an
    ``under_layer`` it says so when that frame may be missing (:data:`MATTE_HOLD_NEAREST`).
    """
    masks = enabled_masks(clip)
    if not masks:
        return None
    layers: list[dict[str, Any]] = []
    for mask in masks:
        target: dict[str, Any] = {"kind": mask.target.kind}
        if mask.target.kind == "effect":
            target["effectId"] = mask.target.effect_id
        layer: dict[str, Any] = {
            "id": mask.id,
            "kind": mask.kind,
            "mode": str(mask.mode.value),
            "invert": mask.invert,
            "space": str(mask.space.value),
            "featherModel": str(mask.feather_model.value),
            "target": target,
        }
        if mask.kind == "matte":
            layer["matte"] = {
                "artifactKey": mask.artifact.key,
                "sourceFrame": source_frame,
                **({"outsideArtifact": MATTE_HOLD_NEAREST} if under_layer else {}),
            }
        if mask.kind == "layer":
            layer["layer"] = {"source": layer_source_json(mask), "channel": str(mask.channel)}
        layers.append(layer)
    return {"sourceTime": source_time, "layers": layers}


def layer_source_json(mask: Any) -> dict[str, str]:
    """A ``layer`` mask's source as the plan (and the schema) spells it."""
    source = mask.source
    if isinstance(source, LayerMaskClipSource):
        return {"kind": "clip", "clipId": source.clip_id}
    return {"kind": "track", "trackId": str(source.track_id)}


@dataclass(frozen=True)
class LayerMatteSources:
    """What enabled track mattes consume (MK8.2): clips and whole tracks drawn ONLY as a matte.

    A clip or track another clip reads as its ``layer`` mask is its matte, not part of the
    picture — Premiere's Track Matte Key and CapCut's text-as-mask both hide it — so the export
    renders it for the matte and does not composite it. Only video clips on visible video tracks
    draw a stack (the compiler's rule), so only their layer masks consume anything.
    """

    clip_ids: frozenset[str] = frozenset()
    track_ids: frozenset[str] = frozenset()

    def consumes(self, track_id: str, clip_id: str | None, for_clip_id: str | None) -> bool:
        """Whether a plan layer (a clip's own layer, or an under-layer for one) is a matte."""
        if track_id in self.track_ids:
            return True
        return (clip_id is not None and for_clip_id is None and clip_id in self.clip_ids) or (
            for_clip_id is not None and for_clip_id in self.clip_ids
        )


def layer_matte_sources(
    project: Project, asset_kinds: Mapping[str, str | None]
) -> LayerMatteSources:
    """The clips and tracks consumed as track mattes by enabled ``layer`` masks."""
    clip_ids: set[str] = set()
    track_ids: set[str] = set()
    for track in project.timeline.tracks:
        if track.type != TrackType.VIDEO or track.hidden:
            continue
        for clip in track.clips:
            if clip_kind(clip, track, asset_kinds) != "video":
                continue
            for mask in enabled_masks(clip):
                if mask.kind != "layer":
                    continue
                source = mask.source
                if source.kind == "clip":
                    clip_ids.add(source.clip_id)
                else:
                    track_ids.add(source.track_id)
    return LayerMatteSources(frozenset(clip_ids), frozenset(track_ids))


def _layer_mask_plan_json(layer: EffectLayer, t: float) -> dict[str, Any]:
    """An effect layer's enabled frame-space mask stack (MK5.2), or nothing when unmasked.

    Unlike a clip's stack this is on the LAYER's clock — seconds from its ``start`` — and its
    geometry is output-frame pixels, so there is no source time and no crop to report.
    """
    masks = [mask for mask in (layer.masks or []) if mask.enabled]
    if not masks:
        return {}
    return {
        "mask": {
            "localTime": max(0.0, t - layer.start),
            "layers": [
                {
                    "id": mask.id,
                    "kind": mask.kind,
                    "mode": str(mask.mode.value),
                    "invert": mask.invert,
                    "featherModel": str(mask.feather_model.value),
                }
                for mask in masks
            ],
        }
    }


def fit_scale(
    source_size: tuple[float, float], target: tuple[int, int], *, fit_to_frame: bool
) -> float:
    """The base scale a layer is placed at: contain-fit for media, 1 for pre-rasterized layers."""
    if not fit_to_frame:
        return 1.0
    clip_w, clip_h = source_size
    target_w, target_h = target
    return float(min(target_w / clip_w, target_h / clip_h))


def cropped_size(clip: Clip, size: tuple[float, float]) -> tuple[float, float]:
    """What the clip's crop leaves of a ``size`` picture, in exact fractions of its pixels."""
    width, height = float(size[0]), float(size[1])
    crop = clip.crop
    return (width, height) if crop is None else (crop.width * width, crop.height * height)


def exact_picture_size(
    clip: Clip, decoded: tuple[int, int], media_size: tuple[float, float] | None
) -> tuple[float, float]:
    """The exact size of a clip's cropped picture, whose shape decides where it is laid out.

    The raster itself cannot say: a crop keeps whole source pixels, a different number of them
    depending on where it sits, and a capped decode rounds to even ones.

    :param decoded: The source as it was decoded, before the crop. Used when ``media_size`` is
        unknown, or is another shape than the file has (a stale probe must not stretch it).
    :param media_size: The asset's probed display size, which the frame plan measures.
    """
    whole = (float(decoded[0]), float(decoded[1]))
    if media_size is not None:
        skew = abs(media_size[0] * whole[1] - media_size[1] * whole[0])
        # A decode rounds each side by up to a pixel.
        if skew <= media_size[0] + media_size[1]:
            whole = media_size
    return cropped_size(clip, whole)


class PixelRect(NamedTuple):
    """Whole frame pixels a picture covers."""

    x: int
    y: int
    width: int
    height: int


def pixel_rect(left: float, top: float, width: float, height: float) -> PixelRect:
    """The rectangle with each EDGE at its nearest whole pixel.

    Edges, not a position and a size: two pictures meeting at 959.7 both stop there, so nothing
    shows between them, and a picture growing about its centre grows evenly on both sides.
    """
    x, y = _nearest_pixel(left), _nearest_pixel(top)
    return PixelRect(
        x,
        y,
        max(1, _nearest_pixel(left + width) - x),
        max(1, _nearest_pixel(top + height) - y),
    )


def _nearest_pixel(value: float) -> int:
    """The nearest whole pixel; a half goes down, so an odd-sized title keeps its place.

    The first rounding drops float noise, which would tear edges meeting on a half apart.
    """
    return math.ceil(round(value, 6) - 0.5)


@dataclass(frozen=True)
class TitleEnvelope:
    """A title's In/Out animation at one instant: opacity, vertical offset, scale.

    ``dy`` is a fraction of the frame height, positive downwards.
    """

    opacity: float = 1.0
    dy: float = 0.0
    scale: float = 1.0


IDENTITY_TITLE_ENVELOPE = TitleEnvelope()


def _title_params(clip: Clip) -> Mapping[str, Any] | None:
    if synthetic_clip_kind(clip.asset_id) != "text":
        return None
    effect = next((e for e in clip.effects if e.type == "text"), None)
    return None if effect is None else effect.params


def _title_animation(value: Any) -> str:
    return value if isinstance(value, str) and value in TITLE_ANIMATIONS else "none"


def _title_animation_seconds(params: Mapping[str, Any]) -> float:
    raw = params.get("animDurationSeconds", TITLE_ANIMATION_DEFAULT_SECONDS)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return TITLE_ANIMATION_DEFAULT_SECONDS
    return max(0.0, float(raw))


def title_envelope_animates(clip: Clip) -> bool:
    """True when a title carries an In or Out preset that moves or fades it."""
    params = _title_params(clip)
    if params is None or _title_animation_seconds(params) <= 0.0:
        return False
    return (
        _title_animation(params.get("inAnimation")) != "none"
        or _title_animation(params.get("outAnimation")) != "none"
    )


def _title_part(kind: str, progress: float, sign: float) -> TitleEnvelope:
    away = 1.0 - progress
    travel = away * TITLE_SLIDE_TRAVEL * sign
    if kind == "fade":
        return TitleEnvelope(opacity=progress)
    if kind == "slide-up":
        return TitleEnvelope(opacity=progress, dy=travel)
    if kind == "slide-down":
        return TitleEnvelope(opacity=progress, dy=-travel)
    if kind == "pop":
        return TitleEnvelope(
            opacity=progress, scale=TITLE_POP_FROM + (1.0 - TITLE_POP_FROM) * progress
        )
    return IDENTITY_TITLE_ENVELOPE


def title_envelope_at(clip: Clip, t: float) -> TitleEnvelope:
    """A title's In/Out envelope at clip-local ``t`` (identity for anything that is not a title).

    The intro eases in over the first ``animDurationSeconds`` and the outro out over the last;
    their opacity and scale multiply and their offsets add, so a clip short enough to overlap
    both still reads sensibly. The math is ``apps/web-editor/src/editor/textOverlay.ts``'s, with
    the slide measured against the frame (``TITLE_SLIDE_TRAVEL``).
    """
    if not title_envelope_animates(clip):
        return IDENTITY_TITLE_ENVELOPE
    params = _title_params(clip)
    assert params is not None
    seconds = _title_animation_seconds(params)
    duration = float(clip.end - clip.start)
    in_progress = min(1.0, max(0.0, t / seconds))
    out_progress = min(1.0, max(0.0, (duration - t) / seconds))
    intro = _title_part(_title_animation(params.get("inAnimation")), in_progress, 1.0)
    outro = _title_part(_title_animation(params.get("outAnimation")), out_progress, -1.0)
    return TitleEnvelope(
        opacity=intro.opacity * outro.opacity,
        dy=intro.dy + outro.dy,
        scale=intro.scale * outro.scale,
    )


def layer_scale_at(clip: Clip, t: float, transition: transitions.Transition | None) -> float:
    """The authored scale at clip-local ``t`` times a title's pop and a geometry transition's
    zoom (no base fit)."""
    scale = evaluate_clip_transform(clip, t).scale * title_envelope_at(clip, t).scale
    if transition is not None and transitions.affects_geometry(transition):
        scale *= transitions.scale_at(transition, t)
    return scale


def authored_offset_scale(
    target: tuple[int, int], project_size: tuple[int, int] | None
) -> tuple[float, float]:
    """Target pixels per project pixel, per axis: what a keyframed ``x``/``y`` is multiplied by.

    WHY: ``x``/``y`` keyframes are offsets from the frame centre in PROJECT pixels — the unit the
    editor, the AI tools and the preview author them in (the monitor scales them to its canvas).
    Everything else a layer is placed by is already relative to the frame it is drawn on (the
    fit, a title's ``xPercent``, a transition's travel), so a frame grab or review render at a
    smaller size than the project used to move only the ``x``/``y`` part by full project pixels:
    a reframing pan's ends slid the picture off a 288 x 512 grab entirely and showed black.

    :param project_size: The project's ``(width, height)``; ``None`` when ``target`` is the
        project frame. A non-positive dimension leaves that axis unscaled.
    """
    if project_size is None:
        return (1.0, 1.0)
    project_w, project_h = project_size
    return (
        target[0] / project_w if project_w > 0 else 1.0,
        target[1] / project_h if project_h > 0 else 1.0,
    )


def authored_offset_at(
    clip: Clip, t: float, target: tuple[int, int], project_size: tuple[int, int] | None
) -> tuple[float, float]:
    """The clip's keyframed ``x``/``y`` at clip-local ``t``, converted to ``target`` pixels."""
    transform = evaluate_clip_transform(clip, t)
    scale_x, scale_y = authored_offset_scale(target, project_size)
    return (transform.x * scale_x, transform.y * scale_y)


def layer_stretch_at(clip: Clip, t: float) -> tuple[float, float]:
    """The clip's non-uniform stretch ``(scaleX, scaleY)`` at clip-local ``t``; ``(1, 1)`` when
    it keyframes neither. It multiplies :func:`layer_scale_at` per axis, in the layer's own axes
    (before rotation), so a squashed picture still turns about its centre."""
    transform = evaluate_clip_transform(clip, t)
    return transform.scale_x, transform.scale_y


def layer_axis_scales_at(
    clip: Clip, t: float, base_scale: float, transition: transitions.Transition | None
) -> tuple[float, float]:
    """The layer's horizontal and vertical scale at clip-local ``t``, base fit included.

    ``base x layer_scale_at x stretch`` per axis. Unstretched, both equal the uniform
    ``base_scale * layer_scale_at(...)`` bit for bit (a product with 1.0 is exact), so every
    size computed from these is the size computed before the stretch existed.
    """
    scale = base_scale * layer_scale_at(clip, t, transition)
    stretch_x, stretch_y = layer_stretch_at(clip, t)
    return scale * stretch_x, scale * stretch_y


def layer_position_at(
    clip: Clip,
    t: float,
    source_size: tuple[float, float],
    base_scale: float,
    target: tuple[int, int],
    centre: tuple[float, float],
    transition: transitions.Transition | None,
    *,
    project_size: tuple[int, int] | None,
) -> tuple[float, float]:
    """The layer's top-left in frame pixels at clip-local ``t`` (the compiler's ``position_at``).

    :param project_size: The frame the clip's ``x``/``y`` keyframes were authored in (see
        :func:`authored_offset_scale`); ``None`` when ``target`` is that frame.
    """
    target_w, target_h = target
    clip_w, clip_h = source_size
    centre_x, centre_y = centre
    offset_x, offset_y = authored_offset_at(clip, t, target, project_size)
    scale_x, scale_y = layer_axis_scales_at(clip, t, base_scale, transition)
    width = clip_w * scale_x
    height = clip_h * scale_y
    dx, dy = (
        transitions.offset_at(transition, t, target_w, target_h)
        if transition is not None and transitions.affects_geometry(transition)
        else (0.0, 0.0)
    )
    dy += title_envelope_at(clip, t).dy * target_h
    return (centre_x - width / 2 + offset_x + dx, centre_y - height / 2 + offset_y + dy)


def layer_opacity_at(clip: Clip, t: float, transition: transitions.Transition | None) -> float:
    """Keyframed opacity at clip-local ``t`` times a title's In/Out and a legacy fade's envelope."""
    opacity = evaluate_clip_transform(clip, t).opacity * title_envelope_at(clip, t).opacity
    if transition is not None and transitions.affects_opacity(transition):
        opacity *= transitions.opacity_at(transition, t)
    return opacity


def text_overlay_text(clip: Clip) -> tuple[str, Mapping[str, Any]] | None:
    """A text clip's words and style params, or ``None`` when it draws nothing."""
    text_effect = next((e for e in clip.effects if e.type == "text"), None)
    text = str(text_effect.params.get("text", "")) if text_effect is not None else ""
    if not text.strip():
        return None
    return text, (text_effect.params if text_effect is not None else {})


def caption_tracks(project: Project) -> list[Track]:
    """Caption tracks the burn-in draws, in LIST order (which puts ``tracks[0]`` lowest)."""
    return [
        track
        for track in project.timeline.tracks
        if track.type == TrackType.CAPTION and not track.hidden
    ]


def back_to_front(per_track: Sequence[Any]) -> list[Any]:
    """Track lists in composite order: ``tracks[0]`` is the visual front, so it goes last."""
    return list(reversed(per_track))


def layer_is_active(start: float, end: float, t: float) -> bool:
    """MoviePy's ``is_playing`` for a layer placed at ``start`` for ``end - start`` seconds."""
    return start <= t < start + (end - start)


def video_source_time(
    clip: Clip, local: float, source_fps: float | None, asset_duration: float | None
) -> float | None:
    """The source time MoviePy reads for a video clip at clip-local ``local``.

    Mirrors the compiler's ``_subclipped_source`` then ``_apply_speed`` time chain operation
    for operation, so the value is exact rather than approximately equal:

    * ramp: ``source_time_at(ramp, 0, local, span) + source_start``;
    * freeze (``speed == 0``): ``source_start``;
    * ``speed`` absent or 1: ``local + source_start``;
    * positive speed (``MultiplySpeed``): ``speed * local + source_start``;
    * reverse (``TimeMirror`` then ``MultiplySpeed(|speed|)``):
      ``subclip_duration - |speed| * local - 1 / fps + source_start``, which needs the
      probed source fps (``None`` when it is unknown).
    """
    start = float(clip.source_start)
    if has_speed_ramp(clip):
        if clip.source_end is None:
            return None
        max_source = float(clip.source_end) - start
        return source_time_at(list(clip.speed_ramp or []), 0.0, float(local), max_source) + start
    speed = clip.speed
    if speed is None or speed == 1.0:
        return local + start
    if speed == 0.0:
        return 0.0 + start
    if speed > 0.0:
        return speed * local + start
    if source_fps is None:
        return None
    end = clip.source_end
    if end is not None and asset_duration is not None and end >= asset_duration:
        end = None
    if end is None:
        if asset_duration is None:
            return None
        end = asset_duration
    subclip_duration = end - start
    magnitude = abs(speed)
    mirrored_at = local if magnitude == 1.0 else magnitude * local
    return subclip_duration - mirrored_at - 1 / source_fps + start


# ---------------------------------------------------------------------------
# The plan
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class LayerSource:
    asset_id: str
    asset_kind: str
    time: float | None
    frame: int | None

    def to_json(self) -> dict[str, Any]:
        return {
            "assetId": self.asset_id,
            "assetKind": self.asset_kind,
            "time": self.time,
            "frame": self.frame,
        }


@dataclass(frozen=True)
class LayerGeometry:
    """Where a layer lands. ``left/top/width/height`` are ``None`` for text and captions,
    whose raster size depends on font metrics only the pixel stage has.

    ``scale`` is the uniform scale (base fit x authored ``scale`` x a title's pop x a geometry
    transition's zoom); ``stretch_x``/``stretch_y`` are the clip's ``scaleX``/``scaleY`` on top
    of it, so the layer's horizontal scale is ``scale * stretch_x`` and its vertical
    ``scale * stretch_y``. They are written only when the layer is stretched, so plans of
    unstretched layers are unchanged.
    """

    base_scale: float
    scale: float
    anchor_x: float
    anchor_y: float
    rotation: float
    left: float | None = None
    top: float | None = None
    width: float | None = None
    height: float | None = None
    stretch_x: float = 1.0
    stretch_y: float = 1.0

    def to_json(self) -> dict[str, Any]:
        stretch: dict[str, Any] = (
            {"stretchX": self.stretch_x, "stretchY": self.stretch_y}
            if self.stretch_x != 1.0 or self.stretch_y != 1.0
            else {}
        )
        return {
            **stretch,
            "baseScale": self.base_scale,
            "scale": self.scale,
            "anchorX": self.anchor_x,
            "anchorY": self.anchor_y,
            "rotation": self.rotation,
            "left": self.left,
            "top": self.top,
            "width": self.width,
            "height": self.height,
        }


@dataclass(frozen=True)
class TransitionState:
    role: str
    kind: str
    path: str
    render_kind: str
    progress: float
    eased: float
    #: A layer exit played as its entrance backwards (plan/elements EL7): ``eased`` is then the
    #: entrance's, at ``1 - progress``. Only written when true.
    reversed: bool = False

    def to_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "role": self.role,
            "kind": self.kind,
            "path": self.path,
            "renderKind": self.render_kind,
            "progress": self.progress,
            "eased": self.eased,
        }
        if self.reversed:
            out["reversed"] = True
        return out


@dataclass(frozen=True)
class PlanLayer:
    kind: str
    role: str
    track_id: str
    clip_id: str | None
    for_clip_id: str | None
    local_time: float
    source: LayerSource | None = None
    text: str | None = None
    crop: dict[str, float] | None = None
    geometry: LayerGeometry | None = None
    opacity: float = 1.0
    blend_mode: str = "normal"
    effects: list[dict[str, Any]] = field(default_factory=list)
    mask: dict[str, Any] | None = None
    transitions: list[TransitionState] = field(default_factory=list)
    #: MK8.2: rendered only as another clip's track matte, never composited itself.
    matte_only: bool = False
    #: MK9.2: the clip's cut-out edge styles, bottom first (``render/edge_styles.py``).
    edge_styles: list[dict[str, Any]] = field(default_factory=list)
    #: Shapes (schema v25): the frame-pixel rectangle the engine's raster covers, untransformed.
    shape: ShapeBounds | None = None
    #: Text overlays with a typewriter reveal (schema v28, #152): the characters on screen while
    #: it is still typing, ``None`` for the finished text.
    revealed_characters: int | None = None

    def to_json(self) -> dict[str, Any]:
        # ``matteOnly``, ``edgeStyles``, ``shape`` and ``revealedCharacters`` are written only when
        # set, so plans without a track matte, an edge style, a shape or a reveal are unchanged.
        extra: dict[str, Any] = {"matteOnly": True} if self.matte_only else {}
        if self.edge_styles:
            extra["edgeStyles"] = self.edge_styles
        if self.shape is not None:
            extra["shape"] = self.shape.to_json()
        if self.revealed_characters is not None:
            extra["revealedCharacters"] = self.revealed_characters
        return {
            **extra,
            "kind": self.kind,
            "role": self.role,
            "trackId": self.track_id,
            "clipId": self.clip_id,
            "forClipId": self.for_clip_id,
            "localTime": self.local_time,
            "source": None if self.source is None else self.source.to_json(),
            "text": self.text,
            "crop": self.crop,
            "geometry": None if self.geometry is None else self.geometry.to_json(),
            "opacity": self.opacity,
            "blendMode": self.blend_mode,
            "effects": self.effects,
            "mask": self.mask,
            "transitions": [state.to_json() for state in self.transitions],
        }


@dataclass(frozen=True)
class FramePlan:
    time: float
    width: int
    height: int
    background: tuple[int, int, int]
    layers: list[PlanLayer]
    frame_effects: list[dict[str, Any]]

    def to_json(self) -> dict[str, Any]:
        return {
            "time": self.time,
            "width": self.width,
            "height": self.height,
            "background": list(self.background),
            "layers": [layer.to_json() for layer in self.layers],
            "frameEffects": self.frame_effects,
        }


@dataclass(frozen=True)
class _Context:
    project: Project
    t: float
    target: tuple[int, int]
    #: The project's frame, which ``x``/``y`` keyframes are authored in (``authored_offset_at``).
    project_size: tuple[int, int]
    asset_kinds: dict[str, str | None]
    asset_sizes: dict[str, tuple[float, float]]
    asset_durations: dict[str, float | None]
    source_fps: Mapping[str, float]
    source_frame_times: Mapping[str, Sequence[float]]
    matte_sources: LayerMatteSources = field(default_factory=LayerMatteSources)


def _crop_json(clip: Clip) -> dict[str, float] | None:
    crop = clip.crop
    if crop is None:
        return None
    return {"x": crop.x, "y": crop.y, "width": crop.width, "height": crop.height}


def _picture_geometry(
    ctx: _Context,
    clip: Clip,
    local: float,
    *,
    transition: transitions.Transition | None,
) -> LayerGeometry | None:
    size = ctx.asset_sizes.get(clip.asset_id)
    if size is None:
        return None
    source_size = cropped_size(clip, size)
    base = fit_scale(source_size, ctx.target, fit_to_frame=True)
    centre = (ctx.target[0] / 2, ctx.target[1] / 2)
    scale = base * layer_scale_at(clip, local, transition)
    stretch_x, stretch_y = layer_stretch_at(clip, local)
    left, top = layer_position_at(
        clip,
        local,
        source_size,
        base,
        ctx.target,
        centre,
        transition,
        project_size=ctx.project_size,
    )
    width = source_size[0] * (scale * stretch_x)
    height = source_size[1] * (scale * stretch_y)
    return LayerGeometry(
        base_scale=base,
        scale=scale,
        anchor_x=left + width / 2,
        anchor_y=top + height / 2,
        rotation=evaluate_clip_transform(clip, local).rotation,
        left=left,
        top=top,
        width=width,
        height=height,
        stretch_x=stretch_x,
        stretch_y=stretch_y,
    )


def _effects_json(clip: Clip) -> list[dict[str, Any]]:
    return [{"type": e.type, "params": dict(e.params)} for e in picture_effects(clip)]


def _transition_states(clip: Clip, local: float) -> list[TransitionState]:
    use_legacy = uses_legacy_transition_path(clip)
    states: list[TransitionState] = []
    legacy = legacy_transition(clip)
    if legacy is not None and legacy.duration > 0.0 and 0.0 <= local < legacy.duration:
        states.append(
            TransitionState(
                role="in",
                kind=legacy.kind,
                path="legacy",
                render_kind="",
                progress=transitions.progress(local, legacy.duration),
                eased=transitions.eased_progress(legacy, local),
            )
        )
    duration = float(clip.end - clip.start)
    for role, tr in live_catalog_transitions(clip, use_legacy):
        progress = transitions.progress_at(role, local, tr, duration)
        if progress is None:
            continue
        reversed_exit = role == "out" and exit_plays_reversed(clip, tr.render_kind)
        states.append(
            TransitionState(
                role=role,
                kind=tr.kind,
                path="catalog",
                render_kind=tr.render_kind,
                progress=progress,
                # A reversed exit draws the entrance as it was 1 - p of the way through.
                eased=transitions.ease(tr, 1.0 - progress if reversed_exit else progress),
                reversed=reversed_exit,
            )
        )
    return states


def _video_layer(ctx: _Context, track: Track, clip: Clip) -> PlanLayer:
    local = ctx.t - clip.start
    fps = ctx.source_fps.get(clip.asset_id)
    source_time = video_source_time(clip, local, fps, ctx.asset_durations.get(clip.asset_id))
    frame = source_frame_index(source_time, fps, ctx.source_frame_times.get(clip.asset_id))
    transition = legacy_transition(clip)
    return PlanLayer(
        kind="picture",
        role="clip",
        track_id=track.id,
        clip_id=clip.id,
        for_clip_id=None,
        local_time=local,
        source=LayerSource(clip.asset_id, "video", source_time, frame),
        crop=_crop_json(clip),
        geometry=_picture_geometry(ctx, clip, local, transition=transition),
        opacity=layer_opacity_at(clip, local, transition),
        blend_mode=_blend(clip),
        effects=_effects_json(clip),
        mask=_mask_plan_json(clip, mask_source_time(clip, local), frame),
        transitions=_transition_states(clip, local),
        edge_styles=_edge_styles_json(clip),
    )


def _edge_styles_json(clip: Clip) -> list[dict[str, Any]]:
    """The clip's edge styles as the plan carries them: kind and clamped params, bottom first.

    A malformed style is left out here; the compile refuses it before rendering.
    """
    try:
        styles = clip_edge_styles(clip)
    except EdgeStyleRefusal:
        return []
    return [{"kind": style.kind, "params": dict(style.params)} for style in styles]


def _image_layer(ctx: _Context, track: Track, clip: Clip) -> PlanLayer:
    """A still: its crop, opacity, masks, transitions and edge styles, as a video's (EL2a, EL2b).

    Its mask stack is in its own pixels and runs on the clip's source clock, with no source
    frame; its edge styles trace the stack times its own alpha. A still borrows no under-layer:
    its ramp composites over whatever is beneath it.
    """
    local = ctx.t - clip.start
    transition = legacy_transition(clip)
    return PlanLayer(
        kind="picture",
        role="clip",
        track_id=track.id,
        clip_id=clip.id,
        for_clip_id=None,
        local_time=local,
        source=LayerSource(clip.asset_id, "image", None, None),
        crop=_crop_json(clip),
        geometry=_picture_geometry(ctx, clip, local, transition=transition),
        opacity=layer_opacity_at(clip, local, transition),
        blend_mode=_blend(clip),
        effects=_effects_json(clip),
        mask=_mask_plan_json(clip, mask_source_time(clip, local), None),
        transitions=_transition_states(clip, local),
        edge_styles=_edge_styles_json(clip),
    )


def _underlay_layer(ctx: _Context, track: Track, clip: Clip, underlay: Underlay) -> PlanLayer:
    neighbour = underlay.neighbour
    start, _ = underlay.window
    local = ctx.t - start
    duration = ctx.asset_durations.get(neighbour.asset_id)
    fps = ctx.source_fps.get(neighbour.asset_id)
    material = (
        None
        if duration is None
        else underlay_material(neighbour, underlay.role, underlay.window, duration, fps)
    )
    source_time = None if material is None else material.source_time(local)
    frame = source_frame_index(source_time, fps, ctx.source_frame_times.get(neighbour.asset_id))
    clock = local + underlay_clock_offset(neighbour, underlay.window)
    return PlanLayer(
        kind="picture",
        role="underlay",
        track_id=track.id,
        clip_id=neighbour.id,
        for_clip_id=clip.id,
        local_time=local,
        source=LayerSource(neighbour.asset_id, "video", source_time, frame),
        crop=_crop_json(neighbour),
        # The neighbour's reframe on its own clock, without its transition (AL40).
        geometry=_picture_geometry(ctx, neighbour, clock, transition=None),
        opacity=layer_opacity_at(neighbour, clock, None),
        blend_mode=_blend(neighbour),
        effects=_effects_json(neighbour),
        # Its masks at the source second it shows; unknown media shows no picture to mask.
        mask=None
        if material is None
        else _mask_plan_json(neighbour, material.mask_time(local), frame, under_layer=True),
    )


def _text_layer(ctx: _Context, track: Track, clip: Clip) -> PlanLayer | None:
    content = text_overlay_text(clip)
    if content is None:
        return None
    text, params = content
    local = ctx.t - clip.start
    layout = text_overlay_layout(params, ctx.target[0], ctx.target[1])
    transform = evaluate_clip_transform(clip, local)
    # A title takes its opacity, its In/Out envelope and its transitions like a picture does
    # (EL2a). The anchor is `layer_position_at`'s centre: independent of the raster's size.
    transition = legacy_transition(clip)
    dx, dy = (
        transitions.offset_at(transition, local, ctx.target[0], ctx.target[1])
        if transition is not None and transitions.affects_geometry(transition)
        else (0.0, 0.0)
    )
    dy += title_envelope_at(clip, local).dy * ctx.target[1]
    offset_x, offset_y = authored_offset_at(clip, local, ctx.target, ctx.project_size)
    return PlanLayer(
        kind="text",
        role="clip",
        track_id=track.id,
        clip_id=clip.id,
        for_clip_id=None,
        local_time=local,
        text=text,
        geometry=LayerGeometry(
            base_scale=1.0,
            scale=layer_scale_at(clip, local, transition),
            anchor_x=layout.centre_x + offset_x + dx,
            anchor_y=layout.centre_y + offset_y + dy,
            rotation=transform.rotation,
            stretch_x=transform.scale_x,
            stretch_y=transform.scale_y,
        ),
        opacity=layer_opacity_at(clip, local, transition),
        blend_mode=_blend(clip),
        # EL2b: the masks a title takes (a track matte, a Frame-space shape, a key) and the
        # edge styles that trace its glyphs, as `_compile_text_clip` draws them.
        mask=_mask_plan_json(clip, mask_source_time(clip, local), None),
        transitions=_transition_states(clip, local),
        edge_styles=_edge_styles_json(clip),
        revealed_characters=revealed_characters(text, params, local, clip.end - clip.start),
    )


def _shape_layer(ctx: _Context, track: Track, clip: Clip) -> PlanLayer | None:
    """A shape as the export places its raster: ``fit_to_frame=False`` around the bounds' centre,
    with the clip's transform, opacity and transitions like a title (plan/elements EL4a)."""
    params = shape_clip_params(clip)
    if params is None:
        return None
    local = ctx.t - clip.start
    rotates = ROTATION in animated_properties(clip)
    bounds = shape_bounds(params, ctx.target[0], ctx.target[1], rotates=rotates)
    centre_x, centre_y = bounds.centre
    transform = evaluate_clip_transform(clip, local)
    transition = legacy_transition(clip)
    dx, dy = (
        transitions.offset_at(transition, local, ctx.target[0], ctx.target[1])
        if transition is not None and transitions.affects_geometry(transition)
        else (0.0, 0.0)
    )
    scale = layer_scale_at(clip, local, transition)
    offset_x, offset_y = authored_offset_at(clip, local, ctx.target, ctx.project_size)
    anchor_x = centre_x + offset_x + dx
    anchor_y = centre_y + offset_y + dy
    width = bounds.width * (scale * transform.scale_x)
    height = bounds.height * (scale * transform.scale_y)
    return PlanLayer(
        kind="shape",
        role="clip",
        track_id=track.id,
        clip_id=clip.id,
        for_clip_id=None,
        local_time=local,
        geometry=LayerGeometry(
            base_scale=1.0,
            scale=scale,
            anchor_x=anchor_x,
            anchor_y=anchor_y,
            rotation=transform.rotation,
            left=anchor_x - width / 2,
            top=anchor_y - height / 2,
            width=width,
            height=height,
            stretch_x=transform.scale_x,
            stretch_y=transform.scale_y,
        ),
        opacity=layer_opacity_at(clip, local, transition),
        blend_mode=_blend(clip),
        transitions=_transition_states(clip, local),
        shape=bounds,
    )


def _blend(clip: Clip) -> str:
    mode = clip.blend_mode
    return "normal" if mode is None else str(mode.value)


def _track_layers(ctx: _Context, track: Track) -> list[PlanLayer]:
    """One track's active layers in the compiler's placement order, track mattes marked."""
    return [
        replace(layer, matte_only=True)
        if ctx.matte_sources.consumes(layer.track_id, layer.clip_id, layer.for_clip_id)
        else layer
        for layer in _placed_track_layers(ctx, track)
    ]


def _placed_track_layers(ctx: _Context, track: Track) -> list[PlanLayer]:
    if track.hidden:
        return []
    ordered = clips_in_sequence(track)
    layers: list[PlanLayer] = []
    for position, clip in enumerate(ordered):
        kind = clip_kind(clip, track, ctx.asset_kinds)
        if kind == "image":
            if layer_is_active(clip.start, clip.end, ctx.t):
                layers.append(_image_layer(ctx, track, clip))
        elif kind == "video":
            for underlay in transition_underlays(clip, track, position, ordered, ctx.asset_kinds):
                if layer_is_active(underlay.window[0], underlay.window[1], ctx.t):
                    layers.append(_underlay_layer(ctx, track, clip, underlay))
            if layer_is_active(clip.start, clip.end, ctx.t):
                layers.append(_video_layer(ctx, track, clip))
        elif kind == "text" and layer_is_active(clip.start, clip.end, ctx.t):
            text_layer = _text_layer(ctx, track, clip)
            if text_layer is not None:
                layers.append(text_layer)
        elif kind == "shape" and layer_is_active(clip.start, clip.end, ctx.t):
            shape_layer = _shape_layer(ctx, track, clip)
            if shape_layer is not None:
                layers.append(shape_layer)
    return layers


def _has_picture_anywhere(project: Project, asset_kinds: Mapping[str, str | None]) -> bool:
    for track in project.timeline.tracks:
        if track.hidden:
            continue
        for clip in track.clips:
            kind = clip_kind(clip, track, asset_kinds)
            if kind in PICTURE_KINDS or (kind == "text" and text_overlay_text(clip) is not None):
                return True
            if kind == "shape" and shape_clip_params(clip) is not None:
                return True
    return False


def _has_audio_anywhere(project: Project, asset_kinds: Mapping[str, str | None]) -> bool:
    return any(
        not track.muted and any(clip_kind(c, track, asset_kinds) == "audio" for c in track.clips)
        for track in project.timeline.tracks
    )


def _caption_layers(ctx: _Context) -> list[PlanLayer]:
    layers: list[PlanLayer] = []
    for track in caption_tracks(ctx.project):
        for clip in track.clips:
            cue = resolve_caption_cue(clip, ctx.project.transcript)
            if not cue.text.strip() or not layer_is_active(clip.start, clip.end, ctx.t):
                continue
            layers.append(
                PlanLayer(
                    kind="caption",
                    role="clip",
                    track_id=track.id,
                    clip_id=clip.id,
                    for_clip_id=None,
                    local_time=ctx.t - clip.start,
                    text=cue.text,
                    blend_mode=_blend(clip),
                )
            )
    return layers


def frame_plan_at(
    project: Project,
    t: float,
    *,
    target: tuple[int, int] | None = None,
    burn_captions: bool = False,
    source_fps: Mapping[str, float] | None = None,
    source_frame_times: Mapping[str, Sequence[float]] | None = None,
) -> FramePlan:
    """Describe the exported frame at sequence time ``t``, back to front.

    :param project: The project to describe.
    :param t: Sequence time in seconds.
    :param target: Output frame size; defaults to the project resolution, as the preview uses.
        At another size the plan is the project-size plan scaled: keyframed ``x``/``y`` are
        project pixels and are converted to ``target`` pixels (:func:`authored_offset_scale`).
    :param burn_captions: Whether the export burns caption tracks in.
    :param source_fps: Probed frame rate per asset id. Needed for frame numbers and for
        reverse playback, whose time mirror is one source frame short.
    :param source_frame_times: For variable-frame-rate sources only, each frame's pts in seconds
        from the first frame (``pts_reader.VideoTiming.relative_seconds``); their frame numbers
        follow the pts-exact reader.
    :raises FramePlanError: If ``t`` is not a finite number.
    """
    if t != t or t in (float("inf"), float("-inf")):
        raise FramePlanError(f"Frame plan time must be finite, got {t!r}.")
    size = target or (project.resolution.width, project.resolution.height)
    # Display-corrected (PAR + rotation, PX2.9): the size the compiler decodes and fits.
    asset_sizes: dict[str, tuple[float, float]] = {}
    for asset in project.assets:
        media = asset.media
        display = media.display_size() if media is not None else None
        if display is not None:
            asset_sizes[asset.id] = display
    ctx = _Context(
        project=project,
        t=t,
        target=size,
        project_size=(project.resolution.width, project.resolution.height),
        asset_kinds={asset.id: asset.kind for asset in project.assets},
        asset_sizes=asset_sizes,
        asset_durations={asset.id: asset.duration_seconds for asset in project.assets},
        source_fps=dict(source_fps or {}),
        source_frame_times=dict(source_frame_times or {}),
        matte_sources=layer_matte_sources(
            project, {asset.id: asset.kind for asset in project.assets}
        ),
    )
    layers: list[PlanLayer] = []
    for track_layers in back_to_front(
        [_track_layers(ctx, track) for track in project.timeline.tracks]
    ):
        layers.extend(track_layers)
    timeline_end = max((c.end for tr in project.timeline.tracks for c in tr.clips), default=0.0)
    if (
        not _has_picture_anywhere(project, ctx.asset_kinds)
        and _has_audio_anywhere(project, ctx.asset_kinds)
        and layer_is_active(0.0, timeline_end, t)
    ):
        # The compiler's black stand-in for an audio-only timeline, as long as the timeline.
        layers.append(
            PlanLayer(
                kind="solid", role="clip", track_id="", clip_id=None, for_clip_id=None, local_time=t
            )
        )
    if burn_captions:
        layers.extend(_caption_layers(ctx))
    frame_effects = [
        {
            "trackId": track.id,
            "layerId": layer.id,
            "kind": layer.kind,
            "effectId": layer.effect_id,
            "params": dict(layer.params),
            "intensity": layer.strength,
            **_layer_mask_plan_json(layer, t),
        }
        for track, layer in project.timeline.active_effect_layers_at(t)
    ]
    _log.debug(
        "frame plan at %.6f: %d layers, %d frame effects", t, len(layers), len(frame_effects)
    )
    return FramePlan(
        time=t,
        width=size[0],
        height=size[1],
        background=BACKGROUND_RGB,
        layers=layers,
        frame_effects=frame_effects,
    )
