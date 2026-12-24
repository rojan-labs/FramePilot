/**
 * Script-coverage warnings for the styling tools whose results `trackStyleNote` does not carry:
 * a caption cue override, a re-caption, a new or restyled title. Desktop run `001be135` drew
 * Devanagari in a Latin-only accent font and nothing said why the words never showed.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Project } from '@framepilot/timeline-schema';
import { exportShapingNote, fontCoverageNote, scriptCoverageWarning } from './font-coverage.js';

const caption = (id: string, text: string, captionStyle?: unknown): Clip =>
  ({
    id,
    assetId: '__caption__',
    trackId: 'c',
    start: 0,
    end: 1,
    sourceStart: 0,
    sourceEnd: 1,
    effects: [],
    keyframes: [],
    captionCue: { text, words: [] },
    ...(captionStyle === undefined ? {} : { captionStyle }),
  }) as Clip;

const title = (id: string, start: number, params: Record<string, unknown>): Clip =>
  ({
    id,
    assetId: '__text__',
    trackId: 't',
    start,
    end: start + 2,
    sourceStart: 0,
    sourceEnd: 2,
    effects: [{ id: `${id}__text`, type: 'text', params, keyframes: [] }],
    keyframes: [],
  }) as Clip;

const project = (tracks: unknown[]): Project =>
  ({ fps: 30, timeline: { revision: 1, tracks } }) as unknown as Project;

describe('fontCoverageNote', () => {
  it('warns about a cue override whose font lacks the cue’s script', () => {
    const doc = project([
      {
        id: 'c',
        type: 'caption',
        captionStyle: { fontFamily: 'Poppins' },
        clips: [caption('cue_1', 'लूफी यहाँ', { fontFamily: 'Anton' })],
      },
    ]);
    const note = fontCoverageNote('set_caption_style', doc, { clipId: 'cue_1' }, false);
    expect(note).toContain(
      'the font "Anton" has no Devanagari glyphs, and 2 words it draws in this cue',
    );
    expect(note).toContain('Bundled fonts with Devanagari: Poppins, Teko.');
    expect(fontCoverageNote('set_caption_style', doc, { clipId: 'missing' }, false)).toBe('');
  });

  it('warns after a re-caption when the track’s existing look cannot draw the new words', () => {
    const doc = project([
      {
        id: 'c',
        type: 'caption',
        captionStyle: { fontFamily: 'Bebas Neue' },
        clips: [caption('cue_1', 'Привет мир')],
      },
    ]);
    expect(fontCoverageNote('caption_the_edit', doc, { trackId: 'c' }, false)).toContain(
      'the font "Bebas Neue" has no Cyrillic glyphs',
    );
  });

  it('finds the title add_text_layer placed, on whatever lane it landed', () => {
    const doc = project([
      {
        id: 't',
        type: 'overlay',
        clips: [title('text_t_0', 0, { text: 'Other', fontFamily: 'Anton' })],
      },
      {
        id: 't_2',
        type: 'overlay',
        clips: [title('text_t_2_0', 0, { text: 'שלום עולם', fontFamily: 'Anton' })],
      },
    ]);
    const note = fontCoverageNote('add_text_layer', doc, {
      trackId: 't',
      text: 'שלום עולם',
      start: 0,
      end: 2,
    });
    expect(note).toContain(
      'the font "Anton" has no Hebrew glyphs, and 2 words it draws in this title',
    );
    expect(note).toContain(
      'Bundled fonts with Hebrew: Open Sans, Rubik, Fredoka, Rubik Mono One, Amatic SC.',
    );
  });

  it('reads each lockup line in its own face', () => {
    const doc = project([
      {
        id: 't',
        type: 'overlay',
        clips: [
          title('text_t_0', 0, {
            text: 'KICKER\nलूफी',
            fontFamily: 'Poppins',
            typography: { lines: [{ fontFamily: 'Anton' }, {}] },
          }),
        ],
      },
    ]);
    // The Devanagari line is in Poppins (it has it); the Latin kicker is in Anton (fine).
    expect(fontCoverageNote('set_text_style', doc, { clipId: 'text_t_0' }, false)).not.toContain(
      'WARNING',
    );
    const swapped = project([
      {
        id: 't',
        type: 'overlay',
        clips: [
          title('text_t_0', 0, {
            text: 'KICKER\nलूफी',
            fontFamily: 'Poppins',
            typography: { lines: [{}, { fontFamily: 'Anton' }] },
          }),
        ],
      },
    ]);
    expect(fontCoverageNote('set_text_style', swapped, { clipId: 'text_t_0' }, false)).toContain(
      'the font "Anton" has no Devanagari glyphs, and 1 word it draws in this title is Devanagari ("लूफी")',
    );
  });

  it('answers nothing for other tools, and no font warning for a title with no font named', () => {
    const doc = project([
      { id: 't', type: 'overlay', clips: [title('text_t_0', 0, { text: 'लूफी' })] },
    ]);
    expect(fontCoverageNote('set_text_style', doc, { clipId: 'text_t_0' }, false)).not.toContain(
      'WARNING',
    );
    expect(fontCoverageNote('set_track_caption_style', doc, { trackId: 't' }, false)).toBe('');
    expect(fontCoverageNote('add_clip', doc, null, false)).toBe('');
  });
});

describe('scriptCoverageWarning', () => {
  it('caps a long list of alternatives and points at the catalog', () => {
    const note = scriptCoverageWarning(
      [{ family: 'Bebas Neue', role: 'font', words: ['Привет'] }],
      'here',
    );
    expect(note).toMatch(/Bundled fonts with Cyrillic: (?:[^,]+, ){7}[^,]+, and \d+ more/);
    expect(note).toContain("discover_caption_styles lists each font's scripts");
  });

  it('ignores a family that is not bundled — the style tools refuse those', () => {
    expect(
      scriptCoverageWarning([{ family: 'Comic Sans', role: 'font', words: ['лол'] }], 'x'),
    ).toBe('');
  });
});

describe('text the export cannot shape (issue #172)', () => {
  const hindi = project([
    {
      id: 'c',
      type: 'caption',
      captionStyle: { fontFamily: 'Poppins' },
      clips: [
        { ...caption('cue_1', 'hello'), start: 0 },
        { ...caption('cue_2', 'नमस्ते दोस्तों'), start: 3.25 },
        { ...caption('cue_3', 'क्या होगा'), start: 5 },
      ],
    },
  ]);

  it('says so after a re-caption, with how many cues and where the first one is', () => {
    expect(fontCoverageNote('caption_the_edit', hindi, { trackId: 'c' }, false)).toBe(
      ' — 2 captions use Devanagari (Hindi, Marathi), first at 3.25s: the exported video draws ' +
        'some of those letters separated, misplaced or out of order, whatever the font or ' +
        'style, although the preview shows them correctly.',
    );
  });

  it('says so for one cue and for a text overlay', () => {
    expect(fontCoverageNote('set_caption_style', hindi, { clipId: 'cue_3' }, false)).toContain(
      '1 caption uses Devanagari (Hindi, Marathi), first at 5s',
    );
    const doc = project([
      { id: 't', type: 'overlay', clips: [title('t1', 2, { text: 'مرحبا', fontFamily: 'Rubik' })] },
    ]);
    expect(fontCoverageNote('set_text_style', doc, { clipId: 't1' }, false)).toContain(
      '1 text overlay uses Arabic, first at 2s',
    );
  });

  it('is silent for text the export draws as the preview does', () => {
    expect(fontCoverageNote('set_caption_style', hindi, { clipId: 'cue_1' }, false)).toBe('');
    expect(exportShapingNote([caption('a', 'Привет 你好 안녕 déjà')], false)).toBe('');
  });

  it('is silent where the engine shapes text, and still warns about a font without the script', () => {
    expect(fontCoverageNote('caption_the_edit', hindi, { trackId: 'c' }, true)).toBe('');
    const anton = project([
      { id: 't', type: 'overlay', clips: [title('t1', 2, { text: 'नमस्ते', fontFamily: 'Anton' })] },
    ]);
    const note = fontCoverageNote('set_text_style', anton, { clipId: 't1' }, true);
    expect(note).toContain('the font "Anton" has no Devanagari glyphs');
    expect(note).not.toContain('separated, misplaced');
  });

  it('counts captions and text overlays apart and names every script', () => {
    expect(
      exportShapingNote(
        [caption('a', 'नमस्ते'), title('b', 4, { text: 'नमस्ते' }), title('c', 6, { text: 'שלום' })],
        false,
      ),
    ).toContain(
      '1 caption and 2 text overlays use Devanagari (Hindi, Marathi) and Hebrew, first at 0s',
    );
  });
});
