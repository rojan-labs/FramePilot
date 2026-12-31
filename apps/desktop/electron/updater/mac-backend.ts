/**
 * Fetch, verify and stage an update for an ad-hoc-signed macOS app (ADR 0222).
 *
 * The staging folder sits beside the installed app, hidden, so both are on one volume and the
 * final swap (`mac-swap.ts`) is two renames, never a copy that can stop half way.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import { createLogger, type AppUpdateProgress } from '@framepilot/shared-types';
import { fetchHttps, type FetchLike } from './https-fetch.js';
import type { JsonFileStore } from './json-file-store.js';
import { isBackupOf, unusedBackupPath } from './mac-backup.js';
import { parseCdHash, type StagedReceipt } from './mac-receipt.js';
import type { MacSwapPaths } from './mac-swap.js';
import { findSha256, macReleaseFiles, type MacArch, type MacReleaseFiles } from './release-feed.js';
import { StagingFolder } from './staging-folder.js';
import type { ProgressListener, UpdateBackend } from './update-backend.js';
import { UPDATE_MESSAGES, UpdateError } from './update-error.js';
import { isNewerVersion } from './version.js';

const log = createLogger('desktop:updates:mac');

/** The hidden folder beside the app that holds a download until it is installed. */
export const STAGING_FOLDER_NAME = '.FramePilot-update';
/** Give up on a connection that sends nothing for this long. */
const STALL_TIMEOUT_MS = 60_000;
/** Unpacking and checking the signature of an app of about 1 GB, on a slow disk. */
const COMMAND_TIMEOUT_MS = 10 * 60_000;

/** What a system tool printed. */
export interface CommandOutput {
  readonly stdout: string;
  readonly stderr: string;
}

/** Run a system tool and return what it printed. Rejects when it exits with a failure. */
export type RunCommand = (command: string, args: readonly string[]) => Promise<CommandOutput>;

/** {@link RunCommand} over real processes. No shell is involved. */
export const runCommand: RunCommand = (command, args) =>
  promisify(execFile)(command, [...args], { timeout: COMMAND_TIMEOUT_MS });

/** What the macOS backend works with. */
export interface MacBackendOptions {
  /** The running app's bundle, e.g. `/Applications/FramePilot.app`. */
  readonly installedApp: string;
  readonly currentVersion: string;
  readonly feedUrl: string;
  readonly arch: MacArch;
  readonly findNewerVersion: () => Promise<string | null>;
  readonly fetchImpl: FetchLike;
  readonly run: RunCommand;
  readonly startSwap: (paths: MacSwapPaths) => void;
  readonly receipts: JsonFileStore<StagedReceipt>;
  /** The user this app runs as. */
  readonly uid: number;
}

const isDirectory = async (target: string): Promise<boolean> =>
  lstat(target).then(
    (entry) => entry.isDirectory(),
    () => false,
  );

/** Report bytes as they pass, and hash them. */
function meter(totalBytes: number, onProgress: ProgressListener) {
  const hash = createHash('sha256');
  const startedAt = Date.now();
  let transferredBytes = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      transferredBytes += chunk.length;
      onProgress(progressOf(transferredBytes, totalBytes, Date.now() - startedAt));
      done(null, chunk);
    },
  });
  return { stream, digest: () => hash.digest('hex') };
}

function progressOf(transferred: number, total: number, elapsedMs: number): AppUpdateProgress {
  return {
    percent: total > 0 ? Math.min(100, (transferred / total) * 100) : 0,
    transferredBytes: transferred,
    totalBytes: total,
    bytesPerSecond: elapsedMs > 0 ? Math.round((transferred / elapsedMs) * 1000) : 0,
  };
}

/** The macOS {@link UpdateBackend}: our own download, checks and swap. */
export class MacUpdateBackend implements UpdateBackend {
  private readonly staging: StagingFolder;
  private stagedApp: string | null = null;

  constructor(private readonly options: MacBackendOptions) {
    const folder = path.dirname(options.installedApp);
    this.staging = new StagingFolder(path.join(folder, STAGING_FOLDER_NAME), options.uid);
  }

