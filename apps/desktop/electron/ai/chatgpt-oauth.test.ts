import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatGptOAuthService, type ChatGptOAuthOptions } from './chatgpt-oauth.js';

const AUTH_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
const DISCOVERY_URL = 'https://auth.openai.com/.well-known/openid-configuration';
const JWKS_URL = 'https://auth.openai.com/.well-known/jwks.json';
const MODELS_URL = 'https://api.openai.com/v1/models';
const CLIENT_ID = 'oaiapp_framepilot_test';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = keyPair.publicKey.export({ format: 'jwk' });
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function signedIdToken(nonce: string, subject = 'chatgpt-user-1'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key', typ: 'JWT' })).toString(
    'base64url',
  );
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'https://auth.openai.com',
      aud: CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 3_600,
      iat: Math.floor(Date.now() / 1000),
      nonce,
      sub: subject,
      email: 'editor@example.test',
    }),
  ).toString('base64url');
  const signed = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), keyPair.privateKey);
  return `${header}.${payload}.${signed.toString('base64url')}`;
}

function testStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`safe:${value}`),
    decryptString: (value: Buffer) => {
      const decoded = value.toString('utf8');
      if (!decoded.startsWith('safe:')) throw new Error('invalid test ciphertext');
      return decoded.slice('safe:'.length);
    },
  };
}

