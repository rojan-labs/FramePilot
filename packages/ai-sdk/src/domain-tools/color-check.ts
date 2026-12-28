/**
 * What shots measure on screen, and where a grade solved from that landed (#153, ADR 0214).
 *
 * {@link measureOnScreen} reads each shot as it is drawn now, grades and all. A solve starts
 * from that reading: the imported footage's own measurements cannot tell a graded shot from an
 * ungraded one cut from the same file.
 *
 * A solve is arithmetic on a shot's averages, and two things it leaves out depend on the
 * pixels: how much contrast clipping eats, and what white balance does to saturation. Both are
 * in a render of the graded shot, so the shot is rendered once, measured in the same units the
 * solve was made in, and solved again from what it missed. Whichever grade measured nearer is
 * the one written. A shot nothing could render keeps its first solve and is left out of the
 * answer, which the note reads as "not checked": a fact about the check, not about the grade.
 *
 * The shots are rendered on their own, end to end on a scratch timeline that never leaves this
 * module: a caption, an overlay or letterbox bars in the frame would be measured as if the
 * grade had put them there.
 */
import { createLogger } from '@framepilot/shared-types';
import { masksOf, type Clip, type Project, type Track } from '@framepilot/timeline-schema';
import {
  COLOR_AXES,
  COLOR_LANDED_DISTANCE,
  type ColorAttempt,
  type ColorAxis,
  type ColorMeasurement,
  type ColorMiss,
  type ColorSolution,
  type ColorSolverOptions,
  type LookAmount,
  type LookIntent,
  type Operation,
  type SkinMeasurement,
  applyOperation,
  assetDisplaySize,
  colorMiss,
  colorMissDistance,
  correctColorMatch,
  correctExposure,
  greyLean,
  lookAxes,
  lookReference,
  measurementMovedByStops,
  pairedGreys,
} from '@framepilot/editor-core';
import { awakeClock } from '../reliability/awake-clock.js';
import { createRunDeadline } from '../reliability/deadline.js';
import type { TemporalEvidenceAcquirer } from '../temporal-evidence-client.js';
import {
  TEMPORAL_EVIDENCE_VERSION,
  type ShotColorSample,
  type TemporalEvidenceRequest,
} from '../temporal-review.js';

const log = createLogger('ai-sdk:color-check');

/** What one shot measures as it is drawn now. */
export interface ScreenReading {
  readonly measurement: ColorMeasurement;
  /** Its skin-coloured pixels, when it shows any. */
  readonly skin?: SkinMeasurement;
}

/** What a grade was meant to make its shot measure. */
export type ColorAim =
  /** Another shot, as it looks on the timeline. */
  | { readonly kind: 'shot'; readonly clipId: string }
  /** The shot itself, moved by a named look. */
  | { readonly kind: 'look'; readonly look: LookIntent; readonly amount: LookAmount }
  /** The shot itself, this many stops brighter. */
  | { readonly kind: 'brightness'; readonly stops: number };

/** One solved grade to render, measure and correct. */
export interface ColorCheckJob {
  readonly clipId: string;
  readonly attempt: ColorAttempt;
  readonly options: ColorSolverOptions;
  readonly aim: ColorAim;
  /** What the aim is read from: the reference, or the shot before this grade. */
  readonly basis: ColorMeasurement;
  /** The operation that writes a solution to this clip. */
  readonly write: (solution: ColorSolution) => Operation;
}

/** The grade that measured nearest its aim, and how near. */
export interface LandedGrade {
  readonly solution: ColorSolution;
  readonly miss: ColorMiss;
  /** What the grade was aimed at; `miss` reads zero on every other axis. */
  readonly axes: readonly ColorAxis[];
  /** The shot as it measured with the grade on. */
  readonly rendered: ColorMeasurement;
}

/**
 * The longest side a shot is rendered at. The measurement scales to 160 px wide, so this keeps
 * three pixels under each measured one and costs a fraction of the export's compositing.
 */
const CHECK_LONG_SIDE = 480;

/** The effects that grade the whole picture. A blur or a glow is not a colour to aim at. */
const GRADING_EFFECTS: ReadonlySet<string> = new Set(['color_grade', 'lut']);

