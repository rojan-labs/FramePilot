/**
 * Where the subject is, through the surfaces that use it: the crop a placement gets, what the
 * result says about it, the words the model reads, and the check on the finished framing.
 *
 * The boxes are the ones the engine measured on the travel clips these tests are named after
 * (`tests/test_subject_track.py` holds the measurement itself). A 9:16 crop of a 1920x1080 source
 * is 0.316406 of its width.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, CropRect, Project, Track } from '@framepilot/timeline-schema';
import { applyProjectPatch, type AnyOperation } from '@framepilot/editor-core';
import { makeProject } from './__fixtures__/project.js';
import { buildContext, summarizeSourceMedia } from './context-builder.js';
import { critique, standingFindings, type CriticCheck } from './critic.js';
import type { AssetDigest, LedgerSnapshot, PictureArea, ShotRecord } from './ledger.js';
import { Orchestrator, summarizeReadResult } from './orchestrator.js';
import type { AIProvider, AiRequest, AiResponse } from './providers/types.js';
import { aimedCrop, autoCropNote } from './subject-framing.js';
import { subjectIn, subjectSourceWords, subjectTracks } from './subject-position.js';
import { getTool } from './tool-registry.js';

const NINE_SIXTEEN = 0.316406;
const CENTRED: CropRect = { x: 0.341797, y: 0, width: NINE_SIXTEEN, height: 1 };

type Box = readonly [left: number, right: number, area?: number];
/** One look: a moment and the subjects seen, largest first. */
type Look = readonly [t: number, ...boxes: Box[]];

const RIDER: Look[] = [
  [1, [0.54, 0.69]],
  [3, [0.55, 0.7]],
  [5, [0.55, 0.7]],
  [7, [0.54, 0.69]],
];
/** The wing enters from the right edge of the picture; its tip is at 0.56. */
const WING: Look[] = [
  [1, [0.56, 1]],
  [3, [0.56, 1]],
  [5, [0.56, 1]],
];
const LAKE: Look[] = [[1], [3], [5], [7]];

const track = (looks: readonly Look[]) => ({
  available: true,
  looks: looks.map(([t, ...boxes]) => ({
    t,
    subjects: boxes.map(([left, right, area = 0.05]) => ({
      x: left,
      y: 0.3,
      width: right - left,
      height: 0.5,
      area,
    })),
  })),
});

const digest = (
  assetId: string,
  looks: readonly Look[] | null | 'unavailable',
  pictureArea?: PictureArea,
): AssetDigest => ({
  assetId,
  contentHash: 'h1',
  durationS: 30,
  shotCount: 1,
  medianShotS: 30,
  shotSizeMix: {},
  settingMix: {},
  motionMix: {},
  people: [],
  hasSpeech: false,
  lowQualityShots: [],
  coverage: { measured: 1, labelled: 0, described: 0, total: 1 },
  subjectTrack:
    looks === 'unavailable'
      ? { available: false, looks: [] }
      : looks === null
        ? null
        : track(looks),
  ...(pictureArea === undefined ? {} : { pictureArea }),
});

const shot = (assetId: string, shotIndex: number, t0: number, t1: number, splitOf = false) =>
  ({
    assetId,
    contentHash: 'h1',
    shotIndex,
    t0,
    t1,
    keyframeT: (t0 + t1) / 2,
    splitOf,
  }) as ShotRecord;

const ledger = (
  digests: readonly AssetDigest[],
  shots: readonly ShotRecord[] = [],
): LedgerSnapshot => ({
  shots: [...shots],
  digests: [...digests],
  coverage: { measured: 1, labelled: 0, described: 0, total: 1 },
});

const positionOf = (looks: readonly Look[], start: number, end: number, shots?: ShotRecord[]) =>
  subjectIn(subjectTracks(ledger([digest('a', looks)], shots)), 'a', start, end);

const asset = (id: string) => ({
  id,
  path: `media/${id}.mp4`,
  kind: 'video',
  durationSeconds: 30,
  media: { width: 1920, height: 1080 },
});

