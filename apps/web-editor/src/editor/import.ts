/** Media import (plan/PLAN.md Phase 3.2). */
import type { Asset, AssetMedia } from '@framepilot/timeline-schema';
import {
  encodeMediaImportChunk,
  MEDIA_IMPORT_MAX_CHUNK_BYTES,
  type ImportAssetResult,
  type MediaImportChunkBridge,
  type MediaImportDestination,
} from '@framepilot/shared-types';
import { getBridge, importAsset, importMedia, isDesktop } from './bridge.js';

export type MediaKind = Asset['kind'];

export interface ImportedMedia {
  readonly path: string;
  readonly fileName: string;
  readonly durationSeconds: number;
  readonly kind: MediaKind;
}

const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'media';

export function kindOf(mimeType: string): MediaKind {
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('image/')) return 'image';
  return 'video';
}

export function assetIdFor(fileName: string, existingIds: readonly string[] = []): string {
  const base = `asset_${slug(fileName)}`;
  const taken = new Set(existingIds);
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}_${n}`;
  return id;
}

export function buildAsset(
  media: ImportedMedia,
  existingIds: readonly string[] = [],
  engineMedia?: AssetMedia,
): Asset {
  const id = assetIdFor(media.fileName, existingIds);
  const asset: Asset = {
    id,
    path: media.path,
    // The path may end in a safe, de-duplicated name; this is the one the editor picked (#171).
    originalName: media.fileName,
    kind: media.kind,
    durationSeconds: media.durationSeconds,
  };
  return engineMedia ? { ...asset, media: engineMedia } : asset;
}

/** How a caller follows a derivation that takes minutes. */
export interface DeriveMediaWatcher {
  /** What is ready so far (waveform and thumbnails come first) and the proxy's 0..1 progress. */
  readonly onPartial?: (media: AssetMedia | undefined, proxyProgress: number) => void;
  /** Checked between steps; `false` stops asking, and the engine then stops the work. */
  readonly isWanted?: () => boolean;
}

/**
 * Derive a file's waveform, thumbnails and preview proxy in the engine (desktop only).
 *
 * @returns The finished media, or `undefined` when there is none (browser build, engine down,
 *   nothing derived) or the caller stopped wanting it.
 */
export async function deriveEngineMedia(
  onDiskPath: string,
  brainRef?: { projectId: string; assetId: string },
  watcher: DeriveMediaWatcher = {},
): Promise<AssetMedia | undefined> {
  if (!isDesktop()) return undefined;
  for (;;) {
    const result = await importAsset({ inputPath: onDiskPath, proxy: true, ...brainRef });
    if (!result.ok) return undefined;
    const media = toAssetMedia(result.media);
    if (result.pending !== true) return media;
    if (watcher.isWanted?.() === false) return undefined;
    watcher.onPartial?.(media, result.proxyProgress ?? 0);
  }
}

/** The engine's answer as the document stores it, or `undefined` when it holds nothing. */
function toAssetMedia(
  derived: Extract<ImportAssetResult, { ok: true }>['media'],
): AssetMedia | undefined {
  const {
    width,
    height,
    pixelAspectRatio,
    rotation,
    peaks,
    peaksPerSecond,
    thumbnailPaths,
    proxyPath,
  } = derived;
  if (
    width === undefined &&
    height === undefined &&
    peaks === undefined &&
    peaksPerSecond === undefined &&
    thumbnailPaths === undefined &&
    proxyPath === undefined
  )
    return undefined;
  const media: AssetMedia = {};
  // Both or neither: a reader that finds only a width cannot decide anything with it,
  // and absent must keep meaning "not probed" rather than "square". Carrying the pair is
  // what makes schema v21's `AssetMedia.width/height` reach an imported asset at all —
  // without it every desktop import arrived shapeless, and the two checks that warn
  // about a landscape source in a portrait frame could never fire.
  if (width !== undefined && height !== undefined) {
    media.width = width;
    media.height = height;
    // Schema v22 display geometry: mask pixels are display-corrected, so an anamorphic or
    // rotated phone clip needs these to be masked undistorted. Absent ≡ square, unrotated.
    if (pixelAspectRatio !== undefined) media.pixelAspectRatio = pixelAspectRatio;
    if (rotation !== undefined) media.rotation = rotation;
  }
  if (peaks !== undefined) media.peaks = peaks;
  if (peaksPerSecond !== undefined) media.peaksPerSecond = peaksPerSecond;
  if (thumbnailPaths !== undefined) media.thumbnailPaths = thumbnailPaths;
  if (proxyPath !== undefined) media.proxyPath = proxyPath;
  return media;
}

/**
 * Whether `asset` is footage on disk the engine has not finished preparing: no derived media at
 * all, or a video with no preview proxy. The app closing mid-transcode leaves the first; a long
 * video imported while proxies stopped at 15 minutes is the second (#176).
 */
export function needsEngineMedia(asset: Asset): boolean {
  if (asset.kind === 'image' || /^(blob|data|https?):/.test(asset.path)) return false;
  return !asset.media || (asset.kind === 'video' && !asset.media.proxyPath);
}

/** Production payload size. Shared validation enforces this as a hard host ceiling. */
export const MEDIA_IMPORT_CHUNK_BYTES = MEDIA_IMPORT_MAX_CHUNK_BYTES;

/** Pure work-bound helper used by tests/telemetry without allocating the media bytes. */
export function mediaImportChunkCount(fileSize: number): number {
  if (!Number.isFinite(fileSize) || fileSize < 0) throw new RangeError('Invalid media file size.');
  return Math.max(1, Math.ceil(fileSize / MEDIA_IMPORT_CHUNK_BYTES));
}

let uploadSequence = 0;
const nextUploadId = (): string => `upload_${(uploadSequence += 1)}`;

async function sendMediaChunk(args: {
  readonly projectId: string;
  readonly fileName: string;
  readonly uploadId: string;
  readonly offset: number;
  readonly final: boolean;
  readonly targetPath?: string;
  readonly destination?: MediaImportDestination;
  readonly payload: Uint8Array;
}): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const bridge = getBridge() as
    (ReturnType<typeof getBridge> & Partial<MediaImportChunkBridge>) | null;
  if (bridge?.importMediaChunk) {
    return bridge.importMediaChunk({
      projectId: args.projectId,
      fileName: args.fileName,
      uploadId: args.uploadId,
      offset: args.offset,
      final: args.final,
      ...(args.targetPath === undefined ? {} : { targetPath: args.targetPath }),
      ...(args.destination === undefined ? {} : { destination: args.destination }),
      // `payload.buffer` may be a SharedArrayBuffer. IPC owns an exact, transferable ArrayBuffer
      // copy so the typed transport contract cannot alias mutable caller memory.
      data: Uint8Array.from(args.payload).buffer,
    });
  }
  const data = encodeMediaImportChunk(
    {
      uploadId: args.uploadId,
      offset: args.offset,
      final: args.final,
      ...(args.targetPath === undefined ? {} : { targetPath: args.targetPath }),
      ...(args.destination === undefined ? {} : { destination: args.destination }),
    },
    args.payload,
  );
  return importMedia({ projectId: args.projectId, fileName: args.fileName, data });
}

/**
 * Copy a picked file into the project and return its on-disk path.
 *
 * @param destination - Omitted for a media-bin import. `'attachments'` puts the copy in
 *   the folder the AI sidebar's reference sweep owns, which is the ONLY thing that makes
 *   the file reclaimable later: an attachment written beside the user's footage cannot be
 *   told apart from it and so can never be safely deleted.
 */
export async function materializeImportedMedia(
  media: ImportedMedia,
  file: File,
  projectId: string,
  destination?: MediaImportDestination,
): Promise<ImportedMedia> {
  if (!isDesktop()) return media;
  const uploadId = nextUploadId();
  let offset = 0;
  let targetPath: string | undefined;
  do {
    const end = Math.min(file.size, offset + MEDIA_IMPORT_CHUNK_BYTES);
    const payload = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    const result = await sendMediaChunk({
      projectId,
      fileName: file.name,
      uploadId,
      offset,
      final: end >= file.size,
      ...(targetPath === undefined ? {} : { targetPath }),
      ...(destination === undefined ? {} : { destination }),
      payload,
    });
    if (!result.ok) return media;
    targetPath = result.path;
    offset = end;
  } while (offset < file.size);
  URL.revokeObjectURL(media.path);
  return targetPath === undefined ? media : { ...media, path: targetPath };
}

/**
 * Bring a picked or dropped file into the project (desktop): LINKED in place, the way
 * Premiere and Resolve reference footage, so import costs the same for a 40 GB camera file as
 * for a photo (ADR 0201). The host copies instead where a link would be wrong (an SD card, a
 * disk image) and says so in `placement`.
 *
 * Falls back to {@link materializeImportedMedia}'s copy when there is nothing to link: the
 * browser build, a `File` with no path on disk, a host whose preload predates linking, or a
 * file the host declines to link.
 */
export async function placeImportedMedia(
  media: ImportedMedia,
  file: File,
  projectId: string,
): Promise<ImportedMedia> {
  const bridge = getBridge();
  const sourcePath = bridge?.pathForFile?.(file) ?? '';
  if (bridge?.linkMedia !== undefined && sourcePath !== '') {
    const placed = await bridge.linkMedia({ projectId, sourcePath });
    if (placed.ok) {
      URL.revokeObjectURL(media.path);
      return { ...media, path: placed.path };
    }
  }
  return materializeImportedMedia(media, file, projectId);
}

/** How long a still runs when it is placed: a picture file has no duration of its own. */
export const IMAGE_DEFAULT_SECONDS = 5;

export function probeMediaFile(file: File): Promise<ImportedMedia> {
  const kind = kindOf(file.type);
  const path = URL.createObjectURL(file);
  if (kind === 'image') {
    return Promise.resolve({
      path,
      fileName: file.name,
      durationSeconds: IMAGE_DEFAULT_SECONDS,
      kind,
    });
  }
  return new Promise<ImportedMedia>((resolve, reject) => {
    const element = document.createElement(kind === 'audio' ? 'audio' : 'video');
    element.preload = 'metadata';
    element.onloadedmetadata = () => {
      const durationSeconds = Number.isFinite(element.duration) ? element.duration : 0;
      resolve({ path, fileName: file.name, durationSeconds, kind });
    };
    element.onerror = () => {
      URL.revokeObjectURL(path);
      reject(new Error(`Could not read media: ${file.name}`));
    };
    element.src = path;
  });
}

/**
 * Engine derivations run at most this many at once. Matches the sidecar's own
 * `/asset-media` gate (`asset_media_concurrency`, 2): asking for more only queues there,
 * and the picture of every card would wait behind the slowest transcode.
 */
export const DERIVE_CONCURRENCY = 2;

/**
 * A FIFO limiter: `run(task)` starts `task` once fewer than `limit` are in flight.
 * A task that rejects still frees its slot.
 */
export function createTaskLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = (): void => {
    active -= 1;
    waiting.shift()?.();
  };
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      release();
    }
  };
}
