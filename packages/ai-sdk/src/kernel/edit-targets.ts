/**
 * @framepilot/ai-sdk/kernel/edit-targets — what a call set out to edit, so a refusal can be
 * matched to the later call that made it good.
 *
 * ## Why this exists
 *
 * A run reports the changes it could not make. It counted every refusal it ever met, so a
 * title refused for a missing track, then placed on the next turn, still ended the run with
 * "Some of this edit did not land" over a timeline that had the title on it (runs `t1` and
 * `t2`, 2026-12-24). A refusal whose work landed later is history, not an outcome.
 *
 * ## The rule
 *
 * Read off the calls' own arguments, never off a message. A landing makes a refusal good when
 * it is the same tool on the same thing: the same clip and the same settings, the same footage
 * over the same moment, the same words on screen at the same time. Where a call only says
 * WHERE to put something (a track, for a title) that is not part of the thing, because a
 * corrected retry usually changes exactly that.
 *
 * It leans one way on purpose: a match it is not sure of is not a match, and the refusal stays
 * reported. A stale line costs the editor a glance; a hidden loss costs them the edit.
 *
 * Pure: call arguments in, plain data out, so the reducer can hold it.
 */
import { addClipId, type AnyOperation } from '@framepilot/editor-core';
import type { Timeline } from '@framepilot/timeline-schema';

type CallArguments = Readonly<Record<string, unknown>>;

/** One thing a call edits. */
export interface EditTarget {
  readonly tool: string;
  /** The ids that name it: a clip, a pair of clips, a piece of footage, else the track. */
  readonly subject: string;
  /** The words it puts on screen, for a title. */
  readonly words?: string;
  /** The stretch of the edit it covers. */
  readonly span?: readonly [start: number, end: number];
  /** The settings it changes on something that already exists. */
  readonly settings: readonly string[];
}

const holdsClip = (timeline: Timeline, clipId: string): boolean =>
  timeline.tracks.some((track) => track.clips.some((clip) => clip.id === clipId));

/**
 * The clips a run placed on another track than it asked for, by the id it expects them to have.
 *
 * A clip's id carries the track it was created on. In run `skate-hype-7` two shots asked for on
 * "plate" landed on a new track in front, so the next four calls named clips that were never
 * there. They were made again with the real ids and landed, and the run still reported all four
 * as skipped. The track is where the shot went, not which shot it is.
 */
export class PlacedClipNames {
  private readonly realIds = new Map<string, string>();

  /**
   * Remember where a call's clips went.
   *
   * @param askedTrackId - The track the call named, if it named one.
   * @param operations - What the call did.
   * @param before - The timeline those operations were applied to.
   */
  public placed(
    askedTrackId: unknown,
    operations: readonly AnyOperation[],
    before: Timeline,
  ): void {
    if (typeof askedTrackId !== 'string') return;
    for (const op of operations) {
      if (op.type !== 'add_clip' || op.trackId === askedTrackId) continue;
      const realId = op.clipId ?? addClipId(before, op.trackId, op.assetId, op.start);
      this.realIds.set(addClipId(before, askedTrackId, op.assetId, op.start), realId);
    }
  }

  /** The clip `clipId` was meant to name: itself, unless no clip has it and a placed one should. */
  public meant(clipId: string, timeline: Timeline): string {
    const realId = this.realIds.get(clipId);
    return realId === undefined || holdsClip(timeline, clipId) ? clipId : realId;
  }
}

/** A batch tool and the single one do the same edit, so either can make the other good. */
const SINGLE_FORM: Readonly<Record<string, string>> = {
  add_clips: 'add_clip',
  delete_clips: 'delete_clip',
  add_transitions: 'add_transition',
};

/** Arguments holding a list of things to edit, each its own target. */
const LIST_KEYS: Readonly<Record<string, string>> = {
  clipIds: 'clipId',
  targetClipIds: 'clipId',
};
const ENTRY_KEYS = ['clips', 'cuts'];

/** Ids of something already on the timeline. */
const EXISTING_KEYS = [
  'clipId',
  'fromClipId',
  'toClipId',
  'targetClipId',
  'layerId',
  'maskId',
  'id',
];
/** Ids of something being placed. */
const PLACED_KEYS = ['assetId', 'remoteId', 'elementId', 'effectId', 'shape', 'path'];
/** Which of a tool's several jobs this call asks for, and what it aims that job at. */
const JOB_KEYS = ['intent', 'command', 'property', 'type', 'key', 'target'];
/** Two arrows on screen together are told apart by where they are drawn. */
const DRAWN_KEYS = ['box', 'ends'];

const START_KEYS = ['startTime', 'start', 'time', 'at'];
const END_KEYS = ['endTime', 'end'];

/** Tools that treat the whole edit as one thing, so the track they were given is a place. */
const WHOLE_EDIT_TOOLS: ReadonlySet<string> = new Set(['caption_the_edit']);

const isRecord = (value: unknown): value is CallArguments =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const present = (args: CallArguments, keys: readonly string[]): readonly string[] =>
  keys.filter((key) => args[key] !== undefined && args[key] !== null && args[key] !== '');

