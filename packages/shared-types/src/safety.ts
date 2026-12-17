/**
 * @framepilot/shared-types/safety — the canonical TS path sandbox.
 *
 * WHY this is shared (node-only) and not per-package: every TS surface that turns
 * a user/agent-supplied path into filesystem IO MUST confine it to a sandbox root
 * and reject traversal (`..`, absolute escapes, and symlinks whose target leaves
 * the sandbox) — PRD §18.1, AGENTS.md §6. This used to live only in the MCP server
 * while the Electron IPC handlers had NO check (Phase 8 security audit finding 1.1).
 * Hoisting it here gives the MCP host and the desktop main process one
 * implementation, and it is a faithful mirror of the engine's
 * `framepilot_engine.safety.resolve_within`, so all three runtimes enforce the same
 * containment rule. See ADR 0025.
 *
 * Imported via the `@framepilot/shared-types/safety` subpath so browser bundles
 * (the renderer) never pull in `node:fs`/`node:path`.
 */
import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';

/** Raised when a candidate path escapes its sandbox base directory. */
export class PathTraversalError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'PathTraversalError';
  }
}

/**
 * Realpath the longest existing ancestor of `target`. The candidate file itself
 * may not exist yet (e.g. a not-yet-saved project), but we still resolve symlinks
 * in its existing prefix — and in the final component when it exists — so a
 * symlinked directory OR a symlinked file cannot smuggle the path out of the
 * sandbox. The non-existing tail was already `..`-collapsed by `resolve()`.
 */
function realExistingPrefix(target: string): string {
  let current = target;
  for (;;) {
    try {
      return realpathSync(current);
    } catch {
      const parent = dirname(current);
      /* v8 ignore next -- base always exists, so we resolve before reaching root. */
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * Resolve `candidate` and guarantee it stays inside `base`.
 *
 * Because `realExistingPrefix` realpaths the deepest existing portion of the
 * resolved target (including the final component when it is an existing symlink),
 * a symlink whose target leaves `base` is rejected even when its parent directory
 * is inside the sandbox.
 *
 * @param base - The sandbox root (e.g. `FRAMEPILOT_PROJECTS_ROOT`). Must exist.
 * @param candidate - An untrusted relative or absolute path from the agent/user.
 * @returns The resolved absolute path (symlinks in its existing prefix collapsed).
 * @throws {PathTraversalError} If the resolved path escapes `base`.
 */
export function resolveWithin(base: string, candidate: string): string {
  const resolvedBase = realpathSync(base);
  // `candidate` may be absolute; resolve() honours that, which is exactly why we
  // must re-check containment after resolving (PRD §18.1).
  const resolved = resolve(resolvedBase, candidate);
  const realPrefix = realExistingPrefix(resolved);
  const contained = realPrefix === resolvedBase || realPrefix.startsWith(resolvedBase + sep);
  if (!contained) {
    throw new PathTraversalError(
      `Path escapes sandbox. base=${resolvedBase} candidate=${JSON.stringify(candidate)} resolved=${resolved}`,
    );
  }
  return resolved;
}

/**
 * Extensions a LINKED media file may carry (ADR 0201). Mirrors
 * `LINKABLE_MEDIA_EXTENSIONS` in `engine/python/framepilot_engine/safety.py`; a test
 * keeps the two equal. The bin links video, audio and image originals in place, so this
 * is also the set an import may link rather than copy.
 */
export const LINKABLE_MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  // video
  '.mp4', '.m4v', '.mov', '.qt', '.webm', '.mkv', '.avi', '.mxf', '.mts', '.m2ts',
  '.ts', '.3gp', '.mpg', '.mpeg', '.wmv', '.flv',
  // audio
  '.wav', '.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.aif', '.aiff',
  '.caf', '.wma',
  // image
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif', '.tif', '.tiff', '.bmp',
  '.avif',
]); // prettier-ignore

/** True when `filePath` ends in an extension a linked media file may carry. */
export function isLinkableMediaPath(filePath: string): boolean {
  return LINKABLE_MEDIA_EXTENSIONS.has(extname(filePath).toLowerCase());
}

/**
 * Resolve a media path for READING, admitting a linked original (ADR 0201).
 *
 * Identical to {@link resolveWithin} except for one shape: a symlink whose own directory
 * lies inside `base` and whose target is a media file ({@link LINKABLE_MEDIA_EXTENSIONS})
 * anywhere on disk. That is what an imported clip is when the bin links the user's footage
 * in place instead of copying it, so every path that only READS a clip goes through here.
 *
 * Writes keep {@link resolveWithin}, which still rejects the link, so nothing can be
 * written through it onto the user's original. The extension rule on the TARGET keeps a
 * link planted in a shared project folder (`clip.mp4 -> ~/.ssh/id_rsa`) from reaching
 * anything but media. A dangling link (the original moved) resolves too; callers then see
 * a path that does not exist — the offline state, not a sandbox escape.
 *
 * @param base - The sandbox root. Must exist.
 * @param candidate - An untrusted relative or absolute path.
 * @returns The path of the link itself (its parent resolved), or exactly what
 *   {@link resolveWithin} returns for anything that is not a link.
 * @throws {PathTraversalError} For every candidate {@link resolveWithin} rejects that is
 *   not such a link.
 */
export function resolveMediaWithin(base: string, candidate: string): string {
  try {
    return resolveWithin(base, candidate);
  } catch (error) {
    if (!(error instanceof PathTraversalError)) throw error;
    const linked = linkedMediaPath(base, candidate);
    if (linked === null) throw error;
    return linked;
  }
}

/** The in-sandbox link `candidate` names, when it is an admissible media link. */
function linkedMediaPath(base: string, candidate: string): string | null {
  if (candidate.includes('\0')) return null;
  const resolvedBase = realpathSync(base);
  const lexical = resolve(resolvedBase, candidate);
  let parent: string;
  try {
    parent = realpathSync(dirname(lexical));
  } catch {
    return null;
  }
  if (parent !== resolvedBase && !parent.startsWith(resolvedBase + sep)) return null;
  const link = join(parent, basename(lexical));
  let target: string;
  try {
    if (!lstatSync(link).isSymbolicLink()) return null;
    target = resolve(dirname(link), readlinkSync(link));
  } catch {
    return null;
  }
  // Follow a chain of links to its end when it exists; a dangling one keeps its last hop.
  try {
    target = realpathSync(target);
  } catch {
    /* dangling: judged by the name it points at */
  }
  if (!isLinkableMediaPath(target)) return null;
  try {
    if (!statSync(target).isFile()) return null;
  } catch {
    /* dangling: the offline state */
  }
  return link;
}
