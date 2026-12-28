/**
 * The timeline contact sheet (`get_frame { shots }` / `{ times }`): the model looking through
 * the whole cut in one image.
 *
 * Two real runs delivered cuts nobody had watched ("I haven't watched the cut through"): a
 * timeline look was one frame per call. These pin what makes one call enough: every picture
 * the viewer sees gets a tile without the model doing arithmetic, a tile number leads back to
 * a clip, and a cut that does not fit on one sheet says exactly what is missing.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { pictureChanges } from './domain-tools/picture-layers.js';
import { EDIT_LOOK_MAX_SHEETS, EDIT_SHEET_MAX_TILES, planEditSheet } from './edit-sheet.js';
import { frameBody, unwrapFrame } from './sidecar-executor.js';
import { getTool } from './tool-registry.js';
import { parseToolArguments } from './tool-input-contract.js';
import { describeToolCall } from './describe.js';

interface ClipSpec {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly assetId?: string;
  readonly scale?: number;
}

interface TrackSpec {
  readonly id: string;
  readonly type?: string;
  readonly hidden?: boolean;
  readonly clips: readonly ClipSpec[];
}

function projectWith(tracks: readonly TrackSpec[]): Project {
  return parseProject({
    id: 'p',
    name: 'P',
    version: 1,
    fps: 25,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'aroll', path: 'a.mp4', kind: 'video', media: { width: 1920, height: 1080 } },
      { id: 'broll', path: 'b.mp4', kind: 'video', media: { width: 1920, height: 1080 } },
      { id: 'song', path: 's.mp3', kind: 'audio' },
      {
        id: 'sticker',
        path: 'arrow.png',
        kind: 'image',
        media: { width: 200, height: 200 },
        source: {
          provider: 'fluent-emoji',
          remoteId: 'arrow',
          license: 'MIT',
          attributionRequired: false,
          fetchedAt: '2026-12-24T00:00:00.000Z',
        },
      },
    ],
    timeline: {
      tracks: tracks.map((track) => ({
        id: track.id,
        type: track.type ?? 'video',
        ...(track.hidden ? { hidden: true } : {}),
        clips: track.clips.map((clip) => ({
          id: clip.id,
          assetId: clip.assetId ?? 'aroll',
          trackId: track.id,
          start: clip.start,
          end: clip.end,
          sourceStart: 0,
          sourceEnd: clip.end - clip.start,
          effects: [],
          keyframes:
            clip.scale === undefined
              ? []
              : [{ id: `${clip.id}_k`, time: 0, property: 'scale', value: clip.scale }],
        })),
      })),
    },
    transcript: [],
  });
}

/** `count` one-second shots, end to end: s1 0–1, s2 1–2, … */
const reel = (count: number): Project =>
  projectWith([
    {
      id: 'v',
      clips: Array.from({ length: count }, (_, i) => ({
        id: `s${String(i + 1)}`,
        start: i,
        end: i + 1,
      })),
    },
  ]);

/** Interview 0–10 with a full-frame cutaway over 4–6 on the lane in front. */
const cutaway = (): Project =>
  projectWith([
    { id: 'v_front', clips: [{ id: 'cut', start: 4, end: 6, assetId: 'broll' }] },
    { id: 'v_main', clips: [{ id: 'talk', start: 0, end: 10 }] },
  ]);

const seen = (project: Project): [number, number, readonly string[]][] =>
  pictureChanges(project).map(({ start, end, clipIds }) => [start, end, clipIds]);

