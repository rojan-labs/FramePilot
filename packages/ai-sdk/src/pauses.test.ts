/**
 * Whether a cut goes through a word, read from the sound (ADR 0217).
 *
 * Every number is from one real narration (a 1919 book read aloud): the words as TwelveLabs timed
 * them and the pauses as the engine measured them. The edges are the ones a documentary run cut
 * in the reader's pauses and was then told went through words, and one cut that really does.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { critique } from './critic.js';
import { heardClips, heardWordsNote } from './heard-speech.js';
import { knownPauses, pauseAt, type SourcePauses } from './pauses.js';

const WORDS: readonly (readonly [string, number, number])[] = [
  ['reputation', 9.84, 10.24],
  ['as', 10.48, 10.56],
  ['a', 10.8, 10.88],
  ['liar.', 10.96, 11.84],
  ['Warren', 11.84, 12.24],
  ['Angus', 12.4, 12.56],
  ["Ferris's", 12.72, 13.2],
  ['description.', 13.3, 13.9],
  ['yet', 120.86, 121.1],
  ['little', 121.1, 121.34],
  ['park,', 131.26, 132.3],
  ['and', 132.22, 132.3],
  ['so', 132.3, 132.38],
  ['little', 132.46, 132.62],
  ['did', 132.7, 132.86],
  ['the', 132.86, 132.94],
  ['wild', 133.18, 133.34],
  ['animals,', 143.1, 144.78],
  ['even', 144.78, 144.86],
];
const PAUSES: SourcePauses = {
  narration: [
    [9.386, 9.804],
    [11.883, 12.531],
    [120.878, 121.686],
    [132.286, 132.852],
    [144.519, 145.595],
  ],
};

const clip = (id: string, start: number, sourceStart: number, sourceEnd: number) => ({
  id,
  trackId: 'a1',
  assetId: 'narration',
  start,
  end: start + sourceEnd - sourceStart,
  sourceStart,
  sourceEnd,
  effects: [],
  keyframes: [],
});

const narrated = (clips: readonly ReturnType<typeof clip>[]): Project =>
  parseProject({
    id: 'p',
    name: 'Documentary',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [{ id: 'narration', path: 'media/n.mp3', kind: 'audio', durationSeconds: 183.2 }],
    timeline: { tracks: [{ id: 'a1', type: 'audio', clips }], revision: 1 },
    transcript: WORDS.map(([word, start, end]) => ({ word, start, end, assetId: 'narration' })),
    aiMemory: {},
    history: [],
  });

const speechChecks = (project: Project, pauses?: SourcePauses): readonly string[] =>
  critique(project, pauses === undefined ? {} : { pauses })
    .checks.filter(({ id }) => id === 'word_severed' || id === 'stray_words')
    .map(({ id, status }) => `${id}: ${status}`);

/** Three clips with gaps between them, every edge in a pause. */
const CUT_IN_PAUSES = narrated([
  clip('liar', 0, 9.5, 12.05),
  clip('yet', 10, 120, 121),
  clip('wild', 20, 132.75, 144.65),
]);

describe('edges cut in measured pauses', () => {
  it('the transcript alone calls them cut words and a stray word', () => {
    expect(speechChecks(CUT_IN_PAUSES)).toEqual(['word_severed: warn', 'stray_words: warn']);
  });

  it('the sound says they are clean', () => {
    expect(speechChecks(CUT_IN_PAUSES, PAUSES)).toEqual([
      'word_severed: pass',
      'stray_words: pass',
    ]);
  });

  it('two clips that meet in a pause do not fail the review', () => {
    const joined = narrated([clip('a', 0, 120, 121), clip('b', 1, 132.75, 144.65)]);
    expect(speechChecks(joined)).toContain('word_severed: fail');
    expect(speechChecks(joined, PAUSES)).toContain('word_severed: pass');
  });

  it('the result of the edit quotes the sentence it ends on, not the next one', () => {
    const [liar] = CUT_IN_PAUSES.timeline.tracks[0]!.clips;
    const after = narrated([clip(liar!.id, 0, 9.5, 12.05)]);
    expect(heardWordsNote(narrated([]), after, PAUSES)).toBe(
      ' · plays: liar "reputation as a liar."',
    );
  });
});

describe('edges that do go through a word', () => {
  // 10.04 s is the middle of "reputation", 0.24 s after the pause before it.
  const severed = narrated([clip('a', 0, 10.04, 12.05), clip('b', 2.01, 132.75, 144.65)]);

  it('are caught with the pauses known', () => {
    expect(heardClips(severed, PAUSES)[0]?.start.insideWord?.word).toBe('reputation');
    expect(speechChecks(severed, PAUSES)).toContain('word_severed: warn');
  });

  it('fail where two clips meet', () => {
    const joined = narrated([clip('a', 0, 132.75, 134), clip('b', 1.25, 10.04, 12.05)]);
    expect(speechChecks(joined, PAUSES)).toContain('word_severed: fail');
  });

  it('are caught where the clip stops as well as where it starts', () => {
    const chopped = narrated([clip('a', 0, 9.5, 11.5)]);
    expect(heardClips(chopped, PAUSES)[0]?.end.insideWord?.word).toBe('liar.');
  });
});

it('a stray word spoken before the pause is still reported', () => {
  // The speaker says "And", then stops: the pause is after the word, not before it.
  const spoken: SourcePauses = { narration: [[12.25, 12.38]] };
  const end = heardClips(narrated([clip('a', 0, 9.5, 12.3)]), spoken)[0]!.end;
  expect(end.stray).toMatchObject({ count: 1, cleanWord: 'liar.' });
});

describe('the pauses a run knows', () => {
  const snapshot = (ranges: [number, number][] | null) => ({
    shots: [],
    digests: [],
    coverage: { measured: 0, labelled: 0, described: 0, total: 0 },
    pauses: [{ assetId: 'narration', ranges }],
  });

  it('are absent while they are still being measured, so the transcript decides', () => {
    expect(knownPauses(snapshot(null))).toBeUndefined();
    expect(knownPauses(undefined)).toBeUndefined();
    expect(knownPauses(snapshot([[1, 2]]))).toEqual({ narration: [[1, 2]] });
  });

  it('reach as far past a pause as nobody hears, measured as the clip plays', () => {
    const known = { narration: [[1, 2]] } as const;
    expect(pauseAt(known, 'narration', 2.04, 1)).toBeDefined();
    expect(pauseAt(known, 'narration', 2.08, 1)).toBeUndefined();
    expect(pauseAt(known, 'narration', 2.08, 2)).toBeDefined();
    expect(pauseAt(known, 'other', 1.5, 1)).toBeUndefined();
  });
});