/**
 * How long one round may take before the grade is written unchecked. The engine answers one
 * batch at a time, so a check can queue behind an export; an edit should not wait that out.
 * A 720p shot measured 0.2 s on the engine, so the allowance per shot is for 4K sources.
 */
const CHECK_BASE_WAIT_MS = 60_000;
const CHECK_WAIT_PER_SHOT_MS = 4_000;

/** One shot on the scratch timeline. */
interface CheckShot {
  readonly key: string;
  readonly clip: Clip;
}

const clipById = (tracks: readonly Track[], clipId: string): Clip | undefined =>
  tracks.flatMap((track) => track.clips).find((clip) => clip.id === clipId);

/** The part of the picture the clip shows, with its whole-picture grading and nothing else on it. */
function gradingOnly(clip: Clip): Clip {
  const maskLimited = new Set(
    masksOf(clip).flatMap((mask) =>
      mask.enabled && mask.target.kind === 'effect' ? [mask.target.effectId] : [],
    ),
  );
  const {
    blendMode: _blend,
    masks: _masks,
    captionStyle: _style,
    captionCue: _cue,
    ...picture
  } = clip;
  return {
    ...picture,
    keyframes: [],
    effects: clip.effects.filter(
      (effect) => GRADING_EFFECTS.has(effect.type) && !maskLimited.has(effect.id),
    ),
  };
}

/** Whether something changes the colour of the clip's whole picture, so its source cannot stand in for it. */
export function isGraded(clip: Clip): boolean {
  return gradingOnly(clip).effects.length > 0;
}

/**
 * The frame a shot is rendered in: the shape of what it shows. Two people cropped out of one
 * recording of a call are two pictures, not the whole screen twice.
 *
 * @returns The frame, or `undefined` when nothing measured the source.
 */
