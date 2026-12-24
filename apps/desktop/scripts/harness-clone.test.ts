import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeMediaLinkIO, offlineAssetIds } from '../electron/projects/media-link.js';
import {
  cloneMatteArtifacts,
  cloneProjectMedia,
  cloneTree,
  clonePackStore,
  matteReferences,
  resolvePackStoreSource,
} from './harness-clone.js';

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'harness-clone-'));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A store shaped like the app's: index, one pack with an executable and an outward link. */
function makeStore(): { store: string; interpreter: string } {
  const store = path.join(scratch, 'capability-packs');
  const install = path.join(store, 'packs/framepilot.tracking-lite/1.0.0/r/darwin-arm64/a');
  mkdirSync(path.join(install, 'bin'), { recursive: true });
  writeFileSync(path.join(store, 'index.json'), '{"schemaVersion":1,"records":[]}\n');
  writeFileSync(path.join(install, 'bin/worker'), '#!/bin/sh\n', { mode: 0o755 });
  const interpreter = path.join(scratch, 'elsewhere/python3.13');
  mkdirSync(path.dirname(interpreter), { recursive: true });
  writeFileSync(interpreter, '');
  symlinkSync(interpreter, path.join(install, 'bin/python'));
  mkdirSync(path.join(store, '.index.lock'));
  writeFileSync(path.join(store, 'index.json.tmp'), 'half');
  return { store, interpreter };
}

describe('clonePackStore', () => {
  it('copies the index and packs, keeps links and modes, and leaves the lock and temp file out', () => {
    const { store, interpreter } = makeStore();
    const target = path.join(scratch, 'out/state/capability-packs');
    const cloned = clonePackStore(store, target);
    const install = path.join(target, 'packs/framepilot.tracking-lite/1.0.0/r/darwin-arm64/a');
    expect(cloned).toBe(3);
    expect(readFileSync(path.join(target, 'index.json'), 'utf8')).toContain('"records"');
    expect(statSync(path.join(install, 'bin/worker')).mode & 0o111).not.toBe(0);
    expect(lstatSync(path.join(install, 'bin/python')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(install, 'bin/python'))).toBe(interpreter);
    expect(() => lstatSync(path.join(target, '.index.lock'))).toThrow();
    expect(() => lstatSync(path.join(target, 'index.json.tmp'))).toThrow();
  });

  it('never writes through to the source: the copy is independent', () => {
    const { store } = makeStore();
    const target = path.join(scratch, 'copy');
    clonePackStore(store, target);
    writeFileSync(path.join(target, 'index.json'), '{"changed":true}');
    expect(readFileSync(path.join(store, 'index.json'), 'utf8')).not.toContain('changed');
  });
});

describe('cloneTree', () => {
  it('skips symlinks by default, as the engine-written trees need', () => {
    const { store } = makeStore();
    const target = path.join(scratch, 'plain');
    expect(cloneTree(store, target)).toBe(3);
    expect(() =>
      lstatSync(path.join(target, 'packs/framepilot.tracking-lite/1.0.0/r/darwin-arm64/a/bin/python')),
    ).toThrow();
  });
});

