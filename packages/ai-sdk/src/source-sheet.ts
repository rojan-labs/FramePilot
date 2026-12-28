/**
 * @framepilot/ai-sdk/source-sheet — the text that goes with a contact sheet of source moments
 * (`get_frame { sources }`): what each numbered tile is, said once per look.
 *
 * The result note carries the whole list. It used to be a JSON dump cut off around tile 9, with
 * the same list repeated under the picture (`skate-hype-4`: 48k characters for 25 sheets, read
 * again on every later call).
 */

/** One tile of a `get_frame { sources }` sheet, as the model is told about it. */
export interface SheetTileFact {
  readonly tile: number;
  readonly assetId: string;
  readonly name: string;
  readonly sourceSeconds: number;
  readonly durationSeconds?: number;
  readonly error?: string;
}

const secondsText = (value: number): string => `${String(Number(value.toFixed(3)))}s`;

/** The `tiles` of a `/render/frame` answer about sources. */
export function readSheetTiles(value: unknown): SheetTileFact[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): SheetTileFact[] => {
    const tile = (entry ?? {}) as Record<string, unknown>;
    if (typeof tile.index !== 'number' || typeof tile.asset_id !== 'string') return [];
    return [
      {
        tile: tile.index,
        assetId: tile.asset_id,
        name: typeof tile.name === 'string' ? tile.name : tile.asset_id,
        sourceSeconds: typeof tile.source_seconds === 'number' ? tile.source_seconds : 0,
        ...(typeof tile.duration_seconds === 'number'
          ? { durationSeconds: tile.duration_seconds }
          : {}),
        ...(typeof tile.error === 'string' ? { error: tile.error } : {}),
      },
    ];
  });
}

const tileText = ({ tile, sourceSeconds, error }: SheetTileFact): string =>
  `${String(tile)} ${secondsText(sourceSeconds)}` +
  (error === undefined ? '' : ` (could not be rendered: ${error})`);

/**
 * Every tile with its source time, under the asset it shows, which is named once.
 *
 * @param tiles - The sheet's tiles, in order.
 * @returns One line: `… — beach.mov (a_beach, 13s): 1 6.5s · 3 9s; car.mov (a_car, 9s): 2 2s`.
 */
export function sourceSheetReading(tiles: readonly SheetTileFact[]): string {
  const byAsset = new Map<string, SheetTileFact[]>();
  for (const tile of tiles) {
    byAsset.set(tile.assetId, [...(byAsset.get(tile.assetId) ?? []), tile]);
  }
  const groups = [...byAsset.values()].map((group) => {
    const { assetId, name, durationSeconds } = group[0]!;
    const length = durationSeconds === undefined ? '' : `, ${secondsText(durationSeconds)}`;
    return `${name} (${assetId}${length}): ${group.map(tileText).join(' · ')}`;
  });
  return (
    `${String(tiles.length)} sources as shot, uncropped, on one sheet; tile number and source ` +
    `time — ${groups.join('; ')}`
  );
}

/** Which sheet a picture in the run history is, by its first and last tile. */
export function sourceSheetCaption(tiles: readonly SheetTileFact[]): string {
  const first = tiles[0]!;
  const last = tiles.at(-1)!;
  const from = `${first.name} ${secondsText(first.sourceSeconds)}`;
  if (tiles.length === 1) return `source sheet: ${from}`;
  const named = last.assetId === first.assetId ? '' : `${last.name} `;
  return `source sheet: ${from} to ${named}${secondsText(last.sourceSeconds)}; its result lists the tiles`;
}
