import type { AppUpdateProgress, AppUpdateState } from '@framepilot/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallRecord } from './install-record.js';
import type { ProgressListener, UpdateBackend } from './update-backend.js';
import { NotReplaceableError, UPDATE_MESSAGES, UpdateError } from './update-error.js';
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  UpdateService,
  type UpdateServiceOptions,
} from './update-service.js';

const progressAt = (percent: number): AppUpdateProgress => ({
  percent,
  transferredBytes: percent,
  totalBytes: 100,
  bytesPerSecond: 1,
});

const BACKUP = '/Applications/FramePilot (previous).app';

function setup(overrides: Partial<UpdateServiceOptions> = {}, record: InstallRecord | null = null) {
  let stored = record;
  let finishDownload: (error?: Error) => void = () => undefined;
  let reportProgress: ProgressListener = () => undefined;
  const backend = {
    findNewerVersion: vi.fn<UpdateBackend['findNewerVersion']>(async () => '1.1.0'),
    restoreDownloaded: vi.fn<UpdateBackend['restoreDownloaded']>(async () => null),
    download: vi.fn<UpdateBackend['download']>((_version, onProgress) => {
      reportProgress = onProgress;
      return new Promise((resolve, reject) => {
        finishDownload = (error) => (error === undefined ? resolve() : reject(error));
      });
    }),
    assertInstallable: vi.fn<UpdateBackend['assertInstallable']>(async () => undefined),
    planBackup: vi.fn<UpdateBackend['planBackup']>(() => BACKUP),
    install: vi.fn<UpdateBackend['install']>(),
    removeBackup: vi.fn<UpdateBackend['removeBackup']>(async () => undefined),
    discardDownloaded: vi.fn<UpdateBackend['discardDownloaded']>(async () => undefined),
  };
  const loadReleaseNotes = vi.fn<UpdateServiceOptions['loadReleaseNotes']>(async () => null);
  const states: AppUpdateState[] = [];
  const quit = vi.fn();
  const service = new UpdateService({
    currentVersion: '1.0.0',
    releasePageUrl: 'https://github.com/owner/repo/releases/latest',
    manual: null,
    unsupported: null,
    backend,
    loadReleaseNotes,
    records: {
      read: () => stored,
      write: (next) => (stored = next),
      clear: () => (stored = null),
    },
    quit,
    broadcast: (state) => states.push(state),
    ...overrides,
  });
  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  const makeReady = async (): Promise<void> => {
    await service.check();
    service.download();
    finishDownload();
    await settle();
  };
  return {
    service,
    backend,
    loadReleaseNotes,
    states,
    quit,
    settle,
    makeReady,
    storedRecord: () => stored,
    finishDownload: (error?: Error) => finishDownload(error),
    reportProgress: (percent: number) => reportProgress(progressAt(percent)),
  };
}

const failCheck = async (): Promise<never> => {
  throw new Error('getaddrinfo ENOTFOUND github.com');
};

