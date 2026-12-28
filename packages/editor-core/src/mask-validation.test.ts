/**
 * Validator rules for the v22 mask stack, exercised through `validatePatch` exactly as every
 * product path calls it.
 */
import { describe, expect, it } from 'vitest';
import {
  MaskLayerSchema,
  type Asset,
  type MaskLayer,
  type MaskLayerInput,
  type Timeline,
} from '@framepilot/timeline-schema';
import type { AnyOperation } from './patch.js';
import { validatePatch, type ValidateOptions } from './validator.js';

const SHA = 'd'.repeat(64);
const measured: Asset[] = [
  { id: 'a1', path: 'a.mp4', kind: 'video', media: { width: 1920, height: 1080 } },
  { id: 'a2', path: 'b.mp4', kind: 'video', media: { width: 1920, height: 1080 } },
];
const unmeasured: Asset[] = [
  { id: 'a1', path: 'a.mp4', kind: 'video' },
  { id: 'a2', path: 'b.mp4', kind: 'video' },
];

const parse = (input: MaskLayerInput): MaskLayer => MaskLayerSchema.parse(input);
const rect = (id: string, over: Record<string, unknown> = {}): MaskLayerInput =>
  ({ kind: 'rectangle', id, cx: 10, cy: 10, width: 5, height: 5, ...over }) as MaskLayerInput;
const matte = (id: string, over: Record<string, unknown> = {}): MaskLayerInput =>
  ({
    kind: 'matte',
    id,
    artifact: {
      key: SHA,
      files: [{ name: 'matte.mkv', sha256: SHA }],
      width: 1920,
      height: 1080,
      coverage: { sourceStart: 2, sourceEnd: 6 },
      packId: 'subject-matte',
      packVersion: '1.0.0',
      modelDigests: [SHA],
      ...over,
    },
  }) as MaskLayerInput;

function timeline(c1Masks: MaskLayerInput[] = [], c2Masks: MaskLayerInput[] = []): Timeline {
  const clip = (id: string, assetId: string, start: number, masks: MaskLayerInput[]) => ({
    id,
    assetId,
    trackId: 'v1',
    start,
    end: start + 4,
    sourceStart: 2,
    sourceEnd: 6,
    effects: [],
    keyframes: [],
    ...(masks.length > 0 ? { masks: masks.map(parse) } : {}),
  });
  return {
    tracks: [
      {
        id: 'v1',
        type: 'video',
        clips: [clip('c1', 'a1', 0, c1Masks), clip('c2', 'a2', 4, c2Masks)],
      },
      {
        id: 'fx',
        type: 'effect',
        clips: [],
        effectLayers: [
          {
            id: 'L1',
            effectId: 'gaussian-blur',
            kind: 'blur-gaussian',
            start: 0,
            end: 2,
            params: {},
            keyframes: [],
          },
        ],
      },
    ],
  };
}

const validate = (
  base: Timeline,
  operations: readonly unknown[],
  options: ValidateOptions = { assets: measured },
) => validatePatch(base, { operations: operations as AnyOperation[] }, options);

const codes = (result: ReturnType<typeof validate>) =>
  result.issues.map((issue) => `${issue.severity}:${issue.code}`);

