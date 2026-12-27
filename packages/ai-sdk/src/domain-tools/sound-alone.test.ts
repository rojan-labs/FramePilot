/**
 * Footage used for its sound (ADR 0216): on an audio track it is heard and not seen, and a shot's
 * own sound can be taken off its picture by clip id, which is what a run with no selection has.
 */
import { describe, expect, it } from 'vitest';
import {
  applyPatch,
  clipIsAudible,
  invertPatch,
  type AnyOperation,
  type Patch,
} from '@framepilot/editor-core';
import { parseProject, type Asset, type Clip, type Project } from '@framepilot/timeline-schema';
import { critique } from '../critic.js';
import { captureEditorInteractionContext } from '../editor-context/interaction-context.js';
import type { ToolContext } from '../tool-context.js';
import { operationsForCall } from '../tool-dispatch.js';
import { replaceNote } from '../kernel/replace-note.js';
import { getTool } from '../tool-registry.js';

const FRAME = { width: 1920, height: 1080 };
const LISTENABLE = { ...FRAME, peaks: [0.4, 0.6], peaksPerSecond: 1 };

const video = (id: string, media: Record<string, unknown> = LISTENABLE): Asset =>
  ({ id, path: `media/${id}.mp4`, kind: 'video', durationSeconds: 60, media }) as Asset;

const shot = (id: string, assetId: string, start: number, end: number, sourceStart = 0): Clip => ({
  ...{ id, assetId, start, end, sourceStart, sourceEnd: sourceStart + end - start },
  trackId: 'picture',
  effects: [],
  keyframes: [],
});

const muted = (clip: Clip): Clip => ({
  ...clip,
  effects: [
    {
      id: `${clip.id}__gain`,
      type: 'audio_gain',
      params: { gainDb: 0, muted: true },
      keyframes: [],
    },
  ],
});

function project(picture: readonly Clip[], over: Record<string, unknown> = {}): Project {
  return parseProject({
    id: 'p_sound',
    name: 'Sound alone',
    version: 1,
    fps: 30,
    resolution: FRAME,
    assets: [
      ...['film', 'geyser', 'falls', 'elk'].map((id) => video(id)),
      video('timelapse', FRAME),
      { id: 'still', path: 'media/still.png', kind: 'image' },
    ],
    timeline: {
      tracks: [
        { id: 'picture', type: 'video', clips: picture },
        { id: 'sound', type: 'audio', clips: [] },
      ],
    },
    ...over,
  });
}

const filmSound = { trackId: 'sound', assetId: 'film', start: 0, end: 21, sourceStart: 0 };

const context = (current: Project): ToolContext => ({
  project: current,
  projectRevision: 1,
  interaction: captureEditorInteractionContext({
    project: current,
    projectRevision: 1,
    playheadSeconds: 0,
    selectedClipIds: [],
  }),
});

const operations = (current: Project, name: string, args: unknown): readonly AnyOperation[] =>
  operationsForCall(
    { id: 'call', name, arguments: args as Record<string, unknown> },
    context(current),
  );

/** The project after one call, checking that undoing it restores every track. */
function after(current: Project, name: string, args: unknown): Project {
  const patch = {
    patchId: 'p',
    createdBy: 'agent',
    reason: name,
    operations: operations(current, name, args),
  } as unknown as Patch;
  const timeline = applyPatch(current.timeline, patch);
  const undone = applyPatch(timeline, invertPatch(current.timeline, patch));
  expect(undone.tracks).toEqual(current.timeline.tracks);
  return { ...current, timeline };
}

const clipsOn = (current: Project, trackId: string): readonly Clip[] =>
  current.timeline.tracks.find((track) => track.id === trackId)!.clips;
const spans = (clips: readonly Clip[]): readonly unknown[] =>
  clips.map(({ id, start, end }) => [id, start, end]);

