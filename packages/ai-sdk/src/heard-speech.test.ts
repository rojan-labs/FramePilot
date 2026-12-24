/**
 * What each speech clip plays at its two edges, and how an edit's result says it.
 *
 * The transcript is one take of an interview: word `i` runs `0.4·i → 0.4·i + 0.3` seconds of
 * source, so every word edge is a whole frame at 30fps and the expected strings can be literal.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { heardClips, heardWordsNote } from './heard-speech.js';

const TAKE =
  'We trained for months. And when the crew first flipped the switch it worked. ' +
  'The MER as a whole got us there and it was our Super Bowl yesterday. And then we went home.';
const WORDS = TAKE.split(' ').map((word, i) => ({
  word,
  start: Math.round(i * 40) / 100,
  end: Math.round(i * 40 + 30) / 100,
}));
/** Source second the nth word of the take starts at. */
const at = (index: number): number => WORDS[index]!.start;
/** Where the last word of the take stops. */
const TAKE_END = 13.5;

type ClipSpec = Record<string, unknown> & { readonly id: string };

const clip = (
  id: string,
  start: number,
  sourceStart: number,
  sourceEnd: number,
  over: Record<string, unknown> = {},
): ClipSpec => ({
  id,
  trackId: 'v1',
  assetId: 'interview',
  start,
  end: Math.round((start + sourceEnd - sourceStart) * 1000) / 1000,
  sourceStart,
  sourceEnd,
  effects: [],
  keyframes: [],
  ...over,
});

function project(clips: readonly ClipSpec[], over: Record<string, unknown> = {}): Project {
  return parseProject({
    id: 'p',
    name: 'Interview',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'interview', path: 'media/interview.mp4', kind: 'video', durationSeconds: 60 },
      { id: 'broll', path: 'media/broll.mp4', kind: 'video', durationSeconds: 8 },
    ],
    timeline: { tracks: [{ id: 'v1', type: 'video', clips }], revision: 1 },
    transcript: WORDS.map((word) => ({ ...word, assetId: 'interview' })),
    aiMemory: {},
    history: [],
    ...over,
  });
}

const EMPTY = project([]);
const note = (after: Project, before: Project = EMPTY): string => heardWordsNote(before, after);

describe('heardWordsNote', () => {
  it('quotes the first and last words, and says when the end runs into the next sentence', () => {
    // The real run: "closes on 'our Super Bowl yesterday.'" was one word off.
    expect(note(project([clip('close', 0, at(14), at(30))]))).toBe(
      ' · plays: close "The MER as a whole … our Super Bowl yesterday. And" ' +
        '(ends 1 word into the next sentence)',
    );
  });

  it('says when the start carries the last words of the sentence before', () => {
    expect(note(project([clip('c', 0, at(12), at(29))]))).toBe(
      ' · plays: c "it worked. The MER as … was our Super Bowl yesterday." ' +
        '(starts on the last 2 words of the sentence before)',
    );
  });

  it('quotes a short clip whole, and a mid-sentence start as it was spoken', () => {
    expect(note(project([clip('open', 0, at(5), at(14))]))).toBe(
      ' · plays: open "when the crew first flipped the switch it worked."',
    );
  });

  it('marks an edge that falls inside a word', () => {
    // 11.6s–11.9s is "And"; stopping at 11.7s keeps a third of it.
    expect(note(project([clip('c', 0, at(25) + 0.1, at(29) + 0.1)]))).toBe(
      ' · plays: c "our Super Bowl yesterday." (starts inside "our", ends inside "And")',
    );
  });

  it('reads a sped-up clip through its source range', () => {
    const fast = clip('fast', 0, at(14), at(30), { end: 3.2, speed: 2 });
    expect(note(project([fast]))).toBe(
      ' · plays: fast "The MER as a whole … our Super Bowl yesterday. And" ' +
        '(ends 1 word into the next sentence)',
    );
  });

  it('reads an unattributed transcript only when one asset can be the one speaking', () => {
    // Mission-shaped: no assetId on the words. The 8s b-roll cannot hold a 13.5s transcript.
    const both = [clip('talk', 0, at(14), at(29)), clip('b', 6, 0, 6, { assetId: 'broll' })];
    expect(note(project(both, { transcript: WORDS }))).toBe(
      ' · plays: talk "The MER as a whole … was our Super Bowl yesterday."',
    );
    const ambiguous = project(both, {
      transcript: WORDS,
      assets: [
        { id: 'interview', path: 'media/interview.mp4', kind: 'video', durationSeconds: 60 },
        { id: 'broll', path: 'media/broll.mp4', kind: 'video', durationSeconds: 60 },
      ],
    });
    expect(note(ambiguous)).toBe('');
  });

  it('is silent about a clip nobody hears, or that plays no speech', () => {
    const talk = clip('talk', 0, at(14), at(29));
    const tracks = (over: Record<string, unknown>) => ({
      timeline: { tracks: [{ id: 'v1', type: 'video', clips: [talk], ...over }], revision: 1 },
    });
    expect(note(project([], tracks({ muted: true })))).toBe('');
    expect(note(project([], tracks({ hidden: true })))).toBe('');
    expect(note(project([], tracks({ role: 'music' })))).toBe('');
    const gain = { id: 'g', type: 'audio_gain', params: { muted: true }, keyframes: [] };
    expect(note(project([{ ...talk, effects: [gain] }]))).toBe('');
    expect(note(project([{ ...talk, speed: -1 }]))).toBe('');
    expect(note(project([clip('b', 0, 0, 6, { assetId: 'broll' })]))).toBe('');
    expect(note(project([talk], { transcript: [] }))).toBe('');
  });

  it('is silent when speech recognition looped, because nobody said those words', () => {
    const looped = Array.from({ length: 200 }, (_, i) => ({
      word: ["I'll", 'follow', 'you', 'later.'][i % 4]!,
      start: i * 0.25,
      end: i * 0.25 + 0.2,
      assetId: 'interview',
    }));
    expect(note(project([clip('c', 0, 1, 9)], { transcript: looped }))).toBe('');
  });

  it('is silent for an edit that only moved a clip: it plays the same words', () => {
    const before = project([clip('c', 0, at(14), at(29))]);
    const after = project([clip('c', 5, at(14), at(29))]);
    expect(note(after, before)).toBe('');
  });

  it('does not call a split inside a word a cut: the word is still heard whole', () => {
    const split = 11.7; // inside "And"
    const before = project([clip('c', 0, at(14), TAKE_END)]);
    const after = project([
      clip('c', 0, at(14), split),
      clip('c_b', split - at(14), split, TAKE_END),
    ]);
    expect(note(after, before)).toBe(
      ' · plays: c "The MER as a whole … was our Super Bowl yesterday."; ' +
        'c_b "And then we went home."',
    );
  });

  it('spells out only the edges worth a look in a batch, and counts the clean clips', () => {
    // Ten whole sentences and two clips that end one word late.
    const clean = Array.from({ length: 10 }, (_, i) =>
      clip(`ok${String(i)}`, i * 10, at(14), at(29)),
    );
    const late = [clip('late1', 200, at(14), at(30)), clip('late2', 210, at(4), at(15))];
    expect(note(project([...clean, ...late]))).toBe(
      ' · plays: late1 "The MER as a whole … our Super Bowl yesterday. And" ' +
        '(ends 1 word into the next sentence); ' +
        'late2 "And when the crew first … the switch it worked. The" ' +
        '(ends 1 word into the next sentence); ' +
        '10 more start and end on whole sentences',
    );
  });

  it('stays bounded on a 40-clip batch where every edge is mid-sentence', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      clip(`m${String(i)}`, i * 10, at(15), at(20)),
    );
    const text = note(project(many));
    expect(text.split('; ')).toHaveLength(7);
    expect(text.endsWith('; 34 more start or end mid-sentence')).toBe(true);
  });
});