const reel = (assetIds: readonly string[], clips: Clip[] = [], above: Track[] = []): Project =>
  makeProject({
    assets: assetIds.map(asset) as Project['assets'],
    resolution: { width: 1080, height: 1920 },
    timeline: { tracks: [...above, { id: 'v', type: 'video', clips }] as Track[] },
    transcript: [],
  });

const clip = (over: Partial<Clip>): Clip => ({
  id: 'c1',
  assetId: 'rider',
  trackId: 'v',
  start: 0,
  end: 4,
  sourceStart: 0,
  sourceEnd: 4,
  effects: [],
  keyframes: [],
  ...over,
});

const place = (project: Project, snapshot: LedgerSnapshot | undefined, args: unknown) =>
  getTool('add_clips')!.buildOps!(args, {
    project,
    ...(snapshot === undefined ? {} : { ledger: snapshot }),
  }) as AnyOperation[];

const cropOf = (ops: readonly AnyOperation[], nth = 0): CropRect | null | undefined =>
  (ops.filter((op) => op.type === 'set_clip_crop')[nth] as { crop?: CropRect | null } | undefined)
    ?.crop;

const right = (crop: CropRect): number => crop.x + crop.width;

describe('which subject a stretch of a source shows', () => {
  it('reads the looks inside the stretch', () => {
    const position = positionOf(RIDER, 2, 6);

    expect(position?.main).toEqual({ left: 0.55, right: 0.7, top: 0.3, bottom: 0.8 });
    expect(position?.moves).toBe(false);
  });

  it('borrows the nearest looks of the same shot when the stretch is shorter than the gaps', () => {
    expect(positionOf(RIDER, 1.5, 2.5)?.main.left).toBe(0.54);
  });

  it('never borrows across a cut in the source', () => {
    const shots = [shot('a', 0, 0, 4), shot('a', 1, 4, 30)];
    const looks: Look[] = [[1, [0.1, 0.2]], [2, [0.1, 0.2]], [3, [0.1, 0.2]], [6], [9], [12]];

    expect(positionOf(looks, 4.2, 5.5, shots)).toBeUndefined();
    expect(positionOf(looks, 3.2, 3.9, shots)?.main.left).toBe(0.1);
  });

  it('reads the 30-second pieces of one long take as one take', () => {
    const shots = [shot('a', 0, 0, 30), shot('a', 1, 30, 60, true), shot('a', 2, 60, 90, true)];
    const looks: Look[] = [
      [15, [0.6, 0.8]],
      [40, [0.6, 0.8]],
      [65, [0.6, 0.8]],
    ];

    expect(positionOf(looks, 42, 45, shots)?.main).toMatchObject({ left: 0.6, right: 0.8 });
  });

  it('claims nothing where nobody is there', () => {
    expect(positionOf(LAKE, 0, 8)).toBeUndefined();
  });

  it('claims nothing from one look in three: a road sign passing the car', () => {
    expect(positionOf([[6.1], [7, [0.36, 0.53]], [7.8]], 6.5, 7.5)).toBeUndefined();
  });

  it('claims nothing about a source nobody measured', () => {
    for (const looks of [null, 'unavailable'] as const) {
      expect(subjectIn(subjectTracks(ledger([digest('a', looks)])), 'a', 0, 4)).toBeUndefined();
    }
    expect(subjectTracks(undefined)).toBeUndefined();
  });

  it('follows one of two people of about the same size instead of hopping between them', () => {
    const looks: Look[] = [
      [1, [0.55, 0.65, 0.04], [0.2, 0.3, 0.035]],
      [3, [0.21, 0.31, 0.04], [0.56, 0.66, 0.035]],
      [5, [0.56, 0.66, 0.04], [0.22, 0.32, 0.035]],
    ];
    const position = positionOf(looks, 0, 6);

    expect(position?.main).toMatchObject({ left: 0.55, right: 0.66 });
    expect(position?.moves).toBe(false);
    expect(position?.everyone).toMatchObject({ left: 0.2, right: 0.66 });
  });
});

