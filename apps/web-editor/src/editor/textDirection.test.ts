import { describe, expect, it } from 'vitest';
import { readingDirection } from './textDirection.js';

describe('readingDirection', () => {
  it.each([
    ['مرحبا', 'rtl'],
    ['«שלום»', 'rtl'],
    ['2024 مرحبا', 'rtl'],
    ['iPhone مرحبا', 'ltr'],
    ['नमस्ते', 'ltr'],
    ['2024', 'ltr'],
    ['', 'ltr'],
  ])('reads %j %s', (text, direction) => {
    expect(readingDirection(text)).toBe(direction);
  });
});
