/**
 * @framepilot/ai-sdk/providers/model-capabilities — how much room a model actually has.
 *
 * ## Why this exists
 *
 * Context occupancy used to be reported against one hardcoded constant
 * (`DEFAULT_CONTEXT_BUDGET.contextWindow`, 190_000) no matter which provider or model
 * the host had selected. That number is wrong in both directions: a Claude Opus 4.8 run
 * has 1M tokens of room and was shown as 17K/190K, while a local `llama3.2` run has 128K
 * and was shown the same 190K — so the meter under-reported pressure on the small model
 * and over-reported it on the large one. Switching models changed nothing on screen,
 * which is exactly the "the number is meaningless" complaint.
 *
 * ## Where the numbers come from
 *
 * The bulk of the table is generated from the vendored models.dev catalog
 * (`model-capabilities/models.json` → {@link MODEL_CATALOG}), so a new frontier model is
 * a catalog refresh rather than a hand-edit, and ~275 models are covered instead of the
 * two dozen anyone remembered to type out. {@link SUPPLEMENTAL_MODEL_CAPABILITIES} adds
 * only the ids the catalog does not carry — local names, hosted aliases, and recent
 * first-party ids — and never shadows a catalog entry.
 *
 * ## The four rules
 *
 * 1. **Never invent a number for a model we do not know.** An unrecognised id falls back
 *    to the provider's conservative floor and says so via {@link ModelCapabilities.source},
 *    so the UI can label the capacity "assumed" instead of presenting a guess as fact.
 * 2. **Match on the model, not on the deployment.** Ids arrive prefixed (`zhipuai/glm-5v-turbo`,
 *    `meta/llama-3.3-70b-instruct`) or bare (`glm-5v-turbo`) depending on whether the host
 *    is talking to OpenRouter, NVIDIA, Ollama, or a first-party API — but it is the same
 *    model with the same window either way. The vendor prefix is therefore dropped before
 *    matching, which is what makes both forms resolve. This is only sound because catalog
 *    basenames are unique; the generator fails the build if two vendors ever collide.
 * 3. **A reservation must leave room for a prompt.** Several catalog entries report an
 *    output ceiling equal to the whole window (`mistral-large-latest`, 262144/262144).
 *    Taken literally the prompt budget would collapse to zero, so the reservation is
 *    clamped — see {@link clampOutputReservation}.
 * 4. **Pure and dependency-free.** No network lookup (Anthropic's `/v1/models` reports
 *    `max_input_tokens` live, but a prompt-assembly path must not block on HTTP, and a
 *    desktop run must work offline). The table is the cache; drift costs an inaccurate
 *    meter, never a wrong edit.
 */
import { createLogger } from '@framepilot/shared-types';
import { MODEL_CATALOG } from './model-catalog.generated.js';
import type { ProviderName } from './types.js';

const log = createLogger('ai-sdk:model-capabilities');

/** Where a capacity figure came from — the UI labels an assumed capacity honestly. */
export type CapabilitySource = 'known_model' | 'provider_default';

export interface ModelCapabilities {
  /** Total tokens the model accepts as input for one request. */
  readonly contextWindow: number;
  /**
   * Tokens reserved for the model's reply. Subtracted from the window before the prompt
   * budget, and surfaced separately in the UI so "available capacity" is honest — the
   * room a prompt may occupy is never the whole window.
   */
  readonly maxOutputTokens: number;
  readonly source: CapabilitySource;
}

/** Raw limits before the reservation is clamped and the source is decided. */
interface Limits {
  readonly contextWindow: number;
  /** `null` when the source does not document an output ceiling. */
  readonly maxOutputTokens: number | null;
}

/**
 * The floor used when a provider is unknown. Deliberately small: under-promising room
 * makes the budgeter trim early (safe, a shorter prompt), while over-promising makes it
 * overflow the provider (unsafe, a rejected request).
 */
