/**
 * Where a caption breaks, on a real interview (eight headless agent runs, 2026-12-24).
 *
 * `caption_the_edit` shipped "And then at that | point, they approached", a cue reading only
 * "and", and "that was super / exciting just". Each fixture is the transcript's own word
 * timing, in source seconds, for the stretch that produced one of those.
 */
import { describe, expect, it } from 'vitest';
import type { TranscriptWord } from '@framepilot/timeline-schema';
import {
  captionSegmentConfig,
  enforceReadingSpeed,
  layoutLines,
  segmentCaptions,
} from './segment.js';

type Timed = readonly [word: string, start: number, end: number];
const real = (timed: readonly Timed[]): TranscriptWord[] =>
  timed.map(([word, start, end]) => ({ word, start, end }));

/** "when the crew first flipped the vehicle over … with humans involved" */
const FLIPPED = real([
  ['when', 135.38, 135.56],
  ['the', 135.56, 135.76],
  ['crew', 135.76, 136.08],
  ['first', 136.08, 136.52],
  ['flipped', 136.62, 136.74],
  ['the', 136.74, 136.96],
  ['vehicle', 136.96, 137.3],
  ['over', 137.3, 137.56],
  ['and', 137.56, 137.66],
  ['then', 137.66, 138.1],
  ['we', 138.12, 138.56],
  ['acquired', 138.72, 138.94],
  ['the', 138.94, 139.16],
  ['ICPS', 139.16, 139.64],
  ['and', 139.64, 139.78],
  ['the', 139.78, 139.98],
  ['docking', 139.98, 140.34],
  ['camera', 140.34, 140.56],
  ['view,', 140.56, 140.68],
  ['that', 140.74, 140.92],
  ['was', 140.92, 141.3],
  ['super', 141.3, 141.68],
  ['exciting', 141.68, 141.9],
  ['just', 141.9, 142.1],
  ['to', 142.1, 142.36],
  ['see', 142.36, 142.46],
  ['it', 142.46, 142.9],
  ['in', 143.3, 143.74],
  ['real', 143.74, 143.94],
  ['life', 143.94, 144.08],
  ['for', 144.08, 144.16],
  ['the', 144.16, 144.4],
  ['first', 144.4, 144.8],
  ['time', 144.8, 145.24],
  ['on', 145.5, 145.94],
  ['orbit', 146.02, 146.18],
  ['with', 146.18, 146.44],
  ['humans', 146.44, 146.88],
  ['involved', 146.9, 147.34],
]);

/** "And then at that point, they approached … with our docking camera" */
const AT_THAT_POINT = real([
  ['And', 57.16, 57.26],
  ['then', 57.26, 57.38],
  ['at', 57.38, 57.5],
  ['that', 57.5, 57.68],
  ['point,', 57.68, 57.78],
  ['they', 57.88, 58.26],
  ['approached', 58.26, 58.5],
  ['into', 58.5, 58.94],
  ['10', 58.94, 59.2],
  ['meters', 59.2, 59.38],
  ['from', 59.38, 59.48],
  ['the', 59.48, 59.66],
  ['ICPS', 59.66, 60.26],
  ['and', 60.26, 60.7],
  ['used', 61.26, 61.56],
  ['the', 61.56, 62],
  ['hand', 62.04, 62.48],
  ['controllers,', 62.48, 62.62],
  ['the', 62.68, 62.94],
  ['translational', 62.94, 63.34],
  ['hand', 63.34, 63.6],
  ['controller', 63.6, 63.74],
  ['and', 63.74, 64.1],
  ['rotational', 64.1, 64.26],
  ['hand', 64.26, 64.54],
  ['controller', 64.54, 64.74],
  ['on', 64.74, 64.84],
  ['the', 64.84, 65.2],
  ['vehicle', 65.2, 65.58],
  ['along', 65.58, 65.76],
  ['with', 65.76, 65.92],
  ['our', 65.92, 66.18],
  ['docking', 66.18, 66.64],
  ['camera', 66.64, 67.08],
]);

