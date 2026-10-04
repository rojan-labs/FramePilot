/**
 * Lane names — `V1`, `A2`, `T1`, `C1`, `FX1` — the one rule for what a track is called.
 *
 * WHY it lives here and not in the timeline component: a lane name is what an editor says
 * ("mute A2", "put it on V1"), so everything that names a track to them has to agree. The
 * timeline header derived these in `apps/web-editor`, while the assistant's sidebar named
 * the same track "Video 1" from its advisory type — two names for one lane, and the
 * assistant's was the one that appeared nowhere on screen (ADR 0200 follow-up PA-F1).
 *
 * Numbering is per prefix, in display order (top first), from 1. It does not follow a
 * broadcast NLE's bottom-up video numbering: layer 0 renders at the top here, so bottom-up
 * would put `V1` under the lane the editor just added.
 */
import type { Track } from '@framepilot/timeline-schema';
import { clipRenderKind, type ClipRenderKind } from './synthetic-assets.js';

/** The lane-name prefix for each clip kind an ordinary lane can hold. */
const KIND_PREFIX: Record<string, string> = {
  video: 'V',
  image: 'V',
  audio: 'A',
  text: 'T',
  caption: 'C',
};

/** The prefix for an adjustment lane, which holds effect layers rather than clips. */
const EFFECT_PREFIX = 'FX';

/** Fallback prefix for a lane whose kind could not be resolved. */
const UNKNOWN_PREFIX = 'L';

/** What an empty lane's advisory type implies it will hold. */
export const ADVISORY_LANE_KIND: Record<Exclude<Track['type'], 'effect'>, ClipRenderKind> = {
  video: 'video',
  audio: 'audio',
  overlay: 'text',
  caption: 'caption',
};

/**
 * The prevailing kind of a lane's clips, by count (a tie goes to the kind seen first), or
 * `null` for an empty lane.
 *
 * @param track - The lane.
 * @param assetKindOf - The media kind of an asset id (`undefined` when unknown).
 */
export function laneKind(
  track: Track,
  assetKindOf: (assetId: string) => string | null | undefined,
): ClipRenderKind | null {
  const counts = new Map<ClipRenderKind, number>();
  for (const clip of track.clips) {
    const kind = clipRenderKind(clip.assetId, assetKindOf(clip.assetId));
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  let best: ClipRenderKind | null = null;
  let bestCount = 0;
  for (const [kind, count] of counts) {
    if (count > bestCount) {
      best = kind;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Name every lane in `tracks`, keyed by track id.
 *
 * @param tracks - Lanes in display order (top first).
 * @param kindOf - The lane's kind, or `null`/`undefined` when it cannot be resolved. An
 *   `effect` lane is named without consulting this.
 * @returns A map from track id to its short name (`V1`, `A2`, …).
 */
export function laneNames(
  tracks: readonly Track[],
  kindOf: (track: Track) => string | null | undefined,
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  const names = new Map<string, string>();
  for (const track of tracks) {
    const prefix =
      track.type === 'effect'
        ? EFFECT_PREFIX
        : (KIND_PREFIX[kindOf(track) ?? ''] ?? UNKNOWN_PREFIX);
    const next = (counts.get(prefix) ?? 0) + 1;
    counts.set(prefix, next);
    names.set(track.id, `${prefix}${next}`);
  }
  return names;
}

/**
 * The names the timeline shows: each lane by what it holds, or by what its advisory type
 * implies while it is still empty.
 *
 * @param tracks - Lanes in display order (top first).
 * @param assetKindOf - The media kind of an asset id.
 */
export function timelineLaneNames(
  tracks: readonly Track[],
  assetKindOf: (assetId: string) => string | null | undefined,
): ReadonlyMap<string, string> {
  return laneNames(tracks, (track) =>
    track.type === 'effect'
      ? undefined
      : (laneKind(track, assetKindOf) ?? ADVISORY_LANE_KIND[track.type]),
  );
}