describe('the crop aimed at a subject', () => {
  const aim = (looks: readonly Look[], crop = CENTRED, within?: CropRect) =>
    aimedCrop(crop, positionOf(looks, 0, 8)!, within);

  it('centres the window on the subject and keeps its size', () => {
    expect(aim(RIDER)).toEqual({ x: 0.461797, y: 0, width: NINE_SIXTEEN, height: 1 });
  });

  it('stops at the edge of the source', () => {
    const crop = aim([
      [1, [0.88, 0.96]],
      [3, [0.88, 0.96]],
    ]);

    expect(crop.x).toBe(0.683594);
  });

  it('holds two people when both fit, and the larger one when they do not', () => {
    const close: Look[] = [
      [1, [0.5, 0.6], [0.65, 0.75]],
      [3, [0.5, 0.6], [0.65, 0.75]],
    ];
    const apart: Look[] = [
      [1, [0.55, 0.7], [0.1, 0.2]],
      [3, [0.55, 0.7], [0.1, 0.2]],
    ];

    expect(aim(close).x).toBe(0.466797);
    expect(aim(apart).x).toBe(0.466797);
  });

  it('keeps the free end of something that runs off the picture: a wing keeps its tip', () => {
    const crop = aim(WING);

    expect(crop.x).toBeLessThan(0.56);
    expect(crop.x).toBeGreaterThan(0.53);
  });

  it('moves no further than it must for a subject wider than itself that ends in the picture', () => {
    // A parked airliner, its nose at 0.65, with a service truck now and then fused to its tail.
    // The middle of that box is the wing root, and a crop on it lost the nose.
    const crop = aim([
      [1, [0.31, 0.65]],
      [3, [0.17, 0.65]],
      [5, [0.17, 0.65]],
    ]);

    expect(crop.x).toBe(0.333594);
  });

  it('sits in the middle of a movement too wide for it', () => {
    const crop = aim([
      [1, [0.2, 0.3]],
      [3, [0.45, 0.55]],
      [5, [0.7, 0.8]],
    ]);

    expect(crop.x + crop.width / 2).toBeCloseTo(0.5, 5);
  });

  it('keeps the head when the frame is wider than a standing person', () => {
    const portrait: CropRect = { x: 0, y: 0.341797, width: 1, height: NINE_SIXTEEN };

    // The person is 0.3 to 0.8 of the height: the window starts just above 0.3.
    expect(aim(RIDER, portrait).y).toBeCloseTo(0.28418, 4);
  });

  it('stays inside the picture when the source has black bars of its own', () => {
    const within = { x: 0, y: 0.125, width: 1, height: 0.75 };
    const crop = aim(RIDER, { x: 0.38, y: 0.125, width: 0.2373, height: 0.75 }, within);

    expect(crop).toMatchObject({ y: 0.125, width: 0.2373, height: 0.75 });
    expect(crop.x).toBeCloseTo(0.50135, 5);
  });
});

