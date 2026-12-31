import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MacUpdateBackend, STAGING_FOLDER_NAME, type RunCommand } from './mac-backend.js';
import { STAGED_RECEIPT_FILE, fileStagedReceiptStore, parseCdHash } from './mac-receipt.js';
import type { MacSwapPaths } from './mac-swap.js';
import { NotReplaceableError, UPDATE_MESSAGES } from './update-error.js';

const ZIP = Buffer.from('zip bytes');
const ZIP_NAME = 'FramePilot-1.1.0-arm64-mac.zip';
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

const uid = process.getuid?.() ?? 0;

describe.skipIf(process.platform === 'win32')('MacUpdateBackend', () => {
  let folder: string;
  let staging: string;
  let userData: string;
  let receiptFile: string;
  let unpackedInfo: Record<string, string>;
  let isSealIntact: boolean;
  let checksum: string;
  const startSwap = vi.fn<(paths: MacSwapPaths) => void>();

  const writeApp = (app: string, info: Record<string, string>): void => {
    mkdirSync(path.join(app, 'Contents'), { recursive: true });
    writeFileSync(path.join(app, 'Contents', 'Info.plist'), JSON.stringify(info));
  };

  /** ditto, codesign and plutil, over apps whose Info.plist is JSON; its hash is the CDHash. */
  const run: RunCommand = async (command, args) => {
    if (command === '/usr/bin/ditto') {
      writeApp(path.join(args[3]!, 'FramePilot.app'), unpackedInfo);
      return { stdout: '', stderr: '' };
    }
    if (command === '/usr/bin/codesign') {
      if (args[0] === '-dvvv') {
        const cdHash = sha256(readFileSync(path.join(args[1]!, 'Contents', 'Info.plist')));
        return { stdout: '', stderr: `Identifier=x\nCDHash=${cdHash}\nSignature=adhoc\n` };
      }
      if (!isSealIntact) throw new Error('a sealed resource is missing or invalid');
      return { stdout: '', stderr: '' };
    }
    const info = JSON.parse(readFileSync(args[3]!, 'utf8')) as Record<string, string>;
    return { stdout: `${info[args[1]!]}\n`, stderr: '' };
  };

  const backend = (userId = uid): MacUpdateBackend =>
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
      receipts: fileStagedReceiptStore(receiptFile),
      uid: userId,
    });

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'fp mac '));
    staging = path.join(folder, STAGING_FOLDER_NAME);
    userData = mkdtempSync(path.join(tmpdir(), 'fp-user-data-'));
    receiptFile = path.join(userData, STAGED_RECEIPT_FILE);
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
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
    rmSync(userData, { recursive: true, force: true });
  });

  const expectRefused = async (message: string): Promise<void> => {
    await expect(backend().download('1.1.0', () => undefined)).rejects.toMatchObject({
      userMessage: message,
    });
    expect(existsSync(staging)).toBe(false);
    expect(existsSync(receiptFile)).toBe(false);
  };

  it('stages a verified app beside the installed one and swaps those paths', async () => {
    const mac = backend();
    const onProgress = vi.fn();
    await mac.download('1.1.0', onProgress);
    expect(onProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ percent: 100, transferredBytes: ZIP.length }),
    );
    await mac.assertInstallable('1.1.0');
    mac.install(mac.planBackup());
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

  describe('a staged app somebody else may have put there', () => {
    const stagedApp = (): string => path.join(staging, 'unpacked', 'FramePilot.app');
    const download = async (mac = backend()): Promise<MacUpdateBackend> => {
      await mac.download('1.1.0', () => undefined);
      return mac;
    };
    /** Valid seal, our bundle id, the right version: only the code differs. */
    const forge = (): void => writeApp(stagedApp(), { ...unpackedInfo, planted: 'yes' });

    it('records the download outside the staging folder, private to this user', async () => {
      await download();
      expect(JSON.parse(readFileSync(receiptFile, 'utf8'))).toEqual({
        version: '1.1.0',
        zipSha256: sha256(ZIP),
        cdHash: sha256(readFileSync(path.join(stagedApp(), 'Contents', 'Info.plist'))),
      });
      expect(statSync(staging).mode & 0o777).toBe(0o700);
      expect(statSync(path.dirname(stagedApp())).mode & 0o777).toBe(0o700);
    });

    it('is refused and removed at startup without a receipt', async () => {
      await download();
      rmSync(receiptFile);
      expect(await backend().restoreDownloaded()).toBeNull();
      expect(existsSync(staging)).toBe(false);
    });

    it('is refused and removed at startup when its CDHash differs, with the receipt', async () => {
      await download();
      forge();
      expect(await backend().restoreDownloaded()).toBeNull();
      expect(existsSync(staging)).toBe(false);
      expect(existsSync(receiptFile)).toBe(false);
    });

    it('is refused before installing when swapped or without a receipt', async () => {
      const mac = await download();
      forge();
      await expect(mac.assertInstallable('1.1.0')).rejects.toMatchObject({
        userMessage: UPDATE_MESSAGES.mismatch,
      });
      rmSync(receiptFile);
      await expect(mac.assertInstallable('1.1.0')).rejects.toMatchObject({
        userMessage: UPDATE_MESSAGES.missing,
      });
    });

    it('forgets the receipt once the staged app is gone', async () => {
      await download();
      rmSync(staging, { recursive: true });
      expect(await backend().restoreDownloaded()).toBeNull();
      expect(existsSync(receiptFile)).toBe(false);
    });

    it.each(['.', 'unpacked'])('is refused when others can write %s', async (child) => {
      const mac = await download();
      const plan = mac.planBackup();
      chmodSync(path.join(staging, child), 0o777);
      expect(() => mac.install(plan)).toThrow('not private');
      expect(startSwap).not.toHaveBeenCalled();
      expect(await backend().restoreDownloaded()).toBeNull();
      expect(existsSync(staging)).toBe(false);
    });

    it('removes a link in place of the folder without following it', async () => {
      const target = path.join(folder, 'elsewhere');
      mkdirSync(path.join(target, 'unpacked'), { recursive: true });
      symlinkSync(target, staging);
      expect(await backend().restoreDownloaded()).toBeNull();
      expect(existsSync(staging)).toBe(false);
      symlinkSync(target, staging);
      await download();
      expect(existsSync(path.join(target, 'unpacked', 'FramePilot.app'))).toBe(false);
      expect(existsSync(stagedApp())).toBe(true);
    });

    it("leaves another user's folder alone and says this copy cannot be replaced", async () => {
      const mac = await download();
      const other = backend(uid + 1);
      await expect(other.restoreDownloaded()).rejects.toBeInstanceOf(NotReplaceableError);
      await expect(download(other)).rejects.toBeInstanceOf(NotReplaceableError);
      await expect(other.assertInstallable('1.1.0')).rejects.toBeInstanceOf(NotReplaceableError);
      await other.discardDownloaded();
      expect(existsSync(stagedApp())).toBe(true);
      await mac.discardDownloaded();
    });
  });

  describe('the backup', () => {
    const previous = (suffix = ''): string =>
      path.join(folder, `FramePilot (previous)${suffix}.app`);

    it('never takes a name in use, nor deletes the app that has it at launch', async () => {
      mkdirSync(previous());
      symlinkSync('/nowhere', previous(' 2'));
      expect(backend().planBackup()).toBe(previous(' 3'));
      await backend().restoreDownloaded();
      expect(existsSync(previous())).toBe(true);
    });

    it('is deleted by its recorded path, and no other path is', async () => {
      mkdirSync(previous(' 2'));
      await backend().removeBackup(previous(' 2'));
      expect(existsSync(previous(' 2'))).toBe(false);
      const installed = path.join(folder, 'FramePilot.app');
      await expect(backend().removeBackup(installed)).rejects.toThrow('Not a backup');
      expect(existsSync(installed)).toBe(true);
    });
  });
});

describe('parseCdHash', () => {
  it('reads the CDHash line of codesign, not the candidates', () => {
    const output =
      'CandidateCDHash sha256=aa11\nHash choices=sha256\nCDHash=d629d1f3\nSignature=adhoc\n';
    expect(parseCdHash(output)).toBe('d629d1f3');
    expect(parseCdHash('code object is not signed at all')).toBeNull();
  });
});
