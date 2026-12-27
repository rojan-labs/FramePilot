/**
 * How loud each speaking clip is against the others: the half of `measure_loudness` that a
 * programme figure hides.
 *
 * WHY: two judges heard one of a podcast's two voices 3 to 6 dB under the other for minutes, in a
 * cut whose integrated loudness was on target. After the cut nearly every clip holds one speaker,
 * so a level per clip names the quiet voice and a gain per clip mends it. The engine measures the
 * words only, on the speaking tracks alone (`analysis/loudness.py#measure_speech_levels`).
 */
import { AUDIO_PARAMETER_CONTRACTS } from '@framepilot/editor-core';
import type { Clip, Project } from '@framepilot/timeline-schema';
import { heardWords } from './heard-speech.js';
import type { TemporalEvidenceRequest } from './temporal-review.js';

/** Words closer than this are one stretch of speech. */
const PHRASE_GAP_SECONDS = 0.4;
/** From here a voice is heard to be louder or quieter than its neighbour. */
const STANDS_OFF_DB = 2;
/** Most clips named in one reading, the furthest off first to be kept. */
const MAX_NAMED_CLIPS = 16;

type VoicesQuery = NonNullable<
  Extract<TemporalEvidenceRequest, { readonly kind: 'loudness' }>['voices']
>;

/** One clip's speech level, as the engine answers it. */
export interface VoiceLevel {
  readonly clipId: string;
  readonly lufs?: number | null | undefined;
}

const milliseconds = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * The speaking clips inside a window, or `undefined` when fewer than two speak: one voice has
 * nothing to be compared with.
 *
 * @param project - The working copy.
 * @param window - Timeline seconds being measured, and the role when only a stem is.
 */
export function voicesQuery(
  project: Project,
  window: { readonly start: number; readonly end: number; readonly role?: 'dialogue' },
): VoicesQuery | undefined {
  const placed = new Map(
    project.timeline.tracks
      .filter((track) => window.role === undefined || track.role === window.role)
      .flatMap((track) => track.clips.map((clip) => [clip.id, { clip, track }] as const)),
  );
  const speech = new Map<string, [number, number][]>();
  for (const word of heardWords(project)) {
    if (!placed.has(word.clipId) || word.start < window.start || word.end > window.end) continue;
    const phrases = speech.get(word.clipId) ?? [];
    const last = phrases.at(-1);
    if (last !== undefined && word.start - last[1] <= PHRASE_GAP_SECONDS) {
      last[1] = Math.max(last[1], milliseconds(word.end));
    } else {
      phrases.push([milliseconds(word.start), milliseconds(word.end)]);
    }
    speech.set(word.clipId, phrases);
  }
  if (speech.size < 2) return undefined;
  const speaking = [...speech].map(([clipId, phrases]) => ({ ...placed.get(clipId)!, phrases }));
  return {
    trackIds: [...new Set(speaking.map(({ track }) => track.id))],
    passages: speaking.map(({ clip, phrases }) => ({
      clipId: clip.id,
      start: Math.max(clip.start, window.start),
      end: Math.min(clip.end, window.end),
      speech: phrases,
    })),
  };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

const signed = (value: number): string => `${value > 0 ? '+' : ''}${String(round1(value))}`;

function median(sorted: readonly number[]): number {
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}

/** The `gainDb` that puts a clip on the middle, or why a flat gain will not. */
function gainToMiddle(clip: Clip, offMiddle: number): string {
  const effect = clip.effects.find((candidate) => candidate.type === 'audio_gain');
  if (effect?.keyframes.some((keyframe) => keyframe.property === 'gainDb') === true) {
    return 'has a gain ride';
  }
  const current = typeof effect?.params.gainDb === 'number' ? effect.params.gainDb : 0;
  const { min, max } = AUDIO_PARAMETER_CONTRACTS.gainDb;
  return `gainDb ${String(round1(Math.min(max, Math.max(min, current - offMiddle))))}`;
}

/**
 * The levels as the model reads them: the middle, the spread, and each clip that stands off it
 * with the gain that brings it there.
 *
 * @returns No lines when fewer than two clips were audible.
 */
export function describeVoices(project: Project, levels: readonly VoiceLevel[]): string[] {
  const clips = new Map(
    project.timeline.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)),
  );
  const heard = levels.flatMap(({ clipId, lufs }) => {
    const clip = clips.get(clipId);
    return clip === undefined || typeof lufs !== 'number' ? [] : [{ clip, lufs }];
  });
  if (heard.length < 2) return [];
  const sorted = heard.map(({ lufs }) => lufs).sort((a, b) => a - b);
  const middle = median(sorted);
  const off = heard
    .map(({ clip, lufs }) => ({ clip, by: lufs - middle }))
    .filter(({ by }) => Math.abs(by) >= STANDS_OFF_DB);
  const span = `${String(round1(sorted[0]!))} to ${String(round1(sorted.at(-1)!))}`;
  const head =
    `Voices, words only, without the other tracks: ${String(heard.length)} speaking clips, ` +
    `middle ${String(round1(middle))} LUFS, ${span}.`;
  if (off.length === 0) return [`${head} All within ${String(STANDS_OFF_DB)} dB of the middle.`];
  const named = [...off]
    .sort((a, b) => Math.abs(b.by) - Math.abs(a.by))
    .slice(0, MAX_NAMED_CLIPS)
    .sort((a, b) => a.clip.start - b.clip.start);
  const rest = off.length - named.length;
  return [
    `${head} ${String(off.length)} stand ${String(STANDS_OFF_DB)} dB or more off it; the gainDb ` +
      'given would put each on the middle (adjust_audio clips sets them in one call):',
    ...named.map(
      ({ clip, by }) =>
        `${clip.id} at ${String(round1(clip.start))}s ${signed(by)} dB, ${gainToMiddle(clip, by)}`,
    ),
    ...(rest > 0 ? [`and ${String(rest)} more, nearer the middle.`] : []),
  ];
}
