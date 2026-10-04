/**
 * @framepilot/ai-sdk/editor-reason — why a change did not go through, for the editor.
 *
 * ## Why this exists
 *
 * A refused or rejected call answers the MODEL: it names the tool, the clip id and the
 * argument at fault, and then says what to call instead. The run's "Skipped" card, its
 * "did not land" notice and its "Not done" list all showed the editor that same sentence,
 * prefix and remedy included:
 *
 *     Refused "set_element_animation": The start of "shape__layer_overlay_7_21700" is a cut
 *     on its own layer (21.7s). Use add_transition with fromClipId "shape__layer_overlay_7_
 *     19830" and toClipId "shape__layer_overlay_7_21700" to cross from one to the other, or
 *     move one of them onto another layer (move_clip) so each keeps its own In and Out.
 *
 * The editor needs two things from that and no more: WHAT was attempted, and WHY it did not
 * happen. The first is the call's own description (`describe.ts#describeToolCall`); the
 * second is the sentence's first statement — the fact — without the wrapper in front of it
 * or the instructions to the model behind it. Ids and tool names that remain inside that
 * statement are put into editing words by the editor voice on the way out
 * (`editor-voice.ts`), which is the boundary every event crosses.
 *
 * Pure: same text in, same reason out. No project, no registry.
 */

/** A reason longer than this is cut: the card is a list, not the error log. */
const REASON_MAX_CHARS = 160;

/**
 * What the orchestrator and the dispatcher put in front of a failure before the model
 * reads it. None of it is a reason; all of it names a tool.
 */
const WRAPPERS: readonly RegExp[] = [
  /^"[^"]+" already failed this run for this same reason:\s*/,
  /^(?:Refused|Rejected)(?: repeat of)? "[^"]+"\s*(?::|—|-)\s*/,
  /^rejected by (?:the )?validator:\s*/i,
  /^Turn rejected:\s*/,
];

/** The dispatcher's label for arguments that did not parse. */
const INVALID_ARGUMENTS = /^Invalid arguments for "/;

/** `op 12 of 63: ` / `op 1 of 1 (trim_clip, 0s–8s): ` — which operation, not why. */
const OPERATION_LOCATOR = /^op \d+ of \d+(?: \([^)]*\))?:\s*/;

/**
 * Where the first statement ends: a full stop, question or exclamation mark that closes a
 * sentence (never the point in `9.93s`), or a semicolon separating a second problem.
 */
const FIRST_STATEMENT = /^[\s\S]*?(?:[.!?](?=["'”’)]?\s+["“'(]?[A-Z0-9])|;(?=\s)|$)/;

/** What an argument error is to an editor: nothing they did, and nothing they can fix. */
export const INCOMPLETE_INSTRUCTION_REASON =
  'the assistant’s instruction for this was incomplete, so it was not applied';

/**
 * The reason a call did not go through, cut down to what an editor can use.
 *
 * @param failure - The model-facing note, refusal or validator message.
 * @returns One statement with no wrapper and no remedy; `''` only for blank input.
 */
export function whyNotApplied(failure: string): string {
  let text = failure.replace(/\s+/g, ' ').trim();
  if (text === '') return '';
  for (let stripped = true; stripped;) {
    stripped = false;
    for (const wrapper of [...WRAPPERS, OPERATION_LOCATOR]) {
      const next = text.replace(wrapper, '');
      if (next !== text) {
        text = next;
        stripped = true;
      }
    }
  }
  // An argument error is a slip in the assistant's own call. Its text is a schema path.
  if (INVALID_ARGUMENTS.test(text)) return INCOMPLETE_INSTRUCTION_REASON;
  const statement = trimTrailingSeparators(FIRST_STATEMENT.exec(text)?.[0] ?? text).trim();
  const reason = statement === '' ? text : statement;
  if (reason.length <= REASON_MAX_CHARS) return reason;
  return `${reason.slice(0, REASON_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * One line of the Skipped card: what was attempted, then why it did not happen.
 *
 * @param attempted - The call in the editor's words ("Restyling the text on “Intro”").
 * @param reason - Why, from {@link whyNotApplied} or the tool's own editor reason.
 */
export function skippedChange(attempted: string, reason: string): string {
  const what = attempted.trim();
  const why = reason.trim();
  if (why === '') return what;
  if (what === '') return why;
  return `${what}: ${why}`;
}

/**
 * Fold identical lines into one with a count, keeping first-seen order.
 *
 * Six no-change restyles are one thing to say, six times; the card says it once with ×6.
 */
export function tallied(lines: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, count]) => (count > 1 ? `${line} (×${String(count)})` : line));
}

/**
 * `text` without its trailing semicolons and whitespace. A loop, not `/[;\s]+$/`: that regex
 * re-scans every run of separators that is not at the end, which is quadratic on failure text
 * full of tabs (CodeQL js/polynomial-redos).
 */
function trimTrailingSeparators(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ';' || /\s/.test(text[end - 1] ?? ''))) end -= 1;
  return text.slice(0, end);
}
