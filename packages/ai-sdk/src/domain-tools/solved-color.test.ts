/**
 * VU3.2 — the three solved colour tools.
 *
 * What matters here is not the arithmetic (that is `color-solver.test.ts`'s job) but the
 * contract around it: the model supplies no numbers, the tools grade only what needs it,
 * and everything that makes a result partial is said in words an editor would use.
 */
import { describe, expect, it } from 'vitest';
import { MaskLayerSchema, parseProject, type Project } from '@framepilot/timeline-schema';
import {
  COLOR_GRADE_PARAMETER_CONTRACTS,
  applyOperation,
  framePlanAt,
  professionalColorEffectId,
  type Operation,
} from '@framepilot/editor-core';
import type { ColorEvidenceEntry, ColorMeasurement } from '../color-evidence.js';
import type { LedgerSnapshot, MeasuredFacts, ShotRecord } from '../ledger.js';
import { operationsForCall } from '../tool-dispatch.js';
import type { ToolContext } from '../tool-context.js';
import { colorSolveNote } from './solved-color.js';

// --- fixtures ---------------------------------------------------------------

function project(): Project {
  return parseProject({
    id: 'solved_color',
    name: 'Solved colour fixture',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'a', path: 'a.mp4', kind: 'video', durationSeconds: 10 },
      { id: 'b', path: 'b.mp4', kind: 'video', durationSeconds: 10 },
      { id: 'c', path: 'c.mp4', kind: 'video', durationSeconds: 10 },
    ],
    timeline: {
      revision: 4,
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: ['a', 'b', 'c'].map((assetId, index) => ({
            id: `shot_${assetId}`,
            assetId,
            trackId: 'v1',
            start: index * 5,
            end: index * 5 + 5,
            sourceStart: 0,
            sourceEnd: 5,
            effects: [],
            keyframes: [],
          })),
        },
        { id: 'audio_1', type: 'audio', clips: [] },
      ],
    },
    transcript: [],
    aiMemory: {},
    history: [],
  });
}

const measured = (lumaMean: number, over: Partial<MeasuredFacts> = {}): MeasuredFacts => ({
  tier0Version: 1,
  luma: { mean: lumaMean, std: 0.1, p10: lumaMean * 0.4, p90: Math.min(1, lumaMean * 1.6) },
  chroma: { uMean: 128, vMean: 128, satMean: 0.3 },
  warmth: 0,
  contrastIdx: Math.min(1, lumaMean * 1.6) - lumaMean * 0.4,
  motion: { si: 40, ti: 8, class: 'static' },
  cutScore: 0.3,
  black: false,
  freeze: false,
  sharpness: 0.8,
  phash: '0000000000000000',
  ...over,
});

const shot = (assetId: string, facts: MeasuredFacts): ShotRecord => ({
  assetId,
  contentHash: 'hash_1',
  shotIndex: 0,
  t0: 0,
  t1: 5,
  keyframeT: 2.5,
  splitOf: false,
  measured: facts,
});

function ledger(entries: Record<string, MeasuredFacts>): LedgerSnapshot {
  const shots = Object.entries(entries).map(([assetId, facts]) => shot(assetId, facts));
  return {
    shots,
    digests: [],
    coverage: { measured: shots.length, labelled: 0, described: 0, total: shots.length },
  };
}

/** A `measure_color` evidence payload, in the shape the host stores it in. */
function measurement(
  clipId: string,
  values: Partial<Record<'luma' | 'red' | 'green' | 'blue' | 'saturation', number>>,
  revision = 4,
): ColorMeasurement {
  const channels = ['luma', 'red', 'green', 'blue', 'saturation'] as const;
  return {
    schemaVersion: 1,
    projectRevision: revision,
    clipId,
    trackId: 'v1',
    startFrame: 0,
    endFrame: 3,
    isolation: 'timeline_composite',
    occlusionFree: true,
    renderSettingsIdentity: 'temporal-evidence:1920x1080@30:captions=true',
    samples: [0, 1, 2].flatMap((frame) =>
      channels.map((channel) => {
        const value = values[channel] ?? 0.25;
        return {
          frame,
          channel,
          min: 0,
          max: 1,
          mean: value,
          p10: value * 0.5,
          p50: value,
          p90: Math.min(1, value * 1.5),
          nearBlackRatio: 0,
          nearWhiteRatio: 0,
        };
      }),
    ),
  };
}

