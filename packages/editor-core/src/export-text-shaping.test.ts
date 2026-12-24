/**
 * Which text has to be shaped, and is drawn wrong where it is not (issue #172). The expectations were measured, not assumed:
 * each string was drawn with the engine's basic layout and again with a shaping one, and the
 * glyphs compared (see `export-text-shaping.ts`).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Clip, Timeline, Track } from '@framepilot/timeline-schema';
import {
  describeUnshapedText,
  unshapedExportText,
  unshapedScriptsIn,
} from './export-text-shaping.js';

/** Shared with the engine, which shapes exactly this text (`test_text_shaping.py`). */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../tests/fixtures/text-shaping/vectors.json', import.meta.url),
    'utf8',
  ),
) as { readonly cases: readonly { name: string; text: string; scripts: readonly string[] }[] };

describe('unshapedScriptsIn', () => {
  it.each(VECTORS.cases)('reads $name', ({ text, scripts }) => {
    expect(unshapedScriptsIn(text)).toEqual(scripts);
  });

  it('names every affected script once, in a mixed line', () => {
    expect(unshapedScriptsIn('नमस्ते مرحبا hello नमस्ते')).toEqual([
      'Devanagari (Hindi, Marathi)',
      'Arabic',
    ]);
  });

  it('does not take a neighbouring script’s mark for an accent on a Latin letter', () => {
    expect(unshapedScriptsIn('aبَ')).toEqual(['Arabic']);
  });
});

const caption = (id: string, start: number, text?: string): Clip =>
  ({
    id,
    assetId: '__caption__',
    start,
    end: start + 1,
    effects: [],
    keyframes: [],
    ...(text === undefined ? {} : { captionCue: { text, words: [] } }),
  }) as unknown as Clip;

const overlay = (id: string, start: number, text: string): Clip =>
  ({
    id,
    assetId: '__text__',
    start,
    end: start + 1,
    effects: [{ id: `${id}_t`, type: 'text', params: { text }, keyframes: [] }],
    keyframes: [],
  }) as unknown as Clip;

const timeline = (...tracks: Partial<Track>[]): Timeline => ({ tracks }) as unknown as Timeline;

describe('unshapedExportText', () => {
  it('lists affected captions and text overlays in time order', () => {
    expect(
      unshapedExportText(
        timeline(
          {
            id: 'c',
            type: 'caption',
            clips: [caption('late', 9, 'नमस्ते'), caption('ok', 1, 'hello'), caption('old', 2)],
          },
          { id: 't', type: 'overlay', clips: [overlay('title', 4, 'مرحبا')] },
        ),
      ),
    ).toEqual([
      { kind: 'text', clipId: 'title', start: 4, scripts: ['Arabic'] },
      { kind: 'caption', clipId: 'late', start: 9, scripts: ['Devanagari (Hindi, Marathi)'] },
    ]);
  });

  it('skips hidden tracks, which are not exported', () => {
    expect(
      unshapedExportText(
        timeline({ id: 'c', type: 'caption', hidden: true, clips: [caption('a', 0, 'नमस्ते')] }),
      ),
    ).toEqual([]);
  });
});

describe('describeUnshapedText', () => {
  it('counts captions and text overlays apart and lists each script once', () => {
    const item = (kind: 'caption' | 'text', ...scripts: string[]) => ({
      kind,
      clipId: 'x',
      start: 0,
      scripts,
    });
    expect(describeUnshapedText([item('caption', 'Thai')])).toBe('1 caption uses Thai');
    expect(
      describeUnshapedText([
        item('caption', 'Thai'),
        item('caption', 'Thai', 'Arabic'),
        item('text', 'Hebrew'),
      ]),
    ).toBe('2 captions and 1 text overlay use Thai, Arabic and Hebrew');
  });
});
