/**
 * Caption segmentation — turning a flat word-level transcript into readable cues.
 *
 * This is the single authoritative segmenter for the whole product (ADR 0071).
 * Before it there were two, which disagreed: the Captions panel chunked every N
 * words regardless of what was being said, and the AI recipe path broke on
 * pauses over 0.8s — so captioning the same project two ways produced two
 * different cue sets.
 *
 * WHY scored break points rather than greedy chunking: where a caption breaks is
 * the single biggest determinant of whether it reads well. Fixed-N chunking
 * splits "I went to the / store and bought / milk" — ending lines on "the" and
 * "and" — because it cannot see the sentence. Professional subtitle practice
 * (BBC/Netflix house style, and what AutoCut/CapCut approximate) is to break at
 * the highest syntactic level available: after sentence-final punctuation first,
 * then at a clause boundary, then at a pause, and never between an article or
 * preposition and the word it governs.
 *
 * So instead of asking "have I used N words yet?", this module asks, for every
 * position a cue *could* legally end: "how good a break is this?" — and takes the
 * best set of breaks for the whole run. Linguistic quality outweighs cue fullness, which is
 * why a cue may come out shorter than the limits allow.
 *
 * The pipeline, each stage independently testable and pure:
 *
 *   1. {@link splitIntoUtterances} — hard-split at silences and sentence ends
 *   1b. {@link carryStrandedWords} — "and [pause] used…" opens the next run, not a cue
 *   2. {@link packSegment}        — choose the best SET of breaks for each run
 *   3. {@link enforceReadingSpeed} — re-split cues denser than the eye can read
 *   3b. {@link coalesceSubFrameCues} — merge cues that start on one frame
 *   3c. {@link absorbUnreadableCues} — merge cues too brief to ever read
 *   4. {@link layoutLines}        — place explicit `\n` breaks within a cue
 *   5. {@link enforceTiming}      — floor short cues, bridge flicker-gaps
 *
 * Everything here is deterministic: the same words + config always yield the same
 * cues, which is what lets the web preview and the Python renderer agree, and
 * what lets a caption golden be a golden.
 */
import type { TranscriptWord } from '@framepilot/timeline-schema';
import { frameToSeconds, secondsToFrame, snapSecondsToFrame } from '../frame-grid.js';

/**
 * How a transcript should be cut into cues. Every field is a hard limit except
 * {@link CaptionSegmentConfig.maxCharsPerSecond}, which is a readability ceiling
 * applied after packing.
 */
export interface CaptionSegmentConfig {
  /** Max characters on one displayed line, before wrapping to the next. */
  readonly maxCharsPerLine: number;
  /** Max displayed lines in one cue (1 for punchy short-form, 2 for subtitles). */
  readonly maxLines: number;
  /** Max words in one cue. The one-word template family sets this to 1. */
  readonly maxWordsPerCue: number;
  /** A cue is held at least this long, so it is readable at all. */
  readonly minCueSeconds: number;
  /** A cue never spans longer than this, even mid-sentence. */
  readonly maxCueSeconds: number;
  /**
   * Reading-speed ceiling in characters per second. ~17 is the broadcast norm
   * for adults; short-form tolerates more because the text is shorter.
   */
  readonly maxCharsPerSecond: number;
  /** A silence at least this long always ends a cue — speech has stopped. */
  readonly pauseSeconds: number;
  /**
   * A gap at most this long between two cues is absorbed by extending the
   * earlier cue, so captions don't blink off and on between words.
   */
  readonly bridgeGapSeconds: number;
  /** Semantic anchors that should receive extra visual room and balanced breaks. */
  readonly emphasisWords: readonly string[];
  /**
   * Phrases that must land on ONE cue, stored as bare lowercase words joined by a
   * single space (see {@link captionSegmentConfig}). A cue break strictly inside an
   * occurrence is never taken while any other legal break exists.
   *
   * WHY a caller-supplied list and not just better heuristics: the accent renderer
   * matches an emphasis phrase within a single cue, so "stop | scrolling" split across
   * two cues is a phrase nothing on screen can accent. Which phrases matter is a
   * semantic choice the emphasis pass has already made — the segmenter cannot infer
   * it from word shapes, so the caller who is about to emphasise says so here.
   */
  readonly keepTogether: readonly string[];
}

/** A cue produced by segmentation, ready to become a caption clip. */
export interface CaptionCueDraft {
  /** Displayed text; `\n` is a deliberate line break chosen by {@link layoutLines}. */
  readonly text: string;
  /** The words this cue covers, in order, with their original timings. */
  readonly words: readonly TranscriptWord[];
  /** Cue start in timeline seconds (may precede nothing; equals the first word's start). */
  readonly start: number;
  /** Cue end in timeline seconds — may extend past the last word (see `enforceTiming`). */
  readonly end: number;
}

/**
 * Named starting points, chosen so the common cases need no tuning.
 *
 * `short-form` is the default: one or two short lines, fast turnover — the
 * Reels/TikTok register the caption templates are designed for. `subtitle`
 * follows broadcast convention (42 chars, 2 lines, 17 cps) for long-form work.
 * `one-word` serves the one-word template family, where every word is its own
 * cue and the only real constraint is that each is held long enough to read.
 */
/**
 * The most words any preset lets one cue carry — the bar a cue has to clear before it is
 * a "block" rather than a caption. Derived from the presets below, never a second number:
 * `verify_captions` used a private 12 while the `subtitle` preset segments to 14, so a
 * correctly captioned talk failed its own verification (15 of 262 cues) and the model,
 * told to "regenerate through the segmenter", re-captioned the whole thing in another
 * preset — 700 operations to fix nothing (s9-live-all captions-plain).
 */
export const MAX_CAPTION_CUE_WORDS = 14;

/**
 * The shortest on-screen window any caption cue may have — the `one-word` preset's
 * `minCueSeconds`, the lowest hold of every preset. Nothing shorter is a caption; it is
 * a flicker.
 *
 * ONE number for the segmenter and for `verify_captions` (which re-exports it through
 * `ai-sdk/src/caption-style-facts.ts`). They used to hold it separately, and the
 * segmenter never applied it at all: on a real 50 s talking head `caption_the_edit` wrote
 * "Hi," for 0.13 s, verification then reported that cue below this floor, and the agent
 * spent whole turns hand-merging cues, re-ran the segmenter, got the same flash back, and
 * looped. {@link absorbUnreadableCues} now guarantees the segmenter's own output clears
 * the floor its verifier checks.
 */
export const MIN_CAPTION_CUE_SECONDS = 0.25;

export const CAPTION_SEGMENT_PRESETS = {
  'short-form': {
    maxCharsPerLine: 24,
    maxLines: 2,
    maxWordsPerCue: 6,
    minCueSeconds: 0.5,
    maxCueSeconds: 3.5,
    maxCharsPerSecond: 24,
    pauseSeconds: 0.55,
    bridgeGapSeconds: 0.3,
    emphasisWords: [],
    keepTogether: [],
  },
  subtitle: {
    maxCharsPerLine: 42,
    maxLines: 2,
    maxWordsPerCue: MAX_CAPTION_CUE_WORDS,
    minCueSeconds: 0.8,
    maxCueSeconds: 6,
    maxCharsPerSecond: 17,
    pauseSeconds: 0.7,
    bridgeGapSeconds: 0.24,
    emphasisWords: [],
    keepTogether: [],
  },
  'one-word': {
    maxCharsPerLine: 20,
    maxLines: 1,
    maxWordsPerCue: 1,
    minCueSeconds: MIN_CAPTION_CUE_SECONDS,
    maxCueSeconds: 2,
    maxCharsPerSecond: 60,
    pauseSeconds: 0.55,
    bridgeGapSeconds: 0.12,
    emphasisWords: [],
    keepTogether: [],
  },
} as const satisfies Record<string, CaptionSegmentConfig>;

/** Name of a {@link CAPTION_SEGMENT_PRESETS} entry. */
export type CaptionSegmentPresetName = keyof typeof CAPTION_SEGMENT_PRESETS;

/** The preset used when a caller expresses no preference. */
export const DEFAULT_CAPTION_SEGMENT_PRESET: CaptionSegmentPresetName = 'short-form';

/**
 * Build a config from a preset plus overrides, clamped to sane bounds.
 *
 * WHY clamping rather than validating: this is fed by UI sliders and by AI tool
 * arguments, and a nonsensical value (0 words per cue, a negative duration) must
 * degrade to the nearest workable setting rather than throw or, worse, loop
 * forever looking for a legal break.
 */
export function captionSegmentConfig(
  preset: CaptionSegmentPresetName = DEFAULT_CAPTION_SEGMENT_PRESET,
  overrides: Partial<CaptionSegmentConfig> = {},
): CaptionSegmentConfig {
  const base = CAPTION_SEGMENT_PRESETS[preset];
  const merged = { ...base, ...overrides };
  return {
    maxCharsPerLine: Math.max(1, Math.round(merged.maxCharsPerLine)),
    maxLines: Math.max(1, Math.round(merged.maxLines)),
    maxWordsPerCue: Math.max(1, Math.round(merged.maxWordsPerCue)),
    minCueSeconds: Math.max(0, merged.minCueSeconds),
    maxCueSeconds: Math.max(0.1, merged.maxCueSeconds),
    maxCharsPerSecond: Math.max(1, merged.maxCharsPerSecond),
    pauseSeconds: Math.max(0, merged.pauseSeconds),
    bridgeGapSeconds: Math.max(0, merged.bridgeGapSeconds),
    emphasisWords: [...new Set(merged.emphasisWords.map(bareWord).filter(Boolean))],
    // A one-word phrase has no break inside it to protect, so only runs of two or
    // more bare words are kept; de-duplicated so a repeated phrase costs nothing.
    keepTogether: [
      ...new Set(
        merged.keepTogether
          .map((phrase) => phraseWords(phrase).join(' '))
          .filter((phrase) => phrase.includes(' ')),
      ),
    ],
  };
}

