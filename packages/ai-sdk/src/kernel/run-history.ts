/**
 * @framepilot/ai-sdk/kernel/run-history — what an edit run said, did and saw (ADR 0213).
 *
 * Every turn is a fresh request, so the run remembers only what is put back into it. The
 * history is one append-only list of entries rendered as messages of their own: adding a turn
 * changes no byte of what came before, which is what lets a provider cache it. When it outgrows
 * its budget it is compacted once, to about half, so the prefix then holds still for many turns.
 */
import { estimateTokens } from '../context-builder.js';
import { estimateImageTokens } from '../references/images.js';
import type { AiImage, AiMessage } from '../providers/types.js';
import { renderChanges, renderFull, type ProjectState } from './project-state-log.js';

/** A result that left the request and is not held in the evidence store. */
export const CLEARED_RESULT_MARKER = '[old result cleared — re-read if needed]';

/** A result that left the request and can be opened again by its handle. */
export const clearedWithHandle = (handle: string): string =>
  `[old result cleared — call recall_evidence("${handle}") to see it again]`;

/** Results shorter than this stay: clearing them saves nothing worth a re-read. */
const MIN_CLEARABLE_RESULT_CHARS = 160;
/** What separates the call from its result in a tool note. */
const RESULT_MARKER = ' → ';
/** The handle a result ends with; a repeated read's says so inside the same brackets. */
const TRAILING_HANDLE = /\s\[(ev_\d+)(?:, unchanged since you last read it)?\]$/;
const CLEARED_WITH_HANDLE =
  /\[old result cleared — call recall_evidence\("ev_\d+"\) to see it again\]$/;
/** An `ask_user` answer is the editor's, not data the run can read again. */
const EDITOR_ANSWER = 'they answered:';

/** Text room when the window leaves none to speak of. */
export const HISTORY_TEXT_FLOOR_TOKENS = 1_000;
/** Most text a history holds, in this SDK's estimated tokens. Set by the replay in ADR 0213. */
export const HISTORY_TEXT_CEILING_TOKENS = 48_000;
/** Most picture a history holds, in image tokens. Set by the replay in ADR 0213. */
export const HISTORY_PICTURE_CEILING_TOKENS = 100_000;
/**
 * Shares of the room the rest of the request leaves. The text estimate runs about 1.6 times
 * under what Claude bills, so together these stay inside the room rather than merely near it.
 */
const TEXT_SHARE = 0.35;
const PICTURE_SHARE = 0.25;
/** How far a compaction goes, as a share of the budget it broke. */
const COMPACT_TO = 0.5;
/** From this share of a full copy up, a list of changes is no cheaper to read than the copy. */
const CHANGES_WORTH_A_FULL_COPY = 0.5;
/** Steps whose entries are never dropped whole, however small the window. */
const KEPT_STEPS = 6;

const WORDS_LINE = /^Step \d+, in your words: /;
const EDITOR_LINE = /^Steering: /;
const PLAYBOOK_ENTRY = /^Playbook you loaded, "([^"]+)" /;

export interface HistoryBudget {
  readonly textTokens: number;
  readonly pictureTokens: number;
}

/**
 * The room the history may take in one request.
 *
 * @param remainingCapacityTokens - What the window has left after the rest of the request.
 */
export function historyBudget(remainingCapacityTokens: number): HistoryBudget {
  const room = Math.max(0, remainingCapacityTokens);
  return {
    textTokens: Math.min(
      HISTORY_TEXT_CEILING_TOKENS,
      Math.max(HISTORY_TEXT_FLOOR_TOKENS, Math.floor(room * TEXT_SHARE)),
    ),
    pictureTokens: Math.min(HISTORY_PICTURE_CEILING_TOKENS, Math.floor(room * PICTURE_SHARE)),
  };
}

/** What one {@link RunHistory.fit} took out. */
export interface HistoryCompaction {
  /** Estimated text tokens and image tokens together; zero when nothing went. */
  readonly removedTokenEstimate: number;
  /** Which parts gave something up, named as the context manifest names them. */
  readonly removedSections: readonly string[];
}

/** A picture a step's tools returned. */
export interface TurnPicture {
  readonly image: AiImage;
  /** Operations the step had already proposed when the picture was rendered. */
  readonly editsBefore: number;
}

export interface HistoryStep {
  readonly step: number;
  /** One line per tool call: what was called, and its result. */
  readonly notes: readonly string[];
  /** What became of the step as a whole, when the notes alone do not say it. */
  readonly outcome?: string;
  readonly pictures?: readonly TurnPicture[];
  /** The operations the step proposed, and whether they landed. */
  readonly edits: { readonly count: number; readonly landed: boolean };
}

interface HistoryPicture {
  readonly image: AiImage;
  readonly caption: string;
  /** The revision of the cut it shows; absent for source footage, which stays true. */
  readonly cutRevision?: number;
  shown: boolean;
}

