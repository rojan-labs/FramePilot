/**
 * The numbers behind a caption's LOOK, stated once so every surface agrees on them.
 *
 * Three surfaces judge a caption style — the tools that accept one, `verify_captions`,
 * and the note the orchestrator writes after an emphasis pass — and until this module
 * none of them knew the scale of a chip. `background.paddingX` is a fraction of the font
 * size (`timeline-schema/src/index.ts` `CaptionBackgroundSchema`; the catalog uses
 * 0.25–0.6) and the renderer multiplies it (`engine/python/framepilot_engine/render/
 * captions.py` `pad_x = int(font_size * box_pad_x)`). Run `df81d58e` (2026-09-08) sent
 * `paddingX: 18, paddingY: 10, radius: 18` — pixel-shaped numbers — and at the 94 px font
 * a 1080 × 1920 frame gives that is a chip ~1,700 px wider than the frame on each side:
 * every caption rendered as a full-frame white rectangle, `verify_captions` said
 * `ok: true` three times, and `discover_caption_styles` had shown no number the model
 * could have matched. The run before it (`6fc886ef`, a different model) sent 18/10/14.
 *
 * The font-height fraction mirrors the engine (`_FONT_HEIGHT_FRACTION = 1 / 22`) and the
 * preview (`apps/web-editor/src/editor/captionPreview.ts` `CAPTION_FONT_CQH = 100 / 22`);
 * the parity contract is `captionStyle.ts ↔ captions.py`, and a change to one is a change
 * to all three.
 */
import type { CaptionStyle, Project } from '@framepilot/timeline-schema';
import { captionTrackFontNote } from './font-coverage.js';

/** The engine's caption font height as a fraction of the frame height (`captions.py`). */
export const CAPTION_FONT_HEIGHT_FRACTION = 1 / 22;

/**
 * The largest font-relative value a caption style may carry. The catalog tops out at 0.6;
 * 3 leaves generous room for a deliberately loose chip and still refuses every value a
 * caller who thought in pixels could have meant.
 */
export const MAX_CAPTION_EM_VALUE = 3;

/**
 * The shortest cue a viewer can read — re-exported from the segmenter, which owns it, so
 * the floor `verify_captions` enforces is the floor `caption_the_edit` guarantees. Held
 * here separately, the segmenter never applied it and its own output failed its own
 * verifier (a 0.13 s "Hi,"), looping the agent. Run `df81d58e` hand-placed a 0.10 s cue
 * ("And you"), deleted it, and placed it again.
 */
export { MIN_CAPTION_CUE_SECONDS } from '@framepilot/editor-core';

/**
 * The furthest a shadow may sit from its letters, in font-heights, either way. The catalog's
 * drop shadows sit 0–0.12 away; past half a font-height it is a detached second copy of the
 * line, not a shadow. Run `fb90e58d` sent `offsetY: 2` — two pixels, as CSS writes it — and
 * got a dark copy of every caption two font-heights below it, plus a canvas wide enough to
 * push the text off the frame.
 */
export const MAX_CAPTION_SHADOW_OFFSET = 0.5;

/**
 * The tracking range, in font-heights (CSS `em`). The catalog uses 0.01–0.16. Tight display
 * type goes a little negative, wide spaced-out caps go well past the catalog; below −0.2 the
 * letters run into each other. Runs `0d7d679f` and `fb90e58d` sent `letterSpacing: -0.5` —
 * half a pixel, meant; half of every letter overlapping the next, drawn.
 */
export const MIN_CAPTION_LETTER_SPACING = -0.2;
export const MAX_CAPTION_LETTER_SPACING = 0.6;

/** The sentence every caption-style surface hands the model about units. */
export const CAPTION_STYLE_UNITS =
  'background.radius, background.paddingX, background.paddingY, background.blur, ' +
  'shadow.blur, shadow.offsetX, shadow.offsetY and letterSpacing are FRACTIONS of the font ' +
  'size (em), never pixels — the catalog uses 0.25–0.6 for a chip, and a chip that ' +
  'hugs the text is paddingX 0.4–0.5, paddingY 0.25–0.35, radius 0.2–0.4; a frosted-glass ' +
  'box is background.blur 0.3–0.4 over a low-alpha tint; a drop shadow sits 0–0.12 away ' +
  `(offsets past ${String(MAX_CAPTION_SHADOW_OFFSET)} are refused); letterSpacing is 0.01–0.16 ` +
  `in the catalog and must stay within ${String(MIN_CAPTION_LETTER_SPACING)}–` +
  `${String(MAX_CAPTION_LETTER_SPACING)}. outlineWidth and ` +
  'background.borderWidth are in SIXTEENTHS of the font size: the catalog uses 1–2.5, and 3 ' +
  "is already a heavy stroke. textOpacity is the letters' fill, 0–1 (0 = outline only). " +
  'fontScale multiplies ' +
  'the base size (1/22 of the frame height). xPercent, yPercent and maxWidthPercent are ' +
  `percent of the frame. Chip and blur values above ${String(MAX_CAPTION_EM_VALUE)} are refused.`;

