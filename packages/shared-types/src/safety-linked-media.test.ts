/** The read-only media resolver that admits a linked original (ADR 0201). */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LINKABLE_MEDIA_EXTENSIONS,
  PathTraversalError,
  isLinkableMediaPath,
  resolveMediaWithin,
  resolveWithin,
} from './safety.js';

function layout(): { root: string; footage: string; media: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fp-link-')));
  const root = join(dir, 'projects');
  const media = join(root, 'media', 'p1');
  mkdirSync(media, { recursive: true });
  const footage = join(dir, 'footage');
  mkdirSync(footage);
  return { root, footage, media };
}

describe('resolveMediaWithin', () => {
  it('admits a link to media outside the root and returns the link path', () => {
    const { root, footage, media } = layout();
    writeFileSync(join(footage, 'A001.mov'), 'clip');
    symlinkSync(join(footage, 'A001.mov'), join(media, 'A001.mov'));

    const resolved = resolveMediaWithin(root, 'media/p1/A001.mov');

    expect(resolved).toBe(join(media, 'A001.mov'));
    expect(readFileSync(resolved, 'utf8')).toBe('clip');
  });

  it('leaves the strict resolver refusing the same link (writes stay sandboxed)', () => {
    const { root, footage, media } = layout();
    writeFileSync(join(footage, 'A001.mov'), 'clip');
    symlinkSync(join(footage, 'A001.mov'), join(media, 'A001.mov'));

    expect(() => resolveWithin(root, 'media/p1/A001.mov')).toThrow(PathTraversalError);
  });

  it('resolves a dangling link (the offline state)', () => {
    const { root, footage, media } = layout();
    symlinkSync(join(footage, 'moved.mov'), join(media, 'A001.mov'));

    expect(resolveMediaWithin(root, 'media/p1/A001.mov')).toBe(join(media, 'A001.mov'));
  });

  it('refuses a link to a non-media file', () => {
    const { root, footage, media } = layout();
    writeFileSync(join(footage, 'id_rsa'), 'key');
    symlinkSync(join(footage, 'id_rsa'), join(media, 'clip.mp4'));

    expect(() => resolveMediaWithin(root, 'media/p1/clip.mp4')).toThrow(PathTraversalError);
  });

  it('refuses a link to a directory', () => {
    const { root, footage, media } = layout();
    mkdirSync(join(footage, 'card.mp4'));
    symlinkSync(join(footage, 'card.mp4'), join(media, 'clip.mp4'));

    expect(() => resolveMediaWithin(root, 'media/p1/clip.mp4')).toThrow(PathTraversalError);
  });

  it('refuses a linked directory on the way to the file', () => {
    const { root, footage, media } = layout();
    writeFileSync(join(footage, 'clip.mp4'), 'clip');
    symlinkSync(footage, join(media, 'card'));

    expect(() => resolveMediaWithin(root, 'media/p1/card/clip.mp4')).toThrow(PathTraversalError);
  });

  it('still refuses traversal and absolute escapes', () => {
    const { root, footage } = layout();
    writeFileSync(join(footage, 'clip.mp4'), 'clip');

    expect(() => resolveMediaWithin(root, '../footage/clip.mp4')).toThrow(PathTraversalError);
    expect(() => resolveMediaWithin(root, join(footage, 'clip.mp4'))).toThrow(PathTraversalError);
  });

  it('resolves a plain file exactly as the strict resolver does', () => {
    const { root, media } = layout();
    writeFileSync(join(media, 'copy.mp4'), 'clip');

    expect(resolveMediaWithin(root, 'media/p1/copy.mp4')).toBe(
      resolveWithin(root, 'media/p1/copy.mp4'),
    );
  });
});

describe('LINKABLE_MEDIA_EXTENSIONS', () => {
  it('matches the engine list exactly', () => {
    const python = readFileSync(
      new URL('../../../engine/python/framepilot_engine/safety.py', import.meta.url),
      'utf8',
    );
    const block = /LINKABLE_MEDIA_EXTENSIONS = frozenset\(([\s\S]*?)\) {2}# fmt: skip/.exec(python);
    expect(block).not.toBeNull();
    const engine = new Set([...block![1]!.matchAll(/"(\.[a-z0-9]+)"/g)].map((m) => m[1]));
    expect(engine).toEqual(new Set(LINKABLE_MEDIA_EXTENSIONS));
  });

  it('judges a path by its extension, case-insensitively', () => {
    expect(isLinkableMediaPath('/Volumes/SSD/A001.MOV')).toBe(true);
    expect(isLinkableMediaPath('/Users/me/notes.txt')).toBe(false);
  });
});
