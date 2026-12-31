/**
 * What the update surfaces say and offer for each {@link AppUpdateState}.
 *
 * The top-bar button, Settings → About and the toasts all read their words from here, so one
 * update can never be described two ways at once.
 */
import type {
  AppUpdateManualReason,
  AppUpdateProgress,
  AppUpdateState,
  AppUpdateUnsupportedReason,
} from '@framepilot/shared-types';

/** The verb for installing a downloaded update, on every surface. */
export const RESTART_LABEL = 'Restart to update';

/** The last step of a download: everything has arrived and is being unpacked and checked. */
export const CHECKING_DOWNLOAD_LABEL = 'Checking the download…';
/** The same step where there is room for one word: the top bar and a button. */
const CHECKING_LABEL = 'Checking…';

const BYTES_PER_MB = 1_000_000;
const BYTES_PER_GB = 1_000_000_000;
/** Below this many units a decimal still says something ("4.2 MB"); above it, it is noise. */
const WHOLE_UNITS_FROM = 10;

const MANUAL_REASON_COPY: Record<AppUpdateManualReason, string> = {
  'not-in-applications': 'Move FramePilot to your Applications folder to update in place.',
  'folder-not-writable': "This copy can't be replaced from inside the app.",
  'package-format': 'This package updates through a new download.',
};

const UNSUPPORTED_COPY: Record<AppUpdateUnsupportedReason, string> = {
  'development-build': 'Updates are off in development builds.',
  'no-feed': 'This build has no update source.',
};

/** What pressing an update button does. `busy` is a label for work already under way. */
export type UpdateActionKind = 'check' | 'download' | 'restart' | 'open-page' | 'retry' | 'busy';

/** The one button a surface offers for a state. */
export interface UpdateAction {
  readonly kind: UpdateActionKind;
  readonly label: string;
}

/** The compact top-bar button for a state. */
export interface UpdatePill {
  readonly tone: 'available' | 'downloading' | 'verifying' | 'ready' | 'error' | 'installing';
  readonly label: string;
  /** Contains the visible label, so voice control can press what it reads. */
  readonly accessibleName: string;
}

/**
 * Whole percent, held inside 0 to 100 whatever the downloader reports. 100 means everything has
 * arrived, so 99.6 stays 99.
 */
export function wholePercent(progress: AppUpdateProgress | null): number {
  if (progress === null || !Number.isFinite(progress.percent)) return 0;
  if (progress.percent >= 100) return 100;
  return Math.min(99, Math.max(0, Math.round(progress.percent)));
}

/**
 * Whether the download has arrived and the host is unpacking and checking it. That takes several
 * seconds on macOS and reports no progress, so a bar resting at 100% would look stuck.
 */
export function isCheckingDownload(state: AppUpdateState): boolean {
  return state.phase === 'downloading' && wholePercent(state.progress) === 100;
}

function formatUnits(bytes: number, bytesPerUnit: number): string {
  const units = Math.max(0, bytes) / bytesPerUnit;
  const rounded = units >= WHOLE_UNITS_FROM ? Math.round(units) : Math.round(units * 10) / 10;
  return String(rounded);
}

/**
 * How much of a download has arrived, in one shared unit.
 *
 * @returns `180 of 425 MB`, or `180 MB` while the total is not known.
 */
export function formatDownloaded({ transferredBytes, totalBytes }: AppUpdateProgress): string {
  const inGigabytes = Math.max(totalBytes, transferredBytes) >= BYTES_PER_GB;
  const bytesPerUnit = inGigabytes ? BYTES_PER_GB : BYTES_PER_MB;
  const unit = inGigabytes ? 'GB' : 'MB';
  const transferred = formatUnits(transferredBytes, bytesPerUnit);
  if (totalBytes <= 0) return `${transferred} ${unit}`;
  return `${transferred} of ${formatUnits(totalBytes, bytesPerUnit)} ${unit}`;
}

/** `Checked just now`, `Checked 2 minutes ago`, `Checked 3 days ago`. */
export function formatLastChecked(checkedAt: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - checkedAt) / 60_000);
  if (minutes < 1) return 'Checked just now';
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const [value, unit] =
    days > 0 ? [days, 'day'] : hours > 0 ? [hours, 'hour'] : [minutes, 'minute'];
  return `Checked ${String(value)} ${unit}${value === 1 ? '' : 's'} ago`;
}

/** Why this build sends the editor to the download page, or null when it updates in place. */
export function manualReasonCopy(state: AppUpdateState): string | null {
  return state.manual === null ? null : MANUAL_REASON_COPY[state.manual];
}

