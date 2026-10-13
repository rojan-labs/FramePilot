import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloneTree, clonePackStore, resolvePackStoreSource } from './harness-clone.js';

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'harness-clone-'));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A store shaped like the app's: index, one pack with an executable and an outward link. */
function makeStore(): { store: string; interpreter: string } {
  const store = path.join(scratch, 'capability-packs');
  const install = path.join(store, 'packs/framepilot.tracking-lite/1.0.0/r/darwin-arm64/a');
  mkdirSync(path.join(install, 'bin'), { recursive: true });
  writeFileSync(path.join(store, 'index.json'), '{"schemaVersion":1,"records":[]}\n');
  writeFileSync(path.join(install, 'bin/worker'), '#!/bin/sh\n', { mode: 0o755 });
  const interpreter = path.join(scratch, 'elsewhere/python3.13');
  mkdirSync(path.dirname(interpreter), { recursive: true });
  writeFileSync(interpreter, '');
  symlinkSync(interpreter, path.join(install, 'bin/python'));
  mkdirSync(path.join(store, '.index.lock'));
  writeFileSync(path.join(store, 'index.json.tmp'), 'half');
  return { store, interpreter };
}

describe('clonePackStore', () => {
  it('copies the index and packs, keeps links and modes, and leaves the lock and temp file out', () => {
    const { store, interpreter } = makeStore();
    const target = path.join(scratch, 'out/state/capability-packs');
    const cloned = clonePackStore(store, target);
    const install = path.join(target, 'packs/framepilot.tracking-lite/1.0.0/r/darwin-arm64/a');
    expect(cloned).toBe(3);
    expect(readFileSync(path.join(target, 'index.json'), 'utf8')).toContain('"records"');
    expect(statSync(path.join(install, 'bin/worker')).mode & 0o111).not.toBe(0);
    expect(lstatSync(path.join(install, 'bin/python')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(install, 'bin/python'))).toBe(interpreter);
    expect(() => lstatSync(path.join(target, '.index.lock'))).toThrow();
    expect(() => lstatSync(path.join(target, 'index.json.tmp'))).toThrow();
  });

  it('never writes through to the source: the copy is independent', () => {
    const { store } = makeStore();
    const target = path.join(scratch, 'copy');
    clonePackStore(store, target);
    writeFileSync(path.join(target, 'index.json'), '{"changed":true}');
    expect(readFileSync(path.join(store, 'index.json'), 'utf8')).not.toContain('changed');
  });
});

describe('cloneTree', () => {
  it('skips symlinks by default, as the project clone needs', () => {
    const { store } = makeStore();
    const target = path.join(scratch, 'plain');
    expect(cloneTree(store, target)).toBe(3);
    expect(() =>
      lstatSync(path.join(target, 'packs/framepilot.tracking-lite/1.0.0/r/darwin-arm64/a/bin/python')),
    ).toThrow();
  });
});

describe('resolvePackStoreSource', () => {
  it('accepts a store root', () => {
    const { store } = makeStore();
    expect(resolvePackStoreSource(store, path.join(scratch, 'run'))).toBe(store);
  });

  it('refuses a missing directory', () => {
    expect(() => resolvePackStoreSource(path.join(scratch, 'nope'), path.join(scratch, 'run'))).toThrow(
      /is not a directory/,
    );
  });

  it('refuses a folder without index.json, naming the store root to pass instead', () => {
    const { store } = makeStore();
    expect(() => resolvePackStoreSource(path.join(store, 'packs'), path.join(scratch, 'run'))).toThrow(
      /has no index\.json/,
    );
  });

  it('refuses an --out inside the store, or a store inside --out', () => {
    const { store } = makeStore();
    expect(() => resolvePackStoreSource(store, path.join(store, 'run'))).toThrow(/must not contain/);
    expect(() => resolvePackStoreSource(store, scratch)).toThrow(/must not contain/);
  });
});
