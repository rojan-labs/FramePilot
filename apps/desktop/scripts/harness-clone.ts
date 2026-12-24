/**
 * Copy-on-write cloning for the headless scripts (`agent-run.ts`): the scratch projects root
 * and, with `--packs-from`, a private copy of the installed Capability Pack store.
 *
 * Clones (APFS `clonefile`) share blocks with their source until either side writes, so even
 * the 6 GB pack store costs almost nothing on disk and is fully independent: the harness may
 * write `lastUsedAt`/leases into its copy's `index.json` while the running desktop app owns
 * the original.
 */
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import path from 'node:path';
import { isLinkableMediaPath } from '@framepilot/shared-types/safety';

/** Copy-on-write clone (APFS `clonefile`), falling back to a byte copy on another volume. */
export function cloneFile(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  if (existsSync(to)) return;
  copyFileSync(from, to, fsConstants.COPYFILE_FICLONE);
}

export interface CloneTreeOptions {
  /**
   * `skip` (default): symlinks are left out. The engine-written trees (brain, proxies, mattes)
   * hold none of their own, and one planted there would point out of the engine sandbox, which
   * `resolve_within` refuses. `preserve`: each link is recreated with its exact target, so the
   * copy resolves to the same place the original does. `media`: only links the app reads as
   * linked media are recreated ({@link cloneMediaLink}).
   */
  readonly symlinks?: 'skip' | 'preserve' | 'media';
  /** Entry names left out at every level. */
  readonly skipNames?: ReadonlySet<string>;
}

/**
 * Clone a directory tree file by file.
 *
 * @returns How many regular files (and preserved links) were cloned.
 */
export function cloneTree(from: string, to: string, options: CloneTreeOptions = {}): number {
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  let files = 0;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (options.skipNames?.has(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) files += cloneTree(source, target, options);
    else if (entry.isFile()) {
      cloneFile(source, target);
      files += 1;
    } else if (entry.isSymbolicLink() && options.symlinks === 'preserve') {
      if (!lstatExists(target)) symlinkSync(readlinkSync(source), target);
      files += 1;
    } else if (entry.isSymbolicLink() && options.symlinks === 'media') {
      if (cloneMediaLink(source, target)) files += 1;
    }
  }
  return files;
}

/**
 * Recreate one link to media imported in place (ADR 0201), pointing at the same original.
 *
 * The rule is the app's own (`resolveMediaWithin`): the target must carry a media extension and,
 * when it exists, be a regular file. A link to a folder is left out because a path BELOW it could
 * be written through to the original tree; a link to any other file is left out because the app
 * would refuse to read it. A dangling link is recreated as it is: that is an offline clip. An
 * admitted link cannot be written through, since every write path keeps the strict `resolveWithin`.
 *
 * WHY the target is made absolute: a relative one would resolve from the clone's folder and name
 * a different file.
 *
 * @returns Whether the link was admitted.
 */
function cloneMediaLink(source: string, target: string): boolean {
  const original = path.resolve(realpathSync(path.dirname(source)), readlinkSync(source));
  const online = existsSync(original);
  if (!isLinkableMediaPath(online ? realpathSync(original) : original)) return false;
  if (online && !statSync(original).isFile()) return false;
  mkdirSync(path.dirname(target), { recursive: true });
  if (!lstatExists(target)) symlinkSync(original, target);
  return true;
}

function lstatExists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Clone a project's media into the run's projects root: its media folder, then any asset stored
 * outside that folder. Copied files are cloned; media linked in place stays linked.
 *
 * @param assetPaths - Every asset's `path`, as the project file holds it.
 * @returns How many entries came from the media folder, and how many on their own.
 */
export function cloneProjectMedia(
  sourceRoot: string,
  targetRoot: string,
  projectId: string,
  assetPaths: readonly (string | undefined)[],
): { readonly media: number; readonly assetFiles: number } {
  const mediaDir = path.join('media', projectId);
  const media = cloneTree(path.join(sourceRoot, mediaDir), path.join(targetRoot, mediaDir), {
    symlinks: 'media',
  });
  let assetFiles = 0;
  for (const assetPath of assetPaths) {
    if (!assetPath || path.isAbsolute(assetPath)) continue;
    const source = path.join(sourceRoot, assetPath);
    const target = path.join(targetRoot, assetPath);
    if (!lstatExists(source) || lstatExists(target)) continue;
    // Never a plain copy of a link: that would follow it, past the rule above.
    if (lstatSync(source).isSymbolicLink()) {
      if (cloneMediaLink(source, target)) assetFiles += 1;
    } else {
      cloneFile(source, target);
      assetFiles += 1;
    }
  }
  return { media, assetFiles };
}

/** The pack store's index file (`FileCapabilityPackStore`, packages/capability-packs). */
export const PACK_STORE_INDEX = 'index.json';
/**
 * Never cloned: the store's mutation lock directory and its atomic-write temp file. A copy
 * taken while the app holds the lock would otherwise start with a lock it must wait 30 s to
 * break, or a half-written index beside the real one.
 */
const PACK_STORE_TRANSIENT = new Set(['.index.lock', `${PACK_STORE_INDEX}.tmp`]);

/**
 * Check a `--packs-from` directory before anything is cloned.
 *
 * @param source - The installed store root (the app's `<userData>/capability-packs`, or the
 *   relocated root named in `capability-pack-location.json`).
 * @param out - The run's output directory; the store must not overlap it.
 * @returns The resolved store root.
 * @throws When the directory is missing, holds no `index.json`, or overlaps `--out`.
 */
