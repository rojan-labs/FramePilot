/**
 * Proof that this app downloaded the staged macOS update itself.
 *
 * WHY: builds are ad-hoc signed, so another user of the Mac can make an app with a valid seal, our
 * bundle id and any version, and leave it in the staging folder. The receipt is in this user's own
 * data folder, which they cannot write.
 */
import { jsonFileStore, type JsonFileStore } from './json-file-store.js';
import { isReleaseVersion } from './version.js';

/** The receipt's file name, under the app's userData folder. */
export const STAGED_RECEIPT_FILE = 'update-receipt.json';

/** What was downloaded and staged. */
export interface StagedReceipt {
  readonly version: string;
  readonly zipSha256: string;
  /** The staged bundle's code-directory hash, which covers its code and its sealed files. */
  readonly cdHash: string;
}

/** The receipt as a file. */
export function fileStagedReceiptStore(file: string): JsonFileStore<StagedReceipt> {
  return jsonFileStore(file, ({ version, zipSha256, cdHash }) =>
    typeof version === 'string' &&
    typeof zipSha256 === 'string' &&
    typeof cdHash === 'string' &&
    isReleaseVersion(version)
      ? { version, zipSha256, cdHash }
      : null,
  );
}

/** The `CDHash=` line of `codesign -dvvv`, or null when there is none. */
export function parseCdHash(codesignOutput: string): string | null {
  return /^CDHash=([0-9a-f]+)$/m.exec(codesignOutput)?.[1] ?? null;
}
