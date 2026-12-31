import type { JSX } from 'react';
import type { AppUpdateState } from '@framepilot/shared-types';
import {
  CHECKING_DOWNLOAD_LABEL,
  formatDownloaded,
  isCheckingDownload,
  wholePercent,
} from '../../editor/appUpdate.js';

/** The download bar, the same in the popover and in Settings. */
export function UpdateProgressBar({ state }: { readonly state: AppUpdateState }): JSX.Element {
  if (isCheckingDownload(state)) {
    // No `aria-valuenow`: how far the check has got is not known.
    return (
      <div
        className="update-progress"
        data-indeterminate=""
        role="progressbar"
        aria-label="Update download"
        aria-valuetext={CHECKING_DOWNLOAD_LABEL}
      >
        <div className="update-progress-fill" />
      </div>
    );
  }
  const { progress } = state;
  const percent = wholePercent(progress);
  return (
    <div
      className="update-progress"
      role="progressbar"
      aria-label="Update download"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      {...(progress === null ? {} : { 'aria-valuetext': formatDownloaded(progress) })}
    >
      <div
        className="update-progress-fill"
        style={{ transform: `scaleX(${String(percent / 100)})` }}
      />
    </div>
  );
}
