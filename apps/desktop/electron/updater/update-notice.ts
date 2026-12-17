/**
 * Tell the user a newer release exists and send them to its download page.
 *
 * Releases ship unsigned (docs/adr/0204-unsigned-github-releases.md). An unsigned macOS
 * app cannot replace itself (Squirrel.Mac requires a Developer ID signature), so every
 * platform gets the same flow: a prompt, and a link to the GitHub release page. The page
 * comes from the update feed this build was packaged with (`app-update.yml`, written by
 * electron-builder from `publish.url`), so the feed and the link can never disagree.
 */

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

/** The two Electron calls the notice needs, injected so it is testable without Electron. */
export interface UpdateNoticeDeps {
  showMessageBox(options: {
    type: 'info';
    buttons: string[];
    defaultId: number;
    cancelId: number;
    message: string;
    detail: string;
  }): Promise<{ response: number }>;
  openExternal(url: string): Promise<void>;
}

const DOWNLOAD_BUTTON = 0;

/**
 * Ask the user whether to open the release page for `version`, and open it if they agree.
 *
 * @param version - The newer version the feed offers.
 * @param releasePageUrl - Where to send them (from {@link releasePageFromFeedUrl}).
 * @param deps - Electron's dialog and shell.
 * @returns True when the user chose to download.
 */
export async function notifyUpdateAvailable(
  version: string,
  releasePageUrl: string,
  deps: UpdateNoticeDeps,
): Promise<boolean> {
  const { response } = await deps.showMessageBox({
    type: 'info',
    buttons: ['Download', 'Later'],
    defaultId: DOWNLOAD_BUTTON,
    cancelId: 1,
    message: `FramePilot ${version} is available`,
    detail:
      'Download the new version from the release page and install it over this one. ' +
      'Your projects and settings are kept.',
  });
  if (response !== DOWNLOAD_BUTTON) return false;
  await deps.openExternal(releasePageUrl);
  return true;
}
