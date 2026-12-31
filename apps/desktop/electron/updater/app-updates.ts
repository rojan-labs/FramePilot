/**
 * Composition root of in-app updates: chooses the platform's backend, builds the
 * {@link UpdateService} and serves it over IPC. Everything that decides anything lives in the
 * modules it wires together.
 */
import { accessSync, constants, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { BrowserWindow, app, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { createLogger, type AppUpdateState } from '@framepilot/shared-types';
import { IpcChannels } from '../ipc/contract.js';
import { isSentByAppPage, type AppPage } from '../security/app-page.js';
import {
  createAutoUpdaterProvider,
  createElectronUpdaterBackend,
  type InstallingAutoUpdaterLike,
} from './auto-updater.js';
import { resolveUpdateChannel } from './channel.js';
import { INSTALL_RECORD_FILE, fileInstallRecordStore } from './install-record.js';
import { MacUpdateBackend, runCommand } from './mac-backend.js';
import { STAGED_RECEIPT_FILE, fileStagedReceiptStore } from './mac-receipt.js';
import { startMacSwap } from './mac-swap.js';
import { appBundlePath, detectManualReason } from './manual-mode.js';
import { readFeedUrl, releaseNotesUrl, releasePageFromFeedUrl } from './release-feed.js';
import { fetchReleaseNotes } from './release-notes.js';
import {
  createSimulatedBackend,
  loadSimulatedNotes,
  readUpdateSimulation,
  type UpdateSimulation,
} from './simulated-update.js';
import type { UpdateBackend } from './update-backend.js';
import { UpdateService } from './update-service.js';

const log = createLogger('desktop:updates');

/** Long enough to see the "restarting" state in a simulation. */
const SIMULATED_RESTART_MS = 1_500;

function broadcast(state: AppUpdateState): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IpcChannels.updatesState, state);
  }
}

