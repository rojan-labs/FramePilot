/**
 * The `masking` domain (plan 11, AM1.1): masks and cut-outs driven by plain requests.
 *
 * Two kinds of tool live here, split the way `transcribe` and `track_subject_automatically`
 * are. The HOST-MEASURED ones (`find_mask_targets`, `create_mask`, `remove_background`,
 * `track_mask`) carry no in-process body: the model states an objective, the desktop executor
 * measures the media in an isolated pack worker, and the orchestrator turns the validated
 * measurement into editor-core commands ({@link maskingOpsFromMeasurement}). The IN-PROCESS
 * ones (`refine_mask`, `put_text_behind_subject`, `get_masks`, `delete_mask`) only rearrange
 * what the project already holds.
 *
 * In both, the model picks WHICH candidate and WHAT purpose; it never supplies a coordinate.
 * The names of the host-measured tools are constants rather than inline literals because the
 * desktop executor routes on them, exactly as it does for `track_subject_automatically`.
 */
import { z } from 'zod/v4';
import {
  EDGE_STYLE_CATALOG,
  EDGE_STYLE_EFFECT_TYPE,
  EDGE_STYLE_PARAMS,
  masksOf,
  resolveEdgeStyleParams,
  type Clip,
  type EdgeStyleKind,
  type MaskLayer,
  type Project,
} from '@framepilot/timeline-schema';
import {
  CLIP_BLUR_EFFECT_TYPE,
  COLOR_GRADE_EFFECT_TYPE,
  assetDisplaySize,
  correctionLimitReason,
  cutoutHeldUnderTransition,
  framePlanAt,
  maskedCorrections,
  syntheticClipKind,
  type Operation,
} from '@framepilot/editor-core';
import { gradeParamWords } from '../clip-treatments.js';
import type { ToolContext } from '../tool-context.js';
import type { ToolSpec } from '../tool-registry.js';
import { NothingToChangeError, ToolRefusalError } from '../tool-refusal.js';
import {
  CREATE_MASK_TOOL_NAME,
  CREATE_SHAPE_MASK_TOOL_NAME,
  CreateMaskMeasurementSchema,
  CreateShapeMaskMeasurementSchema,
  FIND_MASK_TARGETS_TOOL_NAME,
  REMOVE_BACKGROUND_TOOL_NAME,
  TRACK_MASK_TOOL_NAME,
  TrackMaskMeasurementSchema,
  MaskCandidateIdSchema,
  REFRAME_TO_SUBJECT_TOOL_NAME,
  ReframeToSubjectArgsSchema,
  ReframeToSubjectMeasurementSchema,
  type MaskReviewReport,
} from '../masking/contracts.js';
import { reframeToSubjectEdit, reframeToSubjectTarget } from '../masking/reframe-to-subject.js';
import { parseCandidateId } from '../masking/candidate-id.js';
import { attestMaskGeometry } from '../masking/geometry-provenance.js';
import { USER_NUMBERS_NOT_TYPED, numbersWereTyped } from '../masking/geometry-provenance.js';
import {
  MASK_EDGE_INTENTS,
  MASK_EFFECT_INTENTS,
  MASK_GROW_INTENTS,
  MASK_PURPOSES,
  MASK_STRENGTH_INTENTS,
  growStepPx,
  matteEdgeFor,
  resolveEffectIntent,
  shapeEdgeFor,
  strengthenedParams,
  type MaskEffectIntent,
  type MaskStrengthIntent,
} from '../masking/intent-tables.js';
import {
  MASK_SHAPES,
  MaskCommandChain,
  buildCreateMaskOps,
  buildTrackMaskOps,
  clipOnTimeline,
  clipWithSize,
  maskOnClip,
  type BuiltMask,
  type CreateMaskIntent,
} from '../masking/mask-builders.js';
import {
  AI_SHAPE_PRESETS,
  SHAPE_DIRECTIONS,
  SHAPE_SIDES,
  buildShapePresetMaskOps,
  type CreateShapeMaskIntent,
} from '../masking/shape-presets.js';
import { boolean, bundledFontFamily, cssFontWeight, numeric, seconds } from './tool-args.js';
import { analysisTool, jsonSchema, mutateTool, readTool } from './tool-factories.js';
import { MAX_TITLE_BOX_WIDTH_PERCENT, largestFittingSizePercent } from '../overlay-fit.js';

const unit = numeric(z.number().min(0).max(1));

const UserShapeSchema = z
  .object({
    shape: z.enum(['rectangle', 'ellipse']),
    /** Fractions of the picture: left, top, width, height. */
    x: unit,
    y: unit,
    width: unit,
    height: unit,
  })
  .strict();

export const FindMaskTargetsArgsSchema = z
  .object({
    clipId: z.string().min(1),
    /** The editor's own words for the target: "the red car", "everyone's faces". */
    description: z.string().min(1).max(200),
    /** Timeline seconds to look in; omit for the whole clip. */
    range: z.object({ start: seconds, end: seconds }).strict().optional(),
  })
  .strict();

export const CreateMaskArgsSchema = z
  .object({
    clipId: z.string().min(1),
    candidateId: MaskCandidateIdSchema.optional(),
    userShape: UserShapeSchema.optional(),
    precision: z.enum(['cutout', 'shape']),
    shape: z.enum(MASK_SHAPES).optional(),
    purpose: z.enum(MASK_PURPOSES),
    effect: z.enum(MASK_EFFECT_INTENTS).optional(),
    edge: z.enum(MASK_EDGE_INTENTS).default('soft'),
    track: boolean().default(false),
  })
  .strict();

const UserBoxSchema = z
  .object({
    /** Fractions of the picture: left, top, width, height. */
    x: unit,
    y: unit,
    width: unit,
    height: unit,
  })
  .strict();

export const CreateShapeMaskArgsSchema = z
  .object({
    clipId: z.string().min(1),
    preset: z.enum(AI_SHAPE_PRESETS),
    /** Place the preset on this measured subject (from find_mask_targets). */
    candidateId: MaskCandidateIdSchema.optional(),
    /** Place the preset in this box, ONLY with numbers the editor typed. */
    userBox: UserBoxSchema.optional(),
    /** split: the side kept; gradient: the side that stays opaque. */
    side: z.enum(SHAPE_SIDES).optional(),
    /** mirror: which way the band runs. */
    direction: z.enum(SHAPE_DIRECTIONS).optional(),
    /**
     * star: points; polygon: sides (3–64). A count, never a coordinate. Named `count`, not
     * `points`, so the dispatch-boundary audit that bans vertex-list parameters stays strict.
     */
    count: numeric(z.number().int().min(3).max(64)).optional(),
    purpose: z.enum(MASK_PURPOSES).default('cutout'),
    effect: z.enum(MASK_EFFECT_INTENTS).optional(),
    edge: z.enum(MASK_EDGE_INTENTS).default('soft'),
  })
  .strict();