/** What a font-relative field draws, which decides the range it must stay in. */
type EmFieldKind = 'chip' | 'shadow_offset' | 'letter_spacing';

/** One font-relative field of a style, with where it lives and its allowed range. */
interface EmField {
  readonly path: string;
  readonly value: number;
  readonly kind: EmFieldKind;
  readonly min: number;
  readonly max: number;
}

function emFields(style: CaptionStyle | null | undefined): EmField[] {
  if (!style) return [];
  const out: EmField[] = [];
  const { background, shadow } = style;
  const chip = (path: string, value: number): EmField => ({
    path,
    value,
    kind: 'chip',
    min: 0,
    max: MAX_CAPTION_EM_VALUE,
  });
  if (background) {
    for (const key of ['radius', 'paddingX', 'paddingY', 'blur'] as const) {
      const value = background[key];
      if (typeof value === 'number') out.push(chip(`background.${key}`, value));
    }
  }
  if (shadow) {
    if (typeof shadow.blur === 'number') out.push(chip('shadow.blur', shadow.blur));
    for (const key of ['offsetX', 'offsetY'] as const) {
      out.push({
        path: `shadow.${key}`,
        value: shadow[key],
        kind: 'shadow_offset',
        min: -MAX_CAPTION_SHADOW_OFFSET,
        max: MAX_CAPTION_SHADOW_OFFSET,
      });
    }
  }
  if (typeof style.letterSpacing === 'number') {
    out.push({
      path: 'letterSpacing',
      value: style.letterSpacing,
      kind: 'letter_spacing',
      min: MIN_CAPTION_LETTER_SPACING,
      max: MAX_CAPTION_LETTER_SPACING,
    });
  }
  return out;
}

/** The caption font size in pixels for a style on a frame, as the renderer computes it. */
export function captionFontPx(
  style: CaptionStyle | null | undefined,
  resolution: { readonly width: number; readonly height: number },
): number {
  return Math.max(14, Math.floor(resolution.height * CAPTION_FONT_HEIGHT_FRACTION * (style?.fontScale ?? 1)));
}

/** A font-relative value past the ceiling, with what it would render as. */
export interface CaptionEmViolation extends EmField {
  /** The pixels the renderer would draw for it on this frame. */
  readonly px: number;
}

/**
 * Every font-relative field of `style` outside its range: a chip or blur value above
 * {@link MAX_CAPTION_EM_VALUE}, a shadow offset past {@link MAX_CAPTION_SHADOW_OFFSET}, a
 * letterSpacing outside {@link MIN_CAPTION_LETTER_SPACING}–{@link MAX_CAPTION_LETTER_SPACING}.
 *
 * Only the fields the style itself sets are judged: a template's own values are always in
 * range, and a caller who sent none of these has nothing to be wrong about.
 */
export function captionEmViolations(
  style: CaptionStyle | null | undefined,
  resolution: { readonly width: number; readonly height: number },
): CaptionEmViolation[] {
  const fontPx = captionFontPx(style, resolution);
  return emFields(style)
    .filter((field) => field.value > field.max || field.value < field.min)
    .map((field) => ({ ...field, px: Math.round(field.value * fontPx) }));
}

/**
 * What a font-relative value past its range draws on this frame, for a person to read.
 * Split by field because "the chip covers the picture" is false of a shadow offset.
 */
export function captionEmViolationEffect(
  violation: CaptionEmViolation,
  resolution: { readonly width: number; readonly height: number },
): string {
  const px = Math.abs(violation.px);
  switch (violation.kind) {
    case 'shadow_offset':
      return `The shadow is drawn about ${String(px)} px from the letters — a detached second copy of the line, not a drop shadow.`;
    case 'letter_spacing':
      return violation.value < 0
        ? `About ${String(px)} px is taken out between letters, so they run into each other.`
        : `About ${String(px)} px is added between letters, so the words fall apart.`;
    case 'chip':
      return px > resolution.width
        ? `That is wider than the ${String(resolution.width)} px frame itself; the chip covers the picture.`
        : `About ${String(px)} px on this frame.`;
  }
}

