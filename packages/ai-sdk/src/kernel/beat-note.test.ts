/** How far the cuts sit from the beat: measured, and said only where it means something. */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { freeTrack, musicProject, steadyTrack, type Placed } from '../__fixtures__/music.js';
import type { MusicMap } from '../music-map.js';
import { beatNote } from './beat-note.js';
import { EvidenceStore } from './evidence-store.js';

const BED: readonly Placed[] = [[0, 30, 0]];
const blank = musicProject([], BED);

/** Shots meeting at `cuts`, each from its own part of the source. */
const shotsAt = (...cuts: readonly number[]): Placed[] =>
  [0, ...cuts].map((start, i) => [start, cuts[i] ?? 30, i * 40]);

function measured(map: MusicMap = steadyTrack()) {
  const store = new EvidenceStore();
  store.put({ key: 'k', source: 'detect_beats', descriptor: 'beats', data: map });
  return store.entries();
}

const note = (after: Project, evidence = measured(), before = blank): string =>
  beatNote(before, after, evidence);

describe('beatNote', () => {
  it('counts the cuts on a beat and says how far off the others are', () => {
    expect(note(musicProject(shotsAt(6, 9.18, 11.94, 15.03), BED))).toBe(
      ' · picture cuts on a beat: 2 of 4; 9.18s is 0.18s late (beat 9s), 11.94s is 0.06s early (beat 12s)',
    );
  });

  it('says only the count when every cut is on a beat', () => {
    expect(note(musicProject(shotsAt(6, 12), BED))).toBe(' · picture cuts on a beat: 2 of 2');
  });

  it('measures against the bed as it is trimmed and moved', () => {
    // Source 43.3 plays at 1, so the beats fall at 1.5, 2.1, 2.7 …
    const project = musicProject(shotsAt(6.3, 12), [[1, 30, 43.3]]);
    expect(note(project)).toContain('1 of 2; 12s is 0.3s');
  });

  it('names a few and counts the rest', () => {
    const cuts = Array.from({ length: 12 }, (_, i) => 1.4 + i * 1.8);
    expect(note(musicProject(shotsAt(...cuts), BED))).toMatch(/0 of 12; .*, …and 4 more$/);
  });

  it('says nothing when no steady track has been mapped', () => {
    const project = musicProject(shotsAt(6, 9.18), BED);
    expect(note(project, [])).toBe('');
    expect(note(project, measured(freeTrack()))).toBe('');
  });

  it('says nothing where the music is not heard', () => {
    expect(note(musicProject(shotsAt(6, 9.18), [[0, 4, 0]]))).toBe('');
    const muted = musicProject(shotsAt(6, 9.18), BED);
    muted.timeline.tracks[1]!.muted = true;
    expect(note(muted)).toBe('');
  });

  it('leaves the cuts of a talking head alone, and still reads the b-roll', () => {
    const talking = musicProject(shotsAt(6, 9.18, 15), BED, {
      transcript: [
        { word: 'so', start: 1, end: 1.4, assetId: 'asset_1' },
        { word: 'then', start: 41, end: 41.5, assetId: 'asset_1' },
      ],
    });
    // Shots one and two speak; only the cut between shots three and four is the music's.
    expect(note(talking)).toBe(' · picture cuts on a beat: 1 of 1');
  });

  it('does not count a split nobody can see', () => {
    const split = musicProject(
      [
        [0, 5.1, 0],
        [5.1, 30, 5.1],
      ],
      BED,
    );
    expect(note(split)).toBe('');
  });

  it('stays quiet about an edit that moved no cut', () => {
    const project = musicProject(shotsAt(6, 9.18), BED);
    expect(note(project, measured(), musicProject(shotsAt(6, 9.18), BED))).toBe('');
  });
});
