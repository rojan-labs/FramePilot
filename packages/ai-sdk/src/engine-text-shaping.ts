/**
 * @framepilot/ai-sdk/engine-text-shaping: whether the running engine shapes text (ADR 0210).
 *
 * Shaping needs FriBiDi beside the engine. The installer carries it; a source checkout that never
 * ran `pnpm engine:fribidi`, or an older engine, may not have it. The engine then still exports,
 * with the letters of Hindi, Arabic or Thai unjoined, so whoever warns about that has to ask the
 * engine rather than assume either way.
 */

/**
 * What a `GET /health` answer says about shaping.
 *
 * @param response - The engine's answer. Its body is read here.
 * @returns `true` only when the engine says it shapes text; an engine that does not mention it,
 *   answers with an error or answers something unreadable is taken not to.
 */
export async function shapesTextFromHealth(response: Response): Promise<boolean> {
  if (!response.ok) return false;
  try {
    const health = (await response.json()) as { readonly shapesText?: unknown } | null;
    return health?.shapesText === true;
  } catch {
    return false;
  }
}
