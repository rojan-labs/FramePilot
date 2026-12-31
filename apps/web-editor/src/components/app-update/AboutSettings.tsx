/** Settings → About: the running version, where updates stand, and one button for the next step. */
import { type JSX, useEffect, useState } from 'react';
import { Button } from '@framepilot/ui';
import { createLogger, type AppUpdateState } from '@framepilot/shared-types';
import {
  formatDownloaded,
  formatLastChecked,
  isCheckingDownload,
  manualReasonCopy,
  settingsAction,
  statusCopy,
  wholePercent,
  type UpdateActionKind,
} from '../../editor/appUpdate.js';
import { useAppUpdate } from '../../editor/useAppUpdate.js';
import { ArrowUpRight, Check, Copy } from '../icons.js';
import { ReleaseNotes } from './ReleaseNotes.js';
import { UpdateProgressBar } from './UpdateProgressBar.js';

const log = createLogger('web-editor:about');

const BUTTON_ICON_SIZE = 13;
const COPIED_MS = 1_600;
/** Often enough that "Checked 2 minutes ago" is never more than half a minute out. */
const CLOCK_REFRESH_MS = 30_000;

function VersionRow({ version }: { readonly version: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = (): void => {
    navigator.clipboard
      .writeText(version)
      .then(() => setCopied(true))
      .catch((error: unknown) => log.warn('copying the version failed', String(error)));
  };

  return (
    <div className="setting-row about-version" data-copied={copied || undefined}>
      <div className="setting-text">
        <span className="setting-label">FramePilot {version}</span>
      </div>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-label={copied ? 'Version copied' : 'Copy version'}
        onClick={copy}
      >
        {copied ? (
          <Check size={BUTTON_ICON_SIZE} aria-hidden="true" />
        ) : (
          <Copy size={BUTTON_ICON_SIZE} aria-hidden="true" />
        )}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** The quiet line under the status: when it was checked, or why this copy updates by hand. */
function statusHint(state: AppUpdateState, now: number): string | null {
  if (state.phase === 'up-to-date' && state.lastCheckedAt !== null) {
    return formatLastChecked(state.lastCheckedAt, now);
  }
  if (state.phase === 'available') return manualReasonCopy(state);
  if (state.phase === 'downloading' && state.progress !== null && !isCheckingDownload(state)) {
    return formatDownloaded(state.progress);
  }
  return null;
}

export interface AboutSettingsViewProps {
  readonly state: AppUpdateState;
  readonly notesPending: boolean;
  readonly now: number;
  readonly onAction: (kind: UpdateActionKind) => void;
  readonly onOpenNotes: () => void;
}

/** Presentational, so every update state can be rendered without a desktop build. */
export function AboutSettingsView({
  state,
  notesPending,
  now,
  onAction,
  onOpenNotes,
}: AboutSettingsViewProps): JSX.Element {
  const action = settingsAction(state);
  const hint = statusHint(state, now);
  const installs = action?.kind === 'download' || action?.kind === 'restart';
  return (
    <section className="settings-group" aria-label="Updates">
      <header className="settings-group-head">
        <h4>Updates</h4>
        <p>The version you have, and whether a newer one is out.</p>
      </header>
      <div className="settings-group-controls">
        <VersionRow version={state.currentVersion} />
        <div className="setting-row about-status">
          <div className="setting-text">
            <span className="setting-label" aria-live="polite">
              {statusCopy(state)}
              {state.phase === 'downloading' && !isCheckingDownload(state) && (
                // Hidden from the live region, or every percent would be read aloud; the
                // progress bar carries the number for assistive technology.
                <span aria-hidden="true" data-tabular="">
                  {' '}
                  · {wholePercent(state.progress)}%
                </span>
              )}
            </span>
            {hint !== null && (
              <span className="setting-hint" data-tabular="">
                {hint}
              </span>
            )}
            {state.phase === 'downloading' && <UpdateProgressBar state={state} />}
          </div>
          {state.releasePageUrl !== null && (
            <button type="button" className="update-link" onClick={onOpenNotes}>
              Release notes
              <ArrowUpRight size={BUTTON_ICON_SIZE} aria-hidden="true" />
            </button>
          )}
          {action !== null && (
            // `aria-disabled`, not `disabled`: a focused button that turns disabled drops the
            // keyboard out of the dialog, and this one does so on every press.
            <Button
              variant={installs ? 'primary' : 'secondary'}
              size="sm"
              type="button"
              className="about-action"
              aria-disabled={action.kind === 'busy' || undefined}
              onClick={() => onAction(action.kind)}
            >
              {action.label}
            </Button>
          )}
        </div>
        {state.version !== null && (
          <ReleaseNotes notes={state.releaseNotes} pending={notesPending} titleAs="h5" />
        )}
      </div>
    </section>
  );
}

export function AboutSettings(): JSX.Element | null {
  const update = useAppUpdate();
  const [now, setNow] = useState(() => Date.now());
  const lastCheckedAt = update?.state.lastCheckedAt ?? null;
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [lastCheckedAt]);
  if (update === null) return null;
  return (
    <AboutSettingsView
      state={update.state}
      notesPending={update.notesPending}
      now={now}
      onAction={update.run}
      onOpenNotes={update.openReleasePage}
    />
  );
}
