/**
 * @framepilot/editor-core/operations — typed, reversible timeline operations.
 *
 * Defines the discriminated-union `Operation` type (PRD §8.3 / PLAN §1.2). Each
 * operation is a pure transform: `applyOperation(timeline, op)` returns a new
 * immutable timeline, and `invertOperation(timelineBefore, op)` returns the
 * operation(s) that undo it.
 *
 * ## Reversibility design (see docs/adr/0001-reversible-operations.md)
 *
 * Most edits cannot be undone with a *forward* operation of the same vocabulary
 * (e.g. there is no `remove_clip` to invert `add_clip`, and `delete_range` is
 * lossy). Rather than bloat the op union with an inverse for every verb, every
 * operation is confined to the clips of a **single track**, so its inverse is a
 * lossless snapshot-restore of that track's clip list: the internal
 * {@link RestoreClipsOp}. Two ops keep a readable, same-shape inverse because it
 * is exact and small: `trim_clip` and `move_clip`. Everything else inverts to
 * `restore_clips`. The diff/undo UI uses before/after timelines, not the inverse
 * verbs, so coarse-but-correct inverses are the right trade-off.
 */
import type { Seconds } from '@framepilot/shared-types';
import type {
  BlendMode,
  CaptionCue,
  CaptionStyle,
  Clip,
  CropRect,
  Effect,
  EffectLayer,
  Keyframe,
  MaskTarget,
  SpeedPoint,
  Timeline,
  Track,
  AudioRole,
} from '@framepilot/timeline-schema';
import type {
  AudioAutomationPoint,
  AudioAutomationProperty,
  AudioDynamicsSettings,
  AudioEqBand,
} from './edit-value-contracts.js';
import {
  layerTransitionEligibility,
  transitionEligibility,
  type CutawayEdgeSide,
} from './edit-boundaries.js';
import { frameToSeconds, secondsToFrame } from './frame-grid.js';
import { evaluateKeyframes } from './keyframes.js';
import {
  CAPTION_ASSET_ID,
  SHAPE_ASSET_ID,
  TEXT_OVERLAY_ASSET_ID,
  hasTimeBasedSource,
  syntheticClipKind,
} from './synthetic-assets.js';
import {
  DEFAULT_TRANSITION_ALIGNMENT,
  TRANSITION_EFFECT_TYPE,
  TRANSITION_OUT_EFFECT_TYPE,
  transitionEffectId,
  transitionOutEffectId,
  transitionWindow,
  type TransitionAlignment,
} from './transitions.js';
import {
  BlendModeSchema,
  CaptionCueSchema,
  CaptionStyleSchema,
  CropRectSchema,
  EDGE_STYLE_EFFECT_TYPE,
  EffectLayerSchema,
  SHAPE_EFFECT_TYPE,
  shapeParamsProblem,
  SpeedPointSchema,
  clampEdgeStyleParams,
  edgeStyleParamsIssue,
  effectLayersOf,
  type EdgeStyleKind,
} from '@framepilot/timeline-schema';
import { applyMaskOperation, invertMaskOperation, type MaskOperation } from './mask-operations.js';
import {
  INVERSION_STEPS,
  clipTimelineDuration,
  hasSpeedRamp,
  integrateRate,
  normalizeRamp,
  rateAt,
  sourceTimeAt,
} from './speed-curve.js';

// ---------------------------------------------------------------------------
// Operation union (PLAN §1.2)
// ---------------------------------------------------------------------------

export interface TrimClipOp {
  readonly type: 'trim_clip';
  readonly clipId: string;
  readonly start: Seconds;
  readonly end: Seconds;
}

/**
 * Replace only the source-media range consumed by a clip, preserving its timeline
 * position, duration, effects, and keyframes. This is the minimal reversible
 * primitive required by a professional slip edit; callers must not emulate a slip
 * with two trims because that changes the clip's sequence boundaries.
 *
 * The source span must continue to imply the existing timeline duration at the
 * clip's speed. That invariant is enforced here as well as by patch validation so
 * direct engine callers cannot persist a speed/duration mismatch.
 */
export interface SetClipSourceRangeOp {
  readonly type: 'set_clip_source_range';
  readonly clipId: string;
  readonly sourceStart: Seconds;
  readonly sourceEnd: Seconds;
}

/**
 * Replace a clip's media reference and source range while preserving its sequence
 * position, id, effects, keyframes, crop, masks, and speed configuration. This is
 * the non-destructive primitive behind a professional replace edit.
 */
export interface SetClipMediaOp {
  readonly type: 'set_clip_media';
  readonly clipId: string;
  readonly assetId: string;
  readonly sourceStart: Seconds;
  readonly sourceEnd: Seconds;
}

export interface SplitClipOp {
  readonly type: 'split_clip';
  readonly clipId: string;
  readonly at: Seconds;
}

export interface DeleteRangeOp {
  readonly type: 'delete_range';
  readonly trackId: string;
  readonly start: Seconds;
  readonly end: Seconds;
}

export interface MoveClipOp {
  readonly type: 'move_clip';
  readonly clipId: string;
  readonly toTrackId: string;
  readonly toStart: Seconds;
}

/**
 * Re-lay a track's clips in a given order, in ONE patch (ADR 0173).
 *
 * WHY this operation exists, when `move_clip` already moves a clip: it does not
 * compose into a reorder. `move_clip` moves ONE clip to a start time, clips may not
 * overlap, so "put the last clip first" has no expressible route through it except
 * destroy-and-rebuild — delete the sequence, then add it back in the new order. Four of
 * six clean reorder runs in the session-6 baseline did exactly that and lost the
 * editor's footage: every individual operation was legal, so nothing caught it, and any
 * run that then stopped — asked a question, hit a wall, timed out — left the destruction
 * applied and the repair unwritten. One of them described the damage it had just done as
 * the project's own state.
 *
 * The fix is not a guard on deletes (a guard on "a delete that empties a track" catches
 * two of the five content-loss failures and misses the three 5→1 cases). It is a route
 * that does not delete anything: given a track and an ordering, recompute the starts.
 *
 * Semantics, chosen so the result is the one an editor means by "reorder":
 *
 * - `clipIds` must be exactly the track's clip ids, each once. A partial list would
 *   leave "where do the others go?" unanswerable, and answering it by guessing is how
 *   the destroy-and-rebuild route lost footage in the first place.
 * - Clips are butted end to end from the earliest current start, keeping each clip's own
 *   duration and source range. **This closes gaps** — that is the ripple-reorder every
 *   NLE performs, and a reorder that preserved gaps would have to decide which gap
 *   belongs to which clip.
 * - Nothing is added or removed, so the clip count is invariant and the operation cannot
 *   lose content even if the run stops immediately after it.
 *
 * Inverse: `restore_clips` — exact, and cheap, since a reorder rewrites the whole array
 * anyway.
 */
export interface ReorderClipsOp {
  readonly type: 'reorder_clips';
  readonly trackId: string;
  /** The track's clip ids in their new left-to-right order. A permutation, not a subset. */
  readonly clipIds: readonly string[];
}

export interface RippleDeleteOp {
  readonly type: 'ripple_delete';
  readonly trackId: string;
  readonly start: Seconds;
  readonly end: Seconds;
}

export interface AddClipOp {
  readonly type: 'add_clip';
  readonly trackId: string;
  readonly assetId: string;
  readonly start: Seconds;
  readonly end: Seconds;
  readonly sourceStart: Seconds;
  readonly sourceEnd: Seconds;
  /** Optional explicit id; a deterministic id is derived when omitted. */
  readonly clipId?: string;
}

export interface AddTextOverlayOp {
  readonly type: 'add_text_overlay';
  readonly trackId: string;
  readonly text: string;
  readonly start: Seconds;
  readonly end: Seconds;
  readonly clipId?: string;
}

/**
 * Add a shape (schema v25, plan/elements EL4a): a synthetic clip carrying one `shape` effect
 * whose params are a complete `ShapeParams`. Refused before apply when the params cannot be drawn.
 */
export interface AddShapeOp {
  readonly type: 'add_shape';
  readonly trackId: string;
  readonly start: Seconds;
  readonly end: Seconds;
  readonly params: Readonly<Record<string, unknown>>;
  readonly clipId?: string;
}

export interface AddCaptionLayerOp {
  readonly type: 'add_caption_layer';
  readonly trackId: string;
  readonly start: Seconds;
  readonly end: Seconds;
  readonly clipId?: string;
}

export interface AddKeyframesOp {
  readonly type: 'add_keyframes';
  readonly clipId: string;
  readonly keyframes: readonly Keyframe[];
  /**
   * When true, an existing keyframe with the SAME property at the SAME time
   * (±1ms) is replaced by the incoming one instead of stacking a duplicate —
   * the "set the transform" semantics interactive controls need (H4). Absent /
   * false keeps the historical append-only behavior.
   */
  readonly replace?: boolean;
}

/**
 * Remove keyframes from a clip (revamp Phase 5a).
 *
 * ## Why this op has to exist
 *
 * `add_keyframes` has a `replace` flag, but it only swaps a keyframe with the SAME
 * property at the SAME time (±1ms). It cannot delete one, and it cannot move one —
 * a move is a delete at the old time plus an add at the new. So without this op,
 * nothing in the product could remove a keyframe: not the inspector's diamond, not
 * a Delete press on a timeline keyframe, not "clear all keyframes".
 *
 * ## Selection semantics
 *
 * Keyframes are matched by **property + time (±1ms)**, not by `id`. Ids are
 * generated by whatever built the keyframe (`kf_<clip>_<prop>_<ms>`, `preview_base_*`,
 * the punch-in generator, a Python-side write) and are not a stable handle a UI can
 * rely on. Property-and-time is what a user is actually pointing at when they click a
 * diamond, and it is stable across every producer.
 *
 * Omitting `time` removes **every** keyframe for that property — "clear this
 * property's animation", which would otherwise need the caller to enumerate times it
 * may not know.
 *
 * ## Reversibility
 *
 * A removal is lossy, so like almost every op here it inverts to a `restore_clips`
 * snapshot of the clip's track (see the module note). That is exact and free: the
 * op does not need to carry the removed keyframes, because `invertOperation` reads
 * the pre-state.
 */
export interface RemoveKeyframesOp {
  readonly type: 'remove_keyframes';
  readonly clipId: string;
  /**
   * Which keyframes to remove. Each target names a property and, optionally, a
   * time; a target with no `time` clears that property entirely.
   */
  readonly targets: readonly {
    readonly property: string;
    readonly time?: Seconds;
  }[];
}

export interface ApplyColorGradeOp {
  readonly type: 'apply_color_grade';
  readonly clipId: string;
  readonly effect: Effect;
}

/**
 * Merge `params` into an existing effect's `params` in place (shallow), leaving its
 * id/type/keyframes untouched. Used to edit a text overlay's content and styling
 * (color, font, size, alignment, in/out animation, box width) — and, generically,
 * any effect's params — as one reversible edit, without a delete+re-add. A key set
 * to `undefined` clears it. The inverse restores the effect's prior params via the
 * standard track snapshot.
 */
