/**
 * Which source frames a background removal, or a mask track, is made for (#161).
 *
 * WHY more than the clip shows: a transition carries a shot on past its cut (ADR 0135), so the
 * export and the monitor read frames outside the clip's own window. A cut-out without them can
 * only hold its nearest frame, which is wrong as soon as the subject moves. So every pass covers a
 * HANDLE each side. How much source a transition reads depends on how fast the shot plays there,
 * which is why the handle is worked out from the shot and not fixed.
 *
 * The rate, the under-layers and their source seconds come from the frame plan, the same functions
 * the renderers follow, so the range asked for and the frames read cannot drift apart. Only
 * derived files carry the result (`artifact.coverage`, `frames.json`, `track.json`): the frame
 * proof and the coverage check read those and treat a handle frame like any other.
 */
import { MATTE_HANDLE_SECONDS } from '@framepilot/shared-types';
import { masksOf, type Asset, type Clip, type Project } from '@framepilot/timeline-schema';

import {
  UNDERLAY_HANDLE_SLACK,
  transitionUnderlays,
  underlayRate,
  underlaySourceTime,
  type Underlay,
} from './frame-plan.js';
import { isFreezeFrame } from './speed-curve.js';

/**
 * The transition a handle has room for before anyone adds one, seconds of programme time.
 *
 * The transition menu offers up to 1 s and the assistant's transition policy picks up to 1.2 s.
 * A longer one can only be dragged out by hand, and is covered when the pass runs after it.
 */
export const HANDLE_TRANSITION_SECONDS = 1.2;

/**
 * The slowest common source rate. The project does not carry a source's own rate, and here it only
 * sizes a tolerance: the edge frame sits up to a frame outside the window, which is no lag to see.
 */
const TOLERANCE_FPS = 24;

/** The least source a mask track covers past each end of the clip, for a later trim. */
const TRACK_HANDLE_SECONDS = 2;

/** A half-open range of an asset, in source seconds. */
export interface SourceRange {
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

interface TimelineAndAssets extends Pick<Project, 'timeline'> {
  readonly assets: readonly Asset[];
}

/** Every under-layer that shows `clip` past its own window. */
function underlaysShowing(project: TimelineAndAssets, clip: Clip): readonly Underlay[] {
  const track = project.timeline.tracks.find(({ clips }) =>
    clips.some((candidate) => candidate.id === clip.id),
  );
  if (track === undefined) return [];
  const ordered = [...track.clips].sort((a, b) => a.start - b.start);
  const byId = new Map(ordered.map((entry) => [entry.id, entry]));
  const kinds = new Map(project.assets.map((asset) => [asset.id, asset.kind]));
  return ordered
    .flatMap((entry, position) => transitionUnderlays(entry, track, position, ordered, byId, kinds))
    .filter(({ neighbour }) => neighbour.id === clip.id);
}

const rampSeconds = ({ window }: Underlay): number => window[1] - window[0];

/**
 * The source range a background removal of `clip` covers.
 *
 * A freeze shows one frame for its whole length, so only that frame and {@link
 * MATTE_HANDLE_SECONDS} each side are made: the neighbours steady its edges, and nudging the freeze
 * keeps the cut-out. Everything else is the clip and its handles ({@link sourceRangeWithHandles}).
 */
export function matteSourceRange(project: TimelineAndAssets, clip: Clip): SourceRange {
  const asset = project.assets.find(({ id }) => id === clip.assetId);
  if (asset?.kind === 'image' || !isFreezeFrame(clip)) {
    return sourceRangeWithHandles(project, clip, MATTE_HANDLE_SECONDS);
  }
  return {
    sourceStart: Math.max(0, clip.sourceStart - MATTE_HANDLE_SECONDS),
    sourceEnd: Math.min(
      clip.sourceStart + MATTE_HANDLE_SECONDS,
      Math.max(clip.sourceEnd, asset?.durationSeconds ?? Number.POSITIVE_INFINITY),
    ),
  };
}

/**
 * The source range a pass over `clip` covers: what the clip shows, and a handle each side.
 *
 * Each handle is the longest of: `trimSeconds`, which a later trim can use; the
 * source {@link HANDLE_TRANSITION_SECONDS} of transition would play at the speed the shot has at
 * that cut (never longer than the shot, which no transition is); and the source the transitions it
 * is under now play. Clamped to the ends of the source. A photo is one frame and has no handles.
 */
export function sourceRangeWithHandles(
  project: TimelineAndAssets,
  clip: Clip,
  trimSeconds: number = TRACK_HANDLE_SECONDS,
): SourceRange {
  const asset = project.assets.find(({ id }) => id === clip.assetId);
  if (asset?.kind === 'image') return { sourceStart: clip.sourceStart, sourceEnd: clip.sourceEnd };
  const underlays = underlaysShowing(project, clip);
  const expected = Math.min(HANDLE_TRANSITION_SECONDS, clip.end - clip.start);
  let head = trimSeconds;
  let tail = trimSeconds;
  for (const role of ['in', 'out'] as const) {
    const ramps = underlays.filter((underlay) => underlay.role === role).map(rampSeconds);
    const rate = underlayRate(clip, role);
    const reach = Math.abs(rate) * Math.max(expected, ...ramps) * UNDERLAY_HANDLE_SLACK;
    // `in` carries the shot on past its out-point: later in the source, or earlier in reverse.
    if ((role === 'in') === rate >= 0) tail = Math.max(tail, reach);
    else head = Math.max(head, reach);
  }
  return {
    sourceStart: Math.max(0, clip.sourceStart - head),
    sourceEnd: Math.max(
      clip.sourceEnd,
      Math.min(clip.sourceEnd + tail, asset?.durationSeconds ?? Number.POSITIVE_INFINITY),
    ),
  };
}

/**
 * Whether a transition shows `clip` past the frames its background removal was made for, so the
 * cut-out holds its nearest frame while the picture plays on.
 *
 * True only for a cut-out made before handles covered this shot's speed or this transition's
 * length. The hold is exact while the subject is still, so this is a fact to pass on, not a fault.
 */
export function cutoutHeldUnderTransition(project: TimelineAndAssets, clip: Clip): boolean {
  const asset = project.assets.find(({ id }) => id === clip.assetId);
  if (asset?.kind === 'image') return false;
  const covered = masksOf(clip).flatMap((mask) =>
    mask.kind === 'matte' && mask.enabled ? [mask.artifact.coverage] : [],
  );
  if (covered.length === 0) return false;
  const frame = 1 / TOLERANCE_FPS;
  const duration = asset?.durationSeconds ?? Number.POSITIVE_INFINITY;
  return underlaysShowing(project, clip).some((underlay) => {
    const lastShown = Math.max(0, rampSeconds(underlay) - frame);
    return [0, lastShown].some((local) => {
      const shown = underlaySourceTime(underlay, local, duration, TOLERANCE_FPS);
      return (
        shown !== null &&
        covered.some(
          ({ sourceStart, sourceEnd }) => shown < sourceStart - frame || shown > sourceEnd + frame,
        )
      );
    });
  });
}
