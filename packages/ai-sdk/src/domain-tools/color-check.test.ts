/**
 * A solved grade measured on a render before it is written (#153), through the agent loop.
 *
 * `fakeEngine` stands where the sidecar does: it draws `render/color.py` on real pixels, clip
 * and all, and answers in the ledger's units, so the clipping and white-balance chroma the
 * solver's model leaves out are in what it measures.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  applyPatch,
  colorMiss,
  colorMissDistance,
  lightFromLedgerLuma,
  type ColorMeasurement,
  type Patch,
} from '@framepilot/editor-core';
import {
  MaskLayerSchema,
  parseProject,
  type Clip,
  type Project,
} from '@framepilot/timeline-schema';
import { editorVoiceFor } from '../editor-voice-registry.js';
import type { AiEvent } from '../events.js';
import type { LedgerSnapshot, MeasuredFacts } from '../ledger.js';
import { Orchestrator } from '../orchestrator.js';
import type { AiCompletionRequest, AiProvider, AiResponse } from '../providers/types.js';
import type { TemporalEvidenceAcquirer } from '../temporal-evidence-client.js';
import type { TemporalEvidenceRequest } from '../temporal-review.js';
import { awakeClock } from '../reliability/awake-clock.js';
import { measureOnScreen } from './color-check.js';

// --- pixels -----------------------------------------------------------------

type Rgb = readonly [number, number, number];
const KR = 0.2126;
const KB = 0.0722;
const KG = 1 - KR - KB;
const lumaOf = ([r, g, b]: Rgb): number => KR * r + KG * g + KB * b;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** `render/color.py#apply_color_grade`, stage for stage, clamped once at the end. */
function graded(frame: readonly Rgb[], grade: Readonly<Record<string, unknown>>): Rgb[] {
  const axis = (name: string): number => (grade[name] as number | undefined) ?? 0;
  const gain = 2 ** axis('exposure');
  return frame.map(([r, g, b]) => {
    let rgb = [
      r * gain * (1 + 0.3 * axis('temperature')),
      g * gain * (1 + 0.3 * axis('tint')),
      b * gain * (1 - 0.3 * axis('temperature')),
    ].map((v) => (v - 0.5) * (1 + axis('contrast')) + 0.5);
    const zone = lumaOf(rgb.map(clamp01) as unknown as Rgb);
    const lift = 0.5 * (axis('shadows') * (1 - zone) ** 2 + axis('highlights') * zone ** 2);
    rgb = rgb.map((v) => v + lift);
    const y = lumaOf(rgb as unknown as Rgb);
    return rgb.map((v) => clamp01(y + (v - y) * (1 + axis('saturation')))) as unknown as Rgb;
  });
}

/** What tier-0 stores for `frame`: limited-range BT.709 planes, signalstats' statistics. */
function factsOf(frame: readonly Rgb[]): ColorMeasurement {
  const planes = frame.map((rgb) => {
    const y = lumaOf(rgb);
    return {
      y: 16 + 219 * y,
      u: (224 * (rgb[2] - y)) / (2 * (1 - KB)),
      v: (224 * (rgb[0] - y)) / (2 * (1 - KR)),
    };
  });
  const mean = (values: readonly number[]): number =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const sorted = planes.map((p) => p.y).sort((a, b) => a - b);
  const p10 = sorted[Math.floor(sorted.length * 0.1)]! / 255;
  const p90 = sorted[Math.floor(sorted.length * 0.9)]! / 255;
  const uMean = 128 + mean(planes.map((p) => p.u));
  const vMean = 128 + mean(planes.map((p) => p.v));
  return {
    luma: { mean: mean(sorted) / 255, p10, p90 },
    chroma: { uMean, vMean, satMean: mean(planes.map((p) => Math.hypot(p.u, p.v))) / 181.02 },
    warmth: (vMean - uMean) / 128,
    contrastIdx: p90 - p10,
  };
}

/** 400 pixels: a skewed luma ramp from `low` to `high`, each pixel its own hue. */
function frame(low: number, high: number, cast: Rgb, colour: number, skew: number): Rgb[] {
  return Array.from({ length: 400 }, (_, index) => {
    const level = low + (high - low) * (index / 399) ** skew;
    const hue = index * 2.399963;
    return [
      clamp01(level * cast[0] + colour * Math.cos(hue)),
      clamp01(level * cast[1] + colour * 0.5 * Math.sin(hue * 1.7)),
      clamp01(level * cast[2] - colour * Math.cos(hue)),
    ] as const;
  });
}