const LAYER_CHANNELS = ['alpha', 'luma', 'inverted-alpha', 'inverted-luma'] as const;

export const MaskWithLayerArgsSchema = z
  .object({
    clipId: z.string().min(1),
    /** The clip whose picture becomes the mask — a title for text-as-mask. */
    sourceClipId: z.string().min(1).optional(),
    /** Or a whole track. */
    sourceTrackId: z.string().min(1).optional(),
    channel: z.enum(LAYER_CHANNELS).default('alpha'),
  })
  .strict();

export const RemoveBackgroundArgsSchema = z
  .object({ clipId: z.string().min(1), candidateId: MaskCandidateIdSchema.optional() })
  .strict();

export const TrackMaskArgsSchema = z
  .object({
    clipId: z.string().min(1),
    maskId: z.string().min(1),
    method: z.enum(['position', 'position-scale-rotation', 'perspective']).optional(),
  })
  .strict();

const REFUSE_BOTH_SOURCES =
  'Pass either candidateId or userShape, not both: a mask has one source.';
const REFUSE_NO_SOURCE =
  'create_mask needs a candidateId from find_mask_targets, or a userShape the editor typed. ' +
  'Call find_mask_targets for the clip first.';
const REFUSE_USER_CUTOUT =
  'A cut-out follows a subject, so it needs a candidateId. Use precision "shape" with userShape.';

/**
 * The rules `create_mask` arguments obey beyond their types. Shared with the desktop executor,
 * so a call that would be refused is refused BEFORE a pack worker runs for minutes.
 *
 * @throws ToolRefusalError with the remedy.
 */
export function createMaskIntent(
  rawArgs: unknown,
  ctx: Pick<ToolContext, 'userNumbers' | 'userPickedCandidateIds'>,
): CreateMaskIntent {
  const intent = createMaskRequest(rawArgs);
  assertCandidateUsable(intent.candidateId, ctx);
  if (intent.userShape !== undefined) {
    const { x, y, width, height } = intent.userShape;
    if (!numbersWereTyped([x, y, width, height], ctx.userNumbers ?? [])) {
      throw new ToolRefusalError(USER_NUMBERS_NOT_TYPED);
    }
  }
  return intent;
}

/**
 * The structural half of {@link createMaskIntent}: everything that can be judged from the
 * arguments alone. The desktop executor uses it, because whether the editor typed a number is
 * a fact about the CONVERSATION, which only the orchestrator holds — and the orchestrator
 * checks it before anything is built.
 */
export function createMaskRequest(rawArgs: unknown): CreateMaskIntent {
  const args = CreateMaskArgsSchema.parse(rawArgs);
  if (args.candidateId !== undefined && args.userShape !== undefined) {
    throw new ToolRefusalError(REFUSE_BOTH_SOURCES);
  }
  if (args.candidateId === undefined && args.userShape === undefined) {
    throw new ToolRefusalError(REFUSE_NO_SOURCE);
  }
  if (args.userShape !== undefined && args.precision === 'cutout') {
    throw new ToolRefusalError(REFUSE_USER_CUTOUT);
  }
  return {
    clipId: args.clipId,
    ...(args.candidateId === undefined ? {} : { candidateId: args.candidateId }),
    ...(args.userShape === undefined ? {} : { userShape: args.userShape }),
    precision: args.precision,
    ...(args.shape === undefined ? {} : { shape: args.shape }),
    purpose: args.purpose,
    ...(args.effect === undefined ? {} : { effect: args.effect }),
    edge: args.edge,
    track: args.track,
  };
}

const REFUSE_BOTH_PLACEMENTS =
  'Pass candidateId or userBox, not both: a shape mask has one placement. Omit both to place ' +
  'it on the frame.';

/**
 * The structural half of {@link createShapeMaskIntent}: what the arguments alone decide. The
 * desktop executor uses it; whether the editor typed the numbers is the orchestrator's check.
 */
export function createShapeMaskRequest(rawArgs: unknown): CreateShapeMaskIntent {
  const args = CreateShapeMaskArgsSchema.parse(rawArgs);
  if (args.candidateId !== undefined && args.userBox !== undefined) {
    throw new ToolRefusalError(REFUSE_BOTH_PLACEMENTS);
  }
  if (args.userBox !== undefined && (args.userBox.width <= 0 || args.userBox.height <= 0)) {
    throw new ToolRefusalError('userBox needs a width and a height above zero.');
  }
  return {
    clipId: args.clipId,
    preset: args.preset,
    ...(args.candidateId === undefined ? {} : { candidateId: args.candidateId }),
    ...(args.userBox === undefined ? {} : { userBox: args.userBox }),
    ...(args.side === undefined ? {} : { side: args.side }),
    ...(args.direction === undefined ? {} : { direction: args.direction }),
    ...(args.count === undefined ? {} : { points: args.count }),
    purpose: args.purpose,
    ...(args.effect === undefined ? {} : { effect: args.effect }),
    edge: args.edge,
  };
}

/**
 * The rules `create_shape_mask` arguments obey beyond their types, refused before the host runs.
 *
 * @throws ToolRefusalError with the remedy.
 */
export function createShapeMaskIntent(
  rawArgs: unknown,
  ctx: Pick<ToolContext, 'userNumbers' | 'userPickedCandidateIds'>,
): CreateShapeMaskIntent {
  const intent = createShapeMaskRequest(rawArgs);
  assertCandidateUsable(intent.candidateId, ctx);
  if (intent.userBox !== undefined) {
    const { x, y, width, height } = intent.userBox;
    if (!numbersWereTyped([x, y, width, height], ctx.userNumbers ?? [])) {
      throw new ToolRefusalError(USER_NUMBERS_NOT_TYPED);
    }
  }
  return intent;
}

/** The refusal for a candidate the editor was asked to choose and has not chosen. */
export const CANDIDATE_NEEDS_EDITOR_PICK =
  'That candidate is one the editor has to choose: find_mask_targets could not tell which ' +
  'thing they meant, and FramePilot has shown them the choices. Nothing was masked. Wait for ' +
  'their pick — it arrives as their next message — and do not choose for them.';

/**
 * A pick-required id is usable only once the editor has written it (the sidebar picker does).
 *
 * @throws ToolRefusalError when the editor has not picked it.
 */
export function assertCandidateUsable(
  candidateId: string | undefined,
  ctx: Pick<ToolContext, 'userPickedCandidateIds'>,
): void {
  if (candidateId === undefined) return;
  if (parseCandidateId(candidateId)?.pickRequired !== true) return;
  if ((ctx.userPickedCandidateIds ?? []).includes(candidateId)) return;
  throw new ToolRefusalError(CANDIDATE_NEEDS_EDITOR_PICK);
}

