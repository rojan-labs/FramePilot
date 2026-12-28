/**
 * @framepilot/ai-sdk/graphic-design-facts — what the film's text, shapes, stickers and cut-out
 * edges add up to, measured from the timeline alone.
 *
 * WHY: each graphic is placed by its own call, and nothing told the model what the calls came to.
 * Three recorded skate films set every word in one face, in pure yellow, filling the frame, with
 * marks in five stroke weights and an outline on every cut-out. Each choice was
 * defensible alone; the sum was only visible in the finished film.
 *
 * These are measurements, not verdicts (ADR 0199): nothing here says what good looks like, and
 * nothing here is a check. The lines go to the model only, through `critic.ts#standingFindings`;
 * they never reach the self-check's status or the editor's review card.
 *
 * Overlaps between text overlays and stickers at the frame's edge are left to the critic's own
 * checks (`text_collision`, `element_safe_area`), which already say them.
 */
import { isElementAsset, shapeClipParams, syntheticClipKind } from '@framepilot/editor-core';
import type { Asset, Clip, Project } from '@framepilot/timeline-schema';
import { EDGE_STYLE_EFFECT_TYPE } from '@framepilot/timeline-schema';
import {
  DEFAULT_CAPTION_FONT_FAMILY,
  getCaptionFont,
} from '@framepilot/timeline-schema/caption-fonts';
import {
  PLAIN_TEXT_OVERLAY_TYPOGRAPHY,
  type TextOverlayLine,
  type TextOverlayTypography,
} from '@framepilot/timeline-schema/text-overlay-styles';
import { drawnTextRects, type PixelRect } from './overlay-fit.js';

/** The whole block is re-read on every model call, so it is held to about 150 tokens. */
export const GRAPHIC_FACTS_MAX_CHARS = 600;
/** Past this share of the frame width a word leaves no picture beside it. */
const FILLS_WIDTH_SHARE = 0.85;
/** Past this share of the frame height a word is the shot's subject, not a label on it. */
const FILLS_HEIGHT_SHARE = 0.35;
/** HSV saturation and value from which a colour is at full strength rather than a tint or shade. */
const FULL_STRENGTH = 0.9;
/** How far a hue may sit from a primary and still be called by its name: #ffd400 is 10° off yellow. */
const PRIMARY_HUE_TOLERANCE_DEGREES = 15;
/** Under this much film a rate per minute describes a cut nobody has finished laying out. */
const MIN_SECONDS_FOR_A_RATE = 20;
/** Names listed in one fact before the rest are only counted: a palette, not an inventory. */
const VALUES_LISTED = 6;
/** Both renderers draw letters white when a text overlay names no colour. */
const DEFAULT_TEXT_COLOUR = '#ffffff';
/** The weight both renderers use when a text overlay names none. */
const DEFAULT_TEXT_WEIGHT = 700;
/** `outlineWidth` is stored in sixteenths of the type size. */
const OUTLINE_UNITS_PER_EM = 16;

/** Hue in degrees of each colour a screen makes from one or two channels at full. */
const PRIMARY_HUES: readonly (readonly [name: string, hue: number])[] = [
  ['red', 0],
  ['yellow', 60],
  ['green', 120],
  ['cyan', 180],
  ['blue', 240],
  ['magenta', 300],
  ['red', 360],
];

interface TextFacts {
  readonly families: readonly string[];
  /** The distinct faces the overlay is set in, as {@link faceName} names them. */
  readonly faces: readonly string[];
  readonly colours: readonly string[];
  /** The colour of the overlay's biggest line. */
  readonly mainColour: string;
  /** Outline width as a share of the type size; 0 for none. */
  readonly outline: number;
  readonly boxed: boolean;
  readonly shadowed: boolean;
  readonly fillsFrame: boolean;
  readonly pastMargin: boolean;
}

interface ShapeFacts {
  readonly stroke: number | undefined;
  readonly colours: readonly string[];
}

type Frame = Project['resolution'];

const distinct = <T>(values: readonly T[]): T[] => [...new Set(values)];
const asColour = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.toLowerCase() : undefined;
const decimal = (value: number): string => String(Math.round(value * 10) / 10);
const plural = (count: number, one: string): string =>
  `${String(count)} ${one}${count === 1 ? '' : 's'}`;