const CONSERVATIVE_FALLBACK: ModelCapabilities = {
  contextWindow: 32_768,
  maxOutputTokens: 4_096,
  source: 'provider_default',
};

/**
 * Models the generated catalog does not list, keyed the same way (unqualified, lowercase).
 *
 * These are ids the vendored catalog does not cover: local server aliases and newer
 * first-party models whose public specs are ahead of the catalog snapshot. The catalog
 * wins on any id both know, so this table can only add coverage, never contradict.
 */
const SUPPLEMENTAL_MODEL_CAPABILITIES: Readonly<Record<string, Limits>> = Object.freeze({
  'llama3.1': { contextWindow: 131_072, maxOutputTokens: 4_096 },
  'llama3.2': { contextWindow: 131_072, maxOutputTokens: 4_096 },
  'llama-3.1-70b-instruct': { contextWindow: 128_000, maxOutputTokens: 4_096 },
  'llama-3.3-70b-versatile': { contextWindow: 131_072, maxOutputTokens: 32_768 },
  'qwen2.5-coder': { contextWindow: 32_768, maxOutputTokens: 8_192 },
  'mistral-large': { contextWindow: 131_072, maxOutputTokens: 8_192 },
  'gpt-6-luna': { contextWindow: 1_048_576, maxOutputTokens: 128_000 },
});

/** Catalog first, supplemental entries only where the catalog is silent (rule 2 above). */
const KNOWN_MODELS: Readonly<Record<string, Limits>> = Object.freeze({
  ...SUPPLEMENTAL_MODEL_CAPABILITIES,
  ...MODEL_CATALOG,
});

/** Precomputed once: prefix resolution walks every key on a miss. */
const KNOWN_MODEL_IDS: readonly string[] = Object.freeze(Object.keys(KNOWN_MODELS));

/**
 * Per-provider floor for an id the table does not know. Chosen as the smallest window
 * that provider realistically serves, for the same under-promise reason as
 * {@link CONSERVATIVE_FALLBACK}.
 */
const PROVIDER_DEFAULTS: Readonly<Record<ProviderName, ModelCapabilities>> = Object.freeze({
  anthropic: { contextWindow: 200_000, maxOutputTokens: 64_000, source: 'provider_default' },
  // Serves the same Claude models as `anthropic`, so the same floor. In practice this is
  // rarely reached: the default model is a full catalog id, which resolves exactly.
  'claude-agent-sdk': {
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    source: 'provider_default',
  },
  // Unknown Codex models use a conservative floor; known models resolve from their records.
  'openai-codex': { contextWindow: 400_000, maxOutputTokens: 128_000, source: 'provider_default' },
  nvidia: { contextWindow: 128_000, maxOutputTokens: 4_096, source: 'provider_default' },
  openrouter: { contextWindow: 128_000, maxOutputTokens: 8_192, source: 'provider_default' },
  // An aggregator like OpenRouter: the id names the real vendor, so a known slug resolves
  // from the catalog and only an unknown one lands here. Same floor, same reasoning.
  'vercel-gateway': {
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    source: 'provider_default',
  },
  groq: { contextWindow: 131_072, maxOutputTokens: 32_768, source: 'provider_default' },
  google: { contextWindow: 1_048_576, maxOutputTokens: 65_536, source: 'provider_default' },
  ollama: { contextWindow: 32_768, maxOutputTokens: 4_096, source: 'provider_default' },
  deepseek: { contextWindow: 128_000, maxOutputTokens: 8_192, source: 'provider_default' },
  // An arbitrary server serving an id the catalog does not know. Nothing is knowable
  // about its window, so this is the conservative floor — the same value and the same
  // reasoning as CONSERVATIVE_FALLBACK. A recognised model id still wins over it.
  'openai-compatible': {
    contextWindow: 32_768,
    maxOutputTokens: 4_096,
    source: 'provider_default',
  },
  // The mock provider backs tests and the no-key browser build. A large, round window
  // keeps fixtures readable and never trips the budgeter by accident.
  mock: { contextWindow: 200_000, maxOutputTokens: 8_192, source: 'provider_default' },
});

