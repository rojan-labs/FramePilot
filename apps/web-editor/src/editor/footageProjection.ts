/**
 * Projection between a footage asset's SOURCE seconds and the timeline (plan FI5.1a).
 *
 * WHY: footage understanding is asset-native — chapters carry each clip's own source
 * seconds, so the map reflects the footage rather than the current edit (a trimmed or
 * unplaced asset still shows its full structure). But once a clip IS on the timeline,
 * the panel wants to act on it: click a chapter to seek the playhead there, and light
 * up the chapter the playhead is currently inside. Those need the mapping between the
 * two time spaces, computed against the LIVE timeline — the "reference during edit"
 * behavior, kept out of the engine (which stays asset-only).
 *
 * Linear within a clip, so a speed-ramped clip (timeline extent ≠ source extent) maps
 * correctly through its own `[start,end]` ↔ `[sourceStart,sourceEnd]`. The FIRST clip
 * that windows the time wins (a source moment placed twice seeks to its first use).
 */
import type { Clip, Timeline } from '@framepilot/timeline-schema';

/** A point in an asset's own source time — what a footage-map chapter/highlight uses. */
export interface SourcePoint {
  readonly assetId: string;
  /** Seconds into the source asset. */
  readonly sourceSeconds: number;
}

/**
 * Timeline seconds for a source moment of `assetId`, or `undefined` when that asset is
 * not on the timeline (or the moment falls outside every placed range). `undefined`
 * means "not placed" — the caller disables seeking rather than jumping somewhere wrong.
 */
export function sourceToTimeline(point: SourcePoint, timeline: Timeline): number | undefined {
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (clip.assetId !== point.assetId) continue;
      const { sourceStart, sourceEnd, start, end } = clip;
      if (point.sourceSeconds < sourceStart || point.sourceSeconds >= sourceEnd) continue;
      const srcLen = sourceEnd - sourceStart;
      if (srcLen <= 0) continue;
      const frac = (point.sourceSeconds - sourceStart) / srcLen;
      return start + frac * (end - start);
    }
  }
  return undefined;
}

/**
 * The source moment under the timeline `playhead`, or `undefined` when no clip covers
 * it. Used to light up the chapter the edit is currently sitting inside. The first
 * covering clip wins (overlapping tracks resolve to the topmost declared).
 */
export function timelineToSource(playhead: number, timeline: Timeline): SourcePoint | undefined {
  for (const track of timeline.tracks) {
    const covering = track.clips.find((clip) => covers(clip, playhead));
    if (covering) return sourcePointIn(covering, playhead);
  }
  return undefined;
}

const covers = (clip: Clip, time: number): boolean => time >= clip.start && time < clip.end;

const sourcePointIn = (clip: Clip, time: number): SourcePoint => ({
  assetId: clip.assetId,
  sourceSeconds:
    clip.sourceStart +
    ((time - clip.start) / (clip.end - clip.start)) * (clip.sourceEnd - clip.sourceStart),
});

/**
 * {@link timelineToSource} for many times against one timeline: a binary search per track
 * instead of a walk over every clip. Asking it for each word of an hour's transcript was the
 * largest single cost of an edit.
 */
export function sourceLookup(timeline: Timeline): (time: number) => SourcePoint | undefined {
  const lanes = timeline.tracks.map((track) => {
    const clips = track.clips
      .filter((clip) => clip.end > clip.start)
      .sort((a, b) => a.start - b.start);
    const overlapping = clips.some((clip, i) => i > 0 && clip.start < clips[i - 1]!.end);
    return { clips, declared: overlapping ? track.clips : null };
  });
  return (time) => {
    for (const { clips, declared } of lanes) {
      const covering = declared
        ? declared.find((clip) => covers(clip, time))
        : lastStartingBy(clips, time);
      if (covering && covers(covering, time)) return sourcePointIn(covering, time);
    }
    return undefined;
  };
}

/** The last of `clips` (sorted by start) that has started by `time`. */
function lastStartingBy(clips: readonly Clip[], time: number): Clip | undefined {
  let low = 0;
  let high = clips.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (clips[middle]!.start <= time) low = middle + 1;
    else high = middle;
  }
  return clips[low - 1];
}
