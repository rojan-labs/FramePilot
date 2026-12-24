/**
 * Tests for @framepilot/editor-core operations (PLAN §1.2).
 *
 * Every operation is exercised through both `apply` and `invert`: applying then
 * applying the inverse must reproduce the original timeline exactly (the core
 * reversibility guarantee), plus error/edge cases for 100% coverage.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Keyframe, Timeline, Track } from '@framepilot/timeline-schema';
import { TimelineSchema } from '@framepilot/timeline-schema';
import {
  applyOperation,
  invertOperation,
  isOperationOfType,
  OperationError,
  splitClipRightId,
  type Operation,
} from './operations.js';
import { clipAnimation } from './element-animation.js';
import { CAPTION_ASSET_ID, TEXT_OVERLAY_ASSET_ID } from './synthetic-assets.js';
import { evaluateKeyframes } from './keyframes.js';
import { clipTimelineDuration } from './speed-curve.js';
import { validatePatch } from './validator.js';

// --- fixtures --------------------------------------------------------------

const clip = (over: Partial<Clip> & Pick<Clip, 'id' | 'trackId'>): Clip => ({
  assetId: 'asset_1',
  start: 0,
  end: 10,
  sourceStart: 0,
  sourceEnd: 10,
  effects: [],
  keyframes: [],
  ...over,
});

const baseTimeline = (): Timeline => ({
  tracks: [
    {
      id: 'video_1',
      type: 'video',
      clips: [
        clip({ id: 'a', trackId: 'video_1', start: 0, end: 10, sourceStart: 0, sourceEnd: 10 }),
        clip({ id: 'b', trackId: 'video_1', start: 10, end: 20, sourceStart: 5, sourceEnd: 15 }),
      ],
    },
    {
      id: 'audio_1',
      type: 'audio',
      clips: [clip({ id: 'au', trackId: 'audio_1', end: 20, sourceEnd: 20 })],
    },
    { id: 'caption_1', type: 'caption', clips: [] },
    { id: 'overlay_1', type: 'overlay', clips: [] },
  ],
});

const track = (tl: Timeline, id: string): Track => tl.tracks.find((t) => t.id === id)!;
const findClipById = (tl: Timeline, id: string): Clip | undefined =>
  tl.tracks.flatMap((t) => t.clips).find((c) => c.id === id);

/**
 * Apply `op`, then apply its inverse, and assert we land back on `before`.
 *
 * `revision` is compared separately and deliberately: it is a **monotonic
 * staleness marker, not part of the timeline's content**, so it counts forward
 * through an undo rather than rewinding. Rewinding it would be the dangerous
 * direction — a caption derived *after* the edit would look current again while
 * matching neither state. Counting forward can only over-report staleness, which
 * costs a remap; under-reporting costs a wrong caption in the export.
 */
const expectRoundTrip = (before: Timeline, op: Operation): Timeline => {
  const after = applyOperation(before, op);
  const inverses = invertOperation(before, op);
  const restored = inverses.reduce(applyOperation, after);
  expect({ ...restored, revision: before.revision }).toEqual(before);
  expect(restored.revision ?? 0).toBeGreaterThanOrEqual(before.revision ?? 0);
  return after;
};

// --- type guard ------------------------------------------------------------

describe('MK1.5: trim, split and delete_range re-base EFFECT keyframes', () => {
  /** A clip whose grade fades exposure 0 → 1 across 0–10s of its own clock. */
  const graded = (): Timeline => ({
    tracks: [
      {
        id: 'video_1',
        type: 'video',
        clips: [
          clip({
            id: 'a',
            trackId: 'video_1',
            start: 0,
            end: 10,
            sourceStart: 0,
            sourceEnd: 10,
            effects: [
              {
                id: 'grade',
                type: 'color_grade',
                params: {},
                keyframes: [
                  { id: 'g0', property: 'exposure', time: 0, value: 0, easing: 'linear' },
                  { id: 'g10', property: 'exposure', time: 10, value: 1, easing: 'linear' },
                ],
              },
            ],
          }),
        ],
      },
    ],
  });

  /** The grade's exposure at a FOOTAGE instant, wherever the piece showing it now sits. */
  const exposureAtSource = (tl: Timeline, sourceSeconds: number): number | undefined => {
    const piece = tl.tracks[0]!.clips.find(
      (candidate) => candidate.sourceStart <= sourceSeconds && sourceSeconds <= candidate.sourceEnd,
    )!;
    const grade = piece.effects.find((effect) => effect.id === 'grade')!;
    return evaluateKeyframes(grade.keyframes, 'exposure', sourceSeconds - piece.sourceStart);
  };

  it('keeps an effect animation on the footage through a head trim, resampling at the cut', () => {
    const after = applyOperation(graded(), { type: 'trim_clip', clipId: 'a', start: 4, end: 10 });
    const keyframes = findClipById(after, 'a')!.effects[0]!.keyframes;
    expect(keyframes.map((keyframe) => [keyframe.id, keyframe.time])).toEqual([
      ['kf_a_grade_exposure_0', 0],
      ['g10', 6],
    ]);
    for (const source of [4, 7, 10]) {
      expect(exposureAtSource(after, source)).toBeCloseTo(source / 10, 9);
    }
    expect(() => TimelineSchema.parse(after)).not.toThrow();
  });

  it('gives the right half of a split its own clock instead of replaying the left half', () => {
    const after = applyOperation(graded(), { type: 'split_clip', clipId: 'a', at: 6 });
    // REGRESSION: the right piece used to carry the effect keyframes unchanged, so its
    // grade restarted at exposure 0 on its first frame — footage that had been at 0.6.
    for (const source of [0, 3, 6, 8, 10]) {
      expect(exposureAtSource(after, source)).toBeCloseTo(source / 10, 9);
    }
  });

  it('re-bases the surviving tail of a delete_range', () => {
    const after = applyOperation(graded(), {
      type: 'delete_range',
      trackId: 'video_1',
      start: 2,
      end: 5,
    });
    for (const source of [0, 1, 5, 9]) {
      expect(exposureAtSource(after, source)).toBeCloseTo(source / 10, 9);
    }
  });

  it('undoes a head trim of an effect-animated clip exactly, by restoring the track', () => {
    const before = graded();
    const op: Operation = { type: 'trim_clip', clipId: 'a', start: 4, end: 10 };
    expect(invertOperation(before, op)[0]!.type).toBe('restore_clips');
    expectRoundTrip(before, op);
  });

  it('leaves mask keyframes alone: they are on the source clock already', () => {
    const masked: Timeline = {
      tracks: [
        {
          ...graded().tracks[0]!,
          clips: [
            {
              ...graded().tracks[0]!.clips[0]!,
              masks: [
                {
                  ...({ kind: 'rectangle', id: 'm', cx: 1, cy: 1, width: 1, height: 1 } as const),
                  name: '',
                  color: '#3b82f6',
                  enabled: true,
                  locked: false,
                  target: { kind: 'alpha' },
                  mode: 'add',
                  opacity: 1,
                  invert: false,
                  expansionPx: 0,
                  featherInnerPx: 0,
                  featherOuterPx: 0,
                  falloff: 'smooth',
                  featherModel: 'distance',
                  space: 'source',
                  rotation: 0,
                  roundness: 0,
                  keyframes: [
                    { id: 'mk', sourceTime: 7, property: 'cx', value: 5, easing: 'linear' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const after = applyOperation(masked, { type: 'split_clip', clipId: 'a', at: 6 });
    for (const piece of after.tracks[0]!.clips) {
      expect(piece.masks![0]!.keyframes[0]!.sourceTime).toBe(7);
    }
  });
});

describe('trimming re-bases clip-relative keyframes', () => {
  /** A clip animating `scale` 1 → 2 across 0–10s of its own timeline. */
  const animated = (): Timeline => ({
    tracks: [
      {
        id: 'video_1',
        type: 'video',
        clips: [
          clip({
            id: 'a',
            trackId: 'video_1',
            start: 0,
            end: 10,
            sourceStart: 0,
            sourceEnd: 10,
            keyframes: [
              { id: 'k0', property: 'scale', time: 0, value: 1, easing: 'linear' },
              { id: 'k4', property: 'scale', time: 4, value: 2, easing: 'linear' },
            ] as Keyframe[],
          }),
        ],
      },
    ],
  });

  const scaleAt = (tl: Timeline, clipTime: number): number | undefined =>
    evaluateKeyframes(findClipById(tl, 'a')!.keyframes, 'scale', clipTime);

  it('keeps the animation locked to the footage when the head is trimmed', () => {
    // REGRESSION: keyframe times are clip-relative, and `truncateClip` used to move
    // only `start`/`end`. A keyframe 4s into the clip stayed "4s in" after a 3s head
    // trim — one second later in the FOOTAGE than where it was put — so a punch-in
    // placed on a gesture drifted off it the moment the clip was trimmed.
    const after = applyOperation(animated(), {
      type: 'trim_clip',
      clipId: 'a',
      start: 3,
      end: 10,
    });
    const kf = findClipById(after, 'a')!.keyframes;
    // The keyframe that fell before the new start is RESAMPLED to 0 rather than
    // kept at a negative time: `KeyframeSchema.time` is non-negative, so a negative
    // one fails validation and, on desktop, throws the edit away.
    expect(kf.map((k) => k.time)).toEqual([0, 1]);
    expect(kf.every((k) => k.time >= 0)).toBe(true);
    // The frame that showed scale 2 still shows scale 2: it was 4s into the old
    // clip and is 1s into the trimmed one.
    expect(scaleAt(after, 1)).toBeCloseTo(2, 6);
  });

  it('produces keyframes the schema accepts, which is what makes the edit survive', () => {
    // The guard this whole shape exists for: `parseProject` runs on every committed
    // patch on desktop, so one negative time loses the user's edit outright.
    const after = applyOperation(animated(), {
      type: 'trim_clip',
      clipId: 'a',
      start: 3,
      end: 10,
    });
    expect(() => TimelineSchema.parse(after)).not.toThrow();
  });

  it('preserves the visible curve at the new edge rather than flattening it', () => {
    // The keyframe now before the clip start is KEPT, because `evaluateKeyframes`
    // interpolates between it and the next one — dropping it would make the clip
    // open at a flat 2 instead of partway up the ramp.
    const after = applyOperation(animated(), {
      type: 'trim_clip',
      clipId: 'a',
      start: 2,
      end: 10,
    });
    // 2s into the original ramp is halfway from 1 to 2 — and that value is now
    // carried by a real keyframe at 0 rather than by a neighbour off the front.
    expect(scaleAt(after, 0)).toBeCloseTo(1.5, 6);
    expect(findClipById(after, 'a')!.keyframes[0]).toMatchObject({ time: 0, value: 1.5 });
  });

  it('leaves keyframes alone when only the tail moves', () => {
    const after = applyOperation(animated(), {
      type: 'trim_clip',
      clipId: 'a',
      start: 0,
      end: 6,
    });
    expect(findClipById(after, 'a')!.keyframes.map((k) => k.time)).toEqual([0, 4]);
  });

  it('re-bases through ripple_delete too, which trims heads via the same path', () => {
    const after = applyOperation(animated(), {
      type: 'ripple_delete',
      trackId: 'video_1',
      start: 0,
      end: 3,
    });
    expect(findClipById(after, 'a')!.keyframes.map((k) => k.time)).toEqual([0, 1]);
  });

  it('still round-trips through its inverse', () => {
    expectRoundTrip(animated(), { type: 'trim_clip', clipId: 'a', start: 3, end: 10 });
  });
});

describe('clips with no time-based source trim in BOTH directions', () => {
  /** A text overlay: generated at render time, so `sourceStart: 0` means nothing. */
  const overlay = (): Timeline => ({
    tracks: [
      {
        id: 'ov',
        type: 'overlay',
        clips: [
          clip({
            id: 't',
            trackId: 'ov',
            assetId: TEXT_OVERLAY_ASSET_ID,
            start: 4,
            end: 7,
            sourceStart: 0,
            sourceEnd: 3,
          }),
        ],
      },
    ],
  });

  it('can be extended EARLIER, which a real source range would forbid', () => {
    // REGRESSION: `truncateClip` mapped the trim through the source arithmetic, so
    // pulling the left edge back drove `sourceStart` negative and `applyTrim`
    // rejected it. A text overlay could be stretched forwards and never backwards.
    const after = applyOperation(overlay(), { type: 'trim_clip', clipId: 't', start: 1, end: 7 });
    const next = findClipById(after, 't')!;
    expect(next.start).toBe(1);
    expect(next.end).toBe(7);
    // Its window is always the whole of itself.
    expect(next.sourceStart).toBe(0);
    expect(next.sourceEnd).toBe(6);
  });

  it('still shortens from either edge', () => {
    const left = applyOperation(overlay(), { type: 'trim_clip', clipId: 't', start: 5, end: 7 });
    expect(findClipById(left, 't')).toMatchObject({
      start: 5,
      end: 7,
      sourceStart: 0,
      sourceEnd: 2,
    });
    const right = applyOperation(overlay(), { type: 'trim_clip', clipId: 't', start: 4, end: 6 });
    expect(findClipById(right, 't')).toMatchObject({
      start: 4,
      end: 6,
      sourceStart: 0,
      sourceEnd: 2,
    });
  });

  it('produces a clip the schema accepts', () => {
    const after = applyOperation(overlay(), { type: 'trim_clip', clipId: 't', start: 0, end: 7 });
    expect(() => TimelineSchema.parse(after)).not.toThrow();
  });

  it('leaves a clip WITH a real source bounded by its in-point, as before', () => {
    // The constraint is real for footage: there is no picture before the file starts.
    const footage: Timeline = {
      tracks: [
        {
          id: 'v',
          type: 'video',
          clips: [clip({ id: 'a', trackId: 'v', start: 4, end: 8, sourceStart: 0, sourceEnd: 4 })],
        },
      ],
    };
    expect(() =>
      applyOperation(footage, { type: 'trim_clip', clipId: 'a', start: 1, end: 8 }),
    ).toThrow();
  });
});

describe('speed stretches keyframes with the clip', () => {
  const animated = (): Timeline => ({
    tracks: [
      {
        id: 'video_1',
        type: 'video',
        clips: [
          clip({
            id: 'a',
            trackId: 'video_1',
            start: 0,
            end: 10,
            sourceStart: 0,
            sourceEnd: 10,
            keyframes: [
              { id: 'k0', property: 'scale', time: 0, value: 1, easing: 'linear' },
              { id: 'k4', property: 'scale', time: 4, value: 2, easing: 'linear' },
            ] as Keyframe[],
          }),
        ],
      },
    ],
  });

  it('keeps a keyframe on the same MOMENT OF FOOTAGE at 2x', () => {
    // REGRESSION: speed halved the clip's span and left keyframe times alone, so
    // the keyframe that sat 40% through the shot ended up 80% through it. A
    // punch-in placed on a gesture drifted off the gesture, further the faster
    // the clip ran.
    const after = applyOperation(animated(), { type: 'set_clip_speed', clipId: 'a', speed: 2 });
    const next = findClipById(after, 'a')!;
    expect(next.end - next.start).toBeCloseTo(5, 6);
    expect(next.keyframes.map((k) => k.time)).toEqual([0, 2]);
  });

  it('stretches the other way when the clip is slowed down', () => {
    const after = applyOperation(animated(), { type: 'set_clip_speed', clipId: 'a', speed: 0.5 });
    const next = findClipById(after, 'a')!;
    expect(next.end - next.start).toBeCloseTo(20, 6);
    expect(next.keyframes.map((k) => k.time)).toEqual([0, 8]);
  });

  it('leaves a freeze frame alone, since its span does not change', () => {
    const after = applyOperation(animated(), { type: 'set_clip_speed', clipId: 'a', speed: 0 });
    expect(findClipById(after, 'a')!.keyframes.map((k) => k.time)).toEqual([0, 4]);
  });

  it('scales by magnitude on a reverse clip, without mirroring the animation', () => {
    // Whether a reversed clip's animation should also run backwards is a separate
    // question with a real argument either way; deciding it silently here would be
    // the same class of mistake this fix corrects.
    const after = applyOperation(animated(), { type: 'set_clip_speed', clipId: 'a', speed: -2 });
    expect(findClipById(after, 'a')!.keyframes.map((k) => k.time)).toEqual([0, 2]);
  });

  it('still round-trips through its inverse', () => {
    expectRoundTrip(animated(), { type: 'set_clip_speed', clipId: 'a', speed: 2 });
  });
});

describe('isOperationOfType', () => {
  it('narrows by discriminant', () => {
    const op: Operation = { type: 'trim_clip', clipId: 'a', start: 1, end: 5 };
    expect(isOperationOfType(op, 'trim_clip')).toBe(true);
    expect(isOperationOfType(op, 'split_clip')).toBe(false);
    if (isOperationOfType(op, 'trim_clip')) expect(op.clipId).toBe('a');
  });
});

// --- immutability ----------------------------------------------------------

describe('immutability', () => {
  it('never mutates the input timeline', () => {
    const before = baseTimeline();
    const snapshot = structuredClone(before);
    const after = applyOperation(before, { type: 'trim_clip', clipId: 'a', start: 2, end: 8 });
    expect(after).not.toBe(before);
    expect(before).toEqual(snapshot);
  });
});

// --- trim_clip -------------------------------------------------------------

describe('trim_clip', () => {
  it('moves edges and remaps source 1:1, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, { type: 'trim_clip', clipId: 'a', start: 2, end: 8 });
    const a = findClipById(after, 'a')!;
    expect([a.start, a.end, a.sourceStart, a.sourceEnd]).toEqual([2, 8, 2, 8]);
  });

  it('throws on non-positive duration', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'trim_clip', clipId: 'a', start: 5, end: 5 }),
    ).toThrow(OperationError);
  });

  it('throws when the source range becomes invalid', () => {
    const tl: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({ id: 'a', trackId: 'video_1', start: 3, end: 10, sourceStart: 1, sourceEnd: 8 }),
          ],
        },
      ],
    };
    // Extend the left edge by 3s → sourceStart would go to -2.
    expect(() => applyOperation(tl, { type: 'trim_clip', clipId: 'a', start: 0, end: 10 })).toThrow(
      /source range/,
    );
  });

  it('states both time domains and both ranges when the source range is invalid', () => {
    // `trim_clip produces invalid source range on a` named the clip and nothing else. A
    // model whose only view of the rejection is that sentence can reissue the same call
    // or give up, and in the captured runs (`framepilot.runs.jsonl`) it reissued: 34
    // `trim_clip` failures, 29 of them this message, across three clips.
    //
    // The cause it could not see is one confusion — timeline time used where the clip's
    // SOURCE range is what constrains it. The message has to name both.
    const tl: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({ id: 'a', trackId: 'video_1', start: 3, end: 10, sourceStart: 1, sourceEnd: 8 }),
          ],
        },
      ],
    };
    let message = '';
    try {
      applyOperation(tl, { type: 'trim_clip', clipId: 'a', start: 0, end: 10 });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('timeline 3s to 10s');
    expect(message).toContain('source 1s to 8s');
    // The number that is actually out of bounds, said plainly.
    expect(message).toContain('needs source -2s, which is before the media starts');
    // And the fix, because naming the fault without the move is half an answer.
    expect(message).toContain('get_clip');
  });

  it('says which times gave a trim no duration', () => {
    let message = '';
    try {
      applyOperation(baseTimeline(), { type: 'trim_clip', clipId: 'a', start: 5, end: 5 });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('5s → 5s');
  });
});

