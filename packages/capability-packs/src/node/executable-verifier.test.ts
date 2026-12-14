import { createHash } from 'node:crypto';
import { mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CapabilityPackArtifact } from '../contracts.js';
import {
  CapabilityPackExecutableError,
  runBoundedCommand,
  verifyCapabilityPackExecutable,
  type BoundedCommandRunner,
} from './executable-verifier.js';

const macArtifact: CapabilityPackArtifact = {
  os: 'darwin',
  arch: 'arm64',
  url: 'https://packs.framepilot.ai/worker.zip',
  sha256: 'a'.repeat(64),
  sizeBytes: 100,
  unpackedSizeBytes: 200,
  format: 'zip',
  entrypoint: 'bin/worker',
  maxFileCount: 1,
  files: ['bin/worker'],
  executableTrust: { kind: 'macos_codesign', teamIdentifier: 'ABCDE12345' },
};

describe('verifyCapabilityPackExecutable', () => {
  it('requires codesign identity and Gatekeeper approval for macOS', async () => {
    const runner = vi
      .fn<BoundedCommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: '' })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: '',
        stderr: 'Identifier=ai.framepilot.worker\nTeamIdentifier=ABCDE12345\n',
      })
      .mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: 'accepted' });

    await verifyCapabilityPackExecutable('/packs/worker', macArtifact, runner);

    expect(runner).toHaveBeenCalledTimes(3);
    expect(runner.mock.calls[0]?.[0]).toMatchObject({
      executable: '/usr/bin/codesign',
      args: expect.arrayContaining(['--verify', '--strict', '/packs/worker']),
    });
    expect(runner.mock.calls[2]?.[0]).toMatchObject({ executable: '/usr/sbin/spctl' });
  });

  it('rejects a valid macOS signature from the wrong signed Team ID', async () => {
    const runner = vi
      .fn<BoundedCommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: '', stderr: '' })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: '',
        stderr: 'TeamIdentifier=WRONG12345\n',
      });

    await expect(
      verifyCapabilityPackExecutable('/packs/worker', macArtifact, runner),
    ).rejects.toMatchObject({ code: 'executable_untrusted' });
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it('requires a valid Windows signature with the exact SHA-256 certificate identity', async () => {
    const certificateSha256 = 'b'.repeat(64);
    const artifact: CapabilityPackArtifact = {
      ...macArtifact,
      os: 'win32',
      arch: 'x64',
      executableTrust: { kind: 'windows_authenticode', certificateSha256 },
    };
    const runner = vi.fn<BoundedCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: `${certificateSha256}\r\n`,
      stderr: '',
    });

    await verifyCapabilityPackExecutable('C:\\packs\\worker.exe', artifact, runner);

    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({
        executable: 'powershell.exe',
        env: { FRAMEPILOT_PACK_ENTRYPOINT: 'C:\\packs\\worker.exe' },
      }),
    );
  });

  it('fails closed when the platform verifier reports an error', async () => {
    const runner = vi.fn<BoundedCommandRunner>().mockResolvedValue({
      exitCode: 1,
      stdout: '',
      stderr: 'invalid signature',
    });
    await expect(
      verifyCapabilityPackExecutable('/packs/worker', macArtifact, runner),
    ).rejects.toBeInstanceOf(CapabilityPackExecutableError);
  });
});

describe('runBoundedCommand', () => {
  it('runs an exact executable without a shell and captures bounded output', async () => {
    const result = await runBoundedCommand({
      executable: process.execPath,
      args: ['-e', "process.stdout.write('ok')"],
    });
    expect(result).toEqual({ exitCode: 0, stdout: 'ok', stderr: '' });
  });

  it.skipIf(process.platform === 'win32')(
    'kills what the checked executable started when it exits (BR4.12)',
    async () => {
      const script = [
        "const { spawn } = require('node:child_process');",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        'child.unref();',
        'process.stdout.write(String(child.pid));',
      ].join('\n');
      const result = await runBoundedCommand({
        executable: process.execPath,
        args: ['-e', script],
      });
      const pid = Number(result.stdout);
      expect(pid).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(() => process.kill(pid, 0)).toThrow();
    },
  );

  it('rejects an already cancelled command before spawning', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runBoundedCommand({
        executable: process.execPath,
        args: ['--version'],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'download_cancelled' });
  });
});

describe('verifyCapabilityPackExecutable with a catalog-pinned digest (ADR 0206)', () => {
  async function entrypointWith(bytes: string): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'framepilot-digest-trust-'));
    const file = path.join(root, 'worker');
    await writeFile(file, bytes, { mode: 0o755 });
    return file;
  }
  const digestArtifact = (sha: string): CapabilityPackArtifact => ({
    ...macArtifact,
    executableTrust: { kind: 'catalog_digest', entrypointSha256: sha },
  });

  it('accepts an entrypoint whose bytes match the signed pin without running any OS tool', async () => {
    const file = await entrypointWith('worker bytes');
    const sha = createHash('sha256').update('worker bytes').digest('hex');
    const runner = vi.fn<BoundedCommandRunner>();

    await expect(
      verifyCapabilityPackExecutable(file, digestArtifact(sha), runner),
    ).resolves.toBeUndefined();
    expect(runner).not.toHaveBeenCalled();
  });

  it('refuses an entrypoint that was swapped after the catalog was signed', async () => {
    const file = await entrypointWith('tampered bytes');
    const sha = createHash('sha256').update('worker bytes').digest('hex');

    await expect(verifyCapabilityPackExecutable(file, digestArtifact(sha))).rejects.toMatchObject({
      code: 'executable_untrusted',
    });
  });

  it('refuses a link, so the digest cannot describe a different file than the one that runs', async () => {
    const target = await entrypointWith('worker bytes');
    const link = path.join(path.dirname(target), 'linked-worker');
    await symlink(target, link);
    const sha = createHash('sha256').update('worker bytes').digest('hex');

    await expect(verifyCapabilityPackExecutable(link, digestArtifact(sha))).rejects.toMatchObject({
      code: 'executable_untrusted',
    });
  });

  it('stops when the install is cancelled', async () => {
    const file = await entrypointWith('worker bytes');
    const controller = new AbortController();
    controller.abort();

    await expect(
      verifyCapabilityPackExecutable(
        file,
        digestArtifact('a'.repeat(64)),
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'download_cancelled' });
  });
});
