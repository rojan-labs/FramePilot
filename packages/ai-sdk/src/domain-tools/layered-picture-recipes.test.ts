/**
 * Layered picture looks, built end to end with the agent's own tools (ADR 0180 amendment
 * 2026-09-29, plan AL34).
 *
 * Desktop run `88c8b27d` blocked a brief's split screen and its "fill the vertical frame"
 * answer on "the preview refuses see-through or scaled picture overlays". The monitor has
 * composited every stack since ADR 0180, so the refusal was the only thing missing. These
 * tests drive the real tool calls through `operationsForCall` (the input contract included),
 * validate and apply every patch, undo the whole chain, and ask the Critic about the result.
 *
 * The finished projects are written to `tests/fixtures/layered-picture/`, where
 * `engine/python/tests/test_layered_picture_render.py` renders them through the export's own
 * compositor and measures the pixels. Regenerate with `FRAMEPILOT_GOLDEN_UPDATE=1`; a changed
 * fixture is a behaviour change.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SCHEMA_VERSION,
  parseProject,
  type Project,
  type Timeline,
} from '@framepilot/timeline-schema';
import { applyPatch, invertPatch, type Patch } from '@framepilot/editor-core';
import { assembleEdit } from '../assemble.js';
import { critique } from '../critic.js';
import { backgroundNote } from '../kernel/background-note.js';
import { operationsForCall } from '../tool-dispatch.js';
import { hiddenPictureClips } from './picture-layers.js';

const UPDATE = process.env['FRAMEPILOT_GOLDEN_UPDATE'] === '1';
const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/layered-picture',
);

/** A 16:9 source, small so the engine renders it quickly. */
const SOURCE = { width: 640, height: 360 };
/** The vertical delivery frame. */
const FRAME = { width: 1080, height: 1920 };

function portraitProject(assetIds: readonly string[]): Project {
  return parseProject({
    id: 'proj_layered',
    name: 'Layered picture',
    version: SCHEMA_VERSION,
    fps: 30,
    resolution: FRAME,
    assets: assetIds.map((id) => ({
      id,
      path: `${id}.mp4`,
      kind: 'video',
      durationSeconds: 1,
      media: SOURCE,
    })),
    timeline: {
      tracks: [
        { id: 'v_main', type: 'video', clips: [] },
        // An empty lane BEHIND the main one, the lane a run most often names.
        { id: 'v_back', type: 'video', clips: [] },
      ],
      markers: [],
    },
  });
}

interface Step {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

interface Chain {
  readonly project: Project;
  /** Each step's patch and the timeline it applied to, for undo. */
  readonly applied: readonly { readonly before: Timeline; readonly patch: Patch }[];
  readonly opTypes: readonly (readonly string[])[];
}

/** Every step through the real dispatch path, validated, then applied — as the run does it. */
function runChain(start: Project, steps: readonly ((project: Project) => Step)[]): Chain {
  let project = start;
  const applied: { before: Timeline; patch: Patch }[] = [];
  const opTypes: string[][] = [];
  steps.forEach((stepFor, index) => {
    const step = stepFor(project);
    const ops = operationsForCall(
      { id: `c${String(index)}`, name: step.name, arguments: step.arguments },
      { project },
    );
    const edit = assembleEdit(project, ops, step.name);
    expect(edit.validation.valid, `${step.name}: ${JSON.stringify(edit.validation)}`).toBe(true);
    applied.push({ before: project.timeline, patch: edit.patch });
    opTypes.push(ops.map((op) => op.type));
    project = { ...project, timeline: applyPatch(project.timeline, edit.patch) };
  });
  return { project, applied, opTypes };
}

/** Undo the whole chain, newest first. */
function undoAll(chain: Chain): Timeline {
  return [...chain.applied]
    .reverse()
    .reduce(
      (timeline, { before, patch }) => applyPatch(timeline, invertPatch(before, patch)),
      chain.project.timeline,
    );
}

/** The one clip of `assetId` on the given track. */
function clipOn(project: Project, trackIndex: number, assetId: string) {
  const clip = project.timeline.tracks[trackIndex]?.clips.find((c) => c.assetId === assetId);
  if (!clip) throw new Error(`no ${assetId} clip on track ${String(trackIndex)}`);
  return clip;
}

/** Compare with — or, under FRAMEPILOT_GOLDEN_UPDATE, rewrite — the engine's render fixture. */
function matchesFixture(name: string, project: Project): void {
  const file = path.join(FIXTURES, `${name}.json`);
  const text = `${JSON.stringify(project, null, 2)}\n`;
  if (UPDATE) writeFileSync(file, text);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(text));
}

