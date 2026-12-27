/**
 * @framepilot/ai-sdk/heard-speech — which words each speech clip plays at its two edges.
 *
 * ## Why this exists
 *
 * A headless run (2026-12-24, claude-opus-5-5) cut a 3.6 minute interview to 49 s by source
 * time and closed with "…it was our Super Bowl yesterday." The delivered clip ran one word
 * into the next sentence: "yesterday. And". The placement result said `41.367s–49.067s`, the
 * severed-word check judged only cuts where two clips abut, and the self-check passed, so the
 * run was never told what its clips say. This module reads it off the timeline once, for both
 * places that need it: the edit's own result ({@link heardWordsNote}) and the checks
 * (`critic.ts`).
 *
 * ## What counts as heard
 *
 * A clip whose sound reaches the mix, playing forwards, on a track not labelled music or
 * effects. Words come from the canonical mapping (`mapTranscript`), one clip at a time, so a
 * range used twice reads the same in both places. Nothing is claimed when it could be false: a
 * looping transcript yields no clips, and words with no `assetId` count only when a single
 * asset can be the one speaking.
 *
 * ## What decides an edge
 *
 * The sound, where the engine measured its pauses (`pauses.ts`): an edge in a pause goes through
 * no word, whatever the transcript's times say. An edge somebody listened to (`cut-listening.ts`)
 * is what was heard there, over both. Without either the transcript decides.
 */
import {
  assetsWithEstimatedWordTimes,
  buildTimelineMap,
  isSentenceEnd,
  mapTranscript,
  spanSequenceToSource,
  spanSourceToSequence,
  speechAssetIdsFor,
  type ClipSpan,
  type TimelineMap,
} from '@framepilot/editor-core';
import { createLogger } from '@framepilot/shared-types';
import type { Project, TranscriptWord } from '@framepilot/timeline-schema';
import { spanIsHeard } from './audible-sound.js';
import { frameToSeconds, secondsToFrame } from './frame-time.js';
import { HEARABLE_SECONDS, pauseAt, type SourcePauses } from './pauses.js';
import {
  MAX_SPEECH_EDGE_WORDS,
  type SpeechEdgeAnswer,
  type SpeechEdgeQuestion,
} from './temporal-review.js';
import { detectTranscriptLoop } from './transcript-loop.js';

const log = createLogger('ai-sdk:heard-speech');

/**
 * Most words of a neighbouring sentence that read as a slip rather than a choice. Three words
 * or more is a phrase somebody may have meant to keep.
 */
const STRAY_MAX_WORDS = 2;

/**
 * Source continuity within this many frames is not a cut at all.
 *
 * A split with nothing removed leaves the footage running on across the seam: there is a clip
 * boundary but no edit anyone sees or hears, so judging it as one would fire a check on every
 * `split_clip` the agent ever makes.
 */
export const CONTIGUOUS_SOURCE_FRAMES = 1;

/** Words quoted at each edge of a clip in a result note. */
const NOTE_EDGE_WORDS = 5;
/** Up to this many clips are all quoted; past it, only those with an edge worth a look. */
const NOTE_QUOTE_ALL_CLIPS = 3;
/** Most clips quoted in one note, however many the edit touched. */
const NOTE_MAX_CLIPS = 6;

/** A word an edge falls inside, and how far the edge is from either side of it. */
export interface CutWord {
  readonly word: string;
  /** Timeline seconds from the edge to where the word is whole. */
  readonly toFinish: number;
  /** Timeline seconds from the edge to where the word is gone. */
  readonly toDrop: number;
}

/** One or two words of the neighbouring sentence left on a clip's edge. */
export interface StrayWords {
  readonly count: number;
  /** Timeline second at which the edge would leave them out. */
  readonly cleanAt: number;
  /** The word the clip would then start or stop on. */
  readonly cleanWord: string;
}

