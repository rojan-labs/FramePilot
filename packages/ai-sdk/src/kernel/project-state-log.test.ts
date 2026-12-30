/** What an edit run is told when the project changes under it (ADR 0213). */
import { describe, expect, it } from 'vitest';
import type { Clip, Track } from '@framepilot/timeline-schema';
import { makeProject } from '../__fixtures__/project.js';
import { assembleContext, type ContextInput } from '../context-builder.js';
import { renderChanges, renderFull, type ProjectState } from './project-state-log.js';

const clip = (id: string, start: number, over: Partial<Clip> = {}): Clip => ({
  id,
  trackId: 'v1',
  assetId: 'asset_a',
  start,
  end: start + 2,
  sourceStart: start,
  sourceEnd: start + 2,
  effects: [],
  keyframes: [],
  ...over,
});
const layer = (id: string, clips: readonly Clip[], over: Partial<Track> = {}): Track =>
  ({ id, type: 'video', clips: clips.map((c) => ({ ...c, trackId: id })), ...over }) as Track;
const clips = (count: number, prefix = 'c'): Clip[] =>
  Array.from({ length: count }, (_, i) => clip(`${prefix}${i}`, i * 2));

const ASSETS = ['asset_a', 'asset_b', 'asset_c'].map((id) => ({
  ...makeProject().assets[0]!,
  id,
  path: `media/${id}.mp4`,
}));

/** The state exactly as a run is handed it. */
const stateOf = (
  tracks: readonly Track[],
  over: Partial<ContextInput> = {},
  assets = ASSETS,
): ProjectState =>
  assembleContext({
    project: makeProject({ timeline: { tracks: [...tracks] }, assets, transcript: [] }),
    userPrompt: 'tighten it',
    ...over,
  }).split.project!;

/** The timeline a reader holds: each layer's items by id, front to back. */
type Told = Map<string, Map<string, string>>;
const toldBy = (state: ProjectState): Told => {
  const timeline = state.find((section) => section.kind === 'layers')!;
  return new Map(
    timeline.layers.map(({ trackId, rows }) => [
      trackId,
      new Map(rows.map(({ key, text }) => [key, text])),
    ]),
  );
};

/** Bring what a reader was told up to date from the words of one change block alone. */
function readChanges(told: Told, text: string): Told {
  const next: Told = new Map([...told].map(([id, rows]) => [id, new Map(rows)]));
  const take = (key: string): void => next.forEach((rows) => rows.delete(key));
  let order = [...next.keys()];
  const timeline = text.split('\n\n').find((block) => block.startsWith('Timeline:')) ?? '';
  for (const line of timeline.split('\n').slice(1)) {
    const listed = /^- "([^"]+)" \([^)]*(?:\(s\)[^)]*)?\)(?:: (.*))?$/.exec(line);
    const gone = /^- Gone from the timeline: (.*)$/.exec(line);
    const front = /^- Layers front to back now: (.*)$/.exec(line);
    if (listed) {
      const rows = next.get(listed[1]!) ?? new Map<string, string>();
      next.set(listed[1]!, rows);
      for (const row of (listed[2] ?? '').split(/, (?=\w+\[)/).filter(Boolean)) {
        const key = row.slice(0, row.indexOf('['));
        take(key);
        rows.set(key, row);
      }
    } else if (gone) gone[1]!.split(', ').forEach(take);
    else if (front) order = [...front[1]!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
    else expect(line).toMatch(/^- (?:Moved to another layer|Layers removed): /);
  }
  return new Map(order.map((id) => [id, next.get(id)!]));
}
/** Row order is by time, which the row itself says, so it is not part of what must match. */
const comparable = (told: Told) =>
  [...told].map(([id, rows]) => [id, [...rows].sort(([a], [b]) => a.localeCompare(b))]);

describe('a full copy and its changes', () => {
  it('add up to the project as it is, through a run of edits', () => {
    const [first, ...rest] = clips(6);
    const faded = {
      effects: [{ id: 'g', type: 'audio_gain', params: { fadeOutSeconds: 1 }, keyframes: [] }],
    } as Partial<Clip>;
    const edits: readonly (readonly Track[])[] = [
      [layer('v1', [first!, ...rest])],
      // Trimmed, deleted, treated.
      [layer('v1', [{ ...first!, end: 1 }, ...rest.slice(1)])],
      [layer('v1', [{ ...first!, end: 1, ...faded }, ...rest.slice(1)])],
      // A layer in front, a clip moved to it, the layers swapped, one removed, all muted.
      [layer('t1', clips(2, 'x')), layer('v1', [first!, ...rest.slice(1)])],
      [layer('t1', [...clips(2, 'x'), rest[4]!]), layer('v1', [first!, ...rest.slice(1, 4)])],
      [layer('v1', [first!, ...rest.slice(1, 4)]), layer('t1', [...clips(2, 'x'), rest[4]!])],
      [layer('v1', [first!, rest[4]!])],
      [layer('v1', [first!, rest[4]!], { muted: true })],
      [layer('v1', [])],
    ];
    const states = edits.map((tracks) => stateOf(tracks));
    let told = toldBy(states[0]!);
    for (let at = 1; at < states.length; at += 1) {
      told = readChanges(told, renderChanges(states[at - 1]!, states[at]!));
      expect(comparable(told), `after edit ${String(at)}`).toEqual(comparable(toldBy(states[at]!)));
    }
  });

  it('say nothing when nothing changed', () => {
    expect(renderChanges(stateOf([layer('v1', clips(3))]), stateOf([layer('v1', clips(3))]))).toBe(
      '',
    );
  });
});

