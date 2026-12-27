/**
 * A source file is not one shot.
 *
 * Trailer run 1 cut one finished film, and its review failed on six correct cuts between
 * different shots of it, while a clip that opened on two frames of the wrong shot passed in
 * silence. The numbers here are that run's: a 24 fps film that cuts at 383.125 s.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { critique, type CriticCheck } from './critic.js';
import { createEditorVoice } from './editor-voice.js';
import { registryVocabulary } from './editor-voice-registry.js';
import { sourceShotNote } from './kernel/source-shot-note.js';
import type { LedgerSnapshot, ShotRecord } from './ledger.js';
import { knownSourceCuts, sourceShotAt, type SourceCuts } from './source-shots.js';

const FPS = 24;

const row = (t0: number, t1: number, over: Partial<ShotRecord> = {}): ShotRecord =>
  ({ assetId: 'film', t0, t1, splitOf: false, measured: {}, ...over }) as ShotRecord;
const cutsOf = (...shots: ShotRecord[]): SourceCuts | undefined =>
  knownSourceCuts({ shots } as unknown as LedgerSnapshot);

/** The film as measured, and an interview measured as one 60 s take in two 30 s splits. */
const FILM = cutsOf(row(0, 100), row(100, 383.125), row(383.125, 385.417), row(385.417, 600));
const ONE_TAKE = cutsOf(row(0, 30), row(30, 60, { splitOf: true }));

interface Shot {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly speed?: number;
  readonly lane?: string;
  readonly start?: number;
}

/** Clips of one 24 fps file, butted together on each lane unless one says where it starts. */
function edit(shots: readonly Shot[], isSpoken = false): Project {
  const lanes = [...new Set(shots.map((shot) => shot.lane ?? 'v1'))];
  const tracks = lanes.map((id) => {
    let cursor = 0;
    const clips = shots
      .filter((shot) => (shot.lane ?? 'v1') === id)
      .map(({ id: clipId, from, to, speed = 1, start = cursor }) => {
        const end = start + (to - from) / Math.abs(speed);
        cursor = end;
        return {
          id: clipId,
          assetId: 'film',
          trackId: id,
          start,
          end,
          sourceStart: from,
          sourceEnd: to,
          speed,
          effects: [],
          keyframes: [],
        };
      });
    return { id, type: 'video', clips };
  });
  return parseProject({
    id: 'proj_source_shots',
    name: 'Source shots',
    version: 1,
    fps: FPS,
    resolution: { width: 1920, height: 1080 },
    assets: [
      {
        id: 'film',
        path: 'media/film.mp4',
        kind: 'video',
        durationSeconds: 600,
        media: { width: 1920, height: 1080 },
      },
    ],
    timeline: { tracks, revision: 1 },
    transcript: isSpoken
      ? Array.from({ length: 1200 }, (_, i) => ({
          // Distinct, or the critic reads the transcript as a recognition loop.
          word: `word${String(i)}`,
          start: i * 0.5,
          end: i * 0.5 + 0.4,
          assetId: 'film',
        }))
      : [],
    aiMemory: {},
    history: [],
  });
}

const find = (project: Project, id: string, sourceCuts?: SourceCuts): CriticCheck =>
  critique(project, sourceCuts === undefined ? {} : { sourceCuts }).checks.find(
    (check) => check.id === id,
  )!;

describe('knownSourceCuts', () => {
  it('reads cuts from measured shots only, and never from a duration split', () => {
    expect(FILM).toEqual({ film: [100, 383.125, 385.417] });
    expect(ONE_TAKE).toEqual({ film: [] });
    expect(cutsOf(row(0, 30, { measured: null }), row(30, 60, { measured: null }))).toBeUndefined();
    expect(knownSourceCuts(undefined)).toBeUndefined();
  });

  it('names the shot on screen forwards, backwards, held and off the third decimal', () => {
    const [clip] = edit([{ id: 'a', from: 383.042, to: 384.042 }]).timeline.tracks[0]!.clips;
    const shotAt = (frame: number, over = {}): number | undefined =>
      sourceShotAt(FILM, { ...clip!, ...over }, frame / FPS, FPS);
    expect([shotAt(0), shotAt(1), shotAt(2)]).toEqual([1, 1, 2]);
    expect([shotAt(0, { speed: -1 }), shotAt(23, { speed: -1 })]).toEqual([2, 1]);
    expect([shotAt(0, { speed: 0 }), shotAt(23, { speed: 0 })]).toEqual([1, 1]);
    expect(sourceShotAt(undefined, clip!, 0, FPS)).toBeUndefined();
  });
});

