/** The question asked before the app closes itself to install an update. */
import { type JSX, useEffect, useId, useSyncExternalStore } from 'react';
import { Button } from '@framepilot/ui';
import {
  getAgentActivity,
  getAgentActivityServerSnapshot,
  subscribeAgentActivity,
} from '../../editor/agent-activity.js';
import { RESTART_LABEL, restartConsequences } from '../../editor/appUpdate.js';
import { useAppUpdate } from '../../editor/useAppUpdate.js';
import { useModalFocusTrap } from '../ai/useModalFocusTrap.js';

export interface RestartConfirmDialogProps {
  readonly version: string;
  readonly consequences: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function RestartConfirmDialog({
  version,
  consequences,
  busy,
  error,
  onConfirm,
  onCancel,
}: RestartConfirmDialogProps): JSX.Element {
  const dialogRef = useModalFocusTrap<HTMLDivElement>();
  const titleId = useId();
  const bodyId = useId();

  // Captured, because this can sit above Settings, whose own Escape would close it as well.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (!busy) onCancel();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [busy, onCancel]);

  return (
    <div
      className="overlay-backdrop"
      role="presentation"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="update-confirm"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId}>Restart FramePilot to install {version}?</h2>
        <p id={bodyId}>{consequences}</p>
        {error !== null && (
          <p className="update-confirm-error" role="alert">
            {error}
          </p>
        )}
        <div className="update-confirm-actions">
          <Button variant="secondary" type="button" disabled={busy} onClick={onCancel}>
            Not now
          </Button>
          <Button variant="primary" type="button" loading={busy} onClick={onConfirm}>
            {RESTART_LABEL}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The confirmation, wired: open whenever any update surface has asked for a restart. */
export function RestartConfirm(): JSX.Element | null {
  const update = useAppUpdate();
  const agentRunning = useSyncExternalStore(
    subscribeAgentActivity,
    getAgentActivity,
    getAgentActivityServerSnapshot,
  ).running;
  if (!update?.restart.open) return null;
  return (
    <RestartConfirmDialog
      version={update.state.version ?? 'the update'}
      consequences={restartConsequences({
        projectOpen: update.projectOpen,
        exportRunning: update.exportRunning,
        agentRunning,
      })}
      busy={update.restart.busy}
      error={update.restart.error}
      onConfirm={update.confirmRestart}
      onCancel={update.cancelRestart}
    />
  );
}
