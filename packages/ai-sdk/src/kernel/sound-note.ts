/**
 * @framepilot/ai-sdk/kernel/sound-note — what an edit to the sound left SET.
 *
 * The audio twin of `placement-note.ts`: the answer to "what did that do" rides on the result
 * instead of costing a read. "Adjusted audio interview_jeb.mp4 (5 clips)" says a call landed and
 * not what the clips now play at, so one interview run (2026-12-24) set the voice chain fourteen
 * times and measured the mix twelve, each move made blind; and three reel runs told the editor
 * the music had no fade-out seconds after authoring one.
 *
 * The whole sound of each touched clip is stated, not only the argument of the call: a level
 * change keeps the fades and the duck that were there, and that is worth reading too. The words
 * are `clip-treatments.ts`'s, so this and the standing timeline view cannot disagree. Model-facing
 * only; the editor's card keeps its sentence.
 */
import type { AnyOperation } from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import {
  SOUND_FACET_KEYS,
  facetWords,
  soundFacets,
  trackState,
  type SoundFacet,
} from '../clip-treatments.js';
import { SETTING_NOTE_MAX_CLIPS, someClipIds } from '../clip-id-list.js';
import { PLACEMENT_NOTE_MAX_CLIPS } from './placement-note.js';

type Track = Project['timeline']['tracks'][number];
type Clip = Track['clips'][number];

const NO_FLAGS = 'no flags';

function clipsById(project: Project): Map<string, { clip: Clip; track: Track }> {
  return new Map(
    project.timeline.tracks.flatMap((track) =>
      track.clips.map((clip) => [clip.id, { clip, track }] as const),
    ),
  );
}

/** A setting that is no longer there, named with the value it had. */
const removedWords = (facet: SoundFacet): string =>
  facet.value === '' ? `no longer ${facet.label}` : `no ${facet.label} (was ${facet.value})`;

/** A clip's whole sound, each changed setting followed by the value it replaced. */
function soundState(clip: Clip, previous: Clip | undefined): string {
  const was = new Map(
    (previous === undefined ? [] : soundFacets(previous)).map((facet) => [facet.key, facet]),
  );
  const worded = new Map(
    [...was.values()].map((facet) => [facet.key, removedWords(facet)] as const),
  );
  // Level and fades are stated even at their default: "no fades" is the fact a run got wrong.
  worded.set('gain', `gain 0 dB${was.has('gain') ? ` (was ${was.get('gain')!.value})` : ''}`);
  for (const facet of soundFacets(clip)) {
    const old = was.get(facet.key);
    const replaced = old !== undefined && old.value !== facet.value;
    worded.set(facet.key, `${facetWords(facet)}${replaced ? ` (was ${old.value})` : ''}`);
  }
  if (!worded.has('fadeIn') && !worded.has('fadeOut')) worded.set('fadeOut', 'no fades');
  return SOUND_FACET_KEYS.flatMap((key) => worded.get(key) ?? []).join(', ');
}

/** Clips on one track that ended with the same sound. */
interface SoundGroup {
  readonly track: Track;
  readonly state: string;
  readonly clipIds: string[];
}

function groupWords({ track, state, clipIds }: SoundGroup): string {
  const where = `on ${track.id}${track.muted === true ? ' (track muted)' : ''}`;
  if (clipIds.length > 1 && clipIds.length === track.clips.length) {
    return `all ${String(clipIds.length)} clips ${where}: ${state}`;
  }
  if (clipIds.length <= SETTING_NOTE_MAX_CLIPS) return `${clipIds.join(', ')} ${where}: ${state}`;
  const count = `${String(clipIds.length)} of ${String(track.clips.length)} clips`;
  return `${count} ${where} (${someClipIds(clipIds)}): ${state}`;
}

function clipSoundNote(ops: readonly AnyOperation[], before: Project, after: Project): string {
  const was = clipsById(before);
  const now = clipsById(after);
  const adjusted = new Set(ops.flatMap((op) => (op.type === 'adjust_audio' ? [op.clipId] : [])));
  const groups = new Map<string, SoundGroup>();
  for (const id of adjusted) {
    const found = now.get(id);
    if (found === undefined) continue;
    const state = soundState(found.clip, was.get(id)?.clip);
    const key = `${found.track.id}\n${state}`;
    const group = groups.get(key) ?? { track: found.track, state, clipIds: [] };
    group.clipIds.push(id);
    groups.set(key, group);
  }
  const lines = [...groups.values()].map(groupWords);
  if (lines.length === 0) return '';
  const rest = lines.length - PLACEMENT_NOTE_MAX_CLIPS;
  const shown = lines.slice(0, PLACEMENT_NOTE_MAX_CLIPS).join('; ');
  return ` · sound now: ${shown}${rest > 0 ? `; …and ${String(rest)} more` : ''}`;
}

function trackFlagNote(ops: readonly AnyOperation[], before: Project, after: Project): string {
  const ids = new Set(ops.flatMap((op) => (op.type === 'set_track_flags' ? [op.trackId] : [])));
  const stateIn = (project: Project, id: string): string | undefined => {
    const track = project.timeline.tracks.find((candidate) => candidate.id === id);
    return track === undefined ? undefined : trackState(track) || NO_FLAGS;
  };
  const lines = [...ids].flatMap((id) => {
    const now = stateIn(after, id);
    if (now === undefined) return [];
    const was = stateIn(before, id);
    return [`${id} ${now}${was === undefined || was === now ? '' : ` (was ${was})`}`];
  });
  return lines.length === 0 ? '' : ` · track now: ${lines.join('; ')}`;
}

/**
 * What the clips and tracks an edit to the sound named are now set to, or `''` for an edit that
 * names none. When the edit changed nothing, that is what they already hold.
 *
 * @param ops - The normalized operations the patch applied.
 * @param before - The working copy the patch was applied to.
 * @param after - The working copy the patch produced.
 * @returns A ` · sound now: …` and/or ` · track now: …` suffix for the result note.
 */
export function soundNote(ops: readonly AnyOperation[], before: Project, after: Project): string {
  return clipSoundNote(ops, before, after) + trackFlagNote(ops, before, after);
}
