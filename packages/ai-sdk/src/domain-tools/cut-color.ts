/**
 * The colour of the whole cut in one reading (ADR 0214, ADR 0220).
 *
 * Every shot the viewer sees, in order: its brightness against the middle of the cut, how far its
 * greys lean, and where two neighbours sit apart. A measurement and nothing more: no shot passes or fails here, and
 * which difference is a fault is the editor's to say.
 */
import {
  colorMiss,
  lightFromLedgerLuma,
  pairedGreys,
  type ColorLean,
  type ColorMeasurement,
  type ColorMiss,
} from '@framepilot/editor-core';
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

/** Casts are read out in hundredths, where the subtle step of "warmer" is 5. */
const CAST_POINTS = 100;
/** A step between neighbours worth printing: a third of a stop, or the subtle step of "warmer". */
const STEP_STOPS = 1 / 3;
const STEP_CAST = 0.05;
/** Two greys side by side show a smaller step: nothing but the light can explain it. */
const STEP_GREYS = 0.03;
/** The steps printed, biggest first; the table holds the rest. */
const MAX_STEPS = 8;

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** `value` past `least`, in points: `4 warmer`. Nothing below it. */
function castWords(value: number, least: number, more: string, less: string): string[] {
  const points = Math.round(Math.abs(value) * CAST_POINTS);
  return Math.abs(value) < least || points === 0
    ? []
    : [`${String(points)} ${value > 0 ? more : less}`];
}

/** `4 cool, 2 magenta`: a lean from grey, or `even` where there is none to speak of. */
export function leanWords({ warmth, greenMagenta }: ColorLean): string {
  const words = [
    ...castWords(warmth, 0, 'warm', 'cool'),
    ...castWords(greenMagenta, 0, 'magenta', 'green'),
  ];
  return words.length === 0 ? 'even' : words.join(', ');
}

/** What a shot's greys do, zone by zone; the whole frame's average when it shows none. */
function castOf(measurement: ColorMeasurement): string {
  const { neutrals = [], warmth, chroma } = measurement;
  if (neutrals.length === 0) {
    const greenMagenta = (chroma.uMean + chroma.vMean - 2 * NEUTRAL_CHROMA) / NEUTRAL_CHROMA;
    return `no greys (frame ${leanWords({ warmth, greenMagenta })})`;
  }
  return neutrals.map((reading) => `${reading.zone} ${leanWords(reading)}`).join('; ');
}

/** Neutral 8-bit chroma, and half its range: what `uMean` and `vMean` are read against. */
const NEUTRAL_CHROMA = 128;

interface Step {
  readonly from: string;
  readonly to: string;
  readonly miss: ColorMiss;
  readonly onGreys: boolean;
}

const leastCast = ({ onGreys }: Step): number => (onGreys ? STEP_GREYS : STEP_CAST);

/** How big a step looks, in units of the least one printed. */
const stepSize = (step: Step): number =>
  Math.max(
    Math.abs(step.miss.stops) / STEP_STOPS,
    Math.abs(step.miss.warmth) / leastCast(step),
    Math.abs(step.miss.greenMagenta) / leastCast(step),
  );

/** `1.2 stops darker, greys 9 cooler`: the axes a neighbour is off on. */
function stepWords(step: Step): string {
  const { miss, onGreys } = step;
  const cast = [
    ...castWords(miss.warmth, leastCast(step), 'warmer', 'cooler'),
    ...castWords(miss.greenMagenta, leastCast(step), 'more magenta', 'greener'),
  ];
  return [
    ...(Math.abs(miss.stops) < STEP_STOPS
      ? []
      : [`${Math.abs(miss.stops).toFixed(1)} stops ${miss.stops > 0 ? 'brighter' : 'darker'}`]),
    ...(cast.length === 0 ? [] : [`${onGreys ? 'greys' : 'frame'} ${cast.join(', ')}`]),
  ].join(', ');
}

/**
 * The reading as the model gets it: one line a shot, then the biggest steps between neighbours.
 *
 * @param cut - A reading with at least one shot.
 */
export function cutColorTable(cut: CutColorReading): string {
  const measurementOf = new Map(cut.shots.map((shot) => [shot.clipId, shot.reading.measurement]));
  const middle = medianOf(
    [...measurementOf.values()].map(({ luma }) => lightFromLedgerLuma(luma.mean)),
  );
  const rows = cut.shots.map(({ clipId, start, end, reading: { measurement } }) => {
    const stops = stopsFrom(middle, lightFromLedgerLuma(measurement.luma.mean));
    return `${clipId} ${start.toFixed(1)}–${end.toFixed(1)}s: ${stops}; ${castOf(measurement)}`;
  });
  const steps = cut.neighbours
    .flatMap(({ from, to }): Step[] => {
      const before = measurementOf.get(from);
      const after = measurementOf.get(to);
      if (before === undefined || after === undefined) return [];
      const onGreys = pairedGreys(after, before) !== undefined;
      return [{ from, to, miss: colorMiss(after, before), onGreys }];
    })
    .filter((step) => stepSize(step) >= 1)
    .sort((a, b) => stepSize(b) - stepSize(a));
  const count = cut.shots.length;
  return [
    `${String(count)} shot${count === 1 ? '' : 's'} as graded: brightness in stops against the ` +
      'middle of the cut, then how far what should be grey (cloud, gravel, white cloth) leans in ' +
      'the shadows, mids and highlights. 3 shows beside an even grey; a subtle "warmer" is 5. A ' +
      'shot with no greys gives the average of its whole frame, subject included.',
    ...rows,
    steps.length === 0
      ? 'No neighbours sit a third of a stop, 3 in their greys, or 5 in the whole frame, apart.'
      : `Biggest steps between neighbours${steps.length > MAX_STEPS ? ` (${String(MAX_STEPS)} of ${String(steps.length)})` : ''}: ` +
        `${steps
          .slice(0, MAX_STEPS)
          .map((step) => `${step.from} → ${step.to} ${stepWords(step)}`)
          .join('; ')}.`,
    ...(cut.unread.length === 0
      ? []
      : [`Could not be rendered, so not measured: ${cut.unread.join(', ')}.`]),
  ].join('\n');
}

/** `+0.4`: how far `light` is from `middle`, in stops. */
function stopsFrom(middle: number, light: number): string {
  const stops = Math.log2(Math.max(light, LEAST_LIGHT) / Math.max(middle, LEAST_LIGHT));
  const text = stops.toFixed(1);
  if (Number(text) === 0) return '0';
  return stops > 0 ? `+${text}` : text;
}

/** One 8-bit code of light: a black shot still has a ratio. */
const LEAST_LIGHT = 1 / 255;
