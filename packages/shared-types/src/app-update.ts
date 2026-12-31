/**
 * In-app updates: what the desktop main process tells the editor, and what the editor may ask
 * of it (ADR 0222). The main process owns the state; the editor only draws it and sends the
 * four requests below.
 */

/**
 * Where an update stands.
 *
 * - `unsupported`: this build cannot check at all (a development build, or no feed).
 * - `idle`: nothing checked yet in this session.
 * - `checking`: asking the feed.
 * - `up-to-date`: the feed's version is not newer than this one.
 * - `available`: a newer version exists and is not downloaded.
 * - `downloading`: fetching it; `progress` moves.
 * - `ready`: downloaded and verified; restarting installs it.
 * - `installing`: the app is closing to install.
 * - `error`: the last request failed; `error.during` says which, and the offer it interrupted
 *   is kept in `version`.
 */
export type AppUpdatePhase =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

/** Why this build cannot update itself in place. */
export type AppUpdateManualReason =
  /** macOS is running the app from a read-only copy; it has to be moved to Applications. */
  | 'not-in-applications'
  /** The app's folder cannot be written by this user. */
  | 'folder-not-writable'
  /** This package format has no in-place update (a `.deb`, an unpacked build). */
  | 'package-format';

/** Why this build cannot check for updates. */
export type AppUpdateUnsupportedReason = 'development-build' | 'no-feed';

/** Download progress. */
export interface AppUpdateProgress {
  /** 0–100. */
  readonly percent: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
  readonly bytesPerSecond: number;
}

/** What went wrong, in words for the editor. No stack traces or raw error codes. */
export interface AppUpdateError {
  readonly during: 'check' | 'download' | 'install';
  readonly message: string;
}

/** How the last restart-to-update ended, shown once after the app comes back. */
export interface AppUpdateInstallResult {
  /** `applied`: the app is now on `to`. `not-applied`: it is still on `from`. */
  readonly outcome: 'applied' | 'not-applied';
  readonly from: string;
  readonly to: string;
}

/**
 * How long the desktop app waits for the notes of a version it offers. The editor shows a
 * placeholder for exactly as long, so notes never arrive after it has given up on them.
 */
export const RELEASE_NOTES_TIME_LIMIT_MS = 4_000;

/** Everything the editor needs to draw the update UI. */
export interface AppUpdateState {
  readonly phase: AppUpdatePhase;
  /** The version running now. */
  readonly currentVersion: string;
  /** The newer version on offer, from `available` onward (kept through an `error`). */
  readonly version: string | null;
  /** The page with this release's notes and installers; null when the feed names none. */
  readonly releasePageUrl: string | null;
  /**
   * What is new in `version`, as Markdown without a title; null while the notes are on their way
   * and when there are none to show. Text from the network: draw it, never run it.
   */
  readonly releaseNotes: string | null;
  /**
   * Set when a newer version can be found but not installed in place. The editor then offers
   * the release page instead of Download and Restart.
   */
  readonly manual: AppUpdateManualReason | null;
  readonly unsupported: AppUpdateUnsupportedReason | null;
  readonly progress: AppUpdateProgress | null;
  readonly error: AppUpdateError | null;
  /** When the feed last answered, in epoch milliseconds. */
  readonly lastCheckedAt: number | null;
  /** The outcome of the last install, until the editor acknowledges it. */
  readonly installResult: AppUpdateInstallResult | null;
}

/** The update part of the desktop bridge (`window.framepilot.updates`). */
export interface AppUpdateBridge {
  /** The state now. */
  getState(): Promise<AppUpdateState>;
  /** Ask the feed now. Resolves with the state once the check has ended either way. */
  check(): Promise<AppUpdateState>;
  /** Start downloading the version on offer. Progress and the outcome arrive through `onState`. */
  download(): Promise<void>;
  /** Close the app, install the downloaded version and start it again. */
  restartToInstall(): Promise<void>;
  /** Open the release page in the browser. */
  openReleasePage(): Promise<void>;
  /** Forget `installResult` once the editor has shown it. */
  acknowledgeInstallResult(): Promise<void>;
  /** Hear every state change. Returns the function that stops listening. */
  onState(listener: (state: AppUpdateState) => void): () => void;
}