describe('placing footage in a vertical frame', () => {
  const batch = {
    trackId: 'v',
    clips: [
      { assetId: 'rider', start: 0, end: 4 },
      { assetId: 'lake', start: 4, end: 8 },
    ],
  };
  const measured = ledger([digest('rider', RIDER), digest('lake', LAKE)]);

  it('aims each crop at the subject of the stretch it plays, and centres the rest', () => {
    const ops = place(reel(['rider', 'lake']), measured, batch);

    expect(cropOf(ops, 0)).toEqual({ x: 0.461797, y: 0, width: NINE_SIXTEEN, height: 1 });
    expect(cropOf(ops, 1)).toEqual(CENTRED);
  });

  it('centres every crop when nothing was measured, as before', () => {
    const ops = place(reel(['rider', 'lake']), undefined, batch);

    expect([cropOf(ops, 0), cropOf(ops, 1)]).toEqual([CENTRED, CENTRED]);
  });

  it('leaves a crop the caller chose alone', () => {
    const chosen = { x: 0.1, y: 0, width: NINE_SIXTEEN, height: 1 };
    const ops = getTool('add_clip')!.buildOps!(
      { trackId: 'v', assetId: 'rider', start: 0, end: 4, crop: chosen },
      { project: reel(['rider']), ledger: measured },
    ) as AnyOperation[];

    expect(cropOf(ops)).toEqual(chosen);
  });

  it('crops inside the bars of a letterboxed source, on the subject', () => {
    const film = ledger([digest('rider', RIDER, { x: 0, y: 0.125, width: 1, height: 0.75 })]);
    const crop = cropOf(
      place(reel(['rider']), film, {
        trackId: 'v',
        clips: [{ assetId: 'rider', start: 0, end: 4 }],
      }),
    )!;

    expect(crop.y).toBeGreaterThanOrEqual(0.125);
    expect(crop.y + crop.height).toBeLessThanOrEqual(0.875);
    expect((crop.width * 1920) / (crop.height * 1080)).toBeCloseTo(9 / 16, 3);
    expect(crop.x).toBeLessThan(0.54);
    expect(right(crop)).toBeGreaterThan(0.7);
  });

  it('still sees a second, longer copy of a shot as the same shot when it is aimed elsewhere', () => {
    // The rider drifts, so 0-4s and 0-8s are aimed a little apart; both fill the frame.
    const drifting = ledger([
      digest('rider', [
        [1, [0.5, 0.6]],
        [3, [0.52, 0.62]],
        [5, [0.54, 0.64]],
        [7, [0.56, 0.66]],
      ]),
    ]);

    expect(() =>
      place(reel(['rider']), drifting, {
        trackId: 'v',
        clips: [
          { assetId: 'rider', start: 0, end: 3.5 },
          { assetId: 'rider', start: 0, end: 8 },
        ],
      }),
    ).toThrow('cannot be seen behind the first');
  });

  it('says what each crop was aimed at', () => {
    const project = reel(['rider', 'lake', 'later']);
    const snapshot = ledger([
      digest('rider', RIDER),
      digest('lake', LAKE),
      digest('later', 'unavailable'),
    ]);
    const ops = place(project, snapshot, {
      ...batch,
      clips: [...batch.clips, { assetId: 'later', start: 8, end: 10 }],
    });
    const applied = applyProjectPatch(project, {
      patchId: 'p1',
      createdBy: 'agent',
      reason: 'cut',
      operations: ops,
    });
    const [rider, lake, later] = applied.timeline.tracks[0]!.clips.map((placed) => placed.id);

    expect(autoCropNote('add_clips', ops, applied, snapshot)).toBe(
      ` · fill crops: aimed at the measured subject on ${rider!} (subject at x 0.54–0.70, right ` +
        `of centre, steady); centred on ${lake!} (no subject found) and ${later!} (subject not ` +
        'measured). Look at a centred one as shot with get_frame { assetId, sourceSeconds }, ' +
        'because the timeline shows it only through its crop; set_clip_crop moves the window ' +
        'and reframe_pan moves it over time.',
    );
  });

  it('says nothing about a call that wrote no crop of its own', () => {
    const ops = [{ type: 'set_clip_crop', clipId: 'c1', crop: CENTRED }] as AnyOperation[];

    expect(autoCropNote('set_clip_crop', ops, reel([]), measured)).toBe('');
    expect(autoCropNote('add_clips', [], reel([]), measured)).toBe('');
  });
});

