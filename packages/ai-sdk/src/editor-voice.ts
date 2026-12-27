/**
 * @framepilot/ai-sdk/editor-voice — the boundary between text written for the model and
 * text a video editor reads.
 *
 * ## Why this exists
 *
 * The SDK speaks to two readers. The model needs ids, tool names and parameter names, because
 * those are what its next call is made of. The editor needs none of them: an id is a string
 * they have never seen, and a tool name is a name for machinery they cannot operate. Until
 * this module the two readers shared sentences, and the editor was shown:
 *
 *     Skipped: 5 proposed changes did not validate (Refused "set_text_style": text__T1_600
 *     already has the xPercent, yPercent you gave, so nothing changed — it is done. …)
 *
 * (desktop run `b1bfc5b9`, 2026-10-04). That is not one bad string. The 454 conversations the
 * desktop app had stored held the same shape in the end-of-run receipt, the "did not land"
 * warning, tool cards, self-check notes and review findings — every place a sentence
 * composed for the model was forwarded to the person.
 *
 * ## Two layers, and why both
 *
 * The real fix is authorship: each surface says what the editor needs in editing language
 * (see `orchestrator.ts#agentCompletionReport`, `names.ts`, the agent contract's rule on
 * tool names). That is what makes the text good.
 *
 * This module is the guarantee underneath it, the same shape as ADR 0130's narration
 * boundary: a prompt is a request and an authored sentence is one call site among hundreds,
 * so the kernel also enforces, at the single point events leave the SDK, that no internal
 * identifier reaches the editor. An id becomes the name the timeline shows for that thing; a
 * tool name becomes plain words. The projection is closed-set — it rewrites only tokens the
 * project or the registry define, or that carry the SDK's own id shape — so it cannot
 * rewrite ordinary prose, and it is idempotent, so applying it twice is applying it once.
 *
 * ## What it deliberately leaves alone
 *
 * - `tool_result` (its summary, result and input) and `run_state`: what the host's cards
 *   parse, what a run resumes from, and what a developer reads a failed run from — an
 *   exported run must still say which call failed on which id. None of it is on screen
 *   until the editor opens a row, and the sidebar projects what it prints there with this
 *   same voice ({@link EditorVoice.notice}).
 * - A track id shaped like a lane name (`V1`, `A2`): that is editing vocabulary.
 * - File names. `raw_x59_first_flight_broll.mp4` is what the editor called their footage.
 */
import { effectLayersOf, type Project } from '@framepilot/timeline-schema';
import { findEffect } from '@framepilot/timeline-schema/effect-catalog';
import type { AiEvent, PlanStep, Reference } from './events.js';
import { projectNames } from './names.js';

/** A streaming projector for model prose: feed deltas, get text that is safe to show. */
export interface EditorTextStream {
  /** Feed one raw delta; returns the text that can be shown now (may be ''). */
  push(chunk: string): string;
  /** End of stream: returns whatever is still held (may be ''). */
  flush(): string;
}

/** The editor-facing projection for one run. Stateful only in what ids it has learned. */
export interface EditorVoice {
  /**
   * Learn the names of everything in `project`. Cumulative: a clip a later edit deletes
   * keeps its name, because a sentence written before the delete may still mention it.
   */
  observe(project: Project): void;
  /**
   * Project a sentence the MODEL wrote: ids the project knows, registry tool names and
   * their parameter names, and anything carrying the SDK's id shape.
   */
  prose(text: string): string;
  /**
   * Project a sentence the HARNESS wrote for a notice, a card or a finding. Everything
   * {@link prose} does, and any other snake_case or camelCase identifier as well — in
   * text the SDK authored, an identifier is never something the editor typed.
   */
  notice(text: string): string;
  /** A streaming {@link prose} for assistant deltas. */
  stream(): EditorTextStream;
  /** One event with its editor-visible text fields projected. Returns `event` when nothing moved. */
  event<E extends AiEvent>(event: E): E;
}

