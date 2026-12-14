import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  CapabilityPackCatalogEntryWire,
  CapabilityPackProgressWire,
  FramePilotBridge,
} from '@framepilot/shared-types';
import { CapabilityPackCatalogSettings } from './CapabilityPackCatalogSettings.js';

const identity = {
  id: 'framepilot.tracking-lite',
  version: '1.1.0',
  releaseDigest: 'a'.repeat(64),
  artifactDigest: 'b'.repeat(64),
  os: 'darwin' as const,
  arch: 'arm64' as const,
};
const oldIdentity = { ...identity, version: '1.0.0', artifactDigest: 'c'.repeat(64) };
const oldKey = ['framepilot.tracking-lite', '1.0.0', 'darwin', 'arm64', 'c'.repeat(64)].join('/');

const privacy = {
  execution: 'local' as const,
  mediaLeavesDevice: false,
  disclosure: 'Runs on this computer. Your media never leaves it.',
};

function entry(
  overrides: Partial<CapabilityPackCatalogEntryWire> = {},
): CapabilityPackCatalogEntryWire {
  return {
    id: identity.id,
    displayName: 'Object tracking',
    description: 'Follow a subject across a clip.',
    version: '1.1.0',
    channel: 'stable',
    capabilities: ['tracking.bbox'],
    downloadBytes: 50 * 1024 * 1024,
    installedBytes: 120 * 1024 * 1024,
    privacy,
    codeSigned: false,
    status: 'available',
    installed: [],
    ...overrides,
  };
}

const proposal = {
  proposalId: 'proposal-1',
  identity,
  capabilities: ['tracking.bbox'],
  displayName: 'Object tracking',
  description: 'Follow a subject across a clip.',
  downloadBytes: 50 * 1024 * 1024,
  installedBytes: 120 * 1024 * 1024,
  licenses: [
    { spdx: 'Apache-2.0', name: 'Apache License 2.0', noticeUrl: 'https://example.test/n' },
  ],
  privacy,
  codeSigned: false,
};

type ProgressListener = (message: CapabilityPackProgressWire) => void;

function bridge(entries: readonly CapabilityPackCatalogEntryWire[]) {
  let progress: ProgressListener | undefined;
  const value = {
    capabilityPackCatalog: vi.fn(async () => ({
      ok: true as const,
      entries,
      catalogGeneratedAt: '2026-12-14T00:00:00.000Z',
    })),
    capabilityPackProposePack: vi.fn(async () => ({ ok: true as const, proposal })),
    capabilityPackInstall: vi.fn(async () => ({ ok: true as const, operationId: 'op-1' })),
    capabilityPackCancel: vi.fn(),
    capabilityPackPlanRemoval: vi.fn(async () => ({
      ok: true as const,
      plan: {
        planId: 'plan-1',
        requestedBytes: 1,
        reclaimableBytes: 100 * 1024 * 1024,
        sufficient: true,
        candidates: [
          {
            identity: oldIdentity,
            installedBytes: 100 * 1024 * 1024,
            affectedProjectIds: [],
            activeLeaseCount: 0,
          },
        ],
      },
    })),
    capabilityPackExecuteEviction: vi.fn(async () => ({ ok: true as const, storage: {} })),
    onCapabilityPackProgress: vi.fn((listener: ProgressListener) => {
      progress = listener;
      return () => undefined;
    }),
    onCapabilityPackInstalled: vi.fn(() => () => undefined),
  };
  window.framepilot = value as unknown as FramePilotBridge;
  return { value, emit: (message: CapabilityPackProgressWire) => progress?.(message) };
}

afterEach(() => {
  delete window.framepilot;
});

describe('CapabilityPackCatalogSettings', () => {
  it('reviews the signed proposal before installing exactly what was shown', async () => {
    const { value, emit } = bridge([entry()]);
    render(<CapabilityPackCatalogSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Install Object tracking' }));
    const review = await screen.findByRole('region', { name: 'Review add-on download' });
    expect(review.textContent).toContain('Apache License 2.0');
    expect(review.textContent).toContain("isn't code-signed by Apple or Microsoft");
    expect(value.capabilityPackInstall).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Download and install' }));
    await waitFor(() => expect(value.capabilityPackInstall).toHaveBeenCalledTimes(1));
    expect(value.capabilityPackInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        proposalId: 'proposal-1',
        identity,
        approvedSizeBytes: proposal.downloadBytes,
        approvedLicenseSpdx: ['Apache-2.0'],
        approvedMediaEgress: false,
      }),
    );

    act(() =>
      emit({
        operationId: 'op-1',
        identity,
        phase: 'downloading',
        completedBytes: 1024,
        totalBytes: 2048,
      }),
    );
    expect((await screen.findByRole('status')).textContent).toContain('Downloading');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(value.capabilityPackCancel).toHaveBeenCalledWith('op-1');

    act(() =>
      emit({
        operationId: 'op-1',
        identity,
        phase: 'installed',
        completedBytes: 2048,
        totalBytes: 2048,
      }),
    );
    await waitFor(() => expect(value.capabilityPackCatalog).toHaveBeenCalledTimes(2));
  });

  it('offers an update and removes an older copy only after confirmation', async () => {
    const { value } = bridge([
      entry({
        status: 'update_available',
        installed: [
          {
            identity: oldIdentity,
            identityKey: oldKey,
            state: 'installed',
            installedBytes: 100 * 1024 * 1024,
            removable: true,
            pinnedProjectCount: 0,
          },
        ],
      }),
    ]);
    render(<CapabilityPackCatalogSettings />);

    expect(await screen.findByRole('button', { name: 'Update Object tracking' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Object tracking v1.0.0' }));
    await screen.findByRole('region', { name: 'Confirm add-on removal' });
    expect(value.capabilityPackPlanRemoval).toHaveBeenCalledWith(oldKey);
    expect(value.capabilityPackExecuteEviction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(value.capabilityPackExecuteEviction).toHaveBeenCalledWith({
        planId: 'plan-1',
        approvedIdentityKeys: [oldKey],
      }),
    );
  });

  it('cannot remove a copy that projects still use', async () => {
    bridge([
      entry({
        status: 'installed',
        installed: [
          {
            identity,
            identityKey: 'key',
            state: 'installed',
            installedBytes: 1,
            removable: false,
            pinnedProjectCount: 2,
          },
        ],
      }),
    ]);
    render(<CapabilityPackCatalogSettings />);

    const remove = await screen.findByRole('button', { name: 'Remove Object tracking v1.1.0' });
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/used by 2 project/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Install|Update/ })).toBeNull();
  });

  it('explains a build with no catalog instead of failing', async () => {
    window.framepilot = {
      capabilityPackCatalog: vi.fn(async () => ({
        ok: false as const,
        code: 'catalog_unconfigured',
        error: 'No catalog URL.',
      })),
    } as unknown as FramePilotBridge;
    render(<CapabilityPackCatalogSettings />);
    expect(await screen.findByText('This build has no add-on catalog')).toBeTruthy();
  });
});
