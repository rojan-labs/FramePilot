/**
 * What an asset is called: the one rule for the bin, the timeline and the assistant (#171).
 *
 * WHY it lives here: the app stores an import under a safe, de-duplicated file name, so a second
 * import of `ro.mp4` is `ro_2.mp4` on disk. Every surface took its label from the path, each with
 * its own copy of the split, so the editor saw a name they never chose and the assistant, asked
 * about `ro.mp4`, edited the wrong file.
 */
import type { Asset } from '@framepilot/timeline-schema';

/** The file name an asset is stored under, or `''` when its path ends in no name. */
function storedFileName(asset: Asset): string {
  return asset.path.split(/[/\\]/).pop() ?? '';
}

/**
 * The name an editor knows an asset by: the file they imported, else the stored file name.
 *
 * @param asset - The asset, or `undefined` when it is not in the project.
 * @param fallback - Returned when there is no asset or it has no file name (usually an id).
 */
export function assetDisplayName(asset: Asset | undefined, fallback: string): string {
  if (!asset) return fallback;
  if (asset.originalName?.trim()) return asset.originalName;
  return storedFileName(asset) || fallback;
}

/** The stored file name, when it is not the name {@link assetDisplayName} shows. */
export function storedNameBehind(asset: Asset): string | undefined {
  const stored = storedFileName(asset);
  return stored === '' || stored === assetDisplayName(asset, stored) ? undefined : stored;
}

/**
 * Every asset's name by id, worded so no two read the same: where assets share a display name,
 * those stored under another one say so (`ro.mp4 (stored as ro_2.mp4)`). For lists that carry
 * no thumbnail to tell the copies apart.
 */
export function distinctAssetNames(assets: readonly Asset[]): ReadonlyMap<string, string> {
  const uses = new Map<string, number>();
  for (const asset of assets) {
    const name = assetDisplayName(asset, asset.id);
    uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  return new Map(
    assets.map((asset) => {
      const name = assetDisplayName(asset, asset.id);
      const stored = (uses.get(name) ?? 0) > 1 ? storedNameBehind(asset) : undefined;
      return [asset.id, stored === undefined ? name : `${name} (stored as ${stored})`];
    }),
  );
}