const FOOTAGE: Readonly<Record<string, readonly Rgb[]>> = {
  sunset: frame(0.05, 0.75, [1.12, 0.98, 0.8], 0.06, 1.4),
  day: frame(0.1, 1, [1, 1, 0.98], 0.05, 0.8),
  haze: frame(0.3, 0.7, [1, 1, 1.05], 0.03, 1),
  /** Dark, with practical lights that clip as soon as it is brightened. */
  night: frame(0.02, 1, [1, 1, 1], 0.02, 5),
};

const drawn = (clip: Clip): readonly Rgb[] =>
  clip.effects
    .filter((effect) => effect.type === 'color_grade')
    .reduce((pixels, effect) => graded(pixels, effect.params), FOOTAGE[clip.assetId]!);

// --- the project ------------------------------------------------------------

const ASSETS = Object.keys(FOOTAGE);
const LANDSCAPE = { width: 1920, height: 1080 };

function project(edit: (clip: Clip) => Clip = (clip) => clip, media = {}): Project {
  const parsed = parseProject({
    id: 'color_check',
    name: 'Colour check fixture',
    version: 1,
    fps: 30,
    resolution: { width: 1080, height: 1920 },
    assets: ASSETS.map((id) => ({
      id,
      path: `${id}.mp4`,
      kind: 'video',
      durationSeconds: 60,
      media: { ...LANDSCAPE, ...(media as Record<string, object>)[id] },
    })),
    timeline: {
      revision: 4,
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: ASSETS.map((assetId, index) => ({
            id: `shot_${assetId}`,
            assetId,
            trackId: 'v1',
            start: index * 20,
            end: index * 20 + 20,
            sourceStart: 0,
            sourceEnd: 20,
            effects: [],
            keyframes: [],
          })),
        },
      ],
    },
    transcript: [],
    aiMemory: {},
    history: [],
  });
  const [track] = parsed.timeline.tracks;
  return {
    ...parsed,
    timeline: { ...parsed.timeline, tracks: [{ ...track!, clips: track!.clips.map(edit) }] },
  };
}

const LEDGER: LedgerSnapshot = {
  shots: ASSETS.map((assetId) => ({
    assetId,
    contentHash: 'hash',
    shotIndex: 0,
    t0: 0,
    t1: 60,
    keyframeT: 30,
    splitOf: false,
    measured: {
      ...factsOf(FOOTAGE[assetId]!),
      tier0Version: 1,
      motion: { si: 40, ti: 8, class: 'static' },
      cutScore: 0.3,
      black: false,
      freeze: false,
      sharpness: 0.8,
      phash: '0000000000000000',
    } as MeasuredFacts,
  })),
  digests: [],
  coverage: { measured: ASSETS.length, labelled: 0, described: 0, total: ASSETS.length },
};

// --- the engine -------------------------------------------------------------

interface Acquired {
  readonly project: Project;
  readonly requests: readonly TemporalEvidenceRequest[];
}

const RENDER_SETTINGS = {
  identity: 'temporal-evidence:480x270@30:captions=false',
  presetId: 'temporal-evidence',
  width: 480,
  height: 270,
  fps: 30,
  burnCaptions: false,
};

/** `report` may bend a reading, by the acquisition it came in. */
function fakeEngine(
  report: (facts: ColorMeasurement, acquisition: number) => ColorMeasurement = (facts) => facts,
): { readonly acquire: TemporalEvidenceAcquirer; readonly acquired: Acquired[] } {
  const acquired: Acquired[] = [];
  const acquire: TemporalEvidenceAcquirer = async (sent, requests) => {
    acquired.push({ project: sent, requests });
    const acquisition = acquired.length;
    return {
      renderSettings: RENDER_SETTINGS,
      results: requests.flatMap((request) => {
        if (request.kind !== 'shot_color') return [];
        const clip = sent.timeline.tracks
          .flatMap((track) => track.clips)
          .find((candidate) => Math.round(candidate.start * sent.fps) === request.startFrame)!;
        const facts = report(factsOf(drawn(clip)), acquisition);
        return [
          {
            schemaVersion: 1 as const,
            requestId: request.requestId,
            projectRevision: request.projectRevision,
            renderSettings: RENDER_SETTINGS,
            kind: 'shot_color' as const,
            sample: {
              lumaMean: facts.luma.mean,
              lumaP10: facts.luma.p10,
              lumaP90: facts.luma.p90,
              uMean: facts.chroma.uMean,
              vMean: facts.chroma.vMean,
              satMean: facts.chroma.satMean,
              warmth: facts.warmth,
              contrastIdx: facts.contrastIdx,
              neutrals: [],
            },
          },
        ];
      }),
    };
  };
  return { acquire, acquired };
}

