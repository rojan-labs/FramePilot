/**
 * Tests for the electron-updater–backed UpdateProvider (plan Phase 8).
 */
import { describe, expect, it, vi } from 'vitest';
import { createAutoUpdaterProvider, type AutoUpdaterLike } from './auto-updater.js';

function fakeUpdater(feedVersion: string | null, isUpdateAvailable = true): AutoUpdaterLike {
  return {
    channel: null,
    autoDownload: true,
    allowDowngrade: false,
    checkForUpdates: vi.fn(async () =>
      feedVersion === null ? null : { isUpdateAvailable, updateInfo: { version: feedVersion } },
    ),
  };
}

describe('createAutoUpdaterProvider', () => {
  it('disables silent auto-download (the user approves installs)', () => {
    const updater = fakeUpdater(null);
    createAutoUpdaterProvider(updater);
    expect(updater.autoDownload).toBe(false);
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
