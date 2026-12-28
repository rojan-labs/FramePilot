/**
 * @framepilot/ai-sdk/kernel/background-note: a copy of a cut-out's own shot went behind the
 * cut-out, on another track than the call named.
 *
 * WHY: such a copy can only be the background, so `add_clip` puts it there instead of refusing
 * (ADR 0180, amended 2026-12-28). The placement note lists where it landed; this says why that is
 * not the track asked for, so the run neither moves it back nor adds it again. Model-facing only.
 */
import type { AnyOperation } from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { cutOutOfSameFrames } from '../domain-tools/timeline.js';

/**
 * The backgrounds a call placed on another track than it named.
 *
 * @param call - The call as the model wrote it.
 * @param operations - What it did.
 * @param before - The working copy it was applied to.
 * @returns A ` · placed as background: …` suffix for the result note, or `''`.
 */
export function backgroundNote(
  call: { readonly name: string; readonly arguments: unknown },
  operations: readonly AnyOperation[],
  before: Project,
): string {
  if (call.name !== 'add_clip' && call.name !== 'add_clips') return '';
  const asked = (call.arguments as { trackId?: unknown }).trackId;
  const lines = operations.flatMap((op) => {
    if (op.type !== 'add_clip' || op.trackId === asked || op.clipId === undefined) return [];
    const cutOut = cutOutOfSameFrames(before, op);
    if (cutOut === undefined) return [];
    return [`${op.clipId} is on ${op.trackId}, behind the cut-out ${cutOut.clip.id}`];
  });
  if (lines.length === 0) return '';
  return (
    ` · placed as background: ${lines.join('; ')}. ${String(asked)} could not show it there; ` +
    'use the ids given here.'
  );
}
