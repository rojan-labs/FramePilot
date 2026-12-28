/**
 * Which source frames a background removal and a mask track are made for (#161): the clip's own,
 * and a handle each side that a transition can play into. The expected numbers are worked out by
 * hand from the clip's speed; the last block holds the range against the frames the ENGINE planned
 * for the shared vectors, so a handle that is too short for what the export reads fails here.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MaskLayerSchema,
  ProjectSchema,
  masksOf,
  type Clip,
  type Project,
} from '@framepilot/timeline-schema';
import {
  cutoutHeldUnderTransition,
  matteSourceRange,
  sourceRangeWithHandles,
} from './matte-range.js';

interface Shot {
  readonly source: readonly [number, number];
  readonly speed?: number;
  readonly speedRamp?: readonly { sourceTime: number; rate: number }[];
  /** Timeline seconds the shot lasts. */
  readonly lasts: number;
  /** The source seconds the cut-out was made for; absent when it has none. */
  readonly covers?: readonly [number, number];
  readonly enabled?: boolean;
}

interface Cut {
  /** Seconds of transition on the clip after the shot, over the shot's tail. */
  readonly after?: number;
  /** Seconds of transition on the clip before the shot, over the shot's head. */
  readonly before?: number;
  readonly assetSeconds?: number;
  readonly kind?: 'video' | 'image';
}

const PIN = { key: 'a'.repeat(64), sha: 'b'.repeat(64) };

const matte = (covers: readonly [number, number], enabled = true): unknown =>
  MaskLayerSchema.parse({
    id: 'cut',
    kind: 'matte',
    enabled,
    artifact: {
      key: PIN.key,
      files: [{ name: 'matte.mkv', sha256: PIN.sha }],
      width: 1920,
      height: 1080,
      coverage: { sourceStart: covers[0], sourceEnd: covers[1] },
      packId: 'framepilot.smart-mask',
      packVersion: '1.1.0',
      modelDigests: [],
    },
  });

/** `prev` (4 s), the shot, then `next` (4 s), butt-joined. */
function project(shot: Shot, cut: Cut = {}): { project: Project; clip: Clip } {
  const at = 4;
  const end = at + shot.lasts;
  const plain = { assetId: 'other', trackId: 'v', keyframes: [], sourceStart: 0, sourceEnd: 4 };
  const parsed = ProjectSchema.parse({
    id: 'p',
    name: 'p',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [
      {
        id: 'src',
        path: 'src.mp4',
        kind: cut.kind ?? 'video',
        durationSeconds: cut.assetSeconds ?? 60,
      },
      { id: 'other', path: 'other.mp4', kind: 'video', durationSeconds: 60 },
    ],
    timeline: {
      tracks: [
        {
          id: 'v',
          type: 'video',
          clips: [
            {
              ...plain,
              id: 'prev',
              start: 0,
              end: at,
              effects:
                cut.before === undefined
                  ? []
                  : [
                      {
                        id: 'prev__out',
                        type: 'transition_out',
                        params: {
                          kind: 'wipe-left',
                          durationSeconds: cut.before,
                          toClipId: 'shot',
                          alignment: 'end',
                        },
                        keyframes: [],
                      },
                    ],
            },
            {
              id: 'shot',
              assetId: 'src',
              trackId: 'v',
              start: at,
              end,
              sourceStart: shot.source[0],
              sourceEnd: shot.source[1],
              effects: [],
              keyframes: [],
              ...(shot.speed === undefined ? {} : { speed: shot.speed }),
              ...(shot.speedRamp === undefined
                ? {}
                : {
                    speedRamp: shot.speedRamp.map((point, index) => ({
                      id: `r${String(index)}`,
                      easing: 'linear',
                      ...point,
                    })),
                  }),
              ...(shot.covers === undefined ? {} : { masks: [matte(shot.covers, shot.enabled)] }),
            },
            {
              ...plain,
              id: 'next',
              start: end,
              end: end + 4,
              effects:
                cut.after === undefined
                  ? []
                  : [
                      {
                        id: 'next__in',
                        type: 'transition',
                        params: {
                          kind: 'cross-dissolve',
                          durationSeconds: cut.after,
                          fromClipId: 'shot',
                        },
                        keyframes: [],
                      },
                    ],
            },
          ],
        },
      ],
    },
  });
  return { project: parsed, clip: parsed.timeline.tracks[0]!.clips[1]! };
}

function range(shot: Shot, cut?: Cut): readonly [number, number] {
  const built = project(shot, cut);
  const found = matteSourceRange(built.project, built.clip);
  return [found.sourceStart, found.sourceEnd];
}