// --- set_clip_source_range -------------------------------------------------

describe('set_clip_source_range', () => {
  it('slips source media without moving sequence edges, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'set_clip_source_range',
      clipId: 'b',
      sourceStart: 7,
      sourceEnd: 17,
    });
    const b = findClipById(after, 'b')!;
    expect([b.start, b.end, b.sourceStart, b.sourceEnd]).toEqual([10, 20, 7, 17]);
  });

  it('rejects invalid source ranges and speed-duration mismatches', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_source_range',
        clipId: 'b',
        sourceStart: -1,
        sourceEnd: 9,
      }),
    ).toThrow(/invalid source range/);
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_source_range',
        clipId: 'b',
        sourceStart: 7,
        sourceEnd: 16,
      }),
    ).toThrow(/duration implied/);
  });
});

describe('set_clip_media', () => {
  it('replaces footage while preserving clip identity and editorial state, reversibly', () => {
    const before = baseTimeline();
    const original = findClipById(before, 'b')!;
    original.effects.push({ id: 'grade', type: 'color_grade', params: {}, keyframes: [] });
    original.keyframes.push({
      id: 'scale',
      property: 'scale',
      time: 1,
      value: 1.2,
      easing: 'linear',
    });
    const after = expectRoundTrip(before, {
      type: 'set_clip_media',
      clipId: 'b',
      assetId: 'asset_2',
      sourceStart: 8,
      sourceEnd: 18,
    });
    const replaced = findClipById(after, 'b')!;
    expect([replaced.assetId, replaced.sourceStart, replaced.sourceEnd]).toEqual([
      'asset_2',
      8,
      18,
    ]);
    expect(replaced.effects).toEqual(original.effects);
    expect(replaced.keyframes).toEqual(original.keyframes);
    expect([replaced.start, replaced.end]).toEqual([10, 20]);
  });
});

// --- split_clip ------------------------------------------------------------

describe('split_clip', () => {
  it('splits into two clips with remapped source, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, { type: 'split_clip', clipId: 'a', at: 4 });
    const clips = track(after, 'video_1').clips;
    expect(clips.map((c) => [c.start, c.end])).toEqual([
      [0, 4],
      [4, 10],
      [10, 20],
    ]);
    expect(clips[0]!.sourceEnd).toBeCloseTo(4);
    expect(clips[1]!.sourceStart).toBeCloseTo(4);
  });

  it('partitions and re-bases keyframes across the split', () => {
    const kfs: Keyframe[] = [
      { id: 'k1', time: 2, property: 'scale', value: 1, easing: 'linear' },
      { id: 'k2', time: 7, property: 'scale', value: 2, easing: 'linear' },
    ];
    const tl: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [clip({ id: 'a', trackId: 'video_1', keyframes: kfs })],
        },
      ],
    };
    const after = applyOperation(tl, { type: 'split_clip', clipId: 'a', at: 5 });
    const [left, right] = track(after, 'video_1').clips;
    expect(left!.keyframes.map((k) => k.time)).toEqual([2]);
    expect(right!.keyframes.map((k) => k.time)).toEqual([2]); // 7 - 5
  });

  it('throws when split point is not strictly inside the clip', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 0 }),
    ).toThrow(/inside/);
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 10 }),
    ).toThrow(/inside/);
  });

  /**
   * Run `137d8fd0` asked to split `clip__v_main_asset_raw_skating_48000` at 48 — that
   * clip's own start, where a cut already was. "split point 48 is not strictly inside
   * clip X" told it neither fact, and the run abandoned the split rather than moving it
   * or naming the neighbour it actually meant to divide.
   */
  it('tells a split ON a boundary that the cut is already there, and names the span', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 0 }),
    ).toThrow(/already a cut there/);
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 0 }),
    ).toThrow(/runs 0s–10s/);
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 0 }),
    ).toThrow(/neighbouring clip/);
  });

  it('tells a split OUTSIDE the clip where to find the one that covers that time', () => {
    // A different mistake with a different remedy: the number is not near this clip at
    // all, so pointing at its boundaries would be useless.
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 42 }),
    ).toThrow(/outside/);
    expect(() =>
      applyOperation(baseTimeline(), { type: 'split_clip', clipId: 'a', at: 42 }),
    ).toThrow(/get_clips/);
  });
});

// --- delete_range ----------------------------------------------------------

describe('delete_range', () => {
  it('punches a hole in the middle of a clip (two remainders), reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'delete_range',
      trackId: 'video_1',
      start: 3,
      end: 5,
    });
    const clips = track(after, 'video_1').clips;
    expect(clips.map((c) => [c.start, c.end])).toEqual([
      [0, 3],
      [5, 10],
      [10, 20],
    ]);
  });

  it('removes a fully-covered clip', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'delete_range',
      trackId: 'video_1',
      start: 0,
      end: 10,
    });
    expect(track(after, 'video_1').clips.map((c) => c.id)).toEqual(['b']);
  });

  it('trims a clip overlapped on its left edge', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'delete_range',
      trackId: 'video_1',
      start: 8,
      end: 12,
    });
    const clips = track(after, 'video_1').clips;
    expect(clips.map((c) => [c.start, c.end])).toEqual([
      [0, 8],
      [12, 20],
    ]);
  });

  it('leaves non-overlapping clips untouched', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'delete_range',
      trackId: 'video_1',
      start: 100,
      end: 110,
    });
    expect(track(after, 'video_1').clips.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('throws on a non-positive range', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'delete_range',
        trackId: 'video_1',
        start: 5,
        end: 5,
      }),
    ).toThrow(/greater than start/);
  });
});

// --- ripple_delete ---------------------------------------------------------

describe('ripple_delete', () => {
  it('closes the gap by shifting later clips left, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'ripple_delete',
      trackId: 'video_1',
      start: 0,
      end: 4,
    });
    const clips = track(after, 'video_1').clips;
    expect(clips.map((c) => [c.start, c.end])).toEqual([
      [0, 6],
      [6, 16],
    ]);
  });

  it('shifts only clips after the gap, leaving earlier clips in place', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'ripple_delete',
      trackId: 'video_1',
      start: 12,
      end: 14,
    });
    const clips = track(after, 'video_1').clips;
    // a[0,10] untouched; b splits into [10,12] (kept) and [14,20] shifted left by 2 → [12,18].
    expect(clips.map((c) => [c.start, c.end])).toEqual([
      [0, 10],
      [10, 12],
      [12, 18],
    ]);
  });

  it('throws on a non-positive range', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'ripple_delete',
        trackId: 'video_1',
        start: 2,
        end: 1,
      }),
    ).toThrow();
  });
});

// --- move_clip -------------------------------------------------------------

describe('caption cues stay on caption tracks', () => {
  // A cue anywhere else is drawn by no renderer: the captured 2026-09-23 run moved two cues
  // onto a cut-out's overlay text track to put them "behind" the speaker, and neither line
  // appeared in the preview or the export.
  const withCue = (): Timeline => {
    const timeline = baseTimeline();
    return applyOperation(timeline, {
      type: 'add_caption_layer',
      trackId: 'caption_1',
      start: 1,
      end: 2,
      clipId: 'cue_1',
    });
  };

  it('refuses to move a cue onto an overlay track, and names the tool that does the job', () => {
    expect(() =>
      applyOperation(withCue(), {
        type: 'move_clip',
        clipId: 'cue_1',
        toTrackId: 'overlay_1',
        toStart: 1,
      }),
    ).toThrow(/only renders on a caption track.*put_text_behind_subject/);
  });

  it('refuses to add a cue on a track that is not a caption track', () => {
    const error = (() => {
      try {
        applyOperation(baseTimeline(), {
          type: 'add_caption_layer',
          trackId: 'overlay_1',
          start: 1,
          end: 2,
        });
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(OperationError);
    expect((error as OperationError).code).toBe('invalid_track');
  });

  it('still moves a cue between caption tracks, and moves ordinary clips anywhere', () => {
    const timeline = withCue();
    const twoCaptionTracks: Timeline = {
      tracks: [...timeline.tracks, { id: 'caption_2', type: 'caption', clips: [] }],
    };
    const moved = applyOperation(twoCaptionTracks, {
      type: 'move_clip',
      clipId: 'cue_1',
      toTrackId: 'caption_2',
      toStart: 3,
    });
    expect(findClipById(moved, 'cue_1')?.trackId).toBe('caption_2');
    expect(CAPTION_ASSET_ID).toBe(findClipById(moved, 'cue_1')?.assetId);
  });
});

describe('move_clip', () => {
  it('moves within the same track, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'move_clip',
      clipId: 'a',
      toTrackId: 'video_1',
      toStart: 30,
    });
    const a = findClipById(after, 'a')!;
    expect([a.start, a.end]).toEqual([30, 40]);
  });

  it('moves across tracks, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'move_clip',
      clipId: 'au',
      toTrackId: 'video_1',
      toStart: 50,
    });
    expect(track(after, 'audio_1').clips).toHaveLength(0);
    const moved = findClipById(after, 'au')!;
    expect(moved.trackId).toBe('video_1');
  });

  it('throws when the destination track is missing', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'move_clip',
        clipId: 'a',
        toTrackId: 'nope',
        toStart: 0,
      }),
    ).toThrow(/Track not found/);
  });

  /**
   * Golden case `reorder-last-first` r1 failed reversibility at
   * `$.timeline.tracks[0].clips[1].end` after the run moved one clip four times.
   *
   * `applyMove` recomputes the clip's end as `toStart + (end - start)`, and in binary
   * floating point `(toStart + d) - toStart` is not always `d`. A clip 8.033333333333333s
   * long moved to 48s and back comes home 8.033333333333331s long. The picture is
   * identical — both quantize to the same frame — but undo is a promise about the file.
   */
  describe('a move whose length does not survive the arithmetic', () => {
    const drifting = (): Timeline => ({
      revision: 0,
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            {
              id: 'a',
              assetId: 'asset_1',
              trackId: 'video_1',
              start: 0,
              end: 8.033333333333333,
              sourceStart: 0,
              sourceEnd: 8.033333333333333,
              effects: [],
              keyframes: [],
            },
          ],
        },
        { id: 'video_2', type: 'video', clips: [] },
      ],
    });

    it('is the case — the forward move really does shed a ULP', () => {
      const after = applyOperation(drifting(), {
        type: 'move_clip',
        clipId: 'a',
        toTrackId: 'video_1',
        toStart: 48,
      });
      const moved = findClipById(after, 'a')!;
      expect(moved.end - moved.start).not.toBe(8.033333333333333);
    });

    it('restores the clip exactly anyway, on the same track', () => {
      expectRoundTrip(drifting(), {
        type: 'move_clip',
        clipId: 'a',
        toTrackId: 'video_1',
        toStart: 48,
      });
    });

    it('restores the clip exactly across tracks, leaving neither a copy nor a hole', () => {
      const after = expectRoundTrip(drifting(), {
        type: 'move_clip',
        clipId: 'a',
        toTrackId: 'video_2',
        toStart: 48,
      });
      expect(track(after, 'video_1').clips).toHaveLength(0);
      expect(track(after, 'video_2').clips).toHaveLength(1);
    });

    it('survives four moves and four undos, which is what the run did', () => {
      const before = drifting();
      let working = before;
      const inverses: Operation[][] = [];
      for (const toStart of [48, 12.5, 33.7, 0.9]) {
        const op = {
          type: 'move_clip' as const,
          clipId: 'a',
          toTrackId: 'video_1',
          toStart,
        };
        inverses.push([...invertOperation(working, op)]);
        working = applyOperation(working, op);
      }
      for (let i = inverses.length - 1; i >= 0; i -= 1) {
        for (const op of inverses[i]!) working = applyOperation(working, op);
      }
      expect(findClipById(working, 'a')).toEqual(findClipById(before, 'a'));
    });
  });
});

// --- add_clip / overlays / captions ---------------------------------------

