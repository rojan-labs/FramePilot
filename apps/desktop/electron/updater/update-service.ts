/**
 * The update state machine (ADR 0222): one {@link AppUpdateState}, moved only by the user's
 * requests and the automatic checks, and broadcast on every change. Platform work is behind
 * {@link UpdateBackend}; nothing here touches Electron, the network or the disk.
 */
import {
  createLogger,
  type AppUpdateManualReason,
  type AppUpdateProgress,
  type AppUpdateState,
  type AppUpdateUnsupportedReason,
} from '@framepilot/shared-types';
import { installResultFor, type InstallRecord, type InstallRecordStore } from './install-record.js';
import type { UpdateBackend } from './update-backend.js';
import { NotReplaceableError, UPDATE_MESSAGES, userMessageFor } from './update-error.js';
import { isNewerVersion, isReleaseVersion } from './version.js';

const log = createLogger('desktop:updates');

/** Late enough not to compete with the app starting up. */
export const FIRST_CHECK_DELAY_MS = 15_000;
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** About four progress messages a second. */
export const PROGRESS_INTERVAL_MS = 250;

const NO_PROGRESS: AppUpdateProgress = {
  percent: 0,
  transferredBytes: 0,
  totalBytes: 0,
  bytesPerSecond: 0,
};

/** What the service is built from. */
export interface UpdateServiceOptions {
  readonly currentVersion: string;
  readonly releasePageUrl: string | null;
  readonly manual: AppUpdateManualReason | null;
  readonly unsupported: AppUpdateUnsupportedReason | null;
  readonly backend: UpdateBackend;
  readonly records: InstallRecordStore;
  /** The notes of a version on offer; null when it has none. May reject. */
  readonly loadReleaseNotes: (version: string) => Promise<string | null>;
  /** Ask the app to quit the normal way. The user may still refuse. */
  readonly quit: () => void;
  readonly broadcast: (state: AppUpdateState) => void;
  readonly now?: () => number;
}

