/**
 * What the detector saw, frame by frame, kept for the next question about the same footage.
 *
 * WHY: detection does not depend on the words. In five real agent runs `find_mask_targets` was
 * asked about frames it had already measured ten times (the same clip described another way, a
 * second placement of the same shot), at 11 to 42 seconds each. The pack answers one frame at a
 * time on one thread, so frames can be remembered singly and split between processes without
 * changing a detection.
 */
import { stat } from 'node:fs/promises';
import type { TargetDetection } from '@framepilot/ai-sdk';

/** `[first, lastExclusive)` in the pack's frame numbering. */
export type FrameSpan = readonly [number, number];

/**
 * How long a measurement is trusted. A run asks again within minutes; a pack updated in between
 * must be asked before long, and only a new measurement can say which release answered.
 */
const TRUSTED_MS = 10 * 60 * 1_000;
/** Sources remembered at once, least recently measured dropped first. */
const MAX_SOURCES = 8;
/** Detection processes run at once: each is one thread and about half a gigabyte. */
export const DETECT_PROCESSES = 3;
/** A process costs about a second to start, so a span is not split below this many frames. */
const MIN_FRAMES_PER_PROCESS = 12;

interface SourceFrames {
  readonly measuredAt: number;
  readonly engine: string;
  readonly frames: Map<number, readonly TargetDetection[]>;
}

/** Identifies the bytes measured: a file replaced or re-exported in place is another source. */
export async function detectionSourceKey(file: string, fps: number): Promise<string | undefined> {
  try {
    // `stat`, not `lstat`: linked media is a symlink whose own times never change (ADR 0201).
    const info = await stat(file);
    return `${file}|${String(info.size)}|${String(info.mtimeMs)}|${String(fps)}`;
  } catch {
    return undefined;
  }
}

/** Detections by the frame they are on, each frame's in the order the pack listed them. */
export function byFrameNumber(
  detections: readonly TargetDetection[],
): Map<number, TargetDetection[]> {
  const frames = new Map<number, TargetDetection[]>();
  for (const detection of detections) {
    const hits = frames.get(detection.frame);
    if (hits === undefined) frames.set(detection.frame, [detection]);
    else hits.push(detection);
  }
  return frames;
}

export class DetectionFrames {
  private readonly sources = new Map<string, SourceFrames>();

  public constructor(private readonly now: () => number = Date.now) {}

  /** What is known about a source, or `undefined` when nothing recent is. */
  public known(
    source: string,
  ): { engine: string; frames: ReadonlyMap<number, readonly TargetDetection[]> } | undefined {
    const entry = this.sources.get(source);
    if (entry === undefined) return undefined;
    if (this.now() - entry.measuredAt <= TRUSTED_MS) return entry;
    this.sources.delete(source);
    return undefined;
  }

  /** Remember every frame of `span`, including those with nothing on them. */
  public remember(
    source: string,
    engine: string,
    [first, last]: FrameSpan,
    detections: readonly TargetDetection[],
  ): void {
    const known = this.known(source);
    const entry =
      known?.engine === engine
        ? this.sources.get(source)!
        : { measuredAt: this.now(), engine, frames: new Map<number, readonly TargetDetection[]>() };
    const byFrame = byFrameNumber(detections);
    for (let frame = first; frame < last; frame += 1) {
      entry.frames.set(frame, byFrame.get(frame) ?? []);
    }
    this.sources.delete(source);
    this.sources.set(source, entry);
    if (this.sources.size > MAX_SOURCES) this.sources.delete(this.sources.keys().next().value!);
  }
}

/** The runs of frames in `spans` that `known` does not hold. */
export function missingSpans(
  spans: readonly FrameSpan[],
  known: ReadonlyMap<number, unknown> | undefined,
): FrameSpan[] {
  if (known === undefined) return [...spans];
  const missing: [number, number][] = [];
  for (const [first, last] of spans) {
    let open: [number, number] | undefined;
    for (let frame = first; frame < last; frame += 1) {
      if (known.has(frame)) {
        open = undefined;
      } else if (open === undefined) {
        open = [frame, frame + 1];
        missing.push(open);
      } else {
        open[1] = frame + 1;
      }
    }
  }
  return missing;
}

/** `spans` cut so up to {@link DETECT_PROCESSES} processes share the frames evenly. */
export function splitForProcesses(spans: readonly FrameSpan[]): FrameSpan[] {
  const total = spans.reduce((sum, [first, last]) => sum + last - first, 0);
  const target = Math.max(MIN_FRAMES_PER_PROCESS, Math.ceil(total / DETECT_PROCESSES));
  return spans.flatMap(([first, last]) => {
    const parts = Math.max(1, Math.round((last - first) / target));
    const edge = (index: number): number => first + Math.round(((last - first) * index) / parts);
    return Array.from({ length: parts }, (_, index): FrameSpan => [edge(index), edge(index + 1)]);
  });
}

/**
 * Run `work` over `items`, at most `limit` at once, results in order. The first failure stops
 * the rest through the signal, and is thrown only once they have all ended, so no process and no
 * pack lease outlives the call.
 */
export async function inParallel<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal | undefined,
  work: (item: T, signal: AbortSignal) => Promise<R>,
): Promise<R[]> {
  const stop = new AbortController();
  const linked = signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]);
  const results = new Array<R>(items.length);
  let failure: { readonly error: unknown } | undefined;
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length && failure === undefined) {
      const index = next;
      next += 1;
      try {
        results[index] = await work(items[index]!, linked);
      } catch (error) {
        failure ??= { error };
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (failure !== undefined) throw failure.error;
  return results;
}
