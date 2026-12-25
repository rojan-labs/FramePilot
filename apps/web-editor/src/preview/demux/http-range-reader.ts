/** Reading part of a media file over `fetch` (`fp-media://` on the desktop, http in the browser). */
import type { ByteRangeReader } from './mp4-demuxer.js';

/** The most of a file's sound one read takes, and so holds. */
export const MAX_READ_BYTES = 1024 * 1024;

/** The whole file's size, from the answer to a range request; none when the range was ignored. */
export function rangedFileSize(response: Response): number | undefined {
  if (response.status !== 206) return undefined;
  const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1];
  return total === undefined ? undefined : Number(total);
}

/** `fetch` range reads, verified to be honoured. */
export function httpRangeReader(url: string, size: number): ByteRangeReader {
  return {
    size,
    async read(start: number, end: number): Promise<ArrayBuffer> {
      const response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
      if (response.status !== 206) {
        throw new Error(`Range read of ${url} returned ${response.status}, expected 206.`);
      }
      return response.arrayBuffer();
    },
  };
}

/**
 * Open `url` for range reads.
 *
 * @returns Nothing when the server only sends whole files.
 * @throws Error when the file cannot be reached.
 */
export async function openByteRanges(url: string): Promise<ByteRangeReader | undefined> {
  const probe = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  await probe.body?.cancel();
  if (!probe.ok) throw new Error(`Failed to fetch ${url}: ${probe.status} ${probe.statusText}`);
  const size = rangedFileSize(probe);
  return size === undefined ? undefined : httpRangeReader(url, size);
}
