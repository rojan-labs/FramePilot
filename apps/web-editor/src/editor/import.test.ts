import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FramePilotBridge, ImportAssetResult, MediaImportRequest } from '@framepilot/shared-types';
import { decodeMediaImportChunk } from '@framepilot/shared-types';
import {
  MEDIA_IMPORT_CHUNK_BYTES,
  assetIdFor,
  buildAsset,
  createTaskLimiter,
  deriveEngineMedia,
  kindOf,
  materializeImportedMedia,
  placeImportedMedia,
  type ImportedMedia,
} from './import.js';

describe('kindOf', () => {
  it('classifies media by MIME type, defaulting unknown types to video', () => {
    expect(kindOf('audio/mpeg')).toBe('audio');
    expect(kindOf('image/png')).toBe('image');
    expect(kindOf('video/mp4')).toBe('video');
    expect(kindOf('application/octet-stream')).toBe('video');
  });
});

describe('buildAsset', () => {
  const media = (fileName: string): ImportedMedia => ({
    path: `blob:${fileName}`,
    fileName,
    durationSeconds: 12.5,
    kind: 'video',
  });

  it('derives deterministic ids and de-duplicates them', () => {
    const first = buildAsset(media('My Clip.MP4'));
    const second = buildAsset(media('My Clip.MP4'), [first.id]);
    expect(first.id).toBe('asset_my_clip');
    expect(second.id).toBe('asset_my_clip_2');
    expect(buildAsset(media('***.mov')).id).toBe('asset_media');
  });

  it('keeps the name the editor picked, whatever the file is stored as (#171)', () => {
    const stored = { ...media('My Take (1).MP4'), path: 'media/p/My_Take_1_2.MP4' };
    expect(buildAsset(stored)).toMatchObject({
      path: 'media/p/My_Take_1_2.MP4',
      originalName: 'My Take (1).MP4',
    });
  });

  it('attaches engine media only when present', () => {
    expect(buildAsset(media('clip.mp4'), [], { peaks: [0.1] }).media).toEqual({ peaks: [0.1] });
    expect('media' in buildAsset(media('clip.mp4'))).toBe(false);
  });
});

