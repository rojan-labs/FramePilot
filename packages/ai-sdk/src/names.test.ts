/**
 * Tests for {@link projectNames} (Phase 11 progress-clarity pass): resolving
 * clip/track/asset ids to friendly labels for the event stream. Covers name
 * resolution, per-type track numbering, and every id-not-found fallback. 100% cov.
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { projectNames } from './names.js';

const project = (): Project =>
  ({
    schemaVersion: 4,
    id: 'p',
    assets: [
      { id: 'asset_1', path: '/media/Intro.mp4', kind: 'video' },
      { id: 'asset_2', path: 'C:\\clips\\B Roll.mov', kind: 'video' },
      { id: 'asset_blank', path: '/', kind: 'video' },
    ],
    timeline: {
      tracks: [
        {
          id: 'video_1',
          type: 'video',
          clips: [
            {
              id: 'clip_a',
              assetId: 'asset_1',
              trackId: 'video_1',
              start: 0,
              end: 3,
              sourceStart: 0,
              sourceEnd: 3,
            },
            {
              id: 'clip_orphan',
              assetId: 'missing',
              trackId: 'video_1',
              start: 3,
              end: 5,
              sourceStart: 0,
              sourceEnd: 2,
            },
          ],
        },
        { id: 'video_2', type: 'video', clips: [] },
        { id: 'audio_1', type: 'audio', clips: [] },
      ],
    },
  }) as unknown as Project;

describe('projectNames', () => {
  it('resolves a clip to its source asset file name (POSIX + Windows paths)', () => {
    const names = projectNames(project());
    expect(names.clip('clip_a')).toBe('Intro.mp4');
    expect(names.asset('asset_2')).toBe('B Roll.mov');
  });

  it('names tracks as the timeline header does (V1, V2, A1)', () => {
    // One rule, shared with the timeline (`editor-core/lane-names.ts`): the sidebar used
    // to say "Video 1" for the lane the header beside it called "V1".
    const names = projectNames(project());
    expect(names.track('video_1')).toBe('V1');
    expect(names.track('video_2')).toBe('V2');
    expect(names.track('audio_1')).toBe('A1');
  });

  it('falls back to the id for unknown clip/track/asset and orphaned clips', () => {
    const names = projectNames(project());
    expect(names.clip('clip_orphan')).toBe('clip_orphan'); // asset missing → clip id
    expect(names.clip('nope')).toBe('nope');
    expect(names.track('nope')).toBe('nope');
    expect(names.asset('nope')).toBe('nope');
  });

  it('calls a clip and its asset by the imported name, told apart when two share one (#171)', () => {
    const base = project();
    const names = projectNames({
      ...base,
      assets: [
        { id: 'asset_1', path: 'media/p/ro_2.mp4', kind: 'video', originalName: 'ro.mp4' },
        { id: 'asset_2', path: 'media/p/ro.mp4', kind: 'video', originalName: 'ro.mp4' },
      ],
    } as Project);
    expect(names.asset('asset_2')).toBe('ro.mp4');
    expect(names.asset('asset_1')).toBe('ro.mp4 (stored as ro_2.mp4)');
    expect(names.clip('clip_a')).toBe('ro.mp4 (stored as ro_2.mp4)');
  });

  it('falls back to the id when an asset path has no basename', () => {
    expect(projectNames(project()).asset('asset_blank')).toBe('asset_blank');
  });

  it('labels a clip with no media file the way the timeline does', () => {
    const p = {
      schemaVersion: 25,
      id: 'p',
      assets: [],
      timeline: {
        tracks: [
          {
            id: 'overlay_1',
            type: 'overlay',
            clips: [
              {
                id: 'text__overlay_1_600',
                assetId: '__text__',
                effects: [{ id: 'e1', type: 'text', params: { text: 'Until next\nweekend.' } }],
              },
              {
                id: 'text__overlay_1_900',
                assetId: '__text__',
                effects: [{ id: 'e2', type: 'text', params: { text: '   ' } }],
              },
              {
                id: 'text__overlay_1_long',
                assetId: '__text__',
                effects: [
                  {
                    id: 'e3',
                    type: 'text',
                    params: { text: 'A headline that runs well past forty characters' },
                  },
                ],
              },
              {
                id: 'shape__overlay_1_1200',
                assetId: '__shape__',
                effects: [{ id: 'e4', type: 'shape', params: { shape: 'rounded-rect' } }],
              },
              { id: 'shape__overlay_1_1500', assetId: '__shape__', effects: [] },
            ],
          },
          {
            id: 'captions',
            type: 'caption',
            clips: [
              {
                id: 'caption_captions_0',
                assetId: '__caption__',
                effects: [],
                captionCue: { text: 'so here is the thing', words: [] },
              },
              { id: 'caption_captions_1', assetId: '__caption__', effects: [] },
            ],
          },
        ],
      },
    } as unknown as Project;
    const names = projectNames(p);
    // A title is named by its words, on one line.
    expect(names.clip('text__overlay_1_600')).toBe('“Until next weekend.”');
    // Blank or missing words still never fall back to the id.
    expect(names.clip('text__overlay_1_900')).toBe('text overlay');
    expect(names.clip('text__overlay_1_long')).toBe('“A headline that runs well past forty ch…”');
    expect(names.clip('shape__overlay_1_1200')).not.toContain('__');
    expect(names.clip('shape__overlay_1_1500')).toBe('shape');
    expect(names.clip('caption_captions_0')).toBe('caption “so here is the thing”');
    expect(names.clip('caption_captions_1')).toBe('caption');
  });

  it('handles a project with no assets array', () => {
    const p = { schemaVersion: 4, id: 'p', timeline: { tracks: [] } } as unknown as Project;
    expect(projectNames(p).asset('x')).toBe('x');
  });
});
