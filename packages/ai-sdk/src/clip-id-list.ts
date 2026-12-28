/**
 * @framepilot/ai-sdk/clip-id-list — naming the clips a result note is about, briefly.
 *
 * Every model call reads the whole run history again, so a list of 32 clip ids in a note about a
 * gain change is paid for on every call after it, and none of those ids is new to the run. Clips
 * an edit ADDED or MOVED are listed by `kernel/placement-note.ts` instead: the next call needs
 * those ids, and they are nowhere else.
 */

/** Who a result note is for. The editor's card keeps its wording when the model's is trimmed. */
export type NoteReader = 'model' | 'editor';

/** Ids named in a note about clips that only had a setting changed or were left alone. */
export const SETTING_NOTE_MAX_CLIPS = 6;

/** `a, b, c`, or the first {@link SETTING_NOTE_MAX_CLIPS} and how many more there are. */
export function someClipIds(clipIds: readonly string[]): string {
  const rest = clipIds.length - SETTING_NOTE_MAX_CLIPS;
  const named = clipIds.slice(0, SETTING_NOTE_MAX_CLIPS).join(', ');
  return rest > 0 ? `${named} …and ${String(rest)} more` : named;
}