describe('deriveEngineMedia', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
  });

  const installBridge = (bridge: Partial<FramePilotBridge>): void => {
    (globalThis as { window?: { framepilot?: FramePilotBridge } }).window = {
      framepilot: bridge as FramePilotBridge,
    };
  };

  it('returns undefined in browser mode', async () => {
    (globalThis as { window?: { framepilot?: FramePilotBridge } }).window = {};
    expect(await deriveEngineMedia('media/p/clip.mp4')).toBeUndefined();
  });

  it('maps successful media handles and forwards the brain reference', async () => {
    const importAsset = vi.fn(
      async (): Promise<ImportAssetResult> => ({
        ok: true,
        durationSeconds: 12,
        kind: 'video',
        media: { peaks: [0.2], proxyPath: 'proxy.mp4' },
      }),
    );
    installBridge({ importAsset });
    await expect(
      deriveEngineMedia('media/p/clip.mp4', { projectId: 'proj_1', assetId: 'asset_clip' }),
    ).resolves.toEqual({ peaks: [0.2], proxyPath: 'proxy.mp4' });
    expect(importAsset).toHaveBeenCalledWith({
      inputPath: 'media/p/clip.mp4',
      proxy: true,
      projectId: 'proj_1',
      assetId: 'asset_clip',
    });
  });

  it('carries the probed pixel dimensions onto the asset', async () => {
    // Schema v21 added `AssetMedia.width/height` so a landscape source in a portrait
    // sequence could be recognised before it renders with black bars. The engine
    // returned them and the desktop client forwarded them, but the IPC result type
    // omitted the pair and this function destructured only the other four fields — so
    // every imported asset arrived shapeless and BOTH safeguards that read the shape
    // (`list_assets`' letterbox note, the review's reframe check) were silently
    // disarmed. The schema shipped; the capability did not.
    installBridge({
      importAsset: async (): Promise<ImportAssetResult> => ({
        ok: true,
        durationSeconds: 12,
        kind: 'video',
        media: { width: 3840, height: 2160, proxyPath: 'proxy.mp4' },
      }),
    });
    await expect(deriveEngineMedia('media/p/clip.mp4')).resolves.toEqual({
      width: 3840,
      height: 2160,
      proxyPath: 'proxy.mp4',
    });
  });

  it('carries pixel aspect ratio and rotation onto the asset (schema v22)', async () => {
    installBridge({
      importAsset: async (): Promise<ImportAssetResult> => ({
        ok: true,
        durationSeconds: 12,
        kind: 'video',
        media: { width: 1440, height: 1080, pixelAspectRatio: 4 / 3, rotation: 270 },
      }),
    });
    await expect(deriveEngineMedia('media/p/hdv.mov')).resolves.toEqual({
      width: 1440,
      height: 1080,
      pixelAspectRatio: 4 / 3,
      rotation: 270,
    });
  });

  it('keeps dimensions all-or-nothing, so absent never reads as square', async () => {
    installBridge({
      importAsset: async (): Promise<ImportAssetResult> => ({
        ok: true,
        durationSeconds: 12,
        kind: 'video',
        media: { width: 3840, peaks: [0.1] },
      }),
    });
    await expect(deriveEngineMedia('x')).resolves.toEqual({ peaks: [0.1] });
  });

  it('treats a shape on its own as media worth keeping', async () => {
    // An image has no peaks, no proxy and no thumbnails — its dimensions are the only
    // handle it has, and returning undefined here would discard them.
    installBridge({
      importAsset: async (): Promise<ImportAssetResult> => ({
        ok: true,
        durationSeconds: null,
        kind: 'image',
        media: { width: 4032, height: 3024 },
      }),
    });
    await expect(deriveEngineMedia('x')).resolves.toEqual({ width: 4032, height: 3024 });
  });

  it('degrades on engine failure or empty media', async () => {
    installBridge({ importAsset: async () => ({ ok: false, error: 'down' }) });
    expect(await deriveEngineMedia('x')).toBeUndefined();
    installBridge({
      importAsset: async () => ({ ok: true, durationSeconds: 1, kind: 'video', media: {} }),
    });
    expect(await deriveEngineMedia('x')).toBeUndefined();
  });

  it('keeps asking while the proxy is being made, reporting what is ready', async () => {
    const answers: ImportAssetResult[] = [
      { ok: true, pending: true, durationSeconds: 3532, kind: 'video', media: { peaks: [0.1] } },
      {
        ok: true,
        pending: true,
        proxyProgress: 0.5,
        durationSeconds: 3532,
        kind: 'video',
        media: { peaks: [0.1] },
      },
      { ok: true, durationSeconds: 3532, kind: 'video', media: { peaks: [0.1], proxyPath: 'p' } },
    ];
    installBridge({ importAsset: async () => answers.shift()! });
    const partial = vi.fn();
    await expect(deriveEngineMedia('x', undefined, { onPartial: partial })).resolves.toEqual({
      peaks: [0.1],
      proxyPath: 'p',
    });
    expect(partial.mock.calls).toEqual([
      [{ peaks: [0.1] }, 0],
      [{ peaks: [0.1] }, 0.5],
    ]);
  });

  it('stops asking once the clip is no longer wanted', async () => {
    const importAsset = vi.fn(
      async (): Promise<ImportAssetResult> => ({
        ok: true,
        pending: true,
        durationSeconds: 3532,
        kind: 'video',
        media: {},
      }),
    );
    installBridge({ importAsset });
    await expect(
      deriveEngineMedia('x', undefined, { isWanted: () => importAsset.mock.calls.length < 3 }),
    ).resolves.toBeUndefined();
    expect(importAsset).toHaveBeenCalledTimes(3);
  });
});

describe('materializeImportedMedia', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
  });

  it('sends large desktop files as bounded ordered chunks and continues at the returned path', async () => {
    const requests: MediaImportRequest[] = [];
    const importMedia = vi.fn(async (request: MediaImportRequest) => {
      requests.push(request);
      return { ok: true as const, path: 'media/project_demo/big.mp4' };
    });
    (globalThis as { window?: { framepilot?: FramePilotBridge } }).window = {
      framepilot: { importMedia } as unknown as FramePilotBridge,
    };
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const bytes = new Uint8Array(MEDIA_IMPORT_CHUNK_BYTES + 17);
    bytes[0] = 7;
    bytes[bytes.length - 1] = 9;
    const file = new File([bytes], 'big.mp4', { type: 'video/mp4' });
    const media: ImportedMedia = {
      path: 'blob:big',
      fileName: 'big.mp4',
      durationSeconds: 10,
      kind: 'video',
    };
    await expect(materializeImportedMedia(media, file, 'project_demo')).resolves.toEqual({
      ...media,
      path: 'media/project_demo/big.mp4',
    });
    expect(requests).toHaveLength(2);
    const first = decodeMediaImportChunk(new Uint8Array(requests[0]!.data))!;
    const second = decodeMediaImportChunk(new Uint8Array(requests[1]!.data))!;
    expect(first.payload.byteLength).toBe(MEDIA_IMPORT_CHUNK_BYTES);
    expect(first.header).toMatchObject({ offset: 0, final: false });
    expect(second.payload.byteLength).toBe(17);
    expect(second.header).toMatchObject({
      offset: MEDIA_IMPORT_CHUNK_BYTES,
      final: true,
      targetPath: 'media/project_demo/big.mp4',
    });
  });

  it('keeps browser imports on their object URL and keeps it on a host copy failure', async () => {
    const media: ImportedMedia = {
      path: 'blob:small',
      fileName: 'small.mp4',
      durationSeconds: 1,
      kind: 'video',
    };
    const file = new File([new Uint8Array([1])], 'small.mp4', { type: 'video/mp4' });
    (globalThis as { window?: { framepilot?: FramePilotBridge } }).window = {};
    expect(await materializeImportedMedia(media, file, 'p')).toBe(media);

    (globalThis as { window?: { framepilot?: FramePilotBridge } }).window = {
      framepilot: {
        importMedia: async () => ({ ok: false as const, error: 'disk full' }),
      } as unknown as FramePilotBridge,
    };
    expect(await materializeImportedMedia(media, file, 'p')).toBe(media);
  });
});

