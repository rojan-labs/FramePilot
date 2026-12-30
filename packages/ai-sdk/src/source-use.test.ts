/**
 * PE22: the bin says which seconds of a source are in the film and which are left.
 *
 * A travel run told its client that every hiker shot was already used when it had shown 3 s of
 * clips that run 15 s, because the bin said only "placed".
 */
import { renderFull } from './kernel/project-state-log.js';
import { describe, expect, it } from 'vitest';
import type { Clip, Project, Track } from '@framepilot/timeline-schema';
import { makeProject } from './__fixtures__/project.js';
import { assembleContext, summarizeMediaBin } from './context-builder.js';
import type { LedgerSnapshot } from './ledger.js';
import { sourceUse } from './source-use.js';

const SOURCE_SECONDS = 15;

/** A clip of `assetId` showing source `from`–`to`, placed at `start` on the timeline. */
function clip(start: number, from: number, to: number, extra: Partial<Clip> = {}): Clip {
  return {
    id: `c_${String(start)}`,
    assetId: 'hike',
    trackId: 'v',
    start,
    end: start + (to - from),
    sourceStart: from,
    sourceEnd: to,
    effects: [],
    keyframes: [],
    ...extra,
  };
}

function track(clips: readonly Clip[], extra: Partial<Track> = {}): Track {
  return { id: 'v', type: 'video', clips: [...clips], ...extra };
}

function film(tracks: readonly Track[], duration = SOURCE_SECONDS): Project {
  const base = makeProject();
  return {
    ...base,
    assets: [{ id: 'hike', path: 'media/hike.mp4', kind: 'video', durationSeconds: duration }],
    timeline: { ...base.timeline, tracks: [...tracks] },
  };
}

const words = (project: Project, ledger?: LedgerSnapshot): string | undefined =>
  sourceUse(project, ledger).get('hike');

function shot(t0: number, t1: number, subject: string, splitOf = false): unknown {
  return {
    assetId: 'hike',
    contentHash: 'h',
    shotIndex: t0,
    t0,
    t1,
    keyframeT: t0,
    splitOf,
    described: { tier2Version: 1, model: 'm', summary: subject, subject, p: 0.9 },
  };
}

const ledgerOf = (...shots: unknown[]): LedgerSnapshot =>
  ({ shots, digests: [], coverage: {} }) as unknown as LedgerSnapshot;

describe('what is left of a used source', () => {
  it('names the seconds in the film and the seconds that are not', () => {
    expect(words(film([track([clip(0, 3, 6.4)])]))).toBe(
      'in the film 3–6.4 · 11.6s not used: 0–3, 6.4–15',
    );
  });

  it('reads a retimed or reversed clip by the footage it consumes', () => {
    const fast = film([track([clip(0, 3, 7, { speed: 2, end: 2 })])]);
    const backwards = film([track([clip(0, 3, 7, { speed: -1 })])]);
    expect(words(fast)).toContain('in the film 3–7 ·');
    expect(words(backwards)).toContain('in the film 3–7 ·');
  });

  it('counts a freeze as one frame, not the range it was cut from', () => {
    expect(words(film([track([clip(0, 3, 7, { speed: 0 })])]))).toContain('15s not used');
  });

  it('says when the same seconds are shown twice', () => {
    expect(words(film([track([clip(0, 3, 6), clip(10, 4, 8)])]))).toContain(
      'shown more than once 4–6',
    );
  });

  it('says how many clips one stretch was cut into', () => {
    expect(words(film([track([clip(0, 3, 6), clip(10, 6, 8)])]))).toContain(
      'in the film 3–8 over 2 clips',
    );
  });

  it('does not call a stacked copy of the same moment a repeat', () => {
    const stacked = film([
      track([clip(0, 3, 6, { id: 'front' })], { id: 'front' }),
      track([clip(0, 3, 6)]),
    ]);
    expect(words(stacked)).not.toContain('more than once');
  });

  it('tells sound used without its picture apart from the picture', () => {
    const sound = track([clip(0, 3, 6)], { id: 'a', type: 'audio' });
    expect(words(film([sound]))).toBe('picture not used, sound alone 3–6');
    expect(words(film([track([clip(0, 8, 10)]), sound]))).toBe(
      'in the film 8–10 · 13s not used: 0–8, 10–15 · sound alone 3–6',
    );
  });

  it('does not count a hidden track as in the film', () => {
    const hidden = film([track([clip(0, 3, 6)], { hidden: true })]);
    expect(words(hidden)).toBeUndefined();
    expect(summarizeMediaBin(hidden)).not.toContain('in the film');
  });

  it('gives a much-cut recording a total and its longest unused stretches', () => {
    const cuts = Array.from({ length: 50 }, (_, i) => clip(i * 5, i * 10, i * 10 + 5));
    const text = words(film([track(cuts)], 3600));
    expect(text).toContain('in the film 250s in 50 stretches');
    expect(text).toContain('3350s not used, longest');
    expect(text).toContain('495–3600');
    expect(text!.length).toBeLessThan(140);
  });

  it('never offers a second that is already used, however the edge rounds', () => {
    expect(words(film([track([clip(0, 3.04, 6.46)])]))).toContain('not used: 0–3, 6.5–15');
  });

  it('says nothing of a still, which has no seconds to be left over', () => {
    const project = film([track([clip(0, 0, 3)])]);
    const still = { ...project, assets: [{ ...project.assets[0]!, kind: 'image' as const }] };
    expect(words(still)).toBeUndefined();
  });
});

describe('the shots of a source that holds several', () => {
  it('names the ones not used yet', () => {
    const ledger = ledgerOf(
      shot(0, 5, 'hiker on ridge'),
      shot(5, 9, 'waterfall'),
      shot(9, 15, 'tent at dusk'),
    );
    expect(words(film([track([clip(0, 1, 3)])]), ledger)).toContain(
      '2 of 3 shots not used: 5–9 waterfall; 9–15 tent at dusk',
    );
  });

  it('keeps a long take split for measuring as one shot', () => {
    const ledger = ledgerOf(shot(0, 8, 'hiker'), shot(8, 15, 'hiker', true));
    expect(words(film([track([clip(0, 1, 3)])]), ledger)).not.toContain('shots not used');
  });
});

describe('where the run reads it', () => {
  it('rides on the bin row, outside the part of the prompt that is fixed for the run', () => {
    const { split } = assembleContext({
      project: film([track([clip(0, 3, 6.4)])]),
      userPrompt: 'more of the hiker',
    });
    expect(renderFull(split.project!)).toContain('- hike [video] 15s · in the film 3–6.4');
    expect(split.stable).not.toContain('in the film');
  });

  it('gives way on a very large bin before any asset id does', () => {
    const base = film([]);
    const ids = Array.from({ length: 120 }, (_, i) => `a${String(i)}`);
    const text = summarizeMediaBin({
      ...base,
      assets: ids.map((id) => ({ ...base.assets[0]!, id })),
      timeline: {
        ...base.timeline,
        tracks: [track(ids.map((id, i) => clip(i * 4, 3, 6, { id: `c${id}`, assetId: id })))],
      },
    });
    expect(text).toContain('- a119 [video] 15s');
    expect(text).toMatch(/left of \d+ more placed source\(s\) did not fit here; get_clips/);
  });
});
