/**
 * Is a file on removable media — an SD card, a card reader, a mounted disk image? (ADR 0201)
 *
 * WHY it matters: the bin links footage in place instead of copying it. That is right for a
 * project folder, an internal disk or an external SSD the editor keeps plugged in, and wrong
 * for a camera card: the card is ejected and reused, and every clip linked to it goes offline.
 * Premiere's answer is the ingest copy; ours is to copy exactly when the volume is removable.
 *
 * macOS only. Elsewhere this answers `false` and the link is attempted; Windows without
 * developer mode refuses the link, and the importer copies then.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { createLogger } from '@framepilot/shared-types';

const log = createLogger('desktop:volume-kind');

/** Where macOS mounts every non-boot volume. */
const VOLUMES_DIR = '/Volumes';

/** `diskutil` bus protocols that are removable however the disk reports itself. */
const REMOVABLE_BUS_PROTOCOLS: ReadonlySet<string> = new Set(['Secure Digital', 'Disk Image']);

/** Long enough for a spun-down disk to answer; short enough not to stall an import. */
const DISKUTIL_TIMEOUT_MS = 5_000;

/** Runs `diskutil info -plist <mountPoint>` and resolves its XML output. */
export type DiskutilRunner = (mountPoint: string) => Promise<string>;

/**
 * The mount point `/Volumes/<name>` a macOS path lives on, or `null` for the boot volume.
 *
 * @param realPath - A symlink-free absolute path (the boot volume's `/Volumes/Macintosh HD`
 *   link resolves to `/`, so it never reaches here as a mount point).
 */
export function volumeMountPoint(realPath: string): string | null {
  if (!realPath.startsWith(`${VOLUMES_DIR}/`)) return null;
  const name = realPath.slice(VOLUMES_DIR.length + 1).split('/')[0];
  return name ? path.posix.join(VOLUMES_DIR, name) : null;
}

/**
 * Read removability out of `diskutil info -plist` XML.
 *
 * `RemovableMedia` is true for SD cards, card readers and USB sticks; an external SSD reports
 * false (it is a fixed disk on a removable bus), which is exactly the split an editor wants.
 */
export function isRemovableFromDiskutilPlist(xml: string): boolean {
  if (/<key>RemovableMedia<\/key>\s*<true\s*\/>/.test(xml)) return true;
  const protocol = /<key>BusProtocol<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1];
  return protocol !== undefined && REMOVABLE_BUS_PROTOCOLS.has(protocol);
}

const runDiskutil: DiskutilRunner = (mountPoint) =>
  new Promise((resolve, reject) => {
    execFile(
      '/usr/sbin/diskutil',
      ['info', '-plist', mountPoint],
      { timeout: DISKUTIL_TIMEOUT_MS },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/**
 * A removability probe, cached per mount point for the session (a volume does not change
 * kind while mounted, and a 200-file drop from one card must not run `diskutil` 200 times).
 *
 * @param platform - `process.platform`; only `darwin` is probed.
 * @param run - `diskutil` runner, injected for tests.
 * @returns `(realPath) => Promise<boolean>`; a failed probe answers `false` (link), because a
 *   link to a card that is then ejected is recoverable by relink, while a copy is not undone.
 */
export function createRemovableVolumeProbe(
  platform: NodeJS.Platform = process.platform,
  run: DiskutilRunner = runDiskutil,
): (realPath: string) => Promise<boolean> {
  const cache = new Map<string, Promise<boolean>>();
  return (realPath) => {
    if (platform !== 'darwin') return Promise.resolve(false);
    const mountPoint = volumeMountPoint(realPath);
    if (mountPoint === null) return Promise.resolve(false);
    let known = cache.get(mountPoint);
    if (known === undefined) {
      known = run(mountPoint).then(isRemovableFromDiskutilPlist, (error: unknown) => {
        log.warn('diskutil probe failed; linking', {
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
      cache.set(mountPoint, known);
    }
    return known;
  };
}
