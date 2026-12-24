import { describe, expect, it } from 'vitest';
import type { AnyOperation } from '@framepilot/editor-core';
import type { Clip, Effect, Timeline } from '@framepilot/timeline-schema';
import { repaintedWindows } from './picture-windows.js';

const effect = (type: string): Effect => ({ id: type, type, params: {}, keyframes: [] });
const clip = (id: string, start: number, end: number, effects: Effect[] = []): Clip => ({
  id,
  assetId: 'a',
  trackId: 'v1',
  start,
  end,
  sourceStart: 0,
  sourceEnd: end - start,
  effects,
  keyframes: [],
});
const timeline = (...clips: Clip[]): Timeline => ({
  tracks: [{ id: 'v1', type: 'video', clips }],
});
const grade = (clipId: string): AnyOperation => ({
  type: 'apply_color_grade',
  clipId,
  effect: effect('color_grade'),
});

describe('repaintedWindows', () => {
  it('is the graded clip alone at a hard cut', () => {
    const cut = timeline(clip('a', 0, 2), clip('b', 2, 4), clip('c', 4, 6));
    expect(repaintedWindows(cut, [grade('b')])).toEqual([{ start: 2, end: 4 }]);
  });

  it('takes in the neighbour a transition draws the clip under, from either side', () => {
    const entering = timeline(clip('a', 0, 2), clip('b', 2, 4, [effect('transition')]));
    expect(repaintedWindows(entering, [grade('a')])).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    const leaving = timeline(clip('a', 0, 2, [effect('transition_out')]), clip('b', 2, 4));
    expect(repaintedWindows(leaving, [grade('b')])).toHaveLength(2);
  });

  it('is nothing for sound, and unknown for an edit that can move the picture', () => {
    const cut = timeline(clip('a', 0, 2), clip('b', 2, 4));
    expect(repaintedWindows(cut, [{ type: 'adjust_audio', clipId: 'a', gainDb: -3 }])).toEqual([]);
    expect(
      repaintedWindows(cut, [
        grade('a'),
        { type: 'ripple_delete', trackId: 'v1', start: 0, end: 1 } as AnyOperation,
      ]),
    ).toBeUndefined();
    expect(repaintedWindows(cut, [grade('gone')])).toBeUndefined();
  });
});