interface HistoryEntry {
  /**
   * Words are the model's or the editor's own and are the last thing to go. A playbook never
   * goes, and is charged to the request beside the budget rather than to it. So is a state
   * entry: a copy of the project, or what changed in it since the entry before.
   */
  readonly kind: 'words' | 'result' | 'playbook' | 'state';
  readonly step: number;
  lines: string[];
  readonly pictures: HistoryPicture[];
}

/** The project as the history has told it so far. */
interface ShownProject {
  readonly state: ProjectState;
  /** What the changes since the last full copy add up to, in estimated tokens. */
  readonly changeTokens: number;
}

/** A picture of a cut that never stood on the timeline is never the current one. */
const NEVER_THE_CUT = -1;

/** Whether a recall of this evidence handle would return something. */
export type OpensHandle = (handle: string) => boolean;

/**
 * Replace a tool note's result with a marker, keeping the call and the result's handle.
 *
 * @param opens - Decides whether the marker offers the handle: an edit retires readings of the
 *   cut, and an offer to reopen one costs the run a call that returns nothing.
 */
export function clearResult(note: string, opens: OpensHandle = () => true): string {
  const markerAt = note.indexOf(RESULT_MARKER);
  if (markerAt === -1) return note;
  const result = note.slice(markerAt + RESULT_MARKER.length);
  if (result.length < MIN_CLEARABLE_RESULT_CHARS || result.startsWith(EDITOR_ANSWER)) return note;
  const handle = TRAILING_HANDLE.exec(result)?.[1];
  return `${note.slice(0, markerAt)}${RESULT_MARKER}${handle && opens(handle) ? clearedWithHandle(handle) : CLEARED_RESULT_MARKER}`;
}

/** A resumed run keeps a new evidence store, where an old handle would open another result. */
function withoutHandles(line: string): string {
  return line
    .replace(TRAILING_HANDLE, '')
    .replace(CLEARED_WITH_HANDLE, () => CLEARED_RESULT_MARKER);
}

/** The history of one run. Both agent loops and the repair pass share the run's instance. */
export class RunHistory {
  private entries: HistoryEntry[] = [];
  private omitted = 0;
  private restored = false;
  private latestStep = 0;
  private cutRevision = 0;
  private cutState = 'as this run found it';
  private shownProject: ShownProject | undefined;
  private readonly pinned = new Set<string>();

  /**
   * @param sighted - Whether the run's model can read a picture; one that cannot gets none.
   * @param opens - Whether the run's evidence store still answers a handle; see {@link clearResult}.
   */
  public constructor(
    private readonly sighted: boolean,
    private readonly opens?: OpensHandle,
  ) {}

  /** Take up a checkpoint's {@link lines}. Its pictures were not kept, and its lines say so. */
  public restore(lines: readonly string[]): void {
    this.restored = true;
    for (const line of lines) {
      const playbook = PLAYBOOK_ENTRY.exec(line)?.[1];
      if (playbook !== undefined) {
        this.appendPlaybook(playbook, line);
        continue;
      }
      const isWords = WORDS_LINE.test(line) || EDITOR_LINE.test(line);
      this.append(isWords ? 'words' : 'result', [isWords ? line : withoutHandles(line)]);
    }
  }

  /** What the model said in a step, as its own words. */
  public say(step: number, text: string): void {
    this.latestStep = step;
    if (text.trim() !== '') this.append('words', [`Step ${step}, in your words: ${text.trim()}`]);
  }

  /** What the editor said while the run was working. */
  public steer(message: string): void {
    this.append('words', [`Steering: "${message}"`]);
  }

  /**
   * Keep a playbook, where it was loaded, for the rest of the run (ADR 0057). It is here and
   * not ahead of the history because the history is cached behind whatever precedes it: a
   * playbook added there bills the whole run so far again.
   */
  public pinPlaybook(name: string, body: string): void {
    this.appendPlaybook(
      name,
      `Playbook you loaded, "${name}" — reference for doing parts of this request well; the ` +
        `request decides what you build:\n\n${body}`,
    );
  }

  public hasPlaybook(name: string): boolean {
    return this.pinned.has(name);
  }

  public get playbookCount(): number {
    return this.pinned.size;
  }

  /** The playbooks as pinned, oldest first, for a route that sends no {@link messages}. */
  public playbooks(): readonly string[] {
    return this.entries.filter((entry) => entry.kind === 'playbook').map(entryText);
  }

  /**
   * Is every step of the run still here? False once {@link fit} has dropped an entry whole, and
   * for a resumed run, whose checkpoint does not say whether it was cut. A cleared result does
   * not count: its call and its recall handle stay.
   */
  public get holdsWholeRun(): boolean {
    return this.hasEntries && this.omitted === 0 && !this.restored;
  }

