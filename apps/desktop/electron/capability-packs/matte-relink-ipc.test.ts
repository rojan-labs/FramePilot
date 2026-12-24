import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { InstalledCapabilityPack } from '@framepilot/capability-packs';
import type { Project } from '@framepilot/timeline-schema';
import { IpcChannels } from '../ipc/contract.js';
import { constantRateTiming, fakeMatteInspector, fakeMatteWorker, syntheticFrameHash, type FakeSourceMedia } from './__fixtures__/fake-matte-worker.js';
import { CapabilityPackMatteService, SMART_MASK_PACK_ID } from './matte.js';
import type { MatteIpcEvent } from './matte-ipc.js';
import { registerRelinkIpc } from './matte-relink-ipc.js';

const TIMING = constantRateTiming(30);

async function setup(options: { chosen?: string | undefined; licensed?: boolean; linked?: boolean; originalName?: string } = {}) {
  const projectDir = await mkdtemp(path.join(tmpdir(), 'framepilot-relink-'));
  const projectPath = path.join(projectDir, 'edit.fp.json');
  const original = path.join(projectDir, 'take1.mov');
  const replacement = path.join(projectDir, 'take2.mov');
  if (options.linked === true) {
    // A clip the bin linked in place (ADR 0201): the asset's path is a symlink to footage
    // that lives outside the project.
    const card = await mkdtemp(path.join(tmpdir(), 'framepilot-relink-card-'));
    await writeFile(path.join(card, 'take1.mov'), 'take one');
    await symlink(path.join(card, 'take1.mov'), original);
  } else {
    await writeFile(original, 'take one');
  }
  await writeFile(replacement, 'take two, different pictures');
  const sources = new Map<string, FakeSourceMedia>([
    [original, { timing: TIMING }],
    [replacement, { timing: TIMING, frameHash: (pts) => syntheticFrameHash(pts, 'other take') }],
  ]);
  const inspector = fakeMatteInspector(sources);
  const record = {
    identity: { id: SMART_MASK_PACK_ID, version: '1.0.0', releaseDigest: 'a'.repeat(64), artifactDigest: 'b'.repeat(64), os: 'darwin', arch: 'arm64' },
    state: 'installed',
    installRelativePath: 'x',
    installedBytes: 1,
    installedAt: '2026-09-17T00:00:00.000Z',
    lastUsedAt: '2026-09-17T00:00:00.000Z',
    pinnedProjectIds: [],
    activeLeaseCount: 0,
    health: { checkedAt: '2026-09-17T00:00:00.000Z', workerProtocolVersion: 1, status: 'healthy' },
    acquisition: { catalogDigest: 'c'.repeat(64), approvedAt: '2026-09-17T00:00:00.000Z', licenseSpdx: ['MIT'], mediaEgressApproved: false },
  } as InstalledCapabilityPack;
  const matte = new CapabilityPackMatteService({
    storageRoot: '/packs',
    store: { list: async () => [record], acquireLease: async () => ({ release: async () => undefined }) as never },
    platform: { os: 'darwin', arch: 'arm64' },
    propose: async () => ({ ok: false, code: 'x', error: 'x' }),
    inspector,
    runWorker: fakeMatteWorker({ timing: TIMING }),
    isFile: async () => true,
    freeDiskBytes: async () => Number.MAX_SAFE_INTEGER,
  });
  const asset = {
    id: 'asset-1',
    path: original,
    kind: 'video',
    media: { width: 64, height: 36 },
    ...(options.originalName === undefined ? {} : { originalName: options.originalName }),
  };
  const base = { assets: [asset], timeline: { tracks: [], revision: 0 } } as unknown as Project;
  const made = await matte.run(
    {
      requestId: 'job',
      assetId: 'asset-1',
      sourceStart: 0,
      sourceEnd: 0.5,
      prompts: [{ kind: 'box', sourceTime: 0, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } }],
      foreground: false,
      timelineRevision: 0,
    },
    { projectDir, project: base, projectRevision: 0, readCurrent: async () => ({ revision: 0, project: base }) },
  );
  if (made.status !== 'completed') throw new Error('expected a matte');
  let saved = {
    ...base,
    timeline: { tracks: [{ clips: [{ id: 'clip-1', masks: [{ id: 'm1', kind: 'matte', artifact: made.artifact }] }] }] },
  } as unknown as Project;
  const handlers = new Map<string, (event: MatteIpcEvent, ...args: unknown[]) => unknown>();
  const chooseFile = vi.fn(async () => ('chosen' in options ? options.chosen : replacement));
  registerRelinkIpc({
    ipcMain: { handle: (channel, listener) => void handlers.set(channel, listener), on: () => undefined },
    requireLicense: () => {
      if (options.licensed === false) throw new Error('A valid FramePilot license is required.');
    },
    activeProjectPath: async () => projectPath,
    readProject: async () => saved,
    chooseFile,
    inspector: async () => inspector,
  });
  const event = { sender: { isDestroyed: () => false, send: () => undefined } };
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  return {
    projectDir,
    artifact: made.artifact,
    // The mask as the editor stores it: on a clip of the asset (the artifact has no foreground).
    placeOnAsset: () => {
      saved = {
        ...saved,
        timeline: { tracks: [{ clips: [{ id: 'clip-1', assetId: 'asset-1', masks: [{ id: 'm1', kind: 'matte', decontaminate: false, artifact: made.artifact }] }] }] },
      } as unknown as Project;
    },
    original,
    replacement,
    call,
    chooseFile,
    commit: (path: string) => {
      saved = { ...saved, assets: [{ ...asset, path }] } as unknown as Project;
    },
  };
}

