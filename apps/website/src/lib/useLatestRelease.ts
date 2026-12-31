'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { GENERATED_RELEASE } from './release.generated';
import { parseRelease, RELEASE_API_URL, type LatestRelease } from './releases';

export interface ReleaseStatus {
  release: LatestRelease | null;
  /** The release will not get any fresher: GitHub answered, or it had its chance. */
  settled: boolean;
}

/** How long a waiting download gives GitHub before it takes the build-time snapshot instead. */
const FRESH_WAIT_MS = 3000;

const SNAPSHOT: ReleaseStatus = { release: GENERATED_RELEASE, settled: false };

/** One store per page load, so a page opened by an in-site link starts from the fresh release. */
let status = SNAPSHOT;
const listeners = new Set<() => void>();

function publish(next: ReleaseStatus) {
  status = next;
  listeners.forEach((listener) => listener());
}

/**
 * One request per page load, shared by every component that asks. The unauthenticated GitHub API
 * allows 60 requests an hour per visitor IP, so it must not be called per component.
 */
let requested = false;

function requestLatestRelease() {
  if (requested) return;
  requested = true;
  setTimeout(() => {
    if (!status.settled) publish({ ...status, settled: true });
  }, FRESH_WAIT_MS);
  void fetch(RELEASE_API_URL, { headers: { Accept: 'application/vnd.github+json' } })
    .then((res) => (res.ok ? res.json() : null))
    .then((payload) => {
      const fresh = parseRelease(payload);
      return fresh && Object.keys(fresh.builds).length > 0 ? fresh : null;
    })
    // Offline, blocked or rate limited: the snapshot stands.
    .catch(() => null)
    .then((fresh) => publish({ release: fresh ?? status.release, settled: true }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The latest published release: the build-time snapshot first, then whatever the GitHub API says
 * now. A failed request keeps the snapshot, whose links still work, because GitHub keeps every
 * published release's files.
 */
export function useReleaseStatus(): ReleaseStatus {
  useEffect(requestLatestRelease, []);
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => SNAPSHOT,
  );
}

export function useLatestRelease(): LatestRelease | null {
  return useReleaseStatus().release;
}
