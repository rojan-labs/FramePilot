import { describe, expect, it } from 'vitest';
import {
  findSha256,
  macReleaseFiles,
  readFeedUrl,
  releaseNotesUrl,
  releasePageFromFeedUrl,
} from './release-feed.js';

const FEED = 'https://github.com/owner/repo/releases/latest/download';

describe('readFeedUrl', () => {
  it('reads the url electron-builder writes into app-update.yml', () => {
    expect(readFeedUrl(`provider: generic\nurl: ${FEED}\nchannel: stable\n`)).toBe(FEED);
  });

  it('accepts a quoted url', () => {
    expect(readFeedUrl("url: 'https://example.com/x'\n")).toBe('https://example.com/x');
  });

  it('returns null when there is no url', () => {
    expect(readFeedUrl('provider: generic\n')).toBeNull();
  });
});

const REFUSED_FEEDS = [
  'http://github.com/owner/repo/releases/latest/download',
  'https://evil.example/owner/repo/releases/latest/download',
  'https://github.com.evil.example/owner/repo/releases/latest/download',
  'https://github.com/owner/repo/releases/download/v1.0.0',
  'not a url',
];

describe('releasePageFromFeedUrl', () => {
  it('maps a GitHub latest-download feed to the latest release page', () => {
    expect(releasePageFromFeedUrl(`${FEED}/`)).toBe(
      'https://github.com/owner/repo/releases/latest',
    );
  });

  it.each(REFUSED_FEEDS)('refuses %s', (feed) => {
    expect(releasePageFromFeedUrl(feed)).toBeNull();
  });
});

describe('releaseNotesUrl', () => {
  it('names the notes file at the release tag', () => {
    expect(releaseNotesUrl(FEED, '1.2.3')).toBe(
      'https://raw.githubusercontent.com/owner/repo/v1.2.3/.github/release-notes/v1.2.3.md',
    );
  });

  it.each(REFUSED_FEEDS)('refuses %s', (feed) => {
    expect(releaseNotesUrl(feed, '1.2.3')).toBeNull();
  });

  it('refuses a version that is not one', () => {
    expect(releaseNotesUrl(FEED, '../../main')).toBeNull();
  });
});

describe('macReleaseFiles', () => {
  const base = 'https://github.com/owner/repo/releases/download/v1.2.3';

  it('names the Apple Silicon files', () => {
    expect(macReleaseFiles(FEED, '1.2.3', 'arm64')).toEqual({
      zipName: 'FramePilot-1.2.3-arm64-mac.zip',
      zipUrl: `${base}/FramePilot-1.2.3-arm64-mac.zip`,
      checksumsUrl: `${base}/SHA256SUMS-macOS-ARM64.txt`,
    });
  });

  it('names the Intel files', () => {
    expect(macReleaseFiles(FEED, '1.2.3', 'x64')).toEqual({
      zipName: 'FramePilot-1.2.3-mac.zip',
      zipUrl: `${base}/FramePilot-1.2.3-mac.zip`,
      checksumsUrl: `${base}/SHA256SUMS-macOS-X64.txt`,
    });
  });

  it.each(REFUSED_FEEDS)('refuses %s', (feed) => {
    expect(macReleaseFiles(feed, '1.2.3', 'arm64')).toBeNull();
  });
});

describe('findSha256', () => {
  const sum = 'a'.repeat(64);

  it('finds the exact file, not one whose name contains it', () => {
    const text = `${'b'.repeat(64)}  Old-app.zip\n${sum}  app.zip\n`;
    expect(findSha256(text, 'app.zip')).toBe(sum);
  });

  it('returns null for an unlisted file', () => {
    expect(findSha256(`${sum}  other.zip\n`, 'app.zip')).toBeNull();
  });
});