describe('blurred fill: a 16:9 shot fitted whole over a blurred, cover-cropped copy of itself', () => {
  const build = (): Chain =>
    runChain(portraitProject(['wide']), [
      // 1. The shot, placed as any shot is: a portrait project cover-crops a landscape source.
      () => ({
        name: 'add_clip',
        arguments: { trackId: 'v_main', assetId: 'wide', start: 0, end: 1 },
      }),
      // 2. Blur that copy — the background.
      (project) => ({
        name: 'apply_color_grade',
        arguments: {
          clipId: clipOn(project, 0, 'wide').id,
          type: 'blur',
          params: { amount: 0.06 },
        },
      }),
      // 3. The same shot again, whole: fitted inside the frame with transparent bars.
      () => ({
        name: 'add_clip',
        arguments: { trackId: 'v_back', assetId: 'wide', start: 0, end: 1, crop: null },
      }),
    ]);

  it('each step validates, and the foreground lands on its own front layer', () => {
    const chain = build();
    expect(chain.opTypes).toEqual([
      ['add_clip', 'set_clip_crop'],
      ['apply_color_grade'],
      ['add_layer', 'add_clip'],
    ]);
    const tracks = chain.project.timeline.tracks;
    expect(tracks.map((track) => track.id)).toEqual(['cutaway_1', 'v_main', 'v_back']);
    const foreground = clipOn(chain.project, 0, 'wide');
    const background = clipOn(chain.project, 1, 'wide');
    // The whole picture, never upscaled: 640x360 fitted to 1080 wide is 1080x607.5.
    expect(foreground.crop).toBeUndefined();
    expect(foreground.keyframes).toEqual([]);
    expect(background.crop).toEqual({ x: 0.341797, y: 0, width: 0.316406, height: 1 });
    expect(background.effects).toEqual([
      { id: `${background.id}__blur`, type: 'blur', params: { amount: 0.06 }, keyframes: [] },
    ]);
  });

  it('undoes to the empty timeline, one patch at a time', () => {
    const chain = build();
    expect(undoAll(chain).tracks).toEqual(portraitProject(['wide']).timeline.tracks);
  });

  it('the Critic sees a filled frame and nothing buried', () => {
    const { project } = build();
    const checks = critique(project).checks;
    expect(checks.find((c) => c.id === 'reframe_coverage')?.status).toBe('pass');
    expect(checks.find((c) => c.id === 'hidden_picture')?.status).toBe('pass');
    expect(hiddenPictureClips(project)).toEqual([]);
  });

  it('the fitted shot WITHOUT the background behind it is still called letterboxed', () => {
    // The exemption is the picture behind, not the missing crop: take the background away
    // and the same foreground renders with black bars, which the check must keep saying.
    const { project } = build();
    const alone: Project = {
      ...project,
      timeline: {
        ...project.timeline,
        tracks: project.timeline.tracks.map((track, index) =>
          index === 1 ? { ...track, clips: [] } : track,
        ),
      },
    };
    expect(critique(alone).checks.find((c) => c.id === 'reframe_coverage')?.status).toBe('fail');
  });

  it('is the project the engine render test measures', () => {
    matchesFixture('blurred-fill', build().project);
  });
});