describe('the source a cut-out is made for', () => {
  it('is the clip and the longest transition offered each side at normal speed', () => {
    const [start, end] = range({ source: [10, 14], lasts: 4 });
    // 1.2 s of transition, 5% spare.
    expect(start).toBeCloseTo(8.74, 6);
    expect(end).toBeCloseTo(15.26, 6);
  });

  it('keeps half a second for a trim where a transition needs less', () => {
    // 0.25x plays 0.315 s of source under a whole transition.
    expect(range({ source: [10, 12], speed: 0.25, lasts: 8 })).toEqual([9.5, 12.5]);
    // A third of a second on the timeline: no transition on it is longer than that.
    expect(range({ source: [10, 10.3], lasts: 0.3 })).toEqual([9.5, 10.8]);
  });

  it('is only the frame a freeze holds, and half a second each side', () => {
    expect(range({ source: [10, 14], speed: 0, lasts: 4 }, { after: 3 })).toEqual([9.5, 10.5]);
    expect(range({ source: [0.2, 4.2], speed: 0, lasts: 4 })).toEqual([0, 0.7]);
    expect(range({ source: [59.8, 60], speed: 0, lasts: 4 })).toEqual([59.3, 60]);
    // A speed curve overrides the constant speed: this shot moves.
    const speedRamp = [{ sourceTime: 0, rate: 1 }];
    expect(range({ source: [10, 14], speed: 0, speedRamp, lasts: 4 })[1]).toBeCloseTo(15.26, 6);
  });

  it('stops at the ends of the source', () => {
    expect(range({ source: [0.5, 9.5], lasts: 9 }, { assetSeconds: 10 })).toEqual([0, 10]);
    // A clip that runs a hair past what the container reports is never cut short of itself.
    expect(range({ source: [0, 10.01], lasts: 10.01 }, { assetSeconds: 10 })[1]).toBe(10.01);
  });

  it('grows with the speed the shot leaves the cut at: 1.2 s of transition, 5% spare', () => {
    // 4x: 1.2 x 1.05 x 4 = 5.04 source seconds each side.
    const [start, end] = range({ source: [20, 28], speed: 4, lasts: 2 });
    expect(start).toBeCloseTo(14.96, 6);
    expect(end).toBeCloseTo(33.04, 6);
    const reversed = range({ source: [20, 28], speed: -4, lasts: 2 });
    expect(reversed[0]).toBeCloseTo(14.96, 6);
    expect(reversed[1]).toBeCloseTo(33.04, 6);
  });

  it('never plans for a transition longer than the shot, which none can be', () => {
    // 4x for half a second: 0.5 x 1.05 x 4 = 2.1.
    const [start, end] = range({ source: [20, 22], speed: 4, lasts: 0.5 });
    expect(start).toBeCloseTo(17.9, 6);
    expect(end).toBeCloseTo(24.1, 6);
  });

  it('reads a ramped shot at each cut: slow in, fast out', () => {
    const speedRamp = [
      { sourceTime: 0, rate: 1 },
      { sourceTime: 6, rate: 3 },
    ];
    const [start, end] = range({ source: [20, 26], speedRamp, lasts: 3 });
    expect(start).toBeCloseTo(18.74, 6);
    // 1.2 x 1.05 x 3 = 3.78.
    expect(end).toBeCloseTo(29.78, 6);
  });

  it('covers a longer transition the shot is already under, on its own side only', () => {
    // 3 s after the shot at normal speed: 3.15.
    expect(range({ source: [10, 14], lasts: 4 }, { after: 3 })[0]).toBeCloseTo(8.74, 6);
    expect(range({ source: [10, 14], lasts: 4 }, { after: 3 })[1]).toBeCloseTo(17.15, 6);
    expect(range({ source: [10, 14], lasts: 4 }, { before: 3 })[0]).toBeCloseTo(6.85, 6);
    expect(range({ source: [10, 14], lasts: 4 }, { before: 3 })[1]).toBeCloseTo(15.26, 6);
    // Played backwards, what comes after the shot on the timeline is before it in the source.
    const reversed = range({ source: [10, 14], speed: -1, lasts: 4 }, { after: 3 });
    expect(reversed[0]).toBeCloseTo(6.85, 6);
    expect(reversed[1]).toBeCloseTo(15.26, 6);
  });

  it('is a photo’s own range, held or not', () => {
    expect(range({ source: [10, 14], lasts: 4 }, { kind: 'image' })).toEqual([10, 14]);
    expect(range({ source: [10, 14], speed: 0, lasts: 4 }, { kind: 'image' })).toEqual([10, 14]);
  });

  it('leaves a mask track its two seconds each side', () => {
    const built = project({ source: [10, 14], lasts: 4 });
    expect(sourceRangeWithHandles(built.project, built.clip)).toEqual({
      sourceStart: 8,
      sourceEnd: 16,
    });
  });
});

