import { describe, expect, it } from 'vitest';
import {
  applyPatch,
  framePlanAt,
  invertPatch,
  validatePatch,
  type Operation,
  type Patch,
} from '@framepilot/editor-core';
import { masksOf, parseProject, type Project } from '@framepilot/timeline-schema';
import { ZodError } from 'zod/v4';
import {
  CANDIDATE_NEEDS_EDITOR_PICK,
  MASKING_TOOLS,
  UnusableMaskingPayloadError,
  createMaskIntent,
  maskingOpsFromMeasurement,
  preflightMaskingCall,
  removeBackgroundIntent,
} from './masking.js';
import type { MaskCandidate } from '../masking/contracts.js';
import {
  USER_NUMBERS_NOT_TYPED,
  maskGeometrySourceOf,
  unsourcedMaskGeometry,
} from '../masking/geometry-provenance.js';
import type { ToolContext } from '../tool-context.js';
import { describeOperation } from '../describe.js';
import { overflowingWords } from '../overlay-fit.js';

const SHA = (seed: string): string => seed.repeat(64).slice(0, 64);

function project(masks: unknown[] = [], effects: unknown[] = []): Project {
  return parseProject({
    id: 'masking_project',
    name: 'Masking fixture',
    version: 1,
    fps: 24,
    resolution: { width: 1920, height: 1080 },
    assets: [
      {
        id: 'asset',
        path: 'shot.mp4',
        kind: 'video',
        durationSeconds: 60,
        media: { width: 1920, height: 1080 },
      },
      { id: 'raw', path: 'raw.mp4', kind: 'video', durationSeconds: 60 },
    ],
    timeline: {
      revision: 3,
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: [
            {
              id: 'shot',
              assetId: 'asset',
              trackId: 'v1',
              start: 0,
              end: 4,
              sourceStart: 1,
              sourceEnd: 5,
              effects,
              ...(masks.length === 0 ? {} : { masks }),
              keyframes: [],
            },
            {
              id: 'unmeasured',
              assetId: 'raw',
              trackId: 'v1',
              start: 4,
              end: 8,
              sourceStart: 0,
              sourceEnd: 4,
              effects: [],
              keyframes: [],
            },
          ],
        },
      ],
    },
    transcript: [],
    aiMemory: {},
    history: [],
  });
}

const ctxOf = (p: Project, userNumbers: number[] = []): ToolContext => ({
  project: p,
  userNumbers,
});

const FACE: MaskCandidate = {
  candidateId: 'f24_ab12cd34',
  label: 'face',
  score: 0.92,
  box: { x: 0.4, y: 0.2, width: 0.1, height: 0.2 },
  sourceTime: 2,
  persistence: 1,
};

const artifact = {
  key: SHA('a'),
  files: [{ name: 'matte.mkv', sha256: SHA('b') }],
  width: 1920,
  height: 1080,
  coverage: { sourceStart: 0, sourceEnd: 6 },
  packId: 'framepilot.smart-mask',
  packVersion: '1.0.0',
  modelDigests: [SHA('c')],
};

const track = {
  artifact: { key: SHA('d'), sha256: SHA('e') },
  method: 'position-scale-rotation' as const,
  referenceSourceTime: 2,
  flagged: [{ start: 3, end: 3.5 }],
  frames: 96,
  worstResidualPx: 1.4,
  engine: 'framepilot.tracking-lite@1.2.0',
};

/** Apply as the orchestrator would: validate, apply, and prove the inverse restores. */
function land(p: Project, operations: Operation[]): Project {
  const patch: Patch = { patchId: 'p' as never, createdBy: 'agent', reason: 'test', operations };
  const validation = validatePatch(p.timeline, patch, {
    assetIds: p.assets.map((a) => a.id),
    fps: p.fps,
  });
  expect(validation.issues).toEqual([]);
  const timeline = applyPatch(p.timeline, patch);
  const restored = applyPatch(timeline, invertPatch(p.timeline, patch));
  // The same comparison `validateProfessionalOperationBatch` makes: content, not revision.
  expect(JSON.parse(JSON.stringify({ ...restored, revision: 0 }))).toEqual(
    JSON.parse(JSON.stringify({ ...p.timeline, revision: 0 })),
  );
  return { ...p, timeline };
}

const clipOf = (p: Project, id = 'shot') =>
  p.timeline.tracks[0]!.clips.find((clip) => clip.id === id)!;
const tool = (name: string) => MASKING_TOOLS.find((spec) => spec.name === name)!;