/**
 * The refusal for a style whose numbers are in the wrong unit — what was sent, what it
 * would draw, and the range that was meant. One sentence per offending field.
 */
export function captionUnitsRefusal(
  violations: readonly CaptionEmViolation[],
  resolution: { readonly width: number; readonly height: number },
): string {
  const listed = violations
    .map((v) => `${v.path} ${String(v.value)} (≈${String(v.px)} px)`)
    .join(', ');
  const effects = violations.map((v) => captionEmViolationEffect(v, resolution)).join(' ');
  return (
    `${listed}: these are fractions of the font size, not pixels — ${String(violations[0]!.value)} ` +
    `means ${String(violations[0]!.value)} font-heights on this ${String(resolution.width)}×` +
    `${String(resolution.height)} frame. ${effects} ${CAPTION_STYLE_UNITS}`
  );
}

// `resolveCaptionStyle` lives in its own module so `font-coverage.ts` can read it while the
// notes below read font coverage, with no import cycle between the two.
export { resolveCaptionStyle } from './caption-style-resolve.js';

/**
 * Compare caption words the way a reader would: case- and punctuation-insensitive.
 *
 * Combining marks belong to the word. Devanagari spells its vowel signs as marks, and a
 * trim that kept only letters and digits cut a word's FINAL sign: "लूफी" was grounded and
 * stored as the keyword "लूफ" (run `001be135`), a word nobody said.
 */
export const normalizeCaptionWord = (value: string): string =>
  value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

/** Does `tokens` contain `phrase` as a consecutive run? */
export function containsRun(tokens: readonly string[], phrase: readonly string[]): boolean {
  for (let i = 0; i + phrase.length <= tokens.length; i += 1) {
    if (phrase.every((part, offset) => tokens[i + offset] === part)) return true;
  }
  return false;
}

/**
 * What an emphasis pass actually reached, cue by cue.
 *
 * `auto_emphasize_captions` grounds every keyword and then reports a constant sentence
 * ("Set track caption style"), so run `19e20922` called it thirteen times — same
 * keywords, a different accent hex each time — and never learned that the 2nd–13th changed
 * nothing. The number of cues each keyword lands on is what makes a repeat visibly
 * redundant, and it is read from the applied project, so it cannot disagree with what the
 * renderer will accent.
 *
 * It also warns when the accent font (or the track's font) cannot draw the words it is
 * given: an emphasis pass is what decides which words the accent font draws, and a Latin-only
 * accent on Devanagari keywords draws boxes in the export (`font-coverage.ts`).
 *
 * @returns The note, or `''` when the track carries no keyword accent and every font can
 *   draw its words.
 */
export function emphasisCoverageNote(
  project: Project,
  trackId: unknown,
  exportShapesText: boolean,
): string {
  return (
    emphasisCoverage(project, trackId) + captionTrackFontNote(project, trackId, exportShapesText)
  );
}

/** {@link emphasisCoverageNote}'s accent count, without the font warning. */
function emphasisCoverage(project: Project, trackId: unknown): string {
  if (typeof trackId !== 'string') return '';
  const track = project.timeline.tracks.find((candidate) => candidate.id === trackId);
  const keywords = track?.captionStyle?.accent?.keywords ?? [];
  if (track === undefined || keywords.length === 0) return '';
  const cueTokens = track.clips
    .map((clip) => clip.captionCue?.words.map((word) => normalizeCaptionWord(word.word)) ?? [])
    .filter((tokens) => tokens.length > 0);
  if (cueTokens.length === 0) {
    return ' — the track has no cues yet, so the accent reaches nothing; caption_the_edit writes them.';
  }
  const counts = keywords.map((keyword) => {
    const phrase = keyword.split(/\s+/).map(normalizeCaptionWord).filter(Boolean);
    const hits = cueTokens.filter((tokens) => containsRun(tokens, phrase)).length;
    return { keyword, hits };
  });
  const reached = new Set<number>();
  cueTokens.forEach((tokens, index) => {
    if (counts.some(({ keyword }) => containsRun(tokens, keyword.split(/\s+/).map(normalizeCaptionWord).filter(Boolean)))) {
      reached.add(index);
    }
  });
  const missing = counts.filter((c) => c.hits === 0).map((c) => `"${c.keyword}"`);
  return (
    ` — emphasis lands on ${String(reached.size)} of ${String(cueTokens.length)} cues: ` +
    counts.map((c) => `"${c.keyword}" ×${String(c.hits)}`).join(', ') +
    (missing.length > 0
      ? `. ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} in the transcript but on no cue — spoken in a stretch that was cut, or split across two cues; nothing on screen will accent ${missing.length === 1 ? 'it' : 'them'}.` +
        splitPhraseRemedy(counts)
      : '.')
  );
}