// --- one agent run ----------------------------------------------------------

class OneCall implements AiProvider {
  public readonly name = 'mock' as const;
  public readonly requests: AiCompletionRequest[] = [];
  public constructor(
    private readonly tool: string,
    private readonly args: Record<string, unknown>,
  ) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    return this.requests.length === 1
      ? { text: '', toolCalls: [{ id: 'c1', name: this.tool, arguments: this.args }] }
      : { text: 'Done.', toolCalls: [] };
  }
}

interface Outcome {
  /** What the timeline draws for one clip after the run. */
  readonly landed: (clipId: string) => ColorMeasurement;
  readonly grade: (clipId: string) => Readonly<Record<string, unknown>> | undefined;
  /** The tool card, as the sidebar words it. */
  readonly card: string;
  /** Everything the model was sent after the call. */
  readonly told: string;
}

async function run(
  tool: string,
  args: Record<string, unknown>,
  acquire?: TemporalEvidenceAcquirer,
  base: Project = project(),
): Promise<Outcome> {
  const provider = new OneCall(tool, args);
  const events: AiEvent[] = [];
  const stream = new Orchestrator(provider).streamAgent(
    { project: base, userPrompt: 'Make these shots sit together', ledger: LEDGER },
    { conversationId: 'conv', turnId: 'turn', now: () => 1000 },
    {},
    {},
    undefined,
    acquire === undefined ? {} : { temporalEvidence: acquire },
  );
  for await (const event of stream) events.push(event);
  const timeline = events.reduce(
    (working, event) =>
      event.type === 'diff' && event.edit.validation.valid
        ? applyPatch(working, event.edit.patch as Patch)
        : working,
    base.timeline,
  );
  const clip = (clipId: string): Clip =>
    timeline.tracks.flatMap((track) => track.clips).find((candidate) => candidate.id === clipId)!;
  return {
    landed: (clipId) => factsOf(drawn(clip(clipId))),
    grade: (clipId) =>
      clip(clipId).effects.find((effect) => effect.id.includes('professional'))?.params ??
      clip(clipId).effects.at(-1)?.params,
    card: events
      .flatMap((event) =>
        event.type === 'tool_result' ? [editorVoiceFor(base).notice(event.summary ?? '')] : [],
      )
      .join('\n'),
    told: JSON.stringify(provider.requests.slice(1)),
  };
}

const distance = (got: ColorMeasurement, wanted: ColorMeasurement): number =>
  colorMissDistance(colorMiss(got, wanted));

const MATCH = { targetClipIds: ['shot_day', 'shot_haze'], referenceClipId: 'shot_sunset' };

describe('a solved grade the host can render', () => {
  it('writes a match that measures nearer the reference than the solve alone', async () => {
    const sunset = factsOf(FOOTAGE.sunset!);
    const alone = await run('match_color', MATCH);
    const checked = await run('match_color', MATCH, fakeEngine().acquire);
    for (const clipId of MATCH.targetClipIds) {
      expect(distance(checked.landed(clipId), sunset)).toBeLessThan(
        distance(alone.landed(clipId), sunset),
      );
      expect(Math.abs(colorMiss(checked.landed(clipId), sunset).stops)).toBeLessThan(0.1);
    }
  });

  it('tells the model and the editor how near it landed', async () => {
    const { told, card } = await run('match_color', MATCH, fakeEngine().acquire);
    const measured =
      /measured on a render of 2 graded shots: brightness within \d+% of the target, contrast within \d+%, saturation within \d+%, (colour cast matched|some colour cast left)/;
    expect(told).toMatch(measured);
    expect(told).not.toContain('nothing has verified');
    expect(card).toMatch(measured);
  });

  it('keeps ids and tool names off the card', async () => {
    const { card } = await run('match_color', MATCH, fakeEngine().acquire);
    expect(card).toContain('measured on a render');
    expect(card).not.toMatch(/shot_|measure_color|match_color/);
  });

  it('closes a brightness move that clipping cut short', async () => {
    const args = { trackId: 'v1', anchor: 'shot_haze' };
    const haze = lightFromLedgerLuma(factsOf(FOOTAGE.haze!).luma.mean);
    const missOf = (outcome: Outcome): number =>
      Math.abs(Math.log2(lightFromLedgerLuma(outcome.landed('shot_night').luma.mean) / haze));
    const alone = await run('normalize_exposure', args);
    const checked = await run('normalize_exposure', args, fakeEngine().acquire);
    expect(missOf(alone)).toBeGreaterThan(0.15);
    expect(missOf(checked)).toBeLessThan(0.5 * missOf(alone));
    // Brightness is all this tool promises, so it is all it reports.
    expect(checked.told).toMatch(
      /measured on a render of \d graded shots: brightness within \d+% of/,
    );
    expect(Object.keys(checked.grade('shot_night')!)).toEqual(['exposure']);
  });

  it('holds a look to the step it asked for', async () => {
    const args = { clipIds: ['shot_day'], look: 'brighter', amount: 'strong' };
    const before = lightFromLedgerLuma(factsOf(FOOTAGE.day!).luma.mean);
    const gained = (outcome: Outcome): number =>
      Math.log2(lightFromLedgerLuma(outcome.landed('shot_day').luma.mean) / before);
    const alone = await run('apply_look', args);
    const checked = await run('apply_look', args, fakeEngine().acquire);
    expect(gained(checked)).toBeGreaterThan(gained(alone));
    expect(checked.told).toContain('measured on a render of the graded shot');
  });

  it('keeps the first grade when the correction measures further off', async () => {
    const alone = await run('match_color', MATCH);
    const dark = (facts: ColorMeasurement, acquisition: number): ColorMeasurement =>
      acquisition <= 2 ? facts : { ...facts, luma: { ...facts.luma, mean: 0.07 } };
    const checked = await run('match_color', MATCH, fakeEngine(dark).acquire);
    for (const clipId of MATCH.targetClipIds) {
      expect(checked.grade(clipId)).toEqual(alone.grade(clipId));
    }
    expect(checked.told).toContain('measured on a render of 2 graded shots');
  });

  it('renders at most three times, however many shots are graded', async () => {
    const engine = fakeEngine();
    await run('match_color', MATCH, engine.acquire);
    // Every shot as it is, then each first grade, then each correction.
    expect(engine.acquired.map(({ requests }) => requests.length)).toEqual([3, 2, 2]);
  });
});