function context(options: {
  ledger?: LedgerSnapshot;
  measurements?: readonly ColorMeasurement[];
}): ToolContext {
  const entries: ColorEvidenceEntry[] = (options.measurements ?? []).map((data) => ({
    source: 'measure_color',
    data,
  }));
  return {
    project: project(),
    projectRevision: 4,
    ...(options.ledger === undefined ? {} : { ledger: options.ledger }),
    evidence: {
      byHandle: () => undefined,
      entries: () => entries,
    },
  };
}

function ops(name: string, args: Record<string, unknown>, ctx: ToolContext) {
  return operationsForCall({ id: 'call_1', name, arguments: args }, ctx);
}

// --- match_color ------------------------------------------------------------

describe('match_color', () => {
  it('grades every target toward the reference and touches nothing else', () => {
    const ctx = context({
      ledger: ledger({ a: measured(0.5), b: measured(0.25), c: measured(0.5) }),
    });
    const built = ops('match_color', { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' }, ctx);
    expect(built).toHaveLength(1);
    const [op] = built as [
      { type: string; clipId: string; effect: { params: Record<string, number> } },
    ];
    expect(op.type).toBe('apply_color_grade');
    expect(op.clipId).toBe('shot_b');
    // Half the reference's brightness is one stop down, so the solve brightens it.
    expect(op.effect.params.exposure).toBeGreaterThan(0);
  });

  it('refuses to accept a grade value from the model at all', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), b: measured(0.25) }) });
    expect(() =>
      ops(
        'match_color',
        { targetClipIds: ['shot_b'], referenceClipId: 'shot_a', exposure: 0.4 },
        ctx,
      ),
    ).toThrow();
  });

  it('refuses when nothing has measured the reference, and names the remedy', () => {
    const ctx = context({ ledger: ledger({ b: measured(0.25) }) });
    expect(() =>
      ops('match_color', { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' }, ctx),
    ).toThrow(/measure_color/);
  });

  it('leaves an unmeasured target alone and says so instead of grading it blind', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), b: measured(0.25) }) });
    const args = { targetClipIds: ['shot_b', 'shot_c'], referenceClipId: 'shot_a' };
    expect(ops('match_color', args, ctx)).toHaveLength(1);
    const note = colorSolveNote('match_color', ctx, args);
    expect(note).toContain('nothing has measured "shot_c", so match_color left it alone');
    expect(note).toContain('then call match_color again');
  });

  it('says the match is partial, and which axes ran out, when the solve clamps', () => {
    // A near-black target against a bright reference asks for far more exposure than the
    // contract allows, so the match cannot be completed and must not be reported as done.
    const ctx = context({
      ledger: ledger({ a: measured(0.9), b: measured(0.066) }),
    });
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    const [op] = ops('match_color', args, ctx) as [{ effect: { params: { exposure: number } } }];
    expect(op.effect.params.exposure).toBe(COLOR_GRADE_PARAMETER_CONTRACTS.exposure.max);
    const note = colorSolveNote('match_color', ctx, args);
    expect(note).toContain('the match is partial');
    expect(note).toContain('exposure');
  });

  it('says when the reading came from the imported footage rather than from the timeline', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), b: measured(0.25) }) });
    const note = colorSolveNote('match_color', ctx, {
      targetClipIds: ['shot_b'],
      referenceClipId: 'shot_a',
    });
    expect(note).toContain('which see the shot ungraded');
    expect(note).toContain('any other grade on the clip was allowed for');
  });

  it('prefers a fresh render measurement over the ledger when the run has one', () => {
    const ctx = context({
      ledger: ledger({ a: measured(0.5), b: measured(0.5) }),
      measurements: [
        measurement('shot_a', { luma: 0.5, red: 0.5, green: 0.5, blue: 0.5, saturation: 0.3 }),
        measurement('shot_b', { luma: 0.25, red: 0.25, green: 0.25, blue: 0.25, saturation: 0.3 }),
      ],
    });
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    // The ledger says the two agree; the render says they do not. The render wins, so a
    // grade IS produced and the "imported footage" caveat is not printed.
    expect(ops('match_color', args, ctx)).toHaveLength(1);
    expect(colorSolveNote('match_color', ctx, args)).not.toContain('imported footage');
  });

  it('adds a second solve onto the grade the shot already carries, when it was measured as rendered', () => {
    // A render reading includes the grade already on the clip, so the solve is what is
    // still missing on top of it. Writing the solve alone threw the first correction away.
    const measurements = [
      measurement('shot_a', { luma: 0.5, red: 0.5, green: 0.5, blue: 0.5, saturation: 0.3 }),
      measurement('shot_b', { luma: 0.25, red: 0.25, green: 0.25, blue: 0.25, saturation: 0.3 }),
    ];
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    const fresh = context({ measurements });
    const alone = ops('match_color', args, fresh)[0] as {
      effect: { id: string; params: Record<string, number> };
    };
    const base = project();
    const graded: Project = {
      ...base,
      timeline: {
        ...base.timeline,
        tracks: base.timeline.tracks.map((track) => ({
          ...track,
          clips: track.clips.map((clip) =>
            clip.id === 'shot_b'
              ? {
                  ...clip,
                  effects: [
                    {
                      id: alone.effect.id,
                      type: 'color_grade',
                      params: { exposure: 0.4, tint: 0.1 },
                      keyframes: [],
                    },
                  ],
                }
              : clip,
          ),
        })),
      },
    };
    const composed = ops('match_color', args, { ...fresh, project: graded })[0] as {
      effect: { params: Record<string, number> };
    };
    expect(composed.effect.params.exposure).toBeCloseTo((alone.effect.params.exposure ?? 0) + 0.4);
    // An axis this solve did not move keeps the value it had.
    expect(composed.effect.params.tint).toBeCloseTo(0.1 + (alone.effect.params.tint ?? 0));
  });

  it('does nothing at all when the target already measures like the reference', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), b: measured(0.5) }) });
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    expect(ops('match_color', args, ctx)).toEqual([]);
    expect(colorSolveNote('match_color', ctx, args)).toContain(
      'already measures the same as the reference',
    );
  });
});

