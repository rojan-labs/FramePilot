/**
 * Desktop Sign in with ChatGPT for OpenAI Codex-family models.
 *
 * The OAuth callback listener binds only to IPv4 loopback and uses state + PKCE. Tokens
 * are encrypted with Electron safeStorage before they touch disk; this module never sends
 * credentials over IPC or logs them. OAuth endpoints and scopes follow OpenAI's public
 * Sign in with ChatGPT open-source client flow.
 */
import {
  createPublicKey,
  createHash,
  randomBytes,
  randomUUID,
  verify,
  type JsonWebKey,
} from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { createLogger, knownReasoningEfforts } from '@framepilot/shared-types';
import type { AiModelOption } from '@framepilot/shared-types';
import { ProviderError } from '@framepilot/ai-sdk';

const AUTHORIZATION_ENDPOINT = 'https://auth.openai.com/api/accounts/authorize';
const TOKEN_ENDPOINT = 'https://auth.openai.com/api/accounts/oauth/token';
const OIDC_DISCOVERY_URL = 'https://auth.openai.com/.well-known/openid-configuration';
const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const MODELS_ENDPOINT = `${RESOURCE}/models`;
const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
const CALLBACK_PATH = '/auth/callback';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const EXPIRY_SKEW_MS = 60 * 1000;
const REQUIRED_SCOPES = ['chatgpt.tokens.use.direct', 'offline_access', 'resource.invoke'] as const;
const log = createLogger('desktop:chatgpt-oauth');

export interface SafeStoragePort {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface OAuthCredentialRecord {
  readonly clientId: string;
  readonly subject: string;
  readonly email?: string;
  readonly idToken: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly scopes: readonly string[];
}

interface TokenResponse {
  readonly access_token?: unknown;
  readonly refresh_token?: unknown;
  readonly id_token?: unknown;
  readonly token_type?: unknown;
  readonly expires_in?: unknown;
  readonly scope?: unknown;
  readonly error?: unknown;
}

interface OidcMetadata {
  readonly issuer?: unknown;
  readonly jwks_uri?: unknown;
}

interface JsonWebKeySet {
  readonly keys?: unknown;
}

interface IdTokenClaims {
  readonly aud?: unknown;
  readonly iss?: unknown;
  readonly exp?: unknown;
  readonly iat?: unknown;
  readonly nonce?: unknown;
  readonly sub?: unknown;
  readonly email?: unknown;
}

export interface ChatGptOAuthOptions {
  readonly credentialPath: string;
  readonly hostIdPath: string;
  readonly safeStorage: SafeStoragePort;
  readonly fetchFn?: typeof fetch;
  readonly openExternal: (url: string) => Promise<void>;
  readonly now?: () => number;
}

interface PendingLogin {
  readonly server: Server;
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly existing: OAuthCredentialRecord | null;
  readonly completion: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  timeout: NodeJS.Timeout | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function base64Url(value: Buffer): string {
  return value.toString('base64url');
}

function randomUrlToken(bytes = 32): string {
  return base64Url(randomBytes(bytes));
}

function oauthError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(String(error));
}

function requiredString(value: unknown, description: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`ChatGPT sign-in did not return ${description}.`);
  }
  return value;
}

function decodeJwtPart(value: string): Record<string, unknown> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
  } catch {
    throw new Error('ChatGPT returned an invalid ID token.');
  }
  if (!isObject(decoded)) throw new Error('ChatGPT returned an invalid ID token.');
  return decoded;
}

function parseStoredCredential(value: string): OAuthCredentialRecord {
  const parsed: unknown = JSON.parse(value);
  if (!isObject(parsed) || !Array.isArray(parsed['scopes'])) {
    throw new Error('Saved ChatGPT credentials are invalid. Sign in again.');
  }
  return {
    clientId: requiredString(parsed['clientId'], 'a client id'),
    subject: requiredString(parsed['subject'], 'an account identity'),
    idToken: requiredString(parsed['idToken'], 'an ID token'),
    accessToken: requiredString(parsed['accessToken'], 'an access token'),
    refreshToken: requiredString(parsed['refreshToken'], 'a refresh token'),
    expiresAt: typeof parsed['expiresAt'] === 'number' ? parsed['expiresAt'] : 0,
    scopes: parsed['scopes'].filter((scope): scope is string => typeof scope === 'string'),
    ...(typeof parsed['email'] === 'string' ? { email: parsed['email'] } : {}),
  };
}