  findNewerVersion(): Promise<string | null> {
    return this.options.findNewerVersion();
  }

  async restoreDownloaded(): Promise<string | null> {
    if (!this.staging.exists()) {
      // Installed since, or deleted by hand: the receipt describes nothing any more.
      this.options.receipts.clear();
      return null;
    }
    try {
      this.requirePrivateStaging();
      const app = await this.findUnpackedApp();
      const version = await this.readInfo(app, 'CFBundleShortVersionString');
      if (!isNewerVersion(version, this.options.currentVersion)) {
        throw new Error(`Staged ${version} is not newer than ${this.options.currentVersion}`);
      }
      await this.verifyStaged(app, version);
      this.stagedApp = app;
      return version;
    } catch (error) {
      log.action('stagedUpdateRemoved', { reason: String(error) });
      await this.removeStaged();
      return null;
    }
  }

  async download(version: string, onProgress: ProgressListener): Promise<void> {
    const files = macReleaseFiles(this.options.feedUrl, version, this.options.arch);
    if (files === null) {
      throw new UpdateError(UPDATE_MESSAGES.download, 'The feed is not a GitHub release feed');
    }
    await this.removeStaged();
    try {
      this.staging.create();
      const zip = path.join(this.staging.root, 'download.zip');
      const zipSha256 = await this.fetchVerifiedZip(files, zip, onProgress);
      await this.unpack(zip);
      const app = await this.findUnpackedApp();
      await this.verifyApp(app, version);
      this.options.receipts.write({ version, zipSha256, cdHash: await this.readCdHash(app) });
      this.stagedApp = app;
    } catch (error) {
      await this.discardDownloaded();
      throw error;
    }
  }

  async assertInstallable(version: string): Promise<void> {
    const app = this.stagedApp;
    // Rejects as not replaceable when another user has taken the folder's place.
    if (!this.staging.isPrivate()) await this.removeStaged();
    if (app === null || !(await isDirectory(app))) {
      throw new UpdateError(UPDATE_MESSAGES.missing, 'The staged app is gone');
    }
    // It may have sat there for days, so it is checked again right before it is trusted.
    await this.verifyStaged(app, version);
  }

  planBackup(): string {
    return unusedBackupPath(this.options.installedApp);
  }

  install(backupApp: string | null): void {
    if (this.stagedApp === null || backupApp === null) throw new Error('No staged app to install');
    // The quit can take minutes when a prompt is open, so look at the folder once more.
    this.requirePrivateStaging();
    this.options.startSwap({
      installedApp: this.options.installedApp,
      stagedApp: this.stagedApp,
      backupApp,
      stagingFolder: this.staging.root,
    });
  }

  async removeBackup(backupApp: string): Promise<void> {
    if (!isBackupOf(backupApp, this.options.installedApp)) {
      throw new Error(`Not a backup of this app: ${backupApp}`);
    }
    await rm(backupApp, { recursive: true, force: true });
  }

  async discardDownloaded(): Promise<void> {
    try {
      await this.removeStaged();
    } catch (error) {
      // Nothing in it will be used; the next download reports that the folder is unusable.
      log.warn('stagingNotRemoved', { error: String(error) });
    }
  }

  private async removeStaged(): Promise<void> {
    this.stagedApp = null;
    this.options.receipts.clear();
    await this.staging.remove();
  }

  private requirePrivateStaging(): void {
    if (this.staging.isPrivate()) return;
    throw new UpdateError(
      UPDATE_MESSAGES.missing,
      'The staging folder is not private to this user',
    );
  }

