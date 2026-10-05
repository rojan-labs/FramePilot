/**
 * Offline media (ADR 0201): which of the project's files are missing, and reconnecting them.
 *
 * The bin links footage in place, so a clip goes OFFLINE when its original moves, is renamed,
 * or its drive is unplugged. The edit is untouched; only the file is missing. The desktop host
 * answers which paths are reachable (`mediaStatus`), and this store keeps the latest answer for
 * the bin's badge and banner. Asking is cheap (one `lstat` per file), so it is asked again when
 * the bin's files change and whenever the window regains focus — the moment someone returns from
 * the Finder having moved a folder or plugged a drive back in.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { MediaRelinkCandidate, MediaStatusEntry } from '@framepilot/shared-types';
import type { Asset, Timeline } from '@framepilot/timeline-schema';
import { getBridge } from './bridge.js';
import { assetDisplayName } from './selectors.js';
import { bumpMediaRevision } from './media.js';

/** Offline entries by `asset.path`; an absent path is online (or not yet checked). */
let offline: ReadonlyMap<string, MediaStatusEntry> = new Map();
const listeners = new Set<() => void>();
/** Latest-wins: an older answer arriving after a newer one must not overwrite it. */
let latestRequest = 0;

function publish(next: ReadonlyMap<string, MediaStatusEntry>): void {
  offline = next;
  for (const listener of [...listeners]) listener();
}

/**
 * Ask the host which of `paths` are reachable and publish the offline ones.
 *
 * A path that was offline and is now back (relinked, or its drive reconnected) gets a new media
 * revision, so every preview surface fetches it again instead of keeping its failed load.
 */
export async function refreshMediaStatus(paths: readonly string[]): Promise<void> {
  const bridge = getBridge();
  if (bridge?.mediaStatus === undefined || paths.length === 0) {
    if (offline.size > 0) publish(new Map());
    return;
  }
  const request = (latestRequest += 1);
  const result = await bridge.mediaStatus({ assetPaths: paths });
  if (!result.ok || request !== latestRequest) return;
  const next = new Map(
    result.entries.filter((entry) => !entry.online).map((entry) => [entry.path, entry]),
  );
  const asked = new Set(paths);
  const returned = [...offline.keys()].filter((path) => asked.has(path) && !next.has(path));
  bumpMediaRevision(returned);
  const unchanged =
    next.size === offline.size && [...next.keys()].every((path) => offline.has(path));
  if (!unchanged || returned.length > 0) publish(next);
}

/** The offline entries, re-read whenever a refresh changes them. */
export function useOfflineMedia(): ReadonlyMap<string, MediaStatusEntry> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => offline,
  );
}

/**
 * Keep the offline answer current for `assets`: on mount, whenever their files change, and when
 * the window regains focus.
 */
export function useMediaStatusRefresh(assets: readonly Asset[]): void {
  // Keyed on the paths, not the array: an edit that does not touch the bin must not re-ask.
  const key = useMemo(() => assets.map((asset) => asset.path).join('\n'), [assets]);
  useEffect(() => {
    const paths = key === '' ? [] : key.split('\n');
    void refreshMediaStatus(paths);
    const onFocus = (): void => void refreshMediaStatus(paths);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [key]);
}

/** The relink's view of an asset: its path, kind and the length a replacement must match. */
export function relinkCandidate(asset: Asset): MediaRelinkCandidate {
  return asset.kind === 'image' || asset.durationSeconds === undefined
    ? { path: asset.path, kind: asset.kind }
    : { path: asset.path, kind: asset.kind, durationSeconds: asset.durationSeconds };
}

/** What the bin shows after a relink; `undefined` when the editor cancelled the dialog. */
export type OfflineRelinkOutcome =
  | { readonly status: 'relinked'; readonly count: number; readonly message: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'failed'; readonly message: string };

/**
 * Reconnect `asset` through the host's file dialog; every other offline asset whose file is in
 * the chosen folder comes back with it. Refreshes the offline state either way.
 *
 * @param assets - Every asset in the project (the offline ones become the "others").
 */
export async function relinkOfflineAsset(
  asset: Asset,
  assets: readonly Asset[],
  projectId: string,
): Promise<OfflineRelinkOutcome> {
  const bridge = getBridge();
  if (bridge?.relinkMedia === undefined) {
    return { status: 'failed', message: 'Relinking media needs the FramePilot desktop app.' };
  }
  const others = assets
    .filter((other) => other.id !== asset.id && offline.has(other.path))
    .map(relinkCandidate);
  const result = await bridge.relinkMedia({ projectId, target: relinkCandidate(asset), others });
  await refreshMediaStatus(assets.map((each) => each.path));
  if (!result.ok) {
    return result.cancelled === true
      ? { status: 'cancelled' }
      : { status: 'failed', message: result.error };
  }
  const count = result.relinked.length;
  return {
    status: 'relinked',
    count,
    message: count === 1 ? 'Relinked 1 clip.' : `Relinked ${String(count)} clips.`,
  };
}

/**
 * The display names of the clips on `timeline` whose files are offline, asked fresh from the
 * host. The export refuses while any are: the engine would stop at "preparing assets" with a
 * path, while the editor knows which clips and how to bring them back.
 *
 * @returns `[]` outside the desktop app, or when every file used is reachable.
 */
export async function offlineTimelineMedia(
  timeline: Timeline,
  assets: readonly Asset[],
): Promise<string[]> {
  const bridge = getBridge();
  if (bridge?.mediaStatus === undefined) return [];
  const usedIds = new Set(
    timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.assetId)),
  );
  const used = assets.filter((asset) => usedIds.has(asset.id));
  if (used.length === 0) return [];
  const result = await bridge.mediaStatus({ assetPaths: used.map((asset) => asset.path) });
  if (!result.ok) return [];
  const missing = new Set(
    result.entries.filter((entry) => !entry.online).map((entry) => entry.path),
  );
  return [
    ...new Set(
      used
        .filter((asset) => missing.has(asset.path))
        .map((asset) => assetDisplayName(asset, asset.id)),
    ),
  ];
}

/** The sentence the export shows for {@link offlineTimelineMedia}'s names. */
export function offlineExportMessage(names: readonly string[]): string {
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` and ${String(names.length - 3)} more` : '';
  return names.length === 1
    ? `${shown} is offline. Relink it in the Media bin before exporting.`
    : `${String(names.length)} clips are offline: ${shown}${more}. Relink them in the Media bin before exporting.`;
}
