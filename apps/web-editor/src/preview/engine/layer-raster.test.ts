import { describe, expect, it } from 'vitest';
import { framePlanAt } from '@framepilot/editor-core';
import {
  MaskLayerSchema,
  maskLayerFromLegacyMaskEffect,
  type Asset,
  type Clip,
  type Timeline,
} from '@framepilot/timeline-schema';
import {
  cappedDecodeSize,
  cropRect,
  fittedDecodeSize,
  pictureRasterStep,
  readerDecodeSize,
  textRasterStep,
  type PictureRasterStep,
} from './layer-raster.js';
import { stackAlphaAt } from '../masks/mask-stack.js';

const TARGET = { width: 1280, height: 720 };

const video = (id: string, width: number, height: number): Asset => ({
  id,
  path: `${id}.mp4`,
  kind: 'video',
  durationSeconds: 10,
  media: { width, height },
});

const clip = (id: string, assetId: string, extra: Partial<Clip> = {}): Clip => ({
  id,
  assetId,
  trackId: 't',
  start: 0,
  end: 4,
  sourceStart: 0,
  sourceEnd: 4,
  effects: [],
  keyframes: [],
  ...extra,
});

function stepFor(c: Clip, asset: Asset, t = 1): PictureRasterStep | null {
  const timeline: Timeline = { tracks: [{ id: 't', type: 'video', clips: [c] }] };
  const plan = framePlanAt(timeline, [asset], t, TARGET, { sourceFps: { [asset.id]: 30 } });
  const layer = plan.layers.find((l) => l.kind === 'picture');
  if (!layer) throw new Error('no picture layer');
  return pictureRasterStep(layer, c, asset, TARGET);
}

