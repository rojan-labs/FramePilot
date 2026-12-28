import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  type CapabilityPackCatalog,
  type CapabilityPackReleaseCore,
  type InstalledCapabilityPack,
} from '@framepilot/capability-packs';
import { FileCapabilityPackStore, releaseDigest } from '@framepilot/capability-packs/node';
import { runWorkerWhileAwake } from './awake-worker.js';
import type { MatteMediaInspector } from './matte-media-inspector.js';
import { CapabilityPackDesktopService } from './service.js';

const roots: string[] = [];
const now = new Date('2026-08-13T00:00:00.000Z');
const signer = generateKeyPairSync('ed25519');
const keyId = 'framepilot.offline.2026';
const trustedRootKeys = [
  {
    keyId,
    publicKeyPem: signer.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
  },
];
const artifact = {
  os: 'darwin' as const,
  arch: 'arm64' as const,
  url: 'https://packs.framepilot.ai/subject.zip',
  sha256: 'a'.repeat(64),
  sizeBytes: 100,
  unpackedSizeBytes: 250,
  format: 'zip' as const,
  entrypoint: 'bin/worker',
  maxFileCount: 1,
  files: ['bin/worker'],
  executableTrust: { kind: 'macos_codesign' as const, teamIdentifier: 'ABCDE12345' },
};
const releaseCore: CapabilityPackReleaseCore = {
  id: 'framepilot.subject-intelligence',
  version: '1.2.0',
  displayName: 'Subject Intelligence',
  description: 'Automatic face and subject tracking.',
  channel: 'stable',
  capabilities: ['tracking.face', 'tracking.segmentation'],
  licenses: [
    {
      spdx: 'MIT',
      name: 'MIT License',
      noticeUrl: 'https://framepilot.ai/licenses/subject',
      redistribution: 'allowed',
    },
  ],
  privacy: { execution: 'local', mediaLeavesDevice: false, disclosure: 'Runs locally.' },
  compatibility: { minAppVersion: '1.0.0', workerProtocolVersion: 1 },
  artifacts: [artifact],
  dependencies: [],
  conflicts: [],
};
const release = { ...releaseCore, releaseDigest: releaseDigest(releaseCore) };

function signedCatalog(): unknown {
  const catalog: CapabilityPackCatalog = {
    schemaVersion: 1,
    generatedAt: '2026-08-12T00:00:00.000Z',
    expiresAt: '2026-09-12T00:00:00.000Z',
    releases: [structuredClone(release)],
    delegatedKeys: [],
  };
  return {
    catalog,
    signature: {
      algorithm: 'ed25519',
      keyId,
      value: sign(null, Buffer.from(canonicalJson(catalog)), signer.privateKey).toString('base64'),
    },
  };
}

async function createRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'framepilot-desktop-packs-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function catalogFetch(input: unknown = signedCatalog()): typeof fetch {
  const body = JSON.stringify(input);
  return vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(body, {
        status: 200,
        headers: { 'content-length': String(body.length) },
      }),
  );
}

function service(
  rootPath: string,
  overrides: Partial<ConstructorParameters<typeof CapabilityPackDesktopService>[0]> = {},
): CapabilityPackDesktopService {
  return new CapabilityPackDesktopService({
    rootPath,
    catalogUrl: 'https://packs.framepilot.ai/catalog.json',
    trustedRootKeys,
    appVersion: '1.0.0',
    platform: { os: 'darwin', arch: 'arm64' },
    fetch: catalogFetch(),
    now: () => now,
    onProgress: vi.fn(),
    ...overrides,
  });
}

