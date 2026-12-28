import { describe, expect, it } from 'vitest';
import {
  DetectionFrames,
  inParallel,
  missingSpans,
  splitForProcesses,
  type FrameSpan,
} from './detection-frames.js';

const hit = (frame: number) => ({
  frame,
  label: 'person' as const,
  box: { x: 0.1, y: 0.1, width: 0.2, height: 0.5 },
  confidence: 0.9,
});
const framesOf = (spans: readonly FrameSpan[]): number[] =>
  spans.flatMap(([first, last]) => Array.from({ length: last - first }, (_, i) => first + i));

describe('splitForProcesses', () => {
  it('shares a span between processes without losing, repeating or reordering a frame', () => {
    for (const spans of [
      [[398, 455]],
      [
        [0, 48],
        [500, 548],
        [2352, 2400],
      ],
      [[7, 8]],
      [
        [0, 5],
        [100, 160],
      ],
    ] as FrameSpan[][]) {
      expect(framesOf(splitForProcesses(spans))).toEqual(framesOf(spans));
    }
    expect(splitForProcesses([[398, 455]])).toHaveLength(3);
    // Three windows are already three processes; a few frames are not worth a second one.
    expect(splitForProcesses([[0, 48], [500, 548], [2352, 2400]])).toHaveLength(3); // prettier-ignore
    expect(splitForProcesses([[0, 10]])).toHaveLength(1);
  });
});

describe('DetectionFrames', () => {
  it('knows the frames it measured, empty ones included, until they are too old', () => {
    let now = 0;
    const store = new DetectionFrames(() => now);
    store.remember('file', 'pack@1', [10, 13], [hit(11)]);
    expect(missingSpans([[8, 16]], store.known('file')?.frames)).toEqual([
      [8, 10],
      [13, 16],
    ]);
    expect(store.known('file')?.frames.get(12)).toEqual([]);
    expect(store.known('other')).toBeUndefined();
    now = 11 * 60 * 1_000;
    expect(store.known('file')).toBeUndefined();
  });

  it('never mixes two releases of the pack', () => {
    const store = new DetectionFrames();
    store.remember('file', 'pack@1', [0, 5], [hit(1)]);
    store.remember('file', 'pack@2', [5, 6], []);
    expect(store.known('file')?.engine).toBe('pack@2');
    expect([...store.known('file')!.frames.keys()]).toEqual([5]);
  });
});

describe('inParallel', () => {
  it('keeps order and the limit', async () => {
    let running = 0;
    let most = 0;
    const results = await inParallel([1, 2, 3, 4, 5], 2, undefined, async (item) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((done) => setTimeout(done, 6 - item));
      running -= 1;
      return item * 10;
    });
    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(most).toBe(2);
  });

  it('stops the others on a failure, and throws only once they have ended', async () => {
    let ended = false;
    const work = async (item: number, signal: AbortSignal): Promise<void> => {
      if (item === 1) throw new Error('first');
      await new Promise<void>((done) => signal.addEventListener('abort', () => done()));
      ended = true;
      throw new Error('second');
    };
    await expect(inParallel([0, 1], 2, undefined, work)).rejects.toThrow('first');
    expect(ended).toBe(true);
  });
});
