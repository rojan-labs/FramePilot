/**
 * The assistant can use the designed text overlay styles, and find out what they look like.
 *
 * `add_text_layer` used to take a size, a colour and a place, and could not pick a typeface or
 * any of the styles the Text panel offers. `style` now writes a style's whole look — the same
 * params the Text panel writes — with every other styling arg overriding its one field, and
 * `discover_text_overlay_styles` names each style with a line derived from its data.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { CAPTION_FONT_CATALOG } from '@framepilot/timeline-schema/caption-fonts';
import {
  TEXT_OVERLAY_STYLE_CATALOG,
  TEXT_OVERLAY_STYLE_CATEGORIES,
  getTextOverlayStyle,
  textOverlayLookParams,
  type TextOverlayLine,
} from '@framepilot/timeline-schema/text-overlay-styles';
import type { Operation } from '@framepilot/editor-core';
import { getTool } from '../tool-registry.js';
import type { ToolContext } from '../tool-context.js';
import {
  overflowingWords,
  typedTitleDrawnWidthPx,
  typedTitleFont,
  typedTitleOf,
} from '../overlay-fit.js';
import { summarizeReadResult } from '../orchestrator.js';
import { describeTextOverlayLook } from '../text-overlay-style-facts.js';

const LANDSCAPE = { width: 1920, height: 1080 };
const PORTRAIT = { width: 1080, height: 1920 };

function project(resolution = LANDSCAPE): Project {
  return parseProject({
    id: 'styles',
    name: 'Text overlay styles',
    version: 1,
    fps: 30,
    resolution,
    assets: [],
    timeline: { tracks: [{ id: 'titles', type: 'overlay', clips: [] }] },
  });
}

function addText(args: Record<string, unknown>, resolution = LANDSCAPE): Operation[] {
  const tool = getTool('add_text_layer');
  if (!tool?.buildOps) throw new Error('add_text_layer is not a mutate tool');
  return tool.buildOps({ trackId: 'titles', text: 'Hi', start: 0, end: 3, ...args }, {
    project: project(resolution),
  } as unknown as ToolContext) as Operation[];
}

function paramsOf(ops: readonly Operation[]): Record<string, unknown> {
  const set = ops.find((op) => op.type === 'set_effect_params');
  if (set?.type !== 'set_effect_params') throw new Error('no set_effect_params op');
  return set.params;
}

function discover(args: Record<string, unknown> = {}): {
  matched: number;
  total: number;
  note?: string;
  styles: { styleId: string; label: string; category: string; useFor: string; look: string }[];
  fontCount?: number;
  fontGroup?: string;
  fontNote?: string;
  fonts?: {
    family: string;
    category: string;
    character: string;
    pairsWith: string[];
    weights: string;
  }[];
} {
  const tool = getTool('discover_text_overlay_styles');
  if (!tool?.read) throw new Error('discover_text_overlay_styles is not a read tool');
  return tool.read(args, { project: project() } as unknown as ToolContext) as ReturnType<
    typeof discover
  >;
}

describe('add_text_layer style', () => {
  it('writes the whole look of the style, exactly as the Text panel does', () => {
    const style = getTextOverlayStyle('heading')!;
    expect(paramsOf(addText({ style: 'heading' }))).toEqual(
      textOverlayLookParams(style.look, style.id),
    );
  });

  it('lets each explicit arg override just the field it names, on every line', () => {
    const style = getTextOverlayStyle('name-tag')!;
    const [name, { color: _roleColour, ...role }] = style.look.typography.lines as [
      TextOverlayLine,
      TextOverlayLine,
    ];
    const params = paramsOf(
      addText({ style: 'name-tag', text: 'Jane Doe', color: '#ff2d55', yPercent: 70 }),
    );
    expect(params).toEqual({
      ...textOverlayLookParams(style.look, style.id),
      color: '#ff2d55',
      yPercent: 70,
      typography: { ...style.look.typography, lines: [name, role] },
    });
  });

  it('refuses a style the catalog does not have, before building anything', () => {
    expect(() => addText({ style: 'glitter-bomb' })).toThrow();
    const schema = getTool('add_text_layer')!.parameters.properties.style as { enum: string[] };
    // The model is shown every catalog id, so it has no reason to invent one.
    expect(schema.enum).toEqual(TEXT_OVERLAY_STYLE_CATALOG.map((s) => s.id));
  });

  it('writes no style fields when no style or styling arg is given', () => {
    expect(addText({}).some((op) => op.type === 'set_effect_params')).toBe(false);
  });
});

describe('add_text_layer typeface', () => {
  it('sets any bundled family and weight', () => {
    const params = paramsOf(addText({ fontFamily: 'Playfair Display', fontWeight: 700 }));
    expect(params).toEqual({ fontFamily: 'Playfair Display', fontWeight: 700 });
  });

  it('refuses a family the renderer does not bundle, and a weight past the CSS range', () => {
    expect(() => addText({ fontFamily: 'Comic Sans MS' })).toThrow();
    expect(() => addText({ fontWeight: 950 })).toThrow();
    const schema = getTool('add_text_layer')!.parameters.properties.fontFamily as {
      enum: string[];
    };
    expect(schema.enum).toEqual(CAPTION_FONT_CATALOG.map((font) => font.family));
  });

  it('holds a family named over a style to the weights that family ships', () => {
    // The heading is Inter 800; Bebas Neue has one weight, and neither renderer invents one.
    const bebas = CAPTION_FONT_CATALOG.find((font) => font.family === 'Bebas Neue')!;
    expect(bebas.maxWeight).toBeLessThan(800);
    const params = paramsOf(addText({ style: 'heading', fontFamily: 'Bebas Neue' }));
    expect(params.fontFamily).toBe('Bebas Neue');
    expect(params.fontWeight).toBe(bebas.maxWeight);
  });
});

describe('add_text_layer fits a styled overlay to the frame', () => {
  it('measures the capitals a capitalising style draws, in its own face', () => {
    const style = getTextOverlayStyle('impact-title')!;
    expect(style.look.typography.textTransform).toBe('uppercase');
    const text = 'unbelievable';
    const font = { fontFamily: style.look.fontFamily, fontWeight: style.look.fontWeight };
    const at = (fontSizePercent: number, words: string) =>
      overflowingWords(
        { text: words, fontSizePercent, boxWidthPercent: style.look.boxWidthPercent, ...font },
        PORTRAIT,
      );
    // The premise: what is DRAWN overflows at the style's size.
    expect(at(style.look.fontSizePercent, text.toUpperCase()).length).toBeGreaterThan(0);

    const params = paramsOf(addText({ style: 'impact-title', text }, PORTRAIT));
    expect(
      overflowingWords(
        {
          text: text.toUpperCase(),
          fontSizePercent: params.fontSizePercent,
          boxWidthPercent: params.boxWidthPercent,
          ...font,
        },
        PORTRAIT,
      ),
    ).toEqual([]);
  });

  it('keeps a widened lower third inside the frame', () => {
    const style = getTextOverlayStyle('name-tag')!;
    const word = 'Unterhaltungselektronik';
    // A size at which the name needs a box wider than twice the style's centre — left where
    // it was, the box would start off the left edge — but one the fit can still widen to.
    // From a small size up: the style's own size may already overflow this long a word.
    let size = 2;
    const needs = (s: number) =>
      overflowingWords(
        {
          text: word,
          fontSizePercent: s,
          boxWidthPercent: style.look.boxWidthPercent,
          fontFamily: style.look.fontFamily,
          fontWeight: style.look.fontWeight,
          // Measured as drawn: the style's typography sends it through the caption rasterizer.
          typography: style.look.typography,
          background: style.look.background,
        },
        PORTRAIT,
      )[0]?.requiredBoxWidthPercent ?? 0;
    while (needs(size) <= 2 * style.look.xPercent + 1) size += 0.1;
    expect(needs(size)).toBeLessThanOrEqual(92);

    const params = paramsOf(
      addText({ style: 'name-tag', text: word, sizePercent: size }, PORTRAIT),
    );
    const box = params.boxWidthPercent as number;
    const x = params.xPercent as number;
    expect(box).toBeGreaterThan(style.look.boxWidthPercent);
    expect(x - box / 2).toBeGreaterThanOrEqual(0);
    expect(x + box / 2).toBeLessThanOrEqual(100);
  });
});

describe('discover_text_overlay_styles', () => {
  it('lists every style with a look line derived from its data', () => {
    const result = discover();
    expect(result.matched).toBe(TEXT_OVERLAY_STYLE_CATALOG.length);
    expect(result.styles.map((s) => s.styleId)).toEqual(
      TEXT_OVERLAY_STYLE_CATALOG.map((s) => s.id),
    );
    const heading = result.styles.find((s) => s.styleId === 'heading')!;
    expect(heading.look).toBe(describeTextOverlayLook(getTextOverlayStyle('heading')!.look));
    expect(heading.look).toMatch(/^Inter 800 #ffffff, 8% high, middle, shadow$/);
  });

  it('names the chip, the outline, the glow and the case where a style has them', () => {
    const look = (id: string) => describeTextOverlayLook(getTextOverlayStyle(id)!.look);
    expect(look('hook')).toContain('#ff2e4d chip');
    expect(look('hook')).toContain('caps');
    expect(look('name-tag')).toContain('bottom-left');
    expect(look('frosted')).toContain('frosted-glass chip');
    expect(look('chrome')).toContain('glow');
    expect(look('seventies')).toContain('outline');
  });

  it('tells the model a lockup needs one line per part, and what each line is', () => {
    const [kicker] = discover({ query: 'kicker-headline' }).styles;
    expect(kicker!.look).toContain('LOCKUP, write 2 lines joined by \\n');
    expect(kicker!.look).toContain(
      '1) Montserrat 600 caps wide tracking #ffd60a 26% of the headline',
    );
    expect(kicker!.look).toContain('2) the headline, in the look above');
    const [heading] = discover({ query: 'subheading' }).styles;
    expect(heading!.look).not.toContain('LOCKUP');
  });

  it('says what each style is for, and finds a style by the words a brief uses (ADR 0202)', () => {
    const result = discover();
    for (const style of result.styles) {
      expect(style.useFor).toBe(getTextOverlayStyle(style.styleId)!.useFor);
    }
    // "documentary" is in no id, label or look line; only what the style is for says it.
    const documentary = discover({ query: 'documentary' }).styles.map((s) => s.styleId);
    expect(documentary).toContain('doc-title');
    expect(documentary).toContain('minimal-lower');
  });

  it('filters by category and by search', () => {
    const lowerThirds = discover({ category: 'lower-thirds' });
    expect(lowerThirds.styles.length).toBeGreaterThan(0);
    expect(lowerThirds.styles.every((s) => s.category === 'lower-thirds')).toBe(true);
    const bebas = discover({ query: 'bebas' });
    expect(bebas.styles.map((s) => s.styleId).sort()).toEqual([
      'big-number',
      'kicker-headline',
      'poster',
    ]);
  });

  it('answers a name searched in the wrong category with where it really is', () => {
    const result = discover({ query: 'poster', category: 'script' });
    expect(result.matched).toBe(0);
    // `poster` itself, plus any style whose purpose says poster ("poster-like").
    expect(result.styles.map((s) => s.styleId)).toContain('poster');
    expect(result.styles.every((s) => s.category !== 'script')).toBe(true);
    expect(result.note).toContain('own category');
  });

  it('refuses a category the catalog does not have', () => {
    expect(() => discover({ category: 'vintage' })).toThrow();
    expect(TEXT_OVERLAY_STYLE_CATEGORIES.map((c) => c.id)).not.toContain('vintage');
  });

  it('reaches the model as a grouped list of ids and looks', () => {
    const note = summarizeReadResult('discover_text_overlay_styles', discover());
    const lines = note.split('\n');
    expect(lines[0]).toContain(`${TEXT_OVERLAY_STYLE_CATALOG.length} of`);
    expect(lines[0]).toContain('add_text_layer `style`');
    expect(note).toContain(
      'basic: heading — a neutral headline for when nothing else fits; clean, modern; has no ' +
        'character (Inter 800 #ffffff, 8% high, middle, shadow)',
    );
    // One line per category, then the pointer to the described typefaces.
    expect(lines).toHaveLength(1 + TEXT_OVERLAY_STYLE_CATEGORIES.length + 1);
    expect(lines.at(-1)).toContain(`${String(CAPTION_FONT_CATALOG.length)} bundled typefaces`);
    expect(lines.at(-1)).toContain('pass fonts');
  });

  it('says so when nothing matches, and falls back on a payload of another shape', () => {
    expect(summarizeReadResult('discover_text_overlay_styles', discover({ query: 'zzz' }))).toMatch(
      /no text overlay style matches "zzz"/,
    );
    expect(summarizeReadResult('discover_text_overlay_styles', { unexpected: true })).toContain(
      'unexpected',
    );
  });
});

describe('discover_text_overlay_styles fonts (ADR 0202)', () => {
  it('lists no typefaces unless asked, and says how many there are', () => {
    const result = discover();
    expect(result.fonts).toBeUndefined();
    expect(result.fontCount).toBe(CAPTION_FONT_CATALOG.length);
  });

  it('answers fonts alone with only the typefaces of that group, each described', () => {
    const result = discover({ fonts: 'serif' });
    expect(result.styles).toBeUndefined();
    const serifs = CAPTION_FONT_CATALOG.filter((font) => font.category === 'serif');
    expect(result.fonts!.map((font) => font.family)).toEqual(serifs.map((font) => font.family));
    const playfair = result.fonts!.find((font) => font.family === 'Playfair Display')!;
    expect(playfair.character).toBe(serifs.find((f) => f.family === 'Playfair Display')!.character);
    expect(playfair.pairsWith.length).toBeGreaterThan(0);
    expect(playfair.weights).toMatch(/^\d{3}–\d{3}$/);
    // A single-weight face says its one weight, not a range.
    const bebas = discover({ fonts: 'display' }).fonts!.find((f) => f.family === 'Bebas Neue')!;
    expect(bebas.weights).toBe('400');
  });

  it('lists every family for "all"', () => {
    expect(discover({ fonts: 'all' }).fonts).toHaveLength(CAPTION_FONT_CATALOG.length);
  });

  it('searches the typefaces by what they are like, beside the styles', () => {
    const result = discover({ fonts: 'all', query: 'wedding' });
    expect(result.styles.map((s) => s.styleId)).toContain('wedding');
    const families = result.fonts!.map((font) => font.family);
    expect(families).toContain('Great Vibes');
    expect(families).not.toContain('Bangers');
  });

  it('answers a font search with no match with the whole group, and says so', () => {
    const result = discover({ fonts: 'mono', query: 'zzz' });
    expect(result.fonts!.map((f) => f.category).every((c) => c === 'mono')).toBe(true);
    expect(result.fonts!.length).toBe(
      CAPTION_FONT_CATALOG.filter((font) => font.category === 'mono').length,
    );
    expect(result.fontNote).toContain('"zzz"');
  });

  it('refuses a font group the catalog does not have', () => {
    expect(() => discover({ fonts: 'gothic' })).toThrow();
  });

  it('reaches the model as typefaces grouped by category with character and pairings', () => {
    const note = summarizeReadResult('discover_text_overlay_styles', discover({ fonts: 'all' }));
    const lines = note.split('\n');
    expect(lines[0]).toContain(`${String(CAPTION_FONT_CATALOG.length)} bundled typefaces`);
    expect(lines[0]).toContain('fontFamily');
    expect(lines).toHaveLength(1 + new Set(CAPTION_FONT_CATALOG.map((f) => f.category)).size);
    const inter = CAPTION_FONT_CATALOG.find((font) => font.family === 'Inter')!;
    expect(note).toContain(
      `Inter 100–900 — ${inter.character} Pairs with ${inter.pairsWith.join(', ')}.`,
    );
  });
});

describe('add_text_layer fits a tracked style as it is drawn (#135)', () => {
  /** Every word's drawn width against the box the params ended with, in the export's pixels. */
  function drawnInsideBox(params: Record<string, unknown>, text: string): void {
    const typed = typedTitleOf(params.typography, params.background)!;
    expect(typed.letterSpacing).toBeGreaterThan(0);
    const font = typedTitleFont(
      { fontFamily: params.fontFamily as string, fontWeight: params.fontWeight as number },
      typed,
    );
    const fontPx = Math.floor((PORTRAIT.height * (params.fontSizePercent as number)) / 100);
    const boxPx = Math.floor((PORTRAIT.width * (params.boxWidthPercent as number)) / 100);
    for (const word of text.toUpperCase().split(' ')) {
      expect(typedTitleDrawnWidthPx(word, fontPx, font, typed), word).toBeLessThanOrEqual(boxPx);
    }
  }

  it('leaves the harness\'s "WEEKEND TRIP" alone where its tracked words fit', () => {
    // The run's call: tracked-caps, sizePercent 4, box 80, on a 1080×1920 frame.
    const params = paramsOf(
      addText({ style: 'tracked-caps', text: 'WEEKEND TRIP', sizePercent: 4 }, PORTRAIT),
    );
    expect(params.fontSizePercent).toBe(4);
    expect(params.boxWidthPercent).toBe(getTextOverlayStyle('tracked-caps')!.look.boxWidthPercent);
    drawnInsideBox(params, 'WEEKEND TRIP');
  });

  it('shrinks a headline whose tracking, not its letters, runs out of the frame', () => {
    // At 7.5 % the untracked "WEEKEND" fits a 92 % box; drawn with 0.24 em between its
    // letters it does not, so before #135 the fit accepted a title the export overflowed.
    const params = paramsOf(
      addText({ style: 'tracked-caps', text: 'weekend trip', sizePercent: 7.5 }, PORTRAIT),
    );
    expect(params.fontSizePercent).toBeLessThan(7.5);
    expect(params.boxWidthPercent).toBeLessThanOrEqual(92);
    drawnInsideBox(params, 'weekend trip');
  });
});
