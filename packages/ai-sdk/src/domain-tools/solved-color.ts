/**
 * Colour tools whose numbers come from measurements (VU3.2).
 *
 * ## The gap these close
 *
 * `apply_color_grade` takes seven signed offsets and has no idea what the shot looks like.
 * Across ten recorded golden runs every grade the agent applied carried numbers the model
 * invented — guess rate 1.00 (ADR 0175) — because there was no other way to call it.
 * `solveColorMatch` / `solveExposureNormalize` / `solveLook` in
 * `@framepilot/editor-core` are the arithmetic that turns two measurements into a grade;
 * this module is their caller.
 *
 * The division of labour is the rule the whole phase rests on: **the model states the
 * intent, the solver produces every number.** `match_color` takes clip ids and nothing
 * else. `apply_look` takes an intent word and a strength word. Neither accepts a parameter
 * value, so neither can be handed a guess. `apply_color_grade` still takes raw numbers,
 * for the UI and for an editor who asks for exactly +0.2 exposure.
 *
 * ## Honest partials
 *
 * Every grade here can be partial, in three separate ways, and each one is said in words:
 *
 * - a parameter hit its contract bound, so the match got as close as the renderer's range
 *   allows and no closer (`ColorSolution.clamped`);
 * - the white-balance move was scaled back to hold skin where it is (`skinCapped`);
 * - nothing could render the shot, so an ungraded one was solved from its imported footage.
 *
 * A tool that reported "matched" for any of those would be lying in the one direction that
 * costs the editor a re-do. See {@link colorSolveNote}, which is what the model reads.
 *
 * ## Measured, not assumed
 *
 * {@link readColorOnScreen} measures every shot a call works on as it is drawn now, before
 * anything is solved (ADR 0214): the model is never sent to measure one first. Each solved
 * grade is then rendered before it is written and corrected once from what it measured
 * ({@link checkColorSolve}), and the note says how near the target it landed. Without a render
 * the first solve is written and the note says so.
 */
import { z } from 'zod/v4';
import { createLogger } from '@framepilot/shared-types';
import type { Clip, Effect, Track } from '@framepilot/timeline-schema';
import {
  type ColorAttempt,
  type ColorLean,
  type ColorMeasurement as SolverMeasurement,
  type ColorMiss,
  type ColorSolution,
  type ColorSolverOptions,
  type ExposureAnchor,
  LOOK_AMOUNTS,
  LOOK_INTENTS,
  type LookAmount,
  type LookIntent,
  type ProfessionalColorAdjustments,
  COLOR_AXES,
  COLOR_GRADE_PARAMETER_CONTRACTS,
  colorMissDistance,
  greyLean,
  lightFromLedgerLuma,
  lookReference,
  maskedCorrections,
  lookAxes,
  measurementMovedByStops,
  pairedGreys,
  primaryGradeId,
  professionalColorEffectId,
  solveColorMatch,
  solveExposureNormalize,
  solveLook,
} from '@framepilot/editor-core';
import type { Operation } from '@framepilot/editor-core';
import type { TemporalEvidenceAcquirer } from '../temporal-evidence-client.js';
import type { ToolContext } from '../tool-context.js';
import type { ToolSpec } from '../tool-registry.js';
import { ToolRefusalError } from '../tool-refusal.js';
import { SETTING_NOTE_MAX_CLIPS, someClipIds, type NoteReader } from '../clip-id-list.js';
import { mutateTool } from './tool-factories.js';
import { addMatchDeltaToPrimaryGrade } from '../controllers/color-controller.js';
import {
  type ColorAim,
  type LandedGrade,
  type ScreenReading,
  landGrades,
  measureOnScreen,
} from './color-check.js';
import { cutReadingsInHand, leanWords } from './cut-color.js';
import {
  type MeasurementProvenance,
  type ResolvedMeasurement,
  measurementFor,
  pictureOf,
} from './picture-facts.js';

// ---------------------------------------------------------------------------
// The plan a solved colour call produces
// ---------------------------------------------------------------------------

const log = createLogger('ai-sdk:solved-color');

/** One clip that will be graded, and everything that qualifies the grade. */
interface SolvedGrade {
  readonly clipId: string;
  readonly params: ProfessionalColorAdjustments;
  readonly clampedParameters: readonly string[];
  readonly skinCapped: boolean;
  readonly provenance: MeasurementProvenance;
  /** Signed gap this grade is closing, in stops of exposure. Absent where meaningless. */
  readonly gapStops?: number;
  /** Signed gap in measured warmth, −1..1. */
  readonly gapWarmth?: number;
  /** The solve itself, so a render that fell short can be solved again from the same start. */
  readonly attempt: ColorAttempt;
  readonly options: ColorSolverOptions;
  readonly aim: ColorAim;
}

/** One clip that will NOT be graded, and the sentence that says why. */
interface SkippedClip {
  readonly clipId: string;
  readonly why: string;
}