describe('placing footage on an audio track', () => {
  const film = shot('film_1', 'film', 0, 21);

  it('refuses the sound of a shot that is playing it, and names the move that separates it', () => {
    const refused = (): unknown => operations(project([film]), 'add_clip', filmSound);
    expect(refused).toThrow(/already plays these same seconds from 0s to 21s, on picture/);
    expect(refused).toThrow(/professional_edit separate_sound with clipIds \["film_1"\]/);
  });

  it("puts the film's sound beside its own muted picture, with no crop and no new layer", () => {
    const result = after(project([muted(film)]), 'add_clip', filmSound);
    expect(result.timeline.tracks.map(({ id }) => id)).toEqual(['picture', 'sound']);
    expect(spans(clipsOn(result, 'picture'))).toEqual([['film_1', 0, 21]]);
    expect(clipsOn(result, 'sound')).toMatchObject([{ assetId: 'film', start: 0, end: 21 }]);
  });

  it('lays three nature shots under other footage, on the track that was named', () => {
    const result = after(project([film]), 'add_clips', {
      trackId: 'sound',
      clips: [
        { assetId: 'geyser', start: 0, end: 5, sourceStart: 2 },
        { assetId: 'falls', start: 5, end: 12 },
        { assetId: 'elk', start: 12, end: 20 },
      ],
    });
    expect(result.timeline.tracks.map(({ id }) => id)).toEqual(['picture', 'sound']);
    expect(clipsOn(result, 'sound').map(({ assetId }) => assetId)).toEqual([
      'geyser',
      'falls',
      'elk',
    ]);
  });

  it('gives landscape footage no fill crop in a portrait project', () => {
    const portrait = project([film], { resolution: { width: 1080, height: 1920 } });
    const added = operations(portrait, 'add_clip', { ...filmSound, assetId: 'falls' });
    expect(added.map(({ type }) => type)).toEqual(['add_clip']);
  });

  it('moves a shot onto an audio track as sound', () => {
    const start = project([film, shot('falls_1', 'falls', 21, 30)]);
    const result = after(start, 'move_clip', {
      clipId: 'falls_1',
      toTrackId: 'sound',
      toStart: 3,
    });
    expect(result.timeline.tracks).toHaveLength(2);
    expect(spans(clipsOn(result, 'sound'))).toEqual([['falls_1', 3, 12]]);
  });

  it('puts a picture over its own separated sound', () => {
    const heard = after(project([]), 'add_clip', filmSound);
    const result = after(heard, 'add_clip', { ...filmSound, trackId: 'picture' });
    expect(clipsOn(result, 'picture')).toHaveLength(1);
  });

  it.each(['timelapse', 'still'])('refuses %s, which has no sound', (assetId) => {
    const call = { ...filmSound, assetId };
    expect(() => operations(project([film]), 'add_clip', call)).toThrow(/has no sound/);
  });

  it('refuses the same sound twice', () => {
    const once = after(project([]), 'add_clip', filmSound);
    expect(() => operations(once, 'add_clip', filmSound)).toThrow(/twice as loud.*trim_clip/);
  });
});