const firstNumber = (args: CallArguments, keys: readonly string[]): number | undefined =>
  keys.map((key) => args[key]).find((value): value is number => typeof value === 'number');

const spokenForm = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** The one target a flat argument object names. */
function targetOf(tool: string, given: CallArguments, meant: (id: string) => string): EditTarget {
  const args = Object.fromEntries(
    Object.entries(given).map(([key, value]) => [
      key,
      typeof value === 'string' && EXISTING_KEYS.includes(key) ? meant(value) : value,
    ]),
  );
  if (WHOLE_EDIT_TOOLS.has(tool)) return { tool, subject: 'the edit', settings: [] };
  const existing = present(args, EXISTING_KEYS);
  const placed = present(args, PLACED_KEYS);
  const onExisting = existing.length > 0;
  const text = args['text'];
  const words = !onExisting && typeof text === 'string' ? spokenForm(text) : undefined;
  const drawn = args['shape'] === undefined ? [] : present(args, DRAWN_KEYS);
  const named = [...existing, ...placed, ...drawn, ...present(args, JOB_KEYS)];
  const identity =
    onExisting || placed.length > 0 || words !== undefined
      ? named
      : [...present(args, ['trackId']), ...named];
  // `start`/`end` are the new edges of a clip being trimmed, not where the edit happens.
  const when = (keys: readonly string[]): readonly string[] =>
    onExisting ? keys.filter((key) => key !== 'start' && key !== 'end') : keys;
  const start = firstNumber(args, when(START_KEYS));
  const end = firstNumber(args, when(END_KEYS)) ?? start;
  const isPlacement = !onExisting && (placed.length > 0 || words !== undefined);
  const accounted = new Set([...identity, 'trackId', ...when(START_KEYS), ...when(END_KEYS)]);
  return {
    tool,
    subject: identity.map((key) => `${key}=${JSON.stringify(args[key])}`).join(' '),
    ...(words === undefined ? {} : { words }),
    ...(start === undefined || end === undefined ? {} : { span: [start, end] as const }),
    settings: isPlacement
      ? []
      : Object.keys(args)
          .filter((key) => !accounted.has(key) && args[key] !== undefined)
          .sort(),
  };
}

/**
 * Everything one call sets out to edit.
 *
 * @param call - A mutating call as the model wrote it.
 * @param meant - The real id behind one the call names (see {@link PlacedClipNames.meant}).
 * @returns One target per clip, entry or thing it names.
 */
export function editTargets(
  call: { readonly name: string; readonly arguments: unknown },
  meant: (id: string) => string = (id) => id,
): readonly EditTarget[] {
  const tool = SINGLE_FORM[call.name] ?? call.name;
  const args = isRecord(call.arguments) ? call.arguments : {};
  for (const key of ENTRY_KEYS) {
    const entries = args[key];
    if (Array.isArray(entries) && entries.length > 0) {
      const { [key]: _entries, ...shared } = args;
      return entries.map((entry) =>
        targetOf(tool, { ...shared, ...(isRecord(entry) ? entry : {}) }, meant),
      );
    }
  }
  for (const [key, single] of Object.entries(LIST_KEYS)) {
    const ids = args[key];
    if (Array.isArray(ids) && ids.length > 0) {
      const { [key]: _ids, ...shared } = args;
      return ids.map((id) => targetOf(tool, { ...shared, [single]: id }, meant));
    }
  }
  return [targetOf(tool, args, meant)];
}

/**
 * How much of the stretch a refused call asked for its retry has to cover. A corrected retry
 * moves an edge to clear a neighbour; one that keeps less than half is a different edit.
 */
const SAME_MOMENT_SHARE = 0.5;

const sameMoment = (
  landed: readonly [number, number],
  wanted: readonly [number, number],
): boolean => {
  const length = wanted[1] - wanted[0];
  if (length <= 0) return landed[0] === wanted[0];
  const shared = Math.min(landed[1], wanted[1]) - Math.max(landed[0], wanted[0]);
  return shared / length >= SAME_MOMENT_SHARE;
};

/** Did `landed` do what `wanted` asked for? */
function covers(landed: EditTarget, wanted: EditTarget): boolean {
  if (landed.tool !== wanted.tool || landed.subject !== wanted.subject) return false;
  // A title reworked on the way ("WANDER" → "WANDER / far & wide") still shows the words.
  if (wanted.words !== undefined && !(landed.words ?? '').includes(wanted.words)) return false;
  if (wanted.span !== undefined) {
    if (landed.span === undefined || !sameMoment(landed.span, wanted.span)) return false;
  }
  return wanted.settings.every((setting) => landed.settings.includes(setting));
}

/**
 * What is still owed of `wanted` once `landed` is on the timeline.
 *
 * @param wanted - The targets of a refused call.
 * @param landed - The targets of a later call that applied.
 * @returns The targets nothing has made good yet; empty when all of them are.
 */
export function stillOwed(
  wanted: readonly EditTarget[],
  landed: readonly EditTarget[],
): readonly EditTarget[] {
  return wanted.filter((target) => !landed.some((done) => covers(done, target)));
}