/** Words the transcript puts in the clip that are not heard in it. */
export interface LostWords {
  readonly words: readonly string[];
  /** Timeline seconds the edge has to move outwards for them to be whole. */
  readonly toKeep: number;
}

/** What was heard at each edge listened to, by {@link edgeQuestionKey}. */
export type HeardEdges = Readonly<Record<string, SpeechEdgeAnswer>>;

/** Names one question, so an edge nobody moved is not asked about twice. */
export function edgeQuestionKey({
  assetId,
  side,
  sourceSeconds,
  beside,
}: SpeechEdgeQuestion): string {
  const neighbour = beside === undefined ? '' : beside.map((time) => time.toFixed(2)).join('-');
  return [assetId, side, sourceSeconds.toFixed(3), neighbour].join('|');
}

/** What one edge of a speech clip does to the words around it. */
export interface SpeechEdge {
  /** Timeline second of the edge. */
  readonly at: number;
  readonly insideWord?: CutWord;
  readonly stray?: StrayWords;
  readonly lost?: LostWords;
  /** What to listen for here. Absent when the edge is in a pause or the sound plays on. */
  readonly question?: SpeechEdgeQuestion;
  /** What was heard here, when somebody listened. */
  readonly answer?: SpeechEdgeAnswer;
  /** The edge falls between two words of one sentence, and nothing carries it on. */
  readonly midSentence: boolean;
}

/** One audible clip that plays transcribed speech. */
export interface HeardClip {
  readonly clipId: string;
  /** The words heard, in order, as transcribed. */
  readonly words: readonly string[];
  readonly start: SpeechEdge;
  readonly end: SpeechEdge;
  /** Its words carry old, estimated times, so both edges are guesses (#179). */
  readonly timesEstimated: boolean;
}

interface SourceWord extends TranscriptWord {
  /** Which sentence of this asset's transcript the word belongs to. */
  readonly sentence: number;
}

/** A span's heard words, as positions in its asset's word list: `[first, last]`. */
interface HeardRange {
  readonly words: readonly SourceWord[];
  readonly first: number;
  readonly last: number;
  /** Positions of every word the span's source range touches, whole or not. */
  readonly touched: readonly number[];
}

/** The transcript words one asset speaks, in source order. */
function wordsByAsset(project: Project): (assetId: string) => readonly SourceWord[] {
  // An unattributed word belongs to a clip only when exactly one asset can have said it.
  const narrowed = speechAssetIdsFor(project.assets, project.transcript);
  const speakers = narrowed ?? new Set(project.assets.map((asset) => asset.id));
  const onlySpeaker = speakers.size === 1 ? [...speakers][0] : undefined;
  const grouped = new Map<string, TranscriptWord[]>();
  for (const word of project.transcript) {
    const assetId = word.assetId ?? onlySpeaker;
    if (assetId === undefined || word.end <= word.start) continue;
    const list = grouped.get(assetId);
    if (list === undefined) grouped.set(assetId, [word]);
    else list.push(word);
  }
  const ready = new Map<string, readonly SourceWord[]>();
  return (assetId) => {
    const known = ready.get(assetId);
    if (known !== undefined) return known;
    let sentence = 0;
    const words = [...(grouped.get(assetId) ?? [])]
      .sort((a, b) => a.start - b.start)
      .map((word): SourceWord => {
        const own = { ...word, assetId, sentence };
        if (isSentenceEnd(word.word)) sentence += 1;
        return own;
      });
    ready.set(assetId, words);
    return words;
  };
}