describe('mask validator rules', () => {
  it('refuses what a still or a title cannot take, with the sentence the export uses (EL2b)', () => {
    const photo: Asset[] = [
      { id: 'a1', path: 'a.png', kind: 'image', media: { width: 1920, height: 1080 } },
      ...measured.slice(1),
    ];
    // A photo's background removal is its one frame, held for the whole clip.
    expect(
      validate(timeline(), [{ type: 'add_mask', clipId: 'c1', mask: matte('bg') }], {
        assets: photo,
      }).valid,
    ).toBe(true);
    // A tracked mask follows motion a photo does not have.
    const tracked = validate(
      timeline(),
      [
        {
          type: 'add_mask',
          clipId: 'c1',
          mask: rect('t', {
            tracking: {
              artifact: { key: SHA, sha256: SHA },
              method: 'position',
              referenceSourceTime: 3,
            },
          }),
        },
      ],
      { assets: photo },
    );
    expect(tracked.valid).toBe(false);
    expect(tracked.issues.map((issue) => issue.message)).toContain(
      "Tracked mask 't' on clip 'c1' needs video, and this clip is a still image. Remove that mask, or draw a shape mask on the photo instead.",
    );
    // A shape drawn on a photo is what a still takes.
    expect(
      validate(timeline(), [{ type: 'add_mask', clipId: 'c1', mask: rect('m') }], {
        assets: photo,
      }).valid,
    ).toBe(true);

    const titled = timeline();
    titled.tracks[0]!.clips[0] = { ...titled.tracks[0]!.clips[0]!, assetId: '__text__' };
    const drawn = validate(titled, [{ type: 'add_mask', clipId: 'c1', mask: rect('m') }]);
    expect(drawn.valid).toBe(false);
    expect(drawn.issues.map((issue) => issue.message)).toContain(
      "Mask 'm' on clip 'c1' is drawn on the title's own picture, which has no fixed size: set its space to Frame, or use a track matte.",
    );
    const onFrame = validate(titled, [
      { type: 'add_mask', clipId: 'c1', mask: rect('m', { space: 'frame' }) },
    ]);
    expect(onFrame.valid).toBe(true);
    const removal = validate(titled, [{ type: 'add_mask', clipId: 'c1', mask: matte('bg') }]);
    expect(removal.issues.map((issue) => issue.message)).toContain(
      "Background removal on clip 'c1' needs video, and this clip is a title. Remove that mask.",
    );
  });

  it('refuses a pixel mask on media nobody measured, and accepts it once measured', () => {
    const op = { type: 'add_mask', clipId: 'c1', mask: rect('m') };
    const refused = validate(timeline(), [op], { assets: unmeasured });
    expect(refused.valid).toBe(false);
    expect(codes(refused)).toEqual(['error:mask_needs_media_dimensions']);
    expect(refused.issues[0]!.message).toMatch(/Measure this media first/);
    expect(validate(timeline(), [op]).valid).toBe(true);
    // Without asset evidence the rule is skipped, not guessed.
    expect(validate(timeline(), [op], {}).valid).toBe(true);
  });

  it('surfaces a migrated normalised mask as a warning without blocking edits to the clip', () => {
    const base = timeline([
      rect('legacy', { units: 'normalized', cx: 0.5, cy: 0.5, width: 0.2, height: 0.2 }),
    ]);
    const result = validate(
      base,
      [{ type: 'update_mask', clipId: 'c1', maskId: 'legacy', changes: { opacity: 0.5 } }],
      {
        assets: unmeasured,
      },
    );
    expect(result.valid).toBe(true);
    expect(codes(result)).toEqual(['warning:mask_needs_media_dimensions']);
  });

  it('refuses authored keyframes outside the source range plus the handle, with a message that never varies', () => {
    const base = timeline([rect('m')]);
    const keyframeAt = (sourceTime: number) =>
      validate(base, [
        {
          type: 'add_mask_keyframe',
          clipId: 'c1',
          maskId: 'm',
          keyframe: { id: 'k', sourceTime, property: 'cx', value: 1 },
        },
      ]);
    expect(keyframeAt(6.9).valid).toBe(true);
    expect(keyframeAt(1.1).valid).toBe(true);
    const late = keyframeAt(9);
    const later = keyframeAt(42.5);
    expect(codes(late)).toEqual(['error:mask_keyframe_out_of_range']);
    // The repeated-failure guard keys on this text: the magnitude must not be in it.
    expect(later.issues[0]!.message).toBe(late.issues[0]!.message);
    expect(late.issues[0]!.message).toMatch(/SOURCE time/);
    // Timeline seconds passed where source seconds belong land before the in-point.
    expect(keyframeAt(0).valid).toBe(false);
  });

  it('does not re-judge existing keyframes when an unrelated field changes', () => {
    const base = timeline([
      rect('m', { keyframes: [{ id: 'old', sourceTime: 30, property: 'cx', value: 1 }] }),
    ]);
    expect(
      validate(base, [{ type: 'update_mask', clipId: 'c1', maskId: 'm', changes: { name: 'x' } }])
        .valid,
    ).toBe(true);
  });

  it('refuses the retired mask effect type in a clip written wholesale', () => {
    const result = validate(timeline(), [
      {
        type: 'add_layer',
        layerId: 'v2',
        layerType: 'video',
        atIndex: 0,
        clips: [
          {
            id: 'n',
            assetId: 'a1',
            trackId: 'v2',
            start: 0,
            end: 1,
            sourceStart: 0,
            sourceEnd: 1,
            effects: [{ id: 'n__mask', type: 'mask', params: { shape: 'ellipse' }, keyframes: [] }],
            keyframes: [],
          },
        ],
      },
    ]);
    expect(codes(result)).toEqual(['error:unsupported_effect']);
    expect(result.issues[0]!.message).toMatch(/Use add_mask/);
  });

  it('detects layer masks that loop, and layer masks that read nothing', () => {
    const base = timeline([
      { kind: 'layer', id: 'from-c2', source: { kind: 'clip', clipId: 'c2' } } as MaskLayerInput,
    ]);
    const loop = validate(base, [
      {
        type: 'add_mask',
        clipId: 'c2',
        mask: { kind: 'layer', id: 'from-c1', source: { kind: 'clip', clipId: 'c1' } },
      },
    ]);
    expect(codes(loop)).toEqual(['error:mask_layer_cycle']);
    const viaTrack = validate(base, [
      {
        type: 'add_mask',
        clipId: 'c2',
        mask: { kind: 'layer', id: 't', source: { kind: 'track', trackId: 'v1' } },
      },
    ]);
    expect(codes(viaTrack)).toContain('error:mask_layer_cycle');
    const dangling = validate(timeline(), [
      {
        type: 'add_mask',
        clipId: 'c1',
        mask: { kind: 'layer', id: 'x', source: { kind: 'clip', clipId: 'ghost' } },
      },
    ]);
    expect(codes(dangling)).toEqual(['error:missing_reference']);
    // A disabled layer mask reads nothing, so it cannot close a loop.
    const disabled = validate(base, [
      {
        type: 'add_mask',
        clipId: 'c2',
        mask: { kind: 'layer', id: 'off', enabled: false, source: { kind: 'clip', clipId: 'c1' } },
      },
    ]);
    expect(disabled.valid).toBe(true);
    // A track matte takes its edge from its source: expansion and feathers are refused (MK8.2).
    const feathered = validate(timeline(), [
      {
        type: 'add_mask',
        clipId: 'c1',
        mask: {
          kind: 'layer',
          id: 'f',
          source: { kind: 'clip', clipId: 'c2' },
          featherOuterPx: 4,
        },
      },
    ]);
    expect(codes(feathered)).toEqual(['error:invalid_mask']);
    expect(feathered.issues[0]!.message).toMatch(/finesse controls/);
  });

  it('lets a track matte read a title or a shape on an overlay lane, and refuses what draws no picture (AL31a)', () => {
    const synthetic = (id: string, assetId: string, trackId: string) => ({
      id,
      assetId,
      trackId,
      start: 0,
      end: 4,
      sourceStart: 0,
      sourceEnd: 4,
      effects: [],
      keyframes: [],
    });
    const withLanes: Timeline = {
      tracks: [
        ...timeline().tracks,
        {
          id: 'o1',
          type: 'overlay',
          clips: [synthetic('title', '__text__', 'o1'), synthetic('box', '__shape__', 'o1')],
        },
        { id: 'a1', type: 'audio', clips: [synthetic('song', 'song', 'a1')] },
        { id: 'o2', type: 'overlay', clips: [synthetic('stray', 'song', 'o2')] },
        { id: 'c1', type: 'caption', clips: [synthetic('cue', '__caption__', 'c1')] },
      ],
    };
    const assets: Asset[] = [...measured, { id: 'song', path: 'song.wav', kind: 'audio' } as Asset];
    const reading = (source: Record<string, string>) =>
      validate(
        withLanes,
        [{ type: 'add_mask', clipId: 'c1', mask: { kind: 'layer', id: 'tm', source } }],
        { assets },
      );
    // Video inside text, and the shape-mask opener: both sources live on an overlay lane.
    expect(reading({ kind: 'clip', clipId: 'title' }).valid).toBe(true);
    expect(reading({ kind: 'clip', clipId: 'box' }).valid).toBe(true);
    expect(reading({ kind: 'track', trackId: 'o1' }).valid).toBe(true);
    // Audio and caption lanes hold no picture; a song parked on an overlay lane draws none.
    for (const source of [
      { kind: 'track', trackId: 'a1' },
      { kind: 'clip', clipId: 'song' },
      { kind: 'track', trackId: 'c1' },
      { kind: 'clip', clipId: 'cue' },
      { kind: 'clip', clipId: 'stray' },
    ]) {
      const refused = reading(source);
      expect(codes(refused)).toEqual(['error:invalid_mask']);
      expect(refused.issues[0]!.message).toMatch(/no picture/);
      expect(refused.issues[0]!.message).toMatch(/on a video or overlay track/);
    }
  });

  it('refuses a trim that plays source frames the matte does not cover, and a matte made for another size', () => {
    const base = timeline([matte('subject')]);
    expect(validate(base, [{ type: 'trim_clip', clipId: 'c1', start: 0.5, end: 4 }]).valid).toBe(
      true,
    );
    const slipped = validate(base, [
      { type: 'set_clip_source_range', clipId: 'c1', sourceStart: 3, sourceEnd: 7 },
    ]);
    expect(codes(slipped)).toEqual(['error:matte_out_of_coverage']);
    expect(slipped.issues[0]!.message).toMatch(/Update the background removal/);
    // A freeze plays its first frame only, so its matte need not reach the clip's out-point…
    const freeze = { type: 'set_clip_speed', clipId: 'c1', speed: 0 };
    const far = { type: 'set_clip_source_range', clipId: 'c1', sourceStart: 3, sourceEnd: 7 };
    expect(validate(base, [freeze, far]).valid).toBe(true);
    // …but the frame it holds must be there, and so must every frame once it plays again.
    const past = { type: 'set_clip_source_range', clipId: 'c1', sourceStart: 6.5, sourceEnd: 10.5 };
    expect(codes(validate(base, [freeze, past]))).toContain('error:matte_out_of_coverage');
    expect(
      codes(validate(base, [freeze, far, { type: 'set_clip_speed', clipId: 'c1', speed: 1 }])),
    ).toContain('error:matte_out_of_coverage');
    // A photo's matte is its one frame: every source moment of the clip is covered.
    const photo: Asset[] = [
      { id: 'a1', path: 'a.png', kind: 'image', media: { width: 1920, height: 1080 } },
      ...measured.slice(1),
    ];
    for (const op of [
      { type: 'set_clip_source_range', clipId: 'c1', sourceStart: 3, sourceEnd: 7 },
      { type: 'set_clip_source_range', clipId: 'c1', sourceStart: 0, sourceEnd: 4 },
    ]) {
      expect(validate(base, [op], { assets: photo }).valid).toBe(true);
    }
    const wrongSize = validate(timeline(), [
      { type: 'add_mask', clipId: 'c1', mask: matte('s', { width: 1280, height: 720 }) },
    ]);
    expect(codes(wrongSize)).toEqual(['error:invalid_mask']);
  });

  it('sizes a matte in display space: rotation turns it, pixel aspect ratio stretches it (BR2.6)', () => {
    const turned: Asset[] = [
      {
        id: 'a1',
        path: 'a.mp4',
        kind: 'video',
        media: { width: 1920, height: 1080, rotation: 90 },
      },
      measured[1]!,
    ];
    const add = (width: number, height: number, assets: Asset[]) =>
      codes(
        validate(
          timeline(),
          [{ type: 'add_mask', clipId: 'c1', mask: matte('s', { width, height }) }],
          {
            assets,
          },
        ),
      );
    expect(add(1080, 1920, turned)).toEqual([]);
    expect(add(1920, 1080, turned)).toEqual(['error:invalid_mask']);
    const anamorphic: Asset[] = [
      {
        id: 'a1',
        path: 'a.mp4',
        kind: 'video',
        media: { width: 1440, height: 1080, pixelAspectRatio: 4 / 3 },
      },
      measured[1]!,
    ];
    expect(add(1920, 1080, anamorphic)).toEqual([]);
    expect(add(1440, 1080, anamorphic)).toEqual(['error:invalid_mask']);
  });

  it('re-checks the invariants on a restored stack a hand-built patch could break', () => {
    const base = timeline([rect('m')]);
    const restore = (masks: unknown[]) =>
      validate(base, [{ type: 'restore_masks', clipId: 'c1', masks }]);
    expect(codes(restore([parse(rect('a')), parse(rect('a'))]))).toEqual(['error:duplicate_mask']);
    expect(codes(restore([{ ...parse(rect('a')), cx: Number.POSITIVE_INFINITY }]))).toEqual([
      'error:invalid_mask',
    ]);
    expect(
      codes(restore([parse(rect('a', { target: { kind: 'effect', effectId: 'ghost' } }))])),
    ).toEqual(['error:invalid_mask_target']);
    const mismatched = {
      ...parse({
        kind: 'path',
        id: 'p',
        pathKeyframes: [
          { id: 'k0', sourceTime: 2, points: Array(18).fill(0), vertexTypes: [0, 0, 0] },
        ],
      }),
    } as MaskLayer & { pathKeyframes: unknown[] };
    mismatched.pathKeyframes = [
      ...mismatched.pathKeyframes,
      {
        id: 'k1',
        sourceTime: 3,
        easing: 'linear',
        points: Array(24).fill(0),
        vertexTypes: [0, 0, 0, 0],
      },
    ];
    expect(codes(restore([mismatched]))).toEqual(['error:invalid_mask_path']);
    const lane = validate(timeline(), [
      { type: 'restore_masks', layerId: 'L1', masks: [parse(rect('lane'))] },
    ]);
    expect(codes(lane)).toEqual(['error:invalid_mask']);
  });
});
