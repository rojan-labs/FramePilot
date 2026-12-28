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
  professionalColorEffectId,
} from '@framepilot/editor-core';
import type { LedgerSnapshot, MeasuredFacts, ShotRecord } from '../ledger.js';
import { operationsForCall } from '../tool-dispatch.js';
import type { ToolContext } from '../tool-context.js';
import type { ScreenReading } from './color-check.js';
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

/** What a render of a neutral shot at this ledger brightness measures. */
const onScreen = (lumaMean: number, over: Partial<MeasuredFacts> = {}): ScreenReading => {
  const { luma, chroma, warmth, contrastIdx } = measured(lumaMean, over);
  return { measurement: { luma, chroma, warmth, contrastIdx } };
};

function context(options: {
  ledger?: LedgerSnapshot;
  /** Readings by clip. Given at all, the host could render; a clip left out could not be. */
  onScreen?: Readonly<Record<string, ScreenReading>>;
  project?: Project;
}): ToolContext {
  return {
    project: options.project ?? project(),
    projectRevision: 4,
    ...(options.ledger === undefined ? {} : { ledger: options.ledger }),
    ...(options.onScreen === undefined
      ? {}
      : { colorOnScreen: new Map(Object.entries(options.onScreen)) }),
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

  it('refuses when the reference could not be rendered, and sends nobody off to measure it', () => {
    const ctx = context({ ledger: ledger({ b: measured(0.25) }), onScreen: {} });
    const call = (): unknown =>
      ops('match_color', { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' }, ctx);
    expect(call).toThrow(/"shot_a" could not be rendered, so nothing could be measured/);
    expect(call).not.toThrow(/measure_color/);
  });

  it('leaves a target it could not measure alone and says so instead of grading it blind', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), b: measured(0.25) }) });
    const args = { targetClipIds: ['shot_b', 'shot_c'], referenceClipId: 'shot_a' };
    expect(ops('match_color', args, ctx)).toHaveLength(1);
    const note = colorSolveNote('match_color', ctx, args);
    expect(note).toContain('"shot_c" could not be rendered, so nothing could be measured');
    expect(note).not.toContain('measure_color');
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

  it('says when a shot was solved from its imported footage rather than from the screen', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5), b: measured(0.25) }) });
    const note = colorSolveNote('match_color', ctx, {
      targetClipIds: ['shot_b'],
      referenceClipId: 'shot_a',
    });
    expect(note).toContain('"shot_b" could not be rendered and was solved from the imported');
    expect(note).toContain('nothing has verified where it landed');
  });

  it('solves from the screen, not from the imported footage, when it has both', () => {
    const ctx = context({
      ledger: ledger({ a: measured(0.5), b: measured(0.5) }),
      onScreen: { shot_a: onScreen(0.5), shot_b: onScreen(0.25) },
    });
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    expect(ops('match_color', args, ctx)).toHaveLength(1);
    expect(colorSolveNote('match_color', ctx, args)).not.toContain('imported footage');
  });

  it('says two shots measure the same on screen only when both were measured there', () => {
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    const same = context({ onScreen: { shot_a: onScreen(0.5), shot_b: onScreen(0.5) } });
    expect(ops('match_color', args, same)).toEqual([]);
    expect(colorSolveNote('match_color', same, args)).toContain(
      'already measures the same as the reference on screen',
    );
    const imported = context({ ledger: ledger({ a: measured(0.5), b: measured(0.5) }) });
    expect(ops('match_color', args, imported)).toEqual([]);
    const note = colorSolveNote('match_color', imported, args);
    expect(note).not.toContain('already measures the same');
    expect(note).toContain('no render could compare the two on screen');
  });

  it('holds skin where it is when the screen reading has skin in it', () => {
    const cool = { warmth: -0.3, chroma: { uMean: 147, vMean: 109, satMean: 0.3 } };
    const warm = { warmth: 0.3, chroma: { uMean: 109, vMean: 147, satMean: 0.3 } };
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    const target = onScreen(0.5, cool);
    const temperature = (reading: ScreenReading): number => {
      const ctx = context({ onScreen: { shot_a: onScreen(0.5, warm), shot_b: reading } });
      return (ops('match_color', args, ctx)[0] as GradeOp).effect.params.temperature ?? 0;
    };
    const face = { red: 0.7, green: 0.5, blue: 0.4, coverage: 0.2 };
    expect(temperature({ ...target, skin: face })).toBeLessThan(temperature(target));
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

describe('match_color on a clip that already carries a grade', () => {
  const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
  const readings = { shot_a: onScreen(0.1), shot_b: onScreen(0.4) };
  const primaryId = professionalColorEffectId('shot_b');
  const solveOn = (graded?: Project): GradeOp =>
    ops(
      'match_color',
      args,
      context({ onScreen: readings, ...(graded === undefined ? {} : { project: graded }) }),
    )[0] as GradeOp;
  const alone = (): Record<string, number> => solveOn().effect.params;

  it('adds what is still missing to its own grade and keeps the axes it did not move', () => {
    const op = solveOn(withGradesOnB([{ id: primaryId, params: { exposure: 0.4, tint: 0.1 } }]));
    expect(op.effect.id).toBe(primaryId);
    expect(op.effect.params.exposure).toBeCloseTo((alone().exposure ?? 0) + 0.4, 6);
    expect(op.effect.params.tint).toBeCloseTo((alone().tint ?? 0) + 0.1, 6);
  });

  it('leaves every other grade on the clip as it is: the reading already has them in it', () => {
    const op = solveOn(withGradesOnB([{ id: 'grade_shot_b', params: { exposure: -0.7 } }]));
    expect(op.effect.id).toBe(primaryId);
    expect(op.effect.params).toEqual(alone());
  });

  it('never solves a graded shot from the footage it was cut from', () => {
    // The ledger reads the source file, so it cannot see the grade.
    const ctx = context({
      ledger: ledger({ a: measured(0.1), b: measured(0.4) }),
      project: withGradesOnB([{ id: 'grade_shot_b', params: { exposure: -0.7 } }]),
    });
    expect(ops('match_color', args, ctx)).toEqual([]);
    expect(colorSolveNote('match_color', ctx, args)).toContain(
      '"shot_b" could not be rendered, so nothing could be measured and match_color left it alone',
    );
  });

  it('grades the whole shot when the solved grade itself has been limited to a mask (#159)', () => {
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
    const op = solveOn(graded);
    expect(op.effect.id).toBe(`${primaryId}_2`);
    expect(op.effect.params).toEqual(alone());
  });

  it('holds the written grade inside the renderer range', () => {
    const op = solveOn(withGradesOnB([{ id: primaryId, params: { exposure: -4.5 } }]));
    expect(op.effect.params.exposure).toBe(COLOR_GRADE_PARAMETER_CONTRACTS.exposure.min);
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

  it('says nothing could be measured when no clip on the track could be rendered', () => {
    const call = (): unknown =>
      ops('normalize_exposure', { trackId: 'v1' }, context({ ledger: ledger({}), onScreen: {} }));
    expect(call).toThrow(/no clip on track "v1" could be rendered, so nothing could be measured/);
    expect(call).not.toThrow(/measure_color/);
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

  it('leaves the clips it could not measure alone and names them once', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }), onScreen: {} });
    const args = { clipIds: ['shot_a', 'shot_b', 'shot_c'], look: 'warmer' };
    expect(ops('apply_look', args, ctx)).toHaveLength(1);
    expect(colorSolveNote('apply_look', ctx, args)).toContain(
      '"shot_b", "shot_c" could not be rendered, so nothing could be measured and apply_look left them alone',
    );
  });
});

// --- the note ---------------------------------------------------------------

describe('greys (ADR 0220)', () => {
  const leaning = (warmth: number, greenMagenta: number): ScreenReading => {
    const reading = onScreen(0.45, { chroma: { uMean: 110, vMean: 120, satMean: 0.2 } });
    return {
      measurement: {
        ...reading.measurement,
        neutrals: [{ zone: 'mids', warmth, greenMagenta, coverage: 0.2 }],
      },
    };
  };
  const clean = { clipIds: ['shot_a', 'shot_b'], look: 'clean', amount: 'strong' };

  it('"clean" leaves a shot with nothing grey in it alone, and says why', () => {
    const ctx = context({ onScreen: { shot_a: leaning(0, 0.04), shot_b: onScreen(0.45) } });
    expect(ops('apply_look', clean, ctx)).toMatchObject([{ clipId: 'shot_a' }]);
    expect(colorSolveNote('apply_look', ctx, clean)).toContain(
      '"shot_b" left alone: nothing near grey',
    );
  });

  it('counts a long list of shots for the model; the card still names them', () => {
    const clips = Array.from({ length: 8 }, (_, i) => `shot_${String(i)}`);
    const args = { clipIds: ['shot_a', ...clips], look: 'warmer' };
    const ctx = context({ onScreen: { shot_a: onScreen(0.45) } });
    const note = colorSolveNote('apply_look', ctx, args);
    expect(note).toContain('8 clips (shot_0, shot_1, shot_2, shot_3, shot_4, shot_5 …and 2 more)');
    expect(note).toContain('"warmer" at medium is a measured step');
    const card = colorSolveNote('apply_look', ctx, args, undefined, 'editor');
    expect(card).toContain('"shot_7" could not be rendered');
    expect(card).toContain('is a fixed step in MEASURED units from the picture as it was');
  });

  it('says when a match had to read the cast from whole frames', () => {
    const args = { targetClipIds: ['shot_b'], referenceClipId: 'shot_a' };
    const both = context({ onScreen: { shot_a: leaning(0, 0), shot_b: leaning(0, 0.05) } });
    const one = context({ onScreen: { shot_a: leaning(0, 0), shot_b: onScreen(0.45) } });
    expect(colorSolveNote('match_color', both, args)).not.toContain('near grey');
    expect(colorSolveNote('match_color', one, args)).toContain('shows nothing near grey');
  });

  it('says when a look deepened a cast that was already there', () => {
    const args = { clipIds: ['shot_a'], look: 'punchier' };
    const ctx = context({ onScreen: { shot_a: leaning(-0.01, 0.03) } });
    const landedWith = (rendered: ScreenReading) =>
      new Map([
        [
          'shot_a',
          {
            solution: {
              params: { saturation: 0.25 },
              clamped: false,
              clampedParameters: [],
              skinCapped: false,
            },
            miss: { stops: 0, contrast: 0, saturation: 0, warmth: 0, greenMagenta: 0 },
            axes: ['contrast', 'saturation'] as const,
            rendered: rendered.measurement,
          },
        ],
      ]);
    expect(colorSolveNote('apply_look', ctx, args, landedWith(leaning(-0.02, 0.05)))).toContain(
      'shot_a (1 cool, 3 magenta, now 2 cool, 5 magenta)',
    );
    expect(colorSolveNote('apply_look', ctx, args, landedWith(leaning(-0.01, 0.03)))).not.toContain(
      'deepened',
    );
  });
});

describe('colorSolveNote', () => {
  it('says nothing for a tool it does not speak for', () => {
    const ctx = context({ ledger: ledger({ a: measured(0.5) }) });
    expect(colorSolveNote('apply_color_grade', ctx, { clipId: 'shot_a' })).toBe('');
  });
});
