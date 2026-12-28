"""Timeline → MoviePy composition compiler (plan 2.2).

WHY: the render engine must turn a declarative :class:`Project` timeline into a
concrete MoviePy clip **deterministically** — the same project always compiles to
the same composition, which is what makes golden-media tests and "reliability
over magic" (PRD §3.6) possible.

Two concerns are split so most of the logic is testable without MoviePy or real
media:

* **Pure timeline math** — :func:`timeline_duration`, :func:`expected_render`,
  :func:`unsupported_track_types`. No I/O, no MoviePy; 100% unit-testable.
* **Composition** — :func:`compile_timeline` builds the MoviePy clip and is
  covered by integration tests against tiny generated media.

Scope: the deterministic baseline composites **video** and **audio** tracks
(position by timeline start, trim by source in/out, letterbox-fit to the preset
frame). On top of the fit, per-clip **transform keyframes** are now applied
(Phase 5): ``scale`` (zoom/punch-in), ``x``/``y`` (reframing), and ``rotation``
animate as MoviePy time-varying functions via
:mod:`framepilot_engine.effects.transform`; a per-clip **color grade** (the
``color_grade`` effect) is applied per frame via
:mod:`framepilot_engine.render.color`; per-clip **audio** (gain, mute,
peak-normalize, fade in/out, and presence ducking — the ``adjust_audio`` effect)
is composed into one time-varying gain in the mixer via
:mod:`framepilot_engine.audio.mixing`. When ``burn_captions`` is set,
caption-track clips are burned in (Phase 3.3): their text is reconstructed from
the project transcript and rasterized to an overlay (see
:mod:`framepilot_engine.render.captions`). Per-clip **opacity** and **transitions**
(fade / cross-dissolve via opacity, push / zoom via geometry, blur) now render too
(Phase 6) via :mod:`framepilot_engine.render.transitions` and the clip mask.
Text overlays (``add_text_overlay``, clip kind ``text``) are burned in
unconditionally — their ``text`` effect is rasterized and composited centered in
the frame (see :mod:`framepilot_engine.render.text_overlay`) — so an applied text
overlay always renders, never silently drops. Caption tracks still burn in only
when ``burn_captions`` is set; anything not yet rendered is reported by
:func:`unsupported_track_types` / :func:`unsupported_animated_properties`, never
silently dropped. A clip's constant ``speed`` (schema v6 time-remap) is applied via
:func:`_apply_speed` (MoviePy's ``vfx.MultiplySpeed``) before it is placed, so a
sped-up/slow-mo clip's rendered segment actually matches its (derived) timeline
span — see that function's docstring for the pitch-shift tradeoff this MVP accepts.
A clip's optional ``crop`` rect (schema v7) is applied via :func:`_apply_crop`
(MoviePy's ``vfx.Crop``) right after subclipping and before speed/color-grade/
mask/placement, so the crop is the frame every later stage operates on. A clip's
optional ``blend_mode`` (schema v8) changes *how* its picture layer composites
against whatever is beneath it: :func:`_composite_one_by_one` folds it in with the
:mod:`framepilot_engine.render.blend` per-channel formulas (see that module and
``docs/adr/0048-clip-blend-mode-schema-v8.md`` for the base/blend layer
convention), still respecting the clip's own alpha. When no clip in the
timeline sets a non-``'normal'`` blend mode, compositing takes the original
single-``CompositeVideoClip`` fast path — byte-identical to pre-v8 renders.

**Effect layers (schema v13, ADR 0088)** are the one stage that is deliberately
NOT per-clip. Everything above transforms a single clip's picture; an effect layer
transforms the frame composited from every visible track beneath it, for its own
time range. :func:`framepilot_engine.render.frame_effects.apply_effect_layers`
therefore wraps the finished composite — after all tracks are folded together and
after burned captions, before audio is attached — and a timeline with no effect
layers passes through untouched, so pre-v13 projects render byte-identically and
pay no per-frame cost.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Any, NamedTuple

import numpy as np

# Imported for its effect before any audio reader is built here (see the module).
import framepilot_engine.render.moviepy_compat  # noqa: F401
from framepilot_engine.audio.filters import (
    apply_audio_filter,
    build_clip_filter,
    peak_normalize_gain_db,
)
from framepilot_engine.audio.mixing import (
    apply_gain_envelope,
    automation_envelope,
    db_to_gain,
    duck_gain_at,
    fade_gain_at,
    sample_envelope,
)
from framepilot_engine.effects.speed_curve import (
    has_speed_ramp,
    integrate_rate,
    source_time_at,
)
from framepilot_engine.effects.transform import (
    OPACITY,
    ROTATION,
    animated_properties,
    deferred_transform_properties,
    evaluate_clip_transform,
    has_rendered_transform,
)
from framepilot_engine.media.assets import AssetIndex
from framepilot_engine.render import transitions
from framepilot_engine.render.authored_tail import authored_dark_tail, fall_start
from framepilot_engine.render.blend import apply_blend_mode
from framepilot_engine.render.caption_templates import layer_caption_style
from framepilot_engine.render.captions import (
    CaptionRaster,
    caption_style_is_animated,
    render_caption_raster,
    resolve_caption_cue,
)
from framepilot_engine.render.channel_resize import ChannelResize
from framepilot_engine.render.clip_blur import (
    CLIP_BLUR_EFFECT_TYPE,
    apply_clip_blur,
    clip_blur_amount,
)
from framepilot_engine.render.clip_transitions import (
    moves_layer,
    open_axes,
    room_for,
    transitioned_frame,
    with_room,
)
from framepilot_engine.render.color import (
    CubeLut,
    apply_color_grade,
    apply_lut,
    color_grade_from_params,
    parse_cube_lut,
)
from framepilot_engine.render.edge_styles import (
    EdgeStyleRefusal,
    apply_edge_styles,
    clip_edge_styles,
    contour_smoothing,
    edge_distance_scale,
)
from framepilot_engine.render.frame_effects import apply_effect_layers
from framepilot_engine.render.frame_masks import layer_mask_stack
from framepilot_engine.render.frame_plan import (
    UnderlayMaterial,
    back_to_front,
    caption_tracks,
    clips_in_sequence,
    exact_picture_size,
    fit_scale,
    frame_plan_at,
    layer_axis_scales_at,
    layer_is_active,
    layer_matte_sources,
    layer_opacity_at,
    layer_position_at,
    legacy_transition,
    live_catalog_transitions,
    picture_effects,
    pixel_rect,
    text_overlay_text,
    title_envelope_animates,
    transition_underlays,
    underlay_clock_offset,
    underlay_material,
    uses_legacy_transition_path,
    video_source_time,
)
from framepilot_engine.render.frame_plan import (
    clip_kind as clip_kind,
)
from framepilot_engine.render.frame_plan import (
    transition_underlay_window as transition_underlay_window,
)
from framepilot_engine.render.idle_decoders import current_idle_decoders
from framepilot_engine.render.key_mask import despill
from framepilot_engine.render.layer_mattes import (
    LayerMatteFrame,
    LayerMatteRefusal,
    LayerMatteResolver,
    PicturePlacement,
    assert_layer_sources,
)
from framepilot_engine.render.mask_stack import (
    ANALYTIC_KINDS,
    SHAPE_KINDS,
    ClipMaskStacks,
    MaskStackRefusal,
    clip_mask_stacks,
    masked_pixels,
    mix_by_alpha,
)
from framepilot_engine.render.matte_edges import decontaminate
from framepilot_engine.render.matte_media import assert_media_unchanged
from framepilot_engine.render.mattes import (
    MatteFrame,
    MatteFrameMissing,
    MatteReader,
    MatteRefusal,
    MatteRefusalCode,
    PreparedMatte,
    assert_frames_align,
    prepare_matte,
)
from framepilot_engine.render.picture_window import (
    PictureWindow,
)
from framepilot_engine.render.presets import ExportPreset
from framepilot_engine.render.pts_reader import (
    VideoTiming,
    VideoTimingError,
    reader_frame_index,
    use_pts_reader,
    video_timing,
)
from framepilot_engine.render.resources import close_clip_tree
from framepilot_engine.render.reuse_budget import ReuseSlot
from framepilot_engine.render.shape_catalog import shape_descriptor
from framepilot_engine.render.shape_geometry import shape_clip_params
from framepilot_engine.render.shape_raster import rasterize_shape
from framepilot_engine.render.text_overlay import (
    rasterize_text_overlay_layers,
    text_overlay_layout,
)
from framepilot_engine.render.text_reveal import revealed_characters
from framepilot_engine.render.tracks import TrackArtifact, TrackRefusal, prepare_track
from framepilot_engine.render.transition_passes import NO_ROOM, Room
from framepilot_engine.safety import PathTraversalError, resolve_within
from framepilot_engine.timeline.models import (
    Clip,
    Effect,
    Project,
    Timeline,
    Track,
    TrackType,
    TranscriptWord,
)
from framepilot_engine.validation.render_validation import SILENCE_DBFS, ExpectedRender

if TYPE_CHECKING:  # pragma: no cover - typing only
    from moviepy import VideoClip

_RENDERABLE = {TrackType.VIDEO, TrackType.AUDIO}
_PICTURE_KINDS = frozenset({"video", "image"})


def _asset_kinds_from_project(project: Project) -> dict[str, str | None]:
    return {asset.id: asset.kind for asset in project.assets}


_CAPTION_BOTTOM_MARGIN_FRACTION = 0.08


class CompileError(Exception):
    """Raised when a timeline cannot be compiled (e.g. a clip's asset is missing)."""


def _subclipped_source(source: Any, clip: Clip) -> Any:
    end = clip.source_end
    if end is None or end < float(source.duration):
        return source.subclipped(clip.source_start, end)
    played = source.subclipped(clip.source_start, None)
    return _hold_past_end(played, float(end) - float(clip.source_start))


def _hold_past_end(played: Any, span: float) -> Any:
    """``played`` lasting ``span`` seconds: its last frame held and silence past its file.

    AL42: a clip's source out-point can sit a little past its file — a span rounded up to the
    frame grid on a sub-frame-length asset, or an asset whose probed length is its container's
    rather than its stream's. Cut to the file, the layer used to end early and the frame(s)
    after it showed the layer beneath (black on a single track) while the frame plan, and so
    the preview, held the shot. Held here, the export agrees with them. Sound past the file is
    silence: every audio reader answers a read past its end with zeros (``audio_reads``).
    """
    from moviepy import VideoClip

    if span <= float(played.duration):
        return played
    if isinstance(played, VideoClip):
        # The last whole frame inside the file: a read at or past the end asks the decoder for a
        # frame it does not have, which MoviePy answers with whatever it read before.
        last = max(0.0, float(played.duration) - 1.0 / float(played.fps))
        played = played.time_transform(lambda t: np.minimum(t, last), keep_duration=True)
    return played.with_duration(span)


def _apply_crop(source: Any, clip: Clip) -> Any:
    crop = clip.crop
    if crop is None:
        return source
    from moviepy import vfx

    from framepilot_engine.render.lazy_frames import LazySize

    width, height = source.size
    x1 = crop.x * width
    y1 = crop.y * height
    x2 = (crop.x + crop.width) * width
    y2 = (crop.y + crop.height) * height
    cropped = source.with_effects([vfx.Crop(x1=x1, y1=y1, x2=x2, y2=y2)])
    if isinstance(cropped, LazySize):
        # MoviePy's Crop is `frame[int(y1):int(y2), int(x1):int(x2)]`, a zero bound meaning the
        # frame's edge: the slice's size, known without rendering frame 0 to measure it.
        cropped.size = (
            len(range(int(width))[int(x1 or 0) : int(x2 or width)]),
            len(range(int(height))[int(y1 or 0) : int(y2 or height)]),
        )
    return cropped


_SPEED_DURATION_TOLERANCE_SECONDS = 0.05


def ramped_time_map(ramp: list[Any], max_source: float) -> Any:
    """The ``time_transform`` callable for a speed-ramped clip.

    MoviePy hands the picture a scalar ``t`` and the AUDIO a whole array of sample
    times at once — ``AudioClip.get_frame`` is vectorised, and so is every sampler
    that reads it (the export writer, the temporal-evidence review). ``float(t)`` on
    that array raised ``only 0-dimensional arrays can be converted to Python scalars``,
    which killed the perceptual review of every edit carrying a ramp (run
    ``cc907070``: "Review could not run … (4 reviews)") and would kill the export
    of a ramped clip with sound. Scalars stay scalars; an array maps element-wise.
    """

    def _scalar(t: float) -> float:
        return source_time_at(ramp, 0.0, float(t), max_source)

    # The audio array is the whole reason this needs care. `source_time_at` inverts the
    # curve by BISECTION — INVERSION_STEPS passes, each one re-normalising the ramp and
    # Simpson-integrating every segment — so mapping it per sample costs ~60 integrations
    # per sample. Picture asks 30 times a second and never noticed; audio asks 44,100
    # times a second, and a single 3.3s ramped clip is then ~8 million integrations. That
    # is what made a 61-second export run for over half an hour at 100% CPU with no
    # output, indistinguishable from a hang (measured on project_raw_mttqrhhzjy9w).
    #
    # The curve is strictly increasing (rates are positive, which is exactly why it is
    # invertible at all), so it can be inverted ONCE into a monotonic table and applied to
    # the whole array by `np.interp` in C. The table is built lazily: a ramped clip whose
    # audio is never pulled should not pay for it.
    #
    # `np.interp` clamps outside the table, which is the behaviour `source_time_at`
    # already has at both ends — 0 before the start, `max_source` past the end, holding
    # the last frame rather than reading off the asset.
    table: list[Any] = []

    def _lookup() -> tuple[Any, Any]:
        if not table:
            # ~1ms of source per step, bounded so a long clip cannot blow the table up.
            steps = max(2, min(1 << 16, math.ceil(max_source * 1000.0) + 1))
            sources = np.linspace(0.0, max_source, steps)
            timeline = np.fromiter(
                (integrate_rate(ramp, 0.0, float(x)) for x in sources),
                dtype=np.float64,
                count=steps,
            )
            table.extend((timeline, sources))
        return table[0], table[1]

    def _map(t: Any) -> Any:
        if np.ndim(t) == 0:
            return _scalar(t)
        times = np.asarray(t, dtype=np.float64)
        timeline, sources = _lookup()
        return np.interp(times, timeline, sources).reshape(times.shape)

    return _map


def _apply_speed(source: Any, clip: Clip) -> Any:
    speed = clip.speed
    expected_duration = clip.end - clip.start
    if has_speed_ramp(clip):
        ramp = list(clip.speed_ramp or [])
        if clip.source_end is None or clip.source_start is None:
            raise CompileError(
                f"Clip {clip.id!r} carries a speed ramp but no source range. "
                "A speed curve describes how footage is consumed; there is none here."
            )
        max_source = float(clip.source_end) - float(clip.source_start)
        remapped = source.time_transform(
            ramped_time_map(ramp, max_source), apply_to=["mask", "audio"]
        )
        return remapped.with_duration(expected_duration)
    if speed is None or speed == 1.0:
        return source
    if speed == 0.0:
        frozen = source.time_transform(lambda _t: 0.0, apply_to=["mask"])
        return frozen.without_audio().with_duration(expected_duration)
    if speed < 0.0:
        from moviepy import vfx as _vfx

        reversed_source = source.with_effects([_vfx.TimeMirror()])
        magnitude = abs(speed)
        remapped = (
            reversed_source
            if magnitude == 1.0
            else reversed_source.with_effects([_vfx.MultiplySpeed(factor=magnitude)])
        )
        actual = float(remapped.duration)
        if abs(actual - expected_duration) > _SPEED_DURATION_TOLERANCE_SECONDS:
            raise CompileError(
                f"Clip {clip.id!r} reverse speed {speed!r} produced a {actual:.4f}s "
                f"segment but the timeline span is {expected_duration:.4f}s "
                "(end - start). Refusing to render a misaligned clip."
            )
        return remapped
    from moviepy import vfx

    remapped = source.with_effects([vfx.MultiplySpeed(factor=speed)])
    actual_duration = float(remapped.duration)
    if abs(actual_duration - expected_duration) > _SPEED_DURATION_TOLERANCE_SECONDS:
        raise CompileError(
            f"Clip {clip.id!r} speed {speed!r} produced a {actual_duration:.4f}s "
            f"segment but the timeline span is {expected_duration:.4f}s "
            "(end - start). Refusing to render a misaligned clip."
        )
    return remapped


def timeline_duration(timeline: Timeline) -> float:
    ends = [clip.end for track in timeline.tracks for clip in track.clips]
    return max(ends) if ends else 0.0


def has_audio_content(timeline: Timeline, asset_kinds: Mapping[str, str | None]) -> bool:
    return any(
        not track.muted
        and any(clip_kind(clip, track, asset_kinds) == "audio" for clip in track.clips)
        for track in timeline.tracks
    )


def has_video_content(timeline: Timeline, asset_kinds: Mapping[str, str | None]) -> bool:
    return any(
        not track.hidden
        and any(clip_kind(clip, track, asset_kinds) in _PICTURE_KINDS for clip in track.clips)
        for track in timeline.tracks
    )


def unsupported_track_types(
    timeline: Timeline,
    asset_kinds: Mapping[str, str | None] | None = None,
    *,
    burn_captions: bool = False,
) -> list[str]:
    kinds = asset_kinds or {}
    rendered = {"video", "image", "audio", "text", "shape"} | (
        {"caption"} if burn_captions else set()
    )
    deferred = {
        clip_kind(clip, track, kinds)
        for track in timeline.tracks
        for clip in track.clips
        if clip_kind(clip, track, kinds) not in rendered
    }
    return sorted(deferred)


def expected_render(project: Project, preset: ExportPreset) -> ExpectedRender:
    """What the export must come out as, from the timeline and the chosen target.

    The spec is the preset's frame and rate (validated exactly), the timeline's duration,
    whether sound is expected at all, and how long the edit itself ends dark or silent. Sound
    comes from audio clips AND from video clips whose source was probed with audio
    (``media.peaks``); a video asset that was never probed is not assumed to carry sound, so
    the audio checks skip rather than fail on a silent screen recording.
    """
    asset_kinds = _asset_kinds_from_project(project)
    duration = timeline_duration(project.timeline)
    sounding = _sounding_clips(project)
    return ExpectedRender(
        duration_seconds=duration,
        expect_video=has_video_content(project.timeline, asset_kinds),
        expect_audio=has_audio_content(project.timeline, asset_kinds) or bool(sounding),
        width=preset.width,
        height=preset.height,
        fps=preset.fps,
        authored_dark_tail_seconds=authored_dark_tail(project, duration),
        authored_silent_tail_seconds=_authored_silent_tail(sounding, project.timeline, duration),
        **_element_expectations(project, (preset.width, preset.height)),
    )


def _element_expectations(project: Project, target: tuple[int, int]) -> dict[str, Any]:
    """How many shapes the export draws, and a sentence for each one drawn off-frame.

    A shape is checked at its midpoint, placed as the frame plan places it (bounds, transform,
    transitions); it is off-frame when even the circle around its turned rectangle misses the
    frame, so a rotated shape is never wrongly flagged. The validator refuses a shape that would
    draw nothing by its params; this catches the one moved or aimed entirely out of the picture.
    """
    count = 0
    offscreen: list[str] = []
    for track in project.timeline.tracks:
        if track.hidden:
            continue
        for clip in track.clips:
            params = shape_clip_params(clip)
            if params is None:
                continue
            count += 1
            midpoint = (clip.start + clip.end) / 2
            plan = frame_plan_at(project, midpoint, target=target)
            layer = next((layer for layer in plan.layers if layer.clip_id == clip.id), None)
            if layer is None or layer.geometry is None or layer.geometry.width is None:
                continue
            geometry = layer.geometry
            radius = math.hypot(geometry.width or 0.0, geometry.height or 0.0) / 2
            outside = (
                geometry.anchor_x + radius < 0
                or geometry.anchor_y + radius < 0
                or geometry.anchor_x - radius > target[0]
                or geometry.anchor_y - radius > target[1]
            )
            if outside:
                descriptor = shape_descriptor(str(params.get("shape")))
                name = descriptor.name if descriptor is not None else "shape"
                # No time or magnitude in the sentence: the agent's repeated-failure guard keys
                # on the text, and the remedy is the same wherever the shape went.
                offscreen.append(
                    f"A {name.lower()} is entirely outside the frame, so the export does not show "
                    "it. Move it back in (Inspector, Shape) or delete it."
                )
    return {"element_count": count, "offscreen_elements": offscreen}


def _authored_silent_tail(sounding: Sequence[Clip], timeline: Timeline, duration: float) -> float:
    """Seconds at the end that the edit leaves silent: after the last sound, and its fade out."""
    if not sounding:
        return 0.0
    gains = {clip.id: _authored_gain(clip, timeline, clip.end - clip.start) for clip in sounding}

    def level_at(t: float) -> float:
        return max(
            (
                float(gains[clip.id](np.asarray(t - clip.start)))
                for clip in sounding
                if layer_is_active(clip.start, clip.end, t)
            ),
            default=0.0,
        )

    sound_end = max(clip.end for clip in sounding)
    return duration - fall_start(level_at, sound_end, db_to_gain(SILENCE_DBFS))


def _sounding_clips(project: Project) -> list[Clip]:
    """The clips on unmuted tracks whose source carries sound."""
    assets = {asset.id: asset for asset in project.assets}
    sounding: list[Clip] = []
    for track in project.timeline.tracks:
        if track.muted:
            continue
        for clip in track.clips:
            asset = assets.get(clip.asset_id)
            if asset is None:
                continue
            # A video's own track counts only when its probed peaks rise above zero. Stock
            # footage ships with a digitally silent audio track (the Nike set's Pexels clips
            # measure -91 dB, every peak 0): counting its presence as sound held a cut that
            # ends on such a clip, after the music, to "no silent tail" and flagged it.
            if asset.kind == "audio" or (
                asset.kind == "video"
                and bool(asset.media and asset.media.peaks and max(asset.media.peaks) > 0.0)
            ):
                sounding.append(clip)
    return sounding


def unsupported_animated_properties(timeline: Timeline) -> list[str]:
    deferred: set[str] = set()
    for track in timeline.tracks:
        for clip in track.clips:
            deferred.update(deferred_transform_properties(clip))
    return sorted(deferred)


def _compile_image_clip(
    image_clip_cls: Any,
    path: str,
    clip: Clip,
    target: tuple[int, int],
    lut_base_dir: Path,
    media_size: tuple[float, float] | None = None,
    layer_mattes: LayerMatteResolver | None = None,
    *,
    project_size: tuple[int, int] | None,
    mattes: dict[str, PreparedMatte] | None = None,
) -> Any:
    """A still through the picture pipeline, in the video path's order (plan/elements EL2a, EL2b).

    Crop, the mask stack, a background removal's edge decontamination, grade (an effect-target
    mask limits it), the alpha (stack * opacity * a fade * a wipe, multiplied into the image's own
    transparency), a key's despill, the edge styles, the transitions (the legacy blur, the catalog
    passes), then placement with any geometry transition. A still's masks are in its own
    pixels, as a video's are in its frame's; its edge styles trace the stack times its own alpha,
    so a sticker with no mask is outlined around its art. A still borrows no under-layer.

    :param mattes: The clip's prepared background removals (one-frame artifacts, checked by
        :func:`_refuse_unrenderable_masks`); a sticker's own transparency is multiplied by the
        stack they cut, never replaced.
    """
    source = image_clip_cls(path).with_duration(clip.end - clip.start)
    decoded = (int(source.size[0]), int(source.size[1]))
    laid_out = exact_picture_size(clip, decoded, media_size)
    source = _apply_crop(source, clip)
    use_legacy = _uses_legacy_transition_path(clip)
    transition = legacy_transition(clip)
    stacks = _clip_mask_stacks(
        clip,
        media_size,
        _bind_still_mattes(clip, mattes or {}, path, decoded),
        decoded,
        None,
        None
        if layer_mattes is None
        else _layer_matte_binding(
            layer_mattes,
            clip,
            target,
            transition,
            project_size=project_size,
            picture_size=laid_out,
        ),
        _frame_placement_binding(
            clip, target, transition, project_size=project_size, picture_size=laid_out
        ),
        project_size=project_size,
    )
    if stacks is not None and stacks.mattes:
        stacks = replace(stacks, still_mattes=True)
    source = _apply_matte_decontamination(source, stacks)
    source = _apply_color_grade(source, clip, lut_base_dir, stacks)
    own_alpha = source.mask
    source = _attach_mask(source, clip, transition, media_size, stacks)
    source = _apply_key_despill(source, stacks)
    source = _apply_edge_styles(source, clip, stacks, media_size, transition, own_alpha, still=True)
    placed = _place_with_transitions(
        source,
        clip,
        target,
        transition,
        use_legacy,
        still=True,
        project_size=project_size,
        picture_size=laid_out,
    )
    return placed.with_start(clip.start)


def _compile_text_clip(
    image_clip_cls: Any,
    clip: Clip,
    target: tuple[int, int],
    project_size: tuple[int, int] | None = None,
    layer_mattes: LayerMatteResolver | None = None,
) -> _PictureLayer | None:
    """Rasterize a text overlay and place it, honouring the clip's own transform.

    The transform is why this goes through :func:`_place_video_clip` rather than a bare
    ``with_position("center")``. ``punch_in`` and ``add_keyframes`` accept a text clip,
    validate, apply, and report an edit — and the compiler used to drop the keyframes on
    the floor, so a run could add fifteen animated text cards, be told fifteen times that
    it had, and render fifteen static ones. An operation that lands in the timeline and
    renders as nothing is the "never fake success" invariant broken from the far end.

    EL2b: its mask stack (the kinds a title can take: a track matte, a Frame-space shape, a key)
    and its edge styles, which trace its glyphs. A title has no source picture, so a style's
    lengths are frame pixels at the project's own size (``project_size``), scaled with the frame;
    its ``x``/``y`` keyframes are project pixels too, converted the same way.

    A frosted chip (``typography.background.blur``) comes back as the layer's :class:`_Frost`:
    its coverage placed through the same transform, opacity, fade, wipe, transitions
    and mask stack as the letters, so the blur beneath follows the text overlay wherever it
    moves and stops where a mask cuts it. Edge styles draw outside the cut and add no glass.
    """
    content = text_overlay_text(clip)
    if content is None:
        return None
    text, style_params = content
    layout = text_overlay_layout(style_params, target[0], target[1])
    rotates = ROTATION in animated_properties(clip)
    drawn = rasterize_text_overlay_layers(text, style_params, target[0], target[1], rotates=rotates)
    typing = revealed_characters(text, style_params, 0.0, clip.end - clip.start) is not None
    layer = (
        _typing_text(clip, text, style_params, target, rotates, drawn.image)
        if typing
        else image_clip_cls(drawn.image, transparent=True).with_duration(clip.end - clip.start)
    )
    # EL2a: a title's opacity, In/Out envelope and transitions render, as the frame plan says.
    use_legacy = _uses_legacy_transition_path(clip)
    transition = legacy_transition(clip)
    centre = (layout.centre_x, layout.centre_y)
    raster = (int(layer.size[0]), int(layer.size[1]))
    stacks = _clip_mask_stacks(
        clip,
        (float(raster[0]), float(raster[1])),
        None,
        raster,
        None,
        None
        if layer_mattes is None
        else _layer_matte_binding(
            layer_mattes, clip, target, transition, centre, project_size=project_size
        ),
        _frame_placement_binding(clip, target, transition, centre, project_size=project_size),
        project_size=project_size,
    )
    own_alpha = layer.mask
    layer = _attach_mask(layer, clip, transition, None, stacks, own_alpha_moves=typing)
    layer = _apply_key_despill(layer, stacks)
    layer = _apply_edge_styles(
        layer,
        clip,
        stacks,
        _title_edge_size(raster, target, project_size),
        transition,
        own_alpha,
        still=True,
        own_alpha_moves=typing,
    )
    placed = _place_with_transitions(
        layer,
        clip,
        target,
        transition,
        use_legacy,
        fit_to_frame=False,
        centre=(layout.centre_x, layout.centre_y),
        still=True,
        project_size=project_size,
    )
    frost = (
        None
        if drawn.backdrop is None or drawn.backdrop_sigma_px <= 0
        else _Frost(
            _place_text_backdrop(
                image_clip_cls,
                drawn.backdrop,
                clip,
                target,
                transition,
                use_legacy,
                centre,
                stacks,
                project_size=project_size,
            ),
            drawn.backdrop_sigma_px,
        )
    )
    return _PictureLayer(placed.with_start(clip.start), clip.blend_mode, frost)


def _typing_text(
    clip: Clip,
    text: str,
    style_params: Mapping[str, Any],
    target: tuple[int, int],
    rotates: bool,
    finished: np.ndarray,
) -> Any:
    """A text overlay typing itself in (schema v28, #152): a layer whose picture and alpha move.

    One raster per typed character, not per frame: the last one is kept until the count changes.
    Once the text is complete the ``finished`` raster's own two arrays are returned for the rest
    of the clip (split as MoviePy's ``ImageClip`` splits them), so every later stage sees the
    picture an overlay without a reveal has and reuses its work on it as it does there.
    """
    from framepilot_engine.render.lazy_frames import FrameClip

    duration = clip.end - clip.start

    def split(image: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        return image[:, :, :3], 1.0 * image[:, :, 3] / 255

    whole = split(finished)
    last: tuple[int, tuple[np.ndarray, np.ndarray]] | None = None

    def drawn_at(t: float) -> tuple[np.ndarray, np.ndarray]:
        nonlocal last
        count = revealed_characters(text, style_params, t, duration)
        if count is None:
            return whole
        entry = last
        if entry is None or entry[0] != count:
            raster = rasterize_text_overlay_layers(
                text, style_params, target[0], target[1], rotates=rotates, revealed=count
            )
            entry = last = (count, split(raster.image))
        return entry[1]

    size = (int(finished.shape[1]), int(finished.shape[0]))
    picture = FrameClip(lambda t: drawn_at(t)[0], size=size).with_duration(duration)
    mask = FrameClip(lambda t: drawn_at(t)[1], size=size, is_mask=True).with_duration(duration)
    return picture.with_mask(mask)


def _place_text_backdrop(
    image_clip_cls: Any,
    coverage: np.ndarray,
    clip: Clip,
    target: tuple[int, int],
    transition: transitions.Transition | None,
    use_legacy: bool,
    centre: tuple[float, float],
    stacks: ClipMaskStacks | None,
    *,
    project_size: tuple[int, int] | None,
) -> Any:
    """A frosted chip's coverage, placed exactly as its text overlay's letters are.

    White picture, the coverage as its mask, then the letters' own geometric steps: opacity,
    fade, wipe and mask stack (``_attach_mask``), the transitions and :func:`_place_video_clip`.
    A stack holding a key is left out: it qualifies the letters' colours, and this picture is only
    white. The desktop compositor runs the same steps on the
    same coverage (``layer-compositor.ts`` ``frostCoverageStep``).
    """
    duration = clip.end - clip.start
    height, width = coverage.shape
    white = np.full((height, width, 3), 255, dtype=np.uint8)
    mask = image_clip_cls(coverage.astype(np.float64) / 255.0, is_mask=True).with_duration(duration)
    backdrop = image_clip_cls(white).with_duration(duration).with_mask(mask)
    shaping = None if stacks is None or stacks.alpha_needs_picture else stacks
    backdrop = _attach_mask(backdrop, clip, transition, None, shaping, with_stack=False)
    placed = _place_with_transitions(
        backdrop,
        clip,
        target,
        transition,
        use_legacy,
        fit_to_frame=False,
        centre=centre,
        still=True,
        project_size=project_size,
    )
    return placed.with_start(clip.start)


#: The size a title's masks and edge styles are checked against before rendering: they need
#: one, and any will do, because the only masks a title takes are drawn on the frame or read
#: the picture, and its edge lengths are frame pixels (see :func:`_title_edge_size`).
_TITLE_CHECK_SIZE = (1.0, 1.0)


def _title_edge_size(
    raster: tuple[int, int], target: tuple[int, int], project_size: tuple[int, int] | None
) -> tuple[float, float]:
    """The "source" size a title's edge-style lengths are measured against (EL2b).

    Its raster at the project's own frame size, so ``edge_distance_scale`` comes out as the
    target's size over the project's: a 4 px outline is 4 px at the project's resolution and
    scales with an export at another one, as the text itself does.
    """
    if project_size is None:
        return float(raster[0]), float(raster[1])
    factor = min(project_size[0] / target[0], project_size[1] / target[1])
    return raster[0] * factor, raster[1] * factor


def _compile_shape_clip(
    image_clip_cls: Any,
    clip: Clip,
    target: tuple[int, int],
    *,
    project_size: tuple[int, int] | None,
) -> Any | None:
    """Rasterise a shape and place it: the title's pipeline around the raster's own centre.

    The engine is the only shape rasteriser (``render/shape_raster.py``); the desktop monitor draws
    this same raster, placed by the bounds the frame plans compute (plan/elements EL4a, ADR 0190).
    """
    params = shape_clip_params(clip)
    if params is None:
        return None
    rotates = ROTATION in animated_properties(clip)
    image, bounds = rasterize_shape(params, target[0], target[1], rotates=rotates)
    layer = image_clip_cls(np.asarray(image), transparent=True).with_duration(clip.end - clip.start)
    use_legacy = _uses_legacy_transition_path(clip)
    transition = legacy_transition(clip)
    layer = _attach_mask(layer, clip, transition, with_stack=False)
    placed = _place_with_transitions(
        layer,
        clip,
        target,
        transition,
        use_legacy,
        fit_to_frame=False,
        centre=bounds.centre,
        still=True,
        project_size=project_size,
    )
    return placed.with_start(clip.start)


def _place_video_clip(
    source: VideoClip,
    clip: Clip,
    target: tuple[int, int],
    transition: transitions.Transition | None,
    *,
    fit_to_frame: bool = True,
    centre: tuple[float, float] | None = None,
    still: bool = False,
    project_size: tuple[int, int] | None,
    clock_offset: float = 0.0,
    picture_size: tuple[float, float] | None = None,
) -> VideoClip:
    """Scale, animate and position one picture layer inside the target frame.

    :param fit_to_frame: ``True`` for source media, which is scaled to fill the frame
        before any authored transform. ``False`` for a layer already rasterized at its
        finished size — a text overlay is drawn tight to its own glyphs, and fitting that
        to the frame would blow one word up to full width. Such a layer keeps a base scale
        of 1 and is animated around the frame centre.
    :param centre: Where the layer's centre sits in the frame, in pixels. Defaults to the
        frame centre. A text overlay authors this as ``xPercent``/``yPercent``, and the
        preview has honored it since the Inspector could set it — the render did not, so
        every overlay exported dead centre whatever the editor had positioned.
    :param still: ``True`` for a layer made from one picture (a still, a title, a shape): its
        resize is reused while its picture and size repeat (:func:`_resized`).
    :param project_size: The project's frame, which the clip's ``x``/``y`` keyframes are authored
        in; ``None`` only when ``target`` is that frame or the clip has no such keyframes.
        Required so no caller at another size can forget it (frame grabs, review renders).
    :param clock_offset: Added to the layer's time before its transform is read. Non-zero only
        for a transition under-layer, which is the neighbour carried across the cut and so reads
        its reframe on the neighbour's own clip clock (:func:`underlay_clock_offset`). Adding
        ``0.0`` leaves every other layer's time exactly as it was.
    :param picture_size: The fitted picture's exact size (:func:`exact_picture_size`); ``None``
        when the layer's own pixels are exact.
    """
    raster = (int(source.size[0]), int(source.size[1]))

    def placement_at(t: float) -> PicturePlacement:
        return picture_placement_at(
            clip,
            t + clock_offset,
            raster,
            target,
            transition,
            fit_to_frame=fit_to_frame,
            centre=centre,
            project_size=project_size,
            picture_size=picture_size,
        )

    def size_at(t: float) -> tuple[int, int]:
        spot = placement_at(t)
        return (spot.width, spot.height)

    def position_at(t: float) -> tuple[int, int]:
        spot = placement_at(t)
        return (spot.x, spot.y)

    geo_transition = transition is not None and transitions.affects_geometry(transition)
    if not (has_rendered_transform(clip) or geo_transition or title_envelope_animates(clip)):
        placed = source if size_at(0.0) == raster else _resized(source, size_at(0.0), still)
        return placed.with_position(position_at(0.0))

    placed = _resized(source, size_at, still)
    if ROTATION in animated_properties(clip):
        placed = placed.rotated(lambda t: placement_at(t).rotation, expand=False)
    return placed.with_position(position_at)


def _resized(
    source: VideoClip,
    new_size: tuple[int, int] | Callable[[float], tuple[int, int]],
    still: bool,
) -> Any:
    """``source.resized(new_size)``; for a still, the same resize, reused while nothing changes.

    ``new_size`` is a ``(width, height)`` in pixels, or a function of time returning one.

    MoviePy resizes a layer again on every frame, and a still's picture is usually the same
    picture every frame; :class:`~framepilot_engine.render.still_resize.ReusingResize` returns
    the previous result when its input and size are equal to the previous ones, so the pixels
    are the ones a fresh resize gives (``test_element_layer_export.py``).
    """
    if not still:
        return source.with_effects([ChannelResize(new_size)])
    from framepilot_engine.render.still_resize import ReusingResize

    return source.with_effects([ReusingResize(new_size)])


# The cut-adjacency tolerance, under-layer windows, neighbour lookup and handle slack live
# in `frame_plan` (see `transition_underlays` / `underlay_material`), which the compile loop
# below consumes, so the frame plan and the export cannot place an under-layer differently.


@dataclass(frozen=True)
class _UnderlayMasks:
    """What a neighbour's mask stack is drawn from while it is an under-layer (#161)."""

    media_size: tuple[float, float] | None
    mattes: dict[str, PreparedMatte]
    tracks: dict[str, TrackArtifact]
    layer_mattes: LayerMatteResolver


def _underlay_mask_stacks(
    neighbour: Clip,
    plan: UnderlayMaterial,
    clock: float,
    reader: Any,
    target: tuple[int, int],
    project_size: tuple[int, int] | None,
    masks: _UnderlayMasks,
    opened: list[Any],
) -> ClipMaskStacks | None:
    """The neighbour's mask stacks on the under-layer's local time.

    The stack is the clip's own, with its three clocks carried across the cut: geometry and
    keyframes at the source second the picture shows (``plan.mask_time``), placement at the
    neighbour's clip time (``clock``), a track matte at the sequence instant.
    """
    decoded = (int(reader.size[0]), int(reader.size[1]))
    laid_out = exact_picture_size(neighbour, decoded, masks.media_size)
    at_placement = _frame_placement_binding(
        neighbour, target, None, project_size=project_size, picture_size=laid_out
    )
    layer_matte = _layer_matte_binding(
        masks.layer_mattes,
        neighbour,
        target,
        None,
        project_size=project_size,
        picture_size=laid_out,
    )
    stacks = _clip_mask_stacks(
        neighbour,
        masks.media_size,
        _bind_underlay_mattes(neighbour, masks.mattes, reader, plan, opened),
        decoded,
        masks.tracks,
        lambda mask, t, width, height: layer_matte(mask, t + clock, width, height),
        lambda t, width, height: at_placement(t + clock, width, height),
        project_size=project_size,
    )
    return None if stacks is None else replace(stacks, clock=plan.mask_time)


def _bind_underlay_mattes(
    neighbour: Clip,
    prepared: dict[str, PreparedMatte],
    reader: Any,
    plan: UnderlayMaterial,
    opened: list[Any],
) -> dict[str, Callable[[float], MatteFrame]]:
    """Bind each matte of an under-layer to its own frame, or the nearest one held (#161).

    A matte is made for its clip and a handle each side (``sourceRangeWithHandles``), so past the
    cut the read is the picture's own frame. Past the handle there is nothing to read and the last
    frame (the first, before an in-point or in reverse) is held: a matte made for a slower shot or
    a shorter transition than it is under now. That is exact while the subject stays still and an
    approximation once it moves, and never a refusal: the Inspector says so instead.

    Everything else about the matte is still proven: its timestamps against the source, and that
    the media has not changed. A held read decodes one frame for the whole ramp, then the reader's
    LRU answers.
    """
    bound: dict[str, Callable[[float], MatteFrame]] = {}
    timing = _source_timing(reader) if prepared else None
    source_fps = float(reader.fps)
    for mask_id, matte in prepared.items():
        try:
            # No frame of its own to prove: every read below is one the artifact holds.
            assert_frames_align(matte, [], timing)
            assert_media_unchanged(matte, reader.filename)
        except MatteRefusal as exc:
            raise CompileError(str(exc)) from exc
        mask = next(m for m in neighbour.masks or [] if m.id == mask_id)
        want_foreground = bool(getattr(mask, "decontaminate", False))
        matte_reader = MatteReader(matte, want_foreground=want_foreground)
        opened.append(matte_reader)

        def frame_at(t: float, matte_reader: MatteReader = matte_reader) -> MatteFrame:
            shown = reader_frame_index(reader, plan.source_time(t), source_fps)
            assert shown is not None  # a resolved plan always names a source second
            return matte_reader.frame_for_source_frame(
                matte_reader.frames.nearest_held_source_frame(shown)
            )

        bound[mask_id] = frame_at
    return bound


def _underlay_layer(
    video_file_clip_cls: Any,
    image_clip_cls: Any,
    neighbour: Clip,
    role: str,
    window: tuple[float, float],
    path: str,
    target: tuple[int, int],
    lut_base_dir: Path,
    max_decode_dimension: int | None,
    opened: list[Any],
    pixel_aspect_ratio: float = 1.0,
    decoder_threads: int | None = None,
    *,
    project_size: tuple[int, int] | None,
    masks: _UnderlayMasks,
) -> Any:
    """Build the picture that sits UNDER a transition ramp, from the neighbour's handle.

    The neighbour keeps playing at its own speed (or, when it has no material left, holds its
    edge frame) for exactly the ramp, framed, masked, graded and as opaque as it is on the
    timeline — so a dissolve resolves into the shot the editor actually cut from, and a whip pan
    whips off it. Its masks go on as they would had it not been cut, except a background removal,
    which holds its nearest frame where it has none of its own (:func:`_bind_underlay_mattes`).

    :param neighbour: The clip on the other side of the cut, whose material and look the
        under-layer borrows.
    :param role: ``"in"`` ⇒ the ramp is after the cut, so this continues the neighbour PAST
        its out-point; ``"out"`` ⇒ the ramp is before the cut, so this is the neighbour's
        pre-roll BEFORE its in-point.
    :param window: The sequence span to cover, from :func:`transition_underlay_window`.
    :param opened: The compiler's resource ledger; everything opened here is appended so a
        failed compile still closes it.
    :param project_size: The project's frame, which the neighbour's ``x``/``y`` keyframes are
        authored in (see :func:`_place_video_clip`).
    :param masks: What the neighbour's mask stack is drawn from.
    """
    start, _end = window
    reader = _open_source_reader(
        video_file_clip_cls, path, max_decode_dimension, None, pixel_aspect_ratio, decoder_threads
    )
    opened.append(reader)
    # Which handle (past the out-point for "in", before the in-point for "out") and whether
    # any is left is decided in `frame_plan.underlay_material`, the same call the plan makes.
    plan = underlay_material(neighbour, role, window, float(reader.duration), float(reader.fps))
    if plan is None:  # pragma: no cover - the reader's rate is always known here
        raise CompileError(f"Clip {neighbour.id!r}: its handle could not be resolved.")
    span = plan.span
    clock = underlay_clock_offset(neighbour, window)

    if plan.mode == "subclip" and plan.rate == 1.0:
        material = reader.subclipped(plan.handle_start, plan.handle_start + span)
    elif plan.mode == "subclip":
        material = reader.time_transform(plan.source_time).with_duration(span)
    else:
        # No handle left (the neighbour is cut to the very edge of its asset). Hold its edge
        # frame rather than reveal black: a held frame under a fast ramp reads as continuous;
        # black reads as a flash, which is the defect this exists to remove.
        held = image_clip_cls(reader.get_frame(plan.edge_time)).with_duration(span)
        opened.append(held)
        material = held

    stacks = _underlay_mask_stacks(
        neighbour, plan, clock, reader, target, project_size, masks, opened
    )
    laid_out = exact_picture_size(
        neighbour, (int(material.size[0]), int(material.size[1])), masks.media_size
    )
    material = _apply_crop(material, neighbour)
    decoders = current_idle_decoders()
    if decoders is not None and plan.mode == "subclip":
        decoders.expect(reader.reader, material, start, start + span)
    material = _apply_matte_decontamination(material, stacks)
    material = _apply_color_grade(material, neighbour, lut_base_dir, stacks)
    material = _attach_mask(material, neighbour, None, masks.media_size, stacks, clock_offset=clock)
    material = _apply_key_despill(material, stacks)
    # Placed as the NEIGHBOUR places itself, but without its transition (an under-layer is
    # plain picture: it is the thing being revealed, never a second reveal). Its keyframed
    # reframe is read on its own clip clock, carried across the cut, so it holds its last
    # keyframe past its out-point (AL40: dropping it letterboxed a reframed 16:9 shot under a
    # portrait dissolve, and the ramp showed the bars through the incoming picture).
    placed = _place_video_clip(
        material,
        neighbour,
        target,
        None,
        project_size=project_size,
        clock_offset=clock,
        picture_size=laid_out,
    )
    return placed.with_start(start).with_duration(span)


def _pixel_aspect_ratio(project: Project, clip: Clip) -> float:
    """The clip asset's probed pixel aspect ratio (1 when square or unprobed)."""
    asset = next((a for a in project.assets if a.id == clip.asset_id), None)
    media = asset.media if asset is not None else None
    par = media.pixel_aspect_ratio if media is not None else None
    return float(par) if par else 1.0


def _asset_media_size(project: Project, clip: Clip) -> tuple[float, float] | None:
    """The clip asset's display-corrected ``(width, height)`` masks are measured in (v22).

    Pixel aspect ratio and rotation applied (``AssetMedia.display_size``), matching
    ``editor-core`` ``assetDisplaySize``. The mask becomes fractions of this size and is
    drawn over the decoded frame: MoviePy decodes a rotated stream already turned, and a
    horizontal PAR stretch leaves a fraction of the width unchanged, so the fractions land
    on the same picture points the editor drew them on.
    """
    asset = next((a for a in project.assets if a.id == clip.asset_id), None)
    media = asset.media if asset is not None else None
    return media.display_size() if media is not None else None


def _clip_mask_stacks(
    clip: Clip,
    media_size: tuple[float, float] | None,
    mattes: dict[str, Callable[[float], MatteFrame]] | None = None,
    decoded_size: tuple[int, int] | None = None,
    tracks: dict[str, Any] | None = None,
    layer_mattes: Callable[[Any, float, int, int], tuple[LayerMatteFrame, PicturePlacement]]
    | None = None,
    placements: Callable[[float, int, int], tuple[PicturePlacement, tuple[int, int]]] | None = None,
    *,
    project_size: tuple[int, int] | None = None,
) -> ClipMaskStacks | None:
    """The clip's v22 mask stacks, or a :class:`CompileError` naming why export refuses one.

    :param project_size: The project's frame, which frame-space masks are authored in; needed
        with ``placements`` whenever the target frame may be another size.
    """
    try:
        return clip_mask_stacks(
            clip,
            media_size,
            mattes,
            decoded_size,
            tracks,
            layer_mattes,
            placements,
            None if project_size is None else (float(project_size[0]), float(project_size[1])),
        )
    except MaskStackRefusal as exc:
        raise CompileError(str(exc)) from exc


def picture_placement_at(
    clip: Clip,
    t: float,
    size: tuple[int, int],
    target: tuple[int, int],
    transition: transitions.Transition | None,
    *,
    fit_to_frame: bool = True,
    centre: tuple[float, float] | None = None,
    project_size: tuple[int, int] | None = None,
    picture_size: tuple[float, float] | None = None,
) -> PicturePlacement:
    """Which whole frame pixels a clip's ``size`` raster covers at clip-local ``t``.

    The frame plan's own arithmetic, each edge taken to its nearest pixel (:func:`pixel_rect`).
    :func:`_place_video_clip` draws the layer here, and a track matte (MK8.2) and a frame-space
    mask read it to know which frame pixel each of the clip's pixels lands on. Rotation is PIL's
    counter-clockwise angle, applied only when the clip animates it.

    :param fit_to_frame: ``False`` and ``centre`` for a layer drawn at its finished size around
        its own centre, as a title is (EL2b): the arguments ``_place_video_clip`` takes.
    :param project_size: The frame the clip's ``x``/``y`` keyframes are authored in, when
        ``target`` is not the project's own (``_place_video_clip``'s argument). ``None``: it is.
    :param picture_size: The exact size to lay out (:func:`exact_picture_size`), when whole pixels
        bent the raster's shape. ``None``: ``size`` is exact.
    """
    exact = picture_size if picture_size is not None else size
    base_scale = fit_scale(exact, target, fit_to_frame=fit_to_frame)
    scale_x, scale_y = layer_axis_scales_at(clip, t, base_scale, transition)
    left, top = layer_position_at(
        clip,
        t,
        exact,
        base_scale,
        target,
        centre if centre is not None else (target[0] / 2, target[1] / 2),
        transition,
        project_size=project_size,
    )
    rotation = (
        float(evaluate_clip_transform(clip, t).rotation)
        if ROTATION in animated_properties(clip)
        else 0.0
    )
    rect = pixel_rect(left, top, exact[0] * scale_x, exact[1] * scale_y)
    return PicturePlacement(*size, rect.width, rect.height, rotation, rect.x, rect.y)


def _frame_placement_binding(
    clip: Clip,
    target: tuple[int, int],
    transition: transitions.Transition | None,
    centre: tuple[float, float] | None = None,
    *,
    project_size: tuple[int, int] | None,
    picture_size: tuple[float, float] | None = None,
) -> Callable[[float, int, int], tuple[PicturePlacement, tuple[int, int]]]:
    """Where a clip's raster lands on the frame at clip-local ``t``, and the frame's size (MK9.1).

    A frame-space clip mask is drawn on the output frame and read back through this placement,
    the same one a track matte uses, so it stays fixed on the frame as the picture moves. With
    ``centre`` the raster is a title's, placed unfitted around it (EL2b).
    """

    def placement_at(t: float, width: int, height: int) -> tuple[PicturePlacement, tuple[int, int]]:
        placement = picture_placement_at(
            clip,
            t,
            (width, height),
            target,
            transition,
            fit_to_frame=centre is None,
            centre=centre,
            project_size=project_size,
            picture_size=picture_size,
        )
        return placement, target

    return placement_at


def _layer_matte_binding(
    resolver: LayerMatteResolver,
    clip: Clip,
    target: tuple[int, int],
    transition: transitions.Transition | None,
    centre: tuple[float, float] | None = None,
    *,
    project_size: tuple[int, int] | None,
    picture_size: tuple[float, float] | None = None,
) -> Callable[[Any, float, int, int], tuple[LayerMatteFrame, PicturePlacement]]:
    """A clip's track mattes at clip-local ``t``: the source frame and this clip's placement.

    With ``centre`` the clip is a title, placed unfitted around it (EL2b).
    """

    def matte_at(
        mask: Any, t: float, width: int, height: int
    ) -> tuple[LayerMatteFrame, PicturePlacement]:
        frame = resolver.frame_at(mask.source, clip.start + t)
        placement = picture_placement_at(
            clip,
            t,
            (width, height),
            target,
            transition,
            fit_to_frame=centre is None,
            centre=centre,
            project_size=project_size,
            picture_size=picture_size,
        )
        return frame, placement

    return matte_at


_log = logging.getLogger(__name__)

#: Per clip id, per matte mask id: the artifact that passed its pre-render checks.
PreparedMattes = dict[str, dict[str, PreparedMatte]]

#: Per clip id, per tracked mask id: the transform track that passed its pre-render checks.
PreparedTracks = dict[str, dict[str, TrackArtifact]]


def _prepare_clip_tracks(clip: Clip, base_dir: Path) -> dict[str, TrackArtifact]:
    """Check every tracked mask on ``clip`` (file, digest, document, method) (MK7.1)."""
    prepared: dict[str, TrackArtifact] = {}
    for mask in clip.masks or []:
        if not mask.enabled or mask.tracking is None:
            continue
        try:
            prepared[mask.id] = prepare_track(mask, clip, base_dir)
        except TrackRefusal as exc:
            raise CompileError(str(exc)) from exc
    return prepared


def _prepare_clip_mattes(
    project: Project, clip: Clip, base_dir: Path, *, still: bool = False
) -> dict[str, PreparedMatte]:
    """Check every enabled matte on ``clip`` (files, digests, format, size, coverage) (BR2.3).

    :param still: The clip shows a still image: its matte is one frame and has no coverage.
    """
    asset = next((a for a in project.assets if a.id == clip.asset_id), None)
    media = asset.media if asset is not None else None
    prepared: dict[str, PreparedMatte] = {}
    for mask in clip.masks or []:
        if not mask.enabled or mask.kind != "matte":
            continue
        try:
            prepared[mask.id] = prepare_matte(
                mask, clip, base_dir, media, float(project.fps), still=still
            )
        except MatteRefusal as exc:
            raise CompileError(str(exc)) from exc
    return prepared


def _export_source_frames(
    clip: Clip, reader: Any, output_fps: float, source_fps: float, asset_duration: float | None
) -> list[int]:
    """Every decode-order source frame the export reads for ``clip`` at ``output_fps``.

    The composite samples ``t = k / fps`` and a layer plays for ``start <= t < end``; each
    sample reads the frame :func:`reader_frame_index` names for :func:`video_source_time`
    (by pts on a variable-rate source).
    """
    first = math.ceil(clip.start * output_fps - 1e-9)
    frames: list[int] = []
    k = first
    while k / output_fps < clip.end:
        local = k / output_fps - clip.start
        frame = reader_frame_index(
            reader, video_source_time(clip, local, source_fps, asset_duration), source_fps
        )
        if frame is not None:
            frames.append(frame)
        k += 1
    return frames


def _source_timing(reader: Any) -> VideoTiming | None:
    """The opened source's frame timestamps, or ``None`` when they cannot be listed."""
    filename = getattr(reader, "filename", None)
    if not isinstance(filename, str):
        return None
    try:
        return video_timing(filename)
    except (VideoTimingError, OSError) as exc:
        _log.warning("could not list frame timestamps of %s: %s", Path(filename).name, exc)
        return None


def _bind_mattes(
    clip: Clip,
    prepared: dict[str, PreparedMatte],
    reader: Any,
    output_fps: float,
    opened: list[Any],
) -> dict[str, Callable[[float], MatteFrame]]:
    """Open a :class:`MatteReader` per matte and bind "frame at clip-relative ``t``" to it.

    Before any frame renders, every source frame the export will read is checked against the
    artifact (:func:`assert_frames_align`): a matte that cannot be proven frame-exact refuses.
    """
    if not prepared:
        return {}
    source_fps = float(reader.fps)
    asset_duration = float(reader.duration) if reader.duration is not None else None
    frames = sorted(
        set(_export_source_frames(clip, reader, output_fps, source_fps, asset_duration))
    )
    timing = _source_timing(reader)
    bound: dict[str, Callable[[float], MatteFrame]] = {}
    for mask_id, matte in prepared.items():
        try:
            assert_frames_align(matte, frames, timing)
            filename = getattr(reader, "filename", None)
            if isinstance(filename, str):
                assert_media_unchanged(matte, filename)
        except MatteRefusal as exc:
            raise CompileError(str(exc)) from exc
        mask = next(m for m in clip.masks or [] if m.id == mask_id)
        want_foreground = bool(getattr(mask, "decontaminate", False))
        matte_reader = MatteReader(matte, want_foreground=want_foreground)
        opened.append(matte_reader)

        def frame_at(t: float, matte_reader: MatteReader = matte_reader) -> MatteFrame:
            source_time = video_source_time(clip, t, source_fps, asset_duration)
            frame = reader_frame_index(reader, source_time, source_fps)
            if frame is None:  # pragma: no cover - fps is known once a reader is open
                raise CompileError(f"Clip {clip.id!r}: the matte frame could not be resolved.")
            return matte_reader.frame_for_source_frame(frame)

        bound[mask_id] = frame_at
    _log.debug(
        "clip %s: %d matte reader(s) over %d source frames", clip.id, len(bound), len(frames)
    )
    return bound


def _bind_still_mattes(
    clip: Clip,
    prepared: dict[str, PreparedMatte],
    path: str,
    decoded: tuple[int, int],
) -> dict[str, Callable[[float], MatteFrame]]:
    """Bind every matte on a still to its artifact's one frame, decoded once (photo mattes).

    A photo is one picture, so its matte is one frame and that frame holds at every instant:
    there is no source clock to align, so :func:`assert_frames_align` has nothing to check.
    Two things still must hold before a frame renders. The photo must be the file the matte was
    made from (:func:`assert_media_unchanged`). And the matte must be the size the export decodes
    the photo at: ``to_frame`` resamples a plane onto the decoded size without complaint, so a
    matte measured on another orientation or scale would be stretched onto the wrong pixels.
    The decoded frame is kept and the reader closed at once: no decoder stays open for a still.
    """
    bound: dict[str, Callable[[float], MatteFrame]] = {}
    for mask_id, matte in prepared.items():
        try:
            assert_media_unchanged(matte, path)
            if (matte.width, matte.height) != decoded:
                raise MatteRefusal(MatteRefusalCode.SIZE_MISMATCH, matte.mask_id, matte.clip_id)
        except MatteRefusal as exc:
            raise CompileError(str(exc)) from exc
        mask = next(m for m in clip.masks or [] if m.id == mask_id)
        want_foreground = bool(getattr(mask, "decontaminate", False))
        matte_reader = MatteReader(matte, want_foreground=want_foreground)
        try:
            frame = matte_reader.frame(0)
        except MatteFrameMissing as exc:
            refusal = MatteRefusal(MatteRefusalCode.UNREADABLE, matte.mask_id, matte.clip_id)
            raise CompileError(str(refusal)) from exc
        finally:
            matte_reader.close()

        def frame_at(t: float, frame: MatteFrame = frame) -> MatteFrame:
            return frame

        bound[mask_id] = frame_at
    if bound:
        _log.debug("clip %s: %d still matte(s) bound", clip.id, len(bound))
    return bound


def _apply_matte_decontamination(source: VideoClip, stacks: ClipMaskStacks | None) -> VideoClip:
    """Replace edge colour with each matte's foreground estimate before any effect or alpha.

    A still (an ``ImageClip``) is cleaned once, on its one picture, as its grade is: its mattes
    are bound to their one frame (:func:`_bind_still_mattes`), so every instant is the same.
    """
    from moviepy import ImageClip

    from framepilot_engine.render.lazy_frames import same_size_transform

    if stacks is None:
        return source
    cleaning = [mask for mask in stacks.matte_masks() if mask.decontaminate]
    if not cleaning:
        return source
    clip = stacks.clip

    def clean(picture: np.ndarray, t: float) -> np.ndarray:
        for mask in reversed(cleaning):
            matte = stacks.mattes[str(mask.id)](t)
            if matte.foreground is None:  # pragma: no cover - reader opened with foreground
                continue
            picture = decontaminate(
                picture, matte.alpha, matte.maximum, matte.foreground, clip, stacks.decoded_size
            )
        return picture

    if isinstance(source, ImageClip):
        return source.image_transform(lambda picture: clean(picture, 0.0))

    def cleaned(get_frame: Callable[[float], np.ndarray], t: float) -> np.ndarray:
        return clean(get_frame(t), t)

    return same_size_transform(source, cleaned)


def _apply_key_despill(source: VideoClip, stacks: ClipMaskStacks | None) -> VideoClip:
    """Pull the backing colour out of the picture for every key asking for despill (MK6.1).

    Applied AFTER the stack has been attached, deliberately: the qualifier has to read the
    colour the camera recorded, and a limiter that ran first would have already taken the green
    it is looking for. This is the same order a hardware keyer uses — extract, then suppress —
    and it is why despill is a stage of its own rather than a step inside the qualifier.
    """
    from framepilot_engine.render.lazy_frames import same_size_transform

    if stacks is None:
        return source
    despilling = stacks.despilling_keys()
    if not despilling:
        return source

    def cleaned(get_frame: Callable[[float], np.ndarray], t: float) -> np.ndarray:
        picture = get_frame(t)
        for mask in reversed(despilling):
            picture = despill(picture, str(mask.despill))
        return picture

    return same_size_transform(source, cleaned)


def _refuse_still_only_video_masks(clip: Clip) -> None:
    """Refuse a tracked mask on a still: its transform track is measured on video motion.

    Without this it would fail mid-render with a message about missing tracking data, which says
    nothing true about a photo (plan/elements EL2b). A background removal is not refused: a
    still's matte is a one-frame artifact that holds for every moment of the clip.
    """
    for mask in clip.masks or []:
        if not mask.enabled:
            continue
        if getattr(mask, "tracking", None) is not None:
            raise CompileError(
                f"A tracked mask on clip {clip.id!r} needs video, and this clip is a still image. "
                "Remove that mask, or draw a shape mask on the photo instead."
            )


def _refuse_masks_a_title_cannot_take(clip: Clip) -> None:
    """Refuse the masks a title cannot take (plan/elements EL2b).

    A title has no source picture of a fixed size (its raster follows the frame and the text),
    so a shape drawn on the title's own picture has nothing stable to be measured against; on the
    frame it does. A background removal and a tracked mask are measured on video.
    """
    for mask in clip.masks or []:
        if not mask.enabled:
            continue
        if mask.kind == "matte" or getattr(mask, "tracking", None) is not None:
            what = "Background removal" if mask.kind == "matte" else "A tracked mask"
            raise CompileError(
                f"{what} on clip {clip.id!r} needs video, and this clip is a title. "
                "Remove that mask."
            )
        shaped = mask.kind in SHAPE_KINDS or mask.kind in ANALYTIC_KINDS
        if shaped and str(mask.space.value) != "frame":
            raise CompileError(
                f"Mask {mask.id!r} on title {clip.id!r} is drawn on the title's own picture, "
                "which has no fixed size: set its space to Frame, or use a track matte."
            )


def _refuse_unrenderable_edge_styles(clip: Clip, media_size: tuple[float, float] | None) -> None:
    """Refuse a malformed edge style, or one whose lengths cannot be scaled (MK9.2)."""
    try:
        styles = clip_edge_styles(clip)
    except EdgeStyleRefusal as exc:
        raise CompileError(str(exc)) from exc
    if styles and media_size is None:
        raise CompileError(
            f"Edge styles on clip {clip.id!r} are sized in source pixels but the media size is "
            "unknown. Measure this media first."
        )


@dataclass(frozen=True)
class _StyledInputs:
    """A still's last edge-styled frame and the inputs it was drawn from (copies, never shared)."""

    picture: np.ndarray
    alpha: np.ndarray
    opacity: float
    result: tuple[np.ndarray, np.ndarray]

    @classmethod
    def keep(
        cls,
        picture: np.ndarray,
        alpha: np.ndarray,
        opacity: float,
        result: tuple[np.ndarray, np.ndarray],
    ) -> _StyledInputs:
        return cls(picture.copy(), alpha.copy(), opacity, (result[0].copy(), result[1].copy()))

    @staticmethod
    def size_of(
        picture: np.ndarray, alpha: np.ndarray, result: tuple[np.ndarray, np.ndarray]
    ) -> int:
        """The bytes :meth:`keep` would hold."""
        return int(picture.nbytes + alpha.nbytes + result[0].nbytes + result[1].nbytes)

    def matches(self, picture: np.ndarray, alpha: np.ndarray, opacity: float) -> bool:
        return (
            opacity == self.opacity
            and picture.shape == self.picture.shape
            and alpha.shape == self.alpha.shape
            and alpha.dtype == self.alpha.dtype
            and bool(np.array_equal(picture, self.picture))
            and bool(np.array_equal(alpha, self.alpha))
        )

    def styled(self) -> tuple[np.ndarray, np.ndarray]:
        return self.result[0].copy(), self.result[1].copy()


def _apply_edge_styles(
    source: VideoClip,
    clip: Clip,
    stacks: ClipMaskStacks | None,
    media_size: tuple[float, float] | None,
    transition: transitions.Transition | None,
    own_alpha: Any | None = None,
    still: bool = False,
    own_alpha_moves: bool = False,
) -> VideoClip:
    """Draw the clip's cut-out edge styles (outline, glow, shadow) under its picture (MK9.2).

    After the stack is attached and despilled: the styles read the cut-out and the picture goes
    over them, so the picture keeps every pixel it had. The cut-out is the alpha-target stack
    times the layer's own alpha (``own_alpha``, a still's transparency, EL2b): a video with no
    stack has nothing to trace, and a sticker with none is traced around its art. A static
    cut-out is evaluated once and reused.

    :param still: ``True`` for a layer made from one picture (a still, a title). With a static
        cut-out its styled result is reused while its picture, alpha and opacity equal the
        previous frame's: ``apply_edge_styles`` is a pure function of them, so the reused result
        is the one it would compute (``test_element_layer_export.py``). The entry is held in the
        process's reuse budget. A video's frames differ every frame, so it never compares them.
    :param own_alpha_moves: ``own_alpha`` changes over the clip (a text typing itself in): the
        cut-out is evaluated again when it returns another array, and reused while it returns
        the same one.
    """
    from framepilot_engine.render.lazy_frames import FrameClip, same_size_transform, size_of

    styles = clip_edge_styles(clip)
    if not styles or media_size is None:
        return source
    alpha_stack = stacks if stacks is not None and stacks.alpha else None
    if alpha_stack is None and own_alpha is None:
        return source
    width, height = source.size
    scale = edge_distance_scale(clip, media_size, width, height)
    cut_kinds = () if alpha_stack is None else tuple(mask.kind for mask in alpha_stack.alpha)
    smoothing = contour_smoothing(cut_kinds, media_size[1], scale)
    existing_mask = source.mask
    keyed = alpha_stack is not None and alpha_stack.alpha_needs_picture
    memo: dict[int, tuple[np.ndarray, np.ndarray]] = {}
    # The cut-out is reused when the stack does not move (a still's own alpha never does,
    # but for a text typing itself in, whose cut-out follows its letters);
    # opacity is read per instant anyway.
    static = alpha_stack is None or not alpha_stack.alpha_animated
    static_cut: list[Any] = []
    cut_from: Any = None
    # The last styled frame lives in the process's reuse budget (render/reuse_budget.py), which
    # drops the least recently used entries when they outgrow it; a dropped one is redrawn.
    slot = ReuseSlot() if still and static else None

    def follow_own_alpha(t: float) -> None:
        """Forget the cut-out, and the frame styled from it, when the layer's own shape changed."""
        nonlocal cut_from
        shape_now = None if own_alpha is None else own_alpha.get_frame(t)
        if shape_now is cut_from:
            return
        cut_from = shape_now
        static_cut.clear()
        if slot is not None:
            slot.clear()

    def evaluate(t: float, frame: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        key = round(t * 1_000_000)
        hit = memo.get(key)
        if hit is not None:
            return hit
        alpha = (
            np.ones((height, width), dtype=np.float64)
            if existing_mask is None
            else np.asarray(existing_mask.get_frame(t), dtype=np.float64)
        )
        if own_alpha_moves:
            follow_own_alpha(t)
        if static and static_cut:
            cut = static_cut[0]
        else:
            picture = (lambda: source.get_frame(t)) if keyed else None
            cut = None if alpha_stack is None else alpha_stack.alpha_at(t, width, height, picture)
            if own_alpha is not None:
                own = np.asarray(own_alpha.get_frame(t), dtype=np.float64)
                cut = own if cut is None else cut * own
            if static:
                static_cut.append(cut)
        pixels = np.asarray(frame, dtype=np.uint8)
        opacity = layer_opacity_at(clip, t, transition)
        last: _StyledInputs | None = None if slot is None else slot.get()
        if last is not None and last.matches(pixels, alpha, opacity):
            result = last.styled()
        else:
            result = apply_edge_styles(pixels, alpha, cut, styles, scale, opacity, smoothing)
            if slot is not None:
                nbytes = _StyledInputs.size_of(pixels, alpha, result)
                if slot.keeps(nbytes):
                    slot.put(_StyledInputs.keep(pixels, alpha, opacity, result), nbytes)
                else:
                    slot.clear()
        if len(memo) > 2:
            memo.clear()
        memo[key] = result
        return result

    def picture_at(get_frame: Callable[[float], np.ndarray], t: float) -> np.ndarray:
        return evaluate(t, get_frame(t))[0]

    styled = same_size_transform(source, picture_at)

    def alpha_at(t: float) -> Any:
        return evaluate(t, source.get_frame(t))[1]

    # The cut-out alpha is drawn on the picture's raster, so it is the picture's size.
    mask = FrameClip(alpha_at, size=size_of(source), is_mask=True).with_duration(source.duration)
    _log.debug("edge styles on clip %s: %s", clip.id, ",".join(style.kind for style in styles))
    return styled.with_mask(mask)


def _refuse_unrenderable_masks(
    project: Project, base_dir: Path | None = None
) -> tuple[PreparedMattes, PreparedTracks]:
    """Refuse, before any reader opens, a mask stack the export cannot draw faithfully.

    With ``base_dir`` (the project directory) every enabled matte's artifact and every tracked
    mask's transform track is checked too, and the artifacts that passed are returned for the
    compile to open.
    """
    prepared: PreparedMattes = {}
    tracks: PreparedTracks = {}
    kinds = _asset_kinds_from_project(project)
    # MK8.2: a track matte whose source is missing, holds no picture, or loops back refuses here.
    try:
        assert_layer_sources(project)
    except LayerMatteRefusal as exc:
        raise CompileError(str(exc)) from exc
    for track in project.timeline.tracks:
        for layer in track.effect_layers or []:
            # MK5.2: an adjustment lane's stack is in frame pixels on the layer's own clock;
            # `apply_effect_layers` mixes it. What it cannot draw refuses here, before a frame.
            try:
                layer_mask_stack(layer)
            except MaskStackRefusal as exc:
                raise CompileError(str(exc)) from exc
        if track.type not in (TrackType.VIDEO, TrackType.OVERLAY) or track.hidden:
            continue
        for clip in track.clips:
            # EL2b: a title draws the masks it can take and traces its glyphs.
            if clip_kind(clip, track, kinds) == "text" and (clip.masks or clip_edge_styles(clip)):
                _refuse_masks_a_title_cannot_take(clip)
                # Its stack is sized by its raster at compile time; any size checks it here.
                _clip_mask_stacks(clip, _TITLE_CHECK_SIZE)
                _refuse_unrenderable_edge_styles(clip, _TITLE_CHECK_SIZE)
                continue
            # EL2b: a still draws its stack and its edge styles too, on any picture lane.
            if kinds.get(clip.asset_id) == "image" and (clip.masks or clip_edge_styles(clip)):
                _refuse_still_only_video_masks(clip)
                _clip_mask_stacks(clip, _asset_media_size(project, clip))
                _refuse_unrenderable_edge_styles(clip, _asset_media_size(project, clip))
                if base_dir is not None:
                    matte = _prepare_clip_mattes(project, clip, base_dir, still=True)
                    if matte:
                        prepared[clip.id] = matte
                continue
            if track.type != TrackType.VIDEO:
                continue
            if clip.masks and kinds.get(clip.asset_id) == "video":
                _clip_mask_stacks(clip, _asset_media_size(project, clip))
                _refuse_unrenderable_edge_styles(clip, _asset_media_size(project, clip))
                if base_dir is not None:
                    matte = _prepare_clip_mattes(project, clip, base_dir)
                    if matte:
                        prepared[clip.id] = matte
                    tracked = _prepare_clip_tracks(clip, base_dir)
                    if tracked:
                        tracks[clip.id] = tracked
    return prepared, tracks


def _attach_mask(
    source: VideoClip,
    clip: Clip,
    transition: transitions.Transition | None,
    media_size: tuple[float, float] | None = None,
    stacks: ClipMaskStacks | None = None,
    *,
    with_stack: bool = True,
    clock_offset: float = 0.0,
    own_alpha_moves: bool = False,
) -> VideoClip:
    """Wrap ``source`` in its alpha: opacity * fade * wipe * the alpha-target mask stack.

    A layer that already carries transparency — a still's PNG/WebP alpha, a title's glyph
    coverage — keeps it: the alpha computed here MULTIPLIES the existing mask instead of
    replacing it, or a sticker would turn into an opaque square the moment it fades.

    :param with_stack: ``False`` for layers whose mask stack the export does not draw yet
        (stills and titles, plan/elements EL2a); the stack is then neither computed nor applied.
    :param clock_offset: Added to the layer's time to read the clip's opacity: an under-layer's
        clock is its neighbour's, carried across the cut.
    :param own_alpha_moves: The source's transparency changes over the clip (a text typing itself
        in), so the result cannot be drawn once and held.
    """
    from framepilot_engine.render.lazy_frames import FrameClip

    width, height = source.size
    # Schema v22: the clip's alpha-target mask stack, drawn by the exact rasteriser
    # (render/mask_stack.py, ADR 0178); a stack export cannot draw refuses before rendering.
    if stacks is None and with_stack:
        stacks = _clip_mask_stacks(clip, media_size)
    alpha_stack = stacks if stacks is not None and stacks.alpha else None
    geometry_animated = alpha_stack is not None and alpha_stack.alpha_animated
    opacity_animated = OPACITY in animated_properties(clip) or title_envelope_animates(clip)
    fade_transition = transition is not None and transitions.affects_opacity(transition)
    wipe_transition = transition is not None and transitions.affects_wipe(transition)
    static_opacity = evaluate_clip_transform(clip, 0.0).opacity
    nothing_to_mask = (
        alpha_stack is None
        and not opacity_animated
        and not fade_transition
        and not wipe_transition
        and static_opacity >= 1.0
    )
    if nothing_to_mask:
        return source

    def opacity_at(t: float) -> float:
        return layer_opacity_at(clip, t + clock_offset, transition)

    if wipe_transition:
        assert transition is not None
        wipe_axis, wipe_inverted = transitions.wipe_axis(transition)
        wipe_feather = transitions.wipe_softness(transition)
        extent = width if wipe_axis == "x" else height
        fracs = (np.arange(extent, dtype=np.float64) + 0.5) / extent
        if wipe_inverted:
            fracs = 1.0 - fracs
        sweep_fracs = fracs.reshape((1, extent)) if wipe_axis == "x" else fracs.reshape((extent, 1))

    # MK6.1: a key mask reads the clip's own picture at the instant it is drawn, so the mask
    # clip must ask the source for that frame — and can never be drawn once and reused.
    keyed = alpha_stack is not None and alpha_stack.alpha_needs_picture

    def alpha_at(t: float) -> Any:
        opacity = opacity_at(t)
        picture = (lambda: source.get_frame(t)) if keyed else None
        stacked = None if alpha_stack is None else alpha_stack.alpha_at(t, width, height, picture)
        if stacked is None:
            alpha = np.full((height, width), opacity, dtype=np.float64)
        else:
            alpha = stacked * opacity
        if wipe_transition:
            assert transition is not None
            reveal = transitions.wipe_progress_at(transition, t)
            wipe_band = np.clip(
                (transitions.wipe_edge(reveal, wipe_feather) - sweep_fracs) / wipe_feather, 0.0, 1.0
            )
            alpha = alpha * wipe_band
        return alpha

    own = source.mask

    def combined_alpha_at(t: float) -> Any:
        alpha = alpha_at(t)
        return alpha if own is None else alpha * own.get_frame(t)

    time_varying = (
        geometry_animated
        or opacity_animated
        or fade_transition
        or wipe_transition
        or keyed
        or own_alpha_moves
    )
    if time_varying:
        # Drawn at (height, width), the picture's size read above.
        mask = FrameClip(combined_alpha_at, size=(width, height), is_mask=True).with_duration(
            source.duration
        )
    else:
        from moviepy import ImageClip

        mask = ImageClip(combined_alpha_at(0.0), is_mask=True).with_duration(source.duration)
    return source.with_mask(mask)


_uses_legacy_transition_path = uses_legacy_transition_path


def _apply_transitions(
    source: VideoClip,
    clip: Clip,
    transition: transitions.Transition | None,
    use_legacy: bool,
) -> VideoClip:
    """The clip's transitions that redraw its picture: the legacy blur, then the catalog passes.

    After everything that shapes the layer (its own alpha, masks, edge styles), because a
    transition moves the finished layer: what is cut out has to travel and soften with the colour.
    """
    return _apply_catalog_transition(_apply_transition_blur(source, transition), clip, use_legacy)


def _place_with_transitions(
    source: VideoClip,
    clip: Clip,
    target: tuple[int, int],
    transition: transitions.Transition | None,
    use_legacy: bool,
    *,
    fit_to_frame: bool = True,
    centre: tuple[float, float] | None = None,
    still: bool = False,
    project_size: tuple[int, int] | None,
    picture_size: tuple[float, float] | None = None,
) -> VideoClip:
    """The finished layer with its transitions, placed on the frame (:func:`_place_video_clip`).

    A picture that fills the frame takes its transitions first, in its own pixels, and the frame's
    edges cut it. A layer with frame showing around it (a title, a logo, a cut-out) is placed first
    instead, and for as long as a transition is moving it is drawn with room around it: letters
    that start larger than they end run on past the box they rest in, to the frame's edge. Only
    those instants differ. An opaque video always takes the first way.

    The desktop compositor makes the same choice from the same numbers (``layer-compositor.ts``).
    """

    def placed(layer: VideoClip) -> VideoClip:
        return _place_video_clip(
            layer,
            clip,
            target,
            transition,
            fit_to_frame=fit_to_frame,
            centre=centre,
            still=still,
            project_size=project_size,
            picture_size=picture_size,
        )

    boxed = placed(_apply_transitions(source, clip, transition, use_legacy))
    live = live_catalog_transitions(clip, use_legacy)
    softens = transition is not None and transitions.affects_blur(transition)
    has_shape = still or source.mask is not None
    if not has_shape or not (softens or any(moves_layer(clip, role, tr) for role, tr in live)):
        return boxed
    source_size = (int(source.size[0]), int(source.size[1]))

    def box_at(t: float) -> tuple[tuple[int, int], tuple[int, int]]:
        spot = picture_placement_at(
            clip,
            t,
            source_size,
            target,
            transition,
            fit_to_frame=fit_to_frame,
            centre=centre,
            project_size=project_size,
            picture_size=picture_size,
        )
        return (spot.x, spot.y), (spot.width, spot.height)

    def needs_room(t: float) -> bool:
        at, size = box_at(t)
        moving = any(
            moves_layer(clip, role, tr)
            and transitions.progress_at(role, t, tr, clip.end - clip.start) is not None
            for role, tr in live
        )
        return (moving or _legacy_blur_radius(transition, t, size) > 0.0) and any(
            open_axes(at, size, target)
        )

    resting = placed(source)

    def with_room_at(t: float) -> _DrawnLayer:
        (x, y), size = box_at(t)
        radius = _legacy_blur_radius(transition, t, size)
        blur_reach = math.ceil(_BLUR_REACH_RADII * radius)
        room = room_for(clip, live, t, (x, y), size, target, blur_reach)
        alpha = None if resting.mask is None else resting.mask.get_frame(t)
        frame, alpha = with_room(resting.get_frame(t), alpha, room)
        if radius > 0.0:
            frame, alpha = _blurred_layer(frame, alpha, radius)
        frame, alpha = _transitioned_pixels(frame, alpha, clip, live, t, room)
        return _DrawnLayer(frame, alpha, (x - room.left, y - room.top))

    return _drawn_with_room(boxed, resting, needs_room, with_room_at)


class _DrawnLayer(NamedTuple):
    """One instant of a layer: its pixels, its alpha, and its top-left corner on the frame."""

    frame: np.ndarray
    alpha: np.ndarray
    at: tuple[int, int]


def _drawn_with_room(
    boxed: VideoClip,
    resting: VideoClip,
    needs_room: Callable[[float], bool],
    with_room_at: Callable[[float], _DrawnLayer],
) -> VideoClip:
    """``boxed``, except at the instants that need room, which ``with_room_at`` draws."""
    from framepilot_engine.render.lazy_frames import FrameClip, same_size_transform, size_of

    last: tuple[float, _DrawnLayer | None] | None = None

    def roomy(t: float) -> _DrawnLayer | None:
        nonlocal last
        # The picture, the alpha and the position are asked for one after another at one instant.
        if last is None or last[0] != t:
            last = (t, with_room_at(t) if needs_room(t) else None)
        return last[1]

    def frame_at(t: float) -> np.ndarray:
        drawn = roomy(t)
        return np.asarray(boxed.get_frame(t) if drawn is None else drawn.frame)

    def alpha_at(t: float) -> np.ndarray:
        drawn = roomy(t)
        if drawn is not None:
            return drawn.alpha
        if boxed.mask is None:
            return np.ones(boxed.get_frame(t).shape[:2], dtype=np.float32)
        return np.asarray(boxed.mask.get_frame(t))

    def position_at(t: float) -> Any:
        drawn = roomy(t)
        return boxed.pos(t) if drawn is None else drawn.at

    mask = FrameClip(alpha_at, size=size_of(boxed), is_mask=True).with_duration(boxed.duration)
    layer = same_size_transform(boxed, lambda _get_frame, t: frame_at(t)).with_mask(mask)
    # Reached only from the closures above; `close_clip_tree` walks this list.
    layer._framepilot_children = [boxed, resting]
    return layer.with_position(position_at)


def _apply_transition_blur(
    source: VideoClip, transition: transitions.Transition | None
) -> VideoClip:
    from framepilot_engine.render.lazy_frames import same_size_transform

    if transition is None or not transitions.affects_blur(transition):
        return source
    size = (int(source.size[0]), int(source.size[1]))

    if source.mask is None:
        return same_size_transform(
            source,
            lambda get_frame, t: _gaussian_blurred(
                get_frame(t), _legacy_blur_radius(transition, t, size)
            ),
        )

    def blurred(t: float, frame: np.ndarray, alpha: Any) -> tuple[np.ndarray, Any]:
        radius = _legacy_blur_radius(transition, t, size)
        return (frame, alpha) if radius <= 0.0 else _blurred_layer(frame, alpha, radius)

    return _redrawn_with_alpha(source, blurred)


def _legacy_blur_radius(
    transition: transitions.Transition | None, t: float, size: tuple[int, int]
) -> float:
    """The legacy blur's radius on a layer of ``size`` at ``t``; 0 when there is none to draw."""
    if transition is None:
        return 0.0
    radius = transitions.blur_radius_at(transition, t, float(min(size)))
    return radius if radius > _MIN_BLUR_RADIUS_PX else 0.0


def _blurred_layer(
    frame: np.ndarray, alpha: np.ndarray, radius: float
) -> tuple[np.ndarray, np.ndarray]:
    layer = _gaussian_blurred(
        np.dstack((frame.astype(np.uint8), (alpha * 255).astype(np.uint8))), radius
    )
    return layer[..., :3], layer[..., 3] / 255.0


#: How many radii out Pillow's Gaussian (three box passes) still leaves something to see.
_BLUR_REACH_RADII = 3.0

#: A blur narrower than this is not drawn: Pillow's kernel would leave the picture as it is.
_MIN_BLUR_RADIUS_PX = 0.5


def _gaussian_blurred(pixels: np.ndarray, radius: float) -> np.ndarray:
    """RGB or RGBA pixels through Pillow's Gaussian, RGBA with its colour premultiplied."""
    if radius <= _MIN_BLUR_RADIUS_PX:
        return pixels
    from PIL import Image, ImageFilter

    image = Image.fromarray(pixels.astype(np.uint8))
    blur = ImageFilter.GaussianBlur(radius)
    if image.mode == "RGBA":
        return np.asarray(image.convert("RGBa").filter(blur).convert("RGBA"))
    return np.asarray(image.filter(blur))


def _redrawn_with_alpha(
    source: VideoClip,
    redraw: Callable[[float, np.ndarray, Any], tuple[np.ndarray, Any]],
) -> VideoClip:
    """``source`` with its frame and its alpha redrawn together, once an instant.

    :param redraw: ``(t, frame, alpha) -> (frame, alpha)``; ``alpha`` is ``None`` for a source
        without a mask, and both results are the size of the frame.
    """
    from framepilot_engine.render.lazy_frames import FrameClip, same_size_transform, size_of

    own = source.mask
    memo: dict[int, tuple[np.ndarray, Any]] = {}

    def drawn_at(t: float) -> tuple[np.ndarray, Any]:
        key = round(t * 1_000_000)
        hit = memo.get(key)
        if hit is None:
            hit = redraw(t, source.get_frame(t), None if own is None else own.get_frame(t))
            if len(memo) > 2:
                memo.clear()
            memo[key] = hit
        return hit

    picture = same_size_transform(source, lambda _get_frame, t: drawn_at(t)[0])
    mask = FrameClip(lambda t: drawn_at(t)[1], size=size_of(source), is_mask=True)
    return picture.with_mask(mask.with_duration(source.duration))


def _apply_catalog_transition(source: VideoClip, clip: Clip, use_legacy: bool) -> VideoClip:
    live = live_catalog_transitions(clip, use_legacy)
    if not live:
        return source

    return _redrawn_with_alpha(
        source, lambda t, frame, alpha: _transitioned_pixels(frame, alpha, clip, live, t)
    )


def _transitioned_pixels(
    frame: np.ndarray,
    alpha: Any,
    clip: Clip,
    live: list[tuple[str, transitions.Transition]],
    t: float,
    room: Room = NO_ROOM,
) -> tuple[np.ndarray, Any]:
    """:func:`transitioned_frame` on a layer's pixels, given back in the type they came in."""
    bytes_in = frame.dtype == np.uint8
    rgb = frame.astype(np.float32) / np.float32(255.0) if bytes_in else frame
    rgb, alpha = transitioned_frame(rgb, clip, live, t, alpha, room)
    rgb = np.clip(rgb, 0.0, 1.0)
    if bytes_in:
        rgb = (rgb * np.float32(255.0) + np.float32(0.5)).astype(np.uint8)
    return np.asarray(rgb), alpha


def _resolve_lut_path(params: Mapping[str, Any], base_dir: Path, clip_id: str) -> Path:
    declared = params.get("path")
    if not isinstance(declared, str) or not declared:
        raise CompileError(f"Clip {clip_id!r} 'lut' effect is missing a string 'path' param.")
    try:
        return resolve_within(base_dir, declared)
    except PathTraversalError as exc:
        raise CompileError(
            f"Clip {clip_id!r} 'lut' path {declared!r} escapes the project sandbox: {exc}"
        ) from exc


def _load_lut(path: Path, clip_id: str) -> CubeLut:
    if not path.is_file():
        raise CompileError(f"Clip {clip_id!r} 'lut' file not found: {path}")
    try:
        return parse_cube_lut(path.read_text())
    except ValueError as exc:
        raise CompileError(f"Clip {clip_id!r} has an invalid .cube LUT ({path}): {exc}") from exc


def _apply_color_grade(
    source: VideoClip,
    clip: Clip,
    lut_base_dir: Path,
    stacks: ClipMaskStacks | None = None,
) -> VideoClip:
    from moviepy import ImageClip

    from framepilot_engine.render.lazy_frames import same_size_transform

    for effect in picture_effects(clip):
        if effect.type == "color_grade":
            grade = color_grade_from_params(effect.params)
            if grade.is_identity:
                continue
            apply: Callable[[np.ndarray], np.ndarray] = partial(apply_color_grade, grade=grade)
        elif effect.type == CLIP_BLUR_EFFECT_TYPE:
            if clip_blur_amount(effect.params) <= 0.0:
                continue
            apply = partial(apply_clip_blur, params=dict(effect.params))
        else:
            lut = _load_lut(_resolve_lut_path(effect.params, lut_base_dir, clip.id), clip.id)
            apply = partial(apply_lut, lut=lut)
        if stacks is not None and stacks.by_effect.get(effect.id):
            # A blur reads its neighbours, so it still runs on the whole frame.
            pointwise = effect.type != CLIP_BLUR_EFFECT_TYPE
            source = _masked_effect(source, stacks, effect.id, apply, pointwise=pointwise)
        elif isinstance(source, ImageClip):
            # A still's grade is computed once, on its one picture (MoviePy's ImageClip path).
            source = source.image_transform(apply)
        else:
            source = same_size_transform(source, partial(_image_stage, apply))
    return source


def _image_stage(
    apply: Callable[[np.ndarray], np.ndarray],
    get_frame: Callable[[float], np.ndarray],
    t: float,
) -> np.ndarray:
    """MoviePy's ``image_transform`` stage: ``apply`` on the frame at ``t``."""
    return apply(get_frame(t))


def _masked_effect(
    source: VideoClip,
    stacks: ClipMaskStacks,
    effect_id: str,
    apply: Callable[[np.ndarray], np.ndarray],
    *,
    pointwise: bool,
) -> VideoClip:
    """Apply an effect only where its mask stack lets it through (v22 effect-target masks).

    The effect is mixed with the untouched frame by the stack's alpha at the clip's source
    instant, so a face blur or sky grade stays glued to the picture. A ``pointwise`` effect (a
    grade, a LUT) runs only on the box the mask covers, to the same bytes.
    """
    from framepilot_engine.render.lazy_frames import same_size_transform

    width, height = source.size
    static_alpha = (
        None
        if stacks.effect_animated(effect_id)
        else stacks.effect_alpha_at(effect_id, 0.0, width, height)
    )

    def masked(get_frame: Callable[[float], np.ndarray], t: float) -> np.ndarray:
        frame = get_frame(t)
        # A key limiting this effect qualifies the effect's INPUT, not its output: the editor
        # picked the colour off the picture as it was before the effect ran.
        alpha = (
            static_alpha
            if static_alpha is not None
            else stacks.effect_alpha_at(effect_id, t, width, height, lambda: frame)
        )
        if alpha is None:
            return apply(frame)
        mixed: np.ndarray = (
            masked_pixels(frame, apply, alpha)
            if pointwise
            else mix_by_alpha(frame, apply(frame), alpha)
        )
        return mixed

    return same_size_transform(source, masked)


def _sound_effect(clip: Clip) -> Effect | None:
    """The one effect the mix reads: every audio processor and the fader's keyframes are on it."""
    return next((e for e in clip.effects if e.type == "audio_gain"), None)


def _audio_settings(clip: Clip) -> dict[str, Any]:
    effect = _sound_effect(clip)
    return dict(effect.params) if effect is not None else {}


def _audio_gain_factor(clip: Clip) -> float:
    params = _audio_settings(clip)
    if not params:
        return 1.0
    if bool(params.get("muted", False)):
        return 0.0
    return db_to_gain(float(params.get("gainDb", 0.0)))


def _duck_track_ids(params: Mapping[str, Any]) -> list[str]:
    """The trigger tracks an ``audio_gain`` duck follows (schema v26 list; junk ignored)."""
    raw = params.get("duckUnderTrackIds")
    if not isinstance(raw, list):
        return []
    return [track_id for track_id in raw if isinstance(track_id, str) and track_id]


def _duck_intervals(
    timeline: Timeline, track_ids: Sequence[str], clip_start: float
) -> list[tuple[float, float]]:
    """Clip-local spans where ANY trigger track has a clip.

    The spans of every track are simply concatenated: ``duck_gain_at`` takes the minimum over
    spans, so where two triggers overlap the bed dips once to the duck depth, never twice. A
    track id that no longer exists contributes nothing, as before.
    """
    wanted = set(track_ids)
    return [
        (c.start - clip_start, c.end - clip_start)
        for track in timeline.tracks
        if track.id in wanted
        for c in track.clips
    ]


def _eq_bands(params: Mapping[str, Any]) -> list[dict[str, Any]]:
    eq = params.get("eq")
    if not isinstance(eq, Mapping):
        return []
    bands = eq.get("bands")
    return (
        [dict(band) for band in bands if isinstance(band, Mapping)]
        if isinstance(bands, list)
        else []
    )


class _StreamingAudioWorkspace:
    """Own temporary PCM files for one processed clip until its readers close."""

    def __init__(self, clip_id: str) -> None:
        self._temporary = TemporaryDirectory(prefix=f"framepilot-audio-{clip_id[:24]}-")
        self.root = Path(self._temporary.name)
        self._closed = False

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._temporary.cleanup()


def _attach_owned_resource(clip: Any, resource: Any) -> Any:
    current = list(getattr(clip, "_framepilot_resources", []))
    current.append(resource)
    clip._framepilot_resources = current
    return clip


def _carry_owned_resources(source: Any, result: Any) -> Any:
    resources = list(getattr(source, "_framepilot_resources", []))
    if resources:
        result._framepilot_resources = resources
    return result


def _stream_audio_processors(source: Any, clip: Clip, params: Mapping[str, Any]) -> Any:
    """Materialize processors through chunked file I/O, never a clip-length NumPy array.

    MoviePy writes the already-trimmed/time-remapped source in bounded chunks, ffmpeg applies
    normalize/EQ/compression as a streaming filtergraph, then an AudioFileClip reads the
    processed file on demand. The workspace is attached to that reader and is removed by
    ``close_clip_tree`` only after every derived clip has closed.
    """
    from framepilot_engine.render import audio_reader, video_reader

    workspace = _StreamingAudioWorkspace(clip.id)
    raw_path = workspace.root / "source.wav"
    processed_path = workspace.root / "processed.wav"
    sample_rate = int(getattr(source, "fps", 44100) or 44100)
    try:
        source.write_audiofile(
            str(raw_path),
            fps=sample_rate,
            codec="pcm_f32le",
            logger=None,
        )
        normalize_db = (
            peak_normalize_gain_db(raw_path) if bool(params.get("normalize", False)) else None
        )
        dynamics = params.get("dynamics")
        filter_str = build_clip_filter(
            eq_bands=_eq_bands(params),
            dynamics=dynamics if isinstance(dynamics, Mapping) else None,
            normalize_gain_db=normalize_db,
        )
        final_path = raw_path
        if filter_str is not None:
            apply_audio_filter(raw_path, processed_path, filter_str)
            raw_path.unlink(missing_ok=True)
            final_path = processed_path
        processed = audio_reader.LazyAudioFileClip(
            str(final_path), video_reader.probe_video(final_path)
        ).with_duration(float(source.duration))
        return _attach_owned_resource(processed, workspace)
    except BaseException:
        workspace.close()
        raise


def _gain_varies(clip: Clip, timeline: Timeline) -> bool:
    """Whether the clip's fader moves: a fade, a duck with something to duck under, or keyframes."""
    params = _audio_settings(clip)
    effect = _sound_effect(clip)
    return (
        float(params.get("fadeInSeconds", 0.0) or 0.0) > 0.0
        or float(params.get("fadeOutSeconds", 0.0) or 0.0) > 0.0
        or bool(_duck_intervals(timeline, _duck_track_ids(params), clip.start))
        or (effect is not None and any(k.property == "gainDb" for k in effect.keyframes))
    )


def _authored_gain(
    clip: Clip, timeline: Timeline, duration: float
) -> Callable[[np.ndarray], np.ndarray]:
    """The clip's linear gain over clip-local seconds: fader or its keyframes, fades, ducking."""
    params = _audio_settings(clip)
    static = _audio_gain_factor(clip)
    effect = _sound_effect(clip)
    # A mute wins over the keyframes.
    lane = (
        None
        if effect is None or static == 0.0
        else automation_envelope(list(effect.keyframes), "gainDb", duration)
    )
    fade_curve = str(params.get("fadeCurve", "linear") or "linear")
    fade_in = float(params.get("fadeInSeconds", 0.0) or 0.0)
    fade_out = float(params.get("fadeOutSeconds", 0.0) or 0.0)
    duck_intervals = _duck_intervals(timeline, _duck_track_ids(params), clip.start)
    duck_amount = float(params.get("duckAmountDb", -12.0))

    def gain_at(times: np.ndarray) -> np.ndarray:
        level = static if lane is None else sample_envelope(times, lane[0], lane[1])
        return np.asarray(
            level
            * fade_gain_at(times, fade_in, fade_out, duration, fade_curve)
            * duck_gain_at(times, duck_intervals, duck_amount)
        )

    return gain_at


def _apply_audio_effects(source: Any, clip: Clip, timeline: Timeline) -> Any:
    """Apply mute → normalize/EQ/compressor → fader/fades/ducking in bounded memory."""
    params = _audio_settings(clip)
    muted = bool(params.get("muted", False))
    if muted:
        # A muted clip contributes no samples. Do not write/measure/filter an hour of audio only
        # to multiply it by zero at the end.
        return source.with_volume_scaled(0.0)

    if (
        bool(params.get("normalize", False))
        or bool(_eq_bands(params))
        or isinstance(params.get("dynamics"), Mapping)
    ):
        # Normalize/EQ/dynamics are baked into the temporary stream. Gain is the fader and stays
        # after compression so lowering a clip does not alter compressor threshold behavior.
        source = _stream_audio_processors(source, clip, params)

    if not _gain_varies(clip, timeline):
        static = _audio_gain_factor(clip)
        result = source.with_volume_scaled(static) if static != 1.0 else source
        return _carry_owned_resources(source, result)

    gain_at = _authored_gain(clip, timeline, float(source.duration))

    def gained(get_frame: Any, t: Any) -> Any:
        return apply_gain_envelope(get_frame(t), gain_at(np.asarray(t, dtype=np.float64)))

    return _carry_owned_resources(source, source.transform(gained, keep_duration=True))


def _placed_sound(sound: Any, clip: Clip, track_id: str) -> Any:
    """``sound`` at the clip's place on the timeline, marked with the track it plays on."""
    placed = sound.with_start(clip.start)
    placed._framepilot_track = track_id
    return placed


def _is_heard(track: Track, kind: str) -> bool:
    """Whether a clip of ``kind`` on ``track`` puts sound in the mix.

    Hiding a track drops its footage, sound included; a sound clip has no picture to hide.
    """
    return not track.muted and (kind == "audio" or (kind == "video" and not track.hidden))


def sound_project(project: Project, asset_kinds: Mapping[str, str | None]) -> Project:
    """``project`` without what the mix never reads: equal for two edits that sound the same.

    A sound-only compile is built from this and cached by it, so what is left out here cannot
    reach a cached mix. Fields are therefore dropped by name and everything else is kept: a new
    schema field makes the sound compile once too often until it is listed, never gives a stale
    reading. Effects alone are kept by name, by the reader the mix itself uses
    (:func:`_sound_effect`).

    A silent track stays only while a duck follows it (:func:`_duck_intervals` reads where its
    clips are, whatever they show).
    """
    heard = {
        clip.id
        for track in project.timeline.tracks
        for clip in track.clips
        if _is_heard(track, clip_kind(clip, track, asset_kinds))
    }
    followed = {
        track_id
        for track in project.timeline.tracks
        for clip in track.clips
        if clip.id in heard
        for track_id in _duck_track_ids(_audio_settings(clip))
    }

    def without_picture(clip: Clip) -> Clip:
        effect = _sound_effect(clip)
        return clip.model_copy(
            update={
                "effects": [] if effect is None else [effect],
                # The clip's own keyframes move its picture; the fader's are on its effect.
                "keyframes": [],
                "caption_style": None,
                "caption_cue": None,
                "crop": None,
                "blend_mode": None,
                "masks": None,
            }
        )

    tracks = []
    for track in project.timeline.tracks:
        clips = [
            without_picture(clip)
            for clip in track.clips
            if track.id in followed or clip.id in heard
        ]
        if clips:
            tracks.append(
                track.model_copy(
                    update={
                        "clips": clips,
                        "locked": False,
                        "caption_style": None,
                        "effect_layers": [],
                    }
                )
            )
    # A followed track's silent clips keep their assets too: they say which clips are silent.
    played = {clip.asset_id for track in tracks for clip in track.clips}
    return project.model_copy(
        update={
            "name": "",
            "assets": [
                asset.model_copy(
                    update={"original_name": None, "media": None, "folder_id": None, "source": None}
                )
                for asset in project.assets
                if asset.id in played
            ],
            "folders": [],
            "timeline": project.timeline.model_copy(
                update={"tracks": tracks, "revision": None, "mask_presets": None}
            ),
            "transcript": [],
            "markers": [],
            "angle_groups": [],
            "capability_packs": None,
            "ai_memory": {},
            "history": [],
        }
    )


def sound_of_tracks(composition: Any, track_ids: Collection[str]) -> Any | None:
    """What ``track_ids`` alone put in ``composition``'s mix, or ``None`` when that is nothing.

    The same samples a compile with every other track muted gives: the mix is a plain sum of its
    layers, each layer's chain is its own, and ducking follows the other tracks' clip positions,
    never their level. It reads through the composition's own readers, so it lives as long as
    the composition and must not be closed.
    """
    if composition.audio is None:
        return None
    from moviepy import CompositeAudioClip

    layers = [layer for layer in composition.audio.clips if layer._framepilot_track in track_ids]
    return CompositeAudioClip(layers) if layers else None


class PictureWindowMiss(CompileError):
    """A windowed compile built no picture layer; the caller composites the whole timeline."""


def _refuse_like_the_full_compile(
    clip: Clip, kind: str, track: Any, asset_index: AssetIndex
) -> None:
    """Outside a picture window, refuse what the full compile would refuse for this clip.

    A windowed frame is the full compile's frame, and that includes its failures: a clip
    whose media is missing fails every frame of the export, so it fails every grab too,
    whichever instant the grab asks for. Only the lookup runs; no reader opens.
    """
    if (kind in _PICTURE_KINDS and not track.hidden) or (kind == "audio" and not track.muted):
        _resolve_clip_asset(clip, asset_index)


def compile_timeline(
    project: Project,
    asset_index: AssetIndex,
    preset: ExportPreset,
    *,
    burn_captions: bool = False,
    max_decode_dimension: int | None = None,
    on_progress: Callable[[float], None] | None = None,
    window: PictureWindow | None = None,
    decoder_threads: int | None = None,
    sound_only: bool = False,
) -> VideoClip:
    """Build the MoviePy composition for ``project``.

    ``on_progress`` receives 0..1 as each placed clip is opened. Preparation is a real
    share of an export's wall time — about 13% of a 30 s 4K render, spent opening readers
    and building the graph — and reporting it as one flat number made the bar sit still
    and then lag: measured 5.5 percentage points behind reality at the 20% mark.

    ``window`` (the single-frame grab, :mod:`framepilot_engine.render.picture_window`)
    builds the picture layers of the clips it names and nothing else — no other clip's
    reader, and no sound at all — so the composite's frame at ``window.time`` is the full
    compile's frame at that instant, for the cost of the clips in it. The returned clip's
    ``duration`` is then where its picture layers end: only the full compile knows whether the
    picture goes on past it, so a caller must not read at or beyond it. Raises
    :class:`PictureWindowMiss` when the window builds no picture layer.

    ``decoder_threads`` caps each source reader's ffmpeg decoder threads
    (:mod:`framepilot_engine.render.video_reader`); the preview and evidence composites pass
    ``PREVIEW_DECODER_THREADS``, the export leaves ffmpeg's default.

    ``sound_only`` (a loudness reading, a boundary's level, listening to the mix) builds the
    same sound as the full compile and no picture: a clip that makes no sound opens nothing, no
    mask, matte, title or caption is prepared, and the returned clip is black.
    """
    from moviepy import (
        ColorClip,
        CompositeAudioClip,
        ImageClip,
    )

    from framepilot_engine.render import audio_reader, video_reader

    # MoviePy's composite, blending each transparent layer over only the pixels it covers:
    # the same pixels, without a full-frame blend per sticker (render/bounded_composite.py).
    from framepilot_engine.render.bounded_composite import BoundedCompositeVideoClip, reads_only

    # A window composites a picture: its readers skip the audio probe and decoder that
    # `VideoFileClip` opens by default, which nothing downstream of a picture would read.
    open_video: Any = (
        video_reader.ProbedVideoFileClip
        if window is None
        else partial(video_reader.ProbedVideoFileClip, audio=False)
    )
    target = (preset.width, preset.height)
    # Keyframed x/y are project pixels; a preset at another size converts them (frame_plan).
    project_size = (project.resolution.width, project.resolution.height)
    fps = preset.fps or project.fps
    asset_kinds = {entry.asset_id: entry.kind for entry in asset_index.entries}
    lut_base_dir = Path(asset_index.base_dir)
    total_clips = sum(len(track.clips) for track in project.timeline.tracks)
    prepared = 0
    prepared_mattes, prepared_tracks = (
        ({}, {}) if sound_only else _refuse_unrenderable_masks(project, lut_base_dir)
    )
    # MK8.2: clips and tracks another clip reads as its track matte are rendered for the matte
    # and never composited (the frame plan marks them `matteOnly`).
    matte_sources = layer_matte_sources(project, asset_kinds)
    layer_mattes = LayerMatteResolver(target)
    decoders = current_idle_decoders()

    def _prepared_one() -> None:
        nonlocal prepared
        prepared += 1
        if on_progress is not None and total_clips:
            on_progress(min(1.0, prepared / total_clips))

    picture_by_track: list[list[_PictureLayer]] = []
    audio_layers: list[Any] = []
    opened: list[Any] = []
    try:
        for track in project.timeline.tracks:
            track_pictures: list[_PictureLayer] = []
            # Clips in sequence order, so a transition can find the shot on the other side of
            # its cut and borrow that shot's material for the ramp (see `_underlay_layer`).
            ordered = clips_in_sequence(track)
            for position, clip in enumerate(ordered):
                _prepared_one()
                kind = clip_kind(clip, track, asset_kinds)
                if window is not None and clip.id not in window.clip_ids:
                    # Still in `ordered`, so a windowed clip's transition finds this one as
                    # its neighbour and borrows its handle exactly as the full compile does.
                    _refuse_like_the_full_compile(clip, kind, track, asset_index)
                    continue
                if sound_only and not _is_heard(track, kind):
                    continue
                if kind in _PICTURE_KINDS:
                    if track.hidden:
                        continue
                    path = _resolve_clip_asset(clip, asset_index)
                    if kind == "image":
                        picture = _compile_image_clip(
                            ImageClip,
                            path,
                            clip,
                            target,
                            lut_base_dir,
                            _asset_media_size(project, clip),
                            layer_mattes,
                            project_size=project_size,
                            mattes=prepared_mattes.get(clip.id),
                        )
                        opened.append(picture)
                        if matte_sources.consumes(track.id, clip.id, None):
                            layer_mattes.add(track.id, clip.id, picture)
                        else:
                            track_pictures.append(_PictureLayer(picture, clip.blend_mode))
                    else:
                        # P7.5: when the clip is a plain fit — nothing animated, nothing
                        # cropped, no transition bending its geometry — its displayed size
                        # is known now, so ffmpeg decodes straight to it and MoviePy's
                        # per-frame PIL resize becomes a no-op. That resize was 69% of a
                        # measured 4K->1080x1920 export.
                        static_fit = (
                            max_decode_dimension is None
                            and not clip.keyframes
                            and clip.crop is None
                            and not has_rendered_transform(clip)
                            and not _uses_legacy_transition_path(clip)
                            and transitions.transition_from_clip(clip) is None
                        )
                        reader = _open_source_reader(
                            open_video,
                            path,
                            max_decode_dimension
                            if max_decode_dimension is not None
                            else decode_cap_for_clip(clip, target),
                            target if static_fit else None,
                            _pixel_aspect_ratio(project, clip),
                            decoder_threads,
                        )
                        opened.append(reader)
                        source = _subclipped_source(reader, clip)
                        decoded = (int(reader.size[0]), int(reader.size[1]))
                        laid_out = exact_picture_size(
                            clip, decoded, _asset_media_size(project, clip)
                        )
                        source = _apply_crop(source, clip)
                        source = _apply_speed(source, clip)
                        if decoders is not None and not matte_sources.consumes(
                            track.id, clip.id, None
                        ):
                            # A matte's source plays when the clip that reads it does.
                            decoders.expect(reader.reader, source, clip.start, clip.end)
                        read = source.get_frame
                        if not track.muted and source.audio is not None:
                            footage = _apply_audio_effects(source.audio, clip, project.timeline)
                            audio_layers.append(_placed_sound(footage, clip, track.id))
                        if sound_only:
                            continue
                        source = source.without_audio()
                        stacks = _clip_mask_stacks(
                            clip,
                            _asset_media_size(project, clip),
                            _bind_mattes(
                                clip, prepared_mattes.get(clip.id, {}), reader, fps, opened
                            ),
                            decoded,
                            prepared_tracks.get(clip.id, {}),
                            _layer_matte_binding(
                                layer_mattes,
                                clip,
                                target,
                                legacy_transition(clip),
                                project_size=project_size,
                                picture_size=laid_out,
                            ),
                            _frame_placement_binding(
                                clip,
                                target,
                                legacy_transition(clip),
                                project_size=project_size,
                                picture_size=laid_out,
                            ),
                            project_size=project_size,
                        )
                        source = _apply_matte_decontamination(source, stacks)
                        source = _apply_color_grade(source, clip, lut_base_dir, stacks)
                        use_legacy = uses_legacy_transition_path(clip)
                        transition = legacy_transition(clip)
                        source = _attach_mask(
                            source, clip, transition, _asset_media_size(project, clip), stacks
                        )
                        source = _apply_key_despill(source, stacks)
                        source = _apply_edge_styles(
                            source, clip, stacks, _asset_media_size(project, clip), transition
                        )
                        placed = _place_with_transitions(
                            source,
                            clip,
                            target,
                            transition,
                            use_legacy,
                            project_size=project_size,
                            picture_size=laid_out,
                        )
                        if stacks is None:
                            # Every stage above reads the source at its own `t` and nothing else;
                            # a mask stack may read a matte's or another layer's decoder too.
                            placed = reads_only(placed, read)
                        # UNDER-LAYERS FIRST: a transition reveals the shot on the other side
                        # of its cut, and butt-joined clips leave nothing there — so the
                        # neighbour's handle is placed beneath the ramp before the clip itself
                        # goes on top. Appended in this order because a later entry in the
                        # list composites above an earlier one.
                        for planned in transition_underlays(
                            clip, track, position, ordered, asset_kinds
                        ):
                            resolved_neighbour = planned.neighbour
                            underlay = _underlay_layer(
                                open_video,
                                ImageClip,
                                resolved_neighbour,
                                planned.role,
                                planned.window,
                                _resolve_clip_asset(resolved_neighbour, asset_index),
                                target,
                                lut_base_dir,
                                max_decode_dimension,
                                opened,
                                _pixel_aspect_ratio(project, resolved_neighbour),
                                decoder_threads,
                                project_size=project_size,
                                masks=_UnderlayMasks(
                                    _asset_media_size(project, resolved_neighbour),
                                    prepared_mattes.get(resolved_neighbour.id, {}),
                                    prepared_tracks.get(resolved_neighbour.id, {}),
                                    layer_mattes,
                                ),
                            )
                            if matte_sources.consumes(track.id, resolved_neighbour.id, clip.id):
                                layer_mattes.add_under_layer(track.id, clip.id, underlay)
                            else:
                                track_pictures.append(
                                    _PictureLayer(underlay, resolved_neighbour.blend_mode)
                                )
                        if matte_sources.consumes(track.id, clip.id, None):
                            layer_mattes.add(track.id, clip.id, placed.with_start(clip.start))
                        else:
                            track_pictures.append(
                                _PictureLayer(placed.with_start(clip.start), clip.blend_mode)
                            )
                elif kind == "audio":
                    if track.muted:
                        continue
                    path = _resolve_clip_asset(clip, asset_index)
                    infos = video_reader.probe_video(path)
                    if not infos["audio_found"]:
                        # Silent footage on an audio track: there is nothing to play.
                        continue
                    reader = audio_reader.LazyAudioFileClip(path, infos)
                    opened.append(reader)
                    source = _subclipped_source(reader, clip)
                    source = _apply_speed(source, clip)
                    source = _apply_audio_effects(source, clip, project.timeline)
                    audio_layers.append(_placed_sound(source, clip, track.id))
                elif kind in ("text", "shape"):
                    if track.hidden:
                        continue
                    if kind == "text":
                        graphic = _compile_text_clip(
                            ImageClip, clip, target, project_size, layer_mattes
                        )
                    else:
                        shape = _compile_shape_clip(
                            ImageClip, clip, target, project_size=project_size
                        )
                        graphic = None if shape is None else _PictureLayer(shape, clip.blend_mode)
                    if graphic is not None:
                        opened.append(graphic.picture)
                        if graphic.frost is not None:
                            opened.append(graphic.frost.backdrop)
                        if matte_sources.consumes(track.id, clip.id, None):
                            layer_mattes.add(track.id, clip.id, graphic.picture)
                        else:
                            track_pictures.append(graphic)
            picture_by_track.append(track_pictures)

        video_layers: list[_PictureLayer] = []
        for track_pictures in back_to_front(picture_by_track):
            video_layers.extend(track_pictures)
        if not video_layers and (audio_layers or sound_only):
            video_layers.append(
                _PictureLayer(
                    ColorClip(
                        size=target,
                        color=(0, 0, 0),
                        duration=timeline_duration(project.timeline),
                    ).with_fps(fps),
                    None,
                )
            )
        if not video_layers and window is not None:
            raise PictureWindowMiss(
                f"No picture layer of the timeline is near {window.time:.3f}s; "
                "the whole timeline has to be composited for this frame."
            )
        if not video_layers:
            raise CompileError(
                "Timeline has no renderable video clips; rendering requires at least "
                "one video clip (caption/overlay-only timelines come later)."
            )
        if any(layer.frost is not None or _blends(layer.blend_mode) for layer in video_layers):
            # A frosted overlay or a blend mode reads the picture composited BENEATH it, which no
            # MoviePy layer can see: the layers are composited one by one.
            composite = _composite_one_by_one(video_layers, target, fps)
        else:
            composite = BoundedCompositeVideoClip(
                [layer.picture for layer in video_layers], size=target, bg_color=(0, 0, 0)
            ).with_fps(fps)
        picture_end = composite.duration
        picture = composite
        composite = apply_effect_layers(
            picture, project.timeline, fps=fps, project_size=project_size
        )
        # Burned captions go on AFTER the effect layers. A look restyles the picture; the
        # captions are delivery text with a design of their own, and the preview draws them as
        # a DOM overlay the effect stage never reaches. Composited before it, the captured
        # short's opening caption was radial-blurred and every cue vignetted in the export
        # while the monitor showed them crisp.
        if burn_captions:
            captions = _caption_layers(project, target, None if window is None else window.clip_ids)
            if any(
                caption.backdrop is not None or _blends(caption.blend_mode) for caption in captions
            ):
                # A frosted-glass chip blurs the DELIVERED picture behind it, and a blend mode
                # mixes with it; no MoviePy layer can see either, so the caption compositor
                # draws each playing caption over the frame beneath it (schema v24).
                composite = _composite_captions(composite, captions, fps)
            elif captions:
                # Straight onto the picture's own layers when no effect layer comes between: the
                # same stack, without a finished frame passed from one composite to the next.
                flat = composite is picture and isinstance(picture, BoundedCompositeVideoClip)
                beneath = picture.clips if flat else [composite]
                composite = BoundedCompositeVideoClip(
                    [*beneath, *(caption.picture for caption in captions)],
                    size=target,
                    bg_color=(0, 0, 0),
                ).with_fps(fps)
        if audio_layers:
            composite = composite.with_audio(CompositeAudioClip(audio_layers))
        if window is not None and picture_end is not None:
            # See the docstring: only instants before the picture's end are the full frame.
            composite = composite.with_duration(float(picture_end))
        return composite
    except BaseException:
        for clip_obj in opened:
            close_clip_tree(clip_obj)
        # Processed audio layers are not necessarily descendants of the source reader after a
        # failed compile. Close them too so their workspaces cannot survive an exception path.
        for audio in audio_layers:
            close_clip_tree(audio)
        raise


class _Frost(NamedTuple):
    """A frosted chip on a picture layer (a text overlay's, ``typography.background.blur``).

    ``backdrop`` is placed exactly like the layer and carries the chip's coverage as its mask:
    where the picture composited beneath the layer is replaced by its Gaussian blur,
    ``sigma_px`` wide, before the layer itself goes on.
    """

    backdrop: Any
    sigma_px: float


class _PictureLayer(NamedTuple):
    """One picture layer of the frame, back to front: its placed clip, blend mode and frost."""

    picture: Any
    blend_mode: str | None
    frost: _Frost | None = None


def _blends(mode: str | None) -> bool:
    return mode is not None and mode != "normal"


def window_answers(composition: Any, at: float) -> bool:
    """Whether a windowed composite gives the full compile's frame at ``at``.

    A windowed composite is cached by the clips it holds and read at every instant of them, but
    it is the export's frame only before its picture ends. A caller composites the whole timeline
    elsewhere.
    """
    return composition.duration is None or at < float(composition.duration)


def _keep_inside(start: float, inner: int, extent: int) -> int:
    """Where a visible box of length ``inner`` starts on an axis of length ``extent``.

    Clamped so the box stays inside the frame; a box LONGER than the frame is centred, so
    it overflows both edges evenly — what the preview's centred CSS box does — instead of
    being pinned to the leading edge and running off the other side only.
    """
    if inner >= extent:
        return round((extent - inner) / 2)
    return round(min(max(start, 0.0), float(extent - inner)))


def _caption_position_y(
    position: str, frame_height: int, box_height: int, margin: int, inset: int = 0
) -> int:
    inner = max(0, box_height - 2 * inset)
    if position == "top":
        y = float(margin)
    elif position == "middle":
        y = float((frame_height - inner) // 2)
    else:
        y = float(frame_height - inner - margin)
    return _keep_inside(y, inner, frame_height) - inset


def _caption_position(
    style: Any,
    target_w: int,
    target_h: int,
    box_w: int,
    box_h: int,
    margin: int,
    inset: tuple[int, int] = (0, 0),
) -> tuple[int, int]:
    """Top-left corner of a ``box_w`` by ``box_h`` caption canvas on the target frame.

    ``inset`` is the transparent room (horizontal, vertical) between the canvas edge and the
    caption's own box — see :attr:`CaptionRaster.margin`. Every rule here (the anchor
    margins, the safe-area clamp, keeping the caption inside the frame) is applied to that
    box, which is what the viewer sees and what the preview positions; the canvas origin is
    the box origin minus the inset, and may be negative.
    """
    inset_x, inset_y = inset
    inner_w = max(0, box_w - 2 * inset_x)
    inner_h = max(0, box_h - 2 * inset_y)
    if style.x_percent is None and style.y_percent is None:
        return (
            _keep_inside((target_w - inner_w) / 2, inner_w, target_w) - inset_x,
            _caption_position_y(style.position or "bottom", target_h, box_h, margin, inset_y),
        )
    x_percent = style.x_percent if style.x_percent is not None else 50.0
    y_percent = style.y_percent if style.y_percent is not None else 50.0
    if style.safe_area is not False:
        x_percent = min(90.0, max(10.0, x_percent))
        y_percent = min(90.0, max(10.0, y_percent))
    return (
        _keep_inside(target_w * x_percent / 100.0 - inner_w / 2, inner_w, target_w) - inset_x,
        _keep_inside(target_h * y_percent / 100.0 - inner_h / 2, inner_h, target_h) - inset_y,
    )


def _rotated_inset(margin: int, box_w: int, box_h: int, rotation_deg: float) -> tuple[int, int]:
    """The transparent inset of a caption canvas after it is rotated with ``expand=True``.

    The caption's own box rotates with the canvas, so its axis-aligned extent grows by the
    rotation; the inset is half of what the rotated canvas has beyond it on each axis.
    """
    if margin <= 0:
        return (0, 0)
    if rotation_deg == 0.0:
        return (margin, margin)
    theta = math.radians(rotation_deg)
    cos_t, sin_t = abs(math.cos(theta)), abs(math.sin(theta))
    inner_w = max(0, box_w - 2 * margin)
    inner_h = max(0, box_h - 2 * margin)
    outer_w = box_w * cos_t + box_h * sin_t
    outer_h = box_w * sin_t + box_h * cos_t
    rotated_w = inner_w * cos_t + inner_h * sin_t
    rotated_h = inner_w * sin_t + inner_h * cos_t
    return (max(0, int((outer_w - rotated_w) / 2)), max(0, int((outer_h - rotated_h) / 2)))


def baseline_caption_position(
    target_w: int, target_h: int, box_w: int, box_h: int
) -> tuple[int, int]:
    """Where an unstyled caption box is pasted: centred, in the lower safe area.

    Shared with the desktop preview's text raster route, which returns the placement with the
    raster so the monitor pastes the export's box where the export pastes it.
    """
    from framepilot_engine.timeline.models import CaptionStyle

    margin = int(target_h * _CAPTION_BOTTOM_MARGIN_FRACTION)
    return _caption_position(
        CaptionStyle(position="bottom"), target_w, target_h, box_w, box_h, margin
    )


def caption_overlay_frames(
    project: Project, target: tuple[int, int], times: Sequence[float]
) -> list[np.ndarray]:
    """The burned-in captions ALONE, over black, at each of ``times``.

    The same layers :func:`compile_timeline` composites when ``burn_captions`` is on, at the
    same frame size, with no picture beneath them — so a caller can tell which pixels of a
    delivered frame are caption without compiling the picture a second time
    (``render/caption_legibility.py``). Blend modes are not applied: this answers WHERE the
    captions are drawn, not how they mix with a picture that is not there.

    :param project: The project whose caption tracks are drawn.
    :param target: ``(width, height)`` of the delivered frame.
    :param times: Timeline seconds to draw.
    :returns: One ``(height, width, 3)`` ``uint8`` frame per time.
    """
    from moviepy import ColorClip, CompositeVideoClip

    layers = [caption.picture for caption in _caption_layers(project, target)]
    duration = max([timeline_duration(project.timeline), *(t + 1.0 for t in times)])
    base = ColorClip(size=target, color=(0, 0, 0), duration=duration)
    composite = CompositeVideoClip([base, *layers], size=target, bg_color=(0, 0, 0))
    try:
        return [np.asarray(composite.get_frame(float(t)), dtype=np.uint8)[..., :3] for t in times]
    finally:
        close_clip_tree(composite)


@dataclass(frozen=True)
class _CaptionLayer:
    """One burned caption, placed in the frame, and — for a frosted chip — its backdrop.

    ``backdrop`` is placed exactly like ``picture`` (same size, rotation and position)
    and carries the chip's coverage as its mask: where the delivered picture behind the
    caption is replaced by a blurred copy of itself, ``backdrop_sigma_px`` wide.
    """

    picture: Any
    blend_mode: str | None
    backdrop: Any | None = None
    backdrop_sigma_px: float = 0.0


def _caption_layers(
    project: Project, target: tuple[int, int], only: frozenset[str] | None = None
) -> list[_CaptionLayer]:
    """Every burned caption's layer, or (``only``) those of the named cues, in track order."""
    layers: list[_CaptionLayer] = []
    for track in caption_tracks(project):
        for clip in track.clips:
            if only is not None and clip.id not in only:
                continue
            cue = resolve_caption_cue(clip, project.transcript)
            if not cue.text.strip():
                continue
            style = layer_caption_style(track.caption_style, clip.caption_style)
            layers.append(caption_layer_for(clip, cue.text, style, cue.words, target))
    return layers


def caption_layer_for(
    clip: Clip,
    text: str,
    style: Any,
    words: Sequence[TranscriptWord],
    target: tuple[int, int],
) -> _CaptionLayer:
    """One burned caption exactly as :func:`compile_timeline` builds it: raster, motion, placement.

    Shared with the desktop monitor's caption raster route
    (:mod:`framepilot_engine.render.preview_text`), which samples it at one frame, so a styled
    caption in the monitor is the export's own caption rather than a second rendering of it.

    :param clip: The caption clip (its ``start``/``end`` time the motion; ``blend_mode`` rides
        along on the returned layer).
    :param text: The cue's resolved text.
    :param style: The cue's layered caption style (track default under the clip's override), or
        ``None`` for the unstyled baseline.
    :param words: The cue's timed words, in timeline seconds.
    :param target: ``(width, height)`` of the delivered frame.
    :returns: The placed picture layer (and, for a frosted chip, its backdrop).
    """
    target_w, target_h = target
    margin = int(target_h * _CAPTION_BOTTOM_MARGIN_FRACTION)
    return _caption_clip(clip, text, style, words, target_w, target_h, margin)


def _caption_clip(
    clip: Clip,
    text: str,
    style: Any,
    cue_words: Sequence[TranscriptWord],
    target_w: int,
    target_h: int,
    margin: int,
) -> _CaptionLayer:
    from moviepy import ImageClip
    from moviepy import VideoClip as _VideoClip

    from framepilot_engine.render.caption_templates import resolve_caption_style

    duration = clip.end - clip.start
    words = list(cue_words) if style else []
    resolved = resolve_caption_style(style) if style is not None else None
    frosted = (
        resolved is not None
        and resolved.background is not None
        and (resolved.background.blur or 0.0) > 0.0
    )

    def finish(picture: Any, raster_margin: int) -> Any:
        rotation = (
            resolved.rotation if resolved is not None and resolved.rotation is not None else 0.0
        )
        unrotated_w, unrotated_h = picture.size
        if rotation != 0.0:
            picture = picture.rotated(-rotation, expand=True)
        box_w, box_h = picture.size
        placement_style = resolved
        if placement_style is None:
            x, y = baseline_caption_position(target_w, target_h, box_w, box_h)
        else:
            inset = _rotated_inset(raster_margin, unrotated_w, unrotated_h, rotation)
            x, y = _caption_position(
                placement_style, target_w, target_h, box_w, box_h, margin, inset
            )
        return picture.with_start(clip.start).with_position((x, y))

    def raster_at(frame_time: float) -> CaptionRaster:
        return render_caption_raster(
            text, target_w, target_h, style=style, words=words, frame_time=frame_time
        )

    if style is not None and caption_style_is_animated(style):
        last_frame: tuple[float, CaptionRaster] | None = None

        def cached(t: float) -> CaptionRaster:
            nonlocal last_frame
            if last_frame is None or last_frame[0] != t:
                last_frame = (t, raster_at(clip.start + t))
            return last_frame[1]

        def rgb_at(t: float) -> np.ndarray:
            return np.ascontiguousarray(cached(t).image[:, :, :3])

        def alpha_at(t: float) -> np.ndarray:
            return cached(t).image[:, :, 3].astype(np.float64) / 255.0

        picture = _VideoClip(frame_function=rgb_at).with_duration(duration)
        mask = _VideoClip(frame_function=alpha_at, is_mask=True).with_duration(duration)
        # The inset is a property of the layout, fixed for the cue: every frame's canvas is
        # the same size with the same room around the box (captions.py lays out once).
        first = cached(0.0)
        picture = finish(picture.with_mask(mask), first.margin)
        if not frosted:
            return _CaptionLayer(picture, clip.blend_mode)
        white = np.full((*first.image.shape[:2], 3), 255, dtype=np.uint8)

        def backdrop_at(t: float) -> np.ndarray:
            coverage = cached(t).backdrop
            if coverage is None:  # pragma: no cover - a frosted style always has a backdrop
                return np.zeros(first.image.shape[:2], dtype=np.float64)
            return coverage.astype(np.float64) / 255.0

        backdrop = _VideoClip(frame_function=lambda _t: white).with_duration(duration)
        backdrop_mask = _VideoClip(frame_function=backdrop_at, is_mask=True).with_duration(duration)
        return _CaptionLayer(
            picture,
            clip.blend_mode,
            finish(backdrop.with_mask(backdrop_mask), first.margin),
            first.backdrop_sigma_px,
        )

    raster = raster_at(clip.start)
    picture = finish(
        ImageClip(raster.image, transparent=True).with_duration(duration), raster.margin
    )
    if raster.backdrop is None:
        return _CaptionLayer(picture, clip.blend_mode)
    white = np.full((*raster.image.shape[:2], 3), 255, dtype=np.uint8)
    coverage = ImageClip(raster.backdrop.astype(np.float64) / 255.0, is_mask=True).with_duration(
        duration
    )
    backdrop = finish(ImageClip(white).with_duration(duration).with_mask(coverage), raster.margin)
    return _CaptionLayer(picture, clip.blend_mode, backdrop, raster.backdrop_sigma_px)


def _composite_captions(base: VideoClip, captions: Sequence[_CaptionLayer], fps: float) -> Any:
    """Draw each caption playing at ``t`` over the frame beneath it, frosting first.

    WHY a compositor of its own: a frosted chip (schema v24) replaces the picture
    behind it with a blurred copy of that picture. A MoviePy layer only sees its own
    pixels, and nesting one composite per cue to reach the frame below would re-blit
    the whole frame once per caption on the track (hundreds per export). Here the
    frame is read once, and only the captions actually playing at ``t`` touch it —
    each placed by MoviePy's own ``compose_on``, so the geometry is the one the
    plain composite path uses.
    """
    from framepilot_engine.render.lazy_frames import FrameClip, size_of

    base_duration = float(base.duration)
    ends = [float(caption.picture.end) for caption in captions if caption.picture.end is not None]

    def frame_at(t: float) -> np.ndarray:
        from PIL import Image

        if t < base_duration:
            under = Image.fromarray(np.asarray(base.get_frame(max(t, 0.0)), dtype=np.uint8))
        else:
            # Past the picture there is nothing: black, as the plain composite draws it.
            under = Image.new("RGB", size_of(base), (0, 0, 0))
        frame = under.convert("RGBA")
        for caption in captions:
            if not caption.picture.is_playing(t):
                continue
            if caption.backdrop is not None and caption.backdrop_sigma_px > 0:
                frame = _frost_behind(frame, caption.backdrop, t, caption.backdrop_sigma_px)
            frame = _draw_caption_on(frame, caption, t)
        return np.asarray(frame.convert("RGB"), dtype=np.uint8)

    duration = max([base_duration, *ends])
    result = FrameClip(frame_at, size=size_of(base)).with_duration(duration).with_fps(fps)
    # Only reachable from `frame_at`'s closure; `close_clip_tree` walks this list.
    result._framepilot_children = [
        base,
        *(caption.picture for caption in captions),
        *(caption.backdrop for caption in captions if caption.backdrop is not None),
    ]
    return result


def _composite_one_by_one(
    layers: Sequence[_PictureLayer], target: tuple[int, int], fps: float
) -> VideoClip:
    """Composite the picture layers one by one, each over the frame beneath it.

    WHY a compositor of its own: a frosted text overlay replaces the picture composited beneath
    it with a blurred copy of that picture, and a blend mode mixes with that picture; a MoviePy
    layer only sees its own pixels. Each layer is placed as the plain composite places it; only a
    timeline with a frosted chip or a blend mode takes this path.

    A blend mode needs a picture to blend with (ADR 0048): the lowest layer PLAYING at an instant
    is drawn as normal, whether it is the bottom track's or everything beneath it has ended. The
    monitor applies the same rule (``layer-compositor.ts``).
    """
    from PIL import Image

    from framepilot_engine.render.lazy_frames import FrameClip

    ends = [float(layer.picture.end) for layer in layers if layer.picture.end is not None]
    duration = max(ends) if ends else 0.0

    def frame_at(t: float) -> np.ndarray:
        frame = Image.new("RGBA", target, (0, 0, 0, 255))
        beneath = False
        for layer in layers:
            if not layer.picture.is_playing(t):
                continue
            frost = layer.frost
            if frost is not None and frost.backdrop.is_playing(t):
                frame = _frost_under_layer(frame, frost.backdrop, t, frost.sigma_px)
            frame = _draw_layer_on(frame, layer.picture, layer.blend_mode if beneath else None, t)
            beneath = True
        return np.asarray(frame.convert("RGB"), dtype=np.uint8)

    result = FrameClip(frame_at, size=target).with_duration(duration).with_fps(fps)
    # Only reachable from `frame_at`'s closure; `close_clip_tree` walks this list.
    result._framepilot_children = [
        *(layer.picture for layer in layers),
        *(layer.frost.backdrop for layer in layers if layer.frost is not None),
    ]
    return result


def _frost_under_layer(frame: Any, backdrop: Any, t: float, sigma_px: float) -> Any:
    """Blur the picture under a layer's frosted chip, through its placed coverage.

    The crop blurred is the placed backdrop's whole box plus the blur's reach (3 sigma): the
    desktop compositor blurs the same crop (``layer-compositor.ts`` ``frostPlaced``), which knows
    the placed box but not where inside it the transformed coverage ends.
    """
    from moviepy.tools import compute_position

    local = t - backdrop.start
    coverage = np.asarray(backdrop.mask.get_frame(local), dtype=np.float64)
    height, width = coverage.shape
    x, y = compute_position((width, height), frame.size, backdrop.pos(local), backdrop.relative_pos)
    x, y = int(x), int(y)
    reach = math.ceil(3.0 * sigma_px)
    box = (
        max(0, x - reach),
        max(0, y - reach),
        min(frame.width, x + width + reach),
        min(frame.height, y + height + reach),
    )
    return _blur_through(frame, coverage, (x, y), box, sigma_px)


def _blur_through(
    frame: Any,
    coverage: np.ndarray,
    at: tuple[int, int],
    box: tuple[int, int, int, int],
    sigma_px: float,
) -> Any:
    """Replace ``frame`` inside ``coverage`` (placed at ``at``) by the Gaussian blur of ``box``."""
    from PIL import Image, ImageFilter

    left, top, right, bottom = box
    if right <= left or bottom <= top:
        return frame
    blurred = frame.crop(box).filter(ImageFilter.GaussianBlur(sigma_px))
    placed = Image.new("L", frame.size, 0)
    placed.paste(Image.fromarray(np.round(coverage * 255.0).astype(np.uint8), "L"), at)
    frame.paste(blurred, (left, top), placed.crop(box))
    return frame


def _frost_behind(frame: Any, backdrop: Any, t: float, sigma_px: float) -> Any:
    """Replace the picture under the chip's coverage with its Gaussian blur.

    Only the chip's bounding box (plus the blur's reach, 3 sigma) is blurred, so a
    caption-sized chip costs a caption-sized blur, not a full-frame one.
    """
    from moviepy.tools import compute_position

    local = t - backdrop.start
    coverage = np.asarray(backdrop.mask.get_frame(local), dtype=np.float64)
    rows, cols = np.nonzero(coverage > 0.0)
    if rows.size == 0:
        return frame
    height, width = coverage.shape
    x, y = compute_position((width, height), frame.size, backdrop.pos(local), backdrop.relative_pos)
    x, y = int(x), int(y)
    reach = math.ceil(3.0 * sigma_px)
    box = (
        max(0, x + int(np.min(cols)) - reach),
        max(0, y + int(np.min(rows)) - reach),
        min(frame.width, x + int(np.max(cols)) + 1 + reach),
        min(frame.height, y + int(np.max(rows)) + 1 + reach),
    )
    return _blur_through(frame, coverage, (x, y), box, sigma_px)


def _draw_caption_on(frame: Any, caption: _CaptionLayer, t: float) -> Any:
    """Composite one placed caption over ``frame``, honouring its blend mode."""
    return _draw_layer_on(frame, caption.picture, caption.blend_mode, t)


def _draw_layer_on(frame: Any, picture: Any, mode: str | None, t: float) -> Any:
    """Composite one placed layer over ``frame``, honouring its blend mode."""
    from PIL import Image

    from framepilot_engine.render.bounded_composite import compose_layer_on

    if mode is None or mode == "normal":
        return compose_layer_on(picture, frame, t)
    layer = picture.compose_on(Image.new("RGBA", frame.size, (0, 0, 0, 0)), t)
    top = np.asarray(layer, dtype=np.float64) / 255.0
    base = np.asarray(frame.convert("RGB"), dtype=np.float64) / 255.0
    alpha = top[:, :, 3:4]
    mixed = base * (1.0 - alpha) + apply_blend_mode(base, top[:, :, :3], mode) * alpha
    return Image.fromarray(np.clip(np.round(mixed * 255.0), 0, 255).astype(np.uint8)).convert(
        "RGBA"
    )


#: ffmpeg decoder threads for the readers of a preview or evidence composite (frame grabs,
#: sheet tiles, review windows, scopes, the whole-timeline preview); the export passes none and
#: keeps ffmpeg's default. See :mod:`framepilot_engine.render.video_reader` for why, and for
#: the measurements behind the value.
PREVIEW_DECODER_THREADS = 4

#: Extra source pixels kept beyond the exact need, so a cropped/fitted frame never upsamples.
DECODE_CAP_HEADROOM = 1.25


def decode_cap_for_clip(clip: Clip, target: tuple[int, int]) -> int | None:
    """The largest source edge this clip's export needs (plan/system-mission P7.5).

    A 4K source fitted into a 1080p frame only ever contributes 1080p of detail, so ffmpeg
    can decode it at that size instead of handing Python full frames to shrink. A crop
    needs more: a 30%-wide crop filling the frame needs ~3.3x the frame's pixels from the
    source. Animated clips (scale/position keyframes) are left uncapped — the zoom they
    reach is not known here, and a soft zoom is worse than a slower export.
    """
    if clip.keyframes:
        return None
    longest = max(target)
    crop = clip.crop
    fraction = 1.0
    if crop is not None:
        fraction = max(1e-3, min(float(crop.width), float(crop.height)))
    return math.ceil(longest / fraction * DECODE_CAP_HEADROOM)


def fitted_decode_size(
    source: tuple[float, float], target: tuple[int, int]
) -> tuple[int, int] | None:
    """The exact size a fit-to-frame clip is displayed at, for ffmpeg to decode straight to.

    A landscape 4K source in a 1080x1920 portrait frame is displayed at 1080x608. Decoding
    it at 2400 and letting MoviePy resize every frame to 1080x608 in PIL is the single most
    expensive thing an export does: profiling a 30s 4K->1080x1920 render put **33.3s of
    48.2s — 69% of the whole export — inside one line**, `ImagingCore.resize`, called once
    per frame. ffmpeg's scaler does the same work in the decode thread with SIMD.

    Returns ``None`` when the source is already at or below the displayed size, so an
    upscale is never requested (that would cost time AND invent detail).
    """
    source_w, source_h = source
    target_w, target_h = target
    if source_w <= 0 or source_h <= 0:
        return None
    scale = min(target_w / source_w, target_h / source_h)
    if scale >= 1.0:
        return None
    # Even dimensions: odd sizes break yuv420p chroma subsampling in several encoders.
    return (
        max(2, round(source_w * scale / 2) * 2),
        max(2, round(source_h * scale / 2) * 2),
    )


def _even(value: float) -> int:
    """Nearest even integer (Python ``round`` on the half), at least 2: yuv420p needs even sizes."""
    return max(2, round(value / 2) * 2)


def decode_resolution(
    stored: tuple[int, int],
    rotation: int,
    max_decode_dimension: int | None,
    fit_target: tuple[int, int] | None = None,
    pixel_aspect_ratio: float = 1.0,
) -> tuple[int, int] | None:
    """The size ffmpeg should decode a source at for the export, or ``None`` for its own.

    :param stored: The source's upright frame size as MoviePy decodes it natively
        (:func:`~framepilot_engine.render.video_reader.stored_size`).
    :param rotation: Its rotation in degrees (``abs`` of the probe's); a quarter turn puts the
        sample aspect ratio's stretch on the upright height.
    See :func:`_open_source_reader` for the rest.
    """
    width, height = stored
    par = pixel_aspect_ratio if pixel_aspect_ratio and pixel_aspect_ratio > 0 else 1.0
    # The sample aspect ratio stretches STORAGE width. ffmpeg autorotates a quarter-turned
    # source and MoviePy swaps `size` first, so there the stretched axis is the upright height
    # (PX2.11: stretching the upright width squashed rotated anamorphic footage).
    display = (width, height * par) if rotation in (90, 270) else (width * par, height)
    anamorphic = par != 1.0
    if fit_target is not None:
        exact = fitted_decode_size(display, fit_target)
        if exact is None and anamorphic:
            exact = (_even(display[0]), _even(display[1]))
        return exact
    longest = max(display)
    if max_decode_dimension is None or longest <= max_decode_dimension:
        if not anamorphic:
            return None
        return (_even(display[0]), _even(display[1]))
    scale = max_decode_dimension / longest
    return (_even(display[0] * scale), _even(display[1] * scale))


def _open_source_reader(
    open_video: Any,
    path: str,
    max_decode_dimension: int | None,
    fit_target: tuple[int, int] | None = None,
    pixel_aspect_ratio: float = 1.0,
    decoder_threads: int | None = None,
) -> Any:
    """Open a source, decoding no larger than the export actually needs.

    ``fit_target`` is the frame a *statically fitted* clip lands in — no keyframes, no
    crop, no transform, no geometry transition — where the displayed size is known now and
    ffmpeg can be asked for exactly it, leaving MoviePy's per-frame resize a no-op. Any
    clip that moves, scales or is cropped falls back to ``max_decode_dimension``, which
    keeps headroom because the zoom it reaches is not knowable here.

    ``pixel_aspect_ratio`` (PX2.9, ``Asset.media.pixelAspectRatio``): MoviePy reads storage
    pixels and ignores the sample aspect ratio, so an anamorphic source is decoded straight
    to its display-corrected size (storage width times PAR, even-rounded) and every later stage
    sees square pixels. ffmpeg autorotates and MoviePy swaps the size, so for a quarter-turned
    source the stretch lands on the upright height (PX2.11).

    The size is worked out from the source's probe, so the source is opened once, at that size,
    and no frame is decoded until one is asked for (:mod:`~framepilot_engine.render.video_reader`;
    AL38: it used to be opened twice, each open decoding a first frame with every core).

    A variable-frame-rate source (BR2.5) then reads frames by pts
    (:func:`~framepilot_engine.render.pts_reader.use_pts_reader`); a constant-rate source keeps
    MoviePy's reader, so its export is unchanged.

    :param open_video: :class:`~framepilot_engine.render.video_reader.ProbedVideoFileClip`, or a
        partial of it (a picture-only composite opens no sound).
    :param decoder_threads: The reader's ffmpeg decoder threads (``None``: ffmpeg's default).
    """
    from moviepy.video.io.ffmpeg_reader import FFMPEG_VideoReader

    from framepilot_engine.render.video_reader import probe_video, stored_size

    infos = probe_video(path)
    resolution = decode_resolution(
        stored_size(infos),
        abs(int(infos.get("video_rotation", 0) or 0)),
        max_decode_dimension,
        fit_target,
        pixel_aspect_ratio,
    )
    clip = open_video(
        path, infos=infos, target_resolution=resolution, decoder_threads=decoder_threads
    )
    if not isinstance(getattr(clip, "reader", None), FFMPEG_VideoReader):
        return clip
    try:
        clip = use_pts_reader(clip, path, decoder_threads=decoder_threads)
    except (VideoTimingError, OSError) as exc:
        _log.warning("could not check %s for a variable frame rate: %s", Path(path).name, exc)
    return clip


def _resolve_clip_asset(clip: Clip, asset_index: AssetIndex) -> str:
    entry = asset_index.by_id(clip.asset_id)
    if entry is None:
        raise CompileError(f"Clip {clip.id!r} references unknown asset {clip.asset_id!r}.")
    if not entry.ok or entry.resolved_path is None:
        raise CompileError(
            f"Clip {clip.id!r} asset {clip.asset_id!r} is unusable: "
            f"{entry.error or 'not available'}."
        )
    return entry.resolved_path
