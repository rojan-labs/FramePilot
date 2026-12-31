import { describe, expect, it, vi } from 'vitest';
import { fetchHttps } from './https-fetch.js';

const signal = new AbortController().signal;
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe('fetchHttps', () => {
  it('follows a redirect to another HTTPS host', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(redirect('https://objects.githubusercontent.com/f'))
      .mockResolvedValueOnce(new Response('body'));
    const response = await fetchHttps('https://github.com/f', fetchImpl, signal);
    expect(await response.text()).toBe('body');
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      'https://github.com/f',
      'https://objects.githubusercontent.com/f',
    ]);
  });

  it('refuses a redirect to plain HTTP without requesting it', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(redirect('http://objects.example/f'));
    await expect(fetchHttps('https://github.com/f', fetchImpl, signal)).rejects.toThrow(
      /non-HTTPS/,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('gives up on a redirect loop', async () => {
    const fetchImpl = vi.fn(async () => redirect('https://github.com/f'));
    await expect(fetchHttps('https://github.com/f', fetchImpl, signal)).rejects.toThrow(
      /redirects/,
    );
  });

  it('rejects an HTTP error', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }));
    await expect(fetchHttps('https://github.com/f', fetchImpl, signal)).rejects.toThrow('HTTP 404');
  });
});
