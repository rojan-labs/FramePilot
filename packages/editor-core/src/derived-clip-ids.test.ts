/**
 * A derived clip id names one clip (#143). Ids embed the lane and start a clip was created at
 * and survive a move, so a new clip in the vacated spot must not reuse one.
 */
import { describe, expect, it } from 'vitest';
import type { Timeline } from '@framepilot/timeline-schema';
import { applyOperation, type Operation } from './operations.js';

const empty: Timeline = {
  tracks: [
    { id: 'o1', type: 'overlay', clips: [] },
    { id: 'o2', type: 'overlay', clips: [] },
  ],
};
const text: Operation = { type: 'add_text_overlay', trackId: 'o1', start: 0, end: 2, text: 'A' };

const ids = (timeline: Timeline): string[] =>
  timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id));

/** `timeline` with the clip `id` dragged to `trackId` at `start`, keeping its id. */
const moved = (timeline: Timeline, id: string, trackId: string, start: number): Timeline => {
  const clip = timeline.tracks.flatMap((track) => track.clips).find((c) => c.id === id)!;
  const placed = { ...clip, trackId, start, end: start + (clip.end - clip.start) };
  return {
    tracks: timeline.tracks.map((track) => ({
      ...track,
      clips: [...track.clips.filter((c) => c.id !== id), ...(track.id === trackId ? [placed] : [])],
    })),
  };
};

describe('derived clip ids', () => {
  it('gives a new text its own id after the last one moved to another lane', () => {
    let timeline = moved(applyOperation(empty, text), 'text__o1_0', 'o2', 0);
    timeline = applyOperation(timeline, text);
    expect(ids(timeline)).toEqual(['text__o1_0_2', 'text__o1_0']);
    timeline = applyOperation(moved(timeline, 'text__o1_0_2', 'o2', 5), text);
    expect(new Set(ids(timeline)).size).toBe(3);
  });

  it('gives a new text its own id after the last one moved along its lane', () => {
    const timeline = moved(applyOperation(empty, text), 'text__o1_0', 'o1', 5);
    expect(ids(applyOperation(timeline, text))).toEqual(['text__o1_0_2', 'text__o1_0']);
  });

  it('still refuses the same text twice in one spot, also when its start was snapped', () => {
    const timeline = applyOperation(empty, text);
    expect(() => applyOperation(timeline, text)).toThrow(/already exists/);
    expect(() => applyOperation(moved(timeline, 'text__o1_0', 'o1', 0.02), text)).toThrow(
      /already exists/,
    );
  });
});
