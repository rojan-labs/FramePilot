/**
 * The hidden folder beside the installed macOS app that holds a download until it is installed.
 *
 * The app may be kept in a folder other users can write, so anything found at this path is
 * suspect: it is used only when it is a real directory that is ours and closed to others.
 */
import { lstatSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { NotReplaceableError } from './update-error.js';

const PRIVATE_DIRECTORY_MODE = 0o700;
const GROUP_OR_WORLD_WRITABLE = 0o022;

/** The staging folder and its `unpacked` child. */
export class StagingFolder {
  readonly unpacked: string;

  /** @param uid - The user this app runs as. */
  constructor(
    readonly root: string,
    private readonly uid: number,
  ) {
    this.unpacked = path.join(root, 'unpacked');
  }

  /** Whether anything at all is at the path, a dangling link included. */
  exists(): boolean {
    return lstatSync(this.root, { throwIfNoEntry: false }) !== undefined;
  }

  /** Whether both directories are real, ours, and writable by nobody else. */
  isPrivate(): boolean {
    return [this.root, this.unpacked].every((target) => {
      const entry = lstatSync(target, { throwIfNoEntry: false });
      return (
        entry !== undefined &&
        entry.isDirectory() &&
        entry.uid === this.uid &&
        (entry.mode & GROUP_OR_WORLD_WRITABLE) === 0
      );
    });
  }

  /**
   * Delete whatever is at the path; a link is removed, never followed.
   *
   * @throws {NotReplaceableError} When it belongs to another user or cannot be deleted.
   */
  async remove(): Promise<void> {
    const entry = lstatSync(this.root, { throwIfNoEntry: false });
    if (entry === undefined) return;
    if (entry.uid !== this.uid) {
      throw new NotReplaceableError('folder-not-writable', 'Another user owns the staging folder');
    }
    try {
      await rm(this.root, { recursive: true, force: true });
    } catch (error) {
      throw new NotReplaceableError(
        'folder-not-writable',
        `The staging folder cannot be deleted: ${String(error)}`,
      );
    }
  }

  /** Create both directories anew. Fails when something is already there. */
  create(): void {
    mkdirSync(this.root, { mode: PRIVATE_DIRECTORY_MODE });
    mkdirSync(this.unpacked, { mode: PRIVATE_DIRECTORY_MODE });
    if (!this.isPrivate()) {
      throw new NotReplaceableError('folder-not-writable', 'The staging folder is not private');
    }
  }
}