describe('what the model reads about a source', () => {
  const words = (looks: readonly Look[], shots?: ShotRecord[]) =>
    subjectSourceWords(subjectTracks(ledger([digest('a', looks)], shots)), 'a');

  it('says where the subject is and whether it stays', () => {
    expect(words(RIDER)).toBe('subject at x 0.54–0.70, right of centre, steady');
  });

  it('says how it moves', () => {
    expect(
      words([
        [1, [0.2, 0.3]],
        [3, [0.45, 0.55]],
        [5, [0.7, 0.8]],
      ]),
    ).toBe('subject moves left to right, x 0.20–0.30 to 0.70–0.80');
  });

  it('counts the others when there are more', () => {
    expect(
      words([
        [1, [0.55, 0.7], [0.1, 0.2]],
        [3, [0.55, 0.7], [0.1, 0.2]],
      ]),
    ).toBe('subject at x 0.55–0.70, right of centre, steady; 2 subjects over x 0.10–0.70');
  });

  it('says nothing about a source cut from several shots: its rows say it per clip', () => {
    expect(words(RIDER, [shot('a', 0, 0, 4), shot('a', 1, 4, 30)])).toBeUndefined();
  });

  it('reaches the source list, list_assets and the clip row, only where measured', () => {
    const snapshot = ledger([digest('rider', RIDER), digest('lake', LAKE)]);
    const project = reel(
      ['rider', 'lake'],
      [clip({}), clip({ id: 'c2', assetId: 'lake', start: 4, end: 8 })],
    );

    expect(summarizeSourceMedia(project, {}, subjectTracks(snapshot)).split('\n').slice(1)).toEqual(
      [
        expect.stringMatching(/^- rider .* · subject at x 0\.54–0\.70, right of centre, steady$/),
        expect.not.stringContaining('subject'),
      ],
    );
    const text = buildContext({ project, userPrompt: 'tighten this', ledger: snapshot })
      .map((message) => message.content)
      .join('\n');
    expect(text).toContain('c1[0–4s] · subject right of centre');
    expect(text).toMatch(/c2\[4–8s\](?! · subject)/);
    const listed = getTool('list_assets')!.read!({}, { project, ledger: snapshot }) as {
      assets: { id: string; subject?: string }[];
    };
    expect(listed.assets.map(({ id, subject }) => [id, subject])).toEqual([
      ['rider', 'subject at x 0.54–0.70, right of centre, steady'],
      ['lake', undefined],
    ]);
    const read = getTool('get_clip')!.read!({ clipId: 'c1' }, { project, ledger: snapshot });
    expect(read).toMatchObject({ subject: 'subject at x 0.54–0.70, right of centre, steady' });
    // The model reads both through their digests.
    expect(summarizeReadResult('list_assets', listed)).toContain(
      '(rider.mp4) · subject at x 0.54–0.70, right of centre, steady',
    );
    expect(summarizeReadResult('get_clip', read)).toContain(
      'subject at x 0.54–0.70, right of centre, steady',
    );
  });
});

describe('a run that builds a vertical cut', () => {
  it('is told what its crops were aimed at, and which subject a later crop cuts', async () => {
    const calls = [
      {
        name: 'add_clips',
        arguments: {
          trackId: 'v',
          clips: [
            { assetId: 'rider', start: 0, end: 4 },
            { assetId: 'lake', start: 4, end: 8 },
          ],
        },
      },
      {
        name: 'set_clip_crop',
        arguments: {
          clipId: 'clip__v_rider_0',
          crop: { x: 0.2, y: 0, width: NINE_SIXTEEN, height: 1 },
        },
      },
    ];
    const seen: string[] = [];
    const provider: AIProvider = {
      name: 'mock',
      complete: async (request: AiRequest): Promise<AiResponse> => {
        seen.push(JSON.stringify(request.messages));
        const call = calls[seen.length - 1];
        return call === undefined
          ? { text: 'Done.', toolCalls: [] }
          : { text: '', toolCalls: [{ id: `t${String(seen.length)}`, ...call }] };
      },
    };
    const events = new Orchestrator(provider).streamAgent(
      {
        project: reel(['rider', 'lake']),
        userPrompt: 'Make a vertical reel',
        ledger: ledger([digest('rider', RIDER), digest('lake', LAKE)]),
      },
      { conversationId: 'conv_1', turnId: 'turn_1', now: () => 1000 },
      { maxSteps: 4 },
    );
    for await (const event of events) void event;

    expect(seen[0]).toContain('subject at x 0.54–0.70, right of centre, steady');
    expect(seen[1]).toContain('aimed at the measured subject on clip__v_rider_0');
    expect(seen[1]).not.toContain('The frame edge cuts');
    expect(seen[2]).toContain(
      'The frame edge cuts the measured subject on 1 of 2 picture clips: clip__v_rider_0',
    );
  });
});