/**
 * The share of the window a reply may occupy once the documented ceiling has to be
 * overridden. Some catalog entries report a max output equal to the whole context window
 * (`mistral-large-latest`, 262144/262144) because both are the model's theoretical maxima,
 * not a split of one budget. Reserving all of it would leave the prompt zero tokens, so
 * those entries fall back to half — arbitrary, but it keeps at least as much room for the
 * conversation as for the reply. A documented ceiling that already fits is honoured as-is.
 */
const OVERSIZED_OUTPUT_SHARE_OF_WINDOW = 0.5;

/**
 * Reduce a provider-specific id to the form the tables are keyed by: lowercased, trimmed,
 * with the Ollama `:tag` suffix (and any OpenRouter `:free`/`:nitro` variant) dropped and
 * the `vendor/` prefix removed. Dropping the prefix is deliberate — see rule 2.
 */
function normalizeModelId(model: string): string {
  // `split` always yields at least one element, so index 0 / `.at(-1)` are never
  // undefined; the assertions state that rather than adding branches no input can reach.
  const withoutTag = model.trim().toLowerCase().split(':')[0]!;
  return withoutTag.split('/').at(-1)!.trim();
}

/**
 * Clamp a reply reservation so a prompt always has room, and substitute the provider's
 * floor when the source documented no ceiling at all (rule 3).
 */
function clampOutputReservation(limits: Limits, fallback: ModelCapabilities): number {
  const { contextWindow } = limits;
  const claimed = limits.maxOutputTokens ?? fallback.maxOutputTokens;
  if (claimed > 0 && claimed < contextWindow) return claimed;
  return Math.max(1, Math.floor(contextWindow * OVERSIZED_OUTPUT_SHARE_OF_WINDOW));
}

function resolved(limits: Limits, fallback: ModelCapabilities): ModelCapabilities {
  return {
    contextWindow: limits.contextWindow,
    maxOutputTokens: clampOutputReservation(limits, fallback),
    source: 'known_model',
  };
}

/**
 * The longest known id that `id` extends, so a dated or suffixed variant inherits its base
 * model: `claude-opus-4-8-20260101` → `claude-opus-4-8`. Longest wins so a variant of
 * `claude-opus-4-5` (200K) cannot borrow `claude-opus-4-8`'s 1M window through the shared
 * `claude-opus-4-` stem.
 */
function longestPrefixMatch(id: string): string | undefined {
  let best: string | undefined;
  for (const key of KNOWN_MODEL_IDS) {
    if (id.startsWith(key) && key.length > (best?.length ?? 0)) best = key;
  }
  return best;
}

/**
 * The capacity of one provider+model pair.
 *
 * Resolution order: exact model id → longest known prefix → the provider's floor →
 * {@link CONSERVATIVE_FALLBACK}. The id is matched without its `vendor/` prefix and
 * without any `:tag` suffix, so `zhipuai/glm-5v-turbo`, `glm-5v-turbo`, and
 * `glm-5v-turbo:free` all resolve to the same entry. Never throws, and never returns zero.
 *
 * @param provider - The configured provider, or `undefined` when the host has not
 *   resolved one yet (early startup, or a run assembled before dispatch).
 * @param model - The model id the provider will send, or `undefined` when unknown.
 * @returns The window, the output reservation, and whether the figure is model-specific.
 */
/**
 * Is this "model" a router alias — a request for the provider to choose?
 *
 * `openrouter/auto` normalises to the id `auto`, which is in no table: `capabilitiesFor`
 * falls to the provider floor and `supportsVision` to `false`, so the run assumes a
 * conservative window and is offered no `get_frame`. Both are the right defaults for an
 * unknown model and the wrong ones for a run that will be judged on how its frames look.
 * The orchestrator says so once, at the first turn.
 */
