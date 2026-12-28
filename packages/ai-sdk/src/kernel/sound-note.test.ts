/** What the result of an edit to the sound says is now set (`sound-note.ts`). */
import { describe, expect, it } from 'vitest';
import type { AnyOperation } from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { soundNote } from './sound-note.js';

type Params = Record<string, unknown>;

/** Tracks by id, each a map of clip id to its `audio_gain` params (`null`: never adjusted). */
function project(tracks: Record<string, Record<string, Params | null>>): Project {
  return {
    fps: 30,
    timeline: {
      revision: 1,
      tracks: Object.entries(tracks).map(([id, clips]) => ({
        id,
        type: 'video',
        clips: Object.entries(clips).map(([clipId, params], index) => ({
          id: clipId,
          assetId: 'a1',
          trackId: id,
          start: index * 5,
          end: index * 5 + 5,
          sourceStart: 0,
          sourceEnd: 5,
          keyframes: [],
          effects:
            params === null
              ? []
              : [{ id: `${clipId}__gain`, type: 'audio_gain', params, keyframes: [] }],
        })),
      })),
    },
  } as unknown as Project;
}

const adjust = (...clipIds: string[]): AnyOperation[] =>
  clipIds.map((clipId) => ({ type: 'adjust_audio', clipId, gainDb: 0 }) as AnyOperation);

const COMP = { thresholdDb: -18, ratio: 3, attackMs: 10, releaseMs: 150 };

describe('soundNote', () => {
  it('states the whole sound of a clip, so nothing about it has to be read back', () => {
    const before = project({ music: { m1: null } });
    const after = project({
      music: { m1: { gainDb: 0, fadeInSeconds: 0.2, fadeOutSeconds: 1.5, fadeCurve: 'linear' } },
    });
    expect(soundNote(adjust('m1'), before, after)).toBe(
      ' · sound now: m1 on music: gain 0 dB, fade in 0.2s, fade out 1.5s',
    );
  });

  it('says it once for a batch that ends with identical values', () => {
    const same = { gainDb: 4, dynamics: COMP };
    const before = project({ v1: { a: null, b: null, c: null, d: null, e: null } });
    const after = project({ v1: { a: same, b: same, c: same, d: same, e: same } });
    expect(soundNote(adjust('a', 'b', 'c', 'd', 'e'), before, after)).toBe(
      ' · sound now: all 5 clips on v1: gain +4 dB, no fades, compressor 3:1 at -18 dB',
    );
  });

  it('counts a long list of clips and names only the first few', () => {
    const ids = Array.from({ length: 9 }, (_, i) => `c${String(i)}`);
    const all = Object.fromEntries([...ids, 'other'].map((id) => [id, null]));
    const set = Object.fromEntries([...ids.map((id) => [id, { gainDb: -3 }]), ['other', null]]);
    expect(soundNote(adjust(...ids), project({ v1: all }), project({ v1: set }))).toBe(
      ' · sound now: 9 of 10 clips on v1 (c0, c1, c2, c3, c4, c5 …and 3 more): ' +
        'gain -3 dB, no fades',
    );
  });

  it('gives the value each changed setting replaced, and names one that was removed', () => {
    const before = project({
      music: { m1: { gainDb: -12, fadeOutSeconds: 1.5, normalize: true }, m2: null },
    });
    const after = project({ music: { m1: { gainDb: -18 }, m2: { gainDb: -6 } } });
    expect(soundNote(adjust('m1', 'm2'), before, after)).toBe(
      ' · sound now: m1 on music: gain -18 dB (was -12 dB), no fade out (was 1.5s), ' +
        'no longer peak-normalized; m2 on music: gain -6 dB, no fades',
    );
  });

  it('says when the track the clip sits on is muted, because the setting is not heard', () => {
    const after = project({ broll: { b1: { gainDb: -120 }, b2: null } });
    (after.timeline.tracks[0] as { muted?: boolean }).muted = true;
    expect(soundNote(adjust('b1'), project({ broll: { b1: null, b2: null } }), after)).toBe(
      ' · sound now: b1 on broll (track muted): gain -120 dB, no fades',
    );
  });

  it('states what a clip already holds when the edit changed nothing', () => {
    const held = project({ music: { m1: { gainDb: -18, fadeOutSeconds: 2 } } });
    expect(soundNote(adjust('m1'), held, held)).toBe(
      ' · sound now: m1 on music: gain -18 dB, fade out 2s',
    );
  });

  it('states a track’s flags after one of them is set, and what they were', () => {
    const flags = { type: 'set_track_flags', trackId: 'v1' } as unknown as AnyOperation;
    const plain = project({ v1: { a: null } });
    const muted = project({ v1: { a: null } });
    Object.assign(muted.timeline.tracks[0]!, { muted: true, role: 'dialogue' });
    expect(soundNote([flags], plain, muted)).toBe(
      ' · track now: v1 role:dialogue,muted (was no flags)',
    );
    expect(soundNote([flags], muted, plain)).toBe(
      ' · track now: v1 no flags (was role:dialogue,muted)',
    );
  });

  it('is silent for an edit that does not touch the sound', () => {
    const same = project({ v1: { a: { gainDb: -6 } } });
    const trim = [{ type: 'trim_clip', clipId: 'a', start: 0, end: 3 } as AnyOperation];
    expect(soundNote(trim, same, same)).toBe('');
  });
});
