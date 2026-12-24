/** What an asset is called, on screen and to the assistant (#171). */
import { describe, expect, it } from 'vitest';
import type { Asset } from '@framepilot/timeline-schema';
import { assetDisplayName, distinctAssetNames, storedNameBehind } from './asset-names.js';

const asset = (id: string, path: string, originalName?: string | null): Asset => ({
  id,
  path,
  kind: 'video',
  ...(originalName === undefined ? {} : { originalName }),
});

describe('assetDisplayName', () => {
  it('is the name the editor picked, not the name the app stored it under', () => {
    expect(assetDisplayName(asset('a', 'media/p/ro_2.mp4', 'ro.mp4'), 'a')).toBe('ro.mp4');
  });

  it('is the stored file name when the import recorded none', () => {
    expect(assetDisplayName(asset('a', '/media/intro.mp4'), 'a')).toBe('intro.mp4');
    expect(assetDisplayName(asset('a', 'C:\\clips\\B Roll.mov', null), 'a')).toBe('B Roll.mov');
    expect(assetDisplayName(asset('a', '/media/intro.mp4', '  '), 'a')).toBe('intro.mp4');
  });

  it('is the fallback when there is no file name or no asset', () => {
    expect(assetDisplayName(asset('a', '/'), 'clip')).toBe('clip');
    expect(assetDisplayName(undefined, 'clip')).toBe('clip');
  });
});

describe('storedNameBehind', () => {
  it('is the stored name only when it differs from the one shown', () => {
    expect(storedNameBehind(asset('a', 'media/p/ro_2.mp4', 'ro.mp4'))).toBe('ro_2.mp4');
    expect(storedNameBehind(asset('a', 'media/p/ro.mp4', 'ro.mp4'))).toBeUndefined();
    expect(storedNameBehind(asset('a', 'media/p/ro.mp4'))).toBeUndefined();
  });
});

describe('distinctAssetNames', () => {
  it('adds the stored name only where two assets would read the same', () => {
    const names = distinctAssetNames([
      asset('first', 'media/p/ro.mp4', 'ro.mp4'),
      asset('second', 'media/p/ro_2.mp4', 'ro.mp4'),
      asset('alone', 'media/p/My_Take_1.mov', 'My Take (1).mov'),
    ]);
    expect([...names]).toEqual([
      ['first', 'ro.mp4'],
      ['second', 'ro.mp4 (stored as ro_2.mp4)'],
      ['alone', 'My Take (1).mov'],
    ]);
  });
});