describe('assetIdFor', () => {
  it('matches buildAsset id selection', () => {
    const predicted = assetIdFor('My Clip.MP4');
    expect(predicted).toBe('asset_my_clip');
    expect(assetIdFor('My Clip.MP4', [predicted])).toBe('asset_my_clip_2');
  });
});

describe('placeImportedMedia (ADR 0201)', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
  });

  const probed: ImportedMedia = {
    path: 'blob:session-1',
    fileName: 'A001.mov',
    durationSeconds: 600,
    kind: 'video',
  };
  const file = new File(['x'], 'A001.mov', { type: 'video/quicktime' });

  const install = (bridge: Partial<FramePilotBridge>): void => {
    (globalThis as { window?: { framepilot?: FramePilotBridge } }).window = {
      framepilot: bridge as FramePilotBridge,
    };
  };

  it('links the original by its path on disk and sends no bytes', async () => {
    const linkMedia = vi.fn(async () => ({
      ok: true as const,
      path: 'media/p1/A001.mov',
      placement: 'linked' as const,
    }));
    const importMediaChunk = vi.fn();
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    install({ pathForFile: () => '/Volumes/SSD/DAY1/A001.mov', linkMedia, importMediaChunk } as Partial<FramePilotBridge>);

    const placed = await placeImportedMedia(probed, file, 'p1');

    expect(linkMedia).toHaveBeenCalledWith({ projectId: 'p1', sourcePath: '/Volumes/SSD/DAY1/A001.mov' });
    expect(importMediaChunk).not.toHaveBeenCalled();
    expect(placed).toEqual({ ...probed, path: 'media/p1/A001.mov' });
  });

  it('copies when the file has no path on disk', async () => {
    const linkMedia = vi.fn();
    const importMediaChunk = vi.fn(async () => ({ ok: true as const, path: 'media/p1/A001.mov' }));
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    install({ pathForFile: () => '', linkMedia, importMediaChunk } as Partial<FramePilotBridge>);

    const placed = await placeImportedMedia(probed, file, 'p1');

    expect(linkMedia).not.toHaveBeenCalled();
    expect(importMediaChunk).toHaveBeenCalled();
    expect(placed.path).toBe('media/p1/A001.mov');
  });

  it('copies when the host declines to link', async () => {
    const importMediaChunk = vi.fn(async () => ({ ok: true as const, path: 'media/p1/A001.mov' }));
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    install({
      pathForFile: () => '/Users/me/A001.mov',
      linkMedia: async () => ({ ok: false as const, error: 'nope' }),
      importMediaChunk,
    } as Partial<FramePilotBridge>);

    await placeImportedMedia(probed, file, 'p1');

    expect(importMediaChunk).toHaveBeenCalled();
  });
});

describe('createTaskLimiter', () => {
  it('runs at most `limit` tasks at once, in order, and frees a slot when one fails', async () => {
    const run = createTaskLimiter(2);
    const started: string[] = [];
    const releases = new Map<string, (ok: boolean) => void>();
    const task = (name: string) => () =>
      new Promise<string>((resolve, reject) => {
        started.push(name);
        releases.set(name, (ok) => (ok ? resolve(name) : reject(new Error(name))));
      });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    const a = run(task('a'));
    const b = run(task('b'));
    const c = run(task('c'));
    await settle();
    expect(started).toEqual(['a', 'b']);

    releases.get('a')!(false);
    await expect(a).rejects.toThrow('a');
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);

    releases.get('b')!(true);
    releases.get('c')!(true);
    await expect(Promise.all([b, c])).resolves.toEqual(['b', 'c']);
  });
});