/** `remove_background` is `create_mask` with its answers filled in. */
export function removeBackgroundIntent(
  rawArgs: unknown,
  ctx: Pick<ToolContext, 'userPickedCandidateIds'>,
): CreateMaskIntent {
  const intent = removeBackgroundRequest(rawArgs);
  assertCandidateUsable(intent.candidateId, ctx);
  return intent;
}

/** The structural half of {@link removeBackgroundIntent}, for the desktop executor. */
export function removeBackgroundRequest(rawArgs: unknown): CreateMaskIntent {
  const args = RemoveBackgroundArgsSchema.parse(rawArgs);
  return {
    clipId: args.clipId,
    ...(args.candidateId === undefined ? {} : { candidateId: args.candidateId }),
    precision: 'cutout',
    purpose: 'cutout',
    edge: 'soft',
    track: false,
  };
}

/** Refuses a masked grade on a shot that already has every correction it can take. */
function assertRoomForEffect(
  intent: { readonly clipId: string; readonly effect?: MaskEffectIntent | undefined },
  ctx: ToolContext,
): void {
  if (intent.effect === undefined) return;
  const resolved = resolveEffectIntent(intent.effect);
  if (!resolved.ok || resolved.effect.type !== COLOR_GRADE_EFFECT_TYPE) return;
  const full = correctionLimitReason(clipOnTimeline(ctx.project, intent.clipId));
  if (full !== null) throw new ToolRefusalError(full);
}

/**
 * Everything about a host-measured masking call that can be refused BEFORE the host is asked,
 * so a call that cannot land never spends a pack job — minutes of one, for a track or a matte.
 *
 * @throws ToolRefusalError with the remedy.
 */
export function preflightMaskingCall(toolName: string, rawArgs: unknown, ctx: ToolContext): void {
  if (toolName === CREATE_MASK_TOOL_NAME) assertRoomForEffect(createMaskIntent(rawArgs, ctx), ctx);
  else if (toolName === REMOVE_BACKGROUND_TOOL_NAME) removeBackgroundIntent(rawArgs, ctx);
  else if (toolName === CREATE_SHAPE_MASK_TOOL_NAME)
    assertRoomForEffect(createShapeMaskIntent(rawArgs, ctx), ctx);
  else if (toolName === REFRAME_TO_SUBJECT_TOOL_NAME) reframeToSubjectTarget(ctx.project, rawArgs);
}

/** A host-measured masking result, ready for the orchestrator to assemble. */
export interface MaskingMeasuredEdit {
  readonly operations: Operation[];
  readonly clipId: string;
  readonly maskId: string;
  readonly needsReview: MaskReviewReport['needsReview'];
  readonly trackConfidence?: MaskReviewReport['trackConfidence'];
  /** Frames that passed the pack's checks and frames it flagged, for a cut-out. */
  readonly frames?: MaskReviewReport['frames'];
  /**
   * What a visual spot check would ask, when this edit put a mask ON something. Absent for a
   * track of an existing mask: there is no "is it the right thing?" left to ask.
   */
  readonly target?: {
    readonly label: string;
    readonly purpose: 'cutout' | 'hide' | 'effect';
    readonly candidateScore?: number;
    /** The editor picked the candidate or typed the shape: never second-guessed. */
    readonly editorChose: boolean;
  };
  /**
   * The result the model reads, for an edit that is not a mask (`reframe_to_subject` keyframes a
   * clip's transform): replaces the mask review sentence and report, which would describe a
   * mask this edit never made.
   */
  readonly result?: { readonly note: string; readonly data: Readonly<Record<string, unknown>> };
}

/** Thrown when a host payload does not survive its schema. */
export class UnusableMaskingPayloadError extends Error {
  public constructor() {
    super('The masking host returned a measurement FramePilot could not read.');
    this.name = 'UnusableMaskingPayloadError';
  }
}

/**
 * Turn the host's measurement for a masking call into validated editor-core operations.
 *
 * @param toolName - One of the host-measured mutation tools.
 * @param rawArgs - The call's arguments, as the model sent them.
 * @param payload - `HostToolOutcome.data`, untrusted until parsed here.
 * @throws UnusableMaskingPayloadError for a malformed payload; ToolRefusalError for a refusal.
 */
export function maskingOpsFromMeasurement(
  toolName: string,
  rawArgs: unknown,
  payload: unknown,
  ctx: ToolContext,
): MaskingMeasuredEdit {
  if (toolName === REFRAME_TO_SUBJECT_TOOL_NAME) {
    const parsed = ReframeToSubjectMeasurementSchema.safeParse(payload);
    if (!parsed.success) throw new UnusableMaskingPayloadError();
    const edit = reframeToSubjectEdit(ctx.project, rawArgs, parsed.data);
    return {
      operations: edit.operations,
      clipId: parsed.data.clipId,
      maskId: parsed.data.maskId,
      needsReview: [],
      result: { note: edit.note, data: edit.data },
    };
  }
  if (toolName === TRACK_MASK_TOOL_NAME) {
    const args = TrackMaskArgsSchema.parse(rawArgs);
    const parsed = TrackMaskMeasurementSchema.safeParse(payload);
    if (!parsed.success) throw new UnusableMaskingPayloadError();
    if (parsed.data.clipId !== args.clipId || parsed.data.maskId !== args.maskId) {
      throw new ToolRefusalError(
        'The measurement is for a different mask, so nothing was applied.',
      );
    }
    const built = buildTrackMaskOps(ctx.project, args.clipId, args.maskId, parsed.data.track);
    return {
      ...measuredEdit(args.clipId, built, parsed.data.track.flagged, parsed.data.track),
    };
  }
  if (toolName === CREATE_SHAPE_MASK_TOOL_NAME) {
    const shape = createShapeMaskIntent(rawArgs, ctx);
    const parsed = CreateShapeMaskMeasurementSchema.safeParse(payload);
    if (!parsed.success) throw new UnusableMaskingPayloadError();
    if (parsed.data.clipId !== shape.clipId) {
      throw new ToolRefusalError(
        'The measurement is for a different clip, so nothing was applied.',
      );
    }
    const measured = parsed.data.candidate;
    if (shape.candidateId !== undefined && measured?.candidateId !== shape.candidateId) {
      throw new ToolRefusalError(
        'The measurement is for a different candidate, so nothing was applied.',
      );
    }
    const built = buildShapePresetMaskOps(ctx.project, shape, measured);
    return {
      ...measuredEdit(shape.clipId, built, []),
      // A preset put ON a subject can be spot-checked like any mask on a subject; one placed
      // on the frame or from the editor's numbers has no "is it the right thing?" to ask.
      ...(measured === undefined
        ? {}
        : {
            target: {
              label: measured.label,
              purpose: shape.purpose,
              candidateScore: measured.score,
              editorChose: parseCandidateId(measured.candidateId)?.pickRequired === true,
            },
          }),
    };
  }
  const intent =
    toolName === REMOVE_BACKGROUND_TOOL_NAME
      ? removeBackgroundIntent(rawArgs, ctx)
      : createMaskIntent(rawArgs, ctx);
  const parsed = CreateMaskMeasurementSchema.safeParse(payload);
  if (!parsed.success) throw new UnusableMaskingPayloadError();
  const built = buildCreateMaskOps(ctx.project, intent, parsed.data);
  const candidate = parsed.data.candidate;
  const target: NonNullable<MaskingMeasuredEdit['target']> = {
    label:
      candidate?.label ??
      (intent.userShape === undefined ? 'main subject' : 'area the editor described'),
    purpose: intent.purpose,
    ...(candidate === undefined ? {} : { candidateScore: candidate.score }),
    editorChose:
      intent.userShape !== undefined ||
      (intent.candidateId !== undefined &&
        parseCandidateId(intent.candidateId)?.pickRequired === true),
  };
  if (parsed.data.precision === 'cutout') {
    return {
      ...measuredEdit(intent.clipId, built, parsed.data.needsReview),
      frames: { passedChecks: parsed.data.verifiedFrames, flagged: parsed.data.flaggedFrames },
      target,
    };
  }
  return {
    ...measuredEdit(intent.clipId, built, parsed.data.track?.flagged ?? [], parsed.data.track),
    target,
  };
}