describe('add_clip', () => {
  it('adds with an explicit id, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'add_clip',
      trackId: 'video_1',
      assetId: 'asset_2',
      start: 30,
      end: 35,
      sourceStart: 0,
      sourceEnd: 5,
      clipId: 'new',
    });
    expect(findClipById(after, 'new')).toBeDefined();
  });

  it('derives a deterministic id when none is given', () => {
    const a = applyOperation(baseTimeline(), {
      type: 'add_clip',
      trackId: 'video_1',
      assetId: 'x',
      start: 30,
      end: 35,
      sourceStart: 0,
      sourceEnd: 5,
    });
    const b = applyOperation(baseTimeline(), {
      type: 'add_clip',
      trackId: 'video_1',
      assetId: 'x',
      start: 30,
      end: 35,
      sourceStart: 0,
      sourceEnd: 5,
    });
    const idA = track(a, 'video_1').clips.find((c) => c.assetId === 'x')!.id;
    const idB = track(b, 'video_1').clips.find((c) => c.assetId === 'x')!.id;
    expect(idA).toBe(idB);
  });

  it('throws on duplicate clip id', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'add_clip',
        trackId: 'video_1',
        assetId: 'x',
        start: 30,
        end: 35,
        sourceStart: 0,
        sourceEnd: 5,
        clipId: 'a',
      }),
    ).toThrow(/already exists/);
  });

  it('throws on non-positive timeline or source range', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'add_clip',
        trackId: 'video_1',
        assetId: 'x',
        start: 5,
        end: 5,
        sourceStart: 0,
        sourceEnd: 5,
      }),
    ).toThrow();
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'add_clip',
        trackId: 'video_1',
        assetId: 'x',
        start: 0,
        end: 5,
        sourceStart: 2,
        sourceEnd: 2,
      }),
    ).toThrow();
  });
});

describe('add_text_overlay', () => {
  it('adds a text clip carrying the text effect, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'add_text_overlay',
      trackId: 'overlay_1',
      text: 'Hi',
      start: 1,
      end: 3,
      clipId: 't1',
    });
    const c = findClipById(after, 't1')!;
    expect(c.assetId).toBe(TEXT_OVERLAY_ASSET_ID);
    expect(c.effects[0]!.params.text).toBe('Hi');
  });

  it('derives an id when omitted', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'add_text_overlay',
      trackId: 'overlay_1',
      text: 'Hi',
      start: 1,
      end: 3,
    });
    expect(track(after, 'overlay_1').clips).toHaveLength(1);
  });
});

describe('add_caption_layer', () => {
  it('adds a caption clip, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'add_caption_layer',
      trackId: 'caption_1',
      start: 1,
      end: 3,
      clipId: 'c1',
    });
    expect(findClipById(after, 'c1')!.assetId).toBe(CAPTION_ASSET_ID);
  });

  it('derives an id when omitted', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'add_caption_layer',
      trackId: 'caption_1',
      start: 1,
      end: 3,
    });
    expect(track(after, 'caption_1').clips).toHaveLength(1);
  });
});

// --- clip-attribute ops ----------------------------------------------------

describe('clip-attribute operations', () => {
  const kf: Keyframe = { id: 'k', time: 1, property: 'scale', value: 2, easing: 'linear' };

  it('add_keyframes appends, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, { type: 'add_keyframes', clipId: 'a', keyframes: [kf] });
    expect(findClipById(after, 'a')!.keyframes).toHaveLength(1);
  });

  // --- remove_keyframes (revamp Phase 5a) ---------------------------------
  //
  // The op the product was missing entirely: `add_keyframes.replace` only swaps a
  // keyframe at the same property AND time, so nothing could delete one — and a
  // move is a delete plus an add.

  /** A clip carrying a small animation to remove pieces of. */
  const animated = () =>
    expectRoundTrip(baseTimeline(), {
      type: 'add_keyframes',
      clipId: 'a',
      keyframes: [
        { id: 's0', time: 0, property: 'scale', value: 1, easing: 'linear' },
        { id: 's1', time: 1, property: 'scale', value: 2, easing: 'linear' },
        { id: 'x0', time: 1, property: 'x', value: 10, easing: 'linear' },
      ],
    });

  it('remove_keyframes drops one keyframe by property + time, reversibly', () => {
    const after = expectRoundTrip(animated(), {
      type: 'remove_keyframes',
      clipId: 'a',
      targets: [{ property: 'scale', time: 1 }],
    });
    const keyframes = findClipById(after, 'a')!.keyframes;
    // Only scale@1s went; scale@0s and the x keyframe at the same TIME survived.
    expect(keyframes.map((k) => k.id).sort()).toEqual(['s0', 'x0']);
  });

  it('remove_keyframes clears a whole property when no time is given', () => {
    const after = expectRoundTrip(animated(), {
      type: 'remove_keyframes',
      clipId: 'a',
      targets: [{ property: 'scale' }],
    });
    // "Clear this property's animation", without the caller enumerating times it
    // may not know.
    expect(findClipById(after, 'a')!.keyframes.map((k) => k.id)).toEqual(['x0']);
  });

  it('remove_keyframes handles several targets at once, as one operation', () => {
    const after = expectRoundTrip(animated(), {
      type: 'remove_keyframes',
      clipId: 'a',
      targets: [{ property: 'scale', time: 0 }, { property: 'x' }],
    });
    expect(findClipById(after, 'a')!.keyframes.map((k) => k.id)).toEqual(['s1']);
  });

  it('remove_keyframes matches a time within the SAME epsilon as replace', () => {
    // The two must agree, or a set-then-clear on one inspector diamond would leave
    // a stray keyframe a millisecond away from where the user clicked.
    const after = expectRoundTrip(animated(), {
      type: 'remove_keyframes',
      clipId: 'a',
      targets: [{ property: 'scale', time: 1.0005 }],
    });
    expect(findClipById(after, 'a')!.keyframes.some((k) => k.id === 's1')).toBe(false);

    const missed = applyOperation(animated(), {
      type: 'remove_keyframes',
      clipId: 'a',
      targets: [{ property: 'scale', time: 1.5 }],
    });
    expect(findClipById(missed, 'a')!.keyframes).toHaveLength(3);
  });

  it('remove_keyframes returns the SAME timeline when nothing matched', () => {
    // Reference equality, so a no-op removal cannot masquerade as a change to
    // anything comparing by identity (memoised selectors, signature guards).
    const before = animated();
    expect(
      applyOperation(before, {
        type: 'remove_keyframes',
        clipId: 'a',
        targets: [{ property: 'rotation' }],
      }),
    ).toBe(before);
    expect(applyOperation(before, { type: 'remove_keyframes', clipId: 'a', targets: [] })).toBe(
      before,
    );
  });

  it('remove_keyframes composes with add to MOVE a keyframe in one patch', () => {
    // A move is a delete at the old time plus an add at the new — the reason this op
    // unblocks dragging a keyframe on the timeline.
    const moved = expectRoundTrip(
      expectRoundTrip(animated(), {
        type: 'remove_keyframes',
        clipId: 'a',
        targets: [{ property: 'scale', time: 1 }],
      }),
      {
        type: 'add_keyframes',
        clipId: 'a',
        keyframes: [{ id: 's1', time: 3, property: 'scale', value: 2, easing: 'linear' }],
      },
    );
    const scale = findClipById(moved, 'a')!.keyframes.filter((k) => k.property === 'scale');
    expect(scale.map((k) => k.time).sort()).toEqual([0, 3]);
  });

  it('add_keyframes with replace swaps a same-property same-time keyframe (H4)', () => {
    const before = expectRoundTrip(baseTimeline(), {
      type: 'add_keyframes',
      clipId: 'a',
      keyframes: [kf, { ...kf, id: 'kx', property: 'x', value: 10 }],
    });
    const after = expectRoundTrip(before, {
      type: 'add_keyframes',
      clipId: 'a',
      keyframes: [{ ...kf, id: 'k2', value: 3 }],
      replace: true,
    });
    const keyframes = findClipById(after, 'a')!.keyframes;
    // The scale@1s keyframe was replaced (not stacked); the x keyframe survived.
    expect(keyframes.filter((k) => k.property === 'scale')).toEqual([
      { ...kf, id: 'k2', value: 3 },
    ]);
    expect(keyframes.some((k) => k.property === 'x')).toBe(true);
    // A different time still appends under replace.
    const later = expectRoundTrip(after, {
      type: 'add_keyframes',
      clipId: 'a',
      keyframes: [{ ...kf, id: 'k3', time: 2, value: 4 }],
      replace: true,
    });
    expect(findClipById(later, 'a')!.keyframes.filter((k) => k.property === 'scale')).toHaveLength(
      2,
    );
  });

  it('apply_color_grade attaches an effect, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'apply_color_grade',
      clipId: 'a',
      effect: { id: 'cg', type: 'color_grade', params: { contrast: 1.1 }, keyframes: [] },
    });
    expect(findClipById(after, 'a')!.effects.some((e) => e.type === 'color_grade')).toBe(true);
  });

  it('apply_color_grade replaces an effect with the same id (no compounding)', () => {
    const first = applyOperation(baseTimeline(), {
      type: 'apply_color_grade',
      clipId: 'a',
      effect: { id: 'a__grade', type: 'color_grade', params: { exposure: 0.2 }, keyframes: [] },
    });
    const second = applyOperation(first, {
      type: 'apply_color_grade',
      clipId: 'a',
      effect: { id: 'a__grade', type: 'color_grade', params: { exposure: 0.5 }, keyframes: [] },
    });
    const grades = findClipById(second, 'a')!.effects.filter((e) => e.type === 'color_grade');
    expect(grades).toHaveLength(1);
    expect(grades[0]!.params.exposure).toBe(0.5);
  });

  it('set_effect_params merges params into an existing effect, reversibly', () => {
    // A text overlay with a text effect whose params we edit (content + style).
    const before: Timeline = {
      tracks: [
        {
          id: 'overlay_1',
          type: 'overlay',
          clips: [
            clip({
              id: 't',
              trackId: 'overlay_1',
              assetId: TEXT_OVERLAY_ASSET_ID,
              effects: [
                { id: 'txt', type: 'text', params: { text: 'Hi', color: '#fff' }, keyframes: [] },
              ],
            }),
          ],
        },
      ],
    };
    const after = expectRoundTrip(before, {
      type: 'set_effect_params',
      clipId: 't',
      effectId: 'txt',
      params: { text: 'Hello', fontSize: 48 },
    });
    const effect = findClipById(after, 't')!.effects.find((e) => e.id === 'txt')!;
    // Merged: the edited keys change, the untouched key (color) is preserved.
    expect(effect.params).toEqual({ text: 'Hello', color: '#fff', fontSize: 48 });
    // id/type/keyframes are untouched.
    expect(effect.type).toBe('text');
  });

  it('set_effect_params clears a key set to undefined', () => {
    const before: Timeline = {
      tracks: [
        {
          id: 'overlay_1',
          type: 'overlay',
          clips: [
            clip({
              id: 't',
              trackId: 'overlay_1',
              assetId: TEXT_OVERLAY_ASSET_ID,
              effects: [
                { id: 'txt', type: 'text', params: { text: 'Hi', bg: '#000' }, keyframes: [] },
              ],
            }),
          ],
        },
      ],
    };
    const after = applyOperation(before, {
      type: 'set_effect_params',
      clipId: 't',
      effectId: 'txt',
      params: { bg: undefined },
    });
    expect(findClipById(after, 't')!.effects[0]!.params).toEqual({ text: 'Hi' });
  });

  it('set_effect_params throws when the effect id is not on the clip', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_effect_params',
        clipId: 'a',
        effectId: 'nope',
        params: { x: 1 },
      }),
    ).toThrow(OperationError);
  });

  it('adjust_audio sets gain and replaces a prior gain effect, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, { type: 'adjust_audio', clipId: 'au', gainDb: -6 });
    const gain = findClipById(after, 'au')!.effects.find((e) => e.type === 'audio_gain')!;
    expect(gain.params.gainDb).toBe(-6);

    // Second adjust replaces (not duplicates) the gain effect.
    const twice = applyOperation(after, { type: 'adjust_audio', clipId: 'au', gainDb: 3 });
    const gains = findClipById(twice, 'au')!.effects.filter((e) => e.type === 'audio_gain');
    expect(gains).toHaveLength(1);
    expect(gains[0]!.params.gainDb).toBe(3);
  });

  it('adjust_audio persists fades/mute/normalize/duck, reversibly', () => {
    const after = expectRoundTrip(baseTimeline(), {
      type: 'adjust_audio',
      clipId: 'au',
      gainDb: -3,
      fadeInSeconds: 0.5,
      fadeCurve: 'equal-power',
      muted: true,
      normalize: true,
      duckUnderTrackIds: ['video_1'],
      duckAmountDb: -10,
    });
    const params = findClipById(after, 'au')!.effects.find((e) => e.type === 'audio_gain')!.params;
    expect(params.fadeInSeconds).toBe(0.5);
    expect(params.fadeCurve).toBe('equal-power');
    expect(params.muted).toBe(true);
    expect(params.normalize).toBe(true);
    expect(params.duckUnderTrackIds).toEqual(['video_1']);
    expect(params.fadeOutSeconds).toBeUndefined(); // unspecified → omitted
  });

  it('adjust_audio ducks under several tracks, deduplicated in order, reversibly', () => {
    const before = baseTimeline();
    const withSfx: Timeline = {
      ...before,
      tracks: [
        ...before.tracks,
        {
          id: 'sfx_1',
          type: 'audio',
          clips: [clip({ id: 'fx', trackId: 'sfx_1', start: 2, end: 3, sourceEnd: 1 })],
        },
      ],
    };
    const after = expectRoundTrip(withSfx, {
      type: 'adjust_audio',
      clipId: 'au',
      gainDb: -2,
      duckUnderTrackIds: ['sfx_1', 'video_1', 'sfx_1'],
      duckAmountDb: -15,
    });
    const params = findClipById(after, 'au')!.effects.find((e) => e.type === 'audio_gain')!.params;
    expect(params.duckUnderTrackIds).toEqual(['sfx_1', 'video_1']);
    expect(params.duckAmountDb).toBe(-15);
  });

  it('adjust_audio persists a fade-out when specified, reversibly', () => {
    // Covers the fadeOutSeconds branch (the sibling test omits it on purpose).
    const after = expectRoundTrip(baseTimeline(), {
      type: 'adjust_audio',
      clipId: 'au',
      gainDb: 0,
      fadeOutSeconds: 0.75,
    });
    const params = findClipById(after, 'au')!.effects.find((e) => e.type === 'audio_gain')!.params;
    expect(params.fadeOutSeconds).toBe(0.75);
    expect(params.fadeInSeconds).toBeUndefined(); // still omitted when unspecified
  });

  it('add_transition attaches a transition effect to the target clip, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'fade',
      durationSeconds: 0.5,
    });
    expect(findClipById(after, 'b')!.effects.some((e) => e.type === 'transition')).toBe(true);
  });

  it('add_transition accepts the wipe and slide kinds', () => {
    for (const kind of ['wipe', 'slide'] as const) {
      const after = expectRoundTrip(baseTimeline(), {
        type: 'add_transition',
        trackId: 'video_1',
        fromClipId: 'a',
        toClipId: 'b',
        kind,
        durationSeconds: 0.5,
      });
      const effect = findClipById(after, 'b')!.effects.find((e) => e.type === 'transition')!;
      expect(effect.params.kind).toBe(kind);
    }
  });

  /**
   * Two 0.4s clips — shorter than twice the UI's 0.5s default, which is what made
   * every short-clip cut (silence-removal output, stingers, quick b-roll) refuse a
   * transition: the op wrote the requested duration, and the post-apply
   * `transition_overlap` check then rejected the whole patch.
   */
  const shortClipTimeline = (): Timeline => ({
    tracks: [
      {
        id: 'video_1',
        type: 'video',
        clips: [
          clip({ id: 'a', trackId: 'video_1', start: 0, end: 0.4, sourceStart: 0, sourceEnd: 0.4 }),
          clip({
            id: 'b',
            trackId: 'video_1',
            start: 0.4,
            end: 0.8,
            sourceStart: 1,
            sourceEnd: 1.4,
          }),
        ],
      },
    ],
  });

  it('add_transition clamps to what the cut can carry instead of refusing short clips', () => {
    const after = expectRoundTrip(shortClipTimeline(), {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'fade',
      durationSeconds: 0.5,
    });
    const effect = findClipById(after, 'b')!.effects.find((e) => e.type === 'transition')!;
    // Half the shorter clip — the boundary's maximum, not the 0.5s asked for.
    expect(effect.params.durationSeconds).toBe(0.2);
  });

  it('add_transition clamps both halves of a centred transition to the same duration', () => {
    // The outgoing half is written from the same clamped number, so the two halves
    // cannot disagree — a disagreement is itself a validation error.
    const after = applyOperation(shortClipTimeline(), {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'cross-dissolve',
      durationSeconds: 4,
      alignment: 'centre',
    });
    const incoming = findClipById(after, 'b')!.effects.find((e) => e.type === 'transition')!;
    const outgoing = findClipById(after, 'a')!.effects.find((e) => e.type === 'transition_out')!;
    expect(incoming.params.durationSeconds).toBe(0.2);
    expect(outgoing.params.durationSeconds).toBe(0.2);
  });

  it('add_transition leaves a duration the cut can carry untouched', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'fade',
      durationSeconds: 0.5,
    });
    expect(
      findClipById(after, 'b')!.effects.find((e) => e.type === 'transition')!.params
        .durationSeconds,
    ).toBe(0.5);
  });

  it('add_transition throws on non-positive duration', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'add_transition',
        trackId: 'video_1',
        fromClipId: 'a',
        toClipId: 'b',
        kind: 'fade',
        durationSeconds: 0,
      }),
    ).toThrow(/positive duration/);
  });

  it('add_transition is idempotent by transition id: re-adding replaces, never stacks', () => {
    const before = baseTimeline();
    const once = applyOperation(before, {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'fade',
      durationSeconds: 0.5,
    });
    // Re-add (e.g. a UI duration-resize / kind swap) on the same junction.
    const twice = applyOperation(once, {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'cross-dissolve',
      durationSeconds: 1.5,
    });
    const transitions = findClipById(twice, 'b')!.effects.filter((e) => e.type === 'transition');
    expect(transitions).toHaveLength(1); // replaced in place, not stacked
    expect(transitions[0]!.params.kind).toBe('cross-dissolve');
    expect(transitions[0]!.params.durationSeconds).toBe(1.5);
  });

  it('add_transition apply→invert restores exactly even after a prior transition', () => {
    const before = applyOperation(baseTimeline(), {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'fade',
      durationSeconds: 0.5,
    });
    // The round-trip helper proves the inverse restores `before` (one transition, fade@0.5).
    expectRoundTrip(before, {
      type: 'add_transition',
      trackId: 'video_1',
      fromClipId: 'a',
      toClipId: 'b',
      kind: 'zoom',
      durationSeconds: 2,
    });
  });

  it('add_mask adds a v22 mask layer (not an effect), reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'add_mask',
      clipId: 'a',
      mask: { kind: 'ellipse', id: 'a__mask', cx: 960, cy: 540, rx: 200, ry: 100, opacity: 0.8 },
    });
    const clipAfter = findClipById(after, 'a')!;
    expect(clipAfter.effects.some((e) => (e.type as string) === 'mask')).toBe(false);
    expect(clipAfter.masks).toEqual([
      expect.objectContaining({
        id: 'a__mask',
        kind: 'ellipse',
        rx: 200,
        opacity: 0.8,
        enabled: true,
      }),
    ]);
    // A mask never changes the source↔sequence mapping.
    expect(after.revision).toBe(before.revision);
  });

  it('track_object attaches a tracking effect, reversibly', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, { type: 'track_object', clipId: 'a', target: 'face' });
    expect(findClipById(after, 'a')!.effects.some((e) => e.type === 'object_track')).toBe(true);
  });

  it('track_object stores an arbitrary object region, engine, and track keyframes', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'track_object',
      clipId: 'a',
      target: 'object',
      region: { x: 0.3, y: 0.3, width: 0.2, height: 0.2 },
      engine: 'manual',
      keyframes: [{ id: 'b0', time: 0, property: 'x', value: 0.3, easing: 'linear' }],
    });
    const track = findClipById(after, 'a')!.effects.find((e) => e.type === 'object_track')!;
    expect(track.params).toMatchObject({
      target: 'object',
      region: { x: 0.3, y: 0.3, width: 0.2, height: 0.2 },
      engine: 'manual',
    });
    expect(track.keyframes).toHaveLength(1);
  });

  it('replaces the canonical tracker in place, and refuses a duplicate mask id instead of replacing it', () => {
    const tracked = applyOperation(
      applyOperation(baseTimeline(), { type: 'track_object', clipId: 'a', target: 'face' }),
      { type: 'track_object', clipId: 'a', target: 'object', engine: 'manual' },
    );
    const effects = findClipById(tracked, 'a')!.effects;
    expect(effects.filter((effect) => effect.id === 'a__track')).toHaveLength(1);
    expect(effects.find((effect) => effect.id === 'a__track')?.params.target).toBe('object');
    const mask = { kind: 'rectangle', id: 'a__mask', cx: 1, cy: 1, width: 1, height: 1 } as const;
    const masked = applyOperation(tracked, { type: 'add_mask', clipId: 'a', mask });
    // v22 restates a mask as remove + add at its index (the tracking command's pattern);
    // a bare second add is refused rather than silently replacing a different mask.
    expect(() => applyOperation(masked, { type: 'add_mask', clipId: 'a', mask })).toThrow(
      /already exists/,
    );
  });

  it('S3 residual: restating a mask as remove + add at its index keeps its stack position', () => {
    const rect = (id: string) =>
      ({ kind: 'rectangle', id, cx: 1, cy: 1, width: 1, height: 1 }) as const;
    const stacked = [rect('first'), rect('a__mask'), rect('last')].reduce(
      (current, mask) => applyOperation(current, { type: 'add_mask', clipId: 'a', mask }),
      baseTimeline(),
    );
    const restated = [
      { type: 'remove_mask', clipId: 'a', maskId: 'a__mask' },
      { type: 'add_mask', clipId: 'a', mask: { ...rect('a__mask'), width: 5 }, index: 1 },
    ].reduce((current, op) => applyOperation(current, op as Operation), stacked);
    expect(findClipById(restated, 'a')!.masks!.map((mask) => mask.id)).toEqual([
      'first',
      'a__mask',
      'last',
    ]);
  });

  it('S3 residual: restating track_object keeps the tracker at its ORIGINAL index, rather than moving it to the end', () => {
    // Same defect as add_mask, same fix: `object_track` is re-stated on every
    // tracked-region update, and used to filter the existing effect out and push
    // the new one to the end, silently reordering it behind any effect added
    // afterward — effects composite in list order.
    const withTrackFirst = applyOperation(baseTimeline(), {
      type: 'track_object',
      clipId: 'a',
      target: 'face',
    });
    const withGradeAfter = applyOperation(withTrackFirst, {
      type: 'apply_color_grade',
      clipId: 'a',
      effect: { id: 'a__grade', type: 'color_grade', params: { exposure: 0.2 }, keyframes: [] },
    });
    const restated = applyOperation(withGradeAfter, {
      type: 'track_object',
      clipId: 'a',
      target: 'object',
      engine: 'manual',
    });
    const ids = findClipById(restated, 'a')!.effects.map((e) => e.id);
    expect(ids.indexOf('a__track')).toBe(0);
    expect(ids.indexOf('a__grade')).toBe(1);
    expect(findClipById(restated, 'a')!.effects[0]?.params.target).toBe('object');
  });
});

