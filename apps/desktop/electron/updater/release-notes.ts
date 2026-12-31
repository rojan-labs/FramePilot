/** Fetching a release's notes and trimming them to what the update surfaces show. */
import { RELEASE_NOTES_TIME_LIMIT_MS } from '@framepilot/shared-types';
import { fetchHttps, type FetchLike } from './https-fetch.js';

/** Far more than any notes file so far (under 2 KB); it only bounds a wrong or hostile answer. */
export const MAX_RELEASE_NOTES_BYTES = 20_000;

/** `## What's new in 1.2.3`: every surface has its own title. */
const TITLE = /^\s*#{1,6}[ \t]+What['\u2019]s new in\b[^\n]*(?:\n|$)/iu;
/** The closing `The [full changelog](…) lists everything.` paragraph. */
const CHANGELOG_LINK =
  /(?:^|\n[ \t]*\n)[^\n#*-][^\n]*\[full changelog\]\([^)\n]*\)[^\n]*(?:\n[^\n]+)*\s*$/iu;

/**
 * Drop the parts of a notes file that repeat what the app already shows.
 *
 * @param markdown - The text of `.github/release-notes/v<version>.md`.
 * @returns The notes as Markdown, or null when nothing is left.
 */
export function cleanReleaseNotes(markdown: string): string | null {
  const notes = markdown
    .replaceAll('\r\n', '\n')
    .replace(TITLE, '')
    .replace(CHANGELOG_LINK, '')
    .trim();
  return notes === '' ? null : notes;
}

/** Read at most {@link MAX_RELEASE_NOTES_BYTES}, ending a longer text at its last whole line. */
async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return '';
  const decoder = new TextDecoder();
  let text = '';
  let remaining = MAX_RELEASE_NOTES_BYTES;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value.subarray(0, remaining), { stream: true });
    if (value.byteLength > remaining) {
      await reader.cancel();
      return text.slice(0, Math.max(0, text.lastIndexOf('\n')));
    }
    remaining -= value.byteLength;
  }
}

/**
 * Fetch and trim a release's notes.
 *
 * @param url - From `releaseNotesUrl`.
 * @param fetchImpl - `fetch`, or a fake.
 * @returns The notes, or null when the file says nothing. Rejects when it cannot be read in time.
 */
export async function fetchReleaseNotes(url: string, fetchImpl: FetchLike): Promise<string | null> {
  const signal = AbortSignal.timeout(RELEASE_NOTES_TIME_LIMIT_MS);
  return cleanReleaseNotes(await readCapped(await fetchHttps(url, fetchImpl, signal)));
}
