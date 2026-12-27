/** PE24: text on screen that quotes what is heard. */
import { applyOperation, type AnyOperation } from '@framepilot/editor-core';
import type { Clip, Project, TranscriptWord } from '@framepilot/timeline-schema';
import { describe, expect, it } from 'vitest';
import { critique } from './critic.js';
import { heardWords } from './heard-speech.js';
import { describeQuote, quoteCards, quotedSpeechNote } from './quoted-speech.js';
import { getTool } from './tool-registry.js';

type Track = Project['timeline']['tracks'][number];

/** One word every half second from `from`, in the recording's own seconds. */
const say = (line: string, from: number, assetId = 'radio'): TranscriptWord[] =>
  line.split(' ').map((word, index) => ({
    word,
    start: from + index * 0.5,
    end: from + index * 0.5 + 0.4,
    assetId,
  }));

const footage = (id: string, start: number, sourceStart: number, seconds: number): Clip => ({
  id,
  assetId: 'radio',
  trackId: 'v1',
  start,
  end: start + seconds,
  sourceStart,
  sourceEnd: sourceStart + seconds,
  effects: [],
  keyframes: [],
});

const card = (text: string, start: number, end: number, id = 'card'): Clip => ({
  id,
  assetId: '__text__',
  trackId: 'titles',
  start,
  end,
  sourceStart: 0,
  sourceEnd: end - start,
  effects: [{ id: `${id}__text`, type: 'text', params: { text }, keyframes: [] }],
  keyframes: [],
});

function project(
  transcript: TranscriptWord[],
  cards: Clip[],
  { clips = [footage('shot', 0, 0, 60)], video = {} as Partial<Track> } = {},
): Project {
  return {
    schemaVersion: 1,
    id: 'news',
    name: 'News',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'radio', kind: 'video', path: 'media/radio.mp4', durationSeconds: 60, hasAudio: true },
    ],
    timeline: {
      revision: 1,
      tracks: [
        { id: 'v1', type: 'video', clips, ...video },
        { id: 'titles', type: 'overlay', clips: cards },
      ],
      effectLayers: [],
    },
    transcript,
    markers: [],
    aiMemory: {},
  } as unknown as Project;
}

const facts = (of: Project): (string | undefined)[] => quoteCards(of).map(describeQuote);
const PLAY = say('Are you going to come up and play', 20);

describe('what a quote says and when it shows', () => {
  it('states both times when the text comes up before the voice', () => {
    expect(
      facts(project(PLAY, [card('Radio: “Are you going to come up and play?”', 18.6, 25)])),
    ).toEqual([
      '"Are you going to come up and play?" shows 18.6–25s, its words are heard 20–23.9s',
    ]);
  });

  it('names the words that differ and leaves the times out when they agree', () => {
    const spoken = say('nice up here are you going to come up and play', 20);
    const shown = card('“Nice up here. You’re going to come up and play?”', 20, 27);
    expect(facts(project(spoken, [shown]))).toEqual([
      '"Nice up here. You’re going to come up and play?" has "You’re" where the transcript has "are you"',
    ]);
  });

  it('says when text goes before its last word', () => {
    expect(facts(project(PLAY, [card('Are you going to come up and play', 20, 22)]))[0]).toContain(
      'shows 20–22s, its words are heard 20–23.9s',
    );
  });

  it('is silent when text and voice agree, however the words are written', () => {
    const spoken = say('the weather is nice um cleared for take off runway twenty', 20);
    const shown = card('“The weather’s nice, cleared for takeoff, runway 20”', 19.8, 27);
    expect(facts(project(spoken, [shown]))).toEqual([undefined]);
  });

  it('does not take the next line for the misheard end of a quote', () => {
    const spoken = [...say('it is very', 20), ...say('NASA eight five nine', 23)];
    expect(
      quoteCards(project(spoken, [card('“It is very stable”', 20, 23)]))[0]?.quote,
    ).toMatchObject({
      end: 21.4,
      differences: [{ shown: 'stable', heard: '' }],
    });
  });
});