export function resolvePackStoreSource(source: string, out: string): string {
  const root = path.resolve(source);
  const outRoot = path.resolve(out);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`--packs-from ${root} is not a directory.`);
  }
  if (!existsSync(path.join(root, PACK_STORE_INDEX))) {
    throw new Error(
      `--packs-from ${root} has no ${PACK_STORE_INDEX}; pass the Capability Pack store root ` +
        '(…/@framepilot/desktop/capability-packs), not a folder inside it.',
    );
  }
  const inside = (child: string, parent: string): boolean =>
    child === parent || child.startsWith(`${parent}${path.sep}`);
  if (inside(outRoot, root) || inside(root, outRoot)) {
    throw new Error(`--packs-from ${root} and --out ${outRoot} must not contain each other.`);
  }
  return root;
}

/**
 * Clone an installed pack store into the run's own state dir.
 *
 * Every record's `installRelativePath` is relative to the store root, so the copy is
 * self-contained. Symlinks are kept verbatim: a dev-registered pack's `bin/python` links to an
 * interpreter outside the store, and the copy must launch exactly what the app launches.
 *
 * @returns How many files and links were cloned.
 */
export function clonePackStore(source: string, target: string): number {
  return cloneTree(source, target, { symlinks: 'preserve', skipNames: PACK_STORE_TRANSIENT });
}

// ---------------------------------------------------------------------------------------------
// Matte artifacts: project-owned files that live outside the project's brain dir.
// ---------------------------------------------------------------------------------------------

/** What a project's matte masks point at on disk. */
export interface MatteReferences {
  /** `artifact.key` of every `kind: 'matte'` mask (`.framepilot-derived/mattes/<key>/`). */
  readonly artifactKeys: readonly string[];
  /** sha256 of every brush/lock prompt input (`.framepilot-derived/mattes/.inputs/<sha>.png`). */
  readonly inputDigests: readonly string[];
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const MATTE_INPUT_PROMPT_KINDS = new Set(['brush', 'lock']);

/**
 * Every matte artifact and prompt input a project references, wherever the mask sits.
 *
 * WHY a deep walk rather than tracks → clips → masks: masks also live on effect layers, in
 * saved mask presets and in history patches (undo can bring a removed matte back), and a key
 * the walk misses is a `matte_missing` refusal in the run. Keys that are not 64-hex are
 * skipped, as the engine's `artifact_directory` refuses them anyway.
 *
 * @param project - A parsed `project.fp.json` (untrusted shape).
 * @returns Sorted, de-duplicated keys and input digests.
 */
export function matteReferences(project: unknown): MatteReferences {
  const keys = new Set<string>();
  const inputs = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (record.kind === 'matte') {
      const key = (record.artifact as { key?: unknown } | undefined)?.key;
      if (typeof key === 'string' && SHA256_HEX.test(key)) keys.add(key);
    }
    if (typeof record.kind === 'string' && MATTE_INPUT_PROMPT_KINDS.has(record.kind)) {
      const digest = record.sha256;
      if (typeof digest === 'string' && SHA256_HEX.test(digest)) inputs.add(digest);
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(project);
  return { artifactKeys: [...keys].sort(), inputDigests: [...inputs].sort() };
}

const MATTES_DIR = ['.framepilot-derived', 'mattes'] as const;
const MATTE_TIERS_DIR = ['.framepilot-derived', 'matte-tiers'] as const;
/** The desktop host's per-artifact record (`matte-store.ts` `MATTE_RESULTS_DIR`). */
const MATTE_RESULTS_DIR = '.results';
/** Brush/lock inputs (`matte-staging.ts` `MATTE_INPUTS_STORE_DIR`). */
const MATTE_INPUTS_DIR = '.inputs';

/**
 * Clone what each referenced matte needs from one projects root into another: the artifact
 * folder (`mattes/<key>/`), its monitor tier (`matte-tiers/<key>/`), the host's record
 * (`mattes/.results/<key>.json`) and the brush/lock inputs (`mattes/.inputs/<sha>.png`).
 *
 * The record is cloned whenever the source has it: the engine refuses a matte with no record
 * in a store that has a `.results` folder (`matte_media.assert_media_unchanged`), so a clone
 * must carry the record of every matte it carries. In-flight `.staging` folders are never
 * cloned. Symlinks are skipped, as for every project tree (the engine reads only regular files).
 *
 * @returns How many artifact folders were found in the source (each counted once).
 */
export function cloneMatteArtifacts(
  sourceRoot: string,
  targetRoot: string,
  references: MatteReferences,
): number {
  let artifacts = 0;
  const cloneRegularFile = (from: string, to: string): void => {
    if (existsSync(from) && lstatSync(from).isFile()) cloneFile(from, to);
  };
  for (const key of references.artifactKeys) {
    const artifact = path.join(sourceRoot, ...MATTES_DIR, key);
    if (existsSync(artifact)) {
      cloneTree(artifact, path.join(targetRoot, ...MATTES_DIR, key));
      artifacts += 1;
    }
    cloneTree(
      path.join(sourceRoot, ...MATTE_TIERS_DIR, key),
      path.join(targetRoot, ...MATTE_TIERS_DIR, key),
    );
    cloneRegularFile(
      path.join(sourceRoot, ...MATTES_DIR, MATTE_RESULTS_DIR, `${key}.json`),
      path.join(targetRoot, ...MATTES_DIR, MATTE_RESULTS_DIR, `${key}.json`),
    );
  }
  for (const digest of references.inputDigests) {
    cloneRegularFile(
      path.join(sourceRoot, ...MATTES_DIR, MATTE_INPUTS_DIR, `${digest}.png`),
      path.join(targetRoot, ...MATTES_DIR, MATTE_INPUTS_DIR, `${digest}.png`),
    );
  }
  return artifacts;
}