describe('jump_cut on a source that is already cut', () => {
  const twoShots = edit(
    [
      { id: 'one', from: 60, to: 63 },
      { id: 'two', from: 198, to: 201 },
    ],
    true,
  );
  const filmsOwnCut = edit([
    { id: 'one', from: 380, to: 383 },
    { id: 'two', from: 383.208, to: 385 },
  ]);
  /** A second taken out of an answer. */
  const interview = edit(
    [
      { id: 'one', from: 10, to: 14 },
      { id: 'two', from: 15, to: 19 },
    ],
    true,
  );

  it('is silent on cuts between two shots of the film, far apart or a few frames apart', () => {
    expect(find(twoShots, 'jump_cut', FILM).status).toBe('pass');
    expect(find(filmsOwnCut, 'jump_cut', FILM).status).toBe('pass');
  });

  it('still reports a second taken out of a single-take interview, across a split too', () => {
    const found = find(interview, 'jump_cut', ONE_TAKE);
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('joins one shot to itself');
    const acrossSplit = edit(
      [
        { id: 'one', from: 25, to: 29.5 },
        { id: 'two', from: 30.5, to: 34 },
      ],
      true,
    );
    expect(find(acrossSplit, 'jump_cut', ONE_TAKE).status).toBe('warn');
  });

  it('reports an unmeasured source as before, without claiming it is one shot', () => {
    for (const project of [interview, twoShots, filmsOwnCut]) {
      const found = find(project, 'jump_cut');
      expect(found.status).toBe('warn');
      expect(found.detail).not.toContain('one shot to itself');
      expect(found.detail).toContain('not measured');
    }
  });
});

describe('a few frames of another source shot at the edge of a clip', () => {
  const lead = { id: 'lead', from: 40, to: 42 };
  const clean = edit([lead, { id: 'shot', from: 383.125, to: 385 }]);
  const early = edit([lead, { id: 'shot', from: 383.042, to: 385 }]);

  it('says how many frames, at which end, and the source second of the cut', () => {
    expect(sourceShotNote(clean, early, FILM)).toBe(
      ' · source shots: shot opens with 2 frames of another shot (its source cuts at 383.125s)',
    );
    const late = edit([lead, { id: 'shot', from: 383.125, to: 385.458 }]);
    expect(sourceShotNote(clean, late, FILM)).toBe(
      ' · source shots: shot ends with 1 frame of another shot (its source cuts at 385.417s)',
    );
  });

  it('says it once, and nothing for a clean edge or an unmeasured source', () => {
    expect(sourceShotNote(early, early, FILM)).toBe('');
    expect(sourceShotNote(early, clean, FILM)).toBe('');
    expect(sourceShotNote(clean, early, undefined)).toBe('');
    expect(sourceShotNote(clean, early, ONE_TAKE)).toBe('');
  });

  it('finds the end a reversed clip shows it at', () => {
    const reversed = edit([lead, { id: 'shot', from: 383.042, to: 385, speed: -1 }]);
    expect(sourceShotNote(clean, reversed, FILM)).toContain('shot ends with 2 frames');
  });

  it('leaves alone a split that plays on, a clip that holds two shots, and one nobody sees', () => {
    const splitJustBefore = edit([
      { id: 'one', from: 381, to: 383.042 },
      { id: 'two', from: 383.042, to: 385 },
    ]);
    const twoShots = edit([lead, { id: 'shot', from: 381, to: 385 }]);
    const covered = edit([
      { id: 'over', from: 200, to: 203, lane: 'v2', start: 1 },
      lead,
      { id: 'shot', from: 383.042, to: 385 },
    ]);
    for (const project of [splitJustBefore, twoShots, covered]) {
      expect(sourceShotNote(clean, project, FILM)).toBe('');
      expect(find(project, 'flash_frame', FILM).status).toBe('pass');
    }
  });

  it('reaches the person as a flicker at a time, with no id and no tool name', () => {
    const found = find(early, 'flash_frame', FILM);
    expect(found.status).toBe('warn');
    expect(found.detail).toContain('at 2s "shot" opens with 2 frames of another shot');
    const said = createEditorVoice({ ...registryVocabulary(), project: early }).notice(
      found.detail,
    );
    expect(said).toContain('383.125s');
    expect(said).not.toMatch(/"shot"|[a-z]_[a-z]|[a-z][A-Z]/);
    expect(find(clean, 'flash_frame', FILM).status).toBe('pass');
  });
});
