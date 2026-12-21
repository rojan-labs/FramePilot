/**
 * Where a build's Capability Pack settings come from.
 *
 * The root keys are shipped as a resource file; the catalog URL is baked into the packaged
 * `package.json` by the release workflow (`extraMetadata.framepilotCapabilityPacks`), for the
 * same reason as the Dodo product id: a packaged app is double-clicked and inherits none of the
 * developer's environment, so a build whose catalog URL came only from
 * `FRAMEPILOT_CAPABILITY_PACK_CATALOG_URL` could install no pack at all — the root keys would be
 * aboard and there would be nowhere to look. Every pack is still trusted by its Ed25519 root
 * signature, not by where it was fetched from.
 */
import { readFile } from 'node:fs/promises';
import type { TrustedCatalogKey } from '@framepilot/capability-packs/node';

/** The Capability Pack block the release build writes into the packaged `package.json`. */
export interface PackagedCapabilityPackMetadata {
  catalogUrl?: unknown;
}

/**
 * Resolve the signed-catalog URL for this launch.
 *
 * The baked value wins, and the environment variable remains a fallback rather than being
 * ignored outright (as the license product id is): it is how a dev build is pointed at a staging
 * catalog, and a build that bakes no URL must keep working exactly as it did before. The URL
 * decides only *where* a catalog is fetched — whether it may be trusted is the root-key
 * signature's business — so it is not a value worth locking down the way the paywall is.
 *
 * @param input.packaged - The packaged `package.json`'s `framepilotCapabilityPacks` block, if any.
 * @param input.env - `process.env`.
 * @returns The catalog URL, or undefined when nothing configures one (pack proposals then fail
 *   closed, which is the safe direction).
 */
export function resolveCapabilityPackCatalogUrl(input: {
  packaged: PackagedCapabilityPackMetadata | undefined;
  env: Record<string, string | undefined>;
}): string | undefined {
  const baked = input.packaged?.catalogUrl;
  if (typeof baked === 'string' && baked.trim() !== '') return baked.trim();
  const fromEnv = input.env.FRAMEPILOT_CAPABILITY_PACK_CATALOG_URL;
  return fromEnv !== undefined && fromEnv.trim() !== '' ? fromEnv.trim() : undefined;
}

export async function loadCapabilityPackRootKeys(
  filePath: string | undefined,
): Promise<readonly TrustedCatalogKey[]> {
  if (filePath === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (isMissing(error)) return [];
    throw new Error(`Capability Pack root-key file is invalid: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 8) {
    throw new Error('Capability Pack root-key file must contain one to eight keys.');
  }
  const keys = parsed.map((entry) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('keyId' in entry) ||
      typeof entry.keyId !== 'string' ||
      !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u.test(entry.keyId) ||
      !('publicKeyPem' in entry) ||
      typeof entry.publicKeyPem !== 'string' ||
      entry.publicKeyPem.length < 64 ||
      entry.publicKeyPem.length > 8_192
    ) {
      throw new Error('Capability Pack root-key entry is invalid.');
    }
    return { keyId: entry.keyId, publicKeyPem: entry.publicKeyPem };
  });
  if (new Set(keys.map((key) => key.keyId)).size !== keys.length) {
    throw new Error('Capability Pack root-key file contains duplicate ids.');
  }
  return keys;
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
