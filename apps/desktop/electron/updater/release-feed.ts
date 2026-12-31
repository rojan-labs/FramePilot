/**
 * Where updates come from: the GitHub release feed this build was packaged with
 * (`app-update.yml`, written by electron-builder from `publish.url`). Every address the updater
 * opens or downloads is derived from it, so the feed, the release page and the files can never
 * disagree, and no address ever comes from the feed's contents or the editor window.
 */

import { isReleaseVersion } from './version.js';

/**
 * Read the feed URL from the text of electron-builder's `app-update.yml`.
 *
 * @param appUpdateYml - The file's contents.
 * @returns The `url:` value, or null when the file names none.
 */
export function readFeedUrl(appUpdateYml: string): string | null {
  const match = /^url:\s*['"]?([^'"\s]+)['"]?\s*$/mu.exec(appUpdateYml);
  return match?.[1] ?? null;
}

/**
 * The human-facing release page for a feed hosted on GitHub releases.
 *
 * @param feedUrl - e.g. `https://github.com/owner/repo/releases/latest/download`.
 * @returns `https://github.com/owner/repo/releases/latest`, or null for any other host or
 *   shape: the link is opened in the user's browser, so only a GitHub page is trusted.
 */
export function releasePageFromFeedUrl(feedUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(feedUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') return null;
  const pathname = url.pathname.replace(/\/+$/u, '');
  if (!/^\/[\w.-]+\/[\w.-]+\/releases\/latest\/download$/u.test(pathname)) return null;
  return `https://github.com${pathname.slice(0, -'/download'.length)}`;
}

/**
 * The hand-written notes of one release, as committed at its tag. Not the GitHub API, which limits
 * anonymous requests, and not the release body, which also carries the install steps.
 *
 * @param feedUrl - The packaged feed URL.
 * @param version - The offered version.
 * @returns The address, or null when the feed or the version is not one we recognise.
 */
export function releaseNotesUrl(feedUrl: string, version: string): string | null {
  const releasePage = releasePageFromFeedUrl(feedUrl);
  if (releasePage === null || !isReleaseVersion(version)) return null;
  const repository = new URL(releasePage).pathname.slice(1, -'/releases/latest'.length);
  const file = `.github/release-notes/v${version}.md`;
  return `https://raw.githubusercontent.com/${repository}/v${version}/${file}`;
}

/** The two architectures macOS releases are built for, as `process.arch` names them. */
export type MacArch = 'arm64' | 'x64';

/** What to fetch for one macOS update. */
export interface MacReleaseFiles {
  readonly zipName: string;
  readonly zipUrl: string;
  readonly checksumsUrl: string;
}

/**
 * The files of a macOS release, for this Mac's architecture.
 *
 * The names are built here instead of read from the feed: both macOS runners upload
 * `stable-mac.yml` and the later one wins, so the feed may list only the other architecture.
 *
 * @param feedUrl - The packaged feed URL.
 * @param version - The offered version, already checked with `isReleaseVersion`.
 * @param arch - The running build's architecture.
 * @returns The addresses, or null when the feed is not a GitHub release feed.
 */
export function macReleaseFiles(
  feedUrl: string,
  version: string,
  arch: MacArch,
): MacReleaseFiles | null {
  const releasePage = releasePageFromFeedUrl(feedUrl);
  if (releasePage === null) return null;
  const releases = releasePage.slice(0, -'/latest'.length);
  const base = `${releases}/download/v${version}`;
  const zipName =
    arch === 'arm64' ? `FramePilot-${version}-arm64-mac.zip` : `FramePilot-${version}-mac.zip`;
  const checksums = arch === 'arm64' ? 'SHA256SUMS-macOS-ARM64.txt' : 'SHA256SUMS-macOS-X64.txt';
  return { zipName, zipUrl: `${base}/${zipName}`, checksumsUrl: `${base}/${checksums}` };
}

/**
 * Find one file's checksum in a `SHA256SUMS-*.txt`.
 *
 * @param checksums - The file's text: `<sha256>  <file name>` per line.
 * @param fileName - The exact name to look up.
 * @returns The lower-case hex digest, or null when the file is not listed.
 */
export function findSha256(checksums: string, fileName: string): string | null {
  for (const line of checksums.split(/\r?\n/u)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/iu.exec(line);
    if (match?.[1] !== undefined && match[2] === fileName) return match[1].toLowerCase();
  }
  return null;
}
