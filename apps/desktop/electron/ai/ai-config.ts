/**
 * AI configuration store — plaintext `ai-config.json` in the app data dir.
 *
 * The renderer may emit model/base-URL updates at text-input frequency. The desktop
 * host therefore keeps one validated in-memory snapshot for the process lifetime and
 * settles text-only persistence into one write per burst. Provider resolution and the
 * renderer-safe projection never reopen the file after hydration. A synchronous exit
 * flush closes the small settle window without making ordinary keystrokes touch disk.
 *
 * Environment variables remain fallbacks only: file-saved values win. Chat API keys
 * stay write-only across IPC; the renderer receives only ready/model/base-URL metadata.
 *
 * No `electron` import — the store takes a file path and remains unit-testable without
 * an Electron runtime.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  isAsrProviderName,
  resolveProviderConfig,
  resolveTierProviderConfigs,
  type ModelTier,
  type ProviderConfig,
  type FetchLike,
} from '@framepilot/ai-sdk';
import { createLogger } from '@framepilot/shared-types';
import type { AiLoginProviderName, AiReasoningEffort } from '@framepilot/shared-types';
import type {
  AiConfig,
  AiConfigUpdate,
  AiProviderInfo,
  AiProviderName,
  AsrProviderName,
} from '../ipc/contract.js';

const log = createLogger('desktop:ai-config');

/** Text inputs can update on every keypress; persist only after the edit burst settles. */
export const AI_CONFIG_TEXT_SETTLE_MS = 300;

interface ProviderEntry {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  reasoningEffort?: AiReasoningEffort;
}

const LOGIN_REASONING_PROVIDERS: readonly AiLoginProviderName[] = [
  'claude-agent-sdk',
  'openai-codex',
];

function isReasoningEffort(value: unknown): value is AiReasoningEffort {
  return value === 'low' || value === 'medium' || value === 'high';
}

/** Runtime-only ChatGPT auth seam. Credentials remain owned by the encrypted host service. */
export interface OpenAiCodexAuthPort {
  hasCredentials(): boolean;
  accessToken(): Promise<string>;
  readonly fetchFn?: FetchLike;
}

interface StoredConfig {
  activeProvider: AiProviderName;
  anthropic: ProviderEntry;
  'claude-agent-sdk': ProviderEntry;
  'openai-codex': ProviderEntry;
  nvidia: ProviderEntry;
  openrouter: ProviderEntry;
  'vercel-gateway': ProviderEntry;
  groq: ProviderEntry;
  google: ProviderEntry;
  ollama: ProviderEntry;
  deepseek: ProviderEntry;
  'openai-compatible': ProviderEntry;
  nvidiaEmbeddings?: string;
  twelveLabs?: string;
  visualCaptionProvider?: AiProviderName;
  asrApiKey?: string;
  asrProvider?: AsrProviderName;
  asrModel?: string;
  /**
   * Pexels stock-media key. Write-only: it is read by `resolvePexelsApiKey()` in
   * this process and never reaches `toAiConfig()`, unlike `twelveLabs`/`asrApiKey`
   * which the renderer forwards onward and therefore must be able to see.
   */
  pexelsApiKey?: string;
}

const REAL_PROVIDERS: readonly Exclude<AiProviderName, 'mock'>[] = [
  'anthropic',
  'claude-agent-sdk',
  'openai-codex',
  'nvidia',
  'openrouter',
  'vercel-gateway',
  'groq',
  'google',
  'ollama',
  'deepseek',
  'openai-compatible',
];

const KEYLESS_PROVIDERS: ReadonlySet<AiProviderName> = new Set<AiProviderName>([
  'ollama',
  'openai-compatible',
  // Its credential is the user's Claude Code login, held in the OS keychain — there is no
  // key to save and no field to fill. Readiness is therefore optimistic, exactly as it is
  // for `ollama`: we report ready and let the first call say what is actually wrong. That
  // is why the provider's auth error names `claude login` instead of pointing at a
  // Settings field that does not exist for it. A real login probe is deliberately not
  // done here — reading the keychain to answer a settings dialog would trigger an OS
  // permission prompt on a screen the user only opened to look around.
  'claude-agent-sdk',
]);

