/** One small note kept as a JSON file in the app's own data folder. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

/** Readable and writable only by this user. */
const PRIVATE_FILE_MODE = 0o600;

/** Where a note is kept. Synchronous, because one is written while the app is quitting. */
export interface JsonFileStore<T> {
  read(): T | null;
  write(value: T): void;
  clear(): void;
}

/**
 * A note as one JSON file. A missing or damaged file reads as no note.
 *
 * @param parse - Turns the file's fields into a note, or null when they are not one.
 */
export function jsonFileStore<T>(
  file: string,
  parse: (fields: Record<string, unknown>) => T | null,
): JsonFileStore<T> {
  return {
    read: () => {
      try {
        const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
        return typeof value === 'object' && value !== null
          ? parse(value as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    },
    write: (value) =>
      writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: PRIVATE_FILE_MODE }),
    clear: () => rmSync(file, { force: true }),
  };
}
