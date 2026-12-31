import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacUpdateBackend, STAGING_FOLDER_NAME, type RunCommand } from './mac-backend.js';
import type { MacSwapPaths } from './mac-swap.js';
import { UPDATE_MESSAGES } from './update-error.js';

const ZIP = Buffer.from('zip bytes');
const ZIP_NAME = 'FramePilot-1.1.0-arm64-mac.zip';
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

describe('MacUpdateBackend', () => {
  let folder: string;
  let staging: string;
  let unpackedInfo: Record<string, string>;
  let isSealIntact: boolean;
  let checksum: string;
  const startSwap = vi.fn<(paths: MacSwapPaths) => void>();

  const writeApp = (app: string, info: Record<string, string>): void => {
    mkdirSync(path.join(app, 'Contents'), { recursive: true });
    writeFileSync(path.join(app, 'Contents', 'Info.plist'), JSON.stringify(info));
  };

  /** ditto, codesign and plutil, over apps whose Info.plist is JSON. */
  const run: RunCommand = async (command, args) => {
    if (command === '/usr/bin/ditto') {
      writeApp(path.join(args[3]!, 'FramePilot.app'), unpackedInfo);
      return '';
    }
    if (command === '/usr/bin/codesign') {
      if (!isSealIntact) throw new Error('a sealed resource is missing or invalid');
      return '';
    }
    const info = JSON.parse(readFileSync(args[3]!, 'utf8')) as Record<string, string>;
    return `${info[args[1]!]}\n`;
  };

  const backend = (): MacUpdateBackend =>
    new MacUpdateBackend({
      installedApp: path.join(folder, 'FramePilot.app'),
      currentVersion: '1.0.0',
      feedUrl: 'https://github.com/owner/repo/releases/latest/download',
      arch: 'arm64',
      findNewerVersion: async () => '1.1.0',
      fetchImpl: async (url) =>
        url.endsWith('.txt')
          ? new Response(`${checksum}  ${ZIP_NAME}\n`)
          : new Response(ZIP, { headers: { 'content-length': String(ZIP.length) } }),
      run,
      startSwap,
    });

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'fp mac '));
    staging = path.join(folder, STAGING_FOLDER_NAME);
    unpackedInfo = {
      CFBundleIdentifier: 'com.framepilot.app',
      CFBundleShortVersionString: '1.1.0',
    };
    isSealIntact = true;
    checksum = sha256(ZIP);
    startSwap.mockClear();
    writeApp(path.join(folder, 'FramePilot.app'), {
      ...unpackedInfo,
      CFBundleShortVersionString: '1.0.0',
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const expectRefused = async (message: string): Promise<void> => {
    await expect(backend().download('1.1.0', () => undefined)).rejects.toMatchObject({
      userMessage: message,
    });
    expect(existsSync(staging)).toBe(false);
  };

  it('stages a verified app beside the installed one and swaps those paths', async () => {
    const mac = backend();
    const onProgress = vi.fn();
    await mac.download('1.1.0', onProgress);
    expect(onProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ percent: 100, transferredBytes: ZIP.length }),
    );
    await mac.assertInstallable('1.1.0');
    mac.install();
    expect(startSwap).toHaveBeenCalledWith({
      installedApp: path.join(folder, 'FramePilot.app'),
      stagedApp: path.join(staging, 'unpacked', 'FramePilot.app'),
      backupApp: path.join(folder, 'FramePilot (previous).app'),
      stagingFolder: staging,
    });
  });

  it('refuses a file whose checksum differs', async () => {
    checksum = sha256(Buffer.from('something else'));
    await expectRefused(UPDATE_MESSAGES.mismatch);
  });

  it('refuses a release that lists no checksum for the file', async () => {
    checksum = 'not a checksum';
    await expectRefused(UPDATE_MESSAGES.mismatch);
  });

  it('refuses an app with a broken seal', async () => {
    isSealIntact = false;
    await expectRefused(UPDATE_MESSAGES.mismatch);
  });

  it('refuses an app that is not this app', async () => {
    unpackedInfo.CFBundleIdentifier = 'com.other.app';
    await expectRefused(UPDATE_MESSAGES.mismatch);
  });

  it('refuses an app of another version than the one offered', async () => {
    unpackedInfo.CFBundleShortVersionString = '1.0.5';
    await expectRefused(UPDATE_MESSAGES.mismatch);
  });

  it('takes up a download from an earlier session, verified again', async () => {
    await backend().download('1.1.0', () => undefined);
    expect(await backend().restoreDownloaded()).toBe('1.1.0');
  });

  it('removes a staged app that fails verification at startup', async () => {
    await backend().download('1.1.0', () => undefined);
    isSealIntact = false;
    expect(await backend().restoreDownloaded()).toBeNull();
    expect(existsSync(staging)).toBe(false);
  });

  it('removes a staged app that is not newer than the running one', async () => {
    writeApp(path.join(staging, 'unpacked', 'FramePilot.app'), {
      ...unpackedInfo,
      CFBundleShortVersionString: '1.0.0',
    });
    expect(await backend().restoreDownloaded()).toBeNull();
    expect(existsSync(staging)).toBe(false);
  });

  it('removes an interrupted download at startup', async () => {
    mkdirSync(staging);
    writeFileSync(path.join(staging, 'download.zip'), 'half');
    expect(await backend().restoreDownloaded()).toBeNull();
    expect(existsSync(staging)).toBe(false);
  });

  it('will not install a staged app that has disappeared', async () => {
    const mac = backend();
    await mac.download('1.1.0', () => undefined);
    rmSync(staging, { recursive: true });
    await expect(mac.assertInstallable('1.1.0')).rejects.toMatchObject({
      userMessage: UPDATE_MESSAGES.missing,
    });
  });
});
