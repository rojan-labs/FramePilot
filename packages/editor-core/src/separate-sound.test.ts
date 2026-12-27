/** A shot's sound on its own track (ADR 0216), and the J and L cuts that need it there. */
import { describe, expect, it } from 'vitest';
import {
  parseProject,
  type Asset,
  type Clip,
  type Project,
  type Timeline,
  type Track,
  type TranscriptWord,
} from '@framepilot/timeline-schema';
import { applyPatch } from './patch.js';
import { compileEditorCommand, type EditorCommand } from './professional-commands.js';
import { deriveCaptionCues, mapTranscript } from './captions/derive.js';
import { buildTimelineMap } from './timeline-map.js';

const RATE = { numerator: 30, denominator: 1 };

const footage = (id: string, extra: Partial<Asset> = {}): Asset => ({
  id,
  path: `${id}.mp4`,
  kind: 'video',
  durationSeconds: 4,
  media: { width: 160, height: 120, peaks: [0.5], peaksPerSecond: 1 },
  ...extra,
});

const ASSETS: readonly Asset[] = [
  footage('ana'),
  footage('ben'),
  footage('mute', { media: { width: 160, height: 120 } }),
  { id: 'song', path: 'song.mp3', kind: 'audio', durationSeconds: 60 },
];

const shot = (id: string, assetId: string, start: number, extra: Partial<Clip> = {}): Clip => ({
  id,
  assetId,
  trackId: 'v1',
  start,
  end: start + 2,
  sourceStart: 1,
  sourceEnd: 3,
  effects: [],
  keyframes: [],
  ...extra,
});

const gain = (clipId: string, params: Record<string, unknown>): Clip['effects'][number] => ({
  id: `${clipId}__gain`,
  type: 'audio_gain',
  params,
  keyframes: [],
});

/** Ana's line, then Ben's, butt-joined on one picture track. */
const dialogue = (clips = [shot('a', 'ana', 0), shot('b', 'ben', 2)]): Timeline => ({
  tracks: [{ id: 'v1', type: 'video', clips }],
});

function compile(timeline: Timeline, command: Record<string, unknown>) {
  return compileEditorCommand({
    timeline,
    assets: ASSETS,
    sequenceRate: RATE,
    command: { timelineRevision: timeline.revision ?? 0, ...command } as unknown as EditorCommand,
  });
}

/** Apply a command, checking that undoing it gives back exactly what was there. */
function edited(timeline: Timeline, command: Record<string, unknown>): Timeline {
  const result = compile(timeline, command);
  if (result.status === 'rejected') throw new Error(result.detail);
  const after = applyPatch(timeline, result.patch);
  expect(applyPatch(after, result.inversePatch).tracks).toEqual(timeline.tracks);
  return after;
}

const separate = (timeline: Timeline, ...clipIds: string[]): Timeline =>
  edited(timeline, { type: 'separate_sound_edit', clipIds });

const cut = (timeline: Timeline, type: 'j_cut_edit' | 'l_cut_edit', frames = 15): Timeline =>
  edited(timeline, {
    type,
    videoOutgoingClipId: 'a',
    videoIncomingClipId: 'b',
    delta: { domain: 'sequence', frames, rate: RATE },
  });

const audioTracks = (timeline: Timeline): readonly Track[] =>
  timeline.tracks.filter((track) => track.type === 'audio');
const clipOf = (timeline: Timeline, id: string): Clip =>
  timeline.tracks.flatMap((track) => track.clips).find((clip) => clip.id === id)!;
const mixOf = (timeline: Timeline, id: string): unknown =>
  clipOf(timeline, id).effects.find((effect) => effect.type === 'audio_gain')?.params;

const WORDS: readonly TranscriptWord[] = [
  { word: 'where', start: 1.2, end: 1.5, assetId: 'ana' },
  { word: 'were', start: 1.6, end: 1.8, assetId: 'ana' },
  { word: 'you', start: 2.4, end: 2.8, assetId: 'ana' },
  { word: 'at', start: 1.1, end: 1.3, assetId: 'ben' },
  { word: 'home', start: 2.2, end: 2.9, assetId: 'ben' },
];

const heardWords = (timeline: Timeline): readonly unknown[] =>
  mapTranscript(buildTimelineMap(timeline), WORDS).words.map(({ word, start, end }) => ({
    word,
    start,
    end,
  }));

const cues = (timeline: Timeline): readonly unknown[] =>
  deriveCaptionCues(buildTimelineMap(timeline), WORDS).map(({ text, start, end }) => ({
    text,
    start,
    end,
  }));