describe('create_mask from a measurement', () => {
  const args = {
    clipId: 'shot',
    candidateId: FACE.candidateId,
    precision: 'shape',
    purpose: 'hide',
    edge: 'soft',
    track: false,
  };

  it('fits the candidate box as the ellipse a face gets, inverted with a margin for hide', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      args,
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE },
      ctxOf(p),
    );
    const [mask] = masksOf(clipOf(land(p, edit.operations)));
    expect(mask).toMatchObject({ kind: 'ellipse', invert: true });
    if (mask?.kind !== 'ellipse') throw new Error('expected an ellipse');
    expect([mask.cx, mask.cy, mask.rx, mask.ry].map((n) => Math.round(n))).toEqual([
      864, 324, 96, 108,
    ]);
    expect(mask!.expansionPx).toBeGreaterThan(0);
    expect(mask!.featherOuterPx).toBeGreaterThan(0);
    expect(edit.maskId).toBe(mask!.id);
  });

  it('attests every geometry operation to the candidate it came from', () => {
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      args,
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE },
      ctxOf(project()),
    );
    expect(unsourcedMaskGeometry(edit.operations)).toEqual([]);
    const add = edit.operations.find((operation) => operation.type === 'add_mask')!;
    expect(maskGeometrySourceOf(add)).toEqual({ kind: 'candidate', candidateId: FACE.candidateId });
  });

  it('attaches a measured track in the same patch and reports its flagged ranges', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      { ...args, purpose: 'cutout', track: true },
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE, track },
      ctxOf(p),
    );
    const [mask] = masksOf(clipOf(land(p, edit.operations)));
    expect(mask!.tracking).toMatchObject({
      method: 'position-scale-rotation',
      review: { flagged: [{ start: 3, end: 3.5 }] },
    });
    expect(edit.needsReview).toEqual([{ start: 3, end: 3.5 }]);
    expect(edit.trackConfidence).toEqual({ frames: 96, worstResidualPx: 1.4, flaggedCount: 1 });
  });

  it('commits a cut-out through add_matte_mask with the pack flags on the review list', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      { ...args, precision: 'cutout', purpose: 'cutout', edge: 'exact' },
      {
        kind: 'create_mask',
        precision: 'cutout',
        clipId: 'shot',
        candidate: FACE,
        artifact,
        needsReview: [{ start: 1, end: 1.2 }],
        verifiedFrames: 90,
        flaggedFrames: 6,
      },
      ctxOf(p),
    );
    const [mask] = masksOf(clipOf(land(p, edit.operations)));
    expect(mask).toMatchObject({
      kind: 'matte',
      edgeMode: 'sharp',
      artifact: { key: artifact.key },
      prompts: [{ kind: 'candidate', candidateId: FACE.candidateId }],
      review: { flagged: [{ start: 1, end: 1.2 }] },
    });
    expect(edit.needsReview).toHaveLength(1);
  });

  it('limits a grade to the mask for an effect purpose', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      { ...args, purpose: 'effect', effect: 'darken' },
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE },
      ctxOf(p),
    );
    const clip = clipOf(land(p, edit.operations));
    const grade = clip.effects.find((effect) => effect.type === 'color_grade')!;
    expect(grade.params).toMatchObject({ exposure: -0.6 });
    expect(masksOf(clip)[0]!.target).toEqual({ kind: 'effect', effectId: grade.id });
    expect(grade.id).toBe('shot__grade_2');
  });

  it('leaves the Inspector a whole-shot grade of its own, so grading by hand keeps the correction', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      { ...args, purpose: 'effect', effect: 'darken' },
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE },
      ctxOf(p),
    );
    // What the web editor's `setColorGradePatch` sends when the editor moves a grade slider.
    const inspectorEdit = [
      {
        type: 'apply_color_grade',
        clipId: 'shot',
        effect: {
          id: 'shot__grade',
          type: 'color_grade',
          params: { exposure: 0.3 },
          keyframes: [],
        },
      },
    ] as never;
    const clip = clipOf(land(land(p, edit.operations), inspectorEdit));
    const grades = clip.effects.filter((effect) => effect.type === 'color_grade');
    expect(grades.map((grade) => [grade.id, grade.params.exposure])).toEqual([
      ['shot__grade_2', -0.6],
      ['shot__grade', 0.3],
    ]);
    expect(masksOf(clip)[0]!.target).toEqual({ kind: 'effect', effectId: 'shot__grade_2' });
  });

  it('blurs a face with the clip blur, and a second face adds a mask to the same blur (E2E.4)', () => {
    const p = project();
    const first = maskingOpsFromMeasurement(
      'create_mask',
      { ...args, purpose: 'effect', effect: 'blur_to_hide' },
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE },
      ctxOf(p),
    );
    const once = land(p, first.operations);
    const blurs = clipOf(once).effects.filter((effect) => effect.type === 'blur');
    expect(blurs).toEqual([
      { id: 'shot__blur', type: 'blur', params: { amount: 0.04 }, keyframes: [] },
    ]);
    const other: MaskCandidate = {
      ...FACE,
      candidateId: 'f24_ef56ab78',
      box: { x: 0.7, y: 0.2, width: 0.1, height: 0.2 },
    };
    const second = maskingOpsFromMeasurement(
      'create_mask',
      { ...args, candidateId: other.candidateId, purpose: 'effect', effect: 'blur_to_hide' },
      { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: other },
      ctxOf(once),
    );
    const twice = clipOf(land(once, second.operations));
    expect(twice.effects.filter((effect) => effect.type === 'blur')).toHaveLength(1);
    expect(masksOf(twice).map((mask) => mask.target)).toEqual([
      { kind: 'effect', effectId: 'shot__blur' },
      { kind: 'effect', effectId: 'shot__blur' },
    ]);
  });

  it('refuses an unrenderable effect intent, a second grade, and an effect purpose with no effect', () => {
    const measured = { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE };
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        { ...args, purpose: 'effect', effect: 'grade_match_to' },
        measured,
        ctxOf(project()),
      ),
    ).toThrow(/not available yet/);
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        { ...args, purpose: 'effect' },
        measured,
        ctxOf(project()),
      ),
    ).toThrow(/needs an effect/);
  });

  it('never substitutes: a measurement for another clip, candidate or precision is refused', () => {
    const ctx = ctxOf(project());
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        args,
        { kind: 'create_mask', precision: 'shape', clipId: 'other', candidate: FACE },
        ctx,
      ),
    ).toThrow(/does not answer this request/);
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        args,
        {
          kind: 'create_mask',
          precision: 'shape',
          clipId: 'shot',
          candidate: { ...FACE, candidateId: 'p1_zz' },
        },
        ctx,
      ),
    ).toThrow(/different candidate/);
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        args,
        {
          kind: 'create_mask',
          precision: 'shape',
          clipId: 'shot',
          candidate: FACE,
          box: [0, 0, 1, 1],
        },
        ctx,
      ),
    ).toThrow(UnusableMaskingPayloadError);
  });

  it('refuses a path with no measured outline and unmeasured media, each with its remedy', () => {
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        { ...args, shape: 'path' },
        { kind: 'create_mask', precision: 'shape', clipId: 'shot', candidate: FACE },
        ctxOf(project()),
      ),
    ).toThrow(/needs a measured outline/);
    expect(() =>
      maskingOpsFromMeasurement(
        'create_mask',
        { ...args, clipId: 'unmeasured' },
        { kind: 'create_mask', precision: 'shape', clipId: 'unmeasured', candidate: FACE },
        ctxOf(project()),
      ),
    ).toThrow(/Measure this media first/);
  });
});

