/**
 * @framepilot/ai-sdk/providers/provider-defaults — the default model and endpoint for
 * each provider.
 *
 * These are values, not behaviour, and every layer needs them: the provider factory, the
 * LangChain adapters, `model-capabilities.ts` sizing context occupancy before the first
 * call, and the desktop/browser settings UI showing a placeholder.
 *
 * They lived inside the native adapters (`groq.ts` exported `GROQ_DEFAULT_MODEL`, and so
 * on) until 2026-08-07, when the native adapters were deleted (ADR 0105). The LangChain
 * adapters had been importing their defaults *from the implementations they replaced* —
 * which is why deleting those files could not be a deletion alone. Constants that outlive
 * every implementation belong in a module of their own.
 *
 * **Changing a default here changes which model a user talks to.** It is not a cosmetic
 * edit: `model-capabilities.ts` derives the context window from the model id, so a default
 * that names a model with a different window silently changes how much history fits.
 */
import type { ProviderConfig, ReasoningEffort } from './types.js';

/** Anthropic — the default agent model. */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-4-8';

/**
 * Claude via the user's Claude Code login — default model.
 *
 * A FULL catalog id, deliberately, not one of the Agent SDK's short aliases (`opus`,
 * `sonnet`). `model-capabilities.ts` resolves the context window by matching the id
 * against the generated catalog, and an alias matches nothing — which would leave the
 * context meter reading "assumed" on every turn and, per ADR 0169's sibling rule in
 * `orchestrator.ts`, stop the run budget from being sized at all.
 *
 * Sonnet, not Opus (maintainer decision 2026-09-14, TRACKING A4/E4): this provider spends
 * the user's subscription quota, and an Opus run burned it fast enough to cut a golden
 * batch short mid-case (TRACKING §Q3) while Sonnet scored 100% validity on the same cases.
 */
export const CLAUDE_AGENT_SDK_DEFAULT_MODEL = 'claude-sonnet-5';

/** OpenAI Codex-family model used by the desktop ChatGPT-login provider. */
export const OPENAI_CODEX_DEFAULT_MODEL = 'gpt-6-luna';

/** Groq — OpenAI-compatible endpoint and default model. */
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_DEFAULT_MODEL = 'llama-3.3-70b-versatile';

/** Google Gemini — REST root and default model. */
export const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const GOOGLE_DEFAULT_MODEL = 'gemini-2.5-flash';

/**
 * Ollama — local server. The `/v1` suffix is the OpenAI-compatible surface; LangChain's
 * `ChatOllama` speaks Ollama's own API at the root and 404s on `/v1`, which is why
 * `langchain-providers.ts` strips it. Kept with the suffix because that is what a host
 * configures and what the settings UI shows.
 */
export const OLLAMA_BASE_URL = 'http://localhost:11434/v1';
export const OLLAMA_DEFAULT_MODEL = 'llama3.2';

/** DeepSeek — OpenAI-compatible endpoint and default model. */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';

/** OpenRouter — OpenAI-compatible aggregator endpoint and default model. */
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_DEFAULT_MODEL = 'openai/gpt-4o-mini';

/**
 * Vercel AI Gateway — OpenAI-compatible aggregator endpoint and default model.
 *
 * The `/v1` suffix is the gateway's OpenAI-compatible surface (its other surface speaks
 * Anthropic's wire format, which this adapter does not use). Model ids are `provider/model`
 * slugs, like OpenRouter's, and the gateway rejects a bare id — so the default names a
 * vendor explicitly rather than borrowing `ANTHROPIC_DEFAULT_MODEL`.
 */
export const VERCEL_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1';
export const VERCEL_GATEWAY_DEFAULT_MODEL = 'anthropic/claude-sonnet-4.6';

/** NVIDIA NIM — OpenAI-compatible endpoint and default model. */
export const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const NVIDIA_DEFAULT_MODEL = 'meta/llama-3.1-70b-instruct';

/**
 * Generic OpenAI-compatible server — **deliberately no base URL constant**.
 *
 * Every other entry here names a service whose endpoint we know. This provider is the
 * host's own server (vLLM, LM Studio, llama.cpp, LiteLLM, a local subscription proxy),
 * so there is no address to default to and inventing one would be worse than useless: a
 * silent fallback to somebody else's API is exactly the failure this provider exists to
 * prevent. `langchain-openai-compatible.ts` fails with an actionable error instead.
 *
 * The model default is a placeholder for the same reason — an arbitrary server serves
 * arbitrary ids. `gpt-4o-mini` is chosen only because it is the id most widely mirrored
 * by OpenAI-compatible gateways, and because `model-capabilities.ts` needs *some* id to
 * size context with before the first call. A host that serves anything else sets it.
 */
export const OPENAI_COMPATIBLE_DEFAULT_MODEL = 'gpt-4o-mini';

/**
 * The thinking effort a request gets when it names none.
 *
 * The SDK's own default is `high` — chosen for an interactive Claude Code session, where
 * a person waits on one answer. Here every unlabelled request is a harness call that pays
 * per second of thinking: the classifier, the repair pass, the caption-emphasis and vision
 * judges, plan generation. The repair pass alone thought for 26 s and 12 s at that default
 * to propose no change in the two slowest recorded Claude turns (TRACKING.md §X4). The
 * orchestrator's displayed-reasoning path already treats `medium` as its floor, so the
 * adapter does the same for the rest rather than inherit a default meant for someone else.
 */
export const CLAUDE_AGENT_SDK_DEFAULT_EFFORT = 'medium' as const;

/**
 * The effort `claude-agent-sdk` sends. Here, not in the adapter, so the lazy wrapper can answer
 * `effortFor` before the adapter loads with the same rule the adapter sends by.
 *
 * @param config - The provider's configuration; its fixed effort wins.
 * @param requested - The effort the request names, if any.
 */
export function resolveClaudeAgentSdkEffort(
  config: Pick<ProviderConfig, 'reasoningEffort'>,
  requested: ReasoningEffort | undefined,
): ReasoningEffort {
  return config.reasoningEffort ?? requested ?? CLAUDE_AGENT_SDK_DEFAULT_EFFORT;
}

/**
 * The effort `openai-codex` sends, or `undefined` when it sends none and the model decides.
 *
 * @param config - The provider's configuration; its fixed effort wins.
 * @param requested - The effort the request names, if any.
 */
export function resolveOpenAiCodexEffort(
  config: Pick<ProviderConfig, 'reasoningEffort'>,
  requested: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  return config.reasoningEffort ?? requested;
}