describe('what the check renders', () => {
  it('is the part of the graded picture the shot shows, in its own shape', async () => {
    const engine = fakeEngine();
    const cropped = project(
      (clip) =>
        ({
          ...clip,
          crop: { x: 0.2, y: 0, width: 0.5, height: 0.5 },
          keyframes: [{ time: 0, property: 'opacity', value: 0.2, easing: 'linear' }],
          effects: [{ id: 'soft', type: 'blur', params: { radius: 9 }, keyframes: [] }],
        }) as Clip,
    );
    await run('match_color', MATCH, engine.acquire, cropped);
    const [{ project: sent }] = engine.acquired as [Acquired];
    expect(sent.resolution).toEqual({ width: 480, height: 270 });
    expect(sent.timeline.tracks).toHaveLength(1);
    for (const clip of sent.timeline.tracks[0]!.clips) {
      // Two people cropped out of one recording are two pictures, not one screen twice.
      expect(clip.crop).toEqual({ x: 0.2, y: 0, width: 0.5, height: 0.5 });
      expect(clip.keyframes).toEqual([]);
      expect(clip.effects.filter((effect) => effect.type !== 'color_grade')).toEqual([]);
    }
  });

  it('is the shot with the grade it already carries', async () => {
    const engine = fakeEngine();
    const graded = project((clip) => ({
      ...clip,
      effects: [{ id: 'old', type: 'color_grade', params: { exposure: -0.5 }, keyframes: [] }],
    }));
    const args = { clipIds: ['shot_day'], look: 'warmer', amount: 'medium' };
    await run('apply_look', args, engine.acquire, graded);
    const [before, after] = engine.acquired.map(
      ({ project: sent }) => sent.timeline.tracks[0]!.clips[0]!,
    );
    expect(before!.effects.map((effect) => effect.id)).toEqual(['old']);
    expect(after!.effects.map((effect) => effect.id)).toEqual(['old', expect.any(String)]);
  });

  it('leaves masked corrections out of every shot it measures, and says so (#159)', async () => {
    const engine = fakeEngine();
    const corrected = project((clip) => ({
      ...clip,
      effects: [{ id: 'sky', type: 'color_grade', params: { exposure: -0.6 }, keyframes: [] }],
      masks: [
        MaskLayerSchema.parse({
          id: 'm_sky',
          kind: 'gradient',
          shape: 'linear',
          startX: 960,
          startY: 0,
          endX: 960,
          endY: 540,
          target: { kind: 'effect', effectId: 'sky' },
        }),
      ],
    }));
    const { told, card } = await run('match_color', MATCH, engine.acquire, corrected);
    const measured = engine.acquired.flatMap(({ project: sent }) => sent.timeline.tracks[0]!.clips);
    expect(measured.length).toBeGreaterThan(0);
    for (const clip of measured) {
      expect(clip.masks).toBeUndefined();
      expect(clip.effects.map((effect) => effect.id)).not.toContain('sky');
    }
    const sentence = 'masked corrections were left out of the measurement and still draw on top';
    expect(told).toContain(sentence);
    expect(card).toContain(sentence);
    expect((await run('match_color', MATCH, fakeEngine().acquire)).told).not.toContain(sentence);
  });

  it('renders portrait and landscape shots separately, so neither is measured with bars', async () => {
    const engine = fakeEngine();
    const mixed = project(undefined, { day: { width: 1920, height: 1080, rotation: 90 } });
    await run('match_color', MATCH, engine.acquire, mixed);
    expect(engine.acquired.slice(0, 2).map(({ project: sent }) => sent.resolution)).toEqual([
      { width: 480, height: 270 },
      { width: 270, height: 480 },
    ]);
  });
});

