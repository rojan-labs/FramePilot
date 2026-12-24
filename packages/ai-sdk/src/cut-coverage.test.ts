/**
 * How much of the cut the run has looked at. Three real runs (2026-12-24) handed over a cut
 * whose last shots they had not seen, while the briefing said nothing: any look at all, even
 * one frame, cleared the line. Coverage is measured against the cut as it now stands.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { cutCoverage, shotsShownAt } from './cut-coverage.js';

type Clip = Project['timeline']['tracks'][number]['clips'][number];
type Track = Project['timeline']['tracks'][number];

const clip = (id: string, trackId: string, start: number, end: number, extra = {}) => ({
  id,
  assetId: 'cam',
  trackId,
  start,
  end,
  sourceStart: 0,
  sourceEnd: end - start,
  effects: [],
  keyframes: [],
  ...extra,
});

const cue = (id: string, start: number, end: number, text: string) =>
  clip(id, 'cap', start, end, { assetId: '__caption__', captionCue: { text, words: [] } });

/** Four two-second shots, a caption over each, and a music bed. */
function cut(): Project {
  return parseProject({
    id: 'p',
    name: 'P',
    version: 1,
    fps: 25,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'cam', path: 'cam.mp4', kind: 'video', media: { width: 1920, height: 1080 } },
      { id: 'song', path: 's.mp3', kind: 'audio' },
    ],
    timeline: {
      tracks: [
        {
          id: 'cap',
          type: 'caption',
          clips: [0, 2, 4, 6].map((at) => cue(`q${String(at)}`, at, at + 2, `line ${String(at)}`)),
        },
        {
          id: 'v',
          type: 'video',
          clips: [0, 2, 4, 6].map((at, i) => clip(`s${String(i + 1)}`, 'v', at, at + 2)),
        },
        { id: 'm', type: 'audio', clips: [clip('bed', 'm', 0, 8, { assetId: 'song' })] },
      ],
    },
    transcript: [],
  });
}

const mapTrack = (project: Project, id: string, change: (track: Track) => Track): Project => ({
  ...project,
  timeline: {
    ...project.timeline,
    tracks: project.timeline.tracks.map((track) => (track.id === id ? change(track) : track)),
  },
});

const mapClips = (project: Project, id: string, change: (clip: Clip) => Clip): Project =>
  mapTrack(project, id, (track) => ({ ...track, clips: track.clips.map(change) }));

const all = (project: Project) => shotsShownAt(project, [1, 3, 5, 7]);

describe('cutCoverage', () => {
  it('has nothing left after a look at every shot, and everything left before one', () => {
    expect(cutCoverage(cut(), all(cut()))).toEqual({ shots: 4, seen: 4, unseen: [] });
    expect(cutCoverage(cut(), [])).toEqual({
      shots: 4,
      seen: 0,
      unseen: [{ start: 0, end: 8 }],
    });
  });

  it('counts a single frame for the shot it lands in, a cut being the shot that starts there', () => {
    expect(cutCoverage(cut(), shotsShownAt(cut(), [2])).unseen).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 8 },
    ]);
  });

  it('makes only the shot an edit touched unseen again', () => {
    const cropped = mapClips(cut(), 'v', (shot) =>
      shot.id === 's3' ? { ...shot, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } } : shot,
    );
    expect(cutCoverage(cropped, all(cut()))).toEqual({
      shots: 4,
      seen: 3,
      unseen: [{ start: 4, end: 6 }],
    });
  });

  it('keeps shots that an earlier trim only moved', () => {
    const shift = <T extends Clip>(item: T): T =>
      item.start >= 4 ? { ...item, start: item.start - 0.7, end: item.end - 0.7 } : item;
    const picture = mapClips(cut(), 'v', (shot) =>
      shot.id === 's2' ? { ...shot, end: 3.3, sourceEnd: 1.3 } : shift(shot),
    );
    const captions = mapClips(picture, 'cap', (item) =>
      item.id === 'q2' ? { ...item, end: 3.3 } : shift(item),
    );
    const trimmed = mapClips(captions, 'm', (bed) => ({ ...bed, end: 7.3 }));
    expect(cutCoverage(trimmed, all(cut())).unseen).toEqual([{ start: 2, end: 3.3 }]);
  });

  it('makes a shot unseen when its caption changes, and every one when the style does', () => {
    const reworded = mapClips(cut(), 'cap', (item) =>
      item.id === 'q6' ? { ...item, captionCue: { ...item.captionCue!, text: 'the end' } } : item,
    );
    expect(cutCoverage(reworded, all(cut())).unseen).toEqual([{ start: 6, end: 8 }]);
    const restyled = mapTrack(cut(), 'cap', (track) => ({
      ...track,
      captionStyle: { fontScale: 2 },
    }));
    expect(cutCoverage(restyled, all(cut())).seen).toBe(0);
  });

  it('makes the shots under an effect layer unseen', () => {
    const layered = mapTrack(cut(), 'v', (track) => ({
      ...track,
      effectLayers: [{ id: 'fx', effectId: 'vhs', start: 2.5, end: 5, params: {}, keyframes: [] }],
    }));
    expect(cutCoverage(layered, all(cut())).unseen).toEqual([{ start: 2, end: 6 }]);
  });

  it('is not moved by sound: a level on a shot, or the music bed', () => {
    const mixed = mapClips(
      mapClips(cut(), 'v', (shot) => ({
        ...shot,
        effects: [{ id: 'g', type: 'audio_gain', params: { gainDb: -6 }, keyframes: [] }],
      })),
      'm',
      (bed) => ({ ...bed, end: 7, sourceStart: 1 }),
    );
    expect(cutCoverage(mixed, all(cut())).unseen).toEqual([]);
  });

  it('counts a shot as seen again when the edit to it is undone', () => {
    const seen = all(cut());
    const hidden = mapTrack(cut(), 'cap', (track) => ({ ...track, hidden: true }));
    expect(cutCoverage(hidden, seen).seen).toBe(0);
    expect(cutCoverage(cut(), seen).seen).toBe(4);
  });

  it('has no shots in an empty edit', () => {
    const empty = { ...cut(), timeline: { tracks: [] } };
    expect(cutCoverage(empty, [])).toEqual({ shots: 0, seen: 0, unseen: [] });
    expect(shotsShownAt(empty, [0])).toEqual([]);
  });
});
