/**
 * @framepilot/ai-sdk/quoted-speech — text on screen that quotes what is heard.
 *
 * ## Why this exists
 *
 * A news run typed seven cards of radio talk, words and times by hand. Most came up about a second
 * before the voice, and one read "You're going to" over "Are you going to". Nothing compared the
 * text with the speech, because nothing in a project says which text is a quote. Nothing has to:
 * text whose words are mostly the words heard near it is one.
 *
 * ## What counts as a quote
 *
 * Words in quote marks, or a whole text or line of it, that agree with a run of heard words. A
 * title, a name or a paraphrase shares a word or two with the speech and stays silent. Words in
 * quote marks claim that somebody says them, so they are looked for in the whole edit; other
 * text only near where it shows, because a title may well be spoken somewhere else.
 */
import { syntheticClipKind } from '@framepilot/editor-core';
import { createLogger } from '@framepilot/shared-types';
import type { Project } from '@framepilot/timeline-schema';
import { DEFAULT_FILLER_WORDS } from './filler-words.js';
import { heardWords, type HeardWord } from './heard-speech.js';
import type { SourcePauses } from './pauses.js';
import { ToolRefusalError } from './tool-refusal.js';

const log = createLogger('ai-sdk:quoted-speech');

/** Fewest words that can be told from a coincidence, in quote marks and out of them. */
const MIN_QUOTED_WORDS = 3;
const MIN_PLAIN_WORDS = 4;
/** Share of the words that must agree, in quote marks and out of them. */
const MIN_QUOTED_AGREEMENT = 0.6;
const MIN_PLAIN_AGREEMENT = 0.7;
/** How far from the text its words are looked for first, in seconds. */
const NEAR_SECONDS = 5;
/** Text and voice this close together read as one. */
const START_TOLERANCE_SECONDS = 0.5;
/** Text gone this long before its last word ends is gone too early. */
const END_TOLERANCE_SECONDS = 0.3;

/** A pause this long sets the word beyond it apart from a quote's first or last word. */
const EDGE_PAUSE_SECONDS = 0.5;

/** Words that differ: what the text says, and what is heard there. Either can be empty. */
export interface QuoteDifference {
  readonly shown: string;
  readonly heard: string;
}

/** Where the words of a text are heard. */
export interface HeardQuote {
  /** The part of the text that is the quote. */
  readonly words: string;
  readonly start: number;
  readonly end: number;
  /** 0 to 1. */
  readonly agreement: number;
  readonly differences: readonly QuoteDifference[];
  readonly timesEstimated: boolean;
}

/** A text overlay that quotes the speech. */
export interface QuoteCard {
  readonly clipId: string;
  readonly start: number;
  readonly end: number;
  readonly quote: HeardQuote;
}

interface Token {
  readonly key: string;
  readonly raw: string;
}

interface HeardToken extends Token {
  readonly start: number;
  readonly end: number;
  readonly timeEstimated: boolean;
}

const HESITATIONS: ReadonlySet<string> = new Set(DEFAULT_FILLER_WORDS);
const NUMBER_WORDS: ReadonlySet<string> = new Set(
  (
    'zero oh one two three four five six seven eight nine ten eleven twelve thirteen fourteen ' +
    'fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ' +
    'ninety hundred thousand million billion point and percent'
  ).split(' '),
);

function tokensOf(text: string): Token[] {
  const spoken = text.normalize('NFC').replace(/(?<=\p{L})['’](?=\p{L})/gu, '’');
  return [...spoken.matchAll(/[\p{L}\p{M}\p{N}’]+/gu)].flatMap(([raw]) => {
    const key = raw.toLowerCase().replaceAll('’', '');
    return key === '' || HESITATIONS.has(key) ? [] : [{ key, raw }];
  });
}

const heardTokens = (words: readonly HeardWord[]): HeardToken[] =>
  words.flatMap(({ word, start, end, timeEstimated }) =>
    tokensOf(word).map((token) => ({ ...token, start, end, timeEstimated })),
  );

interface Candidate {
  readonly words: string;
  readonly quoted: boolean;
}

const QUOTE_MARKS = /“([^”]+)”|"([^"]+)"|«([^»]+)»|„([^“”]+)[“”]/gu;
/** "Radio: …" says who speaks; it is not part of what is said. */
const SPEAKER_LABEL = /^[^:\n]{1,30}:\s+/u;