export function isRouterAlias(model: string | undefined): boolean {
  const id = normalizeModelId(model ?? '');
  return id === 'auto' || id === 'router' || id.endsWith('/auto');
}

/**
 * First-party services whose models share an id prefix, so the catalog can list them.
 *
 * An aggregator, a local daemon or a user's own server serves whatever it serves under ids of
 * its own (`anthropic/claude-sonnet-4.6`), which this table cannot spell.
 */
const FIRST_PARTY_MODEL_PREFIX: Partial<Record<ProviderName, string>> = {
  anthropic: 'claude-',
  google: 'gemini-',
  deepseek: 'deepseek-',
};

/** Catalog ids that are not chat models, or pin a dated build of one that is listed undated. */
const NOT_A_CHAT_MODEL =
  /-(?:image|tts|live|embedding|robotics|computer-use|omni|customtools)\b|-\d{8}$/;

/**
 * The chat models this build knows for a provider, newest version first.
 *
 * @param provider - The provider whose model list is wanted.
 * @returns Wire ids, or an empty list when the provider's ids cannot be known offline.
 */
export function knownModelIds(provider: ProviderName): readonly string[] {
  const prefix = FIRST_PARTY_MODEL_PREFIX[provider];
  if (prefix === undefined) return [];
  const version = (id: string): number => Number.parseFloat(versionText(id));
  return Object.keys(MODEL_CATALOG)
    .filter((id) => id.startsWith(prefix) && !NOT_A_CHAT_MODEL.test(id))
    .sort((a, b) => version(b) - version(a) || a.localeCompare(b));
}

/** `claude-opus-5-6` and `gemini-3.1-pro` both carry their version as the first number. */
function versionText(id: string): string {
  const match = /(\d+)(?:[.-](\d+))?/.exec(id);
  return match ? `${match[1]}.${match[2] ?? 0}` : '0';
}

export function capabilitiesFor(
  provider: ProviderName | undefined,
  model: string | undefined,
): ModelCapabilities {
  const fallback = (provider ? PROVIDER_DEFAULTS[provider] : undefined) ?? CONSERVATIVE_FALLBACK;
  if (!model) return fallback;

  const id = normalizeModelId(model);
  if (!id) return fallback;

  // `hasOwn`, not a plain lookup: the table is an object literal, so an id like
  // `toString` or `constructor` would otherwise "match" an inherited prototype member.
  if (Object.hasOwn(KNOWN_MODELS, id)) return resolved(KNOWN_MODELS[id]!, fallback);

  const prefix = longestPrefixMatch(id);
  if (prefix) return resolved(KNOWN_MODELS[prefix]!, fallback);

  log.debug('unknown model id — using the provider floor', { provider, model: id });
  return fallback;
}

/**
 * Model families this SDK will send images to.
 *
 * ## WHY a list, and why it is conservative
 *
 * There is no reliable cross-provider way to ask "can this model see?". The generated
 * catalog tracks context windows, not modalities, and an OpenAI-compatible gateway
 * happily accepts an `image_url` part for a text-only model and then either errors or —
 * worse — silently answers about nothing. Sending a frame to a model that cannot read it
 * is the expensive failure: the image is billed as input tokens and the answer is a
 * confident hallucination about a picture the model never saw.
 *
 * So this is an allowlist matched as a prefix on the normalized id, and the default is
 * NO. A vision model missing from it loses a capability the user can still get by other
 * means; a text model wrongly included produces made-up descriptions of their footage.
 *
 * Matched against {@link normalizeModelId}'s output — vendor prefix and `:tag` suffix
 * already stripped — so `openai/gpt-4o-mini`, `gpt-4o-mini` and `gpt-4o-mini:free` all hit
 * the same entry.
 */
