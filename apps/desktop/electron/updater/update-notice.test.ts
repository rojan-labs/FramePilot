import { describe, expect, it, vi } from 'vitest';
import {
  notifyUpdateAvailable,
  readFeedUrl,
  releasePageFromFeedUrl,
  type UpdateNoticeDeps,
} from './update-notice.js';

describe('readFeedUrl', () => {
  it('reads the url electron-builder writes into app-update.yml', () => {
    const yml = [
      'provider: generic',
      'url: https://github.com/rojan-labs/framepilot-releases/releases/latest/download',
      'channel: stable',
      'updaterCacheDirName: framepilot-desktop-updater',
      '',
    ].join('\n');
    expect(readFeedUrl(yml)).toBe(
      'https://github.com/rojan-labs/framepilot-releases/releases/latest/download',
    );
  });

  it('accepts a quoted url', () => {
    expect(readFeedUrl("url: 'https://example.com/x'\n")).toBe('https://example.com/x');
  });

  it('returns null when there is no url', () => {
    expect(readFeedUrl('provider: generic\n')).toBeNull();
  });
});

describe('releasePageFromFeedUrl', () => {
  it('maps a GitHub latest-download feed to the latest release page', () => {
    expect(releasePageFromFeedUrl('https://github.com/owner/repo/releases/latest/download/')).toBe(
      'https://github.com/owner/repo/releases/latest',
    );
  });

  it.each([
    'http://github.com/owner/repo/releases/latest/download',
    'https://evil.example/owner/repo/releases/latest/download',
    'https://github.com.evil.example/owner/repo/releases/latest/download',
    'https://github.com/owner/repo/releases/download/v1.0.0',
    'not a url',
  ])('refuses %s', (feed) => {
    expect(releasePageFromFeedUrl(feed)).toBeNull();
  });
});

function deps(response: number): UpdateNoticeDeps & {
  openExternal: ReturnType<typeof vi.fn>;
} {
  return {
    showMessageBox: vi.fn(async () => ({ response })),
    openExternal: vi.fn(async () => undefined),
  };
}

describe('notifyUpdateAvailable', () => {
  const page = 'https://github.com/owner/repo/releases/latest';

  it('opens the release page when the user chooses Download', async () => {
    const d = deps(0);
    await expect(notifyUpdateAvailable('1.2.0', page, d)).resolves.toBe(true);
    expect(d.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'FramePilot 1.2.0 is available' }),
    );
    expect(d.openExternal).toHaveBeenCalledWith(page);
  });

  it('opens nothing when the user chooses Later', async () => {
    const d = deps(1);
    await expect(notifyUpdateAvailable('1.2.0', page, d)).resolves.toBe(false);
    expect(d.openExternal).not.toHaveBeenCalled();
  });
});
