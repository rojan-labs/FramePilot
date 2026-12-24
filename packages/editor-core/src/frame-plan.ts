/**
 * What one exported frame is made of, derived from the timeline alone (PX1.2).
 *
 * The TypeScript twin of `engine/python/framepilot_engine/render/frame_plan.py`, which the
 * render compiler consumes. The export is the truth, so this module describes what
 * `compile_timeline` composites — including its quirks — rather than what a preview would
 * find convenient: layers back to front in TRACK order (text and captions included, not
 * painted on top), hidden tracks dropped, transition under-layers borrowed from the
 * neighbour's handle, the exact source time MoviePy reads for constant speed, freezes,
 * reverse and speed ramps, and the placement arithmetic of `_place_video_clip`.
 *
 * `tests/fixtures/frame-plan/*.json` holds plans the engine wrote; `frame-plan.test.ts`
 * requires this function to reproduce them field by field
 * (`plan/background-removal-ai/09-PREVIEW-EXPORT-PARITY.md`, PX1.3). Change both sides
 * together and regenerate with `pnpm frame-plan:vectors`.
 *
 * Pure: no DOM, no decoding, no mutation. Raster sizes of text/captions (font metrics) and
 * integer rounding of resized frames are pixel concerns for the PX4 oracle, not the plan.
 */
import {
  EDGE_STYLE_EFFECT_TYPE,
  EDGE_STYLE_KINDS,
  activeEffectLayersAt,
  clampEdgeStyleParams,
  edgeStyleParamsIssue,
  type Asset,
  type EdgeStyleKind,
  type Clip,
  type Effect,
  type EffectLayer,
  type Keyframe,
  type MaskLayer,
  masksOf,
  revealedCharacters,
  type Timeline,
  type Track,
  type TranscriptWord,
} from '@framepilot/timeline-schema';
import { getTransition } from '@framepilot/timeline-schema/transition-catalog';
import { TRANSITION_EXIT_BY_MASK } from '@framepilot/timeline-schema/transition-params';
import { resolveCaptionCue } from './captions/cue.js';
import { COLOR_GRADE_EFFECT_TYPE, gradesInDrawOrder } from './clip-grades.js';
import { assetDisplaySize } from './mask-geometry.js';
import { applyEasing, evaluateSortedCurve } from './keyframes.js';
import {
  clipRenderKind,
  isDrawnClipKind,
  syntheticClipKind,
  type ClipRenderKind,
} from './synthetic-assets.js';
import { shapeBounds, shapeClipParams, type ShapeBounds } from './shape-geometry.js';
import { hasSpeedRamp, rateAt, sourceTimeAt } from './speed-curve.js';
import {
  readAlignment,
  TRANSITION_EFFECT_TYPE,
  TRANSITION_OUT_EFFECT_TYPE,
  transitionWindow,
  type TransitionAlignment,
} from './transitions.js';

// ---------------------------------------------------------------------------
// Plan shape (JSON-identical to `FramePlan.to_json()` in the engine)
// ---------------------------------------------------------------------------

export type FramePlanLayerKind = 'picture' | 'text' | 'caption' | 'solid' | 'shape';
export type FramePlanLayerRole = 'clip' | 'underlay';

export interface FramePlanSource {
  readonly assetId: string;
  readonly assetKind: 'video' | 'image';
  /** Source seconds MoviePy reads; `null` for a still, or when the mapping needs an unknown fps/duration. */
  readonly time: number | null;
  /** `int(fps * time + 1e-5)` — the frame MoviePy's ffmpeg reader decodes; `null` without a probed fps. */
  readonly frame: number | null;
}

export interface FramePlanGeometry {
  readonly baseScale: number;
  /** `baseScale` × authored scale × a geometry transition's zoom. */
  readonly scale: number;
  /** Where the layer's centre lands, in frame pixels. */
  readonly anchorX: number;
  readonly anchorY: number;
  /** Degrees, as authored. */
  readonly rotation: number;
  /** Top-left and displayed size; `null` for text/captions (raster size is a pixel concern). */
  readonly left: number | null;
  readonly top: number | null;
  readonly width: number | null;
  readonly height: number | null;
  /**
   * The clip's non-uniform stretch (`scaleX`/`scaleY` keyframes) on top of `scale`: the layer's
   * horizontal scale is `scale * stretchX`, its vertical `scale * stretchY`, applied in the
   * layer's own axes before rotation. Present only when the layer is stretched, so plans of
   * unstretched layers are unchanged; absent means 1.
   */
  readonly stretchX?: number;
  readonly stretchY?: number;
}

export interface FramePlanTransition {
  readonly role: 'in' | 'out';
  readonly kind: string;
  /** `legacy` = the pre-catalog envelope path; `catalog` = the per-frame transition passes. */
  readonly path: 'legacy' | 'catalog';
  /** The catalog render kind (`''` on the legacy path). */
  readonly renderKind: string;
  readonly progress: number;
  readonly eased: number;
  /**
   * A layer's exit whose kind is not a closing mask (plan/elements EL7): the renderers play the
   * kind's entrance backwards in time, so a slide leaves the way it came; `eased` is then the
   * entrance's, at `1 - progress`. Present only when true, so plans without such an exit are
   * unchanged.
   */
  readonly reversed?: true;
}

export interface FramePlanLayer {
  readonly kind: FramePlanLayerKind;
  readonly role: FramePlanLayerRole;
  readonly trackId: string;
  readonly clipId: string | null;
  /** For an under-layer: the clip whose transition it sits under. */
  readonly forClipId: string | null;
  /** Seconds since the layer was placed. */
  readonly localTime: number;
  readonly source: FramePlanSource | null;
  readonly text: string | null;
  readonly crop: { x: number; y: number; width: number; height: number } | null;
  readonly geometry: FramePlanGeometry | null;
  readonly opacity: number;
  readonly blendMode: string;
  /** Per-clip picture effects in the order the export applies them (grade, LUT, blur). */
  readonly effects: readonly { type: string; params: Record<string, unknown> }[];
  /**
   * The clip's enabled mask stack (schema v22, ADR 0178), top first, and the ASSET source
   * second it is evaluated at; `null` when nothing is masked. The stack is referenced by
   * mask id (geometry stays on the clip), so the plan carries order, kind, mode, target and
   * feather model — what decides which pass draws it — without copying the geometry.
   */
  readonly mask: FramePlanMaskStack | null;
  readonly transitions: readonly FramePlanTransition[];
  /**
   * MK8.2: the layer is another clip's track matte — rendered for that clip's `layer` mask and
   * never composited itself (Premiere's Track Matte Key and CapCut's text-as-mask both hide the
   * matte). Present only when true, so plans without a track matte are unchanged.
   */
  readonly matteOnly?: true;
  /**
   * MK9.2: the clip's cut-out edge styles (outline, glow, shadow), bottom first, with clamped
   * params. Present only when the clip has one, so plans without edge styles are unchanged.
   */
  readonly edgeStyles?: readonly FramePlanEdgeStyle[];
  /**
   * Shapes (schema v25): the frame-pixel rectangle the engine's raster covers, before the clip's
   * transform. Present only on `shape` layers, so other plans are unchanged.
   */
  readonly shape?: ShapeBounds;
  /**
   * Text overlays with a typewriter reveal (schema v28, #152): how many of the text's characters
   * are on screen. Present only while it is still typing: from the last character on, and for
   * every other text, the layer is the finished text and its plan is unchanged.
   */
  readonly revealedCharacters?: number;
}

/** One cut-out edge style as the renderers read it (`render/edge_styles.py`). */
export interface FramePlanEdgeStyle {
  readonly kind: EdgeStyleKind;
  readonly params: Readonly<Record<string, number>>;
}

export interface FramePlanMaskLayer {
  readonly id: string;
  readonly kind: MaskLayer['kind'];
  readonly mode: MaskLayer['mode'];
  readonly invert: boolean;
  readonly space: MaskLayer['space'];
  readonly featherModel: MaskLayer['featherModel'];
  readonly target: { kind: 'alpha' } | { kind: 'effect'; effectId: string };
  /** Matte layers only: the artifact, read at the picture's own decoded source frame (BR2). */
  readonly matte?: {
    readonly artifactKey: string;
    readonly sourceFrame: number | null;
    /**
     * Under-layers only (`MATTE_HOLD_NEAREST`, #161): an artifact that does not hold
     * `sourceFrame` is read at the nearest frame it does hold. Mattes are made with a handle the
     * transition plays into (`sourceRangeWithHandles`), and those frames are read exactly. The
     * hold answers past the handle: a shot sped up, or a transition lengthened, after its matte
     * was made. It is exact for a subject that stays still and an approximation for one that
     * moves. Absent on a clip's own layer, where a missing frame is never answered with another.
     */
    readonly outsideArtifact?: 'hold-nearest';
  };
  /** Track matte layers only (MK8.2): the clip or track it reads, and which channel. */
  readonly layer?: {
    readonly source: { kind: 'clip'; clipId: string } | { kind: 'track'; trackId: string };
    readonly channel: 'alpha' | 'luma' | 'inverted-alpha' | 'inverted-luma';
  };
}