// --- restore_clips (inverse primitive) ------------------------------------

describe('restore_clips', () => {
  it('replaces a track clip list and is self-inverse', () => {
    const before = baseTimeline();
    const op: Operation = { type: 'restore_clips', trackId: 'video_1', clips: [] };
    const after = applyOperation(before, op);
    expect(track(after, 'video_1').clips).toHaveLength(0);
    const restored = invertOperation(before, op).reduce(applyOperation, after);
    // Content round-trips; `revision` counts forward (see expectRoundTrip).
    expect({ ...restored, revision: before.revision }).toEqual(before);
  });
});

// --- timeline.revision (staleness marker, ADR 0076) ------------------------

describe('timeline.revision', () => {
  const revisionAfter = (op: Operation, before = baseTimeline()): number | undefined =>
    applyOperation(before, op).revision;

  it('starts absent and reaches 1 on the first structural edit', () => {
    expect(baseTimeline().revision).toBeUndefined();
    expect(revisionAfter({ type: 'trim_clip', clipId: 'a', start: 0, end: 5 })).toBe(1);
  });

  it('bumps for every operation that moves footage in the sequence', () => {
    const structural: Operation[] = [
      { type: 'trim_clip', clipId: 'a', start: 0, end: 5 },
      { type: 'set_clip_source_range', clipId: 'a', sourceStart: 1, sourceEnd: 11 },
      { type: 'split_clip', clipId: 'a', at: 4 },
      { type: 'delete_range', trackId: 'video_1', start: 1, end: 3 },
      { type: 'ripple_delete', trackId: 'video_1', start: 1, end: 3 },
      { type: 'move_clip', clipId: 'a', toTrackId: 'video_1', toStart: 30 },
      {
        type: 'add_clip',
        trackId: 'video_1',
        assetId: 'asset_1',
        start: 40,
        end: 45,
        sourceStart: 0,
        sourceEnd: 5,
      },
      { type: 'set_clip_speed', clipId: 'a', speed: 2 },
      { type: 'restore_clips', trackId: 'video_1', clips: [] },
    ];
    for (const op of structural) {
      expect(revisionAfter(op), `${op.type} must bump the revision`).toBe(1);
    }
  });

  it('does NOT bump when captions are written to a caption track', () => {
    // The one that matters most: `generateCaptionsPatch` clears the old cues
    // with `delete_range` on the caption track before writing the new ones. If
    // that bumped the revision, every caption would be stale the instant it was
    // generated — the pipeline would never once report a synchronized result.
    const withCue = applyOperation(baseTimeline(), {
      type: 'add_caption_layer',
      trackId: 'caption_1',
      start: 0,
      end: 2,
      clipId: 'cap_0',
    });
    expect(withCue.revision).toBeUndefined();
    expect(
      applyOperation(withCue, { type: 'delete_range', trackId: 'caption_1', start: 0, end: 2 })
        .revision,
    ).toBeUndefined();
  });

  it('does NOT bump for styling, effects, or track flags', () => {
    const cosmetic: Operation[] = [
      { type: 'apply_color_grade', clipId: 'a', params: { saturation: 1.2 } },
      { type: 'adjust_audio', clipId: 'au', gainDb: -3 },
      { type: 'set_track_flags', trackId: 'video_1', muted: true },
      { type: 'set_clip_blend_mode', clipId: 'a', blendMode: 'screen' },
      {
        type: 'set_track_caption_style',
        trackId: 'caption_1',
        captionStyle: { templateId: 'minimal' },
      },
    ];
    for (const op of cosmetic) {
      expect(revisionAfter(op), `${op.type} must not bump the revision`).toBeUndefined();
    }
  });

  it('counts forward rather than rewinding, so it never under-reports staleness', () => {
    const before = baseTimeline();
    const op: Operation = { type: 'trim_clip', clipId: 'a', start: 0, end: 5 };
    const after = applyOperation(before, op);
    const undone = invertOperation(before, op).reduce(applyOperation, after);
    // A caption derived at revision 1 must not be able to look current again
    // after an undo — the timeline has changed twice and it matches neither.
    expect(undone.revision).toBe(2);
  });

  it('accumulates across a sequence of edits', () => {
    const one = applyOperation(baseTimeline(), {
      type: 'trim_clip',
      clipId: 'a',
      start: 0,
      end: 5,
    });
    const two = applyOperation(one, { type: 'trim_clip', clipId: 'b', start: 10, end: 15 });
    expect(two.revision).toBe(2);
  });
});

// --- shared error paths ----------------------------------------------------

describe('missing-entity errors', () => {
  it('throws for a missing clip', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'trim_clip', clipId: 'ghost', start: 1, end: 2 }),
    ).toThrow(/Clip not found/);
  });

  it('throws for a missing track', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'delete_range', trackId: 'ghost', start: 0, end: 1 }),
    ).toThrow(/Track not found/);
  });

  it('OperationError carries a code', () => {
    try {
      applyOperation(baseTimeline(), { type: 'trim_clip', clipId: 'ghost', start: 1, end: 2 });
    } catch (e) {
      expect(e).toBeInstanceOf(OperationError);
      expect((e as OperationError).code).toBe('missing_clip');
    }
  });
});

// --- set_track_flags (schema v4) -------------------------------------------

describe('set_track_flags', () => {
  it('sets only the provided flag, leaving clips and other flags untouched', () => {
    const before = baseTimeline();
    const after = applyOperation(before, {
      type: 'set_track_flags',
      trackId: 'audio_1',
      muted: true,
    });
    expect(track(after, 'audio_1').muted).toBe(true);
    expect(track(after, 'audio_1').locked).toBeUndefined();
    // Clips are never touched by a flag change.
    expect(track(after, 'audio_1').clips).toEqual(track(before, 'audio_1').clips);
  });

  it('round-trips: inverse restores the prior flag value', () => {
    const before = baseTimeline();
    expectRoundTrip(before, { type: 'set_track_flags', trackId: 'video_1', hidden: true });
  });

  it('round-trips when toggling a flag back off', () => {
    const hidden = applyOperation(baseTimeline(), {
      type: 'set_track_flags',
      trackId: 'video_1',
      hidden: true,
    });
    expectRoundTrip(hidden, { type: 'set_track_flags', trackId: 'video_1', hidden: false });
  });

  it('round-trips: locked flag', () => {
    expectRoundTrip(baseTimeline(), { type: 'set_track_flags', trackId: 'video_1', locked: true });
  });

  it('round-trips: muted flag', () => {
    expectRoundTrip(baseTimeline(), { type: 'set_track_flags', trackId: 'audio_1', muted: true });
  });

  it('round-trips: all three flags together', () => {
    expectRoundTrip(baseTimeline(), {
      type: 'set_track_flags',
      trackId: 'video_1',
      locked: true,
      hidden: false,
      muted: false,
    });
  });

  it('inverse uses existing flag value (not ?? false fallback) when flag is already set', () => {
    const locked = applyOperation(baseTimeline(), {
      type: 'set_track_flags',
      trackId: 'video_1',
      locked: true,
    });
    expectRoundTrip(locked, { type: 'set_track_flags', trackId: 'video_1', locked: false });
  });

  it('throws for a missing track', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'set_track_flags', trackId: 'ghost', locked: true }),
    ).toThrow(/Track not found/);
  });

  /**
   * `Track.role` shipped readable and unwritable after creation: `AddLayerOp.role` set it
   * and nothing else could. `duck_roles` — "duck the music under the dialogue" — therefore
   * asked for a label no tool, no UI and no code path in this product ever applied;
   * nothing writes `role: 'dialogue'` anywhere. Its refusal, "Label the track you mean",
   * named a move that did not exist, and run `137d8fd0` was refused that way twice.
   */
  describe('the mix label, which nothing could previously write', () => {
    const roleOf = (timeline: Timeline, id: string): string | undefined =>
      timeline.tracks.find((t) => t.id === id)?.role;

    it('labels an audio track', () => {
      const after = applyOperation(baseTimeline(), {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: 'dialogue',
      });
      expect(roleOf(after, 'audio_1')).toBe('dialogue');
    });

    it('leaves the label alone when role is absent', () => {
      const labelled = applyOperation(baseTimeline(), {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: 'music',
      });
      const muted = applyOperation(labelled, {
        type: 'set_track_flags',
        trackId: 'audio_1',
        muted: true,
      });
      expect(roleOf(muted, 'audio_1')).toBe('music');
    });

    it('clears the label on an explicit null — absent and null are different', () => {
      const labelled = applyOperation(baseTimeline(), {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: 'music',
      });
      const cleared = applyOperation(labelled, {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: null,
      });
      expect(roleOf(cleared, 'audio_1')).toBeUndefined();
      // Canonicalised as ABSENT rather than stored as null, which is what lets undo land
      // on a deep-equal timeline.
      expect('role' in cleared.tracks.find((t) => t.id === 'audio_1')!).toBe(false);
    });

    it('round-trips: labelling a track that had no label', () => {
      expectRoundTrip(baseTimeline(), {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: 'dialogue',
      });
    });

    it('round-trips: relabelling a track that already had one', () => {
      const labelled = applyOperation(baseTimeline(), {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: 'music',
      });
      expectRoundTrip(labelled, { type: 'set_track_flags', trackId: 'audio_1', role: 'dialogue' });
    });

    it('round-trips: clearing a label', () => {
      const labelled = applyOperation(baseTimeline(), {
        type: 'set_track_flags',
        trackId: 'audio_1',
        role: 'music',
      });
      expectRoundTrip(labelled, { type: 'set_track_flags', trackId: 'audio_1', role: null });
    });
  });
});

