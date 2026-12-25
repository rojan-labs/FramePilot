/**
 * Which stretch of the programme's sound the monitor keeps decoded.
 *
 * Decoded sound costs its length (48 kHz stereo is 384 KB a second), so what is kept is measured
 * in programme time, not in files: from a little before the playhead to as far ahead as the
 * budget reaches, and of each source only what the clips in that stretch read. Keeping or dropping
 * whole files instead would decode one again at nearly every cut of an edit that moves between
 * several long recordings.
 *
 * Pure: `source-sounds.ts` decodes and holds what this asks for.
 */

/** One clip whose sound the programme plays, and how it reads its source. */
export interface SoundNeed {
  readonly assetId: string;
  /** Timeline seconds. */
  readonly start: number;
  readonly end: number;
  /** Source seconds. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
  /**
   * Source seconds per timeline second, or `null` when no part of the clip can play without all
   * of it (reversed, ramped, or normalized to its own peak).
   */
  readonly rate: number | null;
}

/** A stretch of a source, in its own seconds. `Infinity` reaches its end. */
export interface SourceSpan {
  readonly startSec: number;
  readonly endSec: number;
}

/** What to keep decoded: a stretch of the timeline, and what it reads of each source. */
export interface SoundWindow {
  readonly fromSec: number;
  readonly untilSec: number;
  /** From this playhead time on, a programme that continues past the window needs the next one. */
  readonly refillAtSec: number;
  /** Separate spans per source, sources in the order the playhead needs them. */
  readonly spans: ReadonlyMap<string, readonly SourceSpan[]>;
}

/** What a source plays within the next moments, of what the window keeps of it. */
export interface SoundLead {
  readonly assetId: string;
  readonly spans: readonly SourceSpan[];
  /** Whether the playhead is on a clip of it. */
  readonly playing: boolean;
}

/** Decoded bytes `spans` of a source take. */
export type SpanBytes = (assetId: string, spans: readonly SourceSpan[]) => number;

/**
 * Sound that must be on its way before the playhead gets there. Reading and decoding a file takes
 * seconds for minutes of sound, and several sources may be needed at once.
 */
const HORIZON_SEC = 60;
/**
 * What the playhead meets within this is decoded for every source before the rest of the window is
 * for any. The rest of a whole budget takes 1.8 s on an M1 Pro, 3.1 s when its rate is converted:
 * ten seconds outlast it on a machine half as fast, and take 25 to 45 ms to decode themselves.
 */
export const LEAD_SEC = 10;
/**
 * The rest of the window is put aside when sound the playhead meets within this is missing: after a
 * jump, but not each time a playing playhead has moved a second into its lead, which would hand the
 * scheduled sound over every second. It covers that second and the piece being decoded many times.
 */
export const SOON_SEC = LEAD_SEC / 2;
/** Kept behind the playhead, so playing the last moments again needs no decoding. */
const BEHIND_SEC = 30;
/**
 * Kept either side of what a clip reads, so nudging its trim or slip still has sound. Short: on an
 * edit of one-second shots, a second either side would leave the clips a third of the budget.
 */
const HANDLE_SEC = 0.5;
/** How closely the window's end is fitted to the budget. */
const FIT_SEC = 1;
/** Slack for comparing times that went through a sample index. */
const EPSILON_SEC = 1e-6;

/** Whether `outer` contains `inner`. */
export function spanContains(outer: SourceSpan, inner: SourceSpan): boolean {
  return (
    outer.startSec <= inner.startSec + EPSILON_SEC && outer.endSec >= inner.endSec - EPSILON_SEC
  );
}

export function spansMeet(a: SourceSpan, b: SourceSpan): boolean {
  return a.startSec < b.endSec && b.startSec < a.endSec;
}

/** What playing `need` between two timeline seconds inside it reads of its source. */
function readBetween(need: SoundNeed, fromSec: number, toSec: number): SourceSpan {
  if (need.rate === null) return { startSec: need.sourceStart, endSec: need.sourceEnd };
  return {
    startSec: need.sourceStart + (fromSec - need.start) * need.rate,
    endSec: need.sourceStart + (toSec - need.start) * need.rate,
  };
}

/** `needs` in the order the playhead at `atSec` meets them; the ones it has passed last. */
export function nearestFirst(needs: readonly SoundNeed[], atSec: number): SoundNeed[] {
  return [...needs].sort((a, b) => {
    const passed = Number(a.end <= atSec) - Number(b.end <= atSec);
    return passed !== 0 ? passed : a.start - b.start;
  });
}

/** `spans` in source order, the ones that touch as one. */
export function merged(spans: readonly SourceSpan[]): SourceSpan[] {
  const result: SourceSpan[] = [];
  for (const span of [...spans].sort((a, b) => a.startSec - b.startSec)) {
    const last = result.at(-1);
    if (last !== undefined && span.startSec <= last.endSec) {
      result[result.length - 1] = {
        startSec: last.startSec,
        endSec: Math.max(last.endSec, span.endSec),
      };
    } else {
      result.push(span);
    }
  }
  return result;
}