/**
 * The top-bar button for a state, or null when the bar stays as it was.
 *
 * Checking never shows: most checks run in the background, and a spinner nobody asked for is
 * noise. A failed check with nothing on offer stays out of the bar for the same reason.
 */
export function updatePill(state: AppUpdateState): UpdatePill | null {
  const version = state.version ?? '';
  switch (state.phase) {
    case 'available':
      return {
        tone: 'available',
        label: 'Update',
        accessibleName: `Update to FramePilot ${version}`,
      };
    case 'downloading': {
      if (isCheckingDownload(state)) {
        return {
          tone: 'verifying',
          label: CHECKING_LABEL,
          accessibleName: `${CHECKING_LABEL} FramePilot ${version}`,
        };
      }
      const label = `${String(wholePercent(state.progress))}%`;
      return {
        tone: 'downloading',
        label,
        accessibleName: `Downloading FramePilot ${version}, ${label}`,
      };
    }
    case 'ready':
      return { tone: 'ready', label: RESTART_LABEL, accessibleName: RESTART_LABEL };
    case 'installing':
      return { tone: 'installing', label: 'Restarting…', accessibleName: 'Restarting…' };
    case 'error':
      return state.version === null
        ? null
        : {
            tone: 'error',
            label: 'Update',
            accessibleName: `Update to FramePilot ${version}, needs attention`,
          };
    default:
      return null;
  }
}

/** The popover's button; null while there is nothing to press. */
export function popoverAction(state: AppUpdateState): UpdateAction | null {
  switch (state.phase) {
    case 'available':
      return state.manual === null
        ? { kind: 'download', label: 'Download' }
        : { kind: 'open-page', label: 'Open download page' };
    case 'ready':
      return { kind: 'restart', label: RESTART_LABEL };
    case 'error':
      return { kind: 'retry', label: 'Try again' };
    default:
      return null;
  }
}

/** The one button in Settings → About; null when this build cannot check at all. */
export function settingsAction(state: AppUpdateState): UpdateAction | null {
  switch (state.phase) {
    case 'unsupported':
      return null;
    case 'idle':
      return { kind: 'check', label: 'Check for updates' };
    case 'checking':
      return { kind: 'busy', label: CHECKING_LABEL };
    case 'up-to-date':
      return { kind: 'check', label: 'Check again' };
    case 'available':
      return state.manual === null
        ? { kind: 'download', label: `Download ${state.version ?? ''}`.trim() }
        : { kind: 'open-page', label: 'Open download page' };
    case 'downloading':
      return { kind: 'busy', label: isCheckingDownload(state) ? CHECKING_LABEL : 'Downloading…' };
    case 'ready':
      return { kind: 'restart', label: RESTART_LABEL };
    case 'installing':
      return { kind: 'busy', label: 'Restarting…' };
    case 'error':
      return { kind: 'retry', label: 'Try again' };
  }
}

/** The status sentence in Settings → About, without the percent (see `AboutSettings`). */
export function statusCopy(state: AppUpdateState): string {
  const version = state.version ?? '';
  switch (state.phase) {
    case 'unsupported':
      return UNSUPPORTED_COPY[state.unsupported ?? 'no-feed'];
    case 'idle':
      return 'Not checked yet';
    case 'checking':
      return 'Checking for updates…';
    case 'up-to-date':
      return "You're on the latest version";
    case 'available':
      return `Version ${version} is available`;
    case 'downloading':
      return isCheckingDownload(state) ? CHECKING_DOWNLOAD_LABEL : `Downloading ${version}`;
    case 'ready':
      return `Version ${version} is ready to install`;
    case 'installing':
      return 'Restarting…';
    case 'error':
      return state.error?.message ?? 'The update did not finish.';
  }
}

/** What a restart will do to the work in progress, naming only what is really running. */
export function restartConsequences({
  projectOpen,
  exportRunning,
  agentRunning,
}: {
  readonly projectOpen: boolean;
  readonly exportRunning: boolean;
  readonly agentRunning: boolean;
}): string {
  const saved = projectOpen
    ? 'Your project is saved first.'
    : 'FramePilot closes and opens again on the new version.';
  if (exportRunning && agentRunning) {
    return `${saved} The running export and AI edit will be stopped.`;
  }
  if (exportRunning) return `${saved} The running export will be stopped.`;
  if (agentRunning) return `${saved} The running AI edit will be stopped.`;
  return saved;
}
