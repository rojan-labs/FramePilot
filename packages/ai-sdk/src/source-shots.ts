/**
 * @framepilot/ai-sdk/source-shots: which shot of its own source a clip is showing.
 *
 * WHY: a source file is not one shot. A finished film, a news reel or a programmed camera file
 * holds cuts of its own, and the checks read "same file on both sides" as "same shot on both
 * sides": a trailer cut from one film failed its review on every correct cut. The shot ledger
 * already knows where a measured source cuts, so "are these the same shot?" is answered here,
 * once, for every check that asks.
 *
 * `undefined` always means the source was never measured, which is not the same as having no
 * cuts: a single take that was measured has an empty list.
 */
import { SOURCE_FRAME_SLACK_SECONDS, videoSourceTime } from '@framepilot/editor-core';
import type { Clip } from '@framepilot/timeline-schema';
import type { LedgerSnapshot } from './ledger.js';

/** The source seconds each measured source cuts at, ascending. Plain data: it keys caches. */
export type SourceCuts = Readonly<Record<string, readonly number[]>>;

/** The part of a clip that decides which source second it shows. */
type SourceReader = Pick<
  Clip,
  'assetId' | 'start' | 'end' | 'sourceStart' | 'sourceEnd' | 'speed' | 'speedRamp'
>;

/**
 * The cuts inside each source, from the run's shot ledger.
 *
 * Only measured rows count, and a duration split inside one take is not a cut.
 *
 * @param ledger - The run's snapshot, if it has one.
 * @returns The cuts by asset id, or `undefined` when no source was measured.
 */
export function knownSourceCuts(ledger: LedgerSnapshot | null | undefined): SourceCuts | undefined {
  const cuts: Record<string, number[]> = {};
  for (const shot of ledger?.shots ?? []) {
    if (!shot.measured) continue;
    const own = (cuts[shot.assetId] ??= []);
    if (shot.t0 > 0 && !shot.splitOf) own.push(shot.t0);
  }
  for (const own of Object.values(cuts)) own.sort((a, b) => a - b);
  return Object.keys(cuts).length > 0 ? cuts : undefined;
}

/**
 * The shot of its source a clip shows at a sequence instant, counted from 0.
 *
 * @param seconds - Where on the sequence; held to the clip's own span.
 * @param fps - The sequence rate, which steps a reversed clip back from its out-point.
 * @returns The shot's number, or `undefined` when the source was not measured.
 */
export function sourceShotAt(
  cuts: SourceCuts | undefined,
  clip: SourceReader,
  seconds: number,
  fps: number,
): number | undefined {
  const own = cuts?.[clip.assetId];
  if (own === undefined) return undefined;
  const local = Math.min(Math.max(seconds - clip.start, 0), clip.end - clip.start);
  const shown = videoSourceTime(clip, local, fps, null);
  if (shown === null) return undefined;
  return own.filter((cut) => cut <= shown + SOURCE_FRAME_SLACK_SECONDS).length;
}

/**
 * Does a cut join one source shot to itself?
 *
 * @param at - The sequence second the picture changes from `from` to `to`.
 * @returns `undefined` when it is not known.
 */
export function joinsSameSourceShot(
  cuts: SourceCuts | undefined,
  from: SourceReader,
  to: SourceReader,
  at: number,
  fps: number,
): boolean | undefined {
  if (from.assetId !== to.assetId) return false;
  const last = sourceShotAt(cuts, from, at - 1 / fps, fps);
  const first = sourceShotAt(cuts, to, at, fps);
  return last === undefined || first === undefined ? undefined : last === first;
}
