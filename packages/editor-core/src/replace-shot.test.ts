/** A replace edit keeps what was done to the shot, and says goodbye to what traced the old picture. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Asset, Clip, MaskLayer, Timeline } from '@framepilot/timeline-schema';
import { MaskLayerSchema, masksOf } from '@framepilot/timeline-schema';
import type { DisplaySize } from './mask-geometry.js';
import type { Operation } from './operations.js';
import { applyPatch } from './patch.js';
import {
  compileEditorCommand,
  type EditorCommandCompileResult,
  type EditorCommandRejectionCode,
} from './professional-commands.js';

const SOUND = [0.4, 0.8];
const video = (id: string, width: number, height: number, peaks: number[] | null = SOUND): Asset =>
  ({
    id,
    path: `${id}.mp4`,
    kind: 'video',
    durationSeconds: 12,
    media: { width, height, peaks },
  }) as Asset;

const ASSETS: Asset[] = [
  video('old', 1920, 1080),
  video('new', 1920, 1080),
  video('uhd', 3840, 2160),
  video('tall', 1080, 1920),
  video('mute_old', 1920, 1080, null),
  { id: 'photo', path: 'p.jpg', kind: 'image', media: { width: 1920, height: 1080 } } as Asset,
  { id: 'bed', path: 'bed.wav', kind: 'audio', durationSeconds: 60 } as Asset,
];

const GRADE = {
  id: 'shot__grade',
  type: 'color_grade',
  params: { exposure: -0.08 },
  keyframes: [],
};
const DIGEST = 'a'.repeat(64);

const mask = (input: Record<string, unknown>): MaskLayer => MaskLayerSchema.parse(input);
const matte = mask({
  id: 'person',
  kind: 'matte',
  artifact: {
    key: DIGEST,
    files: [{ name: 'matte.mkv', sha256: DIGEST }],
    width: 1920,
    height: 1080,
    coverage: { sourceStart: 0, sourceEnd: 12 },
    packId: 'p',
    packVersion: '1',
    modelDigests: [DIGEST],
  },
});
const TRACKING = {
  artifact: { key: DIGEST, sha256: DIGEST },
  method: 'position',
  referenceSourceTime: 3,
};

function timeline(shot: Partial<Clip> = {}): Timeline {
  const clip = (id: string, assetId: string, start: number, end: number): Clip => ({
    id,
    assetId,
    trackId: 'v1',
    start,
    end,
    sourceStart: 2,
    sourceEnd: 2 + end - start,
    effects: [],
    keyframes: [],
  });
  return {
    revision: 4,
    tracks: [
      {
        id: 'v1',
        type: 'video',
        clips: [
          clip('before', 'old', 0, 4),
          { ...clip('shot', 'old', 4, 6), ...shot },
          clip('after', 'old', 6, 9),
        ],
      },
    ],
  };
}

function compile(
  base: Timeline,
  assetId: string,
  sourceSeconds = 1,
  frame = { width: 1920, height: 1080 },
): EditorCommandCompileResult {
  return compileEditorCommand({
    timeline: base,
    assets: ASSETS,
    sequenceRate: { numerator: 30, denominator: 1 },
    frame,
    command: {
      type: 'replace_edit',
      timelineRevision: base.revision,
      clipId: 'shot',
      assetId,
      sourceIn: {
        domain: 'source',
        frame: sourceSeconds * 1000,
        rate: { numerator: 1000, denominator: 1 },
      },
    },
  });
}

/** Replace the shot, prove undo lands on the exact project, and hand back the new shot. */
function replaced(
  base: Timeline,
  assetId: string,
  sourceSeconds?: number,
  frame?: { width: number; height: number },
): Clip {
  const result = compile(base, assetId, sourceSeconds, frame);
  if (result.status === 'rejected') throw new Error(result.detail);
  const edited = applyPatch(base, result.patch);
  const undone = applyPatch(edited, result.inversePatch);
  expect({ ...undone, revision: base.revision }).toEqual(base);
  expect(edited.tracks[0]!.clips.filter(({ id }) => id !== 'shot')).toEqual(
    base.tracks[0]!.clips.filter(({ id }) => id !== 'shot'),
  );
  return edited.tracks[0]!.clips.find(({ id }) => id === 'shot')!;
}

const refusedWith = (result: EditorCommandCompileResult): [EditorCommandRejectionCode, string] => {
  if (result.status !== 'rejected') throw new Error('expected a refusal');
  return [result.code, result.detail];
};