/** "Dear Hank and John", "Nils Larson": every word that carries meaning has a capital. */
function readsAsName(words: string): boolean {
  const weighty = words.split(/\s+/u).filter((word) => /^\P{L}*\p{L}{4,}/u.test(word));
  return (
    weighty.length > 0 &&
    /\p{Ll}/u.test(words) &&
    weighty.every((word) => /^\P{L}*\p{Lu}/u.test(word))
  );
}

/** The parts of a text that could be somebody's words. */
function candidatesIn(text: string): Candidate[] {
  const quoted = [...text.matchAll(QUOTE_MARKS)].map((match) =>
    match.slice(1).find((part) => part !== undefined)!,
  );
  if (quoted.length > 0) return quoted.map((words) => ({ words, quoted: true }));
  const parts = [text, ...text.split('\n')].flatMap((part) => [
    part,
    part.replace(SPEAKER_LABEL, ''),
  ]);
  return [...new Set(parts.map((part) => part.trim()))].map((words) => ({ words, quoted: false }));
}

/** One step of an alignment: words taken from the text and from the speech, and its cost. */
type Step = readonly [shown: number, heard: number, cost: number];

const SAME: Step = [1, 1, 0];
const OTHER_WORD: Step = [1, 1, 1];
const NOT_HEARD: Step = [1, 0, 1];
const NOT_SHOWN: Step = [0, 1, 1];
/** One word written as two: "takeoff" and "take off", "weather's" and "weather is". */
const ONE_FOR_TWO: Step = [1, 2, 0];
const TWO_FOR_ONE: Step = [2, 1, 0];

/** The second word of a pair as a contraction writes it, without its apostrophe. */
const CONTRACTED: Readonly<Record<string, string>> = {
  is: 's',
  has: 's',
  are: 're',
  will: 'll',
  have: 've',
  am: 'm',
  would: 'd',
  had: 'd',
  not: 'nt',
};

const writesAsOne = (one: string, first: string, second: string): boolean =>
  one === first + second || one === first + (CONTRACTED[second] ?? second);

/**
 * Every run of heard words that agrees with `shown` closely enough, best first: the fewest
 * differing words, with the run free to start and stop anywhere in the speech.
 */
function occurrences(
  shown: readonly Token[],
  heard: readonly HeardToken[],
  minAgreement: number,
): Omit<HeardQuote, 'words'>[] {
  const rows = shown.length + 1;
  const columns = heard.length + 1;
  const cost = new Uint16Array(rows * columns);
  // Across a pause, the word beside the quote is somebody's next line, not its misheard edge.
  const pauseAfter = (index: number): boolean =>
    index >= 0 &&
    index + 1 < heard.length &&
    heard[index + 1]!.start - heard[index]!.end > EDGE_PAUSE_SECONDS;
  const steps: Step[] = new Array<Step>(rows * columns);
  for (let i = 1; i < rows; i += 1) {
    const word = shown[i - 1]!.key;
    for (let j = 0; j < columns; j += 1) {
      const at = i * columns + j;
      let best = NOT_HEARD;
      let least = cost[at - columns]! + 1;
      const consider = (step: Step): void => {
        const total = cost[at - step[0] * columns - step[1]]! + step[2];
        if (total < least || (total === least && step[0] === step[1])) {
          best = step;
          least = total;
        }
      };
      if (j > 0) {
        const other = heard[j - 1]!.key;
        consider(NOT_SHOWN);
        if (word === other) consider(SAME);
        else if (!(i === 1 && pauseAfter(j - 1)) && !(i === rows - 1 && pauseAfter(j - 2))) {
          consider(OTHER_WORD);
        }
        if (j > 1 && writesAsOne(word, heard[j - 2]!.key, other)) consider(ONE_FOR_TWO);
        if (i > 1 && writesAsOne(other, shown[i - 2]!.key, word)) consider(TWO_FOR_ONE);
      }
      cost[at] = least;
      steps[at] = best;
    }
  }
  const last = (rows - 1) * columns;
  const most = Math.floor((1 - minAgreement) * shown.length * 2);
  const found: { run: Omit<HeardQuote, 'words'>; from: number; to: number }[] = [];
  for (let j = 1; j < columns; j += 1) {
    if (cost[last + j]! > most) continue;
    const { from, differences } = traceBack(shown, heard, steps, j);
    if (from >= j) continue;
    const agreement = 1 - cost[last + j]! / Math.max(shown.length, j - from);
    if (agreement < minAgreement) continue;
    const said = heard.slice(from, j);
    const run = {
      start: said[0]!.start,
      end: said[said.length - 1]!.end,
      agreement,
      differences,
      timesEstimated: said.some((word) => word.timeEstimated),
    };
    found.push({ run, from, to: j });
  }
  // Each place once, by its best reading; the longer of two sets a misheard last word beside the
  // word it stands for.
  found.sort((a, b) => b.run.agreement - a.run.agreement || b.to - b.from - (a.to - a.from));
  const kept: typeof found = [];
  for (const one of found) {
    if (kept.every((other) => one.from >= other.to || one.to <= other.from)) kept.push(one);
  }
  return kept.map(({ run }) => run);
}

