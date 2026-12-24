/**
 * Tests for source↔timeline projection (plan FI5.1a) — the glue that lets an
 * asset-native footage map act on the timeline only when the footage is placed.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Timeline } from '@framepilot/timeline-schema';
import { sourceLookup, sourceToTimeline, timelineToSource } from './footageProjection.js';

/** One clip: source [10,40) of asset `a` placed at timeline [100,130) (1x, so linear). */
const timeline: Timeline = {
  tracks: [
    {
      id: 'v',
      type: 'video',
      clips: [
        {
          id: 'c1',
          assetId: 'a',
          trackId: 'v',
          start: 100,
          end: 130,
          sourceStart: 10,
          sourceEnd: 40,
          effects: [],
          keyframes: [],
        },
      ],
    },
  ],
};

/** Same source window placed at 2× speed: 30s of source in 15s of timeline. */
const spedUp: Timeline = {
  tracks: [
    {
      id: 'v',
      type: 'video',
      clips: [
        {
          id: 'c1',
          assetId: 'a',
          trackId: 'v',
          start: 0,
          end: 15,
          sourceStart: 10,
          sourceEnd: 40,
          effects: [],
          keyframes: [],
        },
      ],
    },
  ],
};

describe('sourceToTimeline', () => {
  it('maps a placed source moment to its timeline position', () => {
    expect(sourceToTimeline({ assetId: 'a', sourceSeconds: 10 }, timeline)).toBe(100);
    expect(sourceToTimeline({ assetId: 'a', sourceSeconds: 25 }, timeline)).toBe(115);
  });

  it('returns undefined when the asset is not on the timeline', () => {
    expect(sourceToTimeline({ assetId: 'other', sourceSeconds: 20 }, timeline)).toBeUndefined();
  });

  it('returns undefined for a source moment outside the placed range (trimmed out)', () => {
    expect(sourceToTimeline({ assetId: 'a', sourceSeconds: 5 }, timeline)).toBeUndefined();
    expect(sourceToTimeline({ assetId: 'a', sourceSeconds: 40 }, timeline)).toBeUndefined();
  });

  it('accounts for playback speed via the clip extents', () => {
    // Source 25 is halfway through [10,40); at 2× that lands at timeline 7.5.
    expect(sourceToTimeline({ assetId: 'a', sourceSeconds: 25 }, spedUp)).toBe(7.5);
  });
});

describe('timelineToSource', () => {
  it('maps the playhead to the source moment under it', () => {
    expect(timelineToSource(100, timeline)).toEqual({ assetId: 'a', sourceSeconds: 10 });
    expect(timelineToSource(115, timeline)).toEqual({ assetId: 'a', sourceSeconds: 25 });
  });

  it('returns undefined when no clip covers the playhead', () => {
    expect(timelineToSource(50, timeline)).toBeUndefined();
    expect(timelineToSource(130, timeline)).toBeUndefined();
  });

  it('inverts speed correctly', () => {
    expect(timelineToSource(7.5, spedUp)).toEqual({ assetId: 'a', sourceSeconds: 25 });
  });
});

describe('sourceLookup', () => {
  const clip = (id: string, trackId: string, start: number, end: number): Clip => ({
    id,
    assetId: id,
    trackId,
    start,
    end,
    sourceStart: 5,
    sourceEnd: 5 + (end - start) * 2,
    effects: [],
    keyframes: [],
  });
  const times = Array.from({ length: 60 }, (_, i) => i / 4);

  it.each([
    ['gaps and clips stored out of order', [clip('b', 'v', 6, 9), clip('a', 'v', 1, 4)]],
    ['clips that overlap', [clip('a', 'v', 0, 10), clip('b', 'v', 3, 5)]],
    ['a clip with no length', [clip('z', 'v', 2, 2), clip('a', 'v', 2, 4)]],
  ])('answers as timelineToSource does with %s', (_name, clips) => {
    const timeline: Timeline = {
      tracks: [
        { id: 'v', type: 'video', clips },
        { id: 'w', type: 'video', clips: [clip('under', 'w', 0, 14)] },
      ],
    };
    const at = sourceLookup(timeline);
    expect(times.map(at)).toEqual(times.map((time) => timelineToSource(time, timeline)));
  });
});