  /** Has anything happened yet? A copy of the project is not something the run did. */
  public get hasEntries(): boolean {
    return this.entries.some((entry) => entry.kind !== 'state');
  }

  /**
   * Tell the run how the project stands: whole the first time, then only what changed, and
   * nothing when nothing did. It is here because the end of the request is billed in full on
   * every step, and most of the project is the same as the step before.
   */
  public showProject(state: ProjectState): void {
    const shown = this.shownProject;
    const changes = shown === undefined ? '' : renderChanges(shown.state, state);
    if (shown !== undefined && changes === '') return;
    const full = renderFull(state);
    const fullTokens = estimateTokens(full);
    const tokens = estimateTokens(changes);
    const changeTokens = (shown?.changeTokens ?? 0) + tokens;
    const when =
      this.latestStep === 0 ? 'as this run begins' : `after step ${String(this.latestStep)}`;
    if (
      shown === undefined ||
      tokens >= fullTokens * CHANGES_WORTH_A_FULL_COPY ||
      changeTokens > fullTokens
    ) {
      this.shownProject = { state, changeTokens: 0 };
      this.append('state', [`The project ${when}. This replaces every earlier copy:\n\n${full}`]);
      return;
    }
    this.shownProject = { state, changeTokens };
    this.append('state', [
      `What changed in the project ${when}. Each row below is the whole row now, and everything ` +
        `else is as last listed:\n\n${changes}`,
    ]);
  }

  /** Take every copy of the project out, so the next one is sent whole. */
  public forgetProject(): void {
    this.shownProject = undefined;
    this.entries = this.entries.filter((entry) => entry.kind !== 'state');
  }

  /** Something that happened to the run outside a step's tool results. */
  public note(text: string): void {
    this.append('result', [text]);
  }

  /** The cut changed without a step of this run landing an edit. */
  public cutChanged(state: string): void {
    this.cutRevision += 1;
    this.cutState = state;
  }

  /** What a step's tools returned, with the pictures they rendered. */
  public record({ step, notes, outcome, pictures = [], edits }: HistoryStep): void {
    this.latestStep = step;
    const before = { revision: this.cutRevision, state: this.cutState };
    if (edits.landed) this.cutChanged(`after the edits of step ${step}`);
    const after = { revision: this.cutRevision, state: this.cutState };
    const stateSeen = (editsBefore: number): { revision: number; state: string } => {
      if (editsBefore === 0) return before;
      if (!edits.landed) {
        return {
          revision: NEVER_THE_CUT,
          state: `with the edits step ${step} proposed, which were not applied`,
        };
      }
      return editsBefore === edits.count
        ? after
        : { revision: NEVER_THE_CUT, state: `partway through the edits of step ${step}` };
    };
    this.append(
      'result',
      [...notes, ...(outcome === undefined ? [] : [outcome])].map(
        (line) => `Step ${step}: ${line}`,
      ),
      this.sighted
        ? pictures.map(({ image, editsBefore }) => {
            const label = image.historyCaption ?? image.label ?? 'a frame of the timeline';
            if ((image.timelineSeconds ?? []).length === 0) {
              return { image, caption: label, shown: true };
            }
            const { revision, state } = stateSeen(editsBefore);
            return {
              image,
              caption: `${label} (the cut ${state})`,
              cutRevision: revision,
              shown: true,
            };
          })
        : [],
    );
  }

  /** Compact, in one large step, whichever of text and pictures is over its budget. */
  public fit({ textTokens, pictureTokens }: HistoryBudget): HistoryCompaction {
    const pictures = this.shownPictureTokens();
    if (pictures > pictureTokens) this.dropPictures(pictureTokens * COMPACT_TO);
    const text = this.textTokens();
    if (text > textTokens) this.dropText(textTokens * COMPACT_TO);
    const removed = [
      { section: 'run history', tokens: text - this.textTokens() },
      { section: 'run history pictures', tokens: pictures - this.shownPictureTokens() },
    ].filter(({ tokens }) => tokens > 0);
    // The provider writes everything again after a compaction, so the superseded copies go now.
    if (removed.length > 0) this.forgetProject();
    return {
      removedTokenEstimate: removed.reduce((sum, { tokens }) => sum + tokens, 0),
      removedSections: removed.map(({ section }) => section),
    };
  }

  /** The history as messages, the last one marked as the end of it. Empty before any step. */
  public messages(): AiMessage[] {
    return this.entries.map((entry, index): AiMessage => {
      const images = entry.pictures.filter((p) => p.shown).map((p) => p.image);
      return {
        role: 'user',
        content: index === 0 ? `${this.heading()}\n\n${entryText(entry)}` : entryText(entry),
        ...(images.length > 0 ? { images } : {}),
        ...(index === this.entries.length - 1 ? { historyBoundary: true } : {}),
      };
    });
  }

