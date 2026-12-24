/** Scripts read right to left. */
const RIGHT_TO_LEFT =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
const FIRST_LETTER = /\p{L}/u;

/**
 * The way `text` reads, from its first letter: what the export (`text_shaping.py`) and CSS
 * `unicode-bidi: plaintext` go by. For the places that lay text out without either: a word's
 * karaoke wipe and the canvas.
 *
 * @param text - One word or line.
 */
export function readingDirection(text: string): 'ltr' | 'rtl' {
  const letter = FIRST_LETTER.exec(text)?.[0];
  return letter !== undefined && RIGHT_TO_LEFT.test(letter) ? 'rtl' : 'ltr';
}
