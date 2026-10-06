import { describe, expect, it } from 'vitest';
import {
  createRemovableVolumeProbe,
  isRemovableFromDiskutilPlist,
  volumeMountPoint,
} from './volume-kind.js';

const plist = (entries: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${entries}</dict></plist>`;

describe('volumeMountPoint', () => {
  it('names the /Volumes mount a path lives on', () => {
    expect(volumeMountPoint('/Volumes/CARD/DCIM/100/A001.MOV')).toBe('/Volumes/CARD');
  });

  it('answers null on the boot volume', () => {
    expect(volumeMountPoint('/Users/me/Movies/A001.mov')).toBeNull();
  });
});

describe('isRemovableFromDiskutilPlist', () => {
  it('treats an SD card as removable', () => {
    expect(
      isRemovableFromDiskutilPlist(
        plist(
          '<key>RemovableMedia</key><true/><key>BusProtocol</key><string>Secure Digital</string>',
        ),
      ),
    ).toBe(true);
  });

  it('treats a mounted disk image as removable', () => {
    expect(
      isRemovableFromDiskutilPlist(
        plist('<key>RemovableMedia</key><false/><key>BusProtocol</key><string>Disk Image</string>'),
      ),
    ).toBe(true);
  });

  it('keeps an external SSD linkable', () => {
    expect(
      isRemovableFromDiskutilPlist(
        plist(
          '<key>RemovableMedia</key><false/><key>Ejectable</key><true/><key>BusProtocol</key><string>USB</string>',
        ),
      ),
    ).toBe(false);
  });
});

describe('createRemovableVolumeProbe', () => {
  it('asks diskutil once per mount point', async () => {
    const asked: string[] = [];
    const probe = createRemovableVolumeProbe('darwin', async (mountPoint) => {
      asked.push(mountPoint);
      return plist('<key>RemovableMedia</key><true/>');
    });

    expect(await probe('/Volumes/CARD/A001.MOV')).toBe(true);
    expect(await probe('/Volumes/CARD/A002.MOV')).toBe(true);
    expect(asked).toEqual(['/Volumes/CARD']);
  });

  it('links when the probe fails, and never probes off macOS or on the boot disk', async () => {
    const failing = createRemovableVolumeProbe('darwin', () =>
      Promise.reject(new Error('timeout')),
    );
    const linux = createRemovableVolumeProbe('linux', () =>
      Promise.reject(new Error('unreachable')),
    );

    expect(await failing('/Volumes/CARD/A001.MOV')).toBe(false);
    expect(await failing('/Users/me/A001.mov')).toBe(false);
    expect(await linux('/Volumes/CARD/A001.MOV')).toBe(false);
  });
});