describe('pictureChanges — what the viewer sees, in order', () => {
  it('gives a cutaway over A-roll its own stretch, and the A-roll one on each side', () => {
    expect(seen(cutaway())).toEqual([
      [0, 4, ['talk']],
      [4, 6, ['cut']],
      [6, 10, ['talk']],
    ]);
  });

  it('names both layers of a picture-in-picture, front first, and sees a cut beneath it', () => {
    const project = projectWith([
      { id: 'v_pip', clips: [{ id: 'pip', start: 0, end: 4, assetId: 'broll', scale: 0.4 }] },
      {
        id: 'v_main',
        clips: [
          { id: 'a', start: 0, end: 2 },
          { id: 'b', start: 2, end: 4 },
        ],
      },
    ]);
    expect(seen(project)).toEqual([
      [0, 2, ['pip', 'a']],
      [2, 4, ['pip', 'b']],
    ]);
  });

  it('reports a hole in the picture, because the viewer sees black there', () => {
    const project = projectWith([
      {
        id: 'v',
        clips: [
          { id: 'a', start: 0, end: 2 },
          { id: 'b', start: 3, end: 5 },
        ],
      },
      { id: 'music', type: 'audio', clips: [{ id: 'bed', start: 0, end: 6, assetId: 'song' }] },
    ]);
    expect(seen(project)).toEqual([
      [0, 2, ['a']],
      [2, 3, []],
      [3, 5, ['b']],
      [5, 6, []],
    ]);
  });

  it('ignores a hidden track and a sticker popping on', () => {
    const project = projectWith([
      { id: 'v_off', hidden: true, clips: [{ id: 'off', start: 1, end: 2, assetId: 'broll' }] },
      { id: 'v_st', clips: [{ id: 'arrow', start: 2, end: 3, assetId: 'sticker', scale: 0.2 }] },
      { id: 'v', clips: [{ id: 'a', start: 0, end: 5 }] },
    ]);
    expect(seen(project)).toEqual([[0, 5, ['a']]]);
  });
});

describe('planEditSheet — which moments go on the sheet', () => {
  it('shows the first frame, the middle of every shot and the last frame', () => {
    const plan = planEditSheet(cutaway(), { shots: {} });
    expect(plan.tiles).toEqual([
      { seconds: 0, clipIds: ['talk'] },
      { seconds: 2, clipIds: ['talk'] },
      { seconds: 5, clipIds: ['cut'] },
      { seconds: 8, clipIds: ['talk'] },
      { seconds: 9.96, clipIds: ['talk'] },
    ]);
    expect(plan.remaining).toBeUndefined();
  });

  it('keeps to the range it was given', () => {
    const plan = planEditSheet(cutaway(), { shots: { start: 5, end: 8 } });
    expect(plan.tiles.map((tile) => tile.seconds)).toEqual([5, 5.5, 7, 7.96]);
  });

  it('fits 34 shots in one call and pages a 35th, never leaving only the ending behind', () => {
    expect(EDIT_SHEET_MAX_TILES * EDIT_LOOK_MAX_SHEETS).toBe(36);
    expect(getTool('get_frame')!.description).toContain('One call shows up to 34 shots');
    for (const [shots, tiles] of [
      [14, 16],
      [30, 32],
      [34, 36],
    ] as const) {
      const plan = planEditSheet(reel(shots), { shots: {} });
      expect(plan.tiles).toHaveLength(tiles);
      expect(plan.tiles.at(-1)?.seconds).toBeCloseTo(shots - 0.04);
      expect(plan.remaining).toBeUndefined();
    }

    const paged = planEditSheet(reel(35), { shots: {} });
    expect(paged.tiles).toHaveLength(35);
    expect(paged.remaining).toEqual({ shots: 1, start: 34, end: 35 });
  });

  it('covers every shot of a long cut when each look is followed by the rest it names', () => {
    const project = reel(60);
    const shown = new Set<string>();
    let start = 0;
    let calls = 0;
    for (;;) {
      const plan = planEditSheet(project, { shots: { start } });
      calls += 1;
      expect(plan.tiles.length).toBeLessThanOrEqual(36);
      for (const tile of plan.tiles) for (const id of tile.clipIds) shown.add(id);
      if (!plan.remaining) {
        expect(plan.tiles.at(-1)?.seconds).toBeCloseTo(59.96);
        break;
      }
      start = plan.remaining.start;
    }
    expect(shown.size).toBe(60);
    expect(calls).toBe(2);
  });

  it('keeps an explicit list in the order asked', () => {
    const plan = planEditSheet(cutaway(), { times: [5, 1] });
    expect(plan.tiles).toEqual([
      { seconds: 5, clipIds: ['cut'] },
      { seconds: 1, clipIds: ['talk'] },
    ]);
  });

  it('still asks the engine about an empty timeline, whose answer says it is empty', () => {
    expect(planEditSheet(projectWith([{ id: 'v', clips: [] }]), { shots: {} }).tiles).toEqual([
      { seconds: 0, clipIds: [] },
    ]);
  });
});

