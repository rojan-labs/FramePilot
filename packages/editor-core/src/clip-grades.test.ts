/**
 * A clip's grading model (#159): one unmasked primary, then its masked corrections in mask order.
 */
import { describe, expect, it } from 'vitest';
import {
  MaskLayerSchema,
  masksOf,
  type Asset,
  type Clip,
  type Effect,
  type Timeline,
} from '@framepilot/timeline-schema';
import { framePlanAt } from './frame-plan.js';
import { MAX_MASKED_CORRECTIONS, primaryGradeId, primaryGrades } from './clip-grades.js';
import { compileColorCommand } from './color-commands.js';
import { compileMaskCommand, type MaskCommand } from './mask-commands.js';
import { applyOperation, type Operation } from './operations.js';
import { applyPatch, invertPatch, type Patch } from './patch.js';
import { validatePatch } from './validator.js';

const FRAME = { width: 1920, height: 1080 };
const ASSETS = ['a1', 'a2'].map(
  (id) => ({ id, path: `${id}.mp4`, kind: 'video', media: { ...FRAME } }) as unknown as Asset,
);

const grade = (id: string, params: Record<string, number>): Effect => ({
  id,
  type: 'color_grade',
  params,
  keyframes: [],
});

const limits = (id: string, effectId: string, enabled = true) =>
  MaskLayerSchema.parse({
    id,
    kind: 'ellipse',
    enabled,
    cx: 960,
    cy: 400,
    rx: 200,
    ry: 260,
    target: { kind: 'effect', effectId },
  });

const PRIMARY = grade('color__c1__primary', { temperature: 0.2 });
const SKY = grade('c1__grade_2', { exposure: -0.6 });
const FACE = grade('c1__grade_3', { exposure: 0.5 });

const clip = (id: string, over: Partial<Clip> = {}): Clip =>
  ({
    id,
    assetId: 'a1',
    trackId: 'v1',
    start: 0,
    end: 4,
    sourceStart: 0,
    sourceEnd: 4,
    effects: [],
    keyframes: [],
    ...over,
  }) as Clip;

const timelineOf = (...clips: Clip[]): Timeline =>
  ({ revision: 0, tracks: [{ id: 'v1', type: 'video', clips }] }) as unknown as Timeline;

/** Warm base, darkened sky, brightened face: new masks go on top, so the sky is lower. */
const gradedShot = (over: Partial<Clip> = {}): Clip =>
  clip('c1', {
    effects: [PRIMARY, SKY, FACE],
    masks: [limits('m_face', FACE.id), limits('m_sky', SKY.id)],
    ...over,
  });

const first = (timeline: Timeline): Clip => timeline.tracks[0]!.clips[0]!;
const drawn = (timeline: Timeline, at = 1): unknown[] =>
  framePlanAt(timeline, ASSETS, at, FRAME).layers[0]!.effects.map((effect) => effect.params);

type Loose = MaskCommand extends infer C
  ? C extends MaskCommand
    ? Omit<C, 'timelineRevision'>
    : never
  : never;
const compile = (timeline: Timeline, command: Loose) =>
  compileMaskCommand({
    timeline,
    assets: ASSETS,
    command: { ...command, timelineRevision: timeline.revision ?? 0 } as MaskCommand,
  });
function run(timeline: Timeline, command: Loose): Timeline {
  const compiled = compile(timeline, command);
  if (compiled.status === 'rejected') throw new Error(compiled.detail);
  const after = applyPatch(timeline, compiled.patch);
  expect(applyPatch(after, compiled.inversePatch)).toEqual(
    expect.objectContaining({ tracks: timeline.tracks }),
  );
  return after;
}

describe('the order grades draw in', () => {
  it('draws the primary first when it was written after the corrections', () => {
    // What a re-solve does: `apply_color_grade` puts the grade it replaces last on the clip.
    const resolved = applyOperation(timelineOf(gradedShot()), {
      type: 'apply_color_grade',
      clipId: 'c1',
      effect: grade(PRIMARY.id, { temperature: 0.3 }),
    });
    expect(drawn(resolved)).toEqual([{ temperature: 0.3 }, { exposure: -0.6 }, { exposure: 0.5 }]);
  });

  it('draws corrections from the bottom of the mask list up, so reordering masks reorders them', () => {
    const before = timelineOf(gradedShot());
    expect(drawn(before)).toEqual([{ temperature: 0.2 }, { exposure: -0.6 }, { exposure: 0.5 }]);
    const after = run(before, {
      type: 'reorder_masks',
      clipId: 'c1',
      maskIds: ['m_sky', 'm_face'],
    });
    expect(drawn(after)).toEqual([{ temperature: 0.2 }, { exposure: 0.5 }, { exposure: -0.6 }]);
  });

  it('keeps every correction and its mask on both halves of a split', () => {
    const after = applyOperation(timelineOf(gradedShot()), {
      type: 'split_clip',
      clipId: 'c1',
      at: 2,
    } as Operation);
    expect(after.tracks[0]!.clips).toHaveLength(2);
    for (const at of [1, 3]) {
      expect(drawn(after, at)).toEqual([
        { temperature: 0.2 },
        { exposure: -0.6 },
        { exposure: 0.5 },
      ]);
    }
    for (const half of after.tracks[0]!.clips) expect(masksOf(half)).toHaveLength(2);
  });
});

