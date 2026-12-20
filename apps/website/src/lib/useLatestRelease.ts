'use client';

import { useEffect, useState } from 'react';
import { GENERATED_RELEASE } from './release.generated';
import { parseRelease, RELEASE_API_URL, type LatestRelease } from './releases';

/**
 * The latest published release: the build-time snapshot first, then whatever the GitHub API says
 * now. A failed or rate-limited request keeps the snapshot, whose links still work, because
 * GitHub keeps every published release's files.
 */
export function useLatestRelease(): LatestRelease | null {
  const [release, setRelease] = useState<LatestRelease | null>(GENERATED_RELEASE);

  useEffect(() => {
    const controller = new AbortController();
    fetch(RELEASE_API_URL, { signal: controller.signal, headers: { Accept: 'application/vnd.github+json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        const fresh = parseRelease(payload);
        if (fresh && Object.keys(fresh.builds).length > 0) setRelease(fresh);
      })
      .catch(() => {
        // Offline, blocked or rate limited: the snapshot stands.
      });
    return () => controller.abort();
  }, []);

  return release;
}