describe('cloneProjectMedia', () => {
  /** A desktop projects root with one copied clip, plus a folder of originals outside it. */
  function makeProject(): { source: string; target: string; media: string; originals: string } {
    const source = path.join(scratch, 'projects');
    const media = path.join(source, 'media/p1');
    const originals = path.join(scratch, 'camera');
    mkdirSync(media, { recursive: true });
    mkdirSync(originals, { recursive: true });
    writeFileSync(path.join(media, 'copied.mp4'), 'copied');
    return { source, target: path.join(scratch, 'out/projects'), media, originals };
  }

  function exists(file: string): boolean {
    try {
      lstatSync(file);
      return true;
    } catch {
      return false;
    }
  }

  it('links the clone to the same original, and still clones copied media', () => {
    const { source, target, media, originals } = makeProject();
    const original = path.join(originals, 'A001.mov');
    writeFileSync(original, 'footage');
    symlinkSync(original, path.join(media, 'A001.mov'));

    const cloned = cloneProjectMedia(source, target, 'p1', ['media/p1/A001.mov', 'media/p1/copied.mp4']);

    const link = path.join(target, 'media/p1/A001.mov');
    expect(cloned).toEqual({ media: 2, assetFiles: 0 });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(original);
    expect(readFileSync(link, 'utf8')).toBe('footage');
    expect(lstatSync(path.join(target, 'media/p1/copied.mp4')).isFile()).toBe(true);
  });

  it('points a relative link at the original it named, not at a path beside the clone', () => {
    const { source, target, media, originals } = makeProject();
    writeFileSync(path.join(originals, 'A002.mov'), 'relative');
    symlinkSync('../../../camera/A002.mov', path.join(media, 'A002.mov'));

    cloneProjectMedia(source, target, 'p1', ['media/p1/A002.mov']);

    expect(readFileSync(path.join(target, 'media/p1/A002.mov'), 'utf8')).toBe('relative');
  });

  it('keeps a dangling link dangling, so the run is told the clip is offline', async () => {
    const { source, target, media, originals } = makeProject();
    const moved = path.join(originals, 'gone.mov');
    symlinkSync(moved, path.join(media, 'gone.mov'));
    const live = path.join(originals, 'live.mov');
    writeFileSync(live, 'footage');
    symlinkSync(live, path.join(media, 'live.mov'));

    cloneProjectMedia(source, target, 'p1', ['media/p1/gone.mov', 'media/p1/live.mov']);

    expect(readlinkSync(path.join(target, 'media/p1/gone.mov'))).toBe(moved);
    // The app's own reader over the clone: what `offlineMediaFor` hands the run.
    const offline = await offlineAssetIds(
      target,
      target,
      [
        { id: 'a_gone', path: 'media/p1/gone.mov' },
        { id: 'a_live', path: 'media/p1/live.mov' },
        { id: 'a_copied', path: 'media/p1/copied.mp4' },
      ],
      nodeMediaLinkIO(async () => false),
    );
    expect(offline).toEqual(['a_gone']);
  });

  it('leaves out a link to a folder or to a file that is not media, even when an asset names it', () => {
    const { source, target, media, originals } = makeProject();
    writeFileSync(path.join(originals, 'id_rsa'), 'key');
    symlinkSync(path.join(originals, 'id_rsa'), path.join(media, 'planted.mp4'));
    symlinkSync(originals, path.join(media, 'folder.mp4'));
    mkdirSync(path.join(originals, 'folder.mov'));
    symlinkSync(path.join(originals, 'folder.mov'), path.join(media, 'named-like-media.mov'));

    const cloned = cloneProjectMedia(source, target, 'p1', [
      'media/p1/planted.mp4',
      'media/p1/folder.mp4',
      'media/p1/named-like-media.mov',
    ]);

    expect(cloned).toEqual({ media: 1, assetFiles: 0 });
    expect(exists(path.join(target, 'media/p1/planted.mp4'))).toBe(false);
    expect(exists(path.join(target, 'media/p1/folder.mp4'))).toBe(false);
    expect(exists(path.join(target, 'media/p1/named-like-media.mov'))).toBe(false);
  });

  it('brings an asset stored outside the project media folder under the same rule', () => {
    const { source, target, originals } = makeProject();
    const shared = path.join(source, 'media/shared');
    mkdirSync(shared, { recursive: true });
    writeFileSync(path.join(shared, 'bed.wav'), 'bed');
    const original = path.join(originals, 'voice.wav');
    writeFileSync(original, 'voice');
    symlinkSync(original, path.join(shared, 'voice.wav'));

    const cloned = cloneProjectMedia(source, target, 'p1', [
      'media/shared/bed.wav',
      'media/shared/voice.wav',
      'media/shared/missing.wav',
    ]);

    expect(cloned).toEqual({ media: 1, assetFiles: 2 });
    expect(readFileSync(path.join(target, 'media/shared/bed.wav'), 'utf8')).toBe('bed');
    expect(readlinkSync(path.join(target, 'media/shared/voice.wav'))).toBe(original);
  });
});

describe('resolvePackStoreSource', () => {
  it('accepts a store root', () => {
    const { store } = makeStore();
    expect(resolvePackStoreSource(store, path.join(scratch, 'run'))).toBe(store);
  });

  it('refuses a missing directory', () => {
    expect(() => resolvePackStoreSource(path.join(scratch, 'nope'), path.join(scratch, 'run'))).toThrow(
      /is not a directory/,
    );
  });

  it('refuses a folder without index.json, naming the store root to pass instead', () => {
    const { store } = makeStore();
    expect(() => resolvePackStoreSource(path.join(store, 'packs'), path.join(scratch, 'run'))).toThrow(
      /has no index\.json/,
    );
  });

  it('refuses an --out inside the store, or a store inside --out', () => {
    const { store } = makeStore();
    expect(() => resolvePackStoreSource(store, path.join(store, 'run'))).toThrow(/must not contain/);
    expect(() => resolvePackStoreSource(store, scratch)).toThrow(/must not contain/);
  });
});

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
const BRUSH = 'c'.repeat(64);

function matte(key: string, prompts: unknown[] = []): Record<string, unknown> {
  return { id: `m_${key.slice(0, 4)}`, kind: 'matte', artifact: { key, files: [] }, prompts };
}

describe('matteReferences', () => {
  it('finds matte keys on clips, effect layers, presets and history, and brush/lock inputs', () => {
    const project = {
      timeline: {
        tracks: [
          {
            clips: [
              { masks: [matte(KEY_A, [{ kind: 'brush', sha256: BRUSH }, { kind: 'points', points: [] }])] },
              { masks: [{ kind: 'rectangle' }] },
            ],
            effectLayers: [{ masks: [matte(KEY_A)] }],
          },
        ],
      },
      maskPresets: [{ masks: [matte(KEY_B)] }],
      history: [{ operations: [{ type: 'set_masks', masks: [matte(KEY_B)] }] }],
    };
    expect(matteReferences(project)).toEqual({ artifactKeys: [KEY_A, KEY_B], inputDigests: [BRUSH] });
  });

  it('ignores malformed and escaping keys', () => {
    const project = { masks: [matte('../../etc'), matte('A'.repeat(64)), { kind: 'matte' }, matte(KEY_A)] };
    expect(matteReferences(project).artifactKeys).toEqual([KEY_A]);
    expect(matteReferences(null)).toEqual({ artifactKeys: [], inputDigests: [] });
  });
});

