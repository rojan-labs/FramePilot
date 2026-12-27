/**
 * @framepilot/ai-sdk/kernel/beat-note — how far the picture cuts sit from the music's beat.
 *
 * Rides on the result of an edit, beside where the clips landed (`placement-note.ts`), because
 * that is what the model reads after laying picture. It is a measurement and nothing else:
 * where a cut belongs is the model's call (ADR 0174, ADR 0199), so nothing here snaps, refuses
 * or becomes a finding.
 *
 * Said only when it is known and it matters: the run has already mapped a steady track, that
 * track is heard under the cut, and neither shot at the cut is somebody speaking. A cut inside
 * talk is placed by the words.
 */
import type { TimelineMap } from '@framepilot/editor-core';
import type { Clip, Project } from '@framepilot/timeline-schema';
import { spanIsHeard } from '../audible-sound.js';
import { pictureChanges } from '../domain-tools/picture-layers.js';
import { CONTIGUOUS_SOURCE_FRAMES, heardClips } from '../heard-speech.js';
import {
  musicOnTimeline,
  musicSeconds,
  parseMusicMap,
  timesOnTimeline,
  type MusicMap,
} from '../music-map.js';
import type { EvidenceEntry } from './evidence-store.js';

/** About one frame at 24 fps: nearer than this, nobody sees or hears the difference. */
const ON_BEAT_SECONDS = 0.045;
/** Cuts named one by one before the rest become a count. */
const MAX_NAMED_CUTS = 8;

interface CutOnMusic {
  readonly at: number;
  readonly beat: number;
}

/** The steady tracks this run has mapped, once each. */
function steadyTracks(evidence: readonly EvidenceEntry[]): MusicMap[] {
  const tracks = new Map<string, MusicMap>();
  for (const entry of evidence) {
    if (entry.source !== 'detect_beats') continue;
    const map = parseMusicMap(entry.data);
    if (map !== undefined && map.tempoBpm !== null) tracks.set(map.assetId, map);
  }
  return [...tracks.values()];
}

/** Where the track is heard on the timeline. */
function heardPart(project: Project, assetId: string): TimelineMap {
  const map = musicOnTimeline(project, assetId);
  const asset = project.assets.find((candidate) => candidate.id === assetId);
  const trackOf = (id: string) => project.timeline.tracks.find((track) => track.id === id);
  return { ...map, spans: map.spans.filter((s) => spanIsHeard(s, trackOf(s.trackId), asset)) };
}

/** Whether `next` runs straight on from `clip`: a split with nothing removed, which nobody sees. */
function runsOn(clip: Clip, next: Clip, fps: number): boolean {
  return (
    next.assetId === clip.assetId &&
    Math.abs(next.sourceStart - clip.sourceEnd) <= CONTIGUOUS_SOURCE_FRAMES / fps
  );
}

/** The timeline seconds where one shot gives way to another and neither is somebody speaking. */
function pictureCuts(project: Project): number[] {
  const clips = new Map(
    project.timeline.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)),
  );
  const speaking = heardClips(project).flatMap(({ clipId }) => clips.get(clipId) ?? []);
  const shots = pictureChanges(project).map((shot) => ({
    ...shot,
    // By asset, not clip: a talking head's voice may play from an audio clip of its own.
    talks: shot.clipIds.some((id) =>
      speaking.some(
        (voice) =>
          voice.assetId === clips.get(id)?.assetId &&
          voice.start < shot.end &&
          voice.end > shot.start,
      ),
    ),
  }));
  return shots.flatMap((shot, index) => {
    const before = shots[index - 1];
    if (before === undefined || shot.clipIds.length === 0) return [];
    if (before.talks || shot.talks) return [];
    const shown = (ids: readonly string[]): Clip[] => ids.flatMap((id) => clips.get(id) ?? []);
    const from = shown(before.clipIds);
    const seamless =
      from.length === shot.clipIds.length &&
      shown(shot.clipIds).every((clip, layer) => runsOn(from[layer]!, clip, project.fps));
    return seamless ? [] : [shot.start];
  });
}

function nearest(beats: readonly number[], at: number): number {
  return beats.reduce((best, beat) => (Math.abs(beat - at) < Math.abs(best - at) ? beat : best));
}

/** Every cut that falls while one of the tracks is keeping time, with its nearest beat. */
function cutsOnMusic(project: Project, tracks: readonly MusicMap[]): CutOnMusic[] {
  const parts = tracks.flatMap((track) => {
    const heard = heardPart(project, track.assetId);
    return heard.spans.flatMap((span) => {
      const beats = timesOnTimeline({ ...heard, spans: [span] }, track.assetId, track.beats);
      return beats.length === 0 ? [] : [beats];
    });
  });
  if (parts.length === 0) return [];
  return pictureCuts(project).flatMap((at) => {
    const beats = parts.filter(
      (part) => at >= part[0]! - ON_BEAT_SECONDS && at <= part.at(-1)! + ON_BEAT_SECONDS,
    );
    return beats.length === 0 ? [] : [{ at, beat: nearest(beats.flat(), at) }];
  });
}

function describeCuts(cuts: readonly CutOnMusic[]): string {
  if (cuts.length === 0) return '';
  const off = cuts.filter(({ at, beat }) => Math.abs(at - beat) > ON_BEAT_SECONDS);
  const named = off.slice(0, MAX_NAMED_CUTS).map(({ at, beat }) => {
    const side = at > beat ? 'late' : 'early';
    return `${musicSeconds(at)}s is ${musicSeconds(Math.abs(at - beat))}s ${side} (beat ${musicSeconds(beat)}s)`;
  });
  const rest = off.length - named.length;
  if (rest > 0) named.push(`…and ${String(rest)} more`);
  return (
    ` · picture cuts on a beat: ${String(cuts.length - off.length)} of ${String(cuts.length)}` +
    (named.length === 0 ? '' : `; ${named.join(', ')}`)
  );
}

/**
 * How the picture cuts sit on the beat after an edit, or `''` when the edit did not change that
 * or there is no steady music the run has mapped.
 *
 * @param before - The working copy the edit was applied to.
 * @param after - The working copy the edit produced.
 * @param evidence - What this run has measured; nothing is analysed here.
 */
export function beatNote(
  before: Project,
  after: Project,
  evidence: readonly EvidenceEntry[],
): string {
  const tracks = steadyTracks(evidence);
  if (tracks.length === 0) return '';
  const now = describeCuts(cutsOnMusic(after, tracks));
  return now === describeCuts(cutsOnMusic(before, tracks)) ? '' : now;
}
