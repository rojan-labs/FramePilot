import { describe, expect, it } from 'vitest';
import { appBundlePath, detectManualReason, type InstallLocation } from './manual-mode.js';

const mac: InstallLocation = {
  platform: 'darwin',
  execPath: '/Applications/FramePilot.app/Contents/MacOS/FramePilot',
  appImage: undefined,
  canWrite: () => true,
};
const linux: InstallLocation = { ...mac, platform: 'linux', execPath: '/tmp/.mount_x/framepilot' };

describe('appBundlePath', () => {
  it('finds the bundle, spaces included', () => {
    expect(appBundlePath('/A b/My App.app/Contents/MacOS/FramePilot')).toBe('/A b/My App.app');
  });

  it('returns null outside a bundle', () => {
    expect(appBundlePath('/usr/local/bin/electron')).toBeNull();
  });
});

describe('detectManualReason', () => {
  it('lets a writable macOS install update itself', () => {
    expect(detectManualReason(mac)).toBeNull();
  });

  it('spots a translocated app', () => {
    const execPath =
      '/private/var/folders/x/AppTranslocation/1-2/d/FramePilot.app/Contents/MacOS/FramePilot';
    expect(detectManualReason({ ...mac, execPath })).toBe('not-in-applications');
  });

  it('spots an app opened from its disk image', () => {
    const execPath = '/Volumes/FramePilot/FramePilot.app/Contents/MacOS/FramePilot';
    expect(detectManualReason({ ...mac, execPath, canWrite: () => false })).toBe(
      'not-in-applications',
    );
  });

  it.each(['/Applications', '/Applications/FramePilot.app'])('needs %s writable', (locked) => {
    expect(detectManualReason({ ...mac, canWrite: (target) => target !== locked })).toBe(
      'folder-not-writable',
    );
  });

  it('updates a Linux AppImage in a writable folder only', () => {
    const appImage = '/home/u/Apps/FramePilot.AppImage';
    expect(detectManualReason({ ...linux, appImage })).toBeNull();
    expect(detectManualReason({ ...linux, appImage, canWrite: () => false })).toBe(
      'folder-not-writable',
    );
  });

  it('leaves a .deb to the package manager', () => {
    expect(detectManualReason(linux)).toBe('package-format');
  });

  it('always lets Windows update itself', () => {
    expect(detectManualReason({ ...mac, platform: 'win32', canWrite: () => false })).toBeNull();
  });
});