// --- set_caption_style (schema v5) -----------------------------------------

describe('set_caption_style', () => {
  const captionTimeline = (): Timeline => ({
    tracks: [
      {
        id: 'caption_1',
        type: 'caption',
        clips: [
          clip({
            id: 'cap_a',
            trackId: 'caption_1',
            assetId: CAPTION_ASSET_ID,
            start: 0,
            end: 2,
            sourceStart: 0,
            sourceEnd: 2,
            effects: [{ id: 'cap_a__caption', type: 'caption', params: {}, keyframes: [] }],
          }),
        ],
      },
    ],
  });

  it('sets a caption style on the target clip, leaving other fields untouched', () => {
    const before = captionTimeline();
    const after = applyOperation(before, {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: { fontFamily: 'Inter', fontScale: 1.5, position: 'bottom' },
    });
    expect(findClipById(after, 'cap_a')?.captionStyle).toEqual({
      fontFamily: 'Inter',
      fontScale: 1.5,
      position: 'bottom',
    });
    expect(findClipById(after, 'cap_a')?.effects).toEqual(findClipById(before, 'cap_a')?.effects);
  });

  it('round-trips: inverse restores the prior (absent) style', () => {
    expectRoundTrip(captionTimeline(), {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: { textColor: '#ffffff', highlight: { enabled: true, animation: 'pop' } },
    });
  });

  it('round-trips: inverse restores a prior style when replacing it with another', () => {
    const styled = applyOperation(captionTimeline(), {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: { templateId: 'clean' },
    });
    expectRoundTrip(styled, {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: { templateId: 'bold-pop' },
    });
  });

  it('round-trips clearing an existing style back to unstyled (captionStyle: null)', () => {
    const styled = applyOperation(captionTimeline(), {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: { templateId: 'clean' },
    });
    const cleared = expectRoundTrip(styled, {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: null,
    });
    expect(findClipById(cleared, 'cap_a')?.captionStyle).toBeUndefined();
  });

  it('throws for a missing clip id', () => {
    expect(() =>
      applyOperation(captionTimeline(), {
        type: 'set_caption_style',
        clipId: 'ghost',
        captionStyle: { templateId: 'clean' },
      }),
    ).toThrow(/Clip not found/);
  });

  it('throws OperationError(invalid_style) for an out-of-range style value', () => {
    expect(() =>
      applyOperation(captionTimeline(), {
        type: 'set_caption_style',
        clipId: 'cap_a',
        // fontScale must be positive per CaptionStyleSchema.
        captionStyle: { fontScale: -1 },
      }),
    ).toThrow(OperationError);
    try {
      applyOperation(captionTimeline(), {
        type: 'set_caption_style',
        clipId: 'cap_a',
        captionStyle: { fontScale: -1 },
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(OperationError);
      expect((e as OperationError).code).toBe('invalid_style');
    }
  });

  it('throws OperationError(invalid_style) for an invalid highlight animation', () => {
    expect(() =>
      applyOperation(captionTimeline(), {
        type: 'set_caption_style',
        clipId: 'cap_a',
        captionStyle: { highlight: { animation: 'spin' as never } },
      }),
    ).toThrow(OperationError);
  });
});

// --- splitClipRightId -------------------------------------------------------

describe('splitClipRightId', () => {
  it('predicts the id split_clip actually gives the right-hand piece', () => {
    // This is the whole reason it is exported: a caller that follows a split
    // with an op targeting the new clip (splitting a caption cue, which must
    // then set each half's own text) would otherwise hard-code the formula and
    // break silently when it changes. Asserted against a REAL split so the
    // prediction cannot drift from the operation.
    const before = baseTimeline();
    const after = applyOperation(before, { type: 'split_clip', clipId: 'a', at: 4 });
    const ids = after.tracks.flatMap((t) => t.clips.map((c) => c.id));
    expect(ids).toContain(splitClipRightId('a', 4));
  });

  it('is stable and millisecond-quantized', () => {
    expect(splitClipRightId('cap_1', 3.25)).toBe('cap_1__split_3250');
    // Sub-millisecond jitter cannot produce two different ids for one split.
    expect(splitClipRightId('cap_1', 3.2501)).toBe(splitClipRightId('cap_1', 3.25));
  });
});

// --- set_caption_cue (schema v11, ADR 0071) --------------------------------

describe('set_caption_cue', () => {
  const captionTimeline = (): Timeline => ({
    tracks: [
      {
        id: 'caption_1',
        type: 'caption',
        clips: [
          clip({
            id: 'cap_a',
            trackId: 'caption_1',
            assetId: CAPTION_ASSET_ID,
            start: 0,
            end: 2,
            sourceStart: 0,
            sourceEnd: 2,
            effects: [{ id: 'cap_a__caption', type: 'caption', params: {}, keyframes: [] }],
          }),
        ],
      },
    ],
  });

  const cue = {
    text: 'we shipped it',
    words: [
      { word: 'we', start: 0.1, end: 0.3 },
      { word: 'shipped', start: 0.3, end: 0.8 },
      { word: 'it', start: 0.8, end: 1.0 },
    ],
  };

  it('sets a cue on the target clip, leaving other fields untouched', () => {
    const before = captionTimeline();
    const after = applyOperation(before, {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: cue,
    });
    expect(findClipById(after, 'cap_a')?.captionCue).toEqual(cue);
    expect(findClipById(after, 'cap_a')?.effects).toEqual(findClipById(before, 'cap_a')?.effects);
    expect(findClipById(after, 'cap_a')?.start).toBe(0);
    expect(findClipById(after, 'cap_a')?.end).toBe(2);
  });

  it('stores words: [] for a cue authored without timings, so it round-trips through the file', () => {
    // A hand-typed cue has no word timing. Persisting the schema default rather
    // than a missing key keeps the saved project stable across a load/save cycle.
    const after = applyOperation(captionTimeline(), {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: { text: 'typed by hand' } as never,
    });
    expect(findClipById(after, 'cap_a')?.captionCue).toEqual({ text: 'typed by hand', words: [] });
  });

  it('keeps text that differs from its words — an edit, not a derivation', () => {
    // This is the whole point of v11: the cue displays what the editor typed,
    // not what the transcript says.
    const after = applyOperation(captionTimeline(), {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: { text: 'we shipped it (sic)', words: cue.words },
    });
    expect(findClipById(after, 'cap_a')?.captionCue?.text).toBe('we shipped it (sic)');
  });

  it('preserves an explicit line break in the cue text', () => {
    const after = applyOperation(captionTimeline(), {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: { text: 'we shipped\nit on Friday', words: [] },
    });
    expect(findClipById(after, 'cap_a')?.captionCue?.text).toBe('we shipped\nit on Friday');
  });

  it('round-trips: inverse restores the prior (absent) cue', () => {
    expectRoundTrip(captionTimeline(), {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: cue,
    });
  });

  it('round-trips: inverse restores a prior cue when replacing it with another', () => {
    const withCue = applyOperation(captionTimeline(), {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: cue,
    });
    expectRoundTrip(withCue, {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: { text: 'reworded entirely', words: [] },
    });
  });

  it('round-trips clearing a cue back to transcript-derived (captionCue: null)', () => {
    const withCue = applyOperation(captionTimeline(), {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: cue,
    });
    const cleared = expectRoundTrip(withCue, {
      type: 'set_caption_cue',
      clipId: 'cap_a',
      captionCue: null,
    });
    // Deleted, not stored as an empty cue: *absent* is what means "derive from
    // the transcript", which is the v10 fallback.
    expect(findClipById(cleared, 'cap_a')?.captionCue).toBeUndefined();
    expect('captionCue' in findClipById(cleared, 'cap_a')!).toBe(false);
  });

  it('throws for a missing clip id', () => {
    expect(() =>
      applyOperation(captionTimeline(), {
        type: 'set_caption_cue',
        clipId: 'ghost',
        captionCue: cue,
      }),
    ).toThrow(/Clip not found/);
  });

  it('throws OperationError(invalid_cue) for a cue with a negative word timestamp', () => {
    try {
      applyOperation(captionTimeline(), {
        type: 'set_caption_cue',
        clipId: 'cap_a',
        captionCue: { text: 'bad', words: [{ word: 'bad', start: -1, end: 0.5 }] },
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(OperationError);
      expect((e as OperationError).code).toBe('invalid_cue');
    }
  });

  it('throws OperationError(invalid_cue) for a cue missing its text', () => {
    expect(() =>
      applyOperation(captionTimeline(), {
        type: 'set_caption_cue',
        clipId: 'cap_a',
        captionCue: { words: [] } as never,
      }),
    ).toThrow(OperationError);
  });
});

// --- set_track_caption_style (schema v11, ADR 0071) ------------------------

describe('set_track_caption_style', () => {
  const captionTimeline = (): Timeline => ({
    tracks: [
      { id: 'video_1', type: 'video', clips: [] },
      {
        id: 'caption_1',
        type: 'caption',
        clips: [
          clip({
            id: 'cap_a',
            trackId: 'caption_1',
            assetId: CAPTION_ASSET_ID,
            start: 0,
            end: 2,
            sourceStart: 0,
            sourceEnd: 2,
          }),
        ],
      },
    ],
  });

  it('sets the track default without touching any clip', () => {
    const before = captionTimeline();
    const after = applyOperation(before, {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'hormozi' },
    });
    const track = after.tracks.find((t) => t.id === 'caption_1')!;
    expect(track.captionStyle).toEqual({ templateId: 'hormozi' });
    // One operation restyles every cue — that is the point (v10 needed one per cue).
    expect(track.clips).toEqual(before.tracks.find((t) => t.id === 'caption_1')!.clips);
  });

  it('leaves per-clip overrides in place — hand-tuned cues survive a restyle', () => {
    const tuned = applyOperation(captionTimeline(), {
      type: 'set_caption_style',
      clipId: 'cap_a',
      captionStyle: { textColor: '#ffd84d' },
    });
    const after = applyOperation(tuned, {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'hormozi' },
    });
    expect(findClipById(after, 'cap_a')?.captionStyle).toEqual({ textColor: '#ffd84d' });
  });

  it('does not touch other tracks', () => {
    const after = applyOperation(captionTimeline(), {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'hormozi' },
    });
    expect(after.tracks.find((t) => t.id === 'video_1')?.captionStyle).toBeUndefined();
  });

  it('round-trips: inverse restores the prior (absent) default', () => {
    expectRoundTrip(captionTimeline(), {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'karaoke', fontScale: 1.2 },
    });
  });

  it('round-trips: inverse restores a prior default when replacing it', () => {
    const styled = applyOperation(captionTimeline(), {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'karaoke' },
    });
    expectRoundTrip(styled, {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'boxed' },
    });
  });

  it('round-trips clearing the default (captionStyle: null), deleting the key', () => {
    const styled = applyOperation(captionTimeline(), {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: { templateId: 'karaoke' },
    });
    const cleared = expectRoundTrip(styled, {
      type: 'set_track_caption_style',
      trackId: 'caption_1',
      captionStyle: null,
    });
    const track = cleared.tracks.find((t) => t.id === 'caption_1')!;
    expect(track.captionStyle).toBeUndefined();
    expect('captionStyle' in track).toBe(false);
  });

  it('throws for a missing track id', () => {
    expect(() =>
      applyOperation(captionTimeline(), {
        type: 'set_track_caption_style',
        trackId: 'ghost',
        captionStyle: { templateId: 'karaoke' },
      }),
    ).toThrow(/Track not found/);
  });

  it('throws OperationError(invalid_style) for an out-of-range default', () => {
    try {
      applyOperation(captionTimeline(), {
        type: 'set_track_caption_style',
        trackId: 'caption_1',
        captionStyle: { fontScale: -1 },
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(OperationError);
      expect((e as OperationError).code).toBe('invalid_style');
    }
  });
});

// --- set_clip_speed (schema v6, speed/time-remap) --------------------------

describe('set_clip_speed', () => {
  it('sets a 2x speed, halving the timeline duration while leaving the source range untouched', () => {
    const before = baseTimeline();
    const after = applyOperation(before, { type: 'set_clip_speed', clipId: 'a', speed: 2 });
    const clip = findClipById(after, 'a')!;
    expect(clip.speed).toBe(2);
    expect(clip.start).toBe(0);
    expect(clip.end).toBe(5); // sourceDuration (10) / speed (2)
    expect(clip.sourceStart).toBe(0);
    expect(clip.sourceEnd).toBe(10);
  });

  it('sets a 0.5x (slow-mo) speed, doubling the timeline duration', () => {
    const before = baseTimeline();
    const after = applyOperation(before, { type: 'set_clip_speed', clipId: 'a', speed: 0.5 });
    const clip = findClipById(after, 'a')!;
    expect(clip.speed).toBe(0.5);
    expect(clip.end).toBe(20); // sourceDuration (10) / speed (0.5)
  });

  it('resets to 1x via speed: null, deleting the field rather than storing speed: 1', () => {
    const sped = applyOperation(baseTimeline(), { type: 'set_clip_speed', clipId: 'a', speed: 2 });
    const reset = applyOperation(sped, { type: 'set_clip_speed', clipId: 'a', speed: null });
    const clip = findClipById(reset, 'a')!;
    expect(clip.speed).toBeUndefined();
    expect(clip.end).toBe(10);
  });

  it('resets to 1x via speed: 1 explicitly, same canonical (absent) result as null', () => {
    const sped = applyOperation(baseTimeline(), { type: 'set_clip_speed', clipId: 'a', speed: 2 });
    const reset = applyOperation(sped, { type: 'set_clip_speed', clipId: 'a', speed: 1 });
    expect(findClipById(reset, 'a')?.speed).toBeUndefined();
  });

  it('round-trips: inverse restores the prior (absent/1x) speed and end', () => {
    expectRoundTrip(baseTimeline(), { type: 'set_clip_speed', clipId: 'a', speed: 2 });
  });

  it('round-trips: inverse restores a prior non-1x speed when replacing it with another', () => {
    const sped = applyOperation(baseTimeline(), { type: 'set_clip_speed', clipId: 'a', speed: 2 });
    expectRoundTrip(sped, { type: 'set_clip_speed', clipId: 'a', speed: 0.25 });
  });

  it('round-trips clearing a speed back to 1x', () => {
    const sped = applyOperation(baseTimeline(), { type: 'set_clip_speed', clipId: 'a', speed: 4 });
    const cleared = expectRoundTrip(sped, { type: 'set_clip_speed', clipId: 'a', speed: null });
    expect(findClipById(cleared, 'a')?.speed).toBeUndefined();
  });

  it('throws for a missing clip id', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'set_clip_speed', clipId: 'ghost', speed: 2 }),
    ).toThrow(/Clip not found/);
  });

  it('accepts 0 as a FREEZE FRAME, keeping the span it already occupied', () => {
    // Schema v15 (ADR 0090) widened `speed` from strictly positive. A held frame's
    // length is set, not derived — there is no duration to compute from a division
    // by zero — so the clip keeps the timeline span it had rather than the op
    // inventing a number.
    const before = baseTimeline();
    const span = findClipById(before, 'a')!.end - findClipById(before, 'a')!.start;
    const frozen = applyOperation(before, { type: 'set_clip_speed', clipId: 'a', speed: 0 });
    const clip = findClipById(frozen, 'a')!;
    expect(clip.speed).toBe(0);
    expect(clip.end - clip.start).toBeCloseTo(span, 9);
  });

  it('accepts a NEGATIVE speed as reverse, using the magnitude for the duration', () => {
    // Reverse consumes the same footage backwards, which still takes positive
    // timeline time.
    const before = baseTimeline();
    const source = findClipById(before, 'a')!;
    const sourceSpan = source.sourceEnd - source.sourceStart;
    const reversed = applyOperation(before, { type: 'set_clip_speed', clipId: 'a', speed: -2 });
    const clip = findClipById(reversed, 'a')!;
    expect(clip.speed).toBe(-2);
    expect(clip.end - clip.start).toBeCloseTo(sourceSpan / 2, 9);
  });

  it('round-trips a freeze through restore_clips, not the same-shape inverse', () => {
    // At speed 0 there is no duration to recompute, so `set_clip_speed(0)` could not
    // restore the freeze's own span — the track snapshot is the established answer
    // for a lossy op here.
    const frozen = applyOperation(baseTimeline(), {
      type: 'set_clip_speed',
      clipId: 'a',
      speed: 0,
    });
    expectRoundTrip(frozen, { type: 'set_clip_speed', clipId: 'a', speed: 2 });
  });

  it('throws OperationError(invalid_speed) for a non-finite speed', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_speed',
        clipId: 'a',
        speed: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(OperationError);
  });
});