describe('create_mask arguments', () => {
  const shape = { shape: 'rectangle', x: 0.2, y: 0.1, width: 0.5, height: 0.25 };
  const base = { clipId: 'shot', precision: 'shape', purpose: 'cutout' };

  it('admits a userShape only when the editor typed every number', () => {
    expect(
      createMaskIntent({ ...base, userShape: shape }, { userNumbers: [20, 10, 50, 25] }).userShape,
    ).toEqual(shape);
    expect(() =>
      createMaskIntent({ ...base, userShape: shape }, { userNumbers: [20, 10, 50] }),
    ).toThrow(USER_NUMBERS_NOT_TYPED);
    expect(() => createMaskIntent({ ...base, userShape: shape }, {})).toThrow(
      USER_NUMBERS_NOT_TYPED,
    );
  });

  it('builds the typed shape with a user-number source', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'create_mask',
      { ...base, userShape: shape },
      { kind: 'create_mask', precision: 'shape', clipId: 'shot' },
      ctxOf(p, [20, 10, 50, 25]),
    );
    expect(
      maskGeometrySourceOf(edit.operations.find((operation) => operation.type === 'add_mask')!),
    ).toEqual({ kind: 'user_numbers' });
    expect(masksOf(clipOf(land(p, edit.operations)))[0]).toMatchObject({
      kind: 'rectangle',
      width: 960,
      height: 270,
    });
  });

  it('requires exactly one source, and a candidate for a cut-out', () => {
    expect(() => createMaskIntent(base, {})).toThrow(/needs a candidateId/);
    expect(() =>
      createMaskIntent(
        { ...base, candidateId: 'f1_aa', userShape: shape },
        { userNumbers: [20, 10, 50, 25] },
      ),
    ).toThrow(/not both/);
    expect(() =>
      createMaskIntent(
        { ...base, precision: 'cutout', userShape: shape },
        { userNumbers: [20, 10, 50, 25] },
      ),
    ).toThrow(/needs a candidateId/);
  });

  it('has no argument that carries a coordinate list, and rejects unknown keys', () => {
    expect(() =>
      tool('create_mask').parse({ ...base, candidateId: 'f1_aa', points: [[0, 0]] }),
    ).toThrow(ZodError);
    expect(() =>
      tool('create_mask').parse({ ...base, candidateId: 'f1_aa', bounds: { x: 0 } }),
    ).toThrow(ZodError);
    expect(() => tool('find_mask_targets').parse({ clipId: 'shot' })).toThrow(ZodError);
  });
});

describe('a candidate the editor was asked to choose', () => {
  const pick = 'pick.f24_ab12cd34';
  const base = { clipId: 'shot', candidateId: pick, precision: 'shape', purpose: 'hide' };

  it('is refused until the editor’s own message names it', () => {
    expect(() => createMaskIntent(base, {})).toThrow(CANDIDATE_NEEDS_EDITOR_PICK);
    expect(() => createMaskIntent(base, { userPickedCandidateIds: ['pick.f24_00000000'] })).toThrow(
      CANDIDATE_NEEDS_EDITOR_PICK,
    );
    expect(createMaskIntent(base, { userPickedCandidateIds: [pick] }).candidateId).toBe(pick);
  });

  it('is the same rule for remove_background, and no rule at all for a resolved id', () => {
    expect(() => removeBackgroundIntent({ clipId: 'shot', candidateId: pick }, {})).toThrow(
      CANDIDATE_NEEDS_EDITOR_PICK,
    );
    expect(
      removeBackgroundIntent(
        { clipId: 'shot', candidateId: pick },
        { userPickedCandidateIds: [pick] },
      ).candidateId,
    ).toBe(pick);
    expect(createMaskIntent({ ...base, candidateId: 'f24_ab12cd34' }, {}).candidateId).toBe(
      'f24_ab12cd34',
    );
  });

  it('carries no number, so a repeat is one guard key', () => {
    expect(CANDIDATE_NEEDS_EDITOR_PICK).not.toMatch(/\d/);
  });
});

describe('remove_background and track_mask', () => {
  it('commits the main-subject matte with no candidate prompt', () => {
    const p = project();
    const edit = maskingOpsFromMeasurement(
      'remove_background',
      { clipId: 'shot' },
      {
        kind: 'create_mask',
        precision: 'cutout',
        clipId: 'shot',
        artifact,
        needsReview: [],
        verifiedFrames: 96,
        flaggedFrames: 0,
      },
      ctxOf(p),
    );
    expect(masksOf(clipOf(land(p, edit.operations)))[0]).toMatchObject({
      kind: 'matte',
      prompts: [],
      edgeMode: 'smooth',
      invert: false,
    });
    expect(edit.needsReview).toEqual([]);
  });

  it('tracks an existing mask and refuses a measurement for another one', () => {
    const p = project([{ kind: 'ellipse', id: 'm1', cx: 900, cy: 300, rx: 90, ry: 100 }]);
    const edit = maskingOpsFromMeasurement(
      'track_mask',
      { clipId: 'shot', maskId: 'm1' },
      { kind: 'track_mask', clipId: 'shot', maskId: 'm1', track },
      ctxOf(p),
    );
    expect(masksOf(clipOf(land(p, edit.operations)))[0]!.tracking?.artifact.key).toBe(
      track.artifact.key,
    );
    expect(() =>
      maskingOpsFromMeasurement(
        'track_mask',
        { clipId: 'shot', maskId: 'm1' },
        { kind: 'track_mask', clipId: 'shot', maskId: 'm2', track },
        ctxOf(p),
      ),
    ).toThrow(/different mask/);
    expect(() =>
      maskingOpsFromMeasurement(
        'track_mask',
        { clipId: 'shot', maskId: 'gone' },
        { kind: 'track_mask', clipId: 'shot', maskId: 'gone', track },
        ctxOf(p),
      ),
    ).toThrow(/Call get_masks/);
  });
});