/**
 * Pick the preset that suits a caption template's intended grouping.
 *
 * The template catalog already declares `suggestedWordsPerLine` (1 for the
 * one-word family), which is the only signal needed: one word per line means the
 * one-word register, a couple of words means short-form, and anything longer is
 * reading material and wants subtitle timing.
 */
export function presetForWordsPerLine(suggestedWordsPerLine: number): CaptionSegmentPresetName {
  if (suggestedWordsPerLine <= 1) return 'one-word';
  return suggestedWordsPerLine >= 7 ? 'subtitle' : 'short-form';
}

// ---------------------------------------------------------------------------
// Word classification — the linguistic signal break scoring reads
// ---------------------------------------------------------------------------

/**
 * Sentence-final punctuation. A break after one of these is the best break
 * available: the thought is complete, so the next cue starts fresh.
 * Closing quotes/brackets are allowed to trail (`said."`).
 *
 * The Devanagari danda "।" (and the double danda "॥") is the full stop of Hindi, Marathi
 * and Nepali. Without it a Hindi narration had no sentence ends at all, so every cue was cut
 * by pauses and fullness alone and ran straight through the end of one sentence into the next.
 */
const SENTENCE_END = /[.!?…।॥]["'”’)\]]*$/;

/**
 * Clause-final punctuation — a real syntactic seam, just a weaker one than a
 * sentence end. An em/en dash counts: it marks an aside boundary.
 */
const CLAUSE_END = /[,;:—–]["'”’)\]]*$/;

/**
 * An abbreviation ending in a period that is NOT a sentence end. Without this,
 * "Dr. Smith" and "vs. the" would break after the abbreviation — a wrong break
 * that reads as a dropped sentence.
 *
 * Deliberately excludes "no." (as in "No. 5"): a spoken "No." is a complete
 * sentence far more often than it is an ordinal abbreviation, and treating it as
 * an abbreviation silently glued it to the next sentence.
 */
const ABBREVIATION = /^(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|fig|approx)\.$/i;

/**
 * Function words that must not be left stranded at the end of a cue: an article,
 * preposition, auxiliary, or conjunction belongs with what follows it. Breaking
 * after "the" or "to" is the most recognisable amateur subtitle mistake.
 */
const TRAILING_FUNCTION_WORDS = new Set([
  // Articles and determiners
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their',
  'some',
  'any',
  'no',
  'every',
  'each',
  'same',
  // Prepositions
  'of',
  'to',
  'in',
  'on',
  'at',
  'by',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'over',
  'under',
  'about',
  'as',
  'than',
  'through',
  'between',
  'against',
  'towards',
  'toward',
  'within',
  'without',
  'during',
  'along',
  // Auxiliaries and copulas
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'am',
  'do',
  'does',
  'did',
  'has',
  'have',
  'had',
  'will',
  'would',
  'can',
  'could',
  'should',
  'shall',
  'may',
  'might',
  'must',
  // Coordinators and subordinators
  'and',
  'or',
  'but',
  'nor',
  'so',
  'yet',
  'if',
  'because',
  'while',
  'when',
  'which',
  'who',
  'whom',
  'whose',
  'not',
  'then',
  'where',
  'how',
  'what',
  'why',
  'until',
  'unless',
  'although',
  'though',
  'whereas',
  // Subject pronouns: never an object, so the verb always follows
  'i',
  'we',
  'he',
  'she',
  'they',
  // Subject or object: see PRONOUNS_EITHER_WAY
  'you',
  'it',
  // Adverbs that lean on the word they modify
  'just',
  'very',
  'really',
]);

/**
 * Contractions that end in an auxiliary ("we're", "it's", "that'll") or a negated one
 * ("don't"): the verb or complement they govern comes next. A possessive ("the crew's") is
 * not listed, because the same spelling also closes a phrase.
 */
const STRANDED_CONTRACTION =
  /^(?:(?:i|you|we|they|he|she|it|that|there|who|what|let)'(?:s|re|ll|ve|m|d)|\p{L}+n't)$/u;

/** Words that say how much or which kind, and mean nothing without their "of": "a lot | of". */
const OF_HEADS = new Set([
  'lot',
  'lots',
  'kind',
  'sort',
  'type',
  'couple',
  'bit',
  'part',
  'out',
  'instead',
  'because',
]);

/** Auxiliaries that can stand for a whole verb phrase: "how they would | in a manual scenario". */
const ELLIPTICAL_AUXILIARIES = new Set([
  'do',
  'does',
  'did',
  'will',
  'would',
  'can',
  'could',
  'should',
  'might',
  'must',
]);

/**
 * Pronouns that are a subject before a verb ("because it | has") and an object before a phrase
 * ("see it | in real life", "makes it | the ultimate test").
 */
const PRONOUNS_EITHER_WAY = new Set(['you', 'it']);

/** Conjunctions that close whatever came before them: "flipped it over | and", "we did | but". */
const CONJUNCTIONS = new Set([
  'and',
  'but',
  'or',
  'nor',
  'so',
  'because',
  'although',
  'though',
  'while',
  'when',
  'if',
  'unless',
  'until',
  'since',
  'whereas',
]);

/**
 * Words that begin a new clause. Breaking *before* one of these is good: it puts
 * the seam where a reader expects a new thought to start.
 */
const CLAUSE_STARTERS = new Set([
  'and',
  'but',
  'or',
  'so',
  'because',
  'although',
  'though',
  'while',
  'when',
  'if',
  'unless',
  'until',
  'since',
  'whereas',
  'however',
  'therefore',
  'then',
  'that',
  'which',
  'who',
  'after',
  'before',
]);

/**
 * Words that open a phrase inside a clause: a preposition, an infinitive's "to", "just". A weaker
 * seam than {@link CLAUSE_STARTERS}, and the one that keeps "for the first time" and "from
 * the ICPS" whole.
 */
const PHRASE_STARTERS = new Set([
  'to',
  'in',
  'on',
  'at',
  'by',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'over',
  'under',
  'about',
  'through',
  'between',
  'against',
  'towards',
  'toward',
  'within',
  'without',
  'during',
  'along',
  'as',
  'just',
]);

/**
 * Words that also open a phrase, but usually the object of the verb before them ("used | the
 * hand controllers"), and "of", which leans on the noun before it as much: the weakest seam,
 * only better than none.
 */
const OBJECT_STARTERS = new Set(['the', 'a', 'an', 'my', 'your', 'his', 'our', 'their', 'of']);

/** Words that complete the word before them: "more than", "turned them". */
const TRAILING_COMPLEMENTS = new Set(['than', 'me', 'him', 'them', 'us', 'it']);

/**
 * Strip punctuation and case, so "The," and "the" classify the same.
 *
 * Combining marks (`\p{M}`) are part of the word, not punctuation. Devanagari writes its
 * vowel signs and virama as marks, so a letters-and-digits-only filter turned "गियर" into
 * "गयर" and collapsed "की", "का", "के" and "कि" into one skeleton "क" — a `keepTogether`
 * phrase then protected breaks around words it never named. NFKC first, so the same word
 * typed precomposed or decomposed compares equal (the renderers fold the same way).
 */
const bareWord = (token: string): string =>
  token
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}']/gu, '');

/** True when `token` ends a sentence (and is not a known abbreviation). */
export function isSentenceEnd(token: string): boolean {
  if (ABBREVIATION.test(token)) return false;
  return SENTENCE_END.test(token);
}

/** True when `token` ends a clause but not a sentence. */
export function isClauseEnd(token: string): boolean {
  return !isSentenceEnd(token) && CLAUSE_END.test(token);
}

/** {@link bareWord} with a typographic apostrophe read as the plain one the word lists use. */
const listWord = (token: string): string => bareWord(token.replace(/’/g, "'"));

/**
 * True when ending a cue or a line on `words[index]` would strand it from what it governs:
 * an article from its noun, a preposition from its object, a subject from its verb.
 *
 * Punctuation settles it the other way ("I know that, but"), and so does a conjunction next:
 * a preposition or auxiliary followed by "and" governs nothing ("flipped the vehicle over |
 * and then"). A word that leans on the conjunction itself is still stranded ("and | when",
 * "just | because").
 *
 * The lists are English. A transcript carries no language, so they are matched word for word:
 * a script that is not Latin never matches and is left to punctuation and pauses.
 */
function strandsWord(words: readonly TranscriptWord[], index: number): boolean {
  const current = words[index];
  const next = words[index + 1];
  if (!current || !next) return false;
  if (isSentenceEnd(current.word) || isClauseEnd(current.word)) return false;
  const word = listWord(current.word);
  const following = listWord(next.word);
  if (following === 'of' && OF_HEADS.has(word)) return true;
  if (!TRAILING_FUNCTION_WORDS.has(word) && !STRANDED_CONTRACTION.test(word)) return false;
  if (CONJUNCTIONS.has(following)) return CONJUNCTIONS.has(word) || word === 'just';
  if (following === 'just') return true;
  if (PRONOUNS_EITHER_WAY.has(word))
    return !opensPhrase(next.word) && !OBJECT_STARTERS.has(following);
  return !(ELLIPTICAL_AUXILIARIES.has(word) && PHRASE_STARTERS.has(following));
}

/** True when `token` opens a clause or a phrase, so what comes before it is complete. */
const opensPhrase = (token: string): boolean => {
  const word = listWord(token);
  return CLAUSE_STARTERS.has(word) || PHRASE_STARTERS.has(word);
};

/** A phrase as the bare words it is matched on — the unit `keepTogether` compares. */
const phraseWords = (phrase: string): string[] => phrase.split(/\s+/).map(bareWord).filter(Boolean);

/**
 * Closing quotes/brackets that may trail a token without changing what it is. The
 * lookbehind lets a match start only where a run of closers starts: unanchored, every
 * closer in a long run ahead of a letter restarts the scan (quadratic on a hostile token).
 */
const TRAILING_CLOSERS = /(?<!["'”’)\]])["'”’)\]]+$/;

/**
 * A spoken quantity as ASR writes it: digits with thousands/decimal separators in any
 * grouping ("557,000", and the Indian lakh grouping "1,50,000"), an optional currency
 * sign, an optional percent. Spelled-out numbers are ordinary words and need no rule.
 */
const NUMERIC_TOKEN = /^[$€£¥₹]?\d[\d,.]*%?$/u;

/** True when `token` is a written number (see {@link NUMERIC_TOKEN}). */
const isNumericToken = (token: string): boolean =>
  NUMERIC_TOKEN.test(token.replace(TRAILING_CLOSERS, ''));

/** True when `token` begins with a capital letter. */
const startsCapitalised = (token: string): boolean => /^["'“‘(]*\p{Lu}/u.test(token);

/**
 * The pronoun "I" and its contractions. Capitalised by spelling, not because it is a
 * name, so "Dotto | I am" must not read as one proper name.
 */
const isFirstPersonI = (token: string): boolean => /^i(?:'|$)/.test(bareWord(token));

/**
 * True when a break between `words[index]` and `words[index + 1]` would tear apart a
 * unit a reader takes in as ONE thing: a multi-word proper name, or a number and the
 * noun it counts.
 *
 * Both come from the same real talking head, where `caption_the_edit` put "Shamra" and
 * "Dotto" on separate cues (the surname alone for 0.39 s) and ended a cue on "1,50,000"
 * with "subscribers" arriving on the next — the count with nothing counted.
 *
 * Proper names are read off capitalisation: two capitalised words in a row, where the
 * first is not capitalised merely because it opens a sentence (it follows a sentence
 * end, or is the first word we can see) and the second is not the pronoun "I". A comma
 * or clause mark on the first word is a real seam ("Hi, Sam"), so it exempts the break.
 *
 * A number after a capitalised word is the tail of the name ("Artemis 3"), on the same terms.
 *
 * A number is exempt when it closes a clause or sentence by punctuation ("…grew to
 * 8,") or the next word opens a new clause or phrase ("we had 8 and they had 10",
 * "Artemis 3 | for using it"): only then is the number not attached to what follows it.
 */
function splitsUnit(words: readonly TranscriptWord[], index: number): boolean {
  const current = words[index];
  const next = words[index + 1];
  // The last word ends the cue whatever it is; with nothing after it there is
  // no unit to tear apart.
  if (!current || !next) return false;
  if (isSentenceEnd(current.word) || isClauseEnd(current.word)) return false;

  if (isNumericToken(current.word)) return !opensPhrase(next.word);

  const previous = words[index - 1];
  const sentenceInitial = previous === undefined || isSentenceEnd(previous.word);
  return (
    !sentenceInitial &&
    startsCapitalised(current.word) &&
    !isFirstPersonI(current.word) &&
    ((startsCapitalised(next.word) && !isFirstPersonI(next.word)) || isNumericToken(next.word))
  );
}

/** What a set of `keepTogether` phrases can protect in some speech; see {@link keepTogetherReach}. */
export interface KeepTogetherReach {
  /** Phrases spoken nowhere as consecutive words within one run of speech, as given. */
  readonly unmatched: readonly string[];
  /** Phrases of a single word, as given: there is no break inside one to protect. */
  readonly singleWords: readonly string[];
}

/**
 * Which `keepTogether` phrases can do nothing for these runs of speech.
 *
 * {@link captionSegmentConfig} drops a one-word phrase, and a phrase whose words are never
 * spoken consecutively inside one run protects no break — both silently. A caller that
 * asked for a phrase and got an identical cue set back has no way to tell "kept" from
 * "never matched", so it re-sends the same call (and hears that it changed nothing). This
 * answers with the same bare-word matching the segmenter uses.
 *
 * @param phrases - The phrases as the caller wrote them.
 * @param runs - The words, one array per run of continuous speech (a phrase cannot be kept
 *   together across a run boundary, which no cue crosses).
 */
export function keepTogetherReach(
  phrases: readonly string[],
  runs: readonly (readonly TranscriptWord[])[],
): KeepTogetherReach {
  const bareRuns = runs.map((run) => run.map((word) => bareWord(word.word)));
  const unmatched: string[] = [];
  const singleWords: string[] = [];
  for (const phrase of new Set(phrases)) {
    const parts = phraseWords(phrase);
    if (parts.length === 1) {
      singleWords.push(phrase);
      continue;
    }
    const spoken =
      parts.length > 1 &&
      bareRuns.some((bare) => {
        for (let start = 0; start + parts.length <= bare.length; start += 1) {
          if (parts.every((part, offset) => bare[start + offset] === part)) return true;
        }
        return false;
      });
    if (!spoken) unmatched.push(phrase);
  }
  return { unmatched, singleWords };
}

/**
 * The break indices that fall strictly inside an occurrence of a `keepTogether` phrase.
 * Index `i` means "between `words[i]` and `words[i + 1]`"; a break at either edge of an
 * occurrence keeps the phrase whole, so only the interior is returned.
 *
 * Every occurrence counts, overlapping ones included — the caller asked for the phrase
 * to stay whole wherever it is spoken, and it cannot know how many times that is.
 */
function keepTogetherBreaks(
  words: readonly TranscriptWord[],
  phrases: readonly string[],
): ReadonlySet<number> {
  const protectedBreaks = new Set<number>();
  if (phrases.length === 0) return protectedBreaks;
  const bare = words.map((word) => bareWord(word.word));
  for (const phrase of phrases) {
    const parts = phrase.split(' ');
    for (let start = 0; start + parts.length <= bare.length; start += 1) {
      if (!parts.every((part, offset) => bare[start + offset] === part)) continue;
      for (let inside = start; inside < start + parts.length - 1; inside += 1) {
        protectedBreaks.add(inside);
      }
    }
  }
  return protectedBreaks;
}

// ---------------------------------------------------------------------------
// Break scoring
// ---------------------------------------------------------------------------

/**
 * Break-quality weights, in the order a subtitler prefers them: sentence end, clause
 * punctuation, a pause, before a conjunction, before a preposition or article.
 */
const SENTENCE_END_SCORE = 100;
const CLAUSE_END_SCORE = 60;
const CLAUSE_START_SCORE = 30;
const PHRASE_START_SCORE = 15;
const OBJECT_START_SCORE = 5;
/** Penalty for a break before a word that completes the one before it. */
const COMPLEMENT_PENALTY = 15;
/** Longest pause that still earns proportional credit; beyond it, full credit. */
const PAUSE_SATURATION_SECONDS = 0.5;
const PAUSE_MAX_SCORE = 50;
/**
 * What a break that strands a function word scores (see {@link strandsWord}) — flat, not a
 * deduction. A speaker hesitates after "and" or "the" all the time, so a pause there is no
 * evidence of a seam and must not buy the break back.
 */
const DANGLING_WORD_PENALTY = 90;
/**
 * What each extra cue costs in {@link packSegment}: the bar a break has to clear to be worth
 * making. Below {@link CLAUSE_END_SCORE}, so a comma always earns its break; above the other
 * seams alone, so a cue is not cut at every preposition it contains.
 */
const CUE_COST = 45;
/** Cost of a cue that is one word, where the cap allows more: it flashes, and reads as a slip. */
const ORPHAN_CUE_PENALTY = 70;
/** Cost of a cue much shorter than one line, falling to nothing as it fills the line. */
const SHORT_CUE_WEIGHT = 20;
/** Cost per character per second over the reading-rate ceiling, up to the cap below. */
const DENSITY_WEIGHT = 1;
const DENSITY_MAX_PENALTY = 10;
/**
 * Cost of running past `maxWordsPerCue`: just under what a stranded word costs with the cue
 * it opens, so the cap gives way only to avoid one (see {@link DANGLING_OVERFLOW_WORDS}).
 */
const OVER_CAP_PENALTY = 80;
const OVER_CAP_PENALTY_PER_WORD = 10;
/**
 * How much of a bad line break counts against the cue that needs it. Part, because both halves
 * are still on screen together: "in the / Mission Evaluation Room" beats the same break
 * between two cues.
 */
const LAYOUT_COST_SHARE = 0.5;
/** How far an evenly spread split outranks a lopsided one in {@link enforceReadingSpeed}. */
const SPLIT_BALANCE_WEIGHT = 30;
/**
 * Penalty for a break inside a proper name or between a number and its noun (see
 * `splitsUnit`).
 *
 * More than any pause or phrase seam can earn, and more than stranding a function word: a
 * reader puts "in the | Mission Evaluation Room" back together, and reads "Mission |
 * Evaluation Room" as two things. Finite on purpose: a name or quantity longer than a whole
 * cue still has to break somewhere, and this only makes that the last resort.
 */
const UNIT_SPLIT_PENALTY = 130;
/**
 * How much an evenly-balanced pair of lines is worth in {@link layoutLines}.
 * Below {@link DANGLING_WORD_PENALTY} on purpose: a line break after "the" is
 * the most visible flaw in a caption, so avoiding it outranks tidy balance.
 */
const LAYOUT_BALANCE_WEIGHT = 20;
/**
 * Per-character penalty for a line that overruns `maxCharsPerLine` in
 * {@link layoutLines}. Large enough that any non-overflowing split wins, but
 * finite so a cue too long for its lines still renders instead of being dropped.
 */
const OVERFLOW_PENALTY_PER_CHAR = 100;
/**
 * Bonus for putting the shorter line first — the broadcast convention, since the
 * eye travels downward into more text rather than less. Smallest of the layout
 * weights: it only ever settles a choice the other signals left open.
 */
const BOTTOM_HEAVY_BONUS = 10;
/**
 * Cost of a line that is a single word: a short one ("see / it") looks like a mistake, a long
 * one ("the hand / controllers,") is only unbalanced, and is still better than ending the
 * line above on "the".
 */
const SHORT_ORPHAN_LINE_PENALTY = 70;
const ORPHAN_LINE_PENALTY = 20;
/** Letters up to which a word alone on a line counts as short. */
const SHORT_WORD_CHARS = 4;

/**
 * How good a break between `words[index]` and `words[index + 1]` is, ignoring
 * how full the resulting cue would be. Higher is better; may go negative.
 *
 * Signals are additive rather than exclusive on purpose — a comma *and* a
 * half-second pause is a better break than either alone, which is exactly how it
 * reads on screen.
 */
export function breakQuality(words: readonly TranscriptWord[], index: number): number {
  const current = words[index];
  const next = words[index + 1];
  /* v8 ignore next -- callers only pass in-range indices; guards the type */
  if (!current) return 0;

  if (strandsWord(words, index)) {
    return -DANGLING_WORD_PENALTY - (splitsUnit(words, index) ? UNIT_SPLIT_PENALTY : 0);
  }

  let score = 0;
  if (isSentenceEnd(current.word)) score += SENTENCE_END_SCORE;
  else if (isClauseEnd(current.word)) score += CLAUSE_END_SCORE;

  if (next) {
    const gap = next.start - current.end;
    if (gap > 0) {
      score += PAUSE_MAX_SCORE * Math.min(1, gap / PAUSE_SATURATION_SECONDS);
    }
    const opening = listWord(next.word);
    if (CLAUSE_STARTERS.has(opening)) score += CLAUSE_START_SCORE;
    else if (PHRASE_STARTERS.has(opening)) score += PHRASE_START_SCORE;
    else if (OBJECT_STARTERS.has(opening)) score += OBJECT_START_SCORE;
    else if (TRAILING_COMPLEMENTS.has(opening)) score -= COMPLEMENT_PENALTY;
  }

  if (splitsUnit(words, index)) score -= UNIT_SPLIT_PENALTY;
  return score;
}

// ---------------------------------------------------------------------------
// Stage 1 — hard splits at silences and sentence ends
// ---------------------------------------------------------------------------

/**
 * Cut `words` into utterances at the two *hard* boundaries: a silence of at
 * least `pauseSeconds`, and the end of a sentence.
 *
 * WHY both are hard rather than merely well-scored. A pause is obvious — speech
 * stopped, so no cue should span the silence however well the words would fit.
 *
 * A sentence end is hard for a different reason: **predictability**. Scored as a
 * preference, two complete sentences that both fit a cue tie at the same
 * linguistic score, and cue fullness silently decides between them — so "that
 * was a mistake. never again." merged into one cue while a slightly longer pair
 * did not, with nothing in the UI to explain the difference. Making it a boundary
 * gives the rule editors actually expect and every subtitle house style states:
 * **one sentence per cue.** A very short sentence ("Yes.") becomes its own cue,
 * held for {@link CaptionSegmentConfig.minCueSeconds} — which is correct, and is
 * exactly the punchy register short-form captions want.
 *
 * A long sentence is still subdivided by {@link packSegment}; this only
 * guarantees a cue never *spans* a sentence end.
 */
export function splitIntoUtterances(
  words: readonly TranscriptWord[],
  pauseSeconds: number,
): readonly (readonly TranscriptWord[])[] {
  const runs: TranscriptWord[][] = [];
  let current: TranscriptWord[] = [];
  for (const word of words) {
    const previous = current[current.length - 1];
    const paused = previous !== undefined && word.start - previous.end >= pauseSeconds;
    const sentenceEnded = previous !== undefined && isSentenceEnd(previous.word);
    if (paused || sentenceEnded) {
      runs.push(current);
      current = [];
    }
    current.push(word);
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

/**
 * The longest silence a stranded word is carried across (see {@link carryStrandedWords}).
 * Past it, the cue would show the next words well before they are spoken.
 */
const MAX_CARRIED_PAUSE_SECONDS = 1;

/**
 * Move the function words a speaker paused after into the run they open.
 *
 * WHY. A pause is a hard split, and people pause after "and": "from the ICPS and [0.56 s]
 * used the hand controllers" became three cues, the middle one reading only "and". The word
 * belongs to what follows, so the split goes in front of it and the pause falls inside the
 * next cue, which starts on the word as spoken. A sentence end is never moved.
 */
export function carryStrandedWords(
  runs: readonly (readonly TranscriptWord[])[],
  config: CaptionSegmentConfig,
): readonly (readonly TranscriptWord[])[] {
  // At one or two words per cue there is no phrase to join the word to.
  if (config.maxWordsPerCue < MIN_CAP_FOR_PHRASING) return runs;
  const result: (readonly TranscriptWord[])[] = [];
  let carried: readonly TranscriptWord[] = [];
  runs.forEach((run, index) => {
    const words = [...carried, ...run];
    carried = [];
    const next = runs[index + 1]?.[0];
    let keep = words.length;
    if (next && next.start - words[words.length - 1]!.end <= MAX_CARRIED_PAUSE_SECONDS) {
      const joined = [...words, next];
      while (keep > 0 && strandsWord(joined, keep - 1)) keep -= 1;
    }
    carried = words.slice(keep);
    if (keep > 0) result.push(words.slice(0, keep));
  });
  return result;
}

// ---------------------------------------------------------------------------
// Stage 2 — choose the best breaks inside a run
// ---------------------------------------------------------------------------

/**
 * Per-word facts about one run of words, computed once: packing scores every legal cue and
 * every line break inside it, so re-measuring the text each time would be cubic.
 */
interface RunFacts {
  readonly words: readonly TranscriptWord[];
  /** Rendered length of `words[from..to]` as a single spaced line. */
  readonly lengthOf: (from: number, to: number) => number;
  /** {@link breakQuality} of the break after each word. */
  readonly quality: readonly number[];
  /** Breaks that tear a unit: a keep-together phrase, a name, a number and its noun. */
  readonly tearsUnit: (index: number) => boolean;
  /** Breaks strictly inside a keep-together phrase. */
  readonly protectedBreaks: ReadonlySet<number>;
}

function runFacts(words: readonly TranscriptWord[], config: CaptionSegmentConfig): RunFacts {
  const protectedBreaks = keepTogetherBreaks(words, config.keepTogether);
  // `upTo[i]` is the length of the first `i` words, each with a trailing space.
  const upTo = [0];
  for (const word of words) {
    upTo.push(upTo[upTo.length - 1]! + renderedLength([word], config.emphasisWords) + 1);
  }
  return {
    words,
    lengthOf: (from, to) => upTo[to + 1]! - upTo[from]! - 1,
    quality: words.map((_, index) => breakQuality(words, index)),
    tearsUnit: (index) => protectedBreaks.has(index) || splitsUnit(words, index),
    protectedBreaks,
  };
}

/** Character length of `words` rendered as a single spaced line. */
const renderedLength = (
  words: readonly TranscriptWord[],
  emphasisWords: readonly string[] = [],
): number => {
  const emphasized = new Set(emphasisWords);
  return words.reduce((total, word, index) => {
    const visualWeight = emphasized.has(bareWord(word.word))
      ? Math.ceil(word.word.length * 0.45)
      : 0;
    return total + word.word.length + visualWeight + (index > 0 ? 1 : 0);
  }, 0);
};

/** Prefer an emphasized anchor at a composed phrase ending, not stranded alone. */
const emphasisBreakScore = (
  words: readonly TranscriptWord[],
  from: number,
  to: number,
  emphasisWords: readonly string[],
): number => {
  if (emphasisWords.length === 0) return 0;
  const emphasized = new Set(emphasisWords);
  /* v8 ignore next -- callers only pass in-range `to` indices; guards the type */
  const currentIsAnchor = emphasized.has(bareWord(words[to]?.word ?? ''));
  const spanLength = to - from + 1;
  if (!currentIsAnchor) return 0;
  return spanLength === 1 ? -18 : 18;
};

/**
 * Words a cue may run past `maxWordsPerCue` to avoid ending on a function word.
 *
 * WHY. Holdability and a tight word cap together can leave only one legal break, and it
 * strands an article or preposition: at a 4-word cap the real 50 s talking head of
 * 2026-09-23 came out "I call this the | motion archetype.", "to think from a | blank
 * canvas.", "If you want to | craft videos" — the most recognisable amateur subtitle
 * mistake, on the lines the video is about. One or two more words, still inside the
 * character budget, read as a caption; a dangling "the" reads as a broken one. Two, not
 * more: past that the cap stops meaning anything.
 */
const DANGLING_OVERFLOW_WORDS = 2;

/**
 * The smallest `maxWordsPerCue` phrasing applies to. A cap of one or two is a DESIGN (the
 * one-word and duo templates show exactly that many words), not a constraint to escape.
 */
const MIN_CAP_FOR_PHRASING = 3;

/**
 * Costs that outrank every linguistic one in {@link packSegment}: far more than moving any
 * break can gain in wording, so they decide first and the wording decides among what is left.
 */
const TORN_PHRASE_COST = 1e9;
const UNHOLDABLE_COST = 1e5;

/** The most words one cue may carry, overflow included; never past what verification accepts. */
function hardWordCap(config: CaptionSegmentConfig): number {
  const cap = config.maxWordsPerCue;
  if (cap < MIN_CAP_FOR_PHRASING) return cap;
  return Math.max(cap, Math.min(cap + DANGLING_OVERFLOW_WORDS, MAX_CAPTION_CUE_WORDS));
}

/**
 * Cut one pause-free run into cues, choosing the best SET of breaks for the whole run.
 *
 * WHY the whole run and not one cue at a time. Taking the best next break without looking at
 * what it leaves behind produced, on a real interview, "in real life for the first | time on
 * orbit" and a sentence whose last cue was the single word "awesome." — each break was the
 * best available from where it stood. Here every legal way to cut the run is scored and the
 * best total wins (dynamic programming over the end of each cue, linear in the words).
 *
 * Within the hard limits (words, characters, duration), in strict order:
 *
 *   1. keep every {@link CaptionSegmentConfig.keepTogether} phrase whole — the caller asked
 *      for it by name, for an accent that can only land on a phrase sitting on one cue;
 *   2. leave every cue HOLDABLE: the next word starts at least `minCueSeconds` after this
 *      cue's first word. That next word is the ceiling `enforceTiming` can never extend
 *      past, so a cue that fails this can never be shown long enough to read. The run's last
 *      cue is exempt; its ceiling is the next run, which packing cannot see;
 *   3. then the wording: {@link breakQuality} at each break, less what the cue's shape costs
 *      (see {@link cueShapeCost}).
 */
export function packSegment(
  words: readonly TranscriptWord[],
  config: CaptionSegmentConfig,
): readonly (readonly TranscriptWord[])[] {
  const facts = runFacts(words, config);
  const last = words.length - 1;
  // `best[i]` is the best total for `words[i..]`, and `endOf[i]` where its first cue ends.
  const best = new Array<number>(words.length + 1).fill(0);
  const endOf = new Array<number>(words.length).fill(0);
  for (let from = last; from >= 0; from -= 1) {
    best[from] = -Infinity;
    for (let to = from; to <= last && isLegalCue(facts, from, to, config); to += 1) {
      const score = cueScore(facts, from, to, config) + best[to + 1]!;
      // `>=` keeps the later of two equal breaks, so cues stay as full as the wording allows.
      if (score >= best[from]!) {
        best[from] = score;
        endOf[from] = to;
      }
    }
  }

  const cues: (readonly TranscriptWord[])[] = [];
  for (let from = 0; from <= last; from = endOf[from]! + 1) {
    cues.push(words.slice(from, endOf[from]! + 1));
  }
  return cues;
}

/**
 * May `words[from..to]` be one cue, given that `words[from..to - 1]` may? One word always may,
 * even when it alone exceeds the limits — dropping it would silently lose speech, and an
 * over-long word is the lesser evil.
 */
function isLegalCue(
  facts: RunFacts,
  from: number,
  to: number,
  config: CaptionSegmentConfig,
): boolean {
  if (to === from) return true;
  const { words } = facts;
  // Checked one word at a time as the cue grows, so the word before `to` is the only new one.
  if (isSentenceEnd(words[to - 1]!.word)) return false;
  return (
    to - from + 1 <= hardWordCap(config) &&
    facts.lengthOf(from, to) <= config.maxCharsPerLine * config.maxLines &&
    words[to]!.end - words[from]!.start <= config.maxCueSeconds
  );
}

/** What making `words[from..to]` a cue adds to a run's total; see {@link packSegment}. */
function cueScore(facts: RunFacts, from: number, to: number, config: CaptionSegmentConfig): number {
  const { words, quality, protectedBreaks } = facts;
  let score = -cueShapeCost(facts, from, to, config);
  score += emphasisBreakScore(words, from, to, config.emphasisWords);
  if (to === words.length - 1) return score;
  score += quality[to]! - CUE_COST;
  if (protectedBreaks.has(to)) score -= TORN_PHRASE_COST;
  if (words[to + 1]!.start - words[from]!.start < config.minCueSeconds) score -= UNHOLDABLE_COST;
  return score;
}

/** What a cue costs for how it will look, whatever the break after it is worth. */
function cueShapeCost(
  facts: RunFacts,
  from: number,
  to: number,
  config: CaptionSegmentConfig,
): number {
  const { words } = facts;
  // At one or two words per cue the shape is the template's, not ours to judge.
  if (config.maxWordsPerCue < MIN_CAP_FOR_PHRASING) return 0;
  const count = to - from + 1;
  const length = facts.lengthOf(from, to);
  const emptiness = Math.max(0, 1 - length / config.maxCharsPerLine);
  let cost = SHORT_CUE_WEIGHT * emptiness ** 2;
  if (count === 1 && words.length > 1) cost += ORPHAN_CUE_PENALTY;
  const over = count - config.maxWordsPerCue;
  if (over > 0) cost += OVER_CAP_PENALTY + OVER_CAP_PENALTY_PER_WORD * over;

  const shownFor = (words[to + 1]?.start ?? words[to]!.end) - words[from]!.start;
  const excess = length / Math.max(shownFor, config.minCueSeconds) - config.maxCharsPerSecond;
  cost += Math.min(DENSITY_MAX_PENALTY, DENSITY_WEIGHT * Math.max(0, excess));

  // A cue that can only be laid out badly is a worse cue: count part of what its best line
  // break costs, never a bonus for a good one, which would favour long cues.
  const line = bestLineBreak(facts, from, to, config);
  return cost + (line === undefined ? 0 : LAYOUT_COST_SHARE * Math.max(0, -line.score));
}

// ---------------------------------------------------------------------------
// Stage 3 — reading speed
// ---------------------------------------------------------------------------

/**
 * Split any cue whose text arrives faster than `maxCharsPerSecond` can be read.
 *
 * Packing bounds a cue by words, characters, and wall-clock duration, none of
 * which catches *density*: six short words rattled off in 0.4s fit every limit
 * and are still unreadable. Splitting such a cue does not create more reading
 * time, but it does let each half be held for {@link
 * CaptionSegmentConfig.minCueSeconds} by `enforceTiming`, and it keeps the
 * on-screen text short enough to take in at a glance.
 *
 * That last claim is a **precondition, not a guarantee**, and it is the one this
 * stage has to check itself. `enforceTiming` can only hold a cue up to where the
 * next one starts; two halves of a split abut by construction, so the left half's
 * ceiling *is* the right half's first word. Where the words are packed tight
 * enough to trip the density limit in the first place, that ceiling is often
 * milliseconds away, and the minimum can never be applied. Splitting regardless
 * recurses until every fragment is a single word, and the output is a burst of
 * unreadable flashes: on a real 149-word talking head this stage produced a cue
 * reading "We" held for **10ms**, and 25 of 63 cues came out under the 0.5s
 * minimum. Two of them were shorter than a video frame, which then collapsed to
 * zero length when the operation was snapped to the frame grid and took the whole
 * caption patch down with them (run 7d159862).
 *
 * So a split is only taken when both halves can actually be *held* for
 * `minCueSeconds` — the right half up to the first word of the cue after it. When
 * they cannot, the dense cue is kept whole: text slightly above the reading-speed
 * ceiling is read at a glance, whereas the same text torn into sub-frame fragments
 * cannot be read at all. Density is a soft target;
 * legibility is not.
 *
 * A single word is never split — there is nothing to split — so this always
 * terminates.
 */
export function enforceReadingSpeed(
  cues: readonly (readonly TranscriptWord[])[],
  config: CaptionSegmentConfig,
): readonly (readonly TranscriptWord[])[] {
  const result: (readonly TranscriptWord[])[] = [];
  // Stack in reverse timeline order: `pop()` is O(1), unlike the previous
  // shift/unshift deque emulation which moved the whole array for every cue.
  const pending = [...cues].reverse();
  while (pending.length > 0) {
    const cue = pending.pop()!;
    const ceiling = pending[pending.length - 1]?.[0]?.start ?? Infinity;
    const duration = cue[cue.length - 1]!.end - cue[0]!.start;
    const readable =
      duration <= 0 ||
      renderedLength(cue, config.emphasisWords) / duration <= config.maxCharsPerSecond;
    if (cue.length < 2 || readable) {
      result.push(cue);
      continue;
    }
    // Halve at the best internal break rather than the midpoint, so the split
    // still lands on a syntactic seam where one exists — but only ever at a
    // break the left half can survive.
    //
    // A split point fixes the left half's display time for good: its ceiling is
    // the right half's first word, and that is precisely the bound
    // `enforceTiming` will hit later. The right half inherits this cue's own
    // ceiling, the next cue's first word: unchecked, "and the docking | camera
    // view," left "camera view," 0.4 s on screen. Scoring holdable breaks only —
    // rather than picking on linguistics and then vetoing — keeps a
    // good-but-unholdable seam from suppressing a viable one further along.
    //
    // Nor is a split that tears a unit, strands a function word, or leaves one word
    // alone. This stage only ever pursues a soft density target, and keeping the dense
    // cue whole is always a legal outcome, so a bad break is never the only way
    // forward. When a stranded word was only scored down, "And then at that point,"
    // had one holdable split and took it: "And then at that | point,".
    const protectedBreaks = keepTogetherBreaks(cue, config.keepTogether);
    let bestIndex = -1;
    let bestScore = -Infinity;
    for (let index = 1; index < cue.length - 2; index += 1) {
      const quality = breakQuality(cue, index);
      if (protectedBreaks.has(index) || quality < 0) continue;
      const seam = cue[index + 1]!.start;
      if (seam - cue[0]!.start < config.minCueSeconds) continue;
      if (ceiling - seam < config.minCueSeconds) continue;
      const balance = 1 - Math.abs((index + 1) / cue.length - 0.5) * 2;
      const score = quality + SPLIT_BALANCE_WEIGHT * balance;
      if (score >= bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    // No break leaves two readable halves: keep the dense cue whole. Text a
    // little over the reading-speed ceiling is still read at a glance; the same
    // text torn into sub-minimum fragments is not read at all.
    if (bestIndex < 0) {
      result.push(cue);
      continue;
    }

    // Re-queue BOTH halves rather than accepting the first: a very dense run may
    // need splitting more than once, and the first half is not known to be
    // readable yet. Terminates because each half is strictly shorter than `cue`
    // and a single word is never split.
    // Push right then left so the left half is popped/processed first.
    pending.push(cue.slice(bestIndex + 1), cue.slice(0, bestIndex + 1));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Stage 4 — line layout
// ---------------------------------------------------------------------------

/**
 * What splitting a kept-whole unit across a cue's two lines costs in {@link layoutLines}.
 *
 * Worth about two and a half characters of overflow ({@link OVERFLOW_PENALTY_PER_CHAR}):
 * `maxCharsPerLine` is a proxy for the frame width, and a line a character or two over it
 * still fits the caption box, while "billion / dollar" on two lines reads as two words
 * that happen to be near each other. A line that would really run out of the frame (three
 * characters over and more) is still avoided first, and no balance or bottom-heavy weight
 * can outvote it.
 */
const LINE_UNIT_SPLIT_PENALTY = 250;

/**
 * The best place to break `words[from..to]` into two lines, or `undefined` when it is shown
 * on one. Used to lay a cue out and, while packing, to tell which cues lay out well.
 *
 * Every signal is a penalty or a preference, never a veto, so a cue whose text cannot fit
 * two lines still renders rather than being dropped.
 */
function bestLineBreak(
  facts: RunFacts,
  from: number,
  to: number,
  config: CaptionSegmentConfig,
): { readonly index: number; readonly score: number } | undefined {
  if (config.maxLines <= 1 || to === from) return undefined;
  if (facts.lengthOf(from, to) <= config.maxCharsPerLine) return undefined;
  let bestIndex = from;
  let bestScore = -Infinity;
  for (let index = from; index < to; index += 1) {
    const first = facts.lengthOf(from, index);
    const second = facts.lengthOf(index + 1, to);
    const overflow =
      Math.max(0, first - config.maxCharsPerLine) + Math.max(0, second - config.maxCharsPerLine);
    const balance = 1 - Math.abs(first - second) / Math.max(first, second);
    const bottomHeavy = second >= first ? 1 : 0;
    const score =
      facts.quality[index]! +
      emphasisBreakScore(facts.words, from, index, config.emphasisWords) +
      LAYOUT_BALANCE_WEIGHT * balance +
      BOTTOM_HEAVY_BONUS * bottomHeavy -
      OVERFLOW_PENALTY_PER_CHAR * overflow -
      (facts.tearsUnit(index) ? LINE_UNIT_SPLIT_PENALTY : 0) -
      (index === from ? orphanLinePenalty(facts.words[from]!) : 0) -
      (index === to - 1 ? orphanLinePenalty(facts.words[to]!) : 0);
    if (score >= bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }
  return { index: bestIndex, score: bestScore };
}

/** What a line consisting only of `word` costs. */
const orphanLinePenalty = (word: TranscriptWord): number =>
  [...bareWord(word.word)].length <= SHORT_WORD_CHARS
    ? SHORT_ORPHAN_LINE_PENALTY
    : ORPHAN_LINE_PENALTY;

/**
 * Lay a cue's words out across at most `maxLines`, returning the display text
 * with explicit `\n` breaks.
 *
 * WHY the editor decides this rather than the renderer: through v10 wrapping was
 * whatever each renderer's greedy fill produced at that frame size, so the same
 * cue broke differently in the preview and the export, and the editor could not
 * control it at all. Choosing here makes the break part of the cue's text —
 * visible, reviewable, and identical everywhere.
 *
 * Two-line cues break at the best-scoring position near the middle, preferring a
 * shorter first line (the "bottom-heavy" convention: the eye travels down to
 * more text, not less).
 */
export function layoutLines(
  words: readonly TranscriptWord[],
  config: CaptionSegmentConfig,
): string {
  const tokens = words.map((word) => word.word);
  // The line break honours the same units and preferences the cue break does: kept whole on
  // one line, "billion dollar" reads as the phrase the accent is on.
  const line = bestLineBreak(runFacts(words, config), 0, words.length - 1, config);
  if (line === undefined) return tokens.join(' ');
  return `${tokens.slice(0, line.index + 1).join(' ')}\n${tokens.slice(line.index + 1).join(' ')}`;
}

// ---------------------------------------------------------------------------
// Stage 5 — timing
// ---------------------------------------------------------------------------

/**
 * Give each cue its final `[start, end)`: hold short cues long enough to read,
 * and absorb gaps too small to be worth blinking for.
 *
 * A cue's words define when it *must* be up; they do not define when it should
 * come down. Ending a cue exactly on its last word makes captions flicker
 * between every phrase — the single most obvious tell that captions were
 * generated rather than authored. Extension never crosses into the next cue, so
 * cues stay non-overlapping and the timeline stays valid.
 *
 * @param fps - Supplied, the minimum hold is measured on the frame grid the patch
 *   boundary snaps to (see {@link heldUntil}); omitted, in plain seconds.
 * @param until - The latest instant the LAST cue may reach (the end of the footage the words
 *   play over). Only a cap: the last cue is held and bridged exactly as if unbounded, then
 *   cut here, which is what clamping it to its run afterwards always did.
 */
export function enforceTiming(
  cues: readonly (readonly TranscriptWord[])[],
  config: CaptionSegmentConfig,
  fps?: number,
  starts?: readonly number[],
  until?: number,
): readonly { readonly words: readonly TranscriptWord[]; start: number; end: number }[] {
  const cap = until ?? Infinity;
  return cues.map((words, index) => {
    // A cue's on-screen start is its first word's, unless `borrowHoldTime` moved the boundary
    // a few frames to give a neighbour the readable floor.
    const start = starts?.[index] ?? words[0]!.start;
    const spokenEnd = words[words.length - 1]!.end;
    const nextStart = starts?.[index + 1] ?? cues[index + 1]?.[0]?.start;

    // The latest this cue may end: butting against the next cue, or unbounded
    // for the last cue.
    const ceiling = nextStart ?? Infinity;
    const gap = ceiling - spokenEnd;

    // Bridge a small gap entirely (no blink); otherwise hold for the minimum.
    const wanted =
      gap <= config.bridgeGapSeconds
        ? ceiling
        : Math.max(spokenEnd, heldUntil(start, config.minCueSeconds, fps));

    // End when the words finish or the hold runs out — but never past the next cue's
    // start. The next start wins over the spoken end: where `borrowHoldTime` started the next
    // cue a frame or two early, running on to the spoken end would overlap it, and the
    // overlap resolution downstream would push that cue back under the floor it was moved
    // to reach. Every window is at least the floor by then, so this cannot make a cue too
    // short. Finite even for the last cue: an unbounded `ceiling` only widens the `min`.
    const end = Math.min(ceiling, Math.max(spokenEnd, Math.min(wanted, ceiling)));
    return { words, start, end: Math.min(end, cap) };
  });
}

/**
 * When a cue starting at `start` has been on screen for {@link MIN_CAPTION_CUE_SECONDS}, as
 * the timeline will measure it once the patch boundary snaps it (see {@link heldUntil}).
 * `deriveCaptionCues` holds a cue the segmenter could not give the floor to this instant.
 */
export function readableUntil(start: number, fps?: number): number {
  return heldUntil(start, MIN_CAPTION_CUE_SECONDS, fps);
}

/**
 * Does `[start, end)` stay on screen for {@link MIN_CAPTION_CUE_SECONDS} — measured, when
 * `fps` is given, on the frame grid the patch boundary snaps both edges to, with the same
 * epsilon `verify_captions` allows?
 */
export function clearsCaptionFloor(start: number, end: number, fps?: number): boolean {
  const window =
    fps === undefined ? end - start : snapSecondsToFrame(end, fps) - snapSecondsToFrame(start, fps);
  return window >= MIN_CAPTION_CUE_SECONDS - FLOOR_EPSILON_SECONDS;
}

/**
 * When a cue starting at `start` has been up for `hold` seconds — as the timeline will
 * measure it once the patch boundary has snapped both edges to the NEAREST frame.
 *
 * Plain `start + hold` loses up to a frame to that rounding: the `one-word` preset holds
 * for exactly the {@link MIN_CAPTION_CUE_SECONDS} floor, and at 25 fps a cue at 34.74 s
 * snapped to 34.76–35.00 — 0.24 s, which `verify_captions` then reported as below the
 * floor the segmenter was built to respect. So the hold is counted from the snapped
 * start and ends on the first frame at or after it; the ceiling (the next cue's start)
 * still caps it, and {@link absorbUnreadableCues} has already made that window wide
 * enough on the same grid.
 */
function heldUntil(start: number, hold: number, fps: number | undefined): number {
  if (fps === undefined) return start + hold;
  const heldOnGrid = snapSecondsToFrame(start, fps) + hold - FLOOR_EPSILON_SECONDS;
  return frameToSeconds(secondsToFrame(heldOnGrid, fps, 'ceil'), fps);
}

// ---------------------------------------------------------------------------
// Stage 3b — the frame grid
// ---------------------------------------------------------------------------

/**
 * Merge cues that would begin on the SAME project frame.
 *
 * Sequence times are quantised to an integer frame at the patch boundary (ADR
 * 0146, `normalizeOperationTime`), and a cue's on-screen window runs from its
 * own first word to the next cue's first word — `enforceTiming` may not cross
 * that ceiling. So two cues starting inside one frame describe a window the
 * timeline cannot represent: after snapping, the earlier one has `start === end`
 * and every `positiveRange` check rejects it.
 *
 * That is not a hypothetical rounding nicety. A 0.02s ASR artifact ("build",
 * 18.06→18.08 at 30fps) collapsed onto frame 542 and took an entire
 * 584-operation caption patch down with it, four times in one run (7d159862) —
 * and the same defect had already been fixed once, for `delete_clip` alone, in
 * `domain-tools/timeline.ts`. Promoting the cue to one frame instead would only
 * trade the zero-length rejection for an overlap with the cue that starts on
 * that very frame.
 *
 * Merging is the honest reading: two cues the grid cannot tell apart in time
 * ARE one cue, and their words belong on screen together. Done here, before
 * layout and timing, so the merged cue is laid out and held as the single cue
 * it has become rather than being stitched together afterwards.
 *
 * It runs AFTER packing and reading-speed, so a merged cue can carry a word more
 * than `maxCharsPerLine`/`maxWordsPerCue` would have allowed. Deliberate, and
 * bounded: the only cue that merges is one whose whole span fits inside a single
 * frame, which is at most a word or two of an ASR artifact. Re-packing after the
 * merge would move the break the linguistics chose, and a caption that breaks in
 * the wrong place reads worse than one that is a word over the line.
 */
export function coalesceSubFrameCues(
  cues: readonly (readonly TranscriptWord[])[],
  fps: number,
): readonly (readonly TranscriptWord[])[] {
  const merged: TranscriptWord[][] = [];
  for (const cue of cues) {
    const open = merged[merged.length - 1];
    if (
      open !== undefined &&
      secondsToFrame(open[0]!.start, fps) === secondsToFrame(cue[0]!.start, fps)
    ) {
      open.push(...cue);
      continue;
    }
    merged.push([...cue]);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Stage 3c — the readable floor
// ---------------------------------------------------------------------------

/**
 * Float slack on the floor comparison — the same `1e-6` `verify_captions` subtracts
 * before calling a cue too short, so the two never disagree about a cue sitting on
 * the floor exactly.
 */
const FLOOR_EPSILON_SECONDS = 1e-6;

/** True when a cue's last word ends a sentence, so nothing may be appended to it. */
const endsSentence = (cue: readonly TranscriptWord[]): boolean =>
  isSentenceEnd(cue[cue.length - 1]!.word);

/**
 * Merge every cue that can never be on screen for {@link MIN_CAPTION_CUE_SECONDS}
 * into a neighbour.
 *
 * A cue's window is fixed before timing runs: it may be held from its first word up
 * to the NEXT cue's first word and no further (`enforceTiming` never overlaps), and
 * the last cue is unbounded. {@link packSegment} and {@link enforceReadingSpeed} keep
 * their own breaks holdable, but neither sees across a run boundary — a clipped
 * "So," at 47.80 s followed by "welcome" at 47.86 s is a run of its own after a
 * sentence end, and becomes a 0.06 s flash whatever packing does. This stage is the
 * one place that looks at the finished cue list, so it is where the guarantee lives:
 * **no emitted cue has a window below the floor, unless it is the only cue.**
 *
 * Which neighbour: the FOLLOWING cue when the fragment is the start of the same
 * sentence (its last word ends no sentence and speech carries on within
 * `pauseSeconds`) — "So, | welcome to…" reads as one thought. Otherwise the
 * PREVIOUS cue, which the fragment finishes. The first cue has no previous, so it
 * always merges forward.
 *
 * The merged cue may exceed `maxWordsPerCue`/`maxCharsPerLine` by the fragment.
 * Deliberate, and bounded the same way {@link coalesceSubFrameCues} is: a fragment
 * only merges when it is too brief to read, which is a word or two. Re-packing would
 * move the break the linguistics chose, and a cue a word over its line reads; a
 * 0.13 s flash does not — and `verify_captions` rejects it, which is what sent a real
 * run into a hand-merge loop.
 *
 * @param fps - Supplied, windows are measured on the frame grid the patch boundary
 *   will snap to, so a window that is just over the floor in seconds but under it in
 *   frames is still merged — `verify_captions` reads the snapped clip.
 * @param options.withinMaxWords - Leave a merge that breaks the preset, or that would join two
 *   sentences, for {@link borrowHoldTime} to hold instead.
 * @param options.until - The end of the footage these words play over. Supplied, the LAST
 *   cue's window runs to it instead of being unbounded, and a last cue that cannot clear the
 *   floor before it is merged into the cue before it.
 */
export function absorbUnreadableCues(
  cues: readonly (readonly TranscriptWord[])[],
  config: CaptionSegmentConfig,
  fps?: number,
  options: {
    readonly withinMaxWords?: boolean | undefined;
    readonly until?: number | undefined;
  } = {},
): readonly (readonly TranscriptWord[])[] {
  const onGrid = (seconds: number): number =>
    fps === undefined ? seconds : snapSecondsToFrame(seconds, fps);
  const result = cues.map((cue) => [...cue]);
  let index = 0;
  // Each merge removes a cue, so this terminates; `index` only advances past a cue
  // whose window is known to clear the floor.
  while (index < result.length - 1) {
    const cue = result[index]!;
    const next = result[index + 1]!;
    const window = onGrid(next[0]!.start) - onGrid(cue[0]!.start);
    // Same epsilon verify_captions allows, so a window that clears its check here
    // is not merged away over float noise.
    if (window >= MIN_CAPTION_CUE_SECONDS - FLOOR_EPSILON_SECONDS) {
      index += 1;
      continue;
    }
    const last = cue[cue.length - 1]!;
    const sameSentence =
      !isSentenceEnd(last.word) && next[0]!.start - last.end < config.pauseSeconds;
    // A merge that breaks the preset (two words in a one-word cue) or joins two sentences
    // is left for `borrowHoldTime` to hold instead; `segmentCaptions` merges only what that
    // cannot.
    const forward = sameSentence || index === 0;
    const partner = forward ? next : result[index - 1]!;
    const joinsSentences = endsSentence(forward ? cue : partner);
    if (
      options.withinMaxWords === true &&
      (joinsSentences || cue.length + partner.length > config.maxWordsPerCue)
    ) {
      index += 1;
      continue;
    }
    if (forward) {
      // Re-examine the merged cue at the same index: its window now reaches the
      // cue after `next`, which may still be too close.
      result.splice(index, 2, [...cue, ...next]);
      continue;
    }
    // The previous cue already cleared the floor, and absorbing this one only
    // pushes its ceiling later, so it still does; examine what is now `index`.
    result.splice(index - 1, 2, [...result[index - 1]!, ...cue]);
  }
  absorbShortLastCue(result, config, onGrid, options);
  return result;
}

/**
 * Merge the last cue into the one before it while it cannot clear the floor before
 * `options.until` (mutates `result`).
 *
 * The loop above never looks at the last cue, because unbounded it can be held as long as
 * it likes. `deriveCaptionCues` segments each run of speech on its own, though, and a run
 * ENDS — at a cut — so its last cue was clamped there afterwards and nothing checked what
 * was left. Desktop run `001be135` captioned "लोकी" for 0.067 s that way: the last word of
 * a 0.13 s run, and `verify_captions` then told the agent to regenerate through
 * `caption_the_edit`, which made the same flash again. The run is the unit that keeps a cue
 * from crossing a cut, so merging inside it cannot bridge one.
 */
function absorbShortLastCue(
  result: TranscriptWord[][],
  config: CaptionSegmentConfig,
  onGrid: (seconds: number) => number,
  options: {
    readonly withinMaxWords?: boolean | undefined;
    readonly until?: number | undefined;
  },
): void {
  const { until } = options;
  if (until === undefined) return;
  while (result.length > 1) {
    const last = result[result.length - 1]!;
    const previous = result[result.length - 2]!;
    const window = onGrid(until) - onGrid(last[0]!.start);
    if (window >= MIN_CAPTION_CUE_SECONDS - FLOOR_EPSILON_SECONDS) return;
    // As above: a merge that breaks the preset or joins two sentences is left for
    // `borrowHoldTime` to hold.
    if (
      options.withinMaxWords === true &&
      (endsSentence(previous) || previous.length + last.length > config.maxWordsPerCue)
    ) {
      return;
    }
    result.splice(result.length - 2, 2, [...previous, ...last]);
  }
}

/**
 * Merge each cue in `short` into a neighbour, by {@link absorbUnreadableCues}' rule: forward
 * within a sentence (or for the first cue), otherwise into the cue before it. A cue next to
 * one already merged this pass waits for the next pass, so every index stays valid.
 */
function mergeShortCues(
  cues: readonly (readonly TranscriptWord[])[],
  short: readonly number[],
  config: CaptionSegmentConfig,
): readonly (readonly TranscriptWord[])[] {
  const result = cues.map((cue) => [...cue]);
  let lastTouched = Infinity;
  for (const index of [...short].sort((a, b) => b - a)) {
    if (index + 1 >= lastTouched) continue;
    const cue = result[index]!;
    const next = result[index + 1];
    const last = cue[cue.length - 1]!;
    const forward =
      next !== undefined &&
      (index === 0 ||
        (!isSentenceEnd(last.word) && next[0]!.start - last.end < config.pauseSeconds));
    if (forward) {
      result.splice(index, 2, [...cue, ...next]);
      lastTouched = index;
    } else if (index > 0) {
      result.splice(index - 1, 2, [...result[index - 1]!, ...cue]);
      lastTouched = index - 1;
    }
  }
  return result;
}

/**
 * The furthest a cue's on-screen start may move off its first word, either way, to give a
 * neighbour the readable floor: under `verify_captions`' 0.084 s sync tolerance, so a cue
 * held this way still verifies.
 */
export const MAX_CUE_SHIFT_SECONDS = 0.08;

/**
 * On-screen starts that give short cues the readable floor WITHOUT merging them.
 *
 * WHY. {@link absorbUnreadableCues} holds a too-short cue by merging it into a neighbour,
 * which is right for phrases ("Hi," joins "my name is Shamra") and wrong for the one-word
 * templates: "to", "the" and "for" last 0.2 s each in the demo transcript, and merging turned
 * eight one-word cues into five two-word ones. Here the boundary between a short cue and a
 * neighbour with time to spare moves instead — the short cue starts a frame or two early
 * (taking from the previous cue's surplus), then the next cue starts a frame or two late —
 * never by more than {@link MAX_CUE_SHIFT_SECONDS} on any cue, and never leaving a
 * neighbour below the floor itself.
 *
 * @param cues - Cues in time order.
 * @param fps - Project frame rate; supplied, every start lands on the frame grid.
 * @param until - The end of the footage the words play over. Supplied, the last cue's window
 *   ends there, so it is held (or reported short) like every other cue; omitted, it is
 *   unbounded and never short.
 * @returns A start per cue, and the indices of cues still under the floor. A sole cue is never
 *   reported: there is no neighbour to merge it into.
 */
export function borrowHoldTime(
  cues: readonly (readonly TranscriptWord[])[],
  fps?: number,
  until?: number,
): { readonly starts: readonly number[]; readonly stillShort: readonly number[] } {
  // Work in frames when there is a grid (integer arithmetic, no drift), else in seconds.
  const toUnit = (seconds: number): number =>
    fps === undefined ? seconds : Math.round(seconds * fps);
  const fromUnit = (units: number): number => (fps === undefined ? units : units / fps);
  // Off the grid, aim at the floor itself: aiming at the epsilon below it lands a float
  // hair under what `verify_captions` accepts.
  const floor =
    fps === undefined
      ? MIN_CAPTION_CUE_SECONDS
      : Math.ceil((MIN_CAPTION_CUE_SECONDS - FLOOR_EPSILON_SECONDS) * fps - 1e-9);
  // How far each start may move is bounded against the EXACT word time, not its snapped
  // frame: the verifier compares the cue's frame-exact start with the word, so a bound on the
  // snapped value would let half a frame of rounding through (0.10 s at 25 fps).
  const earliest = cues.map((cue) =>
    fps === undefined
      ? cue[0]!.start - MAX_CUE_SHIFT_SECONDS
      : Math.ceil((cue[0]!.start - MAX_CUE_SHIFT_SECONDS) * fps - 1e-9),
  );
  const latest = cues.map((cue) =>
    fps === undefined
      ? cue[0]!.start + MAX_CUE_SHIFT_SECONDS
      : Math.floor((cue[0]!.start + MAX_CUE_SHIFT_SECONDS) * fps + 1e-9),
  );
  const tiny = fps === undefined ? 1e-9 : 0;
  const starts = cues.map((cue) => toUnit(cue[0]!.start));
  const end = until === undefined ? undefined : toUnit(until);
  const stillShort: number[] = [];
  for (let index = 0; index < cues.length - 1; index += 1) {
    let deficit = floor - (starts[index + 1]! - starts[index]!);
    if (deficit <= tiny) continue;
    if (index > 0) {
      const spare = starts[index]! - starts[index - 1]! - floor;
      const room = starts[index]! - earliest[index]!;
      const take = Math.max(0, Math.min(deficit, spare, room));
      starts[index] = starts[index]! - take;
      deficit -= take;
    }
    if (deficit > tiny) {
      // The cue after the next one bounds what the next can lend — or, for the last cue,
      // the end of its footage.
      const after = starts[index + 2] ?? end;
      const spare = after === undefined ? deficit : after - starts[index + 1]! - floor;
      const room = latest[index + 1]! - starts[index + 1]!;
      const take = Math.max(0, Math.min(deficit, spare, room));
      starts[index + 1] = starts[index + 1]! + take;
      deficit -= take;
    }
    if (deficit > tiny) stillShort.push(index);
  }
  const last = cues.length - 1;
  if (end !== undefined && last > 0) {
    // The last cue's ceiling is the end of its footage, which cannot move; only the boundary
    // with the cue before it can, by the same bounded shift as every other boundary. One
    // exception: a word or two opening a sentence the cut removes ("yesterday. | And") has
    // nowhere to merge that does not join two sentences, so it may lead its word by as much
    // as it needs, as long as the word before it has already been heard starting.
    const previous = cues[last - 1]!;
    const spokenBefore = toUnit(previous[previous.length - 1]!.start) + (fps === undefined ? 0 : 1);
    const lead = endsSentence(previous) ? spokenBefore : earliest[last]!;
    let deficit = floor - (end - starts[last]!);
    if (deficit > tiny) {
      const spare = starts[last]! - starts[last - 1]! - floor;
      const room = starts[last]! - Math.min(lead, earliest[last]!);
      const take = Math.max(0, Math.min(deficit, spare, room));
      starts[last] = starts[last]! - take;
      deficit -= take;
    }
    if (deficit > tiny) stillShort.push(last);
  }
  return { starts: starts.map(fromUnit), stillShort };
}

// ---------------------------------------------------------------------------
// The pipeline
// ---------------------------------------------------------------------------

/**
 * Segment a word-level transcript into readable, well-timed caption cues.
 *
 * The one entry point every caller uses — the Captions panel, the AI
 * `add_captions` recipe, and any future importer — so cues are identical however
 * they were asked for. An empty transcript yields no cues.
 *
 * @param words - Word-level transcript in timeline seconds, in time order.
 * @param config - Limits and readability targets; see {@link captionSegmentConfig}.
 * @param fps - Project frame rate. Supplied, cues that would start on the same
 *   frame are merged so none can be quantised out of existence at the patch
 *   boundary, and the readable floor and minimum hold are measured on that grid;
 *   omitted, segmentation is unquantised (the Captions panel preview and unit
 *   tests, which never build operations).
 * @param until - The end of the footage these words play over (`deriveCaptionCues` passes
 *   its run's end). Supplied, no cue reaches past it and the last cue is held to the
 *   readable floor before it like every other cue — merged into the cue before it when it
 *   cannot be. Omitted, the last cue is unbounded.
 * @returns Cues in time order, each with display text, its words, and its range.
 */
export function segmentCaptions(
  words: readonly TranscriptWord[],
  config: CaptionSegmentConfig = captionSegmentConfig(),
  fps?: number,
  until?: number,
): readonly CaptionCueDraft[] {
  // Drop zero/negative-duration entries up front: they carry no readable time
  // and would otherwise skew every pause and reading-speed calculation.
  const usable = words.filter((word) => word.end > word.start);
  if (usable.length === 0) return [];

  const runs = splitIntoUtterances(usable, config.pauseSeconds);
  const packed = carryStrandedWords(runs, config).flatMap((run) => packSegment(run, config));
  const readable = enforceReadingSpeed(packed, config);
  const gridded = fps === undefined ? readable : coalesceSubFrameCues(readable, fps);
  // Merge what the preset allows, hold the rest by moving a boundary a frame or two, and
  // merge past the preset only the cues no boundary can hold (fast speech where every
  // neighbour is itself short) — one at a time, so the rest keep their own cue.
  let holdable = absorbUnreadableCues(gridded, config, fps, { withinMaxWords: true, until });
  let borrowed = borrowHoldTime(holdable, fps, until);
  while (borrowed.stillShort.length > 0) {
    holdable = mergeShortCues(holdable, borrowed.stillShort, config);
    borrowed = borrowHoldTime(holdable, fps, until);
  }
  const { starts } = borrowed;
  return enforceTiming(holdable, config, fps, starts, until).map(
    ({ words: cueWords, start, end }) => ({
      text: layoutLines(cueWords, config),
      words: cueWords,
      start,
      end,
    }),
  );
}