function listed(values: readonly string[]): string {
  const rest = values.length - VALUES_LISTED;
  const shown = values.slice(0, VALUES_LISTED).join(', ');
  return rest > 0 ? `${shown} and ${String(rest)} more` : shown;
}

/** The primary a colour is at full strength of (`"yellow"` for `#ffe600`), or `undefined`. */
export function saturatedPrimary(colour: string): string | undefined {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(colour);
  if (match === null) return undefined;
  const [red, green, blue] = match.slice(1).map((channel) => parseInt(channel, 16) / 255) as [
    number,
    number,
    number,
  ];
  const value = Math.max(red, green, blue);
  const spread = value - Math.min(red, green, blue);
  if (value <= FULL_STRENGTH || spread / value <= FULL_STRENGTH) return undefined;
  const sector =
    value === red
      ? (green - blue) / spread
      : value === green
        ? 2 + (blue - red) / spread
        : 4 + (red - green) / spread;
  const hue = (sector * 60 + 360) % 360;
  return PRIMARY_HUES.find(([, at]) => Math.abs(hue - at) <= PRIMARY_HUE_TOLERANCE_DEGREES)?.[0];
}

/** One face by name: `Inter 800`, or just `Anton` for a family with one file and so one weight. */
function faceName(family: string, weight: unknown): string {
  const font = getCaptionFont(family);
  if (font !== undefined && !font.variable) return family;
  const asked = typeof weight === 'number' ? weight : DEFAULT_TEXT_WEIGHT;
  const drawn =
    font === undefined ? asked : Math.min(font.maxWeight, Math.max(font.minWeight, asked));
  return `${family} ${String(drawn)}`;
}

/** The rectangle around everything `rects` cover. */
function boundsOf(rects: readonly PixelRect[]): PixelRect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  };
}

/** Where the letters certainly draw, as set (a scale animation is not followed). */
function extentFacts(
  params: Readonly<Record<string, unknown>>,
  frame: Frame,
  safeMargin: number,
): Pick<TextFacts, 'fillsFrame' | 'pastMargin'> {
  const drawn = drawnTextRects(params, frame);
  if (drawn === undefined) return { fillsFrame: false, pastMargin: false };
  const { x, y, width, height } = boundsOf(drawn.rects);
  const [across, down] = [frame.width * safeMargin, frame.height * safeMargin];
  return {
    fillsFrame:
      width > frame.width * FILLS_WIDTH_SHARE || height > frame.height * FILLS_HEIGHT_SHARE,
    pastMargin:
      x <= across ||
      y <= down ||
      x + width >= frame.width - across ||
      y + height >= frame.height - down,
  };
}

function textFacts(clip: Clip, frame: Frame, safeMargin: number): TextFacts | undefined {
  if (syntheticClipKind(clip.assetId) !== 'text') return undefined;
  const params = clip.effects.find((effect) => effect.type === 'text')?.params;
  if (typeof params?.text !== 'string' || params.text.trim() === '') return undefined;
  const typography =
    (params.typography as TextOverlayTypography | undefined) ?? PLAIN_TEXT_OVERLAY_TYPOGRAPHY;
  const family =
    typeof params.fontFamily === 'string' ? params.fontFamily : DEFAULT_CAPTION_FONT_FAMILY;
  const colour = asColour(params.color) ?? DEFAULT_TEXT_COLOUR;
  const lines = params.text.split('\n').map((_, index): TextOverlayLine => {
    return typography.lines?.[index] ?? {};
  });
  const biggest = lines.reduce((big, line) => ((line.scale ?? 1) > (big.scale ?? 1) ? line : big));
  const families = lines.map((line) => line.fontFamily ?? family);
  return {
    families: distinct(families),
    faces: distinct(
      lines.map((line, index) => faceName(families[index]!, line.fontWeight ?? params.fontWeight)),
    ),
    colours: distinct(lines.map((line) => asColour(line.color) ?? colour)),
    mainColour: asColour(biggest.color) ?? colour,
    outline:
      typography.outlineColor === undefined
        ? 0
        : (typography.outlineWidth ?? 0) / OUTLINE_UNITS_PER_EM,
    boxed:
      asColour(params.background) !== undefined ||
      lines.some((line) => asColour(line.background) !== undefined),
    shadowed: typography.shadow !== undefined || lines.some((line) => Boolean(line.shadow)),
    ...extentFacts(params, frame, safeMargin),
  };
}

