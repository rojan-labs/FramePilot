/**
 * The model the harness puts under test: `--model` and `--reasoning-effort` layered over the
 * config Settings → AI resolves, in memory only. `ai-config.json` belongs to the app and is
 * never written from here.
 */
import type { ModelTier, ProviderConfig } from '@framepilot/ai-sdk';
import type { AiReasoningEffort } from '@framepilot/shared-types';
import {
  isReasoningEffort,
  LOGIN_REASONING_PROVIDERS,
  REASONING_EFFORTS,
} from '../electron/ai/ai-config.js';
import type { AiProviderName } from '../electron/ipc/contract.js';

export interface RunModelOverride {
  /** The run's provider. Configs for any other provider are left as resolved. */
  readonly provider: AiProviderName;
  readonly model?: string;
  readonly reasoningEffort?: AiReasoningEffort;
}

/**
 * Validate the two flags against the run's provider.
 *
 * A flag the provider would ignore is refused: `summary.json` would otherwise name a model or
 * an effort that no call used.
 *
 * @param provider - The provider the run uses.
 * @param flags - Raw `--model` / `--reasoning-effort` values; `undefined` when not passed.
 * @returns The override to hand to {@link applyRunModel}.
 * @throws If a value is empty, unknown, or has no effect on this provider.
 */
export function parseRunModelOverride(
  provider: AiProviderName,
  flags: { readonly model?: string | undefined; readonly reasoningEffort?: string | undefined },
): RunModelOverride {
  const model = flags.model?.trim();
  if (model === '') throw new Error('--model needs a model id, for example "claude-opus-5-6".');
  if (model !== undefined && provider === 'mock') {
    throw new Error(
      '--model has no effect on the mock provider. Leave it out, or pass a real --provider.',
    );
  }
  const effort = flags.reasoningEffort;
  if (effort === undefined) return { provider, ...(model === undefined ? {} : { model }) };
  if (!isReasoningEffort(effort)) {
    throw new Error(
      `--reasoning-effort "${effort}" is not supported. Expected one of: ${REASONING_EFFORTS.join(', ')}.`,
    );
  }
  if (!LOGIN_REASONING_PROVIDERS.some((name) => name === provider)) {
    throw new Error(
      `--reasoning-effort has no effect on provider "${provider}". It applies to: ${LOGIN_REASONING_PROVIDERS.join(', ')}.`,
    );
  }
  return { provider, ...(model === undefined ? {} : { model }), reasoningEffort: effort };
}

/**
 * Layer the override on one resolved config.
 *
 * @param config - A config the app's store resolved.
 * @param override - The run's override.
 * @returns The config the run uses; unchanged when it belongs to another provider.
 */
export function applyRunModel(config: ProviderConfig, override: RunModelOverride): ProviderConfig {
  if (config.name !== override.provider) return config;
  return {
    ...config,
    ...(override.model === undefined ? {} : { model: override.model }),
    ...(override.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: override.reasoningEffort }),
  };
}

/**
 * Layer the override on the per-tier configs.
 *
 * A tier with `FRAMEPILOT_TIER_<TIER>_MODEL` set names its model on purpose and keeps it. A
 * tier that names only the run's provider means "that provider's model", so it follows the
 * run. The resolved config cannot tell the two apart, hence the read of the variable.
 *
 * @param configs - Tier configs from `AiConfigStore.resolveTierConfigs`.
 * @param override - The run's override.
 * @param env - Environment the tiers were resolved from.
 * @returns The tier configs the run uses.
 */
export function applyRunModelToTiers(
  configs: Partial<Record<ModelTier, ProviderConfig>>,
  override: RunModelOverride,
  env: Record<string, string | undefined> = process.env,
): Partial<Record<ModelTier, ProviderConfig>> {
  const applied: Partial<Record<ModelTier, ProviderConfig>> = {};
  for (const [tier, config] of Object.entries(configs) as [ModelTier, ProviderConfig][]) {
    const namesItsModel = Boolean(env[`FRAMEPILOT_TIER_${tier.toUpperCase()}_MODEL`]?.trim());
    applied[tier] = namesItsModel ? config : applyRunModel(config, override);
  }
  return applied;
}