// --- a solve beside the clip's other grades ---------------------------------

/** The fixture with `effects` on `shot_b`. */
function withGradesOnB(
  effects: readonly { id: string; params: Record<string, number> }[],
): Project {
  const base = project();
  return {
    ...base,
    timeline: {
      ...base.timeline,
      tracks: base.timeline.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) =>
          clip.id === 'shot_b'
            ? {
                ...clip,
                effects: effects.map((effect) => ({
                  id: effect.id,
                  type: 'color_grade' as const,
                  params: effect.params,
                  keyframes: [],
                })),
              }
            : clip,
        ),
      })),
    },
  };
}

interface GradeOp {
  type: string;
  clipId: string;
  effect: { id: string; params: Record<string, number> };
}

describe('match_color beside a grade the clip already carries', () => {
  // shot_b is brighter than the reference, so the ledger solve pulls exposure down — the
  // shape of the Nike spot whose agent grade (−0.5…−0.7) plus a −2.0 solve exported black.
  const ledgerCtx = (project?: Project): ToolContext => {
    const ctx = context({ ledger: ledger({ a: measured(0.1), b: measured(0.4) }) });
    return project === undefined ? ctx : { ...ctx, project };
  };
  const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
  const solveAlone = (): Record<string, number> =>
    (ops('match_color', args, ledgerCtx())[0] as GradeOp).effect.params;
  const agentGrade = { exposure: -0.7, contrast: 0.2, highlights: -0.3, tint: 0.15 };

  it('writes the whole-grade solve less what the other grade already draws', () => {
    const alone = solveAlone();
    expect(alone.exposure).toBeLessThan(-1);
    const graded = withGradesOnB([{ id: 'grade_shot_b', params: agentGrade }]);
    const [op] = ops('match_color', args, ledgerCtx(graded)) as [GradeOp];
    expect(op.effect.id).toBe(professionalColorEffectId('shot_b'));
    // e.g. a −2.0 solve beside a −0.7 grade writes −1.3: the two together draw −2.0.
    for (const [axis, value] of Object.entries(alone)) {
      const other = (agentGrade as Record<string, number>)[axis] ?? 0;
      expect(op.effect.params[axis]).toBeCloseTo(value - other, 6);
    }
    // An axis the solve did not move is left to the other grade, not cancelled.
    expect(Object.keys(op.effect.params).sort()).toEqual(Object.keys(alone).sort());
  });

  it("sums every other grade — the Inspector's and the agent's — but not its own primary", () => {
    const alone = solveAlone();
    const graded = withGradesOnB([
      { id: 'shot_b__grade', params: { exposure: -0.2 } },
      { id: professionalColorEffectId('shot_b'), params: { exposure: 3, saturation: 1 } },
      { id: 'grade_shot_b', params: { exposure: -0.5 } },
    ]);
    const [op] = ops('match_color', args, ledgerCtx(graded)) as [GradeOp];
    // The old primary is replaced, never subtracted.
    expect(op.effect.params.exposure).toBeCloseTo((alone.exposure ?? 0) + 0.7, 6);
  });

  it('leaves a mask-limited grade out of the sum: it moves only part of the picture', () => {
    const alone = solveAlone();
    const graded = withGradesOnB([
      { id: 'grade_shot_b', params: { exposure: -0.5 } },
      { id: 'shot_b__grade_2', params: { exposure: -0.6 } },
    ]);
    const maskOn = (enabled: boolean): Project => ({
      ...graded,
      timeline: {
        ...graded.timeline,
        tracks: graded.timeline.tracks.map((track) => ({
          ...track,
          clips: track.clips.map((clip) =>
            clip.id === 'shot_b'
              ? {
                  ...clip,
                  masks: [
                    MaskLayerSchema.parse({
                      id: 'mask_1',
                      kind: 'gradient',
                      shape: 'linear',
                      startX: 960,
                      startY: 540,
                      endX: 960,
                      endY: 1080,
                      enabled,
                      target: { kind: 'effect', effectId: 'shot_b__grade_2' },
                    }),
                  ],
                }
              : clip,
          ),
        })),
      },
    });
    const [limited] = ops('match_color', args, ledgerCtx(maskOn(true))) as [GradeOp];
    // Only the whole-frame grade is allowed for; the masked darken stays a local move on top.
    expect(limited.effect.params.exposure).toBeCloseTo((alone.exposure ?? 0) + 0.5, 6);
    // A disabled mask limits nothing: that grade draws on the whole frame and is summed.
    const [whole] = ops('match_color', args, ledgerCtx(maskOn(false))) as [GradeOp];
    expect(whole.effect.params.exposure).toBeCloseTo((alone.exposure ?? 0) + 1.1, 6);
  });

  it('grades the whole shot when the solved grade itself has been limited to a mask (#159)', () => {
    const primaryId = professionalColorEffectId('shot_b');
    const graded = withGradesOnB([{ id: primaryId, params: { exposure: 0.4 } }]);
    const clipB = graded.timeline.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.id === 'shot_b')!;
    clipB.masks = [
      MaskLayerSchema.parse({
        id: 'mask_1',
        kind: 'ellipse',
        cx: 960,
        cy: 540,
        rx: 200,
        ry: 200,
        target: { kind: 'effect', effectId: primaryId },
      }),
    ];
    const [op] = ops('match_color', args, ledgerCtx(graded)) as [GradeOp];
    expect(op.effect.id).toBe(`${primaryId}_2`);
    expect(op.effect.params).toEqual(solveAlone());
  });

  it('holds the written primary inside the renderer range', () => {
    const graded = withGradesOnB([{ id: 'grade_shot_b', params: { exposure: 4.5 } }]);
    const [op] = ops('match_color', args, ledgerCtx(graded)) as [GradeOp];
    expect(op.effect.params.exposure).toBe(COLOR_GRADE_PARAMETER_CONTRACTS.exposure.min);
  });

  it('writes the solve unchanged on a clip with no other grade', () => {
    const graded = withGradesOnB([
      { id: professionalColorEffectId('shot_b'), params: { exposure: 1.2 } },
    ]);
    const [op] = ops('match_color', args, ledgerCtx(graded)) as [GradeOp];
    expect(op.effect.params).toEqual(solveAlone());
  });

  it('draws grades that sum to the solve, in the frame plan the export follows', () => {
    const alone = solveAlone();
    const graded = withGradesOnB([{ id: 'grade_shot_b', params: agentGrade }]);
    const [op] = ops('match_color', args, ledgerCtx(graded)) as [Operation];
    const timeline = applyOperation(graded.timeline, op);
    const plan = framePlanAt(timeline, graded.assets, 7, { width: 1920, height: 1080 });
    const layer = plan.layers.find((candidate) => candidate.clipId === 'shot_b');
    const drawn: Record<string, number> = {};
    for (const effect of layer?.effects ?? []) {
      if (effect.type !== 'color_grade') continue;
      for (const [axis, value] of Object.entries(effect.params)) {
        if (typeof value === 'number') drawn[axis] = (drawn[axis] ?? 0) + value;
      }
    }
    expect(layer?.effects.filter((effect) => effect.type === 'color_grade')).toHaveLength(2);
    for (const [axis, value] of Object.entries(alone)) {
      expect(drawn[axis]).toBeCloseTo(value, 6);
    }
  });

  it('adds a rendered solve to its own primary only — the render already includes the rest', () => {
    const measurements = [
      measurement('shot_a', { luma: 0.5, red: 0.5, green: 0.5, blue: 0.5, saturation: 0.3 }),
      measurement('shot_b', { luma: 0.25, red: 0.25, green: 0.25, blue: 0.25, saturation: 0.3 }),
    ];
    const fresh = context({ measurements });
    const alone = (ops('match_color', args, fresh)[0] as GradeOp).effect.params;
    const graded = withGradesOnB([
      { id: 'grade_shot_b', params: { exposure: -0.7 } },
      { id: professionalColorEffectId('shot_b'), params: { exposure: 0.4 } },
    ]);
    const [op] = ops('match_color', args, { ...fresh, project: graded }) as [GradeOp];
    expect(op.effect.params.exposure).toBeCloseTo((alone.exposure ?? 0) + 0.4, 6);
  });
});