describe('shots cut from one file, one of them graded (product-ad run)', () => {
  /** What the reference carried in the recorded run; its neighbour carried nothing. */
  const LOOK = { exposure: -0.08, saturation: -0.15, temperature: 0.2 };
  const oneFile = (): Project =>
    project((clip) => ({
      ...clip,
      assetId: 'day',
      effects:
        clip.id === 'shot_sunset'
          ? [{ id: 'look', type: 'color_grade', params: LOOK, keyframes: [] }]
          : [],
    }));
  const args = { targetClipIds: ['shot_haze'], referenceClipId: 'shot_sunset' };

  it("gives the ungraded shot the graded one's look, measured on a render", async () => {
    // The footage measures the same on both, and the tool once answered "nothing to change".
    const reference = factsOf(graded(FOOTAGE.day!, LOOK));
    const outcome = await run('match_color', args, fakeEngine().acquire, oneFile());
    expect(distance(factsOf(FOOTAGE.day!), reference)).toBeGreaterThan(0.5);
    expect(distance(outcome.landed('shot_haze'), reference)).toBeLessThan(0.05);
    expect(outcome.told).toContain('measured on a render of the graded shot');
    expect(outcome.told).not.toContain('already measures the same');
  });

  it('then answers that the two measure the same on screen', async () => {
    const both = project((clip) => ({
      ...clip,
      assetId: 'day',
      effects: [{ id: 'look', type: 'color_grade', params: LOOK, keyframes: [] }],
    }));
    const { told, grade } = await run('match_color', args, fakeEngine().acquire, both);
    expect(told).toContain('already measures the same as the reference on screen');
    expect(grade('shot_haze')).toEqual(LOOK);
  });

  it('says nothing could be measured when no render is there to see the grade', async () => {
    const { told, grade } = await run('match_color', args, undefined, oneFile());
    expect(told).toContain('could not be rendered, so nothing could be measured');
    expect(told).not.toContain('measures the same');
    expect(grade('shot_haze')).toBeUndefined();
  });
});

describe('the wait for a render', () => {
  it('is timed on the clock that stops while the computer sleeps', async () => {
    const arm = vi.spyOn(awakeClock, 'setTimeout').mockReturnValue(undefined);
    try {
      let waiting: AbortSignal | undefined;
      const readings = await measureOnScreen(
        project(),
        ['shot_day'],
        async (_project, _requests, signal) => {
          waiting = signal;
          const [expire, ms] = arm.mock.calls[0]!;
          expect(ms).toBe(64_000);
          expire();
          throw new Error('the render was given up on');
        },
      );
      expect(waiting?.aborted).toBe(true);
      expect(readings.size).toBe(0);
    } finally {
      arm.mockRestore();
    }
  });
});

describe('a solved grade nothing could render', () => {
  it('is written as solved, and says it is not verified', async () => {
    const alone = await run('match_color', MATCH);
    const failing = await run('match_color', MATCH, async () => {
      throw new Error('sidecar is not running');
    });
    for (const outcome of [alone, failing]) {
      expect(outcome.told).toContain('nothing has verified where it landed');
      expect(outcome.told).not.toContain('measured on a render of');
    }
    expect(alone.grade('shot_day')).toBeDefined();
    expect(failing.grade('shot_day')).toEqual(alone.grade('shot_day'));
  });

  it('is named beside the ones that were measured', async () => {
    const unsized = project(undefined, { haze: { width: null, height: null } });
    const { told, grade } = await run('match_color', MATCH, fakeEngine().acquire, unsized);
    expect(told).toContain('measured on a render of the graded shot');
    expect(told).toMatch(/shot_haze[^.]*could not be measured on a render/);
    expect(grade('shot_haze')).toBeDefined();
  });
});