// --- set_clip_crop (schema v7, crop rect) -----------------------------------

describe('set_clip_crop', () => {
  it('sets a crop rect on the target clip, leaving other fields untouched', () => {
    const before = baseTimeline();
    const after = applyOperation(before, {
      type: 'set_clip_crop',
      clipId: 'a',
      crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
    });
    expect(findClipById(after, 'a')?.crop).toEqual({ x: 0.1, y: 0.1, width: 0.5, height: 0.5 });
    expect(findClipById(after, 'a')?.effects).toEqual(findClipById(before, 'a')?.effects);
    expect(findClipById(after, 'a')?.start).toBe(0);
    expect(findClipById(after, 'a')?.end).toBe(10);
  });

  it('round-trips: inverse restores the prior (absent) crop', () => {
    expectRoundTrip(baseTimeline(), {
      type: 'set_clip_crop',
      clipId: 'a',
      crop: { x: 0.2, y: 0, width: 0.6, height: 1 },
    });
  });

  it('round-trips: inverse restores a prior crop when replacing it with another', () => {
    const cropped = applyOperation(baseTimeline(), {
      type: 'set_clip_crop',
      clipId: 'a',
      crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
    });
    expectRoundTrip(cropped, {
      type: 'set_clip_crop',
      clipId: 'a',
      crop: { x: 0.25, y: 0.25, width: 0.75, height: 0.75 },
    });
  });

  it('round-trips clearing an existing crop back to uncropped (crop: null)', () => {
    const cropped = applyOperation(baseTimeline(), {
      type: 'set_clip_crop',
      clipId: 'a',
      crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
    });
    const cleared = expectRoundTrip(cropped, { type: 'set_clip_crop', clipId: 'a', crop: null });
    expect(findClipById(cleared, 'a')?.crop).toBeUndefined();
  });

  it('throws for a missing clip id', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_crop',
        clipId: 'ghost',
        crop: { x: 0, y: 0, width: 1, height: 1 },
      }),
    ).toThrow(/Clip not found/);
  });

  it('throws OperationError(invalid_crop) for an out-of-bounds crop rect', () => {
    try {
      applyOperation(baseTimeline(), {
        type: 'set_clip_crop',
        clipId: 'a',
        crop: { x: 0.6, y: 0, width: 0.6, height: 0.5 },
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(OperationError);
      expect((e as OperationError).code).toBe('invalid_crop');
    }
  });

  it('throws OperationError(invalid_crop) for a zero-width crop rect', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_crop',
        clipId: 'a',
        crop: { x: 0, y: 0, width: 0, height: 0.5 },
      }),
    ).toThrow(OperationError);
  });

  it('throws OperationError(invalid_crop) for a negative-height crop rect', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_crop',
        clipId: 'a',
        crop: { x: 0, y: 0, width: 0.5, height: -0.1 },
      }),
    ).toThrow(OperationError);
  });
});

// --- set_clip_blend_mode (schema v8, compositing) ---------------------------

describe('set_clip_blend_mode', () => {
  it('sets a blend mode on the target clip, leaving other fields untouched', () => {
    const before = baseTimeline();
    const after = applyOperation(before, {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: 'multiply',
    });
    expect(findClipById(after, 'a')?.blendMode).toBe('multiply');
    expect(findClipById(after, 'a')?.effects).toEqual(findClipById(before, 'a')?.effects);
    expect(findClipById(after, 'a')?.start).toBe(0);
    expect(findClipById(after, 'a')?.end).toBe(10);
  });

  it('round-trips: inverse restores the prior (absent) blend mode', () => {
    expectRoundTrip(baseTimeline(), {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: 'screen',
    });
  });

  it('round-trips: inverse restores a prior blend mode when replacing it with another', () => {
    const blended = applyOperation(baseTimeline(), {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: 'darken',
    });
    expectRoundTrip(blended, {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: 'lighten',
    });
  });

  it('round-trips clearing an existing blend mode back to normal (blendMode: null)', () => {
    const blended = applyOperation(baseTimeline(), {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: 'overlay',
    });
    const cleared = expectRoundTrip(blended, {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: null,
    });
    expect(findClipById(cleared, 'a')?.blendMode).toBeUndefined();
  });

  it('canonicalizes an explicit "normal" the same as absent (deletes the field)', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'set_clip_blend_mode',
      clipId: 'a',
      blendMode: 'normal',
    });
    expect(findClipById(after, 'a')?.blendMode).toBeUndefined();
  });

  it('throws for a missing clip id', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'set_clip_blend_mode',
        clipId: 'ghost',
        blendMode: 'multiply',
      }),
    ).toThrow(/Clip not found/);
  });

  it('throws OperationError(invalid_blend_mode) for an unknown blend mode string', () => {
    try {
      applyOperation(baseTimeline(), {
        type: 'set_clip_blend_mode',
        clipId: 'a',
        // Intentionally invalid at the type level to exercise the defensive
        // runtime re-check (mirrors set_clip_crop/set_caption_style's own test).
        blendMode: 'not-a-real-mode' as never,
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(OperationError);
      expect((e as OperationError).code).toBe('invalid_blend_mode');
    }
  });
});

// --- add_layer / remove_layer (Phase 2) ------------------------------------

describe('add_layer / remove_layer', () => {
  it('inserts a layer at the front (index 0) and round-trips', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'add_layer',
      layerId: 'layer_x',
      layerType: 'video',
      atIndex: 0,
    });
    expect(after.tracks[0]!.id).toBe('layer_x');
    expect(after.tracks).toHaveLength(before.tracks.length + 1);
  });

  it('clamps an out-of-range index to append', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'add_layer',
      layerId: 'layer_end',
      layerType: 'audio',
      atIndex: 999,
    });
    expect(after.tracks[after.tracks.length - 1]!.id).toBe('layer_end');
  });

  it('throws on a duplicate layer id', () => {
    expect(() =>
      applyOperation(baseTimeline(), {
        type: 'add_layer',
        layerId: 'video_1',
        layerType: 'video',
        atIndex: 0,
      }),
    ).toThrow(/already exists/);
  });

  it('removes a non-empty layer losslessly (inverse restores clips + index)', () => {
    const before = baseTimeline();
    // audio_1 carries a clip — its inverse must restore the clip and the slot.
    expectRoundTrip(before, { type: 'remove_layer', layerId: 'audio_1' });
  });

  it('throws when removing a missing layer', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'remove_layer', layerId: 'ghost' }),
    ).toThrow(/Track not found/);
  });

  it('labels a new audio layer with the mix role its caller declared', () => {
    // `Track.role` is never *inferred* — guessing "Audio 2" is music mixes the
    // wrong thing. But a caller placing a fetched music bed knows, and until
    // now there was no way to say so: `duck_roles` read a label nothing wrote.
    const after = expectRoundTrip(baseTimeline(), {
      type: 'add_layer',
      layerId: 'music_1',
      layerType: 'audio',
      atIndex: 0,
      role: 'music',
    });
    expect(after.tracks[0]!.role).toBe('music');
  });

  it('leaves a layer unlabelled when no role was declared', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'add_layer',
      layerId: 'plain',
      layerType: 'audio',
      atIndex: 0,
    });
    expect(after.tracks[0]!.role).toBeUndefined();
  });

  it('restores the mix role when a labelled layer is deleted and undone', () => {
    // Without this the track came back unlabelled and `duck_roles` quietly
    // stopped finding the bed — a silent regression in a working mix.
    const withMusic = applyOperation(baseTimeline(), {
      type: 'add_layer',
      layerId: 'music_1',
      layerType: 'audio',
      atIndex: 0,
      role: 'music',
    });
    const restored = expectRoundTrip(withMusic, { type: 'remove_layer', layerId: 'music_1' });
    expect(restored.tracks.find((t) => t.id === 'music_1')).toBeUndefined();
  });
});

// --- move_layer (Phase 2) --------------------------------------------------

describe('move_layer', () => {
  it('reorders a layer to a new index and round-trips', () => {
    const before = baseTimeline();
    const after = expectRoundTrip(before, {
      type: 'move_layer',
      layerId: 'audio_1', // starts at index 1
      toIndex: 0, // move to the front
    });
    expect(after.tracks[0]!.id).toBe('audio_1');
    expect(after.tracks).toHaveLength(before.tracks.length);
    // Clips are never touched by a reorder.
    expect(after.tracks[0]!.clips).toEqual(before.tracks[1]!.clips);
  });

  it('clamps an out-of-range destination to the back', () => {
    const after = applyOperation(baseTimeline(), {
      type: 'move_layer',
      layerId: 'video_1',
      toIndex: 999,
    });
    expect(after.tracks[after.tracks.length - 1]!.id).toBe('video_1');
  });

  it('throws when moving a missing layer', () => {
    expect(() =>
      applyOperation(baseTimeline(), { type: 'move_layer', layerId: 'ghost', toIndex: 0 }),
    ).toThrow(/Track not found/);
  });
});

// --- set_clip_speed_ramp + speed-aware edge ops (schema v15, ADR 0090) -------