describe('cloneMatteArtifacts', () => {
  it('clones the artifact, its tier, its record and its inputs, and nothing else', () => {
    const source = path.join(scratch, 'src');
    const target = path.join(scratch, 'dst');
    const mattes = path.join(source, '.framepilot-derived/mattes');
    mkdirSync(path.join(mattes, KEY_A), { recursive: true });
    for (const name of ['matte.mkv', 'frames.json', 'report.json', 'foreground.mkv']) {
      writeFileSync(path.join(mattes, KEY_A, name), name);
    }
    mkdirSync(path.join(mattes, '.results'), { recursive: true });
    writeFileSync(path.join(mattes, '.results', `${KEY_A}.json`), '{}');
    writeFileSync(path.join(mattes, '.results', `${KEY_B}.json`), '{}');
    mkdirSync(path.join(mattes, '.inputs'), { recursive: true });
    writeFileSync(path.join(mattes, '.inputs', `${BRUSH}.png`), 'png');
    mkdirSync(path.join(mattes, '.staging/job1'), { recursive: true });
    writeFileSync(path.join(mattes, '.staging/job1/matte.mkv'), 'partial');
    mkdirSync(path.join(mattes, KEY_B), { recursive: true });
    writeFileSync(path.join(mattes, KEY_B, 'matte.mkv'), 'unreferenced');
    const tiers = path.join(source, '.framepilot-derived/matte-tiers');
    mkdirSync(path.join(tiers, KEY_A), { recursive: true });
    writeFileSync(path.join(tiers, KEY_A, 'tier.json'), '{}');
    mkdirSync(path.join(tiers, '.staging/x'), { recursive: true });

    const count = cloneMatteArtifacts(source, target, { artifactKeys: [KEY_A], inputDigests: [BRUSH] });

    const out = path.join(target, '.framepilot-derived');
    expect(count).toBe(1);
    expect(readFileSync(path.join(out, 'mattes', KEY_A, 'matte.mkv'), 'utf8')).toBe('matte.mkv');
    expect(readFileSync(path.join(out, 'mattes', KEY_A, 'frames.json'), 'utf8')).toBe('frames.json');
    expect(readFileSync(path.join(out, 'matte-tiers', KEY_A, 'tier.json'), 'utf8')).toBe('{}');
    expect(readFileSync(path.join(out, 'mattes/.results', `${KEY_A}.json`), 'utf8')).toBe('{}');
    expect(readFileSync(path.join(out, 'mattes/.inputs', `${BRUSH}.png`), 'utf8')).toBe('png');
    expect(existsSync(path.join(out, 'mattes', KEY_B))).toBe(false);
    expect(existsSync(path.join(out, 'mattes/.results', `${KEY_B}.json`))).toBe(false);
    expect(existsSync(path.join(out, 'mattes/.staging'))).toBe(false);
    expect(existsSync(path.join(out, 'matte-tiers/.staging'))).toBe(false);
  });

  it('counts nothing and creates no record folder when the source has no matte files', () => {
    const target = path.join(scratch, 'dst');
    const count = cloneMatteArtifacts(path.join(scratch, 'src'), target, {
      artifactKeys: [KEY_A],
      inputDigests: [BRUSH],
    });
    expect(count).toBe(0);
    // A `.results` folder with no record would make the engine refuse every matte as changed.
    expect(existsSync(path.join(target, '.framepilot-derived/mattes/.results'))).toBe(false);
  });

  it('skips a symlinked record or artifact file (the engine reads regular files only)', () => {
    const source = path.join(scratch, 'src');
    const target = path.join(scratch, 'dst');
    const mattes = path.join(source, '.framepilot-derived/mattes');
    mkdirSync(path.join(mattes, KEY_A), { recursive: true });
    mkdirSync(path.join(mattes, '.results'), { recursive: true });
    const outside = path.join(scratch, 'outside.json');
    writeFileSync(outside, '{}');
    symlinkSync(outside, path.join(mattes, '.results', `${KEY_A}.json`));
    symlinkSync(outside, path.join(mattes, KEY_A, 'matte.mkv'));
    cloneMatteArtifacts(source, target, { artifactKeys: [KEY_A], inputDigests: [] });
    const out = path.join(target, '.framepilot-derived/mattes');
    expect(existsSync(path.join(out, '.results', `${KEY_A}.json`))).toBe(false);
    expect(existsSync(path.join(out, KEY_A, 'matte.mkv'))).toBe(false);
  });
});
