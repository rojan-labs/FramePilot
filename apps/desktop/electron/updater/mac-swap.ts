/**
 * Replace the installed macOS app after it has quit.
 *
 * Squirrel.Mac installs an update only into an app signed with a Developer ID, and these builds
 * are ad-hoc signed, so the updater does the swap itself. A running app cannot replace itself
 * and start again, hence a short shell script that outlives it.
 */
import { spawn } from 'node:child_process';

/** How long the script waits for the app to exit before giving up, leaving everything as it was. */
const EXIT_WAIT_SECONDS = 60;

/**
 * The script. Every path arrives as an argument and is only ever used quoted, so no path can
 * be read as shell text. `mv` onto an existing folder would move INTO it, so each target is
 * checked to be absent first. Nothing is deleted but the backup this run made and the staging
 * folder: whatever else sits at one of the paths belongs to someone.
 */
export const MAC_SWAP_SCRIPT = `
pid=$1; installed=$2; staged=$3; backup=$4; staging=$5; opener=$6; limit=$7
start() { "$opener" "$1" || { sleep 1; "$opener" "$1"; }; }
waited=0
while kill -0 "$pid" 2>/dev/null; do
  [ "$waited" -ge "$limit" ] && exit 1
  sleep 1
  waited=$((waited + 1))
done
if [ ! -d "$staged" ] || [ -e "$backup" ] || [ -L "$backup" ] || ! mv "$installed" "$backup"; then
  start "$installed"
  exit 1
fi
if [ ! -e "$installed" ] && mv "$staged" "$installed"; then
  start "$installed"
  rm -rf "$backup" "$staging"
  exit 0
fi
if [ ! -e "$installed" ] && [ ! -L "$installed" ]; then mv "$backup" "$installed"; fi
start "$installed"
exit 1
`;

/** The paths one swap works on; all on the same volume, so each move is a rename. */
export interface MacSwapPaths {
  readonly installedApp: string;
  readonly stagedApp: string;
  /** Must be unused (`mac-backup.ts`); the swap refuses to run otherwise. */
  readonly backupApp: string;
  readonly stagingFolder: string;
}

/** Overrides for tests. */
export interface MacSwapOptions {
  readonly opener?: string;
  readonly waitSeconds?: number;
}

/**
 * The `/bin/sh` arguments for one swap.
 *
 * @param pid - The process to wait for: this app.
 */
export function macSwapArguments(
  pid: number,
  paths: MacSwapPaths,
  options: MacSwapOptions = {},
): string[] {
  return [
    '-c',
    MAC_SWAP_SCRIPT,
    'framepilot-update',
    String(pid),
    paths.installedApp,
    paths.stagedApp,
    paths.backupApp,
    paths.stagingFolder,
    options.opener ?? '/usr/bin/open',
    String(options.waitSeconds ?? EXIT_WAIT_SECONDS),
  ];
}

/** Start the swap in its own process group, so it survives this app. */
export function startMacSwap(paths: MacSwapPaths): void {
  spawn('/bin/sh', macSwapArguments(process.pid, paths), {
    detached: true,
    stdio: 'ignore',
    cwd: '/',
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
  }).unref();
}
