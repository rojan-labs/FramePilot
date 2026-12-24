/**
 * The typewriter reveal of a text overlay (schema v28, #152), against the hand-written vectors
 * the engine's twin (`engine/python/tests/test_text_reveal.py`) is held to as well.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  revealedCharacters,
  revealedPrefix,
  textRevealCharacters,
  textRevealOf,
} from './text-reveal.js';

interface Vectors {
  readonly characters: readonly { readonly text: string; readonly characters: string[] }[];
  readonly counts: readonly {
    readonly id: string;
    readonly text: string;
    readonly durationSeconds: number;
    readonly clipSeconds: number;
    readonly local: number;
    readonly shown: number | null;
  }[];
  readonly prefixes: readonly {
    readonly text: string;
    readonly count: number;
    readonly prefix: string;
    readonly used: number;
  }[];
  readonly malformed: readonly unknown[];
}

const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../tests/fixtures/text-reveal/vectors.json', import.meta.url),
    'utf8',
  ),
) as Vectors;

describe('text reveal', () => {
  it.each(VECTORS.characters)('reads the characters of $text', ({ text, characters }) => {
    expect(textRevealCharacters(text)).toEqual(characters);
  });

  it.each(VECTORS.counts)('$id', ({ text, durationSeconds, clipSeconds, local, shown }) => {
    const params = { reveal: { kind: 'typewriter', durationSeconds } };
    expect(revealedCharacters(text, params, local, clipSeconds)).toBe(shown);
  });

  it.each(VECTORS.prefixes)('cuts $text after $count', ({ text, count, prefix, used }) => {
    expect(revealedPrefix(text, count)).toEqual({ prefix, used });
  });

  it.each(VECTORS.malformed.map((reveal) => ({ reveal })))(
    'draws the text plainly for the malformed reveal $reveal',
    ({ reveal }) => {
      expect(textRevealOf({ reveal })).toBeNull();
      expect(revealedCharacters('abc', { reveal }, 0, 4)).toBeNull();
    },
  );

  it('shows text without a reveal whole from its first instant', () => {
    expect(revealedCharacters('abc', {}, 0, 4)).toBeNull();
  });
});