function shapeFacts(clip: Clip): ShapeFacts | undefined {
  const params = shapeClipParams(clip);
  if (params === null) return undefined;
  // A rectangle over the whole frame is a tint or a backdrop, not a mark drawn on the picture.
  if (Number(params.width) >= 100 && Number(params.height) >= 100) return undefined;
  const stroke = asColour(params.stroke);
  const colours = [stroke, asColour(params.fill)].filter((value) => value !== undefined);
  return {
    stroke:
      stroke !== undefined && typeof params.strokeWidth === 'number'
        ? params.strokeWidth
        : undefined,
    colours,
  };
}

/** What decides how a clip looks, and not where it sits: a ripple does not make a title new. */
const designOf = (clip: Clip): string =>
  JSON.stringify([clip.assetId, clip.effects, clip.masks ?? []]);

/** The visible clips whose look this run made or changed; every one when `before` is unknown. */
function clipsOfThisRun(project: Project, before: Project | undefined): readonly Clip[] {
  const was = new Map(
    (before?.timeline.tracks ?? []).flatMap((track) =>
      track.clips.map((clip) => [clip.id, clip] as const),
    ),
  );
  return project.timeline.tracks
    .filter((track) => track.hidden !== true)
    .flatMap((track) => track.clips)
    .filter((clip) => {
      const previous = was.get(clip.id);
      return previous === undefined || designOf(previous) !== designOf(clip);
    });
}

function typeFact(texts: readonly TextFacts[]): string | undefined {
  if (texts.length === 0) return undefined;
  const families = distinct(texts.flatMap((text) => text.families));
  const faces = distinct(texts.flatMap((text) => text.faces));
  const overlays = plural(texts.length, 'text overlay');
  if (faces.length === 1) {
    return texts.length === 1
      ? `${overlays}, in ${faces[0]!}`
      : `${overlays}, one face throughout: ${faces[0]!}`;
  }
  if (families.length === 1) {
    return `${overlays}, one family in ${String(faces.length)} weights: ${listed(faces)}`;
  }
  return `${overlays} in ${String(families.length)} font families: ${listed(families)}`;
}

function saturatedTypeFact(texts: readonly TextFacts[]): string | undefined {
  const byPrimary = new Map<string, string[]>();
  for (const { mainColour } of texts) {
    const primary = saturatedPrimary(mainColour);
    if (primary !== undefined) {
      byPrimary.set(primary, [...(byPrimary.get(primary) ?? []), mainColour]);
    }
  }
  if (byPrimary.size === 0) return undefined;
  const named = [...byPrimary].map(
    ([primary, colours]) =>
      `a fully saturated ${primary} (${listed(distinct(colours))}) on ${String(colours.length)} of ${String(texts.length)}`,
  );
  return `the type is ${named.join(', ')}`;
}

function paletteFact(
  texts: readonly TextFacts[],
  shapes: readonly ShapeFacts[],
): string | undefined {
  const colours = distinct([...texts, ...shapes].flatMap((graphic) => graphic.colours));
  if (colours.length < 2) return undefined;
  return `${String(colours.length)} colours across type and shapes: ${listed(colours)}`;
}

function scaleFact(texts: readonly TextFacts[]): string | undefined {
  const filling = texts.filter((text) => text.fillsFrame).length;
  if (filling === 0) return undefined;
  const who =
    filling === texts.length && filling > 1
      ? `all ${String(filling)} text overlays fill`
      : `${String(filling)} of ${String(texts.length)} text overlays ${filling === 1 ? 'fills' : 'fill'}`;
  return `${who} the frame (over ${String(FILLS_WIDTH_SHARE * 100)}% of the width or ${String(FILLS_HEIGHT_SHARE * 100)}% of the height)`;
}

function textEdgeFact(texts: readonly TextFacts[]): string | undefined {
  const outlined = texts.filter((text) => text.outline > 0);
  const widest = Math.max(0, ...outlined.map((text) => text.outline));
  const of = `of ${String(texts.length)}`;
  const boxed = texts.filter((text) => text.boxed).length;
  const shadowed = texts.filter((text) => text.shadowed).length;
  const parts = [
    outlined.length === 0
      ? ''
      : `outline on ${String(outlined.length)} ${of}, up to ${String(Math.round(widest * 100))}% of the type size`,
    boxed === 0 ? '' : `a box on ${String(boxed)} ${of}`,
    shadowed === 0 ? '' : `a shadow on ${String(shadowed)} ${of}`,
  ].filter((part) => part !== '');
  return parts.length === 0 ? undefined : `text edges: ${parts.join(', ')}`;
}