export interface EditorVoiceOptions {
  /** Every registered tool name. Closed set: only these are treated as tool names in prose. */
  readonly toolNames: readonly string[];
  /** Every parameter name any tool takes. Closed set, for camelCase names in prose. */
  readonly parameterNames?: readonly string[];
  /** The project the run starts from. */
  readonly project?: Project;
}

/** A lane name as the timeline header writes it (`V1`, `A2`, `T1`, `C1`, `FX3`). */
const LANE_NAME = /^(?:V|A|T|C|FX|L)\d+$/;

/** An id minted by the SDK or the editor core: segments joined by a double underscore. */
const MINTED_ID = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*__[A-Za-z0-9_]+$/;

/** An evidence handle the run history files a read under. */
const EVIDENCE_HANDLE = /^ev_\d+$/;

/** A lowercase identifier with underscores: a tool, an operation type, an enum code. */
const SNAKE_IDENTIFIER = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

/** A lower-camel identifier: a parameter name. */
const CAMEL_IDENTIFIER = /^[a-z]+[0-9]*(?:[A-Z][a-z0-9]+)+$/;

/** Lower-camel words that are names people write, not parameters. */
const CAMEL_WORDS: ReadonlySet<string> = new Set([
  'iPhone',
  'iPad',
  'iPod',
  'iMac',
  'iMovie',
  'iCloud',
  'iTunes',
  'iMessage',
  'eBay',
  'eSports',
  'macOS',
  'iOS',
  'tvOS',
  'watchOS',
  'visionOS',
  'iPadOS',
  'kHz',
  'mHz',
  'dB',
  'dBFS',
  'dBTP',
  'mAh',
  'pH',
]);

/** What a minted id is called when the project no longer (or does not yet) hold it. */
const MINTED_KIND_WORDS: Readonly<Record<string, string>> = {
  text: 'a text overlay',
  shape: 'a shape',
  caption: 'a caption',
  clip: 'a clip',
  sticker: 'a sticker',
};

