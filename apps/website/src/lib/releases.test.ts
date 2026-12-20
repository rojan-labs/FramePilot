import { describe, expect, it } from 'vitest';
import { buildHref, formatSize, parseRelease, RELEASES_PAGE_URL } from './releases';

const asset = (name: string, size = 1) => ({
  name,
  size,
  browser_download_url: `https://github.com/rojan-labs/FramePilot/releases/download/v0.0.2/${name}`,
});

const PAYLOAD = {
  tag_name: 'v0.0.2',
  html_url: 'https://github.com/rojan-labs/FramePilot/releases/tag/v0.0.2',
  published_at: '2026-12-17T18:23:51Z',
  draft: false,
  prerelease: false,
  assets: [
    asset('FramePilot-0.0.2-arm64-mac.zip'),
    asset('FramePilot-0.0.2-arm64.dmg', 425_588_512),
    asset('FramePilot-0.0.2-arm64.dmg.blockmap'),
    asset('FramePilot-0.0.2-mac.zip'),
    asset('FramePilot-0.0.2.dmg'),
    asset('FramePilot-0.0.2.dmg.blockmap'),
    asset('FramePilot.Setup.0.0.2.exe'),
    asset('FramePilot.Setup.0.0.2.exe.blockmap'),
    asset('FramePilot-0.0.2.AppImage'),
    asset('framepilot_0.0.2_amd64.deb'),
    asset('SHA256SUMS-macOS-ARM64.txt'),
    asset('stable-mac.yml'),
  ],
};

describe('parseRelease', () => {
  it('picks each installer and ignores zips, blockmaps, sums and feeds', () => {
    const release = parseRelease(PAYLOAD);
    expect(release?.tag).toBe('v0.0.2');
    expect(Object.fromEntries(Object.entries(release!.builds).map(([id, a]) => [id, a.name]))).toEqual({
      'mac-arm64': 'FramePilot-0.0.2-arm64.dmg',
      'mac-x64': 'FramePilot-0.0.2.dmg',
      'windows-x64': 'FramePilot.Setup.0.0.2.exe',
      'linux-appimage': 'FramePilot-0.0.2.AppImage',
      'linux-deb': 'framepilot_0.0.2_amd64.deb',
    });
  });

  it('rejects drafts, pre-releases and malformed payloads', () => {
    expect(parseRelease({ ...PAYLOAD, draft: true })).toBeNull();
    expect(parseRelease({ ...PAYLOAD, prerelease: true })).toBeNull();
    expect(parseRelease({ message: 'API rate limit exceeded' })).toBeNull();
    expect(parseRelease(null)).toBeNull();
  });

  it('drops a download URL that is not hosted on GitHub', () => {
    const tampered = {
      ...PAYLOAD,
      assets: [{ name: 'FramePilot-0.0.2-arm64.dmg', browser_download_url: 'https://evil.example/x.dmg', size: 1 }],
    };
    expect(parseRelease(tampered)?.builds['mac-arm64']).toBeUndefined();
  });
});

describe('buildHref', () => {
  it('links the file, then the release page, then the latest-release page', () => {
    const release = parseRelease(PAYLOAD)!;
    expect(buildHref(release, 'mac-arm64')).toMatch(/FramePilot-0\.0\.2-arm64\.dmg$/);
    expect(buildHref({ ...release, builds: {} }, 'mac-arm64')).toBe(release.pageUrl);
    expect(buildHref(null, 'linux-deb')).toBe(RELEASES_PAGE_URL);
  });
});

describe('formatSize', () => {
  it('reads like a download bar', () => {
    expect(formatSize(425_588_512)).toBe('426 MB');
    expect(formatSize(1_250_000_000)).toBe('1.3 GB');
    expect(formatSize(0)).toBeNull();
  });
});
