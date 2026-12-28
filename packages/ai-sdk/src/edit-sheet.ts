/**
 * @framepilot/ai-sdk/edit-sheet — which moments of the cut one look shows, and the text that
 * goes with its contact sheets (`get_frame { shots }` / `{ times }`).
 *
 * An editor watches the cut before handing it over. The agent could not afford to: a timeline
 * look was one frame per call, and two real runs (2026-12-24) reported cuts they had "not
 * watched through". One call shows a short cut whole, on as many sheets as it needs. The model
 * gives a range, or nothing, and never works out where the shots are; the engine is sent plain
 * moments and tiles them, twelve to a sheet (`render/edit_sheet.py`).
 */
import type { Project } from '@framepilot/timeline-schema';
import { pictureChanges, type PictureOnScreen } from './domain-tools/picture-layers.js';
import { timelineDurationSeconds } from './state-block.js';

/**
 * Most tiles on one sheet (engine `MAX_EDIT_SHEET_TILES`), the same 12 as a sheet of sources.
 * At the default sheet size a 12-tile vertical cut gets tiles about 220 px wide and a
 * landscape one about 310: burned-in captions still read. The next grid up (5 columns) does not
 * keep that.
 */
export const EDIT_SHEET_MAX_TILES = 12;

/**
 * Most sheets one look returns (engine `MAX_EDIT_SHEETS`). A 30 to 60 s social cut has 12 to 25
 * shots and three sheets hold 34, for at most about 4,700 image tokens in portrait. One sheet
 * did not reach the end of such a cut, and three real runs (2026-12-24) handed over an ending
 * they had not seen.
 */
export const EDIT_LOOK_MAX_SHEETS = 3;

/** Most moments one look through the cut shows. */
const EDIT_LOOK_MAX_TILES = EDIT_SHEET_MAX_TILES * EDIT_LOOK_MAX_SHEETS;

/** The two tiles a range spends on its first and last frame. */
const RANGE_END_TILES = 2;

/** One tile: the moment it shows and the picture clips on screen then, front first. */
export interface EditSheetTile {
  readonly seconds: number;
  readonly clipIds: readonly string[];
}

export interface EditSheetPlan {
  /** Whether the tiles follow a range shot by shot, rather than moments the caller named. */
  readonly byShot: boolean;
  readonly tiles: readonly EditSheetTile[];
  /** The shots of the asked range that did not fit, as the range that shows them. */
  readonly remaining?: { readonly shots: number; readonly start: number; readonly end: number };
}

/** What the engine drew on one tile, after clamping. */
export interface RenderedEditTile {
  /** The number printed on the tile. It runs on from sheet to sheet. */
  readonly index: number;
  /** Which sheet it is on, from 1. */
  readonly sheet: number;
  readonly seconds: number;
  readonly error?: string;
}

/** Whether a `get_frame` call asks for the cut on a sheet rather than one picture. */
export function isEditSheetCall(args: Record<string, unknown>): boolean {
  return Array.isArray(args.times) || (typeof args.shots === 'object' && args.shots !== null);
}

/**
 * The moments a look shows.
 *
 * `times` is kept as asked. A range shows its first frame, the middle of every shot (clear of
 * the transitions at its ends) and its last frame. When the shots do not all fit, the look
 * holds the first of them and `remaining` is the range that shows the rest, so following it
 * covers the cut; the last frame then belongs to the final look.
 *
 * @param project - The project as it stands.
 * @param args - Validated `get_frame` arguments naming `shots` or `times`.
 * @returns At least one tile, even on an empty timeline (the engine's refusal says why).
 */
export function planEditSheet(project: Project, args: Record<string, unknown>): EditSheetPlan {
  const changes = pictureChanges(project);
  if (Array.isArray(args.times)) {
    const times = args.times as readonly number[];
    return {
      byShot: false,
      tiles: times.map((seconds) => ({ seconds, clipIds: showingAt(changes, seconds) })),
    };
  }
  const frame = 1 / project.fps;
  const duration = timelineDurationSeconds(project.timeline);
  const range = (args.shots ?? {}) as { readonly start?: number; readonly end?: number };
  const end = Math.min(range.end ?? duration, duration);
  const start = Math.min(range.start ?? 0, Math.max(0, end - frame));
  const shots = changes
    .map((shot) => ({
      ...shot,
      start: Math.max(shot.start, start),
      end: Math.min(shot.end, end),
    }))
    .filter((shot) => shot.end - shot.start > frame / 2);
  const all = shots.length + RANGE_END_TILES <= EDIT_LOOK_MAX_TILES;
  // At least one shot stays behind when they do not all fit: a follow-up look holding only
  // the last frame would be a call spent on a picture already seen.
  const shown = all ? shots : shots.slice(0, Math.min(EDIT_LOOK_MAX_TILES - 1, shots.length - 1));
  const last = shown.at(-1);
  const moments: EditSheetTile[] = [
    { seconds: start, clipIds: shown[0]?.clipIds ?? [] },
    ...shown.map((shot) => ({ seconds: (shot.start + shot.end) / 2, clipIds: shot.clipIds })),
    ...(all && last ? [{ seconds: last.end - frame, clipIds: last.clipIds }] : []),
  ];
  const next = shots[shown.length];
  return {
    byShot: true,
    // A shot a frame or two long has its middle on its own edge; one tile shows it.
    tiles: moments.filter(
      (tile, index) => index === 0 || tile.seconds - (moments[index - 1]?.seconds ?? 0) > frame / 2,
    ),
    ...(next ? { remaining: { shots: shots.length - shown.length, start: next.start, end } } : {}),
  };
}

