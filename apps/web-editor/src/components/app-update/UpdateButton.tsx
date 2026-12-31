/**
 * The update button and its popover, in the top bar and in the home screen's header.
 *
 * Absent until there is something to act on. A downloaded update skips the popover: the button
 * already says "Restart to update", and the confirmation that follows says the rest.
 */
import { type JSX, type FocusEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@framepilot/ui';
import type { AppUpdateState } from '@framepilot/shared-types';
import {
  CHECKING_DOWNLOAD_LABEL,
  formatDownloaded,
  isCheckingDownload,
  manualReasonCopy,
  popoverAction,
  updatePill,
  wholePercent,
  type UpdateActionKind,
  type UpdatePill,
} from '../../editor/appUpdate.js';
import { useAppUpdate } from '../../editor/useAppUpdate.js';
import { AlertTriangle, ArrowUpRight } from '../icons.js';
import { ReleaseNotes } from './ReleaseNotes.js';
import { UpdateProgressBar } from './UpdateProgressBar.js';

/** Fits the 12px label's cap height; `ICON_SIZE.sm` is drawn for icon-only buttons. */
const PILL_ICON_SIZE = 13;

/** What the button shows before its words: a dot, a progress ring or a warning mark. */
export function UpdatePillMark({
  pill,
  percent,
}: {
  readonly pill: UpdatePill;
  readonly percent: number;
}): JSX.Element | null {
  if (pill.tone === 'available') return <span className="update-pill-dot" aria-hidden="true" />;
  if (pill.tone === 'error') {
    return (
      <AlertTriangle className="update-pill-warning" size={PILL_ICON_SIZE} aria-hidden="true" />
    );
  }
  if (pill.tone !== 'downloading' && pill.tone !== 'verifying') return null;
  return (
    <svg className="update-pill-ring" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5.75" />
      <circle
        cx="7"
        cy="7"
        r="5.75"
        pathLength={100}
        strokeDasharray={100}
        strokeDashoffset={100 - percent}
      />
    </svg>
  );
}

function popoverTitle(state: AppUpdateState): string {
  const version = state.version ?? '';
  // Named by the version alone: the line under it says the download is being checked.
  if (isCheckingDownload(state)) return `FramePilot ${version}`;
  if (state.phase === 'downloading') return `Downloading ${version}`;
  if (state.phase === 'ready') return `FramePilot ${version} is ready to install`;
  return `FramePilot ${version} is available`;
}

export interface UpdatePopoverContentProps {
  readonly state: AppUpdateState;
  readonly notesPending: boolean;
  readonly titleId: string;
  readonly onAction: (kind: UpdateActionKind) => void;
  readonly onOpenNotes: () => void;
  readonly onLater: () => void;
}

/** What the popover says for each state. Presentational, so every state can be rendered. */
export function UpdatePopoverContent({
  state,
  notesPending,
  titleId,
  onAction,
  onOpenNotes,
  onLater,
}: UpdatePopoverContentProps): JSX.Element {
  const action = popoverAction(state);
  const manualReason = state.phase === 'available' ? manualReasonCopy(state) : null;
  const downloading = state.phase === 'downloading';
  return (
    <>
      <div className="update-popover-text">
        <h2 id={titleId}>{popoverTitle(state)}</h2>
        {isCheckingDownload(state) ? (
          <p>{CHECKING_DOWNLOAD_LABEL}</p>
        ) : downloading ? (
          state.progress && <p data-tabular="">{formatDownloaded(state.progress)}</p>
        ) : (
          <p>You have {state.currentVersion}</p>
        )}
        {downloading && <UpdateProgressBar state={state} />}
        {manualReason !== null && <p>{manualReason}</p>}
        {state.phase === 'error' && state.error !== null && (
          <p className="update-popover-error" role="alert">
            {state.error.message}
          </p>
        )}
      </div>
      <ReleaseNotes notes={state.releaseNotes} pending={notesPending} titleAs="h3" />
      <div className="update-popover-foot">
        {state.releasePageUrl !== null && (
          <button type="button" className="update-link" onClick={onOpenNotes}>
            Full release notes
            <ArrowUpRight size={PILL_ICON_SIZE} aria-hidden="true" />
          </button>
        )}
        {action !== null && (
          <div className="update-popover-actions">
            <Button variant="ghost" size="sm" type="button" onClick={onLater}>
              Later
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="button"
              data-update-primary=""
              onClick={() => onAction(action.kind)}
            >
              {action.label}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

export function UpdateButton(): JSX.Element | null {
  const update = useAppUpdate();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const state = update?.state ?? null;
  const pill = state === null ? null : updatePill(state);
  const hasPill = pill !== null;

  const close = useCallback((): void => {
    setOpen(false);
    pillRef.current?.focus();
  }, []);

  // A state that takes the button away must not leave a popover waiting for its return.
  useEffect(() => {
    if (!hasPill) setOpen(false);
  }, [hasPill]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // Captured, so Escape closes this and never also reaches the editor underneath.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, close]);

  // On opening, and again when a state change removes the button that had focus (Download
  // becomes a progress bar), keep the keyboard inside the popover.
  const wasOpen = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpen.current;
    wasOpen.current = open;
    if (!open || !(justOpened || document.activeElement === document.body)) return;
    const primary = popoverRef.current?.querySelector<HTMLElement>('[data-update-primary]');
    (primary ?? popoverRef.current)?.focus();
  }, [open, state?.phase]);

  if (update === null || state === null || pill === null) return null;

  const onBlur = (event: FocusEvent): void => {
    // Null when the whole window loses focus, as it does when the release page opens.
    const next = event.relatedTarget;
    if (next !== null && !rootRef.current?.contains(next)) setOpen(false);
  };

  const onPillClick = (): void => {
    if (pill.tone === 'installing') return;
    if (pill.tone === 'ready') {
      setOpen(false);
      update.run('restart');
      return;
    }
    setOpen((current) => !current);
  };

  const onAction = (kind: UpdateActionKind): void => {
    // A download goes on in the popover. The other steps finish elsewhere; closing first also
    // gives the restart confirmation the button to return focus to.
    if (kind === 'restart' || kind === 'open-page') close();
    update.run(kind);
  };

  const opensPopover = pill.tone !== 'ready' && pill.tone !== 'installing';
  return (
    <div className="update-menu" ref={rootRef} onBlur={onBlur}>
      <button
        ref={pillRef}
        type="button"
        className="update-pill"
        data-variant="secondary"
        data-tone={pill.tone}
        aria-label={pill.accessibleName}
        aria-disabled={pill.tone === 'installing' || undefined}
        {...(opensPopover ? { 'aria-haspopup': 'dialog', 'aria-expanded': open } : {})}
        onClick={onPillClick}
      >
        <UpdatePillMark pill={pill} percent={wholePercent(state.progress)} />
        <span className="update-pill-label">{pill.label}</span>
      </button>
      {open && (
        <div
          ref={popoverRef}
          className="menu-popover update-popover"
          role="dialog"
          aria-labelledby={titleId}
          tabIndex={-1}
        >
          <UpdatePopoverContent
            state={state}
            notesPending={update.notesPending}
            titleId={titleId}
            onAction={onAction}
            onOpenNotes={update.openReleasePage}
            onLater={close}
          />
        </div>
      )}
    </div>
  );
}