/** "The MER as a whole got really excited … our Super Bowl yesterday. And" */
const SUPER_BOWL = real([
  ['The', 156.1, 156.28],
  ['MER', 156.28, 156.42],
  ['as', 156.42, 156.5],
  ['a', 156.5, 156.72],
  ['whole', 156.72, 157.1],
  ['got', 157.1, 157.36],
  ['really', 157.36, 157.76],
  ['excited,', 157.76, 157.88],
  ['but', 157.94, 158.04],
  ['we', 158.04, 158.18],
  ['were', 158.18, 158.62],
  ['hyper', 158.8, 159.1],
  ['focused', 159.1, 159.28],
  ['on', 159.28, 159.4],
  ['our', 159.4, 159.78],
  ['console', 159.78, 160.04],
  ['just', 160.04, 160.26],
  ['because', 160.26, 160.42],
  ["it's", 160.42, 160.86],
  ['kind', 160.86, 160.94],
  ['of', 160.94, 161.08],
  ['like', 161.08, 161.42],
  ['it', 161.42, 161.54],
  ['was', 161.54, 161.7],
  ['our,', 161.7, 161.76],
  ['you', 162, 162.02],
  ['know,', 162.02, 162.18],
  ['our', 162.18, 162.42],
  ['Super', 162.42, 162.64],
  ['Bowl', 162.64, 163.08],
  ['yesterday.', 163.32, 163.68],
  ['And', 163.68, 163.86],
]);

/** "after doing just countless hours of simulation … was really awesome." */
const COUNTLESS_HOURS = real([
  ['after', 147.62, 148.04],
  ['doing', 148.04, 148.24],
  ['just', 148.24, 148.52],
  ['countless', 148.52, 148.78],
  ['hours', 148.78, 148.98],
  ['of', 148.98, 149.42],
  ['simulation', 149.48, 149.84],
  ['and', 149.84, 150.26],
  ['analysis', 150.26, 150.52],
  ['on', 150.52, 150.68],
  ['that', 150.68, 150.92],
  ['same', 150.92, 151.18],
  ['exact', 151.18, 151.6],
  ['scenario', 151.6, 151.86],
  ['to', 151.86, 152.06],
  ['see', 152.06, 152.16],
  ['it', 152.16, 152.38],
  ['for', 152.38, 152.54],
  ['real', 152.54, 152.68],
  ['for', 152.68, 152.78],
  ['the', 152.78, 152.98],
  ['first', 152.98, 153.18],
  ['time', 153.18, 153.4],
  ['was', 153.4, 153.8],
  ['really', 153.8, 154.08],
  ['awesome.', 154.08, 154.52],
]);

const FPS = 30;
const SHORT_FORM = captionSegmentConfig('short-form');
const flat = (text: string): string => text.replace(/\n/g, ' ');
const cues = (words: readonly TranscriptWord[], until?: number): string[] =>
  segmentCaptions(words, SHORT_FORM, FPS, until).map((cue) => flat(cue.text));

/** Evenly spoken words with no pause between them, so only the wording decides. */
const even = (text: string, wordSeconds = 0.3): TranscriptWord[] =>
  text.split(' ').map((word, index) => ({
    word,
    start: +(index * wordSeconds).toFixed(4),
    end: +((index + 1) * wordSeconds).toFixed(4),
  }));

