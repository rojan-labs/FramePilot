/**
 * AI configuration state (Settings → AI): the active provider plus, per provider,
 * the model id and whether an API key is saved. One source of truth shared by the
 * Settings dialog (which edits it) and the AI sidebar (which reads the active
 * provider to run with).
 *
 * Two backends, one hook: on desktop the config lives in the main process
 * (`ai-config.json`) and is read/written over IPC — **keys are write-only**, never
 * read back. In a plain browser the config (including keys, for the direct-SDK path)
 * lives in `localStorage` via {@link aiConfigStorage}. Both expose the identical
 * secret-free {@link AiConfig} to the UI, so the Settings panel is backend-agnostic.
 */
import {
  type JSX,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type {
  AiConfig,
  AiConfigUpdate,
  AiLoginProviderName,
  AiModelOption,
  AiProviderName,
  AiReasoningEffort,
  AsrProviderName,
} from '@framepilot/shared-types';
import { DEFAULT_ASR_PROVIDER } from '@framepilot/ai-sdk';
import { getBridge } from './bridge.js';
import { useSettings } from './useSettings.js';
import {
  applyBrowserUpdate,
  loadBrowserAiConfig,
  toAiConfig as browserToAiConfig,
} from './aiConfigStorage.js';

/** A signed-in account's model list, as far as it has been read this session. */
export interface ModelCatalog {
  readonly status: 'loading' | 'ready' | 'error';
  readonly models: readonly AiModelOption[];
  readonly error?: string;
}

export type ModelCatalogs = Partial<Record<AiLoginProviderName, ModelCatalog>>;

/** What the composer's picker saves when a model is chosen. */
export interface ModelSelection {
  readonly provider: AiProviderName;
  readonly model: string;
  /** Set when the saved effort does not exist on the new model; `null` clears it. */
  readonly reasoningEffort?: AiReasoningEffort | null;
}

/** The config value plus mutators exposed through the context. */
export interface AiConfigContextValue {
  readonly config: AiConfig;
  /** Run the agent on this model, switching provider when it belongs to another one. */
  readonly selectModel: (selection: ModelSelection) => void;
  /**
   * Save (`string`) or clear (`null`) a provider's API key. Connecting one while the active
   * provider cannot run makes it the active one, so the first key is all the setup there is.
   */
  readonly setKey: (name: AiProviderName, key: string | null) => void;
  /** Set a fixed login-provider reasoning level or clear it to preserve automatic behavior. */
  readonly setReasoningEffort: (
    name: AiLoginProviderName,
    effort: AiReasoningEffort | null,
  ) => void;
  /** Set a provider's OpenAI-compatible base URL (empty/`null` reverts to default). */
  readonly setBaseUrl: (name: AiProviderName, baseUrl: string | null) => void;
  /**
   * Save (`string`) or clear (`null`/empty) the comma-separated NVIDIA
   * visual-embeddings key(s) — its own slot, not the chat `nvidia` key (D5).
   */
  readonly setNvidiaEmbeddings: (keys: string | null) => void;
  /**
   * Save (`string`) or clear (`null`/empty) the TwelveLabs media-understanding
   * key — its own slot, not a chat key. When set, indexing/search delegate to
   * TwelveLabs instead of the built-in pipeline.
   */
  readonly setTwelveLabs: (key: string | null) => void;
  /** Select the configured provider used to caption indexed scenes. */
  readonly setVisualCaptionProvider: (provider: AiProviderName) => void;
  /**
   * Save (`string`) or clear (`null`/empty) the dedicated hosted speech-to-text
   * API key — its own slot, not a chat provider key (plan H0.1).
   */
  readonly setAsrApiKey: (key: string | null) => void;
  /**
   * Select the speech-to-text provider `transcribe` uses. Persisted to the desktop
   * AI config (not just renderer settings) so the AI agent honors the choice and can
   * route hosted providers off-device (plan H0.1).
   */
  readonly setAsrProvider: (provider: AsrProviderName) => void;
  /**
   * Save (`string`) or clear (`null`/empty) the Pexels stock-media key.
   *
   * Write-only in the strict sense, unlike every other key above: this one is
   * used only by the main process, so it goes renderer→main and never comes
   * back. `config.pexelsReady` is all the renderer ever learns about it.
   */
  readonly setPexelsApiKey: (key: string | null) => void;
  /**
   * Save (`string`) or clear (`null`/empty) the model id passed to the hosted ASR
   * provider. Clearing reverts to the provider's built-in default.
   */
  readonly setAsrModel: (model: string | null) => void;
  /** Begin the desktop-only ChatGPT authorization flow in the system browser. */
  readonly chatGptLoginStart: () => Promise<void>;
  /** Cancel the in-progress desktop-only ChatGPT authorization flow. */
  readonly chatGptLoginCancel: () => Promise<void>;
  /** Remove desktop-encrypted ChatGPT credentials. */
  readonly chatGptLogout: () => Promise<void>;
  /** The account model lists read so far. Kept here so the composer remounting keeps them. */
  readonly modelCatalogs: ModelCatalogs;
  /**
   * Read a login provider's model list, once per session unless the last read failed.
   *
   * Only call it on a person's request: reading Claude's starts its CLI, which can raise the
   * OS keychain prompt.
   */
  readonly loadModelCatalog: (name: AiLoginProviderName) => void;
}

/**
 * The config a component sees before the async desktop load resolves. Read lazily
 * per mount (not once at module load) so a value written to localStorage after
 * import — e.g. the readable embeddings key slot — is visible when the UI opens.
 */
const loadInitialConfig = (): AiConfig => browserToAiConfig(loadBrowserAiConfig());

/**
 * Add the active-provider switch to an update that connects `name`, when nothing else can run.
 */
function withFirstConnection(
  config: AiConfig,
  name: AiProviderName,
  update: AiConfigUpdate,
): AiConfigUpdate {
  const active = config.providers.find((provider) => provider.name === config.activeProvider);
  const canRun = active !== undefined && active.name !== 'mock' && active.ready;
  return canRun ? update : { ...update, activeProvider: name };
}

/** Electron wraps a host error as `Error invoking remote method '<channel>': <Name>: <message>`. */
const HOST_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

function hostMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message.replace(HOST_ERROR_PREFIX, '') : fallback;
}

