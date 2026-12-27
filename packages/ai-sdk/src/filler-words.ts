/**
 * @framepilot/ai-sdk/filler-words — turn spoken filler into timeline cuts (`remove_filler_words`).
 *
 * Two levels. HESITATION SOUNDS (um, uh) mean nothing, so a call cuts every one. SPOKEN FILLER
 * ("you know", "kind of", an opening "so") is ordinary words that sometimes carry the sentence,
 * so it is found by rule, reported with the words around it, and cut only when the call names it.
 *
 * WHY the second level exists: six interview runs of 2026-12-24 were asked to remove the filler
 * and left every "you know" and "kind of" in, because the tool knew only the sounds and its
 * answer, "no filler words", read as the whole truth.
 *
 * The Python sidecar mirrors this in `ai_tools/filler_words.py`; `tests/fixtures/spoken-fillers.json`
 * holds both to the same phrases.
 */
import type { AnyOperation } from '@framepilot/editor-core';
import type { Clip, Project, Track, TranscriptWord } from '@framepilot/timeline-schema';
import { heardPlacements } from './heard-placements.js';
import { type SilenceCut, cutMoments, frameSnap, wordSafeRange } from './silence-cut.js';

/** The words that are hesitation and nothing else, cut without being asked about one by one. */
export const DEFAULT_FILLER_WORDS: readonly string[] = [
  'um',
  'umm',
  'uh',
  'uhh',
  'uhm',
  'er',
  'erm',
  'ah',
  'ahh',
  'hmm',
  'hm',
  'mm',
  'mhm',
];

/** Seconds kept on each side of a filler so the cut never clips the neighbouring word. */
export const DEFAULT_FILLER_PAD_SECONDS = 0.04;

/** Which spoken filler to cut: every one found, or those at these timeline seconds. */
export type SpokenFillerChoice = 'all' | readonly number[];

export interface FillerCutOptions {
  /** The recording whose words are cut; default: every asset the transcript speaks for. */
  readonly assetId?: string | undefined;
  readonly trackId?: string | undefined;
  /** Words or phrases to cut in place of {@link DEFAULT_FILLER_WORDS}. */
  readonly words?: readonly string[] | undefined;
  readonly spokenFillers?: SpokenFillerChoice | undefined;
  readonly padSeconds?: number | undefined;
}

/** One spoken filler as the viewer hears it, with the cut that removes it from each track. */
export interface SpokenFiller {
  /** Timeline second it starts at: how a call names it. */
  readonly at: number;
  readonly phrase: string;
  /** The words around it, the filler itself in brackets. */
  readonly heard: string;
  readonly cuts: readonly SilenceCut[];
}

const EPS = 1e-6;

/** Lower case, with punctuation gone and apostrophes kept, so "we'll" is not "well". */
const normaliseWord = (word: string): string =>
  word
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}']/gu, '');

/** A run of consecutive transcript words, both ends included. */
interface WordSpan {
  readonly first: number;
  readonly last: number;
}

type SpanFinder = (words: readonly TranscriptWord[]) => WordSpan[];

/** Every place one of `phrases` is said, whatever it means there. */
function phraseSpans(phrases: readonly string[]): SpanFinder {
  const wanted = phrases
    .map((phrase) => phrase.split(/\s+/).map(normaliseWord))
    .filter((tokens) => tokens.every((token) => token !== ''));
  return (words) => {
    const said = words.map((word) => normaliseWord(word.word));
    return said.flatMap((_, first) => {
      const match = wanted.find((tokens) => tokens.every((token, i) => said[first + i] === token));
      return match === undefined ? [] : [{ first, last: first + match.length - 1 }];
    });
  };
}

// ---------------------------------------------------------------------------
// Spoken filler: which uses are only filler
// ---------------------------------------------------------------------------