export interface FramePlanMaskStack {
  /** Asset source seconds the stack is evaluated at (the continuous speed-stage clock). */
  readonly sourceTime: number;
  /** Enabled masks, top first. */
  readonly layers: readonly FramePlanMaskLayer[];
}

/** An effect layer's enabled frame-space mask stack at this instant (MK5.2). */
export interface FramePlanLayerMaskStack {
  /** Seconds from the layer's `start`: an adjustment lane's masks run on their own clock. */
  readonly localTime: number;
  /** Enabled masks, top first. Geometry is in output-frame pixels, so there is no crop. */
  readonly layers: readonly {
    readonly id: string;
    readonly kind: MaskLayer['kind'];
    readonly mode: MaskLayer['mode'];
    readonly invert: boolean;
    readonly featherModel: MaskLayer['featherModel'];
  }[];
}

export interface FramePlanFrameEffect {
  readonly trackId: string;
  readonly layerId: string;
  readonly kind: string;
  readonly effectId: string;
  readonly params: Record<string, number>;
  readonly intensity: number;
  /** Absent when the adjustment covers the whole frame. */
  readonly mask?: FramePlanLayerMaskStack;
}

export interface FramePlan {
  readonly time: number;
  readonly width: number;
  readonly height: number;
  readonly background: readonly [number, number, number];
  /** Back to front. */
  readonly layers: readonly FramePlanLayer[];
  /** Effect layers applied to the finished frame, in apply order. */
  readonly frameEffects: readonly FramePlanFrameEffect[];
}

export interface FramePlanOptions {
  /** Whether the export burns caption tracks in. Default `false`, as the export's. */
  readonly burnCaptions?: boolean;
  /** Probed source frame rate per asset id: frame numbers and reverse playback need it. */
  readonly sourceFps?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  /**
   * Variable-frame-rate sources only: each frame's pts in seconds from the first frame, ascending.
   * Their frame numbers follow the export's pts-exact reader (`render/pts_reader.py`).
   */
  readonly sourceFrameTimes?:
    ReadonlyMap<string, readonly number[]> | Readonly<Record<string, readonly number[]>>;
  /** Project transcript, for caption clips without their own cue. */
  readonly transcript?: readonly TranscriptWord[];
  /**
   * The project's frame, which keyframed `x`/`y` are authored in (`authored_offset_scale`).
   * Planning at another `resolution` (a smaller canvas, a review render) converts them to that
   * frame's pixels so the plan is the project-size plan scaled. Defaults to `resolution`.
   */
  readonly projectResolution?: { readonly width: number; readonly height: number };
}

/** A frame plan could not be derived. */
export class FramePlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FramePlanError';
  }
}

// ---------------------------------------------------------------------------
// Constants mirrored from the engine
// ---------------------------------------------------------------------------

/** How close two clips must sit to count as one cut (ADR 0146). */
export const CUT_ADJACENCY_TOLERANCE = 1e-3;
/** How much of a neighbour's handle an under-layer may borrow, as a multiple of the ramp. */
export const UNDERLAY_HANDLE_SLACK = 1.05;
/** MoviePy's frame-number nudge: `int(fps * t + 1e-5)`. */
export const FRAME_NUMBER_EPSILON = 0.00001;
/** Slack when matching a source time to a variable-rate frame's pts (`FRAME_PTS_EPSILON`). */
export const FRAME_PTS_EPSILON = 1e-6;
/** The export composites on black. */
export const FRAME_PLAN_BACKGROUND: readonly [number, number, number] = [0, 0, 0];
/** Per-clip picture effects the export applies, in order (`frame_plan.PICTURE_EFFECT_ORDER`). */
const PICTURE_EFFECT_ORDER = ['color_grade', 'lut', 'blur'] as const;

const LEGACY_KINDS = new Set([
  'cut',
  'fade',
  'cross-dissolve',
  'push',
  'slide',
  'zoom',
  'blur',
  'wipe',
]);
const OPACITY_KINDS = new Set(['fade', 'cross-dissolve']);
const GEOMETRY_KINDS = new Set(['push', 'zoom', 'slide']);
const ZOOM_FROM = 1.6;
const DEFAULT_DIRECTIONS: Readonly<Record<string, string>> = {
  push: 'left',
  slide: 'up',
  wipe: 'right',
  zoom: 'in',
};
const DIRECTIONS_BY_KIND: Readonly<Record<string, readonly string[]>> = {
  push: ['left', 'right', 'up', 'down'],
  slide: ['left', 'right', 'up', 'down'],
  wipe: ['left', 'right', 'up', 'down'],
  zoom: ['in', 'out'],
};
const TRAVEL: Readonly<Record<string, readonly [number, number]>> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

// ---------------------------------------------------------------------------
// Transition resolution (mirrors render/transitions.py)
// ---------------------------------------------------------------------------