/** Whether a clip's picture is cut out: a mask or background removal that shapes its alpha. */
const isCutOut = (clip: Clip): boolean =>
  (clip.masks ?? []).some((mask) => mask.enabled && mask.target.kind === 'alpha');

function cutOutFact(clips: readonly Clip[]): string | undefined {
  const cutOuts = clips.filter(isCutOut);
  const strokes = cutOuts.map((clip) =>
    clip.effects.filter(
      (effect) => effect.type === EDGE_STYLE_EFFECT_TYPE && effect.params.kind === 'stroke',
    ),
  );
  const outlined = strokes.filter((effects) => effects.length > 0).length;
  if (outlined === 0) return undefined;
  const widths = distinct(strokes.flat().map((effect) => Number(effect.params.widthPx)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const wide = widths.length === 0 ? '' : `, ${listed(widths.map(decimal))} px wide`;
  return `outline on ${String(outlined)} of ${plural(cutOuts.length, 'cut-out')}${wide}`;
}

function perMinute(count: number, seconds: number): string {
  if (seconds < MIN_SECONDS_FOR_A_RATE) return '';
  return ` (${decimal((count * 60) / seconds)} a minute)`;
}

function shapeFact(shapes: readonly ShapeFacts[], seconds: number): string | undefined {
  if (shapes.length === 0) return undefined;
  const strokes = shapes.map((shape) => shape.stroke).filter((width) => width !== undefined);
  const weights = distinct(strokes).sort((a, b) => a - b);
  const drawn = `${plural(shapes.length, 'drawn shape')}${perMinute(shapes.length, seconds)}`;
  if (weights.length === 0) return drawn;
  return `${drawn}, ${plural(weights.length, 'stroke weight')}: ${listed(weights.map(String))}`;
}

/** Every sticker the library holds is a 3D emoji (`ELEMENT_PROVIDERS`), so that is what it is called. */
function stickerFact(
  clips: readonly Clip[],
  assets: readonly Asset[],
  seconds: number,
): string | undefined {
  const library = new Set(assets.filter(isElementAsset).map((asset) => asset.id));
  const count = clips.filter((clip) => library.has(clip.assetId)).length;
  return count === 0
    ? undefined
    : `${plural(count, '3D emoji sticker')}${perMinute(count, seconds)}`;
}

function marginFact(texts: readonly TextFacts[], safeMargin: number): string | undefined {
  const past = texts.filter((text) => text.pastMargin).length;
  if (past === 0) return undefined;
  return `${String(past)} of ${String(texts.length)} text overlays reach the ${String(Math.round(safeMargin * 100))}% safe margin`;
}

const LEAD = 'Graphics as built: ';

/**
 * What the graphics this run made or changed add up to, as one short block.
 *
 * @param project - The working copy as it stands.
 * @param before - The project the run started from; graphics it already had are left out.
 * @param safeMargin - The critic's safe-area inset, as a share of the frame.
 * @returns One line of at most {@link GRAPHIC_FACTS_MAX_CHARS} characters, the least informative
 *   facts dropped first; `undefined` when this run put no graphics on the timeline.
 */
export function graphicDesignFacts(
  project: Project,
  before: Project | undefined,
  safeMargin: number,
): string | undefined {
  const clips = clipsOfThisRun(project, before);
  const texts = clips.flatMap((clip) => textFacts(clip, project.resolution, safeMargin) ?? []);
  const shapes = clips.flatMap((clip) => shapeFacts(clip) ?? []);
  const seconds = Math.max(
    0,
    ...project.timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.end)),
  );
  // Most informative first: the tail is what the size cap drops.
  const facts = [
    typeFact(texts),
    saturatedTypeFact(texts),
    scaleFact(texts),
    textEdgeFact(texts),
    cutOutFact(clips),
    shapeFact(shapes, seconds),
    stickerFact(clips, project.assets, seconds),
    paletteFact(texts, shapes),
    marginFact(texts, safeMargin),
  ].filter((fact) => fact !== undefined);
  if (facts.length === 0) return undefined;
  const block = (): string => `${LEAD}${facts.join('; ')}.`;
  while (facts.length > 1 && block().length > GRAPHIC_FACTS_MAX_CHARS) facts.pop();
  return block();
}
