/**
 * Where the timeline looks when the assistant lands an edit: whether it moves, to what time,
 * and which edge lights when it may not.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Timeline } from '@framepilot/timeline-schema';
import type { ClipPulse, EditPulse } from './edit-pulse.js';
import { agentTouchedSpans, decideFollow, followScrollOffset } from './agent-follow.js';

const span = (start: number, end: number, trackId = 'v') => ({ trackId, start, end });
const VIEW = { start: 100, end: 160 };

describe('decideFollow', () => {
  it('goes to the earliest touched clip when all of them are off screen', () => {
    const spans = [span(10, 12), span(300, 304)];
    expect(decideFollow(spans, VIEW, true)).toEqual({ kind: 'follow', time: 10 });
  });

  it('stays when any touched clip can be seen, whoever holds the view', () => {
    const captionsAcrossTheCut = [span(0, 2), span(120, 122), span(500, 502)];
    expect(decideFollow(captionsAcrossTheCut, VIEW, true)).toEqual({ kind: 'stay' });
    expect(decideFollow(captionsAcrossTheCut, VIEW, false)).toEqual({ kind: 'stay' });
    // Longer than the view, so neither end is in it.
    expect(decideFollow([span(0, 900)], VIEW, true)).toEqual({ kind: 'stay' });
  });

  it('does not count a clip that only touches the edge as seen', () => {
    expect(decideFollow([span(90, 100)], VIEW, true)).toEqual({ kind: 'follow', time: 90 });
    expect(decideFollow([span(160, 170)], VIEW, true)).toEqual({ kind: 'follow', time: 160 });
  });

  it('names the side, or both, when it may not move the view', () => {
    const cue = (left: boolean, right: boolean) => ({ kind: 'cue', left, right });
    expect(decideFollow([span(10, 12)], VIEW, false)).toEqual(cue(true, false));
    expect(decideFollow([span(300, 304)], VIEW, false)).toEqual(cue(false, true));
    expect(decideFollow([span(10, 12), span(300, 304)], VIEW, false)).toEqual(cue(true, true));
  });

  it('stays when nothing was touched or the lanes are not measured yet', () => {
    expect(decideFollow([], VIEW, true)).toEqual({ kind: 'stay' });
    expect(decideFollow([span(10, 12)], { start: 0, end: 0 }, true)).toEqual({ kind: 'stay' });
  });
});

describe('followScrollOffset', () => {
  it('leaves some of what comes before in view, and stops at both ends', () => {
    expect(followScrollOffset(5000, 1000, 20_000)).toBe(4850);
    expect(followScrollOffset(40, 1000, 20_000)).toBe(0);
    expect(followScrollOffset(19_900, 1000, 20_000)).toBe(19_000);
    expect(followScrollOffset(400, 1000, 800)).toBe(0);
  });
});

describe('agentTouchedSpans', () => {
  const clip = (id: string, start: number): Clip => ({
    id,
    assetId: 'a',
    trackId: 'v',
    start,
    end: start + 2,
    sourceStart: 0,
    sourceEnd: 2,
    effects: [],
    keyframes: [],
  });
  const timeline: Timeline = {
    tracks: [{ id: 'v', type: 'video', clips: [clip('a', 0), clip('b', 10), clip('c', 20)] }],
  };
  const touched = (token: number, agent = true): ClipPulse => ({
    kind: 'apply',
    role: 'changed',
    agent,
    delayMs: 0,
    token,
  });
  const gone = (start: number, token: number) => ({
    id: `g${start}`,
    ...span(start, start + 2),
    token,
  });

  it('reads the newest edit only, removed clips included, earliest first', () => {
    const pulse: EditPulse = {
      token: 2,
      clips: new Map([
        ['a', touched(1)],
        ['c', touched(2)],
      ]),
      removed: [gone(4, 1), gone(14, 2)],
    };
    expect(agentTouchedSpans(pulse, timeline).map(({ start }) => start)).toEqual([14, 20]);
  });

  it('is empty for the editor, undo and redo', () => {
    const pulse: EditPulse = { token: 1, clips: new Map([['a', touched(1, false)]]), removed: [] };
    expect(agentTouchedSpans(pulse, timeline)).toEqual([]);
  });
});