function measuredEdit(
  clipId: string,
  built: BuiltMask,
  needsReview: MaskReviewReport['needsReview'],
  track?: {
    readonly frames: number;
    readonly worstResidualPx: number;
    readonly flagged: readonly unknown[];
  },
): MaskingMeasuredEdit {
  return {
    operations: built.operations,
    clipId,
    maskId: built.maskId,
    needsReview: needsReview.map((range) => ({ start: range.start, end: range.end })),
    ...(track === undefined
      ? {}
      : {
          trackConfidence: {
            frames: track.frames,
            worstResidualPx: track.worstResidualPx,
            flaggedCount: track.flagged.length,
          },
        }),
  };
}

/**
 * Put ranges nobody could vouch for on the mask's own review list (AM3.2 `unsure`).
 *
 * A matte and a tracked shape each carry a review list the Inspector shows; an untracked shape
 * has none, and gets no operation — the ranges are still reported in the result.
 *
 * @param project - The project WITH the new mask applied.
 */
export function flagMaskForReviewOps(
  project: ToolContext['project'],
  clipId: string,
  maskId: string,
  ranges: readonly { readonly start: number; readonly end: number }[],
): Operation[] {
  if (ranges.length === 0) return [];
  const mask = maskOnClip(clipWithSize(project, clipId).clip, maskId);
  const review = mask.kind === 'matte' ? mask.review : mask.tracking?.review;
  if (review === undefined) return [];
  const next = {
    flagged: [
      ...review.flagged,
      ...ranges.map((range) => ({ start: range.start, end: range.end })),
    ],
    approved: review.approved.map((range) => ({ ...range })),
    locked: [...review.locked],
  };
  const chain = new MaskCommandChain(project);
  chain.run(
    mask.kind === 'matte'
      ? { type: 'review_matte', clipId, maskId, review: next }
      : { type: 'review_mask_track', clipId, maskId, review: next },
  );
  return chain.operations;
}

const HOST_MEASURED = {
  version: '1',
  // Not `vision`: that capability withholds a tool from a model that cannot SEE, because its
  // output is a picture. These return measurements and ids, which any model can act on.
  capabilities: ['masking'],
  cost: 'high',
  latency: 'slow',
  hostUiOnly: true,
  mutates: false,
  available: true,
  kind: 'analysis',
} as const;

const hostMeasured = (
  name: string,
  description: string,
  schema: z.ZodType,
  permissions: NonNullable<ToolSpec['permissions']>,
): ToolSpec => ({
  ...HOST_MEASURED,
  name,
  description,
  permissions,
  parameters: jsonSchema(schema),
  parse: (rawArgs) => schema.parse(rawArgs),
});

/** The effect a mask limits, in words, and a correction's place in the drawing order. */
function limitedEffectFields(clip: Clip, mask: MaskLayer): Record<string, unknown> {
  if (mask.target.kind !== 'effect') return {};
  const { effectId } = mask.target;
  const effect = clip.effects.find((candidate) => candidate.id === effectId);
  if (effect === undefined) return {};
  if (effect.type === CLIP_BLUR_EFFECT_TYPE) {
    return { does: `blur: amount ${String(effect.params.amount)}` };
  }
  if (effect.type !== COLOR_GRADE_EFFECT_TYPE) return { does: effect.type };
  return {
    does: `grade: ${gradeParamWords(effect)}`,
    order: maskedCorrections(clip).indexOf(effect) + 1,
  };
}

/**
 * A cut-out made for fewer frames than the transition it is under plays (#161). New ones cover
 * it, so this is an older cut-out, or a shot sped up or a transition lengthened since. Said only
 * then, and only as a fact: a second cut-out would stack on this one, so it names the order.
 */
const CUTOUT_HELD_FACT =
  'stops short of the transition: its edge holds still while the picture plays on, which shows if ' +
  'the subject moves. A cut-out made now covers it, once this one is deleted.';

/** How one mask reads in `get_masks`: what it is, what it limits, and what still needs a look. */
function maskRow(project: Project, clip: Clip, mask: MaskLayer): Record<string, unknown> {
  const review = mask.kind === 'matte' ? mask.review : mask.tracking?.review;
  return {
    maskId: mask.id,
    name: mask.name,
    kind: mask.kind,
    target: mask.target.kind === 'effect' ? `effect:${mask.target.effectId}` : 'clip',
    ...limitedEffectFields(clip, mask),
    mode: mask.mode,
    inverted: mask.invert,
    enabled: mask.enabled,
    tracked: mask.tracking !== undefined,
    space: mask.space,
    // Never "verified": the Inspector's review list is the only place that word is earned.
    review:
      review === undefined
        ? 'none'
        : review.flagged.length === 0
          ? 'nothing flagged'
          : 'needs a look',
    flaggedCount: review?.flagged.length ?? 0,
    ...(cutoutHeldUnderTransition(project, { ...clip, masks: [mask] })
      ? { underTransition: CUTOUT_HELD_FACT }
      : {}),
  };
}

const RefineMaskArgsSchema = z
  .object({
    clipId: z.string().min(1),
    maskId: z.string().min(1),
    edge: z.enum(MASK_EDGE_INTENTS).optional(),
    grow: z.enum(MASK_GROW_INTENTS).optional(),
    mode: z.enum(['add', 'subtract', 'intersect']).optional(),
    invert: boolean().optional(),
    /** MK9.4: `frame` holds a shape still on the output frame while the picture moves under it. */
    space: z.enum(['source', 'frame']).optional(),
    /** How much the grade or blur this mask limits does: one step per call. */
    strength: z.enum(MASK_STRENGTH_INTENTS).optional(),
    /** Where this mask's correction draws among the clip's masked corrections. */
    order: z.enum(['first', 'last']).optional(),
  })
  .strict();