/** `set_text_style` → `set text style`; `xPercent` → `x percent`. */
function asWords(identifier: string): string {
  return identifier
    .replace(/_+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim();
}

/** A candidate token with the quote characters hugging it, if any. */
const TOKEN = /(["'`“‘]?)([A-Za-z0-9_]+)(["'`”’]?)/g;

/** The opening quote a closing quote pairs with. */
const QUOTE_PAIRS: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '`': '`',
  '”': '“',
  '’': '‘',
};

/**
 * Something written like a file name: `raw_x59_first_flight_broll.mp4`, `my-clip_v2.mov`.
 * The extension has to start with a letter, so `1.567s` and `0.4s–5.967s` are not one.
 */
// The stem is bounded so a long run of name characters with no extension costs linear time,
// not quadratic: an unbounded `*` re-scans the run from every start (CodeQL js/polynomial-redos).
const FILE_NAME = /[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}\.[A-Za-z][A-Za-z0-9]{1,4}(?![A-Za-z0-9_])/g;

/**
 * The tail of a stream that cannot be judged yet: a token still being written, with any
 * quote opening it, and the dots and hyphens that may turn out to make it a file name.
 */
/** How much of a stream may be held back while a token completes. */
const STREAM_HOLD_MAX_CHARS = 160;

// Bounded at the hold limit for the same linear-time reason as FILE_NAME. A longer token
// still yields a tail over the limit, so `push` releases it exactly as before.
const UNSETTLED_TAIL = new RegExp(
  `["'\`“‘]?[A-Za-z0-9_][A-Za-z0-9_.-]{0,${STREAM_HOLD_MAX_CHARS}}["'\`”’]?$`,
);

/**
 * Create the editor-facing projection for one run.
 *
 * @param options - The registry's tool and parameter names, and the starting project.
 * @returns A voice that learns names as the run edits and projects text on the way out.
 */
export function createEditorVoice(options: EditorVoiceOptions): EditorVoice {
  const toolNames = new Set(options.toolNames);
  const parameterNames = new Set(options.parameterNames ?? []);
  /** id → the name the editor knows it by. */
  const labels = new Map<string, string>();
  /** File names with spaces in them, which {@link FILE_NAME} cannot recognise as one name. */
  const spacedFileNames = new Set<string>();

  const observe = (project: Project): void => {
    const names = projectNames(project);
    for (const asset of project.assets ?? []) {
      const label = names.asset(asset.id);
      if (label === asset.id) continue;
      labels.set(asset.id, label);
      if (/\s/.test(label)) spacedFileNames.add(label);
    }
    for (const track of project.timeline.tracks) {
      // A plain word ("titles") or a lane name ("V1") is already something an editor reads.
      if (/[_\d]/.test(track.id) && !LANE_NAME.test(track.id)) {
        const label = names.track(track.id);
        if (label !== track.id) labels.set(track.id, label);
      }
      for (const clip of track.clips) {
        const label = names.clip(clip.id);
        if (label !== clip.id) labels.set(clip.id, label);
        // `?? []`: a project handed over by a caller that never parsed it has no defaults.
        for (const effect of clip.effects ?? []) {
          // An effect on a clip is addressed as `<clip>__<kind>`; it reads as the clip.
          if (label !== clip.id) labels.set(effect.id, label);
        }
      }
      for (const layer of effectLayersOf(track)) {
        labels.set(layer.id, `the ${findEffect(layer.effectId)?.label ?? 'effect'} effect`);
      }
    }
  };
  if (options.project) observe(options.project);

  /** The editor's word for `token`, or `undefined` to leave it exactly as written. */
  const replacement = (token: string, strict: boolean): string | undefined => {
    const label = labels.get(token);
    if (label !== undefined) return label;
    if (EVIDENCE_HANDLE.test(token)) return '';
    if (MINTED_ID.test(token)) {
      return MINTED_KIND_WORDS[token.slice(0, token.indexOf('__'))] ?? 'an item';
    }
    if (toolNames.has(token) && token.includes('_')) return asWords(token);
    if (parameterNames.has(token) && CAMEL_IDENTIFIER.test(token) && !CAMEL_WORDS.has(token)) {
      return asWords(token);
    }
    if (!strict) return undefined;
    if (SNAKE_IDENTIFIER.test(token)) return asWords(token);
    if (CAMEL_IDENTIFIER.test(token) && !CAMEL_WORDS.has(token)) return asWords(token);
    return undefined;
  };

  /** Where `text` holds a file name — the editor's own word for their footage. */
  const fileNameSpans = (text: string): readonly (readonly [number, number])[] => {
    const spans: [number, number][] = [];
    for (const match of text.matchAll(FILE_NAME)) {
      spans.push([match.index, match.index + match[0].length]);
    }
    for (const name of spacedFileNames) {
      for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length)) {
        spans.push([at, at + name.length]);
      }
    }
    return spans;
  };

  const project = (text: string, strict: boolean): string => {
    if (text === '') return text;
    const fileNames = fileNameSpans(text);
    const out = text.replace(
      TOKEN,
      (match: string, open: string, token: string, close: string, at: number) => {
        const start = at + open.length;
        if (fileNames.some(([from, to]) => start >= from && start < to)) return match;
        const words = replacement(token, strict);
        if (words === undefined) return match;
        // A quoted identifier loses its quotes: the name is not a string literal any more.
        const paired = open !== '' && close !== '' && QUOTE_PAIRS[close] === open;
        return paired ? words : `${open}${words}${close}`;
      },
    );
    if (out === text) return text;
    // A removed handle leaves its brackets and a doubled space behind.
    return out
      .replace(/\s*\[\s*\]/g, '')
      .replace(/\(\s*\)/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ +([.,;:!?])/g, '$1');
  };

  const prose = (text: string): string => project(text, false);
  const notice = (text: string): string => project(text, true);

  const stream = (): EditorTextStream => {
    let held = '';
    return {
      push(chunk: string): string {
        held += chunk;
        const tail = UNSETTLED_TAIL.exec(held);
        // Nothing unsettled, or a tail too long to be a token: release everything.
        if (tail === null || tail[0].length > STREAM_HOLD_MAX_CHARS) {
          const out = prose(held);
          held = '';
          return out;
        }
        const ready = held.slice(0, tail.index);
        held = tail[0];
        return prose(ready);
      },
      flush(): string {
        const out = prose(held);
        held = '';
        return out;
      },
    };
  };

  const references = (refs: readonly Reference[] | undefined): readonly Reference[] | undefined => {
    if (refs === undefined) return undefined;
    let moved = false;
    const next = refs.map((ref) => {
      const label =
        labels.get(ref.label) ?? (MINTED_ID.test(ref.label) ? notice(ref.label) : ref.label);
      if (label === ref.label) return ref;
      moved = true;
      return { ...ref, label };
    });
    return moved ? next : refs;
  };

  const planSteps = (steps: readonly PlanStep[]): readonly PlanStep[] => {
    let moved = false;
    const next = steps.map((step) => {
      const label = prose(step.label);
      const detail = step.detail === undefined ? undefined : notice(step.detail);
      if (label === step.label && detail === step.detail) return step;
      moved = true;
      return { ...step, label, ...(detail === undefined ? {} : { detail }) };
    });
    return moved ? next : steps;
  };

  const event = <E extends AiEvent>(input: E): E => {
    const e = input as AiEvent;
    switch (e.type) {
      case 'assistant_message': {
        const text = prose(e.text);
        return (text === e.text ? e : { ...e, text }) as E;
      }
      case 'notification': {
        const text = notice(e.text);
        const detail = e.detail === undefined ? undefined : notice(e.detail);
        if (text === e.text && detail === e.detail) return input;
        return { ...e, text, ...(detail === undefined ? {} : { detail }) } as E;
      }
      case 'warning': {
        const text = notice(e.text);
        return (text === e.text ? e : { ...e, text }) as E;
      }
      case 'error': {
        const message = notice(e.message);
        return (message === e.message ? e : { ...e, message }) as E;
      }
      case 'review_finding': {
        const detail = notice(e.detail);
        return (detail === e.detail ? e : { ...e, detail }) as E;
      }
      case 'progress': {
        const label = notice(e.label);
        return (label === e.label ? e : { ...e, label }) as E;
      }
      case 'plan': {
        const steps = planSteps(e.steps);
        return (steps === e.steps ? e : { ...e, steps }) as E;
      }
      case 'tool_call': {
        if (e.title === undefined) return input;
        const title = notice(e.title);
        return (title === e.title ? e : { ...e, title }) as E;
      }
      case 'ask': {
        const question = prose(e.question);
        const options = e.options?.map((option) => {
          const label = prose(option.label);
          const description =
            option.description === undefined ? undefined : prose(option.description);
          return label === option.label && description === option.description
            ? option
            : { label, ...(description === undefined ? {} : { description }) };
        });
        const sameOptions =
          options === undefined || options.every((option, i) => option === e.options?.[i]);
        if (question === e.question && sameOptions) return input;
        return { ...e, question, ...(options === undefined ? {} : { options }) } as E;
      }
      case 'timeline_action': {
        const detail = notice(e.detail);
        const refs = references(e.refs);
        if (detail === e.detail && refs === e.refs) return input;
        return { ...e, detail, ...(refs === undefined ? {} : { refs }) } as E;
      }
      case 'reference': {
        const refs = references(e.refs);
        return (refs === e.refs || refs === undefined ? e : { ...e, refs }) as E;
      }
      default:
        return input;
    }
  };

  return { observe, prose, notice, stream, event };
}
