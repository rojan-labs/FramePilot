/**
 * Media linked in place: import without copying, notice when an original moves, reconnect it
 * (ADR 0201).
 *
 * WHY: every bin import used to copy the whole file into the project before its card appeared,
 * so a drop of twenty camera files waited on twenty multi-gigabyte copies, and the project
 * folder doubled the footage on disk. Premiere, Resolve and Final Cut reference media where it
 * already is. Here the reference is a symlink in `media/<projectId>/`: `asset.path` keeps its
 * project-relative shape, so the engine, the `fp-media://` preview, capability packs and
 * derived-media keys all read it unchanged through the read-only media resolver
 * (`resolveMediaWithin`), while every write keeps the strict sandbox.
 *
 * A moved original leaves a dangling link: the clip is OFFLINE, not gone. Relink repoints the
 * link in place, so `asset.path` does not change, no edit is made, and the proxy and thumbnails
 * keyed by that path are reused.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  symlink,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import {
  createLogger,
  type MediaPlacement,
  type MediaRelinkCandidate,
  type MediaRelinkResult,
  type MediaStatusEntry,
} from '@framepilot/shared-types';
import { isLinkableMediaPath, resolveMediaWithin } from '@framepilot/shared-types/safety';
import { claimMediaPath, mediaRelativeDir, releaseMediaPath } from './media-import.js';

const log = createLogger('desktop:media-link');

/** Image extensions: an image clip may only be relinked to an image, a timed clip never to one. */
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif', '.tif', '.tiff', '.bmp', '.avif',
]); // prettier-ignore

/**
 * How far a replacement's length may drift from the clip's and still be the same file:
 * containers round differently (a re-wrapped or audio-padded file reads a frame or two off),
 * but a different take is seconds off.
 */
const DURATION_TOLERANCE_SECONDS = 0.5;
const DURATION_TOLERANCE_RATIO = 0.02;

/** Paths that are already URLs (browser session media) and never name a file. */
const URL_PATH = /^(blob:|https?:|data:)/;

/** Filesystem access, injected so every rule here is testable on a temp tree. */
export interface MediaLinkIO {
  realpath(file: string): Promise<string>;
  /** Follows links. `null` when nothing is there (or the link dangles). */
  statFile(file: string): Promise<{ readonly isFile: boolean } | null>;
  /** Does not follow links. `null` when nothing is there. */
  lstatKind(file: string): Promise<'link' | 'file' | 'other' | null>;
  readlink(file: string): Promise<string>;
  readdir(dir: string): Promise<string[]>;
  mkdirp(dir: string): Promise<void>;
  symlink(target: string, linkPath: string): Promise<void>;
  /** Copy-on-write clone when the volume supports it, a byte copy otherwise. */
  copyFile(from: string, to: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(file: string): Promise<void>;
  /** True for an SD card, card reader or disk image (see `volume-kind.ts`). */
  isRemovable(realPath: string): Promise<boolean>;
}

/** {@link MediaLinkIO} over `node:fs`; `isRemovable` comes from `createRemovableVolumeProbe`. */
export function nodeMediaLinkIO(isRemovable: (realPath: string) => Promise<boolean>): MediaLinkIO {
  return {
    realpath: (file) => realpath(file),
    statFile: async (file) => {
      try {
        return { isFile: (await stat(file)).isFile() };
      } catch {
        return null;
      }
    },
    lstatKind: async (file) => {
      try {
        const info = await lstat(file);
        return info.isSymbolicLink() ? 'link' : info.isFile() ? 'file' : 'other';
      } catch {
        return null;
      }
    },
    readlink: (file) => readlink(file),
    readdir: async (dir) => {
      try {
        return await readdir(dir);
      } catch {
        return [];
      }
    },
    mkdirp: async (dir) => {
      await mkdir(dir, { recursive: true });
    },
    symlink: (target, linkPath) => symlink(target, linkPath),
    copyFile: (from, to) => copyFile(from, to, constants.COPYFILE_FICLONE),
    rename: (from, to) => rename(from, to),
    unlink: async (file) => {
      try {
        await unlink(file);
      } catch {
        // Already gone: the only caller is cleanup after a failed attempt.
      }
    },
    isRemovable,
  };
}

/** Thrown for a request the user can act on; its message is shown as-is. */
export class MediaLinkError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'MediaLinkError';
  }
}