describe('UpdateService', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  describe('checking', () => {
    it('offers a newer version and never downloads it by itself', async () => {
      const { service, backend, states } = setup();
      expect(await service.check()).toMatchObject({ phase: 'available', version: '1.1.0' });
      expect(states.map(({ phase }) => phase)).toEqual(['checking', 'available']);
      expect(service.getState().lastCheckedAt).not.toBeNull();
      expect(backend.download).not.toHaveBeenCalled();
    });

    it.each([null, '1.0.0', '0.9.0'])('is up to date when the feed says %s', async (found) => {
      const { service, backend } = setup();
      backend.findNewerVersion.mockResolvedValue(found);
      expect(await service.check()).toMatchObject({ phase: 'up-to-date', version: null });
    });

    it('checks 15 s after launch and every 4 hours, until stopped', async () => {
      const { service, backend } = setup();
      const stop = service.start();
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
      expect(backend.findNewerVersion).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(backend.findNewerVersion).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
      expect(backend.findNewerVersion).toHaveBeenCalledTimes(2);
      stop();
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
      expect(backend.findNewerVersion).toHaveBeenCalledTimes(2);
    });

    it('says plainly that a requested check failed, keeping the offer', async () => {
      const { service, backend } = setup();
      await service.check();
      backend.findNewerVersion.mockImplementation(failCheck);
      expect(await service.check()).toMatchObject({
        phase: 'error',
        version: '1.1.0',
        error: { during: 'check', message: UPDATE_MESSAGES.check },
      });
    });

    it('keeps quiet when an automatic check fails', async () => {
      const { service, backend, states } = setup();
      backend.findNewerVersion.mockImplementation(failCheck);
      service.start();
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
      expect(backend.findNewerVersion).toHaveBeenCalled();
      expect(states).toEqual([]);
    });

    it.each(['available', 'ready'])(
      'keeps an %s offer through a failed re-check',
      async (phase) => {
        const { service, backend, makeReady } = setup();
        service.start();
        if (phase === 'ready') await makeReady();
        else await service.check();
        backend.findNewerVersion.mockImplementation(failCheck);
        await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
        expect(service.getState()).toMatchObject({ phase, version: '1.1.0', error: null });
      },
    );

    it('shows the outcome of an automatic check the user asked for meanwhile', async () => {
      const { service, backend } = setup();
      let fail: (error: Error) => void = () => undefined;
      backend.findNewerVersion.mockImplementation(
        () => new Promise((_resolve, reject) => (fail = reject)),
      );
      service.start();
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
      const asked = service.check();
      expect(service.getState().phase).toBe('checking');
      fail(new Error('offline'));
      expect(await asked).toMatchObject({ phase: 'error', error: { during: 'check' } });
      expect(backend.findNewerVersion).toHaveBeenCalledTimes(1);
    });

    it('does not disturb a download started during an automatic check', async () => {
      const { service, backend, settle } = setup();
      await service.check();
      let answer: (version: string) => void = () => undefined;
      backend.findNewerVersion.mockImplementation(() => new Promise((done) => (answer = done)));
      service.start();
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
      service.download();
      answer('1.2.0');
      await settle();
      expect(service.getState()).toMatchObject({ phase: 'downloading', version: '1.1.0' });
    });

    it('does nothing in a build that cannot check', async () => {
      const { service, backend } = setup({ unsupported: 'development-build' });
      service.start();
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
      expect(await service.check()).toMatchObject({ phase: 'unsupported' });
      expect(backend.findNewerVersion).not.toHaveBeenCalled();
    });
  });

  describe('release notes', () => {
    it('makes the offer at once and adds the notes when they arrive', async () => {
      const { service, loadReleaseNotes, states, settle } = setup();
      let arrive: (notes: string) => void = () => undefined;
      loadReleaseNotes.mockImplementation(() => new Promise((resolve) => (arrive = resolve)));
      expect(await service.check()).toMatchObject({ phase: 'available', releaseNotes: null });
      arrive('- New.');
      await settle();
      expect(states.at(-1)).toMatchObject({ phase: 'available', releaseNotes: '- New.' });
    });

    it('fetches them once and keeps them through a download, a failure and re-checks', async () => {
      const { service, loadReleaseNotes, finishDownload, settle } = setup();
      loadReleaseNotes.mockResolvedValue('- New.');
      await service.check();
      await settle();
      service.download();
      expect(service.getState()).toMatchObject({ phase: 'downloading', releaseNotes: '- New.' });
      finishDownload(new Error('offline'));
      await settle();
      expect(service.getState()).toMatchObject({ phase: 'error', releaseNotes: '- New.' });
      service.download();
      finishDownload();
      await settle();
      await service.check();
      expect(service.getState()).toMatchObject({ phase: 'ready', releaseNotes: '- New.' });
      expect(loadReleaseNotes).toHaveBeenCalledExactlyOnceWith('1.1.0');
    });

    it('never shows a failure, and tries again at the next check', async () => {
      const { service, loadReleaseNotes, settle } = setup();
      loadReleaseNotes.mockRejectedValueOnce(new Error('HTTP 404'));
      await service.check();
      await settle();
      expect(service.getState()).toMatchObject({
        phase: 'available',
        error: null,
        releaseNotes: null,
      });
      loadReleaseNotes.mockResolvedValue('- New.');
      await service.check();
      await settle();
      expect(service.getState().releaseNotes).toBe('- New.');
    });

    it('drops them with their version, and ignores late notes of a replaced one', async () => {
      const { service, backend, loadReleaseNotes, settle } = setup();
      const arrive = new Map<string, (notes: string) => void>();
      loadReleaseNotes.mockImplementation(
        (version) => new Promise((resolve) => arrive.set(version, resolve)),
      );
      await service.check();
      backend.findNewerVersion.mockResolvedValue('1.2.0');
      await service.check();
      arrive.get('1.1.0')?.('- Old.');
      await settle();
      expect(service.getState()).toMatchObject({ version: '1.2.0', releaseNotes: null });
      arrive.get('1.2.0')?.('- Newer.');
      await settle();
      expect(service.getState().releaseNotes).toBe('- Newer.');
      backend.findNewerVersion.mockResolvedValue(null);
      expect(await service.check()).toMatchObject({ phase: 'up-to-date', releaseNotes: null });
    });

    it('fetches them for an update downloaded in an earlier session', async () => {
      const { service, backend, loadReleaseNotes, settle } = setup();
      backend.restoreDownloaded.mockResolvedValue('1.1.0');
      loadReleaseNotes.mockResolvedValue('- New.');
      service.start();
      await settle();
      expect(service.getState()).toMatchObject({ phase: 'ready', releaseNotes: '- New.' });
    });
  });

  describe('downloading', () => {
    it('reports progress about four times a second and ends ready', async () => {
      const { service, states, reportProgress, finishDownload, settle } = setup();
      await service.check();
      service.download();
      states.length = 0;
      for (let percent = 1; percent <= 100; percent += 1) {
        reportProgress(percent);
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(states.map(({ progress }) => progress?.percent)).toEqual([1, 26, 51, 76, 100]);
      finishDownload();
      await settle();
      expect(service.getState()).toMatchObject({ phase: 'ready', progress: null });
    });

    it('explains a refused file, keeps the offer and can start over', async () => {
      const { service, backend, finishDownload, settle } = setup();
      await service.check();
      service.download();
      finishDownload(new UpdateError(UPDATE_MESSAGES.mismatch, 'SHA-256 …'));
      await settle();
      expect(service.getState()).toMatchObject({
        phase: 'error',
        version: '1.1.0',
        progress: null,
        error: { during: 'download', message: UPDATE_MESSAGES.mismatch },
      });
      service.download();
      expect(service.getState()).toMatchObject({ phase: 'downloading', error: null });
      expect(backend.download).toHaveBeenCalledTimes(2);
    });

    it('never shows a technical error', async () => {
      const { service, finishDownload, settle } = setup();
      await service.check();
      service.download();
      finishDownload(Object.assign(new Error('ENOSPC: write'), { code: 'ENOSPC' }));
      await settle();
      expect(service.getState().error?.message).toBe(UPDATE_MESSAGES.diskFull);
    });

    it('does not fetch a finished download again after a failed check', async () => {
      const { service, backend, makeReady } = setup();
      await makeReady();
      backend.findNewerVersion.mockImplementation(failCheck);
      await service.check();
      service.download();
      expect(service.getState().phase).toBe('ready');
      expect(backend.download).toHaveBeenCalledTimes(1);
    });

    it('drops a downloaded version a newer release replaced', async () => {
      const { service, backend, makeReady } = setup();
      await makeReady();
      backend.findNewerVersion.mockResolvedValue('1.2.0');
      expect(await service.check()).toMatchObject({ phase: 'available', version: '1.2.0' });
      expect(backend.discardDownloaded).toHaveBeenCalled();
    });

    it('takes up a verified download from an earlier session', async () => {
      const { service, backend, settle } = setup();
      backend.restoreDownloaded.mockResolvedValue('1.1.0');
      service.start();
      await settle();
      expect(service.getState()).toMatchObject({ phase: 'ready', version: '1.1.0' });
    });

    it('refuses to download or restart in manual mode', async () => {
      const { service, backend, quit } = setup({ manual: 'folder-not-writable' });
      service.start();
      expect(await service.check()).toMatchObject({ phase: 'available', version: '1.1.0' });
      service.download();
      await service.restartToInstall();
      expect(service.getState().phase).toBe('available');
      expect(backend.restoreDownloaded).not.toHaveBeenCalled();
      expect(backend.download).not.toHaveBeenCalled();
      expect(quit).not.toHaveBeenCalled();
    });
  });

  describe('a copy that turns out not to be replaceable', () => {
    const refusal = new NotReplaceableError('folder-not-writable', 'not ours');
    const manualOffer = { phase: 'available', manual: 'folder-not-writable', error: null };

    it('is found at startup', async () => {
      const { service, backend, settle } = setup();
      backend.restoreDownloaded.mockRejectedValue(refusal);
      service.start()();
      await settle();
      expect(service.getState().manual).toBe('folder-not-writable');
      expect(await service.check()).toMatchObject(manualOffer);
    });

    it('is found by a download', async () => {
      const { service, finishDownload, settle } = setup();
      await service.check();
      service.download();
      finishDownload(refusal);
      await settle();
      expect(service.getState()).toMatchObject(manualOffer);
    });

    it('is found before a restart', async () => {
      const { service, backend, makeReady, quit } = setup();
      await makeReady();
      backend.assertInstallable.mockRejectedValue(refusal);
      await service.restartToInstall();
      expect(service.getState()).toMatchObject(manualOffer);
      expect(quit).not.toHaveBeenCalled();
    });
  });

  describe('installing', () => {
    it('quits first, and starts the installer only once the app is exiting', async () => {
      const { service, backend, quit, makeReady, storedRecord } = setup();
      await makeReady();
      await service.restartToInstall();
      expect(service.getState().phase).toBe('installing');
      expect(quit).toHaveBeenCalledTimes(1);
      expect(backend.install).not.toHaveBeenCalled();
      service.installOnQuit();
      expect(backend.install).toHaveBeenCalledTimes(1);
      expect(storedRecord()).toMatchObject({ from: '1.0.0', to: '1.1.0' });
    });

    it('installs nothing on an ordinary quit', async () => {
      const { service, backend, makeReady, storedRecord } = setup();
      await makeReady();
      service.installOnQuit();
      expect(backend.install).not.toHaveBeenCalled();
      expect(storedRecord()).toBeNull();
    });

    it('returns to ready when the user decides not to quit', async () => {
      const { service, backend, makeReady } = setup();
      await makeReady();
      await service.restartToInstall();
      service.cancelInstall();
      expect(service.getState().phase).toBe('ready');
      service.installOnQuit();
      expect(backend.install).not.toHaveBeenCalled();
    });

    it('does not quit for an update that is no longer installable', async () => {
      const { service, backend, quit, makeReady } = setup();
      await makeReady();
      backend.assertInstallable.mockRejectedValue(new UpdateError(UPDATE_MESSAGES.missing, 'x'));
      await service.restartToInstall();
      expect(quit).not.toHaveBeenCalled();
      expect(service.getState()).toMatchObject({
        phase: 'error',
        version: '1.1.0',
        error: { during: 'install', message: UPDATE_MESSAGES.missing },
      });
    });

    it('refuses to restart with nothing downloaded', async () => {
      const { service, quit } = setup();
      await service.check();
      await service.restartToInstall();
      expect(quit).not.toHaveBeenCalled();
    });
  });

  describe('after a restart', () => {
    const record = { from: '1.0.0', to: '1.1.0', at: 1, backupApp: null };

    it('deletes the recorded backup once the new version runs, and only once', () => {
      const { backend, service, storedRecord } = setup(
        { currentVersion: '1.1.0' },
        { ...record, backupApp: BACKUP },
      );
      service.start()();
      expect(backend.removeBackup).toHaveBeenCalledExactlyOnceWith(BACKUP);
      expect(storedRecord()).toEqual(record);
    });

    it.each([
      ['the old version still runs', '1.0.0', BACKUP],
      ['another version was installed by hand', '1.2.0', BACKUP],
      ['the record names no backup', '1.1.0', null],
    ])('deletes no backup when %s', (_case, currentVersion, backupApp) => {
      const { backend, service } = setup({ currentVersion }, { ...record, backupApp });
      service.start()();
      expect(backend.removeBackup).not.toHaveBeenCalled();
    });

    it('reports an applied install until it is acknowledged', () => {
      const { service, storedRecord } = setup({ currentVersion: '1.1.0' }, record);
      service.start();
      expect(service.getState().installResult).toEqual({
        outcome: 'applied',
        from: '1.0.0',
        to: '1.1.0',
      });
      expect(storedRecord()).toEqual(record);
      service.acknowledgeInstallResult();
      expect(service.getState().installResult).toBeNull();
      expect(storedRecord()).toBeNull();
    });

    it('reports an install that left the old version running', () => {
      const { service } = setup({}, record);
      service.start();
      expect(service.getState().installResult?.outcome).toBe('not-applied');
    });
  });
});
