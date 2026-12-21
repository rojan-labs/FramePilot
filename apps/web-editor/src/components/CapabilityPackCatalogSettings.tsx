/**
 * "Available add-ons": every Capability Pack the signed catalog offers this computer, with
 * Install, Update and Remove (ADR 0206).
 *
 * Nothing downloads without the review step: the host builds the proposal from the
 * root-verified catalog, this shows its size, licences, privacy and signing facts, and the
 * approval sent back must match it exactly or the host refuses it.
 */
import { type JSX, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@framepilot/ui';
import type {
  CapabilityPackCatalogEntryWire,
  CapabilityPackEvictionPlanWire,
  CapabilityPackInstallProposalWire,
  CapabilityPackProgressWire,
} from '@framepilot/shared-types';
import { getBridge } from '../editor/bridge.js';

type CatalogState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly entries: readonly CapabilityPackCatalogEntryWire[] }
  | { readonly kind: 'unconfigured' }
  | { readonly kind: 'error'; readonly message: string };

export function CapabilityPackCatalogSettings(): JSX.Element | null {
  const bridge = getBridge();
  const [catalog, setCatalog] = useState<CatalogState>({ kind: 'loading' });
  const [review, setReview] = useState<CapabilityPackInstallProposalWire | null>(null);
  const [removal, setRemoval] = useState<CapabilityPackEvictionPlanWire | null>(null);
  const [progress, setProgress] = useState<CapabilityPackProgressWire | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!bridge?.capabilityPackCatalog) return;
    try {
      const result = await bridge.capabilityPackCatalog();
      if (result.ok) setCatalog({ kind: 'ready', entries: result.entries });
      else if (result.code === 'catalog_unconfigured') setCatalog({ kind: 'unconfigured' });
      else setCatalog({ kind: 'error', message: result.error });
    } catch (loadError) {
      setCatalog({ kind: 'error', message: errorMessage(loadError) });
    }
  }, [bridge]);

  useEffect(() => {
    void load();
    const stopProgress = bridge?.onCapabilityPackProgress?.((message) => {
      if (message.operationId !== operation.current) return;
      setProgress(message);
      if (
        message.phase === 'installed' ||
        message.phase === 'cancelled' ||
        message.phase === 'failed'
      ) {
        operation.current = null;
        if (message.phase === 'failed') setError(message.detail ?? 'The install failed.');
        setProgress(null);
        void load();
      }
    });
    const stopInstalled = bridge?.onCapabilityPackInstalled?.(() => void load());
    return () => {
      stopProgress?.();
      stopInstalled?.();
    };
  }, [bridge, load]);

  if (!bridge?.capabilityPackCatalog) return null;

  const startReview = async (packId: string): Promise<void> => {
    if (!bridge.capabilityPackProposePack) return;
    setBusy(true);
    setError(null);
    setRemoval(null);
    try {
      const result = await bridge.capabilityPackProposePack(packId);
      if (result.ok) setReview(result.proposal);
      else setError(result.error);
    } catch (proposeError) {
      setError(errorMessage(proposeError));
    } finally {
      setBusy(false);
    }
  };

  const install = async (proposal: CapabilityPackInstallProposalWire): Promise<void> => {
    if (!bridge.capabilityPackInstall) return;
    setBusy(true);
    setError(null);
    try {
      const started = await bridge.capabilityPackInstall({
        proposalId: proposal.proposalId,
        identity: proposal.identity,
        approvedSizeBytes: proposal.downloadBytes,
        approvedLicenseSpdx: proposal.licenses.map((license) => license.spdx),
        approvedMediaEgress: proposal.privacy.mediaLeavesDevice,
        approvedAt: new Date().toISOString(),
      });
      if (!started.ok) {
        setError(started.error);
        return;
      }
      operation.current = started.operationId;
      setReview(null);
      setProgress({
        operationId: started.operationId,
        identity: proposal.identity,
        phase: 'reserving_space',
        completedBytes: 0,
        totalBytes: proposal.downloadBytes,
      });
    } catch (installError) {
      setError(errorMessage(installError));
    } finally {
      setBusy(false);
    }
  };

  const cancelInstall = (): void => {
    if (operation.current !== null) bridge.capabilityPackCancel?.(operation.current);
  };

  const planRemoval = async (identityKey: string): Promise<void> => {
    if (!bridge.capabilityPackPlanRemoval) return;
    setBusy(true);
    setError(null);
    setReview(null);
    try {
      const result = await bridge.capabilityPackPlanRemoval(identityKey);
      if (result.ok) setRemoval(result.plan);
      else setError(result.error);
    } catch (planError) {
      setError(errorMessage(planError));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemoval = async (plan: CapabilityPackEvictionPlanWire): Promise<void> => {
    if (!bridge.capabilityPackExecuteEviction) return;
    setBusy(true);
    setError(null);
    try {
      const result = await bridge.capabilityPackExecuteEviction({
        planId: plan.planId,
        approvedIdentityKeys: plan.candidates.map(({ identity }) => identityKeyOf(identity)),
      });
      if (result.ok) {
        setRemoval(null);
        await load();
      } else setError(result.error);
    } catch (removeError) {
      setError(errorMessage(removeError));
    } finally {
      setBusy(false);
    }
  };

  const installing = progress !== null;

  return (
    <section className="settings-group" aria-label="Available add-ons">
      <header className="settings-group-head">
        <h4>Available add-ons</h4>
        <p>
          Extra AI features that download only when you choose them. Each one runs on this computer.
        </p>
      </header>
      <div className="settings-group-controls">
        {catalog.kind === 'loading' ? (
          <div className="settings-empty-state">
            <div>
              <strong>Checking for add-ons…</strong>
            </div>
          </div>
        ) : catalog.kind === 'unconfigured' ? (
          <div className="settings-empty-state">
            <div>
              <strong>This build has no add-on catalog</strong>
              <span>Add-ons can be installed in release builds of FramePilot.</span>
            </div>
          </div>
        ) : catalog.kind === 'error' ? (
          <div className="settings-callout" role="alert">
            Couldn't load the add-on list: {catalog.message}
            <div className="capability-cleanup-actions">
              <Button type="button" variant="ghost" onClick={() => void load()}>
                Try again
              </Button>
            </div>
          </div>
        ) : catalog.entries.length === 0 ? (
          <div className="settings-empty-state">
            <div>
              <strong>No add-ons for this computer yet</strong>
            </div>
          </div>
        ) : (
          <ul className="capability-pack-list" aria-label="Available add-ons">
            {catalog.entries.map((entry) => (
              <li key={entry.id}>
                <div>
                  <strong>{entry.displayName}</strong>
                  <span>{entry.description}</span>
                  <small>
                    v{entry.version} · {formatBytes(entry.downloadBytes)} download ·{' '}
                    {formatBytes(entry.installedBytes)} on disk · {statusText(entry)}
                  </small>
                  {entry.installed.map((copy) => (
                    <small key={copy.identityKey}>
                      Installed v{copy.identity.version}
                      {copy.pinnedProjectCount > 0
                        ? ` · used by ${copy.pinnedProjectCount} project(s)`
                        : ''}{' '}
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={
                          busy || installing || !copy.removable || copy.state === 'pending_removal'
                        }
                        aria-label={`Remove ${entry.displayName} v${copy.identity.version}`}
                        onClick={() => void planRemoval(copy.identityKey)}
                      >
                        Remove
                      </Button>
                    </small>
                  ))}
                </div>
                {entry.status !== 'installed' ? (
                  <Button
                    type="button"
                    disabled={busy || installing}
                    aria-label={`${entry.status === 'update_available' ? 'Update' : 'Install'} ${entry.displayName}`}
                    onClick={() => void startReview(entry.id)}
                  >
                    {entry.status === 'update_available' ? 'Update' : 'Install'}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {review ? (
          <div
            className="capability-cleanup-review"
            role="region"
            aria-label="Review add-on download"
          >
            <strong>
              {review.displayName} v{review.identity.version}
            </strong>
            <span>{review.description}</span>
            <span>
              Downloads {formatBytes(review.downloadBytes)} and uses{' '}
              {formatBytes(review.installedBytes)} on disk.
            </span>
            <span>{review.privacy.disclosure}</span>
            <span>Licences: {review.licenses.map((license) => license.name).join(', ')}</span>
            {review.codeSigned === false ? (
              <span className="setting-note">
                This add-on isn't code-signed by Apple or Microsoft. FramePilot checks every file
                against its own signed catalog before it runs anything.
              </span>
            ) : null}
            <div className="capability-cleanup-actions">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setReview(null)}>
                Cancel
              </Button>
              <Button type="button" disabled={busy} onClick={() => void install(review)}>
                Download and install
              </Button>
            </div>
          </div>
        ) : null}

        {removal ? (
          <div
            className="capability-cleanup-review"
            role="region"
            aria-label="Confirm add-on removal"
          >
            <strong>
              Remove{' '}
              {removal.candidates.map((c) => `${c.identity.id} v${c.identity.version}`).join(', ')}?
            </strong>
            <span>
              Frees {formatBytes(removal.reclaimableBytes)}. You can download it again later.
            </span>
            <div className="capability-cleanup-actions">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setRemoval(null)}
              >
                Keep it
              </Button>
              <Button type="button" disabled={busy} onClick={() => void confirmRemoval(removal)}>
                Remove
              </Button>
            </div>
          </div>
        ) : null}

        {progress ? (
          <div className="capability-pack-progress" role="status">
            <span>{phaseText(progress.phase)}</span>
            <strong>
              {formatBytes(progress.completedBytes)} / {formatBytes(progress.totalBytes)}
            </strong>
            <Button type="button" variant="ghost" onClick={cancelInstall}>
              Cancel
            </Button>
          </div>
        ) : null}

        {error ? (
          <div className="settings-callout" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function statusText(entry: CapabilityPackCatalogEntryWire): string {
  if (entry.status === 'installed') return 'Installed';
  if (entry.status === 'update_available') return 'Update available';
  return 'Not installed';
}

function phaseText(phase: CapabilityPackProgressWire['phase']): string {
  switch (phase) {
    case 'downloading':
      return 'Downloading';
    case 'verifying':
      return 'Checking the download';
    case 'extracting':
      return 'Unpacking';
    default:
      return `${phase.charAt(0).toUpperCase()}${phase.slice(1).replaceAll('_', ' ')}`;
  }
}

function identityKeyOf(identity: {
  readonly id: string;
  readonly version: string;
  readonly os: string;
  readonly arch: string;
  readonly artifactDigest: string;
}): string {
  return [identity.id, identity.version, identity.os, identity.arch, identity.artifactDigest].join(
    '/',
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index]!;
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