describe('separating by clip id, with nothing selected', () => {
  const dialogue = (): Project =>
    project([shot('ana', 'film', 0, 10, 5), shot('ben', 'geyser', 10, 20, 5)], {
      transcript: [
        { word: 'where', start: 6, end: 6.5, assetId: 'film' },
        { word: 'were', start: 7, end: 7.5, assetId: 'film' },
        { word: 'you', start: 14, end: 14.6, assetId: 'film' },
        { word: 'home', start: 5.4, end: 6, assetId: 'geyser' },
      ],
    });
  const heard = async (current: Project): Promise<unknown> => {
    const result = (await getTool('get_mapped_transcript')!.read!({}, context(current))) as {
      words?: readonly { word: string; start: number }[];
    };
    return result;
  };

  it('keeps the mapped transcript word for word', async () => {
    const before = dialogue();
    const separated = after(before, 'professional_edit', {
      command: 'separate_sound',
      clipIds: ['ana', 'ben'],
    });
    const strip = (value: unknown): string =>
      JSON.stringify(value)
        .replaceAll('__sound', '')
        .replace(/"revision":\d+/g, '');
    expect(strip(await heard(separated))).toBe(strip(await heard(before)));
    expect(strip(await heard(before))).toContain('home');
  });

  it.each([
    ['j_cut', 'ben', 9.5],
    ['l_cut', 'ana', 10.5],
  ])('makes a %s in one call', (command, clipId, soundCut) => {
    const result = after(dialogue(), 'professional_edit', {
      command,
      clipIds: [clipId],
      frames: 15,
    });
    expect(spans(clipsOn(result, 'picture'))).toEqual([
      ['ana', 0, 10],
      ['ben', 10, 20],
    ]);
    expect(spans(clipsOn(result, 'sound'))).toEqual([
      ['ana__sound', 0, soundCut],
      ['ben__sound', soundCut, 20],
    ]);
  });

  it('then moves either edge with trim_clip', () => {
    const separated = after(dialogue(), 'professional_edit', {
      command: 'separate_sound',
      clipIds: ['ben'],
    });
    const early = after(separated, 'trim_clip', { clipId: 'ben__sound', start: 8, end: 20 });
    expect(clipsOn(early, 'sound')).toMatchObject([{ start: 8, end: 20, sourceStart: 3 }]);
  });

  it('says there is no cut when the shot butts against nothing', () => {
    const call = { command: 'j_cut', clipIds: ['ana'], frames: 15 };
    expect(() => operations(dialogue(), 'professional_edit', call)).toThrow(/no cut to move/);
  });

  it('keeps clipIds to the commands that act on them', () => {
    const call = { command: 'lift', clipIds: ['ana'] };
    expect(() => operations(dialogue(), 'professional_edit', call)).toThrow(/clipIds is for/);
  });
});

describe('the finishing checks on a separated shot', () => {
  const statusOf = (current: Project, id: string): string | undefined =>
    critique(current, {}).checks.find((check) => check.id === id)?.status;

  it('judges cut words on the sound, not on the muted picture', () => {
    // "were" is at source 7-7.5: at 2-2.5s on the timeline.
    const spoken = project([shot('ana', 'film', 0, 10, 5)], {
      transcript: [
        { word: 'where', start: 6, end: 6.5, assetId: 'film' },
        { word: 'were', start: 7, end: 7.5, assetId: 'film' },
        { word: 'you.', start: 8, end: 8.6, assetId: 'film' },
      ],
    });
    const separated = after(spoken, 'professional_edit', {
      command: 'separate_sound',
      clipIds: ['ana'],
    });
    const trimmed = (clipId: string): Project =>
      after(separated, 'trim_clip', { clipId, start: 2.2, end: 10 });
    expect(statusOf(trimmed('ana'), 'word_severed')).toBe('pass');
    expect(statusOf(trimmed('ana__sound'), 'word_severed')).toBe('warn');
  });

  it('counts shots and picture on the picture alone', () => {
    const heardOnly = after(project([]), 'add_clip', filmSound);
    expect(statusOf(heardOnly, 'picture_present')).toBe('warn');
    expect(statusOf(heardOnly, 'hidden_picture')).toBe('skipped');
  });
});

it('the advice for keeping the sound of a replaced shot can be followed as written', () => {
  const before = project([shot('ana', 'film', 0, 10, 5)]);
  const swap = { clipId: 'ana', assetId: 'geyser', sourceStart: 0 };
  const replaced = after(before, 'replace_clip', swap);
  expect(replaceNote(operations(before, 'replace_clip', swap), before, replaced)).toContain(
    'put film on an audio track from source 5s and mute ana',
  );
  const kept = after(replaced, 'add_clip', { ...filmSound, end: 10, sourceStart: 5 });
  const result = after(kept, 'professional_audio', {
    intent: 'level',
    clipIds: ['ana'],
    muted: true,
  });
  expect(clipsOn(result, 'sound')).toMatchObject([{ assetId: 'film', sourceStart: 5, end: 10 }]);
  const [picture] = result.timeline.tracks;
  expect(clipIsAudible(picture!, clipsOn(result, 'picture')[0]!)).toBe(false);
});
