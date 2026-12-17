/**
 * Node file access behind the home screen's project list ({@link ProjectListIO}).
 *
 * Sandboxed: every path, a bare top-level name or a recents entry's absolute path alike,
 * goes through {@link sandboxProjectPath} (the shared `resolveWithin`, which also follows
 * symlinks) before anything is stat'ed or read, so a symlink or recents entry that leads
 * outside the projects root is skipped, never followed.
 *
 * The one write is the poster cache: a project's thumbnails are full-resolution frames
 * (often several MB of PNG), so the home screen gets small JPEGs made once and kept under
 * {@link POSTER_CACHE_DIR}, inside the root the media protocol already serves.
 */
import { createHash } from 'node:crypto';
import { mkdir, open, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createLogger } from '@framepilot/shared-types';
import { sandboxProjectPath } from '../ipc/sandbox.js';
import type { ProjectFileInfo, ProjectListIO } from './project-list.js';

const log = createLogger('desktop:project-list');

/** Errors that only mean "no such project file here". */
const ABSENT_FILE_CODES = new Set(['ENOENT', 'ENOTDIR']);

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

/**
 * Resolve `candidate` inside `projectsRoot`, or `null` when it escapes. A root that is
 * missing makes the sandbox itself throw; that also reads as "not listable".
 */
function sandboxed(projectsRoot: string, candidate: string): string | null {
  try {
    const guard = sandboxProjectPath(projectsRoot, candidate);
    return guard.ok ? guard.path : null;
  } catch {
    return null;
  }
}

/** Where posters are cached, relative to the projects root (beside the other derived media). */
export const POSTER_CACHE_DIR = path.join('.framepilot-derived', 'home-posters');

/** Poster width in pixels: two columns of a dense grid at 2× pixel density. */
export const POSTER_WIDTH = 480;

/**
 * How long one list request waits for a poster that is still being made. The list must
 * never stall on a slow thumbnail: past this the entry goes without, and the poster, which
 * keeps being made, is there from the next listing on.
 */
export const POSTER_WAIT_MS = 1500;

/**
 * Makes a JPEG of at most `width` pixels wide from an image file, or `null` when it cannot.
 * Injected so this module stays free of `electron` (main passes `nativeImage`).
 */
export type PosterMaker = (sourcePath: string, width: number) => Promise<Buffer | null>;

const waitAtMost = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Cached posters for one projects root. The cache key covers the source's path, size and
 * modification time, so a re-derived thumbnail gets a fresh poster and a stale one is
 * simply never asked for again.
 */
function createPosterCache(
  projectsRoot: string,
  makePoster: PosterMaker,
): (sourcePath: string) => Promise<string | null> {
  // One generation per poster even when two list requests ask at once.
  const inFlight = new Map<string, Promise<string | null>>();
  const generate = async (source: string, target: string): Promise<string | null> => {
    const jpeg = await makePoster(source, POSTER_WIDTH);
    if (jpeg === null || jpeg.length === 0) return null;
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, jpeg);
    log.debug('home poster made', { source, bytes: jpeg.length });
    return target;
  };
  return async (sourcePath: string): Promise<string | null> => {
    const source = sandboxed(projectsRoot, sourcePath);
    if (source === null) return null;
    const info = await stat(source);
    if (!info.isFile()) return null;
    const key = createHash('sha1')
      .update(`${source}\0${info.size}\0${info.mtimeMs}`)
      .digest('hex')
      .slice(0, 20);
    const target = path.join(projectsRoot, POSTER_CACHE_DIR, `${key}.jpg`);
    if (await exists(target)) return target;
    let pending = inFlight.get(target);
    if (pending === undefined) {
      pending = generate(source, target).catch((error: unknown) => {
        log.debug('home poster failed', { source, error: String(error) });
        return null;
      });
      inFlight.set(target, pending);
      void pending.finally(() => inFlight.delete(target));
    }
    return waitAtMost(pending, POSTER_WAIT_MS, null);
  };
}

/**
 * File access for one projects root. Nothing creates the root: a missing folder simply
 * lists no projects.
 *
 * @param projectsRoot - The absolute projects folder (`resolveProjectsDir`).
 * @param makePoster - Makes a poster JPEG; without it the list carries no posters.
 */
export function createProjectListIO(projectsRoot: string, makePoster?: PosterMaker): ProjectListIO {
  const posterFor = makePoster ? createPosterCache(projectsRoot, makePoster) : undefined;
  return {
    ...(posterFor ? { posterFor } : {}),
    readRootNames: () => readdir(projectsRoot),

    statProjectFile: async (candidate: string): Promise<ProjectFileInfo | null> => {
      const resolved = sandboxed(projectsRoot, candidate);
      if (resolved === null) return null;
      try {
        const info = await stat(resolved);
        if (!info.isFile()) return null;
        return { path: resolved, fileKey: `${info.dev}:${info.ino}`, modifiedAt: info.mtimeMs };
      } catch (error) {
        const code = errorCode(error);
        if (code === undefined || !ABSENT_FILE_CODES.has(code)) {
          log.debug('project file skipped: stat failed', { path: resolved, code });
        }
        return null;
      }
    },

    readHead: async (filePath: string, maxBytes: number): Promise<string> => {
      const resolved = sandboxed(projectsRoot, filePath);
      if (resolved === null) {
        throw new Error(`Refusing to read outside the projects folder: ${filePath}`);
      }
      const handle = await open(resolved, 'r');
      try {
        const buffer = Buffer.alloc(maxBytes);
        const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
        return buffer.toString('utf8', 0, bytesRead);
      } finally {
        await handle.close();
      }
    },
  };
}