/** Owns the update state of this app. */
export class UpdateService {
  private state: AppUpdateState;
  /** The version downloaded and verified, whatever the phase shows. */
  private downloaded: string | null = null;
  /** The version whose notes are being fetched. */
  private loadingNotesFor: string | null = null;
  private runningCheck: Promise<void> | null = null;
  private checkIsManual = false;
  private restoring: Promise<void> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly options: UpdateServiceOptions) {
    this.now = options.now ?? Date.now;
    this.state = {
      phase: options.unsupported === null ? 'idle' : 'unsupported',
      currentVersion: options.currentVersion,
      version: null,
      releasePageUrl: options.releasePageUrl,
      releaseNotes: null,
      manual: options.manual,
      unsupported: options.unsupported,
      progress: null,
      error: null,
      lastCheckedAt: null,
      installResult: null,
    };
  }

  getState(): AppUpdateState {
    return this.state;
  }

  /**
   * Report how the last install ended, take up an update downloaded earlier, and start the
   * automatic checks.
   *
   * @returns A function that stops the automatic checks.
   */
  start(): () => void {
    this.reportLastInstall();
    if (this.state.unsupported !== null) return () => undefined;
    if (this.state.manual === null) this.restoring = this.restoreDownloaded();
    const checkQuietly = (): void => void this.requestCheck(false);
    const first = setTimeout(checkQuietly, FIRST_CHECK_DELAY_MS);
    const repeated = setInterval(checkQuietly, CHECK_INTERVAL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(repeated);
    };
  }

  /** Ask the feed because the user asked. Resolves once the check has ended either way. */
  async check(): Promise<AppUpdateState> {
    await this.requestCheck(true);
    return this.state;
  }

  /** Start downloading the version on offer; the outcome arrives as a state. */
  download(): void {
    const { version, manual, phase } = this.state;
    const isOffered = phase === 'available' || phase === 'error' || phase === 'ready';
    if (version === null || manual !== null || !isOffered) {
      log.warn('downloadRefused', { phase, manual, version });
      return;
    }
    if (this.downloaded === version) {
      this.set({ phase: 'ready', error: null });
      return;
    }
    this.set({ phase: 'downloading', progress: NO_PROGRESS, error: null });
    void this.runDownload(version);
  }

  /** Check the download once more, then quit; {@link installOnQuit} does the rest. */
  async restartToInstall(): Promise<void> {
    const { version, phase, manual } = this.state;
    const isDownloaded = version !== null && this.downloaded === version;
    if (!isDownloaded || manual !== null || (phase !== 'ready' && phase !== 'error')) {
      log.warn('installRefused', { phase, manual, version });
      return;
    }
    this.set({ phase: 'installing', error: null });
    try {
      await this.options.backend.assertInstallable(version);
    } catch (error) {
      log.error('updateNotInstallable', { version, error: String(error) });
      this.downloaded = null;
      await this.options.backend.discardDownloaded();
      if (this.switchToManual(error)) return;
      const message = userMessageFor(error, UPDATE_MESSAGES.missing);
      this.set({ phase: 'error', error: { during: 'install', message } });
      return;
    }
    log.action('quittingToInstall', { version });
    this.options.quit();
  }

  /** The user chose not to quit after all: the update is still ready. */
  cancelInstall(): void {
    if (this.state.phase === 'installing') this.set({ phase: 'ready' });
  }

  /**
   * Hand over to the installer. Called when the app is certain to exit, after its own shutdown
   * work: starting an installer earlier would run it against an app the user may keep open.
   */
  installOnQuit(): void {
    const { phase, version, currentVersion } = this.state;
    if (phase !== 'installing' || version === null) return;
    try {
      // First, so an install that never happens is reported as such at the next launch.
      const backupApp = this.options.backend.planBackup();
      this.options.records.write({ from: currentVersion, to: version, at: this.now(), backupApp });
      this.options.backend.install(backupApp);
      log.action('installStarted', { from: currentVersion, to: version });
    } catch (error) {
      log.error('installFailedToStart', { version, error: String(error) });
    }
  }

  /** Forget the last install's outcome once the editor has shown it. */
  acknowledgeInstallResult(): void {
    this.options.records.clear();
    this.set({ installResult: null });
  }

  /** Development only: pretend the restart happened (`simulated-update.ts`). */
  finishSimulatedInstall(): void {
    const { version, currentVersion } = this.state;
    if (version === null) return;
    this.downloaded = null;
    this.set({
      phase: 'up-to-date',
      version: null,
      installResult: { outcome: 'applied', from: currentVersion, to: version },
    });
  }

  private set(change: Partial<AppUpdateState>): void {
    const next = { ...this.state, ...change };
    // Notes belong to one version, so they never outlive its offer.
    const isSameOffer = next.version === this.state.version;
    this.state = isSameOffer ? next : { ...next, releaseNotes: null };
    this.options.broadcast(this.state);
  }

  /**
   * Fetch the notes of the version on offer, unless they are here or on their way. The offer never
   * waits for them and a failure is never shown; the next check that finds the version tries again.
   */
  private async loadNotes(): Promise<void> {
    const { version, releaseNotes } = this.state;
    if (version === null || releaseNotes !== null || this.loadingNotesFor === version) return;
    this.loadingNotesFor = version;
    try {
      const loaded = await this.options.loadReleaseNotes(version);
      if (loaded !== null && this.state.version === version) this.set({ releaseNotes: loaded });
    } catch (error) {
      log.debug('releaseNotesUnavailable', { version, error: String(error) });
    } finally {
      if (this.loadingNotesFor === version) this.loadingNotesFor = null;
    }
  }

  private reportLastInstall(): void {
    const record = this.options.records.read();
    if (record === null) return;
    const installResult = installResultFor(record, this.options.currentVersion);
    log.action('lastInstall', { outcome: installResult?.outcome ?? 'superseded', to: record.to });
    if (installResult?.outcome === 'applied') void this.removeBackup(record);
    if (installResult === null) this.options.records.clear();
    else this.set({ installResult });
  }

  /** The new version runs, so the old app is not needed; after any other outcome it may be. */
  private async removeBackup(record: InstallRecord): Promise<void> {
    const { backupApp } = record;
    if (backupApp === null) return;
    try {
      // Forgotten first: later launches must not delete an app the user has since put there.
      this.options.records.write({ ...record, backupApp: null });
      await this.options.backend.removeBackup(backupApp);
    } catch (error) {
      log.warn('backupNotRemoved', { error: String(error) });
    }
  }

  /** Offer the release page instead when this copy turned out not to be replaceable. */
  private switchToManual(error: unknown): boolean {
    if (!(error instanceof NotReplaceableError)) return false;
    const phase = this.state.version === null ? this.state.phase : 'available';
    this.set({ phase, manual: error.reason, progress: null, error: null });
    return true;
  }

  private async restoreDownloaded(): Promise<void> {
    try {
      const version = await this.options.backend.restoreDownloaded();
      if (version === null) return;
      this.downloaded = version;
      this.set({ phase: 'ready', version });
      void this.loadNotes();
    } catch (error) {
      log.warn('restoreFailed', { error: String(error) });
      this.switchToManual(error);
    }
  }

  private isBusy(): boolean {
    return this.state.phase === 'downloading' || this.state.phase === 'installing';
  }

  private requestCheck(isManual: boolean): Promise<void> {
    if (this.state.unsupported !== null || this.isBusy()) return Promise.resolve();
    // A request during an automatic check joins it, and from then on the user sees its outcome.
    this.checkIsManual ||= isManual;
    this.runningCheck ??= this.runCheck().finally(() => {
      this.runningCheck = null;
      this.checkIsManual = false;
    });
    if (isManual) this.set({ phase: 'checking', error: null });
    return this.runningCheck;
  }

  private async runCheck(): Promise<void> {
    await this.restoring;
    const before = this.state;
    try {
      const found = await this.options.backend.findNewerVersion();
      if (found !== null && !isReleaseVersion(found)) {
        throw new Error(`The feed names an unusable version: ${found}`);
      }
      const newer =
        found !== null && isNewerVersion(found, this.state.currentVersion) ? found : null;
      log.action('updateCheck', { version: newer });
      await this.applyAnswer(newer);
    } catch (error) {
      log.warn('updateCheckFailed', { error: String(error), manual: this.checkIsManual });
      if (!this.checkIsManual || this.isBusy()) return;
      const message = userMessageFor(error, UPDATE_MESSAGES.check);
      this.set({ phase: 'error', version: before.version, error: { during: 'check', message } });
    }
  }

  private async applyAnswer(newer: string | null): Promise<void> {
    const lastCheckedAt = this.now();
    // The user started a download or a restart while an automatic check was out.
    if (this.isBusy()) {
      this.set({ lastCheckedAt });
      return;
    }
    if (newer !== null && newer === this.downloaded) {
      this.set({ phase: 'ready', version: newer, error: null, lastCheckedAt });
      void this.loadNotes();
      return;
    }
    // Superseded by a newer release, or withdrawn: either way not the one to install any more.
    if (this.downloaded !== null) {
      this.downloaded = null;
      await this.options.backend.discardDownloaded();
    }
    const phase = newer === null ? 'up-to-date' : 'available';
    this.set({ phase, version: newer, error: null, lastCheckedAt });
    void this.loadNotes();
  }

  private async runDownload(version: string): Promise<void> {
    let lastSentAt = 0;
    const onProgress = (progress: AppUpdateProgress): void => {
      const isComplete = progress.percent >= 100;
      if (!isComplete && this.now() - lastSentAt < PROGRESS_INTERVAL_MS) return;
      lastSentAt = this.now();
      this.set({ progress });
    };
    try {
      await this.options.backend.download(version, onProgress);
      this.downloaded = version;
      log.action('updateReady', { version });
      this.set({ phase: 'ready', progress: null });
    } catch (error) {
      log.error('updateDownloadFailed', { version, error: String(error) });
      if (this.switchToManual(error)) return;
      const message = userMessageFor(error, UPDATE_MESSAGES.download);
      this.set({ phase: 'error', progress: null, error: { during: 'download', message } });
    }
  }
}