function traceBack(
  shown: readonly Token[],
  heard: readonly HeardToken[],
  steps: readonly Step[],
  end: number,
): { from: number; differences: QuoteDifference[] } {
  const columns = heard.length + 1;
  const differences: QuoteDifference[] = [];
  let i = shown.length;
  let j = end;
  // The stretch of differing words being walked through, as the positions it ends at.
  let open: { i: number; j: number } | undefined;
  const close = (): void => {
    if (open === undefined) return;
    const difference = differenceOf(shown.slice(i, open.i), heard.slice(j, open.j));
    if (difference !== undefined) differences.unshift(difference);
    open = undefined;
  };
  while (i > 0) {
    const [fromShown, fromHeard, cost] = steps[i * columns + j]!;
    if (cost === 0) close();
    else open ??= { i, j };
    i -= fromShown;
    j -= fromHeard;
  }
  close();
  return { from: j, differences };
}

/** `undefined` when the two are one number, in figures and in words. */
function differenceOf(
  shown: readonly Token[],
  heard: readonly Token[],
): QuoteDifference | undefined {
  const inFigures = (tokens: readonly Token[]): boolean =>
    tokens.length > 0 && tokens.every(({ key }) => /^\p{N}+$/u.test(key));
  const inWords = (tokens: readonly Token[]): boolean =>
    tokens.length > 0 && tokens.every(({ key }) => NUMBER_WORDS.has(key));
  if ((inFigures(shown) && inWords(heard)) || (inWords(shown) && inFigures(heard))) {
    return undefined;
  }
  const spell = (tokens: readonly Token[]): string => tokens.map(({ raw }) => raw).join(' ');
  return { shown: spell(shown), heard: spell(heard) };
}

/** Seconds between two stretches of the timeline; 0 when they meet. */
const apart = (
  a: { readonly start: number; readonly end: number },
  b: { readonly start: number; readonly end: number },
): number => Math.max(0, a.start - b.end, b.start - a.end);

/** Every place a candidate's words are heard, best agreement first. */
function placesOf({ words, quoted }: Candidate, heard: readonly HeardToken[]): HeardQuote[] {
  const agreement = quoted ? MIN_QUOTED_AGREEMENT : MIN_PLAIN_AGREEMENT;
  return occurrences(tokensOf(words), heard, agreement).map((place) => ({ words, ...place }));
}

/** Whether these words, found in the speech, are more than a title or a coincidence. */
function tellsAQuote({ words, quoted }: Candidate): boolean {
  if (quoted) return tokensOf(words).length >= MIN_QUOTED_WORDS;
  return tokensOf(words).length >= MIN_PLAIN_WORDS && !readsAsName(words);
}

/**
 * Every place the words of `text` are heard in the edit equally well, in the order they are
 * heard. The caller says they are spoken, so a name or two words will do; of several lines, the
 * one with the most words heard is the quote and the rest say whose it is.
 */
