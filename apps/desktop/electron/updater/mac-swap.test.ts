/**
 * Runs the real script with `/bin/sh`, in folders whose names hold spaces, quotes and shell
 * syntax, with a recorder standing in for `/usr/bin/open`.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { macSwapArguments, type MacSwapPaths } from './mac-swap.js';

describe.skipIf(process.platform === 'win32')('mac swap script', () => {
  let root: string;
  let opener: string;
  let opened: string;
  let paths: MacSwapPaths;
  let exitedPid: number;

  const makeApp = (app: string, version: string): void => {
    mkdirSync(app, { recursive: true });
    writeFileSync(path.join(app, 'version'), version);
  };
  const versionOf = (app: string): string => readFileSync(path.join(app, 'version'), 'utf8');
  const swap = (pid: number, waitSeconds = 5) =>
    spawnSync('/bin/sh', macSwapArguments(pid, paths, { opener, waitSeconds }));

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'fp-swap-'));
    const folder = path.join(root, `My "Apps" it's $(touch hacked); x`);
    const stagingFolder = path.join(folder, '.FramePilot-update');
    paths = {
      installedApp: path.join(folder, 'Frame Pilot.app'),
      stagedApp: path.join(stagingFolder, 'unpacked', 'FramePilot.app'),
      backupApp: path.join(folder, 'Frame Pilot (previous).app'),
      stagingFolder,
    };
    opened = path.join(root, 'opened');
    opener = path.join(root, 'opener');
    writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`);
    chmodSync(opener, 0o755);
    makeApp(paths.installedApp, 'old');
    makeApp(paths.stagedApp, 'new');
    exitedPid = spawnSync('/bin/sh', ['-c', 'exit 0']).pid;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('passes every path as its own argument, never inside the script', () => {
    const args = macSwapArguments(42, paths);
    expect(args.slice(3)).toEqual([
      '42',
      paths.installedApp,
      paths.stagedApp,
      paths.backupApp,
      paths.stagingFolder,
      '/usr/bin/open',
      '60',
    ]);
    expect(args[1]).not.toContain(root);
  });

  it('puts the new app in place, starts it and cleans up', () => {
    expect(swap(exitedPid).status).toBe(0);
    expect(versionOf(paths.installedApp)).toBe('new');
    expect(readFileSync(opened, 'utf8')).toBe(paths.installedApp);
    expect(existsSync(paths.backupApp)).toBe(false);
    expect(existsSync(paths.stagingFolder)).toBe(false);
    expect(existsSync(path.join(root, 'hacked'))).toBe(false);
  });

  it('replaces a backup an earlier swap left behind', () => {
    makeApp(paths.backupApp, 'older');
    expect(swap(exitedPid).status).toBe(0);
    expect(versionOf(paths.installedApp)).toBe('new');
  });

  it('starts the old app again when the staged one is gone', () => {
    rmSync(paths.stagedApp, { recursive: true });
    expect(swap(exitedPid).status).toBe(1);
    expect(versionOf(paths.installedApp)).toBe('old');
    expect(readFileSync(opened, 'utf8')).toBe(paths.installedApp);
  });

  it('puts the old app back when the second rename fails', () => {
    // A read-only parent lets the staged app be seen but not moved out.
    const unpacked = path.dirname(paths.stagedApp);
    chmodSync(unpacked, 0o555);
    try {
      expect(swap(exitedPid).status).toBe(1);
    } finally {
      chmodSync(unpacked, 0o755);
    }
    expect(versionOf(paths.installedApp)).toBe('old');
    expect(existsSync(paths.backupApp)).toBe(false);
    expect(readFileSync(opened, 'utf8')).toBe(paths.installedApp);
  });

  it('touches nothing while the app is still running', () => {
    expect(swap(process.pid, 1).status).toBe(1);
    expect(versionOf(paths.installedApp)).toBe('old');
    expect(versionOf(paths.stagedApp)).toBe('new');
    expect(existsSync(opened)).toBe(false);
  });
});
