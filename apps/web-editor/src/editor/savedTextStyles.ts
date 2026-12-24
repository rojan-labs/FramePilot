/**
 * The creator's own text styles: a look saved from a text overlay, kept per user.
 *
 * They sit beside the editor's other preferences, never in the project file: a style is the
 * creator's, and follows them from project to project. What a project holds is the look itself,
 * written into the overlay's params, so a project opens the same on a machine without the style.
 */
import {
  parseTextOverlayTypography,
  type TextOverlayLook,
} from '@framepilot/timeline-schema/text-overlay-styles';
import {
  TEXT_ALIGNMENTS,
  type AppliableTextStyle,
  type TextOverlayParams,
} from './patch-builders.js';
import { readViewPreference } from './useViewPreference.js';

/** The view-preference key the saved styles live under. */
export const SAVED_TEXT_STYLES_KEY = 'textSavedStyles';
export const MAX_SAVED_TEXT_STYLES = 48;
export const MAX_SAVED_TEXT_STYLE_NAME = 40;

const MAX_SAMPLE_CHARS = 120;
/** Keeps a saved id from ever naming a catalog style. */
const ID_PREFIX = 'saved-';

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function coerceLook(raw: unknown): TextOverlayLook | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const look = raw as Record<string, unknown>;
  const { fontFamily, fontWeight, color, fontSizePercent, boxWidthPercent } = look;
  const { xPercent, yPercent, background } = look;
  const align = TEXT_ALIGNMENTS.find((known) => known === look.align);
  const typography = parseTextOverlayTypography(look.typography);
  if (!isText(fontFamily) || !isText(color) || !align || !typography) return undefined;
  if (!isNumber(fontWeight) || !isNumber(fontSizePercent) || !isNumber(boxWidthPercent)) {
    return undefined;
  }
  if (!isNumber(xPercent) || !isNumber(yPercent)) return undefined;
  if (background !== null && !isText(background)) return undefined;
  return {
    fontFamily,
    fontWeight,
    color,
    fontSizePercent,
    align,
    boxWidthPercent,
    xPercent,
    yPercent,
    background,
    typography,
  };
}

function coerceStyle(raw: unknown): AppliableTextStyle | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { id, label, sampleText, look: rawLook } = raw as Record<string, unknown>;
  const look = coerceLook(rawLook);
  if (!isText(id) || !id.startsWith(ID_PREFIX) || !isText(label) || !isText(sampleText) || !look) {
    return undefined;
  }
  return { id, label, sampleText, look };
}

/** The valid styles in a stored value: one damaged entry never costs the creator the rest. */
export function coerceSavedTextStyles(raw: unknown): readonly AppliableTextStyle[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .map(coerceStyle)
    .filter((style): style is AppliableTextStyle => style !== undefined)
    .slice(0, MAX_SAVED_TEXT_STYLES);
}

/** The saved style a drag payload names, read from the store the Text panel writes. */
export function savedTextStyle(id: string): AppliableTextStyle | undefined {
  return readViewPreference(SAVED_TEXT_STYLES_KEY, coerceSavedTextStyles)?.find(
    (style) => style.id === id,
  );
}

/** A new style holding a text overlay's current look, under the first free "Style N" name. */
export function textStyleFromOverlay(
  params: TextOverlayParams,
  saved: readonly AppliableTextStyle[],
): AppliableTextStyle {
  const names = new Set(saved.map((style) => style.label));
  let number = saved.length + 1;
  while (names.has(`Style ${String(number)}`)) number += 1;
  return {
    id: `${ID_PREFIX}${crypto.randomUUID()}`,
    label: `Style ${String(number)}`,
    sampleText: params.text.trim().slice(0, MAX_SAMPLE_CHARS) || 'Your text',
    look: {
      fontFamily: params.fontFamily,
      fontWeight: params.fontWeight,
      color: params.color,
      fontSizePercent: params.fontSizePercent,
      align: params.align,
      boxWidthPercent: params.boxWidthPercent,
      xPercent: params.xPercent,
      yPercent: params.yPercent,
      background: params.background,
      typography: params.typography ?? {},
    },
  };
}