/** True when `child` is `parent` or inside it (both already real paths). */
function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** A link's target as an absolute path (a relative target is relative to the link's folder). */
async function linkTarget(io: MediaLinkIO, linkPath: string): Promise<string> {
  return path.resolve(path.dirname(linkPath), await io.readlink(linkPath));
}

/**
 * Bring a picked or dropped file into a project, linking it in place.
 *
 * Re-importing a file this project already links returns the existing link, so its proxy and
 * thumbnails are reused instead of derived again.
 *
 * @param projectsRoot - The sandbox root.
 * @param projectId - Untrusted; sanitised into the media folder name.
 * @param sourcePath - Untrusted absolute path from the OS picker or a drop.
 * @returns The project-relative path to store in `asset.path`, and how it was placed.
 * @throws {MediaLinkError} When the path is not an existing video, audio or image file.
 */
export async function linkMediaFile(
  projectsRoot: string,
  projectId: string,
  sourcePath: unknown,
  io: MediaLinkIO,
): Promise<{ path: string; placement: MediaPlacement }> {
  if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath) || sourcePath.includes('\0')) {
    throw new MediaLinkError('FramePilot could not tell where that file is on disk.');
  }
  const name = path.basename(sourcePath);
  if (!isLinkableMediaPath(sourcePath)) {
    throw new MediaLinkError(`"${name}" is not a video, audio or image file FramePilot can link.`);
  }
  let source: string;
  try {
    source = await io.realpath(sourcePath);
  } catch {
    throw new MediaLinkError(`"${name}" could not be found. It may have been moved or deleted.`);
  }
  if ((await io.statFile(source))?.isFile !== true) {
    throw new MediaLinkError(`"${name}" is not a file.`);
  }

  const root = await io.realpath(projectsRoot);
  if (isInside(root, source)) {
    return { path: path.relative(root, source).split(path.sep).join('/'), placement: 'in-place' };
  }

  const relativeDir = mediaRelativeDir(projectId);
  const existing = await existingLinkTo(io, path.join(root, relativeDir), source);
  if (existing !== null) {
    return { path: path.posix.join(relativeDir, existing), placement: 'linked' };
  }

  const claimed = await claimMediaPath(root, projectId, name);
  try {
    if (!(await io.isRemovable(source))) {
      try {
        await io.symlink(source, claimed.absolutePath);
        log.action('media linked', { placement: 'linked' });
        return { path: claimed.relativePath, placement: 'linked' };
      } catch (error) {
        // Windows without developer mode (EPERM), or a filesystem without links: copy.
        log.warn('link refused; copying instead', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await copyInto(io, source, claimed.absolutePath);
    log.action('media copied', { placement: 'copied' });
    return { path: claimed.relativePath, placement: 'copied' };
  } finally {
    releaseMediaPath(claimed.absolutePath);
  }
}

/** The name of a link in `absoluteDir` that already points at `source`, if any. */
async function existingLinkTo(
  io: MediaLinkIO,
  absoluteDir: string,
  source: string,
): Promise<string | null> {
  for (const entry of await io.readdir(absoluteDir)) {
    const candidate = path.join(absoluteDir, entry);
    if ((await io.lstatKind(candidate)) !== 'link') continue;
    try {
      if ((await linkTarget(io, candidate)) === source) return entry;
    } catch {
      // Unreadable link: not ours to judge here.
    }
  }
  return null;
}

/** Copy through a hidden part file and rename, so a half-copied file never has the real name. */
async function copyInto(io: MediaLinkIO, source: string, destination: string): Promise<void> {
  const part = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${randomUUID()}.part`,
  );
  try {
    await io.copyFile(source, part);
    await io.rename(part, destination);
  } catch (error) {
    await io.unlink(part);
    throw error;
  }
}

/**
 * Which of `assetPaths` are reachable.
 *
 * @param baseDir - The project file's folder; asset paths are relative to it.
 * @param projectsRoot - The sandbox root.
 */
export async function mediaStatus(
  baseDir: string,
  projectsRoot: string,
  assetPaths: readonly unknown[],
  io: MediaLinkIO,
): Promise<MediaStatusEntry[]> {
  const entries: MediaStatusEntry[] = [];
  for (const assetPath of assetPaths) {
    if (typeof assetPath !== 'string') continue;
    if (URL_PATH.test(assetPath)) {
      entries.push({ path: assetPath, online: true, linkedTo: null });
      continue;
    }
    entries.push({
      path: assetPath,
      ...(await reachability(baseDir, projectsRoot, assetPath, io)),
    });
  }
  return entries;
}

async function reachability(
  baseDir: string,
  projectsRoot: string,
  assetPath: string,
  io: MediaLinkIO,
): Promise<{ online: boolean; linkedTo: string | null }> {
  let absolute: string;
  try {
    absolute = resolveMediaWithin(projectsRoot, path.resolve(baseDir, assetPath));
  } catch {
    return { online: false, linkedTo: null };
  }
  const kind = await io.lstatKind(absolute);
  if (kind === null) return { online: false, linkedTo: null };
  const online = (await io.statFile(absolute))?.isFile === true;
  return { online, linkedTo: kind === 'link' ? await linkTarget(io, absolute) : null };
}

/** What the relink needs from the host beyond the filesystem. */
export interface RelinkDependencies {
  /** Native open-file dialog; resolves `undefined` when cancelled. */
  chooseFile(title: string, defaultPath: string | undefined): Promise<string | undefined>;
  /** The duration of the media at an absolute in-root path, `null` when unreadable. */
  probeDuration(absolutePath: string): Promise<number | null>;
}

/** One clip the relink resolved: where its link lives and where it last pointed. */
interface OfflineClip {
  readonly clip: MediaRelinkCandidate;
  readonly linkPath: string;
  readonly lastKnown: string | null;
}

/**
 * Reconnect offline media: the editor chooses the file for `target`; clips in `others` follow
 * when their file is in the chosen folder (same sub-path, or same name).
 *
 * @param baseDir - The project file's folder; asset paths are relative to it.
 */
export async function relinkOfflineMedia(
  baseDir: string,
  projectsRoot: string,
  target: MediaRelinkCandidate,
  others: readonly MediaRelinkCandidate[],
  io: MediaLinkIO,
  dependencies: RelinkDependencies,
): Promise<MediaRelinkResult> {
  const offlineTarget = await offlineClip(baseDir, projectsRoot, target, io);
  if (offlineTarget === null) return { ok: false, error: 'That clip is not offline.' };
  const clipName = path.basename(offlineTarget.lastKnown ?? target.path);
  const picked = await dependencies.chooseFile(
    `Relink "${clipName}"`,
    offlineTarget.lastKnown === null ? undefined : path.dirname(offlineTarget.lastKnown),
  );
  if (picked === undefined) return { ok: false, cancelled: true, error: 'Relink cancelled.' };

  const refused = await reconnect(offlineTarget, picked, io, dependencies);
  if (refused !== null) return { ok: false, error: refused };
  const chosen = await io.realpath(picked);
  const relinked = [target.path];

  const oldDir = offlineTarget.lastKnown === null ? null : path.dirname(offlineTarget.lastKnown);
  const newDir = path.dirname(chosen);
  for (const other of others) {
    if (relinked.includes(other.path)) continue;
    const offline = await offlineClip(baseDir, projectsRoot, other, io);
    if (offline === null) continue;
    for (const candidate of siblingCandidates(offline, oldDir, newDir)) {
      if ((await io.statFile(candidate))?.isFile !== true) continue;
      if ((await reconnect(offline, candidate, io, dependencies)) === null) {
        relinked.push(other.path);
        break;
      }
    }
  }
  log.action('media relinked', { requested: others.length + 1, relinked: relinked.length });
  return { ok: true, relinked };
}

async function offlineClip(
  baseDir: string,
  projectsRoot: string,
  clip: MediaRelinkCandidate,
  io: MediaLinkIO,
): Promise<OfflineClip | null> {
  if (typeof clip?.path !== 'string' || URL_PATH.test(clip.path)) return null;
  let linkPath: string;
  try {
    linkPath = resolveMediaWithin(projectsRoot, path.resolve(baseDir, clip.path));
  } catch {
    return null;
  }
  if ((await io.statFile(linkPath))?.isFile === true) return null;
  const kind = await io.lstatKind(linkPath);
  // A missing COPY has no link to repoint; the relink creates one at its path. Anything else
  // there (a folder) is not ours to replace.
  if (kind !== null && kind !== 'link') return null;
  return { clip, linkPath, lastKnown: kind === 'link' ? await linkTarget(io, linkPath) : null };
}

/** Where a sibling's file would be if its folder moved the way the chosen file's did. */
function siblingCandidates(offline: OfflineClip, oldDir: string | null, newDir: string): string[] {
  const candidates: string[] = [];
  const lastKnown = offline.lastKnown;
  if (oldDir !== null && lastKnown !== null && isInside(oldDir, lastKnown)) {
    candidates.push(path.join(newDir, path.relative(oldDir, lastKnown)));
  }
  candidates.push(path.join(newDir, path.basename(lastKnown ?? offline.clip.path)));
  return [...new Set(candidates)];
}

/**
 * Point `offline`'s link at `candidate` if it is the same clip. Returns `null` on success, or the
 * sentence the editor sees. The candidate is proved through a temporary link beside the real one
 * (the engine can only read inside the projects folder) and only then renamed over it, so a
 * refused file never touches the clip.
 */
async function reconnect(
  offline: OfflineClip,
  candidate: string,
  io: MediaLinkIO,
  dependencies: RelinkDependencies,
): Promise<string | null> {
  const name = path.basename(candidate);
  if (!isLinkableMediaPath(candidate)) return `"${name}" is not a video, audio or image file.`;
  let source: string;
  try {
    source = await io.realpath(candidate);
  } catch {
    return `"${name}" could not be found.`;
  }
  if ((await io.statFile(source))?.isFile !== true) return `"${name}" is not a file.`;
  const isImage = IMAGE_EXTENSIONS.has(path.extname(source).toLowerCase());
  if (isImage !== (offline.clip.kind === 'image')) {
    return offline.clip.kind === 'image'
      ? `"${name}" is not an image. Choose the original picture.`
      : `"${name}" is a picture. Choose the original ${offline.clip.kind} file.`;
  }

  await io.mkdirp(path.dirname(offline.linkPath));
  const trial = path.join(
    path.dirname(offline.linkPath),
    `.${path.basename(offline.linkPath)}.relink-${randomUUID()}`,
  );
  await io.symlink(source, trial);
  try {
    const expected = offline.clip.durationSeconds;
    if (offline.clip.kind !== 'image' && expected !== undefined && expected > 0) {
      const actual = await dependencies.probeDuration(trial);
      if (actual === null) {
        await io.unlink(trial);
        return `FramePilot could not read "${name}". Choose another file.`;
      }
      const tolerance = Math.max(DURATION_TOLERANCE_SECONDS, expected * DURATION_TOLERANCE_RATIO);
      if (Math.abs(actual - expected) > tolerance) {
        await io.unlink(trial);
        return `"${name}" is ${formatSeconds(actual)} long, but the clip is ${formatSeconds(expected)}. Choose the original file.`;
      }
    }
    await io.rename(trial, offline.linkPath);
    return null;
  } catch (error) {
    await io.unlink(trial);
    throw error;
  }
}

/** `12.0 s` / `1:05` — the way the bin shows lengths. */
function formatSeconds(seconds: number): string {
  if (seconds < 59.95) return `${seconds.toFixed(1)} s`;
  const total = Math.round(seconds);
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * The ids of `assets` whose files are missing, for the AI run's context (ADR 0201): a run
 * that does not know plans an export or a transcript the engine then cannot read.
 */
export async function offlineAssetIds(
  baseDir: string,
  projectsRoot: string,
  assets: readonly { readonly id: string; readonly path: string }[],
  io: MediaLinkIO,
): Promise<string[]> {
  const entries = await mediaStatus(
    baseDir,
    projectsRoot,
    assets.map((asset) => asset.path),
    io,
  );
  const offline = new Set(entries.filter((entry) => !entry.online).map((entry) => entry.path));
  return assets.filter((asset) => offline.has(asset.path)).map((asset) => asset.id);
}

/**
 * Read a project asset's bytes for a host that uploads them (hosted speech-to-text): resolved
 * against the project file's folder through the read-only media resolver, so a clip linked in
 * place is read from its original (ADR 0201) and a link to anything but media is refused.
 *
 * @param projectFilePath - The project file; asset paths are relative to its folder.
 * @throws {PathTraversalError} When the asset path escapes the projects root.
 */
export async function readAssetBytes(
  projectsRoot: string,
  projectFilePath: string,
  assetPath: string,
): Promise<Uint8Array> {
  const absolute = resolveMediaWithin(
    projectsRoot,
    path.resolve(path.dirname(projectFilePath), assetPath),
  );
  return new Uint8Array(await readFile(absolute));
}