// AL39 — harness run 16 panned an aerial with `reframe_pan` (x/scale keyframes, no crop), blurred
// it, then followed the recipe with `add_clip … crop: null` on the same track, and was refused:
// "already shows these same frames … cannot be seen behind the first". The two crops compared
// equal (none and none) though one copy is a 3x zoom and the other the whole picture. It then
// tried `apply_color_grade { type: "blur", amount: 0 }` to take the blur off — refused too,
// though the tool's description says amount 0 turns it off — and blocked the treatment.
describe('blurred fill after a pan, and the route a refused copy is given (run 16)', () => {
  const place = (): Step => ({
    name: 'add_clip',
    arguments: { trackId: 'v_main', assetId: 'wide', start: 0, end: 1 },
  });
  const blur =
    (amount: number) =>
    (project: Project): Step => ({
      name: 'apply_color_grade',
      arguments: { clipId: clipOn(project, 0, 'wide').id, type: 'blur', params: { amount } },
    });
  /** The run-16 foreground call: same asset, same moment, same (named) track, whole picture. */
  const foreground = (): Step => ({
    name: 'add_clip',
    arguments: { trackId: 'v_main', assetId: 'wide', start: 0, end: 1, sourceStart: 0, crop: null },
  });
  const refusal = (project: Project, step: Step): string => {
    try {
      operationsForCall({ id: 'refused', name: step.name, arguments: step.arguments }, { project });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error(`${step.name} was not refused`);
  };

  it('lets the whole-picture copy in front of a panned, blurred copy of itself', () => {
    const chain = runChain(portraitProject(['wide']), [
      place,
      (project) => ({
        name: 'reframe_pan',
        arguments: { clipId: clipOn(project, 0, 'wide').id, from: { x: 0.3 }, to: { x: 0.6 } },
      }),
      blur(0.06),
      foreground,
    ]);
    expect(chain.opTypes.at(-1)).toEqual(['add_layer', 'add_clip']);
    const front = clipOn(chain.project, 0, 'wide');
    const back = clipOn(chain.project, 1, 'wide');
    expect(front.crop).toBeUndefined();
    expect(front.keyframes).toEqual([]);
    expect(front.effects).toEqual([]);
    // The background keeps its pan and its blur.
    expect(back.keyframes.map((k) => k.property)).toEqual(expect.arrayContaining(['x', 'scale']));
    expect(back.effects.map((e) => e.type)).toEqual(['blur']);
    expect(hiddenPictureClips(chain.project)).toEqual([]);
    expect(undoAll(chain).tracks).toEqual(portraitProject(['wide']).timeline.tracks);
  });

  it('refuses a second fill copy with the blurred-fill route, and the route then succeeds', () => {
    const start = runChain(portraitProject(['wide']), [place, blur(0.06)]).project;
    const background = clipOn(start, 0, 'wide').id;
    // The copy without `crop: null` is cover-cropped like the first: truly invisible.
    const message = refusal(start, {
      name: 'add_clip',
      arguments: { trackId: 'v_main', assetId: 'wide', start: 0, end: 1 },
    });
    expect(message).toContain('cannot be seen behind the first');
    expect(message).toContain(
      `For a blurred fill, keep ${background} as the background (blur it with apply_color_grade type "blur") and add this shot again with crop: null`,
    );
    // Following it lands the foreground in front, over the blurred background.
    const followed = runChain(start, [foreground]);
    expect(clipOn(followed.project, 0, 'wide').crop).toBeUndefined();
    expect(clipOn(followed.project, 1, 'wide').id).toBe(background);
    expect(hiddenPictureClips(followed.project)).toEqual([]);
  });

  it('when the copy there already shows the whole picture, says to make that one the fill', () => {
    const fitted = runChain(portraitProject(['wide']), [foreground]).project;
    const there = clipOn(fitted, 0, 'wide').id;
    const message = refusal(fitted, foreground());
    expect(message).toContain(
      `For a blurred fill, one copy has to fill the frame: give ${there} a fill crop with set_clip_crop and blur it`,
    );
    const followed = runChain(fitted, [
      () => ({
        name: 'set_clip_crop',
        arguments: { clipId: there, crop: { x: 0.341797, y: 0, width: 0.316406, height: 1 } },
      }),
      blur(0.06),
      foreground,
    ]);
    expect(clipOn(followed.project, 0, 'wide').crop).toBeUndefined();
    expect(clipOn(followed.project, 1, 'wide').id).toBe(there);
  });

  it('never offers the route for sound', () => {
    const project = parseProject({
      ...portraitProject([]),
      assets: [{ id: 'bed', path: 'bed.wav', kind: 'audio', durationSeconds: 2 }],
      timeline: { tracks: [{ id: 'a1', type: 'audio', clips: [] }], markers: [] },
    });
    const bed = (): Step => ({
      name: 'add_clip',
      arguments: { trackId: 'a1', assetId: 'bed', start: 0, end: 1 },
    });
    const placed = runChain(project, [bed]).project;
    expect(refusal(placed, bed())).not.toContain('blurred fill');
  });

  it('takes a blur off with amount 0, as the tool says', () => {
    const chain = runChain(portraitProject(['wide']), [place, blur(0.06), blur(0)]);
    expect(clipOn(chain.project, 0, 'wide').effects).toEqual([
      expect.objectContaining({ type: 'blur', params: { amount: 0 } }),
    ]);
  });
});

describe('3-up split screen: three shots, each cropped to a third of the frame and moved', () => {
  /** A 1080x640 panel of a 16:9 source: the full height, 1.6875/1.7778 of the width. */
  const PANEL = { x: 0.025390625, y: 0, width: 0.94921875, height: 1 };
  /** Project pixels from the frame centre to the centre of the top and bottom thirds. */
  const THIRD = FRAME.height / 3;

  const build = (): Chain =>
    runChain(portraitProject(['top', 'middle', 'bottom']), [
      () => ({
        name: 'add_clip',
        arguments: { trackId: 'v_main', assetId: 'middle', start: 0, end: 1, crop: PANEL },
      }),
      () => ({
        name: 'add_clip',
        arguments: { trackId: 'v_back', assetId: 'top', start: 0, end: 1, crop: PANEL },
      }),
      (project) => ({
        name: 'add_keyframes',
        arguments: {
          clipId: clipOn(project, 0, 'top').id,
          keyframes: [{ time: 0, property: 'y', value: -THIRD }],
        },
      }),
      // Lands centred over the middle panel, which it would hide until it is moved — a
      // window being built, not a burial.
      () => ({
        name: 'add_clip',
        arguments: { trackId: 'v_back', assetId: 'bottom', start: 0, end: 1, crop: PANEL },
      }),
      (project) => ({
        name: 'add_keyframes',
        arguments: {
          clipId: clipOn(project, 0, 'bottom').id,
          keyframes: [{ time: 0, property: 'y', value: THIRD }],
        },
      }),
    ]);

  it('each step validates, and each panel gets its own layer', () => {
    const chain = build();
    expect(chain.opTypes).toEqual([
      ['add_clip', 'set_clip_crop'],
      ['add_layer', 'add_clip', 'set_clip_crop'],
      ['add_keyframes'],
      ['add_layer', 'add_clip', 'set_clip_crop'],
      ['add_keyframes'],
    ]);
    expect(chain.project.timeline.tracks.map((track) => track.id)).toEqual([
      'cutaway_2',
      'cutaway_1',
      'v_main',
      'v_back',
    ]);
    for (const [index, assetId] of [
      [0, 'bottom'],
      [1, 'top'],
      [2, 'middle'],
    ] as const) {
      expect(clipOn(chain.project, index, assetId).crop).toEqual(PANEL);
    }
  });

  it('undoes to the empty timeline', () => {
    const chain = build();
    expect(undoAll(chain).tracks).toEqual(
      portraitProject(['top', 'middle', 'bottom']).timeline.tracks,
    );
  });

  it('no panel is reported buried — each one is moved clear of the others', () => {
    const { project } = build();
    expect(hiddenPictureClips(project)).toEqual([]);
    expect(critique(project).checks.find((c) => c.id === 'hidden_picture')?.status).toBe('pass');
  });

  it('is the project the engine render test measures', () => {
    matchesFixture('split-3up', build().project);
  });
});

describe('the two-up of a recorded call, as the podcast skill gives it', () => {
  const CALL = { x: 0.092, y: 0.262, width: 0.257, height: 0.436 };
  const PLACED = (x: number) => [
    { time: 0, property: 'scale', value: 0.778 },
    { time: 0, property: 'x', value: x },
    { time: 0, property: 'y', value: -56 },
  ];

  it('builds with one person a side, on a backdrop behind both', () => {
    const start = runChain(
      { ...portraitProject(['call']), resolution: { width: 1920, height: 1080 } },
      [
        () => ({
          name: 'add_clip',
          arguments: { trackId: 'v_main', assetId: 'call', start: 0, end: 1 },
        }),
      ],
    ).project;
    const main = (project: Project) =>
      project.timeline.tracks.find(({ id }) => id === 'v_main')!.clips[0]!.id;
    const { project } = runChain(start, [
      (now) => ({
        name: 'set_clip_crop',
        arguments: { clipId: main(now), crop: CALL, allowLetterbox: true },
      }),
      (now) => ({
        name: 'add_keyframes',
        arguments: { clipId: main(now), keyframes: PLACED(-456) },
      }),
      () => ({ name: 'add_track', arguments: { type: 'video', id: 'listener' } }),
      () => ({ name: 'set_track_flags', arguments: { trackId: 'listener', muted: true } }),
      () => ({
        name: 'add_clip',
        arguments: {
          trackId: 'listener',
          assetId: 'call',
          start: 0,
          end: 1,
          crop: { ...CALL, x: 0.665 },
        },
      }),
      (now) => ({
        name: 'add_keyframes',
        arguments: { clipId: clipOn(now, 0, 'call').id, keyframes: PLACED(456) },
      }),
      (now) => ({
        name: 'add_track',
        arguments: { type: 'overlay', id: 'backdrop', atIndex: now.timeline.tracks.length },
      }),
      () => ({
        name: 'add_shape',
        arguments: {
          shape: 'rounded-rect/filled',
          start: 0,
          end: 1,
          trackId: 'backdrop',
          box: { x: 50, y: 50, width: 178, height: 100 },
          fill: '#14264a',
          cornerRadius: 0,
        },
      }),
    ]);
    const filled = project.timeline.tracks.filter(({ clips }) => clips.length > 0);
    expect(filled.map(({ id }) => id)).toEqual(['listener', 'v_main', 'backdrop']);
    expect(hiddenPictureClips(project)).toEqual([]);
  });
});

// Skate runs 3, 4, 6, 7 and 8 (2026-12) were asked for the skater in colour over a treated copy of
// his own shot. Each cut him out, added the shot again on a track it had put behind him, and was
// refused: "a second copy ... cannot be seen behind the first". It is seen, round the cut-out.
describe('a cut-out over a treated copy of its own shot', () => {
  const WIDE_FRAME = { width: 1920, height: 1080 };
  const crop = { x: 0.03, y: 0.03, width: 0.94, height: 0.94 };
  const cutOutProject = (over: { masks?: unknown[]; crop?: typeof crop } = {}): Project =>
    parseProject({
      ...portraitProject(['wide', 'other']),
      resolution: WIDE_FRAME,
      timeline: {
        tracks: [
          {
            id: 'v_main',
            type: 'video',
            clips: [
              {
                id: 'subject',
                assetId: 'wide',
                trackId: 'v_main',
                start: 0,
                end: 1,
                sourceStart: 0,
                sourceEnd: 1,
                effects: [],
                keyframes: [],
                masks: over.masks ?? [{ ...ELLIPSE }],
                ...(over.crop ? { crop: over.crop } : {}),
              },
            ],
          },
          { id: 'plate', type: 'video', clips: [] },
        ],
        markers: [],
      },
    });
  const ELLIPSE = {
    kind: 'ellipse',
    id: 'cut',
    cx: 320,
    cy: 180,
    rx: 60,
    ry: 90,
    angle: 0,
  };
  const again = (trackId: string, assetId = 'wide'): Step => ({
    name: 'add_clip',
    arguments: { trackId, assetId, start: 0, end: 1, sourceStart: 0 },
  });
  const refusalOf = (project: Project, step: Step): string => {
    try {
      operationsForCall({ id: 'r', name: step.name, arguments: step.arguments }, { project });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('not refused');
  };

  it('lands behind the cut-out on the track named, framed like it, and undoes', () => {
    const start = cutOutProject({ crop });
    const chain = runChain(start, [() => again('plate')]);
    expect(chain.opTypes).toEqual([['add_clip', 'set_clip_crop']]);
    expect(clipOn(chain.project, 1, 'wide').crop).toEqual(crop);
    expect(hiddenPictureClips(chain.project)).toEqual([]);
    expect(undoAll(chain).tracks).toEqual(start.timeline.tracks);
  });

  it('keeps other footage behind the cut-out too', () => {
    const { project } = runChain(cutOutProject(), [() => again('plate', 'other')]);
    expect(project.timeline.tracks.map((track) => track.id)).toEqual(['v_main', 'plate']);
    expect(clipOn(project, 1, 'other').start).toBe(0);
  });

  it("puts a copy named on the cut-out's own track on the free track behind it", () => {
    const start = cutOutProject();
    const chain = runChain(start, [() => again('v_main')]);
    expect(clipOn(chain.project, 1, 'wide').trackId).toBe('plate');
    expect(undoAll(chain).tracks).toEqual(start.timeline.tracks);
  });

  it('still refuses a copy behind a shot that is not cut out, and says to cut it out first', () => {
    const off = [{ ...ELLIPSE, enabled: false }];
    const onEffect = [{ ...ELLIPSE, target: { kind: 'effect', effectId: 'grade' } }];
    for (const masks of [[], off, onEffect]) {
      const message = refusalOf(cutOutProject({ masks }), again('plate'));
      expect(message).toContain('cannot be seen behind the first');
      expect(message).toContain('first cut out subject (remove_background)');
    }
  });

  it('refuses a third copy behind the background that is already there', () => {
    const { project } = runChain(cutOutProject(), [() => again('plate')]);
    const message = refusalOf(project, again('plate'));
    expect(message).toContain('already shows these same frames');
    expect(message).toContain('is already the background behind the cut-out subject');
  });
});

// Run skate-hype-10, steps 9 to 11: the backgrounds were asked for behind the cut-outs, on the
// track the refusal named, and refused. "32.767" is 0.3 ms past the cut at 32.7667s, so the uncut
// next shot counted as picture in front of the copy.
describe('the backgrounds of run skate-hype-10', () => {
  const MATTE = { kind: 'ellipse', id: 'cut', cx: 320, cy: 180, rx: 60, ry: 90, angle: 0 };
  /** Track, first and last frame, source second, cut out: the finished project's `skate` row. */
  const SHOTS: readonly (readonly [number, number, number, boolean])[] = [
    [0, 50, 44.78, false],
    [50, 148, 146.05, true],
    [148, 222, 13.2, false],
    [923, 947, 158.49, false],
    [947, 983, 158.95, true],
    [983, 1018, 158.97, false],
    [1018, 1067, 195.3, false],
    [1067, 1115, 37.7, true],
    [1115, 1234, 280.3, false],
  ];
  const id = (track: string, frame: number): string =>
    `clip__${track}_wide_${String(Math.round((frame / 30) * 1000))}`;
  const run10 = (cutOut = true): Project => {
    const base = portraitProject(['wide', 'other']);
    return parseProject({
      ...base,
      resolution: { width: 1920, height: 1080 },
      assets: base.assets.map((asset) => ({ ...asset, durationSeconds: 400 })),
      timeline: {
        tracks: [
          { id: 'effects_1', type: 'effect', clips: [] },
          {
            id: 'skate',
            type: 'video',
            clips: SHOTS.map(([from, to, sourceStart, cut]) => ({
              id: id('skate', from),
              assetId: 'wide',
              trackId: 'skate',
              start: from / 30,
              end: to / 30,
              sourceStart,
              sourceEnd: sourceStart + (to - from) / 30,
              effects: [],
              keyframes: [],
              ...(cut && cutOut ? { masks: [MATTE] } : {}),
            })),
          },
          { id: 'music', type: 'audio', clips: [] },
        ],
        markers: [],
      },
    });
  };
  const track = (type: string, name: string, atIndex: number) => (): Step => ({
    name: 'add_track',
    arguments: { type, id: name, atIndex },
  });
  const copy = (trackId: string, start: number, end: number, sourceStart: number) => (): Step => ({
    name: 'add_clip',
    arguments: { trackId, assetId: 'wide', start, end, sourceStart, crop: null },
  });
  const title = [1.667, 4.933, 146.05] as const;
  const gap = [31.567, 32.767, 158.95] as const;
  const bowl = [35.567, 37.167, 37.7] as const;
  const batch = (trackId: string) => (): Step => ({
    name: 'add_clips',
    arguments: {
      trackId,
      clips: [
        { assetId: 'wide', start: 1.6667, end: 4.9333, sourceStart: 146.05 },
        { assetId: 'wide', start: 31.5667, end: 32.7667, sourceStart: 158.95 },
        { assetId: 'wide', start: 35.5667, end: 37.1667, sourceStart: 37.7 },
      ],
    },
  });
  const layout = (project: Project): readonly string[] =>
    project.timeline.tracks.map(
      ({ id: name, clips }) => `${name}: ${clips.map((clip) => clip.id).join(' ')}`,
    );
  const refusal = (project: Project, step: Step): string => {
    try {
      operationsForCall({ id: 'r', name: step.name, arguments: step.arguments }, { project });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('not refused');
  };
  const landed = (name: string): string =>
    `${name}: ${id(name, 50)} ${id(name, 947)} ${id(name, 1067)}`;

  it('lands the batch of step 9 on the track it named', () => {
    const { project } = runChain(run10(), [track('video', 'backdrop', 2), batch('backdrop')]);
    expect(layout(project)[2]).toBe(landed('backdrop'));
    expect(hiddenPictureClips(project)).toEqual([]);
  });

  it('lands steps 10 and 11 where they were asked, with a text track put in between', () => {
    const { project } = runChain(run10(), [
      track('video', 'backdrop', 2),
      copy('backdrop', ...title),
      track('overlay', 'bigtype', 2),
      track('video', 'bwback', 3),
      copy('bwback', ...gap),
      copy('bwback', ...bowl),
    ]);
    expect(layout(project).slice(2, 5)).toEqual([
      'bigtype: ',
      `bwback: ${id('bwback', 947)} ${id('bwback', 1067)}`,
      `backdrop: ${id('backdrop', 50)}`,
    ]);
  });

  it('moves a parked copy behind the cut-out, not in front of it (step 12)', () => {
    const { project } = runChain(run10(), [
      track('video', 'bwback', 2),
      copy('bwback', 60, 61.2, 158.95),
      () => ({
        name: 'move_clip',
        arguments: { clipId: 'clip__bwback_wide_60000', toTrackId: 'bwback', toStart: 31.567 },
      }),
    ]);
    expect(layout(project)[2]).toBe('bwback: clip__bwback_wide_60000');
  });

  it.each(['front', 'titles', 'nowhere'])(
    'puts copies named on "%s" on one new track behind, under the ids their name predicts',
    (named) => {
      const start = runChain(run10(), [track('video', 'front', 0), track('overlay', 'titles', 0)]);
      const chain = runChain(start.project, [batch(named)]);
      const { tracks } = chain.project.timeline;
      expect(tracks.map(({ id: name }) => name)).toEqual([
        'titles',
        'front',
        'effects_1',
        'skate',
        'background_1',
        'music',
      ]);
      expect(tracks[4]!.clips.map((clip) => clip.id)).toEqual(
        [50, 947, 1067].map((frame) => id(named, frame)),
      );
      expect(undoAll(chain).tracks).toEqual(start.project.timeline.tracks);
    },
  );

  it('never gives a copy the id of the cut-out it was named on top of, and says where it is', () => {
    const start = run10();
    const step = copy('skate', ...gap)();
    const ops = operationsForCall(
      { id: 'c', name: step.name, arguments: step.arguments },
      { project: start },
    );
    const { project } = runChain(start, [() => step]);
    expect(layout(project)[2]).toBe(`background_1: ${id('background_1', 947)}`);
    expect(backgroundNote(step, ops, start)).toBe(
      ` · placed as background: ${id('background_1', 947)} is on background_1, behind the ` +
        `cut-out ${id('skate', 947)}. skate could not show it there; use the ids given here.`,
    );
  });

  it('opens the background behind the cut-out when the same call opened a layer in front', () => {
    const { project } = runChain(run10(), [
      () => ({
        name: 'add_clips',
        arguments: {
          trackId: 'skate',
          clips: [
            { assetId: 'other', start: 5, end: 6, sourceStart: 0 },
            { assetId: 'wide', start: 31.567, end: 32.767, sourceStart: 158.95 },
          ],
        },
      }),
    ]);
    expect(project.timeline.tracks.map(({ id: name }) => name)).toEqual([
      'effects_1',
      'cutaway_1',
      'skate',
      'background_1',
      'music',
    ]);
  });

  it('keeps the background in front of uncut picture that is already behind the cut-out', () => {
    const { project } = runChain(run10(), [
      track('video', 'plate', 2),
      () => ({
        name: 'add_clip',
        arguments: { trackId: 'plate', assetId: 'other', start: 31.7, end: 32.5, sourceStart: 0 },
      }),
      track('video', 'low', 3),
      copy('low', ...gap),
    ]);
    const order = project.timeline.tracks.map(({ id: name }) => name);
    expect(order.indexOf('background_1')).toBe(order.indexOf('skate') + 1);
  });

  it('refuses every copy when nothing is cut out, and the advice it prints lands', () => {
    const start = runChain(run10(false), [track('video', 'backdrop', 2)]).project;
    const message = refusal(start, batch('backdrop')());
    expect(message).toContain('3 of the 3 entries were refused, so none landed.');
    for (const [entry, frame] of [50, 947, 1067].entries()) {
      expect(message).toContain(`Entry ${String(entry + 1)}: `);
      expect(message).toContain(`first cut out ${id('skate', frame)} (remove_background)`);
    }
    const advised = new Set([...message.matchAll(/first cut out (\S+)/g)].map((match) => match[1]));
    const followed: Project = {
      ...start,
      timeline: {
        ...start.timeline,
        tracks: start.timeline.tracks.map((lane) => ({
          ...lane,
          clips: lane.clips.map((clip) =>
            advised.has(clip.id)
              ? { ...clip, masks: run10().timeline.tracks[1]!.clips[1]!.masks! }
              : clip,
          ),
        })),
      },
    };
    expect(layout(runChain(followed, [batch('backdrop')]).project)[2]).toBe(landed('backdrop'));
  });

  it('names only the entries of a batch that are refused', () => {
    const { project } = runChain(run10(), [
      track('video', 'b', 2),
      copy('b', ...gap),
      copy('b', ...bowl),
    ]);
    const message = refusal(project, batch('b')());
    expect(message).toContain('2 of the 3 entries were refused');
    expect(message).not.toContain('Entry 1:');
    expect(message).toContain('Entry 2:');
    expect(message).toContain('Entry 3:');
  });
});