  private async fetchVerifiedZip(
    files: MacReleaseFiles,
    destination: string,
    onProgress: ProgressListener,
  ): Promise<string> {
    const stall = new AbortController();
    const abort = (): void => stall.abort(new Error('The connection stalled'));
    const timer = setTimeout(abort, STALL_TIMEOUT_MS);
    try {
      const sums = await fetchHttps(files.checksumsUrl, this.options.fetchImpl, stall.signal);
      const expected = findSha256(await sums.text(), files.zipName);
      if (expected === null) {
        throw new UpdateError(UPDATE_MESSAGES.mismatch, `${files.zipName} has no checksum`);
      }
      const response = await fetchHttps(files.zipUrl, this.options.fetchImpl, stall.signal);
      if (response.body === null) {
        throw new UpdateError(UPDATE_MESSAGES.download, 'The download had no body');
      }
      const metered = meter(Number(response.headers.get('content-length') ?? 0), (progress) => {
        timer.refresh();
        onProgress(progress);
      });
      await pipeline(
        // The DOM and Node declarations of the same web stream differ only in their types.
        Readable.fromWeb(response.body as NodeReadableStream),
        metered.stream,
        createWriteStream(destination),
        { signal: stall.signal },
      );
      const actual = metered.digest();
      if (actual !== expected) {
        throw new UpdateError(UPDATE_MESSAGES.mismatch, `SHA-256 ${actual}, expected ${expected}`);
      }
      return actual;
    } finally {
      clearTimeout(timer);
    }
  }

  private async unpack(zip: string): Promise<void> {
    await this.options.run('/usr/bin/ditto', ['-x', '-k', zip, this.staging.unpacked]);
    await rm(zip, { force: true });
  }

  private async findUnpackedApp(): Promise<string> {
    const entries = await readdir(this.staging.unpacked, { withFileTypes: true });
    const apps = entries.filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'));
    const [only] = apps;
    if (only === undefined || apps.length !== 1) {
      throw new UpdateError(UPDATE_MESSAGES.unpack, `Expected one app, found ${apps.length}`);
    }
    return path.join(this.staging.unpacked, only.name);
  }

  /**
   * Accept a staged app only when it is the one this app downloaded. The seal, bundle id and version
   * alone prove nothing about its origin: anyone can make an ad-hoc signature.
   */
  private async verifyStaged(app: string, version: string): Promise<void> {
    const receipt = this.options.receipts.read();
    if (receipt === null || receipt.version !== version) {
      throw new UpdateError(UPDATE_MESSAGES.missing, `No receipt for a download of ${version}`);
    }
    await this.verifyApp(app, version);
    const cdHash = await this.readCdHash(app);
    if (cdHash !== receipt.cdHash) {
      throw new UpdateError(
        UPDATE_MESSAGES.mismatch,
        `The staged app is ${cdHash}, not the downloaded ${receipt.cdHash}`,
      );
    }
  }

  private async readCdHash(app: string): Promise<string> {
    // codesign describes a signature on stderr.
    const { stderr } = await this.options.run('/usr/bin/codesign', ['-dvvv', app]);
    const cdHash = parseCdHash(stderr);
    if (cdHash === null) {
      throw new UpdateError(UPDATE_MESSAGES.mismatch, 'The app has no code-directory hash');
    }
    return cdHash;
  }

  /** The three checks a staged app must pass: an intact seal, our app, the offered version. */
  private async verifyApp(app: string, version: string): Promise<void> {
    try {
      await this.options.run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    } catch (error) {
      throw new UpdateError(UPDATE_MESSAGES.mismatch, `The code seal is broken: ${String(error)}`);
    }
    const identifier = await this.readInfo(app, 'CFBundleIdentifier');
    const expected = await this.readInfo(this.options.installedApp, 'CFBundleIdentifier');
    if (identifier !== expected) {
      throw new UpdateError(UPDATE_MESSAGES.mismatch, `Bundle is ${identifier}, not ${expected}`);
    }
    const actual = await this.readInfo(app, 'CFBundleShortVersionString');
    if (actual !== version) {
      throw new UpdateError(UPDATE_MESSAGES.mismatch, `Version is ${actual}, not ${version}`);
    }
  }

  private async readInfo(app: string, key: string): Promise<string> {
    const plist = path.join(app, 'Contents', 'Info.plist');
    const { stdout } = await this.options.run('/usr/bin/plutil', ['-extract', key, 'raw', plist]);
    return stdout.trim();
  }
}
