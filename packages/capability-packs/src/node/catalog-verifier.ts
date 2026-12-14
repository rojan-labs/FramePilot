import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  CAPABILITY_PACK_DELEGATION_PURPOSE,
  CapabilityPackCatalogDelegationSchema,
  CapabilityPackReleaseCoreSchema,
  SignedCapabilityPackCatalogSchema,
  type CapabilityPackCatalog,
  type CapabilityPackCatalogDelegation,
  type CapabilityPackRelease,
  type SignedCapabilityPackCatalog,
} from '../contracts.js';
import { canonicalJson } from '../canonical.js';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1_000;

export interface TrustedCatalogKey {
  readonly keyId: string;
  readonly publicKeyPem: string;
}

export class CapabilityPackCatalogError extends Error {
  constructor(
    public readonly code:
      'catalog_invalid' | 'catalog_expired' | 'signature_invalid' | 'release_digest_invalid',
    message: string,
  ) {
    super(message);
    this.name = 'CapabilityPackCatalogError';
  }
}

export function releaseDigest(release: Omit<CapabilityPackRelease, 'releaseDigest'>): string {
  const core = CapabilityPackReleaseCoreSchema.parse(release);
  return createHash('sha256').update(canonicalJson(core)).digest('hex');
}

export function verifySignedCatalog(
  input: unknown,
  trustedKeys: readonly TrustedCatalogKey[],
  now: Date = new Date(),
): SignedCapabilityPackCatalog {
  const parsed = SignedCapabilityPackCatalogSchema.safeParse(input);
  if (!parsed.success) {
    throw new CapabilityPackCatalogError('catalog_invalid', parsed.error.message);
  }
  const envelope = parsed.data;
  const trusted = trustedKeys.find((key) => key.keyId === envelope.signature.keyId);
  if (!trusted) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Catalog signature key ${envelope.signature.keyId} is not trusted.`,
    );
  }
  let publicKey: ReturnType<typeof createPublicKey>;
  try {
    publicKey = createPublicKey(trusted.publicKeyPem);
  } catch (error) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Trusted catalog key ${trusted.keyId} is malformed: ${errorMessage(error)}`,
    );
  }
  const signature = Buffer.from(envelope.signature.value, 'base64');
  const valid = verify(
    null,
    Buffer.from(canonicalJson(envelope.catalog), 'utf8'),
    publicKey,
    signature,
  );
  if (!valid) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Catalog signature from ${trusted.keyId} did not verify.`,
    );
  }
  if (Date.parse(envelope.catalog.generatedAt) > now.getTime() + MAX_CLOCK_SKEW_MS) {
    throw new CapabilityPackCatalogError(
      'catalog_invalid',
      `Catalog generation time ${envelope.catalog.generatedAt} is implausibly in the future.`,
    );
  }
  if (Date.parse(envelope.catalog.expiresAt) <= now.getTime()) {
    throw new CapabilityPackCatalogError(
      'catalog_expired',
      `Catalog expired at ${envelope.catalog.expiresAt}. Installed packs remain usable.`,
    );
  }
  verifyReleaseDigests(envelope.catalog);
  return envelope;
}

/** The exact bytes a root signs to delegate catalog signing (domain-separated from catalogs). */
export function delegationSigningPayload(key: CapabilityPackCatalogDelegation['key']): Buffer {
  return Buffer.from(canonicalJson({ purpose: CAPABILITY_PACK_DELEGATION_PURPOSE, key }), 'utf8');
}

/**
 * Verify a root-signed delegation certificate and return the key it authorizes (ADR 0206).
 *
 * @param input - The envelope's `delegation` field.
 * @param rootKeys - The public root keys embedded in the application; nothing else may delegate.
 * @param now - Verification time; the delegation must be inside its validity window.
 * @throws CapabilityPackCatalogError `signature_invalid` for an unknown root, a bad signature,
 *   a delegate that shadows a root id, or a delegation outside its validity window.
 */
export function verifyCatalogDelegation(
  input: unknown,
  rootKeys: readonly TrustedCatalogKey[],
  now: Date = new Date(),
): TrustedCatalogKey {
  const parsed = CapabilityPackCatalogDelegationSchema.safeParse(input);
  if (!parsed.success) {
    throw new CapabilityPackCatalogError(
      'catalog_invalid',
      `Catalog delegation is invalid: ${parsed.error.message}`,
    );
  }
  const delegation = parsed.data;
  const root = rootKeys.find((key) => key.keyId === delegation.signature.keyId);
  if (root === undefined) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Catalog delegation is signed by ${delegation.signature.keyId}, which is not an embedded root key.`,
    );
  }
  if (rootKeys.some((key) => key.keyId === delegation.key.keyId)) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      'A delegated key id cannot shadow an embedded root key.',
    );
  }
  let rootPublicKey: ReturnType<typeof createPublicKey>;
  try {
    rootPublicKey = createPublicKey(root.publicKeyPem);
  } catch (error) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Trusted root key ${root.keyId} is malformed: ${errorMessage(error)}`,
    );
  }
  const valid = verify(
    null,
    delegationSigningPayload(delegation.key),
    rootPublicKey,
    Buffer.from(delegation.signature.value, 'base64'),
  );
  if (!valid) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Catalog delegation for ${delegation.key.keyId} did not verify against root ${root.keyId}.`,
    );
  }
  const at = now.getTime();
  if (at < Date.parse(delegation.key.validFrom) || at >= Date.parse(delegation.key.validUntil)) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Catalog signing key ${delegation.key.keyId} is only valid from ${delegation.key.validFrom} ` +
        `until ${delegation.key.validUntil}; the maintainer must issue a new delegation.`,
    );
  }
  return { keyId: delegation.key.keyId, publicKeyPem: delegation.key.publicKeyPem };
}

function verifyReleaseDigests(catalog: CapabilityPackCatalog): void {
  for (const release of catalog.releases) {
    const { releaseDigest: declared, ...core } = release;
    const actual = releaseDigest(core);
    if (declared !== actual) {
      throw new CapabilityPackCatalogError(
        'release_digest_invalid',
        `Release ${release.id}@${release.version} declares ${declared} but hashes to ${actual}.`,
      );
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Verify a catalog envelope against the embedded roots alone, the way a fresh install does.
 *
 * A root-signed envelope verifies directly. A delegate-signed one must carry its root-signed
 * delegation certificate (ADR 0206). Release tooling uses this to check a catalog before
 * it is published or re-signed; the app layers rollback protection on top of it.
 */
export function verifyCatalogAgainstRoots(
  input: unknown,
  rootKeys: readonly TrustedCatalogKey[],
  now: Date = new Date(),
): SignedCapabilityPackCatalog {
  const parsed = SignedCapabilityPackCatalogSchema.safeParse(input);
  if (!parsed.success) {
    throw new CapabilityPackCatalogError('catalog_invalid', parsed.error.message);
  }
  const envelope = parsed.data;
  const isRoot = rootKeys.some((key) => key.keyId === envelope.signature.keyId);
  if (envelope.delegation === undefined) {
    if (!isRoot) {
      throw new CapabilityPackCatalogError(
        'signature_invalid',
        `Catalog signer ${envelope.signature.keyId} is not a root and carries no delegation.`,
      );
    }
    return verifySignedCatalog(envelope, rootKeys, now);
  }
  if (isRoot) {
    throw new CapabilityPackCatalogError(
      'catalog_invalid',
      'A root-signed catalog must not carry a delegation certificate.',
    );
  }
  const delegated = verifyCatalogDelegation(envelope.delegation, rootKeys, now);
  if (delegated.keyId !== envelope.signature.keyId) {
    throw new CapabilityPackCatalogError(
      'signature_invalid',
      `Delegation covers ${delegated.keyId}, but the catalog is signed by ${envelope.signature.keyId}.`,
    );
  }
  if (envelope.catalog.delegatedKeys.length > 0) {
    throw new CapabilityPackCatalogError(
      'catalog_invalid',
      'A delegate-signed catalog cannot delegate further.',
    );
  }
  return verifySignedCatalog(envelope, [delegated], now);
}