function whereHeard(project: Project, text: string): readonly HeardQuote[] {
  const heard = heardTokens(heardWords(project));
  const agreeing = ({ words, agreement }: HeardQuote): number => tokensOf(words).length * agreement;
  const best = candidatesIn(text)
    .flatMap((candidate) => {
      const places = placesOf(candidate, heard);
      return places[0] === undefined ? [] : [places];
    })
    .reduce<readonly HeardQuote[]>(
      (most, places) =>
        most[0] === undefined || agreeing(places[0]!) > agreeing(most[0]) ? places : most,
      [],
    );
  return best
    .filter((place) => place.agreement === best[0]!.agreement)
    .sort((a, b) => a.start - b.start);
}

/** Every visible text overlay whose words are heard, with where. */
export function quoteCards(project: Project, pauses?: SourcePauses): readonly QuoteCard[] {
  const texts = project.timeline.tracks.flatMap((track) =>
    track.hidden === true
      ? []
      : track.clips.flatMap((clip) => {
          if (syntheticClipKind(clip.assetId) !== 'text') return [];
          const text = clip.effects.find((effect) => effect.type === 'text')?.params.text;
          return typeof text === 'string' ? [{ clip, text }] : [];
        }),
  );
  if (texts.length === 0) return [];
  const heard = heardTokens(heardWords(project, pauses));
  if (heard.length === 0) return [];
  return texts.flatMap(({ clip, text }) => {
    const near = heard.filter((word) => apart(word, clip) <= NEAR_SECONDS);
    const candidates = candidatesIn(text).filter(tellsAQuote);
    const nearby = candidates.flatMap((candidate) => placesOf(candidate, near));
    const places =
      nearby.length > 0
        ? nearby
        : candidates.filter(({ quoted }) => quoted).flatMap((one) => placesOf(one, heard));
    // The same line said twice: the one that agrees best, then the closest.
    const [quote] = places.sort(
      (a, b) => b.agreement - a.agreement || apart(a, clip) - apart(b, clip),
    );
    return quote === undefined
      ? []
      : [{ clipId: clip.id, start: clip.start, end: clip.end, quote }];
  });
}

/** What a viewer needs to read a text, whatever the voice does. */
const MIN_HOLD_SECONDS = 1.3;
const HOLD_SECONDS_PER_WORD = 0.3;

/** When a new text overlay shows. */
export interface OverlayTiming {
  readonly start: number;
  readonly end: number;
}

/**
 * When a new text overlay shows: at the times given, or, where one is left out, while its own
 * words are heard. A single time given picks between places: the nearest one.
 *
 * The end leaves time to read it, but not past the next clip on its track or the end of the edit.
 *
 * @throws ToolRefusalError when the words are not heard, or are heard in several places alike.
 */
export function overlayTiming(
  project: Project,
  overlay: {
    readonly text: string;
    readonly trackId?: string | undefined;
    readonly start?: number | undefined;
    readonly end?: number | undefined;
  },
): OverlayTiming {
  const { text, start, end } = overlay;
  if (start !== undefined && end !== undefined) return { start, end };
  const places = whereHeard(project, text);
  const first = places[0];
  if (first === undefined) {
    throw new ToolRefusalError(
      'Without both start and end the text shows while its words are heard, and these words are ' +
        'not heard in the edit. Give both times, or write the words as they are spoken.',
    );
  }
  const near = start ?? end;
  if (near === undefined && places.length > 1) {
    const times = places.map((place) => `${at(place.start)}s`).join(', ');
    throw new ToolRefusalError(
      `These words are heard ${String(places.length)} times, at ${times}. Give the start nearest ` +
        'to the one you mean.',
    );
  }
  const place =
    near === undefined
      ? first
      : places.reduce((best, one) =>
          Math.abs(one.start - near) < Math.abs(best.start - near) ? one : best,
        );
  const hold = Math.max(MIN_HOLD_SECONDS, HOLD_SECONDS_PER_WORD * tokensOf(text).length);
  const clips = project.timeline.tracks.flatMap((track) => track.clips);
  const next = project.timeline.tracks
    .find((track) => track.id === overlay.trackId)
    ?.clips.filter((clip) => clip.start >= place.end);
  const room = Math.min(
    ...(next ?? []).map((clip) => clip.start),
    Math.max(...clips.map((clip) => clip.end)),
  );
  return { start: place.start, end: Math.max(place.end, Math.min(place.start + hold, room)) };
}

