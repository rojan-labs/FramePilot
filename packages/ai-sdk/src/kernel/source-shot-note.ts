/**
 * @framepilot/ai-sdk/kernel/source-shot-note: an edit left a few frames of another source shot
 * at the edge of a clip.
 *
 * WHY: an in-point moved back two frames crossed a cut inside the film, so the clip opened on
 * the shot before it, and nothing in the result said so. The result names the frames and the
 * source second of the cut, so the next call can fix it. It is a fact and never a gate
 * (ADR 0199). Only what this edit introduced is said: the standing findings carry the rest.
 */
import type { Project } from '@framepilot/timeline-schema';
import { readScreen, strayShotFrames, strayShotWords, type StrayShot } from '../screen-defects.js';
import type { SourceCuts } from '../source-shots.js';

/** Clips named before the rest become a count. */
const MAX_NAMED = 6;

/**
 * The stray source frames an edit introduced.
 *
 * @param before - The working copy the edit was applied to.
 * @param after - The working copy it produced.
 * @param cuts - Where each measured source cuts.
 * @returns A ` · source shots: …` suffix for the result note, or `''`.
 */
export function sourceShotNote(
  before: Project,
  after: Project,
  cuts: SourceCuts | undefined,
): string {
  if (cuts === undefined) return '';
  const strays = strayShotFrames(readScreen(after, after.fps), cuts);
  if (strays.length === 0) return '';
  const wordsOf = (stray: StrayShot): string => `${stray.clipId} ${strayShotWords(stray)}`;
  const already = new Set(strayShotFrames(readScreen(before, before.fps), cuts).map(wordsOf));
  const added = strays.map(wordsOf).filter((words) => !already.has(words));
  if (added.length === 0) return '';
  const rest = added.length - MAX_NAMED;
  return ` · source shots: ${added.slice(0, MAX_NAMED).join('; ')}${rest > 0 ? `; …and ${String(rest)} more` : ''}`;
}
