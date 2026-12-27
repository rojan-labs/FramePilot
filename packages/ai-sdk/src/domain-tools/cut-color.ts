/**
 * The colour of the whole cut in one reading (ADR 0214).
 *
 * Every shot the viewer sees, in order, against the middle of the cut, and where two
 * neighbours sit apart. A measurement and nothing more: no shot passes or fails here, and
 * which difference is a fault is the editor's to say.
 */
import { colorMiss, type ColorMeasurement, type ColorMiss } from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import type { ColorEvidenceReader } from '../color-evidence.js';
import type { TemporalEvidenceAcquirer } from '../temporal-evidence-client.js';
import { type ScreenReading, measureOnScreen } from './color-check.js';
import { pictureChanges } from './picture-layers.js';

/** One shot of the cut and what it measures on screen. */
export interface CutShotColor {
  readonly clipId: string;
  /** TIMELINE seconds, from where the shot first shows to where it last does. */
  readonly start: number;
  readonly end: number;
  readonly reading: ScreenReading;
}

/** Two shots the viewer sees one after the other. */
interface Neighbours {
  readonly from: string;
  readonly to: string;
}

export interface CutColorReading {
  readonly projectRevision: number;
  readonly shots: readonly CutShotColor[];
  readonly neighbours: readonly Neighbours[];
  /** Shots nothing could render. */
  readonly unread: readonly string[];
}

interface CutOutline {
  readonly shots: readonly Omit<CutShotColor, 'reading'>[];
  readonly neighbours: readonly Neighbours[];
}

/** The shots on screen in order. Where layers share the screen, the rear one is the shot being cut. */
function outlineOf(project: Project): CutOutline {
  const clips = new Map(
    project.timeline.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)),
  );
  /** A blurred fill or a cut-out sandwich shows one piece of footage twice. */
  const sameFootage = (a: string, b: string): boolean =>
    clips.get(a)?.assetId === clips.get(b)?.assetId &&
    clips.get(a)?.sourceStart === clips.get(b)?.sourceStart;
  const shots = new Map<string, { clipId: string; start: number; end: number }>();
  const neighbours: Neighbours[] = [];
  let previous: string | undefined;
  for (const { start, end, clipIds } of pictureChanges(project)) {
    for (const [index, clipId] of clipIds.entries()) {
      if (clipIds.slice(index + 1).some((behind) => sameFootage(clipId, behind))) continue;
      const seen = shots.get(clipId);
      if (seen === undefined) shots.set(clipId, { clipId, start, end });
      else seen.end = end;
    }
    const shot = clipIds.at(-1);
    if (previous !== undefined && shot !== undefined && previous !== shot) {
      neighbours.push({ from: previous, to: shot });
    }
    previous = shot;
  }
  return { shots: [...shots.values()], neighbours };
}

/**
 * Measure every shot of the cut as it is on screen.
 *
 * @param project - The working copy.
 * @param acquire - The host's evidence route.
 * @param signal - The run's abort signal.
 * @returns The reading; `shots` is empty when there is no picture or nothing could render it.
 */
export async function readCutColor(
  project: Project,
  acquire: TemporalEvidenceAcquirer,
  signal?: AbortSignal,
): Promise<CutColorReading> {
  const { shots, neighbours } = outlineOf(project);
  const readings = await measureOnScreen(
    project,
    shots.map((shot) => shot.clipId),
    acquire,
    signal,
  );
  return {
    projectRevision: project.timeline.revision ?? 0,
    shots: shots.flatMap((shot) => {
      const reading = readings.get(shot.clipId);
      return reading === undefined ? [] : [{ ...shot, reading }];
    }),
    neighbours,
    unread: shots.flatMap((shot) => (readings.has(shot.clipId) ? [] : [shot.clipId])),
  };
}

/** Whether a `measure_color` result is the whole cut's rather than one clip's. */
export function isCutColorReading(data: unknown): data is CutColorReading {
  return typeof data === 'object' && data !== null && 'shots' in data && 'neighbours' in data;
}

/** The run's own readings of the cut that still describe it, by clip. */
export function cutReadingsInHand(
  project: Project,
  evidence: ColorEvidenceReader | undefined,
): ReadonlyMap<string, ScreenReading> {
  const revision = project.timeline.revision ?? 0;
  return new Map(
    (evidence?.entries?.() ?? []).flatMap(({ source, data }) =>
      source === 'measure_color' && isCutColorReading(data) && data.projectRevision === revision
        ? data.shots.map((shot) => [shot.clipId, shot.reading] as const)
        : [],
    ),
  );
}