describe('in-process masking tools', () => {
  const ellipse = { kind: 'ellipse', id: 'm1', cx: 900, cy: 300, rx: 90, ry: 100 };
  const matte = { kind: 'matte', id: 'mt', artifact, review: { flagged: [{ start: 1, end: 2 }] } };

  it('refines by intent: a looser, very soft, inverted shape', () => {
    const p = project([ellipse]);
    const ops = tool('refine_mask').buildOps!(
      { clipId: 'shot', maskId: 'm1', edge: 'very_soft', grow: 'looser', invert: true },
      ctxOf(p),
    );
    const [mask] = masksOf(clipOf(land(p, ops as Operation[])));
    expect(mask!.expansionPx).toBeCloseTo(10.8);
    expect(mask!.featherOuterPx).toBeCloseTo(32.4);
    expect(mask!.invert).toBe(true);
  });

  it('refines a matte through its own edge controls, never by re-running', () => {
    const p = project([matte]);
    const ops = tool('refine_mask').buildOps!(
      { clipId: 'shot', maskId: 'mt', edge: 'exact', grow: 'tighter' },
      ctxOf(p),
    );
    expect(masksOf(clipOf(land(p, ops as Operation[])))[0]).toMatchObject({
      edgeMode: 'sharp',
      edgeShiftPx: -10.8,
    });
  });

  it('fixes a shape to the frame through set_mask_space, the Inspector toggle (MK9.4)', () => {
    const p = project([ellipse]);
    const ops = tool('refine_mask').buildOps!(
      { clipId: 'shot', maskId: 'm1', space: 'frame' },
      ctxOf(p),
    ) as Operation[];
    expect(ops).toEqual([{ type: 'set_mask_space', clipId: 'shot', maskId: 'm1', space: 'frame' }]);
    expect(masksOf(clipOf(land(p, ops)))[0]!.space).toBe('frame');
    // Already there: nothing to change.
    expect(() =>
      tool('refine_mask').buildOps!({ clipId: 'shot', maskId: 'm1', space: 'source' }, ctxOf(p)),
    ).toThrow(/nothing to change/);
    // A cut-out follows the picture: the command's own refusal.
    expect(() =>
      tool('refine_mask').buildOps!(
        { clipId: 'shot', maskId: 'mt', space: 'frame' },
        ctxOf(project([matte])),
      ),
    ).toThrow(/follows the picture/);
  });

  it('refuses an empty refinement and an unknown mask', () => {
    const p = project([ellipse]);
    expect(() => tool('refine_mask').buildOps!({ clipId: 'shot', maskId: 'm1' }, ctxOf(p))).toThrow(
      /nothing to change/,
    );
    expect(() =>
      tool('refine_mask').buildOps!({ clipId: 'shot', maskId: 'nope', invert: true }, ctxOf(p)),
    ).toThrow(/Call get_masks/);
  });

  it('reads masks compactly and never says verified', () => {
    const rows = tool('get_masks').read!({ clipId: 'shot' }, ctxOf(project([ellipse, matte]))) as {
      masks: Record<string, unknown>[];
    };
    expect(rows.masks).toEqual([
      expect.objectContaining({
        maskId: 'm1',
        kind: 'ellipse',
        target: 'clip',
        tracked: false,
        review: 'none',
        flaggedCount: 0,
      }),
      expect.objectContaining({
        maskId: 'mt',
        kind: 'matte',
        review: 'needs a look',
        flaggedCount: 1,
      }),
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/verified/i);
  });

  it('says when a cut-out stops short of a transition, and nothing when it does not (#161)', () => {
    // The cut-out was made for source seconds 0-6; the shot shows 1-5 and a dissolve plays past 5.
    const into = (seconds: number, speed: number): Project => {
      const p = project([matte]);
      const [track] = p.timeline.tracks;
      const [shot, next] = track!.clips;
      const end = 4 / speed;
      const dissolve = {
        id: 'unmeasured__in',
        type: 'transition',
        params: { kind: 'cross-dissolve', durationSeconds: seconds, fromClipId: 'shot' },
        keyframes: [],
      };
      const clips = [
        { ...shot!, speed, end },
        { ...next!, start: end, end: end + 4, effects: [dissolve] },
      ];
      return { ...p, timeline: { ...p.timeline, tracks: [{ ...track!, clips }] } };
    };
    const rowOf = (p: Project) =>
      (
        tool('get_masks').read!({ clipId: 'shot' }, ctxOf(p)) as {
          masks: Record<string, unknown>[];
        }
      ).masks[0]!;
    expect(rowOf(into(0.8, 1))).not.toHaveProperty('underTransition');
    expect(rowOf(into(0.8, 4)).underTransition).toMatch(/holds still/);
  });

  it('deletes a mask reversibly', () => {
    const p = project([ellipse]);
    const ops = tool('delete_mask').buildOps!({ clipId: 'shot', maskId: 'm1' }, ctxOf(p));
    expect(masksOf(clipOf(land(p, ops as Operation[])))).toEqual([]);
  });

  describe('masked corrections on a graded shot (#159)', () => {
    const grade = (id: string, params: Record<string, number>) => ({
      id,
      type: 'color_grade',
      params,
      keyframes: [],
    });
    const PRIMARY = grade('grade_shot', { temperature: 0.2 });
    const SKY = grade('shot__grade_2', { exposure: -0.6, highlights: -0.1 });
    const FACE_FIX = grade('shot__grade_3', { exposure: 0.5 });
    const limiting = (id: string, name: string, effectId: string) => ({
      ...ellipse,
      id,
      name,
      target: { kind: 'effect', effectId },
    });
    /** Newest mask on top, as every mask tool leaves them: the sky was made first. */
    const corrected = () =>
      project(
        [limiting('m_face', 'Face', FACE_FIX.id), limiting('m_sky', 'Sky', SKY.id)],
        [PRIMARY, SKY, FACE_FIX],
      );
    const call = (name: string, args: Record<string, unknown>, p: Project) =>
      clipOf(land(p, tool(name).buildOps!({ clipId: 'shot', ...args }, ctxOf(p)) as Operation[]));
    const paramsOf = (p: Project, clip: ReturnType<typeof clipOf>) =>
      framePlanAt(
        { ...p.timeline, tracks: [{ ...p.timeline.tracks[0]!, clips: [clip] }] },
        p.assets,
        1,
        p.resolution,
      ).layers[0]!.effects.map((effect) => effect.params);

    it('takes the correction off with its mask, and a blur with the last mask on it', () => {
      const p = corrected();
      expect(call('delete_mask', { maskId: 'm_sky' }, p).effects).toEqual([PRIMARY, FACE_FIX]);
      const blur = { id: 'shot__blur', type: 'blur', params: { amount: 0.04 }, keyframes: [] };
      const blurred = project([limiting('m_blur', 'Face', blur.id)], [blur]);
      expect(call('delete_mask', { maskId: 'm_blur' }, blurred).effects).toEqual([]);
    });

    it('makes a correction stronger or weaker, and nothing else on the shot', () => {
      const p = corrected();
      const stronger = call('refine_mask', { maskId: 'm_sky', strength: 'stronger' }, p);
      expect(stronger.effects).toEqual([
        PRIMARY,
        { ...SKY, params: { exposure: -0.9, highlights: -0.15 } },
        FACE_FIX,
      ]);
      const weaker = call('refine_mask', { maskId: 'm_face', strength: 'weaker' }, p);
      expect(weaker.effects[2]!.params).toEqual({ exposure: 0.333333 });
    });

    it('refuses a strength the mask has nothing to scale, or that is already at its limit', () => {
      const cutout = project([ellipse]);
      expect(() =>
        tool('refine_mask').buildOps!(
          { clipId: 'shot', maskId: 'm1', strength: 'stronger' },
          ctxOf(cutout),
        ),
      ).toThrow(/limits no effect/);
      const grey = grade('shot__grade_2', { saturation: -1 });
      const full = project([limiting('m', 'Grey', grey.id)], [grey]);
      expect(() =>
        tool('refine_mask').buildOps!(
          { clipId: 'shot', maskId: 'm', strength: 'stronger' },
          ctxOf(full),
        ),
      ).toThrow(/as strong as it goes/);
    });

    it('draws a correction first or last among the corrections, always after the base grade', () => {
      const p = corrected();
      expect(paramsOf(p, clipOf(p))).toEqual([PRIMARY.params, SKY.params, FACE_FIX.params]);
      expect(paramsOf(p, call('refine_mask', { maskId: 'm_sky', order: 'last' }, p))).toEqual([
        PRIMARY.params,
        FACE_FIX.params,
        SKY.params,
      ]);
      expect(paramsOf(p, call('refine_mask', { maskId: 'm_face', order: 'first' }, p))).toEqual([
        PRIMARY.params,
        FACE_FIX.params,
        SKY.params,
      ]);
      expect(() => call('refine_mask', { maskId: 'm_sky', order: 'first' }, p)).toThrow(
        /already drawn first/,
      );
    });

    it('lists what each mask does to the picture and where it draws', () => {
      const rows = tool('get_masks').read!({ clipId: 'shot' }, ctxOf(corrected())) as {
        masks: Record<string, unknown>[];
      };
      expect(rows.masks.map(({ maskId, does, order }) => [maskId, does, order])).toEqual([
        ['m_face', 'grade: exposure +0.5', 2],
        ['m_sky', 'grade: exposure -0.6, highlights -0.1', 1],
      ]);
    });

    it('refuses a fifth correction before the host is asked to measure anything', () => {
      const ids = [2, 3, 4, 5].map((n) => `shot__grade_${String(n)}`);
      const full = project(
        ids.map((id) => limiting(`m_${id}`, 'Mask', id)),
        ids.map((id) => grade(id, { exposure: 0.1 })),
      );
      const effect = (name: string) => () =>
        preflightMaskingCall(
          'create_shape_mask',
          { clipId: 'shot', preset: 'gradient', purpose: 'effect', effect: name },
          ctxOf(full),
        );
      expect(effect('darken')).toThrow(/already has 4 masked corrections/);
      // A blur is not a colour correction, so the cap does not touch it.
      expect(effect('blur_to_hide')).not.toThrow();
    });
  });

  it('puts text behind a subject only once the background is removed', () => {
    expect(() =>
      tool('put_text_behind_subject').buildOps!(
        { clipId: 'shot', text: 'HELLO' },
        ctxOf(project()),
      ),
    ).toThrow(/Remove the background on this clip first/);
    const p = project([matte]);
    const ops = tool('put_text_behind_subject').buildOps!(
      { clipId: 'shot', text: 'HELLO', style: { sizePercent: 20 } },
      ctxOf(p),
    ) as Operation[];
    expect(ops).toEqual([
      expect.objectContaining({
        type: 'add_text_behind_subject',
        text: 'HELLO',
        maskId: 'mt',
        // Fits as asked; the box is widened to the title-safe width so it wraps as it measured.
        style: { fontSizePercent: 20, boxWidthPercent: 92 },
      }),
    ]);
    land(p, ops);
  });

  it('fits a title that would run out of the frame instead of letting it', () => {
    // The 2026-09-23 run: a title at a size wider than the frame ran off both sides.
    const p = project([matte]);
    const ops = tool('put_text_behind_subject').buildOps!(
      { clipId: 'shot', text: 'SUPERCALIFRAGILISTIC', style: { sizePercent: 40 } },
      ctxOf(p),
    ) as Operation[];
    const style = (ops[0] as { style: Record<string, unknown> }).style;
    expect(style.boxWidthPercent).toBe(92);
    expect(style.fontSizePercent).toBeLessThan(40);
    expect(overflowingWords({ text: 'SUPERCALIFRAGILISTIC', ...style }, p.resolution)).toEqual([]);
    land(p, ops);
  });

  it('draws a title in a bundled family, and refuses one the export cannot draw', () => {
    const p = project([matte]);
    const ops = tool('put_text_behind_subject').buildOps!(
      {
        clipId: 'shot',
        text: 'MOTION',
        style: { sizePercent: 18, fontFamily: 'Anton', fontWeight: 400 },
      },
      ctxOf(p),
    ) as Operation[];
    expect((ops[0] as { style: Record<string, unknown> }).style).toMatchObject({
      fontFamily: 'Anton',
      fontWeight: 400,
    });
    land(p, ops);
    expect(() =>
      tool('put_text_behind_subject').buildOps!(
        { clipId: 'shot', text: 'MOTION', style: { fontFamily: 'Comic Sans MS' } },
        ctxOf(p),
      ),
    ).toThrow(ZodError);
  });

  it('holds the title for a moment of the shot, not all of it', () => {
    const p = project([matte]);
    const ops = tool('put_text_behind_subject').buildOps!(
      { clipId: 'shot', text: 'MOTION', start: 1, end: 2.5 },
      ctxOf(p),
    ) as Operation[];
    expect(ops[0]).toMatchObject({ type: 'add_text_behind_subject', start: 1, end: 2.5 });
    const landed = land(p, ops);
    const title = landed.timeline.tracks
      .flatMap((t) => t.clips)
      .find((clip) => clip.effects.some((effect) => effect.type === 'text'));
    expect(title).toMatchObject({ start: 1, end: 2.5 });
  });
});

describe('model-facing text', () => {
  it('carries no varying number in any refusal a guard could key on', () => {
    const p = project();
    const refusals: string[] = [];
    for (const attempt of [
      () => tool('refine_mask').buildOps!({ clipId: 'nope', maskId: 'm', invert: true }, ctxOf(p)),
      () => tool('delete_mask').buildOps!({ clipId: 'shot', maskId: 'm' }, ctxOf(p)),
    ]) {
      try {
        attempt();
      } catch (error) {
        refusals.push((error as Error).message);
      }
    }
    expect(refusals).toHaveLength(2);
    for (const message of refusals) expect(message).not.toMatch(/\d/);
  });
});

describe('follow_subject', () => {
  const tracking = {
    artifact: { key: SHA('d'), sha256: SHA('e') },
    method: 'position',
    referenceSourceTime: 1,
  };
  const tracked = { kind: 'ellipse', id: 'face', cx: 900, cy: 300, rx: 90, ry: 100, tracking };
  const glow = { kind: 'ellipse', id: 'glow', cx: 900, cy: 300, rx: 140, ry: 150 };

  it('lets a second mask reuse the measured track, reversibly, with the track as its source', () => {
    const p = project([tracked, glow]);
    const ops = tool('follow_subject').buildOps!(
      { clipId: 'shot', maskId: 'face', targetClipId: 'shot', targetMaskId: 'glow' },
      ctxOf(p),
    ) as Operation[];
    expect(ops).toEqual([
      {
        type: 'use_track',
        fromClipId: 'shot',
        fromMaskId: 'face',
        to: { clipId: 'shot', maskId: 'glow' },
      },
    ]);
    expect(maskGeometrySourceOf(ops[0]!)).toEqual({
      kind: 'measurement',
      engine: `track:${SHA('d')}`,
    });
    const masks = masksOf(clipOf(land(p, ops)));
    expect(masks.find((mask) => mask.id === 'glow')?.tracking?.artifact.key).toBe(SHA('d'));
  });

  it('refuses a title following a track (MO-14), an untracked source, and a mask following itself', () => {
    const p = project([tracked, glow]);
    const build = tool('follow_subject').buildOps!;
    expect(() =>
      build({ clipId: 'shot', maskId: 'face', targetClipId: 'unmeasured' }, ctxOf(p)),
    ).toThrow(/cannot follow a tracked subject yet, so nothing was changed/);
    expect(() =>
      build(
        { clipId: 'shot', maskId: 'glow', targetClipId: 'shot', targetMaskId: 'face' },
        ctxOf(p),
      ),
    ).toThrow(/Call track_mask for it first/);
    expect(() =>
      build(
        { clipId: 'shot', maskId: 'face', targetClipId: 'shot', targetMaskId: 'face' },
        ctxOf(p),
      ),
    ).toThrow(/cannot follow itself/);
  });
});

describe('create_shape_mask (MK8)', () => {
  const shapeCall = (
    args: Record<string, unknown>,
    p: Project,
    candidate?: MaskCandidate,
    userNumbers: number[] = [],
  ) =>
    maskingOpsFromMeasurement(
      'create_shape_mask',
      { clipId: 'shot', ...args },
      { kind: 'create_shape_mask', clipId: 'shot', ...(candidate ? { candidate } : {}) },
      ctxOf(p, userNumbers),
    );

  it('is live, host-measured, and every analytic preset lands on the frame, attested', () => {
    expect(tool('create_shape_mask').available).toBe(true);
    const p = project();
    const split = shapeCall({ preset: 'split', side: 'right', edge: 'exact' }, p);
    expect(unsourcedMaskGeometry(split.operations)).toEqual([]);
    expect(maskGeometrySourceOf(split.operations[0]!)).toEqual({ kind: 'frame', preset: 'split' });
    expect(masksOf(clipOf(land(p, split.operations)))[0]).toMatchObject({
      kind: 'linear',
      originX: 960,
      originY: 540,
      angle: 90,
      softnessPx: 0,
    });
    expect(split.target).toBeUndefined();
    const band = masksOf(
      clipOf(land(p, shapeCall({ preset: 'mirror', direction: 'vertical' }, p).operations)),
    )[0];
    expect(band).toMatchObject({ kind: 'band', angle: 90, widthPx: 640 });
    expect((band as { softnessPx: number }).softnessPx).toBeGreaterThan(0);
    const gradient = masksOf(
      clipOf(land(p, shapeCall({ preset: 'gradient', side: 'bottom' }, p).operations)),
    )[0];
    expect(gradient).toMatchObject({
      kind: 'gradient',
      shape: 'linear',
      startY: 1080,
      endY: 0,
      featherOuterPx: 0,
    });
    const radial = masksOf(
      clipOf(land(p, shapeCall({ preset: 'radial_gradient' }, p).operations)),
    )[0];
    expect(radial).toMatchObject({ kind: 'gradient', shape: 'radial', startX: 960, startY: 540 });
  });

  it('draws path presets into a subject box and asks for a spot check of that subject', () => {
    const p = project();
    const edit = shapeCall(
      { candidateId: FACE.candidateId, preset: 'star', count: 6, purpose: 'hide' },
      p,
      FACE,
    );
    expect(maskGeometrySourceOf(edit.operations.find((op) => op.type === 'add_mask')!)).toEqual({
      kind: 'candidate',
      candidateId: FACE.candidateId,
    });
    const [star] = masksOf(clipOf(land(p, edit.operations)));
    expect(star).toMatchObject({ kind: 'path', name: 'Star', invert: true });
    if (star?.kind !== 'path') throw new Error('expected a path');
    expect(star.pathKeyframes[0]!.vertexTypes).toHaveLength(12);
    expect(star.pathKeyframes[0]!.sourceTime).toBe(FACE.sourceTime);
    const xs = star.pathKeyframes[0]!.points.filter((_, index) => index % 6 === 0);
    expect(Math.min(...xs)).toBeCloseTo(768, 6);
    expect(Math.max(...xs)).toBeCloseTo(960, 6);
    expect(edit.target).toMatchObject({ label: 'face', purpose: 'hide' });
  });

  it('builds a rounded frame as two masks and limits an effect with a gradient', () => {
    const p = project();
    const frame = shapeCall({ preset: 'rounded_frame' }, p);
    expect(masksOf(clipOf(land(p, frame.operations))).map((mask) => mask.mode)).toEqual([
      'add',
      'subtract',
    ]);
    expect(() => shapeCall({ preset: 'rounded_frame', purpose: 'hide' }, p)).toThrow(
      /already keeps only its border/,
    );
    const sky = shapeCall({ preset: 'gradient', purpose: 'effect', effect: 'darken' }, p);
    const landed = clipOf(land(p, sky.operations));
    expect(landed.effects.map((effect) => effect.type)).toEqual(['color_grade']);
    expect(masksOf(landed)[0]!.target).toEqual({
      kind: 'effect',
      effectId: landed.effects[0]!.id,
    });
  });

  it('stacks a masked grade beside the grade the clip already has, and both are drawn', () => {
    // The captured run: a bottom gradient darkening a clip that already carried the agent's
    // look was refused as "only one grade per clip is rendered" — no longer true (every grade
    // draws, in preview and export), so the masked darken stacks under its own id.
    const look = {
      id: 'grade_shot',
      type: 'color_grade',
      params: { saturation: 0.2 },
      keyframes: [],
    };
    const p = project([], [look]);
    const edit = shapeCall(
      { preset: 'gradient', side: 'bottom', purpose: 'effect', effect: 'darken' },
      p,
    );
    const landed = clipOf(land(p, edit.operations));
    const grades = landed.effects.filter((effect) => effect.type === 'color_grade');
    expect(grades.map((grade) => grade.id)).toEqual(['grade_shot', 'shot__grade_2']);
    expect(grades[0]!.params).toEqual({ saturation: 0.2 });
    expect(grades[1]!.params).toMatchObject({ exposure: -0.6 });
    expect(masksOf(landed)[0]!.target).toEqual({ kind: 'effect', effectId: 'shot__grade_2' });

    const plan = framePlanAt(
      { ...p.timeline, tracks: [{ ...p.timeline.tracks[0]!, clips: [landed] }] },
      p.assets,
      1,
      p.resolution,
    );
    const layer = plan.layers.find((item) => item.clipId === 'shot')!;
    expect(layer.effects).toEqual([
      { type: 'color_grade', params: { saturation: 0.2 } },
      { type: 'color_grade', params: grades[1]!.params },
    ]);
    expect(layer.mask?.layers.map((mask) => mask.target)).toEqual([
      { kind: 'effect', effectId: 'shot__grade_2' },
    ]);

    // A third masked grade takes the next free id; the Inspector's own id is never taken.
    const inspectorGraded = project(
      [],
      [{ id: 'shot__grade', type: 'color_grade', params: { exposure: 0.1 }, keyframes: [] }],
    );
    const again = shapeCall(
      { preset: 'gradient', side: 'top', purpose: 'effect', effect: 'brighten' },
      inspectorGraded,
    );
    const twice = clipOf(land(inspectorGraded, again.operations));
    expect(twice.effects.map((effect) => effect.id)).toEqual(['shot__grade', 'shot__grade_2']);
    expect(twice.effects[0]!.params).toEqual({ exposure: 0.1 });
  });

  it('lays a frame preset out on the part of a cropped clip that is on screen', () => {
    // Harness run 6: a rounded frame on the cliff aerial, cropped to a 9:16 window of its
    // 16:9 source, was laid out on the whole source and blacked out the hook's centre.
    const base = project();
    const cropped = {
      ...base,
      timeline: {
        ...base.timeline,
        tracks: base.timeline.tracks.map((track) => ({
          ...track,
          clips: track.clips.map((clip) =>
            clip.id === 'shot'
              ? { ...clip, crop: { x: 0.4, y: 0, width: 0.3164, height: 1 } }
              : clip,
          ),
        })),
      },
    } as Project;
    const split = masksOf(
      clipOf(land(cropped, shapeCall({ preset: 'split', side: 'right' }, cropped).operations)),
    )[0];
    // The crop spans 768…1375.5 px of the 1920-wide source: the split sits at its centre.
    expect(split).toMatchObject({ kind: 'linear', originY: 540 });
    expect((split as { originX: number }).originX).toBeCloseTo((0.4 + 0.3164 / 2) * 1920, 6);
    const [outer] = masksOf(
      clipOf(land(cropped, shapeCall({ preset: 'rounded_frame' }, cropped).operations)),
    );
    if (outer?.kind !== 'path') throw new Error('expected a path');
    const xs = outer.pathKeyframes[0]!.points.filter((_, index) => index % 6 === 0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0.4 * 1920 - 1e-6);
    expect(Math.max(...xs)).toBeLessThanOrEqual((0.4 + 0.3164) * 1920 + 1e-6);
  });

  it('takes a userBox only with numbers the editor typed, and one placement', () => {
    const p = project();
    const args = { preset: 'heart', userBox: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } };
    expect(() => shapeCall(args, p)).toThrow(USER_NUMBERS_NOT_TYPED);
    const typed = shapeCall(args, p, undefined, [25, 25, 50, 50]);
    expect(maskGeometrySourceOf(typed.operations[0]!)).toEqual({ kind: 'user_numbers' });
    expect(() =>
      shapeCall({ ...args, candidateId: FACE.candidateId }, p, FACE, [25, 25, 50, 50]),
    ).toThrow(/not both/);
    expect(() =>
      maskingOpsFromMeasurement(
        'create_shape_mask',
        { clipId: 'shot', preset: 'heart', candidateId: FACE.candidateId },
        { kind: 'create_shape_mask', clipId: 'shot' },
        ctxOf(p),
      ),
    ).toThrow(/different candidate/);
    expect(() =>
      maskingOpsFromMeasurement(
        'create_shape_mask',
        { clipId: 'shot', preset: 'heart' },
        { kind: 'create_mask', clipId: 'shot' },
        ctxOf(p),
      ),
    ).toThrow(UnusableMaskingPayloadError);
  });
});

