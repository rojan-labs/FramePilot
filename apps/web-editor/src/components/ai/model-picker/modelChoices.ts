/**
 * What the composer's model and effort pickers offer, worked out from the AI configuration.
 * Pure: loading the account catalogs and saving a choice belong to `useAiConfig`.
 */
import { capabilitiesFor, isRouterAlias, knownModelIds } from '@framepilot/ai-sdk';
import {
  AI_REASONING_EFFORTS,
  type AiConfig,
  type AiLoginProviderName,
  type AiModelOption,
  type AiProviderInfo,
  type AiProviderName,
  type AiReasoningEffort,
} from '@framepilot/shared-types';
import type { ModelCatalog, ModelCatalogs } from '../../../editor/useAiConfig.js';

/** A model row: choosing it runs the agent on this model from the next message on. */
export interface ModelChoice {
  readonly kind: 'model';
  readonly key: string;
  readonly provider: AiProviderName;
  readonly id: string;
  readonly label: string;
  readonly current: boolean;
  /** Said under the name when choosing it has a cost the name does not show. */
  readonly note?: string;
}

/** A row that reads the signed-in account's model list instead of choosing a model. */
export interface LoadModelsChoice {
  readonly kind: 'load';
  readonly key: string;
  readonly provider: AiLoginProviderName;
  readonly label: string;
}

export type PickerChoice = ModelChoice | LoadModelsChoice;

export interface ModelGroup {
  readonly provider: AiProviderName | 'typed-id';
  readonly label: string;
  readonly choices: readonly PickerChoice[];
  readonly loading: boolean;
  readonly error?: string;
}

/** Providers that hand a request to a model of their choosing when asked for `auto`. */
const AUTO_ROUTING_PROVIDERS: readonly AiProviderName[] = ['openrouter', 'vercel-gateway'];

/** Services that serve only their own models, so a `vendor/model` id is never theirs. */
const FIRST_PARTY_PROVIDERS: readonly AiProviderName[] = [
  'anthropic',
  'claude-agent-sdk',
  'openai-codex',
  'google',
  'deepseek',
];

const CLAUDE_MODEL_ID = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/;
const TOKENS_PER_K = 1_000;

export function isLoginProvider(name: AiProviderName): name is AiLoginProviderName {
  return name === 'claude-agent-sdk' || name === 'openai-codex';
}

/** The provider AI runs use, or `undefined` while none can run. */
export function activeProviderOf(config: AiConfig): AiProviderInfo | undefined {
  const active = config.providers.find((provider) => provider.name === config.activeProvider);
  return active?.ready === true && active.name !== 'mock' ? active : undefined;
}

/**
 * A model's short name: the catalog's own, else one read from the id.
 *
 * `claude-opus-5-6` becomes "Opus 5.6" and `gpt-6-luna` "GPT-6-Luna", so the button reads the same before and after the
 * account's list has loaded. Any other id is shown as it is, without its vendor.
 */
export function modelLabel(id: string, catalog?: readonly AiModelOption[]): string {
  const listed = catalog?.find((model) => model.id === id);
  if (listed) return listed.label;
  const bare = id.slice(id.lastIndexOf('/') + 1);
  if (bare.startsWith('gpt-')) return bare.replace(/^gpt/, 'GPT').replace(/-[a-z]/g, upperCase);
  const claude = CLAUDE_MODEL_ID.exec(bare);
  if (!claude) return bare;
  const [, family = '', major = '', minor] = claude;
  const name = family.charAt(0).toUpperCase() + family.slice(1);
  return `${name} ${major}${minor === undefined ? '' : `.${minor}`}`;
}

const upperCase = (text: string): string => text.toUpperCase();

/** What a person should know before running this model, if anything. */
export function modelNote(provider: AiProviderName, id: string): string | undefined {
  if (AUTO_ROUTING_PROVIDERS.includes(provider) && isRouterAlias(id)) {
    return 'Picks a different model per request, so the prompt is re-sent and billed again each time.';
  }
  const capabilities = capabilitiesFor(provider, id);
  if (capabilities.source === 'known_model') return undefined;
  const thousands = Math.round(capabilities.contextWindow / TOKENS_PER_K);
  return `FramePilot does not know this model and will assume a ${thousands}K context window.`;
}

