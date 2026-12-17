/**
 * OS-backed encryption-at-rest for the secrets the desktop host stores on disk.
 *
 * One port, two consumers: the license record (`license/license-store.ts`) and the AI provider
 * credentials (`ai/ai-config.ts`). Both files sit in the app data dir, both hold something a
 * user would mind losing, and both are read by the main process only — so they share an
 * adapter rather than each growing their own. In the packaged app the adapter wraps Electron
 * `safeStorage`, which binds the ciphertext to the OS user (Keychain on macOS, DPAPI on
 * Windows, the Secret Service / kwallet on Linux); in tests and off-Electron it is the
 * {@link PLAINTEXT_CRYPTO} identity.
 *
 * `safeStorage` is deliberately NOT imported here: this module stays free of `electron` so
 * every consumer remains unit-testable against a temp file, and `main.ts` builds the one real
 * adapter.
 */

/** OS-backed encryption adapter. */
export interface SecretCrypto {
  /** Whether OS-backed encryption is actually usable on this machine. */
  available(): boolean;
  /** Encrypt a UTF-8 string to a storable token (base64). */
  encrypt(plain: string): string;
  /** Decrypt a token from {@link encrypt}; throws if it isn't valid ciphertext. */
  decrypt(token: string): string;
}

/**
 * Identity adapter: encryption disabled (legacy plaintext).
 *
 * This is the honest answer on a Linux box with no keyring, and the default in tests. A store
 * that refused to work without encryption would lock such a user out of their own settings.
 */
export const PLAINTEXT_CRYPTO: SecretCrypto = {
  available: () => false,
  encrypt: (plain) => plain,
  decrypt: (token) => token,
};

/** On-disk envelope for one encrypted value. `enc` is the ciphertext; `v` allows a later format. */
export interface SecretEnvelope {
  readonly v: 1;
  readonly enc: string;
}

/** True when `value` is a {@link SecretEnvelope} rather than a legacy plaintext string. */
export function isSecretEnvelope(value: unknown): value is SecretEnvelope {
  return typeof (value as SecretEnvelope | null)?.enc === 'string';
}