describe('relink and matte re-check IPC', () => {
  it('runs background removal on a clip linked in place and re-checks it clean (ADR 0201)', async () => {
    // `setup` throws unless the matte job completed on the linked clip.
    const h = await setup({ linked: true });
    h.placeOnAsset();
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })).toEqual({ ok: true, issues: [] });
  });

  it('asks for the file by the name the editor imported it under (#171)', async () => {
    const h = await setup({ originalName: 'Take 1 (final).mov' });
    await h.call(IpcChannels.projectChooseRelinkFile, 'asset-1');
    expect(h.chooseFile).toHaveBeenCalledWith('Take 1 (final).mov');
  });

  it('chooses a file in main and reports mattes on different footage as STALE', async () => {
    const h = await setup();
    expect(await h.call(IpcChannels.projectChooseRelinkFile, 'asset-1')).toEqual({ ok: true, assetId: 'asset-1', path: h.replacement });
    expect(h.chooseFile).toHaveBeenCalledWith('take1.mov');
    // The renderer's relink_asset commit has not reached disk yet: main uses the file it chose.
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })).toEqual({
      ok: true,
      issues: [
        {
          clipId: 'clip-1',
          maskId: 'm1',
          artifactKey: expect.any(String),
          code: 'matte_media_changed',
          status: 'stale',
          remedy: 'Media changed since background removal ran. Run Remove background again.',
        },
      ],
    });
    // The choice covered that one re-check; an undo back to the original file is clean again.
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })).toEqual({ ok: true, issues: [] });
  });

  it('treats an unreadable relink target as STALE and relinking back as clean', async () => {
    const h = await setup();
    const copy = path.join(h.projectDir, 'copy.mov');
    await writeFile(copy, 'same pictures, other container');
    h.commit(copy);
    // The fake inspector knows no timing for `copy`: an unreadable relink target cannot vouch.
    expect(((await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })) as { issues: unknown[] }).issues).toHaveLength(1);
    h.commit(h.original);
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })).toEqual({ ok: true, issues: [] });
  });

  it('reports a deleted artifact as BROKEN with the missing remedy, not as changed media', async () => {
    const h = await setup();
    h.placeOnAsset();
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })).toEqual({ ok: true, issues: [] });
    await rm(path.join(h.projectDir, '.framepilot-derived', 'mattes', h.artifact.key, h.artifact.files[0]!.name));
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['asset-1'] })).toEqual({
      ok: true,
      issues: [
        {
          clipId: 'clip-1',
          maskId: 'm1',
          artifactKey: h.artifact.key,
          code: 'matte_missing',
          status: 'broken',
          remedy: 'Background removal data is missing. Run Remove background again.',
        },
      ],
    });
    // Scoped to the assets asked about.
    expect(await h.call(IpcChannels.matteRecheckMedia, { assetIds: ['other'] })).toEqual({ ok: true, issues: [] });
  });

  it('refuses unknown assets, cancelled dialogs, folders and links, bad requests and unlicensed callers', async () => {
    const h = await setup();
    expect(await h.call(IpcChannels.projectChooseRelinkFile, 'nope')).toMatchObject({ ok: false, code: 'missing_asset' });
    expect(await h.call(IpcChannels.projectChooseRelinkFile, { id: 'asset-1' })).toMatchObject({ ok: false, code: 'missing_asset' });
    expect(await (await setup({ chosen: undefined })).call(IpcChannels.projectChooseRelinkFile, 'asset-1')).toMatchObject({ code: 'cancelled' });
    const folder = path.join(h.projectDir, 'folder');
    await mkdir(folder);
    expect(await (await setup({ chosen: folder })).call(IpcChannels.projectChooseRelinkFile, 'asset-1')).toMatchObject({ code: 'not_a_file' });
    const link = path.join(h.projectDir, 'link.mov');
    await symlink(h.replacement, link);
    expect(await (await setup({ chosen: link })).call(IpcChannels.projectChooseRelinkFile, 'asset-1')).toMatchObject({ code: 'not_a_file' });
    for (const bad of [{}, { assetIds: [] }, { assetIds: ['a'], path: '/etc/passwd' }, 'asset-1']) {
      expect(await h.call(IpcChannels.matteRecheckMedia, bad)).toMatchObject({ ok: false, code: 'invalid_request' });
    }
    await expect((await setup({ licensed: false })).call(IpcChannels.projectChooseRelinkFile, 'asset-1')).rejects.toThrow(/license/);
  });
});