interface ResolvedTransition {
  readonly kind: string;
  readonly duration: number;
  readonly direction: string;
  readonly intensity: number;
  readonly easing: string;
  readonly alignment: TransitionAlignment;
  readonly renderKind: string;
  readonly isCut: boolean;
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/** Python's `float(value)` with a fallback for anything unconvertible or non-finite. */
function asFloat(value: unknown, fallback: number): number {
  let coerced: number;
  if (typeof value === 'boolean') coerced = value ? 1 : 0;
  else if (typeof value === 'number') coerced = value;
  else if (typeof value === 'string' && value.trim() !== '') coerced = Number(value);
  else return fallback;
  return Number.isFinite(coerced) ? coerced : fallback;
}

function paramOr(
  params: Readonly<Record<string, unknown>>,
  key: string,
  fallback: unknown,
): unknown {
  return Object.prototype.hasOwnProperty.call(params, key) ? params[key] : fallback;
}

function effectOfType(clip: Clip, type: string): Effect | undefined {
  return clip.effects.find((effect) => effect.type === type);
}

/** `transition_from_clip`: the pre-catalog parse of the incoming effect. */
function legacyParse(clip: Clip): ResolvedTransition | null {
  const effect = effectOfType(clip, TRANSITION_EFFECT_TYPE);
  if (effect === undefined) return null;
  const params = effect.params;
  return {
    kind: String(paramOr(params, 'kind', 'cut')),
    duration: asFloat(paramOr(params, 'durationSeconds', 0.5), 0),
    direction: String(paramOr(params, 'direction', '')),
    intensity: clamp01(asFloat(paramOr(params, 'intensity', 1), 1)),
    easing: String(paramOr(params, 'easing', 'linear')),
    alignment: 'start',
    renderKind: '',
    isCut: false,
  };
}

/** `resolve_transition`: stored params read against the catalog. */
function catalogResolve(params: Readonly<Record<string, unknown>>): ResolvedTransition | null {
  const kind = String(paramOr(params, 'kind', 'cross-dissolve'));
  const entry = getTransition(kind);
  if (entry === undefined) return null;
  const defaultIntensity = entry.intensity ?? 1;
  const entryEasing = entry.easing !== undefined && entry.easing !== '' ? entry.easing : 'linear';
  return {
    kind,
    duration: Math.max(0, asFloat(paramOr(params, 'durationSeconds', entry.defaultDuration), 0)),
    direction: '',
    intensity: clamp01(asFloat(paramOr(params, 'intensity', defaultIntensity), defaultIntensity)),
    easing: String(paramOr(params, 'easing', entryEasing)),
    alignment: readAlignment(params),
    renderKind: entry.renderKind,
    isCut: entry.isCut === true || Boolean(params.disabled),
  };
}

function resolveFromClip(clip: Clip, role: 'in' | 'out'): ResolvedTransition | null {
  const effect = effectOfType(
    clip,
    role === 'in' ? TRANSITION_EFFECT_TYPE : TRANSITION_OUT_EFFECT_TYPE,
  );
  return effect === undefined ? null : catalogResolve(effect.params);
}

function usesLegacyTransitionPath(clip: Clip): boolean {
  const effect = effectOfType(clip, TRANSITION_EFFECT_TYPE);
  if (effect === undefined || effect.params.disabled === true) return false;
  const kind = String(paramOr(effect.params, 'kind', ''));
  return LEGACY_KINDS.has(kind) && readAlignment(effect.params) === 'start';
}

function legacyTransition(clip: Clip): ResolvedTransition | null {
  return usesLegacyTransitionPath(clip) ? legacyParse(clip) : null;
}

function resolvedDirection(tr: ResolvedTransition): string {
  const allowed = DIRECTIONS_BY_KIND[tr.kind] ?? [];
  if (allowed.includes(tr.direction)) return tr.direction;
  return DEFAULT_DIRECTIONS[tr.kind] ?? '';
}

function linearProgress(t: number, duration: number): number {
  if (duration <= 0) return 1;
  if (t <= 0) return 0;
  if (t >= duration) return 1;
  return t / duration;
}

function easedProgress(tr: ResolvedTransition, t: number): number {
  return applyEasing(tr.easing, linearProgress(t, tr.duration));
}

function transitionOpacityAt(tr: ResolvedTransition, t: number): number {
  if (!OPACITY_KINDS.has(tr.kind)) return 1;
  const floor = 1 - tr.intensity;
  return floor + (1 - floor) * easedProgress(tr, t);
}

function transitionScaleAt(tr: ResolvedTransition, t: number): number {
  if (tr.kind !== 'zoom') return 1;
  const magnitude = 1 + (ZOOM_FROM - 1) * tr.intensity;
  const start = resolvedDirection(tr) === 'out' ? 1 / magnitude : magnitude;
  return start + (1 - start) * easedProgress(tr, t);
}

function transitionOffsetAt(
  tr: ResolvedTransition,
  t: number,
  frameWidth: number,
  frameHeight: number,
): readonly [number, number] {
  if (tr.kind !== 'push' && tr.kind !== 'slide') return [0, 0];
  const [travelX, travelY] = TRAVEL[resolvedDirection(tr)] ?? [0, 0];
  const remaining = (1 - easedProgress(tr, t)) * tr.intensity;
  return [-travelX * frameWidth * remaining, -travelY * frameHeight * remaining];
}

function catalogProgressAt(
  role: 'in' | 'out',
  t: number,
  tr: ResolvedTransition,
  clipDuration: number,
): number | null {
  if (tr.duration <= 0) return null;
  const { inSeconds, outSeconds } = transitionWindow(tr.alignment, tr.duration);
  if (role === 'in') {
    if (inSeconds <= 0 || t < 0 || t >= inSeconds) return null;
    return (outSeconds + t) / tr.duration;
  }
  if (outSeconds <= 0) return null;
  const start = clipDuration - outSeconds;
  if (t < start || t >= clipDuration) return null;
  return (t - start) / tr.duration;
}

function liveCatalogTransitions(
  clip: Clip,
  useLegacy: boolean,
): readonly (readonly ['in' | 'out', ResolvedTransition])[] {
  const incoming = useLegacy ? null : resolveFromClip(clip, 'in');
  const outgoing = resolveFromClip(clip, 'out');
  const live: (readonly ['in' | 'out', ResolvedTransition])[] = [];
  for (const [role, tr] of [
    ['out', outgoing],
    ['in', incoming],
  ] as const) {
    if (tr !== null && !tr.isCut && tr.duration > 0) live.push([role, tr]);
  }
  return live;
}

// ---------------------------------------------------------------------------
// Shared decisions (mirrors frame_plan.py)
// ---------------------------------------------------------------------------

function clipKindOf(clip: Clip, assetKinds: ReadonlyMap<string, string>): ClipRenderKind {
  return clipRenderKind(clip.assetId, assetKinds.get(clip.assetId));
}

/** MoviePy's `is_playing` for a layer placed at `start` for `end - start` seconds. */
function layerIsActive(start: number, end: number, t: number): boolean {
  return start <= t && t < start + (end - start);
}

interface ClipTransform {
  readonly scale: number;
  /** Non-uniform stretch on top of `scale` (`evaluate_clip_transform`'s `scale_x`/`scale_y`). */
  readonly scaleX: number;
  readonly scaleY: number;
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly opacity: number;
}

/** A keyframe list grouped by property, each group time-sorted. */
type KeyframeCurves = ReadonlyMap<string, readonly Keyframe[]>;

const NO_CURVES: KeyframeCurves = new Map();
const NO_POINTS: readonly Keyframe[] = [];
/**
 * Keyed by the keyframe array itself. Operations replace a clip's keyframes, never edit
 * them in place, so an array always holds the same keyframes. Unchanged clips keep their
 * array across edits, so their grouping survives an edit too.
 */
const curvesByKeyframes = new WeakMap<readonly Keyframe[], KeyframeCurves>();

/**
 * The per-property lists `evaluateKeyframes` would build: the same filtered order sorted by the
 * same comparator (a stable sort), so the curve values come out bit for bit the same. It is built
 * once per keyframe array. Without the cache, every evaluation filtered and sorted the whole list,
 * five properties at a time, three times per picture layer.
 */
function keyframeCurves(keyframes: readonly Keyframe[]): KeyframeCurves {
  if (keyframes.length === 0) return NO_CURVES;
  const cached = curvesByKeyframes.get(keyframes);
  if (cached !== undefined) return cached;
  const curves = new Map<string, Keyframe[]>();
  for (const keyframe of keyframes) {
    const { property } = keyframe;
    const points = curves.get(property);
    if (points === undefined) curves.set(property, [keyframe]);
    else points.push(keyframe);
  }
  for (const points of curves.values()) points.sort((a, b) => a.time - b.time);
  curvesByKeyframes.set(keyframes, curves);
  return curves;
}

function evaluateClipTransform(keyframes: readonly Keyframe[], t: number): ClipTransform {
  const curves = keyframeCurves(keyframes);
  const value = (property: string, fallback: number): number =>
    evaluateSortedCurve(curves.get(property) ?? NO_POINTS, t) ?? fallback;
  const opacity = value('opacity', 1);
  return {
    scale: value('scale', 1),
    scaleX: value('scaleX', 1),
    scaleY: value('scaleY', 1),
    x: value('x', 0),
    y: value('y', 0),
    rotation: value('rotation', 0),
    opacity: opacity <= 0 ? 0 : opacity >= 1 ? 1 : opacity,
  };
}

function layerScaleAt(
  keyframes: readonly Keyframe[],
  t: number,
  tr: ResolvedTransition | null,
): number {
  let scale = evaluateClipTransform(keyframes, t).scale;
  if (tr !== null && GEOMETRY_KINDS.has(tr.kind)) scale *= transitionScaleAt(tr, t);
  return scale;
}

/**
 * The geometry's `stretchX`/`stretchY` fields: written only when the layer is stretched
 * (`LayerGeometry.to_json`), so an unstretched plan carries neither.
 */
function stretchFields(transform: ClipTransform): Pick<FramePlanGeometry, 'stretchX' | 'stretchY'> {
  return transform.scaleX !== 1 || transform.scaleY !== 1
    ? { stretchX: transform.scaleX, stretchY: transform.scaleY }
    : {};
}

// ---------------------------------------------------------------------------
// A title's In/Out envelope (plan/elements EL2a; `frame_plan.py#title_envelope_at`)
// ---------------------------------------------------------------------------

/**
 * How far a title's slide In/Out travels, as a fraction of the frame HEIGHT. Frame-relative so
 * the plan can state the offset without the raster's size, which only the pixel stage knows.
 */
export const TITLE_SLIDE_TRAVEL = 0.05;
/** The scale a title's pop In/Out starts from (and ends at, going out). */
export const TITLE_POP_FROM = 0.7;
/** What an absent `animDurationSeconds` means: the editor's default for a new title. */
export const TITLE_ANIMATION_DEFAULT_SECONDS = 0.4;
const TITLE_ANIMATIONS: ReadonlySet<string> = new Set([
  'none',
  'fade',
  'slide-up',
  'slide-down',
  'pop',
]);

/** A title's In/Out at one instant: opacity, vertical offset (fraction of frame height, down +), scale. */
export interface TitleEnvelope {
  readonly opacity: number;
  readonly dy: number;
  readonly scale: number;
}

/** The `text` params a title's In/Out reads; anything else about the title is irrelevant here. */
export interface TitleAnimationParams {
  readonly inAnimation?: unknown;
  readonly outAnimation?: unknown;
  readonly animDurationSeconds?: unknown;
}

const IDENTITY_TITLE_ENVELOPE: TitleEnvelope = { opacity: 1, dy: 0, scale: 1 };

function titleParams(clip: Clip): Readonly<Record<string, unknown>> | null {
  if (syntheticClipKind(clip.assetId) !== 'text') return null;
  return effectOfType(clip, 'text')?.params ?? null;
}

function titleAnimation(value: unknown): string {
  return typeof value === 'string' && TITLE_ANIMATIONS.has(value) ? value : 'none';
}

function titleAnimationSeconds(params: TitleAnimationParams): number {
  const raw = params.animDurationSeconds ?? TITLE_ANIMATION_DEFAULT_SECONDS;
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.max(0, raw)
    : TITLE_ANIMATION_DEFAULT_SECONDS;
}

/** True when a title carries an In or Out preset that moves or fades it. */
export function titleEnvelopeAnimates(clip: Clip): boolean {
  const params = titleParams(clip);
  if (params === null || titleAnimationSeconds(params) <= 0) return false;
  return (
    titleAnimation(params.inAnimation) !== 'none' || titleAnimation(params.outAnimation) !== 'none'
  );
}

function titlePart(kind: string, progress: number, sign: number): TitleEnvelope {
  const travel = (1 - progress) * TITLE_SLIDE_TRAVEL * sign;
  switch (kind) {
    case 'fade':
      return { opacity: progress, dy: 0, scale: 1 };
    case 'slide-up':
      return { opacity: progress, dy: travel, scale: 1 };
    case 'slide-down':
      return { opacity: progress, dy: -travel, scale: 1 };
    case 'pop':
      return { opacity: progress, dy: 0, scale: TITLE_POP_FROM + (1 - TITLE_POP_FROM) * progress };
    default:
      return IDENTITY_TITLE_ENVELOPE;
  }
}

/**
 * A title's In/Out envelope at clip-local `t` (identity for anything that is not a title). The
 * intro eases in over the first `animDurationSeconds`, the outro out over the last; opacity and
 * scale multiply, offsets add.
 */
export function titleEnvelopeAt(clip: Clip, t: number): TitleEnvelope {
  if (!titleEnvelopeAnimates(clip)) return IDENTITY_TITLE_ENVELOPE;
  return titleEnvelopeFromParams(titleParams(clip)!, t, clip.end - clip.start);
}

/**
 * {@link titleEnvelopeAt} from a title's `text` params and its duration: the one computation the
 * frame plan, the DOM overlay and the canvas overlay painter all draw from.
 *
 * @param params - The `text` effect's params (`inAnimation`, `outAnimation`, `animDurationSeconds`).
 * @param t - Seconds into the title.
 * @param duration - The title's length in seconds.
 */
export function titleEnvelopeFromParams(
  params: TitleAnimationParams,
  t: number,
  duration: number,
): TitleEnvelope {
  const seconds = titleAnimationSeconds(params);
  if (seconds <= 0) return IDENTITY_TITLE_ENVELOPE;
  const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
  const intro = titlePart(titleAnimation(params.inAnimation), clamp01(t / seconds), 1);
  const outro = titlePart(
    titleAnimation(params.outAnimation),
    clamp01((duration - t) / seconds),
    -1,
  );
  return {
    opacity: intro.opacity * outro.opacity,
    dy: intro.dy + outro.dy,
    scale: intro.scale * outro.scale,
  };
}

function layerOpacityAt(clip: Clip, t: number, tr: ResolvedTransition | null): number {
  let opacity = evaluateClipTransform(clip.keyframes, t).opacity * titleEnvelopeAt(clip, t).opacity;
  if (tr !== null && OPACITY_KINDS.has(tr.kind)) opacity *= transitionOpacityAt(tr, t);
  return opacity;
}

/** A picture placed UNDER a transition ramp, borrowed from the neighbour's handle. */
export interface Underlay {
  readonly role: 'in' | 'out';
  readonly neighbour: Clip;
  readonly window: readonly [number, number];
}

function underlayWindow(
  clip: Clip,
  neighbour: Clip,
  role: 'in' | 'out',
): readonly [number, number] | null {
  const tr = resolveFromClip(clip, role);
  if (tr === null || tr.isCut || tr.duration <= 0) return null;
  const { inSeconds, outSeconds } = transitionWindow(tr.alignment, tr.duration);
  const span = role === 'in' ? inSeconds : outSeconds;
  if (span <= 0) return null;
  if (role === 'in') {
    if (Math.abs(neighbour.end - clip.start) > CUT_ADJACENCY_TOLERANCE) return null;
    return [clip.start, Math.min(clip.end, clip.start + span)];
  }
  if (Math.abs(clip.end - neighbour.start) > CUT_ADJACENCY_TOLERANCE) return null;
  return [Math.max(clip.start, clip.end - span), clip.end];
}

/**
 * @param byId - `ordered` by clip id, last one winning. Built once per track: building it once per
 *   clip made every plan O(clips²) on a long track.
 */
export function transitionUnderlays(
  clip: Clip,
  position: number,
  ordered: readonly Clip[],
  byId: ReadonlyMap<string, Clip>,
  assetKinds: ReadonlyMap<string, string>,
): readonly Underlay[] {
  const found: Underlay[] = [];
  const adjacent: readonly (readonly ['in' | 'out', Clip | undefined])[] = [
    ['in', position > 0 ? ordered[position - 1] : undefined],
    ['out', position + 1 < ordered.length ? ordered[position + 1] : undefined],
  ];
  for (const [role, beside] of adjacent) {
    const effect = effectOfType(
      clip,
      role === 'in' ? TRANSITION_EFFECT_TYPE : TRANSITION_OUT_EFFECT_TYPE,
    );
    if (effect === undefined) continue;
    const named = effect.params[role === 'in' ? 'fromClipId' : 'toClipId'];
    const neighbour = typeof named === 'string' && byId.has(named) ? byId.get(named) : beside;
    if (neighbour === undefined || clipKindOf(neighbour, assetKinds) !== 'video') continue;
    const window = underlayWindow(clip, neighbour, role);
    if (window === null) continue;
    found.push({ role, neighbour, window });
  }
  return found;
}

/**
 * The neighbour's own clip-local time at an under-layer's local time (`underlay_clip_time`).
 *
 * An under-layer is the neighbour carried past its out-point (`in`) or before its in-point
 * (`out`), so its keyframes read the neighbour's clock extended across the cut: past its last
 * keyframe they hold the last value, before its first they hold the first.
 */
function underlayClipTime(underlay: Underlay, local: number): number {
  // Offset first, then added, exactly as the engine adds `underlay_clock_offset`.
  return local + (underlay.window[0] - underlay.neighbour.start);
}

/**
 * Source seconds a second the neighbour plays at on the side of the cut it is carried over
 * (`underlay_rate`). A ramp holds its end point's rate outside its own span.
 */
export function underlayRate(neighbour: Clip, role: 'in' | 'out'): number {
  if (hasSpeedRamp(neighbour)) {
    const edge = role === 'in' ? neighbour.sourceEnd - neighbour.sourceStart : 0;
    return rateAt(neighbour.speedRamp ?? [], edge);
  }
  return neighbour.speed ?? 1;
}

/**
 * The source second an under-layer's mask stack is evaluated at (`UnderlayMaterial.mask_time`):
 * the second of the picture shown, so a mask stays on what it was drawn on. A reversed clip's
 * mask clock runs one source frame ahead of its picture (`maskSourceTime`, `videoSourceTime`).
 */
function underlayMaskTime(underlay: Underlay, time: number, sourceFps: number | null): number {
  const reversed = underlayRate(underlay.neighbour, underlay.role) < 0;
  return reversed && sourceFps !== null ? time + 1 / sourceFps : time;
}

/**
 * Which source second an under-layer shows at its local time (`underlay_material`). The
 * neighbour goes on past its cut as it was playing (#161): slow motion stays slow, a reversed
 * shot keeps going backwards, a freeze stays frozen.
 *
 * @returns `null` for a reversed neighbour whose source rate is unknown.
 */
export function underlaySourceTime(
  underlay: Underlay,
  local: number,
  sourceDuration: number,
  sourceFps: number | null,
): number | null {
  const { neighbour, role, window } = underlay;
  const span = window[1] - window[0];
  const rate = underlayRate(neighbour, role);
  const last = sourceDuration - CUT_ADJACENCY_TOLERANCE;
  const at = (handleStart: number, available: number, edge: number): number =>
    rate !== 0 && available >= Math.abs(rate) * span
      ? (rate === 1 ? local : rate * local) + handleStart
      : Math.max(0, Math.min(edge, last));

  if (rate === 0) return at(neighbour.sourceStart, 0, neighbour.sourceStart);
  const borrow = Math.abs(rate) * span * UNDERLAY_HANDLE_SLACK;
  if (rate < 0) {
    if (sourceFps === null) return null;
    // Where `videoSourceTime` puts the reversed clip at its out-point and its in-point.
    const frame = 1 / sourceFps;
    if (role === 'in') {
      const handleStart = neighbour.sourceStart - frame;
      return at(handleStart, handleStart, handleStart);
    }
    const first = Math.min(neighbour.sourceEnd, sourceDuration) - frame;
    const handleStart = Math.min(sourceDuration - frame, first + borrow);
    return at(handleStart, handleStart - first, first);
  }
  if (role === 'in') {
    const handleStart = neighbour.sourceEnd;
    return at(handleStart, Math.max(0, sourceDuration - handleStart), handleStart);
  }
  const handleStart = Math.max(0, neighbour.sourceStart - borrow);
  return at(handleStart, neighbour.sourceStart - handleStart, neighbour.sourceStart);
}

/**
 * The source second MoviePy reads for a video clip at clip-local `local`, operation for
 * operation as the compiler's `_subclipped_source` → `_apply_speed` chain computes it.
 */
export function videoSourceTime(
  clip: Pick<Clip, 'sourceStart' | 'sourceEnd' | 'speed' | 'speedRamp'>,
  local: number,
  sourceFps: number | null,
  assetDuration: number | null,
): number | null {
  const start = clip.sourceStart;
  if (hasSpeedRamp(clip)) {
    return sourceTimeAt(clip.speedRamp ?? [], 0, local, clip.sourceEnd - start) + start;
  }
  const speed = clip.speed;
  if (speed === undefined || speed === 1) return local + start;
  if (speed === 0) return 0 + start;
  if (speed > 0) return speed * local + start;
  if (sourceFps === null) return null;
  let end: number | null = clip.sourceEnd;
  if (assetDuration !== null && end >= assetDuration) end = null;
  if (end === null) {
    if (assetDuration === null) return null;
    end = assetDuration;
  }
  const subclipDuration = end - start;
  const magnitude = Math.abs(speed);
  const mirroredAt = magnitude === 1 ? local : magnitude * local;
  return subclipDuration - mirroredAt - 1 / sourceFps + start;
}

/**
 * The frame the export's reader decodes for `sourceTime`: with `frameTimes` (a variable-rate
 * source) the last frame whose pts is at or before it, else MoviePy's `int(fps * t + 1e-5)`.
 */
export function sourceFrameIndex(
  sourceTime: number | null,
  sourceFps: number | null,
  frameTimes?: readonly number[],
): number | null {
  if (sourceTime === null) return null;
  if (frameTimes !== undefined && frameTimes.length > 0) {
    // `bisect_right(times, t + eps) - 1`, clamped.
    const needle = sourceTime + FRAME_PTS_EPSILON;
    let lo = 0;
    let hi = frameTimes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (needle < frameTimes[mid]!) hi = mid;
      else lo = mid + 1;
    }
    return Math.min(Math.max(lo - 1, 0), frameTimes.length - 1);
  }
  if (sourceFps === null) return null;
  return Math.trunc(sourceFps * sourceTime + FRAME_NUMBER_EPSILON);
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

interface Context {
  readonly t: number;
  readonly width: number;
  readonly height: number;
  /** Frame pixels per project pixel, per axis: what a keyframed `x`/`y` is multiplied by. */
  readonly offsetScaleX: number;
  readonly offsetScaleY: number;
  readonly assetSizes: ReadonlyMap<string, readonly [number, number]>;
  readonly assetDurations: ReadonlyMap<string, number>;
  readonly sourceFps: ReadonlyMap<string, number>;
  readonly sourceFrameTimes: ReadonlyMap<string, readonly number[]>;
  readonly transcript: readonly TranscriptWord[];
  readonly matteSources: LayerMatteSources;
}

/**
 * What enabled track mattes consume (`LayerMatteSources`, MK8.2): clips and whole tracks drawn
 * ONLY as another clip's matte. Only video clips on visible video tracks draw a stack.
 */
export interface LayerMatteSources {
  readonly clipIds: ReadonlySet<string>;
  readonly trackIds: ReadonlySet<string>;
}

/** `layer_matte_sources`: the clips and tracks consumed by enabled `layer` masks. */
export function layerMatteSources(
  timeline: Timeline,
  assetKinds: ReadonlyMap<string, string>,
): LayerMatteSources {
  const clipIds = new Set<string>();
  const trackIds = new Set<string>();
  for (const track of timeline.tracks) {
    if (track.type !== 'video' || track.hidden === true) continue;
    for (const clip of track.clips) {
      if (clipKindOf(clip, assetKinds) !== 'video') continue;
      for (const mask of masksOf(clip)) {
        if (!mask.enabled || mask.kind !== 'layer') continue;
        if (mask.source.kind === 'clip') clipIds.add(mask.source.clipId);
        else trackIds.add(mask.source.trackId);
      }
    }
  }
  return { clipIds, trackIds };
}

/** `LayerMatteSources.consumes`: a clip's own layer, or an under-layer for one, is a matte. */
function consumedAsMatte(sources: LayerMatteSources, layer: FramePlanLayer): boolean {
  if (sources.trackIds.has(layer.trackId)) return true;
  if (layer.forClipId !== null) return sources.clipIds.has(layer.forClipId);
  return layer.clipId !== null && sources.clipIds.has(layer.clipId);
}

function pictureGeometry(
  ctx: Context,
  clip: Clip,
  keyframes: readonly Keyframe[],
  local: number,
  honourCrop: boolean,
  tr: ResolvedTransition | null,
): FramePlanGeometry | null {
  const size = ctx.assetSizes.get(clip.assetId);
  if (size === undefined) return null;
  const crop = honourCrop ? clip.crop : undefined;
  const sourceW = crop === undefined ? size[0] : crop.width * size[0];
  const sourceH = crop === undefined ? size[1] : crop.height * size[1];
  const base = Math.min(ctx.width / sourceW, ctx.height / sourceH);
  const scale = base * layerScaleAt(keyframes, local, tr);
  const transform = evaluateClipTransform(keyframes, local);
  // `layer_axis_scales_at`: per axis, scale × stretch (× 1 exactly when unstretched).
  const width = sourceW * (scale * transform.scaleX);
  const height = sourceH * (scale * transform.scaleY);
  const [dx, dy] =
    tr !== null && GEOMETRY_KINDS.has(tr.kind)
      ? transitionOffsetAt(tr, local, ctx.width, ctx.height)
      : [0, 0];
  const left = ctx.width / 2 - width / 2 + transform.x * ctx.offsetScaleX + dx;
  const top = ctx.height / 2 - height / 2 + transform.y * ctx.offsetScaleY + dy;
  return {
    baseScale: base,
    scale,
    anchorX: left + width / 2,
    anchorY: top + height / 2,
    rotation: transform.rotation,
    left,
    top,
    width,
    height,
    ...stretchFields(transform),
  };
}

function cropJson(clip: Clip): FramePlanLayer['crop'] {
  const crop = clip.crop;
  return crop === undefined
    ? null
    : { x: crop.x, y: crop.y, width: crop.width, height: crop.height };
}

function effectsJson(clip: Clip): FramePlanLayer['effects'] {
  const found: { type: string; params: Record<string, unknown> }[] = [];
  for (const type of PICTURE_EFFECT_ORDER) {
    // Every grade applies, the primary first and then each masked correction over it
    // (`frame_plan.picture_effects`). The stored order cannot decide this: re-solving the
    // primary puts it last on the clip, which drew the base grade on top of its corrections.
    const effects =
      type === COLOR_GRADE_EFFECT_TYPE
        ? gradesInDrawOrder(clip)
        : [effectOfType(clip, type)].filter((effect) => effect !== undefined);
    for (const effect of effects) found.push({ type: effect.type, params: { ...effect.params } });
  }
  return found;
}

function transitionStates(clip: Clip, local: number): readonly FramePlanTransition[] {
  const useLegacy = usesLegacyTransitionPath(clip);
  const states: FramePlanTransition[] = [];
  const legacy = legacyTransition(clip);
  if (legacy !== null && legacy.duration > 0 && local >= 0 && local < legacy.duration) {
    states.push({
      role: 'in',
      kind: legacy.kind,
      path: 'legacy',
      renderKind: '',
      progress: linearProgress(local, legacy.duration),
      eased: easedProgress(legacy, local),
    });
  }
  const duration = clip.end - clip.start;
  for (const [role, tr] of liveCatalogTransitions(clip, useLegacy)) {
    const progress = catalogProgressAt(role, local, tr, duration);
    if (progress === null) continue;
    const reversed = role === 'out' && exitPlaysReversed(clip, tr.renderKind);
    // A reversed exit draws the entrance as it was 1 - p of the way through.
    const along = Math.min(1, Math.max(0, reversed ? 1 - progress : progress));
    states.push({
      role,
      kind: tr.kind,
      path: 'catalog',
      renderKind: tr.renderKind,
      progress,
      eased: applyEasing(tr.easing, along),
      ...(reversed ? { reversed: true as const } : {}),
    });
  }
  return states;
}

const EXIT_BY_MASK: ReadonlySet<string> = new Set(TRANSITION_EXIT_BY_MASK);

/**
 * `exit_plays_reversed`: a layer's own exit (no partner clip after it) of a kind that is not a
 * closing mask. The outgoing half of a cut is not one: the next shot animates over it.
 */
function exitPlaysReversed(clip: Clip, renderKind: string): boolean {
  const effect = effectOfType(clip, TRANSITION_OUT_EFFECT_TYPE);
  return (
    effect !== undefined && effect.params.toClipId === undefined && !EXIT_BY_MASK.has(renderKind)
  );
}

function baseLayer(
  kind: FramePlanLayerKind,
  trackId: string,
  clipId: string | null,
  localTime: number,
): FramePlanLayer {
  return {
    kind,
    role: 'clip',
    trackId,
    clipId,
    forClipId: null,
    localTime,
    source: null,
    text: null,
    crop: null,
    geometry: null,
    opacity: 1,
    blendMode: 'normal',
    effects: [],
    mask: null,
    transitions: [],
  };
}

/**
 * The ASSET source second a clip's mask stack is evaluated at, clip-local `local`: the
 * continuous speed-stage clock (ramp, freeze, forward, reverse). Mirrors the engine's
 * `mask_source_time`; unlike {@link videoSourceTime} it needs no probed fps.
 */
export function maskSourceTime(
  clip: Pick<Clip, 'sourceStart' | 'sourceEnd' | 'speed' | 'speedRamp'>,
  local: number,
): number {
  const start = clip.sourceStart;
  const end = clip.sourceEnd;
  if (hasSpeedRamp(clip)) {
    return start + sourceTimeAt(clip.speedRamp ?? [], 0, local, Math.max(0, end - start));
  }
  const speed = clip.speed ?? 1;
  if (speed === 0) return start;
  if (speed < 0) return end + local * speed;
  return start + local * speed;
}

/** `_layer_mask_plan_json`: an effect layer's frame-space stack, or nothing when unmasked. */
function layerMaskPlan(
  layer: EffectLayer,
  projectTime: number,
): { mask?: FramePlanLayerMaskStack } {
  const masks = masksOf(layer).filter((mask) => mask.enabled);
  if (masks.length === 0) return {};
  return {
    mask: {
      localTime: Math.max(0, projectTime - layer.start),
      layers: masks.map((mask) => ({
        id: mask.id,
        kind: mask.kind,
        mode: mask.mode,
        invert: mask.invert,
        featherModel: mask.featherModel,
      })),
    },
  };
}

/** `_mask_plan_json`: the clip's enabled mask stack at asset source second `sourceTime`. */
function maskPlan(
  clip: Clip,
  sourceTime: number,
  sourceFrame: number | null,
  underLayer = false,
): FramePlanMaskStack | null {
  const enabled = masksOf(clip).filter((mask) => mask.enabled);
  if (enabled.length === 0) return null;
  return {
    sourceTime,
    layers: enabled.map((mask) => ({
      id: mask.id,
      kind: mask.kind,
      mode: mask.mode,
      invert: mask.invert,
      space: mask.space,
      featherModel: mask.featherModel,
      target:
        mask.target.kind === 'effect'
          ? { kind: 'effect', effectId: mask.target.effectId }
          : { kind: 'alpha' },
      ...(mask.kind === 'matte'
        ? {
            matte: {
              artifactKey: mask.artifact.key,
              sourceFrame,
              ...(underLayer ? { outsideArtifact: 'hold-nearest' as const } : {}),
            },
          }
        : {}),
      ...(mask.kind === 'layer'
        ? {
            layer: {
              source:
                mask.source.kind === 'clip'
                  ? { kind: 'clip' as const, clipId: mask.source.clipId }
                  : { kind: 'track' as const, trackId: mask.source.trackId },
              channel: mask.channel,
            },
          }
        : {}),
    })),
  };
}

function videoLayer(ctx: Context, track: Track, clip: Clip): FramePlanLayer {
  const local = ctx.t - clip.start;
  const fps = ctx.sourceFps.get(clip.assetId) ?? null;
  const time = videoSourceTime(clip, local, fps, ctx.assetDurations.get(clip.assetId) ?? null);
  const frame = sourceFrameIndex(time, fps, ctx.sourceFrameTimes.get(clip.assetId));
  const tr = legacyTransition(clip);
  return {
    ...baseLayer('picture', track.id, clip.id, local),
    source: { assetId: clip.assetId, assetKind: 'video', time, frame },
    crop: cropJson(clip),
    geometry: pictureGeometry(ctx, clip, clip.keyframes, local, true, tr),
    opacity: layerOpacityAt(clip, local, tr),
    blendMode: clip.blendMode ?? 'normal',
    effects: effectsJson(clip),
    mask: maskPlan(clip, maskSourceTime(clip, local), frame),
    transitions: transitionStates(clip, local),
    ...edgeStylesPlan(clip),
  };
}

/**
 * `_edge_styles_json`: the first edge style of each kind, bottom first, params clamped. A
 * malformed one is left out here (the validator and the export refuse it).
 */
function edgeStylesPlan(clip: Clip): { edgeStyles?: readonly FramePlanEdgeStyle[] } {
  const byKind = new Map<EdgeStyleKind, FramePlanEdgeStyle>();
  for (const effect of clip.effects) {
    if (effect.type !== EDGE_STYLE_EFFECT_TYPE) continue;
    if (edgeStyleParamsIssue(effect.params) !== null) return {};
    const kind = effect.params.kind as EdgeStyleKind;
    if (!byKind.has(kind))
      byKind.set(kind, { kind, params: clampEdgeStyleParams(kind, effect.params) });
  }
  const styles = EDGE_STYLE_KINDS.flatMap((kind) => {
    const style = byKind.get(kind);
    return style === undefined ? [] : [style];
  });
  return styles.length === 0 ? {} : { edgeStyles: styles };
}

function imageLayer(ctx: Context, track: Track, clip: Clip): FramePlanLayer {
  const local = ctx.t - clip.start;
  // A still is a picture layer like any other (plan/elements EL2a, EL2b): its crop, opacity,
  // masks, transitions and edge styles, as the video path has them. Its mask stack is in its own
  // pixels with no source frame; its edge styles trace the stack times its own alpha. A still
  // borrows no under-layer.
  const tr = legacyTransition(clip);
  return {
    ...baseLayer('picture', track.id, clip.id, local),
    source: { assetId: clip.assetId, assetKind: 'image', time: null, frame: null },
    crop: cropJson(clip),
    geometry: pictureGeometry(ctx, clip, clip.keyframes, local, true, tr),
    opacity: layerOpacityAt(clip, local, tr),
    blendMode: clip.blendMode ?? 'normal',
    effects: effectsJson(clip),
    mask: maskPlan(clip, maskSourceTime(clip, local), null),
    transitions: transitionStates(clip, local),
    ...edgeStylesPlan(clip),
  };
}

function underlayLayer(ctx: Context, track: Track, clip: Clip, underlay: Underlay): FramePlanLayer {
  const { neighbour } = underlay;
  const local = ctx.t - underlay.window[0];
  const duration = ctx.assetDurations.get(neighbour.assetId);
  const fps = ctx.sourceFps.get(neighbour.assetId) ?? null;
  const clock = underlayClipTime(underlay, local);
  const time = duration === undefined ? null : underlaySourceTime(underlay, local, duration, fps);
  const frame = sourceFrameIndex(time, fps, ctx.sourceFrameTimes.get(neighbour.assetId));
  return {
    ...baseLayer('picture', track.id, neighbour.id, local),
    role: 'underlay',
    forClipId: clip.id,
    source: {
      assetId: neighbour.assetId,
      assetKind: 'video',
      time,
      frame,
    },
    crop: cropJson(neighbour),
    // The neighbour as it draws itself, without its own transition: its keyframed reframe on
    // its own clip clock (`underlayClipTime`). Dropping the keyframes letterboxed a reframed
    // 16:9 shot under a portrait dissolve (AL40).
    geometry: pictureGeometry(ctx, neighbour, neighbour.keyframes, clock, true, null),
    opacity: layerOpacityAt(neighbour, clock, null),
    blendMode: neighbour.blendMode ?? 'normal',
    effects: effectsJson(neighbour),
    // Its masks at the source second it shows; unknown media shows no picture to mask.
    mask:
      time === null
        ? null
        : maskPlan(neighbour, underlayMaskTime(underlay, time, fps), frame, true),
  };
}

function textPercent(value: unknown, fallback: number): number {
  return typeof value === 'number' ? value : fallback;
}

function textOverlayText(clip: Clip): readonly [string, Readonly<Record<string, unknown>>] | null {
  const effect = effectOfType(clip, 'text');
  // Python's `str(params.get("text", ""))`: whatever is stored is stringified.
  const text = effect === undefined ? '' : String(paramOr(effect.params, 'text', ''));
  if (text.trim() === '') return null;
  return [text, effect?.params ?? {}];
}

function textLayer(ctx: Context, track: Track, clip: Clip): FramePlanLayer | null {
  const content = textOverlayText(clip);
  if (content === null) return null;
  const [text, params] = content;
  const local = ctx.t - clip.start;
  const transform = evaluateClipTransform(clip.keyframes, local);
  // A title takes its opacity, In/Out envelope and transitions like a picture (EL2a); the anchor
  // is `layer_position_at`'s centre, independent of the raster's size.
  const tr = legacyTransition(clip);
  const [dx, dy] =
    tr !== null && GEOMETRY_KINDS.has(tr.kind)
      ? transitionOffsetAt(tr, local, ctx.width, ctx.height)
      : [0, 0];
  const envelope = titleEnvelopeAt(clip, local);
  // Same operation order as `layer_scale_at` / `_text_layer`, so the floats agree to the bit.
  let scale = transform.scale * envelope.scale;
  if (tr !== null && GEOMETRY_KINDS.has(tr.kind)) scale *= transitionScaleAt(tr, local);
  const offsetY = dy + envelope.dy * ctx.height;
  const shown = revealedCharacters(text, params, local, clip.end - clip.start);
  return {
    ...baseLayer('text', track.id, clip.id, local),
    text,
    ...(shown === null ? {} : { revealedCharacters: shown }),
    geometry: {
      baseScale: 1,
      scale,
      anchorX:
        (ctx.width * textPercent(params.xPercent, 50)) / 100 + transform.x * ctx.offsetScaleX + dx,
      anchorY:
        (ctx.height * textPercent(params.yPercent, 50)) / 100 +
        transform.y * ctx.offsetScaleY +
        offsetY,
      rotation: transform.rotation,
      left: null,
      top: null,
      width: null,
      height: null,
      ...stretchFields(transform),
    },
    opacity: layerOpacityAt(clip, local, tr),
    blendMode: clip.blendMode ?? 'normal',
    // EL2b: the masks a title takes (a track matte, a Frame-space shape, a key) and the edge
    // styles that trace its glyphs, as `_compile_text_clip` draws them.
    mask: maskPlan(clip, maskSourceTime(clip, local), null),
    transitions: transitionStates(clip, local),
    ...edgeStylesPlan(clip),
  };
}

/**
 * A shape as the export places the engine's raster: `fit_to_frame=False` around the bounds'
 * centre, with the clip's transform, opacity and transitions like a title (`_shape_layer`).
 */
function shapeLayer(ctx: Context, track: Track, clip: Clip): FramePlanLayer | null {
  const params = shapeClipParams(clip);
  if (params === null) return null;
  const local = ctx.t - clip.start;
  const rotates = keyframeCurves(clip.keyframes).has('rotation');
  const bounds = shapeBounds(params, ctx.width, ctx.height, rotates);
  if (bounds === null) return null;
  const centreX = bounds.x + bounds.width / 2;
  const centreY = bounds.y + bounds.height / 2;
  const transform = evaluateClipTransform(clip.keyframes, local);
  const tr = legacyTransition(clip);
  const geometric = tr !== null && GEOMETRY_KINDS.has(tr.kind);
  const [dx, dy] = geometric ? transitionOffsetAt(tr, local, ctx.width, ctx.height) : [0, 0];
  // `layer_scale_at`'s operation order, so the floats agree to the bit.
  let scale = transform.scale * titleEnvelopeAt(clip, local).scale;
  if (geometric) scale *= transitionScaleAt(tr, local);
  const anchorX = centreX + transform.x * ctx.offsetScaleX + dx;
  const anchorY = centreY + transform.y * ctx.offsetScaleY + dy;
  const width = bounds.width * (scale * transform.scaleX);
  const height = bounds.height * (scale * transform.scaleY);
  return {
    ...baseLayer('shape', track.id, clip.id, local),
    geometry: {
      baseScale: 1,
      scale,
      anchorX,
      anchorY,
      rotation: transform.rotation,
      left: anchorX - width / 2,
      top: anchorY - height / 2,
      width,
      height,
      ...stretchFields(transform),
    },
    opacity: layerOpacityAt(clip, local, tr),
    blendMode: clip.blendMode ?? 'normal',
    transitions: transitionStates(clip, local),
    shape: bounds,
  };
}

/** One track's active layers in the compiler's placement order, track mattes marked (MK8.2). */
function trackLayers(ctx: Context, lane: TrackIndex): FramePlanLayer[] {
  return placedTrackLayers(ctx, lane).map((layer) =>
    consumedAsMatte(ctx.matteSources, layer) ? { ...layer, matteOnly: true as const } : layer,
  );
}

/**
 * The compiler's walk over a track's clips in `start` order, visiting only the clips the lane's
 * spans say can draw at `ctx.t`. Every other clip would fail every `layerIsActive` below, so
 * skipping them changes nothing but the cost.
 */
function placedTrackLayers(ctx: Context, lane: TrackIndex): FramePlanLayer[] {
  const { track } = lane;
  const layers: FramePlanLayer[] = [];
  for (const position of livePositions(lane.spans, ctx.t)) {
    const { clip, kind, underlays } = lane.placed[position]!;
    if (kind === 'image') {
      if (layerIsActive(clip.start, clip.end, ctx.t)) layers.push(imageLayer(ctx, track, clip));
    } else if (kind === 'video') {
      for (const underlay of underlays) {
        if (layerIsActive(underlay.window[0], underlay.window[1], ctx.t)) {
          layers.push(underlayLayer(ctx, track, clip, underlay));
        }
      }
      if (layerIsActive(clip.start, clip.end, ctx.t)) layers.push(videoLayer(ctx, track, clip));
    } else if (kind === 'text' && layerIsActive(clip.start, clip.end, ctx.t)) {
      const layer = textLayer(ctx, track, clip);
      if (layer !== null) layers.push(layer);
    } else if (kind === 'shape' && layerIsActive(clip.start, clip.end, ctx.t)) {
      const layer = shapeLayer(ctx, track, clip);
      if (layer !== null) layers.push(layer);
    }
  }
  return layers;
}

function hasPictureAnywhere(timeline: Timeline, assetKinds: ReadonlyMap<string, string>): boolean {
  return timeline.tracks.some(
    (track) =>
      track.hidden !== true &&
      track.clips.some((clip) => {
        const kind = clipKindOf(clip, assetKinds);
        return (
          kind === 'video' ||
          kind === 'image' ||
          (kind === 'text' && textOverlayText(clip) !== null) ||
          (kind === 'shape' && shapeClipParams(clip) !== null)
        );
      }),
  );
}

function hasAudioAnywhere(timeline: Timeline, assetKinds: ReadonlyMap<string, string>): boolean {
  return timeline.tracks.some(
    (track) =>
      track.muted !== true && track.clips.some((clip) => clipKindOf(clip, assetKinds) === 'audio'),
  );
}

// ---------------------------------------------------------------------------
// Per-timeline index
// ---------------------------------------------------------------------------
//
// The desktop monitor asks for a plan up to 14 times per display refresh, always with the
// same timeline object until an edit replaces it. Everything below depends on the timeline
// and the asset kinds but not on the time: which clips a track draws and in what order, each
// video clip's transition under-layers, the track-matte sources, and whether the timeline is
// audio only. It is worked out once per timeline, so a plan costs what is on screen at `t`
// plus a binary search per track. Before this, every plan sorted every track, derived
// under-layers for every video clip whether it was on screen or not (each derivation mapping
// the whole track by id: O(clips²) per plan), and resolved every caption cue.

/**
 * When a lane's entries can draw. Each entry is the envelope of its windows: the earliest
 * `start`, and the latest `start + (end - start)` (the bound `layerIsActive` compares `t`
 * with, computed the same way, so it is the same float). Entries are sorted by start, and
 * `reach[i]` is the largest end among entries `0..i`, so a query walking back from the last
 * entry that has started stops as soon as nothing earlier can still be running.
 */
interface ActivitySpans {
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  readonly reach: readonly number[];
  /** The lane position each entry stands for. */
  readonly positions: readonly number[];
}

const NO_SPANS: ActivitySpans = { starts: [], ends: [], reach: [], positions: [] };

/**
 * @param windowsByPosition - Every `[start, end]` that can make the entry at each position draw.
 *   An entry with none, or only windows no `t` can satisfy (empty, NaN), is left out.
 */
function activitySpans(
  windowsByPosition: readonly (readonly (readonly [number, number])[])[],
): ActivitySpans {
  const entries: { start: number; end: number; position: number }[] = [];
  windowsByPosition.forEach((windows, position) => {
    let start = Infinity;
    let end = -Infinity;
    for (const [from, to] of windows) {
      const until = from + (to - from);
      // `from <= t && t < until` has a solution only when `from < until`; NaN never does.
      if (!(from < until)) continue;
      start = Math.min(start, from);
      end = Math.max(end, until);
    }
    if (start < end) entries.push({ start, end, position });
  });
  if (entries.length === 0) return NO_SPANS;
  entries.sort((a, b) => a.start - b.start);
  const reach: number[] = [];
  let furthest = -Infinity;
  for (const entry of entries) {
    furthest = Math.max(furthest, entry.end);
    reach.push(furthest);
  }
  return {
    starts: entries.map((entry) => entry.start),
    ends: entries.map((entry) => entry.end),
    reach,
    positions: entries.map((entry) => entry.position),
  };
}

/**
 * The positions whose envelope holds `t`, ascending: a superset of the entries with a live
 * window at `t`, which callers still test one by one. Abutting clips make this the one or two
 * clips under the playhead.
 */
function livePositions(spans: ActivitySpans, t: number): readonly number[] {
  let lo = 0;
  let hi = spans.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans.starts[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  const live: number[] = [];
  for (let i = lo - 1; i >= 0 && spans.reach[i]! > t; i -= 1) {
    if (spans.ends[i]! > t) live.push(spans.positions[i]!);
  }
  return live.length > 1 ? live.sort((a, b) => a - b) : live;
}

interface PlacedClip {
  readonly clip: Clip;
  readonly kind: ClipRenderKind;
  /** A video clip's transition under-layers, whether or not they are live. */
  readonly underlays: readonly Underlay[];
}

/** One track as `placedTrackLayers` walks it. */
interface TrackIndex {
  readonly track: Track;
  /** The clips in the compiler's placement order (`start`, stable). */
  readonly placed: readonly PlacedClip[];
  /** Over `placed` positions. */
  readonly spans: ActivitySpans;
}

interface CaptionTrackIndex {
  readonly track: Track;
  /** Over `track.clips` positions: captions burn in list order, not `start` order. */
  readonly spans: ActivitySpans;
}

interface TimelineIndex {
  /**
   * The asset-kind table this index was last confirmed against. Another table that agrees on
   * every asset the timeline uses (a caller passing an equal but fresh `assets` array) takes
   * this slot instead of forcing a rebuild.
   */
  assetKinds: ReadonlyMap<string, string>;
  /** Each asset id a clip uses, and the kind the index was built with for it. */
  readonly usedKinds: ReadonlyMap<string, string | undefined>;
  /** Aligned with `timeline.tracks`. */
  readonly tracks: readonly TrackIndex[];
  /** Visible caption tracks, in list order. */
  readonly captionTracks: readonly CaptionTrackIndex[];
  readonly matteSources: LayerMatteSources;
  /** How long the black stand-in of an audio-only timeline lasts; `null` when there is none. */
  readonly audioOnlyEnd: number | null;
}

const NO_UNDERLAYS: readonly Underlay[] = [];

function indexTrack(track: Track, assetKinds: ReadonlyMap<string, string>): TrackIndex {
  if (track.hidden === true) return { track, placed: [], spans: NO_SPANS };
  const ordered = [...track.clips].sort((a, b) => a.start - b.start);
  const byId = new Map(ordered.map((entry) => [entry.id, entry]));
  const placed = ordered.map((clip, position): PlacedClip => {
    const kind = clipKindOf(clip, assetKinds);
    const underlays =
      kind === 'video'
        ? transitionUnderlays(clip, position, ordered, byId, assetKinds)
        : NO_UNDERLAYS;
    return { clip, kind, underlays };
  });
  const spans = activitySpans(
    placed.map(({ clip, kind, underlays }) =>
      isDrawnClipKind(kind)
        ? [...underlays.map((underlay) => underlay.window), [clip.start, clip.end] as const]
        : [],
    ),
  );
  return { track, placed, spans };
}

function buildTimelineIndex(
  timeline: Timeline,
  assetKinds: ReadonlyMap<string, string>,
): TimelineIndex {
  const usedKinds = new Map<string, string | undefined>();
  let timelineEnd = 0;
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      usedKinds.set(clip.assetId, assetKinds.get(clip.assetId));
      timelineEnd = Math.max(timelineEnd, clip.end);
    }
  }
  const captionTracks = timeline.tracks
    .filter((track) => track.type === 'caption' && track.hidden !== true)
    .map((track) => ({
      track,
      spans: activitySpans(track.clips.map((clip) => [[clip.start, clip.end] as const])),
    }));
  const audioOnly =
    !hasPictureAnywhere(timeline, assetKinds) && hasAudioAnywhere(timeline, assetKinds);
  return {
    assetKinds,
    usedKinds,
    tracks: timeline.tracks.map((track) => indexTrack(track, assetKinds)),
    captionTracks,
    matteSources: layerMatteSources(timeline, assetKinds),
    audioOnlyEnd: audioOnly ? timelineEnd : null,
  };
}

