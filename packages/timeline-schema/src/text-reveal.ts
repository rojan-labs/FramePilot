/**
 * @framepilot/timeline-schema/text-reveal — the typewriter entrance of a text overlay
 * (schema v28, #152).
 *
 * A text clip's `text` effect may carry `params.reveal = { kind, durationSeconds }`. Its
 * characters then appear one by one, in reading order, over that time from the clip's start,
 * and the text is complete from there on.
 *
 * WHY the text's own params and not the layer's `transition` effect, where the other entrances
 * live: a transition moves or fades the finished picture of the clip, and the rules around it are
 * about cuts (it may not start on one, and splitting a clip clones it). A reveal changes what is
 * drawn IN the picture, so it is the text's, like its typography.
 *
 * The one definition, computed the same here and in the engine
 * (`render/text_reveal.py`; both are held to `tests/fixtures/text-reveal/vectors.json`):
 *
 * - a character is a grapheme cluster, so an emoji or an accented letter is never cut in two;
 * - spaces and line breaks take no time: only visible characters are counted;
 * - characters are spread evenly: `ceil(count × elapsed / duration)`, the rule the captions'
 *   typewriter word follows, so nothing is shown at the clip's first instant;
 * - like the captions' typewriter, no caret is drawn, and the letters still to come keep their
 *   place, so nothing reflows while it types;
 * - a reveal never takes more than half its clip ({@link TEXT_REVEAL_MAX_CLIP_SHARE}), whatever
 *   the clip is trimmed or sped up to, so the finished line is always on screen to be read.
 */
import { z } from 'zod/v4';

/** The reveals a text overlay can enter with. */
export const TEXT_REVEAL_KINDS = ['typewriter'] as const;
export type TextRevealKind = (typeof TEXT_REVEAL_KINDS)[number];

/** `params.reveal` of a text clip's `text` effect. */
export const TextRevealSchema = z.object({
  kind: z.enum(TEXT_REVEAL_KINDS),
  /** How long the characters take to appear, in timeline seconds. */
  durationSeconds: z.number().positive(),
});
export type TextReveal = z.infer<typeof TextRevealSchema>;

/** The largest part of its clip a reveal may take: the rest is time to read the whole text. */
export const TEXT_REVEAL_MAX_CLIP_SHARE = 0.5;

/**
 * Slack on the character count. Preview and export reach an instant by different sums
 * (`t - start` and the clip's own clock), and without it the last bit of a float would show one
 * character early on one side only.
 */
const COUNT_SLACK = 1e-6;

/** Unicode `White_Space`, spelled out so both runtimes split on the same characters. */
const WHITE_SPACE =
  '\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const WORD_PATTERN = new RegExp(`[^${WHITE_SPACE}]+`, 'gu');

const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

/** The visible characters (grapheme clusters) of `text`, in reading order; no spaces. */
export function textRevealCharacters(text: string): string[] {
  return (text.match(WORD_PATTERN) ?? []).flatMap((word) =>
    [...graphemes.segment(word)].map((part) => part.segment),
  );
}

/** The reveal `params` carries, or `null` (a malformed one draws the text plainly). */
export function textRevealOf(params: Readonly<Record<string, unknown>>): TextReveal | null {
  const parsed = TextRevealSchema.safeParse(params.reveal);
  return parsed.success ? parsed.data : null;
}

/** How long `reveal` really takes on a clip of `clipSeconds`, after the half-clip limit. */
export function textRevealSeconds(reveal: TextReveal, clipSeconds: number): number {
  return Math.min(reveal.durationSeconds, clipSeconds * TEXT_REVEAL_MAX_CLIP_SHARE);
}

/**
 * How many characters of `text` are on screen `local` seconds into its clip.
 *
 * @returns The count while it is still typing, or `null` once the whole text shows (and for text
 *   with no reveal), so a caller draws the ordinary finished overlay from then on.
 */
export function revealedCharacters(
  text: string,
  params: Readonly<Record<string, unknown>>,
  local: number,
  clipSeconds: number,
): number | null {
  const reveal = textRevealOf(params);
  if (reveal === null) return null;
  const seconds = textRevealSeconds(reveal, clipSeconds);
  if (!(seconds > 0) || local >= seconds) return null;
  const total = textRevealCharacters(text).length;
  const shown = Math.max(0, Math.ceil(total * (local / seconds) - COUNT_SLACK));
  return shown < total ? shown : null;
}

/**
 * The start of `text` that holds its first `count` visible characters, spaces between them kept.
 *
 * @returns The prefix, and how many of `count` it used up (fewer when `text` is shorter), so a
 *   caller can carry the rest to the next line.
 */
export function revealedPrefix(
  text: string,
  count: number,
): { readonly prefix: string; readonly used: number } {
  let used = 0;
  let end = 0;
  for (const word of text.matchAll(WORD_PATTERN)) {
    for (const part of graphemes.segment(word[0])) {
      if (used >= count) return { prefix: text.slice(0, end), used };
      used += 1;
      end = word.index + part.index + part.segment.length;
    }
  }
  return { prefix: text.slice(0, end), used };
}
