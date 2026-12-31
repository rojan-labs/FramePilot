import { describe, expect, it } from 'vitest';
import { isNewerVersion, isReleaseVersion } from './version.js';

describe('isReleaseVersion', () => {
  it.each(['1.2.3', '0.1.10', '1.0.0-beta.2'])('accepts %s', (version) => {
    expect(isReleaseVersion(version)).toBe(true);
  });

  it.each(['', 'v1.2.3', '1.2', '1.2.3/../../x', '1.2.3 ', '1.2.3-..'])('refuses %j', (version) => {
    expect(isReleaseVersion(version)).toBe(false);
  });
});

describe('isNewerVersion', () => {
  it.each([
    ['0.1.10', '0.1.9', true],
    ['1.0.0', '0.9.9', true],
    ['1.0.0', '1.0.0', false],
    ['0.9.9', '1.0.0', false],
    ['1.0.0', '1.0.0-beta.2', true],
    ['1.0.0-beta.10', '1.0.0-beta.2', true],
    ['1.0.0-beta.2', '1.0.0', false],
    ['nonsense', '1.0.0', false],
  ])('%s over %s: %s', (candidate, current, expected) => {
    expect(isNewerVersion(candidate, current)).toBe(expected);
  });
});