/** Warmth and tint are read out in hundredths, where the subtle step of "warmer" is 5. */
const CAST_POINTS = 100;
/** A step between neighbours worth printing: a third of a stop, or the subtle step of "warmer". */
const STEP_STOPS = 1 / 3;
const STEP_CAST = 0.05;
/** The steps printed, biggest first; the table holds the rest. */
const MAX_STEPS = 8;

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The middle of the cut, axis by axis: no one shot need measure all of it. */
function middleOf(measurements: readonly ColorMeasurement[]): ColorMeasurement {
  const of = (read: (measurement: ColorMeasurement) => number): number =>
    medianOf(measurements.map(read));
  return {
    luma: {
      mean: of((m) => m.luma.mean),
      p10: of((m) => m.luma.p10),
      p90: of((m) => m.luma.p90),
    },
    chroma: {
      uMean: of((m) => m.chroma.uMean),
      vMean: of((m) => m.chroma.vMean),
      satMean: of((m) => m.chroma.satMean),
    },
    warmth: of((m) => m.warmth),
    contrastIdx: of((m) => m.contrastIdx),
  };
}

const signed = (value: number, digits: number): string => {
  const text = value.toFixed(digits);
  const zero = Number(text) === 0;
  return zero ? '0' : value > 0 ? `+${text}` : text;
};
const stops = (miss: ColorMiss): string => signed(miss.stops, 1);
const points = (cast: number): string => signed(cast * CAST_POINTS, 0);

/** How big a step looks, in units of the least one printed. */
const stepSize = (miss: ColorMiss): number =>
  Math.max(
    Math.abs(miss.stops) / STEP_STOPS,
    Math.abs(miss.warmth) / STEP_CAST,
    Math.abs(miss.greenMagenta) / STEP_CAST,
  );

/** `1.2 stops darker, 9 cooler`: the axes a neighbour is off on. */
function stepWords(miss: ColorMiss): string {
  const cast = (value: number, more: string, less: string): string[] =>
    Math.abs(value) < STEP_CAST
      ? []
      : [`${String(Math.round(Math.abs(value) * CAST_POINTS))} ${value > 0 ? more : less}`];
  return [
    ...(Math.abs(miss.stops) < STEP_STOPS
      ? []
      : [`${Math.abs(miss.stops).toFixed(1)} stops ${miss.stops > 0 ? 'brighter' : 'darker'}`]),
    ...cast(miss.warmth, 'warmer', 'cooler'),
    ...cast(miss.greenMagenta, 'more magenta', 'greener'),
  ].join(', ');
}

/**
 * The reading as the model gets it: one line a shot, then the biggest steps between neighbours.
 *
 * @param cut - A reading with at least one shot.
 */
export function cutColorTable(cut: CutColorReading): string {
  const measurementOf = new Map(cut.shots.map((shot) => [shot.clipId, shot.reading.measurement]));
  const middle = middleOf([...measurementOf.values()]);
  const rows = cut.shots.map(({ clipId, start, end, reading }) => {
    const miss = colorMiss(reading.measurement, middle);
    return `${clipId} ${start.toFixed(1)}–${end.toFixed(1)}s: ${stops(miss)}, ${points(miss.warmth)}, ${points(miss.greenMagenta)}`;
  });
  const steps = cut.neighbours
    .flatMap(({ from, to }) => {
      const before = measurementOf.get(from);
      const after = measurementOf.get(to);
      if (before === undefined || after === undefined) return [];
      return [{ from, to, miss: colorMiss(after, before) }];
    })
    .filter(({ miss }) => stepSize(miss) >= 1)
    .sort((a, b) => stepSize(b.miss) - stepSize(a.miss));
  const count = cut.shots.length;
  return [
    `${String(count)} shot${count === 1 ? '' : 's'} as graded, each against the middle of the cut: ` +
      'brightness in stops (+ brighter), warmth (+ warmer), tint (+ magenta, − green). ' +
      'A subtle "warmer" is 5.',
    ...rows,
    steps.length === 0
      ? 'No neighbours sit a third of a stop, or 5 in warmth or tint, apart.'
      : `Biggest steps between neighbours${steps.length > MAX_STEPS ? ` (${String(MAX_STEPS)} of ${String(steps.length)})` : ''}: ` +
        `${steps
          .slice(0, MAX_STEPS)
          .map(({ from, to, miss }) => `${from} → ${to} ${stepWords(miss)}`)
          .join('; ')}.`,
    ...(cut.unread.length === 0
      ? []
      : [`Could not be rendered, so not measured: ${cut.unread.join(', ')}.`]),
  ].join('\n');
}
