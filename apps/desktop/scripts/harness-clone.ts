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
  statSync,
  symlinkSync,
} from 'node:fs';
import path from 'node:path';

/** Copy-on-write clone (APFS `clonefile`), falling back to a byte copy on another volume. */
export function cloneFile(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  if (existsSync(to)) return;
  copyFileSync(from, to, fsConstants.COPYFILE_FICLONE);
}

export interface CloneTreeOptions {
  /**
   * `skip` (default): symlinks are left out — a project tree's links would point out of the
   * engine sandbox, which `resolve_within` refuses. `preserve`: each link is recreated with its
   * exact target, so the copy resolves to the same place the original does.
   */
  readonly symlinks?: 'skip' | 'preserve';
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
    }
  }
  return files;
}

function lstatExists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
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
