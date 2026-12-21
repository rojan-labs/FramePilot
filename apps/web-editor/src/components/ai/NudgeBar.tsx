/**
 * The setup nudge above the composer (see `nudges.ts` for when one shows).
 *
 * Same strip as the "Connect a model" notice, so the two read as one family, plus a
 * dismiss button: a nudge is advice, and advice the user has heard should go away.
 */
import type { JSX } from 'react';
import { ICON_SIZE, Lightbulb, X } from '../icons.js';
import type { Nudge } from './nudges.js';

export interface NudgeBarProps {
  readonly nudge: Nudge;
  /** Runs the nudge's action. `undefined` disables the button (e.g. no Settings to open). */
  readonly onAction?: () => void;
  readonly onDismiss: () => void;
}

/** Render one nudge. */
export function NudgeBar({ nudge, onAction, onDismiss }: NudgeBarProps): JSX.Element {
  return (
    <div className="ai-apikey ai-nudge" role="status" data-nudge={nudge.id}>
      <span className="ai-apikey-text">
        <Lightbulb size={ICON_SIZE.sm} aria-hidden="true" />
        <span>{nudge.message}</span>
      </span>
      <button
        type="button"
        className="ai-apikey-btn"
        disabled={!onAction}
        onClick={() => onAction?.()}
      >
        {nudge.actionLabel}
      </button>
      <button
        type="button"
        className="ai-nudge-dismiss"
        aria-label="Dismiss tip"
        onClick={onDismiss}
      >
        <X size={ICON_SIZE.sm} aria-hidden="true" />
      </button>
    </div>
  );
}
