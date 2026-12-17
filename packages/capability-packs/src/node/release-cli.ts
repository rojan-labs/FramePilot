#!/usr/bin/env node
import { readFile, rename, writeFile } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import {
  CapabilityPackCatalogDelegationSchema,
  CapabilityPackCatalogSchema,
  CapabilityPackReleaseCoreSchema,
  SignedCapabilityPackCatalogSchema,
} from '../contracts.js';
import {
  PreparePackArtifactInputSchema,
  preparePackArtifact,
  prepareReleaseForPublication,
  publicationPlan,
  issueCatalogDelegation,
  rollbackCatalog,
  signCatalog,
} from './release-tooling.js';
import { verifyCatalogAgainstRoots } from './catalog-verifier.js';
import { registerLocalCapabilityPack } from './local-registration.js';

const TrustedRootKeysSchema = z
  .array(z.object({ keyId: z.string().min(1), publicKeyPem: z.string().min(1) }))
  .min(1);

const KEY_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u;
const MAX_DELEGATION_DAYS = 400;

const RollbackInputSchema = z.object({
  releaseDigests: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1),
  generatedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

export interface ReleaseCliIo {
  readonly stdout: (message: string) => void;
  readonly stderr: (message: string) => void;
}

const defaultIo: ReleaseCliIo = {
  stdout: (message) => process.stdout.write(`${message}\n`),
  stderr: (message) => process.stderr.write(`${message}\n`),
};

/** Run the offline Capability Pack release command without exposing signing keys in arguments. */
export async function runReleaseCli(
  args: readonly string[],
  io: ReleaseCliIo = defaultIo,
): Promise<number> {
  const normalizedArgs = args[0] === '--' ? args.slice(1) : args;
  const [command, ...operands] = normalizedArgs;
  if (!command || command === 'help' || command === '--help') {
    io.stdout(usage());
    return 0;
  }
  try {
    switch (command) {
      case 'generate-root-key': {
        // The one command that creates trust rather than consuming it. The
        // private key is written 0600 and never printed: a root that has been
        // through a terminal scrollback or a CI log is no longer a root.
        const [keyId, privateKeyPath, trustedKeysPath] = requireOperands(command, operands, 3);
        if (!KEY_ID_PATTERN.test(keyId)) {
          throw new Error(`Root key id '${keyId}' is not a valid identifier.`);
        }
        const { publicKey, privateKey } = generateKeyPairSync('ed25519');
        await writeFile(
          path.resolve(privateKeyPath),
          privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { flag: 'wx', mode: 0o600 },
        );
        await writeJsonAtomic(trustedKeysPath, [
          {
            keyId,
            publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
          },
        ]);
        io.stdout(
          `Root key '${keyId}' written. Keep ${privateKeyPath} offline — it never belongs in ` +
            'CI, a password manager shared with the team, or this repository.',
        );
        break;
      }
      case 'generate-signing-key': {
        // A catalog signing key for CI (ADR 0206). The private half goes into a
        // GitHub secret; the public half is what `delegate` certifies.
        const [keyId, privateKeyPath, publicKeyPath] = requireOperands(command, operands, 3);
        if (!KEY_ID_PATTERN.test(keyId)) {
          throw new Error(`Signing key id '${keyId}' is not a valid identifier.`);
        }
        const { publicKey, privateKey } = generateKeyPairSync('ed25519');
        await writeFile(
          path.resolve(privateKeyPath),
          privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          { flag: 'wx', mode: 0o600 },
        );
        await writeFile(
          path.resolve(publicKeyPath),
          publicKey.export({ type: 'spki', format: 'pem' }).toString(),
          { flag: 'wx', mode: 0o644 },
        );
        io.stdout(
          `Signing key '${keyId}' written. Store ${privateKeyPath} as the ` +
            'CAPABILITY_PACK_CATALOG_SIGNING_KEY secret and keep the file offline with the root, never in this repository.',
        );
        break;
      }
      case 'delegate': {
        // Offline, with the root key: certify that a signing key may sign catalogs
        // until a date. The certificate is public and is committed to the repository.
        const [rootKeyPath, rootKeyId, keyId, publicKeyPath, validDays, outputPath] =
          requireOperands(command, operands, 6);
        const days = Number(validDays);
        if (!Number.isInteger(days) || days < 1 || days > MAX_DELEGATION_DAYS) {
          throw new Error(`Delegation length must be 1 to ${MAX_DELEGATION_DAYS} days.`);
        }
        const validFrom = new Date();
        const validUntil = new Date(validFrom.getTime() + days * 24 * 60 * 60 * 1_000);
        const delegation = issueCatalogDelegation(
          {
            keyId,
            publicKeyPem: await readFile(publicKeyPath, 'utf8'),
            validFrom: validFrom.toISOString(),
            validUntil: validUntil.toISOString(),
          },
          { keyId: rootKeyId, privateKeyPem: await readFile(rootKeyPath, 'utf8') },
        );
        await writeJsonPublic(outputPath, delegation);
        io.stdout(`Delegation for '${keyId}' is valid until ${validUntil.toISOString()}.`);
        break;
      }
      case 'verify-catalog': {
        const [catalogPath, rootKeysPath] = requireOperands(command, operands, 2);
        const roots = TrustedRootKeysSchema.parse(await readJson(rootKeysPath));
        const envelope = verifyCatalogAgainstRoots(await readJson(catalogPath), roots);
        io.stdout(
          `Catalog signed by ${envelope.signature.keyId} verifies; ` +
            `${envelope.catalog.releases.length} release(s), expires ${envelope.catalog.expiresAt}.`,
        );
        break;
      }
      case 'prepare-artifact': {
        const [inputPath, outputPath] = requireOperands(command, operands, 2);
        const input = PreparePackArtifactInputSchema.parse(await readJson(inputPath));
        await writeJsonAtomic(outputPath, await preparePackArtifact(input));
        break;
      }
      case 'register-local': {
        // Dev-only escape hatch: seed the store with a locally built worker so
        // pack-backed features are runnable without publishing a signed catalog.
        // Gated by FRAMEPILOT_DEV_PACK_REGISTRATION=1 inside the registration
        // itself — this CLI never bypasses that gate on the developer's behalf.
        const [inputPath, storeRoot, outputPath] = requireOperands(command, operands, 3);
        const input = await readJson(inputPath);
        const result = await registerLocalCapabilityPack(process.env, input, {
          storeRoot,
        });
        await writeJsonAtomic(outputPath, result);
        io.stdout(`Registered local pack ${result.identityKey}.`);
        break;
      }
      case 'sign-catalog': {
        // An optional fifth operand attaches the delegation certificate for a
        // delegated signing key, so fresh installs can verify it (ADR 0206).
        const [catalogPath, keyPath, keyId, outputPath, delegationPath] = requireOperandRange(
          command,
          operands,
          4,
          5,
        );
        const catalog = CapabilityPackCatalogSchema.parse(await readJson(catalogPath));
        const privateKeyPem = await readFile(keyPath, 'utf8');
        const delegation =
          delegationPath === undefined
            ? undefined
            : CapabilityPackCatalogDelegationSchema.parse(await readJson(delegationPath));
        await writeJsonAtomic(
          outputPath,
          signCatalog(catalog, { keyId, privateKeyPem }, delegation),
        );
        break;
      }
      case 'prepare-release': {
        const [inputPath, outputPath] = requireOperands(command, operands, 2);
        const core = CapabilityPackReleaseCoreSchema.parse(await readJson(inputPath));
        await writeJsonAtomic(outputPath, prepareReleaseForPublication(core));
        break;
      }
      case 'publication-plan': {
        const [catalogPath, outputPath] = requireOperands(command, operands, 2);
        const envelope = SignedCapabilityPackCatalogSchema.parse(await readJson(catalogPath));
        await writeJsonAtomic(outputPath, publicationPlan(envelope));
        break;
      }
      case 'rollback': {
        const [catalogPath, rollbackPath, keyPath, keyId, outputPath, delegationPath] =
          requireOperandRange(command, operands, 5, 6);
        const current = SignedCapabilityPackCatalogSchema.parse(await readJson(catalogPath));
        const rollback = RollbackInputSchema.parse(await readJson(rollbackPath));
        const privateKeyPem = await readFile(keyPath, 'utf8');
        const delegation =
          delegationPath === undefined
            ? undefined
            : CapabilityPackCatalogDelegationSchema.parse(await readJson(delegationPath));
        await writeJsonAtomic(
          outputPath,
          rollbackCatalog(
            current,
            rollback.releaseDigests,
            rollback.generatedAt,
            rollback.expiresAt,
            { keyId, privateKeyPem },
            delegation,
          ),
        );
        break;
      }
      default:
        throw new Error(`Unknown release command: ${command}.`);
    }
    io.stdout(`Capability Pack release command '${command}' completed.`);
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function readJson(filePath: string): Promise<unknown> {
  return JSON.parse(await readFile(path.resolve(filePath), 'utf8')) as unknown;
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const target = path.resolve(filePath);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  await rename(temporary, target);
}

/** Public output (a delegation certificate) is meant to be committed, so it is world-readable. */
async function writeJsonPublic(filePath: string, value: unknown): Promise<void> {
  const target = path.resolve(filePath);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  await rename(temporary, target);
}

function requireOperandRange(
  command: string,
  operands: readonly string[],
  min: 4,
  max: 5,
): [string, string, string, string, string | undefined];
function requireOperandRange(
  command: string,
  operands: readonly string[],
  min: 5,
  max: 6,
): [string, string, string, string, string, string | undefined];
function requireOperandRange(
  command: string,
  operands: readonly string[],
  min: number,
  max: number,
): (string | undefined)[] {
  if (
    operands.length < min ||
    operands.length > max ||
    operands.some((operand) => operand.length === 0)
  ) {
    throw new Error(`Command '${command}' received invalid operands.\n${usage()}`);
  }
  return Array.from({ length: max }, (_, index) => operands[index]);
}

function requireOperands(command: string, operands: readonly string[], count: 2): [string, string];
function requireOperands(
  command: string,
  operands: readonly string[],
  count: 3,
): [string, string, string];
function requireOperands(
  command: string,
  operands: readonly string[],
  count: 4,
): [string, string, string, string];
function requireOperands(
  command: string,
  operands: readonly string[],
  count: 5,
): [string, string, string, string, string];
function requireOperands(
  command: string,
  operands: readonly string[],
  count: 6,
): [string, string, string, string, string, string];
function requireOperands(command: string, operands: readonly string[], count: number): string[] {
  if (operands.length !== count || operands.some((operand) => operand.length === 0)) {
    throw new Error(`Command '${command}' received invalid operands.\n${usage()}`);
  }
  return [...operands];
}

function usage(): string {
  return [
    'Usage: framepilot-pack <command>',
    '  generate-root-key <key-id> <private-key.pem> <trusted-keys.json>',
    '  generate-signing-key <key-id> <private-key.pem> <public-key.pem>',
    '  delegate <root-private-key.pem> <root-key-id> <key-id> <public-key.pem> <days> <delegation.json>',
    '  verify-catalog <signed-catalog.json> <trusted-root-keys.json>',
    '  prepare-artifact <input.json> <output.json>',
    '  register-local <input.json> <store-root> <output-record.json>',
    '      (dev only; requires FRAMEPILOT_DEV_PACK_REGISTRATION=1)',
    '  prepare-release <release-core.json> <release.json>',
    '  sign-catalog <catalog.json> <private-key.pem> <key-id> <output.json> [delegation.json]',
    '  publication-plan <signed-catalog.json> <output.json>',
    '  rollback <signed-catalog.json> <rollback.json> <private-key.pem> <key-id> <output.json> [delegation.json]',
    '',
    'Signing keys are read from files and are never accepted inline or written to output.',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void runReleaseCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