describe('mask_with_layer (MK8.2)', () => {
  function withTitle(): Project {
    const p = project();
    return {
      ...p,
      timeline: {
        ...p.timeline,
        tracks: [
          {
            id: 't1',
            type: 'video',
            clips: [
              {
                id: 'title',
                assetId: '__text__',
                trackId: 't1',
                start: 0,
                end: 4,
                sourceStart: 0,
                sourceEnd: 4,
                effects: [{ id: 'tx', type: 'text', params: { text: 'HI' }, keyframes: [] }],
                keyframes: [],
              },
            ],
          },
          ...p.timeline.tracks,
        ],
      },
    } as Project;
  }

  it('uses a title as the clip’s mask through the Mask tab’s own command', () => {
    const p = withTitle();
    const ops = tool('mask_with_layer').buildOps!(
      { clipId: 'shot', sourceClipId: 'title', channel: 'luma' },
      ctxOf(p),
    );
    expect(unsourcedMaskGeometry(ops)).toEqual([]);
    const landed = land(p, ops);
    const shot = landed.timeline.tracks[1]!.clips.find((clip) => clip.id === 'shot')!;
    expect(masksOf(shot)[0]).toMatchObject({
      kind: 'layer',
      source: { kind: 'clip', clipId: 'title' },
      channel: 'luma',
    });
  });

  it('says a title cannot be the masked clip, instead of asking to measure it', () => {
    const p = withTitle();
    expect(() =>
      tool('mask_with_layer').buildOps!({ clipId: 'title', sourceClipId: 'shot' }, ctxOf(p)),
    ).toThrow(/overlay cannot be masked.*FOOTAGE as clipId.*put_text_behind_subject/);
  });

  it('refuses no source, two sources, itself and a loop', () => {
    const p = withTitle();
    const build = tool('mask_with_layer').buildOps!;
    expect(() => build({ clipId: 'shot' }, ctxOf(p))).toThrow(/exactly one source/);
    expect(() =>
      build({ clipId: 'shot', sourceClipId: 'title', sourceTrackId: 't1' }, ctxOf(p)),
    ).toThrow(/exactly one source/);
    expect(() => build({ clipId: 'shot', sourceClipId: 'shot' }, ctxOf(p))).toThrow(
      /own track matte/,
    );
    expect(() => build({ clipId: 'shot', sourceTrackId: 'v1' }, ctxOf(p))).toThrow(/lead back/);
  });
});