/**
 * Keyed by the timeline object. Editing operations return a new timeline and never change one
 * in place, which is what makes the identity a sound key; the entry dies with the timeline.
 */
const timelineIndexes = new WeakMap<Timeline, TimelineIndex>();

function timelineIndexFor(
  timeline: Timeline,
  assetKinds: ReadonlyMap<string, string>,
): TimelineIndex {
  const cached = timelineIndexes.get(timeline);
  if (cached !== undefined) {
    if (cached.assetKinds === assetKinds) return cached;
    let agrees = true;
    for (const [assetId, kind] of cached.usedKinds) {
      if (assetKinds.get(assetId) !== kind) {
        agrees = false;
        break;
      }
    }
    if (agrees) {
      cached.assetKinds = assetKinds;
      return cached;
    }
  }
  const index = buildTimelineIndex(timeline, assetKinds);
  timelineIndexes.set(timeline, index);
  return index;
}

interface AssetTables {
  readonly kinds: ReadonlyMap<string, string>;
  readonly sizes: ReadonlyMap<string, readonly [number, number]>;
  readonly durations: ReadonlyMap<string, number>;
}

/** Keyed by the `assets` array, which the editor replaces rather than edits, like a timeline. */
const assetTablesByList = new WeakMap<readonly Asset[], AssetTables>();