describe('what a change names', () => {
  it('a new layer in front, without marking the layers it renumbered', () => {
    const below = ['v1', 'v2', 'v3'].map((id) => layer(id, clips(2, `${id}_`)));
    const text = renderChanges(
      stateOf(below),
      stateOf([layer('t1', [clip('x0', 0, { assetId: 'asset_a' })]), ...below]),
    );
    expect(text).toContain('- "t1" (new layer, video, 1 clip(s), 0–2s): x0[0–2s]');
    expect(text).toContain('- Layers front to back now: "t1", "v1", "v2", "v3"');
    expect(text).not.toContain('v1_0');
    expect(text).not.toMatch(/- "v\d"/);
  });

  it('a clip moved between layers as moved, not gone', () => {
    const [a, b, c] = clips(3);
    const text = renderChanges(
      stateOf([layer('v2', [a!]), layer('v1', [b!, c!])]),
      stateOf([layer('v2', [a!, b!]), layer('v1', [c!])]),
    );
    expect(text).toContain('c1[2–4s]');
    expect(text).toContain('- Moved to another layer: c1 from "v1" to "v2"');
    expect(text).not.toContain('Gone');
    expect(text).not.toContain('front to back');
  });

  it('a clip whose neighbour changed only when it changed itself', () => {
    // Four graded clips in a row are listed as "this and the next 3"; a cut through the run
    // moves that phrase to another row without touching the clip on it.
    const graded = {
      effects: [{ id: 'g', type: 'color_grade', params: {}, keyframes: [] }],
    } as Partial<Clip>;
    const plain = clip('plain', 20);
    const run = clips(4).map((c) => ({ ...c, ...graded }));
    const before = stateOf([layer('v1', [...run, plain])]);
    expect(renderFull(before)).toContain('this and the next 3: graded');
    const text = renderChanges(before, stateOf([layer('v1', [...run.slice(1), plain])]));
    expect(text).toContain('- Gone from the timeline: c0');
    expect(text).not.toContain('graded');
  });

  it('never calls a clip gone because it left the listing', () => {
    const many = layer('v1', clips(1_000));
    const wide = stateOf([many]);
    const narrow = stateOf([many], {
      budget: { contextWindow: 3_500, maxOutputTokens: 10, headroom: 0 },
    });
    const listed = (state: ProjectState) =>
      state.flatMap((s) => (s.kind === 'layers' ? s.layers[0]!.rows : [])).filter((r) => r.listed)
        .length;
    expect(listed(wide)).toBe(1_000);
    expect(listed(narrow)).toBeLessThan(1_000);
    expect(renderChanges(wide, narrow)).toBe('');
    // An edit to a clip the listing left out is still told: the reader may hold its old row.
    const unlisted = narrow
      .flatMap((s) => (s.kind === 'layers' ? s.layers[0]!.rows : []))
      .find((r) => r.listed === undefined)!.key;
    const trimmed = many.clips.map((c) => (c.id === unlisted ? { ...c, end: c.start + 1 } : c));
    expect(renderChanges(wide, stateOf([layer('v1', trimmed)]))).toContain(`: ${unlisted}[`);
  });

  it('the assets that were placed, added or removed', () => {
    const before = stateOf([layer('v1', [clip('c0', 0)])]);
    const placed = stateOf([layer('v1', [clip('c0', 0), clip('c1', 2, { assetId: 'asset_b' })])]);
    const bin = renderChanges(before, placed)
      .split('\n\n')
      .find((block) => block.startsWith('Media bin'))!;
    expect(bin).toContain('Media bin — 3 asset(s), 2 placed, 1 not yet used:');
    expect(bin).toContain('- asset_b [');
    expect(bin).not.toContain('- asset_a');
    expect(bin).not.toContain('- asset_c');
    const removed = renderChanges(
      before,
      stateOf([layer('v1', [clip('c0', 0)])], {}, ASSETS.slice(0, 2)),
    );
    expect(removed).toContain('- Gone from the project: asset_c');
  });

  it('a small section whole when it changes, and that it ended when it does', () => {
    const tracks = [layer('v1', clips(2))];
    const before = stateOf(tracks, { visualStatus: 'Seen: 1 of 3.', footageMap: 'MAP' });
    expect(renderChanges(before, stateOf(tracks, { visualStatus: 'Seen: 3 of 3.' }))).toBe(
      'Seen: 3 of 3.\n\nFootage map: nothing to report now.',
    );
  });
});