describe('set_clip_speed_ramp', () => {
  /** A 10s source range on a 10s timeline span — 1x, so a ramp visibly changes it. */
  const rampTimeline = (): Timeline => ({
    tracks: [
      {
        id: 'video_1',
        type: 'video',
        clips: [
          clip({ id: 'a', trackId: 'video_1', start: 0, end: 10, sourceStart: 0, sourceEnd: 10 }),
        ],
      },
    ],
  });

  const ramp = (rate: number) => [
    { id: 'p1', sourceTime: 0, rate, easing: 'linear' as const },
    { id: 'p2', sourceTime: 10, rate, easing: 'linear' as const },
  ];

  it('derives the timeline duration from the INTEGRAL of the reciprocal rate', () => {
    // A flat 2x curve must land on exactly what ADR 0046's division would give —
    // the constant case falling out of the integral is the whole design.
    const after = applyOperation(rampTimeline(), {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(2),
    });
    const a = findClipById(after, 'a')!;
    expect(a.end - a.start).toBeCloseTo(5, 6);
    expect(a.sourceEnd - a.sourceStart).toBe(10); // the source range is untouched
  });

  it('clears any constant speed, so a clip never stores two contradictory rates', () => {
    const sped = applyOperation(rampTimeline(), { type: 'set_clip_speed', clipId: 'a', speed: 4 });
    const ramped = applyOperation(sped, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(2),
    });
    expect(findClipById(ramped, 'a')?.speed).toBeUndefined();
  });

  it('and set_clip_speed clears any ramp, for the same reason', () => {
    const ramped = applyOperation(rampTimeline(), {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(2),
    });
    const constant = applyOperation(ramped, { type: 'set_clip_speed', clipId: 'a', speed: 1 });
    expect(findClipById(constant, 'a')?.speedRamp).toBeUndefined();
  });

  it('rejects a non-positive rate rather than integrating to infinity', () => {
    expect(() =>
      applyOperation(rampTimeline(), {
        type: 'set_clip_speed_ramp',
        clipId: 'a',
        ramp: [{ id: 'p', sourceTime: 0, rate: 0, easing: 'linear' }],
      }),
    ).toThrow(OperationError);
  });

  it('round-trips, restoring a prior ramp rather than collapsing it to a constant', () => {
    // The shared inverse is what makes this work: a ramp undone through
    // `set_clip_speed` would come back as a constant rate — a silent loss.
    const ramped = applyOperation(rampTimeline(), {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(2),
    });
    // `expectRoundTrip` asserts apply → invert → original internally and returns
    // the APPLIED state, so the assertion here is on the new ramp; the restoration
    // of the prior 2x curve is what the helper itself proved.
    const applied = expectRoundTrip(ramped, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(0.5),
    });
    expect(findClipById(applied, 'a')?.speedRamp?.[0]?.rate).toBe(0.5);
  });

  it('keepDuration fits the curve into the slot: end stays, the source out point moves', () => {
    // "Fast in, slow on the impact, back up after" on a clip inside a locked 60-second
    // cut (run `cc907070`): recomputing the length ran the clip into its neighbour and
    // the validator refused it five times. Fitted, the clip keeps its 10s and consumes
    // however much source the curve reaches in 10s.
    const packed: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({ id: 'a', trackId: 'video_1', start: 0, end: 10, sourceStart: 5, sourceEnd: 15 }),
            clip({ id: 'b', trackId: 'video_1', start: 10, end: 14, sourceStart: 0, sourceEnd: 4 }),
          ],
        },
      ],
    };
    const slow = applyOperation(packed, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(0.5),
      keepDuration: true,
    });
    const a = findClipById(slow, 'a')!;
    expect([a.start, a.end]).toEqual([0, 10]);
    expect(a.sourceStart).toBe(5);
    // Half speed for 10s of timeline consumes 5s of footage.
    expect(a.sourceEnd - a.sourceStart).toBeCloseTo(5, 4);
    expect(findClipById(slow, 'b')).toMatchObject({ start: 10, end: 14 });
    // A curve that is mostly FAST needs more footage than the clip had; the tail rate is
    // held past the last point, exactly as `rateAt` extrapolates.
    const fast = applyOperation(packed, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(2),
      keepDuration: true,
    });
    const fastA = findClipById(fast, 'a')!;
    expect([fastA.start, fastA.end]).toEqual([0, 10]);
    expect(fastA.sourceEnd - fastA.sourceStart).toBeCloseTo(20, 6);
    // And the validator's own invariant holds either way.
    expect(applyOperation(slow, { type: 'split_clip', clipId: 'a', at: 4 })).toBeDefined();
  });

  it('a fitted ramp inverts through a track snapshot, since the source range moved', () => {
    const packed = rampTimeline();
    const applied = expectRoundTrip(packed, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(0.5),
      keepDuration: true,
    });
    expect(findClipById(applied, 'a')?.sourceEnd).toBeCloseTo(5, 4);
  });

  it.each(['linear', 'ease-in-out'] as const)(
    'a fitted (keepDuration) ramp written against the slot length validates — %s',
    (easing) => {
      // Harness run 4: the model wrote points up to the slot's length (3 s); slow motion
      // consumes less source than that, so the fitted span was 2.68 s and the op was
      // refused for a point "outside its 2.68s source range". The unreachable tail is cut
      // the way a split cuts a piece, and the clip keeps its slot.
      const slot: Timeline = {
        tracks: [
          {
            id: 'video_1',
            type: 'video',
            clips: [
              clip({ id: 'a', trackId: 'video_1', start: 0, end: 3, sourceStart: 0, sourceEnd: 3 }),
            ],
          },
        ],
      };
      const op = {
        type: 'set_clip_speed_ramp' as const,
        clipId: 'a',
        keepDuration: true,
        ramp: [
          { id: 'p1', sourceTime: 0, rate: 1, easing },
          { id: 'p2', sourceTime: 1.5, rate: 0.3, easing },
          { id: 'p3', sourceTime: 3, rate: 1, easing },
        ],
      };
      const result = validatePatch(slot, { operations: [op] });
      expect(result.issues.map((issue) => issue.message)).toEqual([]);
      const fitted = findClipById(applyOperation(slot, op), 'a')!;
      const span = fitted.sourceEnd - fitted.sourceStart;
      expect(span).toBeLessThan(3);
      expect([fitted.start, fitted.end]).toEqual([0, 3]);
      expect(fitted.speedRamp!.every((point) => point.sourceTime <= span + 1e-9)).toBe(true);
    },
  );

  it('a fitted ramp whose curve keeps slowing past the old span still fills the slot exactly', () => {
    // Harness run 11 (2026-09-29), the clip and call verbatim: summit-view on V1 at
    // 42.5–44.4 s (a 1.8999999999999986 s slot, source 0.5–2.3999999999999986 s, no
    // speed, no ramp), ramped 2.5x → 0.5x at source 2.5 s. The curve is only 0.98x at the
    // old 1.9 s span, so it covers that span in 1.17 s and needs more footage. The fit held
    // 0.98x from 1.9 s on, landed at 2.6148 s of source, and the validator refused the op:
    // "timeline duration 1.8999999999999986s but its source range (2.6147955361309623s) at
    // its speed ramp implies 2.241388502385408s" — past 1.9 s the curve keeps slowing.
    const summit: Timeline = {
      tracks: [
        {
          id: 'V1',
          type: 'video',
          clips: [
            clip({
              id: 'clip__V1_asset_summit_view_42492',
              trackId: 'V1',
              start: 42.5,
              end: 44.4,
              sourceStart: 0.5,
              sourceEnd: 2.3999999999999986,
            }),
          ],
        },
      ],
    };
    const op = {
      type: 'set_clip_speed_ramp' as const,
      clipId: 'clip__V1_asset_summit_view_42492',
      keepDuration: true,
      ramp: [
        { id: 'p0', sourceTime: 0, rate: 2.5, easing: 'linear' as const },
        { id: 'p1', sourceTime: 2.5, rate: 0.5, easing: 'linear' as const },
      ],
    };
    expect(validatePatch(summit, { operations: [op] }).issues.map((i) => i.message)).toEqual([]);
    const fitted = findClipById(applyOperation(summit, op), op.clipId)!;
    expect([fitted.start, fitted.end]).toEqual([42.5, 44.4]);
    expect(clipTimelineDuration(fitted)!).toBeCloseTo(44.4 - 42.5, 9);
    // ∫₀ˢ ds / (2.5 − 0.8 s) = 1.9 ⇒ s = 3.125 · (1 − e^(−1.52)): the solve is closed-form
    // on a linear segment, so the fitted span is pinned, not merely "valid".
    const span = fitted.sourceEnd - fitted.sourceStart;
    expect(span).toBeCloseTo(3.125 * (1 - Math.exp(-0.8 * (44.4 - 42.5))), 6);
    expect(fitted.speedRamp!.every((point) => point.sourceTime <= span + 1e-9)).toBe(true);
    expectRoundTrip(summit, op);
  });

  it.each([
    ['fast to slow, eased, last point far past the span', 3, 0.4, 4, 'ease-in-out'],
    ['fast to slow, linear, last point just past the span', 2, 0.5, 2.2, 'linear'],
    ['slow to fast, last point past the span', 0.5, 3, 4, 'ease-in'],
  ] as const)(
    'a fitted ramp lands on its slot whatever lies past the old span — %s',
    (_label, fromRate, toRate, lastPoint, easing) => {
      const slot: Timeline = {
        tracks: [
          {
            id: 'video_1',
            type: 'video',
            clips: [
              clip({ id: 'a', trackId: 'video_1', start: 0, end: 2, sourceStart: 1, sourceEnd: 3 }),
            ],
          },
        ],
      };
      const op = {
        type: 'set_clip_speed_ramp' as const,
        clipId: 'a',
        keepDuration: true,
        ramp: [
          { id: 'p0', sourceTime: 0, rate: fromRate, easing },
          { id: 'p1', sourceTime: lastPoint, rate: toRate, easing: 'linear' as const },
        ],
      };
      expect(validatePatch(slot, { operations: [op] }).issues.map((i) => i.message)).toEqual([]);
      const fitted = findClipById(applyOperation(slot, op), 'a')!;
      expect([fitted.start, fitted.end]).toEqual([0, 2]);
      expect(clipTimelineDuration(fitted)!).toBeCloseTo(2, 6);
    },
  );

  it('splitting a ramped clip keeps every point inside the piece it belongs to', () => {
    // The LEFT half used to carry the whole curve, and the validator refused it: "has a
    // speed-ramp point at source time 2.5s, outside its 1.07s source range" (run
    // `cc907070`). Points past a piece's span are replaced by one point AT the span
    // carrying the rate the curve had there, so the piece still eases toward the cut.
    const curved = applyOperation(rampTimeline(), {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: [
        { id: 'p1', sourceTime: 0, rate: 2, easing: 'linear' },
        { id: 'p2', sourceTime: 5, rate: 0.5, easing: 'linear' },
        { id: 'p3', sourceTime: 10, rate: 2, easing: 'linear' },
      ],
    });
    const at = findClipById(curved, 'a')!.start + 1.5;
    const split = applyOperation(curved, { type: 'split_clip', clipId: 'a', at });
    const track = split.tracks[0]!;
    expect(track.clips).toHaveLength(2);
    for (const piece of track.clips) {
      const span = piece.sourceEnd - piece.sourceStart;
      for (const point of piece.speedRamp ?? []) {
        expect(point.sourceTime).toBeGreaterThanOrEqual(0);
        expect(point.sourceTime).toBeLessThanOrEqual(span + 1e-6);
      }
    }
    const left = track.clips[0]!;
    const leftSpan = left.sourceEnd - left.sourceStart;
    // The left piece ends where the cut fell on the curve, at the rate the curve had there.
    // (For a LINEAR segment the area-conserving solve and the plain held-rate value
    // coincide exactly — see the eased cases below for where they diverge.)
    expect(left.speedRamp?.at(-1)).toMatchObject({ sourceTime: leftSpan });
    expect(left.speedRamp?.at(-1)?.rate).toBeCloseTo(2 - 1.5 * (leftSpan / 5), 2);
  });

  /** The exact fixture from run `3ed87ff0` (L4/L5): a 3-point EASED whip-into-slow-mo. */
  const easedRamped = (): Timeline => ({
    tracks: [
      {
        id: 'v1',
        type: 'video',
        clips: [
          clip({
            id: 'a',
            trackId: 'v1',
            start: 55.233333333333334,
            end: 58.266666666666666,
            sourceStart: 462,
            sourceEnd: 465.31668157155883,
            speedRamp: [
              { id: 'r0', sourceTime: 0, rate: 1.8, easing: 'ease-in-out' },
              { id: 'r1', sourceTime: 0.9, rate: 0.35, easing: 'ease-in-out' },
              { id: 'r2', sourceTime: 1.4, rate: 1.6, easing: 'ease-in-out' },
            ],
          }),
        ],
      },
    ],
  });

  it("L5: split_clip past an EASED control point still partitions the source exactly and conserves each piece's own area", () => {
    // Before the fix, the piece straddling the cut carried a synthetic point at the
    // HELD rate (the naive `rateAt` value) — the right VALUE but not the right AREA,
    // because an `ease-in-out` restricted to part of its span sweeps a different area
    // than the same easing between the same endpoint values over the full span. The
    // piece's own curve then integrated to something other than its timeline slot.
    const before = findClipById(easedRamped(), 'a')!;
    // Cut inside the middle segment (0.9s–1.4s source), past its control point at 0.9s —
    // exactly the shape of trim that used to drift in L4.
    const at = before.start + 1.2;
    const split = applyOperation(easedRamped(), { type: 'split_clip', clipId: 'a', at });
    const [left, right] = split.tracks[0]!.clips;

    // (a) the source seam is exact — the whole point of NOT moving it, unlike trim_clip.
    expect(left!.sourceEnd).toBe(right!.sourceStart);

    // (b) each piece's own (rebased) curve integrates to its own timeline slot, within
    // the validator's own `speed_duration_mismatch` tolerance (1e-6) — residual far
    // below one frame (~0.03s @30fps).
    expect(clipTimelineDuration(left!)).toBeCloseTo(left!.end - left!.start, 6);
    expect(clipTimelineDuration(right!)).toBeCloseTo(right!.end - right!.start, 6);

    // (c) the pieces still sum to the original clip's duration.
    expect(left!.end - left!.start + (right!.end - right!.start)).toBeCloseTo(
      before.end - before.start,
      9,
    );

    // The validator (which independently recomputes each clip's implied duration)
    // agrees: no `speed_duration_mismatch`.
    const result = validatePatch(easedRamped(), {
      operations: [{ type: 'split_clip', clipId: 'a', at }],
    });
    expect(result.issues.map((i) => i.code)).not.toContain('speed_duration_mismatch');
    expect(result.valid).toBe(true);
  });

  it('L5: split_clip round-trips an eased ramp exactly through invert, even where it had to solve a synthetic rate', () => {
    const before = findClipById(easedRamped(), 'a')!;
    const at = before.start + 1.2;
    expectRoundTrip(easedRamped(), { type: 'split_clip', clipId: 'a', at });
  });

  it("L5: delete_range through the middle of an EASED segment conserves each remainder's own area", () => {
    // Same defect as the split case, but `delete_range` produces TWO remainders
    // around a gap, and (unlike split) each one loses a real chunk of footage, not
    // just a re-partition — so both a head cut (right remainder) and a tail cut
    // (left remainder) land inside the same eased segment here.
    const before = findClipById(easedRamped(), 'a')!;
    const gapStart = before.start + 1.0;
    const gapEnd = before.start + 1.2;
    const deleted = applyOperation(easedRamped(), {
      type: 'delete_range',
      trackId: 'v1',
      start: gapStart,
      end: gapEnd,
    });
    const [left, right] = deleted.tracks[0]!.clips;
    expect(left!.id).toBe('a__l');
    expect(right!.id).toBe('a__r');

    // (a) each remainder's own source range is a real, exact sub-partition — no gap
    // or overlap in SOURCE time either (the footage itself must still add up).
    expect(right!.sourceStart).toBeGreaterThan(left!.sourceEnd);

    // (b) each remainder's own curve integrates to its own timeline slot.
    expect(clipTimelineDuration(left!)).toBeCloseTo(left!.end - left!.start, 6);
    expect(clipTimelineDuration(right!)).toBeCloseTo(right!.end - right!.start, 6);

    // (c) the remainders' timeline durations sum to the original minus the deleted gap.
    expect(left!.end - left!.start + (right!.end - right!.start)).toBeCloseTo(
      before.end - before.start - (gapEnd - gapStart),
      9,
    );

    const result = validatePatch(easedRamped(), {
      operations: [{ type: 'delete_range', trackId: 'v1', start: gapStart, end: gapEnd }],
    });
    expect(result.issues.map((i) => i.code)).not.toContain('speed_duration_mismatch');
    expect(result.valid).toBe(true);
  });

  it('L5 review finding: trim_clip cutting BOTH edges inside the SAME eased segment still conserves area', () => {
    // A two-sided `trim_clip` moves the head AND the tail in one call, which is the
    // most direct way to reach this: any interior two-sided trim of a clip whose
    // ramp is ONE eased segment spanning its whole footage cuts both edges inside
    // that one segment. When that happens neither original control point survives
    // the rebase, which is why `rebaseSpeedRamp` now solves the pair JOINTLY
    // (`jointSyntheticPoints`) instead of independently — see the next test for the
    // narrower way `split_clip`/`delete_range` can also land here.
    //
    // Built through `set_clip_speed_ramp` so `end` is DERIVED from the curve — a
    // clip's stored duration must match its own curve's integral, or the fixture
    // asserts against a state the product can never actually reach.
    const wholeClipIsOneSegment = applyOperation(
      {
        tracks: [
          {
            id: 'v1',
            type: 'video',
            clips: [
              clip({ id: 'a', trackId: 'v1', start: 0, end: 10, sourceStart: 0, sourceEnd: 10 }),
            ],
          },
        ],
      },
      {
        type: 'set_clip_speed_ramp',
        clipId: 'a',
        ramp: [
          { id: 'p1', sourceTime: 0, rate: 0.5, easing: 'ease-in-out' },
          { id: 'p2', sourceTime: 10, rate: 4, easing: 'ease-in-out' },
        ],
      },
    );
    const before = findClipById(wholeClipIsOneSegment, 'a')!;
    const after = applyOperation(wholeClipIsOneSegment, {
      type: 'trim_clip',
      clipId: 'a',
      start: before.start + 1,
      end: before.end - 1,
    });
    const a = findClipById(after, 'a')!;

    // Proves the scenario was actually EXERCISED, not vacuously skipped: neither
    // original control point (`p1`/`p2`) survives — the rebased curve is exactly
    // the synthetic head/tail pair `jointSyntheticPoints` produces.
    expect(a.speedRamp?.map((p) => p.id)).toEqual(['a__ramp_head', 'a__ramp_tail']);

    expect(clipTimelineDuration(a)).toBeCloseTo(a.end - a.start, 6);

    const result = validatePatch(wholeClipIsOneSegment, {
      operations: [
        { type: 'trim_clip', clipId: 'a', start: before.start + 1, end: before.end - 1 },
      ],
    });
    expect(result.issues.map((i) => i.code)).not.toContain('speed_duration_mismatch');
    expect(result.valid).toBe(true);
    // The joint solve and the bisection that inverts the eased curve are the most arithmetic in
    // this file: ~0.6 s uninstrumented, but ~5.2 s under coverage on CI's 2-vCPU runner, which
    // straddles vitest's 5 s default and made this the branch's flakiest red. The generous ceiling
    // is about the instrumented runner, not about what the product is allowed to cost.
  }, 30_000);

  it('L5 review finding: split_clip/delete_range can ALSO reach a same-segment double cut, via a boundary artifact — and still conserve area', () => {
    // `jointSyntheticPoints` exists for `trim_clip` (previous test). `split_clip`
    // and `delete_range` each cut a piece on exactly ONE edge SEMANTICALLY — the
    // other edge stays pinned to the original clip's own start or end — but this
    // scenario turns out to be reachable there too, in a narrower way: `truncateClip`
    // computes the untouched edge's source position by INVERTING the curve
    // (`sourceOffsetForTimeline` / bisection), which can land a hair short of the
    // exact original control point in floating point even when nothing was
    // conceptually cut there. `rebaseSpeedRamp` then sees a "real" point just past
    // that computed boundary and adds a synthetic point for it too — so a piece
    // CAN carry both a head-cut and a tail-cut synthetic point despite only one
    // edge actually moving. This asserts the invariant that matters (each piece's
    // own curve still integrates to its own timeline slot) rather than the
    // narrower, false claim that both-cuts-in-one-segment cannot happen here.
    const wholeClipIsOneSegment = applyOperation(
      {
        tracks: [
          {
            id: 'v1',
            type: 'video',
            clips: [
              clip({ id: 'a', trackId: 'v1', start: 0, end: 10, sourceStart: 0, sourceEnd: 10 }),
            ],
          },
        ],
      },
      {
        type: 'set_clip_speed_ramp',
        clipId: 'a',
        ramp: [
          { id: 'p1', sourceTime: 0, rate: 0.5, easing: 'ease-in-out' },
          { id: 'p2', sourceTime: 10, rate: 4, easing: 'ease-in-out' },
        ],
      },
    );
    const before = findClipById(wholeClipIsOneSegment, 'a')!;
    const cutAt = before.start + (before.end - before.start) / 2;

    const split = applyOperation(wholeClipIsOneSegment, {
      type: 'split_clip',
      clipId: 'a',
      at: cutAt,
    });
    expect(split.tracks[0]!.clips).toHaveLength(2);
    for (const piece of split.tracks[0]!.clips) {
      expect(clipTimelineDuration(piece)).toBeCloseTo(piece.end - piece.start, 6);
    }
    const splitResult = validatePatch(wholeClipIsOneSegment, {
      operations: [{ type: 'split_clip', clipId: 'a', at: cutAt }],
    });
    expect(splitResult.issues.map((i) => i.code)).not.toContain('speed_duration_mismatch');

    const gapStart = before.start + (before.end - before.start) * 0.4;
    const gapEnd = before.start + (before.end - before.start) * 0.6;
    const deleted = applyOperation(wholeClipIsOneSegment, {
      type: 'delete_range',
      trackId: 'v1',
      start: gapStart,
      end: gapEnd,
    });
    expect(deleted.tracks[0]!.clips).toHaveLength(2);
    for (const piece of deleted.tracks[0]!.clips) {
      expect(clipTimelineDuration(piece)).toBeCloseTo(piece.end - piece.start, 6);
    }
    const deleteResult = validatePatch(wholeClipIsOneSegment, {
      operations: [{ type: 'delete_range', trackId: 'v1', start: gapStart, end: gapEnd }],
    });
    expect(deleteResult.issues.map((i) => i.code)).not.toContain('speed_duration_mismatch');
  });

  it('round-trips clearing a ramp back to constant speed', () => {
    const ramped = applyOperation(rampTimeline(), {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: ramp(2),
    });
    const cleared = expectRoundTrip(ramped, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: null,
    });
    expect(findClipById(cleared, 'a')?.speedRamp).toBeUndefined();
  });
});