const at = (seconds: number): string => String(Number(seconds.toFixed(2)));

function describeDifference({ shown, heard }: QuoteDifference): string {
  if (shown === '') return `leaves out "${heard}"`;
  if (heard === '') return `has "${shown}", which the transcript does not`;
  return `has "${shown}" where the transcript has "${heard}"`;
}

/** What is off between a quote and the voice, or `undefined` when they agree. */
export function describeQuote({ start, end, quote }: QuoteCard): string | undefined {
  const offTime =
    !quote.timesEstimated &&
    (Math.abs(quote.start - start) > START_TOLERANCE_SECONDS ||
      quote.end - end > END_TOLERANCE_SECONDS);
  const facts = [
    ...(offTime
      ? [`shows ${at(start)}–${at(end)}s, its words are heard ${at(quote.start)}–${at(quote.end)}s`]
      : []),
    ...quote.differences.map(describeDifference),
  ];
  if (facts.length === 0) return undefined;
  return `"${quote.words.replace(/\s+/gu, ' ')}" ${facts.join('; ')}`;
}

/** Most cards named in one note. */
const NOTE_MAX_CARDS = 6;

/**
 * The quotes an edit placed, changed or moved the speech under, where text and voice disagree,
 * for the model's copy of the result. `''` when they agree.
 *
 * @param before - The working copy the edit was applied to.
 * @param after - The working copy the edit produced.
 * @param pauses - Where each recording's speech stops, when it was measured.
 */
export function quotedSpeechNote(before: Project, after: Project, pauses?: SourcePauses): string {
  // The edit has already applied and validated; a description that fails costs a log line.
  try {
    return describeChangedQuotes(before, after, pauses);
  } catch (error) {
    log.warn('quoted-speech note skipped; the edit stands', { error: String(error) });
    return '';
  }
}

function describeChangedQuotes(
  before: Project,
  after: Project,
  pauses: SourcePauses | undefined,
): string {
  const now = quoteCards(after, pauses);
  const was = new Map(quoteCards(before, pauses).map((card) => [card.clipId, card]));
  if (now.length === 0 && was.size === 0) return '';
  const clips = (project: Project): Map<string, string> =>
    new Map(
      project.timeline.tracks.flatMap((track) =>
        track.clips.map((clip) => [clip.id, JSON.stringify(clip)] as const),
      ),
    );
  const clipsBefore = clips(before);
  const clipsNow = clips(after);
  const parts = now.flatMap((card) => {
    const fact = describeQuote(card);
    if (fact === undefined) return [];
    const earlier = was.get(card.clipId);
    const same =
      clipsBefore.get(card.clipId) === clipsNow.get(card.clipId) &&
      earlier !== undefined &&
      describeQuote(earlier) === fact;
    return same ? [] : [`${card.clipId} ${fact}`];
  });
  const quoted = new Set(now.map((card) => card.clipId));
  for (const card of was.values()) {
    if (quoted.has(card.clipId) || !clipsNow.has(card.clipId)) continue;
    // New words, or a title now: only speech that went away under the same text is news.
    if (textOf(before, card.clipId) !== textOf(after, card.clipId)) continue;
    parts.push(`${card.clipId} "${card.quote.words}" no longer has its words heard near it`);
  }
  if (parts.length === 0) return '';
  const more = parts.length - NOTE_MAX_CARDS;
  return (
    ` · text and voice: ${parts.slice(0, NOTE_MAX_CARDS).join('; ')}` +
    (more > 0 ? `; and ${String(more)} more` : '')
  );
}

function textOf(project: Project, clipId: string): unknown {
  return project.timeline.tracks
    .flatMap((track) => track.clips)
    .find((clip) => clip.id === clipId)
    ?.effects.find((effect) => effect.type === 'text')?.params.text;
}
