/**
 * Model ids picked before, per provider. Aggregators and local servers have no list this app
 * can read, so without these a person moving between two models would retype the id each time.
 */
import type { AiProviderName } from '@framepilot/shared-types';

export type RecentModels = Partial<Record<AiProviderName, readonly string[]>>;

const STORAGE_KEY = 'framepilot.ai.recentModels';
const RECENT_LIMIT = 5;

export function loadRecentModels(): RecentModels {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).map(([provider, ids]) => [
        provider,
        Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
      ]),
    );
  } catch {
    return {};
  }
}

/** Put a model at the front of its provider's recents and save them. */
export function rememberModel(
  recents: RecentModels,
  provider: AiProviderName,
  model: string,
): RecentModels {
  const others = (recents[provider] ?? []).filter((id) => id !== model);
  const next = { ...recents, [provider]: [model, ...others].slice(0, RECENT_LIMIT) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* Storage unavailable: the list lasts for this session. */
  }
  return next;
}