describe('the check on a subject cut by the crop', () => {
  const check = (project: Project, digests: readonly AssetDigest[]): CriticCheck => {
    const subjects = subjectTracks(ledger(digests));
    return critique(project, subjects === undefined ? {} : { subjectTracks: subjects }).checks.find(
      ({ id }) => id === 'subject_framing',
    )!;
  };
  const rider = [digest('rider', RIDER)];

  it('names the clip, what is seen of it, and the crop that holds the subject', () => {
    // The rider spans 0.54-0.70; this crop ends at 0.60.
    const crop = { x: 0.283594, y: 0, width: NINE_SIXTEEN, height: 1 };

    expect(check(reel(['rider'], [clip({ crop })]), rider)).toMatchObject({
      status: 'warn',
      detail:
        'The frame edge cuts the measured subject on 1 of 1 picture clips: c1 (subject at x ' +
        '0.54–0.70, crop shows 0.28–0.60; crop x 0.4618 holds it).',
    });
  });

  it('is content with a crop that holds the subject, centred or not', () => {
    expect(check(reel(['rider'], [clip({ crop: { ...CENTRED, x: 0.46 } })]), rider).status).toBe(
      'pass',
    );
  });

  it('is silent when nothing was measured, found, or cropped', () => {
    const cut = [clip({ crop: { ...CENTRED, x: 0 } })];

    for (const digests of [[], [digest('rider', LAKE)], [digest('rider', null)]]) {
      expect(check(reel(['rider'], cut), digests).status).toBe('skipped');
      expect(standingFindings(reel(['rider'], cut), {})).not.toContainEqual(
        expect.stringContaining('subject'),
      );
    }
    expect(check(reel(['rider'], [clip({})]), rider).status).toBe('pass');
  });

  it('accepts framing the smaller of two people on purpose', () => {
    const two = [
      digest('rider', [
        [1, [0.55, 0.7, 0.05], [0.1, 0.24, 0.04]],
        [3, [0.55, 0.7, 0.05], [0.1, 0.24, 0.04]],
      ]),
    ];

    expect(check(reel(['rider'], [clip({ crop: { ...CENTRED, x: 0.02 } })]), two).status).toBe(
      'pass',
    );
  });

  it('does not ask a crop to hold a subject wider than itself', () => {
    const project = reel(['rider'], [clip({ crop: { ...CENTRED, x: 0.545 } })]);

    expect(check(project, [digest('rider', WING)]).status).toBe('pass');
  });

  it('points at a pan when the subject crosses the frame', () => {
    const crossing: Look[] = [
      [0.2, [0.1, 0.2]],
      [2, [0.45, 0.55]],
      [3.8, [0.8, 0.9]],
    ];
    const found = check(reel(['rider'], [clip({ crop: CENTRED })]), [digest('rider', crossing)]);

    expect(found.status).toBe('warn');
    expect(found.detail).toContain(
      'it moves, so no fixed crop holds it: reframe_pan from x 0.15 to 0.85',
    );
  });

  it('reads a pan as the frame it shows, not as a missing crop', () => {
    const crossing: Look[] = [
      [0.2, [0.1, 0.2]],
      [2, [0.45, 0.55]],
      [3.8, [0.8, 0.9]],
    ];
    const start = reel(['rider'], [clip({ crop: CENTRED })]);
    const ops = getTool('reframe_pan')!.buildOps!(
      { clipId: 'c1', from: { x: 0.16 }, to: { x: 0.84 }, easing: 'linear' },
      { project: start },
    ) as AnyOperation[];
    const panned = applyProjectPatch(start, {
      patchId: 'p1',
      createdBy: 'agent',
      reason: 'pan',
      operations: ops,
    });

    expect(check(panned, [digest('rider', crossing)]).status).toBe('pass');
  });

  it('leaves a clip hidden behind other footage alone', () => {
    const cover = clip({ id: 'top', assetId: 'lake', trackId: 'v2', crop: CENTRED });
    const project = reel(
      ['rider', 'lake'],
      [clip({ crop: { ...CENTRED, x: 0 } })],
      [{ id: 'v2', type: 'video', clips: [cover] } as Track],
    );

    expect(check(project, rider).status).toBe('pass');
  });
});