describe('heardClips', () => {
  it('does not call a word stray when the next clip carries its sentence on', () => {
    // A pause tightened out after "And": the sentence is still heard, across the cut.
    const clips = heardClips(
      project([clip('a', 0, at(14), at(30)), clip('b', 6.4, at(31), TAKE_END)]),
    );
    expect(clips.map((heard) => heard.end.stray)).toEqual([undefined, undefined]);
    expect(clips.map((heard) => heard.start.stray)).toEqual([undefined, undefined]);
  });

  it('lets an edge graze a word: under 50 ms of it, kept or lost, is not heard', () => {
    // Recorded run i3: 7 ms of "And" after "yesterday." and 20 ms missing from "The".
    const grazed = project([clip('c', 0, at(14) + 0.04, at(29) + 0.04)], { fps: 100 });
    const [heard] = heardClips(grazed);
    expect(heard?.start.insideWord).toBeUndefined();
    expect(heard?.end.insideWord).toBeUndefined();
    const cut = heardClips(project([clip('c', 0, at(14) + 0.06, at(29) + 0.06)], { fps: 100 }));
    expect(cut[0]?.start.insideWord?.word).toBe('The');
    expect(cut[0]?.end.insideWord?.word).toBe('And');
  });

  it('does not call words stray when recognition squeezed them into an instant', () => {
    // Recorded run i4: "was exciting." transcribed inside a single frame before "The".
    const squeezed = WORDS.map((word, i) =>
      i === 12 || i === 13
        ? { ...word, start: 5.57 + (i - 12) * 0.01, end: 5.58 + (i - 12) * 0.01 }
        : word,
    ).map((word) => ({ ...word, assetId: 'interview' }));
    const [heard] = heardClips(project([clip('c', 0, 5.567, at(29))], { transcript: squeezed }));
    expect(heard?.words.slice(0, 3)).toEqual(['it', 'worked.', 'The']);
    expect(heard?.start.stray).toBeUndefined();
  });

  it('finds the sentence carrying on past a second copy of the same sound', () => {
    // Camera sound and its extracted copy, both heard: the copy is not "the next clip".
    const picture = [clip('a', 0, at(14), at(30)), clip('b', 6.4, at(31), TAKE_END)];
    const copy = picture.map((c) => ({ ...c, id: `${c.id}_copy`, trackId: 'a1' }));
    const clips = heardClips(
      project([], {
        timeline: {
          tracks: [
            { id: 'v1', type: 'video', clips: picture },
            { id: 'a1', type: 'audio', clips: copy },
          ],
          revision: 1,
        },
      }),
    );
    expect(clips).toHaveLength(4);
    expect(clips.filter((heard) => heard.end.stray ?? heard.start.stray)).toEqual([]);
  });

  it('does not call the last frame of the recording a cut word', () => {
    const short = project([clip('c', 0, at(14), 11.7)], {
      assets: [
        { id: 'interview', path: 'media/interview.mp4', kind: 'video', durationSeconds: 11.7 },
      ],
    });
    expect(heardClips(short)[0]?.end.insideWord).toBeUndefined();
  });
});
