'use client';

import { useEffect, useState } from 'react';
import { GENERATED_RELEASE } from './release.generated';
import { parseRelease, RELEASE_API_URL, type LatestRelease } from './releases';

/**
 * One request per page load, shared by every component that asks. The unauthenticated GitHub API
 * allows 60 requests an hour per visitor IP, so it must not be called per component.
 */
let pending: Promise<LatestRelease | null> | null = null;

function fetchLatestRelease(): Promise<LatestRelease | null> {
  pending ??= fetch(RELEASE_API_URL, { headers: { Accept: 'application/vnd.github+json' } })
    .then((res) => (res.ok ? res.json() : null))
    .then((payload) => {
      const fresh = parseRelease(payload);
      return fresh && Object.keys(fresh.builds).length > 0 ? fresh : null;
    })
    // Offline, blocked or rate limited: the snapshot stands.
    .catch(() => null);
  return pending;
}

/**
 * The latest published release: the build-time snapshot first, then whatever the GitHub API says
 * now. A failed request keeps the snapshot, whose links still work, because GitHub keeps every
 * published release's files.
 */
export function useLatestRelease(): LatestRelease | null {
  const [release, setRelease] = useState<LatestRelease | null>(GENERATED_RELEASE);

  useEffect(() => {
    let active = true;
    void fetchLatestRelease().then((fresh) => {
      if (active && fresh) setRelease(fresh);
    });
    return () => {
      active = false;
    };
  }, []);

  return release;
}
