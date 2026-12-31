import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { publicAsset } from './public-asset.js';

const SOURCE_ROOT = join(import.meta.dirname, '.');
const PUBLIC_ROOT = join(import.meta.dirname, '..', 'public');

/** Every non-test script under `src`. */
function scripts(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return scripts(full);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [full] : [];
  });
}

describe('publicAsset', () => {
  it("resolves against the build's base, which is relative in the app", () => {
    expect(publicAsset('logo.png')).toBe(`${import.meta.env.BASE_URL}logo.png`);
  });

  it('no script names a public file by an absolute path', () => {
    // The installed app loads index.html from disk, where "/logo.png" is the root of the drive.
    const names = readdirSync(PUBLIC_ROOT).map((name) => name.replace(/[.]/gu, '[.]'));
    const absolute = new RegExp(`['"\`(]/(?:${names.join('|')})(?:[/'"\`)]|$)`, 'u');
    const offenders = scripts(SOURCE_ROOT).filter((file) =>
      readFileSync(file, 'utf-8')
        .split('\n')
        .some((line) => absolute.test(line) && !/^\s*(?:\*|\/\/)/u.test(line)),
    );
    expect(offenders).toEqual([]);
  });
});
