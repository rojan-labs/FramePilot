/**
 * Text whose letters have to be shaped: joined, reordered or stacked (issue #172, ADR 0210).
 *
 * The engine draws captions and text overlays one glyph per character, left to right, which is
 * right for most writing. It is wrong where a letter's form or place depends on its neighbours:
 * conjuncts and reordered vowel signs, stacked marks, joining letters, right-to-left runs. The
 * engine shapes exactly the text these rules pick (`text_shaping.py` `needs_shaping`, held to this
 * file by `tests/fixtures/text-shaping/vectors.json`), when it has FriBiDi. Without it that text is
 * exported unjoined while the preview, a browser, still looks right, so the editor and the
 * assistant are told.
 *
 * The rules were measured by drawing the same text both ways and comparing the glyphs:
 * - CJK, kana, Hangul syllables, Cyrillic, Greek, Armenian, Georgian and accented Latin match.
 * - A combining mark is what goes wrong in the Brahmic and South-East Asian scripts; their bare
 *   letters match. The same holds for an accent typed as its own character ("e" + U+0301): basic
 *   layout never composes it, and a font without that mark draws a box.
 * - Joining and right-to-left scripts are wrong from the first letter pair.
 */
import type { Clip, Timeline } from '@framepilot/timeline-schema';
import { syntheticClipKind } from './synthetic-assets.js';

interface ScriptRule {
  /** The script as an editor would name it. */
  readonly label: string;
  /** Every character of the script, so what is left over can be judged on its own. */
  readonly characters: RegExp;
  /** What in the script the export draws wrong. */
  readonly affected: RegExp;
}

/** A script that is wrong only where it carries a combining mark. */
const wrongAtMarks = (label: string, script: string): ScriptRule => ({
  label,
  characters: new RegExp(`\\p{Script=${script}}`, 'gu'),
  affected: new RegExp(`(?=\\p{M})\\p{Script=${script}}`, 'u'),
});

/** A script whose letters join, or run right to left: any letter of it is enough. */
const wrongAtLetters = (label: string, script: string): ScriptRule => ({
  label,
  characters: new RegExp(`\\p{Script=${script}}`, 'gu'),
  affected: new RegExp(`(?=\\p{L})\\p{Script=${script}}`, 'u'),
});