/** A silence this long between two words sets them apart as a comma would. */
const PAUSE_SECONDS = 0.2;
const CLAUSE_END = /[,.;:?!…—–-]["'”’)\]]*$/u;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/u;

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '));

/** "do you know", "as you know": the phrase is the clause's own verb. */
const BEFORE_REAL_YOU_KNOW = setOf(
  "do don't did didn't as if that what whatever how when all everything anything because let " +
    "should would could can can't might may will won't to than who",
);
/** "you know the answer": what follows is the thing known. */
const AFTER_REAL_YOU_KNOW = setOf(
  'the a an that this these those what how why who when where which if whether it him her them ' +
    'me us about of my your his our their its nothing something everything',
);
const BEFORE_REAL_I_MEAN = setOf('what do did if that how when whatever which');
const AFTER_REAL_I_MEAN = setOf('it that this to by');
/** "a kind of", "what kind of", "the same kind of": a sort of thing, not a hedge. */
const BEFORE_REAL_KIND_OF = setOf(
  'a an the this that these those what which whatever some any every each one another other same ' +
    'different no certain my your his her its our their right wrong only new best worst',
);
/** "a strange kind of": the article one word further back. */
const ARTICLE_BEFORE_REAL_KIND_OF = setOf('a an the this that what some any every another');
const AFTER_REAL_LIKE = setOf(
  'i we you he she they it this that these those the a an most many any all other my your our',
);
const AFTER_REAL_SO = setOf('that far much many long few little if');
const AFTER_REAL_WELL = setOf('done known before after over beyond above below under enough');

/** What a rule may ask about one place in the transcript. */
interface Place {
  /** Normalised word `offset` places from the phrase; only within the same clause. */
  readonly before: (offset?: number) => string;
  readonly after: string;
  /** Set apart from the words before / after by punctuation, a pause, or the end. */
  readonly openedApart: boolean;
  readonly closedApart: boolean;
  readonly startsSentence: boolean;
  /** The phrase as written, punctuation included. */
  readonly written: string;
}

const isHedge = (place: Place): boolean =>
  !BEFORE_REAL_KIND_OF.has(place.before()) && !ARTICLE_BEFORE_REAL_KIND_OF.has(place.before(2));

/** Each phrase, and the uses of it that are only filler. English; others simply never match. */
const SPOKEN_FILLERS: Readonly<Record<string, (place: Place) => boolean>> = {
  'you know': (place) =>
    !BEFORE_REAL_YOU_KNOW.has(place.before()) && !AFTER_REAL_YOU_KNOW.has(place.after),
  'i mean': (place) =>
    !BEFORE_REAL_I_MEAN.has(place.before()) &&
    !AFTER_REAL_I_MEAN.has(place.after) &&
    !(place.closedApart && !place.openedApart),
  'kind of': isHedge,
  'sort of': isHedge,
  // Before a hedge ("like kind of two"), set apart (", like,"), or opening a sentence.
  like: (place) =>
    place.after === 'kind' ||
    place.after === 'sort' ||
    (place.openedApart && place.closedApart) ||
    (place.startsSentence && !AFTER_REAL_LIKE.has(place.after)),
  so: (place) => place.startsSentence && !AFTER_REAL_SO.has(place.after),
  well: (place) => place.startsSentence && !AFTER_REAL_WELL.has(place.after),
  basically: () => true,
  actually: (place) => place.before() !== 'not' && !place.before().endsWith("n't"),
  right: (place) => place.openedApart && /\?/.test(place.written),
};
const findSpokenPhrases = phraseSpans(Object.keys(SPOKEN_FILLERS));

function placeOf(words: readonly TranscriptWord[], { first, last }: WordSpan): Place {
  /** Whether something separates word `i` from the one after it. */
  const apart = (i: number): boolean => {
    const word = words[i];
    const next = words[i + 1];
    if (word === undefined || next === undefined) return true;
    return CLAUSE_END.test(word.word) || next.start - word.end >= PAUSE_SECONDS;
  };
  const previous = words[first - 1];
  return {
    before: (offset = 1) => {
      for (let i = 1; i <= offset; i += 1) if (apart(first - i)) return '';
      return normaliseWord(words[first - offset]!.word);
    },
    after: apart(last) ? '' : normaliseWord(words[last + 1]!.word),
    openedApart: apart(first - 1),
    closedApart: apart(last),
    startsSentence: previous === undefined || SENTENCE_END.test(previous.word),
    written: words[last]!.word,
  };
}

const phraseOf = (words: readonly TranscriptWord[], { first, last }: WordSpan): string =>
  words
    .slice(first, last + 1)
    .map((word) => normaliseWord(word.word))
    .join(' ');

const spokenSpans: SpanFinder = (words) =>
  findSpokenPhrases(words).filter((span) =>
    SPOKEN_FILLERS[phraseOf(words, span)]!(placeOf(words, span)),
  );

// ---------------------------------------------------------------------------
// Spans to cuts
// ---------------------------------------------------------------------------

interface FoundSpan extends WordSpan {
  readonly track: Track;
  readonly clip: Clip;
  readonly words: readonly TranscriptWord[];
  /** The cut that takes it out of each track in step with the clip. */
  readonly cuts: readonly SilenceCut[];
}

/**
 * Every span `find` names, on every clip it is heard in ({@link heardPlacements}): the
 * transcript's own timings, widened by `padSeconds`, pulled out of any neighbouring word
 * ({@link wordSafeRange}), clipped to the clip, and snapped to the frame grid. Speed-changed clips
 * are skipped, as in `silenceCuts`.
 */
function locate(project: Project, options: FillerCutOptions, find: SpanFinder): FoundSpan[] {
  const pad = options.padSeconds ?? DEFAULT_FILLER_PAD_SECONDS;
  const found: FoundSpan[] = [];
  // A tightened interview is hundreds of clips of one recording: read its words once.
  const spoken = new Map<string, { words: TranscriptWord[]; spans: WordSpan[] }>();
  const spokenIn = (assetId: string) => {
    const known = spoken.get(assetId);
    if (known !== undefined) return known;
    const words = wordsOf(project, assetId);
    const read = { words, spans: find(words) };
    spoken.set(assetId, read);
    return read;
  };
  for (const { clip, track, inStep } of heardPlacements(project, options.trackId)) {
    if (options.assetId && clip.assetId !== options.assetId) continue;
    if ((clip.speed ?? 1) !== 1) continue;
    const { words, spans } = spokenIn(clip.assetId);
    for (const span of spans) {
      const from = words[span.first]!.start;
      const to = words[span.last]!.end;
      if (to <= clip.sourceStart || from >= clip.sourceEnd) continue;
      // Never eat into the words either side; the filler itself is the range's interior.
      const others = words.filter((_, i) => i < span.first || i > span.last);
      const safe = wordSafeRange(
        Math.max(from - pad, clip.sourceStart),
        Math.min(to + pad, clip.sourceEnd),
        others,
      );
      if (safe === null) continue;
      const start = frameSnap(clip.start + (safe.start - clip.sourceStart), project.fps);
      const end = frameSnap(clip.start + (safe.end - clip.sourceStart), project.fps);
      if (end - start <= EPS) continue;
      found.push({
        ...span,
        track,
        clip,
        words,
        cuts: inStep.map(({ trackId, id }) => ({ trackId, clipId: id, start, end })),
      });
    }
  }
  return found;
}

/** Words attributed to this asset, or unattributed (a v11 single-asset file). */
const wordsOf = (project: Project, assetId: string): TranscriptWord[] =>
  project.transcript.filter((w) => w.assetId === undefined || w.assetId === assetId);

/** Words shown on each side of a spoken filler. */
const CONTEXT_WORDS = 3;

/** One word as a track plays it now, across cuts already made. */
interface PlayedWord {
  readonly clip: Clip;
  readonly word: TranscriptWord;
}

function playedWords(project: Project, track: Track): PlayedWord[] {
  const wordsByAsset = new Map<string, TranscriptWord[]>();
  return [...track.clips]
    .sort((a, b) => a.start - b.start)
    .flatMap((clip) => {
      const words = wordsByAsset.get(clip.assetId) ?? wordsOf(project, clip.assetId);
      wordsByAsset.set(clip.assetId, words);
      return words
        .filter((word) => {
          const middle = (word.start + word.end) / 2;
          return middle >= clip.sourceStart && middle < clip.sourceEnd;
        })
        .map((word) => ({ clip, word }));
    });
}

/** A span in the words its track plays around it, the span itself in brackets. */
function heardAround(
  played: readonly PlayedWord[],
  { clip, words, first, last }: FoundSpan,
): string {
  const indexOf = (index: number): number =>
    played.findIndex((entry) => entry.clip === clip && entry.word === words[index]);
  const said = (entries: readonly TranscriptWord[]): string =>
    entries.map((word) => word.word).join(' ');
  const opens = indexOf(first);
  const closes = indexOf(last);
  const around = (from: number, to: number): string =>
    said(played.slice(Math.max(0, from), to).map((entry) => entry.word));
  return [
    opens < 0 ? '' : around(opens - CONTEXT_WORDS, opens),
    `[${said(words.slice(first, last + 1))}]`,
    closes < 0 ? '' : around(closes + 1, closes + 1 + CONTEXT_WORDS),
  ]
    .filter((part) => part !== '')
    .join(' ');
}

/** Spoken filler still on the timeline, in the order it is heard. */
export function spokenFillers(project: Project, options: FillerCutOptions = {}): SpokenFiller[] {
  const heard = new Map<string, SpokenFiller>();
  const played = new Map<Track, PlayedWord[]>();
  for (const span of locate(project, options, spokenSpans)) {
    const phrase = phraseOf(span.words, span);
    const from = Math.max(span.words[span.first]!.start, span.clip.sourceStart);
    const at = Math.round((span.clip.start + from - span.clip.sourceStart) * 100) / 100;
    // Picture and its linked sound play the same moment: one filler, cut from both.
    const key = `${String(at)} ${phrase}`;
    const known = heard.get(key);
    const around = played.get(span.track) ?? playedWords(project, span.track);
    played.set(span.track, around);
    heard.set(key, {
      at,
      phrase,
      heard: known?.heard ?? heardAround(around, span),
      cuts: [...(known?.cuts ?? []), ...span.cuts],
    });
  }
  return [...heard.values()].sort((a, b) => a.at - b.at);
}

/** How far a named second may sit from the filler it names: a reading rounded to 0.1 s. */
const NAMED_WITHIN_SECONDS = 0.1;

/** The spoken filler a call chose, or an error naming what is there. */
function chosenSpokenFillers(project: Project, options: FillerCutOptions): SpokenFiller[] {
  const choice = options.spokenFillers;
  if (choice === undefined) return [];
  const found = spokenFillers(project, options);
  if (choice === 'all') return found;
  const distance = (filler: SpokenFiller, at: number): number => Math.abs(filler.at - at);
  const named = choice.map((at) => {
    const nearest = [...found].sort((a, b) => distance(a, at) - distance(b, at))[0];
    if (nearest !== undefined && distance(nearest, at) <= NAMED_WITHIN_SECONDS + EPS)
      return nearest;
    throw new Error(
      `there is no spoken filler at ${String(at)}s. ` +
        (found.length === 0
          ? 'None is on the timeline.'
          : `On the timeline now: ${listSpokenFillers(found)}.`),
    );
  });
  return [...new Set(named)];
}

/**
 * Overlapping cuts on one track joined into one. Two fillers a few hundredths apart each keep a
 * breath that reaches into the other; as separate ripples the second would take that overlap
 * again, out of the word that follows.
 */
function joinOverlaps(cuts: readonly SilenceCut[]): SilenceCut[] {
  const joined: SilenceCut[] = [];
  for (const cut of [...cuts].sort((a, b) => a.start - b.start)) {
    const index = joined.findIndex(
      (other) => other.trackId === cut.trackId && cut.start < other.end - EPS,
    );
    const other = joined[index];
    if (other === undefined) joined.push(cut);
    else joined[index] = { ...other, end: Math.max(other.end, cut.end) };
  }
  return joined;
}

/**
 * Ripple deletes for the filler `options` asks for, last to first so each delete leaves every
 * earlier position untouched, and the seconds removed.
 *
 * @throws When `spokenFillers` names a second with no filler at it.
 */
export function fillerCutOps(
  project: Project,
  options: FillerCutOptions = {},
): { ops: AnyOperation[]; cuts: SilenceCut[]; removedSeconds: number } {
  const sounds = locate(project, options, phraseSpans(options.words ?? DEFAULT_FILLER_WORDS));
  const spoken = chosenSpokenFillers(project, options).flatMap((filler) => filler.cuts);
  const cuts = joinOverlaps([...sounds.flatMap((span) => span.cuts), ...spoken]).sort(
    (a, b) => b.start - a.start,
  );
  const ops: AnyOperation[] = cuts.map((cut) => ({
    type: 'ripple_delete',
    trackId: cut.trackId,
    start: cut.start,
    end: cut.end,
  }));
  const removedSeconds = cutMoments(cuts).reduce((sum, c) => sum + (c.end - c.start), 0);
  return { ops, cuts, removedSeconds };
}

// ---------------------------------------------------------------------------
// What the model is told
// ---------------------------------------------------------------------------

/** Fillers spelled out before the rest are counted; a long interview holds hundreds. */
const LISTED_MAX = 40;

function listSpokenFillers(found: readonly SpokenFiller[]): string {
  const shown = found
    .slice(0, LISTED_MAX)
    .map((filler) => `${String(filler.at)}s "${filler.phrase}" (${filler.heard})`)
    .join('; ');
  const next = found[LISTED_MAX];
  return next === undefined
    ? shown
    : `${shown}; and ${String(found.length - LISTED_MAX)} more from ${String(next.at)}s on`;
}

const phraseCount = (found: readonly SpokenFiller[]): string =>
  `${String(found.length)} spoken-filler phrase${found.length === 1 ? '' : 's'}`;

const HOW_TO_CUT =
  'To cut them, pass spokenFillers with the seconds of the ones that are only filler here, or "all".';

/**
 * What a call that found nothing to cut looked for, and the spoken filler it left alone.
 *
 * @returns The sentence for the model, and the same fact as a clause for the editor.
 */
export function describeNoFiller(
  project: Project,
  options: FillerCutOptions,
): { readonly message: string; readonly editorReason: string } {
  const found = options.spokenFillers === undefined ? spokenFillers(project, options) : [];
  const looked = (options.words ?? DEFAULT_FILLER_WORDS).join(', ');
  if (found.length === 0) {
    return {
      message:
        `No filler words on the timeline: the transcript has none of ${looked} inside a placed ` +
        'clip, and no spoken filler such as "you know" or "kind of", so there is nothing to cut. ' +
        'Asking again with the same words will find the same.',
      editorReason: 'no filler words were found',
    };
  }
  const none = options.words === undefined ? 'No hesitation sounds' : 'None of those words';
  return {
    message:
      `${none} on the timeline (${looked}), so nothing was cut. ` +
      `${phraseCount(found)} found: ${listSpokenFillers(found)}. ${HOW_TO_CUT}`,
    editorReason:
      options.words === undefined
        ? 'no "um"s or "uh"s were found'
        : 'none of the words asked for were found',
  };
}

/**
 * The spoken filler a landed `remove_filler_words` left in, for the model's copy of the result, or
 * `''` when there is none, the call already chose, or the tool is another one.
 *
 * @param applied - The project AFTER the cut, so the seconds are the ones to pass next.
 */
export function spokenFillerNote(
  toolName: string,
  applied: Project,
  args: Record<string, unknown>,
): string {
  if (toolName !== 'remove_filler_words' || args['spokenFillers'] !== undefined) return '';
  const scope = (key: string): string | undefined =>
    typeof args[key] === 'string' && args[key] !== '' ? args[key] : undefined;
  const found = spokenFillers(applied, { assetId: scope('assetId'), trackId: scope('trackId') });
  if (found.length === 0) return '';
  const are = found.length === 1 ? 'is' : 'are';
  return ` · ${phraseCount(found)} ${are} still in: ${listSpokenFillers(found)}. ${HOW_TO_CUT}`;
}
