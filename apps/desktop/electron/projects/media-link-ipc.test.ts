import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IpcChannels } from '../ipc/contract.js';
import { nodeMediaLinkIO } from './media-link.js';
import { registerMediaLinkIpc } from './media-link-ipc.js';

function harness() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'fp-media-link-ipc-')));
  const root = path.join(dir, 'projects');
  mkdirSync(root);
  const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
  registerMediaLinkIpc({
    ipcMain: { handle: (channel, listener) => void handlers.set(channel, listener) },
    io: nodeMediaLinkIO(async () => false),
    projectsRoot: async () => root,
    activeProjectPath: async () => path.join(root, 'edit.fp.json'),
    chooseFile: async () => undefined,
    probeDuration: async () => null,
  });
  const invoke = (channel: string, request: unknown) => handlers.get(channel)!(undefined, request);
  return { dir, root, invoke };
}

describe('media link IPC', () => {
  it('links a dropped file and reports it online, then offline once it moves', async () => {
    const { dir, invoke } = harness();
    const original = path.join(dir, 'A001.mov');
    writeFileSync(original, 'clip');

    const linked = await invoke(IpcChannels.mediaLink, { projectId: 'p1', sourcePath: original });
    const online = await invoke(IpcChannels.mediaStatus, { assetPaths: ['media/p1/A001.mov'] });
    // Moving the original away (the editor reorganised their drive).
    mkdirSync(path.join(dir, 'moved'));
    renameSync(original, path.join(dir, 'moved', 'A001.mov'));
    const offline = await invoke(IpcChannels.mediaStatus, { assetPaths: ['media/p1/A001.mov'] });

    expect(linked).toEqual({ ok: true, path: 'media/p1/A001.mov', placement: 'linked' });
    expect(online).toEqual({
      ok: true,
      entries: [{ path: 'media/p1/A001.mov', online: true, linkedTo: original }],
    });
    expect(offline).toEqual({
      ok: true,
      entries: [{ path: 'media/p1/A001.mov', online: false, linkedTo: original }],
    });
  });

  it('answers malformed requests with a sentence, never a throw', async () => {
    const { invoke } = harness();

    expect(await invoke(IpcChannels.mediaLink, { sourcePath: '/x.mov' })).toEqual({
      ok: false,
      error: 'No project is open.',
    });
    expect(await invoke(IpcChannels.mediaLink, { projectId: 'p1', sourcePath: 42 })).toEqual({
      ok: false,
      error: 'FramePilot could not tell where that file is on disk.',
    });
    expect(await invoke(IpcChannels.mediaStatus, { assetPaths: 'media/p1/A001.mov' })).toEqual({
      ok: false,
      error: 'Invalid media status request.',
    });
    expect(
      await invoke(IpcChannels.mediaRelink, { target: { path: 'x.mov', kind: 'film' } }),
    ).toEqual({
      ok: false,
      error: 'Choose an offline clip to relink.',
    });
  });
});