describe('layer raster steps mirror compile_timeline pixel decisions', () => {
  it('decodes a static landscape fit straight to the frame (swscale scaled path)', () => {
    const step = stepFor(clip('c', 'land'), video('land', 1920, 1080));
    expect(step).toMatchObject({
      decode: { kind: 'scaled', width: 1280, height: 720 },
      crop: null,
      resize: null,
      opacity: null,
      x: 0,
      y: 0,
      frame: 30,
    });
  });

  it('rounds a pillarboxed portrait to even dimensions and centres it to the nearest pixel', () => {
    // 1080x1920 at 0.375 = 405x720 → round(202.5) = 202 (banker's) → 404 wide.
    expect(fittedDecodeSize({ width: 1080, height: 1920 }, TARGET)).toEqual({
      width: 404,
      height: 720,
    });
    const step = stepFor(clip('c', 'port'), video('port', 1080, 1920));
    // It covers 437.5 to 842.5: the 405 it is, one more than ffmpeg's even width.
    expect(step).toMatchObject({ resize: { width: 405, height: 720 }, x: 437, y: 0 });
  });

  it('never upscales in the decoder: a small source is converted at its own size and resized by Pillow', () => {
    const step = stepFor(clip('c', 'small'), video('small', 640, 360));
    expect(step).toMatchObject({
      decode: { kind: 'native' },
      resize: { width: 1280, height: 720 },
      x: 0,
      y: 0,
    });
  });

  it('decodes an opacity-keyframed clip natively, resizes to the frame, and masks it', () => {
    const c = clip('c', 'square', {
      keyframes: [
        { property: 'opacity', time: 0, value: 0.5, easing: 'linear' },
        { property: 'opacity', time: 4, value: 0.5, easing: 'linear' },
      ],
    } as Partial<Clip>);
    const step = stepFor(c, video('square', 1080, 1080));
    expect(step?.decode).toEqual({ kind: 'native' });
    expect(step?.opacity).toBe(0.5);
    expect(step?.resize?.height).toBe(720);
    expect(step).toMatchObject({ resize: { width: 720 }, x: 280, y: 0 });
  });

  it('resizes a stretched clip to a per-axis size around the same centre', () => {
    const kf = (property: string, value: number) =>
      ({ id: property, property, time: 0, value, easing: 'linear' }) as const;
    const c = clip('c', 'square', {
      keyframes: [kf('scale', 0.5), kf('scaleX', 1.5), kf('scaleY', 0.8), kf('x', 30)],
    });
    const step = stepFor(c, video('square', 1080, 1080));
    // 1080² fits 720² (base 2/3); × 0.5 = 360²; stretched to 540 × 288.
    expect(step?.resize).toEqual({ width: 540, height: 288 });
    expect(step?.x).toBe(640 + 30 - 540 / 2);
    expect(step?.y).toBe(360 - 288 / 2);
    // A stretch of exactly 1 on both axes is the unstretched placement.
    const unit = stepFor(
      clip('c', 'square', { keyframes: [kf('scale', 0.5), kf('scaleX', 1), kf('scaleY', 1)] }),
      video('square', 1080, 1080),
    );
    const plain = stepFor(
      clip('c', 'square', { keyframes: [kf('scale', 0.5)] }),
      video('square', 1080, 1080),
    );
    expect(unit).toEqual(plain);
  });

  it('draws a transition under-layer with its shot’s own reframe, not fitted (AL40)', () => {
    // Harness run 16: 16:9 shots reframed to fill a portrait frame. The shot under a luma
    // fade was drawn fitted, and its letterbox bars showed through the whole ramp.
    const portrait = { width: 1080, height: 1920 };
    const land = video('land', 1920, 1080);
    const fill = 1920 / 607.5;
    const kf = (id: string, property: string, time: number, value: number) =>
      ({ id, property, time, value, easing: 'linear' }) as const;
    const outgoing = clip('a', 'land', {
      end: 2,
      sourceEnd: 2,
      keyframes: [
        kf('s0', 'scale', 0, fill),
        kf('s1', 'scale', 2, fill),
        kf('x0', 'x', 0, 150),
        kf('x1', 'x', 1, -200),
      ],
    });
    const incoming = clip('b', 'land', {
      start: 2,
      end: 4,
      sourceStart: 4,
      sourceEnd: 6,
      effects: [
        {
          id: 'b__transition',
          type: 'transition',
          params: { kind: 'luma-fade', durationSeconds: 0.6, fromClipId: 'a' },
          keyframes: [],
        },
      ],
    });
    const timeline: Timeline = {
      tracks: [{ id: 't', type: 'video', clips: [outgoing, incoming] }],
    };
    const stepAt = (t: number, role: 'clip' | 'underlay') => {
      const plan = framePlanAt(timeline, [land], t, portrait, { sourceFps: { land: 30 } });
      const layer = plan.layers.find((l) => l.role === role && l.clipId === 'a');
      if (!layer) throw new Error(`no ${role} layer for a at ${t}`);
      return pictureRasterStep(layer, outgoing, land, portrait);
    };

    const under = stepAt(2.25, 'underlay');
    // Filled, panned to its held last keyframe: 3413.3 wide, from -1366.7 to 2046.7.
    expect(under).toMatchObject({ resize: { width: 3414, height: 1920 }, x: -1367, y: 0 });
    // Exactly where the shot itself sat just before the cut.
    const own = stepAt(1.9, 'clip');
    expect([under?.x, under?.y, under?.resize]).toEqual([own?.x, own?.y, own?.resize]);
  });

  describe('a masked shot under a transition (#161)', () => {
    const land = video('land', 1920, 1080);
    const kf = (property: string, sourceTime: number, value: number) => ({
      id: `${property}@${sourceTime}`,
      property,
      sourceTime,
      value,
      easing: 'linear',
    });
    // 640 px wide, moving right 100 px a source second; the keyframes run past the cut.
    const moving = MaskLayerSchema.parse({
      id: 'm',
      kind: 'rectangle',
      cx: 420,
      cy: 240,
      width: 640,
      height: 360,
      keyframes: [kf('cx', 1, 420), kf('cx', 3, 620)],
    });
    const matte = MaskLayerSchema.parse({
      id: 'cut',
      kind: 'matte',
      artifact: {
        key: 'a'.repeat(64),
        files: [
          { name: 'matte.mkv', sha256: 'e'.repeat(64) },
          { name: 'frames.json', sha256: 'f'.repeat(64) },
        ],
        width: 1920,
        height: 1080,
        coverage: { sourceStart: 0, sourceEnd: 2 },
        packId: 'p',
        packVersion: '1',
        modelDigests: [],
      },
    });
    const underAt = (outgoing: Clip, t: number) => {
      const incoming = clip('b', 'land', {
        start: 2,
        end: 4,
        sourceStart: 6,
        sourceEnd: 8,
        effects: [
          {
            id: 'b__transition',
            type: 'transition',
            params: { kind: 'luma-fade', durationSeconds: 0.6, fromClipId: 'a' },
            keyframes: [],
          },
        ],
      });
      const timeline: Timeline = {
        tracks: [{ id: 't', type: 'video', clips: [outgoing, incoming] }],
      };
      const plan = framePlanAt(timeline, [land], t, TARGET, { sourceFps: { land: 30 } });
      const layer = plan.layers.find((l) => l.role === 'underlay' && l.clipId === 'a');
      if (!layer) throw new Error(`no underlay at ${t}`);
      return { layer, step: pictureRasterStep(layer, outgoing, land, TARGET) };
    };
    const outgoing = (extra: Partial<Clip>) =>
      clip('a', 'land', { end: 2, sourceStart: 0, sourceEnd: 2, ...extra });

    it('keeps its mask, at the source second of the picture it shows', () => {
      const { step } = underAt(outgoing({ masks: [moving] }), 2.5);
      expect(step?.opacity).toBe(1);
      expect(step?.mask?.stack.alpha.map((mask) => mask.id)).toEqual(['m']);
      expect(step?.mask?.stack.clock(step.mask.clipTime)).toBeCloseTo(2.5, 9);
      // Centred on 570 of 1920 → 25 to 89 px of a 192 px raster.
      const alpha = stackAlphaAt(step!.mask!.stack, { kind: 'alpha' }, 192, 108, 0)!;
      const row = 20 * 192;
      expect([alpha[row + 23], alpha[row + 26], alpha[row + 87], alpha[row + 90]]).toEqual([
        0, 1, 1, 0,
      ]);
    });

    it('follows a retimed shot at its own rate', () => {
      const slow = outgoing({ masks: [moving], speed: 0.5, sourceEnd: 1 });
      const { step } = underAt(slow, 2.5);
      expect(step?.mask?.stack.clock(0)).toBeCloseTo(1.25, 9);
    });

    it('draws a matte the plan reads at the nearest frame it holds', () => {
      const { layer, step } = underAt(outgoing({ masks: [matte] }), 2.5);
      expect(layer.mask?.layers[0]?.matte).toEqual({
        artifactKey: 'a'.repeat(64),
        sourceFrame: 75,
        outsideArtifact: 'hold-nearest',
      });
      expect(step?.mask?.stack.mattes.map((mask) => mask.id)).toEqual(['cut']);
    });

    it('is drawn whole when the shot has no mask', () => {
      const { step } = underAt(outgoing({}), 2.5);
      expect(step?.mask).toBeNull();
      expect(step?.opacity).toBeNull();
    });
  });

  it('caps a cropped clip decode and slices the crop with int() bounds', () => {
    const c = clip('c', 'land', { crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 } });
    // cap = ceil(1280 / 0.5 * 1.25) = 3200 ≥ 1920: no scaling in the decoder.
    expect(cappedDecodeSize({ width: 1920, height: 1080 }, 3200)).toBeNull();
    const step = stepFor(c, video('land', 1920, 1080));
    expect(step?.decode).toEqual({ kind: 'native' });
    expect(step?.crop).toEqual({ x: 480, y: 108, width: 960, height: 864 });
    expect(cropRect(c, { width: 1920, height: 1080 })).toEqual(step?.crop);
  });

  it('returns null for an asset with no measurable size', () => {
    const asset: Asset = { id: 'x', path: 'x.mp4', kind: 'video', durationSeconds: 4 };
    expect(stepFor(clip('c', 'x'), asset)).toBeNull();
  });

  it('carries the clip mask stack into the alpha pass at the clip opacity', () => {
    const land = video('land', 1920, 1080);
    const host = clip('c', 'land');
    const mask = MaskLayerSchema.parse(
      maskLayerFromLegacyMaskEffect(
        {
          id: 'c__mask',
          params: { shape: 'ellipse', bounds: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
          keyframes: [],
        },
        host as unknown as Record<string, unknown>,
        { width: 1920, height: 1080 },
      ),
    );
    const step = stepFor({ ...host, masks: [mask] }, land);
    expect(step?.opacity).toBe(1);
    expect(step?.mask?.stack.alpha.map((layer) => layer.kind)).toEqual(['ellipse']);
    expect(step?.maskRefusal).toBeNull();
    expect(stepFor(host, land)?.mask).toBeNull();
  });

  it('refuses, visibly, a stack the export cannot draw yet and keeps effect ids', () => {
    const land = video('land', 1920, 1080);
    const host = {
      ...clip('c', 'land'),
      effects: [{ id: 'g1', type: 'color_grade', params: { exposure: 0.5 } }],
    } as unknown as Clip;
    // A key cannot be fixed to the frame: it reads the clip's own picture (MK9.1).
    const frameSpace = MaskLayerSchema.parse({
      id: 'k',
      kind: 'key',
      model: 'hsl',
      space: 'frame',
    });
    const step = stepFor({ ...host, masks: [frameSpace] }, land);
    expect(step?.mask).toBeNull();
    expect(step?.maskRefusal?.task).toBeNull();
    expect(step?.maskRefusal?.message).toMatch(/Set its space to Source/);
    expect(stepFor(host, land)?.effectIds).toEqual(['g1']);
  });

  it('gives each stacked grade its own id, so a mask on the second grade limits it', () => {
    const land = video('land', 1920, 1080);
    const host = {
      ...clip('c', 'land'),
      effects: [
        { id: 'look', type: 'color_grade', params: { exposure: 0.5 } },
        { id: 'c__blur', type: 'blur', params: { amount: 0.04 } },
        { id: 'c__grade_2', type: 'color_grade', params: { exposure: -0.6 } },
      ],
    } as unknown as Clip;
    const darken = MaskLayerSchema.parse({
      ...maskLayerFromLegacyMaskEffect(
        {
          id: 'm',
          params: { shape: 'rectangle', bounds: { x: 0, y: 0.5, width: 1, height: 0.5 } },
          keyframes: [],
        },
        host as unknown as Record<string, unknown>,
        { width: 1920, height: 1080 },
      ),
      target: { kind: 'effect', effectId: 'c__grade_2' },
    });
    const step = stepFor({ ...host, masks: [darken] }, land);
    // Plan order is every grade in clip order, then the blur; each maps to its own clip effect.
    expect(step?.effects.map((effect) => effect.type)).toEqual([
      'color_grade',
      'color_grade',
      'blur',
    ]);
    expect(step?.effectIds).toEqual(['look', 'c__grade_2', 'c__blur']);
    expect(step?.mask?.stack.byEffect.has('c__grade_2')).toBe(true);
  });

  it('keeps each correction on its own mask when the base grade was written after it (#159)', () => {
    const land = video('land', 1920, 1080);
    const limiting = (id: string, effectId: string) =>
      MaskLayerSchema.parse({
        id,
        kind: 'ellipse',
        cx: 960,
        cy: 540,
        rx: 200,
        ry: 200,
        target: { kind: 'effect', effectId },
      });
    const host = {
      ...clip('c', 'land'),
      effects: [
        { id: 'sky', type: 'color_grade', params: { exposure: -0.6 } },
        { id: 'face', type: 'color_grade', params: { exposure: 0.5 } },
        { id: 'base', type: 'color_grade', params: { temperature: 0.2 } },
      ],
      masks: [limiting('m_face', 'face'), limiting('m_sky', 'sky')],
    } as unknown as Clip;
    const step = stepFor(host, land);
    expect(step?.effects.map((effect) => effect.params)).toEqual([
      { temperature: 0.2 },
      { exposure: -0.6 },
      { exposure: 0.5 },
    ]);
    expect(step?.effectIds).toEqual(['base', 'sky', 'face']);
  });

  it('stretches the upright height of a quarter-turned anamorphic source (PX2.11)', () => {
    // Upright storage 1080x1440 (stored 1440x1080, turned 90), PAR 4/3: displays 1080x1920.
    expect(readerDecodeSize({ width: 1080, height: 1440 }, null, null, 4 / 3, 90)).toEqual({
      width: 1080,
      height: 1920,
    });
    expect(readerDecodeSize({ width: 1440, height: 1080 }, null, null, 4 / 3, 0)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(
      readerDecodeSize(
        { width: 1080, height: 1440 },
        null,
        { width: 1280, height: 720 },
        4 / 3,
        90,
      ),
    ).toEqual({ width: 404, height: 720 });
  });
});

describe('stills and titles take the picture pipeline (plan/elements EL2a)', () => {
  const still = (width: number, height: number): Asset => ({
    id: 'png',
    path: 'still.png',
    kind: 'image',
    media: { width, height },
  });
  const opacity = (value: number) =>
    [{ id: 'o', property: 'opacity', time: 0, value, easing: 'linear' }] as Clip['keyframes'];

  it('crops a still and draws its opacity, as the export does', () => {
    const c = clip('s', 'png', {
      crop: { x: 0, y: 0, width: 0.5, height: 1 },
      keyframes: opacity(0.25),
    });
    const step = stepFor(c, still(800, 400));
    expect(step?.crop).toEqual({ x: 0, y: 0, width: 400, height: 400 });
    expect(step?.opacity).toBe(0.25);
    // The 400x400 crop fits the 1280x720 frame by height.
    expect(step?.resize).toEqual({ width: 720, height: 720 });
  });

  it('draws a still’s legacy wipe and catalog transition', () => {
    const wiped = clip('s', 'png', {
      effects: [
        {
          id: 'w',
          type: 'transition',
          params: { kind: 'wipe', durationSeconds: 2 },
          keyframes: [],
        },
      ],
    });
    expect(stepFor(wiped, still(800, 600), 0.5)?.wipe).not.toBeNull();
    const dissolved = clip('s', 'png', {
      effects: [
        {
          id: 'd',
          type: 'transition',
          params: { kind: 'soft-dissolve', durationSeconds: 2 },
          keyframes: [],
        },
      ],
    });
    expect(stepFor(dissolved, still(800, 600), 0.5)?.transitions).toHaveLength(1);
  });

  const ellipseMask = (host: Clip) =>
    MaskLayerSchema.parse(
      maskLayerFromLegacyMaskEffect(
        {
          id: 's__mask',
          params: { shape: 'ellipse', bounds: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
          keyframes: [],
        },
        host as unknown as Record<string, unknown>,
        { width: 800, height: 600 },
      ),
    );
  const outline = {
    id: 's__edge',
    type: 'edge_style',
    params: { kind: 'stroke', widthPx: 8, red: 0, green: 0, blue: 255 },
    keyframes: [],
  };

  it('draws a still’s mask stack in its own pixels, as the export does (EL2b)', () => {
    const host = clip('s', 'png');
    const step = stepFor({ ...host, masks: [ellipseMask(host)] }, still(800, 600));
    expect(step?.mask?.stack.alpha.map((mask) => mask.id)).toEqual(['s__mask']);
    expect(step?.maskRefusal).toBeNull();
  });

  it('outlines a still around its own alpha, with or without a mask (EL2b)', () => {
    const host = clip('s', 'png', { effects: [outline] });
    const bare = stepFor(host, still(800, 600));
    expect(bare?.mask).toBeNull();
    expect(bare?.edgeStyles.map((style) => style.kind)).toEqual(['stroke']);
    // The 800x600 still is drawn at its own size here, so a source pixel is a raster pixel.
    expect(bare?.ownAlphaEdges).toEqual({ scale: 1 });
    const masked = stepFor({ ...host, masks: [ellipseMask(host)] }, still(800, 600));
    expect(masked?.edgeStyles).toHaveLength(1);
    expect(masked?.ownAlphaEdges).toEqual({ scale: 1 });
  });

  it('keeps a video’s edge styles on its stack alone: it has no alpha of its own', () => {
    const host = clip('c', 'land', { effects: [outline] });
    const step = stepFor(host, video('land', 1920, 1080));
    expect(step?.edgeStyles).toEqual([]);
    expect(step?.ownAlphaEdges).toBeNull();
  });

  it('draws a background removal on a still: its one matte frame, under the stack', () => {
    const host = clip('s', 'png');
    const matte = MaskLayerSchema.parse({
      id: 's__matte',
      kind: 'matte',
      artifact: {
        key: 'a'.repeat(64),
        files: [
          { name: 'matte.mkv', sha256: 'e'.repeat(64) },
          { name: 'frames.json', sha256: 'f'.repeat(64) },
          { name: 'report.json', sha256: 'd'.repeat(64) },
        ],
        width: 800,
        height: 600,
        coverage: { sourceStart: 0, sourceEnd: 4 },
        packId: 'p',
        packVersion: '1',
        modelDigests: [],
      },
      decontaminate: false,
    });
    const step = stepFor({ ...host, masks: [matte] }, still(800, 600));
    expect(step?.maskRefusal ?? null).toBeNull();
    expect(step?.mask?.stack.mattes.map((mask) => mask.id)).toEqual(['s__matte']);
  });

  it('refuses, visibly, a tracked mask on a still: a photo has no motion to follow', () => {
    const host = clip('s', 'png');
    const tracked = MaskLayerSchema.parse({
      id: 's__tracked',
      kind: 'rectangle',
      cx: 400,
      cy: 300,
      width: 200,
      height: 200,
      tracking: {
        artifact: { key: 'a'.repeat(64), sha256: 'b'.repeat(64) },
        method: 'position',
        referenceSourceTime: 1,
      },
    });
    const step = stepFor({ ...host, masks: [tracked] }, still(800, 600));
    expect(step?.mask).toBeNull();
    expect(step?.maskRefusal?.message).toBe(
      'A tracked mask needs video, and this clip is a still image. Remove that mask, or draw a shape mask on the photo instead.',
    );
  });

  const title = (params: Record<string, unknown>, extra: Partial<Clip> = {}): Clip =>
    clip('t', '__text__', {
      effects: [{ id: 't__text', type: 'text', params: { text: 'Hi', ...params }, keyframes: [] }],
      ...extra,
    });

  function titleStep(c: Clip, t: number): PictureRasterStep | null {
    const timeline: Timeline = { tracks: [{ id: 't', type: 'overlay', clips: [c] }] };
    const layer = framePlanAt(timeline, [], t, TARGET).layers.find((l) => l.kind === 'text');
    if (!layer) throw new Error('no text layer');
    return textRasterStep(layer, c, { width: 200, height: 100 }, { x: 640, y: 360 });
  }

  function titleStepWith(c: Clip, frameScale: number): PictureRasterStep | null {
    const timeline: Timeline = { tracks: [{ id: 't', type: 'overlay', clips: [c] }] };
    const layer = framePlanAt(timeline, [], 1, TARGET).layers.find((l) => l.kind === 'text');
    if (!layer) throw new Error('no text layer');
    return textRasterStep(
      layer,
      c,
      { width: 200, height: 100 },
      { x: 640, y: 360 },
      { frameScale },
    );
  }

  it('cuts a title with a Frame-space mask and traces its glyphs (EL2b)', () => {
    const frameMask = MaskLayerSchema.parse({
      id: 't__mask',
      kind: 'rectangle',
      space: 'frame',
      cx: 320,
      cy: 360,
      width: 640,
      height: 720,
    });
    const traced = title(
      {},
      {
        masks: [frameMask],
        effects: [
          { id: 't__text', type: 'text', params: { text: 'Hi' }, keyframes: [] },
          {
            id: 't__edge',
            type: 'edge_style',
            params: { kind: 'stroke', widthPx: 4, red: 0, green: 0, blue: 0 },
            keyframes: [],
          },
        ],
      },
    );
    const step = titleStepWith(traced, 0.5);
    expect(step?.mask?.stack.alpha.map((mask) => mask.id)).toEqual(['t__mask']);
    expect(step?.edgeStyles.map((style) => style.kind)).toEqual(['stroke']);
    // Frame pixels at the project's size, drawn on a half-size monitor: half a raster pixel each.
    expect(step?.ownAlphaEdges).toEqual({ scale: 0.5 });
  });

  it('refuses, visibly, a mask drawn on a title’s own picture, naming the remedy', () => {
    const drawn = MaskLayerSchema.parse({
      id: 't__mask',
      kind: 'ellipse',
      cx: 50,
      cy: 50,
      rx: 20,
      ry: 20,
    });
    const step = titleStepWith(title({}, { masks: [drawn] }), 1);
    expect(step?.mask).toBeNull();
    expect(step?.maskRefusal?.message).toBe(
      "This mask is drawn on the title's own picture, which has no fixed size: set its space to Frame, or use a track matte.",
    );
  });

  it('draws a title’s opacity keyframe', () => {
    expect(titleStep(title({}, { keyframes: opacity(0.25) }), 1)?.opacity).toBe(0.25);
    expect(titleStep(title({}), 1)?.opacity).toBeNull();
  });

  it('pops a title in from smaller and settles at its own size', () => {
    const popping = title({ inAnimation: 'pop', animDurationSeconds: 0.4 });
    const early = titleStep(popping, 0.1);
    // 0.7 + 0.3 × 0.25 = 0.775 of 200x100, around the layout centre: 155 x 77.5, whose edges
    // at 321.25 and 398.75 round to 78 rows.
    expect(early?.opacity).toBe(0.25);
    expect(early?.resize).toEqual({ width: 155, height: 78 });
    expect(early).toMatchObject({ x: 562, y: 321 });
    const settled = titleStep(popping, 1);
    expect(settled?.resize).toBeNull();
    expect(settled?.x).toBe(540);
  });

  it('stretches a title per axis around its layout centre', () => {
    const wide = title(
      {},
      {
        keyframes: [{ id: 'sx', property: 'scaleX', time: 0, value: 2, easing: 'linear' }],
      },
    );
    const step = titleStep(wide, 1);
    expect(step?.resize).toEqual({ width: 400, height: 100 });
    expect(step?.x).toBe(640 - 200);
    expect(step?.y).toBe(360 - 50);
  });

  it('slides a title up by a share of the frame height', () => {
    const sliding = title({ inAnimation: 'slide-up', animDurationSeconds: 0.4 });
    // At t=0 it sits 5% of 720 = 36px below its place.
    expect(titleStep(sliding, 0)?.y).toBe(310 + 36);
    expect(titleStep(sliding, 1)?.y).toBe(310);
  });
});