/** One step on the effect a mask limits, by its own id so its masks and its place stay. */
function strengthOperation(clip: Clip, mask: MaskLayer, strength: MaskStrengthIntent): Operation {
  const effectId = mask.target.kind === 'effect' ? mask.target.effectId : undefined;
  const effect = clip.effects.find((candidate) => candidate.id === effectId);
  if (effect === undefined) {
    throw new ToolRefusalError(
      'This mask limits no effect: it cuts the clip out, so it has no strength to change.',
    );
  }
  const params = strengthenedParams(effect, strength);
  if (Object.keys(params).length === 0) {
    throw new NothingToChangeError(
      `Nothing to change: what this mask limits is already as ${
        strength === 'stronger' ? 'strong' : 'weak'
      } as it goes.`,
      'it is already at its limit',
    );
  }
  return { type: 'set_effect_params', clipId: clip.id, effectId: effect.id, params };
}

/**
 * The mask list with one correction's masks moved, so it draws first or last of the corrections.
 * The list draws from the bottom up; the masks keep their order among themselves, so every other
 * stack on the clip is unchanged.
 */
function orderedMaskIds(clip: Clip, mask: MaskLayer, order: 'first' | 'last'): string[] {
  const { target } = mask;
  const corrections = maskedCorrections(clip);
  if (target.kind !== 'effect' || !corrections.some((effect) => effect.id === target.effectId)) {
    throw new ToolRefusalError(
      'Only a masked correction has a drawing order: this mask does not limit a grade.',
    );
  }
  const edge = order === 'first' ? corrections.at(0) : corrections.at(-1);
  if (edge?.id === target.effectId) {
    throw new NothingToChangeError(
      `Nothing to change: this correction is already drawn ${order}.`,
      `it is already drawn ${order}`,
    );
  }
  const isMoved = (other: MaskLayer): boolean =>
    other.target.kind === 'effect' && other.target.effectId === target.effectId;
  const moved = masksOf(clip).filter(isMoved);
  const others = masksOf(clip).filter((other) => !isMoved(other));
  const stack = order === 'last' ? [...moved, ...others] : [...others, ...moved];
  return stack.map(({ id }) => id);
}

function refineMaskOps(args: z.infer<typeof RefineMaskArgsSchema>, ctx: ToolContext): Operation[] {
  const { clip, size } = clipWithSize(ctx.project, args.clipId);
  const mask = maskOnClip(clip, args.maskId);
  const changes: Record<string, number | string | boolean | Record<string, number>> = {};
  if (args.edge !== undefined) {
    if (mask.kind === 'matte') {
      const edge = matteEdgeFor(args.edge, size);
      changes.edgeMode = edge.edgeMode;
      changes.finesse = { ...mask.finesse, blurPx: edge.blurPx };
    } else {
      Object.assign(changes, shapeEdgeFor(args.edge, size));
    }
  }
  if (args.grow !== undefined) {
    const step = growStepPx(args.grow, size);
    if (mask.kind === 'matte') changes.edgeShiftPx = mask.edgeShiftPx + step;
    else changes.expansionPx = mask.expansionPx + step;
  }
  if (args.mode !== undefined) changes.mode = args.mode;
  if (args.invert !== undefined) changes.invert = args.invert;
  const moveSpace = args.space !== undefined && args.space !== mask.space;
  if (
    Object.keys(changes).length === 0 &&
    !moveSpace &&
    args.strength === undefined &&
    args.order === undefined
  ) {
    throw new ToolRefusalError(
      'refine_mask was given nothing to change. Pass edge, grow, mode, invert, space, strength or order.',
    );
  }
  const chain = new MaskCommandChain(ctx.project);
  if (Object.keys(changes).length > 0) {
    chain.run({
      type: 'set_mask_properties',
      clipId: clip.id,
      maskId: mask.id,
      sourceTime: clip.sourceStart,
      changes,
    });
  }
  // The Inspector's "Fixed to" toggle: the same command, so the same refusals (a key, a
  // cut-out or a tracked mask follows the picture).
  if (moveSpace) {
    chain.run({ type: 'set_mask_space', clipId: clip.id, maskId: mask.id, space: args.space! });
  }
  if (args.strength !== undefined) {
    chain.append([strengthOperation(clip, mask, args.strength)], 'Change what the mask limits');
  }
  if (args.order !== undefined) {
    chain.run({
      type: 'reorder_masks',
      clipId: clip.id,
      maskIds: orderedMaskIds(clip, mask, args.order),
    });
  }
  return chain.operations;
}

const TextStyleSchema = z
  .object({
    sizePercent: numeric(z.number().positive().max(100)).optional(),
    color: z.string().optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
    xPercent: numeric(z.number().min(0).max(100)).optional(),
    yPercent: numeric(z.number().min(0).max(100)).optional(),
    fontFamily: bundledFontFamily.optional(),
    fontWeight: cssFontWeight.optional(),
  })
  .strict();

/** The `text` effect's own parameter names for a style the model states in tool vocabulary. */
function textStyleParams(style: z.infer<typeof TextStyleSchema>): Record<string, unknown> {
  const { sizePercent, ...rest } = style;
  return {
    ...(sizePercent === undefined ? {} : { fontSizePercent: sizePercent }),
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
  };
}

/**
 * The title's style, fitted so no word runs out of the frame.
 *
 * The captured 2026-09-23 run set "MOTION" at 20 % of the frame height behind the speaker:
 * wider than a 9:16 frame, so it ran off both sides. `add_text_layer` already fits its titles
 * rather than refusing them (refusing cost whole titles in earlier runs); a title behind a
 * subject is the same text effect and gets the same rule: widen the box to the safe width
 * first, then bring the size down to the largest that fits. `measure_subject` measures that
 * size with the export's rasterizer; this computes the same number from glyph metrics
 * generated from the same font files (`title-metrics.generated.ts`), so a size it returned
 * stays that size and a call that skipped it is still held inside the frame.
 */
function fitTitleStyle(
  text: string,
  params: Record<string, unknown>,
  resolution: { readonly width: number; readonly height: number },
): Record<string, unknown> {
  const size = typeof params.fontSizePercent === 'number' ? params.fontSizePercent : undefined;
  if (size === undefined) return params;
  const family = typeof params.fontFamily === 'string' ? params.fontFamily : undefined;
  const weight = typeof params.fontWeight === 'number' ? params.fontWeight : undefined;
  const font = {
    ...(family === undefined ? {} : { fontFamily: family }),
    ...(weight === undefined ? {} : { fontWeight: weight }),
  };
  const boxed = { ...params, boxWidthPercent: MAX_TITLE_BOX_WIDTH_PERCENT };
  // Measured as the export draws it (ink, stroke and padding), the same way the engine's
  // subject-layout route fits a title, so a size `measure_subject` returned stays that size.
  const fits = largestFittingSizePercent(text, MAX_TITLE_BOX_WIDTH_PERCENT, resolution, font);
  if (fits === undefined || fits <= 0 || size <= fits) return boxed;
  return { ...boxed, fontSizePercent: fits };
}

