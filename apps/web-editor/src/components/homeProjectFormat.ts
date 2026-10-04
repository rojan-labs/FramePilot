/**
 * Pure formatting for the home screen's project tiles: how a frame, a frame rate and a date
 * read, and where a project's frame sits inside its monitor. Kept apart from the component
 * so each rule is unit-tested on its own.
 */

/** A project's output frame (see `ProjectListFrame`). */
export interface TileFrame {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

/** The monitor every tile shows its frame in: a 16:9 program monitor. */
export const MONITOR_ASPECT = 16 / 9;

/**
 * Ratios editors say out loud, matched within 1%. A 1920×1080 frame reduces to 16:9 by
 * itself, but 4096×2160 or 1998×1080 only read right as their conventional name.
 */
const NAMED_RATIOS: readonly { readonly label: string; readonly value: number }[] = [
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
  { label: '1:1', value: 1 },
  { label: '4:5', value: 4 / 5 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
  { label: '1.85:1', value: 1.85 },
  { label: '2.39:1', value: 2.39 },
  { label: '1.9:1', value: 256 / 135 },
];

/** Largest terms a reduced ratio may keep before it reads as noise ("683:384"). */
const MAX_RATIO_TERM = 21;

/** Tolerance for matching a named ratio. */
const RATIO_TOLERANCE = 0.01;

const greatestCommonDivisor = (a: number, b: number): number =>
  b === 0 ? a : greatestCommonDivisor(b, a % b);

/**
 * The frame's shape as an editor names it: "16:9", "9:16", "2.39:1".
 *
 * @param width - Frame width in pixels.
 * @param height - Frame height in pixels.
 * @returns The ratio label, or `null` for a degenerate frame.
 */
export function aspectLabel(width: number, height: number): string | null {
  if (!(width > 0) || !(height > 0)) return null;
  const value = width / height;
  const named = NAMED_RATIOS.find(
    (ratio) => Math.abs(value - ratio.value) / ratio.value <= RATIO_TOLERANCE,
  );
  if (named) return named.label;
  if (Number.isInteger(width) && Number.isInteger(height)) {
    const divisor = greatestCommonDivisor(width, height);
    const [a, b] = [width / divisor, height / divisor];
    if (a <= MAX_RATIO_TERM && b <= MAX_RATIO_TERM) return `${a}:${b}`;
  }
  return value >= 1 ? `${value.toFixed(2)}:1` : `1:${(1 / value).toFixed(2)}`;
}

const FPS_FORMAT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

/** "30 fps", "29.97 fps". */
export function fpsLabel(fps: number): string {
  return `${FPS_FORMAT.format(fps)} fps`;
}

/** "1080 × 1920". */
export function sizeLabel(frame: TileFrame): string {
  return `${frame.width} × ${frame.height}`;
}

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const LONG_DATE = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/** Whole calendar days between two instants, in local time. */
function calendarDaysBetween(earlier: number, later: number): number {
  const startOf = (ms: number): number => {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  return Math.round((startOf(later) - startOf(earlier)) / DAY_MS);
}

/**
 * A tile's date: "Today", "Yesterday", "3 days ago", then "Mar 5" (with the year once it is
 * not this year). Calendar days, not 24-hour windows: something opened at 23:50 yesterday
 * reads "Yesterday" at 00:10, not "Today".
 */
export function relativeDay(ms: number, now: number = Date.now()): string {
  const days = calendarDaysBetween(ms, now);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < WEEK_DAYS) return `${days} days ago`;
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? SHORT_DATE : LONG_DATE).format(ms);
}

/** The featured tile's longer date: "today at 14:32", "yesterday at 09:05", "on Mar 5". */
export function relativeMoment(ms: number, now: number = Date.now()): string {
  const days = calendarDaysBetween(ms, now);
  if (days <= 0) return `today at ${TIME.format(ms)}`;
  if (days === 1) return `yesterday at ${TIME.format(ms)}`;
  if (days < WEEK_DAYS) return `${days} days ago`;
  return `on ${relativeDay(ms, now)}`;
}

/**
 * Where a project's frame sits in the 16:9 monitor, as percentages of the monitor: a wider
 * frame letterboxes (full width), a taller one pillarboxes (full height). Computed rather
 * than left to CSS so the box has its final size before any poster loads.
 */
export function frameBox(frame: Pick<TileFrame, 'width' | 'height'>): {
  readonly widthPct: number;
  readonly heightPct: number;
} {
  const aspect = frame.width / frame.height;
  if (!(aspect > 0) || !Number.isFinite(aspect)) return { widthPct: 100, heightPct: 100 };
  return aspect >= MONITOR_ASPECT
    ? { widthPct: 100, heightPct: (MONITOR_ASPECT / aspect) * 100 }
    : { widthPct: (aspect / MONITOR_ASPECT) * 100, heightPct: 100 };
}

/** Case- and accent-insensitive form used for search ("Jatrā" matches "jatra"). */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

/** True when every word of the query appears in the name, in any order. */
export function matchesQuery(name: string, query: string): boolean {
  const words = searchKey(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = searchKey(name);
  return words.every((word) => haystack.includes(word));
}

/**
 * The date groups the bin is organised into, newest first. Coarse on purpose: a tile already
 * says "Today" or "Yesterday", and day-sized groups of two or three projects each left a
 * mostly empty row apiece.
 */
export const DAY_GROUPS = ['This week', 'This month', 'Earlier'] as const;
export type DayGroup = (typeof DAY_GROUPS)[number];

/** Days back that still count as "This week" / "This month". */
const WEEK_SPAN_DAYS = 7;
const MONTH_SPAN_DAYS = 30;

/**
 * Which group a date falls in. Rolling spans rather than calendar weeks: on a Monday,
 * Friday's project is still "This week", which is how people remember it.
 */
export function dayGroup(ms: number, now: number = Date.now()): DayGroup {
  if (!(ms > 0)) return 'Earlier';
  const days = calendarDaysBetween(ms, now);
  if (days < WEEK_SPAN_DAYS) return 'This week';
  if (days < MONTH_SPAN_DAYS) return 'This month';
  return 'Earlier';
}

/**
 * Split items into date groups, newest group first, each newest first. Empty groups are
 * left out.
 *
 * @param items - Anything with a `date` in epoch milliseconds.
 * @param now - The reference instant (injected for tests).
 */
export function groupByDay<T extends { readonly date: number }>(
  items: readonly T[],
  now: number = Date.now(),
): { readonly label: DayGroup; readonly items: readonly T[] }[] {
  const byGroup = new Map<DayGroup, T[]>();
  for (const item of items) {
    const label = dayGroup(item.date, now);
    const bucket = byGroup.get(label) ?? [];
    bucket.push(item);
    byGroup.set(label, bucket);
  }
  return DAY_GROUPS.filter((label) => byGroup.has(label)).map((label) => ({
    label,
    items: [...byGroup.get(label)!].sort((a, b) => b.date - a.date),
  }));
}
