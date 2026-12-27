/**
 * @framepilot/ai-sdk/source-use: which seconds of a source are in the film, and which are left.
 *
 * WHY: the bin said only that a source was placed. A travel run told its client that every hiker
 * shot was "already in the film" when it had used 3 s of clips that run 15 s. The clip rows give
 * timeline seconds, so nothing in the project view answered "what is left of this shot?". This is
 * that join, printed on the source's own bin row. It is a fact for the run to weigh (ADR 0199).
 *
 * All times are source seconds. A clip's `sourceStart`–`sourceEnd` is the footage it consumes at
 * any speed and in either direction, so neither has to be undone here; only a freeze differs.
 */
import { repeatedSourcePairs } from '@framepilot/editor-core';
import type { Asset, Clip, Project } from '@framepilot/timeline-schema';
import { shotWords } from './kernel/context/shot-words.js';
import type { LedgerSnapshot, ShotRecord } from './ledger.js';

/** `[from, to)` in source seconds. */
type Range = readonly [number, number];

/** Past this many stretches a row gives a total; a recording cut in 50 places is not 50 ranges. */
const MAX_NAMED_RANGES = 3;

/** An unused stretch shorter than this is counted in the total but not offered by name. */
const MIN_NAMED_SECONDS = 1;

/** Overlap below this is a cut point rounded to the frame grid, not a shot that was used. */
const TOUCH_SECONDS = 0.1;

/** Longest a shot's description may run inside a bin row. */
const SHOT_WORDS_CHARS = 40;

const TENTHS = 10;
/** Absorbs float noise (6.3999999) before rounding a range inward. */
const ROUNDING_SLACK = 1e-6;

interface SourceClips {
  /** Clips whose picture is on screen. */
  readonly seen: Clip[];
  /** Clips on an audio track, which play sound and no picture. */
  readonly heard: Clip[];
}

const length = ([from, to]: Range): number => to - from;
const total = (ranges: readonly Range[]): number => ranges.reduce((sum, r) => sum + length(r), 0);
const seconds = (value: number): string => String(Math.round(value * TENTHS) / TENTHS);

function union(ranges: readonly Range[]): Range[] {
  const merged: [number, number][] = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last !== undefined && from <= last[1] + ROUNDING_SLACK) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** What `used` leaves of a source `duration` seconds long. */
function remainder(used: readonly Range[], duration: number): Range[] {
  const left: Range[] = [];
  let at = 0;
  for (const [from, to] of used) {
    if (from > at) left.push([at, Math.min(from, duration)]);
    at = Math.max(at, to);
  }
  if (at < duration) left.push([at, duration]);
  return left;
}

/** The footage a clip consumes. A freeze holds one frame however long it lasts. */
function consumed(clip: Clip, duration: number, fps: number): Range {
  const from = Math.max(0, clip.sourceStart);
  const to = clip.speed === 0 ? from + 1 / fps : clip.sourceEnd;
  return [Math.min(from, duration), Math.min(to, duration)];
}

function printRanges(ranges: readonly Range[]): string {
  return ranges.map(([from, to]) => `${seconds(from)}–${seconds(to)}`).join(', ');
}

/** Rounded inward, so a cut made on the printed seconds never reaches into the used ones. */
function inward([from, to]: Range): Range {
  return [
    Math.ceil(from * TENTHS - ROUNDING_SLACK) / TENTHS,
    Math.floor(to * TENTHS + ROUNDING_SLACK) / TENTHS,
  ];
}

/** The longest ranges worth offering, in source order. */
function longest<T>(items: readonly T[], rangeOf: (item: T) => Range): T[] {
  return items
    .filter((item) => length(rangeOf(item)) >= MIN_NAMED_SECONDS)
    .sort((a, b) => length(rangeOf(b)) - length(rangeOf(a)))
    .slice(0, MAX_NAMED_RANGES)
    .sort((a, b) => rangeOf(a)[0] - rangeOf(b)[0]);
}

const shotRange = (shot: ShotRecord): Range => [shot.t0, shot.t1];

function describeShot(shot: ShotRecord): string {
  const { measured = null, labelled = null, described = null } = shot;
  return shotWords({ measured, labelled, described }, SHOT_WORDS_CHARS);
}

/** Each source's shots in order. A duration split of one long take belongs to the take. */
function shotsBySource(ledger: LedgerSnapshot | null | undefined): Map<string, ShotRecord[]> {
  const bySource = new Map<string, ShotRecord[]>();
  for (const shot of [...(ledger?.shots ?? [])].sort((a, b) => a.t0 - b.t0)) {
    const own = bySource.get(shot.assetId) ?? [];
    const take = own[own.length - 1];
    if (shot.splitOf && take !== undefined) own[own.length - 1] = { ...take, t1: shot.t1 };
    else own.push(shot);
    bySource.set(shot.assetId, own);
  }
  return bySource;
}

/**
 * The unused shots of a source that holds several, e.g. a finished film or a camera reel; `''`
 * when none is long enough to name.
 */
