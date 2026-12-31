import type { AppUpdateManualReason } from '@framepilot/shared-types';

/** A failure the updater can explain to the person using the app. */
export class UpdateError extends Error {
  /**
   * @param userMessage - One plain sentence for the editor window.
   * @param cause - The technical reason, for the log only.
   */
  constructor(
    readonly userMessage: string,
    cause: string,
  ) {
    super(cause);
    this.name = 'UpdateError';
  }
}

/** This copy cannot be replaced after all, so the update has to be installed by hand. */
export class NotReplaceableError extends Error {
  constructor(
    readonly reason: AppUpdateManualReason,
    cause: string,
  ) {
    super(cause);
    this.name = 'NotReplaceableError';
  }
}

/** The sentences the editor window can show. */
export const UPDATE_MESSAGES = {
  check: 'Could not check for updates. Check your connection and try again.',
  download: 'The download did not finish. Check your connection and try again.',
  mismatch: 'The downloaded file did not match the release. Nothing was installed.',
  diskFull: 'There is not enough free disk space for the update. Free some space and try again.',
  unpack: 'The update could not be unpacked. Nothing was installed.',
  missing: 'The downloaded update is no longer there. Download it again.',
} as const;

/** What to tell the user about `error`, with `fallback` for anything unforeseen. */
export function userMessageFor(error: unknown, fallback: string): string {
  if (error instanceof UpdateError) return error.userMessage;
  const isDiskFull =
    error instanceof Error &&
    (('code' in error && error.code === 'ENOSPC') || error.message.includes('No space left'));
  return isDiskFull ? UPDATE_MESSAGES.diskFull : fallback;
}
