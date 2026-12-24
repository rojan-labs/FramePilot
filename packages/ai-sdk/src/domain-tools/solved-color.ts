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
 * - the measurement came from the ledger's tier-0 pass, which reads the **ungraded
 *   source** — so a clip that already carries a grade measures as if it did not.
 *
 * A tool that reported "matched" for any of those would be lying in the one direction that
 * costs the editor a re-do. See {@link colorSolveNote}, which is what the model reads.
 *
 * ## Measured, not assumed
 *
 * When the host can render, {@link checkColorSolve} renders each grade before it is written,
 * corrects it once from what it measured ({@link landGrades}) and the note says how near the
 * target it landed. Without a render the first solve is written and the note says so.
 */
import { z } from 'zod/v4';
import { createLogger } from '@framepilot/shared-types';
import { masksOf, type Clip, type Effect, type Track } from '@framepilot/timeline-schema';
import {
  type ColorAttempt,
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
  COLOR_GRADE_PARAMETER_CONTRACTS,
  colorMissDistance,
  lightFromLedgerLuma,
  lookReference,
  maskedCorrections,
  measurementMovedByStops,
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
import { mutateTool } from './tool-factories.js';
import { addMatchDeltaToPrimaryGrade } from '../controllers/color-controller.js';
import { type ColorAim, type LandedGrade, landGrades } from './color-check.js';
import {
  type MeasurementProvenance,
  type ResolvedMeasurement,
  measurementFor,
  pictureOf,
  skinFor,
  staleMeasurementFor,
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
  /** Left alone only because nothing has measured it — grouped into one remedy by the note. */
  readonly unmeasured?: true;
  /**
   * Left alone because its reading was retired by an edit since — the tool whose edit did.
   * Grouped like `unmeasured`, but said differently: the clip WAS measured.
   */
  readonly staledBy?: string;
}

/** What a solved colour call decided, before any operation exists. */
interface ColorPlan {
  readonly grades: readonly SolvedGrade[];
  readonly skipped: readonly SkippedClip[];
  /** Free-standing qualifications — the reference's own provenance, an anchor choice. */
  readonly notes: readonly string[];
  /** Qualifies the aim the solve READ; a grade measured against a render has replaced it. */
  readonly aimNote?: string;
}

const EMPTY_PLAN: ColorPlan = { grades: [], skipped: [], notes: [] };

/**
 * The skip for a clip with no reading: unmeasured, or measured and since retired.
 *
 * The remedy is the same call either way; the sentence is not. See {@link staleMeasurementFor}.
 */
function unreadClip(ctx: ToolContext, clipId: string, why: string): SkippedClip {
  const stale = staleMeasurementFor(ctx, clipId);
  if (stale !== undefined) {
    return {
      clipId,
      why: `it was measured before ${stale.staledBy} changed the picture — measure_color reads it again`,
      staledBy: stale.staledBy,
    };
  }
  return { clipId, why, unmeasured: true };
}

/** `"a", "b"` — or `"a", … or 3 more` past {@link MAX_NAMED_CLIPS}. */
function namedClips(clipIds: readonly string[]): string {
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
 * Every whole-frame `color_grade` on the clip other than the solver's own primary, in clip
 * order. A grade an enabled mask limits (a darkened sky, a brightened face) moves only part of
 * the picture: subtracting it from the whole-frame primary would shift everything outside the
 * mask, so it is left out and stays a local move on top of the solve.
 */
function otherGrades(ctx: ToolContext, clipId: string): readonly Effect[] {
  const primaryId = solvedPrimaryId(ctx, clipId);
  const clip = clipIn(ctx, clipId);
  if (clip === undefined) return [];
  const masked = new Set(
    masksOf(clip).flatMap((mask) =>
      mask.enabled && mask.target.kind === 'effect' ? [mask.target.effectId] : [],
    ),
  );
  return clip.effects.filter(
    (effect) => effect.type === 'color_grade' && effect.id !== primaryId && !masked.has(effect.id),
  );
}

/** Per-axis sum of the numeric parameters of `grades`. */
function summedAxes(grades: readonly Effect[]): Readonly<Record<string, number>> {
  const sums: Record<string, number> = {};
  for (const grade of grades) {
    for (const [name, value] of Object.entries(grade.params)) {
      if (!(name in COLOR_GRADE_PARAMETER_CONTRACTS)) continue;
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      sums[name] = (sums[name] ?? 0) + value;
    }
  }
  return sums;
}

/** Float noise off a written parameter (`-2 + 0.7` is not `-1.3`), as the controller does. */
function settled(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * The whole-grade solve, less what the clip's other grades already contribute.
 *
 * The renderer draws every `color_grade` on a clip, in order. A `ledger` solve is the whole
 * correction the ungraded source needs, so writing it into the primary beside an earlier
 * `apply_color_grade` drew both: a Nike spot's −0.6 grade plus a −2.0 solve exported 3.5 s of
 * black. Subtracting keeps the other grade — an editor's or agent's deliberate offset, and
 * its own undo — and makes the drawn total the solve. Only the axes the solve moved are
 * offset; an axis it left alone keeps whatever the other grades do there.
 */
function wholeGradeBesideOthers(
  ctx: ToolContext,
  grade: SolvedGrade,
): ProfessionalColorAdjustments {
  const others = summedAxes(otherGrades(ctx, grade.clipId));
  if (Object.keys(others).length === 0) return grade.params;
  return Object.fromEntries(
    Object.entries(grade.params).map(([name, value]) => {
      const bounds = COLOR_GRADE_PARAMETER_CONTRACTS[name]!;
      const remaining = (value as number) - (others[name] ?? 0);
      return [name, settled(Math.max(bounds.min, Math.min(bounds.max, remaining)))];
    }),
  ) as ProfessionalColorAdjustments;
}

/**
 * The grade to write for one solved clip: the solve alone, the solve less the clip's other
 * grades, or the solve on top of the grade the clip already carries.
 *
 * WHY it depends on where the reading came from. A solve is a DIFFERENCE — how far the
 * shot is from where it should be. A `ledger` reading is the ungraded source, so the
 * difference is the whole grade: it replaces the primary, and every other grade the clip
 * carries is taken out of it, because the renderer draws those too
 * ({@link wholeGradeBesideOthers}). A `rendered` reading is the shot as it exports, every
 * grade included, so the difference is what is still missing ON TOP of them and is summed
 * into the primary alone. Writing it alone threw the first correction away and left the
 * shot further out than before the call — after the result's own advice to "measure_color
 * first if this shot was graded before" had led the model straight into it.
 *
 * Offsets are summed per axis and held inside the renderer's range. That is exact for the
 * additive axes and close for the rest; the next measurement reads the true result.
 */
function gradeToWrite(ctx: ToolContext, grade: SolvedGrade): ProfessionalColorAdjustments {
  if (grade.provenance !== 'rendered') return wholeGradeBesideOthers(ctx, grade);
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
  // One tool call has one aim, so every grade in it was aimed at the same axes.
  const nearness = checked[0]!.result.axes.map((axis) => {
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
): string {
  const solved = planFor(toolName, ctx, rawArgs);
  if (solved === undefined) return '';
  const plan = withLanded(solved, landed);
  const unchecked = plan.grades.filter((grade) => !landed.has(grade.clipId));
  const parts: string[] = [...plan.notes];
  // Why each grade fell short comes after how near it landed, which is the answer.
  parts.unshift(
    ...[landedSentence(plan.grades, landed), furthestSentence(plan.grades, landed)].filter(
      (sentence) => sentence !== '',
    ),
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
    parts.push(
      `white balance was held back on ${capped.map((grade) => grade.clipId).join(', ')} to ` +
        'keep skin where it is, so the colour cast is only partly matched',
    );
  }

  const fromLedger = unchecked.filter((grade) => grade.provenance === 'ledger');
  if (fromLedger.length > 0) {
    parts.push(
      `${fromLedger.map((grade) => grade.clipId).join(', ')} was solved against the imported ` +
        "footage's own measurements, which see the shot ungraded — any other grade on the " +
        'clip was allowed for in this correction, and measure_color is the exact reading',
    );
  }

  // Unmeasured shots get ONE remedy, not one per shot. Run `55bf6774`'s apply_look named all
  // ten clips, each with "measure_color reads it, or wait for indexing" — ~1,500 characters
  // that said "ten calls, or wait for something that is not running" — and the next step
  // hand-graded the ten clips, eight at an identical exposure: 0.3. Analysis calls in one
  // step dispatch together, so the whole remedy is one round trip; saying so is the point.
  const unmeasured = plan.skipped.filter((skip) => skip.unmeasured === true);
  if (unmeasured.length > 0) {
    parts.push(
      `nothing has measured ${namedClips(unmeasured.map((skip) => skip.clipId))}, ` +
        `so ${toolName} left ${unmeasured.length === 1 ? 'it' : 'them'} alone — in one step, ` +
        'call measure_color once for each (they run together), then call ' +
        `${toolName} again; do not hand-pick apply_color_grade numbers in its place`,
    );
  }
  // Measured, then retired by an edit — one sentence per edit that retired them. Saying
  // "nothing has measured" here (run 11) told the model its own measurements had not
  // happened; the true sentence also tells it WHY a re-read is needed.
  const staleBy = new Map<string, string[]>();
  for (const skip of plan.skipped) {
    if (skip.staledBy === undefined) continue;
    staleBy.set(skip.staledBy, [...(staleBy.get(skip.staledBy) ?? []), skip.clipId]);
  }
  for (const [cause, clipIds] of staleBy) {
    const one = clipIds.length === 1;
    parts.push(
      `${namedClips(clipIds)} ${one ? 'was' : 'were'} measured before ${cause} changed the ` +
        `picture, so ${one ? 'that reading no longer describes it' : 'those readings no longer describe them'} ` +
        `and ${toolName} left ${one ? 'it' : 'them'} alone — in one step, call measure_color ` +
        `once for each again (they run together), then call ${toolName} again`,
    );
  }
  for (const skip of plan.skipped) {
    if (skip.unmeasured !== true && skip.staledBy === undefined) {
      parts.push(`${skip.clipId}: ${skip.why}`);
    }
  }

  if (unchecked.length > 0) {
    parts.push(
      landed.size === 0
        ? 'nothing here is verified until it is re-measured: measure_color on the graded clip ' +
            'reads back what the render actually produced'
        : `${namedClips(unchecked.map((grade) => grade.clipId))} could not be measured on a ` +
            'render, so nothing has verified that grade: measure_color reads it',
    );
  }

  if (parts.length === 0) return '';
  return ` — ${parts.join('. ')}.`;
}

// ---------------------------------------------------------------------------
// match_color
// ---------------------------------------------------------------------------

const MAX_MATCH_TARGETS = 40;

const matchColorSchema = z
  .object({
    targetClipIds: z.array(z.string().trim().min(1)).min(1).max(MAX_MATCH_TARGETS),
    referenceClipId: z.string().trim().min(1),
  })
  .strict();

function planMatchColor(args: z.infer<typeof matchColorSchema>, ctx: ToolContext): ColorPlan {
  const slice = pictureOf(ctx);
  const reference = measurementFor(ctx, slice, args.referenceClipId);
  const staleReference =
    reference === undefined ? staleMeasurementFor(ctx, args.referenceClipId) : undefined;
  if (staleReference !== undefined) {
    throw new ToolRefusalError(
      `match_color: "${args.referenceClipId}" was measured before ${staleReference.staledBy} ` +
        'changed the picture, so that reading no longer describes it and there is no look to ' +
        'match to. In one step, call measure_color on it (and on each target) again, then ' +
        'call match_color again.',
    );
  }
  if (reference === undefined) {
    throw new ToolRefusalError(
      `match_color: nothing has measured "${args.referenceClipId}", so there is no look to ` +
        'match to. Call measure_color on it (and on each target) first, or wait for the ' +
        'footage to finish indexing.',
    );
  }

  let aimNote: string | undefined;
  if (reference.provenance === 'ledger') {
    aimNote =
      `the reference "${args.referenceClipId}" was read from the imported footage rather ` +
      'than from a render of the timeline';
  } else if (!reference.occlusionFree) {
    aimNote =
      `the reference "${args.referenceClipId}" was measured with another layer over it, so ` +
      'its reading includes whatever is composited on top';
  }

  const grades: SolvedGrade[] = [];
  const skipped: SkippedClip[] = [];
  for (const clipId of args.targetClipIds) {
    if (clipId === args.referenceClipId) {
      skipped.push({ clipId, why: 'it is the reference — a shot cannot be matched to itself' });
      continue;
    }
    const target: ResolvedMeasurement | undefined = measurementFor(ctx, slice, clipId);
    if (target === undefined) {
      skipped.push(
        unreadClip(
          ctx,
          clipId,
          'nothing has measured it, so it was left alone — measure_color reads it',
        ),
      );
      continue;
    }
    const skin = skinFor(ctx, clipId);
    const options: ColorSolverOptions = skin === undefined ? {} : { skin };
    const solution = solveColorMatch(target.measurement, reference.measurement, options);
    if (Object.keys(solution.params).length === 0) {
      skipped.push({ clipId, why: 'it already measures the same as the reference' });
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
  return { grades, skipped, notes: [], ...(aimNote === undefined ? {} : { aimNote }) };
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

/**
 * Clips named outright in a "nothing is measured" refusal before it summarises the rest.
 *
 * High enough to cover an ordinary track whole. At four, run `55bf6774` was told
 * "…and the other 6 clips" — a remedy it could not issue without another lookup — and its
 * next step graded ten clips by hand, eight at an identical `exposure: 0.3`.
 */
const MAX_NAMED_CLIPS = 24;

function planNormalizeExposure(
  args: z.infer<typeof normalizeExposureSchema>,
  ctx: ToolContext,
): ColorPlan {
  const slice = pictureOf(ctx);
  const clips = pictureClipsOfTrack(ctx, args.trackId, 'normalize_exposure');
  const measured: { clipId: string; resolved: ResolvedMeasurement }[] = [];
  const skipped: SkippedClip[] = [];
  for (const clip of clips) {
    const resolved = measurementFor(ctx, slice, clip.id);
    if (resolved === undefined) {
      skipped.push(unreadClip(ctx, clip.id, 'not measured yet, so it was left alone'));
      continue;
    }
    measured.push({ clipId: clip.id, resolved });
  }
  if (measured.length === 0) {
    // Name the CLIPS, not just the tool. The old sentence said "measure_color reads one
    // clip; indexing measures them all" — true, and the model still did not call it. In
    // run `3ed87ff0` it asked twice, was told twice, measured nothing, and fell back to
    // 36 hand-picked `apply_color_grade` calls carrying identical numbers on every shot —
    // guessed grades standing in for solved ones. In `3b340e68` it simply stopped.
    //
    // A remedy naming the tool leaves the caller to work out the arguments; one naming
    // the arguments is a call it can make. Same reason `trim_clip` names both time
    // domains and `split_clip` names the range that would work.
    //
    // "In one step" is the half that decides latency and precision alike: analysis calls in
    // one step dispatch together (the orchestrator's concurrency batches), so the whole
    // remedy costs one round trip. Pointing at indexing instead sent the caller toward the
    // slowest route there is.
    const names = clips.slice(0, MAX_NAMED_CLIPS).map((clip) => clip.id);
    const rest = clips.length - names.length;
    // Readings an edit retired are named as such, not folded into "nothing measured".
    const retired = skipped.filter((skip) => skip.staledBy !== undefined);
    const retiredSentence =
      retired.length === 0
        ? ''
        : `${namedClips(retired.map((skip) => skip.clipId))} ${retired.length === 1 ? 'was' : 'were'} ` +
          `measured before ${[...new Set(retired.map((skip) => skip.staledBy))].join(', ')} ` +
          'changed the picture, so those readings no longer describe it. ';
    throw new ToolRefusalError(
      `normalize_exposure: nothing on track "${args.trackId}" ` +
        `${retired.length === 0 ? 'has been measured' : 'has a current measurement'}, so there is ` +
        'no brightness to normalise toward. ' +
        retiredSentence +
        (names.length === 0
          ? `Track "${args.trackId}" has no picture clips to measure.`
          : `In one step, call measure_color once for each of ${names.map((id) => `"${id}"`).join(', ')}` +
            `${rest > 0 ? ` (and the other ${String(rest)} clip${rest === 1 ? '' : 's'} on the track — get_clips lists them)` : ''}` +
            ' — they run together — then call normalize_exposure again. Do not hand-pick ' +
            'apply_color_grade numbers in its place.'),
    );
  }

  const notes: string[] = [];
  const anchorArg = args.anchor;
  const anchor: ExposureAnchor =
    anchorArg === undefined || anchorArg === 'median' ? 'median' : { clipId: anchorArg };
  if (anchor !== 'median' && !measured.some((entry) => entry.clipId === anchor.clipId)) {
    notes.push(
      `"${anchor.clipId}" is not a measured clip on this track, so the track's own median ` +
        'brightness was used as the anchor instead',
    );
  }

  const result = solveExposureNormalize(
    measured.map((entry) => ({ id: entry.clipId, measurement: entry.resolved.measurement })),
    anchor,
  );
  notes.push(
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

  const untouched = result.untouchedIds.filter(
    (id) => !skipped.some((entry) => entry.clipId === id),
  );
  if (untouched.length > 0) {
    notes.push(
      `${String(untouched.length)} clip(s) already sat within a third of a stop of the anchor ` +
        `and were left alone: ${untouched.join(', ')}`,
    );
  }
  return { grades, skipped, notes };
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
  const slice = pictureOf(ctx);
  const clipIds =
    args.clipIds ??
    pictureClipsOfTrack(ctx, args.trackId as string, 'apply_look').map((clip) => clip.id);
  const look: LookIntent = args.look;
  const amount: LookAmount = args.amount ?? 'medium';

  const grades: SolvedGrade[] = [];
  const skipped: SkippedClip[] = [];
  for (const clipId of clipIds) {
    const resolved = measurementFor(ctx, slice, clipId);
    if (resolved === undefined) {
      skipped.push(
        unreadClip(ctx, clipId, 'not measured yet, so the look has no baseline to move from'),
      );
      continue;
    }
    const skin = skinFor(ctx, clipId);
    const options: ColorSolverOptions = skin === undefined ? {} : { skin };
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
    notes: [
      `"${look}" at ${amount} strength is a fixed step in MEASURED units, so it costs a ` +
        'different parameter value on each shot and lands them all in the same place',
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
 * @param ctx - The context the call's own operations were built from.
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
  const grades = plan?.grades.filter((grade) => Object.keys(grade.params).length > 0) ?? [];
  if (plan === undefined || grades.length === 0) return undefined;
  let landed: LandedGrades;
  try {
    landed = await landGrades(
      ctx.project,
      grades.map((grade) => ({
        clipId: grade.clipId,
        attempt: grade.attempt,
        options: grade.options,
        aim: grade.aim,
        solvedUngraded: grade.provenance === 'ledger',
        write: (solution) =>
          gradeOperation(ctx, grade.clipId, gradeToWrite(ctx, withSolution(grade, solution))),
      })),
      acquire,
      signal,
    );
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

/** Every tool name whose result carries a {@link colorSolveNote}. */
export const SOLVED_COLOR_TOOL_NAMES: ReadonlySet<string> = new Set([
  'match_color',
  'normalize_exposure',
  'apply_look',
]);

export const SOLVED_COLOR_TOOLS: readonly ToolSpec[] = [
  mutateTool(
    {
      name: 'match_color',
      description:
        'Make one or more shots look like another. Takes clip ids only: the grade ' +
        'is solved from what the shots measure, so you never supply a number. Each ' +
        'target gets its own correction on its one grade layer. A target nothing ' +
        'has measured is left alone and named; a match the parameter ranges cannot ' +
        'reach is reported as partial, not as done. Prefer it over ' +
        'apply_color_grade for any "make these match" request.',
      capabilities: ['color'],
    },
    matchColorSchema,
    (a, ctx) => operationsOf(ctx, planMatchColor(a, ctx)),
  ),
  mutateTool(
    {
      name: 'normalize_exposure',
      description:
        'Even out brightness across one track. Grades only the shots more than a ' +
        'third of a stop from the anchor and leaves the rest untouched, so a track ' +
        'with three dark clips gets three corrections, not one per clip. anchor is ' +
        "`median` (the default: the track's own middle) or a clip id to follow.",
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
        'units, not in parameters, so the same request lands dark footage and ' +
        'bright footage in the same place. Use it for "make it warmer"; use ' +
        'apply_color_grade only when the editor names a number.',
      capabilities: ['color'],
    },
    applyLookSchema,
    (a, ctx) => operationsOf(ctx, planApplyLook(a, ctx)),
  ),
];
