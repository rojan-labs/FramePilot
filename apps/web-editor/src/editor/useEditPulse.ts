/**
 * Edit-pulse derivation: WHICH clips a just-committed edit touched, and HOW.
 *
 * WHY: when the AI applies a patch (or the user hits undo/redo), the timeline
 * snaps to its new state with no visual account of what happened — the user
 * has to diff the before/after in their head. This hook watches the store's
 * edit history (the single source of truth for every committed edit — AI and
 * manual alike) and derives a short-lived "pulse": the touched clip/track ids
 * plus the kind of change, which TimelineView turns into a highlight + motion
 * pass. Pure derivation over history — the store itself is untouched.
 *
 * The pulse is transient UI state (like a toast): it clears itself after
 * {@link EDIT_PULSE_MS} and is never persisted.
 */
import { useEffect, useRef, useState } from 'react';
import type { AnyOperation, EditHistory, HistoryEntry, Patch } from '@framepilot/editor-core';
import { commonPrefixLength, suffixPrefixOverlap } from './history-overlap.js';

/** How a pulse came about — drives the highlight colour/label. */
export type EditPulseKind = 'apply' | 'undo' | 'redo';

/** One transient highlight window over the clips an edit touched. */
export interface EditPulse {
  readonly kind: EditPulseKind;
  /** Who committed the edit — `agent` pulses get the AI accent treatment. */
  readonly author: Patch['createdBy'];
  /** Clips the edit directly referenced (trimmed, moved, added, split, …). */
  readonly clipIds: ReadonlySet<string>;
  /** Tracks hit by range ops (ripple/delete_range) whose later clips shifted. */
  readonly trackIds: ReadonlySet<string>;
  /** Monotonic token so an identical follow-up edit still restarts the pulse. */
  readonly token: number;
}

/** How long a pulse stays visible. Long enough to notice, short enough to never lag the next edit. */
export const EDIT_PULSE_MS = 1600;

/** Collect the clip/track ids an operation list touches (exported for tests). */
export function touchedByOperations(operations: readonly AnyOperation[]): {
  clipIds: Set<string>;
  trackIds: Set<string>;
} {
  const clipIds = new Set<string>();
  const trackIds = new Set<string>();
  for (const op of operations) {
    const record = op as unknown as Record<string, unknown>;
    if (typeof record['clipId'] === 'string') clipIds.add(record['clipId'] as string);
    const clip = record['clip'] as { id?: unknown } | undefined;
    if (clip && typeof clip.id === 'string') clipIds.add(clip.id);
    // Range ops shift everything after them on the track — highlight at track level.
    if (
      (op.type === 'ripple_delete' || op.type === 'delete_range') &&
      typeof record['trackId'] === 'string'
    ) {
      trackIds.add(record['trackId'] as string);
    }
  }
  return { clipIds, trackIds };
}

/** What a history transition did to the timeline: which patches moved it, and which way. */
interface HistoryTransition {
  readonly kind: EditPulseKind;
  readonly patches: readonly Patch[];
}

const samePatch = (left: Patch, right: Patch): boolean => left.patchId === right.patchId;

/**
 * The single patches a run of entries stands for.
 *
 * WHY not the entries: the desktop host groups every edit of an agent run, and persisted
 * history folds a group into ONE entry that keeps the FIRST patch's id. From the run's second
 * edit on, neither the entry count nor the entry's id changes; only `memberPatches` grows.
 */
const memberPatchesOf = (entries: readonly HistoryEntry[]): readonly Patch[] =>
  entries.flatMap((entry) => entry.memberPatches ?? [entry.patch]);

/** Whether one patch takes the other back (`invertProjectPatch` derives the id this way). */
const cancelOut = (left: Patch, right: Patch): boolean =>
  right.patchId === `${left.patchId}__inverse` || left.patchId === `${right.patchId}__inverse`;

/**
 * Drop every edit that was taken back within the same stretch. An undo reaches the host as an
 * inverse patch, so an adopted history can carry an edit and its undo that were both already
 * on screen.
 */
function withoutUndonePairs(patches: readonly Patch[]): readonly Patch[] {
  const kept: Patch[] = [];
  for (const patch of patches) {
    const last = kept[kept.length - 1];
    if (last !== undefined && cancelOut(last, patch)) kept.pop();
    else kept.push(patch);
  }
  return kept;
}

/** The patches that landed between two different applied histories. */
function landedPatches(before: readonly Patch[], after: readonly Patch[]): readonly Patch[] {
  const prefix = commonPrefixLength(before, after, samePatch);
  if (prefix === before.length) return after.slice(prefix);
  const shared = suffixPrefixOverlap(before, after, samePatch) || prefix;
  // Nothing in common: one edit big enough to push every older entry out of the byte cap.
  // Only the newest patch is known to be new.
  return shared === 0 ? after.slice(-1) : after.slice(shared);
}

/** Read a history transition, or `null` when no edit landed. */
function historyTransition(previous: EditHistory, next: EditHistory): HistoryTransition | null {
  // The local undo, redo and history panel move the cursor over the same entries.
  if (next.entries === previous.entries) {
    if (next.cursor === previous.cursor) return null;
    const forward = next.cursor > previous.cursor;
    const [from, to] = forward ? [previous.cursor, next.cursor] : [next.cursor, previous.cursor];
    return {
      kind: forward ? 'redo' : 'undo',
      patches: memberPatchesOf(next.entries.slice(from, to)),
    };
  }

  const before = memberPatchesOf(previous.entries.slice(0, previous.cursor));
  const after = memberPatchesOf(next.entries.slice(0, next.cursor));
  // An adopted history that is empty is UNKNOWN, not an undo: a run entry over the byte cap
  // is dropped whole, leaving nothing behind.
  if (after.length === 0) return null;
  if (
    after.length < before.length &&
    commonPrefixLength(before, after, samePatch) === after.length
  ) {
    return { kind: 'undo', patches: before.slice(after.length) };
  }
  const patches = withoutUndonePairs(landedPatches(before, after));
  return patches.length === 0 ? null : { kind: 'apply', patches };
}

/**
 * Derive the pulse for a history transition, or `null` when nothing committed
 * (selection/seek/zoom re-renders reach here too). Exported for tests.
 */
export function pulseForHistoryChange(
  previous: EditHistory,
  next: EditHistory,
  token: number,
): EditPulse | null {
  if (next === previous) return null;
  const transition = historyTransition(previous, next);
  if (transition === null) return null;
  const { clipIds, trackIds } = touchedByOperations(
    transition.patches.flatMap((patch) => patch.operations),
  );
  const author = transition.patches.some((patch) => patch.createdBy === 'agent') ? 'agent' : 'user';
  return { kind: transition.kind, author, clipIds, trackIds, token };
}

/**
 * Watch an edit history and expose the current transient pulse (or `null`).
 *
 * @param history - `editor.state.history` from {@link useEditor}.
 * @returns The active pulse; `null` once it expires or before any edit.
 */
export function useEditPulse(history: EditHistory): EditPulse | null {
  const [pulse, setPulse] = useState<EditPulse | null>(null);
  const previousRef = useRef(history);
  const tokenRef = useRef(0);

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = history;
    const next = pulseForHistoryChange(previous, history, (tokenRef.current += 1));
    if (!next) return undefined;
    setPulse(next);
    const timer = setTimeout(() => {
      // Only clear our own pulse — a newer one owns the state now.
      setPulse((current) => (current?.token === next.token ? null : current));
    }, EDIT_PULSE_MS);
    return () => clearTimeout(timer);
  }, [history]);

  return pulse;
}