describe('style_cutout_edge (MK9.2)', () => {
  const cut = [{ id: 'm', kind: 'ellipse', cx: 960, cy: 540, rx: 300, ry: 400 }];

  it('outlines a cut-out with the catalog look, through the Mask tab’s own operation', () => {
    const p = project(cut);
    const ops = tool('style_cutout_edge').buildOps!(
      { clipId: 'shot', style: 'outline', preset: 'sticker-outline', color: '#ff0080' },
      ctxOf(p),
    );
    expect(ops).toEqual([
      {
        type: 'set_clip_edge_style',
        clipId: 'shot',
        kind: 'stroke',
        params: { widthPx: 20, red: 255, green: 0, blue: 128, opacity: 1 },
      },
    ]);
    const shot = land(p, ops).timeline.tracks[0]!.clips[0]!;
    expect(shot.effects.find((effect) => effect.type === 'edge_style')?.params).toMatchObject({
      kind: 'stroke',
      widthPx: 20,
    });
  });

  it('draws a thin white line unless a width or the sticker look is asked for', () => {
    const width = (args: Record<string, unknown>, p = project(cut)) => {
      const [op] = tool('style_cutout_edge').buildOps!(
        { clipId: 'shot', style: 'outline', ...args },
        ctxOf(p),
      );
      return (op as { params: Record<string, number> }).params;
    };
    expect(width({})).toEqual({ widthPx: 3, red: 255, green: 255, blue: 255, opacity: 1 });
    expect(width({ preset: 'white-outline' }).widthPx).toBe(3);
    expect(width({ preset: 'black-outline' })).toMatchObject({ widthPx: 3, red: 0 });
    expect(width({ width: 2 }).widthPx).toBe(21.5);
    expect(width({ width: 0.5, preset: 'sticker-outline' }).widthPx).toBe(5.5);
    // Stored in source pixels: a 4K source shown on a 1080p frame needs twice as many.
    const base = project(cut);
    const uhd = {
      ...base,
      assets: base.assets.map((asset) =>
        asset.id === 'asset'
          ? { ...asset, media: { ...asset.media, width: 3840, height: 2160 } }
          : asset,
      ),
    } as Project;
    expect(width({}, uhd).widthPx).toBe(6.5);
    expect(() =>
      tool('style_cutout_edge').buildOps!({ clipId: 'shot', style: 'glow', width: 1 }, ctxOf(base)),
    ).toThrow(/width is for an outline/);
  });

  it('says what it drew, and what it took off', () => {
    const p = project(cut);
    const [op] = tool('style_cutout_edge').buildOps!(
      { clipId: 'shot', style: 'outline' },
      ctxOf(p),
    );
    expect(describeOperation(op!)).toMatchObject({ detail: 'outline 3 px' });
    expect(
      describeOperation({
        type: 'set_clip_edge_style',
        clipId: 'shot',
        kind: 'shadow',
        params: null,
      }),
    ).toMatchObject({ detail: 'shadow removed' });
  });

  it('defaults to the first look of the style and removes one that is there', () => {
    const p = project(cut);
    const build = tool('style_cutout_edge').buildOps!;
    const [shadow] = build({ clipId: 'shot', style: 'shadow' }, ctxOf(p));
    expect(shadow).toMatchObject({ kind: 'shadow', params: { offsetXPx: 12, softnessPx: 16 } });
    const styled = land(p, [shadow!]);
    expect(build({ clipId: 'shot', style: 'shadow', remove: true }, ctxOf(styled))).toEqual([
      { type: 'set_clip_edge_style', clipId: 'shot', kind: 'shadow', params: null },
    ]);
  });

  it('refuses a clip with nothing cut out, a preset of another style, and a missing style', () => {
    const build = tool('style_cutout_edge').buildOps!;
    expect(() => build({ clipId: 'shot', style: 'glow' }, ctxOf(project()))).toThrow(
      /no cut-out to style/,
    );
    expect(() =>
      build({ clipId: 'shot', style: 'glow', preset: 'drop-shadow' }, ctxOf(project(cut))),
    ).toThrow(/is not a glow/);
    expect(() =>
      build({ clipId: 'shot', style: 'glow', remove: true }, ctxOf(project(cut))),
    ).toThrow(/no glow to remove/);
  });

  it('styles a sticker or a title with no mask: its own alpha is the cut-out (EL2b)', () => {
    const graphics = parseProject({
      id: 'graphics',
      name: 'Graphics',
      version: 1,
      fps: 24,
      resolution: { width: 1920, height: 1080 },
      assets: [
        {
          id: 'fire',
          path: 'elements/fire.webp',
          kind: 'image',
          media: { width: 318, height: 318 },
        },
      ],
      timeline: {
        revision: 1,
        tracks: [
          {
            id: 'o1',
            type: 'overlay',
            clips: [
              {
                id: 'sticker',
                assetId: 'fire',
                trackId: 'o1',
                start: 0,
                end: 3,
                sourceStart: 0,
                sourceEnd: 3,
                effects: [],
                keyframes: [],
              },
              {
                id: 'title',
                assetId: '__text__',
                trackId: 'o1',
                start: 3,
                end: 6,
                sourceStart: 0,
                sourceEnd: 3,
                effects: [
                  { id: 'title__text', type: 'text', params: { text: 'Hi' }, keyframes: [] },
                ],
                keyframes: [],
              },
            ],
          },
        ],
      },
      transcript: [],
      aiMemory: {},
      history: [],
    });
    const build = tool('style_cutout_edge').buildOps!;
    for (const clipId of ['sticker', 'title']) {
      expect(build({ clipId, style: 'outline' }, ctxOf(graphics))).toMatchObject([
        { type: 'set_clip_edge_style', clipId, kind: 'stroke' },
      ]);
    }
  });
});