const MeasureSubjectArgsSchema = z
  .object({
    clipId: z.string().min(1),
    start: numeric(z.number().nonnegative()).optional(),
    end: numeric(z.number().positive()).optional(),
    text: z.string().min(1).optional(),
    style: TextStyleSchema.optional(),
  })
  .strict();

const FollowSubjectArgsSchema = z
  .object({
    /** The clip whose tracked mask is followed. */
    clipId: z.string().min(1),
    maskId: z.string().min(1),
    /** The clip that should follow it. */
    targetClipId: z.string().min(1),
    /** A mask on the target clip. Omit to make the target CLIP itself follow (a title). */
    targetMaskId: z.string().min(1).optional(),
  })
  .strict();

/** MO-14: a clip transform that follows a track needs a schema field nobody has approved. */
const REFUSE_FOLLOW_CLIP =
  'A text overlay or other overlay cannot follow a tracked subject yet, so nothing was changed: FramePilot ' +
  'can make a MASK follow a track, not a clip. Tell the editor this is not available yet. To ' +
  'make a mask on that clip follow the subject instead, pass its targetMaskId.';

/**
 * `follow_subject`, the half that exists: a mask reuses another mask's measured track
 * (`use_track`). The clip half waits on MO-14 and is refused rather than approximated.
 */
function followSubjectOps(
  args: z.infer<typeof FollowSubjectArgsSchema>,
  ctx: ToolContext,
): Operation[] {
  const source = maskOnClip(clipWithSize(ctx.project, args.clipId).clip, args.maskId);
  if (source.tracking === undefined) {
    throw new ToolRefusalError(
      'That mask is not tracked, so there is nothing to follow. Call track_mask for it first, ' +
        'then call follow_subject again.',
    );
  }
  if (args.targetMaskId === undefined) throw new ToolRefusalError(REFUSE_FOLLOW_CLIP);
  const target = clipWithSize(ctx.project, args.targetClipId).clip;
  const targetMask = maskOnClip(target, args.targetMaskId);
  if (target.id === args.clipId && targetMask.id === source.id) {
    throw new ToolRefusalError('A mask cannot follow itself. Pass a different targetMaskId.');
  }
  // The track was MEASURED for the source mask; reusing it authors nothing new.
  return attestMaskGeometry(
    [
      {
        type: 'use_track',
        fromClipId: args.clipId,
        fromMaskId: source.id,
        to: { clipId: target.id, maskId: targetMask.id },
      } as Operation,
    ],
    { kind: 'measurement', engine: `track:${source.tracking.artifact.key}` },
  );
}

const REFUSE_LAYER_SOURCE =
  'mask_with_layer needs exactly one source: sourceClipId (a clip, such as a text overlay) or ' +
  'sourceTrackId (a whole track). Call get_clips for real ids.';

/** `mask_with_layer`: one `add_track_matte`, the command the Mask tab's Track matte row runs. */
/**
 * A title is drawn, not footage: it has no picture size to store a mask in. "Measure this media
 * first" sent the model to measure something that can never be measured.
 */
const REFUSE_TITLE_AS_MASKED =
  'clipId is a text or shape overlay, and an overlay cannot be masked by another layer. To show ' +
  'footage inside the text, pass the FOOTAGE as clipId and this overlay as sourceClipId. To put ' +
  'the text behind a person, use put_text_behind_subject on the footage clip.';

function maskWithLayerOps(
  args: z.infer<typeof MaskWithLayerArgsSchema>,
  ctx: ToolContext,
): Operation[] {
  if ((args.sourceClipId === undefined) === (args.sourceTrackId === undefined)) {
    throw new ToolRefusalError(REFUSE_LAYER_SOURCE);
  }
  if (syntheticClipKind(clipOnTimeline(ctx.project, args.clipId).assetId) !== null) {
    throw new ToolRefusalError(REFUSE_TITLE_AS_MASKED);
  }
  const { clip } = clipWithSize(ctx.project, args.clipId);
  const chain = new MaskCommandChain(ctx.project);
  chain.run({
    type: 'add_track_matte',
    clipId: clip.id,
    source:
      args.sourceClipId !== undefined
        ? { kind: 'clip', clipId: args.sourceClipId }
        : { kind: 'track', trackId: args.sourceTrackId! },
    channel: args.channel,
  });
  return chain.operations;
}

/** The editor's words for the three edge style kinds (MK9.2). */
/**
 * An outline's width when the call gives none, percent of the frame height: a hairline that parts
 * the subject from the background (about 3 px at 1080p). The catalog's own 8 px and 20 px, traced
 * around a moving person, read as a cheap sticker, so the thick border is only ever asked for.
 */
const DEFAULT_OUTLINE_WIDTH_PERCENT = 0.3;

/** The look whose thickness IS the look: named, it keeps the catalog's width. */
const THICK_OUTLINE_PRESET = 'sticker-outline';

const EDGE_STYLE_WORDS = { outline: 'stroke', glow: 'glow', shadow: 'shadow' } as const;

export const StyleCutoutEdgeArgsSchema = z
  .object({
    clipId: z.string().min(1),
    style: z.enum(['outline', 'glow', 'shadow']),
    /** A catalog look of that style; absent = its first (White Outline, Neon Glow, Drop Shadow). */
    preset: z.enum(EDGE_STYLE_CATALOG.map((entry) => entry.id) as [string, ...string[]]).optional(),
    /** An outline's width, percent of the frame height; absent = thin. */
    width: numeric(z.number().positive().max(10)).optional(),
    /** Only a colour the editor named, as #rrggbb. */
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/u)
      .optional(),
    remove: boolean().optional(),
  })
  .strict();

/**
 * Frame pixels per source pixel of a clip's picture: edge lengths are stored in source pixels, and
 * a width is asked for on the frame. Read mid-clip, where an entrance is over. A text overlay's
 * lengths are frame pixels already, and so is anything the plan cannot measure.
 */
function framePixelsPerSourcePixel(project: Project, clip: Clip): number {
  const size = assetDisplaySize(project.assets.find((asset) => asset.id === clip.assetId)?.media);
  if (size === null) return 1;
  const middle = (clip.start + clip.end) / 2;
  const plan = framePlanAt(project.timeline, project.assets, middle, project.resolution);
  const width = plan.layers.find((layer) => layer.clipId === clip.id && layer.role === 'clip')
    ?.geometry?.width;
  if (width == null || width <= 0) return 1;
  return width / (size.width * (clip.crop?.width ?? 1));
}