function checkFrameOf(
  project: Project,
  clip: Clip,
): { readonly width: number; readonly height: number } | undefined {
  const size = assetDisplaySize(project.assets.find((asset) => asset.id === clip.assetId)?.media);
  if (size === null) return undefined;
  const width = size.width * (clip.crop?.width ?? 1);
  const height = size.height * (clip.crop?.height ?? 1);
  const scale = CHECK_LONG_SIDE / Math.max(width, height);
  const even = (value: number): number => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

function readingOf(sample: ShotColorSample): ScreenReading {
  return {
    measurement: {
      luma: { mean: sample.lumaMean, p10: sample.lumaP10, p90: sample.lumaP90 },
      chroma: { uMean: sample.uMean, vMean: sample.vMean, satMean: sample.satMean },
      warmth: sample.warmth,
      contrastIdx: sample.contrastIdx,
      neutrals: sample.neutrals,
    },
    ...(sample.skin === undefined ? {} : { skin: sample.skin }),
  };
}

/** Shots of one shape, end to end on a one-track timeline in a frame of that shape. */
function scratchTimeline(
  project: Project,
  resolution: Project['resolution'],
  shots: readonly CheckShot[],
): { readonly project: Project; readonly requests: readonly TemporalEvidenceRequest[] } {
  const trackId = 'color_check';
  const projectRevision = project.timeline.revision ?? 0;
  const requests: TemporalEvidenceRequest[] = [];
  const clips: Clip[] = [];
  let startFrame = 0;
  for (const [index, shot] of shots.entries()) {
    const frames = Math.max(1, Math.round((shot.clip.end - shot.clip.start) * project.fps));
    const endFrame = startFrame + frames;
    clips.push({
      ...shot.clip,
      id: `color_check_${String(index)}`,
      trackId,
      start: startFrame / project.fps,
      end: endFrame / project.fps,
    });
    requests.push({
      schemaVersion: TEMPORAL_EVIDENCE_VERSION,
      requestId: shot.key,
      projectRevision,
      reason: 'What the shot measures as it is drawn.',
      kind: 'shot_color',
      startFrame,
      endFrame,
    });
    startFrame = endFrame;
  }
  const used = new Set(clips.map((clip) => clip.assetId));
  return {
    requests,
    project: {
      ...project,
      resolution,
      assets: project.assets.filter((asset) => used.has(asset.id)),
      timeline: { revision: projectRevision, tracks: [{ id: trackId, type: 'video', clips }] },
      transcript: [],
      markers: [],
      angleGroups: [],
      aiMemory: {},
      history: [],
    },
  };
}

/** Render and measure every shot that can be; one that cannot is absent from the answer. */
async function measureShots(
  project: Project,
  shots: readonly CheckShot[],
  acquire: TemporalEvidenceAcquirer,
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<string, ScreenReading>> {
  const measured = new Map<string, ScreenReading>();
  // One frame shape per render: a shot in a frame of another shape is measured with bars on it.
  const groups = new Map<string, { resolution: Project['resolution']; shots: CheckShot[] }>();
  for (const shot of shots) {
    const resolution = checkFrameOf(project, shot.clip);
    if (resolution === undefined) continue;
    const key = `${String(resolution.width)}x${String(resolution.height)}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { resolution, shots: [shot] });
    else group.shots.push(shot);
  }
  // Time awake: a lid closed on a healthy render must not lose every shot on wake.
  const deadline = createRunDeadline(
    CHECK_BASE_WAIT_MS + CHECK_WAIT_PER_SHOT_MS * shots.length,
    signal,
    awakeClock,
  );
  try {
    for (const group of groups.values()) {
      if (deadline.signal.aborted) break;
      const scratch = scratchTimeline(project, group.resolution, group.shots);
      try {
        const batch = await acquire(scratch.project, scratch.requests, deadline.signal);
        for (const result of batch.results) {
          if (result.kind === 'shot_color') {
            measured.set(result.requestId, readingOf(result.sample));
          }
        }
      } catch (error) {
        log.warn('shots could not be measured on a render', {
          shots: group.shots.length,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    deadline.dispose();
  }
  return measured;
}

/**
 * What each clip measures as it is drawn now: its grades and LUT, without crop, masked
 * corrections or anything over it.
 *
 * @param project - The working copy.
 * @param clipIds - The clips to read. An id that names no clip is skipped.
 * @param acquire - The host's evidence route.
 * @param signal - The run's abort signal.
 * @returns The readings by clip. A clip nothing could render is absent.
 */
export async function measureOnScreen(
  project: Project,
  clipIds: readonly string[],
  acquire: TemporalEvidenceAcquirer,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, ScreenReading>> {
  const startedAt = Date.now();
  const shots = [...new Set(clipIds)].flatMap((clipId) => {
    const clip = clipById(project.timeline.tracks, clipId);
    return clip === undefined ? [] : [{ key: clipId, clip: gradingOnly(clip) }];
  });
  const readings = await measureShots(project, shots, acquire, signal);
  log.action('measured shots as they are on screen', {
    shots: shots.length,
    measured: readings.size,
    ms: Date.now() - startedAt,
  });
  return readings;
}

function wantedFor(aim: ColorAim, basis: ColorMeasurement): ColorMeasurement {
  switch (aim.kind) {
    case 'shot':
      return basis;
    case 'look':
      return lookReference(aim.look, aim.amount, basis);
    case 'brightness':
      return measurementMovedByStops(basis, aim.stops);
  }
}

/** A first solve that measured short, and the correction still to be rendered. */
interface PendingCorrection {
  readonly job: ColorCheckJob;
  readonly wanted: ColorMeasurement;
  readonly corrected: ColorSolution;
}

function axesOf(aim: ColorAim): readonly ColorAxis[] {
  switch (aim.kind) {
    case 'shot':
      return COLOR_AXES;
    case 'look':
      return lookAxes(aim.look);
    case 'brightness':
      return ['brightness'];
  }
}

/** Brightness alone is one parameter: a full solve would add contrast nobody asked for. */
const isBrightnessOnly = (axes: readonly ColorAxis[]): boolean =>
  axes.length === 1 && axes[0] === 'brightness';

function correctionFor(
  job: ColorCheckJob,
  rendered: ColorMeasurement,
  wanted: ColorMeasurement,
): ColorSolution {
  const { got, axes } = readLikeItsSolve(job, rendered);
  return isBrightnessOnly(axes)
    ? correctExposure(job.attempt.solution.params.exposure ?? 0, job.basis, got, wanted)
    : correctColorMatch(job.attempt, got, wanted, job.options, axes);
}

/**
 * A render read the way its solve was made: on greys or on frame averages, never one against the
 * other. A shot solved on greys that shows none any more says nothing about its cast.
 */
function readLikeItsSolve(
  { attempt, aim }: ColorCheckJob,
  got: ColorMeasurement,
): { readonly got: ColorMeasurement; readonly axes: readonly ColorAxis[] } {
  const axes = axesOf(aim);
  if (pairedGreys(attempt.baseline, attempt.reference) === undefined) {
    const { neutrals: _greys, ...averages } = got;
    return { got: averages, axes };
  }
  return { got, axes: greyLean(got) === undefined ? axes.filter((axis) => axis !== 'cast') : axes };
}

/** One render of a graded shot, against what the grade was meant to make it measure. */
function landedAs(
  job: ColorCheckJob,
  solution: ColorSolution,
  rendered: ColorMeasurement,
  wanted: ColorMeasurement,
): LandedGrade {
  const { got, axes } = readLikeItsSolve(job, rendered);
  return { solution, miss: colorMiss(got, wanted, axes), axes, rendered };
}

/** The shot with `solution` written to it, as the scratch timeline shows it. */
function gradedShot(project: Project, job: ColorCheckJob, solution: ColorSolution): Clip | null {
  const timeline = applyOperation(project.timeline, job.write(solution));
  const clip = clipById(timeline.tracks, job.clipId);
  return clip === undefined ? null : gradingOnly(clip);
}

/**
 * Render each solved grade, correct it once from what it measured, and keep the nearer one.
 *
 * Two renders at most: the first solves, then the corrections.
 *
 * @param project - The working copy the grades were solved from, before they are applied.
 * @param jobs - The solved grades.
 * @param acquire - The host's evidence route.
 * @param signal - The run's abort signal.
 * @returns The grade to write and its measured miss, by clip. A clip that could not be
 *   measured is absent: its first solve stands, unchecked.
 */
export async function landGrades(
  project: Project,
  jobs: readonly ColorCheckJob[],
  acquire: TemporalEvidenceAcquirer,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, LandedGrade>> {
  const landed = new Map<string, LandedGrade>();
  const firstSolves = jobs.flatMap((job) => {
    const clip = gradedShot(project, job, job.attempt.solution);
    return clip === null ? [] : [{ key: job.clipId, clip }];
  });

  const startedAt = Date.now();
  const first = await measureShots(project, firstSolves, acquire, signal);
  const pending: PendingCorrection[] = [];
  const corrections: CheckShot[] = [];
  for (const job of jobs) {
    const got = first.get(job.clipId)?.measurement;
    if (got === undefined) continue;
    const wanted = wantedFor(job.aim, job.basis);
    const attempt = landedAs(job, job.attempt.solution, got, wanted);
    landed.set(job.clipId, attempt);
    if (colorMissDistance(attempt.miss) <= COLOR_LANDED_DISTANCE) continue;
    const corrected = correctionFor(job, got, wanted);
    if (Object.keys(corrected.params).length === 0) continue;
    const clip = gradedShot(project, job, corrected);
    if (clip === null) continue;
    pending.push({ job, wanted, corrected });
    corrections.push({ key: job.clipId, clip });
  }

  const second =
    corrections.length === 0
      ? new Map<string, ScreenReading>()
      : await measureShots(project, corrections, acquire, signal);
  let improved = 0;
  for (const { job, wanted, corrected } of pending) {
    const got = second.get(job.clipId)?.measurement;
    const previous = landed.get(job.clipId);
    if (got === undefined || previous === undefined) continue;
    const attempt = landedAs(job, corrected, got, wanted);
    if (colorMissDistance(attempt.miss) >= colorMissDistance(previous.miss)) continue;
    landed.set(job.clipId, attempt);
    improved += 1;
  }
  log.action('measured solved grades on a render', {
    grades: jobs.length,
    measured: landed.size,
    corrected: corrections.length,
    improved,
    ms: Date.now() - startedAt,
  });
  return landed;
}