describe('get_frame { shots } / { times } — the call', () => {
  const tool = getTool('get_frame')!;

  it('takes a range or a list of times, one mode at a time', () => {
    expect(parseToolArguments(tool, { shots: {} })).toEqual({ shots: {} });
    expect(parseToolArguments(tool, { shots: { start: 5, end: 8 } })).toEqual({
      shots: { start: 5, end: 8 },
    });
    expect(parseToolArguments(tool, { times: [1, 2.5] })).toEqual({ times: [1, 2.5] });
    expect(() => tool.parse({ shots: {}, timeSeconds: 1 })).toThrow(/exactly one/);
    expect(() => tool.parse({ shots: {}, times: [1] })).toThrow(/exactly one/);
    expect(() => tool.parse({ shots: { start: 8, end: 5 } })).toThrow(/end must be greater/);
    expect(() => tool.parse({ times: [] })).toThrow();
    expect(() => tool.parse({ times: Array.from({ length: 13 }, (_, i) => i) })).toThrow();
  });

  it('sends the engine the moments, not the range', () => {
    const project = cutaway();
    expect(frameBody(project, { shots: {}, maxDimension: 800 })).toEqual({
      project,
      times: [0, 2, 5, 8, 9.96],
      max_dimension: 800,
    });
  });

  it('reads as looking through the cut on the row the editor sees', () => {
    expect(describeToolCall({ name: 'get_frame', arguments: { shots: {} } })).toBe(
      'Looking through the cut',
    );
    expect(describeToolCall({ name: 'get_frame', arguments: { times: [1, 5] } })).toBe(
      'Comparing moments of the cut',
    );
  });
});