function matches(query: string, ...texts: readonly string[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = texts.join(' ').toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** The ids to list for a provider, the saved one included even when nothing else names it. */
function modelIdsFor(
  provider: AiProviderInfo,
  catalog: ModelCatalog | undefined,
  recent: readonly string[],
): readonly string[] {
  const listed = [
    ...(catalog?.models ?? []).map((model) => model.id),
    ...knownModelIds(provider.name),
  ];
  const unlisted = [provider.model, ...recent].filter((id) => id !== '' && !listed.includes(id));
  return [...new Set([...unlisted, ...listed])];
}

export interface ModelGroupsInput {
  readonly config: AiConfig;
  readonly catalogs: ModelCatalogs;
  readonly recentModels: Partial<Record<AiProviderName, readonly string[]>>;
  readonly query: string;
}

/**
 * Every model that can run now, grouped by connected provider with the one in use first.
 *
 * Typing filters the lists and, for an id none of them has, offers to use it as typed: a
 * catalog is always behind some provider, and a new model must be usable the day it ships.
 */
export function modelGroups({
  config,
  catalogs,
  recentModels,
  query,
}: ModelGroupsInput): readonly ModelGroup[] {
  const active = activeProviderOf(config);
  const connected = config.providers
    .filter((provider) => provider.ready && provider.name !== 'mock')
    .sort((a, b) => Number(b === active) - Number(a === active));
  const typed = query.trim();
  let exactMatch = false;

  const groups = connected.flatMap((provider): readonly ModelGroup[] => {
    const catalog = isLoginProvider(provider.name) ? catalogs[provider.name] : undefined;
    const ids = modelIdsFor(provider, catalog, recentModels[provider.name] ?? []);
    exactMatch ||= ids.includes(typed);
    const models = ids
      .map((id): ModelChoice => {
        const note = modelNote(provider.name, id);
        return {
          kind: 'model',
          key: `${provider.name}:${id}`,
          provider: provider.name,
          id,
          label: modelLabel(id, catalog?.models),
          current: provider === active && provider.model === id,
          ...(note === undefined || isLoginProvider(provider.name) ? {} : { note }),
        };
      })
      .filter((choice) => matches(typed, choice.label, choice.id, provider.label));
    const loading = catalog?.status === 'loading';
    const load = loadChoice(provider, catalog);
    const choices = load && typed === '' ? [...models, load] : models;
    if (choices.length === 0) return [];
    return [
      {
        provider: provider.name,
        label: provider.label,
        choices,
        loading,
        ...(catalog?.error === undefined ? {} : { error: catalog.error }),
      },
    ];
  });

  if (typed === '' || /\s/.test(typed) || exactMatch) return groups;
  const asTyped = connected
    .filter((provider) => !typed.includes('/') || !FIRST_PARTY_PROVIDERS.includes(provider.name))
    .map((provider): ModelChoice => {
      const note = modelNote(provider.name, typed);
      return {
        kind: 'model',
        key: `typed:${provider.name}`,
        provider: provider.name,
        id: typed,
        label: provider.label,
        current: false,
        ...(note === undefined ? {} : { note }),
      };
    });
  if (asTyped.length === 0) return groups;
  return [
    ...groups,
    { provider: 'typed-id', label: `Use “${typed}” with`, choices: asTyped, loading: false },
  ];
}

/** The row that fetches a signed-in account's list, when it has not been read yet. */
function loadChoice(
  provider: AiProviderInfo,
  catalog: ModelCatalog | undefined,
): LoadModelsChoice | undefined {
  if (!isLoginProvider(provider.name) || catalog?.status === 'ready') return undefined;
  if (catalog?.status === 'loading') return undefined;
  return {
    kind: 'load',
    key: `load:${provider.name}`,
    provider: provider.name,
    label: catalog?.status === 'error' ? 'Try again' : 'Show all models',
  };
}

/** Levels to offer before the account's list says which ones the model takes. */
const EFFORTS_EVERY_MODEL_TAKES: readonly AiReasoningEffort[] = ['low', 'medium', 'high'];

/**
 * The effort levels to offer for the active model.
 *
 * @returns An empty list when effort cannot be set, either because the provider ignores it or
 * because the model takes none.
 */
export function effortsFor(
  provider: AiProviderInfo,
  catalog: ModelCatalog | undefined,
): readonly AiReasoningEffort[] {
  if (!isLoginProvider(provider.name)) return [];
  const listed = catalog?.models.find((model) => model.id === provider.model)?.reasoningEfforts;
  if (listed) return listed;
  // A model newer than the account's list, or a list not read yet. The other models say what
  // the provider accepts, and it runs a level the model lacks at the nearest one it has.
  const accepted = new Set([
    ...EFFORTS_EVERY_MODEL_TAKES,
    ...(catalog?.models ?? []).flatMap((model) => model.reasoningEfforts ?? []),
    provider.reasoningEffort,
  ]);
  return AI_REASONING_EFFORTS.filter((effort) => accepted.has(effort));
}

/**
 * The saved effort as the next model can take it: the same level, else the closest lighter
 * one, else that model's lightest.
 */
export function effortForModel(
  effort: AiReasoningEffort | undefined,
  model: AiModelOption | undefined,
): AiReasoningEffort | null | undefined {
  const levels = model?.reasoningEfforts;
  if (effort === undefined || levels === undefined || levels.includes(effort)) return effort;
  const rank = AI_REASONING_EFFORTS.indexOf(effort);
  const lighter = levels.filter((level) => AI_REASONING_EFFORTS.indexOf(level) <= rank);
  return lighter.at(-1) ?? levels[0] ?? null;
}
