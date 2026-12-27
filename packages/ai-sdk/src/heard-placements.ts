/**
 * @framepilot/ai-sdk/heard-placements — where a recording is heard, and what is cut with it.
 *
 * A cut in speech is found in the clip that is heard and has to be taken out of every track in
 * step with it. Once a shot's sound is on its own track (ADR 0216) the two reach over different
 * seconds: a J cut's line starts under the shot before, where its own picture is not playing yet.
 * Looking in both clips missed the picture there, and cut the picture for words nobody hears.
 */
import { clipIsAudible, clipRenderKind } from '@framepilot/editor-core';
import type { Clip, Project, Track } from '@framepilot/timeline-schema';

const STEP_EPSILON = 1e-3;

/** One clip of a recording, and the clips on other tracks that play it in step. */
export interface HeardPlacement {
  readonly clip: Clip;
  readonly track: Track;
  /** The clips to cut at the same moment, one per track, this one included. */
  readonly inStep: readonly Clip[];
}

/** Where the source sits on the timeline: two clips with one offset play the same moment. */
const offsetOf = (clip: Clip): number => clip.start - clip.sourceStart;

function isHeard(project: Project, { clip, track }: { clip: Clip; track: Track }): boolean {
  if (!clipIsAudible(track, clip)) return false;
  const kind = project.assets.find((asset) => asset.id === clip.assetId)?.kind;
  return track.hidden !== true || clipRenderKind(clip.assetId, kind, track.type) === 'audio';
}

/**
 * The clips of each recording that are heard. A recording heard nowhere is looked for in every
 * clip that plays it, since asking to tighten it is asking about those.
 *
 * @param project - The project as it stands.
 * @param trackId - Cut only this track; the recording is still read where it is heard.
 */
export function heardPlacements(project: Project, trackId?: string): readonly HeardPlacement[] {
  const all = project.timeline.tracks.flatMap((track) =>
    track.clips.map((clip) => ({ clip, track })),
  );
  const heard = all.filter((placement) => isHeard(project, placement));
  const heardAssets = new Set(heard.map(({ clip }) => clip.assetId));
  return [...heard, ...all.filter(({ clip }) => !heardAssets.has(clip.assetId))].flatMap(
    ({ clip, track }) => {
      const partners = project.timeline.tracks.flatMap((other) => {
        if (other.id === track.id) return [clip];
        const twin = other.clips.find(
          (candidate) =>
            candidate.assetId === clip.assetId &&
            (candidate.speed ?? 1) === (clip.speed ?? 1) &&
            Math.abs(offsetOf(candidate) - offsetOf(clip)) < STEP_EPSILON,
        );
        return twin === undefined ? [] : [twin];
      });
      const inStep = partners.filter((c) => trackId === undefined || c.trackId === trackId);
      return inStep.length === 0 ? [] : [{ clip, track, inStep }];
    },
  );
}
