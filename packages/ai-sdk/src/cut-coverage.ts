/**
 * @framepilot/ai-sdk/cut-coverage — which shots of the cut the run has looked at, as the cut
 * stands now.
 *
 * WHY: "you looked at the cut" said nothing about how much of it. Three real runs (2026-12-24)
 * looked once, saw 12 of 14 shots, and handed over endings nobody had seen, because any look
 * at all cleared the briefing's line.
 *
 * A look is remembered as the shots it showed, each by a digest of everything drawn in it. The
 * cut is measured against those digests, so nothing has to be told that an edit happened: a
 * shot whose crop, caption or layer changed no longer matches, a shot that only moved along
 * the timeline still does, and an undo or a refused patch puts the match back.
 */
import type { Project } from '@framepilot/timeline-schema';
import { pictureChanges, type PictureOnScreen } from './domain-tools/picture-layers.js';
import { stableDigest } from './stable-key.js';

type Track = Project['timeline']['tracks'][number];
type Clip = Track['clips'][number];

/** How much of the cut the looks so far have shown. A shot is a {@link pictureChanges} entry. */
export interface CutCoverage {
  readonly shots: number;
  readonly seen: number;
  /** Where the unseen shots are, neighbours joined, in time order. */
  readonly unseen: readonly { readonly start: number; readonly end: number }[];
}

/** The one effect on a picture clip that is heard and not seen (`editor-core` `set_audio_gain`). */
const SOUND_EFFECT = 'audio_gain';

/** The engine reports a tile's time to the millisecond, so a time that close is the same one. */
const TIME_TOLERANCE_SECONDS = 0.001;

const milliseconds = (seconds: number): number => Math.round(seconds * 1000);

/**
 * The digests of the shots that a look at these moments showed.
 *
 * @param project - The edit as it was when the pictures were rendered.
 * @param timelineSeconds - The moments shown. One on a cut shows the shot that starts there.
 */
export function shotsShownAt(
  project: Project,
  timelineSeconds: readonly number[],
): readonly string[] {
  const shots = pictureChanges(project);
  const shown = new Set(
    timelineSeconds.flatMap(
      (at) => shots.find((shot) => at + TIME_TOLERANCE_SECONDS < shot.end) ?? shots.at(-1) ?? [],
    ),
  );
  const digest = shotDigester(project);
  return [...new Set([...shown].map(digest))];
}

/**
 * Measure the looks taken so far against the cut as it now stands.
 *
 * @param project - The edit now.
 * @param seen - Every digest {@link shotsShownAt} returned this run.
 */
export function cutCoverage(project: Project, seen: readonly string[]): CutCoverage {
  const shots = pictureChanges(project);
  const known = new Set(seen);
  const digest = shotDigester(project);
  const missing = shots.filter((shot) => !known.has(digest(shot)));
  const unseen: { start: number; end: number }[] = [];
  for (const { start, end } of missing) {
    const last = unseen.at(-1);
    if (last?.end === start) last.end = end;
    else unseen.push({ start, end });
  }
  return { shots: shots.length, seen: shots.length - missing.length, unseen };
}

/**
 * A function giving the digest of everything drawn during one shot.
 *
 * It takes in every clip, caption and effect layer on screen at any point of the shot, whole,
 * placed relative to the shot's start. That errs one way only: trimming the far end of a long
 * take makes each shot that take appears in unseen, and nothing that changed passes as seen.
 */
function shotDigester(project: Project): (shot: PictureOnScreen) => string {
  const { fps, resolution, assets, timeline } = project;
  const pathOf = new Map(assets.map((asset) => [asset.id, asset.path]));
  const tracks = timeline.tracks.filter((track) => track.type !== 'audio');
  // A clip can be on screen in many shots and its masks and keyframes can be long.
  const content = new Map<object, string>();
  const contentOf = (item: object, drawn: () => unknown): string => {
    const known = content.get(item) ?? stableDigest(JSON.stringify(drawn()));
    content.set(item, known);
    return known;
  };
  const clipDrawn = (clip: Clip, track: Track): unknown => {
    const { start: _start, end: _end, trackId: _trackId, ...rest } = clip;
    return {
      ...rest,
      // A clip built by hand (tests, an older caller) can lack the list; that is no effects.
      effects: (clip.effects ?? []).filter((effect) => effect.type !== SOUND_EFFECT),
      path: pathOf.get(clip.assetId),
      // A caption with no text of its own draws the project's transcript.
      ...(track.type === 'caption' && clip.captionCue === undefined
        ? { transcript: project.transcript }
        : {}),
    };
  };
  return (shot) => {
    const length = milliseconds(shot.end - shot.start);
    /** Where it sits in the shot, or `undefined` when it is not on screen during it. */
    const placed = (item: { readonly start: number; readonly end: number }): string | undefined => {
      // Compared in milliseconds: a ripple leaves float noise where two clips meet, and a
      // neighbour must not count as on screen because of it.
      const from = milliseconds(item.start - shot.start);
      const to = milliseconds(item.end - shot.start);
      return from < length && to > 0 ? `${String(from)},${String(to)}` : undefined;
    };
    const layers = tracks.map((track) => [
      track.type,
      track.hidden === true,
      track.captionStyle,
      track.clips.flatMap((clip) => {
        const at = placed(clip);
        return at === undefined ? [] : [[at, contentOf(clip, () => clipDrawn(clip, track))]];
      }),
      (track.effectLayers ?? []).flatMap((layer) => {
        const { start: _start, end: _end, ...drawn } = layer;
        const at = placed(layer);
        return at === undefined ? [] : [[at, contentOf(layer, () => drawn)]];
      }),
    ]);
    return stableDigest(JSON.stringify([fps, resolution, length, layers]));
  };
}
