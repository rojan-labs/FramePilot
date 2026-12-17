/**
 * electron-updater–backed {@link UpdateProvider} (plan/PLAN.md Phase 8 —
 * "Signed desktop builds … auto-update").
 *
 * The concrete `autoUpdater` from `electron-updater` is **injected** rather than
 * imported at module load, so this logic is unit-testable without the dependency
 * (and the test graph never resolves an Electron-only module). `main.ts` performs
 * the real dynamic `import('electron-updater')` in packaged builds and passes its
 * `autoUpdater` here. The update feed is configured in `electron-builder.yml`;
 * see docs/guides/release-checklist-v1.md.
 */
import type { UpdateChannel, UpdateCheckResult, UpdateProvider } from './channel.js';

/** The slice of electron-updater's `autoUpdater` we depend on (keeps it mockable). */
export interface AutoUpdaterLike {
  channel: string | null;
  autoDownload: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<{
    isUpdateAvailable?: boolean;
    updateInfo?: { version?: string };
  } | null>;
}

/**
 * Wrap an electron-updater `autoUpdater` as an {@link UpdateProvider}. Sets the
 * release channel and disables silent auto-download: builds ship unsigned, and an
 * unsigned macOS app cannot install an update in place, so the user is sent to the
 * release page instead (see `update-notice.ts`).
 */
export function createAutoUpdaterProvider(updater: AutoUpdaterLike): UpdateProvider {
  updater.autoDownload = false;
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
