/**
 * @framepilot/ai-sdk/providers/cache-refresh — the request that keeps a cached prompt alive.
 */
import type { AiCompletionRequest } from './types.js';

/** The whole ask of a refresh: the answer is thrown away, so it should be one token long. */
export const CACHE_REFRESH_PROMPT = 'Reply with the single word ok.';

/**
 * `request` cut down to the part a provider has cached, plus one short ask.
 *
 * The cut is after the last `historyBoundary` message, or the last `cacheBoundary` one when the
 * run has no history yet. System messages after the cut stay, because an adapter may move them
 * to the system prompt, in front of the cut. Tools and reasoning effort stay as they were: a
 * change to either makes the provider treat the messages as a different prompt.
 *
 * @param request - The run's last real request.
 * @returns The refresh request, or `undefined` when the request marks nothing as cached.
 */
export function cacheRefreshRequest(request: AiCompletionRequest): AiCompletionRequest | undefined {
  const { messages } = request;
  const historyEnd = messages.map((m) => m.historyBoundary === true).lastIndexOf(true);
  const cachedEnd =
    historyEnd >= 0 ? historyEnd : messages.map((m) => m.cacheBoundary === true).lastIndexOf(true);
  if (cachedEnd < 0) return undefined;
  return {
    ...request,
    messages: [
      ...messages.filter((message, index) => index <= cachedEnd || message.role === 'system'),
      { role: 'user', content: CACHE_REFRESH_PROMPT },
    ],
  };
}
