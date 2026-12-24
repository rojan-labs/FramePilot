/**
 * @framepilot/ai-sdk/kernel/grade-note — what an edit to a corrected shot's colour left on it.
 *
 * The colour twin of `sound-note.ts`. A shot can hold a base grade and several masked corrections
 * over it (#159), and "Added mask, Applied color grade" does not say which is which, what order
 * they draw in, or that a removed mask took its darkening with it. The note states the stack that
 * resulted, with the mask id each correction is changed by, so the next step needs no read.
 *
 * Only shots that have a masked correction, or just lost their last one, are worded: a plain
 * grade's result does not move by a byte. Model-facing only; the editor's card keeps its sentence.
 */
import { maskedCorrections, primaryGrades, type AnyOperation } from '@framepilot/editor-core';
import { masksOf, type Clip, type Effect, type Project } from '@framepilot/timeline-schema';
import { gradeParamWords } from '../clip-treatments.js';
import { PLACEMENT_NOTE_MAX_CLIPS } from './placement-note.js';

const clipIn = (project: Project, clipId: string): Clip | undefined =>
  project.timeline.tracks.flatMap((track) => track.clips).find((clip) => clip.id === clipId);

/** `"Sky" mask_2 (exposure -0.6)`: each mask that limits the correction, then what it does. */
function correctionWords(clip: Clip, correction: Effect): string {
  const masks = masksOf(clip)
    .filter(({ target }) => target.kind === 'effect' && target.effectId === correction.id)
    .map((mask) => `${mask.name === '' ? '' : `"${mask.name}" `}${mask.id}`);
  return `${masks.join(' + ')} (${gradeParamWords(correction)})`;
}

/** The clip's whole colour stack in drawing order. */
function gradeState(clip: Clip): string {
  const primaries = primaryGrades(clip);
  const base =
    primaries.length === 0
      ? 'no base grade'
      : `base grade (${primaries.map(gradeParamWords).join(' + ')})`;
  const corrections = maskedCorrections(clip);
  if (corrections.length === 0) return `${base}, no masked corrections left`;
  const words = corrections.map((correction) => correctionWords(clip, correction)).join(', ');
  const count = `${String(corrections.length)} masked correction${
    corrections.length === 1 ? '' : 's in order'
  }`;
  return `${base}, then ${count}: ${words}`;
}

/**
 * The colour now on each corrected shot an edit changed, or `''` when it changed none.
 *
 * @param ops - The operations the patch applied.
 * @param before - The working copy the patch was applied to.
 * @param after - The working copy the patch produced.
 * @returns A ` · colour now: …` suffix for the result note.
 */
export function gradeNote(ops: readonly AnyOperation[], before: Project, after: Project): string {
  const touched = new Set(ops.flatMap((op) => ('clipId' in op && op.clipId ? [op.clipId] : [])));
  const lines = [...touched].flatMap((clipId) => {
    const now = clipIn(after, clipId);
    if (now === undefined) return [];
    const was = clipIn(before, clipId);
    const corrected =
      maskedCorrections(now).length > 0 || (was !== undefined && maskedCorrections(was).length > 0);
    const state = gradeState(now);
    if (!corrected || (was !== undefined && gradeState(was) === state)) return [];
    return [`${clipId} ${state}`];
  });
  if (lines.length === 0) return '';
  const rest = lines.length - PLACEMENT_NOTE_MAX_CLIPS;
  const shown = lines.slice(0, PLACEMENT_NOTE_MAX_CLIPS).join('; ');
  return ` · colour now: ${shown}${rest > 0 ? `; …and ${String(rest)} more` : ''}`;
}