describe('get_frame { shots } — what comes back', () => {
  /** The engine's answer: twelve tiles to a sheet, the first sheet at the top level. */
  const answer = (times: readonly number[], failed: readonly number[] = []) => {
    const picture = (sheet: number) => ({
      media_type: 'image/jpeg',
      base64: `AAECAw${String(sheet)}=`,
      width: 1024,
      height: 600,
    });
    const sheets = Math.ceil(times.length / 12);
    return {
      ...picture(1),
      time_seconds: 0,
      duration_seconds: 10,
      edit_tiles: times.map((time, i) => ({
        index: i + 1,
        sheet: Math.floor(i / 12) + 1,
        time_seconds: time,
        ...(failed.includes(i + 1) ? { error: 'boom' } : {}),
      })),
      more_sheets: Array.from({ length: Math.max(0, sheets - 1) }, (_, i) => picture(i + 2)),
    };
  };

  const lookThrough = (project: Project) =>
    unwrapFrame(
      { shots: {} },
      answer(planEditSheet(project, { shots: {} }).tiles.map((tile) => tile.seconds)),
      project,
    );

  it('maps every tile number to its time and clip, in one image', () => {
    const outcome = unwrapFrame({ shots: {} }, answer([0, 2, 5, 8, 9.96]), cutaway());
    expect(outcome.status).toBe('completed');
    expect(outcome.images).toHaveLength(1);
    expect((outcome.data as { reading: string }).reading).toBe(
      '5 moments of the edit on one sheet, 0s to 9.96s of 10s, shown as an image. ' +
        'Every shot in that range is on it.\n' +
        'Tile, time, clip: 1–2 0s, 2s talk; 3 5s cut; 4–5 8s, 9.96s talk',
    );
    expect(JSON.stringify(outcome.data)).not.toContain('AAECAw');
  });

  it('shows a 14-shot cut in one call, on two sheets with running tile numbers', () => {
    const outcome = lookThrough(reel(14));
    expect(outcome.images?.map((image) => [image.base64, image.label])).toEqual([
      ['AAECAw1=', 'sheet 1 of 2: 12 moments of the edit, 0.00s to 10.50s, tiles 1 to 12'],
      ['AAECAw2=', 'sheet 2 of 2: 4 moments of the edit, 11.50s to 13.96s, tiles 13 to 16'],
    ]);
    expect((outcome.data as { reading: string }).reading).toBe(
      '16 moments of the edit on 2 sheets, 0s to 13.96s of 14s, shown as images. ' +
        'Every shot in that range is on them.\n' +
        'Tile, time, clip. Sheet 1: 1–2 0s, 0.5s s1; 3 1.5s s2; 4 2.5s s3; 5 3.5s s4; ' +
        '6 4.5s s5; 7 5.5s s6; 8 6.5s s7; 9 7.5s s8; 10 8.5s s9; 11 9.5s s10; 12 10.5s s11\n' +
        'Sheet 2: 13 11.5s s12; 14 12.5s s13; 15–16 13.5s, 13.96s s14',
    );
    expect(outcome.summary).toBe('Looked through the cut: 16 moments, 0.00s to 13.96s');
    // The history's caption only says which sheet it is: the reading has the rest.
    expect(outcome.images?.map((image) => image.historyCaption)).toEqual([
      'sheet 1 of 2, tiles 1 to 12, 0.00s to 10.50s',
      'sheet 2 of 2, tiles 13 to 16, 11.50s to 13.96s',
    ]);
  });

  it('shows a 30-shot cut in one call, on three sheets', () => {
    const outcome = lookThrough(reel(30));
    expect(outcome.images).toHaveLength(3);
    expect(outcome.images?.[2]?.label).toBe(
      'sheet 3 of 3: 8 moments of the edit, 23.50s to 29.96s, tiles 25 to 32',
    );
    expect((outcome.data as { reading: string }).reading).toContain(
      '32 moments of the edit on 3 sheets, 0s to 29.96s of 30s, shown as images. ' +
        'Every shot in that range is on them.',
    );
  });

  it('says how much is past the cap and the call that shows it', () => {
    const outcome = lookThrough(reel(40));
    expect(outcome.images).toHaveLength(3);
    expect((outcome.data as { reading: string }).reading).toContain(
      'Not on them: 5 more shots, 35s to 40s; get_frame { shots: { start: 35 } } shows them.',
    );
    expect(outcome.summary).toBe(
      'Looked through the cut: 36 moments, 0.00s to 34.50s; 5 later shots not shown',
    );
  });

  it('says which moments of the edit each picture shows, leaving out a tile with none', () => {
    const outcome = unwrapFrame({ shots: {} }, answer([0, 2, 5, 8, 9.96], [3]), cutaway());
    expect(outcome.images?.map((image) => image.timelineSeconds)).toEqual([[0, 2, 8, 9.96]]);
    const one = unwrapFrame({ timeSeconds: 2 }, { ...answer([]), time_seconds: 2 }, cutaway());
    expect(one.images?.[0]?.timelineSeconds).toEqual([2]);
    const source = unwrapFrame({ assetId: 'aroll' }, answer([]), cutaway());
    expect(source.images?.[0]).not.toHaveProperty('timelineSeconds');
  });

  it('fails honestly when a sheet the tiles name has no picture', () => {
    const project = reel(14);
    const times = planEditSheet(project, { shots: {} }).tiles.map((tile) => tile.seconds);
    const outcome = unwrapFrame({ shots: {} }, { ...answer(times), more_sheets: [] }, project);
    expect(outcome.status).toBe('failed');
  });

  it('names black, a stacked picture, a clamped time and a tile that failed', () => {
    const project = projectWith([
      { id: 'v_pip', clips: [{ id: 'pip', start: 0, end: 2, assetId: 'broll', scale: 0.4 }] },
      { id: 'v', clips: [{ id: 'a', start: 0, end: 2 }] },
      { id: 'm', type: 'audio', clips: [{ id: 'bed', start: 0, end: 4, assetId: 'song' }] },
    ]);
    const outcome = unwrapFrame(
      { times: [1, 3, 99] },
      { ...answer([1, 3, 3.96], [2]), duration_seconds: 4 },
      project,
    );
    expect((outcome.data as { reading: string }).reading).toBe(
      '3 moments of the edit on one sheet, shown as an image. The edit is 4s long.\n' +
        'Tile, time, clip: 1 1s pip over a; 2–3 3s (could not be rendered), ' +
        '3.96s (asked for 99s, past the end) no picture',
    );
  });

  it('keeps ids and tool names out of what the editor reads', () => {
    const outcome = unwrapFrame({ shots: {} }, answer([0, 2, 5, 8, 9.96]), cutaway());
    expect(outcome.summary).toBe('Looked through the cut: 5 moments, 0.00s to 9.96s');
    expect(outcome.images?.[0]?.label).toBe(
      '5 moments of the edit, 0.00s to 9.96s, tiles numbered in order',
    );
  });

  it('fails honestly when the engine returns no tiles', () => {
    const outcome = unwrapFrame({ shots: {} }, answer([]), cutaway());
    expect(outcome.status).toBe('failed');
    expect(outcome.images).toBeUndefined();
  });
});