const LOGIN_PROVIDERS: ReadonlySet<AiProviderName> = new Set<AiProviderName>([
  'openai-codex',
]);

const URL_REQUIRED_PROVIDERS: ReadonlySet<AiProviderName> = new Set<AiProviderName>([
  'openai-compatible',
]);

const PROVIDER_NAMES: ReadonlySet<string> = new Set<AiProviderName>([...REAL_PROVIDERS, 'mock']);

const PROVIDER_META: Record<AiProviderName, { label: string; defaultModel: string }> = {
  anthropic: { label: 'Claude (Anthropic)', defaultModel: 'claude-opus-4-8' },
  'claude-agent-sdk': { label: 'Claude (your Claude Code login)', defaultModel: 'claude-sonnet-5' },
  'openai-codex': { label: 'Codex (your ChatGPT login)', defaultModel: 'gpt-6-luna' },
  nvidia: { label: 'NVIDIA NIM', defaultModel: 'meta/llama-3.1-70b-instruct' },
  openrouter: { label: 'OpenRouter', defaultModel: 'openai/gpt-4o-mini' },
  'vercel-gateway': { label: 'Vercel AI Gateway', defaultModel: 'anthropic/claude-sonnet-4.6' },
  groq: { label: 'Groq', defaultModel: 'llama-3.3-70b-versatile' },
  google: { label: 'Google (Gemini)', defaultModel: 'gemini-2.5-flash' },
  ollama: { label: 'Ollama (local)', defaultModel: 'llama3.2' },
  deepseek: { label: 'DeepSeek', defaultModel: 'deepseek-chat' },
  'openai-compatible': { label: 'OpenAI-compatible server', defaultModel: 'gpt-4o-mini' },
  mock: { label: 'Offline mock', defaultModel: 'mock' },
};

const emptyStored = (): StoredConfig => ({
  activeProvider: 'nvidia',
  anthropic: {},
  'claude-agent-sdk': {},
  'openai-codex': {},
  nvidia: {},
  openrouter: {},
  'vercel-gateway': {},
  groq: {},
  google: {},
  ollama: {},
  deepseek: {},
  'openai-compatible': {},
});

const isProviderName = (value: unknown): value is AiProviderName =>
  typeof value === 'string' && PROVIDER_NAMES.has(value);

function readEntry(value: unknown): ProviderEntry {
  if (typeof value !== 'object' || value === null) return {};
  const record = value as Record<string, unknown>;
  const entry: ProviderEntry = {};
  if (typeof record['apiKey'] === 'string') entry.apiKey = record['apiKey'];
  if (typeof record['model'] === 'string') entry.model = record['model'];
  if (typeof record['baseUrl'] === 'string') entry.baseUrl = record['baseUrl'];
  if (isReasoningEffort(record['reasoningEffort']))
    entry.reasoningEffort = record['reasoningEffort'];
  return entry;
}

function readCodexEntry(value: unknown): ProviderEntry {
  const entry = readEntry(value);
  // OAuth access is exclusively managed by ChatGptOAuthService, never plaintext config.
  delete entry.apiKey;
  return entry;
}