function assetTablesFor(assets: readonly Asset[]): AssetTables {
  const cached = assetTablesByList.get(assets);
  if (cached !== undefined) return cached;
  const sizes = new Map<string, readonly [number, number]>();
  const durations = new Map<string, number>();
  for (const asset of assets) {
    // Display-corrected (PAR + rotation, PX2.9): the size the compiler decodes and fits.
    const display = assetDisplaySize(asset.media);
    if (display !== null) sizes.set(asset.id, [display.width, display.height]);
    if (asset.durationSeconds !== undefined) durations.set(asset.id, asset.durationSeconds);
  }
  const tables: AssetTables = {
    kinds: new Map(assets.map((asset) => [asset.id, asset.kind])),
    sizes,
    durations,
  };
  assetTablesByList.set(assets, tables);
  return tables;
}

function captionLayers(ctx: Context, index: TimelineIndex): FramePlanLayer[] {
  const layers: FramePlanLayer[] = [];
  for (const { track, spans } of index.captionTracks) {
    for (const position of livePositions(spans, ctx.t)) {
      const clip = track.clips[position]!;
      // Activity first: resolving a pre-v11 cue scans the whole transcript.
      if (!layerIsActive(clip.start, clip.end, ctx.t)) continue;
      const cue = resolveCaptionCue(clip, ctx.transcript);
      if (cue.text.trim() === '') continue;
      layers.push({
        ...baseLayer('caption', track.id, clip.id, ctx.t - clip.start),
        text: cue.text,
        blendMode: clip.blendMode ?? 'normal',
      });
    }
  }
  return layers;
}