describe('edge ops are speed-aware (ADR 0046 known limitation, fixed in v15)', () => {
  /** A 2x clip: 10s of source in 5s of timeline. */
  const spedTimeline = (): Timeline => ({
    tracks: [
      {
        id: 'video_1',
        type: 'video',
        clips: [
          clip({
            id: 'a',
            trackId: 'video_1',
            start: 0,
            end: 5,
            sourceStart: 0,
            sourceEnd: 10,
            speed: 2,
          }),
        ],
      },
    ],
  });

  it('trim_clip rescales the source delta by the speed', () => {
    // Before this, trimming a 2x clip moved source 1:1 and the resulting clip was
    // rejected by `speed_duration_mismatch` — an ordinary trim you could not do.
    const after = applyOperation(spedTimeline(), {
      type: 'trim_clip',
      clipId: 'a',
      start: 1,
      end: 4,
    });
    const a = findClipById(after, 'a')!;
    expect([a.start, a.end]).toEqual([1, 4]);
    // 1s of timeline at 2x consumes 2s of source, from both ends.
    expect([a.sourceStart, a.sourceEnd]).toEqual([2, 8]);
    expect(a.sourceEnd - a.sourceStart).toBeCloseTo((a.end - a.start) * 2, 9);
  });

  it('trim_clip still handles an EXTENSION, where the delta is negative', () => {
    const shifted: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({
              id: 'a',
              trackId: 'video_1',
              start: 5,
              end: 10,
              sourceStart: 4,
              sourceEnd: 14,
              speed: 2,
            }),
          ],
        },
      ],
    };
    const after = applyOperation(shifted, { type: 'trim_clip', clipId: 'a', start: 4, end: 10 });
    const a = findClipById(after, 'a')!;
    expect(a.sourceStart).toBeCloseTo(2, 9); // extended 1s at 2x → 2s more source
    expect(a.sourceEnd - a.sourceStart).toBeCloseTo((a.end - a.start) * 2, 9);
  });

  it('split_clip splits the source range through the speed, not linearly', () => {
    const after = applyOperation(spedTimeline(), { type: 'split_clip', clipId: 'a', at: 2 });
    const [left, right] = after.tracks[0]!.clips;
    expect(left!.sourceEnd).toBeCloseTo(4, 9); // 2s of timeline at 2x = 4s of source
    expect(right!.sourceStart).toBeCloseTo(4, 9);
    // Both halves stay internally consistent, which is what the validator checks.
    for (const half of [left!, right!]) {
      expect(half.sourceEnd - half.sourceStart).toBeCloseTo((half.end - half.start) * 2, 6);
    }
  });

  it('splits a RAMPED clip at the right frame, not at the linear midpoint', () => {
    // On a clip that starts slow and ends fast, halfway in TIME is nowhere near
    // halfway in FOOTAGE — a split placed on a gesture would otherwise cut
    // somewhere else entirely.
    // Built through the op so the clip's `end` is DERIVED from the curve. Writing
    // the ramp straight into the fixture would leave a clip whose stored duration
    // contradicts its own curve — which the validator rejects, and which would make
    // this test assert against a state the product can never reach.
    const ramped = applyOperation(
      {
        tracks: [
          {
            id: 'video_1',
            type: 'video',
            clips: [
              clip({
                id: 'a',
                trackId: 'video_1',
                start: 0,
                end: 10,
                sourceStart: 0,
                sourceEnd: 10,
              }),
            ],
          },
        ],
      },
      {
        type: 'set_clip_speed_ramp',
        clipId: 'a',
        ramp: [
          { id: 'p1', sourceTime: 0, rate: 0.5, easing: 'linear' },
          { id: 'p2', sourceTime: 10, rate: 4, easing: 'linear' },
        ],
      },
    );
    const total = findClipById(ramped, 'a')!;
    const after = applyOperation(ramped, {
      type: 'split_clip',
      clipId: 'a',
      at: (total.end - total.start) / 2,
    });
    const [left, right] = after.tracks[0]!.clips;
    // The slow half consumes far LESS than half the footage.
    expect(left!.sourceEnd - left!.sourceStart).toBeLessThan(5);
    // The two halves still account for exactly the whole source range.
    expect(left!.sourceStart).toBe(0);
    expect(right!.sourceEnd).toBeCloseTo(10, 6);
    expect(right!.sourceStart).toBeCloseTo(left!.sourceEnd, 9);
    // And the right half's ramp is RE-BASED — without which both halves would
    // carry the whole original curve and each render the wrong speeds.
    expect(right!.speedRamp?.[0]?.sourceTime).toBe(0);
    expect(right!.speedRamp?.[0]?.rate).toBeGreaterThan(0.5);
  });

  it('trims a RAMPED clip to a duration its own REBASED curve actually yields', () => {
    // Run `3ed87ff0` could not trim this clip at all. The trim solved the new source
    // window against the clip's CURRENT curve, then `rebaseSpeedRamp` replaced that
    // curve — it must drop control points outside the new source range and close with a
    // synthetic endpoint — and an `ease-in-out` segment restricted to part of its span
    // is not another `ease-in-out` between the endpoint values, so the area changes.
    // The clip came back meaning 1.663s while claiming 1.733s: 70ms, ~2 frames, and
    // `speed_duration_mismatch` refused the whole patch.
    const ramped: Timeline = {
      revision: 1,
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: [
            clip({
              id: 'a',
              trackId: 'v1',
              start: 55.233333333333334,
              end: 58.266666666666666,
              sourceStart: 462,
              sourceEnd: 465.31668157155883,
              speedRamp: [
                { id: 'r0', sourceTime: 0, rate: 1.8, easing: 'ease-in-out' },
                { id: 'r1', sourceTime: 0.9, rate: 0.35, easing: 'ease-in-out' },
                { id: 'r2', sourceTime: 1.4, rate: 1.6, easing: 'ease-in-out' },
              ],
            }),
          ],
        },
      ],
    };
    // Tail trim (cut lands past a control point) and head trim (pinned tail) both used
    // to drift; the middle case never did and must stay exact.
    for (const [start, end] of [
      [55.233333333333334, 56.96666666666667],
      [55.233333333333334, 57.5],
      [56, 58.266666666666666],
    ]) {
      const after = applyOperation(ramped, { type: 'trim_clip', clipId: 'a', start, end });
      const a = findClipById(after, 'a')!;
      // 6 places, matching the validator's own `SPEED_EPSILON` (1e-6): `rebaseSpeedRamp`
      // now solves an area-conserving synthetic point (L5) INSIDE `solveEndSource`'s own
      // bisection, so the two nested searches compound to ~1e-8 here — negligible next to
      // a frame (~0.03s) and well inside what the validator actually enforces, but no
      // longer near machine epsilon the way a single un-nested bisection was.
      expect(clipTimelineDuration(a)).toBeCloseTo(a.end - a.start, 6);
      expect(a.end - a.start).toBeCloseTo(end - start, 9);
    }
  });

  it('extends a RAMPED clip past its own footage span at the held end rate', () => {
    // Trimming isn't only shrinking — an edge can also stretch OUTWARD past where
    // the clip currently ends. Past the ramp's own source span there is no curve
    // left to consult, so the extension is priced at the rate held at that edge
    // (matching `rateAt`'s extrapolation rule), not by re-entering the integral.
    const tenSecondSource: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({ id: 'a', trackId: 'video_1', start: 0, end: 10, sourceStart: 0, sourceEnd: 10 }),
          ],
        },
      ],
    };
    const ramped = applyOperation(tenSecondSource, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: [
        { id: 'p1', sourceTime: 0, rate: 2, easing: 'linear' },
        { id: 'p2', sourceTime: 10, rate: 2, easing: 'linear' },
      ],
    });
    const before = findClipById(ramped, 'a')!;
    expect(before.end - before.start).toBeCloseTo(5, 6); // 10s source / 2x
    const after = applyOperation(ramped, {
      type: 'trim_clip',
      clipId: 'a',
      start: before.start,
      end: before.end + 1, // 1s further than the ramp's own footage covers
    });
    const a = findClipById(after, 'a')!;
    // The whole 10s of source is already spent by `before.end`; the extra 1s of
    // timeline is priced at the rate held at the end of the curve (2x) — not
    // re-derived from the integral, which has nothing left to give.
    expect(a.sourceEnd).toBeCloseTo(10 + 1 * 2, 9);
  });

  it('extends a RAMPED clip backward past its own start, priced at the held start rate', () => {
    // The mirror of the tail extension above: pulling the HEAD earlier than the
    // clip's own start is a negative timeline delta, priced at the rate held at
    // source time 0 rather than through the (source-only, non-negative) integral.
    const tenSecondSource: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({ id: 'a', trackId: 'video_1', start: 5, end: 15, sourceStart: 4, sourceEnd: 14 }),
          ],
        },
      ],
    };
    const ramped = applyOperation(tenSecondSource, {
      type: 'set_clip_speed_ramp',
      clipId: 'a',
      ramp: [
        { id: 'p1', sourceTime: 0, rate: 2, easing: 'linear' },
        { id: 'p2', sourceTime: 10, rate: 2, easing: 'linear' },
      ],
    });
    const before = findClipById(ramped, 'a')!;
    const after = applyOperation(ramped, {
      type: 'trim_clip',
      clipId: 'a',
      start: before.start - 1, // pull the head 1s earlier than the clip's own start
      end: before.end,
    });
    const a = findClipById(after, 'a')!;
    // 1s earlier at the held start rate (2x) reaches 2s before the clip's own source start.
    expect(a.sourceStart).toBeCloseTo(4 - 1 * 2, 9);
  });

  it("leaves a FREEZE frame's source range alone when trimmed", () => {
    // A held frame consumes no footage however long it is held; consuming source
    // proportionally would shrink the range to nothing and make a freeze
    // impossible to trim.
    const frozen: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({
              id: 'a',
              trackId: 'video_1',
              start: 0,
              end: 6,
              sourceStart: 3,
              sourceEnd: 3.04,
              speed: 0,
            }),
          ],
        },
      ],
    };
    const after = applyOperation(frozen, { type: 'trim_clip', clipId: 'a', start: 1, end: 4 });
    const a = findClipById(after, 'a')!;
    expect([a.start, a.end]).toEqual([1, 4]);
    expect([a.sourceStart, a.sourceEnd]).toEqual([3, 3.04]);
  });

  it("consumes a REVERSED clip's footage from the correct end", () => {
    // Trimming the timeline HEAD of a reversed clip consumes source from the
    // source END. Getting this backwards is invisible in the duration check and
    // obvious in the picture.
    const reversed: Timeline = {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            clip({
              id: 'a',
              trackId: 'video_1',
              start: 0,
              end: 10,
              sourceStart: 0,
              sourceEnd: 10,
              speed: -1,
            }),
          ],
        },
      ],
    };
    const after = applyOperation(reversed, { type: 'trim_clip', clipId: 'a', start: 2, end: 10 });
    const a = findClipById(after, 'a')!;
    expect(a.sourceStart).toBe(0);
    expect(a.sourceEnd).toBe(8);
  });
});

describe('a text overlay with a typewriter reveal under edits (#152)', () => {
  const reveal = { kind: 'typewriter', durationSeconds: 2 };
  const typed = (): Timeline => ({
    tracks: [
      {
        id: 'overlay_1',
        type: 'overlay',
        clips: [
          clip({
            id: 'tx',
            trackId: 'overlay_1',
            assetId: TEXT_OVERLAY_ASSET_ID,
            effects: [
              { id: 'tx__text', type: 'text', params: { text: 'Hello', reveal }, keyframes: [] },
            ],
          }),
        ],
      },
    ],
  });
  const reveals = (tl: Timeline): unknown[] =>
    tl.tracks[0]!.clips.map((c) => c.effects[0]!.params.reveal ?? null);
  const reversible = (op: Operation): Timeline => {
    const before = typed();
    const after = applyOperation(before, op);
    const undone = invertOperation(before, op).reduce(
      (current, inverse) => applyOperation(current, inverse),
      after,
    );
    expect(undone.tracks).toEqual(before.tracks);
    return after;
  };

  it('a split types on the left half only: the right half continues the finished text', () => {
    const after = reversible({ type: 'split_clip', clipId: 'tx', at: 1 });
    expect(reveals(after)).toEqual([reveal, null]);
    expect(after.tracks[0]!.clips[1]!.effects[0]!.params).toEqual({ text: 'Hello' });
  });

  it('a hole cut out of the middle does not make the rest type again', () => {
    const after = reversible({ type: 'delete_range', trackId: 'overlay_1', start: 4, end: 6 });
    expect(reveals(after)).toEqual([reveal, null]);
  });

  it('a trimmed start still types in, from where the text now starts', () => {
    const after = reversible({ type: 'trim_clip', clipId: 'tx', start: 1, end: 10 });
    expect(reveals(after)).toEqual([reveal]);
  });

  it('a clip sped up types for at most half of what is left, and keeps the length asked for', () => {
    const faster = reversible({ type: 'set_clip_speed', clipId: 'tx', speed: 4 });
    const clip4x = faster.tracks[0]!.clips[0]!;
    // 10 s of clip at 4x lasts 2.5 s, so the 2 s reveal is held to 1.25 s of it.
    expect([clip4x.start, clip4x.end]).toEqual([0, 2.5]);
    expect(clipAnimation(clip4x).in).toEqual({ kind: 'typewriter', seconds: 1.25 });
    const slower = applyOperation(faster, { type: 'set_clip_speed', clipId: 'tx', speed: null });
    expect(clipAnimation(slower.tracks[0]!.clips[0]!).in).toEqual({
      kind: 'typewriter',
      seconds: 2,
    });
  });
});