describe('CapabilityPackDesktopService', () => {
  it('returns typed blocking policy while reconciling exact project pins', async () => {
    const root = await createRoot();
    const subject = service(root);
    const result = await subject.reconcileProject('project-1', [
      {
        id: release.id,
        version: release.version,
        releaseDigest: release.releaseDigest,
        capabilities: ['tracking.face'],
        requiredFor: 'render',
      },
      {
        id: 'framepilot.edit-runtime',
        version: '1.0.0',
        releaseDigest: 'f'.repeat(64),
        capabilities: ['edit.semantic'],
        requiredFor: 'edit',
      },
    ]);

    expect(result.dependencies.map(({ status }) => status)).toEqual(['missing', 'missing']);
    expect(result).toMatchObject({ renderBlocked: true, editBlocked: true });
  });

  it('exposes only a healthy signed local Whisper runtime to the sidecar', async () => {
    const root = await createRoot();
    const store = new FileCapabilityPackStore(root);
    const timestamp = now.toISOString();
    const installRelativePath = `packs/framepilot.local-whisper/1.0.0/darwin-arm64/${artifact.sha256}`;
    await mkdir(path.join(root, installRelativePath, 'bin'), { recursive: true });
    await mkdir(path.join(root, installRelativePath, 'models'), { recursive: true });
    await writeFile(
      path.join(root, installRelativePath, 'bin/whisper-cli'),
      'signed worker',
      'utf8',
    );
    await store.recordInstalled({
      identity: {
        id: 'framepilot.local-whisper',
        version: '1.0.0',
        releaseDigest: release.releaseDigest,
        artifactDigest: artifact.sha256,
        os: 'darwin',
        arch: 'arm64',
      },
      state: 'installed',
      installRelativePath,
      installedBytes: 574_041_195,
      installedAt: timestamp,
      lastUsedAt: timestamp,
      pinnedProjectIds: [],
      activeLeaseCount: 0,
      health: { checkedAt: timestamp, workerProtocolVersion: 1, status: 'healthy' },
      acquisition: {
        catalogDigest: 'c'.repeat(64),
        approvedAt: timestamp,
        licenseSpdx: ['MIT'],
        mediaEgressApproved: false,
      },
    });

    expect(await service(root).runtimeEnvironment()).toEqual({
      FRAMEPILOT_WHISPER_CLI: path.join(root, installRelativePath, 'bin/whisper-cli'),
      FRAMEPILOT_ASR_MODEL_DIR: path.join(root, installRelativePath, 'models'),
    });
  });

  it('proposes only the project-pinned release and pins it after explicit install', async () => {
    const root = await createRoot();
    const store = new FileCapabilityPackStore(root);
    const timestamp = now.toISOString();
    const installed: InstalledCapabilityPack = {
      identity: {
        id: release.id,
        version: release.version,
        releaseDigest: release.releaseDigest,
        artifactDigest: artifact.sha256,
        os: 'darwin',
        arch: 'arm64',
      },
      state: 'installed',
      installRelativePath: `packs/${release.id}/${release.version}/darwin-arm64/${artifact.sha256}`,
      installedBytes: 250,
      installedAt: timestamp,
      lastUsedAt: timestamp,
      pinnedProjectIds: [],
      activeLeaseCount: 0,
      health: { checkedAt: timestamp, workerProtocolVersion: 1, status: 'healthy' },
      acquisition: {
        catalogDigest: 'c'.repeat(64),
        approvedAt: timestamp,
        licenseSpdx: ['MIT'],
        mediaEgressApproved: false,
      },
    };
    const installer = {
      install: vi.fn(async () => {
        await mkdir(path.join(root, installed.installRelativePath), { recursive: true });
        await store.recordInstalled(installed);
        return installed;
      }),
    };
    const onStoreChanged = vi.fn();
    const subject = service(root, { installer, onStoreChanged });
    const proposalResult = await subject.proposeProjectDependency('project-1', {
      id: release.id,
      version: release.version,
      releaseDigest: release.releaseDigest,
      capabilities: ['tracking.face'],
      requiredFor: 'analysis',
    });
    expect(proposalResult.ok).toBe(true);
    if (!proposalResult.ok) return;
    const proposal = proposalResult.proposal;
    const started = subject.startInstall({
      proposalId: proposal.proposalId,
      identity: proposal.identity,
      approvedSizeBytes: proposal.downloadBytes,
      approvedLicenseSpdx: proposal.licenses.map(({ spdx }) => spdx),
      approvedMediaEgress: proposal.privacy.mediaLeavesDevice,
      approvedAt: timestamp,
    });
    expect(started.ok).toBe(true);
    await vi.waitFor(async () => {
      await store.refresh();
      expect((await store.list())[0]?.pinnedProjectIds).toEqual(['project-1']);
    });
    // Open panels refresh from this event, and only once the pin is durable.
    await vi.waitFor(() =>
      expect(onStoreChanged).toHaveBeenCalledWith({
        kind: 'installed',
        identity: installed.identity,
      }),
    );

    expect(
      await subject.proposeProjectDependency('project-1', {
        id: release.id,
        version: '9.0.0',
        releaseDigest: 'f'.repeat(64),
        capabilities: ['tracking.face'],
        requiredFor: 'analysis',
      }),
    ).toMatchObject({ ok: false, code: 'dependency_missing' });
  });

  it('returns only main-verified signed proposal facts for one capability id', async () => {
    const root = await createRoot();
    const result = await service(root).propose('tracking.face');

    expect(result).toMatchObject({
      ok: true,
      proposal: {
        identity: {
          id: release.id,
          version: release.version,
          releaseDigest: release.releaseDigest,
          artifactDigest: artifact.sha256,
          os: 'darwin',
          arch: 'arm64',
        },
        downloadBytes: 100,
        installedBytes: 250,
        licenses: [{ spdx: 'MIT' }],
        privacy: { mediaLeavesDevice: false },
      },
    });
  });

  it('fails closed for a tampered catalog or a renderer-supplied invalid capability id', async () => {
    const root = await createRoot();
    const tampered = signedCatalog() as {
      catalog: CapabilityPackCatalog;
      signature: { algorithm: 'ed25519'; keyId: string; value: string };
    };
    tampered.catalog.releases[0]!.displayName = 'Tampered';
    const subject = service(root, { fetch: catalogFetch(tampered) });

    expect(await subject.propose('tracking.face')).toMatchObject({
      ok: false,
      code: 'signature_invalid',
    });
    expect(await subject.propose('../tracking.face')).toMatchObject({ ok: false });
  });

  it('starts only an exact unexpired approval and keeps cancellation in main', async () => {
    const root = await createRoot();
    let installRequest:
      | Parameters<
          NonNullable<
            ConstructorParameters<typeof CapabilityPackDesktopService>[0]['installer']
          >['install']
        >[0]
      | undefined;
    const installer = {
      install: vi.fn(async (request) => {
        installRequest = request;
        await new Promise<void>((resolve) =>
          request.signal?.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw Object.assign(new Error('cancelled'), { code: 'download_cancelled' });
      }),
    };
    const progress = vi.fn();
    const subject = service(root, { installer, onProgress: progress });
    const proposalResult = await subject.propose('tracking.face');
    if (!proposalResult.ok) throw new Error(JSON.stringify(proposalResult));
    expect(proposalResult).toMatchObject({ ok: true });
    const proposal = proposalResult.proposal;

    const stale = subject.startInstall({
      proposalId: proposal.proposalId,
      identity: proposal.identity,
      approvedSizeBytes: proposal.downloadBytes,
      approvedLicenseSpdx: ['Apache-2.0'],
      approvedMediaEgress: proposal.privacy.mediaLeavesDevice,
      approvedAt: now.toISOString(),
    });
    expect(stale).toMatchObject({ ok: false, code: 'approval_required' });
    expect(installer.install).not.toHaveBeenCalled();

    const started = subject.startInstall({
      proposalId: proposal.proposalId,
      identity: proposal.identity,
      approvedSizeBytes: proposal.downloadBytes,
      approvedLicenseSpdx: proposal.licenses.map((license) => license.spdx),
      approvedMediaEgress: proposal.privacy.mediaLeavesDevice,
      approvedAt: now.toISOString(),
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(installRequest?.signal?.aborted).toBe(false);
    subject.cancel(started.operationId);
    expect(installRequest?.signal?.aborted).toBe(true);
    await vi.waitFor(() =>
      expect(progress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'cancelled' })),
    );
  });

  it('reports storage and executes only the exact unexpired cleanup plan', async () => {
    const root = await createRoot();
    const store = new FileCapabilityPackStore(root);
    const timestamp = now.toISOString();
    const record: InstalledCapabilityPack = {
      identity: {
        id: release.id,
        version: release.version,
        releaseDigest: release.releaseDigest,
        artifactDigest: artifact.sha256,
        os: 'darwin',
        arch: 'arm64',
      },
      state: 'installed',
      installRelativePath: `packs/${release.id}/${release.version}/darwin-arm64/${artifact.sha256}`,
      installedBytes: 250,
      installedAt: timestamp,
      lastUsedAt: timestamp,
      pinnedProjectIds: [],
      activeLeaseCount: 0,
      health: { checkedAt: timestamp, workerProtocolVersion: 1, status: 'healthy' },
      acquisition: {
        catalogDigest: 'c'.repeat(64),
        approvedAt: timestamp,
        licenseSpdx: ['MIT'],
        mediaEgressApproved: false,
      },
    };
    await mkdir(path.join(root, record.installRelativePath), { recursive: true });
    await store.recordInstalled(record);
    const onStoreChanged = vi.fn();
    const subject = service(root, { onStoreChanged });
    expect(await subject.capabilityStatus('subject.matte')).toMatchObject({ state: 'missing' });
    expect(await subject.capabilityStatus('../escape')).toMatchObject({ state: 'invalid' });

    expect(await subject.storage()).toMatchObject({ totalBytes: 250, reclaimableBytes: 250 });
    const planned = await subject.planEviction(200);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(
      await subject.executeEviction({ planId: planned.plan.planId, approvedIdentityKeys: [] }),
    ).toMatchObject({ ok: false });

    const approvedKeys = planned.plan.candidates.map((candidate) =>
      [
        candidate.identity.id,
        candidate.identity.version,
        candidate.identity.os,
        candidate.identity.arch,
        candidate.identity.artifactDigest,
      ].join('/'),
    );
    const result = await subject.executeEviction({
      planId: planned.plan.planId,
      approvedIdentityKeys: approvedKeys,
    });
    expect(result).toMatchObject({ ok: false, code: 'approval_required' });
    // A mismatched approval consumes the stale plan so it cannot be replayed with broader authority.
    expect(await stat(path.join(root, record.installRelativePath))).toBeDefined();

    const replanned = await subject.planEviction(200);
    expect(replanned.ok).toBe(true);
    if (!replanned.ok) return;
    const exactKeys = replanned.plan.candidates.map((candidate) =>
      [
        candidate.identity.id,
        candidate.identity.version,
        candidate.identity.os,
        candidate.identity.arch,
        candidate.identity.artifactDigest,
      ].join('/'),
    );
    expect(
      await subject.executeEviction({
        planId: replanned.plan.planId,
        approvedIdentityKeys: exactKeys,
      }),
    ).toMatchObject({ ok: true, storage: { totalBytes: 0 } });
    expect(onStoreChanged).toHaveBeenCalledWith({ kind: 'removed', identity: record.identity });
    await expect(stat(path.join(root, record.installRelativePath))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('keeps the old root authoritative until a validated relocation is committed', async () => {
    const source = await createRoot();
    const destinationParent = await createRoot();
    const destination = path.join(destinationParent, 'custom-packs');
    const store = new FileCapabilityPackStore(source);
    const timestamp = now.toISOString();
    const installed: InstalledCapabilityPack = {
      identity: {
        id: release.id,
        version: release.version,
        releaseDigest: release.releaseDigest,
        artifactDigest: artifact.sha256,
        os: 'darwin',
        arch: 'arm64',
      },
      state: 'installed',
      installRelativePath: `packs/${release.id}/${release.version}/darwin-arm64/${artifact.sha256}`,
      installedBytes: 6,
      installedAt: timestamp,
      lastUsedAt: timestamp,
      pinnedProjectIds: [],
      activeLeaseCount: 0,
      health: { checkedAt: timestamp, workerProtocolVersion: 1, status: 'healthy' },
      acquisition: {
        catalogDigest: 'c'.repeat(64),
        approvedAt: timestamp,
        licenseSpdx: ['MIT'],
        mediaEgressApproved: false,
      },
    };
    await mkdir(path.join(source, installed.installRelativePath), { recursive: true });
    await store.recordInstalled(installed);
    const subject = service(source);
    let committed = false;

    await subject.relocateStorage(destination, async () => {
      expect(subject.startInstall({})).toMatchObject({ ok: false, code: 'relocation_in_progress' });
      expect(await new FileCapabilityPackStore(destination).list()).toHaveLength(1);
      committed = true;
    });

    expect(committed).toBe(true);
    expect(subject.storageRoot).toBe(source);
    expect(await new FileCapabilityPackStore(source).list()).toHaveLength(1);
  });

  it('reports catalog setup as unavailable instead of trusting renderer data', async () => {
    const root = await createRoot();
    const subject = service(root, { catalogUrl: undefined, trustedRootKeys: [] });
    expect(await subject.propose('tracking.face')).toMatchObject({ ok: false });
  });

  describe('add-ons list (ADR 0206)', () => {
    async function installedRecord(
      root: string,
      version = release.version,
      digest = release.releaseDigest,
    ) {
      const store = new FileCapabilityPackStore(root);
      const timestamp = now.toISOString();
      const record: InstalledCapabilityPack = {
        identity: {
          id: release.id,
          version,
          releaseDigest: digest,
          artifactDigest: artifact.sha256,
          os: 'darwin',
          arch: 'arm64',
        },
        state: 'installed',
        installRelativePath: `packs/${release.id}/${version}/darwin-arm64/${artifact.sha256}`,
        installedBytes: 250,
        installedAt: timestamp,
        lastUsedAt: timestamp,
        pinnedProjectIds: [],
        activeLeaseCount: 0,
        health: { checkedAt: timestamp, workerProtocolVersion: 1, status: 'healthy' },
        acquisition: {
          catalogDigest: 'c'.repeat(64),
          approvedAt: timestamp,
          licenseSpdx: ['MIT'],
          mediaEgressApproved: false,
        },
      };
      await mkdir(path.join(root, record.installRelativePath), { recursive: true });
      await store.recordInstalled(record);
      return record;
    }

    it('lists what the signed catalog offers this computer as available', async () => {
      const result = await service(await createRoot()).listCatalog();
      expect(result).toMatchObject({
        ok: true,
        entries: [
          {
            id: release.id,
            version: '1.2.0',
            downloadBytes: 100,
            codeSigned: true,
            status: 'available',
            installed: [],
          },
        ],
      });
    });

    it('marks the newest release installed, and an older copy as needing an update', async () => {
      const current = await createRoot();
      await installedRecord(current);
      expect(await service(current).listCatalog()).toMatchObject({
        ok: true,
        entries: [{ status: 'installed' }],
      });

      const older = await createRoot();
      await installedRecord(older, '1.1.0', 'b'.repeat(64));
      const listed = await service(older).listCatalog();
      expect(listed).toMatchObject({ ok: true, entries: [{ status: 'update_available' }] });
      if (!listed.ok) return;
      expect(listed.entries[0]?.installed[0]?.identity.version).toBe('1.1.0');
    });

    it('proposes one pack by id and refuses an id the catalog does not carry', async () => {
      const subject = service(await createRoot());
      expect(await subject.proposePack(release.id)).toMatchObject({
        ok: true,
        proposal: { identity: { id: release.id, version: '1.2.0' }, codeSigned: true },
      });
      expect(await subject.proposePack('framepilot.unknown')).toMatchObject({
        ok: false,
        code: 'platform_unsupported',
      });
      expect(await subject.proposePack('../escape')).toMatchObject({ ok: false });
    });

    it('removes exactly the one pack the user picked', async () => {
      const root = await createRoot();
      const record = await installedRecord(root);
      const subject = service(root);
      const key = [release.id, release.version, 'darwin', 'arm64', artifact.sha256].join('/');

      const plan = await subject.planPackRemoval(key);
      expect(plan).toMatchObject({ ok: true, plan: { reclaimableBytes: 250 } });
      if (!plan.ok) return;
      expect(
        await subject.executeEviction({ planId: plan.plan.planId, approvedIdentityKeys: [key] }),
      ).toMatchObject({ ok: true, storage: { totalBytes: 0 } });
      await expect(stat(path.join(root, record.installRelativePath))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      expect(await subject.planPackRemoval(key)).toMatchObject({
        ok: false,
        code: 'removal_blocked',
      });
    });

    it('follows the GitHub redirect to the catalog but never to plain HTTP', async () => {
      const body = JSON.stringify(signedCatalog());
      const redirected = (url: string): typeof fetch =>
        vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
          expect(init?.redirect).toBe('follow');
          const response = new Response(body, { status: 200 });
          Object.defineProperty(response, 'url', { value: url });
          return response;
        });

      expect(
        await service(await createRoot(), {
          fetch: redirected('https://objects.githubusercontent.com/catalog.json'),
        }).listCatalog(),
      ).toMatchObject({ ok: true });
      expect(
        await service(await createRoot(), {
          fetch: redirected('http://objects.example/catalog.json'),
        }).listCatalog(),
      ).toMatchObject({ ok: false });
    });

    it('starts pack workers with a time limit that leaves out sleep', async () => {
      const inspector: MatteMediaInspector = {
        probeVideo: vi.fn(),
        videoTiming: vi.fn(),
        frameHashesByPts: vi.fn(),
        compareLockedFrames: vi.fn(),
      };
      const subject = service(await createRoot(), { matteMediaInspector: inspector });
      const usesAwakeTimers = { options: { runWorker: runWorkerWhileAwake } };

      expect(subject.tracking()).toMatchObject(usesAwakeTimers);
      expect(subject.matte()).toMatchObject(usesAwakeTimers);
    });
  });
});