/** First position in `words` starting at or after `time`. */
function firstFrom(words: readonly SourceWord[], time: number): number {
  let low = 0;
  let high = words.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (words[mid]!.start < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The words `span` plays, or `undefined` when it plays none. */
function heardRange(
  map: TimelineMap,
  span: ClipSpan,
  words: readonly SourceWord[],
): HeardRange | undefined {
  // The word running when the clip opens starts before it, so the scan backs up one word.
  const from = Math.max(0, firstFrom(words, span.sourceStart) - 1);
  const to = firstFrom(words, span.sourceEnd);
  const touched: number[] = [];
  for (let i = from; i < to; i += 1) if (words[i]!.end > span.sourceStart) touched.push(i);
  if (touched.length === 0) return undefined;
  const only: TimelineMap = { ...map, spans: [span] };
  const kept = new Set(
    mapTranscript(
      only,
      touched.map((i) => words[i]!),
    ).words.map((word) => `${String(word.sourceStart)}|${word.word}`),
  );
  const heard = touched.filter((i) => kept.has(`${String(words[i]!.start)}|${words[i]!.word}`));
  if (heard.length === 0) return undefined;
  return { words, first: heard[0]!, last: heard[heard.length - 1]!, touched };
}

const middleOf = (word: TranscriptWord): number => (word.start + word.end) / 2;

/**
 * The words `span` plays, without a neighbouring sentence the transcript puts in the silence at
 * its edge.
 *
 * A clip cut in the pause after "liar." ends in silence, but the next sentence's first word is
 * timed 0.7 s early and so reads as heard. Only a sentence the clip would play part of is left
 * out: a whole one ("No.") may be a word timed into the pause it was spoken beside.
 */
function withoutSilentSentences(
  range: HeardRange,
  span: ClipSpan,
  pauses: SourcePauses | undefined,
): HeardRange {
  const { words } = range;
  let { first, last } = range;
  const closing = pauseAt(pauses, span.assetId, span.sourceEnd, span.speed);
  if (closing !== undefined && words[last + 1]?.sentence === words[last]!.sentence) {
    let opens = last;
    while (opens > first && words[opens - 1]!.sentence === words[last]!.sentence) opens -= 1;
    if (opens > first && middleOf(words[opens]!) >= closing[0]) last = opens - 1;
  }
  const opening = pauseAt(pauses, span.assetId, span.sourceStart, span.speed);
  if (opening !== undefined && words[first - 1]?.sentence === words[first]!.sentence) {
    let closes = first;
    while (closes < last && words[closes + 1]!.sentence === words[first]!.sentence) closes += 1;
    if (closes < last && middleOf(words[closes]!) <= opening[1]) first = closes + 1;
  }
  return { ...range, first, last };
}

/** Everything one edge needs to be judged. */
interface EdgeInput {
  readonly side: 'start' | 'end';
  readonly span: ClipSpan;
  readonly range: HeardRange;
  /** What is heard next to this edge: the clip before the start, or the one after the end. */
  readonly neighbour: HeardRange | undefined;
  /** Every heard span, for sound that carries on past the edge. */
  readonly heard: readonly ClipSpan[];
  readonly fps: number;
  readonly mediaEnd: number | undefined;
  readonly pauses: SourcePauses | undefined;
  readonly answers: HeardEdges | undefined;
}

/** Whether another heard clip plays on from this edge, so the sound never stops here. */
function soundCarriesOn({ side, span, heard, fps }: EdgeInput): boolean {
  const slack = 0.5 / fps;
  const at = side === 'end' ? span.end : span.start;
  const source = side === 'end' ? span.sourceEnd : span.sourceStart;
  return heard.some((other) => {
    if (other === span || other.assetId !== span.assetId) return false;
    const playing =
      side === 'end'
        ? other.start <= at + slack && other.end > at + slack
        : other.end >= at - slack && other.start < at - slack;
    return (
      playing &&
      Math.abs(spanSequenceToSource(other, at) - source) <=
        (CONTIGUOUS_SOURCE_FRAMES / fps) * other.speed
    );
  });
}

/** A word this far inside the edge is not the word at the edge. */
const EDGE_WORD_REACH_SECONDS = 1.5;

/**
 * What to listen for at this edge, or `undefined` when no word can be lost at it: it is in a
 * measured pause, at the end of the recording, away from any word, or the sound plays on.
 */
function questionAt(input: EdgeInput): SpeechEdgeQuestion | undefined {
  const { side, span, range, heard, fps, mediaEnd, pauses } = input;
  const source = side === 'end' ? span.sourceEnd : span.sourceStart;
  const recordingStops =
    side === 'end' ? mediaEnd !== undefined && source >= mediaEnd - 1 / fps : source < 1 / fps;
  if (recordingStops) return undefined;
  if (pauseAt(pauses, span.assetId, source, span.speed) !== undefined) return undefined;
  const word = range.words[side === 'end' ? range.last : range.first]!;
  const words =
    side === 'end'
      ? range.words.slice(
          Math.max(range.first, range.last + 1 - MAX_SPEECH_EDGE_WORDS),
          range.last + 1,
        )
      : range.words.slice(
          range.first,
          Math.min(range.last + 1, range.first + MAX_SPEECH_EDGE_WORDS),
        );
  const inside = word.start < source && word.end > source;
  const inwards = side === 'end' ? source - word.start : word.end - source;
  if (!inside && inwards > EDGE_WORD_REACH_SECONDS) return undefined;
  if (soundCarriesOn(input)) return undefined;
  const at = side === 'end' ? span.end : span.start;
  const against = heard.find(
    (other) =>
      other !== span &&
      other.assetId === span.assetId &&
      Math.abs((side === 'end' ? other.start : other.end) - at) <= 0.5 / fps,
  );
  return {
    assetId: span.assetId,
    side,
    sourceSeconds: source,
    words: words.map((heardWord) => heardWord.word),
    ...(against === undefined ? {} : { beside: [against.sourceStart, against.sourceEnd] }),
  };
}

/**
 * The word this edge falls strictly inside, by frame: its first and last frames are clean. An
 * edge that keeps or loses less of the word than anyone hears is clean too, and so is one in a
 * measured pause.
 */
function wordCutAt(input: EdgeInput): CutWord | undefined {
  const { side, span, range, fps, mediaEnd, pauses } = input;
  const source = side === 'end' ? span.sourceEnd : span.sourceStart;
  // The recording stops here; there is no more of the word to keep.
  if (side === 'end' && mediaEnd !== undefined && source >= mediaEnd - 1 / fps) return undefined;
  if (pauseAt(pauses, span.assetId, source, span.speed) !== undefined) return undefined;
  const edge = secondsToFrame(source, fps);
  const cut = range.touched
    .map((i) => range.words[i]!)
    .find((word) => secondsToFrame(word.start, fps) < edge && secondsToFrame(word.end, fps) > edge);
  if (cut === undefined || soundCarriesOn(input)) return undefined;
  const beforeWord = (source - cut.start) / span.speed;
  const afterWord = (cut.end - source) / span.speed;
  if (Math.min(beforeWord, afterWord) < HEARABLE_SECONDS) return undefined;
  return {
    word: cut.word,
    toFinish: side === 'end' ? afterWord : beforeWord,
    toDrop: side === 'end' ? beforeWord : afterWord,
  };
}

/** Whether the sentence cut at this edge is still heard, in the clip next to it. */
function sentenceCarriesOn({ side, range, neighbour }: EdgeInput): boolean {
  if (neighbour === undefined || neighbour.words !== range.words) return false;
  const [earlier, later] =
    side === 'end' ? [range.last, neighbour.first] : [neighbour.last, range.first];
  return later > earlier && range.words[earlier]!.sentence === range.words[later]!.sentence;
}

/** The one or two words of the neighbouring sentence left on this edge, if that is all of it. */
function strayAt({ side, span, range, fps }: EdgeInput): StrayWords | undefined {
  const { words, first, last } = range;
  const sentence = words[side === 'end' ? last : first]!.sentence;
  let inner = side === 'end' ? last : first;
  while (inner >= first && inner <= last && words[inner]!.sentence === sentence) {
    inner += side === 'end' ? -1 : 1;
  }
  // Nothing but this sentence is heard, so it is the clip's subject, not a leftover.
  if (inner < first || inner > last) return undefined;
  const count = side === 'end' ? last - inner : inner - first;
  if (count > STRAY_MAX_WORDS) return undefined;
  const sounding =
    side === 'end'
      ? span.sourceEnd - words[inner + 1]!.start
      : words[inner - 1]!.end - span.sourceStart;
  if (sounding / span.speed < HEARABLE_SECONDS) return undefined;
  const clean = words[inner]!;
  const cleanSequence = spanSourceToSequence(span, side === 'end' ? clean.end : clean.start);
  return {
    count,
    cleanAt: frameToSeconds(secondsToFrame(cleanSequence, fps), fps),
    cleanWord: clean.word,
  };
}

/** What listening says about an edge: words it loses, or the stray words that are really there. */
function heardAtEdge(
  question: SpeechEdgeQuestion,
  answer: SpeechEdgeAnswer,
  stray: StrayWords | undefined,
  span: ClipSpan,
): Pick<SpeechEdge, 'lost' | 'stray'> {
  if (answer.missing.length === 0 || answer.wholeAt === undefined) {
    return stray === undefined ? {} : { stray };
  }
  // A leftover of the next sentence that nobody hears is neither a leftover nor a loss.
  if (stray !== undefined && answer.missing.length <= stray.count) return {};
  const outwards = Math.abs(answer.wholeAt - question.sourceSeconds);
  return { lost: { words: answer.missing, toKeep: outwards / span.speed } };
}

function readEdge(input: EdgeInput): SpeechEdge {
  const { side, span, range } = input;
  const at = side === 'end' ? span.end : span.start;
  const here = range.words[side === 'end' ? range.last : range.first]!;
  const beyond = range.words[side === 'end' ? range.last + 1 : range.first - 1];
  const midSentence = beyond?.sentence === here.sentence && !sentenceCarriesOn(input);
  const stray = midSentence ? strayAt(input) : undefined;
  const question = questionAt(input);
  const answer = question && input.answers?.[edgeQuestionKey(question)];
  if (question !== undefined && answer !== undefined) {
    return { at, midSentence, question, answer, ...heardAtEdge(question, answer, stray, span) };
  }
  const insideWord = wordCutAt(input);
  return {
    at,
    midSentence,
    ...(question === undefined ? {} : { question }),
    ...(stray === undefined ? {} : { stray }),
    ...(insideWord === undefined ? {} : { insideWord }),
  };
}

/** The speech a project plays: each speaking span with its words, and every heard span. */
interface SpeechReading {
  readonly speaking: readonly { readonly span: ClipSpan; readonly range: HeardRange }[];
  readonly heard: readonly ClipSpan[];
  readonly fps: number;
}

function readSpeech(project: Project, pauses: SourcePauses | undefined): SpeechReading {
  const fps = Number.isFinite(project.fps) && project.fps > 0 ? project.fps : 30;
  if (project.transcript.length === 0 || detectTranscriptLoop(project.transcript) !== undefined) {
    return { speaking: [], heard: [], fps };
  }
  const map = buildTimelineMap(project.timeline);
  const tracks = new Map(project.timeline.tracks.map((track) => [track.id, track]));
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const heard = map.spans.filter((span) => {
    const track = tracks.get(span.trackId);
    return (
      span.speed > 0 &&
      track?.role !== 'music' &&
      track?.role !== 'sfx' &&
      spanIsHeard(span, track, assets.get(span.assetId))
    );
  });
  const wordsOf = wordsByAsset(project);
  const speaking = heard.flatMap((span) => {
    const range = heardRange(map, span, wordsOf(span.assetId));
    return range === undefined
      ? []
      : [{ span, range: withoutSilentSentences(range, span, pauses) }];
  });
  return { speaking, heard, fps };
}

/** One word as the viewer hears it, in timeline seconds. */
export interface HeardWord {
  readonly clipId: string;
  readonly word: string;
  readonly start: number;
  readonly end: number;
  /** Its time is an old estimate (#179), so only that it is heard can be relied on. */
  readonly timeEstimated: boolean;
}

/** The same recorded word this close together is one sound on two tracks, not said twice. */
const SAME_SOUND_SECONDS = 0.1;

/**
 * Every transcribed word heard in the edit, in the order it is heard. A range used twice is
 * heard twice; a camera's sound beside its extracted copy is heard once.
 */
export function heardWords(project: Project, pauses?: SourcePauses): readonly HeardWord[] {
  const estimated = new Set(assetsWithEstimatedWordTimes(project.transcript));
  const lastHeard = new Map<string, number>();
  return readSpeech(project, pauses)
    .speaking.flatMap(({ span, range }) =>
      range.words.slice(range.first, range.last + 1).map((word) => ({
        key: `${span.assetId}|${String(word.start)}|${word.word}`,
        clipId: span.clipId,
        word: word.word,
        start: spanSourceToSequence(span, Math.max(word.start, span.sourceStart)),
        end: spanSourceToSequence(span, Math.min(word.end, span.sourceEnd)),
        timeEstimated: estimated.has(span.assetId),
      })),
    )
    .sort((a, b) => a.start - b.start)
    .flatMap(({ key, ...word }) => {
      const before = lastHeard.get(key);
      lastHeard.set(key, word.start);
      return before !== undefined && word.start - before < SAME_SOUND_SECONDS ? [] : [word];
    });
}

/**
 * Every audible clip that plays transcribed speech, in timeline order, with what its first and
 * last frame do to the words there.
 *
 * @param project - The project to read. Not mutated.
 * @param pauses - Where each recording's speech stops, when it was measured.
 * @param wanted - Limits which clips are described; the rest still count as neighbours.
 * @param answers - What was heard at the edges listened to so far.
 */
export function heardClips(
  project: Project,
  pauses?: SourcePauses,
  wanted: (clipId: string) => boolean = () => true,
  answers?: HeardEdges,
): readonly HeardClip[] {
  const { speaking, heard, fps } = readSpeech(project, pauses);
  if (speaking.length === 0) return [];
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const estimated = new Set(assetsWithEstimatedWordTimes(project.transcript));
  const slack = 0.5 / fps;
  return speaking.flatMap(({ span, range }, index) => {
    if (!wanted(span.clipId)) return [];
    // Neighbours in time, not in the list: a second copy of the same sound (camera audio and
    // its extracted track) sits next to this clip in the list and plays alongside it.
    let before = index - 1;
    while (before >= 0 && speaking[before]!.span.end > span.start + slack) before -= 1;
    let after = index + 1;
    while (after < speaking.length && speaking[after]!.span.start < span.end - slack) after += 1;
    const mediaEnd = assets.get(span.assetId)?.durationSeconds;
    const shared = { span, range, heard, fps, mediaEnd, pauses, answers };
    return [
      {
        clipId: span.clipId,
        words: range.words.slice(range.first, range.last + 1).map((word) => word.word),
        start: readEdge({ ...shared, side: 'start', neighbour: speaking[before]?.range }),
        end: readEdge({ ...shared, side: 'end', neighbour: speaking[after]?.range }),
        timesEstimated: estimated.has(span.assetId),
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// The edit's own result
// ---------------------------------------------------------------------------

/** What an edit can change about the words a clip plays. A move on the timeline is not one. */
function playedSource(project: Project): Map<string, string> {
  const played = new Map<string, string>();
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) {
      played.set(
        clip.id,
        [clip.assetId, clip.sourceStart, clip.sourceEnd, clip.speed ?? 1].join('|'),
      );
    }
  }
  return played;
}

function quoteWords(words: readonly string[]): string {
  if (words.length <= NOTE_EDGE_WORDS * 2) return `"${words.join(' ')}"`;
  const head = words.slice(0, NOTE_EDGE_WORDS).join(' ');
  return `"${head} … ${words.slice(-NOTE_EDGE_WORDS).join(' ')}"`;
}

function edgeRemarks({ start, end }: HeardClip): string {
  const remarks: string[] = [];
  if (start.stray !== undefined) {
    const { count } = start.stray;
    const words = count === 1 ? 'last word' : `last ${String(count)} words`;
    remarks.push(`starts on the ${words} of the sentence before`);
  }
  if (start.insideWord !== undefined) remarks.push(`starts inside "${start.insideWord.word}"`);
  if (end.stray !== undefined) {
    const { count } = end.stray;
    remarks.push(`ends ${String(count)} word${count === 1 ? '' : 's'} into the next sentence`);
  }
  if (end.insideWord !== undefined) remarks.push(`ends inside "${end.insideWord.word}"`);
  return remarks.length === 0 ? '' : ` (${remarks.join(', ')})`;
}

/** 0 for an edge that cuts a word or strands one, 1 for a mid-sentence edge, 2 for clean. */
function edgeRank({ start, end }: HeardClip): number {
  if ([start, end].some((edge) => edge.stray !== undefined || edge.insideWord !== undefined)) {
    return 0;
  }
  return start.midSentence || end.midSentence ? 1 : 2;
}

/**
 * What the speech clips an edit placed, trimmed or re-timed now play, for the model's copy of
 * the result: ` · plays: <clip> "first words … last words"`, with an edge that cuts a word or
 * strands one spelled out. `''` when the edit changed no words.
 *
 * A few clips are all quoted. In a batch only the clips with an edge worth a look are, up to
 * {@link NOTE_MAX_CLIPS}, and the rest are counted.
 *
 * @param before - The working copy the edit was applied to.
 * @param after - The working copy the edit produced.
 * @param pauses - Where each recording's speech stops, when it was measured.
 */
export function heardWordsNote(before: Project, after: Project, pauses?: SourcePauses): string {
  // The edit has already applied and validated; a description that fails costs a log line.
  try {
    return describeChangedSpeech(before, after, pauses);
  } catch (error) {
    log.warn('heard-words note skipped; the edit stands', { error: String(error) });
    return '';
  }
}

function describeChangedSpeech(
  before: Project,
  after: Project,
  pauses: SourcePauses | undefined,
): string {
  if (after.transcript.length === 0) return '';
  const was = playedSource(before);
  const now = playedSource(after);
  const changed = new Set(
    [...now].filter(([id, played]) => was.get(id) !== played).map(([id]) => id),
  );
  if (changed.size === 0) return '';
  const clips = heardClips(after, pauses, (id) => changed.has(id));
  if (clips.length === 0) return '';
  const quoted = new Set(
    clips.length <= NOTE_QUOTE_ALL_CLIPS
      ? clips
      : clips
          .filter((clip) => edgeRank(clip) < 2)
          .sort((a, b) => edgeRank(a) - edgeRank(b))
          .slice(0, NOTE_MAX_CLIPS),
  );
  const parts = clips
    .filter((clip) => quoted.has(clip))
    .map((clip) => `${clip.clipId} ${quoteWords(clip.words)}${edgeRemarks(clip)}`);
  const rest = clips.filter((clip) => !quoted.has(clip));
  const clean = rest.filter((clip) => edgeRank(clip) === 2).length;
  const open = rest.length - clean;
  const more = parts.length === 0 ? '' : ' more';
  if (open > 0) parts.push(`${String(open)}${more} start or end mid-sentence`);
  if (clean > 0) parts.push(`${String(clean)}${more} start and end on whole sentences`);
  if (clips.some((clip) => clip.timesEstimated)) {
    parts.push(
      'word times here are old estimates, so where words fall at these edges is approximate',
    );
  }
  return ` · plays: ${parts.join('; ')}`;
}
