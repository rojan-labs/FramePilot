import { describe, expect, it } from 'vitest';
import { nextTheme, resolveTheme, THEME_BOOT_SCRIPT, THEME_KEY } from './theme';

describe('resolveTheme', () => {
  it('lets a stored choice win over the system preference', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('falls back to the system preference when nothing valid is stored', () => {
    expect(resolveTheme(null, true)).toBe('dark');
    expect(resolveTheme(undefined, false)).toBe('light');
    expect(resolveTheme('sepia', true)).toBe('dark');
  });
});

describe('nextTheme', () => {
  it('flips between the two themes', () => {
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('light');
  });
});

describe('THEME_BOOT_SCRIPT', () => {
  it('reads the same key the toggle writes', () => {
    expect(THEME_BOOT_SCRIPT).toContain(`'${THEME_KEY}'`);
  });
});
