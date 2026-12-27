/**
 * @framepilot/ai-sdk/pauses: where each recording's speech stops, as measured in its sound.
 *
 * WHY: a transcript's word times are off by 0.17 to 0.48 s (median, next to a pause), so an edge
 * the transcript puts inside a word is often in the pause beside it. A documentary cut wholly in
 * its narrator's pauses was told that six of its edges went through words (ADR 0217). Whether a
 * cut goes through a word is a question about the sound, and the engine has measured it.
 */
import type { LedgerSnapshot } from './ledger.js';

/** One pause, `[start, end]` in the asset's own seconds. */
export type Pause = readonly [number, number];

/** Each measured asset's pauses, in order. An asset that is absent was never measured. */
export type SourcePauses = Readonly<Record<string, readonly Pause[]>>;

/**
 * The least of a word anyone hears, in seconds as played: shorter than a consonant. An edge this
 * close to a pause leaves or takes nothing a listener would miss.
 */
export const HEARABLE_SECONDS = 0.05;

/**
 * The pauses of every asset the run's ledger has them for.
 *
 * @param ledger - The run's snapshot, if it has one.
 * @returns The pauses by asset id, or `undefined` when none was measured.
 */
export function knownPauses(ledger: LedgerSnapshot | null | undefined): SourcePauses | undefined {
  const known = (ledger?.pauses ?? []).flatMap(({ assetId, ranges }) =>
    ranges === null ? [] : [[assetId, ranges] as const],
  );
  return known.length > 0 ? Object.fromEntries(known) : undefined;
}

/**
 * The pause an edge falls in, so that a cut there goes through no sound.
 *
 * @param pauses - The measured pauses, if any.
 * @param assetId - The asset the edge reads.
 * @param sourceSeconds - Where in the asset the edge is.
 * @param speed - How fast the clip plays, which decides how much of a word is heard.
 * @returns The pause, or `undefined` when there is sound at the edge or nobody measured it.
 */
export function pauseAt(
  pauses: SourcePauses | undefined,
  assetId: string,
  sourceSeconds: number,
  speed: number,
): Pause | undefined {
  const slack = HEARABLE_SECONDS * speed;
  return pauses?.[assetId]?.find(
    ([start, end]) => sourceSeconds >= start - slack && sourceSeconds <= end + slack,
  );
}