function showingAt(changes: readonly PictureOnScreen[], seconds: number): readonly string[] {
  const at = changes.find((change) => seconds < change.end) ?? changes.at(-1);
  return at?.clipIds ?? [];
}

/** The `edit_tiles` of a `/render/frame` answer. */
export function readEditSheetTiles(value: unknown): readonly RenderedEditTile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, position): RenderedEditTile[] => {
    const tile = (entry ?? {}) as Record<string, unknown>;
    if (typeof tile.time_seconds !== 'number') return [];
    return [
      {
        index: typeof tile.index === 'number' ? tile.index : position + 1,
        sheet: typeof tile.sheet === 'number' ? tile.sheet : 1,
        seconds: tile.time_seconds,
        ...(typeof tile.error === 'string' ? { error: tile.error } : {}),
      },
    ];
  });
}

const secondsText = (value: number): string => `${String(Number(value.toFixed(2)))}s`;

/** A start the model can send back: rounded UP, so it never re-shows the shot before it. */
const rangeStartText = (value: number): string =>
  String(Math.ceil(Number((value * 1000).toFixed(3))) / 1000);

/** A tile in words: its number, its time with anything odd about it, and what it shows. */
interface DescribedTile {
  readonly index: number;
  readonly time: string;
  readonly clips: string;
}

/** `1–2 0s, 0.57s clip_a; 3 1.68s clip_b`: tiles in a row that show the same clips name them once. */
function tilesByClip(tiles: readonly DescribedTile[]): string {
  const runs: DescribedTile[][] = [];
  for (const tile of tiles) {
    const run = runs.at(-1);
    if (run !== undefined && run[0]!.clips === tile.clips) run.push(tile);
    else runs.push([tile]);
  }
  return runs
    .map((run) => {
      const first = run[0]!;
      const numbers =
        run.length === 1
          ? String(first.index)
          : `${String(first.index)}–${String(run.at(-1)!.index)}`;
      return `${numbers} ${run.map(({ time }) => time).join(', ')} ${first.clips}`;
    })
    .join('; ');
}

/**
 * The look in words, for the model: what is on its sheets, what is not, and the tile list.
 *
 * The first line stands alone because the run's memory keeps only that (`briefing.ts#distil`).
 */
export function editSheetReading(
  project: Project,
  plan: EditSheetPlan,
  tiles: readonly RenderedEditTile[],
): string {
  const duration = timelineDurationSeconds(project.timeline);
  const sheets = tiles.at(-1)?.sheet ?? 1;
  const many = sheets > 1;
  const attached = `shown as ${many ? 'images' : 'an image'}.`;
  const them = many ? 'them' : 'it';
  const count =
    `${String(tiles.length)} moment${tiles.length === 1 ? '' : 's'} of the edit on ` +
    (many ? `${String(sheets)} sheets` : 'one sheet');
  const { remaining } = plan;
  const first = secondsText(tiles[0]?.seconds ?? 0);
  const last = secondsText(tiles.at(-1)?.seconds ?? 0);
  const headline = plan.byShot
    ? `${count}, ${first} to ${last} of ${secondsText(duration)}, ${attached} ` +
      (remaining
        ? `Not on ${them}: ${String(remaining.shots)} more shot${remaining.shots === 1 ? '' : 's'}, ` +
          `${secondsText(remaining.start)} to ${secondsText(remaining.end)}; ` +
          `get_frame { shots: { start: ${rangeStartText(remaining.start)} } } shows them.`
        : `Every shot in that range is on ${them}.`)
    : `${count}, ${attached} The edit is ${secondsText(duration)} long.`;
  const halfFrame = 0.5 / project.fps;
  const described = tiles.map((tile, position): DescribedTile => {
    const planned = plan.tiles[position];
    const clamped = planned !== undefined && Math.abs(planned.seconds - tile.seconds) > halfFrame;
    const asked = clamped ? ` (asked for ${secondsText(planned.seconds)}, past the end)` : '';
    const failed = tile.error === undefined ? '' : ' (could not be rendered)';
    return {
      index: tile.index,
      time: `${secondsText(tile.seconds)}${asked}${failed}`,
      clips: planned?.clipIds.length ? planned.clipIds.join(' over ') : 'no picture',
    };
  });
  if (!many) return `${headline}\nTile, time, clip: ${tilesByClip(described)}`;
  const bySheet = Array.from({ length: sheets }, (_, position) => {
    const sheet = position + 1;
    const listed = described.filter((_tile, index) => tiles[index]?.sheet === sheet);
    return `Sheet ${String(sheet)}: ${tilesByClip(listed)}`;
  });
  return `${headline}\nTile, time, clip. ${bySheet.join('\n')}`;
}
