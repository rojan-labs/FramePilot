/**
 * @framepilot/ai-sdk/kernel/project-state-log — the project as an edit run is told it (ADR 0213).
 *
 * The state is structured rather than text so the run history can hold one full copy and then
 * only what changed. `context-builder.ts` builds the structure, and the text every other route
 * sends is rendered from the same structure here, so the two cannot disagree.
 *
 * A row carries two texts because the listing is bounded and collapses repeats: `listed` is the
 * row as the full copy prints it, `text` is everything known about that one item. Changes compare
 * `text`, so a row that merely left the listing, or whose neighbour changed, is not a change.
 */

/** One clip, effect or asset. */
export interface StateRow {
  readonly key: string;
  /** The whole row on its own, independent of its neighbours and of what fitted the listing. */
  readonly text: string;
  /** The row as the full copy prints it; absent when it did not fit the listing. */
  readonly listed?: string;
}

/** One timeline layer and everything on it. */
export interface StateLayer {
  readonly trackId: string;
  /** What the layer is, without its number: adding a layer renumbers all the others. */
  readonly facts: string;
  /** The layer's head as the full copy prints it. */
  readonly head: string;
  readonly rows: readonly StateRow[];
  /** What the listing says after its rows, such as how many clips it left out. */
  readonly tail: readonly string[];
}

/** A block with no rows of its own to compare, such as the footage map. */
export interface StateTextSection {
  readonly kind: 'text';
  readonly label: string;
  readonly text: string;
}

/** A list of assets. */
export interface StateRowsSection {
  readonly kind: 'rows';
  readonly label: string;
  /** What the list is and what it adds up to. */
  readonly heading: string;
  /** How to read the rows. */
  readonly note?: string;
  readonly rows: readonly StateRow[];
  readonly tail: readonly string[];
}

/** The timeline, front layer first. */
export interface StateLayersSection {
  readonly kind: 'layers';
  readonly label: string;
  readonly heading: string;
  readonly layers: readonly StateLayer[];
}

export type StateSection = StateTextSection | StateRowsSection | StateLayersSection;

/** The project at one moment, in the order it is read. */
export type ProjectState = readonly StateSection[];

const listedRows = (rows: readonly StateRow[]): string[] =>
  rows.flatMap((row) => (row.listed === undefined ? [] : [row.listed]));
const bullet = (line: string): string => `- ${line}`;
const quoted = (ids: readonly string[]): string => ids.map((id) => `"${id}"`).join(', ');

/** One section as the full copy, and every route that is not an edit run, prints it. */
export function renderSection(section: StateSection): string {
  switch (section.kind) {
    case 'text':
      return section.text;
    case 'rows':
      return [
        section.heading,
        ...(section.note === undefined ? [] : [section.note]),
        ...[...listedRows(section.rows), ...section.tail].map(bullet),
      ].join('\n');
    case 'layers':
      return [
        section.heading,
        ...section.layers.map(
          ({ head, rows, tail }) => `- ${head}: ${[...listedRows(rows), ...tail].join(', ')}`,
        ),
      ].join('\n');
  }
}

/** The whole project. */
export function renderFull(state: ProjectState): string {
  return state.map(renderSection).join('\n\n');
}

/** What differs between two states of the project; '' when nothing does. */
export function renderChanges(before: ProjectState, after: ProjectState): string {
  const earlier = new Map(before.map((section) => [section.label, section]));
  const current = new Set(after.map((section) => section.label));
  return [
    ...after.map((section) => sectionChanges(earlier.get(section.label), section)),
    ...before
      .filter((section) => !current.has(section.label))
      .map(({ label }) => `${label[0]!.toUpperCase()}${label.slice(1)}: nothing to report now.`),
  ]
    .filter((text) => text !== '')
    .join('\n\n');
}

