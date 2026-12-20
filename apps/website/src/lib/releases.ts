/**
 * The desktop builds the download page offers, resolved to direct file links.
 *
 * WHY direct links: a visitor should click "macOS" and get a .dmg, not land on a GitHub releases
 * page and hunt for the right file among zips, blockmaps and update feeds. A GitHub asset URL
 * answers with a redirect to its CDN and `Content-Disposition: attachment`, so the browser saves
 * the file and stays on our page.
 *
 * Asset names carry the version (FramePilot-0.0.2-arm64.dmg), so no fixed URL can point at "the
 * latest .dmg". The page therefore ships a build-time snapshot (`release.generated.ts`, written by
 * scripts/fetch-release.ts) and refreshes it in the browser from the GitHub API, so a release
 * published after the last deploy is still what visitors download.
 */
import { RELEASES_REPO } from './site';

export type BuildId = 'mac-arm64' | 'mac-x64' | 'windows-x64' | 'linux-appimage' | 'linux-deb';

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface LatestRelease {
  tag: string;
  /** The release page, for notes and for every other file. */
  pageUrl: string;
  publishedAt: string | null;
  builds: Partial<Record<BuildId, ReleaseAsset>>;
}

/**
 * Each build's file, by name. electron-builder's defaults: the Apple Silicon dmg says `arm64`, the
 * Intel one says nothing; Windows is `FramePilot.Setup.<v>.exe` (GitHub turns the spaces into
 * dots); the .deb is named the Debian way (electron-builder.yml `deb.artifactName`).
 */
const MATCHERS: Record<BuildId, RegExp> = {
  'mac-arm64': /-arm64\.dmg$/i,
  'mac-x64': /^FramePilot-[\d.]+\.dmg$/i,
  'windows-x64': /setup.*\.exe$/i,
  'linux-appimage': /\.AppImage$/,
  'linux-deb': /_amd64\.deb$/i,
};

/** The GitHub REST shape this module reads; everything else in the payload is ignored. */
interface GitHubReleasePayload {
  tag_name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

interface GitHubAssetPayload {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

const GITHUB_ASSET_ORIGIN = 'https://github.com/';

export const RELEASE_API_URL = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${RELEASES_REPO}/releases/latest`;

/**
 * Reads the GitHub "latest release" payload into the builds we offer.
 *
 * @param payload - The parsed JSON body of `GET /repos/{repo}/releases/latest`
 * @returns The release, or null when the payload is not a usable published release
 */
export function parseRelease(payload: unknown): LatestRelease | null {
  if (!payload || typeof payload !== 'object') return null;
  const release = payload as GitHubReleasePayload;
  if (release.draft === true || release.prerelease === true) return null;
  if (typeof release.tag_name !== 'string' || !Array.isArray(release.assets)) return null;

  const assets = release.assets.map(toAsset).filter((asset): asset is ReleaseAsset => asset !== null);
  const builds: LatestRelease['builds'] = {};
  for (const id of Object.keys(MATCHERS) as BuildId[]) {
    const match = assets.find((asset) => MATCHERS[id].test(asset.name));
    if (match) builds[id] = match;
  }

  return {
    tag: release.tag_name,
    pageUrl: typeof release.html_url === 'string' ? release.html_url : RELEASES_PAGE_URL,
    publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
    builds,
  };
}

/**
 * The API payload is untrusted input that ends up in an `href`: only a GitHub-hosted download URL
 * is accepted, so a tampered or proxied response cannot point a download button anywhere else.
 */
function toAsset(raw: unknown): ReleaseAsset | null {
  if (!raw || typeof raw !== 'object') return null;
  const { name, browser_download_url: url, size } = raw as GitHubAssetPayload;
  if (typeof name !== 'string' || typeof url !== 'string') return null;
  if (!url.startsWith(GITHUB_ASSET_ORIGIN)) return null;
  return { name, url, size: typeof size === 'number' ? size : 0 };
}

/** "425 MB", for the line under a build. Decimal megabytes, as the OS download bar shows them. */
export function formatSize(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const megabytes = bytes / 1_000_000;
  return megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${Math.round(megabytes)} MB`;
}

/** Where a build's button goes: the file itself, or the releases page when the file is missing. */
export function buildHref(release: LatestRelease | null, id: BuildId): string {
  return release?.builds[id]?.url ?? release?.pageUrl ?? RELEASES_PAGE_URL;
}
