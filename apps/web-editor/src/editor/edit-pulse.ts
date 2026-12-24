/**
 * Edit-pulse derivation: which clips a just-committed edit touched, what happened to each,
 * and when each one plays.
 *
 * Pure: the edit history says WHO landed an edit and which clips it named, and the timelines
 * before and after say what became of each clip. The second half is not read from the
 * operations, because many of them name no clip (a range delete) or leave the new clip's id
 * to be derived. {@link useEditPulse} turns the result into transient UI state.
 */
import type { AnyOperation, EditHistory, HistoryEntry, Patch } from '@framepilot/editor-core';
import type { Clip, Timeline } from '@framepilot/timeline-schema';
import { commonPrefixLength, suffixPrefixOverlap } from './history-overlap.js';

/** How a pulse came about. Drives the highlight's colour and weight. */
export type EditPulseKind = 'apply' | 'undo' | 'redo';

/** What the edit did to one clip that is still on the timeline. */
export type ClipPulseRole = 'added' | 'changed';

/** The highlight one clip plays. */
export interface ClipPulse {
  readonly kind: EditPulseKind;
  readonly role: ClipPulseRole;
  /**
   * The assistant just applied it: the full treatment rather than the quiet ring. The
   * editor's edits, undo and redo answer a key press and must not make them wait.
   */
  readonly agent: boolean;
  /** When this clip starts, after the edit lands. */
  readonly delayMs: number;
  /** The edit this belongs to. A new edit restarts the highlight and expires on its own. */
  readonly token: number;
}

/** A clip the assistant took off the timeline, where it used to be. */
export interface RemovedClip {
  readonly id: string;
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  readonly token: number;
}

/** One transient highlight window. */
export interface EditPulse {
  readonly token: number;
  readonly clips: ReadonlyMap<string, ClipPulse>;
  readonly removed: readonly RemovedClip[];
}

/** The two editor slices a pulse is read from. */
export interface EditSnapshot {
  readonly history: EditHistory;
  readonly timeline: Timeline;
}

/** Longest wait before the last clip of an edit starts, however many clips it touched. */
export const MAX_STAGGER_MS = 250;
/** Average gap between clips while the group is small enough to stay under the cap. */
const STAGGER_STEP_MS = 45;
/** A duration change smaller than this is float noise from a shift, not a trim. */
const DURATION_EPSILON_SECONDS = 0.001;
/** The ids the engine gives the pieces it cuts a clip into (`subtractRange`, `applySplit`). */
const PIECE_SUFFIX = /__(?:l|r|split_\d+)$/;

/** Operation fields that name one clip. */
const CLIP_ID_FIELDS = ['clipId', 'fromClipId', 'toClipId'] as const;
/** Operations that cut or restore whatever sits in a range, without naming the clips. */
const RANGE_OPERATIONS: ReadonlySet<AnyOperation['type']> = new Set([
  'delete_range',
  'ripple_delete',
  'restore_clips',
]);

/** Which clips and tracks a list of operations names. */
export interface TouchedTargets {
  readonly clipIds: ReadonlySet<string>;
  /** Tracks whose clips may have been cut by a range. */
  readonly cutTrackIds: ReadonlySet<string>;
  /** Tracks restyled as a whole: every clip on them changed. */
  readonly restyledTrackIds: ReadonlySet<string>;
}

