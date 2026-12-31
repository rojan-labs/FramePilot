import type { AppUpdateProgress } from '@framepilot/shared-types';

/** Hears download progress as often as the source reports it; the service slows it down. */
export type ProgressListener = (progress: AppUpdateProgress) => void;

/**
 * How one platform finds, fetches and installs an update. The state machine
 * (`update-service.ts`) is the only caller and decides when each step may run.
 */
export interface UpdateBackend {
  /** The feed's version when it is newer than this build, else null. */
  findNewerVersion(): Promise<string | null>;
  /**
   * An update an earlier session downloaded, verified again; null when there is none. This,
   * `download` and `assertInstallable` reject with `NotReplaceableError` when this copy turns out
   * not to be replaceable.
   */
  restoreDownloaded(): Promise<string | null>;
  /** Fetch and verify `version`. Rejects, leaving nothing behind, when either fails. */
  download(version: string, onProgress: ProgressListener): Promise<void>;
  /** Rejects when the downloaded update can no longer be installed. Runs before quitting. */
  assertInstallable(version: string): Promise<void>;
  /** A free path for the old app during the install, or null when none is kept. Synchronous. */
  planBackup(): string | null;
  /**
   * Hand over to the installer. Synchronous: it runs as the app exits.
   *
   * @param backupApp - What {@link planBackup} returned.
   */
  install(backupApp: string | null): void;
  /** Delete the old app an install kept, given the path recorded for it. */
  removeBackup(backupApp: string): Promise<void>;
  /** Forget a downloaded update the feed no longer offers. */
  discardDownloaded(): Promise<void>;
}
