import { describe, expect, it } from 'vitest';
import type { AnyOperation } from '@framepilot/editor-core';
import { makeProject } from '../__fixtures__/project.js';
import { PlacedClipNames, editTargets, stillOwed } from './edit-targets.js';

type Args = Record<string, unknown>;
/** Does landing `landed` make good a refusal of `refused`? */
const madeGood = (refused: [string, Args], landed: [string, Args]): boolean =>
  stillOwed(
    editTargets({ name: refused[0], arguments: refused[1] }),
    editTargets({ name: landed[0], arguments: landed[1] }),
  ).length === 0;

describe('a retry that makes a refusal good', () => {
  it.each<[string, [string, Args], [string, Args]]>([
    [
      'the same title on a track that exists',
      ['add_text_layer', { trackId: 'text', text: 'WANDER', start: 0.3, end: 3.4 }],
      ['add_text_layer', { trackId: 'v2', text: 'Wander\nfar & wide', start: 0.3, end: 2.6 }],
    ],
    [
      'the same footage, shortened to clear its neighbour',
      ['add_clip', { trackId: 'v1', assetId: 'a', start: 4, end: 8 }],
      ['add_clip', { trackId: 'v2', assetId: 'a', start: 4, end: 7 }],
    ],
    [
      'the same clip with corrected numbers',
      ['trim_clip', { clipId: 'c1', start: 0, end: 90 }],
      ['trim_clip', { clipId: 'c1', start: 0, end: 9 }],
    ],
    [
      'one clip at a time, or as a batch',
      ['delete_clip', { clipId: 'c1' }],
      ['delete_clips', { clipIds: ['c1', 'c2'] }],
    ],
    [
      'captions, which are one thing wherever they sit',
      ['caption_the_edit', { trackId: 'nope', preset: 'clean' }],
      ['caption_the_edit', {}],
    ],
  ])('%s', (_what, refused, landed) => {
    expect(madeGood(refused, landed)).toBe(true);
  });
});

describe('an edit that leaves the refusal standing', () => {
  it.each<[string, [string, Args], [string, Args]]>([
    [
      'another clip',
      ['trim_clip', { clipId: 'c1', start: 0, end: 9 }],
      ['trim_clip', { clipId: 'c2', start: 0, end: 9 }],
    ],
    [
      'another tool on the same clip',
      ['set_clip_speed', { clipId: 'c1', speed: 2 }],
      ['trim_clip', { clipId: 'c1', start: 0, end: 9 }],
    ],
    [
      'the same clip with one of the changes dropped',
      ['professional_audio', { clipIds: ['c1'], gainDb: -6, fadeInFrames: 12 }],
      ['professional_audio', { clipIds: ['c1'], gainDb: -6 }],
    ],
    [
      'the same footage used elsewhere',
      ['add_clip', { trackId: 'v1', assetId: 'a', start: 4, end: 8 }],
      ['add_clip', { trackId: 'v1', assetId: 'a', start: 20, end: 24 }],
    ],
    [
      'a sliver of the range that was to be cut',
      ['delete_range', { trackId: 'v1', start: 10, end: 20 }],
      ['delete_range', { trackId: 'v1', start: 12, end: 13 }],
    ],
    [
      'a second arrow on screen with the first',
      ['add_shape', { shape: 'arrow', start: 1, end: 3, ends: { x1: 0, y1: 0 } }],
      ['add_shape', { shape: 'arrow', start: 1, end: 3, ends: { x1: 9, y1: 9 } }],
    ],
  ])('%s', (_what, refused, landed) => {
    expect(madeGood(refused, landed)).toBe(false);
  });

  it('keeps the part of a batch that never landed', () => {
    const batch = editTargets({
      name: 'add_clips',
      arguments: {
        trackId: 'v1',
        clips: [
          { assetId: 'a', start: 0, end: 2 },
          { assetId: 'b', start: 2, end: 4 },
        ],
      },
    });
    const first = editTargets({
      name: 'add_clip',
      arguments: { trackId: 'v1', assetId: 'a', start: 0, end: 2 },
    });
    expect(stillOwed(batch, first).map((target) => target.subject)).toEqual(['assetId="b"']);
  });

  it('reads arguments that are not an object without throwing', () => {
    expect(editTargets({ name: 'trim_clip', arguments: null })).toEqual([
      { tool: 'trim_clip', subject: '', settings: [] },
    ]);
  });
});

describe('a clip placed on another track than asked', () => {
  const project = makeProject();
  const landed: AnyOperation = {
    type: 'add_clip',
    trackId: 'cutaway_1',
    assetId: 'asset_1',
    start: 2.8333333333333335,
    end: 6,
    sourceStart: 0,
    sourceEnd: 3.1666666666666665,
  };
  const expected = 'clip__plate_asset_1_2833';
  const names = new PlacedClipNames();
  names.placed('plate', [landed], project.timeline);

  it('is the clip the run meant by the id it would have had there', () => {
    const meant = (id: string): string => names.meant(id, project.timeline);
    expect(meant(expected)).toBe('clip__cutaway_1_asset_1_2833');
    const speed = (clipId: string) => ({
      name: 'set_clip_speed',
      arguments: { clipId, playback: 'freeze' },
    });
    const wanted = editTargets(speed(expected), meant);
    expect(stillOwed(wanted, editTargets(speed('clip__cutaway_1_asset_1_2833')))).toEqual([]);
    // The shot on the base track starts at the same moment and is another clip.
    expect(stillOwed(wanted, editTargets(speed('clip__picture_asset_1_2833')))).toHaveLength(1);
  });

  it('is itself when a clip really has that id, and when nothing was placed elsewhere', () => {
    const [track, ...rest] = project.timeline.tracks;
    const real = {
      ...project.timeline,
      tracks: [{ ...track!, clips: [{ ...track!.clips[0]!, id: expected }] }, ...rest],
    };
    expect(names.meant(expected, real)).toBe(expected);
    const none = new PlacedClipNames();
    none.placed('cutaway_1', [landed], project.timeline);
    none.placed(undefined, [landed], project.timeline);
    expect(none.meant(expected, project.timeline)).toBe(expected);
  });
});