/**
 * A restyle that keeps the accent in `keywords` mode but omits the list keeps the list the
 * caption already has.
 *
 * `set_track_caption_style` replaces the whole composition, so a restyle written from the
 * look alone — font, colour, placement, `accent: { mode: 'keywords', fontFamily, color }` —
 * silently erased the words `auto_emphasize_captions` had grounded. Run `1292449c` sent
 * exactly that and told the editor its captions now had "a serif italic accent": no word
 * was accented, and the next turn's frame showed plain sans-serif lines. Run `fb90e58d`
 * dropped and restored the list between two of its restyles. Nobody restyling in keywords
 * mode means "and emphasise nothing"; `mode: 'none'` or `accent: null` says that.
 *
 * @param next - The style being written (as authored).
 * @param current - The accent the caption resolves to now, whose keywords carry over.
 * @returns `next`, with `accent.keywords` filled in when it was omitted and there are some.
 */
export function keepGroundedKeywords<S extends CaptionStyle | null>(
  next: S,
  current: CaptionStyle['accent'] | undefined,
): S {
  const accent = next?.accent;
  if (next === null || accent === undefined || accent.mode !== 'keywords') return next;
  if (accent.keywords !== undefined) return next;
  const keywords = current?.keywords ?? [];
  if (keywords.length === 0) return next;
  return { ...next, accent: { ...accent, keywords: [...keywords] } } as S;
}

/**
 * What a whole-track restyle reached, read from the applied project: the emphasis it
 * carries, and the cues it could NOT restyle because they carry their own style.
 *
 * A cue's own `captionStyle` wins over the track's field by field, so a track restyle
 * leaves those fields alone on those cues — and the result used to say nothing about it.
 * Run `0e12b96e` gave 28 cues their own placement and a dark box, was then asked for "no
 * bg on captions", cleared the box on 8 of them and told the editor to "check the others
 * in the preview".
 *
 * And it warns when a font the restyle chose cannot draw the words it is given — desktop run
 * `001be135` restyled five times trying to make a Latin-only accent font show on Devanagari
 * words, with nothing saying why it never did (`font-coverage.ts`).
 */
export function trackStyleNote(
  project: Project,
  trackId: unknown,
  exportShapesText: boolean,
): string {
  return (
    trackStyleReach(project, trackId) + captionTrackFontNote(project, trackId, exportShapesText)
  );
}

/** {@link trackStyleNote}'s emphasis and override report, without the font warning. */
function trackStyleReach(project: Project, trackId: unknown): string {
  if (typeof trackId !== 'string') return '';
  const track = project.timeline.tracks.find((candidate) => candidate.id === trackId);
  if (track === undefined) return '';
  const accent = track.captionStyle?.accent;
  const emphasis =
    accent?.mode === 'keywords' && (accent.keywords ?? []).length === 0
      ? ' — the accent is in keywords mode but names no keywords, so no word is emphasised; auto_emphasize_captions picks and grounds them.'
      : emphasisCoverage(project, trackId);
  const overridden = track.clips.filter((clip) => clip.captionStyle !== undefined);
  if (overridden.length === 0) return emphasis;
  const fields = [...new Set(overridden.flatMap((clip) => Object.keys(clip.captionStyle ?? {})))]
    .sort()
    .slice(0, 6);
  return (
    `${emphasis} — ${String(overridden.length)} of ${String(track.clips.length)} cues keep their own ` +
    `${fields.join(', ')}, which this track style does not change on them; ` +
    'set_caption_style with captionStyle null returns a cue to the track style.'
  );
}

/**
 * The fix for an emphasis phrase that fell across a cue break, named as a call.
 *
 * Only a multi-word phrase can be split, so only those are listed. Without the remedy
 * spelled out, a real run read "split across two cues", hand-merged the cues itself —
 * which made them stale — re-ran `caption_the_edit`, got the same split back, and looped.
 * `keepTogether` makes the segmenter keep the phrase on one cue, and the accent lives on
 * the track, so the re-run cues pick it up with no second emphasis pass.
 */
function splitPhraseRemedy(counts: readonly { keyword: string; hits: number }[]): string {
  const phrases = counts
    .filter((c) => c.hits === 0 && c.keyword.trim().includes(' '))
    .map((c) => JSON.stringify(c.keyword));
  if (phrases.length === 0) return '';
  return ` If split, re-run caption_the_edit with keepTogether [${phrases.join(', ')}]; the track's accent then reaches ${phrases.length === 1 ? 'it' : 'them'}.`;
}