function toMap<T>(
  source: ReadonlyMap<string, T> | Readonly<Record<string, T>> | undefined,
): ReadonlyMap<string, T> {
  if (source === undefined) return new Map();
  if (source instanceof Map) return source;
  return new Map(Object.entries(source as Readonly<Record<string, T>>));
}

/**
 * Frame pixels per project pixel on one axis (`frame_plan.authored_offset_scale`): keyframed
 * `x`/`y` are project pixels, and everything else a layer is placed by is already relative to
 * the frame it is drawn on. A non-positive project dimension leaves the axis unscaled.
 */
function authoredOffsetScale(frame: number, project: number): number {
  return project > 0 ? frame / project : 1;
}

/**
 * Describe the exported frame at `projectTime`, back to front.
 *
 * What does not depend on the time is indexed once per `timeline` object and `assets` array
 * (see "Per-timeline index"), so both must be treated as immutable, as the editor treats them:
 * an edit passes a new object.
 *
 * @param timeline - The timeline to describe.
 * @param assets - Project assets; probed `media.width/height` drive picture geometry.
 * @param projectTime - Sequence seconds.
 * @param resolution - The output frame (the project resolution for the preview).
 * @param options - Caption burn-in, probed source fps, transcript, and the project's frame when
 *   `resolution` is not it.
 * @returns The plan; never mutates its inputs.
 * @throws FramePlanError when `projectTime` is not finite.
 */