const SCRIPT_RULES: readonly ScriptRule[] = [
  {
    ...wrongAtMarks('Devanagari (Hindi, Marathi)', 'Devanagari'),
    // The signs that simply follow their letter (visarga, aa, candra o, o, au) match on every
    // consonant of both bundled Devanagari fonts.
    affected: /(?=\p{M})(?![\u0903\u093e\u0949\u094b\u094c])\p{Script=Devanagari}/u,
  },
  wrongAtMarks('Bengali', 'Bengali'),
  wrongAtMarks('Gurmukhi (Punjabi)', 'Gurmukhi'),
  wrongAtMarks('Gujarati', 'Gujarati'),
  wrongAtMarks('Odia', 'Oriya'),
  wrongAtMarks('Tamil', 'Tamil'),
  wrongAtMarks('Telugu', 'Telugu'),
  wrongAtMarks('Kannada', 'Kannada'),
  wrongAtMarks('Malayalam', 'Malayalam'),
  wrongAtMarks('Sinhala', 'Sinhala'),
  wrongAtMarks('Thai', 'Thai'),
  wrongAtMarks('Lao', 'Lao'),
  wrongAtMarks('Khmer', 'Khmer'),
  wrongAtMarks('Burmese', 'Myanmar'),
  wrongAtMarks('Tibetan', 'Tibetan'),
  wrongAtLetters('Arabic', 'Arabic'),
  wrongAtLetters('Hebrew', 'Hebrew'),
  wrongAtLetters('Syriac', 'Syriac'),
  wrongAtLetters('Thaana (Dhivehi)', 'Thaana'),
  wrongAtLetters('N’Ko', 'Nko'),
  wrongAtLetters('Adlam', 'Adlam'),
  wrongAtLetters('Mongolian', 'Mongolian'),
  {
    label: 'Korean typed as separate letters',
    characters: /[\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/gu,
    affected: /[\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u,
  },
];

/** Any other letter carrying a combining mark: a decomposed accent, or a script not listed. */
const SEPARATE_MARKS_LABEL = 'letters with separate accent marks';
const LETTER_THEN_MARK = /\p{L}\p{M}/u;
/** Marks by category, but they choose a glyph variant (emoji, Han) and place nothing. */
const VARIATION_SELECTORS = /\p{Variation_Selector}/gu;
/** U+0300 is the first combining mark, and every script above comes after it. */
const MAY_NEED_SHAPING = /[\u0300-\u{10ffff}]/u;

/**
 * The scripts in `text` an engine that does not shape text draws wrong, as labels an editor can
 * read.
 *
 * @param text - Any caption or text-overlay text.
 * @returns One label per affected script; empty when the export matches the preview either way.
 */
export function unshapedScriptsIn(text: string): readonly string[] {
  if (!MAY_NEED_SHAPING.test(text)) return [];
  const labels = SCRIPT_RULES.filter((rule) => rule.affected.test(text)).map((rule) => rule.label);
  // Listed scripts give way to a space, so a mark of theirs never lands on a neighbouring letter.
  const rest = SCRIPT_RULES.reduce(
    (remaining, rule) => remaining.replace(rule.characters, ' '),
    text.replace(VARIATION_SELECTORS, ''),
  );
  return LETTER_THEN_MARK.test(rest) ? [...labels, SEPARATE_MARKS_LABEL] : labels;
}

/** One caption or text overlay that has to be shaped. */
export interface UnshapedExportText {
  readonly kind: 'caption' | 'text';
  readonly clipId: string;
  /** Sequence time it comes on screen, in seconds. */
  readonly start: number;
  /** {@link unshapedScriptsIn} of its text; never empty. */
  readonly scripts: readonly string[];
}

/**
 * What has to be shaped in one clip, or `undefined` when nothing has to. A
 * caption from before schema v11 carries no text of its own and is not judged.
 *
 * @param clip - Any timeline clip.
 */
export function unshapedClipText(clip: Clip): UnshapedExportText | undefined {
  const kind = syntheticClipKind(clip.assetId);
  if (kind !== 'caption' && kind !== 'text') return undefined;
  const text =
    kind === 'caption'
      ? clip.captionCue?.text
      : clip.effects.find((effect) => effect.type === 'text')?.params.text;
  if (typeof text !== 'string') return undefined;
  const scripts = unshapedScriptsIn(text);
  return scripts.length === 0 ? undefined : { kind, clipId: clip.id, start: clip.start, scripts };
}

/**
 * Every caption and text overlay on a visible track that has to be shaped, earliest first.
 *
 * @param timeline - The timeline about to be exported.
 */
export function unshapedExportText(timeline: Timeline): readonly UnshapedExportText[] {
  return timeline.tracks
    .filter((track) => track.hidden !== true)
    .flatMap((track) => track.clips.flatMap((clip) => unshapedClipText(clip) ?? []))
    .sort((a, b) => a.start - b.start);
}

const counted = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? '' : 's'}`;

/** `a`, `a and b`, `a, b and c`. */
const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;

/**
 * The clause the dialog and the assistant both open with: "2 captions and 1 text overlay use
 * Devanagari (Hindi, Marathi) and Arabic".
 *
 * @param items - A non-empty {@link unshapedExportText} list.
 */
export function describeUnshapedText(items: readonly UnshapedExportText[]): string {
  const captions = items.filter((item) => item.kind === 'caption').length;
  const overlays = items.length - captions;
  const subjects = [
    ...(captions > 0 ? [counted(captions, 'caption')] : []),
    ...(overlays > 0 ? [counted(overlays, 'text overlay')] : []),
  ];
  const scripts = [...new Set(items.flatMap((item) => item.scripts))];
  return `${listed(subjects)} ${items.length === 1 ? 'uses' : 'use'} ${listed(scripts)}`;
}
