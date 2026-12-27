/**
 * @framepilot/ai-sdk/kernel/replace-note — what a shot kept when its footage was swapped.
 *
 * A replace edit carries the old shot's treatment onto a picture it was not made for (PE11). A
 * grade or a speed usually still fits; a crop or a mask was placed by looking at the old footage
 * and may not. No rule can tell which, so the result says what was kept, what went and what is
 * heard now, in the words `get_clips` uses, and the run judges it by looking. Model-facing only.
 */
import {
  assetHasSound,
  clipIsAudible,
  maskFollowsFootage,
  type AnyOperation,
} from '@framepilot/editor-core';
import {
  masksOf,
  type Asset,
  type Clip,
  type Project,
  type Track,
} from '@framepilot/timeline-schema';
import {
  TREATMENT_SEPARATOR,
  clipTreatments,
  facetWords,
  soundFacets,
} from '../clip-treatments.js';
import { maskSummaryFor } from '../masking/mask-row-facts.js';

interface Placed {
  readonly clip: Clip;
  readonly track: Track;
  readonly asset: Asset | undefined;
}

function placedIn(project: Project, clipId: string): Placed | undefined {
  for (const track of project.timeline.tracks) {
    const clip = track.clips.find((candidate) => candidate.id === clipId);
    if (clip === undefined) continue;
    return { clip, track, asset: project.assets.find((asset) => asset.id === clip.assetId) };
  }
  return undefined;
}

/** Animated on a clip, these place the picture in the frame. */
const FRAMING_PROPERTIES: ReadonlySet<string> = new Set(['x', 'y', 'scale']);

/** What on the shot was placed by looking at the old picture, or `''`. */
function placedByEye(clip: Clip): string {
  return [
    ...(clip.crop === undefined ? [] : ['crop']),
    ...(clip.keyframes.some(({ property }) => FRAMING_PROPERTIES.has(property))
      ? ['movement']
      : []),
    ...(masksOf(clip).length === 0 ? [] : ['masks']),
  ].join(' and ');
}

function keptWords(clip: Clip): string {
  const sound = new Set(soundFacets(clip).map(facetWords));
  const masks = maskSummaryFor(clip);
  const kept = [
    ...clipTreatments(clip).filter((words) => !sound.has(words)),
    ...(masks === undefined ? [] : [`masks: ${masks}`]),
  ];
  return kept.length === 0
    ? 'nothing (the old shot was untreated)'
    : kept.join(TREATMENT_SEPARATOR);
}

function removedWords(was: Clip, now: Clip): string {
  const gone = masksOf(was).filter(maskFollowsFootage);
  if (gone.length === 0) return '';
  const effects = was.effects
    .filter(({ id }) => !now.effects.some((effect) => effect.id === id))
    .map(({ type }) => type.replace(/_/g, ' '));
  return (
    ` Removed, because it traced the old picture: ${maskSummaryFor({ masks: gone })!}` +
    `${effects.length === 0 ? '' : `, with the ${effects.join(' and ')} it limited`}.`
  );
}

const isHeard = ({ clip, track, asset }: Placed): boolean =>
  clipIsAudible(track, clip) &&
  !(track.hidden === true && track.type !== 'audio') &&
  (asset === undefined || assetHasSound(asset) !== false);

/** Audio-track clips that play the old file under the shot: sound that was detached from it. */
function detachedSound(project: Project, { clip }: Placed): readonly string[] {
  return project.timeline.tracks
    .filter(({ type }) => type === 'audio')
    .flatMap(({ clips }) => clips)
    .filter(
      (other) =>
        other.id !== clip.id &&
        other.assetId === clip.assetId &&
        other.start < clip.end &&
        other.end > clip.start,
    )
    .map(({ id }) => id);
}

function soundWords(project: Project, was: Placed, now: Placed): string {
  const settings = soundFacets(now.clip).map(facetWords).join(', ');
  const detached = detachedSound(project, was);
  const under =
    detached.length === 0
      ? ''
      : ` ${detached.join(', ')} still play${detached.length === 1 ? 's' : ''} ${was.clip.assetId}'s sound.`;
  if (!isHeard(was)) {
    return ` Sound: none, as before${settings === '' ? '' : ` (${settings})`}.${under}`;
  }
  const lost = `${was.clip.assetId}'s own sound is no longer heard here`;
  const heard = isHeard(now)
    ? `${now.clip.assetId}'s own sound plays instead${settings === '' ? '' : ` (${settings})`}`
    : `${now.clip.assetId} has none`;
  return (
    ` Sound: ${lost}; ${heard}. To keep the old sound, put ${was.clip.assetId} on an audio track ` +
    `from source ${String(was.clip.sourceStart)}s and mute ${now.clip.id}.${under}`
  );
}

/**
 * What each shot whose footage an edit swapped kept, lost and now sounds like, or `''`.
 *
 * Reading the same file from another second is not a swap: the placement note already says where
 * the shot reads from, and everything on it was made for that file.
 *
 * @param ops - The operations the patch applied.
 * @param before - The working copy the patch was applied to.
 * @param after - The working copy the patch produced.
 */
export function replaceNote(ops: readonly AnyOperation[], before: Project, after: Project): string {
  return ops
    .flatMap((op) => {
      if (op.type !== 'set_clip_media') return [];
      const was = placedIn(before, op.clipId);
      const now = placedIn(after, op.clipId);
      if (was === undefined || now === undefined) return [];
      if (was.clip.assetId === now.clip.assetId) return [];
      const reshaped =
        JSON.stringify(was.clip.crop) === JSON.stringify(now.clip.crop)
          ? ''
          : ' The new file has another shape, so the crop was refitted to the same window on screen.';
      const byEye = placedByEye(now.clip);
      return [
        ` · replaced: ${op.clipId} shows ${now.clip.assetId} in place of ${was.clip.assetId}. ` +
          `Kept: ${keptWords(now.clip)}.${reshaped}${removedWords(was.clip, now.clip)}` +
          (byEye === ''
            ? ''
            : ` The ${byEye} ${byEye === 'crop' || byEye === 'movement' ? 'was' : 'were'} placed for the old picture: look at the shot.`) +
          soundWords(before, was, now),
      ];
    })
    .join('');
}