/** `percent` of the frame height as an outline's stored `widthPx`, inside its declared range. */
function outlineWidthPx(project: Project, clip: Clip, percent: number): number {
  const framePx = (percent / 100) * project.resolution.height;
  const sourcePx = framePx / framePixelsPerSourcePixel(project, clip);
  const { min, max, step } = EDGE_STYLE_PARAMS.stroke.find(({ name }) => name === 'widthPx')!;
  return Math.min(max, Math.max(min, Math.round(sourcePx / step) * step));
}

/**
 * `style_cutout_edge` (MK9.2): the outline, glow or shadow around what a clip's mask stack keeps,
 * as ONE `set_clip_edge_style`, the operation the Mask tab's Edge style section commits. The
 * model picks the look by name; the numbers come from the catalog, except an outline's width, which
 * is thin on the frame unless the call sets it or names the sticker look.
 */
function styleCutoutEdgeOps(
  args: z.infer<typeof StyleCutoutEdgeArgsSchema>,
  ctx: ToolContext,
): Operation[] {
  const clip = clipOnTimeline(ctx.project, args.clipId);
  const kind: EdgeStyleKind = EDGE_STYLE_WORDS[args.style];
  if (args.remove === true) {
    const has = clip.effects.some(
      (effect) => effect.type === EDGE_STYLE_EFFECT_TYPE && effect.params.kind === kind,
    );
    if (!has) {
      throw new NothingToChangeError(
        `Clip "${clip.id}" has no ${args.style} to remove.`,
        `there is no ${args.style} to remove`,
      );
    }
    return [{ type: 'set_clip_edge_style', clipId: clip.id, kind, params: null }];
  }
  // A photo, a sticker or a title traces its own alpha (EL2b); footage needs a mask to cut it.
  const ownAlpha =
    syntheticClipKind(clip.assetId) === 'text' ||
    ctx.project.assets.find((asset) => asset.id === clip.assetId)?.kind === 'image';
  if (!ownAlpha && !masksOf(clip).some((mask) => mask.enabled && mask.target.kind === 'alpha')) {
    throw new ToolRefusalError(
      `Clip "${clip.id}" has no cut-out to style. Remove its background or mask it first.`,
    );
  }
  const entry =
    args.preset === undefined
      ? EDGE_STYLE_CATALOG.find((candidate) => candidate.kind === kind)!
      : EDGE_STYLE_CATALOG.find((candidate) => candidate.id === args.preset)!;
  if (entry.kind !== kind) {
    throw new ToolRefusalError(
      `Preset "${entry.id}" is not a ${args.style}. Pick a ${args.style} preset or leave it out.`,
    );
  }
  if (args.width !== undefined && kind !== 'stroke') {
    throw new ToolRefusalError('width is for an outline. Leave it out, or use style outline.');
  }
  const params = resolveEdgeStyleParams(entry);
  if (kind === 'stroke' && (args.width !== undefined || entry.id !== THICK_OUTLINE_PRESET)) {
    params.widthPx = outlineWidthPx(ctx.project, clip, args.width ?? DEFAULT_OUTLINE_WIDTH_PERCENT);
  }
  if (args.color !== undefined) {
    params.red = Number.parseInt(args.color.slice(1, 3), 16);
    params.green = Number.parseInt(args.color.slice(3, 5), 16);
    params.blue = Number.parseInt(args.color.slice(5, 7), 16);
  }
  return [{ type: 'set_clip_edge_style', clipId: clip.id, kind, params }];
}

