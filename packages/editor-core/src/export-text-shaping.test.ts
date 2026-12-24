/**
 * Which text the export draws wrong (issue #172). The expectations were measured, not assumed:
 * each string was drawn with the engine's basic layout and again with a shaping one, and the
 * glyphs compared (see `export-text-shaping.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Timeline, Track } from '@framepilot/timeline-schema';
import {
  describeUnshapedText,
  unshapedExportText,
  unshapedScriptsIn,
} from './export-text-shaping.js';

describe('unshapedScriptsIn', () => {
  it.each([
    ['a Devanagari conjunct', 'नमस्ते', ['Devanagari (Hindi, Marathi)']],
    ['a Devanagari vowel sign drawn before its letter', 'दिल', ['Devanagari (Hindi, Marathi)']],
    ['the cue of the issue', 'पहुँच गया है। लूफी', ['Devanagari (Hindi, Marathi)']],
    ['Bengali', 'কি বাংলা', ['Bengali']],
    ['Gurmukhi', 'ਕਿ', ['Gurmukhi (Punjabi)']],
    ['Gujarati', 'ક્ષ', ['Gujarati']],
    ['Odia', 'କ୍ଷେ', ['Odia']],
    ['Tamil', 'தொழில்', ['Tamil']],
    ['Telugu', 'క్షి', ['Telugu']],
    ['Kannada', 'ಕ್ಷಿ', ['Kannada']],
    ['Malayalam', 'ക്ഷേ', ['Malayalam']],
    ['Sinhala', 'සිංහල', ['Sinhala']],
    ['Thai with stacked marks', 'ที่นี่', ['Thai']],
    ['Lao with stacked marks', 'ທີ່ນີ້', ['Lao']],
    ['Khmer', 'ខ្មែរ', ['Khmer']],
    ['Burmese', 'မြန်မာ', ['Burmese']],
    ['Tibetan', 'སྐད', ['Tibetan']],
    ['Arabic, whose letters join', 'مرحبا', ['Arabic']],
    ['Arabic with vowel marks, reported once', 'مَرحبا', ['Arabic']],
    ['Hebrew, which runs right to left', 'שלום', ['Hebrew']],
    ['Thaana', 'ދިވެހި', ['Thaana (Dhivehi)']],
    ['Syriac', 'ܫܠܡܐ', ['Syriac']],
    ['Mongolian', 'ᠮᠣᠩ', ['Mongolian']],
    ['a script not in the list, by its marks', 'ꦏꦿ', ['letters with separate accent marks']],
    ['Latin typed with combining accents', 'fiance\u0301', ['letters with separate accent marks']],
    [
      'kana typed with a combining voicing mark',
      'カ\u3099',
      ['letters with separate accent marks'],
    ],
    [
      'Hangul typed as separate jamo',
      '안녕'.normalize('NFD'),
      ['Korean typed as separate letters'],
    ],
  ])('reports %s', (_name, text, expected) => {
    expect(unshapedScriptsIn(text)).toEqual(expected);
  });

  it.each([
    ['English', 'office first fly 12:30'],
    ['precomposed accents', 'fiancé déjà vu'],
    ['Vietnamese', 'Tiếng Việt'],
    ['Turkish', 'İstanbul ığdır'],
    ['Cyrillic', 'Привет, ёжик и йод'],
    ['Greek', 'Καλημέρα'],
    ['Armenian and Georgian', 'Բարեւ გამარჯობა'],
    ['Chinese', '你好世界'],
    ['Japanese', 'こんにちはガギ'],
    ['Hangul syllables', '안녕하세요'],
    ['a Han character with a variation selector', '葛\u{e0100}城'],
    ['emoji, keycaps and flags', '❤\ufe0f 1\ufe0f\u20e3 👩‍🚀 🇮🇳'],
    ['Devanagari letters alone', 'कमल'],
    ['Devanagari with only vowel signs that follow their letter', 'वो आ गया'],
    ['Thai letters alone', 'กขค'],
    ['Devanagari digits and the danda', '१२३।'],
    ['nothing', ''],
  ])('leaves %s alone', (_name, text) => {
    expect(unshapedScriptsIn(text)).toEqual([]);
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
