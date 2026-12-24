import type { HistoryEntry, Patch } from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { commonPrefixLength, suffixPrefixOverlap } from './history-overlap.js';

const historyEntries = (history: Project['history']): readonly HistoryEntry[] =>
  (Array.isArray(history) ? history : []) as readonly HistoryEntry[];

const sameEntry = (left: HistoryEntry, right: HistoryEntry): boolean =>
  left.patch.patchId === right.patch.patchId;

const isUserAuthored = (patch: Patch): boolean => patch.createdBy === 'user';

/**
 * Translate one editor-history transition into the exact patches that move the host from
 * the previous applied state to the next one. Forward edits/redo use the recorded patch;
 * undo/time-travel uses recorded inverses newest-first.
 *
 * Two authorship rules, and they are not symmetric:
 *
 * - Forward agent-authored patches are excluded: the durable AI path already committed
 *   them to the host, so re-sending them is at best a replay.
 * - Agent-authored INVERSES are kept. `invertProjectPatch` (editor-core) stamps an inverse
 *   with the original patch's `createdBy`, so undoing an AI edit produces an `'agent'`
 *   patch even though the user is the one who asked for it — and the host was never told.
 *   Filtering those out left the undo with no durable path of its own: it relied on the
 *   debounced full-project autosave, which the very next edit cancelled, so the host went
 *   on applying edits to a document that still contained the AI change.
 */
export function manualPatchesForHistoryTransition(
  previousHistory: Project['history'],
  nextHistory: Project['history'],
): readonly Patch[] {
  const previous = historyEntries(previousHistory);
  const next = historyEntries(nextHistory);
  if (previous === next) return [];
  // An absent history is UNKNOWN, not "reverted". Projects that never carried history
  // reach this function — the AI-facing copy is built with `history: []` on purpose — and
  // reading that as a time-travel to the start of the session would commit the inverses of
  // the user's real edits to disk while the on-screen timeline never moved. A genuine undo
  // back to an empty history is still persisted, by the full-document save that an empty
  // result falls through to.
  if (next.length === 0) return [];

  const prefix = commonPrefixLength(previous, next, sameEntry);
  let candidates: Patch[];

  if (prefix === previous.length) {
    candidates = next.slice(prefix).map((entry) => entry.patch).filter(isUserAuthored);
  } else if (prefix === next.length) {
    candidates = previous
      .slice(prefix)
      .reverse()
      .map((entry) => entry.inverse);
  } else if (prefix > 0) {
    candidates = [
      ...previous
        .slice(prefix)
        .reverse()
        .map((entry) => entry.inverse),
      ...next.slice(prefix).map((entry) => entry.patch).filter(isUserAuthored),
    ];
  } else {
    const overlap = suffixPrefixOverlap(previous, next, sameEntry);
    if (overlap === 0) return [];
    candidates = next.slice(overlap).map((entry) => entry.patch).filter(isUserAuthored);
  }

  return candidates;
}

/**
 * Whether a transition emptied a non-empty history, which an undo of the session's first
 * edit does. {@link manualPatchesForHistoryTransition} cannot tell that from an absent
 * history and returns no patches, so the full save must land before the next edit's patch.
 *
 * @param previous - The project before the transition.
 * @param next - The project after it.
 */
export function undidWholeHistory(
  previous: Pick<Project, 'history'>,
  next: Pick<Project, 'history'>,
): boolean {
  return historyEntries(previous.history).length > 0 && historyEntries(next.history).length === 0;
}
