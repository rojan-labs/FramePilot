/** Shared by the update tests: a state for any phase and a bridge that can push states. */
import { vi } from 'vitest';
import { act } from '@testing-library/react';
import type { AppUpdateBridge, AppUpdateState } from '@framepilot/shared-types';
import type { RendererBridge } from '../../editor/bridge.js';

export function updateState(overrides: Partial<AppUpdateState> = {}): AppUpdateState {
  return {
    phase: 'idle',
    currentVersion: '0.1.1',
    version: null,
    releasePageUrl: null,
    releaseNotes: null,
    manual: null,
    unsupported: null,
    progress: null,
    error: null,
    lastCheckedAt: null,
    installResult: null,
    ...overrides,
  };
}

const OFFER = {
  version: '0.1.2',
  releasePageUrl: 'https://example.test/releases/0.1.2',
} satisfies Partial<AppUpdateState>;

/** One state per phase, as the desktop app would send it. */
export const STATES = {
  unsupported: updateState({ phase: 'unsupported', unsupported: 'development-build' }),
  idle: updateState(),
  checking: updateState({ phase: 'checking' }),
  upToDate: updateState({ phase: 'up-to-date', lastCheckedAt: 0 }),
  available: updateState({ phase: 'available', ...OFFER }),
  downloading: updateState({
    phase: 'downloading',
    ...OFFER,
    progress: {
      percent: 42.4,
      transferredBytes: 180_200_000,
      totalBytes: 425_000_000,
      bytesPerSecond: 5_000_000,
    },
  }),
  /** Everything has arrived; the host is unpacking and checking it. */
  checkingDownload: updateState({
    phase: 'downloading',
    ...OFFER,
    progress: {
      percent: 100,
      transferredBytes: 425_000_000,
      totalBytes: 425_000_000,
      bytesPerSecond: 0,
    },
  }),
  ready: updateState({ phase: 'ready', ...OFFER }),
  installing: updateState({ phase: 'installing', ...OFFER }),
  downloadFailed: updateState({
    phase: 'error',
    ...OFFER,
    error: { during: 'download', message: 'The download stopped. Check your connection.' },
  }),
  checkFailed: updateState({
    phase: 'error',
    error: { during: 'check', message: 'FramePilot could not reach the update server.' },
  }),
} as const;

/** Install a desktop bridge whose update half starts in `initial`. */
export function installUpdateBridge(initial: AppUpdateState, bridge: Partial<RendererBridge> = {}) {
  let onState: (state: AppUpdateState) => void = () => {};
  let onShow: () => void = () => {};
  const updates = {
    getState: vi.fn(async () => initial),
    check: vi.fn(async () => initial),
    download: vi.fn(async () => {}),
    restartToInstall: vi.fn(async () => {}),
    openReleasePage: vi.fn(async () => {}),
    acknowledgeInstallResult: vi.fn(async () => {}),
    onState: vi.fn((listener: (state: AppUpdateState) => void) => {
      onState = listener;
      return () => {};
    }),
    onShowRequested: vi.fn((listener: () => void) => {
      onShow = listener;
      return () => {};
    }),
  } satisfies AppUpdateBridge & { onShowRequested: unknown };
  window.framepilot = { ...bridge, updates } as unknown as RendererBridge;
  return {
    updates,
    push: (state: AppUpdateState) => act(() => onState(state)),
    requestShow: () => act(() => onShow()),
  };
}