function scopeList(value: unknown): string[] {
  return typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
}

function sendCallbackResponse(
  response: ServerResponse,
  status: number,
  message: string,
): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    'cache-control': 'no-store',
    connection: 'close',
    'content-type': 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
  });
  response.end(message);
}

/** Main-process OAuth/token authority for one saved ChatGPT account. */
export class ChatGptOAuthService {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private pending: PendingLogin | null = null;
  private refreshFlight: Promise<string> | null = null;
  private credentialGeneration = 0;

  public constructor(private readonly options: ChatGptOAuthOptions) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
  }

  /** Presence only: opening Settings does not decrypt credentials or prompt the OS. */
  public hasCredentials(): boolean {
    return this.options.safeStorage.isEncryptionAvailable() && existsSync(this.options.credentialPath);
  }

  /** Fetch the current ChatGPT account's displayable Codex models in the trusted host. */
  public async listModels(): Promise<readonly AiModelOption[]> {
    const accessToken = await this.accessToken();
    log.action('ChatGPT model catalog requested');

    let response: Response;
    try {
      response = await this.fetchFn(MODELS_ENDPOINT, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: 'application/json',
          'cache-control': 'no-store',
        },
      });
    } catch {
      throw new ProviderError(
        'Could not reach ChatGPT to load models. Check your connection and try again.',
        'network',
      );
    }
    if (!response.ok) {
      const kind = response.status === 401 || response.status === 403 ? 'auth' : 'server';
      log.warn('ChatGPT model catalog request failed', { status: response.status });
      throw new ProviderError(
        kind === 'auth'
          ? 'ChatGPT could not list models for this login. Reconnect your account and try again.'
          : 'ChatGPT could not load models right now. Try again in a moment.',
        kind,
      );
    }

    let payload: unknown;
    try {
      payload = JSON.parse(await response.text()) as unknown;
    } catch {
      throw new ProviderError(
        'ChatGPT returned an invalid model list. Try refreshing it.',
        'bad_request',
      );
    }
    if (!isObject(payload) || !Array.isArray(payload['models'])) {
      throw new ProviderError(
        'ChatGPT returned an invalid model list. Try refreshing it.',
        'bad_request',
      );
    }

    const seen = new Set<string>();
    const options: AiModelOption[] = [];
    for (const row of payload['models']) {
      if (!isObject(row) || row['visibility'] !== 'list') continue;
      const id = typeof row['slug'] === 'string' ? row['slug'].trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = typeof row['display_name'] === 'string' ? row['display_name'].trim() : '';
      const levels = row['supported_reasoning_levels'];
      options.push({
        id,
        label: label || id,
        ...(Array.isArray(levels)
          ? {
              reasoningEfforts: knownReasoningEfforts(
                levels.map((level: unknown) => (isObject(level) ? level['effort'] : undefined)),
              ),
            }
          : {}),
      });
    }
    if (options.length === 0) {
      throw new ProviderError(
        'This ChatGPT account did not return any selectable models.',
        'bad_request',
      );
    }
    log.action('ChatGPT model catalog loaded', { modelCount: options.length });
    return options;
  }

  /** Start the system-browser authorization flow and resolve only after credentials validate. */
  public async login(): Promise<void> {
    if (this.pending !== null) throw new Error('ChatGPT sign-in is already in progress.');
    if (!this.options.safeStorage.isEncryptionAvailable()) {
      throw new Error('This device cannot securely store ChatGPT credentials.');
    }

    const existing = this.loadCredentialOrNull();
    const state = randomUrlToken();
    const nonce = randomUrlToken();
    const verifier = randomUrlToken(48);
    const challenge = base64Url(createHash('sha256').update(verifier).digest());
    const hostId = this.readOrCreateHostId();

    const server = createServer((request, response) => {
      void this.handleCallback(request, response);
    });
    server.maxConnections = 1;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      server.close();
      throw new Error('Could not start the ChatGPT sign-in callback.');
    }
    const redirectUri = `http://127.0.0.1:${String(address.port)}${CALLBACK_PATH}`;
    log.action('ChatGPT sign-in started');

    let resolveCompletion!: () => void;
    let rejectCompletion!: (error: Error) => void;
    const completion = new Promise<void>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    // Callback failures can arrive before `openExternal` resolves. Attach a rejection
    // handler now so Node does not report the still-awaited login as unhandled.
    void completion.catch(() => undefined);
    const pending: PendingLogin = {
      server,
      state,
      nonce,
      verifier,
      redirectUri,
      existing,
      completion,
      resolve: resolveCompletion,
      reject: rejectCompletion,
      timeout: null,
    };
    this.pending = pending;
    pending.timeout = setTimeout(
      () => this.finishPending(pending, new Error('ChatGPT sign-in timed out. Try again.')),
      LOGIN_TIMEOUT_MS,
    );
    pending.timeout.unref?.();

    try {
      await this.options.openExternal(
        this.authorizationUrl({
          clientId: existing?.clientId ?? DYNAMIC_CLIENT_ID,
          redirectUri,
          state,
          nonce,
          challenge,
          hostId,
          ...(existing ? { idTokenHint: existing.idToken } : {}),
        }),
      );
      await completion;
    } catch (error) {
      this.finishPending(pending, oauthError(error));
      throw oauthError(error);
    }
  }

  /** Cancel the pending browser authorization without changing existing credentials. */
  public cancelLogin(): void {
    const pending = this.pending;
    if (pending) {
      log.action('ChatGPT sign-in canceled');
      this.finishPending(pending, new Error('ChatGPT sign-in was canceled.'));
    }
  }

  /** Remove encrypted credentials while keeping this app installation's stable host id. */
  public logout(): void {
    this.credentialGeneration += 1;
    this.cancelLogin();
    rmSync(this.options.credentialPath, { force: true });
    log.action('ChatGPT login disconnected');
  }

  /** Return a current token, refreshing once for concurrent provider calls if needed. */
  public async accessToken(): Promise<string> {
    const credential = this.loadCredentialOrNull();
    if (credential === null) {
      throw new ProviderError(
        'Sign in to ChatGPT in Settings → AI before using Codex models.',
        'auth',
      );
    }
    if (credential.expiresAt > this.now() + EXPIRY_SKEW_MS) return credential.accessToken;
    const generation = this.credentialGeneration;
    this.refreshFlight ??= this.refreshCredential(credential, generation)
      .catch((error: unknown) => {
        if (error instanceof ProviderError) throw error;
        const message = error instanceof Error ? error.message : 'ChatGPT login could not be refreshed.';
        const kind = /could not reach|connection/i.test(message)
          ? 'network'
          : /\b5\d\d\b/.test(message)
            ? 'server'
            : 'auth';
        log.warn('ChatGPT token refresh failed', { kind });
        throw new ProviderError(message, kind);
      })
      .finally(() => {
        this.refreshFlight = null;
      });
    return this.refreshFlight;
  }

  private authorizationUrl(args: {
    readonly clientId: string;
    readonly redirectUri: string;
    readonly state: string;
    readonly nonce: string;
    readonly challenge: string;
    readonly hostId: string;
    readonly idTokenHint?: string;
  }): string {
    const url = new URL(AUTHORIZATION_ENDPOINT);
    const params = url.searchParams;
    params.set('client_id', args.clientId);
    params.set('response_type', 'code');
    params.set('redirect_uri', args.redirectUri);
    params.set('scope', 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct');
    params.set('resource', RESOURCE);
    params.set('state', args.state);
    params.set('nonce', args.nonce);
    params.set('code_challenge_method', 'S256');
    params.set('code_challenge', args.challenge);
    params.set('ext_agent_host_id', args.hostId);
    if (args.clientId === DYNAMIC_CLIENT_ID) params.set('agent_name_hint', 'FramePilot');
    if (args.idTokenHint) params.set('id_token_hint', args.idTokenHint);
    return url.toString();
  }

  private async handleCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const pending = this.pending;
    if (!pending) {
      sendCallbackResponse(response, 410, 'This sign-in attempt is no longer active.');
      return;
    }
    if (request.method !== 'GET') {
      sendCallbackResponse(response, 405, 'Unsupported callback method.');
      return;
    }
    let callback: URL;
    try {
      callback = new URL(request.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendCallbackResponse(response, 400, 'Invalid sign-in callback.');
      return;
    }
    if (callback.pathname !== CALLBACK_PATH) {
      sendCallbackResponse(response, 404, 'Not found.');
      return;
    }
    if (callback.searchParams.get('state') !== pending.state) {
      sendCallbackResponse(response, 400, 'Sign-in state did not match. Return to FramePilot and try again.');
      return;
    }
    const oauthErrorCode = callback.searchParams.get('error');
    if (oauthErrorCode) {
      const error =
        oauthErrorCode === 'access_denied'
          ? new Error('ChatGPT sign-in was canceled. Try again when you are ready.')
          : new Error('ChatGPT sign-in could not be authorized. Check the account permission and try again.');
      sendCallbackResponse(response, 400, error.message);
      this.finishPending(pending, error, response);
      return;
    }
    const code = callback.searchParams.get('code');
    if (!code) {
      sendCallbackResponse(response, 400, 'ChatGPT did not return an authorization code.');
      this.finishPending(
        pending,
        new Error('ChatGPT did not return an authorization code.'),
        response,
      );
      return;
    }

    try {
      const callbackClientId = callback.searchParams.get('client_id');
      if (pending.existing && callbackClientId && callbackClientId !== pending.existing.clientId) {
        throw new Error('ChatGPT returned a different account registration. Sign out and try again.');
      }
      const clientId = pending.existing?.clientId ?? callbackClientId;
      if (!clientId || clientId === DYNAMIC_CLIENT_ID) {
        throw new Error('ChatGPT sign-in did not finish registering this app. Try again.');
      }
      const token = await this.exchangeAuthorizationCode({
        code,
        clientId,
        verifier: pending.verifier,
        redirectUri: pending.redirectUri,
      });
      const validated = await this.validateIdToken(token.idToken, clientId, pending.nonce);
      if (this.pending !== pending) throw new Error('ChatGPT sign-in was canceled.');
      if (pending.existing && validated.subject !== pending.existing.subject) {
        throw new Error('The selected ChatGPT account changed. Sign out before connecting another account.');
      }
      const scopes = scopeList(token.scope);
      this.assertRequiredScopes(scopes);
      const credential: OAuthCredentialRecord = {
        clientId,
        subject: validated.subject,
        idToken: token.idToken,
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: this.now() + token.expiresIn * 1000,
        scopes,
        ...(validated.email ? { email: validated.email } : {}),
      };
      this.saveCredential(credential);
      sendCallbackResponse(response, 200, 'ChatGPT connected. You can return to FramePilot.');
      log.action('ChatGPT login connected');
      this.finishPending(pending, undefined, response);
    } catch (error) {
      const safeError = oauthError(error);
      sendCallbackResponse(response, 400, safeError.message);
      this.finishPending(pending, safeError, response);
    }
  }

  private async exchangeAuthorizationCode(args: {
    readonly code: string;
    readonly clientId: string;
    readonly verifier: string;
    readonly redirectUri: string;
  }): Promise<{ accessToken: string; refreshToken: string; idToken: string; expiresIn: number; scope: string }> {
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: args.code,
      code_verifier: args.verifier,
      redirect_uri: args.redirectUri,
      client_id: args.clientId,
      resource: RESOURCE,
    });
    const payload = await this.postTokenForm(form);
    const expiresIn = payload['expires_in'];
    if (typeof expiresIn !== 'number' || expiresIn <= 0) {
      throw new Error('ChatGPT returned an invalid token expiration.');
    }
    return {
      accessToken: requiredString(payload['access_token'], 'an access token'),
      refreshToken: requiredString(payload['refresh_token'], 'a refresh token'),
      idToken: requiredString(payload['id_token'], 'an ID token'),
      expiresIn,
      scope: requiredString(payload['scope'], 'the granted permissions'),
    };
  }

  private async postTokenForm(form: URLSearchParams): Promise<TokenResponse> {
    let response: Response;
    try {
      response = await this.fetchFn(TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
    } catch {
      throw new Error('Could not reach ChatGPT to finish sign-in. Check your connection and retry.');
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`ChatGPT token request returned an invalid response (${String(response.status)}).`);
    }
    if (!response.ok) {
      const error = isObject(payload) && typeof payload['error'] === 'string' ? payload['error'] : '';
      throw new Error(
        error === 'invalid_grant'
          ? 'ChatGPT sign-in expired before it finished. Start a new sign-in.'
          : `ChatGPT token request failed (${String(response.status)}).`,
      );
    }
    if (!isObject(payload)) throw new Error('ChatGPT returned an invalid token response.');
    return payload as TokenResponse;
  }

  private async refreshCredential(
    current: OAuthCredentialRecord,
    generation: number,
  ): Promise<string> {
    log.action('ChatGPT token refresh started');
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: current.refreshToken,
      client_id: current.clientId,
      resource: RESOURCE,
    });
    const payload = await this.postTokenForm(form);
    const accessToken = requiredString(payload['access_token'], 'a refreshed access token');
    const refreshToken =
      typeof payload['refresh_token'] === 'string' && payload['refresh_token'] !== ''
        ? payload['refresh_token']
        : current.refreshToken;
    const expiresIn = typeof payload['expires_in'] === 'number' ? payload['expires_in'] : 3600;
    if (expiresIn <= 0) throw new Error('ChatGPT returned an invalid token expiration.');
    const scopes = typeof payload['scope'] === 'string' ? scopeList(payload['scope']) : [...current.scopes];
    this.assertRequiredScopes(scopes);
    let idToken = current.idToken;
    if (typeof payload['id_token'] === 'string' && payload['id_token'] !== '') {
      const validated = await this.validateIdToken(payload['id_token'], current.clientId);
      if (validated.subject !== current.subject) {
        this.logout();
        throw new ProviderError('The ChatGPT account changed. Sign in again in Settings → AI.', 'auth');
      }
      idToken = payload['id_token'];
    }
    if (generation !== this.credentialGeneration) {
      throw new ProviderError('The ChatGPT login was disconnected. Sign in again in Settings → AI.', 'auth');
    }
    const next: OAuthCredentialRecord = {
      ...current,
      idToken,
      accessToken,
      refreshToken,
      expiresAt: this.now() + expiresIn * 1000,
      scopes,
    };
    this.saveCredential(next);
    log.action('ChatGPT token refresh completed');
    return accessToken;
  }

  private async validateIdToken(
    idToken: string,
    clientId: string,
    expectedNonce?: string,
  ): Promise<{ subject: string; email?: string }> {
    const segments = idToken.split('.');
    if (segments.length !== 3) throw new Error('ChatGPT returned an invalid ID token.');
    const header = decodeJwtPart(segments[0] ?? '');
    const claims = decodeJwtPart(segments[1] ?? '') as IdTokenClaims;
    if (header['alg'] !== 'RS256' || typeof header['kid'] !== 'string') {
      throw new Error('ChatGPT returned an ID token with an unsupported signature.');
    }
    if (claims.iss !== ISSUER || typeof claims.exp !== 'number' || claims.exp * 1000 <= this.now()) {
      throw new Error('ChatGPT returned an expired or untrusted ID token.');
    }
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(clientId)) throw new Error('ChatGPT ID token audience did not match this app.');
    if (expectedNonce !== undefined && claims.nonce !== expectedNonce) {
      throw new Error('ChatGPT ID token nonce did not match this sign-in attempt.');
    }
    if (typeof claims.iat === 'number' && claims.iat * 1000 > this.now() + 5 * 60 * 1000) {
      throw new Error('ChatGPT returned an ID token from the future.');
    }

    const discovery = await this.jsonFrom<OidcMetadata>(OIDC_DISCOVERY_URL);
    if (discovery['issuer'] !== ISSUER || typeof discovery['jwks_uri'] !== 'string') {
      throw new Error('Could not verify ChatGPT sign-in metadata.');
    }
    const jwksUrl = new URL(discovery['jwks_uri']);
    if (jwksUrl.protocol !== 'https:' || jwksUrl.hostname !== 'auth.openai.com') {
      throw new Error('ChatGPT sign-in metadata used an untrusted signing-key host.');
    }
    const jwks = await this.jsonFrom<JsonWebKeySet>(jwksUrl.toString());
    if (!Array.isArray(jwks['keys'])) throw new Error('ChatGPT signing keys were unavailable.');
    const jwk = jwks['keys'].find(
        (candidate): candidate is JsonWebKey & { kid: string } =>
          isObject(candidate) &&
          candidate['kid'] === header['kid'] &&
          candidate['kty'] === 'RSA' &&
          typeof candidate['n'] === 'string' &&
          typeof candidate['e'] === 'string',
    );
    if (!jwk) throw new Error('ChatGPT ID token signing key was not recognized.');
    const signatureValid = verify(
      'RSA-SHA256',
      Buffer.from(`${segments[0]}.${segments[1]}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(segments[2] ?? '', 'base64url'),
    );
    if (!signatureValid) throw new Error('ChatGPT ID token signature could not be verified.');
    const subject = requiredString(claims.sub, 'an account identity');
    return {
      subject,
      ...(typeof claims.email === 'string' ? { email: claims.email } : {}),
    };
  }

  private async jsonFrom<T>(url: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(url, { headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      return (await response.json()) as T;
    } catch {
      throw new Error('Could not verify ChatGPT sign-in. Check your connection and try again.');
    }
  }

  private assertRequiredScopes(scopes: readonly string[]): void {
    const missing = REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope));
    if (missing.length > 0) {
      throw new Error('ChatGPT plan access was not granted. Sign in again and approve the requested access.');
    }
  }

  private loadCredentialOrNull(): OAuthCredentialRecord | null {
    if (!existsSync(this.options.credentialPath)) return null;
    if (!this.options.safeStorage.isEncryptionAvailable()) {
      throw new Error('This device cannot decrypt ChatGPT credentials.');
    }
    try {
      const encrypted = readFileSync(this.options.credentialPath, 'utf8');
      const decrypted = this.options.safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
      return parseStoredCredential(decrypted);
    } catch {
      throw new Error('Saved ChatGPT credentials could not be opened. Sign out and connect again.');
    }
  }

  private saveCredential(credential: OAuthCredentialRecord): void {
    mkdirSync(dirname(this.options.credentialPath), { recursive: true });
    const encrypted = this.options.safeStorage.encryptString(JSON.stringify(credential)).toString('base64');
    const temporaryPath = `${this.options.credentialPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporaryPath, encrypted, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporaryPath, this.options.credentialPath);
    } catch (error) {
      rmSync(temporaryPath, { force: true });
      throw error;
    }
  }

  private readOrCreateHostId(): string {
    try {
      const existing = readFileSync(this.options.hostIdPath, 'utf8').trim();
      if (/^urn:uuid:[0-9a-f-]{36}$/i.test(existing)) return existing;
    } catch {
      // First sign-in creates the stable host id below.
    }
    const hostId = `urn:uuid:${randomUUID()}`;
    mkdirSync(dirname(this.options.hostIdPath), { recursive: true });
    writeFileSync(this.options.hostIdPath, hostId, { encoding: 'utf8', mode: 0o600 });
    return hostId;
  }

  private finishPending(
    pending: PendingLogin,
    error?: Error,
    callbackResponse?: ServerResponse,
  ): void {
    if (this.pending !== pending) return;
    this.pending = null;
    if (pending.timeout !== null) clearTimeout(pending.timeout);
    if (callbackResponse && !callbackResponse.writableFinished) {
      callbackResponse.once('finish', () => pending.server.close());
    } else {
      pending.server.close();
    }
    if (error) pending.reject(error);
    else pending.resolve();
  }
}
