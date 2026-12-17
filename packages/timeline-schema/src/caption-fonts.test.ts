import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAPTION_FONT_CATALOG,
  CAPTION_FONT_SCRIPTS,
  DEFAULT_CAPTION_FONT_FAMILY,
  captionFontsWithScript,
  captionScriptsIn,
  getCaptionFont,
  type CaptionFontCategory,
} from './caption-fonts.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const engineFontDir = `${root}/engine/python/framepilot_engine/render/fonts`;
const webFontDir = `${root}/apps/web-editor/public/fonts`;

describe('CAPTION_FONT_CATALOG', () => {
  it('ships at least 90 unique families across creative categories', () => {
    expect(CAPTION_FONT_CATALOG.length).toBeGreaterThanOrEqual(90);
    expect(new Set(CAPTION_FONT_CATALOG.map((font) => font.family)).size).toBe(
      CAPTION_FONT_CATALOG.length,
    );
    const categories = new Set<CaptionFontCategory>(
      CAPTION_FONT_CATALOG.map((font) => font.category),
    );
    expect(categories).toEqual(new Set(['sans', 'display', 'serif', 'mono', 'handwritten']));
  });

  it('describes every family, and pairs it only with other bundled families', () => {
    // The AI chooses a face by these words (ADR 0202): a family without them is one it can
    // only pick by name, which is how every title came out in the same face.
    const families = new Set(CAPTION_FONT_CATALOG.map((font) => font.family));
    for (const font of CAPTION_FONT_CATALOG) {
      expect(font.character.trim().length, font.family).toBeGreaterThan(40);
      expect(font.character.length, font.family).toBeLessThanOrEqual(160);
      expect(font.pairsWith.length, font.family).toBeGreaterThanOrEqual(1);
      expect(font.pairsWith.length, font.family).toBeLessThanOrEqual(2);
      for (const partner of font.pairsWith) {
        expect(families.has(partner), `${font.family} pairs with ${partner}`).toBe(true);
        expect(partner, font.family).not.toBe(font.family);
      }
    }
    // Distinct words per face, not one sentence pasted across a category.
    expect(new Set(CAPTION_FONT_CATALOG.map((font) => font.character)).size).toBe(
      CAPTION_FONT_CATALOG.length,
    );
  });

  it('keeps the default and lookup on the canonical catalog', () => {
    expect(getCaptionFont(DEFAULT_CAPTION_FONT_FAMILY)?.family).toBe(DEFAULT_CAPTION_FONT_FAMILY);
    expect(getCaptionFont('not bundled')).toBeUndefined();
  });

  it('mirrors every declared binary into preview and export runtimes', () => {
    for (const font of CAPTION_FONT_CATALOG) {
      for (const file of [font.file, font.boldFile, font.italicFile].filter(
        (value): value is string => value !== undefined,
      )) {
        const engineBytes = readFileSync(`${engineFontDir}/${file}`);
        const webBytes = readFileSync(`${webFontDir}/${file}`);
        expect(engineBytes.byteLength, file).toBeGreaterThan(1_000);
        expect(webBytes.byteLength, file).toBeGreaterThan(1_000);
        // Buffer.equals is an exact byte comparison; used instead of structural
        // `toEqual`, which is prohibitively slow on multi-MB binaries in vitest 3.
        expect(engineBytes.equals(webBytes), file).toBe(true);
      }
    }
  });

  it('ships the licence text for every family next to its files in both runtimes', () => {
    // Bundling a face is redistribution: OFL 1.1 and Apache 2.0 both require the
    // licence to travel with the font, so a family without one must not ship.
    for (const font of CAPTION_FONT_CATALOG) {
      const slug = font.family.replace(/\s+/g, '').toLowerCase();
      for (const dir of [engineFontDir, webFontDir]) {
        const licences = [`${dir}/OFL-${slug}.txt`, `${dir}/Apache-${slug}.txt`].filter((file) =>
          existsSync(file),
        );
        expect(licences, `${font.family} in ${dir}`).toHaveLength(1);
      }
    }
  });

  it('keeps valid weight ranges', () => {
    for (const font of CAPTION_FONT_CATALOG) {
      expect(font.minWeight).toBeGreaterThanOrEqual(100);
      expect(font.maxWeight).toBeLessThanOrEqual(900);
      expect(font.minWeight).toBeLessThanOrEqual(font.maxWeight);
    }
  });
});

describe('committed schema/caption-fonts.json (cross-language contract)', () => {
  // Same gap the effect/transition/caption catalogs had: the generated JSON is
  // what non-TypeScript consumers read, and nothing pinned it to the source it
  // is generated from. A font added here without `schema:generate` would be
  // offered by the editor while the published catalog never listed it.
  it('matches the TS source (run `schema:generate` after editing the font catalog)', () => {
    const committed = JSON.parse(
      readFileSync(`${root}/packages/timeline-schema/schema/caption-fonts.json`, 'utf-8'),
    ) as unknown;
    expect({
      defaultFontFamily: DEFAULT_CAPTION_FONT_FAMILY,
      scripts: CAPTION_FONT_SCRIPTS,
      fonts: CAPTION_FONT_CATALOG,
    }).toEqual(committed);
  });
});

describe('script coverage', () => {
  // The lists are MEASURED from the font files; engine/python/tests/test_caption_font_scripts.py
  // re-measures every family against the committed JSON. These pin what the TS side reads.
  it('lists every family as drawing Latin, in the vocabulary order, without repeats', () => {
    for (const font of CAPTION_FONT_CATALOG) {
      expect(font.scripts[0], font.family).toBe('latin');
      expect([...font.scripts], font.family).toEqual(
        CAPTION_FONT_SCRIPTS.filter((script) => font.scripts.includes(script)),
      );
    }
  });

  it('names the bundled families that can set Hindi — and Bebas Neue is not one', () => {
    // Desktop run 001be135 accented Devanagari words in Bebas Neue: missing-glyph boxes.
    expect(captionFontsWithScript('devanagari')).toEqual(['Poppins', 'Teko']);
    expect(getCaptionFont('Bebas Neue')?.scripts).not.toContain('devanagari');
  });

  it('reads the scripts a text is written in from its letters and marks only', () => {
    expect(captionScriptsIn('अब क्योंकि लूफी यहाँ पे।')).toEqual(['devanagari']);
    expect(captionScriptsIn('Gear 4 — गियर फोर!')).toEqual(['latin', 'devanagari']);
    expect(captionScriptsIn('Łódź, café')).toEqual(['latin', 'latin-ext']);
    expect(captionScriptsIn('Привет, Αθήνα')).toEqual(['cyrillic', 'greek']);
    expect(captionScriptsIn('مرحبا שלום สวัสดี 日本 カタカナ বাংলা')).toEqual([
      'bengali',
      'arabic',
      'hebrew',
      'thai',
      'cjk',
    ]);
    // Digits, punctuation, emoji and a bare danda belong to no script.
    expect(captionScriptsIn('2026 — 1,50,000! 🔥 ।')).toEqual([]);
    // A decomposed accent is still the letter it sits on.
    expect(captionScriptsIn('Cafe\u0301')).toEqual(['latin']);
  });
});