function parseStored(raw: string): StoredConfig {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const active = parsed['activeProvider'];
  return {
    activeProvider:
      typeof active === 'string' && PROVIDER_NAMES.has(active)
        ? (active as AiProviderName)
        : 'nvidia',
    anthropic: readEntry(parsed['anthropic']),
    'claude-agent-sdk': readEntry(parsed['claude-agent-sdk']),
    'openai-codex': readCodexEntry(parsed['openai-codex']),
    nvidia: readEntry(parsed['nvidia']),
    openrouter: readEntry(parsed['openrouter']),
    'vercel-gateway': readEntry(parsed['vercel-gateway']),
    groq: readEntry(parsed['groq']),
    google: readEntry(parsed['google']),
    ollama: readEntry(parsed['ollama']),
    deepseek: readEntry(parsed['deepseek']),
    'openai-compatible': readEntry(parsed['openai-compatible']),
    ...(typeof parsed['nvidiaEmbeddings'] === 'string' && parsed['nvidiaEmbeddings'] !== ''
      ? { nvidiaEmbeddings: parsed['nvidiaEmbeddings'] }
      : {}),
    ...(typeof parsed['twelveLabs'] === 'string' && parsed['twelveLabs'] !== ''
      ? { twelveLabs: parsed['twelveLabs'] }
      : {}),
    // `embeddingsAutoIndex` is deliberately NOT read. It was a toggle over whether to
    // warm imported media, it stopped being consulted when preparation became automatic,
    // and it is gone with the key gate (ADR 0175). An existing file may still carry it;
    // dropping it here is the migration — the next write of this config emits it no more.
    ...(isProviderName(parsed['visualCaptionProvider'])
      ? { visualCaptionProvider: parsed['visualCaptionProvider'] }
      : {}),
    ...(typeof parsed['asrApiKey'] === 'string' && parsed['asrApiKey'] !== ''
      ? { asrApiKey: parsed['asrApiKey'] }
      : {}),
    ...(typeof parsed['asrProvider'] === 'string' && isAsrProviderName(parsed['asrProvider'])
      ? { asrProvider: parsed['asrProvider'] }
      : {}),
    ...(typeof parsed['asrModel'] === 'string' && parsed['asrModel'] !== ''
      ? { asrModel: parsed['asrModel'] }
      : {}),
    ...(typeof parsed['pexelsApiKey'] === 'string' && parsed['pexelsApiKey'] !== ''
      ? { pexelsApiKey: parsed['pexelsApiKey'] }
      : {}),
  };
}

function cloneEntry(entry: ProviderEntry): ProviderEntry {
  return {
    ...(entry.apiKey === undefined ? {} : { apiKey: entry.apiKey }),
    ...(entry.model === undefined ? {} : { model: entry.model }),
    ...(entry.baseUrl === undefined ? {} : { baseUrl: entry.baseUrl }),
    ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
  };
}

function cloneStored(config: StoredConfig): StoredConfig {
  return {
    activeProvider: config.activeProvider,
    anthropic: cloneEntry(config.anthropic),
    'claude-agent-sdk': cloneEntry(config['claude-agent-sdk']),
    'openai-codex': cloneEntry(config['openai-codex']),
    nvidia: cloneEntry(config.nvidia),
    openrouter: cloneEntry(config.openrouter),
    'vercel-gateway': cloneEntry(config['vercel-gateway']),
    groq: cloneEntry(config.groq),
    google: cloneEntry(config.google),
    ollama: cloneEntry(config.ollama),
    deepseek: cloneEntry(config.deepseek),
    'openai-compatible': cloneEntry(config['openai-compatible']),
    ...(config.nvidiaEmbeddings === undefined ? {} : { nvidiaEmbeddings: config.nvidiaEmbeddings }),
    ...(config.twelveLabs === undefined ? {} : { twelveLabs: config.twelveLabs }),
    ...(config.visualCaptionProvider === undefined
      ? {}
      : { visualCaptionProvider: config.visualCaptionProvider }),
    ...(config.asrApiKey === undefined ? {} : { asrApiKey: config.asrApiKey }),
    ...(config.asrProvider === undefined ? {} : { asrProvider: config.asrProvider }),
    ...(config.asrModel === undefined ? {} : { asrModel: config.asrModel }),
    ...(config.pexelsApiKey === undefined ? {} : { pexelsApiKey: config.pexelsApiKey }),
  };
}

function isTextOnlyUpdate(update: AiConfigUpdate): boolean {
  const hasText =
    update.models !== undefined ||
    update.baseUrls !== undefined ||
    update.reasoningEfforts !== undefined;
  return (
    hasText &&
    update.activeProvider === undefined &&
    update.keys === undefined &&
    update.nvidiaEmbeddings === undefined &&
    update.twelveLabs === undefined &&
    update.visualCaptionProvider === undefined &&
    update.asrApiKey === undefined &&
    update.asrProvider === undefined &&
    update.asrModel === undefined &&
    update.pexelsApiKey === undefined
  );
}

/**
 * Reads and writes the AI config and resolves provider settings with environment
 * fallbacks. The first read hydrates an in-memory snapshot; all subsequent readers
 * use that snapshot. Text-only updates coalesce before disk persistence.
 */