describe('replacing the footage of a shot', () => {
  it('keeps the place, length, speed, grade, crop, animation and transition of the shot', () => {
    const treated: Partial<Clip> = {
      speed: 1.5,
      sourceStart: 2,
      sourceEnd: 5,
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      effects: [
        GRADE,
        {
          id: 'in',
          type: 'transition',
          params: { kind: 'crossfade', durationSeconds: 0.4, fromClipId: 'before' },
          keyframes: [],
        },
      ],
      keyframes: [{ id: 'k', property: 'scale', time: 0, value: 1.1, easing: 'linear' }],
    };
    const base = timeline(treated);
    const shot = base.tracks[0]!.clips[1]!;
    expect(replaced(base, 'new', 1)).toEqual({
      ...shot,
      assetId: 'new',
      sourceStart: 1,
      sourceEnd: 4,
    });
  });

  it('keeps crop fractions when the new file is only a bigger picture of the same shape', () => {
    const crop = { x: 0.3, y: 0, width: 0.316406, height: 1 };
    expect(replaced(timeline({ crop }), 'uhd').crop).toEqual(crop);
  });

  it('gives a differently shaped file the same shape of window, as tight, so no bars appear', () => {
    // A 16:9 window at half the picture, put on a 9:16 file: 16:9 again, half as wide as fits.
    const shot = replaced(timeline({ crop: { x: 0.25, y: 0, width: 0.5, height: 0.5 } }), 'tall');
    const { x, y, width, height } = shot.crop!;
    expect((1080 * width) / (1920 * height)).toBeCloseTo(16 / 9, 3);
    expect(width).toBeCloseTo(0.5, 5);
    expect([x + width / 2, y + height / 2]).toEqual([
      expect.closeTo(0.5, 4),
      expect.closeTo(0.25, 4),
    ]);
  });

  it('compiles to the operations the engine renders in test_render_replace_shot.py', () => {
    const { project, replace, operations } = JSON.parse(
      readFileSync(new URL('../../../tests/fixtures/replace-shot.json', import.meta.url), 'utf8'),
    ) as {
      project: { timeline: Timeline; assets: Asset[]; resolution: DisplaySize };
      replace: { clipId: string; assetId: string; sourceStart: number };
      operations: Operation[];
    };
    const result = compileEditorCommand({
      timeline: project.timeline,
      assets: project.assets,
      sequenceRate: { numerator: 30, denominator: 1 },
      frame: project.resolution,
      command: {
        type: 'replace_edit',
        timelineRevision: 0,
        clipId: replace.clipId,
        assetId: replace.assetId,
        sourceIn: {
          domain: 'source',
          frame: replace.sourceStart * 1000,
          rate: { numerator: 1000, denominator: 1 },
        },
      },
    });
    if (result.status === 'rejected') throw new Error(result.detail);
    expect(result.patch.operations).toEqual(operations);
  });

  it('fills the frame when the old shot filled it, and leaves a fitted one whole', () => {
    expect(replaced(timeline(), 'tall').crop).toMatchObject({ width: 1 });
    const portrait = { width: 1080, height: 1920 };
    expect(replaced(timeline(), 'tall', 1, portrait).crop).toBeUndefined();
  });

  it('removes a cut-out and a tracked mask, with the blur only the tracked one limited', () => {
    const face = mask({
      id: 'face',
      kind: 'ellipse',
      cx: 960,
      cy: 540,
      rx: 100,
      ry: 100,
      tracking: TRACKING,
      target: { kind: 'effect', effectId: 'hide' },
    });
    const shot = replaced(
      timeline({
        masks: [matte, face],
        effects: [GRADE, { id: 'hide', type: 'blur', params: { amount: 0.4 }, keyframes: [] }],
      }),
      'new',
    );
    expect(masksOf(shot)).toEqual([]);
    expect(shot.effects).toEqual([GRADE]);
  });

  it('keeps a drawn mask at the same spot and moment, in the new picture’s pixels', () => {
    const vignette = mask({
      id: 'vig',
      kind: 'ellipse',
      cx: 960,
      cy: 540,
      rx: 400,
      ry: 200,
      target: { kind: 'effect', effectId: GRADE.id },
      keyframes: [{ id: 'm', sourceTime: 3, property: 'cx', value: 480 }],
    });
    const shot = replaced(timeline({ masks: [vignette], effects: [GRADE] }), 'uhd', 5);
    expect(masksOf(shot)).toMatchObject([
      { id: 'vig', cx: 1920, cy: 1080, rx: 800, ry: 400, target: vignette.target },
    ]);
    // One second into the shot before, one second into it now.
    expect(masksOf(shot)[0]!.keyframes).toMatchObject([{ sourceTime: 6, value: 960 }]);
  });

  it('leaves masks alone when the same file is only read from another second', () => {
    const shot = replaced(timeline({ masks: [matte] }), 'old', 7);
    expect([shot.sourceStart, shot.sourceEnd, masksOf(shot)]).toEqual([7, 9, [matte]]);
  });

  it('keeps a silent shot silent, and leaves a heard one heard', () => {
    const muted = (clip: Clip) =>
      clip.effects.some(({ type, params }) => type === 'audio_gain' && params.muted === true);
    expect(muted(replaced(timeline({ assetId: 'mute_old' }), 'new'))).toBe(true);
    expect(muted(replaced(timeline(), 'new'))).toBe(false);
    expect(muted(replaced(timeline({ assetId: 'mute_old' }), 'photo'))).toBe(false);
  });

  it('only changes the file of a clip that is the sound of a video', () => {
    const base = timeline({ assetId: 'mute_old' });
    const track = { ...base.tracks[0]!, type: 'audio' as const };
    const result = compile({ ...base, tracks: [track] }, 'tall');
    if (result.status === 'rejected') throw new Error(result.detail);
    expect(result.patch.operations.map(({ type }) => type)).toEqual(['set_clip_media']);
  });

  it('takes a still, which has one frame and no length', () => {
    expect(replaced(timeline(), 'photo', 5)).toMatchObject({ sourceStart: 0, sourceEnd: 2 });
  });

  it('refuses what cannot stand there, in words that say what would', () => {
    expect(refusedWith(compile(timeline(), 'new', 11))).toEqual([
      'source_range_out_of_bounds',
      'This shot plays 2.000s of source and "new" is 12.000s long, so it can start no later than 10.000s.',
    ]);
    expect(refusedWith(compile(timeline(), 'bed'))[0]).toBe('wrong_media_kind');
    expect(refusedWith(compile(timeline({ assetId: '__text__' }), 'new'))[0]).toBe(
      'wrong_media_kind',
    );
    expect(refusedWith(compile(timeline(), 'old', 2))[0]).toBe('no_op');
  });
});
