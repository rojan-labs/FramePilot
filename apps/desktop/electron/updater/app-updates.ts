/**
 * Composition root of in-app updates: chooses the platform's backend, builds the
 * {@link UpdateService} and serves it over IPC. Everything that decides anything lives in the
 * modules it wires together.
 */
import { accessSync, constants, readFileSync } from 'node:fs';
import path from 'node:path';
import { BrowserWindow, app, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { createLogger, type AppUpdateState } from '@framepilot/shared-types';
import { IpcChannels } from '../ipc/contract.js';
import {
  createAutoUpdaterProvider,
  createElectronUpdaterBackend,
  type InstallingAutoUpdaterLike,
} from './auto-updater.js';
import { resolveUpdateChannel } from './channel.js';
import { INSTALL_RECORD_FILE, fileInstallRecordStore } from './install-record.js';
import { MacUpdateBackend, runCommand } from './mac-backend.js';
import { startMacSwap } from './mac-swap.js';
import { appBundlePath, detectManualReason } from './manual-mode.js';
import { readFeedUrl, releasePageFromFeedUrl } from './release-feed.js';
import {
  createSimulatedBackend,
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
  install: () => undefined,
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
  });
}

/** Forward to a backend that is still loading. `install` runs only after others have resolved. */
function lazyBackend(load: () => Promise<UpdateBackend>): UpdateBackend {
  let loaded: UpdateBackend | null = null;
  let loading: Promise<UpdateBackend> | null = null;
  const backend = (): Promise<UpdateBackend> =>
    (loading ??= load().then((value) => (loaded = value)));
  return {
    findNewerVersion: async () => (await backend()).findNewerVersion(),
    restoreDownloaded: async () => (await backend()).restoreDownloaded(),
    download: async (version, onProgress) => (await backend()).download(version, onProgress),
    assertInstallable: async (version) => (await backend()).assertInstallable(version),
    install: () => {
      if (loaded === null) throw new Error('The updater never loaded');
      loaded.install();
    },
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
    records: { read: () => null, write: () => undefined, clear: () => undefined },
    quit: () => {
      setTimeout(() => service.finishSimulatedInstall(), SIMULATED_RESTART_MS);
    },
    broadcast,
  });
  return service;
}

/** Updates replace the running program, so only the editor window's own page may ask for one. */
function requireAppWindow(event: IpcMainInvokeEvent): void {
  const isMainFrame = event.senderFrame !== null && event.senderFrame === event.sender.mainFrame;
  if (!isMainFrame || BrowserWindow.fromWebContents(event.sender) === null) {
    throw new Error('Updates can only be requested by the FramePilot window.');
  }
}

function registerUpdateIpc(service: UpdateService): void {
  ipcMain.handle(IpcChannels.updatesGetState, (event) => {
    requireAppWindow(event);
    return service.getState();
  });
  ipcMain.handle(IpcChannels.updatesCheck, (event) => {
    requireAppWindow(event);
    return service.check();
  });
  ipcMain.handle(IpcChannels.updatesDownload, (event) => {
    requireAppWindow(event);
    service.download();
  });
  ipcMain.handle(IpcChannels.updatesRestart, (event) => {
    requireAppWindow(event);
    return service.restartToInstall();
  });
  ipcMain.handle(IpcChannels.updatesOpenReleasePage, async (event) => {
    requireAppWindow(event);
    const { releasePageUrl } = service.getState();
    if (releasePageUrl !== null) await shell.openExternal(releasePageUrl);
  });
  ipcMain.handle(IpcChannels.updatesAcknowledge, (event) => {
    requireAppWindow(event);
    service.acknowledgeInstallResult();
  });
}

/**
 * Build the update service, serve it to the editor window and start its automatic checks. Call
 * once, after the app is ready and before the window is created.
 *
 * @returns The service, for the quit prompt to cancel a refused restart.
 */
export function startAppUpdates(): UpdateService {
  const simulation = readUpdateSimulation(process.env, app.isPackaged);
  const service =
    simulation === null ? createPackagedService() : createSimulatedService(simulation);
  registerUpdateIpc(service);
  const stopChecking = service.start();
  // `will-quit` fires once every window has closed and nothing can stop the exit any more.
  app.on('will-quit', () => {
    stopChecking();
    service.installOnQuit();
  });
  return service;
}