/** What the timeline between two seconds reads of each source, with handles. */
function spansBetween(
  needs: readonly SoundNeed[],
  fromSec: number,
  untilSec: number,
): Map<string, SourceSpan[]> {
  const spans = new Map<string, SourceSpan[]>();
  for (const need of needs) {
    if (need.end <= fromSec || need.start >= untilSec) continue;
    const read = readBetween(need, Math.max(need.start, fromSec), Math.min(need.end, untilSec));
    const padded = {
      startSec: Math.max(0, read.startSec - HANDLE_SEC),
      endSec: read.endSec + HANDLE_SEC,
    };
    const known = spans.get(need.assetId);
    if (known) known.push(padded);
    else spans.set(need.assetId, [padded]);
  }
  for (const [assetId, list] of spans) spans.set(assetId, merged(list));
  return spans;
}

/**
 * The longest stretch of the programme around `atSec` whose sound fits `budgetBytes`.
 *
 * The next {@link HORIZON_SEC} is kept even when it does not fit, which takes a clip that can only
 * be held whole (see {@link SoundNeed.rate}) and is longer than the budget. The window then gets
 * half a budget on top: ending at the horizon, it would be decoded again every half minute.
 */
export function soundWindowAt(
  needs: readonly SoundNeed[],
  atSec: number,
  budgetBytes: number,
  spanBytes: SpanBytes,
): SoundWindow {
  const ordered = nearestFirst(needs, atSec);
  const programEnd = needs.reduce((end, need) => Math.max(end, need.end), atSec);
  const bytesBetween = (fromSec: number, untilSec: number): number => {
    let bytes = 0;
    for (const [assetId, spans] of spansBetween(ordered, fromSec, untilSec)) {
      bytes += spanBytes(assetId, spans);
    }
    return bytes;
  };
  const nearest = Math.min(programEnd, atSec + HORIZON_SEC);
  const behind = Math.max(0, atSec - BEHIND_SEC);
  const fromSec = bytesBetween(behind, nearest) <= budgetBytes ? behind : atSec;
  const leastBytes = bytesBetween(fromSec, nearest);
  const limit = leastBytes <= budgetBytes ? budgetBytes : leastBytes + budgetBytes / 2;
  let untilSec = nearest;
  let tooFar = programEnd;
  if (bytesBetween(fromSec, programEnd) <= limit) untilSec = programEnd;
  while (tooFar - untilSec > FIT_SEC) {
    const middle = (untilSec + tooFar) / 2;
    if (bytesBetween(fromSec, middle) <= limit) untilSec = middle;
    else tooFar = middle;
  }
  return {
    fromSec,
    untilSec,
    refillAtSec: untilSec - Math.min(HORIZON_SEC, (untilSec - atSec) / 2),
    spans: spansBetween(ordered, fromSec, untilSec),
  };
}

/**
 * Whether `window` still serves a playhead at `atSec`: it is inside, not about to run out, and
 * what the programme plays next is in it (an edit, an unmuted track or a solo may bring in sound
 * it never had).
 */
export function windowServes(
  window: SoundWindow,
  needs: readonly SoundNeed[],
  atSec: number,
): boolean {
  if (atSec < window.fromSec) return false;
  if (atSec >= window.refillAtSec && needs.some((need) => need.end > window.untilSec)) return false;
  const soonSec = Math.min(window.untilSec, atSec + HORIZON_SEC);
  return needs.every((need) => {
    if (need.end <= atSec || need.start >= soonSec) return true;
    const read = readBetween(need, Math.max(need.start, atSec), Math.min(need.end, soonSec));
    return (window.spans.get(need.assetId) ?? []).some((span) => spanContains(span, read));
  });
}

/**
 * What the next `withinSec` play of each source, nearest first. Never more than `window`
 * keeps: anything else would be let go of as soon as it was decoded.
 */
export function soundLeadsAt(
  window: SoundWindow,
  needs: readonly SoundNeed[],
  atSec: number,
  withinSec: number,
): SoundLead[] {
  const untilSec = atSec + withinSec;
  const soon = needs.filter((need) => need.end > atSec && need.start < untilSec);
  const playing = new Set(soon.filter((need) => need.start <= atSec).map((need) => need.assetId));
  const reads = spansBetween(nearestFirst(soon, atSec), atSec, untilSec);
  return [...reads].map(([assetId, spans]) => ({
    assetId,
    spans: spans.flatMap((span) => partsInside(span, window.spans.get(assetId) ?? [])),
    playing: playing.has(assetId),
  }));
}

/** The parts of `span` inside `kept`. */
function partsInside(span: SourceSpan, kept: readonly SourceSpan[]): SourceSpan[] {
  return kept
    .map(({ startSec, endSec }) => ({
      startSec: Math.max(span.startSec, startSec),
      endSec: Math.min(span.endSec, endSec),
    }))
    .filter(({ startSec, endSec }) => startSec < endSec);
}