/** Collect the clip and track ids an operation list names. */
export function touchedByOperations(operations: readonly AnyOperation[]): TouchedTargets {
  const clipIds = new Set<string>();
  const cutTrackIds = new Set<string>();
  const restyledTrackIds = new Set<string>();
  for (const op of operations) {
    const record = op as unknown as Record<string, unknown>;
    for (const field of CLIP_ID_FIELDS) {
      const id = record[field];
      if (typeof id === 'string') clipIds.add(id);
    }
    const trackId = record['trackId'];
    if (typeof trackId !== 'string') continue;
    if (RANGE_OPERATIONS.has(op.type)) cutTrackIds.add(trackId);
    if (op.type === 'set_track_caption_style') restyledTrackIds.add(trackId);
  }
  return { clipIds, cutTrackIds, restyledTrackIds };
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

interface PlacedClip {
  readonly clip: Clip;
  readonly trackId: string;
}

function clipsById(timeline: Timeline): ReadonlyMap<string, PlacedClip> {
  const placed = new Map<string, PlacedClip>();
  for (const track of timeline.tracks) {
    for (const clip of track.clips) placed.set(clip.id, { clip, trackId: track.id });
  }
  return placed;
}

/** The clip `id` was cut from, when it is a piece of one that was on the timeline before. */
function cutFrom(id: string, before: ReadonlyMap<string, PlacedClip>): string | null {
  let parent = id;
  while (PIECE_SUFFIX.test(parent)) {
    parent = parent.replace(PIECE_SUFFIX, '');
    if (before.has(parent)) return parent;
  }
  return null;
}

const durationChanged = (left: Clip, right: Clip): boolean =>
  Math.abs(left.end - left.start - (right.end - right.start)) > DURATION_EPSILON_SECONDS;

interface TimelineChange {
  readonly roles: ReadonlyMap<string, ClipPulseRole>;
  readonly removed: readonly PlacedClip[];
}

/** Sort every clip the edit touched into added, changed or removed. */
function timelineChange(
  before: Timeline,
  after: Timeline,
  touched: TouchedTargets,
): TimelineChange {
  const old = clipsById(before);
  const now = clipsById(after);
  const roles = new Map<string, ClipPulseRole>();
  const cutUp = new Set<string>();
  for (const [id, { clip, trackId }] of now) {
    const previous = old.get(id);
    if (previous === undefined) {
      // Half of a clip that was already there is a cut, not new material.
      const parent = cutFrom(id, old);
      if (parent !== null) cutUp.add(parent);
      roles.set(id, parent === null ? 'added' : 'changed');
      continue;
    }
    const changed =
      touched.clipIds.has(id) ||
      touched.restyledTrackIds.has(trackId) ||
      // Clips a ripple only shifted are left alone: they glide, which already says it.
      (touched.cutTrackIds.has(trackId) && durationChanged(previous.clip, clip));
    if (changed) roles.set(id, 'changed');
  }
  const removed = [...old.values()].filter(({ clip }) => !now.has(clip.id) && !cutUp.has(clip.id));
  return { roles, removed };
}

/**
 * When each clip starts, in timeline order: a wave whose gaps shrink as it goes, capped so a
 * hundred captions finish as fast as six clips. Clips that start together play together.
 */
function staggerDelays(starts: Iterable<number>): ReadonlyMap<number, number> {
  const ordered = [...new Set(starts)].sort((left, right) => left - right);
  const last = ordered.length - 1;
  const total = Math.min(MAX_STAGGER_MS, last * STAGGER_STEP_MS);
  return new Map(
    ordered.map((start, index) => {
      const remaining = last === 0 ? 1 : 1 - index / last;
      return [start, Math.round(total * (1 - remaining * remaining))];
    }),
  );
}

/**
 * Derive the pulse for an editor transition, or `null` when nothing committed.
 *
 * @param previous - The history and timeline before.
 * @param next - The history and timeline after.
 * @param token - Unique per edit; see {@link ClipPulse.token}.
 */
export function pulseForTransition(
  previous: EditSnapshot,
  next: EditSnapshot,
  token: number,
): EditPulse | null {
  // Selection, zoom and seeks reach here too, and an edit that left the timeline alone
  // (an imported asset, a marker) has nothing to show on it.
  if (next.history === previous.history || next.timeline === previous.timeline) return null;
  const transition = historyTransition(previous.history, next.history);
  if (transition === null) return null;

  const { kind, patches } = transition;
  const agent = kind === 'apply' && patches.some((patch) => patch.createdBy === 'agent');
  const { roles, removed } = timelineChange(
    previous.timeline,
    next.timeline,
    touchedByOperations(patches.flatMap((patch) => patch.operations)),
  );
  const startOf = new Map<string, number>();
  for (const track of next.timeline.tracks) {
    for (const clip of track.clips) if (roles.has(clip.id)) startOf.set(clip.id, clip.start);
  }
  const delays = staggerDelays(startOf.values());
  return {
    token,
    clips: new Map(
      [...roles].map(([id, role]) => [
        id,
        {
          kind,
          role,
          agent,
          token,
          delayMs: agent ? (delays.get(startOf.get(id)!) ?? 0) : 0,
        },
      ]),
    ),
    removed: agent
      ? removed.map(({ clip, trackId }) => ({
          id: clip.id,
          trackId,
          start: clip.start,
          end: clip.end,
          token,
        }))
      : [],
  };
}

/**
 * Everything still playing, as one pulse. An agent run lands edits faster than one highlight
 * lasts, and a new edit must not cut off the clips the last one is still revealing.
 *
 * @param live - The pulses still inside their window, oldest first.
 */
export function mergePulses(live: readonly EditPulse[]): EditPulse | null {
  const newest = live[live.length - 1];
  if (newest === undefined || live.length === 1) return newest ?? null;
  const clips = new Map<string, ClipPulse>();
  for (const pulse of live) {
    for (const [id, clip] of pulse.clips) {
      // A clip still materializing keeps doing so when the next edit grades or trims it.
      const playing = clips.get(id);
      const revealing = playing?.agent === true && playing.role === 'added';
      if (revealing && clip.agent && clip.role === 'changed') continue;
      clips.set(id, clip);
    }
  }
  return { token: newest.token, clips, removed: live.flatMap((pulse) => pulse.removed) };
}
