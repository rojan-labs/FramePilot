/**
 * Tests for the electron-updater–backed UpdateProvider (plan Phase 8).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createAutoUpdaterProvider,
  createElectronUpdaterBackend,
  loadAutoUpdater,
  type AutoUpdaterLike,
  type DownloadProgressLike,
  type InstallingAutoUpdaterLike,
} from './auto-updater.js';

function fakeUpdater(feedVersion: string | null, isUpdateAvailable = true): AutoUpdaterLike {
  return {
    channel: null,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: false,
    checkForUpdates: vi.fn(async () =>
      feedVersion === null ? null : { isUpdateAvailable, updateInfo: { version: feedVersion } },
    ),
  };
}

describe('loadAutoUpdater', () => {
  it('reads the default export, the only place Node puts autoUpdater', async () => {
    const autoUpdater = fakeUpdater(null);
    await expect(loadAutoUpdater(async () => ({ default: { autoUpdater } }))).resolves.toBe(
      autoUpdater,
    );
  });

  // Plain Node, as in the installed app: vitest's own import adds the missing named export.
  it('matches how Node really loads electron-updater', () => {
    const script = `const m = await import('electron-updater');
      console.log('autoUpdater' in m, 'autoUpdater' in m.default);`;
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.resolve(import.meta.dirname, '../..'),
      encoding: 'utf8',
    });
    expect(output.trim()).toBe('false true');
  });
});

describe('createAutoUpdaterProvider', () => {
  it('disables silent auto-download (the user approves installs)', () => {
    const updater = fakeUpdater(null);
    createAutoUpdaterProvider(updater);
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
  });

  it('sets the requested channel and reports an available update', async () => {
    const updater = fakeUpdater('1.2.0');
    const provider = createAutoUpdaterProvider(updater);
    const result = await provider.checkForUpdates('beta');
    expect(updater.channel).toBe('beta');
    expect(result).toEqual({ channel: 'beta', updateAvailable: true, version: '1.2.0' });
  });

  it('reports no update when the feed names the version already installed', async () => {
    const provider = createAutoUpdaterProvider(fakeUpdater('1.0.0', false));
    const result = await provider.checkForUpdates('stable');
    expect(result).toEqual({ channel: 'stable', updateAvailable: false, version: null });
  });

  it('turns downgrades back off after the channel setter enables them', async () => {
    const updater = fakeUpdater('1.2.0');
    let downgradeAtCheck: boolean | undefined;
    // electron-updater's real `channel` setter sets allowDowngrade = true.
    let channel: string | null = null;
    Object.defineProperty(updater, 'channel', {
      get: () => channel,
      set: (value: string | null) => {
        channel = value;
        updater.allowDowngrade = true;
      },
    });
    updater.checkForUpdates = vi.fn(async () => {
      downgradeAtCheck = updater.allowDowngrade;
      return { isUpdateAvailable: true, updateInfo: { version: '1.2.0' } };
    });
    await createAutoUpdaterProvider(updater).checkForUpdates('stable');
    expect(downgradeAtCheck).toBe(false);
  });

  it('reports no update when the feed returns nothing', async () => {
    const provider = createAutoUpdaterProvider(fakeUpdater(null));
    const result = await provider.checkForUpdates('stable');
    expect(result).toEqual({ channel: 'stable', updateAvailable: false, version: null });
  });
});

describe('createElectronUpdaterBackend', () => {
  function installingUpdater() {
    const listeners = new Set<(progress: DownloadProgressLike) => void>();
    const updater: InstallingAutoUpdaterLike = {
      ...fakeUpdater('1.2.0'),
      disableDifferentialDownload: false,
      downloadUpdate: vi.fn(async () => {
        for (const listener of listeners) {
          listener({ percent: 50, transferred: 5, total: 10, bytesPerSecond: 2 });
        }
      }),
      quitAndInstall: vi.fn(),
      on: (_event, listener) => listeners.add(listener),
      off: (_event, listener) => listeners.delete(listener),
    };
    return { updater, listeners };
  }

  it('maps electron-updater progress and stops listening afterwards', async () => {
    const { updater, listeners } = installingUpdater();
    const onProgress = vi.fn();
    await createElectronUpdaterBackend(updater, async () => '1.2.0').download('1.2.0', onProgress);
    expect(onProgress).toHaveBeenCalledWith({
      percent: 50,
      transferredBytes: 5,
      totalBytes: 10,
      bytesPerSecond: 2,
    });
    expect(listeners.size).toBe(0);
  });

  it('installs silently and starts the app again', () => {
    const { updater } = installingUpdater();
    createElectronUpdaterBackend(updater, async () => null).install(null);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });
});
