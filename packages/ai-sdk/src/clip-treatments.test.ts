/**
 * How a clip's treatments and a track's flags are worded for the model, and that every surface
 * that names a clip (the standing timeline view, `get_timeline`, `get_clips`, `get_clip`) uses
 * the same words.
 *
 * Three travel-reel runs (2026-12-24) put a 1.5–2 s fade-out on the music and then told the
 * editor the piece had none, because no surface said so; an interview run re-set the same
 * compressor fourteen times because no surface said what it was set to.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Project, Track } from '@framepilot/timeline-schema';
import { makeProject } from './__fixtures__/project.js';
import { clipTreatments, trackBracket } from './clip-treatments.js';
import { estimateTokens, summarizeTimeline } from './context-builder.js';
import { arrangementLine, summarizeReadResult } from './orchestrator.js';
import { getTool } from './tool-registry.js';
import type { ToolContext } from './tool-context.js';

const clip = (id: string, start: number, extra: Partial<Clip> = {}): Clip =>
  ({
    id,
    assetId: 'asset_1',
    trackId: 'v1',
    start,
    end: start + 2,
    sourceStart: start,
    sourceEnd: start + 2,
    effects: [],
    keyframes: [],
    ...extra,
  }) as Clip;

const effect = (type: string, params: Record<string, unknown>, keyframes: unknown[] = []) => ({
  id: `${type}_1`,
  type,
  params,
  keyframes,
});

const gain = (params: Record<string, unknown>, keyframes: unknown[] = []): Partial<Clip> =>
  ({ effects: [effect('audio_gain', params, keyframes)] }) as Partial<Clip>;

const track = (id: string, clips: Clip[], extra: Partial<Track> = {}): Track =>
  ({ id, type: 'video', clips, ...extra }) as Track;

const projectOf = (tracks: Track[]): Project =>
  makeProject({ timeline: { tracks } } as unknown as Partial<Project>);

const summary = (tracks: Track[], maxClips?: number): string =>
  summarizeTimeline(projectOf(tracks).timeline, new Map(), undefined, maxClips);

const CROP = { x: 0.34, y: 0, width: 0.32, height: 1 };

/** The finished interview's voice chain (run i3). */
const VOICE = {
  gainDb: 0,
  fadeInSeconds: 0,
  fadeOutSeconds: 0,
  fadeCurve: 'linear',
  muted: false,
  normalize: false,
  eq: {
    bands: [
      { kind: 'high-pass', frequencyHz: 80 },
      { kind: 'peaking', frequencyHz: 3000, gainDb: 2, q: 1 },
    ],
  },
  dynamics: { thresholdDb: -24, ratio: 3, attackMs: 10, releaseMs: 150, makeupGainDb: 4 },
};

