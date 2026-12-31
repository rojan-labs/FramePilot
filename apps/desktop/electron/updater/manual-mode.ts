/**
 * Decide whether this installed copy can replace itself, before offering to download anything.
 */
import path from 'node:path';
import type { AppUpdateManualReason } from '@framepilot/shared-types';

/** What the decision depends on, injected so it is testable on any platform. */
export interface InstallLocation {
  readonly platform: NodeJS.Platform;
  readonly execPath: string;
  /** `process.env.APPIMAGE`: the running AppImage's own path. */
  readonly appImage: string | undefined;
  readonly canWrite: (target: string) => boolean;
}

/**
 * The `.app` bundle an executable belongs to.
 *
 * @param execPath - e.g. `/Applications/FramePilot.app/Contents/MacOS/FramePilot`.
 * @returns The bundle's path, or null when the executable is not inside one.
 */
export function appBundlePath(execPath: string): string | null {
  const bundle = path.posix.resolve(path.posix.dirname(execPath), '..', '..');
  return bundle.endsWith('.app') ? bundle : null;
}

function macManualReason(location: InstallLocation): AppUpdateManualReason | null {
  // Gatekeeper runs a quarantined app that was never moved from a random read-only mount.
  if (location.execPath.includes('/AppTranslocation/')) return 'not-in-applications';
  const bundle = appBundlePath(location.execPath);
  if (bundle === null) return 'package-format';
  if (location.canWrite(path.posix.dirname(bundle)) && location.canWrite(bundle)) return null;
  // Opened straight from the disk image: the remedy is to move it, not to fix permissions.
  return bundle.startsWith('/Volumes/') ? 'not-in-applications' : 'folder-not-writable';
}

function linuxManualReason(location: InstallLocation): AppUpdateManualReason | null {
  if (location.appImage === undefined || location.appImage === '') return 'package-format';
  return location.canWrite(path.posix.dirname(location.appImage)) ? null : 'folder-not-writable';
}

/** Why this copy cannot install an update in place, or null when it can. */
export function detectManualReason(location: InstallLocation): AppUpdateManualReason | null {
  if (location.platform === 'darwin') return macManualReason(location);
  if (location.platform === 'linux') return linuxManualReason(location);
  return null;
}