function canWrite(target: string): boolean {
  try {
    accessSync(target, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The feed this build was packaged with, or null when it has none on GitHub. */
function packagedFeedUrl(): string | null {
  if (!app.isPackaged) return null;
  try {
    const config = readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8');
    const feedUrl = readFeedUrl(config);
    return feedUrl !== null && releasePageFromFeedUrl(feedUrl) !== null ? feedUrl : null;
  } catch (error) {
    log.warn('feedConfigUnreadable', { error: String(error) });
    return null;
  }
}

/** Stands in where there is nothing to update from; the service refuses to call it. */
const unavailableBackend: UpdateBackend = {
  findNewerVersion: () => Promise.resolve(null),
  restoreDownloaded: () => Promise.resolve(null),
  download: () => Promise.reject(new Error('This build cannot update')),
  assertInstallable: () => Promise.reject(new Error('This build cannot update')),
  planBackup: () => null,
  install: () => undefined,
  removeBackup: () => Promise.resolve(),
  discardDownloaded: () => Promise.resolve(),
};

/** The backend for this packaged build. electron-updater is loaded only here. */
async function packagedBackend(feedUrl: string): Promise<UpdateBackend> {
  const { autoUpdater } = await import('electron-updater');
  // Its own types carry far more than the slice we inject; the slice is checked by its tests.
  const updater = autoUpdater as unknown as InstallingAutoUpdaterLike;
  const provider = createAutoUpdaterProvider(updater);
  const channel = resolveUpdateChannel(process.env);
  const findNewerVersion = async (): Promise<string | null> =>
    (await provider.checkForUpdates(channel)).version;
  const installedApp = process.platform === 'darwin' ? appBundlePath(process.execPath) : null;
  if (installedApp === null) return createElectronUpdaterBackend(updater, findNewerVersion);
  return new MacUpdateBackend({
    installedApp,
    currentVersion: app.getVersion(),
    feedUrl,
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    findNewerVersion,
    fetchImpl: fetch,
    run: runCommand,
    startSwap: startMacSwap,
    receipts: fileStagedReceiptStore(path.join(app.getPath('userData'), STAGED_RECEIPT_FILE)),
    uid: userInfo().uid,
  });
}

/** Forward to a backend that is still loading. The synchronous steps run only once it has. */
function lazyBackend(load: () => Promise<UpdateBackend>): UpdateBackend {
  let loaded: UpdateBackend | null = null;
  let loading: Promise<UpdateBackend> | null = null;
  const backend = (): Promise<UpdateBackend> =>
    (loading ??= load().then((value) => (loaded = value)));
  const ready = (): UpdateBackend => {
    if (loaded === null) throw new Error('The updater never loaded');
    return loaded;
  };
  return {
    findNewerVersion: async () => (await backend()).findNewerVersion(),
    restoreDownloaded: async () => (await backend()).restoreDownloaded(),
    download: async (version, onProgress) => (await backend()).download(version, onProgress),
    assertInstallable: async (version) => (await backend()).assertInstallable(version),
    planBackup: () => ready().planBackup(),
    install: (backupApp) => ready().install(backupApp),
    removeBackup: async (backupApp) => (await backend()).removeBackup(backupApp),
    discardDownloaded: async () => (await backend()).discardDownloaded(),
  };
}

function createPackagedService(): UpdateService {
  const feedUrl = packagedFeedUrl();
  const manual = detectManualReason({
    platform: process.platform,
    execPath: process.execPath,
    appImage: process.env.APPIMAGE,
    canWrite,
  });
  const unsupported = !app.isPackaged ? 'development-build' : feedUrl === null ? 'no-feed' : null;
  return new UpdateService({
    currentVersion: app.getVersion(),
    releasePageUrl: feedUrl === null ? null : releasePageFromFeedUrl(feedUrl),
    manual: unsupported === null ? manual : null,
    unsupported,
    backend: feedUrl === null ? unavailableBackend : lazyBackend(() => packagedBackend(feedUrl)),
    loadReleaseNotes: async (version) => {
      const url = feedUrl === null ? null : releaseNotesUrl(feedUrl, version);
      return url === null ? null : fetchReleaseNotes(url, fetch);
    },
    records: fileInstallRecordStore(path.join(app.getPath('userData'), INSTALL_RECORD_FILE)),
    quit: () => app.quit(),
    broadcast,
  });
}

function createSimulatedService(simulation: UpdateSimulation): UpdateService {
  log.action('simulatingUpdate', { ...simulation });
  const service: UpdateService = new UpdateService({
    currentVersion: app.getVersion(),
    releasePageUrl: 'https://github.com/rojan-labs/FramePilot/releases/latest',
    manual: simulation.scenario === 'manual' ? 'not-in-applications' : null,
    unsupported: null,
    backend: createSimulatedBackend(simulation),
    loadReleaseNotes: loadSimulatedNotes,
    records: { read: () => null, write: () => undefined, clear: () => undefined },
    quit: () => {
      setTimeout(() => service.finishSimulatedInstall(), SIMULATED_RESTART_MS);
    },
    broadcast,
  });
  return service;
}

/** Updates replace the running program, so only the editor window's own page may ask for one. */
function requireAppWindow(event: IpcMainInvokeEvent, page: AppPage): void {
  if (!isSentByAppPage(event, page) || BrowserWindow.fromWebContents(event.sender) === null) {
    throw new Error('Updates can only be requested by the FramePilot window.');
  }
}

function registerUpdateIpc(service: UpdateService, page: AppPage): void {
  ipcMain.handle(IpcChannels.updatesGetState, (event) => {
    requireAppWindow(event, page);
    return service.getState();
  });
  ipcMain.handle(IpcChannels.updatesCheck, (event) => {
    requireAppWindow(event, page);
    return service.check();
  });
  ipcMain.handle(IpcChannels.updatesDownload, (event) => {
    requireAppWindow(event, page);
    service.download();
  });
  ipcMain.handle(IpcChannels.updatesRestart, (event) => {
    requireAppWindow(event, page);
    return service.restartToInstall();
  });
  ipcMain.handle(IpcChannels.updatesOpenReleasePage, async (event) => {
    requireAppWindow(event, page);
    const { releasePageUrl } = service.getState();
    if (releasePageUrl !== null) await shell.openExternal(releasePageUrl);
  });
  ipcMain.handle(IpcChannels.updatesAcknowledge, (event) => {
    requireAppWindow(event, page);
    service.acknowledgeInstallResult();
  });
}

/**
 * Build the update service, serve it to the editor window and start its automatic checks. Call
 * once, after the app is ready and before the window is created.
 *
 * @param page - The app's own page, the only one that may ask for an update.
 * @returns The service, for the quit prompt to cancel a refused restart.
 */
export function startAppUpdates(page: AppPage): UpdateService {
  const simulation = readUpdateSimulation(process.env, app.isPackaged);
  const service =
    simulation === null ? createPackagedService() : createSimulatedService(simulation);
  registerUpdateIpc(service, page);
  const stopChecking = service.start();
  // `will-quit` fires once every window has closed and nothing can stop the exit any more.
  app.on('will-quit', () => {
    stopChecking();
    // The AppImage installer starts the new copy while this one is still exiting; holding the lock
    // any longer would make that copy quit.
    if (service.getState().phase === 'installing') app.releaseSingleInstanceLock();
    service.installOnQuit();
  });
  return service;
}