function unusedShots(shots: readonly ShotRecord[], used: readonly Range[]): string {
  const unused = shots.filter((shot) =>
    used.every(([from, to]) => Math.min(to, shot.t1) - Math.max(from, shot.t0) < TOUCH_SECONDS),
  );
  const named = longest(unused, shotRange).map((shot) =>
    `${printRanges([inward(shotRange(shot))])} ${describeShot(shot)}`.trimEnd(),
  );
  if (named.length === 0) return '';
  const label = named.length < unused.length ? ', longest' : ':';
  return `${String(unused.length)} of ${String(shots.length)} shots not used${label} ${named.join('; ')}`;
}

/** A stretch of a multi-shot source runs across its cuts, so there the shots are named instead. */
function printUnused(left: readonly Range[], shotsLeft: string): string {
  const named = longest(left, (range) => range);
  const sum = `${seconds(total(left))}s not used`;
  if (shotsLeft !== '') return `${sum} · ${shotsLeft}`;
  if (named.length === 0) return sum;
  const label = named.length < left.length ? ', longest' : ':';
  return `${sum}${label} ${printRanges(named.map(inward))}`;
}

function printUsed(label: string, used: readonly Range[]): string {
  return used.length <= MAX_NAMED_RANGES
    ? `${label} ${printRanges(used)}`
    : `${label} ${seconds(total(used))}s in ${String(used.length)} stretches`;
}

/** Every asset's clips that reach the film, split into picture and sound-only. */
function clipsBySource(project: Project): ReadonlyMap<string, SourceClips> {
  const kinds = new Map(project.assets.map((asset) => [asset.id, asset.kind]));
  const bySource = new Map<string, SourceClips>();
  for (const track of project.timeline.tracks) {
    const soundOnly = track.type === 'audio';
    if (soundOnly ? track.muted === true : track.hidden === true) continue;
    for (const clip of track.clips) {
      const entry = bySource.get(clip.assetId) ?? { seen: [], heard: [] };
      const isSound = soundOnly || kinds.get(clip.assetId) === 'audio';
      (isSound ? entry.heard : entry.seen).push(clip);
      bySource.set(clip.assetId, entry);
    }
  }
  return bySource;
}

/** The source seconds two clips at different times both show, by asset. */
function repeatedRanges(project: Project): ReadonlyMap<string, Range[]> {
  const hidden = new Set(
    project.timeline.tracks
      .filter((track) => track.hidden === true)
      .flatMap((track) => track.clips.map((clip) => clip.id)),
  );
  const repeats = new Map<string, Range[]>();
  for (const [a, b] of repeatedSourcePairs(project)) {
    if (hidden.has(a.id) || hidden.has(b.id)) continue;
    const shared: Range = [
      Math.max(a.sourceStart, b.sourceStart),
      Math.min(a.sourceEnd, b.sourceEnd),
    ];
    // Pushed, not copied: 900 clips of one take are 400,000 pairs, and this runs every turn.
    const own = repeats.get(a.assetId);
    if (own === undefined) repeats.set(a.assetId, [shared]);
    else own.push(shared);
  }
  return repeats;
}

function describeSource(
  asset: Asset,
  duration: number,
  clips: SourceClips,
  fps: number,
  repeats: readonly Range[],
  shots: readonly ShotRecord[],
): string {
  const rangesOf = (list: readonly Clip[]): Range[] =>
    union(list.map((clip) => consumed(clip, duration, fps)));
  const heard = rangesOf(clips.heard);
  const isAudio = asset.kind === 'audio';
  const used = isAudio ? heard : rangesOf(clips.seen);
  const parts: string[] = [];
  if (used.length > 0) {
    const whole = total(remainder(used, duration)) < TOUCH_SECONDS;
    const count = (isAudio ? clips.heard : clips.seen).length;
    // Several clips in one stretch is one shot cut up and returned to, which the range hides.
    const over = count > used.length ? ` over ${String(count)} clips` : '';
    parts.push((whole ? 'all of it in the film' : printUsed('in the film', used)) + over);
    if (repeats.length > 0) parts.push(printUsed('shown more than once', union(repeats)));
    if (!whole) {
      const shotsLeft = shots.length > 1 ? unusedShots(shots, used) : '';
      parts.push(printUnused(remainder(used, duration), shotsLeft));
    }
  }
  if (!isAudio && heard.length > 0) {
    parts.push(printUsed(used.length > 0 ? 'sound alone' : 'picture not used, sound alone', heard));
  }
  return parts.join(' · ');
}

/**
 * What each placed source has in the film and what it has left, ready for its bin row.
 *
 * Absent from the map: a source that is not placed, one that reaches the film nowhere (a hidden
 * or muted track), and one with no length to be part-used (a still, a sticker, an unprobed file).
 *
 * @param project - The project as it stands now.
 * @param ledger - The run's shot ledger; names the unused shots of a source that holds several.
 * @returns The words by asset id.
 */
export function sourceUse(
  project: Project,
  ledger?: LedgerSnapshot | null,
): ReadonlyMap<string, string> {
  const placed = clipsBySource(project);
  const repeats = repeatedRanges(project);
  const shots = shotsBySource(ledger);
  const words = new Map<string, string>();
  for (const asset of project.assets) {
    const clips = placed.get(asset.id);
    const duration = asset.durationSeconds;
    if (clips === undefined || asset.kind === 'image' || !duration) continue;
    words.set(
      asset.id,
      describeSource(
        asset,
        duration,
        clips,
        project.fps,
        repeats.get(asset.id) ?? [],
        shots.get(asset.id) ?? [],
      ),
    );
  }
  return words;
}
