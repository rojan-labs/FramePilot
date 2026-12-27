/**
 * Taking a shot's sound off its picture (ADR 0216): the sound goes to a clip of the same file on an
 * audio track, in sync, with the shot's level, fades and processing, and the picture is muted.
 *
 * With the sound on its own clip either edge of it can move, which is what a J or L cut is.
 */
import type { Asset, Clip, Timeline, Track } from '@framepilot/timeline-schema';
import { laneWithRoomFor, nextNamedLaneId } from './lane-placement.js';
import { adjustAudioKeeping, copyMixTo } from './kept-mix.js';
import type { Operation } from './operations.js';
import { assetHasSound } from './replace-shot.js';
import { hasSpeedRamp } from './speed-curve.js';
import { clipRenderKind } from './synthetic-assets.js';
import { clipIsAudible } from './timeline-map.js';

/** The operations that separate one shot's sound, and the clip that then carries it. */
export interface SeparatedSound {
  readonly operations: readonly Operation[];
  readonly soundClipId: string;
  readonly trackId: string;
}

/** The sentence that says why `clip` has no sound of its own to separate, or `undefined`. */
export function separationIssue(
  clip: Clip,
  track: Track,
  asset: Asset | undefined,
): string | undefined {
  const name = `Clip "${clip.id}"`;
  if (clipRenderKind(clip.assetId, asset?.kind, track.type) !== 'video') {
    return track.type === 'audio'
      ? `${name} is on an audio track: it is already sound on its own.`
      : `${name} is not footage, so it has no sound to separate.`;
  }
  if (asset !== undefined && assetHasSound(asset) === false) return `${name} has no sound.`;
  if (clip.speed === 0) return `${name} is a freeze frame, which plays no sound.`;
  if (track.hidden === true || !clipIsAudible(track, clip)) {
    return `${name} is muted or on a muted or hidden track, so no sound of its own is playing. If its sound is already on an audio track, move that clip's edge instead.`;
  }
  return undefined;
}

const newClipId = (timeline: Timeline, base: string): string => {
  const taken = new Set(timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}_${String(n)}`;
  return id;
};

/**
 * A lane for the sound: an audio track of the shots' own sound with the same mix role, never the
 * music's or a narration's, or a new one under the picture tracks.
 */
function soundLane(
  timeline: Timeline,
  assets: readonly Asset[],
  source: Track,
  span: { readonly start: number; readonly end: number },
  preferredTrackId: string | undefined,
): { readonly trackId: string; readonly setup: readonly Operation[] } {
  const footage = new Set(assets.flatMap(({ id, kind }) => (kind === 'video' ? [id] : [])));
  const lane = laneWithRoomFor(
    timeline,
    span.start,
    span.end,
    (track) =>
      track.type === 'audio' &&
      track.locked !== true &&
      track.muted !== true &&
      track.role === source.role &&
      track.clips.every((clip) => footage.has(clip.assetId)),
    preferredTrackId,
  );
  if (lane !== null) return { trackId: lane.id, setup: [] };
  const trackId = nextNamedLaneId(timeline, 'sound');
  const lastPicture = timeline.tracks.map((track) => track.type).lastIndexOf('video');
  return {
    trackId,
    setup: [
      {
        type: 'add_layer',
        layerId: trackId,
        layerType: 'audio',
        atIndex: lastPicture + 1,
        ...(source.role === undefined ? {} : { role: source.role }),
      },
    ],
  };
}

/** The new clip at the shot's speed: placed at 1×, then retimed as the shot was. */
function retime(clip: Clip, soundClipId: string): Operation[] {
  if (hasSpeedRamp(clip)) {
    return [{ type: 'set_clip_speed_ramp', clipId: soundClipId, ramp: clip.speedRamp ?? null }];
  }
  return clip.speed === undefined
    ? []
    : [{ type: 'set_clip_speed', clipId: soundClipId, speed: clip.speed }];
}

/** Every bed that dips under the shot's track dips under its sound's track too. */
function duckUnderSound(timeline: Timeline, source: Track, soundTrackId: string): Operation[] {
  return timeline.tracks.flatMap((track) =>
    track.clips.flatMap((clip) => {
      const under = clip.effects.find(({ type }) => type === 'audio_gain')?.params
        .duckUnderTrackIds;
      if (!Array.isArray(under) || !under.includes(source.id) || under.includes(soundTrackId)) {
        return [];
      }
      return [adjustAudioKeeping(clip, { duckUnderTrackIds: [...under, soundTrackId] })];
    }),
  );
}

/**
 * Separate one shot's sound. Ask {@link separationIssue} first: this assumes there is one.
 *
 * @param timeline - The timeline the operations apply to.
 * @param assets - The media bin.
 * @param shot - The picture clip and its track.
 * @param preferredTrackId - The audio track to use when it has room and suits.
 */
export function separateSoundOperations(
  timeline: Timeline,
  assets: readonly Asset[],
  { clip, track }: { readonly clip: Clip; readonly track: Track },
  preferredTrackId?: string,
): SeparatedSound {
  const retimed = clip.speed !== undefined || hasSpeedRamp(clip);
  const placedEnd = retimed ? clip.start + (clip.sourceEnd - clip.sourceStart) : clip.end;
  const span = { start: clip.start, end: Math.max(clip.end, placedEnd) };
  const { trackId, setup } = soundLane(timeline, assets, track, span, preferredTrackId);
  const soundClipId = newClipId(timeline, `${clip.id}__sound`);
  const mix = copyMixTo(clip, soundClipId);
  return {
    soundClipId,
    trackId,
    operations: [
      ...setup,
      {
        type: 'add_clip',
        trackId,
        assetId: clip.assetId,
        start: clip.start,
        end: placedEnd,
        sourceStart: clip.sourceStart,
        sourceEnd: clip.sourceEnd,
        clipId: soundClipId,
      },
      ...retime(clip, soundClipId),
      ...(mix === undefined ? [] : [mix]),
      adjustAudioKeeping(clip, { muted: true }),
      ...duckUnderSound(timeline, track, trackId),
    ],
  };
}