function sectionChanges(before: StateSection | undefined, after: StateSection): string {
  if (before?.kind === 'rows' && after.kind === 'rows') return rowsChanges(before, after);
  if (before?.kind === 'layers' && after.kind === 'layers') return layersChanges(before, after);
  const text = renderSection(after);
  return before !== undefined && renderSection(before) === text ? '' : text;
}

function rowsChanges(before: StateRowsSection, after: StateRowsSection): string {
  const earlier = new Map(before.rows.map((row) => [row.key, row.text]));
  const present = new Set(after.rows.map((row) => row.key));
  const changed = after.rows.filter((row) => earlier.get(row.key) !== row.text);
  const gone = before.rows.filter((row) => !present.has(row.key)).map((row) => row.key);
  if (changed.length === 0 && gone.length === 0 && before.heading === after.heading) return '';
  return [
    after.heading,
    ...(after.note === undefined ? [] : [after.note]),
    ...changed.map((row) => bullet(row.text)),
    ...(gone.length === 0 ? [] : [bullet(`Gone from the project: ${gone.join(', ')}`)]),
  ].join('\n');
}

interface PlacedRow {
  readonly trackId: string;
  readonly text: string;
}

/** Every item of the timeline by id, with the layer it is on. */
function placedRows(layers: readonly StateLayer[]): ReadonlyMap<string, PlacedRow> {
  return new Map(
    layers.flatMap(({ trackId, rows }) =>
      rows.map(({ key, text }) => [key, { trackId, text }] as const),
    ),
  );
}

function layersChanges(before: StateLayersSection, after: StateLayersSection): string {
  const earlier = placedRows(before.layers);
  const current = placedRows(after.layers);
  const lines = [
    ...after.layers.map((layer) =>
      layerChanges(
        before.layers.find(({ trackId }) => trackId === layer.trackId),
        layer,
        earlier,
      ),
    ),
    ...itemsLeaving(earlier, current),
    ...layerSetChanges(before.layers, after.layers),
  ].filter((line) => line !== '');
  return lines.length === 0 ? '' : ['Timeline:', ...lines.map(bullet)].join('\n');
}

function layerChanges(
  before: StateLayer | undefined,
  after: StateLayer,
  earlier: ReadonlyMap<string, PlacedRow>,
): string {
  const changed = after.rows.filter(({ key, text }) => {
    const was = earlier.get(key);
    return was?.text !== text || was.trackId !== after.trackId;
  });
  if (changed.length === 0 && before?.facts === after.facts) return '';
  const head = `"${after.trackId}" (${before === undefined ? 'new layer, ' : ''}${after.facts})`;
  return changed.length === 0 ? head : `${head}: ${changed.map((row) => row.text).join(', ')}`;
}

/** A moved item is named apart from a deleted one: both leave the layer they were listed under. */
function itemsLeaving(
  earlier: ReadonlyMap<string, PlacedRow>,
  current: ReadonlyMap<string, PlacedRow>,
): string[] {
  const moved: string[] = [];
  const gone: string[] = [];
  for (const [key, { trackId }] of earlier) {
    const now = current.get(key)?.trackId;
    if (now === undefined) gone.push(key);
    else if (now !== trackId) moved.push(`${key} from "${trackId}" to "${now}"`);
  }
  return [
    ...(moved.length === 0 ? [] : [`Moved to another layer: ${moved.join(', ')}`]),
    ...(gone.length === 0 ? [] : [`Gone from the timeline: ${gone.join(', ')}`]),
  ];
}

function layerSetChanges(before: readonly StateLayer[], after: readonly StateLayer[]): string[] {
  const earlier = before.map(({ trackId }) => trackId);
  const current = after.map(({ trackId }) => trackId);
  if (quoted(earlier) === quoted(current)) return [];
  const removed = earlier.filter((trackId) => !current.includes(trackId));
  return [
    ...(removed.length === 0 ? [] : [`Layers removed: ${quoted(removed)}`]),
    `Layers front to back now: ${current.length === 0 ? 'none' : quoted(current)}`,
  ];
}