describe('clipTreatments', () => {
  it('says nothing about a clip nobody has treated', () => {
    expect(clipTreatments(clip('c1', 0))).toEqual([]);
    // Defaults written out are still defaults.
    expect(
      clipTreatments(clip('c1', 0, { ...gain({ gainDb: 0, fadeOutSeconds: 0 }), speed: 1 })),
    ).toEqual([]);
  });

  it('words the sound: level, fades and their curve, normalise, duck, EQ and compressor', () => {
    expect(
      clipTreatments(
        clip(
          'm',
          0,
          gain({
            gainDb: -18,
            fadeInSeconds: 0.2,
            fadeOutSeconds: 1.5,
            fadeCurve: 'equal-power',
            normalize: true,
            duckUnderTrackIds: ['v1', 'vo'],
            duckAmountDb: -12,
          }),
        ),
      ),
    ).toEqual([
      'gain -18 dB',
      'fade in 0.2s',
      'fade out 1.5s',
      'equal-power fades',
      'peak-normalized',
      'ducked -12 dB under v1+vo',
    ]);
    expect(clipTreatments(clip('i', 0, gain(VOICE)))).toEqual([
      'EQ high-pass 80 Hz + peaking 3000 Hz +2 dB',
      'compressor 3:1 at -24 dB with +4 dB makeup',
    ]);
    expect(clipTreatments(clip('x', 0, gain({ gainDb: 4, muted: true })))).toEqual([
      'sound muted',
      'gain +4 dB',
    ]);
  });

  it('reads a level ride instead of the static gain it replaces', () => {
    const lane = [
      { id: 'k1', time: 0, property: 'gainDb', value: -18, easing: 'linear' },
      { id: 'k2', time: 1, property: 'gainDb', value: -6, easing: 'linear' },
    ];
    expect(clipTreatments(clip('m', 0, gain({ gainDb: -3 }, lane)))).toEqual([
      'gain automated -18 to -6 dB over 2 points',
    ]);
  });

  it('words the picture: speed, crop, grade, blend, transitions, animation, other effects', () => {
    const key = (property: string) => ({
      id: `k_${property}`,
      time: 0,
      property,
      value: 1,
      easing: 'linear' as const,
    });
    expect(
      clipTreatments(
        clip('c', 0, {
          speed: 2,
          crop: CROP,
          blendMode: 'screen',
          keyframes: [key('scale'), key('x'), key('scale')],
          effects: [
            effect('color_grade', { exposure: 0.2 }),
            effect('blur', { amount: 0.02 }),
            effect('edge_style', { kind: 'glow' }),
            effect('transition', { kind: 'dissolve', durationSeconds: 0.5, fromClipId: 'b' }),
            effect('transition_out', { kind: 'dissolve', durationSeconds: 0.5, toClipId: 'd' }),
          ],
        } as Partial<Clip>),
      ),
    ).toEqual([
      '2× speed',
      'cropped',
      'graded',
      'blur',
      'edge glow',
      'blend screen',
      'transition in dissolve 0.5s',
      'transition out dissolve 0.5s',
      'animated scale+x',
    ]);
    expect(clipTreatments(clip('c', 0, { speed: -1 }))).toEqual(['reversed']);
    // A masked grade is a correction over the base, not another grade of the whole shot (#159).
    const limiting = (id: string, effectId: string) => ({
      id,
      target: { kind: 'effect', effectId },
    });
    const corrected = {
      effects: [
        { ...effect('color_grade', { exposure: 0.2 }), id: 'base' },
        { ...effect('color_grade', { exposure: -0.6 }), id: 'sky' },
        { ...effect('color_grade', { exposure: 0.5 }), id: 'face' },
      ],
      masks: [limiting('m2', 'face'), limiting('m1', 'sky')],
    } as unknown as Partial<Clip>;
    expect(clipTreatments(clip('c', 0, corrected))).toEqual(['graded', '2 masked corrections']);
    expect(
      clipTreatments(
        clip('c', 0, { ...corrected, effects: corrected.effects!.slice(1, 2) } as Partial<Clip>),
      ),
    ).toEqual(['1 masked correction']);
    expect(clipTreatments(clip('c', 0, { speed: -0.5 }))).toEqual(['reversed 0.5× speed']);
    expect(clipTreatments(clip('c', 0, { speed: 0 }))).toEqual(['frozen frame']);
    expect(
      clipTreatments(
        clip('c', 0, {
          speedRamp: [
            { id: 'a', sourceTime: 0, rate: 1, easing: 'linear' },
            { id: 'b', sourceTime: 1, rate: 0.4, easing: 'linear' },
          ],
        }),
      ),
    ).toEqual(['speed ramp 0.4–1×']);
    // A blur at 0 is how a blur is turned off, so it is not a treatment.
    expect(
      clipTreatments(clip('c', 0, { effects: [effect('blur', { amount: 0 })] } as Partial<Clip>)),
    ).toEqual([]);
  });

  it('reads a clip a host sent without effects or keyframes as untreated', () => {
    const bare = { ...clip('c', 0) } as Partial<Clip>;
    delete bare.effects;
    delete bare.keyframes;
    expect(clipTreatments(bare as Clip)).toEqual([]);
  });

  it('leaves out what the clip IS: a caption cue and its text are not treatments', () => {
    expect(
      clipTreatments(clip('cue', 0, { effects: [effect('caption', {})] } as Partial<Clip>)),
    ).toEqual([]);
  });
});