export class AiConfigStore {
  private cached: StoredConfig | null = null;
  private dirty = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private exitFlushRegistered = false;

  public constructor(
    private readonly filePath: string,
    private readonly openAiCodexAuth?: OpenAiCodexAuthPort,
  ) {}

  private current(): StoredConfig {
    if (this.cached !== null) return this.cached;
    try {
      this.cached = parseStored(readFileSync(this.filePath, 'utf8'));
    } catch {
      this.cached = emptyStored();
    }
    return this.cached;
  }

  /** Return a defensive copy so callers cannot mutate the host cache accidentally. */
  public read(): StoredConfig {
    return cloneStored(this.current());
  }

  private persistNow(): void {
    if (!this.dirty) return;
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.current(), null, 2), 'utf8');
    this.dirty = false;
  }

  private ensureExitFlush(): void {
    if (this.exitFlushRegistered) return;
    this.exitFlushRegistered = true;
    process.once('exit', () => this.persistNow());
  }

  private scheduleTextPersistence(): void {
    this.ensureExitFlush();
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.persistNow();
    }, AI_CONFIG_TEXT_SETTLE_MS);
    this.settleTimer.unref?.();
  }

  /** Flush a pending settled text edit, used by tests and shutdown/reconfiguration seams. */
  public flush(): void {
    this.persistNow();
  }

  public activeProvider(): AiProviderName {
    return this.current().activeProvider;
  }

  private resolveConfigFrom(name: AiProviderName, stored: StoredConfig): ProviderConfig {
    const base = resolveProviderConfig(name);
    if (name === 'mock') return base;
    const entry = stored[name];
    const auth = name === 'openai-codex' ? this.openAiCodexAuth : undefined;
    return {
      ...base,
      ...(name !== 'openai-codex' && entry.apiKey !== undefined ? { apiKey: entry.apiKey } : {}),
      ...(entry.model !== undefined ? { model: entry.model } : {}),
      ...(entry.baseUrl !== undefined ? { baseUrl: entry.baseUrl } : {}),
      ...(entry.reasoningEffort !== undefined ? { reasoningEffort: entry.reasoningEffort } : {}),
      ...(auth
        ? {
            getAccessToken: () => auth.accessToken(),
            ...(auth.fetchFn ? { fetchFn: auth.fetchFn } : {}),
          }
        : {}),
    };
  }

  public resolveConfig(name: AiProviderName): ProviderConfig {
    return this.resolveConfigFrom(name, this.current());
  }

  /**
   * Per-tier provider overrides from `FRAMEPILOT_TIER_*` (goal.md Workstream E).
   *
   * Env-only by design: unlike the active provider there is no Settings surface for
   * tiers, so there is no stored value to prefer. `electron/env.ts` has already merged the
   * repo `.env` into `process.env` by the time the hub is built, so the SDK resolver sees
   * the same variables a CLI run would. Returns `{}` — every tier on the active provider —
   * when nothing is configured.
   *
   * @param name - The active provider, used for a tier that overrides only the model.
   * @returns One resolved config per overridden tier.
   */
  public resolveTierConfigs(name: AiProviderName): Partial<Record<ModelTier, ProviderConfig>> {
    const configs = resolveTierProviderConfigs(name);
    if (!this.openAiCodexAuth) return configs;
    const withRuntimeAuth: Partial<Record<ModelTier, ProviderConfig>> = {};
    for (const [tier, config] of Object.entries(configs) as [ModelTier, ProviderConfig][]) {
      withRuntimeAuth[tier] = config.name === 'openai-codex'
        ? {
            ...config,
            getAccessToken: () => this.openAiCodexAuth!.accessToken(),
            ...(this.openAiCodexAuth.fetchFn ? { fetchFn: this.openAiCodexAuth.fetchFn } : {}),
          }
        : config;
    }
    return withRuntimeAuth;
  }

  public resolveEmbeddingsKeys(): string | undefined {
    const stored = this.current().nvidiaEmbeddings;
    if (stored !== undefined && stored.trim() !== '') return stored;
    const env = process.env['FRAMEPILOT_NVIDIA_EMBEDDINGS_KEYS'];
    return env !== undefined && env.trim() !== '' ? env : undefined;
  }

  public resolveTwelveLabsKey(): string | undefined {
    const stored = this.current().twelveLabs;
    if (stored !== undefined && stored.trim() !== '') return stored;
    const env = process.env['TWELVELABS_API_KEY'];
    return env !== undefined && env.trim() !== '' ? env : undefined;
  }

  public resolveAsrApiKey(): string | undefined {
    const stored = this.current().asrApiKey;
    if (stored !== undefined && stored.trim() !== '') return stored;
    const env = process.env['FRAMEPILOT_ASR_API_KEY'];
    return env !== undefined && env.trim() !== '' ? env : undefined;
  }

  /**
   * The Pexels key, file value first and `PEXELS_API_KEY` as a fallback.
   *
   * Mirrors `resolveAsrApiKey()` deliberately, so there is one shape for
   * "provider key with an env fallback" rather than two.
   */
  public resolvePexelsApiKey(): string | undefined {
    const stored = this.current().pexelsApiKey;
    if (stored !== undefined && stored.trim() !== '') return stored;
    const env = process.env['PEXELS_API_KEY'];
    return env !== undefined && env.trim() !== '' ? env : undefined;
  }

  public resolveAsrProvider(): AsrProviderName {
    const stored = this.current().asrProvider;
    if (stored !== undefined) return stored;
    const env = process.env['FRAMEPILOT_ASR_PROVIDER'];
    return env !== undefined && isAsrProviderName(env) ? env : 'whisper-cli';
  }

  public resolveAsrModel(): string | undefined {
    const stored = this.current().asrModel;
    return stored !== undefined && stored.trim() !== '' ? stored : undefined;
  }

  public toAiConfig(): AiConfig {
    const stored = this.current();
    const providers: AiProviderInfo[] = ([...REAL_PROVIDERS] as AiProviderName[]).map((name) => {
      const resolved = this.resolveConfigFrom(name, stored);
      return {
        name,
        label: PROVIDER_META[name].label,
        model: resolved.model ?? PROVIDER_META[name].defaultModel,
        ...(LOGIN_REASONING_PROVIDERS.includes(name as AiLoginProviderName) &&
        resolved.reasoningEffort !== undefined
          ? { reasoningEffort: resolved.reasoningEffort }
          : {}),
        ready: URL_REQUIRED_PROVIDERS.has(name)
          ? Boolean(resolved.baseUrl)
          : name === 'mock'
            ? true
            : LOGIN_PROVIDERS.has(name)
              ? (this.openAiCodexAuth?.hasCredentials() ?? false)
              : KEYLESS_PROVIDERS.has(name)
                ? true
                : Boolean(resolved.apiKey),
        ...(resolved.baseUrl !== undefined ? { baseUrl: resolved.baseUrl } : {}),
      };
    });

    const nvidiaEmbeddings = this.resolveEmbeddingsKeys();
    const twelveLabs = this.resolveTwelveLabsKey();
    const asrApiKey = this.resolveAsrApiKey();
    return {
      activeProvider: stored.activeProvider,
      providers,
      ...(nvidiaEmbeddings !== undefined ? { nvidiaEmbeddings } : {}),
      ...(twelveLabs !== undefined ? { twelveLabs } : {}),
      ...(stored.visualCaptionProvider !== undefined
        ? { visualCaptionProvider: stored.visualCaptionProvider }
        : {}),
      ...(asrApiKey !== undefined ? { asrApiKey } : {}),
      ...(stored.asrProvider !== undefined ? { asrProvider: stored.asrProvider } : {}),
      ...(stored.asrModel !== undefined ? { asrModel: stored.asrModel } : {}),
      // A boolean, never the key. This projection is the whole custody boundary:
      // if the key ever appears here it is one `JSON.stringify` away from a log,
      // a devtools panel, and a renderer-side crash report.
      pexelsReady: this.resolvePexelsApiKey() !== undefined,
    };
  }

  public applyUpdate(update: AiConfigUpdate): AiConfig {
    log.action('ai-config applyUpdate', {
      activeProvider: update.activeProvider,
      keysChanged: update.keys ? Object.keys(update.keys) : undefined,
      modelsChanged: update.models ? Object.keys(update.models) : undefined,
      reasoningEffortsChanged: update.reasoningEfforts
        ? Object.keys(update.reasoningEfforts)
        : undefined,
      baseUrlsChanged: update.baseUrls ? Object.keys(update.baseUrls) : undefined,
      nvidiaEmbeddingsChanged: update.nvidiaEmbeddings !== undefined,
      twelveLabsChanged: update.twelveLabs !== undefined,
      visualCaptionProvider: update.visualCaptionProvider,
      // Presence check, not a value read: the raw key never enters this (or
      // any) log payload — CodeQL alert #61 (clear-text logging).
      asrApiKeyChanged: 'asrApiKey' in update,
      // Presence check, not a value read — same reason as the line above.
      pexelsApiKeyChanged: 'pexelsApiKey' in update,
      asrProvider: update.asrProvider,
      asrModel: update.asrModel,
    });

    const config = this.current();
    if (update.activeProvider) config.activeProvider = update.activeProvider;
    for (const provider of REAL_PROVIDERS) {
      const entry = config[provider];
      const key = provider === 'openai-codex' ? undefined : update.keys?.[provider];
      if (key === null) delete entry.apiKey;
      else if (typeof key === 'string' && key.trim() !== '') entry.apiKey = key.trim();

      const baseUrl = update.baseUrls?.[provider];
      if (baseUrl === null) delete entry.baseUrl;
      else if (typeof baseUrl === 'string') {
        if (baseUrl.trim() === '') delete entry.baseUrl;
        else entry.baseUrl = baseUrl.trim();
      }

      const model = update.models?.[provider];
      if (typeof model === 'string') {
        if (model.trim() === '') delete entry.model;
        else entry.model = model.trim();
      }
    }

    for (const provider of LOGIN_REASONING_PROVIDERS) {
      const effort = update.reasoningEfforts?.[provider];
      if (effort === null) delete config[provider].reasoningEffort;
      else if (isReasoningEffort(effort)) config[provider].reasoningEffort = effort;
    }

    if (update.nvidiaEmbeddings === null) delete config.nvidiaEmbeddings;
    else if (typeof update.nvidiaEmbeddings === 'string') {
      const keys = update.nvidiaEmbeddings.trim();
      if (keys === '') delete config.nvidiaEmbeddings;
      else config.nvidiaEmbeddings = keys;
    }

    if (update.twelveLabs === null) delete config.twelveLabs;
    else if (typeof update.twelveLabs === 'string') {
      const key = update.twelveLabs.trim();
      if (key === '') delete config.twelveLabs;
      else config.twelveLabs = key;
    }

    if (isProviderName(update.visualCaptionProvider) && update.visualCaptionProvider !== 'mock') {
      config.visualCaptionProvider = update.visualCaptionProvider;
    }

    if (update.asrApiKey === null) delete config.asrApiKey;
    else if (typeof update.asrApiKey === 'string') {
      const key = update.asrApiKey.trim();
      if (key === '') delete config.asrApiKey;
      else config.asrApiKey = key;
    }

    if (update.asrProvider !== undefined && isAsrProviderName(update.asrProvider)) {
      config.asrProvider = update.asrProvider;
    }
    if (update.asrModel === null) delete config.asrModel;
    else if (typeof update.asrModel === 'string') {
      const model = update.asrModel.trim();
      if (model === '') delete config.asrModel;
      else config.asrModel = model;
    }

    if (update.pexelsApiKey === null) delete config.pexelsApiKey;
    else if (typeof update.pexelsApiKey === 'string') {
      const key = update.pexelsApiKey.trim();
      if (key === '') delete config.pexelsApiKey;
      else config.pexelsApiKey = key;
    }

    this.dirty = true;
    if (isTextOnlyUpdate(update)) this.scheduleTextPersistence();
    else this.persistNow();
    return this.toAiConfig();
  }

  /** Selected provider for VLM captions, falling back to the active provider. */
  public visualCaptionProvider(): AiProviderName {
    const stored = this.current();
    return stored.visualCaptionProvider ?? stored.activeProvider;
  }
}
