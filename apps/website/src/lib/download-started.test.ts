import { describe, expect, it } from 'vitest';
import { claimDownload, downloadLink, installSteps, parseBuildId, resolveStarted, splitFileName, startedPageHref } from './download-started';
import { RELEASES_PAGE_URL, type LatestRelease } from './releases';

const DMG = { name: 'FramePilot-0.1.1-arm64.dmg', url: 'https://github.com/x/y.dmg', size: 1 };
const RELEASE: LatestRelease = { tag: 'v0.1.1', pageUrl: 'https://github.com/r/tag', publishedAt: null, builds: { 'mac-arm64': DMG } };

function fakeHistory(state: unknown) {
  return {
    state,
    replaceState(next: unknown) {
      this.state = next;
    },
  };
}

describe('installer links', () => {
  it('leads to the started page only when there is a file to start', () => {
    expect(downloadLink(RELEASE, 'mac-arm64')).toBe('/download/started?build=mac-arm64');
    expect(downloadLink(RELEASE, 'windows-x64')).toBe(RELEASE.pageUrl);
    expect(downloadLink(null, 'mac-arm64')).toBe(RELEASES_PAGE_URL);
  });

  it('reads back the build it wrote and refuses anything else', () => {
    const query = new URL(startedPageHref('linux-deb'), 'https://site.test').searchParams.get('build');
    expect(parseBuildId(query)).toBe('linux-deb');
    expect(parseBuildId('amiga')).toBeNull();
    expect(parseBuildId(null)).toBeNull();
  });
});

describe('resolveStarted', () => {
  it('finds the file for a known build', () => {
    expect(resolveStarted(RELEASE, 'mac-arm64', 'windows')).toEqual({ build: 'mac-arm64', asset: DMG });
  });

  it('keeps the steps but offers no file when the release lacks it', () => {
    expect(resolveStarted(RELEASE, 'linux-deb', 'mac')).toEqual({ build: 'linux-deb', asset: null });
  });

  it("falls back to the visitor's own system for an unknown build", () => {
    expect(resolveStarted(RELEASE, null, 'windows')).toEqual({ build: 'windows-x64', asset: null });
    expect(resolveStarted(RELEASE, null, 'other').asset).toBeNull();
  });
});

describe('installSteps', () => {
  it('names the real file in the Linux commands', () => {
    expect(installSteps('linux-appimage', 'FramePilot-1.0.0.AppImage').map((step) => step.command)).toEqual([
      'cd ~/Downloads',
      'chmod +x FramePilot-1.0.0.AppImage',
      './FramePilot-1.0.0.AppImage',
    ]);
    expect(installSteps('linux-deb', 'framepilot_1.0.0_amd64.deb')[1].command).toBe('sudo apt install ./framepilot_1.0.0_amd64.deb');
  });

  it('uses a pattern when there is no file to name', () => {
    expect(installSteps('linux-deb')[1].command).toBe('sudo apt install ./framepilot_*_amd64.deb');
  });

  it('tells each desktop system how to let an unsigned build open', () => {
    expect(JSON.stringify(installSteps('mac-x64'))).toContain('Open Anyway');
    expect(JSON.stringify(installSteps('windows-x64'))).toContain('Run anyway');
  });
});

describe('claimDownload', () => {
  it('allows one download per history entry, and keeps the state already there', () => {
    const history = fakeHistory({ __NA: true });
    expect(claimDownload(history, 'mac-arm64')).toBe(true);
    expect(claimDownload(history, 'mac-arm64')).toBe(false);
    expect(history.state).toMatchObject({ __NA: true });
  });

  it('allows another build, and a new entry', () => {
    const history = fakeHistory(null);
    claimDownload(history, 'mac-arm64');
    expect(claimDownload(history, 'windows-x64')).toBe(true);
    expect(claimDownload(fakeHistory(null), 'mac-arm64')).toBe(true);
  });
});

describe('splitFileName', () => {
  it('keeps the architecture and type in the part that is never cut', () => {
    const { head, tail } = splitFileName(DMG.name);
    expect(head + tail).toBe(DMG.name);
    expect(tail).toBe('-arm64.dmg');
    expect(splitFileName('a.deb')).toEqual({ head: '', tail: 'a.deb' });
  });
});