describe('the standing timeline view', () => {
  it('shows the fade-out the run put on its own music, and the muted picture track', () => {
    const music = clip('music_1', 0, {
      end: 30,
      ...gain({ gainDb: 0, fadeInSeconds: 0.2, fadeOutSeconds: 1.5, fadeCurve: 'equal-power' }),
    });
    expect(
      summary([
        track('music', [music], { type: 'audio', role: 'music' }),
        track('v1', [clip('a', 0), clip('b', 2)], { muted: true }),
      ]),
    ).toBe(
      [
        'Timeline (layers front→back; index 0 renders on top):',
        '- Layer 1/2 (front, video, role: music) "music" (1 clip(s), 0–30s): music_1[0–30s] · fade in 0.2s · fade out 1.5s · equal-power fades',
        '- Layer 2/2 (back, video, muted) "v1" (2 clip(s), 0–4s): a[0–2s], b[2–4s]',
      ].join('\n'),
    );
  });

  it('says once what every clip on a layer shares, and keeps the exceptions on their rows', () => {
    const graded = (id: string, at: number) =>
      clip(id, at, { crop: CROP, effects: [effect('color_grade', {})] } as Partial<Clip>);
    expect(
      summary([
        track('v1', [
          clip('a', 0, { crop: CROP }),
          graded('b', 2),
          graded('c', 4),
          graded('d', 6),
          clip('e', 8, { crop: CROP }),
          graded('f', 10),
        ]),
      ]).split('\n')[1],
    ).toBe(
      '- Layer 1/1 (front, video) "v1" (6 clip(s), 0–12s; every clip: cropped): a[0–2s], ' +
        'b[2–4s] · this and the next 2: graded, c[4–6s], d[6–8s], e[8–10s], f[10–12s] · graded',
    );
  });

  it('states a shared voice chain once, however many clips carry it', () => {
    const voice = (count: number) =>
      summary([
        track(
          'v1',
          Array.from({ length: count }, (_, i) => clip(`c${String(i)}`, i * 2, gain(VOICE))),
        ),
      ]);
    expect(voice(5).split('\n')[1]).toContain(
      'every clip: EQ high-pass 80 Hz + peaking 3000 Hz +2 dB · compressor 3:1 at -24 dB with +4 dB makeup)',
    );
    const plain = (count: number) =>
      summary([
        track(
          'v1',
          Array.from({ length: count }, (_, i) => clip(`c${String(i)}`, i * 2)),
        ),
      ]);
    const cost = (count: number) => estimateTokens(voice(count)) - estimateTokens(plain(count));
    expect(cost(200)).toBeLessThanOrEqual(cost(5) + 1);
  });

  it('counts a run over the rows it shows, not the clips it left out', () => {
    const rows = summary(
      [
        track('v1', [
          clip('z', 0),
          ...Array.from({ length: 6 }, (_, i) => clip(`c${String(i)}`, 2 + i * 2, { speed: 2 })),
        ]),
      ],
      4,
    );
    expect(rows).toContain('c0[2–4s] · this and the next 2: 2× speed, c1[4–6s], c2[6–8s], …(+3');
  });

  it('does not move by a byte for an untreated timeline', () => {
    expect(summary([track('v1', [clip('a', 0), clip('b', 2)])]).split('\n')[1]).toBe(
      '- Layer 1/1 (front, video) "v1" (2 clip(s), 0–4s): a[0–2s], b[2–4s]',
    );
  });
});

describe('the timeline reads say the same thing in the same words', () => {
  const project = projectOf([
    track('v1', [clip('a', 0, { speed: 2, crop: CROP }), clip('b', 2)], {
      muted: true,
      hidden: true,
      role: 'dialogue',
    }),
  ]);
  const read = (name: string, args: Record<string, unknown>): string =>
    summarizeReadResult(name, getTool(name)!.read!(args, { project } as ToolContext));

  it('get_timeline and get_timeline_summary print the flags the arrangement line prints', () => {
    expect(trackBracket(project.timeline.tracks[0]!)).toBe('[video role:dialogue,hidden,muted]');
    expect(arrangementLine(project)).toContain('v1 [video role:dialogue,hidden,muted] 2 clips');
    expect(read('get_timeline_summary', {})).toContain(
      'v1 [video role:dialogue,hidden,muted] 2 clips',
    );
    expect(read('get_timeline', {})).toContain('v1 [video role:dialogue,hidden,muted]: ');
  });

  it('every clip read carries the row words', () => {
    expect(read('get_timeline', {})).toContain('a asset=asset_1 0–2s · 2× speed · cropped');
    expect(read('get_clips', {})).toContain(
      '- a asset=asset_1 track=v1 seq 0–2s src 0–2s · 2× speed · cropped',
    );
    expect(read('get_clip', { clipId: 'a' })).toContain('src 0–2s · 2× speed · cropped on v1');
  });
});
