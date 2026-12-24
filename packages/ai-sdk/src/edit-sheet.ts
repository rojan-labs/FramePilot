/**
 * @framepilot/ai-sdk/edit-sheet — which moments of the cut go on one contact sheet, and the
 * text that goes with it (`get_frame { shots }` / `{ times }`).
 *
 * An editor watches the cut before handing it over. The agent could not afford to: a timeline
 * look was one frame per call, and two real runs (2026-12-24) reported cuts they had "not
 * watched through". One sheet shows a short cut whole. The model gives a range, or nothing,
 * and never works out where the shots are; the engine is sent plain moments and tiles them
 * (`render/edit_sheet.py`).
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
  readonly seconds: number;
  readonly error?: string;
}

/** Whether a `get_frame` call asks for the cut on a sheet rather than one picture. */
export function isEditSheetCall(args: Record<string, unknown>): boolean {
  return Array.isArray(args.times) || (typeof args.shots === 'object' && args.shots !== null);
}

/** Whether a `get_frame` call looks at the edit, rather than at a source file as shot. */
export function looksAtCut(args: Record<string, unknown>): boolean {
  return args.assetId === undefined && args.sources === undefined;
}

/**
 * The moments a sheet shows.
 *
 * `times` is kept as asked. A range shows its first frame, the middle of every shot (clear of
 * the transitions at its ends) and its last frame. When the shots do not all fit, the sheet
 * holds the first of them and `remaining` is the range that shows the rest, so following it
 * covers the cut; the last frame then belongs to the final sheet.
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
  const all = shots.length + RANGE_END_TILES <= EDIT_SHEET_MAX_TILES;
  // At least one shot stays behind when they do not all fit: a follow-up sheet holding only
  // the last frame would be a call spent on a picture already seen.
  const shown = all ? shots : shots.slice(0, Math.min(EDIT_SHEET_MAX_TILES - 1, shots.length - 1));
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
  return value.flatMap((entry): RenderedEditTile[] => {
    const tile = (entry ?? {}) as Record<string, unknown>;
    if (typeof tile.time_seconds !== 'number') return [];
    return [
      {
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

/**
 * The sheet in words, for the model: what is on it, what is not, and the tile list.
 *
 * The first line stands alone because the run's memory keeps only that (`briefing.ts#distil`).
 */
export function editSheetReading(
  project: Project,
  plan: EditSheetPlan,
  tiles: readonly RenderedEditTile[],
): string {
  const duration = timelineDurationSeconds(project.timeline);
  const attached = 'attached to this turn as an image.';
  const count = `${String(tiles.length)} moment${tiles.length === 1 ? '' : 's'} of the edit on one sheet`;
  const { remaining } = plan;
  const first = secondsText(tiles[0]?.seconds ?? 0);
  const last = secondsText(tiles.at(-1)?.seconds ?? 0);
  const headline = plan.byShot
    ? `${count}, ${first} to ${last} of ${secondsText(duration)}, ${attached} ` +
      (remaining
        ? `Not on it: ${String(remaining.shots)} more shot${remaining.shots === 1 ? '' : 's'}, ` +
          `${secondsText(remaining.start)} to ${secondsText(remaining.end)}; ` +
          `get_frame { shots: { start: ${rangeStartText(remaining.start)} } } shows them.`
        : 'Every shot in that range is on it.')
    : `${count}, ${attached} The edit is ${secondsText(duration)} long.`;
  const halfFrame = 0.5 / project.fps;
  const listed = tiles.map((tile, index) => {
    const planned = plan.tiles[index];
    const clamped = planned !== undefined && Math.abs(planned.seconds - tile.seconds) > halfFrame;
    const asked = clamped ? ` (asked for ${secondsText(planned.seconds)}, past the end)` : '';
    const clips = planned?.clipIds.length ? planned.clipIds.join(' over ') : 'no picture';
    const failed = tile.error === undefined ? '' : ' (could not be rendered)';
    return `${String(index + 1)} ${secondsText(tile.seconds)}${asked} ${clips}${failed}`;
  });
  return `${headline}\nTile, time, clip: ${listed.join('; ')}`;
}