export const MASKING_TOOLS: readonly ToolSpec[] = [
  hostMeasured(
    FIND_MASK_TARGETS_TOOL_NAME,
    'Find what a mask request means on ONE clip: "the presenter", "everyone\'s faces", "the ' +
      'car". Returns ranked candidates (candidateId, label, score, how long each stays on ' +
      'screen) measured by the installed detection pack. status "resolved" names the ' +
      'candidate(s) to pass to create_mask. "ambiguous_target", "needs_click" and ' +
      '"needs_face_selection" mean the EDITOR must choose — FramePilot has already shown them ' +
      'the picker, so wait for their answer and never pick for them. A candidateId stays ' +
      'valid for the whole run.',
    FindMaskTargetsArgsSchema,
    ['analysis'],
  ),
  hostMeasured(
    CREATE_MASK_TOOL_NAME,
    'Mask one candidate from find_mask_targets. precision "cutout" is an exact AI matte; ' +
      '"shape" fits an ellipse, rectangle or path to the measurement. purpose: "cutout" keeps ' +
      'only the subject, "hide" removes it, "effect" limits an effect (brighten, darken, ' +
      'desaturate, blur_to_hide) to it. edge is exact, soft or very_soft. track:true makes a shape follow ' +
      'the subject. You never give coordinates; userShape is ONLY for numbers the editor ' +
      'typed. The result lists moments that need a look — report that count, and never say ' +
      'the mask is verified.',
    CreateMaskArgsSchema,
    ['analysis', 'write'],
  ),
  hostMeasured(
    REMOVE_BACKGROUND_TOOL_NAME,
    'Remove the background of ONE clip: an exact AI cut-out of the main subject, or of the ' +
      'candidateId you pass. The result lists moments that need a look — report that count, ' +
      'and never say it is verified.',
    RemoveBackgroundArgsSchema,
    ['analysis', 'write'],
  ),
  hostMeasured(
    TRACK_MASK_TOOL_NAME,
    'Make an existing rectangle, ellipse or path mask follow its subject through the clip, ' +
      'measured by the installed tracking pack. Returns the ranges that need a look.',
    TrackMaskArgsSchema,
    ['analysis', 'write'],
  ),
  hostMeasured(
    REFRAME_TO_SUBJECT_TOOL_NAME,
    'Reframe a clip whose shape differs from the frame (16:9 into 9:16) so the window FOLLOWS a ' +
      'moving subject: reads the measured track of a tracked mask on that clip (maskId from ' +
      'get_masks; track it first with create_mask track:true or track_mask) and writes smooth ' +
      'x/y/scale keyframes at the zoom that fills the frame. Replaces the clip crop and any ' +
      'x/y/scale keyframes; a punch_in afterwards zooms on top. Run it again after re-tracking.',
    ReframeToSubjectArgsSchema,
    ['analysis', 'write'],
  ),
  mutateTool(
    {
      name: 'refine_mask',
      description:
        'Adjust an existing mask by intent: edge (exact, soft, very_soft), grow (tighter, ' +
        'looser — one step per call), mode (add, subtract, intersect), invert, or space ' +
        '(frame: a shape stays still on the frame while the picture moves; source: it moves ' +
        'with the picture). For a mask that limits a grade or a blur: strength (weaker, ' +
        'stronger — one step per call). order (first, last) sets when a masked grade draws ' +
        "among the clip's masked grades. FramePilot picks the numbers.",
      capabilities: ['masking'],
      hostUiOnly: true,
    },
    RefineMaskArgsSchema,
    refineMaskOps,
  ),
  mutateTool(
    {
      name: 'put_text_behind_subject',
      description:
        'Put a text overlay between the subject and the background of ONE clip, for start–end seconds ' +
        '(a moment, not the whole shot). The clip needs its background removed first ' +
        '(remove_background); a second text overlay on the same shot goes on the same layer. Call ' +
        'measure_subject with the same text and style first and use its xPercent, yPercent and ' +
        'sizePercent: it knows where the head is. A word too wide for the frame is fitted.',
      capabilities: ['masking', 'text'],
      hostUiOnly: true,
    },
    z
      .object({
        clipId: z.string().min(1),
        text: z.string().min(1),
        start: numeric(z.number().nonnegative()).optional(),
        end: numeric(z.number().positive()).optional(),
        style: TextStyleSchema.optional(),
      })
      .strict(),
    (args, ctx) => {
      const chain = new MaskCommandChain(ctx.project);
      const style =
        args.style === undefined
          ? undefined
          : fitTitleStyle(args.text, textStyleParams(args.style), ctx.project.resolution);
      chain.run({
        type: 'text_behind_subject',
        clipId: args.clipId,
        text: args.text,
        ...(style === undefined ? {} : { style }),
        ...(args.start === undefined ? {} : { start: args.start }),
        ...(args.end === undefined ? {} : { end: args.end }),
      });
      return chain.operations;
    },
  ),
  analysisTool(
    {
      name: 'measure_subject',
      description:
        'Measure where the cut-out subject of one clip (background removed) sits on ' +
        'the frame over start–end: its box, the top of the head, the shoulder line, ' +
        "and how much of the frame's width it covers in each tenth of the height. " +
        'Give the text and style you plan for put_text_behind_subject and it ' +
        'returns the xPercent and yPercent where the text reads as behind them and ' +
        'the size that fits the frame, or why nothing works. Also use it to keep ' +
        'captions and text overlays off the face. Measures; never edits.',
      capabilities: ['masking'],
      hostUiOnly: true,
    },
    MeasureSubjectArgsSchema,
  ),
  readTool(
    {
      name: 'get_masks',
      description:
        'List the masks on ONE clip: id, kind, what each limits and does, the order masked ' +
        'grades draw in, whether it is tracked, and how many moments still need a look.',
      capabilities: ['masking'],
      hostUiOnly: true,
    },
    z.object({ clipId: z.string().min(1) }).strict(),
    (args, ctx) => {
      const { clip } = clipWithSize(ctx.project, args.clipId);
      return {
        clipId: clip.id,
        masks: masksOf(clip).map((mask) => maskRow(ctx.project, clip, mask)),
      };
    },
  ),
  mutateTool(
    {
      name: 'delete_mask',
      description:
        'Remove one mask from a clip, with the grade or blur that only this mask limited. ' +
        'Undo restores both.',
      capabilities: ['masking'],
      hostUiOnly: true,
    },
    z.object({ clipId: z.string().min(1), maskId: z.string().min(1) }).strict(),
    (args, ctx) => {
      const { clip } = clipWithSize(ctx.project, args.clipId);
      const chain = new MaskCommandChain(ctx.project);
      chain.run({
        type: 'remove_mask',
        clipId: clip.id,
        maskId: maskOnClip(clip, args.maskId).id,
        // Left behind, a masked darken or blur would spread over the whole shot.
        discardEffect: true,
      });
      return chain.operations;
    },
  ),
  mutateTool(
    {
      name: 'follow_subject',
      description:
        'Make a mask follow a subject that is ALREADY tracked: the target mask reuses the ' +
        'measured track of another mask (on the same clip or another one over the same ' +
        'picture). The source mask must be tracked first (track_mask, or create_mask with ' +
        'track:true). A text overlay or other overlay cannot follow a track yet.',
      capabilities: ['masking', 'tracking'],
      hostUiOnly: true,
    },
    FollowSubjectArgsSchema,
    followSubjectOps,
  ),
  // MK8: the split, mirror, gradient and shape-preset masks render in the export and the monitor,
  // so the tool is live. Host-measured (like create_mask) because a preset placed ON a subject
  // re-resolves the candidate where the detector runs.
  hostMeasured(
    CREATE_SHAPE_MASK_TOOL_NAME,
    'Split screen, mirror band, gradient and shape-preset masks (heart, star, polygon, speech ' +
      'bubble, arrow, rounded frame — a rounded frame keeps only a BORDER band around the ' +
      'picture, so as a cutout it blacks out the middle; to show the picture inside a rounded ' +
      'or shaped window use a shape preset with purpose cutout). Placed on a candidateId from ' +
      'find_mask_targets, on the frame (pass neither: the part of the clip on screen, its crop), ' +
      'or in a userBox ONLY with numbers the editor typed. side: which ' +
      'half a split keeps, or where a gradient is opaque; direction: a mirror band runs ' +
      'horizontal or vertical; count: star points or polygon sides. purpose, effect and edge ' +
      'as in create_mask. You never give coordinates.',
    CreateShapeMaskArgsSchema,
    ['analysis', 'write'],
  ),
  mutateTool(
    {
      name: 'mask_with_layer',
      description:
        'Track matte and text-as-mask: use another clip (sourceClipId, e.g. a text overlay for video ' +
        'inside text) or a whole track (sourceTrackId) as this clip’s mask. channel: alpha (its ' +
        'shape), luma (its brightness) or either inverted. The source is then no longer drawn ' +
        'on its own. The matte is the source as drawn at each instant, so its keyframes and ' +
        'animation move the matte: a rounded rectangle from add_shape that scales up opens the ' +
        'clip through a growing window. Undo removes it.',
      capabilities: ['masking'],
      hostUiOnly: true,
    },
    MaskWithLayerArgsSchema,
    maskWithLayerOps,
  ),
  mutateTool(
    {
      name: 'style_cutout_edge',
      description:
        'Outline, glow or drop shadow around a clip’s cut-out (a removed background or a mask ' +
        'that keeps part of the clip), or around a sticker, photo or text overlay as it is. A clean ' +
        'cut-out often needs none. The quiet way to lift a subject off the background is shadow ' +
        '(drop-shadow, soft) or glow (soft-halo). An outline is thin ' +
        '(width: percent of frame height, 0.3 unless given) and white unless color gives the ' +
        'film’s accent or what the editor named. preset sticker-outline is a thick die-cut ' +
        'border, only for a sticker look; remove:true takes that style off. ' +
        'One of each style per clip.',
      capabilities: ['masking'],
      hostUiOnly: true,
    },
    StyleCutoutEdgeArgsSchema,
    styleCutoutEdgeOps,
  ),
];
