/**
 * electron-updater behind the two seams the updater uses: finding a newer version (every
 * platform) and installing it (Windows and Linux AppImage).
 *
 * The concrete `autoUpdater` is **injected** rather than imported at module load, so this logic
 * is unit-testable without the dependency (and the test graph never resolves an Electron-only
 * module). {@link loadAutoUpdater} performs the real dynamic import, in packaged builds only.
 * The update feed is configured in `electron-builder.yml`.
 */
import { type AppUpdateProgress } from '@framepilot/shared-types';
import type { UpdateChannel, UpdateCheckResult, UpdateProvider } from './channel.js';
import type { ProgressListener, UpdateBackend } from './update-backend.js';

/** electron-updater's `download-progress` payload. */
export interface DownloadProgressLike {
  readonly percent: number;
  readonly transferred: number;
  readonly total: number;
  readonly bytesPerSecond: number;
}

/** The slice of electron-updater's `autoUpdater` a check depends on (keeps it mockable). */
export interface AutoUpdaterLike {
  channel: string | null;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<{
    isUpdateAvailable?: boolean;
    updateInfo?: { version?: string };
  } | null>;
}

/** What installing through electron-updater needs on top of a check. */
export interface InstallingAutoUpdaterLike extends AutoUpdaterLike {
  disableDifferentialDownload: boolean;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
  on(event: 'download-progress', listener: (progress: DownloadProgressLike) => void): unknown;
  off(event: 'download-progress', listener: (progress: DownloadProgressLike) => void): unknown;
}

/**
 * electron-updater's `autoUpdater`. Read from the default export on purpose: the package is
 * CommonJS and defines `autoUpdater` with a getter, which Node does not turn into a named export.
 * The types say `import { autoUpdater }` works; in the installed app it is undefined.
 *
 * @param load - The import, replaceable in tests.
 */
export async function loadAutoUpdater(
  load: () => Promise<{ readonly default: { readonly autoUpdater: unknown } }> = () =>
    import('electron-updater'),
): Promise<InstallingAutoUpdaterLike> {
  const { default: electronUpdater } = await load();
  // Its own types carry far more than the slice we inject; the slice is checked by its tests.
  return electronUpdater.autoUpdater as InstallingAutoUpdaterLike;
}

/**
 * Wrap an electron-updater `autoUpdater` as an {@link UpdateProvider}. Sets the release channel
 * and turns off everything it would do by itself: a download is over 400 MB, and quitting the
 * app must not install anything the user did not ask for.
 */
export function createAutoUpdaterProvider(updater: AutoUpdaterLike): UpdateProvider {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  return {
    async checkForUpdates(channel: UpdateChannel): Promise<UpdateCheckResult> {
      updater.channel = channel;
      // electron-updater's `channel` setter turns downgrades on, which would offer an OLDER
      // feed version as an update. Only a newer version is one.
      updater.allowDowngrade = false;
      const result = await updater.checkForUpdates();
      // `updateInfo` names the feed's version whether or not it is newer than this build;
      // `isUpdateAvailable` is electron-updater's own comparison.
      const version =
        result?.isUpdateAvailable === true ? (result.updateInfo?.version ?? null) : null;
      return { channel, updateAvailable: version !== null, version };
    },
  };
}

const toAppProgress = (progress: DownloadProgressLike): AppUpdateProgress => ({
  percent: progress.percent,
  transferredBytes: progress.transferred,
  totalBytes: progress.total,
  bytesPerSecond: progress.bytesPerSecond,
});

/**
 * The Windows (NSIS) and Linux (AppImage) {@link UpdateBackend}. electron-updater checks the
 * file against the feed's own SHA-512, and keeps a finished download in its cache, so asking
 * again after a restart does not fetch it twice.
 *
 * @param updater - electron-updater's `autoUpdater`.
 * @param findNewerVersion - The check, shared with macOS.
 */
export function createElectronUpdaterBackend(
  updater: InstallingAutoUpdaterLike,
  findNewerVersion: () => Promise<string | null>,
): UpdateBackend {
  // A partial download needs the old release's block map at the feed's address, which always
  // serves the newest release only.
  updater.disableDifferentialDownload = true;
  return {
    findNewerVersion,
    restoreDownloaded: () => Promise.resolve(null),
    async download(_version: string, onProgress: ProgressListener): Promise<void> {
      const listener = (progress: DownloadProgressLike): void =>
        onProgress(toAppProgress(progress));
      updater.on('download-progress', listener);
      try {
        await updater.downloadUpdate();
      } finally {
        updater.off('download-progress', listener);
      }
    },
    assertInstallable: () => Promise.resolve(),
    planBackup: () => null,
    install: () => updater.quitAndInstall(true, true),
    removeBackup: () => Promise.resolve(),
    discardDownloaded: () => Promise.resolve(),
  };
}