const VISION_MODEL_PREFIXES: readonly string[] = Object.freeze([
  // Anthropic — every Claude 3 and later reads images.
  'claude-3',
  'claude-4',
  'claude-5',
  'claude-haiku',
  'claude-sonnet',
  'claude-opus',
  'claude-fable',
  // Google Gemini — vision across the line.
  'gemini-',
  // OpenAI (direct, Azure, OpenRouter).
  'gpt-4o',
  'gpt-4.1',
  'gpt-4-turbo',
  'gpt-4-vision',
  'gpt-5',
  'o3',
  'o4-mini',
  // Open-weight multimodal families served by NVIDIA NIM / Groq / Ollama / OpenRouter.
  'llama-3.2-11b-vision',
  'llama-3.2-90b-vision',
  'llama-4',
  'llava',
  'qwen2-vl',
  'qwen2.5-vl',
  'qwen3-vl',
  'pixtral',
  'internvl',
  'phi-3.5-vision',
  'phi-4-multimodal',
]);

/** The providers whose adapter marks the prompt prefix for the vendor to cache. */
const PREFIX_CACHING_PROVIDERS: ReadonlySet<ProviderName> = new Set([
  'anthropic',
  'claude-agent-sdk',
]);

/**
 * Does this provider bill a repeated prompt prefix at the cache rate?
 *
 * Both of these speak Anthropic's wire format, where the tool block comes first in the
 * cached prefix: changing one tool re-writes the system prompt and the whole run history to
 * the cache at up to twice the input price, while an unchanged block costs a tenth of its
 * size per call. So a caller holds the tool set still here, and keeps it small elsewhere.
 *
 * The gateways answer `false` although `langchain-chat.ts` forwards the marker to them:
 * whether it is honoured depends on the model behind the gateway, which is not known here.
 *
 * @param provider - The configured provider.
 * @returns `true` only when the adapter itself places cache breakpoints that are honoured.
 */
export function cachesPromptPrefix(provider: ProviderName): boolean {
  return PREFIX_CACHING_PROVIDERS.has(provider);
}

/**
 * Can this provider+model pair actually READ an image we attach to a message?
 *
 * Used to gate the frame-grab tool: a run driven by a text-only model must not be offered
 * a tool whose entire output is a picture. See {@link VISION_MODEL_PREFIXES} for why the
 * answer defaults to `false`.
 *
 * @param provider - The configured provider; `mock` is treated as sighted so tests and
 *   the no-key browser build can exercise the vision path deterministically.
 * @param model - The model id the provider will send.
 * @returns `true` only when the id matches a known multimodal family.
 */
export function supportsVision(
  provider: ProviderName | undefined,
  model: string | undefined,
): boolean {
  if (provider === 'mock') return true;
  const id = normalizeModelId(model ?? '');
  // The Claude Agent SDK serves Claude and nothing else, and it carries pictures as image
  // blocks in its one `SDKUserMessage` (`claude-agent-sdk.ts#renderMessages`). It was gated
  // off here until 2026-09-24 on the belief that its prompt could only be a string — which
  // left the desktop's default provider unable to look at a single frame of the footage it
  // was editing. Its short aliases (`opus`, `sonnet`, …) and an unset model (the adapter's
  // catalog default) are Claude too.
  if (provider === 'claude-agent-sdk') {
    return (
      id === '' ||
      AGENT_SDK_MODEL_ALIASES.has(id) ||
      VISION_MODEL_PREFIXES.some((prefix) => id.startsWith(prefix))
    );
  }
  // The current adapter deliberately sends text only; defer vision until its request
  // mapping is covered by this provider's end-to-end media workflow.
  if (provider === 'openai-codex') return false;
  if (!id) return false;
  return VISION_MODEL_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/** The Agent SDK's short model names; every one resolves to a Claude model that reads images. */
const AGENT_SDK_MODEL_ALIASES: ReadonlySet<string> = new Set([
  'opus',
  'sonnet',
  'haiku',
  'fable',
  'opusplan',
  'default',
]);
