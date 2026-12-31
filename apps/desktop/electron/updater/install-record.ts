/**
 * The note left behind before quitting to install, so the next launch can say how it ended.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AppUpdateInstallResult } from '@framepilot/shared-types';
import { isReleaseVersion } from './version.js';

/** The note's file name, under the app's userData folder. */
export const INSTALL_RECORD_FILE = 'update-install.json';

/** An install that was started. */
export interface InstallRecord {
  readonly from: string;
  readonly to: string;
  /** Epoch milliseconds. */
  readonly at: number;
}

/** Where the note is kept. Writing is synchronous: it happens while the app is quitting. */
export interface InstallRecordStore {
  read(): InstallRecord | null;
  write(record: InstallRecord): void;
  clear(): void;
}

function parseRecord(text: string): InstallRecord | null {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null) return null;
  const { from, to, at } = value as Record<string, unknown>;
  if (typeof from !== 'string' || typeof to !== 'string' || typeof at !== 'number') return null;
  return isReleaseVersion(from) && isReleaseVersion(to) ? { from, to, at } : null;
}

/** The note as one JSON file. A missing or damaged file reads as no note. */
export function fileInstallRecordStore(file: string): InstallRecordStore {
  return {
    read: () => {
      try {
        return parseRecord(readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    },
    write: (record) => writeFileSync(file, `${JSON.stringify(record)}\n`),
    clear: () => rmSync(file, { force: true }),
  };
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