describe('what is not a quote', () => {
  it.each([
    ['a headline sharing two words', 'Why we come up here'],
    ['a name that is spoken', 'Dear Hank and John'],
    ['a paraphrase', 'He asks them to join him up there'],
  ])('%s', (_, text) => {
    const spoken = [...PLAY, ...say('welcome to dear Hank and John', 26)];
    expect(quoteCards(project(spoken, [card(text, 20, 27)]))).toEqual([]);
  });

  it('a plain line spoken in another part of the edit, but quote marks claim it is said', () => {
    const at = (text: string): number => quoteCards(project(PLAY, [card(text, 50, 54)])).length;
    expect(at('Are you going to come up and play')).toBe(0);
    expect(at('“Are you going to come up and play”')).toBe(1);
  });

  it('words on a muted clip, or text on a hidden track', () => {
    const shown = card('“Are you going to come up and play”', 10, 14);
    expect(quoteCards(project(PLAY, [shown], { video: { muted: true } }))).toEqual([]);
    const hidden = project(PLAY, [shown]);
    hidden.timeline.tracks[1]!.hidden = true;
    expect(quoteCards(hidden)).toEqual([]);
  });
});

it('hears a range used twice both times, and one sound on two tracks once', () => {
  const twice = project(PLAY, [], {
    clips: [footage('a', 0, 19, 6), footage('b', 6, 19, 6)],
  });
  expect(heardWords(twice)).toHaveLength(PLAY.length * 2);
  const doubled = project(PLAY, []);
  doubled.timeline.tracks.push({
    id: 'sound',
    type: 'audio',
    clips: [{ ...footage('copy', 0, 0, 60), trackId: 'sound' }],
  } as Track);
  expect(heardWords(doubled)).toHaveLength(PLAY.length);
});

describe('the result of an edit', () => {
  const inStep = project(PLAY, [card('“Are you going to come up and play”', 20, 24.5)], {
    clips: [footage('intro', 0, 0, 10), footage('shot', 10, 10, 40)],
  });

  it('brings the fact back when the speech moves under a card, and only then', () => {
    expect(quotedSpeechNote(inStep, inStep)).toBe('');
    const moved = structuredClone(inStep);
    Object.assign(moved.timeline.tracks[0]!.clips[1]!, { sourceStart: 12, end: 48 });
    expect(quotedSpeechNote(inStep, moved)).toContain('its words are heard 18–21.9s');
    expect(quotedSpeechNote(moved, moved)).toBe('');
  });

  it('says so when the words are cut from under it', () => {
    const cut = structuredClone(inStep);
    cut.timeline.tracks[0]!.clips.pop();
    expect(quotedSpeechNote(inStep, cut)).toContain('no longer has its words heard near it');
  });

  it('is on the self-check without ids', () => {
    const early = project(PLAY, [card('“Are you going to come up and play”', 18, 24.5)]);
    const found = critique(early).checks.find((check) => check.id === 'quoted_speech');
    expect(found?.status).toBe('warn');
    expect(found?.detail).toContain('its words are heard 20–23.9s');
    expect(found?.detail).not.toContain('card');
  });
});

describe('add_text_layer without times', () => {
  const operationsFor = (of: Project, args: Record<string, unknown>): AnyOperation[] => {
    const tool = getTool('add_text_layer');
    if (tool?.kind !== 'mutate') throw new Error('add_text_layer is not a mutate tool');
    return tool.buildOps({ trackId: 'titles', ...args }, { project: of }) as AnyOperation[];
  };
  const add = (of: Project, args: Record<string, unknown>): Clip => {
    const timeline = operationsFor(of, args).reduce(
      (now, op) => applyOperation(now, op as never),
      of.timeline,
    );
    return timeline.tracks[1]!.clips.at(-1)!;
  };

  it('shows the text while its words are heard', () => {
    const placed = add(project(PLAY, []), { text: 'Radio: “Are you going to come up and play?”' });
    expect([placed.start, placed.end]).toEqual([20, 23.9]);
  });

  it('holds a short line long enough to read, but not into the next text', () => {
    const spoken = say("Let's go", 20);
    expect(add(project(spoken, []), { text: 'Let’s go' }).end).toBeCloseTo(21.3);
    const next = project(spoken, [card('Edwards', 21, 24)]);
    expect(operationsFor(next, { text: 'Let’s go' })).toContainEqual(
      expect.objectContaining({ start: 20, end: 21 }),
    );
  });

  it('asks which when the words are heard twice, and takes the nearest to a start', () => {
    const twice = project([...say("Let's go", 10), ...say("Let's go", 30)], []);
    expect(() => add(twice, { text: 'Let’s go' })).toThrow('heard 2 times, at 10s, 30s');
    expect(add(twice, { text: 'Let’s go', start: 27 }).start).toBe(30);
  });

  it('says the words are not heard instead of guessing a time', () => {
    expect(() => add(project(PLAY, []), { text: 'Cleared to land' })).toThrow(
      'not heard in the edit',
    );
  });
});