describe('separating a shot from its sound', () => {
  it('puts the sound under the picture in sync and mutes the picture', () => {
    const after = separate(dialogue(), 'a', 'b');

    expect(after.tracks.map(({ type }) => type)).toEqual(['video', 'audio']);
    const [sound] = audioTracks(after);
    expect(
      sound!.clips.map(({ id, assetId, start, end, sourceStart, sourceEnd }) => ({
        ...{ id, assetId, start, end, sourceStart, sourceEnd },
      })),
    ).toEqual([
      { id: 'a__sound', assetId: 'ana', start: 0, end: 2, sourceStart: 1, sourceEnd: 3 },
      { id: 'b__sound', assetId: 'ben', start: 2, end: 4, sourceStart: 1, sourceEnd: 3 },
    ]);
    expect(mixOf(after, 'a')).toEqual({ gainDb: 0, muted: true });
    expect(mixOf(after, 'a__sound')).toBeUndefined();
  });

  it('takes the level, the fades and the processing with the sound', () => {
    const mix = {
      ...{ gainDb: -6, fadeInSeconds: 0.2, fadeOutSeconds: 0.5, fadeCurve: 'smooth' },
      eq: { bands: [{ kind: 'high-pass', frequencyHz: 80 }] },
    };
    const lane = { ...gain('a', mix) };
    lane.keyframes = [
      { id: 'k', time: 0.5, property: 'gainDb', value: -9, easing: 'linear' },
      { id: 'k2', time: 1, property: 'gainDb', value: -3, easing: 'linear' },
    ] as Clip['effects'][number]['keyframes'];
    const after = separate(dialogue([shot('a', 'ana', 0, { effects: [lane] })]), 'a');

    expect(mixOf(after, 'a__sound')).toEqual(mix);
    expect(
      clipOf(after, 'a__sound').effects[0]!.keyframes.map(({ time, value }) => [time, value]),
    ).toEqual([
      [0.5, -9],
      [1, -3],
    ]);
    expect(mixOf(after, 'a')).toEqual({ ...mix, muted: true });
  });

  it.each([
    ['faster', { speed: 2, end: 1 }],
    ['slower', { speed: 0.5, end: 4 }],
    ['backwards', { speed: -1, end: 2 }],
  ])('keeps a shot played %s in sync', (_name, timing) => {
    const after = separate(dialogue([shot('a', 'ana', 0, timing)]), 'a');
    const { start, end, speed } = clipOf(after, 'a__sound');
    expect({ start, end, speed }).toEqual({ start: 0, end: timing.end, speed: timing.speed });
  });

  it('never lays the sound on the music track, and ducks the music under it', () => {
    const bed: Track = {
      id: 'music',
      type: 'audio',
      clips: [
        shot('bed', 'song', 10, {
          trackId: 'music',
          effects: [gain('bed', { gainDb: -12, fadeOutSeconds: 1, duckUnderTrackIds: ['v1'] })],
        }),
      ],
    };
    const after = separate({ tracks: [...dialogue().tracks, bed] }, 'a');

    expect(after.tracks.map(({ id }) => id)).toEqual(['v1', 'layer_audio_3', 'music']);
    expect(mixOf(after, 'bed')).toEqual({
      ...{ gainDb: -12, fadeOutSeconds: 1, duckUnderTrackIds: ['v1', 'layer_audio_3'] },
    });
  });

  it.each([
    ['a silent file', shot('a', 'mute', 0), /has no sound/],
    ['a freeze frame', shot('a', 'ana', 0, { speed: 0 }), /freeze frame/],
    ['a muted shot', shot('a', 'ana', 0, { effects: [gain('a', { muted: true })] }), /muted/],
  ])('says why %s has nothing to separate', (_name, clip, reason) => {
    const result = compile(dialogue([clip]), { type: 'separate_sound_edit', clipIds: ['a'] });
    expect(result).toMatchObject({ status: 'rejected', code: 'no_separable_sound' });
    expect(result.status === 'rejected' && result.detail).toMatch(reason);
  });

  it('leaves every word heard once, at the same moment, and the captions as they were', () => {
    const before = dialogue();
    const after = separate(before, 'a', 'b');
    expect(heardWords(before)).toHaveLength(5);
    expect(heardWords(after)).toEqual(heardWords(before));
    expect(cues(after)).toEqual(cues(before));
  });
});

describe('a J or L cut on shots that still play their own sound', () => {
  it('brings the incoming line in before its picture', async () => {
    const after = cut(dialogue(), 'j_cut_edit');

    expect(clipOf(after, 'b')).toMatchObject({ start: 2, end: 4 });
    expect(clipOf(after, 'a__sound')).toMatchObject({ start: 0, end: 1.5, sourceEnd: 2.5 });
    expect(clipOf(after, 'b__sound')).toMatchObject({ start: 1.5, end: 4, sourceStart: 0.5 });

    // The engine's test_render_sound_alone.py renders this file and listens to it.
    const project: Project = parseProject({
      id: 'p_j_cut',
      name: 'J cut',
      version: 1,
      fps: 30,
      resolution: { width: 160, height: 120 },
      assets: ASSETS.slice(0, 2).map(({ id, path, kind }) => ({ id, path, kind })),
      timeline: after,
    });
    await expect(`${JSON.stringify(project, null, 2)}\n`).toMatchFileSnapshot(
      '../../../tests/fixtures/sound-alone/j-cut.json',
    );
  });

  it('lets the outgoing line run on under the next picture', () => {
    const after = cut(dialogue(), 'l_cut_edit');
    expect(clipOf(after, 'a__sound')).toMatchObject({ start: 0, end: 2.5, sourceEnd: 3.5 });
    expect(clipOf(after, 'b__sound')).toMatchObject({ start: 2.5, end: 4, sourceStart: 1.5 });
  });

  it('uses the sound that is already separated on one side', () => {
    const after = edited(separate(dialogue(), 'b'), {
      type: 'j_cut_edit',
      videoOutgoingClipId: 'a',
      videoIncomingClipId: 'b',
      audioIncomingClipId: 'b__sound',
      delta: { domain: 'sequence', frames: 15, rate: RATE },
    });
    expect(audioTracks(after)).toHaveLength(1);
    expect(audioTracks(after)[0]!.clips.map(({ id }) => id)).toEqual(['a__sound', 'b__sound']);
  });
});