export function framePlanAt(
  timeline: Timeline,
  assets: readonly Asset[],
  projectTime: number,
  resolution: { readonly width: number; readonly height: number },
  options: FramePlanOptions = {},
): FramePlan {
  if (!Number.isFinite(projectTime)) {
    throw new FramePlanError(`Frame plan time must be finite, got ${String(projectTime)}.`);
  }
  const assetTables = assetTablesFor(assets);
  const index = timelineIndexFor(timeline, assetTables.kinds);
  const project = options.projectResolution ?? resolution;
  const ctx: Context = {
    t: projectTime,
    width: resolution.width,
    height: resolution.height,
    offsetScaleX: authoredOffsetScale(resolution.width, project.width),
    offsetScaleY: authoredOffsetScale(resolution.height, project.height),
    assetSizes: assetTables.sizes,
    assetDurations: assetTables.durations,
    sourceFps: toMap(options.sourceFps),
    sourceFrameTimes: toMap(options.sourceFrameTimes),
    transcript: options.transcript ?? [],
    matteSources: index.matteSources,
  };

  const layers: FramePlanLayer[] = [];
  // `tracks[0]` is the visual front, so tracks composite in reverse list order.
  const perTrack = index.tracks.map((lane) => trackLayers(ctx, lane));
  for (let i = perTrack.length - 1; i >= 0; i -= 1) layers.push(...(perTrack[i] ?? []));

  if (index.audioOnlyEnd !== null && layerIsActive(0, index.audioOnlyEnd, projectTime)) {
    // The compiler's black stand-in for an audio-only timeline, as long as the timeline.
    layers.push(baseLayer('solid', '', null, projectTime));
  }
  if (options.burnCaptions === true) layers.push(...captionLayers(ctx, index));

  const frameEffects = activeEffectLayersAt(timeline, projectTime).map(({ track, layer }) => ({
    trackId: track.id,
    layerId: layer.id,
    kind: layer.kind,
    effectId: layer.effectId,
    params: { ...layer.params },
    intensity: layer.intensity ?? 1,
    ...layerMaskPlan(layer, projectTime),
  }));

  return {
    time: projectTime,
    width: resolution.width,
    height: resolution.height,
    background: FRAME_PLAN_BACKGROUND,
    layers,
    frameEffects,
  };
}
