import type { JSX } from 'react';
import type { AppUpdateProgress } from '@framepilot/shared-types';
import { formatDownloaded, wholePercent } from '../../editor/appUpdate.js';

/** The download bar, the same in the popover and in Settings. */
export function UpdateProgressBar({
  progress,
}: {
  readonly progress: AppUpdateProgress | null;
}): JSX.Element {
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