describe('the primary', () => {
  it('is every grade no mask limits, and never takes the id of a masked one', () => {
    const masked = clip('c1', { effects: [PRIMARY], masks: [limits('m', PRIMARY.id)] });
    expect(primaryGrades(gradedShot())).toEqual([PRIMARY]);
    expect(primaryGrades(masked)).toEqual([]);
    expect(primaryGradeId(clip('c1'), PRIMARY.id)).toBe('color__c1__primary');
    expect(primaryGradeId(masked, PRIMARY.id)).toBe('color__c1__primary_2');
  });

  it('is what a shot correction writes, when the solved grade itself has been masked', () => {
    const before = timelineOf(
      clip('c1', { effects: [PRIMARY], masks: [limits('m', PRIMARY.id)] }),
    );
    const compiled = compileColorCommand({
      timeline: before,
      assets: ASSETS,
      command: {
        type: 'correct_shot',
        timelineRevision: 0,
        clipId: 'c1',
        adjustments: { exposure: 0.3 },
      },
    });
    if (compiled.status !== 'compiled') throw new Error(compiled.detail);
    expect(drawn(applyPatch(before, compiled.patch))).toEqual([
      { exposure: 0.3 },
      { temperature: 0.2 },
    ]);
  });
});

describe('remove_clip_effect', () => {
  const patchOf = (effectId: string): Patch => ({
    patchId: 'remove' as Patch['patchId'],
    createdBy: 'user',
    reason: 'remove a correction',
    operations: [{ type: 'remove_clip_effect', clipId: 'c1', effectId }],
  });

  it('takes a correction and the masks that limited it, and undoes to the exact clip', () => {
    const before = timelineOf(gradedShot());
    const patch = patchOf(SKY.id);
    expect(validatePatch(before, patch).valid).toBe(true);
    const after = applyPatch(before, patch);
    expect(first(after).effects).toEqual([PRIMARY, FACE]);
    expect(masksOf(first(after)).map((mask) => mask.id)).toEqual(['m_face']);
    expect(applyPatch(after, invertPatch(before, patch)).tracks).toEqual(before.tracks);
  });

  it('refuses an effect the clip does not carry, and one that is not a picture effect', () => {
    const before = timelineOf(
      gradedShot({
        effects: [{ id: 'gain', type: 'audio_gain', params: { gainDb: -3 }, keyframes: [] }],
        masks: [],
      }),
    );
    expect(() => applyPatch(before, patchOf('nope'))).toThrow(/nope/);
    expect(() => applyPatch(before, patchOf('gain'))).toThrow(/audio_gain/);
  });
});

describe('removing the mask of a correction', () => {
  const removeSky: Loose = { type: 'remove_mask', clipId: 'c1', maskId: 'm_sky' };

  it('takes the correction with it, so the darkening never spreads to the whole shot', () => {
    const after = run(timelineOf(gradedShot()), removeSky);
    expect(first(after).effects).toEqual([PRIMARY, FACE]);
    expect(masksOf(first(after)).map((mask) => mask.id)).toEqual(['m_face']);
  });

  it('keeps the correction while another mask still limits it', () => {
    const two = gradedShot({
      effects: [PRIMARY, SKY],
      masks: [limits('m_sky', SKY.id), limits('m_more_sky', SKY.id)],
    });
    expect(first(run(timelineOf(two), removeSky)).effects).toEqual([PRIMARY, SKY]);
  });

  it('gives a masked grade back to the whole shot when the shot has no other', () => {
    // "Add mask" on the clip's own grade, then deleting that mask, returns to where it started.
    const own = gradedShot({ effects: [SKY], masks: [limits('m_sky', SKY.id)] });
    expect(first(run(timelineOf(own), removeSky)).effects).toEqual([SKY]);
    const discarded = run(timelineOf(own), { ...removeSky, discardEffect: true } as Loose);
    expect(first(discarded).effects).toEqual([]);
  });
});

describe('the cap on masked corrections', () => {
  const full = (extra: Effect[] = []): Clip => {
    const corrections = Array.from({ length: MAX_MASKED_CORRECTIONS }, (_, index) =>
      grade(`fix_${String(index)}`, { exposure: 0.1 }),
    );
    return clip('c1', {
      effects: [PRIMARY, ...corrections, ...extra],
      masks: corrections.map((item, index) => limits(`m_${String(index)}`, item.id)),
    });
  };
  const draw = (effectId: string): Loose => ({
    type: 'draw_mask',
    clipId: 'c1',
    sourceTime: 0,
    geometry: { kind: 'ellipse', cx: 9, cy: 9, rx: 5, ry: 5, rotation: 0 },
    target: { kind: 'effect', effectId },
  });

  it('is four, and says so when a fifth is drawn', () => {
    expect(MAX_MASKED_CORRECTIONS).toBe(4);
    const refused = compile(timelineOf(full([grade('fifth', { exposure: 0.1 })])), draw('fifth'));
    expect(refused).toMatchObject({ status: 'rejected', code: 'too_many_corrections' });
    expect(refused.status === 'rejected' && refused.detail).toBe(
      'This shot already has 4 masked corrections, the most a shot can have. ' +
        'Change or remove one of them first.',
    );
  });

  it('still lets a second mask limit a correction the shot already has', () => {
    expect(compile(timelineOf(full()), draw('fix_0')).status).toBe('compiled');
  });
});

describe('pasting a mask that limits a grade', () => {
  it('brings the correction along under an id of the new clip', () => {
    const target = clip('c2', { assetId: 'a2', start: 4, end: 8, effects: [grade('look', {})] });
    const after = run(timelineOf(gradedShot(), target), {
      type: 'paste_masks',
      clipId: 'c2',
      clipboard: {
        assetId: 'a1',
        ...FRAME,
        sourceStart: 0,
        masks: [limits('m_sky', SKY.id)],
        effects: [SKY],
      },
    });
    const pasted = after.tracks[0]!.clips[1]!;
    expect(pasted.effects).toEqual([grade('look', {}), { ...SKY, id: 'c2__grade_2' }]);
    expect(masksOf(pasted)[0]!.target).toEqual({ kind: 'effect', effectId: 'c2__grade_2' });
  });
});
