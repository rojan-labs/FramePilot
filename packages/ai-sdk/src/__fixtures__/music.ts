/** A track with known beats, in the shape `detect_beats` returns, and a project that plays it. */
import type { Project } from '@framepilot/timeline-schema';
import type { MusicMap } from '../music-map.js';
import { makeProject } from './project.js';

const BEAT_SECONDS = 0.6;

/** A three-minute waltz at 100 BPM: a beat every 0.6 s from 0, a bar every 1.8 s. */
export function steadyTrack(overrides: Partial<MusicMap> = {}): MusicMap {
  const beats = Array.from({ length: 300 }, (_, i) => Math.round(i * BEAT_SECONDS * 1000) / 1000);
  return {
    assetId: 'music',
    duration: 180,
    tempoBpm: 100,
    beats,
    beatsPerBar: 3,
    downbeats: beats.filter((_, i) => i % 3 === 0),
    sections: [
      { start: 0, end: 7.2, levelDb: -4.7, level: 'building' },
      { start: 7.2, end: 30.6, levelDb: -3.6, level: 'medium' },
      { start: 30.6, end: 43.2, levelDb: -0.6, level: 'full' },
      { start: 43.2, end: 57.6, levelDb: 2.5, level: 'peak' },
      { start: 57.6, end: 82.8, levelDb: -1.4, level: 'full' },
      { start: 82.8, end: 131.4, levelDb: 1.6, level: 'full' },
      { start: 131.4, end: 145.8, levelDb: -2, level: 'medium' },
      { start: 145.8, end: 180, levelDb: -10.6, level: 'falling' },
    ],
    loudestSection: 3,
    hits: Array.from({ length: 15 }, (_, i) => ({ time: 1.8 + i * 10.8, strength: 0.8 })),
    finalHit: 174.6,
    musicEnd: 176.2,
    ...overrides,
  };
}

/** The same track played freely: no pulse, so nothing that depends on one. */
export const freeTrack = (): MusicMap =>
  steadyTrack({ tempoBpm: null, beats: [], beatsPerBar: null, downbeats: [] });

/** Where one clip sits: timeline start and end, and the source second it opens on. */
export type Placed = readonly [start: number, end: number, sourceStart: number];

const clipsOf = (assetId: string, trackId: string, placed: readonly Placed[]) =>
  placed.map(([start, end, sourceStart], i) => ({
    id: `${trackId}_${String(i)}`,
    assetId,
    trackId,
    start,
    end,
    sourceStart,
    sourceEnd: sourceStart + end - start,
    effects: [],
    keyframes: [],
  }));

/** A project whose picture and music are cut as given, over silent footage nobody speaks in. */
export function musicProject(
  picture: readonly Placed[],
  music: readonly Placed[],
  overrides: Partial<Project> = {},
): Project {
  return makeProject({
    assets: [
      { id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 600 },
      { id: 'music', path: 'media/song.mp3', kind: 'audio', durationSeconds: 180 },
    ],
    timeline: {
      tracks: [
        { id: 'video_1', type: 'video', clips: clipsOf('asset_1', 'video_1', picture) },
        { id: 'audio_1', type: 'audio', clips: clipsOf('music', 'audio_1', music) },
      ],
    },
    transcript: [],
    ...overrides,
  } as Partial<Project>);
}