export interface SetEffectParamsOp {
  readonly type: 'set_effect_params';
  readonly clipId: string;
  readonly effectId: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface AdjustAudioOp {
  readonly type: 'adjust_audio';
  readonly clipId: string;
  readonly gainDb: number;
  /** Optional fade-in / fade-out lengths (seconds) applied as a render envelope. */
  readonly fadeInSeconds?: Seconds;
  readonly fadeOutSeconds?: Seconds;
  /**
   * The shape of those fades: `linear` (the default and the historical
   * behaviour), `equal-power`, or `smooth`.
   *
   * Worth having because two clips crossfading on LINEAR gain sum to a dip in
   * the middle — power goes as the square of amplitude, so half plus half is
   * only 0.707 of the power. A sine/cosine pair holds it constant, which is why
   * every mixer offers one and why a music crossfade sounds like a hole without
   * it.
   */
  readonly fadeCurve?: string;
  /** When true, the clip is silenced (gain forced to 0 at render). */
  readonly muted?: boolean;
  /** When true, the clip is peak-normalized before its gain is applied. */
  readonly normalize?: boolean;
  /**
   * Duck this clip under other tracks' clips (e.g. music under voice and every effects lane).
   * The duck applies while ANY listed track has a clip playing; where two overlap the clip
   * dips once, never twice. Duplicates collapse on apply; an empty list is refused (omit the
   * field to remove the duck). Schema v26 — a list replaced the single `duckUnderTrackId`.
   */
  readonly duckUnderTrackIds?: readonly string[];
  readonly duckAmountDb?: number;
  /**
   * Corrective EQ for this clip. Absent leaves the clip's spectrum untouched;
   * present REPLACES the whole curve, because a partial merge of two band lists
   * has no honest answer — "the 200 Hz band" is not an identity a second edit can
   * address without inventing one.
   */
  readonly eq?: { readonly bands: readonly AudioEqBand[] };
  /** Compression for this clip. Absent leaves its dynamics untouched. */
  readonly dynamics?: AudioDynamicsSettings;
  /**
   * A gain automation lane, written as keyframes on the clip's canonical
   * `audio_gain` effect.
   *
   * Where it sits in the chain matters and is stated once here: the renderer runs
   * mute → normalize → EQ → compressor → **fader**, and gain is a fader move. So
   * the compressor sees the clip at its recorded level, and an automation lane
   * supersedes {@link gainDb} for as long as it runs rather than multiplying with
   * it — one parameter cannot have two authored answers at the same instant.
   *
   * An empty `points` array clears the lane and returns the clip to static gain.
   */
  readonly automation?: {
    readonly property: AudioAutomationProperty;
    readonly points: readonly AudioAutomationPoint[];
  };
}

export interface AddTransitionOp {
  readonly type: 'add_transition';
  readonly trackId: string;
  readonly fromClipId: string;
  readonly toClipId: string;
  /**
   * A transition catalog id (`@framepilot/timeline-schema/transition-catalog`).
   *
   * Typed as `string` rather than a union of the catalog's 78 ids on purpose: the
   * catalog is data, and a union here would mean every added transition was also
   * a type change in editor-core, the AI tool layer and the MCP server. The value
   * is checked against the catalog at apply time instead, so an unknown kind is a
   * refused operation with a readable message rather than a silent no-op render.
   */
  readonly kind: string;
  readonly durationSeconds: Seconds;
  /**
   * Where the ramp sits relative to the cut. Absent ⇒ `start`, which is what this
   * engine did before alignment existed. See `transitions.ts`.
   */
  readonly alignment?: TransitionAlignment;
}

/**
 * A transition at one END of a shot laid over other picture — a b-roll insert over the
 * A-roll — carrying the change from the picture beneath to the insert (`in`) or back
 * (`out`).
 *
 * A cutaway's entrance and exit are not cuts on any one track, so {@link AddTransitionOp}
 * (which treats a cut between two clips on one track) can never reach them. The renderer
 * has always drawn a ramp on such a clip over the layers beneath it; this is the operation
 * that asks for one. Stored as the same effects a cut's transition uses — `transition`
 * without `fromClipId`, `transition_out` end-aligned without `toClipId` — so preview,
 * export and the frame plan need no new code path. See `layerTransitionEligibility`.
 */
export interface AddLayerTransitionOp {
  readonly type: 'add_layer_transition';
  readonly clipId: string;
  readonly edge: CutawayEdgeSide;
  /** A transition catalog id; an exit accepts only opacity and wipe kinds. */
  readonly kind: string;
  readonly durationSeconds: Seconds;
}

/**
 * The frame-fraction shape vocabulary tools and the Inspector offer when they create a mask.
 * Schema v22 stores masks as `Clip.masks` in source pixels; `maskLayerFromFrameShape`
 * converts this vocabulary into one.
 */
export type MaskShape = 'rectangle' | 'ellipse' | 'polygon';

/** Axis-aligned box, as fractions (0..1) of the clip frame (tracker regions, tool shapes). */
export interface MaskBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What a tracker follows: a face, a generic bounding box, or any picked object. */
export type TrackTarget = 'face' | 'bounding_box' | 'object';

export interface TrackObjectOp {
  readonly type: 'track_object';
  readonly clipId: string;
  readonly target: TrackTarget;
  /** The region the user picked to track, as frame fractions (0..1). */
  readonly region?: MaskBounds;
  /** Tracking engine that produced/will produce the track (e.g. 'manual'). */
  readonly engine?: string;
  /** Per-frame bbox keyframes (x/y/width/height over clip time) for the track. */
  readonly keyframes?: readonly Keyframe[];
}

/**
 * Set or clear a caption clip's rich, persisted style (schema v5). `captionStyle:
 * null` clears any existing style back to unstyled; a value replaces it wholesale
 * (not merged) — mirrors `set_track_flags`'s "whole value, single axis" shape, so
 * the inverse is the same-shape op carrying the clip's prior style. Meaningful on
 * caption clips (`syntheticClipKind(assetId) === 'caption'`) but not restricted to them at the
 * op level, since the field lives on `Clip` generically (see schema v5 doc note).
 */
export interface SetCaptionStyleOp {
  readonly type: 'set_caption_style';
  readonly clipId: string;
  readonly captionStyle: CaptionStyle | null;
}

/**
 * Set or clear a caption clip's own text + word timings (schema v11, ADR 0071).
 *
 * This is what makes caption text editable at all. Through v10 a caption clip
 * carried only a range, and its words were re-derived from `Project.transcript`
 * by every consumer — so there was nowhere to record "this cue says something
 * different from what the transcript thinks". `captionCue: null` clears the cue
 * back to that transcript-derived fallback; a value replaces it wholesale (not
 * merged), mirroring `set_caption_style`/`set_clip_crop`'s "whole value, single
 * axis" shape, so the inverse is the same-shape op carrying the prior cue.
 *
 * Meaningful on caption clips (`syntheticClipKind(assetId) === 'caption'`) but, like
 * `captionStyle`, not restricted to them at the op level since the field lives on
 * `Clip` generically.
 */
export interface SetCaptionCueOp {
  readonly type: 'set_caption_cue';
  readonly clipId: string;
  readonly captionCue: CaptionCue | null;
}

/**
 * Set (or reset) a clip's constant playback rate (schema v6, speed/time-remap).
 * `speed: null` resets to 1x (the default). Must be a positive, finite number.
 * The clip's asset range (`sourceStart`/`sourceEnd`) is unchanged — only the
 * timeline `end` is recomputed to keep `end - start === (sourceEnd -
 * sourceStart) / speed` (see `docs/adr/0046-clip-speed-schema-v6.md`). Same-
 * shape inverse: `set_clip_speed` carrying the clip's prior speed (or `null`),
 * which deterministically restores the prior `end` from the (untouched) source
 * range — mirrors `set_track_flags`/`set_caption_style`.
 */
export interface SetClipSpeedOp {
  readonly type: 'set_clip_speed';
  readonly clipId: string;
  /**
   * `null` resets to 1x. Schema v15 (ADR 0090) widened the legal range: `0` is a
   * freeze frame and a negative value plays the source range backwards.
   */
  readonly speed: number | null;
}

/**
 * Replace a clip's **speed curve** (schema v15, ADR 0090).
 *
 * Separate from `set_clip_speed` rather than an extra field on it, because the two
 * answer different questions and a UI reaches for exactly one at a time: "how fast
 * is this clip" versus "how does its speed change over its length". Applying either
 * clears the other, so a clip is never storing two contradictory rates.
 *
 * `ramp: null` or `[]` clears the curve back to constant speed.
 */
export interface SetClipSpeedRampOp {
  readonly type: 'set_clip_speed_ramp';
  readonly clipId: string;
  readonly ramp: readonly SpeedPoint[] | null;
  /**
   * Keep the clip's TIMELINE length and fit the ramp into it, by changing how much source
   * the clip consumes — instead of keeping the source range and letting the length change.
   *
   * WHY: a ramp is almost always placed inside a cut that is already locked — a montage
   * timed to music, a sequence the editor said must not change length. Recomputing the
   * length from the curve then runs the clip into its neighbour, and the validator refuses
   * the overlap. Run `cc907070` asked for "fast in, slow on the impact, back up after" on a
   * 60-second beat cut and was refused five times for exactly that, never landing the ramp.
   *
   * With this set: the source IN point and `end` stay put; `sourceEnd` becomes the point the
   * curve reaches after the clip's current length (shorter when the ramp is mostly slow,
   * longer when it is mostly fast). The solve follows every written point, even ones past
   * the current source span; only past the last point is the rate held, as `rateAt` does.
   * The inverse is a track snapshot, since the prior source range is not re-derivable from
   * the prior ramp. Default off, so every existing caller is unchanged.
   */
  readonly keepDuration?: boolean;
}

/**
 * Set or clear a clip's crop rect (schema v7). `crop: null` clears any existing
 * crop back to uncropped (the full source frame); a value replaces it wholesale
 * (not merged) — mirrors `set_caption_style`/`set_clip_speed`'s "whole value,
 * single axis" shape, so the inverse is the same-shape op carrying the clip's
 * prior crop. See `docs/adr/0047-clip-crop-schema-v7.md`.
 */
export interface SetClipCropOp {
  readonly type: 'set_clip_crop';
  readonly clipId: string;
  readonly crop: CropRect | null;
}

/**
 * Set or clear a clip's compositing blend mode (schema v8). `blendMode: null`
 * resets it to `'normal'` (today's default compositing — no visual change); a
 * value replaces it wholesale — mirrors `set_clip_crop`/`set_clip_speed`'s
 * "whole value, single axis" shape, so the inverse is the same-shape op
 * carrying the clip's prior blend mode. Meaningful only on clips composited
 * over something beneath them (e.g. an `overlay`-track clip), but not
 * restricted at the op level since the field lives on `Clip` generically —
 * see `docs/adr/0048-clip-blend-mode-schema-v8.md`.
 */
export interface SetClipBlendModeOp {
  readonly type: 'set_clip_blend_mode';
  readonly clipId: string;
  readonly blendMode: BlendMode | null;
}

/**
 * Set, replace or remove one cut-out edge style on a clip (MK9.2): an outline, outer glow or
 * drop shadow drawn around the clip's alpha-target mask stack. A clip carries at most one style
 * of each kind, stored as the `edge_style` effect `${clipId}__edge_${kind}`, so setting a kind
 * again edits that style in place instead of stacking a second one. `params: null` removes it;
 * missing settings take the kind's defaults. The inverse is the track snapshot, like
 * `set_effect_params`.
 */
export interface SetClipEdgeStyleOp {
  readonly type: 'set_clip_edge_style';
  readonly clipId: string;
  readonly kind: EdgeStyleKind;
  readonly params: Readonly<Record<string, number>> | null;
}

/**
 * Take one picture effect (a grade, a LUT, a blur) off a clip, with every mask that limited it.
 *
 * The masks go in the same operation because neither survives alone: a mask cannot limit an effect
 * the clip no longer has, and an effect whose mask went first spreads to the whole frame, which is
 * how deleting a "darken the sky" mask used to darken the shot. The inverse is the track snapshot.
 */
export interface RemoveClipEffectOp {
  readonly type: 'remove_clip_effect';
  readonly clipId: string;
  readonly effectId: string;
}

/**
 * Set a track's editing/render flags (schema v4). Only the provided fields
 * change; omitted fields are left as-is. Operates on track metadata, not clips,
 * so its inverse is a same-shape `set_track_flags` carrying the prior values.
 */
export interface SetTrackFlagsOp {
  readonly type: 'set_track_flags';
  readonly trackId: string;
  readonly locked?: boolean;
  readonly hidden?: boolean;
  readonly muted?: boolean;
  /**
   * Mix role for an audio track (schema v17), or `null` to clear it.
   *
   * WHY it lives on this op rather than a new one: `Track.role` shipped as a readable
   * field with no way to write it after creation. `AddLayerOp.role` set it at creation
   * and nothing else could, so `duck_roles` — "duck the music under the dialogue" —
   * asked for a label that no tool, no UI and no code path in this product ever applied.
   * Nothing writes `role: 'dialogue'` anywhere; a search of the repo finds the enum that
   * declares it and no writer. Its refusal, "No track is labelled dialogue. Label the
   * track you mean", named a move that did not exist, and run `137d8fd0` was refused that
   * way twice.
   *
   * `set_track_flags` already means "change this track's properties" — it even renders as
   * "Updated track" — so the label goes here rather than into a new operation.
   *
   * `null` clears, matching `SetTrackCaptionStyleOp`: JSON has no `undefined`, so an
   * omitted field means "leave alone" and an explicit `null` means "remove".
   */
  readonly role?: AudioRole | null;
}

/**
 * Set or clear a caption track's style default — "the project's caption look"
 * (schema v11, ADR 0071).
 *
 * WHY a track-level op: in v10 style lived only on the clip, so restyling a
 * finished caption set meant one `set_caption_style` per cue — a 400-operation
 * patch to change a colour, with no way to express the set's shared look. This
 * makes a template switch one operation regardless of cue count. Per-clip
 * `captionStyle` still wins at resolution time, so hand-tuned cues survive a
 * track-wide restyle.
 *
 * `captionStyle: null` clears the default; a value replaces it wholesale. Operates
 * on track metadata, not clips, so its inverse is a same-shape op carrying the
 * prior default — mirroring `set_track_flags`.
 */
export interface SetTrackCaptionStyleOp {
  readonly type: 'set_track_caption_style';
  readonly trackId: string;
  readonly captionStyle: CaptionStyle | null;
}

/**
 * Insert a new layer (Phase 2 — type-agnostic layers). A layer is a `Track`; the
 * `layerType` is the **advisory role** (default icon/label + auto-layering kind),
 * not a content constraint. `atIndex` is the z-order slot — **index 0 is the
 * visual front** — clamped into range. `clips` seeds the layer (default empty).
 * Inverse: `remove_layer`. See `plan/PHASE2-type-agnostic-layers.md`.
 */
export interface AddLayerOp {
  readonly type: 'add_layer';
  readonly layerId: string;
  readonly layerType: Track['type'];
  readonly atIndex: number;
  readonly clips?: readonly Clip[];
  /**
   * Mix role for an audio layer (schema v17), set at creation.
   *
   * `Track.role` is never inferred from a track name — guessing "Audio 2" is
   * music silently mixes the wrong thing. But a caller that *knows* (placing a
   * fetched music bed, say) has to be able to say so, and there was previously
   * no way to write the field at all: `duck_roles` read a label nothing could
   * apply. Optional, so every existing caller is unchanged.
   */
  readonly role?: AudioRole;
}

/**
 * Remove a layer by id (Phase 2). Lossless: its inverse is an `add_layer` that
 * restores the layer's type, z-order index, and clips, so removing a non-empty
 * layer is fully reversible.
 */
export interface RemoveLayerOp {
  readonly type: 'remove_layer';
  readonly layerId: string;
}

/**
 * Reorder a layer to a new z-order slot (Phase 2 — type-agnostic layers). `toIndex`
 * is the destination array index after removal — **index 0 is the visual front**,
 * clamped into range. Reordering never touches clips. Inverse: a `move_layer` back
 * to the layer's prior index. See `plan/PHASE2-type-agnostic-layers.md`.
 */
export interface MoveLayerOp {
  readonly type: 'move_layer';
  readonly layerId: string;
  readonly toIndex: number;
}

/**
 * Internal inverse primitive: replace a single track's entire clip list with a
 * prior snapshot. Produced only by {@link invertOperation}; it is the lossless
 * undo for every operation that is not `trim_clip`/`move_clip`.
 */
export interface RestoreClipsOp {
  readonly type: 'restore_clips';
  readonly trackId: string;
  readonly clips: readonly Clip[];
}

// ---------------------------------------------------------------------------
// Effect-layer operations (schema v13, ADR 0088)
// ---------------------------------------------------------------------------
//
// Six primitives cover every effect action the product promises. Notably absent:
//
//   · "duplicate" is an `add_effect_layer` with a fresh id — a distinct op would
//     need its own inverse for no new behaviour.
//   · "stack" is just two layers whose ranges overlap; ordering is derived by
//     `activeEffectLayersAt`, never stored.
//   · "reorder" is the existing `move_layer` on the effect TRACK, which already
//     has a lossless inverse.
//
// Keeping the surface minimal is what makes AI and manual editing provably
// identical: both drive these same six ops, so there is no second code path that
// could behave differently.

/** Add one effect layer to an `effect` track. Inverse: `remove_effect_layer`. */
export interface AddEffectLayerOp {
  readonly type: 'add_effect_layer';
  readonly trackId: string;
  readonly layer: EffectLayer;
}

/**
 * Remove an effect layer by id. Lossless: its inverse is an `add_effect_layer`
 * carrying the whole layer back to its original track.
 */
export interface RemoveEffectLayerOp {
  readonly type: 'remove_effect_layer';
  readonly layerId: string;
}

/**
 * Reposition a layer in time, optionally onto a different effect track (which is
 * how a user drags a layer between stacked lanes). Duration is preserved — this
 * is a move, not a trim. Inverse: a `move_effect_layer` back.
 */
export interface MoveEffectLayerOp {
  readonly type: 'move_effect_layer';
  readonly layerId: string;
  readonly toStart: number;
  /** Absent ⇒ stay on the current track. */
  readonly toTrackId?: string;
}

/**
 * Change a layer's in/out points — trim, extend or shorten from either edge.
 * Inverse: a `trim_effect_layer` back to the prior range.
 */
export interface TrimEffectLayerOp {
  readonly type: 'trim_effect_layer';
  readonly layerId: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Retune a layer. `params` is a PARTIAL patch merged over the layer's current
 * values, so a single slider drag sends only the value it changed; `intensity` is
 * separate because it is not a kind param but the master mix every kind honours.
 * Inverse: the same op carrying the prior values.
 */
export interface SetEffectLayerParamsOp {
  readonly type: 'set_effect_layer_params';
  readonly layerId: string;
  readonly params?: Readonly<Record<string, number>>;
  /** `null` clears the override back to "full strength". */
  readonly intensity?: number | null;
}

/**
 * Bypass or re-enable a layer without removing it. Inverse: the same op with the
 * prior state.
 */
export interface SetEffectLayerEnabledOp {
  readonly type: 'set_effect_layer_enabled';
  readonly layerId: string;
  /** `true` bypasses the layer; `false` re-enables it. */
  readonly disabled: boolean;
}

/**
 * Internal inverse primitive: replace one effect layer with a prior snapshot.
 * Produced only by {@link invertOperation}, mirroring how {@link RestoreClipsOp}
 * serves the clip ops.
 *
 * WHY `set_effect_layer_params` cannot invert to itself: the forward op merges
 * PARTIALLY, so any key it introduces has no prior value to restore — a
 * same-shape inverse carrying the old bag would merge it back over the new one
 * and leave the new key in place. Replacing the layer wholesale is the only
 * lossless undo, and a dedicated primitive keeps that fact explicit instead of
 * hiding a "replace, don't merge" flag on the forward op.
 */
export interface RestoreEffectLayerOp {
  readonly type: 'restore_effect_layer';
  readonly trackId: string;
  readonly layer: EffectLayer;
}

export type Operation =
  | TrimClipOp
  | SetClipSourceRangeOp
  | SetClipMediaOp
  | SplitClipOp
  | DeleteRangeOp
  | MoveClipOp
  | ReorderClipsOp
  | RippleDeleteOp
  | AddClipOp
  | AddTextOverlayOp
  | AddShapeOp
  | AddCaptionLayerOp
  | AddKeyframesOp
  | RemoveKeyframesOp
  | ApplyColorGradeOp
  | SetEffectParamsOp
  | AdjustAudioOp
  | AddTransitionOp
  | AddLayerTransitionOp
  | MaskOperation
  | TrackObjectOp
  | SetTrackFlagsOp
  | SetTrackCaptionStyleOp
  | SetCaptionStyleOp
  | SetCaptionCueOp
  | SetClipSpeedOp
  | SetClipSpeedRampOp
  | SetClipCropOp
  | SetClipBlendModeOp
  | SetClipEdgeStyleOp
  | RemoveClipEffectOp
  | AddLayerOp
  | RemoveLayerOp
  | MoveLayerOp
  | AddEffectLayerOp
  | RemoveEffectLayerOp
  | MoveEffectLayerOp
  | TrimEffectLayerOp
  | SetEffectLayerParamsOp
  | SetEffectLayerEnabledOp
  | RestoreEffectLayerOp
  | RestoreClipsOp;

export type OperationType = Operation['type'];

/**
 * Effect types the color-grade operation is allowed to attach: the clip's picture effects
 * (`blur` is the clip blur of `clip-blur.ts`, which a mask can limit like a grade).
 */
export const SUPPORTED_COLOR_GRADE_EFFECTS = ['color_grade', 'lut', 'transform', 'blur'] as const;

/** Runtime type guard for a given operation kind. */
export const isOperationOfType = <T extends OperationType>(
  op: Operation,
  type: T,
): op is Extract<Operation, { type: T }> => op.type === type;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const EPSILON = 1e-9;

/** Deep clone that never aliases the input (Node 18+ structuredClone). */
const clone = <T>(value: T): T => structuredClone(value);

interface ClipLocation {
  readonly track: Track;
  readonly trackIndex: number;
  readonly clip: Clip;
  readonly clipIndex: number;
}

/** At most this many real ids are listed back; beyond it the count carries the rest. */
const NAMED_TRACK_IDS = 8;

/**
 * The ids that DO exist, appended to a not-found message.
 *
 * A missing track is almost always a typo on an id the author has already read — run
 * `25e06a6f` asked twice for `captains_main` on a project whose one caption track is
 * `captions_main`, and lost the turn to it. The list of real ids is in hand at the moment
 * the error is thrown, and telling the reader to go and look it up instead is a round trip
 * for a fact that is already here.
 */
const knownTrackIds = (timeline: Timeline): string => {
  const ids = timeline.tracks.map((track) => track.id);
  if (ids.length === 0) return ' This timeline has no tracks.';
  const named = ids.slice(0, NAMED_TRACK_IDS);
  const rest = ids.length - named.length;
  return ` The tracks in this timeline are: ${named.join(', ')}${
    rest > 0 ? `, and ${String(rest)} more` : ''
  }.`;
};

const findTrack = (timeline: Timeline, trackId: string): { track: Track; index: number } => {
  const index = timeline.tracks.findIndex((t) => t.id === trackId);
  if (index < 0) {
    throw new OperationError(
      'missing_track',
      `Track not found: ${trackId}.${knownTrackIds(timeline)}`,
    );
  }
  return { track: timeline.tracks[index]!, index };
};

const findClip = (timeline: Timeline, clipId: string): ClipLocation => {
  for (let trackIndex = 0; trackIndex < timeline.tracks.length; trackIndex += 1) {
    const track = timeline.tracks[trackIndex]!;
    const clipIndex = track.clips.findIndex((c) => c.id === clipId);
    if (clipIndex >= 0) {
      return { track, trackIndex, clip: track.clips[clipIndex]!, clipIndex };
    }
  }
  throw new OperationError('missing_clip', `Clip not found: ${clipId}`);
};

/** Replace a track's clip list, returning a new immutable timeline. */
const withTrackClips = (
  timeline: Timeline,
  trackIndex: number,
  clips: readonly Clip[],
): Timeline => {
  const tracks = timeline.tracks.slice();
  tracks[trackIndex] = { ...tracks[trackIndex]!, clips: clips.slice() };
  return { ...timeline, tracks };
};

/** Time-order clips on a track by their timeline start. */
const sortByStart = (clips: readonly Clip[]): Clip[] =>
  clips.slice().sort((a, b) => a.start - b.start);

/** Deterministic clip id for ops that create clips without an explicit id. */
const deriveClipId = (prefix: string, ...parts: (string | number)[]): string =>
  `${prefix}__${parts.map((p) => (typeof p === 'number' ? Math.round(p * 1000) : p)).join('_')}`;

/**
 * How far a clip's start may sit from the one its id was derived from and still be the same
 * spot. Ids are derived before starts snap to the frame grid, so this covers a frame.
 */
const SAME_SPOT_SECONDS = 0.05;

/**
 * `id` for a clip being created on `trackId` at `start`, suffixed when another clip holds it.
 *
 * WHY: ids embed the lane and start a clip was CREATED at, and a clip keeps its id when it
 * moves. A new clip in the spot it left derived the same id, and the ops that followed styled
 * whichever of the two came first in the timeline (#143). A clip still in that very spot
 * keeps the plain id, so adding the same thing twice is still refused as a duplicate.
 */
const freeClipId = (timeline: Timeline, trackId: string, start: number, id: string): string => {
  const held = new Map(
    timeline.tracks.flatMap((track) =>
      track.clips
        .filter((clip) => clip.id.startsWith(id))
        .map((clip) => [clip.id, { trackId: track.id, start: clip.start }] as const),
    ),
  );
  const holder = held.get(id);
  if (holder === undefined) return id;
  if (holder.trackId === trackId && Math.abs(holder.start - start) <= SAME_SPOT_SECONDS) return id;
  let suffix = 2;
  while (held.has(`${id}_${suffix}`)) suffix += 1;
  return `${id}_${suffix}`;
};

/**
 * The id `add_text_overlay` will give a text clip it creates on `trackId` at `start`.
 *
 * Exported so a caller that wants to style the overlay it just added can address the
 * clip — and its `text` effect — without re-deriving the rule and drifting from it.
 * `add_text_layer` uses this to follow the overlay with a `set_effect_params` in the same
 * patch, which is how the agent authors size, colour and position.
 */
export const textOverlayClipId = (timeline: Timeline, trackId: string, start: number): string =>
  freeClipId(timeline, trackId, start, deriveClipId('text', trackId, start));

/** The id of the `text` effect on a text overlay clip. */
export const textEffectId = (clipId: string): string => `${clipId}__text`;

/** The id `add_clip` gives a clip of `assetId` it creates on `trackId` at `start` without one. */
export const addClipId = (
  timeline: Timeline,
  trackId: string,
  assetId: string,
  start: number,
): string => freeClipId(timeline, trackId, start, deriveClipId('clip', trackId, assetId, start));

/** The id `add_shape` gives a shape it creates on `trackId` at `start` without an explicit id. */
export const shapeClipId = (timeline: Timeline, trackId: string, start: number): string =>
  freeClipId(timeline, trackId, start, deriveClipId('shape', trackId, start));

/** The id `add_caption_layer` gives a cue it creates on `trackId` at `start` without one. */
const captionClipId = (timeline: Timeline, trackId: string, start: number): string =>
  freeClipId(timeline, trackId, start, deriveClipId('caption', trackId, start));

/** The id of the `shape` effect on a shape clip. */
export const shapeEffectId = (clipId: string): string => `${clipId}__shape`;

/**
 * The id `split_clip` will give the right-hand piece when it splits `clipId` at
 * `at`.
 *
 * Exported because a caller that needs to follow a split with an op targeting
 * the new clip — splitting a caption cue, which must then set each half's own
 * text — would otherwise have to hard-code this formula and silently break when
 * it changes. Deriving it here keeps one definition.
 */
export function splitClipRightId(clipId: string, at: number): string {
  return deriveClipId(clipId, 'split', at);
}

/**
 * Error thrown by {@link applyOperation} when an operation cannot be applied to
 * the given timeline. The patch validator (PRD §8.5) is the gate that prevents
 * these from reaching `applyPatch`; this is the defensive last line.
 */
export class OperationError extends Error {
  constructor(
    readonly code:
      | 'missing_clip'
      | 'missing_track'
      | 'invalid_range'
      | 'invalid_split'
      | 'invalid_order'
      | 'duplicate_clip'
      | 'duplicate_layer'
      | 'missing_effect'
      | 'invalid_effect'
      | 'invalid_style'
      | 'invalid_cue'
      | 'invalid_speed'
      | 'invalid_crop'
      | 'invalid_blend_mode'
      | 'invalid_transition'
      | 'invalid_track'
      | 'invalid_effect_layer'
      | 'duplicate_effect_layer',
    message: string,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

/** Do these two clips occupy the same source and sequence time? */
const sameClipTiming = (a: Clip, b: Clip): boolean =>
  a.id === b.id &&
  a.assetId === b.assetId &&
  a.start === b.start &&
  a.end === b.end &&
  a.sourceStart === b.sourceStart &&
  a.sourceEnd === b.sourceEnd &&
  (a.speed ?? 1) === (b.speed ?? 1);

/**
 * Did this operation change the source↔sequence mapping — i.e. could anything
 * derived from it (captions above all) have gone stale?
 *
 * WHY this question rather than an allowlist of "structural" op types:
 * classifying ops gets it wrong in both directions, and one of those directions
 * is fatal. `delete_range` looks structural, but it is exactly what caption
 * *generation* uses to clear the old cues off the caption track — bumping there
 * would mark every caption stale the instant it was written. Meanwhile a future
 * op that shifts timing would silently never bump until somebody remembered to
 * add it to the list. Comparing the mapping itself cannot drift from the truth.
 *
 * Caption and overlay tracks are excluded for the same reason they are excluded
 * from `buildTimelineMap`: they carry no real source range, so writing to them
 * cannot invalidate anything.
 *
 * The comparison leans on immutability to stay cheap. Operations rebuild only
 * the track they touch, so every other track is reference-identical and can be
 * dismissed with a pointer compare; only a genuinely rebuilt track is walked
 * clip by clip. That keeps this O(clips on one track) rather than O(clips), and
 * allocates nothing — this runs on every apply, including the 10k-apply
 * complexity guard in performance.test.ts.
 */
function mappingChanged(before: Timeline, after: Timeline): boolean {
  const timed = (t: Track): boolean => t.type === 'video' || t.type === 'audio';
  const a = before.tracks.filter(timed);
  const b = after.tracks.filter(timed);
  // Track identity and order matter: reordering changes which clip is topmost at
  // a given instant, which changes what `mapSequenceTime` resolves to.
  if (a.length !== b.length) return true;

  for (let i = 0; i < a.length; i += 1) {
    const trackBefore = a[i] as Track;
    const trackAfter = b[i] as Track;
    if (trackBefore === trackAfter) continue;
    if (trackBefore.id !== trackAfter.id) return true;
    if (trackBefore.clips === trackAfter.clips) continue;
    if (trackBefore.clips.length !== trackAfter.clips.length) return true;
    for (let j = 0; j < trackBefore.clips.length; j += 1) {
      const clipBefore = trackBefore.clips[j] as Clip;
      const clipAfter = trackAfter.clips[j] as Clip;
      if (clipBefore === clipAfter) continue;
      if (!sameClipTiming(clipBefore, clipAfter)) return true;
    }
  }
  return false;
}

/**
 * Optional project facts an operation needs but a {@link Timeline} does not carry.
 *
 * WHY this exists at all: `set_clip_speed` does not carry a time field, so
 * `normalizeOperationTime` correctly leaves it alone — and then `apply` INVENTS one,
 * `end = start + sourceDuration / speed`, which is almost never a whole number of
 * frames. `refine-tighten` r1 turn 2 made 16 retimes at 1.3x and produced exactly 16
 * off-grid edges. The grid rule exists so preview and export agree about where a cut
 * is; a retime is a cut like any other, so the rate has to be resolved against the
 * project's frame grid at the moment the duration is computed.
 *
 * Optional, and absent means "behave exactly as before": every existing caller that
 * holds only a `Timeline` keeps compiling and keeps its current numbers. The product
 * paths that matter — {@link applyProjectPatch} and {@link invertProjectPatch} — hold a
 * `Project` and therefore always pass `fps`, so the invariant holds where edits are
 * actually committed.
 */
export interface ApplyContext {
  /** Project frame rate. Positive and finite, or the context is ignored. */
  readonly fps?: number;
}

function gridFps(context: ApplyContext | undefined): number | null {
  const fps = context?.fps;
  return typeof fps === 'number' && Number.isFinite(fps) && fps > 0 ? fps : null;
}

/**
 * Resolve a retimed clip's `end` onto the project frame grid.
 *
 * Frame arithmetic rather than a `snapSecondsToFrame(end)` alone, because a retime must
 * never collapse the clip: at 60x on a 12-frame source the exact end rounds onto the
 * start's own frame, and a zero-length clip is a worse answer than a one-frame one.
 */
export function snapRetimedEnd(start: Seconds, end: Seconds, fps: number): Seconds {
  const startFrame = secondsToFrame(start, fps);
  const endFrame = Math.max(startFrame + 1, secondsToFrame(end, fps));
  return frameToSeconds(endFrame, fps);
}

/**
 * Apply a single operation to a timeline, returning a new immutable timeline.
 * The input timeline is never mutated.
 *
 * Bumps {@link Timeline.revision} when — and only when — the operation actually
 * changed the source↔sequence mapping, so anything derived from that mapping
 * (captions above all) can detect that it needs remapping. See
 * {@link mappingChanged} and `docs/adr/0076-canonical-timeline-mapping.md`.
 *
 * @param timeline - The current timeline.
 * @param op - The operation to apply.
 * @returns The resulting timeline.
 * @throws {OperationError} when the operation references missing entities or
 *   would produce an invalid timeline.
 */
export function applyOperation(
  timeline: Timeline,
  op: Operation,
  context?: ApplyContext,
): Timeline {
  const next = applyOperationInner(timeline, op, context);
  if (!mappingChanged(timeline, next)) return next;
  return { ...next, revision: (timeline.revision ?? 0) + 1 };
}

/** The operation dispatch itself; {@link applyOperation} adds revision tracking. */
function applyOperationInner(
  timeline: Timeline,
  op: Operation,
  context: ApplyContext | undefined,
): Timeline {
  switch (op.type) {
    case 'trim_clip':
      return applyTrim(timeline, op);
    case 'set_clip_source_range':
      return applySetClipSourceRange(timeline, op);
    case 'set_clip_media':
      return applySetClipMedia(timeline, op);
    case 'split_clip':
      return applySplit(timeline, op);
    case 'delete_range':
      return applyDeleteRange(timeline, op);
    case 'ripple_delete':
      return applyRippleDelete(timeline, op);
    case 'move_clip':
      return applyMove(timeline, op);
    case 'reorder_clips':
      return applyReorderClips(timeline, op, context);
    case 'add_clip':
      return applyAddClip(timeline, op);
    case 'add_text_overlay':
      return applyAddTextOverlay(timeline, op);
    case 'add_shape':
      return applyAddShape(timeline, op);
    case 'add_caption_layer':
      return applyAddCaptionLayer(timeline, op);
    case 'add_keyframes':
      return applyAddKeyframes(timeline, op);
    case 'remove_keyframes':
      return applyRemoveKeyframes(timeline, op);
    case 'apply_color_grade':
      return applyColorGrade(timeline, op);
    case 'set_effect_params':
      return applySetEffectParams(timeline, op);
    case 'set_clip_edge_style':
      return applySetClipEdgeStyle(timeline, op);
    case 'remove_clip_effect':
      return applyRemoveClipEffect(timeline, op);
    case 'adjust_audio':
      return applyAdjustAudio(timeline, op);
    case 'add_transition':
      return applyAddTransition(timeline, op);
    case 'add_layer_transition':
      return applyAddLayerTransition(timeline, op);
    case 'add_mask':
    case 'add_effect_layer_mask':
    case 'remove_mask':
    case 'update_mask':
    case 'set_mask_path':
    case 'add_mask_keyframe':
    case 'remove_mask_keyframe':
    case 'move_mask_keyframe':
    case 'insert_mask_vertex':
    case 'remove_mask_vertex':
    case 'reorder_masks':
    case 'set_mask_target':
    case 'apply_mask_tracking':
    case 'clear_mask_tracking':
    case 'use_track':
    case 'set_mask_space':
    case 'review_mask':
    case 'paste_masks':
    case 'add_text_behind_subject':
    case 'save_mask_preset':
    case 'remove_mask_preset':
    case 'restore_mask_presets':
    case 'restore_masks':
      return applyMaskOperation(timeline, op);
    case 'track_object':
      return applyTrackObject(timeline, op);
    case 'set_track_flags':
      return applySetTrackFlags(timeline, op);
    case 'set_track_caption_style':
      return applySetTrackCaptionStyle(timeline, op);
    case 'set_caption_style':
      return applySetCaptionStyle(timeline, op);
    case 'set_caption_cue':
      return applySetCaptionCue(timeline, op);
    case 'set_clip_speed':
      return applySetClipSpeed(timeline, op, context);
    case 'set_clip_speed_ramp':
      return applySetClipSpeedRamp(timeline, op, context);
    case 'set_clip_crop':
      return applySetClipCrop(timeline, op);
    case 'set_clip_blend_mode':
      return applySetClipBlendMode(timeline, op);
    case 'add_layer':
      return applyAddLayer(timeline, op);
    case 'remove_layer':
      return applyRemoveLayer(timeline, op);
    case 'move_layer':
      return applyMoveLayer(timeline, op);
    case 'add_effect_layer':
      return applyAddEffectLayer(timeline, op);
    case 'remove_effect_layer':
      return applyRemoveEffectLayer(timeline, op);
    case 'move_effect_layer':
      return applyMoveEffectLayer(timeline, op);
    case 'trim_effect_layer':
      return applyTrimEffectLayer(timeline, op);
    case 'set_effect_layer_params':
      return applySetEffectLayerParams(timeline, op);
    case 'set_effect_layer_enabled':
      return applySetEffectLayerEnabled(timeline, op);
    case 'restore_effect_layer':
      return applyRestoreEffectLayer(timeline, op);
    case 'restore_clips':
      return applyRestoreClips(timeline, op);
  }
}

/**
 * Say WHICH numbers are wrong, and in which time domain.
 *
 * `trim_clip produces invalid source range on clip_002` names the clip and nothing else.
 * The author is usually a model whose only other view of the rejection is that sentence,
 * so its available next moves are to reissue the same call or give up — and in the
 * captured runs (`framepilot.runs.jsonl`) it reissued: **34 `trim_clip` failures, 29 of
 * them this message**, three clips, over and over.
 *
 * The cause it could not see is almost always one confusion: TIMELINE time passed where
 * the clip's SOURCE range is what constrains it. A clip sitting at 4s–9s that plays
 * source 0s–5s cannot be trimmed to timeline 0s–5s; that asks for source −4s. Naming both
 * domains and both ranges turns a dead end into an arithmetic the author can redo.
 */
const sourceRangeRejection = (
  label: string,
  clip: Clip,
  attempted: { readonly sourceStart: number; readonly sourceEnd: number },
): string => {
  const r = (value: number): string => `${Number(value.toFixed(3))}s`;
  const cause =
    attempted.sourceStart < -EPSILON
      ? `that needs source ${r(attempted.sourceStart)}, which is before the media starts`
      : `that needs source ${r(attempted.sourceStart)} to ${r(attempted.sourceEnd)}, which occupies no time`;
  return (
    `${label} produces an invalid source range on ${clip.id}: it sits at timeline ` +
    `${r(clip.start)} to ${r(clip.end)} playing source ${r(clip.sourceStart)} to ${r(clip.sourceEnd)}, ` +
    `and ${cause}. Timeline times and source times are different domains; use get_clip to read both.`
  );
};

function applyTrim(timeline: Timeline, op: TrimClipOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.end - op.start <= EPSILON) {
    throw new OperationError(
      'invalid_range',
      `trim_clip would leave clip ${op.clipId} with no duration: ${Number(op.start.toFixed(3))}s → ${Number(op.end.toFixed(3))}s.`,
    );
  }
  const { clip } = loc;
  // Speed-aware since schema v15 (ADR 0090). This used to move source in/out by
  // the same delta as the timeline edges regardless of `speed` — ADR 0046's
  // documented known limitation, which meant an ordinary trim of a 2x clip was
  // rejected by `speed_duration_mismatch`. `truncateClip` owns the mapping for
  // every speed case, so trim, delete_range and ripple_delete cannot disagree.
  // `solveRamp`: only a TRIM re-solves a ramped clip's source window against the curve
  // it will actually carry. `split_clip` and `delete_range` must PARTITION the source
  // exactly — one piece's `sourceEnd` is the next piece's `sourceStart` — and the solve
  // moves that seam by ~1e-6s, which is the wrong trade for them. Their pieces can still
  // drift from their own rebased curves; see the note on `solveEndSource`.
  const next: Clip = truncateClip(clip, op.start, op.end, clip.id, true);
  if (next.sourceStart < -EPSILON || next.sourceEnd - next.sourceStart <= EPSILON) {
    throw new OperationError('invalid_range', sourceRangeRejection('trim_clip', clip, next));
  }
  const clips = loc.track.clips.slice();
  clips[loc.clipIndex] = next;
  return withTrackClips(timeline, loc.trackIndex, clips);
}

function applySetClipSourceRange(timeline: Timeline, op: SetClipSourceRangeOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.sourceStart < -EPSILON || op.sourceEnd - op.sourceStart <= EPSILON) {
    throw new OperationError(
      'invalid_range',
      sourceRangeRejection('set_clip_source_range', loc.clip, op),
    );
  }
  const next: Clip = {
    ...clone(loc.clip),
    sourceStart: op.sourceStart,
    sourceEnd: op.sourceEnd,
  };
  const impliedDuration = clipTimelineDuration(next);
  const timelineDuration = next.end - next.start;
  if (impliedDuration !== null && Math.abs(impliedDuration - timelineDuration) > 1e-6) {
    throw new OperationError(
      'invalid_range',
      `set_clip_source_range would change the duration implied by ${op.clipId}'s speed`,
    );
  }
  const clips = loc.track.clips.slice();
  clips[loc.clipIndex] = next;
  return withTrackClips(timeline, loc.trackIndex, clips);
}

function applySetClipMedia(timeline: Timeline, op: SetClipMediaOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.assetId.length === 0 || op.sourceStart < -EPSILON || op.sourceEnd <= op.sourceStart) {
    throw new OperationError('invalid_range', `set_clip_media is invalid for ${op.clipId}`);
  }
  const next: Clip = {
    ...clone(loc.clip),
    assetId: op.assetId,
    sourceStart: op.sourceStart,
    sourceEnd: op.sourceEnd,
  };
  const impliedDuration = clipTimelineDuration(next);
  if (impliedDuration !== null && Math.abs(impliedDuration - (next.end - next.start)) > 1e-6) {
    throw new OperationError(
      'invalid_range',
      `set_clip_media would change the duration implied by ${op.clipId}'s speed`,
    );
  }
  const clips = loc.track.clips.slice();
  clips[loc.clipIndex] = next;
  return withTrackClips(timeline, loc.trackIndex, clips);
}

/**
 * Why a split point is not usable, in words the caller can act on.
 *
 * The old sentence — "split point 48 is not strictly inside clip X" — is true and
 * unactionable: it names neither the range that would work nor the far more common
 * reason the number is wrong. Run `137d8fd0` asked to split
 * `clip__v_main_asset_raw_skating_48000` at 48, which is that clip's own start. There
 * was already a cut there. Told only that the point was "not strictly inside", the run
 * dropped the split instead of moving it or reaching for the neighbouring clip.
 *
 * A point ON a boundary and a point OUTSIDE the clip are different mistakes with
 * different remedies, so they get different sentences.
 */
function splitPointIssue(clip: Clip, clipId: string, at: number): string | null {
  const span = `${clipId} runs ${clip.start}s–${clip.end}s`;
  if (Math.abs(at - clip.start) <= EPSILON || Math.abs(at - clip.end) <= EPSILON) {
    return (
      `split point ${at} is a boundary of ${clipId}, not a point inside it — there is ` +
      `already a cut there. ${span}; split strictly between those, or name the ` +
      'neighbouring clip if that is the one you meant to divide.'
    );
  }
  if (at < clip.start || at > clip.end) {
    return (
      `split point ${at} is outside ${clipId}. ${span}; get_clips names the clip that ` +
      'covers that time.'
    );
  }
  return null;
}

function applySplit(timeline: Timeline, op: SplitClipOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const { clip } = loc;
  if (op.at <= clip.start + EPSILON || op.at >= clip.end - EPSILON) {
    throw new OperationError(
      'invalid_split',
      splitPointIssue(clip, op.clipId, op.at) ??
        `split point ${op.at} is not strictly inside clip ${op.clipId}`,
    );
  }
  const offset = op.at - clip.start;

  // Keyframes are clip-relative: partition by the split offset, re-base the right side.
  const leftKeyframes = clip.keyframes.filter((k) => k.time <= offset + EPSILON).map(clone);
  const rightKeyframes = clip.keyframes
    .filter((k) => k.time > offset + EPSILON)
    .map((k) => ({ ...clone(k), time: k.time - offset }));

  // Speed-aware since schema v15 (ADR 0090). The old code took the *linear*
  // fraction of the source span, which is right for a constant rate and wrong for
  // a ramp: on a clip that starts slow and ends fast, the halfway point in TIME is
  // nowhere near the halfway point in FOOTAGE, so a split placed on a gesture
  // would cut somewhere else entirely. `truncateClip` also re-bases the right
  // half's ramp, without which both halves would carry the whole original curve.
  const left: Clip = {
    ...truncateClip(clip, clip.start, op.at, clip.id),
    keyframes: leftKeyframes,
  };
  const right: Clip = {
    ...withoutTextReveal(
      truncateClip(clip, op.at, clip.end, deriveClipId(clip.id, 'split', op.at)),
    ),
    keyframes: rightKeyframes,
  };
  const clips = loc.track.clips.slice();
  clips.splice(loc.clipIndex, 1, left, right);
  return withTrackClips(timeline, loc.trackIndex, clips);
}

function applyDeleteRange(timeline: Timeline, op: DeleteRangeOp): Timeline {
  assertPositiveRange(op.start, op.end, 'delete_range');
  const { track, index } = findTrack(timeline, op.trackId);
  const next: Clip[] = [];
  for (const clip of track.clips) {
    next.push(...subtractRange(clip, op.start, op.end));
  }
  return withTrackClips(timeline, index, next);
}

function applyRippleDelete(timeline: Timeline, op: RippleDeleteOp): Timeline {
  assertPositiveRange(op.start, op.end, 'ripple_delete');
  const { track, index } = findTrack(timeline, op.trackId);
  const gap = op.end - op.start;
  const trimmed: Clip[] = [];
  for (const clip of track.clips) {
    trimmed.push(...subtractRange(clip, op.start, op.end));
  }
  // Close the gap: every clip that starts at/after the deletion shifts left.
  const shifted = trimmed.map((clip) => {
    if (clip.start >= op.end - EPSILON) {
      return { ...clip, start: clip.start - gap, end: clip.end - gap };
    }
    return clip;
  });
  return withTrackClips(timeline, index, sortByStart(shifted));
}

/**
 * The later part of a divided clip, without its text's typewriter reveal (schema v28, #152).
 *
 * WHY: the reveal is the text's entrance and the earlier part has played it. Kept, cutting a text
 * overlay in two would type the same words a second time at the cut.
 */
function withoutTextReveal(clip: Clip): Clip {
  if (!clip.effects.some((effect) => effect.type === 'text' && 'reveal' in effect.params)) {
    return clip;
  }
  return {
    ...clip,
    effects: clip.effects.map((effect) => {
      if (effect.type !== 'text') return effect;
      const { reveal: _played, ...params } = effect.params;
      return { ...effect, params };
    }),
  };
}

/** Remove the timeline range [start, end) from a clip, returning 0–2 clips. */
function subtractRange(clip: Clip, start: Seconds, end: Seconds): Clip[] {
  const overlaps = clip.start < end - EPSILON && clip.end > start + EPSILON;
  if (!overlaps) return [clip];

  const pieces: Clip[] = [];
  // Left remainder.
  if (clip.start < start - EPSILON) {
    pieces.push(truncateClip(clip, clip.start, start, `${clip.id}__l`));
  }
  // Right remainder.
  if (clip.end > end + EPSILON) {
    // With a left piece this is the rest of a clip that already played its start; without one it
    // is the clip itself, starting later.
    pieces.push(
      pieces.length > 0
        ? withoutTextReveal(truncateClip(clip, end, clip.end, `${clip.id}__r`))
        : truncateClip(clip, end, clip.end, clip.id),
    );
  }
  return pieces;
}

/**
 * Re-base a speed ramp after `consumed` source seconds have been trimmed off the
 * clip's head (schema v15, ADR 0090).
 *
 * A ramp's points are anchored in **clip-relative source time**, so trimming the
 * head without re-basing would slide the whole curve along the footage — the
 * slow-motion moment you placed on a specific gesture would drift off it.
 *
 * Points now before the new origin are replaced by **one synthetic point at 0
 * carrying the rate at the cut**, not simply dropped. Dropping them would leave
 * `rateAt` holding the first *surviving* point's rate across the head of the clip,
 * which is a different rate — the trim would silently change the speed of footage
 * it did not remove.
 */
/**
 * The source offset whose RETAINED, REBASED curve fills `duration` timeline seconds.
 *
 * A ramped trim has to invert a function it then changes. `sourceOffsetForTimeline`
 * solves against the clip's CURRENT curve, but the trimmed clip does not keep that
 * curve: `rebaseSpeedRamp` has to drop the control points that fall outside the new
 * source range (the validator refuses a point outside it) and close the curve with a
 * synthetic endpoint carrying the rate at the cut. That is a faithful *sample* of the
 * old curve, not the same curve — an `ease-in-out` segment restricted to part of its
 * span is NOT another `ease-in-out` between the endpoint values, because the easing
 * re-runs its whole S over the shorter interval and sweeps a different area.
 *
 * So the span solved against the old curve implies a different duration once the ramp
 * is rebased, and `speedConsistencyChecks` rejects the whole patch. On the real clip
 * from run `3ed87ff0` — rates 1.8 → 0.35 → 1.6 over 3.32s of source — trimming to
 * 1.733s produced a clip meaning 1.663s: 70ms, about two frames at 30fps, and a hard
 * refusal. Trimming a speed-ramped clip simply did not work whenever the cut landed
 * past a control point.
 *
 * The schema cannot express "half of an ease", so the curve cannot be preserved
 * exactly. What CAN be preserved is the editor's intent — the cut lands where they
 * asked — by inverting the composed function instead of the bare one: choose the span
 * whose OWN rebased curve integrates to `duration`. Monotonic in the span (more source
 * is always more timeline time at positive rates), so the same bisection that inverts
 * the curve inverts the composition. Where nothing is clipped the rebase is the
 * identity and this returns exactly what `sourceOffsetForTimeline` returned.
 */
function solveEndSource(clip: Clip, headSource: Seconds, duration: Seconds): Seconds {
  const available = clip.sourceEnd - clip.sourceStart;

  const durationFor = (end: Seconds): number => retainedDuration(clip, headSource, end);
  if (durationFor(available) <= duration) return available;
  let lo = headSource;
  let hi = available;
  for (let i = 0; i < INVERSION_STEPS; i += 1) {
    const mid = (lo + hi) / 2;
    if (durationFor(mid) < duration) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Timeline seconds the window `[headSource, endSource]` yields once its OWN ramp is
 * rebased — the quantity the validator will recompute, so the one the solvers target.
 */
function retainedDuration(clip: Clip, headSource: Seconds, endSource: Seconds): number {
  const span = endSource - headSource;
  if (span <= 0) return 0;
  const rebased = rebaseSpeedRamp(clip, headSource, span);
  return rebased === undefined ? span : integrateRate(rebased, 0, span);
}

/**
 * The mirror of {@link solveEndSource} for a HEAD trim, where the tail is pinned to the
 * end of the footage and the start is the edge that moved. Later starts retain less
 * source and so less timeline time, making the function monotonically DECREASING — the
 * bisection branches the other way.
 */
function solveHeadSource(clip: Clip, endSource: Seconds, duration: Seconds): Seconds {
  if (retainedDuration(clip, 0, endSource) <= duration) return 0;
  let lo = 0;
  let hi = endSource;
  for (let i = 0; i < INVERSION_STEPS; i += 1) {
    const mid = (lo + hi) / 2;
    if (retainedDuration(clip, mid, endSource) > duration) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The two adjacent control points whose segment straddles `t`, or `undefined` when
 * `t` lands exactly on a point or outside the curve's own span. There the rate is
 * already flat (`rateAt`'s extrapolation rule, or the exact value a real point
 * carries) and cutting it introduces no area error — only a cut strictly INSIDE an
 * eased segment does, which is the case {@link solveFreeEndpointRate} exists for.
 */
function enclosingSegment(
  sorted: readonly SpeedPoint[],
  t: Seconds,
): { readonly a: SpeedPoint; readonly b: SpeedPoint } | undefined {
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (t > a.sourceTime + EPSILON && t < b.sourceTime - EPSILON) return { a, b };
  }
  return undefined;
}

/**
 * The rate for the free end of a two-point probe segment `[fixed, free]` (or
 * `[free, fixed]`) so that segment integrates to exactly `target` seconds — using
 * the one degree of freedom {@link SpeedPointSchema} already has (a point's own
 * `rate`) to conserve AREA where a schema change would be needed to conserve SHAPE.
 *
 * `split_clip` and `delete_range` must partition the source **exactly** (L5): the
 * seam is not free to move the way a `trim_clip` cut is (`solveEndSource` moves the
 * seam itself, which those two ops cannot do). So the piece's rebased curve has to
 * match the ORIGINAL curve's own integral over its exact retained span some other
 * way. It cannot keep the original easing between the original endpoint RATES — an
 * `ease-in-out` restricted to part of its span sweeps a different area, which is
 * the whole L4/L5 bug — but the schema already lets any point carry any positive
 * rate, and `target` (computed straight off the original curve via
 * {@link integrateRate}) is exactly the area that one still-free number needs to
 * reproduce.
 *
 * `durationFor` is strictly monotonically decreasing in `rate`: raising the free
 * endpoint's rate raises the interpolated rate at every point strictly between the
 * two ends (a genuine average pull, not just at the boundary), so it always plays
 * that footage sooner. That single-crossing property is what makes the bisection
 * every other speed-curve inversion in this module uses apply here too — and,
 * since `1/rate → ∞` as `rate → 0⁺` and `→ 0` as `rate → ∞`, any positive `target`
 * is reachable, so the exponential bracket below is guaranteed to terminate.
 */
function solveFreeEndpointRate(
  fixed: SpeedPoint,
  fixedIsStart: boolean,
  freeSourceTime: Seconds,
  easing: SpeedPoint['easing'],
  target: Seconds,
): number {
  const from = Math.min(fixed.sourceTime, freeSourceTime);
  const to = Math.max(fixed.sourceTime, freeSourceTime);
  const durationFor = (rate: number): number => {
    const probe: readonly SpeedPoint[] = fixedIsStart
      ? [
          { id: '__probe_fixed', sourceTime: fixed.sourceTime, rate: fixed.rate, easing },
          { id: '__probe_free', sourceTime: freeSourceTime, rate, easing: 'linear' },
        ]
      : [
          { id: '__probe_free', sourceTime: freeSourceTime, rate, easing },
          { id: '__probe_fixed', sourceTime: fixed.sourceTime, rate: fixed.rate, easing: 'linear' },
        ];
    return integrateRate(probe, from, to);
  };

  const seed = fixed.rate;
  let lo: number;
  let hi: number;
  if (durationFor(seed) > target) {
    lo = seed;
    hi = seed * 2;
    while (durationFor(hi) > target) hi *= 2;
  } else {
    hi = seed;
    lo = seed / 2;
    while (durationFor(lo) < target) lo /= 2;
  }
  for (let i = 0; i < INVERSION_STEPS; i += 1) {
    const mid = (lo + hi) / 2;
    if (durationFor(mid) > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The synthetic point that closes a piece's TAIL (schema v15, ADR 0090; area fix for
 * L5). `undefined` when nothing past `consumed + span` needs cutting off.
 *
 * When the cut lands strictly inside an eased segment, the naive held-rate point
 * (this clip's own `rateAt` at the cut) reproduces the right VALUE but not the right
 * AREA — see {@link solveFreeEndpointRate}. Its rate is solved instead, so this
 * piece's own curve integrates, over its own retained span, to exactly what the
 * ORIGINAL curve integrated to over that same span — which is what the seam these
 * two ops cannot move already guarantees is the right answer.
 */
function tailSyntheticPoint(
  sorted: readonly SpeedPoint[],
  clipId: string,
  consumed: Seconds,
  span: Seconds,
): SpeedPoint | undefined {
  const cutAt = consumed + span;
  if (!sorted.some((p) => p.sourceTime >= cutAt - EPSILON)) return undefined;
  const enclosing = enclosingSegment(sorted, cutAt);
  const rate = enclosing
    ? solveFreeEndpointRate(
        enclosing.a,
        true,
        cutAt,
        enclosing.a.easing,
        integrateRate(sorted, enclosing.a.sourceTime, cutAt),
      )
    : rateAt(sorted, cutAt);
  return {
    id: `${clipId}__ramp_tail`,
    sourceTime: span,
    rate,
    easing: 'linear',
  };
}

/**
 * The synthetic point that opens a piece's HEAD after `consumed` source seconds are
 * dropped (schema v15, ADR 0090; area fix for L5) — see {@link tailSyntheticPoint}
 * for the mirror case and {@link solveFreeEndpointRate} for why a rate is solved
 * rather than read straight off the original curve.
 */
function headSyntheticPoint(
  sorted: readonly SpeedPoint[],
  clipId: string,
  consumed: Seconds,
): SpeedPoint {
  const enclosing = enclosingSegment(sorted, consumed);
  const rate = enclosing
    ? solveFreeEndpointRate(
        enclosing.b,
        false,
        consumed,
        enclosing.a.easing,
        integrateRate(sorted, consumed, enclosing.b.sourceTime),
      )
    : rateAt(sorted, consumed);
  return {
    id: `${clipId}__ramp_head`,
    sourceTime: 0,
    rate,
    easing:
      enclosing?.a.easing ??
      [...sorted].reverse().find((p) => p.sourceTime <= consumed + EPSILON)?.easing ??
      'linear',
  };
}

/**
 * The synthetic head+tail pair for a piece cut on BOTH edges, when both cuts land
 * strictly inside the SAME eased segment — `undefined` otherwise, so the caller
 * falls back to solving each edge independently.
 *
 * Only `trim_clip` can reach this: `split_clip` and `delete_range` each cut a piece
 * on exactly one edge (their `truncateClip` calls never combine a head trim with a
 * tail trim on the same piece), but a two-sided `trim_clip` moves both edges in one
 * call, and a clip whose ramp is a single eased segment spanning its whole footage
 * makes any interior trim land both cuts in that one segment (review finding on
 * `3de8a146`).
 *
 * There, {@link headSyntheticPoint} and {@link tailSyntheticPoint} each solve their
 * rate against the ORIGINAL far control point (`b` for the head, `a` for the tail) —
 * but neither original point survives the rebase; the retained curve runs
 * head-synthetic → tail-synthetic directly, with nothing of the original segment
 * between them. Solved independently, each targets the area over a sub-interval
 * that includes territory the OTHER cut already removed, so neither reproduces the
 * actual retained area.
 *
 * Fixed instead: pin the head at the curve's own held rate at the cut (the value a
 * single-sided cut would already use) and solve the tail's rate — the one
 * remaining free number — against the integral the ACTUAL retained window
 * `[consumed, consumed + span]` has on the original curve. One joint solve in place
 * of two independent, individually-wrong ones.
 */
function jointSyntheticPoints(
  sorted: readonly SpeedPoint[],
  clipId: string,
  consumed: Seconds,
  span: Seconds,
): { readonly head: SpeedPoint; readonly tail: SpeedPoint } | undefined {
  const cutAt = consumed + span;
  const headSegment = enclosingSegment(sorted, consumed);
  const tailSegment = enclosingSegment(sorted, cutAt);
  if (
    !headSegment ||
    !tailSegment ||
    headSegment.a !== tailSegment.a ||
    headSegment.b !== tailSegment.b
  ) {
    return undefined;
  }
  const easing = headSegment.a.easing;
  const head: SpeedPoint = {
    id: `${clipId}__ramp_head`,
    sourceTime: 0,
    rate: rateAt(sorted, consumed),
    easing,
  };
  const tailRate = solveFreeEndpointRate(
    head,
    true,
    span,
    easing,
    integrateRate(sorted, consumed, cutAt),
  );
  const tail: SpeedPoint = {
    id: `${clipId}__ramp_tail`,
    sourceTime: span,
    rate: tailRate,
    easing: 'linear',
  };
  return { head, tail };
}

function rebaseSpeedRamp(
  clip: Clip,
  consumed: Seconds,
  /**
   * The piece's own source span after the cut. Points past it are replaced by ONE
   * synthetic point at the span carrying the rate the curve had there — the validator
   * refuses a point outside the clip's source range, and a split's LEFT half used to keep
   * the whole curve: run `cc907070` split a ramped clip and was told its 1.07s piece "has
   * a speed-ramp point at source time 2.5s". Dropping the points outright would hold the
   * last surviving rate flat across the tail instead of easing toward the cut.
   */
  span?: Seconds,
): SpeedPoint[] | undefined {
  const ramp = clip.speedRamp;
  if (!ramp || ramp.length === 0) return clip.speedRamp;
  const sorted = normalizeRamp(ramp);
  const headTrimmed = Math.abs(consumed) >= EPSILON;
  const inside = (p: SpeedPoint): boolean =>
    p.sourceTime > consumed + EPSILON &&
    (span === undefined || p.sourceTime < consumed + span - EPSILON);
  const later = ramp
    .filter(inside)
    .map((p) => (headTrimmed ? { ...clone(p), sourceTime: p.sourceTime - consumed } : clone(p)));

  if (headTrimmed && span !== undefined) {
    const joint = jointSyntheticPoints(sorted, clip.id, consumed, span);
    // `later` is necessarily empty here: `jointSyntheticPoints` only returns a pair
    // when both cuts share the same enclosing segment, and adjacent control points
    // by definition have nothing else between them.
    if (joint) return [joint.head, joint.tail];
  }

  const tailPoint =
    span !== undefined ? tailSyntheticPoint(sorted, clip.id, consumed, span) : undefined;
  const tailCut = tailPoint ? [tailPoint] : [];
  if (!headTrimmed) {
    const kept = ramp.filter((p) => p.sourceTime <= consumed + EPSILON).map(clone);
    return [...kept, ...later, ...tailCut];
  }
  const head = headSyntheticPoint(sorted, clip.id, consumed);
  return [head, ...later, ...tailCut];
}

/**
 * The **signed** source offset reached after `timelineDelta` timeline seconds from
 * the clip's own origin (schema v15, ADR 0090).
 *
 * Signed, and deliberately unclamped, because trimming is not the only caller:
 * a trim can also **extend** an edge, which is a negative head delta or a tail
 * delta past the clip's own duration. `sourceSpanForDuration` floors at zero and
 * clamps at the end of the footage — right for "how much footage fills this
 * duration", wrong for "where does this edge land".
 *
 * Outside the clip's own span the rate is **held** at the nearest end of the curve,
 * matching `rateAt`'s extrapolation rule exactly. Anything else would mean an
 * extension used a rate the curve never states.
 */
function sourceOffsetForTimeline(clip: Clip, timelineDelta: Seconds): Seconds {
  if (!hasSpeedRamp(clip)) {
    // `truncateClip` (the only caller) already returns before this function for a
    // freeze frame (`!hasSpeedRamp && speed === 0`), so `speed` here is never 0.
    const speed = clip.speed ?? 1;
    return timelineDelta * Math.abs(speed);
  }
  const ramp = clip.speedRamp!;
  if (timelineDelta < 0) return timelineDelta * rateAt(ramp, 0);
  const span = clip.sourceEnd - clip.sourceStart;
  const whole = integrateRate(ramp, 0, span);
  if (timelineDelta <= whole) return sourceTimeAt(ramp, 0, timelineDelta, span);
  return span + (timelineDelta - whole) * rateAt(ramp, span);
}

/**
 * Produce a clip spanning `[newStart, newEnd)` with its source range re-mapped
 * **through the clip's speed** (schema v15, ADR 0090).
 *
 * This replaced a 1:1 re-map that ADR 0046 flagged as a **known limitation**:
 * trimming a 2x clip's edges without rescaling the source delta breaks the
 * duration invariant, so the validator rejected an ordinary trim of a sped-up
 * clip. A ramp would have made that worse, not better — hence this landing with
 * the ramp rather than after it.
 *
 * Three cases, all routed through `speed-curve.ts` so nothing here re-derives the
 * arithmetic:
 *
 * - **Freeze** (`speed === 0`): the source range is a held frame, so it is left
 *   **untouched**. Consuming source proportionally would shrink it to nothing and
 *   make a freeze impossible to trim.
 * - **Reverse** (`speed < 0`): the clip plays `sourceEnd → sourceStart`, so
 *   trimming the timeline *head* consumes footage from the source **end**. Getting
 *   this backwards is invisible in the duration check and obvious in the picture.
 * - **Forward, constant or ramped**: the integral mapping, with the ramp re-based.
 */
/**
 * Re-base a clip's keyframes for a head trim of `headSeconds`, keeping the curve.
 *
 * Everything shifts by `-headSeconds`. Points that land before the new start are
 * replaced, per property, by ONE keyframe at time 0 carrying the value the
 * animation actually had there — resampling the curve rather than discarding it.
 *
 * Both halves matter. Keeping negative times is not an option:
 * `KeyframeSchema.time` is non-negative, so the patch would fail validation and
 * the edit would be lost. Dropping them outright is not either: the evaluator
 * interpolates from whichever point precedes the time it is asked for, so the clip
 * would open on a flat value instead of partway along its ramp.
 *
 * The boundary keyframe inherits the easing of the point that governed the segment
 * running into it — easing describes the segment LEAVING a keyframe, so that is
 * the one still in force at 0 — and takes a deterministic id, since the same trim
 * must produce the same patch twice.
 *
 * @param clip - The clip before the trim.
 * @param headSeconds - How much is being taken off the front, in seconds.
 * @param id - The id the truncated clip will carry (keyframe ids derive from it).
 */
function rebaseKeyframes(clip: Clip, headSeconds: Seconds, id: string): Keyframe[] {
  return rebaseKeyframeList(clip.keyframes, headSeconds, id);
}

/**
 * Re-base every effect's keyframes for the same head trim.
 *
 * Effect keyframes share the clip's clock (seconds from the clip's start), so they need
 * exactly the re-base clip keyframes get. They did not get it: `truncateClip` cloned the
 * effects verbatim, so a graded fade two seconds into a clip stayed "two seconds in" after
 * a one-second head trim, and the right half of a split replayed the left half's effect
 * animation from its own first frame (MK1.5). The synthesized keyframe id carries the
 * effect id, so two effects animating the same property cannot collide.
 */
function rebaseEffects(clip: Clip, headSeconds: Seconds, id: string): Effect[] {
  return clip.effects.map((effect) => ({
    ...clone(effect),
    keyframes: rebaseKeyframeList(effect.keyframes, headSeconds, `${id}_${effect.id}`),
  }));
}

function rebaseKeyframeList(
  keyframes: readonly Keyframe[],
  headSeconds: Seconds,
  id: string,
): Keyframe[] {
  if (headSeconds === 0 || keyframes.length === 0) return keyframes.map(clone);
  const shifted = keyframes.map((keyframe) => ({
    ...clone(keyframe),
    time: keyframe.time - headSeconds,
  }));
  if (shifted.every((keyframe) => keyframe.time >= -EPSILON)) {
    // Nothing crossed the new start; clamp away float dust and keep the rest.
    return shifted.map((keyframe) => (keyframe.time < 0 ? { ...keyframe, time: 0 } : keyframe));
  }

  const kept: Keyframe[] = [];
  const properties = new Set(shifted.map((keyframe) => keyframe.property));
  for (const property of properties) {
    const points = shifted
      .filter((keyframe) => keyframe.property === property)
      .sort((a, b) => a.time - b.time);
    const before = points.filter((keyframe) => keyframe.time < -EPSILON);
    const after = points.filter((keyframe) => keyframe.time >= -EPSILON);
    if (before.length === 0) {
      kept.push(...after);
      continue;
    }
    const atStart = after.find((keyframe) => Math.abs(keyframe.time) <= EPSILON);
    if (atStart === undefined) {
      const value = evaluateKeyframes(shifted, property, 0);
      const governing = before[before.length - 1]!;
      kept.push({
        ...clone(governing),
        id: `kf_${id}_${property}_0`,
        time: 0,
        value: value ?? governing.value,
      });
    }
    kept.push(...after);
  }
  return kept;
}

function truncateClip(
  clip: Clip,
  newStart: Seconds,
  newEnd: Seconds,
  id: string,
  solveRamp = false,
): Clip {
  // A clip with no time-based source has no source range to consume: its window is
  // always the whole of itself. Mapping the trim through the source arithmetic
  // below would drive `sourceStart` negative when the left edge moves earlier, and
  // `applyTrim` rejects that — which is why a text overlay could be extended
  // forwards but never backwards.
  if (!hasTimeBasedSource(clip)) {
    return {
      ...clone(clip),
      id,
      start: newStart,
      end: newEnd,
      sourceStart: 0,
      sourceEnd: newEnd - newStart,
      keyframes: rebaseKeyframes(clip, newStart - clip.start, id),
      effects: rebaseEffects(clip, newStart - clip.start, id),
    };
  }
  const headSeconds = newStart - clip.start;
  const tailSeconds = clip.end - newEnd;
  const speed = clip.speed ?? 1;
  // Keyframe times are CLIP-relative, so trimming the head has to re-base them or
  // the animation slides.
  //
  // This was the bug: `truncateClip` cloned the clip verbatim and moved only
  // `start`/`end`, so a keyframe two seconds into a clip stayed "two seconds in"
  // after a one-second head trim — which is one second later in the footage than
  // where the user put it. A punch-in placed on a gesture drifted off it the
  // moment the clip was trimmed, and `delete_range`/`ripple_delete` inherited the
  // same slide through `subtractRange`. (`split_clip` was already correct: it
  // partitions and re-bases its own keyframes after calling this.)
  //
  // Times are timeline-relative to the clip's start, NOT source seconds, so the
  // shift is `headSeconds` at any speed — including a reverse clip, whose source
  // mapping is inverted below while its keyframe times are not.
  //
  // Keyframes shifted BEFORE the new start cannot simply be kept:
  // `KeyframeSchema.time` is `nonnegative`, so a negative time makes the whole
  // patch fail validation and, on desktop, throws away the edit. They cannot
  // simply be dropped either — `evaluateKeyframes` interpolates from the
  // neighbour, so losing it flattens the animation exactly where the user
  // trimmed. So the curve is RESAMPLED at the new start: the value the animation
  // actually had at that instant becomes a keyframe at 0, and the points before it
  // go. The visible motion is identical and the times are all legal.
  const keyframes = rebaseKeyframes(clip, headSeconds, id);
  const effects = rebaseEffects(clip, headSeconds, id);
  const base = { ...clone(clip), id, start: newStart, end: newEnd, keyframes, effects };

  if (!hasSpeedRamp(clip) && speed === 0) return base;

  if (!hasSpeedRamp(clip) && speed < 0) {
    const magnitude = Math.abs(speed);
    return {
      ...base,
      sourceStart: clip.sourceStart + tailSeconds * magnitude,
      sourceEnd: clip.sourceEnd - headSeconds * magnitude,
    };
  }

  const duration = newEnd - newStart;
  const available = clip.sourceEnd - clip.sourceStart;
  let headSource = sourceOffsetForTimeline(clip, headSeconds);
  const plainEnd = sourceOffsetForTimeline(clip, newEnd - clip.start);
  // The rebase-aware solvers below apply only to a trim that stays INSIDE the clip's
  // own footage. EXTENDING a ramped clip past either end is a different contract — the
  // extra timeline time is priced at the rate held at that end, deliberately not
  // re-derived from the integral, which has nothing left to give — and the rebase keeps
  // the whole curve there, so the plain inversion is already exact.
  const extendsTail = plainEnd > available + EPSILON;
  const extendsHead = headSource < -EPSILON;
  const endSource =
    solveRamp &&
    hasSpeedRamp(clip) &&
    !extendsTail &&
    !extendsHead &&
    plainEnd < available - EPSILON
      ? solveEndSource(clip, headSource, duration)
      : plainEnd;
  // A HEAD trim has no room to grow the tail: `endSource` is already the end of the
  // footage, so the solver above cannot move it and the window still yields less than
  // asked. The free edge is the one that MOVED, so solve that instead.
  if (
    solveRamp &&
    hasSpeedRamp(clip) &&
    !extendsTail &&
    headSource > EPSILON &&
    retainedDuration(clip, headSource, endSource) + EPSILON < duration
  ) {
    headSource = solveHeadSource(clip, endSource, duration);
  }
  const next: Clip = {
    ...base,
    sourceStart: clip.sourceStart + headSource,
    sourceEnd: clip.sourceStart + endSource,
  };
  // Assigned rather than spread so an unramped clip does not grow an explicit
  // `speedRamp: undefined` key — which is deep-unequal to a clip that never had
  // one, and would make every trim of an ordinary clip fail an equality check.
  const rebased = rebaseSpeedRamp(clip, headSource, endSource - headSource);
  if (rebased !== undefined) next.speedRamp = rebased;
  return next;
}

function applyMove(timeline: Timeline, op: MoveClipOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  // Resolve the target track up front so a missing destination fails cleanly.
  const { track: destTrack, index: destIndex } = findTrack(timeline, op.toTrackId);
  assertCaptionTrack(loc.clip.assetId, destTrack, 'move_clip');
  const duration = loc.clip.end - loc.clip.start;
  const moved: Clip = {
    ...clone(loc.clip),
    trackId: op.toTrackId,
    start: op.toStart,
    end: op.toStart + duration,
  };

  // Remove from the source track; track count/order is preserved so destIndex
  // stays valid (and points at the updated track for a same-track move).
  const afterRemoval = withTrackClips(
    timeline,
    loc.trackIndex,
    loc.track.clips.filter((c) => c.id !== op.clipId),
  );
  const destClips = afterRemoval.tracks[destIndex]!.clips;
  return withTrackClips(afterRemoval, destIndex, sortByStart([...destClips, moved]));
}

/**
 * Lay `op.clipIds` out gaplessly on their track, preserving every clip's duration.
 *
 * Frame-domain arithmetic when the caller knows the fps, seconds otherwise. The frame
 * path matters for more than tidiness: laying five clips end to end in seconds
 * accumulates float error into every boundary after the first, so the fourth cut drifts
 * off the grid even when all five source durations were on it.
 */
function applyReorderClips(
  timeline: Timeline,
  op: ReorderClipsOp,
  context?: ApplyContext,
): Timeline {
  const { track, index: trackIndex } = findTrack(timeline, op.trackId);
  const byId = new Map(track.clips.map((c) => [c.id, c]));

  const seen = new Set<string>();
  for (const id of op.clipIds) {
    if (!byId.has(id)) {
      throw new OperationError(
        'missing_clip',
        `reorder_clips: clip '${id}' is not on track '${op.trackId}'. ` +
          `List exactly that track's clips, each once, in the order you want them.`,
      );
    }
    if (seen.has(id)) {
      throw new OperationError(
        'invalid_order',
        `reorder_clips: clip '${id}' is listed twice. Each clip appears exactly once.`,
      );
    }
    seen.add(id);
  }
  if (seen.size !== track.clips.length) {
    // Naming the omissions is what lets the model fix its own call instead of retrying
    // the same partial list. Cap the list so a 200-clip track cannot flood the turn.
    const missing = track.clips.filter((c) => !seen.has(c.id)).map((c) => c.id);
    const shown = missing.slice(0, 8).join(', ');
    const rest = missing.length > 8 ? `, and ${missing.length - 8} more` : '';
    throw new OperationError(
      'invalid_order',
      `reorder_clips lists ${op.clipIds.length} of track '${op.trackId}''s ` +
        `${track.clips.length} clips; it must list them all. Missing: ${shown}${rest}.`,
    );
  }

  const anchor = Math.min(...track.clips.map((c) => c.start));
  const fps = gridFps(context);
  const reordered: Clip[] = [];
  if (fps === null) {
    let cursor = anchor;
    for (const id of op.clipIds) {
      const clip = byId.get(id)!;
      const duration = clip.end - clip.start;
      reordered.push({ ...clone(clip), start: cursor, end: cursor + duration });
      cursor += duration;
    }
  } else {
    let frame = secondsToFrame(anchor, fps);
    for (const id of op.clipIds) {
      const clip = byId.get(id)!;
      // At least one frame: a sub-frame clip must still occupy a boundary, or the next
      // clip starts where this one does and the track acquires an overlap.
      const frames = Math.max(1, secondsToFrame(clip.end, fps) - secondsToFrame(clip.start, fps));
      reordered.push({
        ...clone(clip),
        start: frameToSeconds(frame, fps),
        end: frameToSeconds(frame + frames, fps),
      });
      frame += frames;
    }
  }
  return withTrackClips(timeline, trackIndex, reordered);
}

function applyAddClip(timeline: Timeline, op: AddClipOp): Timeline {
  assertPositiveRange(op.start, op.end, 'add_clip');
  assertPositiveRange(op.sourceStart, op.sourceEnd, 'add_clip source');
  const id = op.clipId ?? addClipId(timeline, op.trackId, op.assetId, op.start);
  const clip: Clip = {
    id,
    assetId: op.assetId,
    trackId: op.trackId,
    start: op.start,
    end: op.end,
    sourceStart: op.sourceStart,
    sourceEnd: op.sourceEnd,
    effects: [],
    keyframes: [],
  };
  return insertClip(timeline, op.trackId, clip);
}

function applyAddTextOverlay(timeline: Timeline, op: AddTextOverlayOp): Timeline {
  assertPositiveRange(op.start, op.end, 'add_text_overlay');
  const id = op.clipId ?? textOverlayClipId(timeline, op.trackId, op.start);
  const clip: Clip = {
    id,
    assetId: TEXT_OVERLAY_ASSET_ID,
    trackId: op.trackId,
    start: op.start,
    end: op.end,
    sourceStart: 0,
    sourceEnd: op.end - op.start,
    effects: [{ id: textEffectId(id), type: 'text', params: { text: op.text }, keyframes: [] }],
    keyframes: [],
  };
  return insertClip(timeline, op.trackId, clip);
}

function applyAddShape(timeline: Timeline, op: AddShapeOp): Timeline {
  assertPositiveRange(op.start, op.end, 'add_shape');
  const problem = shapeParamsProblem(op.params);
  if (problem !== null) throw new OperationError('invalid_style', problem);
  const id = op.clipId ?? shapeClipId(timeline, op.trackId, op.start);
  const clip: Clip = {
    id,
    assetId: SHAPE_ASSET_ID,
    trackId: op.trackId,
    start: op.start,
    end: op.end,
    sourceStart: 0,
    sourceEnd: op.end - op.start,
    effects: [
      { id: shapeEffectId(id), type: SHAPE_EFFECT_TYPE, params: clone(op.params), keyframes: [] },
    ],
    keyframes: [],
  };
  return insertClip(timeline, op.trackId, clip);
}

/**
 * Refuse a caption cue on a track that is not a caption track.
 *
 * Every renderer — the export compiler (`render/frame_plan.py#caption_tracks`), the TS frame
 * plan and the monitor — burns in cues from CAPTION tracks only, and draws them over the
 * picture. A cue moved onto an overlay track is therefore drawn by nothing: in the captured
 * 2026-09-23 run the agent moved two cues onto a cut-out's text track to put them "behind"
 * the speaker, told the editor so, and neither line appeared anywhere. Refusing here, with
 * the tool that does the job named, turns that silent loss into a correction the caller
 * can act on. Existing projects are not re-validated, so a file already in that state
 * still opens.
 */
function assertCaptionTrack(assetId: string, track: Track, operation: string): void {
  if (syntheticClipKind(assetId) !== 'caption' || track.type === 'caption') return;
  throw new OperationError(
    'invalid_track',
    `${operation}: '${track.id}' is a ${track.type} track, and a caption cue only renders on a ` +
      'caption track. Keep the cue on a caption track. To put words behind the subject, use ' +
      'put_text_behind_subject with the phrase and its start/end.',
  );
}

function applyAddCaptionLayer(timeline: Timeline, op: AddCaptionLayerOp): Timeline {
  assertPositiveRange(op.start, op.end, 'add_caption_layer');
  assertCaptionTrack(CAPTION_ASSET_ID, findTrack(timeline, op.trackId).track, 'add_caption_layer');
  const id = op.clipId ?? captionClipId(timeline, op.trackId, op.start);
  const clip: Clip = {
    id,
    assetId: CAPTION_ASSET_ID,
    trackId: op.trackId,
    start: op.start,
    end: op.end,
    sourceStart: 0,
    sourceEnd: op.end - op.start,
    effects: [{ id: `${id}__caption`, type: 'caption', params: {}, keyframes: [] }],
    keyframes: [],
  };
  return insertClip(timeline, op.trackId, clip);
}

function insertClip(timeline: Timeline, trackId: string, clip: Clip): Timeline {
  const { track, index } = findTrack(timeline, trackId);
  if (track.clips.some((c) => c.id === clip.id)) {
    throw new OperationError(
      'duplicate_clip',
      `Clip id already exists on track ${trackId}: ${clip.id}`,
    );
  }
  return withTrackClips(timeline, index, sortByStart([...track.clips, clip]));
}

/**
 * Same-time tolerance for {@link AddKeyframesOp.replace} and
 * {@link RemoveKeyframesOp} target matching (seconds).
 *
 * **Exported because the UI has to agree with it.** An inspector diamond decides
 * "is there a keyframe at the playhead?" and the engine decides "does this write
 * replace one?" — if the two used different tolerances, the diamond would read empty
 * while `replace` swapped an existing keyframe, or read filled while a write stacked
 * a duplicate a fraction of a millisecond away. One constant, one answer.
 */
export const KEYFRAME_REPLACE_EPSILON = 0.001;

function applyAddKeyframes(timeline: Timeline, op: AddKeyframesOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const kept = op.replace
    ? loc.clip.keyframes.filter(
        (existing) =>
          !op.keyframes.some(
            (incoming) =>
              incoming.property === existing.property &&
              Math.abs(incoming.time - existing.time) <= KEYFRAME_REPLACE_EPSILON,
          ),
      )
    : loc.clip.keyframes;
  const next: Clip = {
    ...loc.clip,
    keyframes: [...kept, ...op.keyframes.map(clone)],
  };
  return replaceClipAt(timeline, loc, next);
}

/**
 * Drop every keyframe matching one of `op.targets` (property + optional time).
 *
 * Matching by property-and-time rather than by id — see {@link RemoveKeyframesOp}
 * for why ids are not a handle a UI can rely on. Reuses
 * `KEYFRAME_REPLACE_EPSILON` so "the keyframe at this time" means exactly the same
 * thing here as it does for `add_keyframes`' replace: the two must agree, or a
 * set-then-clear on one diamond would leave a stray keyframe a millisecond away.
 */
function applyRemoveKeyframes(timeline: Timeline, op: RemoveKeyframesOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const keyframes = loc.clip.keyframes.filter(
    (existing) =>
      !op.targets.some(
        (target) =>
          target.property === existing.property &&
          // No time on the target = clear the whole property.
          (target.time === undefined ||
            Math.abs(target.time - existing.time) <= KEYFRAME_REPLACE_EPSILON),
      ),
  );
  // Nothing matched: return the SAME timeline object, so a no-op removal cannot
  // masquerade as a change to anything comparing by reference.
  if (keyframes.length === loc.clip.keyframes.length) return timeline;
  return replaceClipAt(timeline, loc, { ...loc.clip, keyframes });
}

function applyColorGrade(timeline: Timeline, op: ApplyColorGradeOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  // Replace an existing effect with the same id rather than stacking: an
  // interactive grade panel (or re-applying a preset) updates in place, so
  // multiple color_grade effects never compound at render time. A distinct id
  // still appends, preserving additive use.
  const effects = loc.clip.effects.filter((e) => e.id !== op.effect.id);
  effects.push(clone(op.effect));
  return replaceClipAt(timeline, loc, { ...loc.clip, effects });
}

function applySetEffectParams(timeline: Timeline, op: SetEffectParamsOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const index = loc.clip.effects.findIndex((e) => e.id === op.effectId);
  if (index === -1) {
    throw new OperationError(
      'missing_effect',
      `set_effect_params references effect ${op.effectId} not on clip ${op.clipId}`,
    );
  }
  const existing = loc.clip.effects[index]!;
  // Shallow-merge the new params over the existing ones (a key set to `undefined`
  // clears it). id/type/keyframes are preserved — this edits params only.
  const mergedParams: Record<string, unknown> = { ...existing.params };
  for (const [key, value] of Object.entries(op.params)) {
    if (value === undefined) delete mergedParams[key];
    else mergedParams[key] = value;
  }
  // A shape's params are re-validated whole: a merge that leaves an arrow without a stroke, or a
  // box with an arrow cap, would otherwise land and draw nothing (ADR 0144).
  if (existing.type === SHAPE_EFFECT_TYPE) {
    const problem = shapeParamsProblem(mergedParams);
    if (problem !== null) throw new OperationError('invalid_style', problem);
  }
  const effects = loc.clip.effects.slice();
  effects[index] = { ...clone(existing), params: mergedParams };
  return replaceClipAt(timeline, loc, { ...loc.clip, effects });
}

/** The id a clip's edge style of one kind is stored under (one per kind). */
export const edgeStyleEffectId = (clipId: string, kind: EdgeStyleKind): string =>
  `${clipId}__edge_${kind}`;

function applySetClipEdgeStyle(timeline: Timeline, op: SetClipEdgeStyleOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const isThisKind = (effect: Effect): boolean =>
    effect.type === EDGE_STYLE_EFFECT_TYPE && effect.params.kind === op.kind;
  const at = loc.clip.effects.findIndex(isThisKind);
  const effects = loc.clip.effects.filter((effect) => !isThisKind(effect));
  if (op.params !== null) {
    const issue = edgeStyleParamsIssue({ ...op.params, kind: op.kind });
    if (issue !== null) throw new OperationError('invalid_style', issue);
    const style: Effect = {
      id: edgeStyleEffectId(op.clipId, op.kind),
      type: EDGE_STYLE_EFFECT_TYPE,
      params: { kind: op.kind, ...clampEdgeStyleParams(op.kind, op.params) },
      keyframes: [],
    };
    // Edited in place keeps the effect's position; a new style goes last.
    effects.splice(at === -1 ? effects.length : at, 0, style);
  } else if (at === -1) {
    throw new OperationError(
      'missing_effect',
      `Clip ${op.clipId} has no ${op.kind} edge style to remove. Read the clip's effects first.`,
    );
  }
  return replaceClipAt(timeline, loc, { ...loc.clip, effects });
}

function applyRemoveClipEffect(timeline: Timeline, op: RemoveClipEffectOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const effect = loc.clip.effects.find((candidate) => candidate.id === op.effectId);
  if (effect === undefined) {
    throw new OperationError(
      'missing_effect',
      `remove_clip_effect references effect ${op.effectId} not on clip ${op.clipId}`,
    );
  }
  if (!(SUPPORTED_COLOR_GRADE_EFFECTS as readonly string[]).includes(effect.type)) {
    throw new OperationError(
      'invalid_effect',
      `remove_clip_effect takes off a picture effect (${SUPPORTED_COLOR_GRADE_EFFECTS.join(', ')}), ` +
        `not '${effect.type}'.`,
    );
  }
  const limitsIt = (target: MaskTarget): boolean =>
    target.kind === 'effect' && target.effectId === effect.id;
  return replaceClipAt(timeline, loc, {
    ...loc.clip,
    effects: loc.clip.effects.filter((candidate) => candidate !== effect),
    ...(loc.clip.masks === undefined
      ? {}
      : { masks: loc.clip.masks.filter((mask) => !limitsIt(mask.target)) }),
  });
}

function applyAdjustAudio(timeline: Timeline, op: AdjustAudioOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const prior = loc.clip.effects.find((e) => e.type === 'audio_gain');
  const effects = loc.clip.effects.filter((e) => e.type !== 'audio_gain');
  // Only persist params that were specified, so a gain-only adjust stays minimal.
  const params: Record<string, unknown> = { gainDb: op.gainDb };
  if (op.fadeInSeconds !== undefined) params.fadeInSeconds = op.fadeInSeconds;
  if (op.fadeOutSeconds !== undefined) params.fadeOutSeconds = op.fadeOutSeconds;
  if (op.fadeCurve !== undefined) params.fadeCurve = op.fadeCurve;
  if (op.muted !== undefined) params.muted = op.muted;
  if (op.normalize !== undefined) params.normalize = op.normalize;
  if (op.duckUnderTrackIds !== undefined && op.duckUnderTrackIds.length > 0) {
    params.duckUnderTrackIds = [...new Set(op.duckUnderTrackIds)];
  }
  if (op.duckAmountDb !== undefined) params.duckAmountDb = op.duckAmountDb;
  // EQ, compression, and the automation lane are CARRIED FORWARD when the op does
  // not mention them, unlike the fields above.
  //
  // The asymmetry is deliberate and it is the difference between a mix setting and
  // a processor. `adjust_audio` has always been the "set the level" verb, and the
  // gain-only tool emits exactly `{clipId, gainDb}` — so rebuilding the effect from
  // the op alone meant "lower this clip 3 dB" silently deleted an EQ, a compressor,
  // and a level ride authored moments earlier by `professional_audio`, with the
  // patch reporting success and the loss visible only on playback. An omitted
  // processor is not an instruction to remove one.
  //
  // Removal stays expressible, by saying so: an empty `eq.bands` or an empty
  // `automation.points` clears that processor.
  const priorParams = prior?.params ?? {};
  if (op.eq !== undefined) {
    if (op.eq.bands.length > 0) params.eq = { bands: op.eq.bands.map((band) => ({ ...band })) };
  } else if (priorParams.eq !== undefined) {
    params.eq = priorParams.eq;
  }
  if (op.dynamics !== undefined) params.dynamics = { ...op.dynamics };
  else if (priorParams.dynamics !== undefined) params.dynamics = priorParams.dynamics;
  // The automation lane is stored as keyframes on this same effect rather than as
  // another params array: `Effect.keyframes` is already the schema's lane shape,
  // with the easing vocabulary and the evaluator both runtimes share. A parallel
  // list of points would be a second curve format to keep in sync with it.
  const automation = op.automation;
  const keyframes: Keyframe[] =
    automation === undefined
      ? (prior?.keyframes.map((keyframe) => ({ ...keyframe })) ?? [])
      : automation.points.map((point) => ({
          id: `${op.clipId}__${automation.property}__${String(
            Math.round(point.timeSeconds * 1000),
          )}`,
          time: point.timeSeconds,
          property: automation.property,
          value: point.value,
          easing: (point.easing ?? 'linear') as Keyframe['easing'],
        }));
  effects.push({ id: `${op.clipId}__gain`, type: 'audio_gain', params, keyframes });
  return replaceClipAt(timeline, loc, { ...loc.clip, effects });
}

function applyAddTransition(timeline: Timeline, op: AddTransitionOp): Timeline {
  if (op.durationSeconds <= EPSILON) {
    throw new OperationError('invalid_range', `add_transition needs a positive duration`);
  }
  // A transition treats a CUT, not a clip. Until now this stamped its effect
  // onto whatever `toClipId` named, so a transition "at the narrative pivot" —
  // a moment in the middle of a continuous clip, with no edit point at all —
  // applied cleanly, reported success, and rendered nothing. Refusing here means
  // a transition that cannot exist can no longer be claimed as added.
  // Handle availability against real asset durations is checked at the layer
  // that has the asset list (the AI verify tools); here we enforce what the
  // timeline alone proves — that a cut exists between these two clips, in this
  // order, on this track.
  const eligibility = transitionEligibility(timeline, {
    fromClipId: op.fromClipId,
    toClipId: op.toClipId,
    durationSeconds: op.durationSeconds,
    kind: op.kind,
  });
  if (!eligibility.ok) {
    throw new OperationError('invalid_transition', `add_transition: ${eligibility.detail}`);
  }
  // Apply the duration the CUT can carry, not the one that was asked for.
  // `transitionEligibility` deliberately clamps rather than refuses (a half-second
  // dissolve requested at a 0.4s cut means "dissolve here", not "fail"), but until
  // now that clamp was computed and thrown away: the effect was written with the
  // requested duration and `transitionOverlapChecks` then rejected the whole patch.
  // The visible symptom was that short clips — silence-removal output, b-roll
  // stingers, anything under twice the default 0.5s transition — could not take a
  // transition at all, from the UI, the AI, or MCP alike. Honouring the clamp here
  // is what makes "a transition of any duration" true at every entry point.
  const durationSeconds = eligibility.durationSeconds;
  const alignment = op.alignment ?? DEFAULT_TRANSITION_ALIGNMENT;
  const { outSeconds } = transitionWindow(alignment, durationSeconds);
  const shared: Record<string, unknown> = {
    kind: op.kind,
    durationSeconds,
  };
  // `alignment` is only written when it is not the historical default, so a
  // start-aligned transition serializes to exactly the params it always did and a
  // project file does not change shape for a feature it does not use.
  if (alignment !== DEFAULT_TRANSITION_ALIGNMENT) shared.alignment = alignment;

  const inEffect: Effect = {
    id: transitionEffectId(op.toClipId),
    type: TRANSITION_EFFECT_TYPE,
    params: { ...shared, fromClipId: op.fromClipId },
    keyframes: [],
  };
  // Idempotent by transition id (one transition per incoming clip, id
  // `${toClipId}__transition`): re-adding — e.g. a UI duration-resize or kind
  // swap — replaces in place rather than stacking duplicate transition effects.
  // Mirrors apply_color_grade's replace-by-id precedent.
  const inLoc = findClip(timeline, op.toClipId);
  const withIn = replaceClipAt(timeline, inLoc, {
    ...inLoc.clip,
    effects: [...inLoc.clip.effects.filter((e) => e.id !== inEffect.id), inEffect],
  });

  // The outgoing half exists only when the alignment puts ramp before the cut.
  // Rewriting the same transition to `start` therefore has to REMOVE it, which is
  // why this branch clears unconditionally before deciding whether to add.
  const outLoc = findClip(withIn, op.fromClipId);
  const outId = transitionOutEffectId(op.fromClipId);
  const outEffects = outLoc.clip.effects.filter((e) => e.id !== outId);
  if (outSeconds > EPSILON) {
    outEffects.push({
      id: outId,
      type: TRANSITION_OUT_EFFECT_TYPE,
      params: { ...shared, toClipId: op.toClipId },
      keyframes: [],
    });
  }
  return replaceClipAt(withIn, outLoc, { ...outLoc.clip, effects: outEffects });
}

function applyAddLayerTransition(timeline: Timeline, op: AddLayerTransitionOp): Timeline {
  const eligibility = layerTransitionEligibility(timeline, op);
  if (!eligibility.ok) {
    throw new OperationError('invalid_transition', `add_layer_transition: ${eligibility.detail}`);
  }
  const loc = findClip(timeline, op.clipId);
  // The exit is end-aligned so its whole ramp sits before the shot's out-point: the
  // renderer's outgoing half is only live for the part of a window before the cut.
  const effect: Effect =
    op.edge === 'in'
      ? {
          id: transitionEffectId(op.clipId),
          type: TRANSITION_EFFECT_TYPE,
          params: { kind: op.kind, durationSeconds: eligibility.durationSeconds },
          keyframes: [],
        }
      : {
          id: transitionOutEffectId(op.clipId),
          type: TRANSITION_OUT_EFFECT_TYPE,
          params: {
            kind: op.kind,
            durationSeconds: eligibility.durationSeconds,
            alignment: 'end',
          },
          keyframes: [],
        };
  return replaceClipAt(timeline, loc, {
    ...loc.clip,
    effects: [...loc.clip.effects.filter((existing) => existing.id !== effect.id), effect],
  });
}

function applyTrackObject(timeline: Timeline, op: TrackObjectOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  const params: Record<string, unknown> = { target: op.target };
  if (op.region) params.region = op.region;
  if (op.engine) params.engine = op.engine;
  const effect: Effect = {
    id: `${op.clipId}__track`,
    type: 'object_track',
    params,
    keyframes: op.keyframes ? op.keyframes.map(clone) : [],
  };
  // Replace an existing tracker IN PLACE (same fix as `add_mask`, S3 residual): a
  // restated `object_track` (e.g. every tracked-region update) used to filter the
  // existing effect out and push the new one to the end, silently reordering it
  // behind any effect added afterward — effects composite in list order.
  const existingIndex = loc.clip.effects.findIndex((candidate) => candidate.id === effect.id);
  const effects =
    existingIndex === -1
      ? [...loc.clip.effects, effect]
      : loc.clip.effects.map((candidate, index) => (index === existingIndex ? effect : candidate));
  return replaceClipAt(timeline, loc, { ...loc.clip, effects });
}

function applyRestoreClips(timeline: Timeline, op: RestoreClipsOp): Timeline {
  const { index } = findTrack(timeline, op.trackId);
  return withTrackClips(timeline, index, op.clips.map(clone));
}

function applyAddLayer(timeline: Timeline, op: AddLayerOp): Timeline {
  if (timeline.tracks.some((t) => t.id === op.layerId)) {
    throw new OperationError('duplicate_layer', `Layer id already exists: ${op.layerId}`);
  }
  // Clamp the insertion index into [0, length] so an out-of-range z-order slot
  // appends rather than throwing (index 0 = visual front).
  const at = Math.max(0, Math.min(timeline.tracks.length, op.atIndex));
  const layer: Track = {
    id: op.layerId,
    type: op.layerType,
    clips: (op.clips ?? []).map(clone),
    ...(op.role === undefined ? {} : { role: op.role }),
  };
  const tracks = timeline.tracks.slice();
  tracks.splice(at, 0, layer);
  return { ...timeline, tracks };
}

function applyRemoveLayer(timeline: Timeline, op: RemoveLayerOp): Timeline {
  const { index } = findTrack(timeline, op.layerId);
  const tracks = timeline.tracks.slice();
  tracks.splice(index, 1);
  return { ...timeline, tracks };
}

function applyMoveLayer(timeline: Timeline, op: MoveLayerOp): Timeline {
  const { index: from } = findTrack(timeline, op.layerId);
  const tracks = timeline.tracks.slice();
  const [layer] = tracks.splice(from, 1);
  // Clamp into [0, length] after removal so an out-of-range slot lands at an edge.
  const to = Math.max(0, Math.min(tracks.length, op.toIndex));
  tracks.splice(to, 0, layer!);
  return { ...timeline, tracks };
}

// ---------------------------------------------------------------------------
// Effect-layer apply (schema v13, ADR 0088)
// ---------------------------------------------------------------------------

/** The track carrying `layerId`, plus the layer and its index on that track. */
interface EffectLayerLocation {
  readonly track: Track;
  readonly trackIndex: number;
  readonly layer: EffectLayer;
  readonly layerIndex: number;
}

const findEffectLayer = (timeline: Timeline, layerId: string): EffectLayerLocation => {
  for (let trackIndex = 0; trackIndex < timeline.tracks.length; trackIndex += 1) {
    const track = timeline.tracks[trackIndex] as Track;
    const layers = effectLayersOf(track);
    const layerIndex = layers.findIndex((l) => l.id === layerId);
    if (layerIndex !== -1) {
      return { track, trackIndex, layer: layers[layerIndex] as EffectLayer, layerIndex };
    }
  }
  throw new OperationError('missing_effect', `Effect layer not found: ${layerId}`);
};

/**
 * Rebuild one track with a new effect-layer list, kept sorted by `start`.
 *
 * Sorting on write rather than on read is deliberate: `activeEffectLayersAt` also
 * sorts, but persisting in order means the serialized project reads in timeline
 * order for a human, and the timeline UI can render the lane without a sort per
 * frame.
 *
 * An empty result DELETES the key rather than storing `[]`, matching how
 * `set_track_flags` canonicalizes "off" as absent — so removing the last effect
 * from a track lands on a timeline deep-equal to the one before it was added,
 * which is the reversibility contract.
 */
const withEffectLayers = (
  timeline: Timeline,
  trackIndex: number,
  layers: readonly EffectLayer[],
): Timeline => {
  const track = timeline.tracks[trackIndex] as Track;
  const next: Track = { ...track };
  if (layers.length === 0) delete next.effectLayers;
  else next.effectLayers = [...layers].sort((a, b) => a.start - b.start);
  const tracks = timeline.tracks.slice();
  tracks[trackIndex] = next;
  return { ...timeline, tracks };
};

function applyAddEffectLayer(timeline: Timeline, op: AddEffectLayerOp): Timeline {
  const { track, index } = findTrack(timeline, op.trackId);
  if (track.type !== 'effect') {
    throw new OperationError(
      'invalid_track',
      `add_effect_layer targets track '${op.trackId}' of type '${track.type}'; effect layers ` +
        `live only on 'effect' tracks.`,
    );
  }
  // Parse rather than clone so schema defaults (`params`, `keyframes`) are filled
  // in — a layer authored without them must persist canonically, not with missing
  // keys, or it would not round-trip through the project file unchanged.
  const parsed = EffectLayerSchema.safeParse(op.layer);
  if (!parsed.success) {
    throw new OperationError(
      'invalid_effect_layer',
      `add_effect_layer received an invalid layer: ${parsed.error.message}`,
    );
  }
  const layers = effectLayersOf(track);
  if (layers.some((l) => l.id === parsed.data.id)) {
    throw new OperationError(
      'duplicate_effect_layer',
      `Effect layer id already exists on track '${op.trackId}': ${parsed.data.id}`,
    );
  }
  return withEffectLayers(timeline, index, [...layers, parsed.data]);
}

function applyRemoveEffectLayer(timeline: Timeline, op: RemoveEffectLayerOp): Timeline {
  const { trackIndex, layerIndex, track } = findEffectLayer(timeline, op.layerId);
  const layers = effectLayersOf(track).slice();
  layers.splice(layerIndex, 1);
  return withEffectLayers(timeline, trackIndex, layers);
}

function applyMoveEffectLayer(timeline: Timeline, op: MoveEffectLayerOp): Timeline {
  const loc = findEffectLayer(timeline, op.layerId);
  if (op.toStart < 0) {
    throw new OperationError(
      'invalid_range',
      `move_effect_layer would put '${op.layerId}' at a negative start (${op.toStart}).`,
    );
  }
  // Duration is preserved — this is a move, not a trim.
  const duration = loc.layer.end - loc.layer.start;
  const moved: EffectLayer = { ...clone(loc.layer), start: op.toStart, end: op.toStart + duration };

  const targetTrackId = op.toTrackId ?? loc.track.id;
  if (targetTrackId === loc.track.id) {
    const layers = effectLayersOf(loc.track).slice();
    layers[loc.layerIndex] = moved;
    return withEffectLayers(timeline, loc.trackIndex, layers);
  }

  const { track: target, index: targetIndex } = findTrack(timeline, targetTrackId);
  if (target.type !== 'effect') {
    throw new OperationError(
      'invalid_track',
      `move_effect_layer targets track '${targetTrackId}' of type '${target.type}'; effect ` +
        `layers live only on 'effect' tracks.`,
    );
  }
  // Two-step across tracks: drop from the source, then add to the destination.
  // Sequencing matters — the destination lookup must happen against the timeline
  // that still contains the source layer, or a same-id guard could misfire.
  const withoutSource = applyRemoveEffectLayer(timeline, {
    type: 'remove_effect_layer',
    layerId: op.layerId,
  });
  const destinationLayers = effectLayersOf(withoutSource.tracks[targetIndex] as Track);
  return withEffectLayers(withoutSource, targetIndex, [...destinationLayers, moved]);
}

function applyTrimEffectLayer(timeline: Timeline, op: TrimEffectLayerOp): Timeline {
  const loc = findEffectLayer(timeline, op.layerId);
  if (op.end - op.start <= EPSILON) {
    throw new OperationError(
      'invalid_range',
      `trim_effect_layer would give non-positive duration on ${op.layerId}`,
    );
  }
  if (op.start < 0) {
    throw new OperationError(
      'invalid_range',
      `trim_effect_layer would put '${op.layerId}' at a negative start (${op.start}).`,
    );
  }
  const next: EffectLayer = { ...clone(loc.layer), start: op.start, end: op.end };
  const layers = effectLayersOf(loc.track).slice();
  layers[loc.layerIndex] = next;
  return withEffectLayers(timeline, loc.trackIndex, layers);
}

function applySetEffectLayerParams(timeline: Timeline, op: SetEffectLayerParamsOp): Timeline {
  const loc = findEffectLayer(timeline, op.layerId);
  const next: EffectLayer = { ...clone(loc.layer) };

  // PARTIAL merge: a slider drag sends only the value it changed, so the rest of
  // the bag must survive. Range clamping is the validator's job (it owns the
  // catalog), not this op's — apply stays a pure structural transform.
  if (op.params !== undefined) next.params = { ...next.params, ...op.params };

  if (op.intensity !== undefined) {
    // `null` clears back to "full strength", canonicalized as absent so undo
    // lands deep-equal (same rule as `set_track_flags`).
    if (op.intensity === null) delete next.intensity;
    else next.intensity = op.intensity;
  }

  const layers = effectLayersOf(loc.track).slice();
  layers[loc.layerIndex] = next;
  return withEffectLayers(timeline, loc.trackIndex, layers);
}

function applySetEffectLayerEnabled(timeline: Timeline, op: SetEffectLayerEnabledOp): Timeline {
  const loc = findEffectLayer(timeline, op.layerId);
  const next: EffectLayer = { ...clone(loc.layer) };
  // Enabled is the default, so canonicalize it as absent.
  if (op.disabled) next.disabled = true;
  else delete next.disabled;
  const layers = effectLayersOf(loc.track).slice();
  layers[loc.layerIndex] = next;
  return withEffectLayers(timeline, loc.trackIndex, layers);
}

function applyRestoreEffectLayer(timeline: Timeline, op: RestoreEffectLayerOp): Timeline {
  const { trackIndex, layerIndex, track } = findEffectLayer(timeline, op.layer.id);
  if (track.id !== op.trackId) {
    throw new OperationError(
      'invalid_track',
      `restore_effect_layer expected layer '${op.layer.id}' on track '${op.trackId}' but found ` +
        `it on '${track.id}'.`,
    );
  }
  const layers = effectLayersOf(track).slice();
  layers[layerIndex] = clone(op.layer);
  return withEffectLayers(timeline, trackIndex, layers);
}

function applySetTrackFlags(timeline: Timeline, op: SetTrackFlagsOp): Timeline {
  const { track, index } = findTrack(timeline, op.trackId);
  const next: Track = { ...track };
  // Canonicalize "off" as *absent* (delete the key) rather than `false`. Absent
  // and `false` are equivalent to every reader, but keeping a single canonical
  // form means undo lands on a deep-equal timeline (the reversibility contract)
  // and unset flags never bloat the serialized project file. Only flags this op
  // actually targets (value !== undefined) are touched; clips are never touched.
  const setFlag = (flag: 'locked' | 'hidden' | 'muted', value: boolean | undefined): void => {
    if (value === undefined) return;
    if (value) next[flag] = true;
    else delete next[flag];
  };
  setFlag('locked', op.locked);
  setFlag('hidden', op.hidden);
  setFlag('muted', op.muted);
  // Absent = leave alone; null = clear; a value = set. Deleting rather than storing null
  // keeps undo landing on a deep-equal timeline, the same reason the flags do it.
  if (op.role !== undefined) {
    if (op.role === null) delete next.role;
    else next.role = op.role;
  }
  const tracks = timeline.tracks.slice();
  tracks[index] = next;
  return { ...timeline, tracks };
}

function applySetTrackCaptionStyle(timeline: Timeline, op: SetTrackCaptionStyleOp): Timeline {
  const { track, index } = findTrack(timeline, op.trackId);
  if (op.captionStyle !== null) {
    // Same defensive re-validation as `set_caption_style` (PRD §8.5 "validate
    // before apply"): the patch validator is the primary gate, but apply never
    // trusts an unvalidated shape reaching it directly.
    const parsed = CaptionStyleSchema.safeParse(op.captionStyle);
    if (!parsed.success) {
      throw new OperationError(
        'invalid_style',
        `set_track_caption_style received an invalid captionStyle for track '${op.trackId}': ${parsed.error.message}`,
      );
    }
  }
  const next: Track = { ...track };
  // Canonicalize "cleared" as *absent* (delete the key), like `set_track_flags`
  // does for its flags: absent and "no default" are equivalent to every reader,
  // and a single canonical form means undo lands on a deep-equal timeline.
  if (op.captionStyle === null) delete next.captionStyle;
  else next.captionStyle = clone(op.captionStyle);
  const tracks = timeline.tracks.slice();
  tracks[index] = next;
  return { ...timeline, tracks };
}

function applySetCaptionCue(timeline: Timeline, op: SetCaptionCueOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.captionCue !== null) {
    const parsed = CaptionCueSchema.safeParse(op.captionCue);
    if (!parsed.success) {
      throw new OperationError(
        'invalid_cue',
        `set_caption_cue received an invalid captionCue for clip '${op.clipId}': ${parsed.error.message}`,
      );
    }
  }
  const next: Clip = { ...clone(loc.clip) };
  // Clearing restores the transcript-derived fallback (the v10 behavior), which
  // is what *absent* means — so clear by deleting, not by storing an empty cue.
  if (op.captionCue === null) {
    delete next.captionCue;
  } else {
    // Parse rather than clone so `words` picks up its schema default: a cue
    // authored without timings persists as `words: []`, not a missing key, and
    // therefore round-trips through the project file unchanged.
    next.captionCue = CaptionCueSchema.parse(clone(op.captionCue));
  }
  return replaceClipAt(timeline, loc, next);
}

function applySetCaptionStyle(timeline: Timeline, op: SetCaptionStyleOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.captionStyle !== null) {
    // Defensive re-validation (PRD §8.5 "validate before apply"): the patch
    // validator is the primary gate, but apply never trusts an unvalidated shape
    // reaching it directly (e.g. a hand-built op in a test or a future caller).
    const parsed = CaptionStyleSchema.safeParse(op.captionStyle);
    if (!parsed.success) {
      throw new OperationError(
        'invalid_style',
        `set_caption_style received an invalid captionStyle for clip '${op.clipId}': ${parsed.error.message}`,
      );
    }
  }
  const next: Clip = { ...clone(loc.clip) };
  if (op.captionStyle === null) {
    delete next.captionStyle;
  } else {
    next.captionStyle = clone(op.captionStyle);
  }
  return replaceClipAt(timeline, loc, next);
}

/**
 * Scale a clip's keyframe times so its animation stays locked to the FOOTAGE when
 * its timeline duration changes.
 *
 * Speed is a time stretch. A keyframe 40% of the way through a clip is on a
 * particular moment of the picture, and it should still be on that moment after
 * the clip is played at 2x — which means 40% of the way through the new, shorter
 * span. Leaving the raw times alone (what this used to do) keeps the animation on
 * the same *wall clock* instead, so the punch-in the editor placed on a gesture
 * ends up somewhere else in the shot, and the faster the clip the further it
 * drifts. Premiere and After Effects both stretch keyframes with a time stretch,
 * for the same reason.
 *
 * Deliberately NOT mirrored for a reverse clip: `speed < 0` flips which end of the
 * source plays first, and the duration below already uses the magnitude. Whether a
 * reversed clip's animation should also run backwards is a separate question with
 * a real argument on both sides, and silently deciding it here would be the same
 * class of mistake this function fixes.
 *
 * @param clip - The clip before the speed change.
 * @param newDuration - Its new timeline duration, in seconds.
 */
function scaleKeyframesToDuration(clip: Clip, newDuration: Seconds): Keyframe[] {
  const oldDuration = clip.end - clip.start;
  if (
    clip.keyframes.length === 0 ||
    oldDuration <= EPSILON ||
    newDuration <= EPSILON ||
    Math.abs(newDuration - oldDuration) <= EPSILON
  ) {
    return clone(clip).keyframes;
  }
  const ratio = newDuration / oldDuration;
  return clip.keyframes.map((keyframe) => ({ ...clone(keyframe), time: keyframe.time * ratio }));
}

function applySetClipSpeed(
  timeline: Timeline,
  op: SetClipSpeedOp,
  context?: ApplyContext,
): Timeline {
  const loc = findClip(timeline, op.clipId);
  const speed = op.speed ?? 1;
  if (!Number.isFinite(speed)) {
    throw new OperationError(
      'invalid_speed',
      `set_clip_speed requires a finite speed for clip '${op.clipId}' (got ${op.speed}).`,
    );
  }
  const { clip } = loc;
  const sourceDuration = clip.sourceEnd - clip.sourceStart;
  const next: Clip = { ...clone(clip) };
  // Setting a constant speed clears any ramp: the two express the same thing and
  // a ramp would silently override the rate the user just chose. This is what
  // makes "back to normal speed" actually mean normal.
  delete next.speedRamp;
  // Schema v15 (ADR 0090): 0 is a freeze frame, and there is no duration to
  // derive from a division by zero. The clip keeps the timeline span it had —
  // holding a frame for the length it already occupied is the only answer that
  // does not invent a number, and the UI sets the span explicitly afterwards.
  if (speed !== 0) {
    const fps = gridFps(context);
    const exact = clip.start + sourceDuration / Math.abs(speed);
    next.end = fps === null ? exact : snapRetimedEnd(clip.start, exact, fps);
    // The clip's span changed, so its animation stretches with it.
    next.keyframes = scaleKeyframesToDuration(clip, next.end - next.start);
  }
  // Canonicalize 1x as *absent* (like set_track_flags canonicalizes "off"): a
  // reset lands on a deep-equal timeline to a clip that never had a speed set.
  if (Math.abs(speed - 1) <= EPSILON) delete next.speed;
  else next.speed = speed;
  return replaceClipAt(timeline, loc, next);
}

/**
 * Replace a clip's speed **curve** and re-derive its timeline duration from the
 * integral of the reciprocal rate (schema v15, ADR 0090).
 *
 * Same shape and same inverse strategy as `set_clip_speed` — the op carries the
 * whole ramp, so `invertOperation` returns a `set_clip_speed_ramp` holding the
 * prior one. Nothing here needs a `restore_clips` snapshot because the clip's
 * *source* range is untouched: re-applying the prior ramp deterministically
 * recomputes the prior `end` too.
 *
 * `ramp: null` (or an empty array) clears the curve back to constant speed.
 */
/**
 * Would re-applying this clip's OWN speed land back on its own `end`?
 *
 * Mirrors `applySetClipSpeed`/`applySetClipSpeedRamp`'s duration arithmetic exactly,
 * frame snap included, so the answer is the real one rather than an approximation of it.
 */
function speedInverseIsExact(clip: Clip, fps: number): boolean {
  const sourceDuration = clip.sourceEnd - clip.sourceStart;
  const duration = hasSpeedRamp(clip)
    ? clipTimelineDuration(clip)
    : sourceDuration / Math.abs(clip.speed ?? 1);
  if (duration === null || !Number.isFinite(duration)) return false;
  return snapRetimedEnd(clip.start, clip.start + duration, fps) === clip.end;
}

/**
 * The exact inverse of any speed change — constant or curve (ADR 0090).
 *
 * Shared by `set_clip_speed` and `set_clip_speed_ramp` because the two are one
 * axis: each clears the other, so undoing either has to restore whichever of the
 * two the clip actually had. Two separate inverses would each restore only their
 * own half, and a ramp undone through `set_clip_speed` would come back as a
 * constant rate — a silent loss of the whole curve.
 *
 * **A prior FREEZE inverts through `restore_clips`, not through the same-shape
 * op.** ADR 0046's same-shape inverse works because re-applying the prior speed
 * recomputes the prior `end` deterministically. At `speed === 0` there is no
 * duration to recompute — a held frame's length is set, not derived — so
 * `set_clip_speed(0)` would leave whatever `end` the *undone* speed produced.
 * The track snapshot is the established answer for a lossy op here
 * (`delete_range`, `ripple_delete`, `remove_keyframes` all use it).
 */
function invertSpeedChange(
  timelineBefore: Timeline,
  clipId: string,
  context?: ApplyContext,
): Operation[] {
  const { clip, track } = findClip(timelineBefore, clipId);
  if (clip.speed === 0) {
    return [{ type: 'restore_clips', trackId: track.id, clips: track.clips.map(clone) }];
  }
  // The same-shape inverse is only honest while re-applying the prior rate REPRODUCES
  // the prior `end`. Snapping the retime to the frame grid can break that: a clip whose
  // `end` predates the grid (an old project, a hand-built literal) would come back on a
  // frame boundary it never sat on. Undo is a promise about the FILE, so where the
  // arithmetic cannot prove itself, fall back to the file's own answer — the same rule
  // `move_clip` above applies to its ULP.
  // Only where the grid is actually in play: with no fps the arithmetic is unchanged
  // from before this rule existed, and re-deciding those inverses would be a silent
  // behaviour change on every timeline-only caller.
  const fps = gridFps(context);
  if (fps !== null && !speedInverseIsExact(clip, fps)) return [restoreFor(track)];
  if (hasSpeedRamp(clip)) {
    // `hasSpeedRamp` above already guarantees a non-empty array.
    return [{ type: 'set_clip_speed_ramp', clipId, ramp: clip.speedRamp!.map(clone) }];
  }
  return [
    { type: 'set_clip_speed_ramp', clipId, ramp: null },
    { type: 'set_clip_speed', clipId, speed: clip.speed ?? null },
  ];
}

/**
 * The source seconds a fitted (keepDuration) ramp consumes over `slot` timeline seconds:
 * the `s` where `integrateRate(points, 0, s) === slot`.
 *
 * The solve runs along the curve the model wrote, to its LAST point or the clip's current
 * span, whichever is later; only past both is the rate held, since only there is
 * `rateAt` constant. Holding it from the current span instead (as this used to) is wrong
 * whenever the curve keeps changing past that span: harness run 11 (2026-09-29) ramped a
 * 1.9 s slot from 2.5x down to 0.5x at source 2.5 s, the fit held the 0.98x it read at
 * 1.9 s, overshot to 2.61 s of source, and the op was refused because that source now
 * plays for 2.24 s at the curve's real, slower rates.
 *
 * @param points - The new ramp (validated positive rates, any order).
 * @param slot - Timeline seconds the clip keeps.
 * @param span - The clip's current source span, the minimum horizon to bisect over.
 * @returns Clip-relative source seconds the curve plays in exactly `slot`.
 */
function fittedSourceSpan(points: readonly SpeedPoint[], slot: Seconds, span: Seconds): Seconds {
  const lastPoint = normalizeRamp(points).at(-1)?.sourceTime ?? 0;
  const horizon = Math.max(span, lastPoint);
  const whole = integrateRate(points, 0, horizon);
  if (whole >= slot) return sourceTimeAt(points, 0, slot, horizon);
  return horizon + (slot - whole) * rateAt(points, horizon);
}

function applySetClipSpeedRamp(
  timeline: Timeline,
  op: SetClipSpeedRampOp,
  context?: ApplyContext,
): Timeline {
  const loc = findClip(timeline, op.clipId);
  const { clip } = loc;
  const points = op.ramp ?? [];
  for (const point of points) {
    // Defensive re-validation, matching `set_clip_crop`'s precedent: the patch
    // validator is the primary gate, but apply never trusts an unvalidated shape
    // reaching it directly. A non-positive rate is the one that matters — it makes
    // the integral divergent or the mapping non-invertible, so it must never reach
    // the render.
    const parsed = SpeedPointSchema.safeParse(point);
    if (!parsed.success) {
      throw new OperationError(
        'invalid_speed',
        `set_clip_speed_ramp received an invalid point for clip '${op.clipId}': ${parsed.error.message}`,
      );
    }
  }
  const next: Clip = { ...clone(clip) };
  if (points.length === 0) {
    delete next.speedRamp;
  } else {
    next.speedRamp = points.map(clone);
    // A ramp overrides the constant rate entirely; leaving a stale `speed` behind
    // would make the clip's stored data claim two different rates.
    delete next.speed;
  }
  if (op.keepDuration === true && points.length > 0) {
    // Fit the curve into the slot the clip already occupies (see the op's doc). The
    // source span becomes whatever the curve consumes over the current length, solved
    // along the whole written curve (`fittedSourceSpan`). `end` and `keyframes` are
    // untouched — nothing about the clip's timeline extent changed.
    const consumed = fittedSourceSpan(
      points,
      clip.end - clip.start,
      clip.sourceEnd - clip.sourceStart,
    );
    next.sourceEnd = clip.sourceStart + consumed;
    // The fit decides the span, so the model cannot know it when it writes the points: a
    // slow-motion curve consumes less source than the slot is long, and a point written at
    // the slot's length lands past it. Harness run 4 (2026-09-28) had 7 of 12 ramps refused
    // "has a speed-ramp point at source time 3s, outside its 2.68s source range", each retry
    // chasing a span its own points moved. Points past the fitted span are never played,
    // and the fit above never read them, so they are cut exactly as a split cuts a piece:
    // one point at the span carrying the rate the curve had there.
    next.speedRamp = rebaseSpeedRamp({ ...next, speedRamp: points.map(clone) }, 0, consumed);
    return replaceClipAt(timeline, loc, next);
  }
  const duration = clipTimelineDuration(next);
  if (duration !== null) {
    const fps = gridFps(context);
    const exact = clip.start + duration;
    next.end = fps === null ? exact : snapRetimedEnd(clip.start, exact, fps);
    // Same rule as a constant speed: a ramp is a time stretch too.
    next.keyframes = scaleKeyframesToDuration(clip, next.end - next.start);
  }
  return replaceClipAt(timeline, loc, next);
}

function applySetClipCrop(timeline: Timeline, op: SetClipCropOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.crop !== null) {
    // Defensive re-validation (PRD §8.5 "validate before apply"): the patch
    // validator is the primary gate, but apply never trusts an unvalidated shape
    // reaching it directly (e.g. a hand-built op in a test or a future caller).
    // This also catches out-of-bounds/zero/negative rects via `CropRectSchema`'s
    // own `.refine()`s (right/bottom edge <= 1, positive width/height).
    const parsed = CropRectSchema.safeParse(op.crop);
    if (!parsed.success) {
      throw new OperationError(
        'invalid_crop',
        `set_clip_crop received an invalid crop rect for clip '${op.clipId}': ${parsed.error.message}`,
      );
    }
  }
  const next: Clip = { ...clone(loc.clip) };
  if (op.crop === null) {
    delete next.crop;
  } else {
    next.crop = clone(op.crop);
  }
  return replaceClipAt(timeline, loc, next);
}

function applySetClipBlendMode(timeline: Timeline, op: SetClipBlendModeOp): Timeline {
  const loc = findClip(timeline, op.clipId);
  if (op.blendMode !== null) {
    // Defensive re-validation (PRD §8.5 "validate before apply"): the patch
    // validator is the primary gate, but apply never trusts an unvalidated shape
    // reaching it directly (e.g. a hand-built op in a test or a future caller).
    const parsed = BlendModeSchema.safeParse(op.blendMode);
    if (!parsed.success) {
      throw new OperationError(
        'invalid_blend_mode',
        `set_clip_blend_mode received an invalid blend mode for clip '${op.clipId}': ${parsed.error.message}`,
      );
    }
  }
  const next: Clip = { ...clone(loc.clip) };
  // Canonicalize 'normal' (and null) as *absent* (like set_clip_speed
  // canonicalizes 1x): a reset lands on a deep-equal timeline to a clip that
  // never had a blend mode set.
  if (op.blendMode === null || op.blendMode === 'normal') delete next.blendMode;
  else next.blendMode = op.blendMode;
  return replaceClipAt(timeline, loc, next);
}

function replaceClipAt(timeline: Timeline, loc: ClipLocation, next: Clip): Timeline {
  const clips = loc.track.clips.slice();
  clips[loc.clipIndex] = next;
  return withTrackClips(timeline, loc.trackIndex, clips);
}

function assertPositiveRange(start: Seconds, end: Seconds, label: string): void {
  if (end - start <= EPSILON) {
    throw new OperationError(
      'invalid_range',
      `${label}: end must be greater than start (${start} → ${end})`,
    );
  }
}

// ---------------------------------------------------------------------------
// invert
// ---------------------------------------------------------------------------

/**
 * Compute the operation(s) that undo `op` against `timelineBefore` (the state
 * the operation was/will be applied to). See the module header for the design.
 *
 * @param timelineBefore - The timeline state before `op` is applied.
 * @param op - The operation to invert.
 * @returns Operations that, applied in order, restore `timelineBefore`.
 * @throws {OperationError} when `op` references entities missing from `timelineBefore`.
 */
export function invertOperation(
  timelineBefore: Timeline,
  op: Operation,
  context?: ApplyContext,
): Operation[] {
  switch (op.type) {
    case 'trim_clip': {
      const { clip, track } = findClip(timelineBefore, op.clipId);
      // An ANIMATED clip inverts by restoring the track, not by trimming back.
      //
      // A head trim re-bases keyframes and resamples the curve at the new start
      // (see `rebaseKeyframes`), which is deliberately lossy: the points that fell
      // off the front are replaced by one carrying their combined effect. Trimming
      // back out cannot invent them again, so the same-shape inverse would return a
      // clip that looks right and no longer holds the animation it had. The file's
      // own rule for an inverse that cannot be exact is `restore_clips`, and the
      // cost is paid only by clips that actually carry keyframes.
      // Effect keyframes are re-based the same lossy way since MK1.5.
      if (clip.keyframes.length > 0 || clip.effects.some((effect) => effect.keyframes.length > 0)) {
        return [restoreFor(track)];
      }
      return [{ type: 'trim_clip', clipId: op.clipId, start: clip.start, end: clip.end }];
    }
    case 'set_clip_source_range': {
      const { clip } = findClip(timelineBefore, op.clipId);
      return [
        {
          type: 'set_clip_source_range',
          clipId: op.clipId,
          sourceStart: clip.sourceStart,
          sourceEnd: clip.sourceEnd,
        },
      ];
    }
    case 'set_clip_media': {
      const { clip } = findClip(timelineBefore, op.clipId);
      return [
        {
          type: 'set_clip_media',
          clipId: clip.id,
          assetId: clip.assetId,
          sourceStart: clip.sourceStart,
          sourceEnd: clip.sourceEnd,
        },
      ];
    }
    case 'move_clip': {
      const { clip, track } = findClip(timelineBefore, op.clipId);
      // A MOVE IS NOT ALWAYS EXACTLY REVERSIBLE, and the same-shape inverse cannot say so.
      //
      // `applyMove` places the clip at `toStart` and recomputes its end as
      // `toStart + (end - start)`. In binary floating point `(toStart + d) - toStart` is
      // not always `d`: a 8.033333333333333s clip moved to 48s comes back 1 ULP shorter,
      // and moving it home restores `start` exactly and `end` to 8.033333333333331.
      //
      // Nothing about the picture changes — both values quantize to the same frame — but
      // undo is a promise about the FILE, and the golden case `reorder-last-first` failed
      // on exactly this, at `$.timeline.tracks[0].clips[1].end`, after the run moved one
      // clip four times. Four moves, four chances to shed a ULP.
      //
      // So: keep the cheap same-shape inverse when the arithmetic proves it exact, and
      // fall back to the file's own answer for an inverse that cannot be
      // (`restore_clips`) when it does not. A cross-track move restores both tracks —
      // the source, to put the clip back, and the destination, to take it away.
      const moved = op.toStart + (clip.end - clip.start);
      const exact = clip.start + (moved - op.toStart) === clip.end;
      if (exact) {
        return [
          { type: 'move_clip', clipId: op.clipId, toTrackId: clip.trackId, toStart: clip.start },
        ];
      }
      if (track.id === op.toTrackId) return [restoreFor(track)];
      return [restoreFor(findTrack(timelineBefore, op.toTrackId).track), restoreFor(track)];
    }
    case 'reorder_clips': {
      // The whole clip array is rewritten, so the array itself is the only honest
      // inverse — and it is cheap for exactly the same reason.
      return [restoreFor(findTrack(timelineBefore, op.trackId).track)];
    }
    case 'set_track_flags': {
      // Same-shape inverse: restore the prior value of exactly the flags this op
      // touched (treating an absent flag as its `false` default).
      const { track } = findTrack(timelineBefore, op.trackId);
      return [
        {
          type: 'set_track_flags',
          trackId: op.trackId,
          ...(op.locked !== undefined ? { locked: track.locked ?? false } : {}),
          ...(op.hidden !== undefined ? { hidden: track.hidden ?? false } : {}),
          ...(op.muted !== undefined ? { muted: track.muted ?? false } : {}),
          // `?? null` is the whole inverse: a track that had no role gets an explicit
          // clear, so undoing a label removes it rather than leaving it behind.
          ...(op.role !== undefined ? { role: track.role ?? null } : {}),
        },
      ];
    }
    // Single-track ops → restore that track's prior clip snapshot.
    case 'split_clip':
    case 'add_keyframes':
    case 'remove_keyframes':
    case 'apply_color_grade':
    case 'set_effect_params':
    case 'set_clip_edge_style':
    case 'remove_clip_effect':
    case 'adjust_audio':
    case 'track_object':
      return [restoreFor(findClip(timelineBefore, op.clipId).track)];
    case 'add_mask':
    case 'add_effect_layer_mask':
    case 'remove_mask':
    case 'update_mask':
    case 'set_mask_path':
    case 'add_mask_keyframe':
    case 'remove_mask_keyframe':
    case 'move_mask_keyframe':
    case 'insert_mask_vertex':
    case 'remove_mask_vertex':
    case 'reorder_masks':
    case 'set_mask_target':
    case 'apply_mask_tracking':
    case 'clear_mask_tracking':
    case 'use_track':
    case 'set_mask_space':
    case 'review_mask':
    case 'paste_masks':
    case 'add_text_behind_subject':
    case 'save_mask_preset':
    case 'remove_mask_preset':
    case 'restore_mask_presets':
    case 'restore_masks':
      // Mask stacks invert through their own module: exact same-shape inverses where they
      // exist, a `restore_masks` snapshot where they cannot (ADR 0178).
      return invertMaskOperation(timelineBefore, op) as Operation[];
    case 'add_transition':
      return [restoreFor(findClip(timelineBefore, op.toClipId).track)];
    case 'add_layer_transition':
      return [restoreFor(findClip(timelineBefore, op.clipId).track)];
    case 'add_layer':
      // Undo an insert by removing the layer it created.
      return [{ type: 'remove_layer', layerId: op.layerId }];
    case 'remove_layer': {
      // Lossless: re-insert the removed layer at its prior z-order with its clips
      // AND its effect layers.
      //
      // `add_layer` cannot carry effect layers (it predates them and adding a
      // field would change its shape for every caller), so the effects are
      // restored by replaying an `add_effect_layer` per layer after the track
      // exists again. Without this, deleting an effect lane and undoing it
      // silently dropped every effect on it — the track came back empty.
      const { track, index } = findTrack(timelineBefore, op.layerId);
      return [
        {
          type: 'add_layer',
          layerId: track.id,
          layerType: track.type,
          atIndex: index,
          clips: track.clips.map(clone),
          // Without this, deleting a music layer and undoing it brought the
          // track back unlabelled, and `duck_roles` quietly stopped finding it.
          ...(track.role === undefined ? {} : { role: track.role }),
        },
        ...effectLayersOf(track).map((layer): AddEffectLayerOp => ({
          type: 'add_effect_layer',
          trackId: track.id,
          layer: clone(layer),
        })),
      ];
    }
    case 'add_effect_layer':
      // Undo an add by removing exactly the layer it created.
      return [{ type: 'remove_effect_layer', layerId: op.layer.id }];
    case 'remove_effect_layer': {
      // Lossless: put the whole layer back on the track it came from.
      const { track, layer } = findEffectLayer(timelineBefore, op.layerId);
      return [{ type: 'add_effect_layer', trackId: track.id, layer: clone(layer) }];
    }
    case 'move_effect_layer': {
      // Same-shape inverse: move back to the prior start, naming the prior track
      // explicitly so a cross-track move returns to the lane it left.
      const { track, layer } = findEffectLayer(timelineBefore, op.layerId);
      return [
        {
          type: 'move_effect_layer',
          layerId: op.layerId,
          toStart: layer.start,
          toTrackId: track.id,
        },
      ];
    }
    case 'trim_effect_layer': {
      const { layer } = findEffectLayer(timelineBefore, op.layerId);
      return [
        { type: 'trim_effect_layer', layerId: op.layerId, start: layer.start, end: layer.end },
      ];
    }
    case 'set_effect_layer_params': {
      // Wholesale restore, NOT a same-shape inverse: the forward op merges
      // partially, so a params bag carrying the old values would merge back over
      // the new ones and leave any newly-introduced key in place. See
      // `RestoreEffectLayerOp`.
      const { track, layer } = findEffectLayer(timelineBefore, op.layerId);
      return [{ type: 'restore_effect_layer', trackId: track.id, layer: clone(layer) }];
    }
    case 'set_effect_layer_enabled': {
      const { layer } = findEffectLayer(timelineBefore, op.layerId);
      return [
        {
          type: 'set_effect_layer_enabled',
          layerId: op.layerId,
          disabled: layer.disabled ?? false,
        },
      ];
    }
    case 'move_layer': {
      // Same-shape inverse: move the layer back to the index it occupied before.
      const { index } = findTrack(timelineBefore, op.layerId);
      return [{ type: 'move_layer', layerId: op.layerId, toIndex: index }];
    }
    case 'set_caption_style': {
      // Same-shape inverse: restore the clip's prior style wholesale (`null` when
      // it had none), exactly like `set_track_flags` restores its prior flags.
      const { clip } = findClip(timelineBefore, op.clipId);
      return [
        { type: 'set_caption_style', clipId: op.clipId, captionStyle: clip.captionStyle ?? null },
      ];
    }
    case 'set_track_caption_style': {
      // Same-shape inverse: restore the track's prior caption default (`null` when
      // it had none). This is what makes a track-wide restyle — one operation
      // affecting every cue — a single undo.
      const { track } = findTrack(timelineBefore, op.trackId);
      return [
        {
          type: 'set_track_caption_style',
          trackId: op.trackId,
          captionStyle: track.captionStyle ?? null,
        },
      ];
    }
    case 'set_caption_cue': {
      // Same-shape inverse: restore the clip's prior cue (`null` when it had
      // none, which restores the transcript-derived fallback). An edited caption
      // is therefore undoable like any other manual edit.
      const { clip } = findClip(timelineBefore, op.clipId);
      return [{ type: 'set_caption_cue', clipId: op.clipId, captionCue: clip.captionCue ?? null }];
    }
    case 'set_clip_speed':
    case 'set_clip_speed_ramp': {
      // Same reasoning as `trim_clip`: a speed change scales keyframe times by
      // `newDuration / oldDuration`, and scaling back by the reciprocal is not
      // exact in floating point — the times drift a little on every undo, and the
      // drift accumulates over repeated speed edits. Restoring the track is exact.
      const { clip, track } = findClip(timelineBefore, op.clipId);
      if (clip.keyframes.length > 0) return [restoreFor(track)];
      // A fitted ramp moved the SOURCE out point, which no same-shape speed op can put
      // back: re-applying the prior rate recomputes `end` from the new range, not the
      // old. The snapshot is exact.
      if (op.type === 'set_clip_speed_ramp' && op.keepDuration === true) return [restoreFor(track)];
      return invertSpeedChange(timelineBefore, op.clipId, context);
    }
    case 'set_clip_crop': {
      // Same-shape inverse: restore the clip's prior crop wholesale (`null`
      // when it had none), exactly like `set_caption_style`/`set_clip_speed`.
      const { clip } = findClip(timelineBefore, op.clipId);
      return [{ type: 'set_clip_crop', clipId: op.clipId, crop: clip.crop ?? null }];
    }
    case 'set_clip_blend_mode': {
      // Same-shape inverse: restore the clip's prior blend mode wholesale
      // (`null` when it had none/'normal'), exactly like `set_clip_crop`/
      // `set_clip_speed`.
      const { clip } = findClip(timelineBefore, op.clipId);
      return [
        { type: 'set_clip_blend_mode', clipId: op.clipId, blendMode: clip.blendMode ?? null },
      ];
    }
    case 'delete_range':
    case 'ripple_delete':
    case 'add_clip':
    case 'add_text_overlay':
    case 'add_shape':
    case 'add_caption_layer':
    case 'restore_clips':
      return [restoreFor(findTrack(timelineBefore, op.trackId).track)];
    case 'restore_effect_layer': {
      // Self-inverse in shape: snapshot the layer as it stands now, so redoing a
      // restore is itself undoable (history replays both directions).
      const { track, layer } = findEffectLayer(timelineBefore, op.layer.id);
      return [{ type: 'restore_effect_layer', trackId: track.id, layer: clone(layer) }];
    }
  }
}

const restoreFor = (track: Track): RestoreClipsOp => ({
  type: 'restore_clips',
  trackId: track.id,
  clips: track.clips.map(clone),
});