/** A sentence of the note, worded for its reader. */
type ColorNote = (reader: NoteReader) => string;

/** What a solved colour call decided, before any operation exists. */
interface ColorPlan {
  readonly grades: readonly SolvedGrade[];
  readonly skipped: readonly SkippedClip[];
  /** Clips left alone because nothing could measure them; the note names them together. */
  readonly unmeasured: readonly string[];
  /** Free-standing qualifications — the reference's own provenance, an anchor choice. */
  readonly notes: readonly ColorNote[];
  /** Qualifies the aim the solve READ; a grade measured against a render has replaced it. */
  readonly aimNote?: string;
}

const EMPTY_PLAN: ColorPlan = { grades: [], skipped: [], unmeasured: [], notes: [] };

/** Clips named in one sentence on the editor's card before the rest are counted. */
const MAX_NAMED_CLIPS = 24;

/** `"a", "b"`; past the reader's limit, the first of them and how many more. */
function namedClips(reader: NoteReader, clipIds: readonly string[]): string {
  if (reader === 'model' && clipIds.length > SETTING_NOTE_MAX_CLIPS) {
    return `${String(clipIds.length)} clips (${someClipIds(clipIds)})`;
  }
  const named = clipIds.slice(0, MAX_NAMED_CLIPS).map((clipId) => `"${clipId}"`);
  const rest = clipIds.length - named.length;
  return `${named.join(', ')}${rest > 0 ? ` or ${String(rest)} more` : ''}`;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Round a reported figure to two decimals — a report, not a parameter. */
function reported(value: number): number {
  return Math.round(value * 100) / 100;
}

const MEASUREMENT_EPSILON = 1e-6;

/** Δ exposure between two measurements, in stops. `undefined` when either reads black. */
function stopsBetween(from: SolverMeasurement, to: SolverMeasurement): number | undefined {
  const a = lightFromLedgerLuma(from.luma.mean);
  const b = lightFromLedgerLuma(to.luma.mean);
  if (!(a > MEASUREMENT_EPSILON) || !(b > MEASUREMENT_EPSILON)) return undefined;
  return Math.log2(b / a);
}

/** Every picture clip on a track, in timeline order. Refuses an unknown or empty track. */
function pictureClipsOfTrack(ctx: ToolContext, trackId: string, tool: string): Track['clips'] {
  const track = ctx.project.timeline.tracks.find((candidate) => candidate.id === trackId);
  if (!track) {
    const ids = ctx.project.timeline.tracks.map((candidate) => candidate.id).join(', ');
    throw new ToolRefusalError(
      `${tool}: no track "${trackId}" in this project. The tracks are: ${ids}.`,
    );
  }
  if (track.type === 'audio' || track.type === 'caption') {
    throw new ToolRefusalError(
      `${tool}: track "${trackId}" is a ${track.type} track — there is no picture on it to grade.`,
    );
  }
  return [...track.clips].sort((a, b) => a.start - b.start);
}

const clipIn = (ctx: ToolContext, clipId: string): Clip | undefined =>
  ctx.project.timeline.tracks
    .flatMap((track) => track.clips)
    .find((candidate) => candidate.id === clipId);

/**
 * The id a solve reads and writes: `professionalColorEffectId`, unless the editor has masked the
 * grade under that id. A solve is for the whole shot, so it never lands inside a correction.
 */
function solvedPrimaryId(ctx: ToolContext, clipId: string): string {
  const clip = clipIn(ctx, clipId);
  const id = professionalColorEffectId(clipId);
  return clip === undefined ? id : primaryGradeId(clip, id);
}

/** The `apply_color_grade` operation for one solved grade. */
function gradeOperation(
  ctx: ToolContext,
  clipId: string,
  params: ProfessionalColorAdjustments,
): Operation {
  // The canonical technical-correction node ({@link solvedPrimaryId}), NOT a fresh id
  // per call. Two consequences that both matter: a second solve replaces or is folded into
  // the first rather than piling up beside it (`gradeToWrite`), and a solved grade lands on
  // the same layer `professional_color` writes, so the creative LUT/look layers above it
  // are left alone. Other `color_grade` effects on the clip — the Inspector's, the agent's
  // `apply_color_grade` — are not ours to remove; the renderer draws every one of them, so
  // `gradeToWrite` allows for them instead.
  const effect: Effect = {
    id: solvedPrimaryId(ctx, clipId),
    type: 'color_grade',
    params: { ...params },
    keyframes: [],
  };
  return { type: 'apply_color_grade', clipId, effect };
}

/**
 * The grade to write for one solved clip: the solve on top of the grade the clip carries.
 *
 * A solve is a DIFFERENCE, what the shot is still missing as it is drawn now, so it is summed
 * into the primary and every other grade on the clip stays as it is. An ungraded clip has
 * nothing to sum with.
 *
 * Offsets are summed per axis and held inside the renderer's range. That is exact for the
 * additive axes and close for the rest; the render of the result reads what it really drew.
 */
function gradeToWrite(ctx: ToolContext, grade: SolvedGrade): ProfessionalColorAdjustments {
  const primaryId = solvedPrimaryId(ctx, grade.clipId);
  const existing = clipIn(ctx, grade.clipId)?.effects.find((effect) => effect.id === primaryId);
  if (existing?.type !== 'color_grade') return grade.params;
  // The axes this solve did not move keep the value they have; the ones it moved are summed.
  const kept = Object.fromEntries(
    Object.entries(existing.params).filter(
      ([name, value]) => name in COLOR_GRADE_PARAMETER_CONTRACTS && typeof value === 'number',
    ),
  );
  return {
    ...kept,
    ...addMatchDeltaToPrimaryGrade(ctx.project, grade.clipId, grade.params),
  } as ProfessionalColorAdjustments;
}

/** Turn a plan into operations. A clip whose solve moved nothing is not graded. */
function operationsOf(ctx: ToolContext, plan: ColorPlan): Operation[] {
  return plan.grades
    .filter((grade) => Object.keys(grade.params).length > 0)
    .map((grade) => gradeOperation(ctx, grade.clipId, gradeToWrite(ctx, grade)));
}

function solvedGrade(
  clipId: string,
  how: Pick<SolvedGrade, 'attempt' | 'options' | 'aim'>,
  provenance: MeasurementProvenance,
  gaps: { readonly stops?: number; readonly warmth?: number } = {},
): SolvedGrade {
  const { solution } = how.attempt;
  return {
    ...how,
    clipId,
    params: solution.params,
    clampedParameters: solution.clampedParameters,
    skinCapped: solution.skinCapped,
    provenance,
    ...(gaps.stops === undefined ? {} : { gapStops: reported(gaps.stops) }),
    ...(gaps.warmth === undefined ? {} : { gapWarmth: reported(gaps.warmth) }),
  };
}

/** The grades a render has measured, by clip. */
export type LandedGrades = ReadonlyMap<string, LandedGrade>;
const NOTHING_LANDED: LandedGrades = new Map();

/** `grade` writing another solution of the same solve. */
function withSolution(grade: SolvedGrade, solution: ColorSolution): SolvedGrade {
  return {
    ...grade,
    params: solution.params,
    clampedParameters: solution.clampedParameters,
    skinCapped: solution.skinCapped,
  };
}

/** `plan` with the solution that measured nearest in place of each first solve. */
function withLanded(plan: ColorPlan, landed: LandedGrades): ColorPlan {
  if (landed.size === 0) return plan;
  return {
    ...plan,
    grades: plan.grades.map((grade) => {
      const nearest = landed.get(grade.clipId);
      return nearest === undefined ? grade : withSolution(grade, nearest.solution);
    }),
  };
}

/** A colour cast this near its target is not one an eye finds between two shots. */
const VISIBLE_CAST = 0.02;
/** Nor is brightness, contrast or saturation this near. */
const VISIBLE_FRACTION = 0.05;
/** Past this, in stops over all axes, a shot is named so the next step can go to it. */
const FAR_FROM_TARGET = 0.25;

/** Whole percent, and never "0%": a measurement in 8-bit codes cannot claim an exact match. */
const percent = (fraction: number): string =>
  `${String(Math.max(1, Math.round(Math.abs(fraction) * 100)))}%`;
/** A brightness miss in stops, as the fraction of light it is. */
const brightnessMiss = (miss: ColorMiss): number => 2 ** miss.stops - 1;

/** `brightness 12% under, saturation 9% over, too warm`: the axes a shot is visibly off on. */
function missOnEachAxis({ axes, miss }: LandedGrade): string {
  const axis = (name: string, fraction: number): string[] =>
    Math.abs(fraction) > VISIBLE_FRACTION
      ? [`${name} ${percent(fraction)} ${fraction < 0 ? 'under' : 'over'}`]
      : [];
  return axes
    .flatMap((name) => {
      switch (name) {
        case 'brightness':
          return axis(name, brightnessMiss(miss));
        case 'contrast':
        case 'saturation':
          return axis(name, miss[name]);
        case 'cast':
          return [
            ...(Math.abs(miss.warmth) > VISIBLE_CAST
              ? [miss.warmth > 0 ? 'too warm' : 'too cool']
              : []),
            ...(Math.abs(miss.greenMagenta) > VISIBLE_CAST
              ? [miss.greenMagenta > 0 ? 'too magenta' : 'too green']
              : []),
          ];
      }
    })
    .join(', ');
}

function checkedGrades(
  grades: readonly SolvedGrade[],
  landed: LandedGrades,
): readonly { readonly clipId: string; readonly result: LandedGrade }[] {
  return grades.flatMap((grade) => {
    const result = landed.get(grade.clipId);
    return result === undefined ? [] : [{ clipId: grade.clipId, result }];
  });
}

/**
 * How near the target the grades landed, as a render measured them. Each figure is the
 * furthest shot's, so it holds for every shot in the call. No ids: the editor reads it too.
 */
function landedSentence(grades: readonly SolvedGrade[], landed: LandedGrades): string {
  const checked = checkedGrades(grades, landed);
  if (checked.length === 0) return '';
  const furthest = (of: (miss: ColorMiss) => number): number =>
    Math.max(...checked.map(({ result }) => Math.abs(of(result.miss))));
  // One tool call has one aim. A shot that lost its greys to the grade was not measured on cast.
  const measuredAxes = COLOR_AXES.filter((axis) =>
    checked.some(({ result }) => result.axes.includes(axis)),
  );
  const nearness = measuredAxes.map((axis) => {
    switch (axis) {
      case 'brightness':
        return `brightness within ${percent(furthest(brightnessMiss))} of the target`;
      case 'contrast':
      case 'saturation':
        return `${axis} within ${percent(furthest((miss) => miss[axis]))}`;
      case 'cast':
        return furthest((miss) => miss.warmth) > VISIBLE_CAST ||
          furthest((miss) => miss.greenMagenta) > VISIBLE_CAST
          ? 'some colour cast left'
          : 'colour cast matched';
    }
  });
  const shots = checked.length === 1 ? 'the graded shot' : `${String(checked.length)} graded shots`;
  return `measured on a render of ${shots}: ${nearness.join(', ')}`;
}

/** A look that adds colour adds it to a cast as well: this much more is worth saying. */
const DEEPENED_CAST = 0.01;
/** And only of a cast that shows; the cut's table prints steps between greys from here. */
const VISIBLE_GREY_LEAN = 0.03;

const leanSize = ({ warmth, greenMagenta }: ColorLean): number => Math.hypot(warmth, greenMagenta);

/** The shots whose leftover cast a look made stronger without being asked to move colour. */
function deepenedCastSentence(grades: readonly SolvedGrade[], landed: LandedGrades): string {
  const deepened = checkedGrades(grades, landed).flatMap(({ clipId, result }) => {
    const grade = grades.find((candidate) => candidate.clipId === clipId);
    if (grade?.aim.kind !== 'look' || lookAxes(grade.aim.look).includes('cast')) return [];
    const greys = pairedGreys(grade.attempt.baseline, result.rendered);
    if (greys === undefined) return [];
    const [before, after] = greys;
    return leanSize(after) >= VISIBLE_GREY_LEAN &&
      leanSize(after) - leanSize(before) >= DEEPENED_CAST
      ? [`${clipId} (${leanWords(before)}, now ${leanWords(after)})`]
      : [];
  });
  if (deepened.length === 0) return '';
  return (
    `this look also deepened a cast that was already in the greys of ${deepened.join('; ')}; ` +
    '"clean" takes a cast out and leaves the look'
  );
}

/** The matches that read a cast off whole frames, where the subject counts as much as the light. */
function castOnAveragesSentence(grades: readonly SolvedGrade[], reader: NoteReader): string {
  const onAverages = grades.filter(
    ({ aim, attempt, provenance }) =>
      provenance === 'rendered' &&
      aim.kind === 'shot' &&
      pairedGreys(attempt.baseline, attempt.reference) === undefined,
  );
  if (onAverages.length === 0) return '';
  return (
    `${namedClips(
      reader,
      onAverages.map(({ clipId }) => clipId),
    )} or the reference shows nothing near grey, so ` +
    'the colour cast was read from the whole frame, subject included, and only a look at the ' +
    'picture says whether it is right'
  );
}

/** The checked shots worth going back to, furthest first, by id for the next call. */
function furthestSentence(grades: readonly SolvedGrade[], landed: LandedGrades): string {
  const far = checkedGrades(grades, landed)
    .filter(({ result }) => colorMissDistance(result.miss) > FAR_FROM_TARGET)
    .sort((a, b) => colorMissDistance(b.result.miss) - colorMissDistance(a.result.miss))
    .slice(0, MAX_NAMED_CLIPS);
  if (far.length === 0) return '';
  const named = far.map(({ clipId, result }) => `${clipId} (${missOnEachAxis(result)})`);
  return `furthest from the target: ${named.join('; ')}`;
}

/**
 * The one sentence that has to be right: what this grade did NOT do.
 *
 * Assembled from the plan rather than from the operations, because everything that makes a
 * match partial — a clamp, a skin cap, a measurement of the ungraded source — is invisible
 * in the operations it produced. The model reads this note as the tool's result, so a
 * silence here reads as "matched exactly" and sends the run on to the next shot.
 */
export function colorSolveNote(
  toolName: string,
  ctx: ToolContext,
  rawArgs: unknown,
  landed: LandedGrades = NOTHING_LANDED,
  reader: NoteReader = 'model',
): string {
  const solved = planFor(toolName, ctx, rawArgs);
  if (solved === undefined) return '';
  const plan = withLanded(solved, landed);
  const unchecked = plan.grades.filter((grade) => !landed.has(grade.clipId));
  const parts: string[] = plan.notes.map((note) => note(reader));
  // Why each grade fell short comes after how near it landed, which is the answer.
  parts.unshift(
    ...[
      landedSentence(plan.grades, landed),
      furthestSentence(plan.grades, landed),
      deepenedCastSentence(plan.grades, landed),
      castOnAveragesSentence(plan.grades, reader),
    ].filter((sentence) => sentence !== ''),
  );
  if (plan.aimNote !== undefined && (unchecked.length > 0 || plan.grades.length === 0)) {
    parts.push(plan.aimNote);
  }

  // The check renders each shot without them, so a sky that is still dark is not read as a miss.
  const correctionsLeftOut = plan.grades.some((grade) => {
    const clip = clipIn(ctx, grade.clipId);
    return landed.has(grade.clipId) && clip !== undefined && maskedCorrections(clip).length > 0;
  });
  if (correctionsLeftOut) {
    parts.push('masked corrections were left out of the measurement and still draw on top');
  }

  const clamped = plan.grades.filter((grade) => grade.clampedParameters.length > 0);
  if (clamped.length > 0) {
    const named = clamped
      .map((grade) => `${grade.clipId} (${grade.clampedParameters.join(', ')})`)
      .join('; ');
    parts.push(
      `the match is partial because the renderer's parameter range ran out on ${named} — ` +
        'those axes went as far as they can and no further',
    );
  }

  const capped = plan.grades.filter((grade) => grade.skinCapped);
  if (capped.length > 0) {
    const ids = capped.map((grade) => grade.clipId);
    parts.push(
      `white balance was held back on ${reader === 'model' ? someClipIds(ids) : ids.join(', ')} to ` +
        'keep skin where it is, so the colour cast is only partly matched',
    );
  }

  const fromLedger = unchecked.filter((grade) => grade.provenance === 'ledger');
  if (fromLedger.length > 0) {
    parts.push(
      `${namedClips(
        reader,
        fromLedger.map((grade) => grade.clipId),
      )} could not be rendered and was ` +
        'solved from the imported footage, which nothing has graded',
    );
  }
  if (plan.unmeasured.length > 0) {
    parts.push(
      `${namedClips(reader, plan.unmeasured)} could not be rendered, so nothing could be measured and ` +
        `${toolName} left ${plan.unmeasured.length === 1 ? 'it' : 'them'} alone`,
    );
  }
  parts.push(...plan.skipped.map((skip) => `${skip.clipId}: ${skip.why}`));

  if (unchecked.length > 0) {
    parts.push(
      landed.size === 0
        ? 'no render could check this, so nothing has verified where it landed'
        : `${namedClips(
            reader,
            unchecked.map((grade) => grade.clipId),
          )} could not be measured on a ` + 'render, so nothing has verified that grade',
    );
  }

  if (parts.length === 0) return '';
  return ` — ${parts.join('. ')}.`;
}

// ---------------------------------------------------------------------------
// match_color
// ---------------------------------------------------------------------------

const MAX_MATCH_TARGETS = 40;

/** What the clip measures for a solve. An id that names no clip has no measurement. */
function clipMeasurement(ctx: ToolContext, clipId: string): ResolvedMeasurement | undefined {
  const clip = clipIn(ctx, clipId);
  return clip === undefined ? undefined : measurementFor(ctx, pictureOf(ctx), clip);
}

const solverOptions = ({ skin }: ResolvedMeasurement): ColorSolverOptions =>
  skin === undefined ? {} : { skin };

const matchColorSchema = z
  .object({
    targetClipIds: z.array(z.string().trim().min(1)).min(1).max(MAX_MATCH_TARGETS),
    referenceClipId: z.string().trim().min(1),
  })
  .strict();

function planMatchColor(args: z.infer<typeof matchColorSchema>, ctx: ToolContext): ColorPlan {
  const reference = clipMeasurement(ctx, args.referenceClipId);
  if (reference === undefined) {
    throw new ToolRefusalError(
      `match_color: "${args.referenceClipId}" could not be rendered, so nothing could be ` +
        'measured and there is no look to match to. Use another shot of the scene as the reference.',
    );
  }
  const aimNote =
    reference.provenance === 'ledger'
      ? `the reference "${args.referenceClipId}" could not be rendered and was read from the ` +
        'imported footage, which nothing has graded'
      : undefined;

  const grades: SolvedGrade[] = [];
  const skipped: SkippedClip[] = [];
  const unmeasured: string[] = [];
  for (const clipId of args.targetClipIds) {
    if (clipId === args.referenceClipId) {
      skipped.push({ clipId, why: 'it is the reference — a shot cannot be matched to itself' });
      continue;
    }
    const target = clipMeasurement(ctx, clipId);
    if (target === undefined) {
      unmeasured.push(clipId);
      continue;
    }
    const options = solverOptions(target);
    const solution = solveColorMatch(target.measurement, reference.measurement, options);
    if (Object.keys(solution.params).length === 0) {
      skipped.push({
        clipId,
        why:
          target.provenance === 'rendered' && reference.provenance === 'rendered'
            ? 'it already measures the same as the reference on screen'
            : 'its imported footage measures the same as the reference, and no render could ' +
              'compare the two on screen',
      });
      continue;
    }
    const stops = stopsBetween(target.measurement, reference.measurement);
    grades.push(
      solvedGrade(
        clipId,
        {
          attempt: {
            baseline: target.measurement,
            reference: reference.measurement,
            solution,
          },
          options,
          aim: { kind: 'shot', clipId: args.referenceClipId },
        },
        target.provenance,
        {
          ...(stops === undefined ? {} : { stops }),
          warmth: reference.measurement.warmth - target.measurement.warmth,
        },
      ),
    );
  }
  return { grades, skipped, unmeasured, notes: [], ...(aimNote === undefined ? {} : { aimNote }) };
}

// ---------------------------------------------------------------------------
// normalize_exposure
// ---------------------------------------------------------------------------

const normalizeExposureSchema = z
  .object({
    trackId: z.string().trim().min(1),
    /** `median` (the default) or the id of the clip whose brightness everything follows. */
    anchor: z.string().trim().min(1).optional(),
  })
  .strict();

function planNormalizeExposure(
  args: z.infer<typeof normalizeExposureSchema>,
  ctx: ToolContext,
): ColorPlan {
  const clips = pictureClipsOfTrack(ctx, args.trackId, 'normalize_exposure');
  const measured: { clipId: string; resolved: ResolvedMeasurement }[] = [];
  const unmeasured: string[] = [];
  for (const clip of clips) {
    const resolved = measurementFor(ctx, pictureOf(ctx), clip);
    if (resolved === undefined) {
      unmeasured.push(clip.id);
      continue;
    }
    measured.push({ clipId: clip.id, resolved });
  }
  if (measured.length === 0) {
    throw new ToolRefusalError(
      clips.length === 0
        ? `normalize_exposure: track "${args.trackId}" has no picture clips.`
        : `normalize_exposure: no clip on track "${args.trackId}" could be rendered, so ` +
            'nothing could be measured and there is no brightness to normalise toward.',
    );
  }

  const notes: ColorNote[] = [];
  const anchorArg = args.anchor;
  const anchor: ExposureAnchor =
    anchorArg === undefined || anchorArg === 'median' ? 'median' : { clipId: anchorArg };
  if (anchor !== 'median' && !measured.some((entry) => entry.clipId === anchor.clipId)) {
    notes.push(
      () =>
        `"${anchor.clipId}" is not a measured clip on this track, so the track's own median ` +
        'brightness was used as the anchor instead',
    );
  }

  const result = solveExposureNormalize(
    measured.map((entry) => ({ id: entry.clipId, measurement: entry.resolved.measurement })),
    anchor,
  );
  notes.push(() =>
    result.anchorId === undefined
      ? `anchored on the track's median brightness (${reported(result.anchorLumaMean)} of full scale)`
      : `anchored on ${result.anchorId}`,
  );

  const readingOf = new Map(measured.map((entry) => [entry.clipId, entry.resolved]));
  const grades = result.corrections.flatMap((correction) => {
    const reading = readingOf.get(correction.id);
    if (reading === undefined) return [];
    const stops = -correction.deviationStops;
    return [
      solvedGrade(
        correction.id,
        {
          attempt: {
            baseline: reading.measurement,
            reference: measurementMovedByStops(reading.measurement, stops),
            solution: {
              params: correction.params,
              clamped: correction.clamped,
              clampedParameters: correction.clampedParameters,
              skinCapped: false,
            },
          },
          options: {},
          aim: { kind: 'brightness', stops },
        },
        reading.provenance,
        { stops },
      ),
    ];
  });

  const untouched = result.untouchedIds.filter((id) => !unmeasured.includes(id));
  if (untouched.length > 0) {
    notes.push(
      (reader) =>
        `${String(untouched.length)} clip(s) already sat within a third of a stop of the anchor ` +
        `and were left alone: ${reader === 'model' ? someClipIds(untouched) : untouched.join(', ')}`,
    );
  }
  return { grades, skipped: [], unmeasured, notes };
}

// ---------------------------------------------------------------------------
// apply_look
// ---------------------------------------------------------------------------

const applyLookSchema = z
  .object({
    clipIds: z.array(z.string().trim().min(1)).min(1).max(MAX_MATCH_TARGETS).optional(),
    trackId: z.string().trim().min(1).optional(),
    look: z.enum(LOOK_INTENTS),
    amount: z.enum(LOOK_AMOUNTS).optional(),
  })
  .strict();

function planApplyLook(args: z.infer<typeof applyLookSchema>, ctx: ToolContext): ColorPlan {
  if (args.clipIds === undefined && args.trackId === undefined) {
    throw new ToolRefusalError(
      'apply_look: name the shots to change — clipIds for specific clips, or trackId for a ' +
        'whole layer.',
    );
  }
  const clipIds =
    args.clipIds ??
    pictureClipsOfTrack(ctx, args.trackId as string, 'apply_look').map((clip) => clip.id);
  const look: LookIntent = args.look;
  const amount: LookAmount = args.amount ?? 'medium';

  const grades: SolvedGrade[] = [];
  const skipped: SkippedClip[] = [];
  const unmeasured: string[] = [];
  const withoutGreys: string[] = [];
  for (const clipId of clipIds) {
    const resolved = clipMeasurement(ctx, clipId);
    if (resolved === undefined) {
      unmeasured.push(clipId);
      continue;
    }
    // The average of a green wood is green. Taking that out turns the wood purple.
    if (look === 'clean' && greyLean(resolved.measurement) === undefined) {
      withoutGreys.push(clipId);
      continue;
    }
    const options = solverOptions(resolved);
    const solution = solveLook(look, amount, resolved.measurement, options);
    if (Object.keys(solution.params).length === 0) {
      skipped.push({ clipId, why: `it is already as ${look} as this amount asks for` });
      continue;
    }
    grades.push(
      solvedGrade(
        clipId,
        {
          attempt: {
            baseline: resolved.measurement,
            reference: lookReference(look, amount, resolved.measurement),
            solution,
          },
          options,
          aim: { kind: 'look', look, amount },
        },
        resolved.provenance,
      ),
    );
  }
  return {
    grades,
    skipped,
    unmeasured,
    notes: [
      (reader) =>
        reader === 'model'
          ? `"${look}" at ${amount} is a measured step, so each shot got its own values`
          : `"${look}" at ${amount} strength is a fixed step in MEASURED units from the picture ` +
            'as it was, so it costs a different parameter value on each shot',
      ...(withoutGreys.length === 0
        ? []
        : [
            (reader: NoteReader) =>
              `${namedClips(reader, withoutGreys)} left alone: nothing near grey is in the picture, so there ` +
              'is no cast to read',
          ]),
    ],
  };
}

// ---------------------------------------------------------------------------
// One planner, two callers
// ---------------------------------------------------------------------------

/**
 * Re-derive a call's plan for {@link colorSolveNote}.
 *
 * Pure and cheap — the picture slice and the project index are both memoized, and the
 * solve is arithmetic on a handful of numbers — so recomputing it beats threading a
 * mutable plan out of `buildOps`, which would give the orchestrator a second place where a
 * tool's decisions live. Returns `undefined` for any other tool, and for arguments that no
 * longer parse (the note is decoration; a refusal has already been reported).
 */
function planFor(toolName: string, ctx: ToolContext, rawArgs: unknown): ColorPlan | undefined {
  try {
    switch (toolName) {
      case 'match_color':
        return planMatchColor(matchColorSchema.parse(rawArgs), ctx);
      case 'normalize_exposure':
        return planNormalizeExposure(normalizeExposureSchema.parse(rawArgs), ctx);
      case 'apply_look':
        return planApplyLook(applyLookSchema.parse(rawArgs), ctx);
      default:
        return undefined;
    }
  } catch {
    return EMPTY_PLAN;
  }
}

/** The clips a solved colour call reads; none for another tool or a call that will be refused. */
function clipsToMeasure(toolName: string, ctx: ToolContext, rawArgs: unknown): readonly string[] {
  switch (toolName) {
    case 'match_color': {
      const args = matchColorSchema.safeParse(rawArgs).data;
      return args === undefined ? [] : [args.referenceClipId, ...args.targetClipIds];
    }
    case 'normalize_exposure':
      return clipsOnTrack(ctx, normalizeExposureSchema.safeParse(rawArgs).data?.trackId);
    case 'apply_look': {
      const args = applyLookSchema.safeParse(rawArgs).data;
      return args?.clipIds ?? clipsOnTrack(ctx, args?.trackId);
    }
    default:
      return [];
  }
}

const clipsOnTrack = (ctx: ToolContext, trackId: string | undefined): readonly string[] =>
  ctx.project.timeline.tracks.find((track) => track.id === trackId)?.clips.map(({ id }) => id) ??
  [];

/**
 * Measure the shots a solved colour call works on, as they are drawn now.
 *
 * A reading of the whole cut the run already holds is used where it still describes the
 * picture; every other shot is rendered.
 *
 * @returns `ctx` with the readings on it, or `ctx` itself for any other tool.
 */
export async function readColorOnScreen(
  toolName: string,
  ctx: ToolContext,
  rawArgs: unknown,
  acquire: TemporalEvidenceAcquirer,
  signal?: AbortSignal,
): Promise<ToolContext> {
  const clipIds = clipsToMeasure(toolName, ctx, rawArgs);
  if (clipIds.length === 0) return ctx;
  const inHand = cutReadingsInHand(ctx.project, ctx.evidence);
  const measured = await measureOnScreen(
    ctx.project,
    clipIds.filter((clipId) => !inHand.has(clipId)),
    acquire,
    signal,
  );
  return { ...ctx, colorOnScreen: new Map<string, ScreenReading>([...inHand, ...measured]) };
}

/** What a checked call writes, and where each grade measured. */
export interface CheckedColorSolve {
  readonly operations: readonly Operation[];
  readonly landed: LandedGrades;
}

/**
 * Render the grades a solved colour call is about to write, correct each once, and return the
 * ones to write instead (#153).
 *
 * @param toolName - The call's tool; any but the solved colour tools answers `undefined`.
 * @param ctx - The context the call's own operations were built from ({@link readColorOnScreen}).
 * @param rawArgs - The call's arguments.
 * @param acquire - The host's evidence route.
 * @param signal - The run's abort signal.
 * @returns `undefined` when nothing could be measured: the operations already built stand.
 */
export async function checkColorSolve(
  toolName: string,
  ctx: ToolContext,
  rawArgs: unknown,
  acquire: TemporalEvidenceAcquirer,
  signal?: AbortSignal,
): Promise<CheckedColorSolve | undefined> {
  const plan = planFor(toolName, ctx, rawArgs);
  if (plan === undefined) return undefined;
  const jobs = plan.grades.flatMap((grade) => {
    const basisClip = grade.aim.kind === 'shot' ? grade.aim.clipId : grade.clipId;
    const basis = ctx.colorOnScreen?.get(basisClip)?.measurement;
    if (basis === undefined || Object.keys(grade.params).length === 0) return [];
    return [
      {
        clipId: grade.clipId,
        attempt: grade.attempt,
        options: grade.options,
        aim: grade.aim,
        basis,
        write: (solution: ColorSolution) =>
          gradeOperation(ctx, grade.clipId, gradeToWrite(ctx, withSolution(grade, solution))),
      },
    ];
  });
  if (jobs.length === 0) return undefined;
  let landed: LandedGrades;
  try {
    landed = await landGrades(ctx.project, jobs, acquire, signal);
  } catch (error) {
    // A grade that cannot be written (a locked clip) is the validator's to refuse, in its own
    // words; the check only ever adds a measurement.
    log.warn('solved grades were not checked on a render', {
      tool: toolName,
      reason: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
  if (landed.size === 0) return undefined;
  return { operations: operationsOf(ctx, withLanded(plan, landed)), landed };
}

export const SOLVED_COLOR_TOOLS: readonly ToolSpec[] = [
  mutateTool(
    {
      name: 'match_color',
      description:
        'Make one or more shots look like another. Takes clip ids only: it measures every ' +
        'shot as it is on screen, grades included, solves each correction, renders it and ' +
        'says how near it landed. Nothing needs measuring first. A match the parameter ' +
        'ranges cannot reach is reported as partial. Prefer it over apply_color_grade for ' +
        'any "make these match" request.',
      capabilities: ['color'],
    },
    matchColorSchema,
    (a, ctx) => operationsOf(ctx, planMatchColor(a, ctx)),
  ),
  mutateTool(
    {
      name: 'normalize_exposure',
      description:
        'Even out brightness across one track, measuring every shot itself. Grades only ' +
        'the shots more than a third of a stop from the anchor and leaves the rest ' +
        'untouched, so a track with three dark clips gets three corrections, not one per ' +
        "clip. anchor is `median` (the default: the track's own middle) or a clip id to follow.",
      capabilities: ['color'],
    },
    normalizeExposureSchema,
    (a, ctx) => operationsOf(ctx, planNormalizeExposure(a, ctx)),
  ),
  mutateTool(
    {
      name: 'apply_look',
      description:
        'Push shots toward a look: warmer, cooler, punchier, flatter, brighter, ' +
        'darker, cinematic or clean, at subtle, medium or strong. Name the shots ' +
        'with clipIds, or a whole track with trackId. The step is fixed in measured ' +
        'units, not in parameters, so dark and bright footage move by the same amount. ' +
        'It moves each shot from how it looks now, so a second call goes further, and the ' +
        'opposite look brings it back. clean takes the cast out of what should be grey and ' +
        'leaves the subject its colour; strong takes all of it. Use it for "make it warmer"; use ' +
        'apply_color_grade only when the editor names a number.',
      capabilities: ['color'],
    },
    applyLookSchema,
    (a, ctx) => operationsOf(ctx, planApplyLook(a, ctx)),
  ),
];