function createHarness(args: {
  readonly wrongNonce?: boolean;
  readonly accessTokenExpiresInSeconds?: number;
  readonly modelCatalogPayload?: unknown;
  readonly modelCatalogStatus?: number;
  readonly authorize?: (url: string, service: ChatGptOAuthService) => Promise<void>;
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fp-chatgpt-oauth-'));
  directories.push(directory);
  const credentialPath = join(directory, 'credentials.enc');
  const hostIdPath = join(directory, 'host-id');
  let expectedNonce = '';
  let refreshRequests = 0;
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === AUTH_TOKEN_URL) {
      const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
      if (form.get('grant_type') === 'authorization_code') {
        expect(form.get('code_verifier')?.length).toBeGreaterThanOrEqual(43);
        expect(form.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
        expect(form.get('client_id')).toBe(CLIENT_ID);
        expect(form.get('resource')).toBe('https://api.openai.com/v1');
        return response({
          access_token: 'access-one',
          refresh_token: 'refresh-one',
          id_token: signedIdToken(args.wrongNonce ? 'incorrect-nonce' : expectedNonce),
          expires_in: args.accessTokenExpiresInSeconds ?? 1,
          scope: SCOPE,
        });
      }
      if (form.get('grant_type') === 'refresh_token') {
        refreshRequests += 1;
        return response({
          access_token: 'access-two',
          refresh_token: 'refresh-two',
          expires_in: 3_600,
        });
      }
      throw new Error('Unexpected token grant.');
    }
    if (url === DISCOVERY_URL) {
      return response({ issuer: 'https://auth.openai.com', jwks_uri: JWKS_URL });
    }
    if (url === JWKS_URL) {
      return response({ keys: [{ ...publicJwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] });
    }
    if (url === MODELS_URL) {
      return response(args.modelCatalogPayload ?? { models: [] }, args.modelCatalogStatus ?? 200);
    }
    throw new Error(`Unexpected OAuth request: ${url}`);
  });

  const options: ChatGptOAuthOptions = {
    credentialPath,
    hostIdPath,
    safeStorage: testStorage(),
    fetchFn,
    openExternal: async (url) => {
      const parsed = new URL(url);
      expectedNonce = parsed.searchParams.get('nonce') ?? '';
      expect(parsed.origin + parsed.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
      expect(parsed.searchParams.get('client_id')).toBe('dynamic_agent_client');
      expect(parsed.searchParams.get('agent_name_hint')).toBe('FramePilot');
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsed.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct');
      if (args.authorize) {
        await args.authorize(url, service);
        return;
      }
      await finishAuthorization(parsed);
    },
    now: Date.now,
  };

  const service = new ChatGptOAuthService(options);

  async function finishAuthorization(url: URL, badState = false): Promise<Response> {
    const redirectUri = url.searchParams.get('redirect_uri');
    if (redirectUri === null) throw new Error('No callback URL in authorization request.');
    const callback = new URL(redirectUri);
    callback.searchParams.set('code', 'oauth-code');
    callback.searchParams.set('state', badState ? 'wrong-state' : url.searchParams.get('state') ?? '');
    callback.searchParams.set('client_id', CLIENT_ID);
    const result = await fetch(callback);
    await result.text();
    return result;
  }

  return {
    service,
    finishAuthorization,
    credentialPath,
    hostIdPath,
    fetchFn,
    refreshRequests: () => refreshRequests,
  };
}

describe('ChatGptOAuthService', () => {
  it('loads only visible ChatGPT account models and maps their labels without exposing the token', async () => {
    const harness = createHarness({
      accessTokenExpiresInSeconds: 3_600,
      modelCatalogPayload: {
        models: [
          {
            slug: 'gpt-6-luna',
            display_name: 'GPT-6 Luna',
            visibility: 'list',
            supported_reasoning_levels: [
              { effort: 'low' },
              { effort: 'max' },
              // Listed on some accounts, and not a level this app can store.
              { effort: 'ultra' },
            ],
          },
          { slug: 'gpt-6-codex', display_name: 'GPT-6 Codex', visibility: 'list' },
          { slug: 'gpt-internal', display_name: 'Internal', visibility: 'hide' },
          { slug: 'gpt-6-luna', display_name: 'Duplicate', visibility: 'list' },
          { display_name: 'Missing id', visibility: 'list' },
        ],
      },
    });
    await harness.service.login();

    const models = await harness.service.listModels();

    expect(models).toEqual([
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', reasoningEfforts: ['low', 'max'] },
      { id: 'gpt-6-codex', label: 'GPT-6 Codex' },
    ]);
    const catalogCall = harness.fetchFn.mock.calls.find(([url]) => String(url) === MODELS_URL);
    expect(catalogCall).toBeDefined();
    expect(catalogCall?.[1]?.headers).toMatchObject({
      authorization: 'Bearer access-one',
      accept: 'application/json',
      'cache-control': 'no-store',
    });
    expect(JSON.stringify(models)).not.toContain('access-one');
  });

  it('reports an account access error when the ChatGPT catalog rejects the login', async () => {
    const harness = createHarness({
      accessTokenExpiresInSeconds: 3_600,
      modelCatalogStatus: 403,
    });
    await harness.service.login();

    await expect(harness.service.listModels()).rejects.toMatchObject({
      kind: 'auth',
      message: expect.stringMatching(/could not list models/i),
    });
  });

  it('validates the browser callback, encrypts credentials, and refreshes once for concurrent calls', async () => {
    const harness = createHarness({
      authorize: async (url) => {
        const authUrl = new URL(url);
        const wrongState = await harness.finishAuthorization(authUrl, true);
        expect(wrongState.status).toBe(400);
        const accepted = await harness.finishAuthorization(authUrl);
        expect(accepted.status).toBe(200);
      },
    });

    await harness.service.login();

    expect(harness.service.hasCredentials()).toBe(true);
    expect(existsSync(harness.hostIdPath)).toBe(true);
    const encrypted = readFileSync(harness.credentialPath, 'utf8');
    expect(encrypted).not.toContain('access-one');
    expect(encrypted).not.toContain('refresh-one');

    const [first, second] = await Promise.all([
      harness.service.accessToken(),
      harness.service.accessToken(),
    ]);
    expect(first).toBe('access-two');
    expect(second).toBe('access-two');
    expect(harness.refreshRequests()).toBe(1);
    expect(readFileSync(harness.credentialPath, 'utf8')).not.toContain('refresh-two');

    harness.service.logout();
    expect(harness.service.hasCredentials()).toBe(false);
    expect(existsSync(harness.credentialPath)).toBe(false);
    expect(existsSync(harness.hostIdPath)).toBe(true);
    await expect(harness.service.accessToken()).rejects.toMatchObject({ kind: 'auth' });
  });

  it('does not persist a credential when the ID token nonce is invalid', async () => {
    const harness = createHarness({ wrongNonce: true });
    await expect(harness.service.login()).rejects.toThrow(/nonce did not match/i);
    expect(harness.service.hasCredentials()).toBe(false);
  });

  it('cancels the loopback authorization and leaves existing state untouched', async () => {
    let service: ChatGptOAuthService | null = null;
    const harness = createHarness({
      authorize: async () => {
        service?.cancelLogin();
      },
    });
    service = harness.service;
    await expect(harness.service.login()).rejects.toThrow(/canceled/i);
    expect(harness.service.hasCredentials()).toBe(false);
  });
});
