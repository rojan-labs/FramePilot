/**
 * The note left behind before quitting to install, so the next launch can say how it ended.
 */
import type { AppUpdateInstallResult } from '@framepilot/shared-types';
import { jsonFileStore, type JsonFileStore } from './json-file-store.js';
import { isReleaseVersion } from './version.js';

/** The note's file name, under the app's userData folder. */
export const INSTALL_RECORD_FILE = 'update-install.json';

/** An install that was started. */
export interface InstallRecord {
  readonly from: string;
  readonly to: string;
  /** Epoch milliseconds. */
  readonly at: number;
  /** Where the installer was told to keep the old app; null when it keeps none, or once deleted. */
  readonly backupApp: string | null;
}

/** Where the note is kept. */
export type InstallRecordStore = JsonFileStore<InstallRecord>;

/** The note as one JSON file. */
export function fileInstallRecordStore(file: string): InstallRecordStore {
  return jsonFileStore(file, ({ from, to, at, backupApp }) => {
    if (typeof from !== 'string' || typeof to !== 'string' || typeof at !== 'number') return null;
    if (!isReleaseVersion(from) || !isReleaseVersion(to)) return null;
    return { from, to, at, backupApp: typeof backupApp === 'string' ? backupApp : null };
  });
}

/**
 * How the recorded install ended, judged by the version running now.
 *
 * @returns Null when the app is on neither version: someone installed another build by hand
 *   since, and both outcomes would be untrue.
 */
export function installResultFor(
  record: InstallRecord,
  currentVersion: string,
): AppUpdateInstallResult | null {
  const { from, to } = record;
  if (currentVersion === to) return { outcome: 'applied', from, to };
  if (currentVersion === from) return { outcome: 'not-applied', from, to };
  return null;
}