describe('a cut-out that runs out under a transition', () => {
  const held = (shot: Shot, cut: Cut): boolean => {
    const built = project(shot, cut);
    return cutoutHeldUnderTransition(built.project, built.clip);
  };

  it('is held when the transition plays past the frames it was made for', () => {
    expect(held({ source: [10, 14], lasts: 4, covers: [10, 14] }, { after: 0.5 })).toBe(true);
    expect(held({ source: [10, 14], lasts: 4, covers: [10, 14] }, { before: 0.5 })).toBe(true);
    // Sped up after it was made: the two seconds it has are half a second of a 4x shot.
    expect(held({ source: [10, 18], speed: 4, lasts: 2, covers: [8, 20] }, { after: 1 })).toBe(
      true,
    );
  });

  it('is not held while its frames last, or with nothing over it', () => {
    expect(held({ source: [10, 14], lasts: 4, covers: [8, 16] }, { after: 1, before: 1 })).toBe(
      false,
    );
    expect(held({ source: [10, 14], lasts: 4, covers: [10, 14] }, {})).toBe(false);
    // Trimmed inside its handle: 13 to 15 of [8, 16] leaves one second past the cut.
    expect(held({ source: [13, 15], lasts: 2, covers: [8, 16] }, { after: 0.5 })).toBe(false);
  });

  it('is not held when the picture itself has stopped', () => {
    // Out of footage at the cut, so the export holds the picture and the cut-out together.
    expect(
      held({ source: [10, 14], lasts: 4, covers: [8, 14] }, { after: 0.5, assetSeconds: 14 }),
    ).toBe(false);
    expect(held({ source: [10, 14], speed: 0, lasts: 4, covers: [10, 14] }, { after: 1 })).toBe(
      false,
    );
  });

  it('says nothing about a shot with no cut-out, one switched off, or a photo', () => {
    expect(held({ source: [10, 14], lasts: 4 }, { after: 1 })).toBe(false);
    expect(
      held({ source: [10, 14], lasts: 4, covers: [10, 14], enabled: false }, { after: 1 }),
    ).toBe(false);
    expect(
      held({ source: [10, 14], lasts: 4, covers: [10, 14] }, { after: 1, kind: 'image' }),
    ).toBe(false);
  });

  it('is never held once made for the range this module asks for', () => {
    for (const speed of [0.5, 1, 4, -1, -3]) {
      for (const seconds of [0.15, 0.5, 1, 1.9]) {
        const shot = { source: [20, 20 + 2 * Math.abs(speed)] as const, speed, lasts: 2 };
        const cut = { after: seconds, before: seconds };
        const covers = range(shot, cut);
        expect(held({ ...shot, covers }, cut), `${String(speed)}x ${String(seconds)}s`).toBe(false);
      }
    }
  });
});

describe('the frames the export plans under a transition', () => {
  interface VectorCase {
    readonly id: string;
    readonly probe: { readonly fps: Readonly<Record<string, number>> };
    readonly project: unknown;
    readonly expected: readonly {
      readonly layers: readonly {
        readonly role: string;
        readonly clipId: string | null;
        readonly source: { readonly assetId: string; readonly frame: number | null } | null;
      }[];
    }[];
  }
  const { cases } = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../../tests/fixtures/frame-plan/transitions.json', import.meta.url),
      ),
      'utf8',
    ),
  ) as { cases: readonly VectorCase[] };

  it('are all inside the range a cut-out would be made for', () => {
    let checked = 0;
    for (const vector of cases) {
      const parsed = ProjectSchema.parse(vector.project);
      const clips = new Map(
        parsed.timeline.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip])),
      );
      for (const layer of vector.expected.flatMap((plan) => plan.layers)) {
        if (layer.role !== 'underlay' || layer.source?.frame == null) continue;
        const clip = clips.get(layer.clipId ?? '');
        if (clip === undefined)
          throw new Error(`${vector.id}: no clip for ${String(layer.clipId)}`);
        const made = matteSourceRange(parsed, clip);
        const fps = vector.probe.fps[layer.source.assetId]!;
        const where = `${vector.id} ${clip.id} frame ${String(layer.source.frame)}`;
        expect(layer.source.frame, where).toBeGreaterThanOrEqual(
          Math.floor(made.sourceStart * fps),
        );
        expect(layer.source.frame, where).toBeLessThanOrEqual(Math.ceil(made.sourceEnd * fps));
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('are the frames the handle vector pins its cut-out over', () => {
    const vector = cases.find(({ id }) => id === 'transitions-underlay-matte-handle')!;
    const parsed = ProjectSchema.parse(vector.project);
    const clip = parsed.timeline.tracks[0]!.clips[0]!;
    const [mask] = masksOf(clip);
    if (mask?.kind !== 'matte') throw new Error('the vector lost its cut-out');
    const made = sourceRangeWithHandles(parsed, clip);
    expect(made.sourceStart).toBe(mask.artifact.coverage.sourceStart);
    expect(made.sourceEnd).toBeCloseTo(mask.artifact.coverage.sourceEnd, 9);
    expect(cutoutHeldUnderTransition(parsed, clip)).toBe(false);
  });
});
