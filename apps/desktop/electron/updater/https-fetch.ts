/**
 * Fetch over HTTPS only, following redirects by hand: GitHub answers a release download with a
 * redirect to its file host, and the platform's own redirect handling would also follow one to
 * plain HTTP.
 */
import { UPDATE_MESSAGES, UpdateError } from './update-error.js';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** The part of the platform's `fetch` the updater uses. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * GET `url`, refusing any hop that is not HTTPS.
 *
 * @param url - The address to fetch.
 * @param fetchImpl - `fetch`, or a fake.
 * @param signal - Aborts the request and the reading of its body.
 * @returns A successful response, its body unread.
 */
export async function fetchHttps(
  url: string,
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<Response> {
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (new URL(target).protocol !== 'https:') {
      throw new UpdateError(UPDATE_MESSAGES.download, `Refused a non-HTTPS hop from ${url}`);
    }
    const response = await fetchImpl(target, { redirect: 'manual', signal });
    if (response.ok) return response;
    const location = response.headers.get('location');
    if (!REDIRECT_STATUSES.has(response.status) || location === null) {
      throw new UpdateError(UPDATE_MESSAGES.download, `HTTP ${response.status} for ${url}`);
    }
    await response.body?.cancel();
    target = new URL(location, target).toString();
  }
  throw new UpdateError(UPDATE_MESSAGES.download, `Too many redirects for ${url}`);
}