describe('projectChooseRelinkFile placement (ADR 0201)', () => {
  async function choose(placeChosenFile: (projectId: string, file: string) => Promise<string>) {
    const dir = await mkdtemp(path.join(tmpdir(), 'framepilot-relink-place-'));
    const chosen = path.join(dir, 'take2.mov');
    await writeFile(chosen, 'take two');
    const project = { id: 'p1', assets: [{ id: 'asset-1', path: 'media/p1/take1.mov', kind: 'video' }] } as unknown as Project;
    const handlers = new Map<string, (event: MatteIpcEvent, ...args: unknown[]) => unknown>();
    registerRelinkIpc({
      ipcMain: { handle: (channel, listener) => void handlers.set(channel, listener), on: () => undefined },
      requireLicense: () => undefined,
      activeProjectPath: async () => path.join(dir, 'edit.fp.json'),
      readProject: async () => project,
      chooseFile: async () => chosen,
      placeChosenFile,
      inspector: async () => fakeMatteInspector(new Map()),
    });
    const event = { sender: { isDestroyed: () => false, send: () => undefined } } as unknown as MatteIpcEvent;
    return { chosen, result: await handlers.get(IpcChannels.projectChooseRelinkFile)!(event, 'asset-1') };
  }

  it('points the asset at the file as placed in the media folder, not at the original', async () => {
    const place = vi.fn(async () => '/projects/media/p1/take2.mov');

    const { chosen, result } = await choose(place);

    expect(place).toHaveBeenCalledWith('p1', chosen);
    expect(result).toEqual({ ok: true, assetId: 'asset-1', path: '/projects/media/p1/take2.mov' });
  });

  it('reports a file that cannot be placed', async () => {
    const { result } = await choose(async () => {
      throw new Error('"take2.mov" is not a video, audio or image file FramePilot can link.');
    });

    expect(result).toEqual({
      ok: false,
      code: 'not_a_file',
      error: '"take2.mov" is not a video, audio or image file FramePilot can link.',
    });
  });
});