// --- normalize_exposure -----------------------------------------------------

describe('normalize_exposure', () => {
  it('grades only the outliers and names the clips it left where they were', () => {
    const ctx = context({
      ledger: ledger({ a: measured(0.5), b: measured(0.52), c: measured(0.15) }),
    });
    const args = { trackId: 'v1' };
    const built = ops('normalize_exposure', args, ctx) as { clipId: string }[];
    expect(built.map((op) => op.clipId)).toEqual(['shot_c']);
    const note = colorSolveNote('normalize_exposure', ctx, args);
    expect(note).toContain('within a third of a stop');
    expect(note).toContain('shot_a');
  });

  it('falls back to the median and says so when the named anchor is not measured', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), c: measured(0.15) }) });
    const note = colorSolveNote('normalize_exposure', ctx, { trackId: 'v1', anchor: 'shot_b' });
    expect(note).toContain('not a measured clip on this track');
  });

  it('refuses on a track with no picture rather than grading an audio layer', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    expect(() => ops('normalize_exposure', { trackId: 'audio_1' }, ctx)).toThrow(/audio track/);
  });

  it('names the CLIPS to measure when nothing on the track has been', () => {
    // The old refusal named the tool — "measure_color reads one clip; indexing measures
    // them all" — and the model did not act on it: run `3ed87ff0` asked twice, measured
    // nothing, and fell back to 36 hand-picked apply_color_grade calls carrying identical
    // numbers on every shot. A remedy naming the arguments is a call it can make.
    const ctx = context({ ledger: ledger({}) });
    let thrown: unknown;
    try {
      ops('normalize_exposure', { trackId: 'v1' }, ctx);
    } catch (error) {
      thrown = error;
    }
    const message = (thrown as Error).message;
    expect(message).toMatch(/In one step, call measure_color once for each of "shot_a"/);
    expect(message).toMatch(/then call normalize_exposure again/);
    // Every clip, not four and a count: run `55bf6774` was told "and the other 6 clips",
    // could not issue that without another lookup, and hand-graded ten clips instead.
    for (const id of ['shot_a', 'shot_b', 'shot_c']) expect(message).toContain(`"${id}"`);
    expect(message).not.toMatch(/other \d+ clip/);
    // Indexing is the slowest route to a measurement; the refusal must not lead there.
    expect(message).not.toMatch(/Indexing/);
  });
});

