/**
 * Site-constant tests. These pin the one thing that has actually broken a deploy: an
 * environment variable that is present but empty.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The module reads env at import time, so each case needs a fresh import. */
async function loadWithEnv(value: string | undefined) {
  vi.resetModules();
  if (value === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = value;
  return import('./site');
}

describe('SITE_URL', () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.NEXT_PUBLIC_SITE_URL;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = saved;
    vi.resetModules();
  });

  it('uses the configured origin', async () => {
    const { SITE_URL } = await loadWithEnv('https://staging.framepilot.app');
    expect(SITE_URL).toBe('https://staging.framepilot.app');
  });

  it('drops a trailing slash so joined paths never double up', async () => {
    const { SITE_URL } = await loadWithEnv('https://framepilot.app/');
    expect(SITE_URL).toBe('https://framepilot.app');
  });

  it('falls back when the variable is unset', async () => {
    const { SITE_URL } = await loadWithEnv(undefined);
    expect(SITE_URL).toBe('https://framepilot.rojanacharya.com');
  });

  // A GitHub Actions `env:` entry fed from an unset repository variable arrives as '', not
  // undefined. With `??` that produced an empty origin, `new URL('')` threw while Next collected
  // page metadata, and the whole static export failed instead of falling back.
  it('falls back when the variable is set but empty', async () => {
    const { SITE_URL } = await loadWithEnv('');
    expect(SITE_URL).toBe('https://framepilot.rojanacharya.com');
    expect(() => new URL(SITE_URL)).not.toThrow();
  });

  it('falls back when the variable is only whitespace', async () => {
    const { SITE_URL } = await loadWithEnv('   ');
    expect(SITE_URL).toBe('https://framepilot.rojanacharya.com');
  });
});
