/**
 * @framepilot/editor-core — which transcripts carry estimated word times (issue #179).
 *
 * Until 2026-10-03 the local speech-to-text engine took each word's times from whisper.cpp's
 * estimate, which hands the pause around a word to the word: a full stop lasted 25 s on one
 * recording. It has measured them since (`engine/python/framepilot_engine/audio/asr.py`,
 * `TRANSCRIPT_TIMING_VERSION` 2). Transcripts saved before that keep the old times until the
 * footage is transcribed again, and every word-level cut and check reads them.
 *
 * ## Why no version is stored
 *
 * A saved transcript already says enough. Only the local engine writes `confidence` and
 * `speaker` as `null`; hosted providers leave them out. And measured starts fall on whisper's
 * 20 ms alignment step, while estimated ones fall on any 10 ms. Over the 19 local transcripts
 * available when this was written, the share of starts off that step was 25 to 75% before the fix
 * (but for one of two words) and at most 6.7% after it.
 */
import type { TranscriptWord } from '@framepilot/timeline-schema';

/** One whisper alignment step. Every measured start is a multiple of it. */
const ALIGNMENT_STEP_MS = 20;

/**
 * Share of starts off the alignment step that marks estimated times. The engine moves a few
 * measured starts off it when it separates two overlapping words.
 */
const ESTIMATED_START_SHARE = 0.15;

/** Fewer than this many could be those moved starts, however short the transcript. */
const ESTIMATED_START_MIN = 3;

/**
 * The longest the current engine lets one recognised token last (twice its 0.7 s median cap). A
 * token holds at least one byte, so a word cannot last longer than this per byte of its text.
 */
const MAX_SECONDS_PER_TOKEN = 1.4;

/** Saved times are rounded to the millisecond, so a word at the limit can read a hair over it. */
const ROUNDING_SECONDS = 0.002;

const utf8 = new TextEncoder();

const fromLocalEngine = (word: TranscriptWord): boolean =>
  word.confidence === null && word.speaker === null;

const startsOffStep = (word: TranscriptWord): boolean =>
  Math.round(word.start * 1000) % ALIGNMENT_STEP_MS !== 0;

const lastsImpossiblyLong = (word: TranscriptWord): boolean =>
  word.end - word.start >
  MAX_SECONDS_PER_TOKEN * Math.max(1, utf8.encode(word.word).length) + ROUNDING_SECONDS;

function areEstimated(words: readonly TranscriptWord[]): boolean {
  const offStep = words.filter(startsOffStep).length;
  if (offStep >= ESTIMATED_START_MIN && offStep / words.length >= ESTIMATED_START_SHARE) {
    return true;
  }
  return words.some(lastsImpossiblyLong);
}

/** A project's transcript is replaced whole, so the array identifies its contents. */
const MEMO = new WeakMap<readonly TranscriptWord[], readonly string[]>();

/**
 * The assets whose saved word times are the local engine's old estimates.
 *
 * Words with no `assetId` are not judged: there is no footage to name or transcribe again.
 *
 * @param transcript - The project's whole transcript. A short window may hold too few words.
 * @returns Asset ids, in transcript order. Empty when every time was measured or came from a
 *   hosted provider.
 */
export function assetsWithEstimatedWordTimes(
  transcript: readonly TranscriptWord[],
): readonly string[] {
  const known = MEMO.get(transcript);
  if (known !== undefined) return known;
  const byAsset = new Map<string, TranscriptWord[]>();
  for (const word of transcript) {
    if (typeof word.assetId !== 'string' || !fromLocalEngine(word)) continue;
    const words = byAsset.get(word.assetId);
    if (words === undefined) byAsset.set(word.assetId, [word]);
    else words.push(word);
  }
  const estimated = [...byAsset].filter(([, words]) => areEstimated(words)).map(([id]) => id);
  MEMO.set(transcript, estimated);
  return estimated;
}