// --- apply_look -------------------------------------------------------------

describe('apply_look', () => {
  it('moves warmth without being handed a temperature value', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    const [op] = ops('apply_look', { clipIds: ['shot_a'], look: 'warmer' }, ctx) as [
      { effect: { params: Record<string, number> } },
    ];
    expect(op.effect.params.temperature).toBeGreaterThan(0);
  });

  it('goes further at strong than at subtle, on the same footage', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    const of = (amount: string) =>
      (
        ops('apply_look', { clipIds: ['shot_a'], look: 'warmer', amount }, ctx) as [
          { effect: { params: Record<string, number> } },
        ]
      )[0].effect.params.temperature ?? 0;
    expect(of('strong')).toBeGreaterThan(of('subtle'));
  });

  it('refuses when neither clipIds nor trackId names the shots', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    expect(() => ops('apply_look', { look: 'warmer' }, ctx)).toThrow(/name the shots/);
  });

  it('rejects a look word that is not one of the eight intents', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    expect(() => ops('apply_look', { clipIds: ['shot_a'], look: 'teal-orange' }, ctx)).toThrow();
  });

  it('skips a clip nothing has measured rather than assuming a baseline', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    const args = { clipIds: ['shot_a', 'shot_b'], look: 'warmer' };
    expect(ops('apply_look', args, ctx)).toHaveLength(1);
    const note = colorSolveNote('apply_look', ctx, args);
    expect(note).toContain('nothing has measured "shot_b", so apply_look left it alone');
    expect(note).toContain('in one step, call measure_color once for each');
    expect(note).not.toContain('"shot_a"');
  });

  it('gives every unmeasured shot ONE remedy, not one sentence per shot', () => {
    // Run `55bf6774`: ten clips, each with its own "measure_color reads it, or wait for
    // indexing", and the next step hand-graded all ten instead.
    const ctx = context({ ledger: ledger({}) });
    const args = { clipIds: ['shot_a', 'shot_b', 'shot_c'], look: 'punchier' };
    expect(ops('apply_look', args, ctx)).toHaveLength(0);
    const note = colorSolveNote('apply_look', ctx, args);
    for (const id of ['shot_a', 'shot_b', 'shot_c']) {
      expect(note.split(`"${id}"`)).toHaveLength(2);
    }
    expect(note.match(/in one step/g)).toHaveLength(1);
    expect(note).toContain('then call apply_look again');
    expect(note).toContain('do not hand-pick apply_color_grade numbers');
    expect(note).not.toMatch(/wait for indexing/);
  });
});

// --- the note ---------------------------------------------------------------

describe('colorSolveNote', () => {
  it('says nothing for a tool it does not speak for', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    expect(colorSolveNote('apply_color_grade', ctx, { clipId: 'shot_a' })).toBe('');
  });
});