describe('cue breaks fall where the phrase does', () => {
  it('never splits a dense clause one word before its comma', () => {
    const texts = cues(AT_THAT_POINT);
    expect(texts[0]).toBe('And then at that point,');
    expect(texts).not.toContain('And then at that');
  });

  it('carries a conjunction said before a pause into the clause it opens', () => {
    const texts = cues(AT_THAT_POINT);
    expect(texts).not.toContain('and');
    expect(texts.some((text) => text.endsWith('from the ICPS'))).toBe(true);
    expect(texts).toContain('and used the hand controllers,');
  });

  it('looks ahead, so no phrase is cut to fill the cue before it', () => {
    const texts = cues(FLIPPED);
    expect(texts).toContain('and then we acquired the ICPS');
    expect(texts.some((text) => text.includes('for the first time'))).toBe(true);
    for (const text of texts) {
      expect(text).not.toMatch(/ (just|then|and|the)$/);
      expect(text).toMatch(/ /);
    }
  });

  it('leaves no one-word cue at the end of a sentence', () => {
    const texts = cues(COUNTLESS_HOURS);
    expect(texts).not.toContain('awesome.');
    expect(texts[texts.length - 1]).toMatch(/really awesome\.$/);
  });

  it('does not end a cue on a contraction or a subject that opens the next words', () => {
    const texts = cues(even("our main job is we're the engineering backroom support"));
    for (const text of texts) expect(text).not.toMatch(/ (we're|is|the)$/);
  });

  it.each([
    ['they gave us a lot of great feedback on it', / (lot|of)$/],
    ['we are flying the crew on Artemis 3 for the first landing', / Artemis$/],
    ['we need you to try it because it does work', / (because|it does|you to)$/],
  ])('keeps the words that belong together together: %s', (text, torn) => {
    for (const cue of cues(even(text)).slice(0, -1)) expect(cue).not.toMatch(torn);
  });

  it('never lets a cue outgrow what verify_captions accepts to avoid a stranded word', () => {
    // Every break inside these 15 words strands one, so running one word past the preset's
    // 14 would be the cheapest answer; the verifier would then report the cue as too dense.
    const words = even(`${'to '.repeat(14)}go`, 0.25);
    for (const cue of segmentCaptions(words, captionSegmentConfig('subtitle'), FPS)) {
      expect(cue.words.length).toBeLessThanOrEqual(14);
    }
  });

  it('lets a cue end on a particle when a conjunction follows it', () => {
    // "over" governs nothing here: "flipped it over" is complete.
    expect(cues(even('they flipped the vehicle over and then we saw it all'))[0]).toBe(
      'they flipped the vehicle over',
    );
  });
});

describe('a cue never joins two sentences', () => {
  it('holds a stray opening word as its own cue instead of joining it to the last sentence', () => {
    // The cut lands 0.2 s after "And" starts, under the 0.25 s floor a cue needs.
    const last = SUPER_BOWL[SUPER_BOWL.length - 1]!;
    const segmented = segmentCaptions(SUPER_BOWL, SHORT_FORM, FPS, last.start + 0.2);
    const texts = segmented.map((cue) => flat(cue.text));
    expect(texts[texts.length - 2]).toMatch(/our Super Bowl yesterday\.$/);
    expect(texts[texts.length - 1]).toBe('And');
    const held = segmented[segmented.length - 1]!;
    expect(held.end - held.start).toBeGreaterThanOrEqual(0.25 - 1e-6);
  });
});

describe('the reading-speed split', () => {
  it('keeps a dense cue whole when the second half could not be held', () => {
    // "camera view," alone was on screen for 0.4 s before the next cue replaced it.
    const start = FLIPPED.findIndex((word, index) => {
      return word.word === 'and' && FLIPPED[index + 1]?.word === 'the';
    });
    const view = FLIPPED.slice(start, start + 5);
    const next = FLIPPED.slice(start + 5, start + 10);
    expect(view.map((w) => w.word).join(' ')).toBe('and the docking camera view,');
    expect(enforceReadingSpeed([view, next], SHORT_FORM)[0]).toEqual(view);
  });
});

describe('line breaks inside a cue follow the same preferences', () => {
  it.each([
    ['that was super exciting just to see', /^that was super exciting\njust to see$/],
    ['and flipped the vehicle over again', /^and flipped\nthe vehicle over again$/],
    ['for the first time was really awesome', /^for the first time\nwas really awesome$/],
    ['to face back towards the ICPS', /^to face back\ntowards the ICPS$/],
    ["because it's kind of like it was", /^because it's\nkind of like it was$/],
  ])('%s', (text, expected) => {
    expect(layoutLines(even(text), SHORT_FORM)).toMatch(expected);
  });

  it('avoids a last line of one short word', () => {
    expect(layoutLines(even('everybody wanted to finally see it'), SHORT_FORM)).not.toMatch(
      /\nit$/,
    );
  });
});

describe('text the English word lists say nothing about', () => {
  it('breaks Hindi at its punctuation and pauses, never on an English rule', () => {
    const words = real([
      ['आज', 0, 0.3],
      ['हम', 0.3, 0.6],
      ['बाज़ार', 0.6, 1.0],
      ['गए,', 1.0, 1.4],
      ['वहाँ', 1.5, 1.8],
      ['बहुत', 1.8, 2.2],
      ['भीड़', 2.2, 2.6],
      ['थी।', 2.6, 3.0],
    ]);
    expect(cues(words)).toEqual(['आज हम बाज़ार गए,', 'वहाँ बहुत भीड़ थी।']);
  });
});