function selectionUpdate({ provider, model, reasoningEffort }: ModelSelection): AiConfigUpdate {
  return {
    activeProvider: provider,
    models: { [provider]: model },
    ...(reasoningEffort === undefined ? {} : { reasoningEfforts: { [provider]: reasoningEffort } }),
  };
}

const AiConfigContext = createContext<AiConfigContextValue | null>(null);

export interface AiConfigProviderProps {
  readonly children: ReactNode;
}

/** Provide AI config to the tree, backed by IPC (desktop) or localStorage (browser). */
export function AiConfigProvider({ children }: AiConfigProviderProps): JSX.Element {
  const [config, setConfig] = useState<AiConfig>(loadInitialConfig);

  // Desktop: hydrate from the main-process store once on mount.
  useEffect(() => {
    const bridge = getBridge();
    if (!bridge || typeof bridge.aiConfigGet !== 'function') return;
    let cancelled = false;
    void bridge.aiConfigGet().then((next) => {
      if (!cancelled) setConfig(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const applyUpdate = useCallback((update: AiConfigUpdate): void => {
    const bridge = getBridge();
    if (bridge && typeof bridge.aiConfigSet === 'function') {
      void bridge.aiConfigSet(update).then(setConfig);
    } else {
      setConfig(browserToAiConfig(applyBrowserUpdate(update)));
    }
  }, []);

  const [modelCatalogs, setModelCatalogs] = useState<ModelCatalogs>({});
  const dropModelCatalog = useCallback((name: AiLoginProviderName): void => {
    setModelCatalogs(({ [name]: _dropped, ...rest }) => rest);
  }, []);

  const chatGptLoginStart = useCallback(async (): Promise<void> => {
    const bridge = getBridge();
    if (!bridge?.chatGptLoginStart) {
      throw new Error('Sign in with ChatGPT is available in the FramePilot desktop app.');
    }
    const next = await bridge.chatGptLoginStart();
    // Another account can have other models.
    dropModelCatalog('openai-codex');
    setConfig(next);
    const update = withFirstConnection(next, 'openai-codex', {});
    if (update.activeProvider !== undefined) applyUpdate(update);
  }, [applyUpdate, dropModelCatalog]);

  const chatGptLoginCancel = useCallback(async (): Promise<void> => {
    await getBridge()?.chatGptLoginCancel?.();
  }, []);

  const chatGptLogout = useCallback(async (): Promise<void> => {
    const bridge = getBridge();
    if (!bridge?.chatGptLogout) {
      throw new Error('ChatGPT credentials can only be managed in the FramePilot desktop app.');
    }
    setConfig(await bridge.chatGptLogout());
    dropModelCatalog('openai-codex');
  }, [dropModelCatalog]);

  const loadModelCatalog = useCallback(
    (name: AiLoginProviderName): void => {
      const known = modelCatalogs[name];
      const read = getBridge()?.aiModelCatalog;
      if (!read || known?.status === 'loading' || known?.status === 'ready') return;
      const settle = (catalog: ModelCatalog): void =>
        setModelCatalogs((current) => ({ ...current, [name]: catalog }));
      settle({ status: 'loading', models: [] });
      read(name).then(
        (models) => settle({ status: 'ready', models }),
        (cause: unknown) =>
          settle({
            status: 'error',
            models: [],
            error: hostMessage(cause, 'Could not load models.'),
          }),
      );
    },
    [modelCatalogs],
  );

  // Keep the agent's ASR provider in lockstep with the renderer's Speech-to-text
  // choice. WHY: the provider selection historically lived only in renderer settings
  // (which only the manual Transcribe button read); the AI agent's `transcribe` reads
  // it from THIS config in the desktop main process. Reconcile them so an existing
  // selection — chosen before this config slot existed — reaches the agent path without
  // the user re-picking it, and so future changes stay in sync. Idempotent: only writes
  // on a real difference, and converges (the write updates `config.asrProvider`).
  const { settings } = useSettings();
  useEffect(() => {
    const desired = settings.asrProvider;
    const current = config.asrProvider ?? DEFAULT_ASR_PROVIDER;
    if (desired !== current) applyUpdate({ asrProvider: desired });
  }, [settings.asrProvider, config.asrProvider, applyUpdate]);

  const value = useMemo<AiConfigContextValue>(
    () => ({
      config,
      selectModel: (selection) => applyUpdate(selectionUpdate(selection)),
      setKey: (name, key) => {
        const update = { keys: { [name]: key } };
        applyUpdate(key === null ? update : withFirstConnection(config, name, update));
      },
      setReasoningEffort: (name, effort) => applyUpdate({ reasoningEfforts: { [name]: effort } }),
      setBaseUrl: (name, baseUrl) => {
        const update = { baseUrls: { [name]: baseUrl } };
        applyUpdate(baseUrl ? withFirstConnection(config, name, update) : update);
      },
      setNvidiaEmbeddings: (keys) => applyUpdate({ nvidiaEmbeddings: keys }),
      setTwelveLabs: (key) => applyUpdate({ twelveLabs: key }),
      setVisualCaptionProvider: (visualCaptionProvider) => applyUpdate({ visualCaptionProvider }),
      setAsrApiKey: (key) => applyUpdate({ asrApiKey: key }),
      setAsrProvider: (asrProvider) => applyUpdate({ asrProvider }),
      setAsrModel: (model) => applyUpdate({ asrModel: model }),
      setPexelsApiKey: (key) => applyUpdate({ pexelsApiKey: key }),
      chatGptLoginStart,
      chatGptLoginCancel,
      chatGptLogout,
      modelCatalogs,
      loadModelCatalog,
    }),
    [
      config,
      applyUpdate,
      chatGptLoginStart,
      chatGptLoginCancel,
      chatGptLogout,
      modelCatalogs,
      loadModelCatalog,
    ],
  );

  return <AiConfigContext.Provider value={value}>{children}</AiConfigContext.Provider>;
}

/**
 * Read AI config. Outside a {@link AiConfigProvider} this falls back to a live
 * localStorage-backed value with working mutators, so a standalone component/test
 * still works.
 */
export function useAiConfig(): AiConfigContextValue {
  const context = useContext(AiConfigContext);
  const [standalone, setStandalone] = useState<AiConfig>(loadInitialConfig);
  const fallback = useMemo<AiConfigContextValue>(
    () => ({
      config: standalone,
      selectModel: (selection) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate(selectionUpdate(selection)))),
      setKey: (name, key) => {
        const update = { keys: { [name]: key } };
        setStandalone(
          browserToAiConfig(
            applyBrowserUpdate(key === null ? update : withFirstConnection(standalone, name, update)),
          ),
        );
      },
      setReasoningEffort: (name, effort) =>
        setStandalone(
          browserToAiConfig(applyBrowserUpdate({ reasoningEfforts: { [name]: effort } })),
        ),
      setBaseUrl: (name, baseUrl) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ baseUrls: { [name]: baseUrl } }))),
      setNvidiaEmbeddings: (keys) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ nvidiaEmbeddings: keys }))),
      setTwelveLabs: (key) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ twelveLabs: key }))),
      setVisualCaptionProvider: (visualCaptionProvider) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ visualCaptionProvider }))),
      setAsrApiKey: (key) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ asrApiKey: key }))),
      setAsrProvider: (asrProvider) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ asrProvider }))),
      setAsrModel: (model) =>
        setStandalone(browserToAiConfig(applyBrowserUpdate({ asrModel: model }))),
      // No browser equivalent: stock sourcing is desktop-only, so outside the
      // desktop shell this is a no-op rather than a localStorage write that
      // would look like it worked.
      setPexelsApiKey: () => undefined,
      chatGptLoginStart: async () => {
        throw new Error('Sign in with ChatGPT is available in the FramePilot desktop app.');
      },
      chatGptLoginCancel: async () => undefined,
      chatGptLogout: async () => {
        throw new Error('ChatGPT credentials can only be managed in the FramePilot desktop app.');
      },
      modelCatalogs: {},
      loadModelCatalog: () => undefined,
    }),
    [standalone],
  );
  return context ?? fallback;
}