  /**
   * Which cut is the current one, when the history still shows an older one. It belongs with the
   * part of the request that changes every turn: the captions themselves never change.
   */
  public currentCutLine(): string {
    const stale = this.entries.some((entry) =>
      entry.pictures.some((picture) => picture.shown && this.isSuperseded(picture)),
    );
    return stale
      ? `The cut now is the cut ${this.cutState}. Any picture above captioned with another ` +
          'state of the cut shows it as it was then.'
      : '';
  }

  /**
   * The history as plain lines, for a checkpoint. The project is left out: the editor may
   * change it before the run is resumed, and a resumed run starts with a full copy.
   */
  public lines(): string[] {
    return this.entries
      .filter((entry) => entry.kind !== 'state')
      .flatMap((entry) => [
        ...entry.lines,
        ...entry.pictures.map(
          (picture) => `Step ${entry.step}: seen then, no longer shown: ${picture.caption}`,
        ),
      ]);
  }

  /** Estimated tokens of the text the budget governs, or of one kind of entry. */
  public textTokens(kind?: HistoryEntry['kind']): number {
    return this.entries
      .filter((entry) =>
        kind === undefined
          ? entry.kind === 'words' || entry.kind === 'result'
          : entry.kind === kind,
      )
      .reduce((sum, entry) => sum + estimateTokens(entryText(entry)), 0);
  }

  /** Image tokens of the pictures still shown. */
  public shownPictureTokens(): number {
    return this.entries
      .flatMap((entry) => entry.pictures)
      .reduce((sum, p) => sum + (p.shown ? estimateImageTokens(p.image) : 0), 0);
  }

  private appendPlaybook(name: string, text: string): void {
    if (this.pinned.has(name)) return;
    this.pinned.add(name);
    this.append('playbook', [text]);
  }

  private append(
    kind: HistoryEntry['kind'],
    lines: string[],
    pictures: HistoryPicture[] = [],
  ): void {
    this.entries.push({ kind, step: this.latestStep, lines, pictures });
  }

  private heading(): string {
    const omitted =
      this.omitted === 0
        ? ''
        : ` ${this.omitted} earlier ${this.omitted === 1 ? 'entry is' : 'entries are'} left out for room.`;
    return `This run so far, oldest first: what you said, what each step returned, what you saw.${omitted}`;
  }

  private isSuperseded(picture: HistoryPicture): boolean {
    return picture.cutRevision !== undefined && picture.cutRevision !== this.cutRevision;
  }

  /** Superseded pictures of the cut go first, then the oldest; the newest step's never go. */
  private dropPictures(target: number): void {
    const older = this.entries
      .filter((entry) => entry.step < this.latestStep)
      .flatMap((entry) => entry.pictures);
    const inOrder = [
      ...older.filter((picture) => this.isSuperseded(picture)),
      ...older.filter((picture) => !this.isSuperseded(picture)),
    ];
    let total = this.shownPictureTokens();
    for (const picture of inOrder) {
      if (total <= target) return;
      if (!picture.shown) continue;
      picture.shown = false;
      total -= estimateImageTokens(picture.image);
    }
  }

  /** Results are cleared first, then whole result entries, then words; oldest first each time. */
  private dropText(target: number): void {
    let total = this.textTokens();
    for (const entry of this.entries) {
      if (total <= target) return;
      if (entry.kind !== 'result' || entry.step === this.latestStep) continue;
      const before = estimateTokens(entryText(entry));
      entry.lines = entry.lines.map((line) => clearResult(line, this.opens));
      total -= before - estimateTokens(entryText(entry));
    }
    this.dropOldest('result', total - target);
    // Measured on their own, so one long new result never costs the run what it said.
    this.dropOldest('words', this.textTokens('words') - target);
  }

  /** Drop whole entries of one kind, oldest first, until `excess` tokens are gone. */
  private dropOldest(kind: 'words' | 'result', excess: number): void {
    let left = excess;
    this.entries = this.entries.filter((entry) => {
      const stays =
        left <= 0 ||
        entry.kind !== kind ||
        entry.step > this.latestStep - KEPT_STEPS ||
        entry.pictures.some((picture) => picture.shown);
      if (stays) return true;
      left -= estimateTokens(entryText(entry));
      this.omitted += 1;
      return false;
    });
  }
}

function entryText({ lines, pictures }: HistoryEntry): string {
  const shown = pictures.filter((picture) => picture.shown);
  const gone = pictures.filter((picture) => !picture.shown);
  return [
    ...lines,
    ...(shown.length === 0
      ? []
      : [
          'Attached here, in this order:',
          ...shown.map((picture, index) => `${index + 1}. ${picture.caption}`),
        ]),
    ...gone.map((picture) => `Seen then, no longer shown: ${picture.caption}`),
  ].join('\n');
}
