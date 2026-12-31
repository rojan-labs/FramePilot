/** The name the old macOS app keeps while a swap replaces it. */
import { lstatSync } from 'node:fs';
import path from 'node:path';

const APP_SUFFIX = '.app';

const backupStem = (installedApp: string): string =>
  `${path.basename(installedApp, APP_SUFFIX)} (previous)`;

/**
 * A free name beside the installed app: "FramePilot (previous).app", then "… 2.app", "… 3.app".
 * An app already using a name may be the user's own, so it is never reused.
 *
 * Visible and still an app on purpose: if the Mac loses power between the two renames, this is the
 * copy the user has to be able to find and open.
 */
export function unusedBackupPath(installedApp: string): string {
  const stem = path.join(path.dirname(installedApp), backupStem(installedApp));
  let candidate = `${stem}${APP_SUFFIX}`;
  for (let number = 2; lstatSync(candidate, { throwIfNoEntry: false }) !== undefined; number += 1) {
    candidate = `${stem} ${number}${APP_SUFFIX}`;
  }
  return candidate;
}

/** Whether `target` is a path {@link unusedBackupPath} could have chosen for this app. */
export function isBackupOf(target: string, installedApp: string): boolean {
  return (
    path.dirname(target) === path.dirname(installedApp) &&
    path.basename(target).startsWith(backupStem(installedApp)) &&
    target.endsWith(APP_SUFFIX)
  );
}
