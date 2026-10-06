import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FramePilotBridge, MediaStatusResult } from '@framepilot/shared-types';
import type { Asset, Timeline } from '@framepilot/timeline-schema';
import { mediaSrc } from './media.js';
import {
  offlineExportMessage,
  offlineTimelineMedia,
  refreshMediaStatus,
  relinkOfflineAsset,
} from './offlineMedia.js';

const install = (bridge: Partial<FramePilotBridge>): void => {
  window.framepilot = bridge as FramePilotBridge;
};

const asset = (id: string, path: string, kind: Asset['kind'] = 'video'): Asset =>
  ({ id, path, kind, durationSeconds: 10 }) as Asset;

const status = (offline: readonly string[], all: readonly string[]): MediaStatusResult => ({
  ok: true,
  entries: all.map((path) => ({ path, online: !offline.includes(path), linkedTo: null })),
});

afterEach(async () => {
  // Leave the module store empty for the next test.
  install({ mediaStatus: async ({ assetPaths }) => status([], assetPaths) });
  await refreshMediaStatus(['reset']);
  delete window.framepilot;
});

describe('refreshMediaStatus', () => {
  it('gives a file that comes back a new media url, so previews fetch it again', async () => {
    const paths = ['media/p1/A001.mov', 'media/p1/B001.mov'];
    install({ mediaStatus: async () => status(['media/p1/A001.mov'], paths) });
    await refreshMediaStatus(paths);
    const whileOffline = mediaSrc('media/p1/A001.mov');

    install({ mediaStatus: async () => status([], paths) });
    await refreshMediaStatus(paths);

    expect(mediaSrc('media/p1/A001.mov')).not.toBe(whileOffline);
    expect(mediaSrc('media/p1/A001.mov')).toMatch(
      /^fp-media:\/\/local\/media%2Fp1%2FA001\.mov\?r=\d+$/,
    );
    expect(mediaSrc('media/p1/B001.mov')).toBe('fp-media://local/media%2Fp1%2FB001.mov');
  });
});

describe('relinkOfflineAsset', () => {
  it('sends the other offline clips along, so a moved folder comes back in one go', async () => {
    const assets = [
      asset('a', 'media/p1/A001.mov'),
      asset('b', 'media/p1/B001.mov'),
      asset('c', 'media/p1/C001.mov'),
      asset('s', 'media/p1/still.jpg', 'image'),
    ];
    const paths = assets.map((each) => each.path);
    const offline = ['media/p1/A001.mov', 'media/p1/B001.mov', 'media/p1/still.jpg'];
    const relinkMedia = vi.fn(async () => ({
      ok: true as const,
      relinked: ['media/p1/A001.mov', 'media/p1/B001.mov'],
    }));
    install({ mediaStatus: async () => status(offline, paths), relinkMedia });
    await refreshMediaStatus(paths);

    const outcome = await relinkOfflineAsset(assets[0]!, assets, 'p1');

    expect(relinkMedia).toHaveBeenCalledWith({
      projectId: 'p1',
      target: { path: 'media/p1/A001.mov', kind: 'video', durationSeconds: 10 },
      others: [
        { path: 'media/p1/B001.mov', kind: 'video', durationSeconds: 10 },
        { path: 'media/p1/still.jpg', kind: 'image' },
      ],
    });
    expect(outcome).toEqual({ status: 'relinked', count: 2, message: 'Relinked 2 clips.' });
  });

  it('reports a cancelled dialog as nothing and a refusal in the host words', async () => {
    const assets = [asset('a', 'media/p1/A001.mov')];
    install({
      mediaStatus: async () => status(['media/p1/A001.mov'], ['media/p1/A001.mov']),
      relinkMedia: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, cancelled: true, error: 'Relink cancelled.' })
        .mockResolvedValueOnce({
          ok: false,
          error: '"A002.mov" is 12.0 s long, but the clip is 10.0 s.',
        }),
    });

    expect(await relinkOfflineAsset(assets[0]!, assets, 'p1')).toEqual({ status: 'cancelled' });
    expect(await relinkOfflineAsset(assets[0]!, assets, 'p1')).toEqual({
      status: 'failed',
      message: '"A002.mov" is 12.0 s long, but the clip is 10.0 s.',
    });
  });
});

describe('offlineTimelineMedia', () => {
  it('names only the offline clips the timeline uses', async () => {
    const assets = [
      asset('a', 'media/p1/A001.mov'),
      asset('b', 'media/p1/B001.mov'),
      asset('c', 'media/p1/C001.mov'),
    ];
    const timeline = {
      tracks: [{ id: 'v1', type: 'video', clips: [{ assetId: 'a' }, { assetId: 'b' }] }],
    } as unknown as Timeline;
    const mediaStatus = vi.fn(async ({ assetPaths }: { assetPaths: readonly string[] }) =>
      status(['media/p1/A001.mov', 'media/p1/C001.mov'], assetPaths),
    );
    install({ mediaStatus });

    const names = await offlineTimelineMedia(timeline, assets);

    expect(mediaStatus).toHaveBeenCalledWith({
      assetPaths: ['media/p1/A001.mov', 'media/p1/B001.mov'],
    });
    expect(names).toEqual(['A001.mov']);
  });

  it('is empty outside the desktop app', async () => {
    const timeline = { tracks: [{ clips: [{ assetId: 'a' }] }] } as unknown as Timeline;

    expect(await offlineTimelineMedia(timeline, [asset('a', 'blob:x')])).toEqual([]);
  });
});

describe('offlineExportMessage', () => {
  it('names one clip, or the first three and a count', () => {
    expect(offlineExportMessage(['A001.mov'])).toBe(
      'A001.mov is offline. Relink it in the Media bin before exporting.',
    );
    expect(offlineExportMessage(['A', 'B', 'C', 'D', 'E'])).toBe(
      '5 clips are offline: A, B, C and 2 more. Relink them in the Media bin before exporting.',
    );
  });
});
