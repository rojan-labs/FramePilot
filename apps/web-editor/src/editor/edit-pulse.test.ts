/**
 * Edit-pulse derivation: which clips an edit touched, what happened to each, when each one
 * plays, and which history transitions are an edit at all, including the ones the desktop
 * host produces, where the renderer adopts a bounded, grouped history.
 */
import { describe, expect, it } from 'vitest';
import {
  commitProjectPatch,
  DEFAULT_DURABLE_HISTORY_LIMITS,
  emptyHistory,
  fromPersistedHistory,
  redoProject,
  toPersistedHistory,
  undoProject,
  type AnyOperation,
  type EditHistory,
  type HistoryEntry,
  type Patch,
} from '@framepilot/editor-core';
import type { Clip, Project, Timeline } from '@framepilot/timeline-schema';
import {
  MAX_STAGGER_MS,
  mergePulses,
  pulseForTransition,
  type EditPulse,
  type EditSnapshot,
} from './edit-pulse.js';
import { newProject } from './project.js';

const clip = (id: string, start: number, end: number, trackId = 'v'): Clip => ({
  id,
  assetId: 'a',
  trackId,
  start,
  end,
  sourceStart: start,
  sourceEnd: end,
  effects: [],
  keyframes: [],
});

const projectWith = (...clips: Clip[]): Project => {
  const base = newProject('Pulse', { id: 'pulse' });
  const timeline: Timeline = {
    ...base.timeline,
    tracks: [
      { id: 'v', type: 'video', clips },
      { id: 'c', type: 'caption', clips: [clip('cue1', 0, 1, 'c'), clip('cue2', 1, 2, 'c')] },
    ],
  };
  return { ...base, timeline };
};

let patchNumber = 0;
const patch = (operations: AnyOperation[], createdBy: Patch['createdBy'] = 'agent'): Patch => ({
  patchId: `patch_${(patchNumber += 1)}` as Patch['patchId'],
  createdBy,
  reason: 'test',
  operations,
});

const text = (id: string, start: number): AnyOperation => ({
  type: 'add_text_overlay',
  trackId: 'c',
  text: id,
  start,
  end: start + 1,
  clipId: id,
});

interface Step extends EditSnapshot {
  readonly project: Project;
}

const start = (project: Project): Step => ({
  project,
  timeline: project.timeline,
  history: emptyHistory(),
});

/** An edit committed in this window (the browser build, and the editor's own edits). */
function apply(from: Step, operations: AnyOperation[], by: Patch['createdBy'] = 'agent'): Step {
  const { project, history } = commitProjectPatch(
    from.project,
    from.history,
    patch(operations, by),
  );
  return { project, history, timeline: project.timeline };
}

/** The same edit committed by the desktop host, whose whole project this window then adopts. */
function hostCommit(from: Step, operations: AnyOperation[], runId?: string): Step {
  const step = commitProjectPatch(from.project, from.history, patch(operations), 1, runId);
  const project = structuredClone({
    ...step.project,
    history: toPersistedHistory(step.history, DEFAULT_DURABLE_HISTORY_LIMITS),
  });
  return {
    project,
    timeline: project.timeline,
    history: fromPersistedHistory(project.history as readonly HistoryEntry[]),
  };
}

const rolesOf = (pulse: EditPulse | null): Record<string, string> =>
  Object.fromEntries([...(pulse?.clips ?? [])].map(([id, entry]) => [id, entry.role]));

describe('what happened to each clip', () => {
  const before = start(projectWith(clip('one', 0, 4), clip('two', 4, 8), clip('three', 8, 12)));

  it('marks a new clip added, even when the operation carries no id for it', () => {
    const after = apply(before, [
      {
        type: 'add_clip',
        trackId: 'v',
        assetId: 'a',
        start: 12,
        end: 14,
        sourceStart: 0,
        sourceEnd: 2,
      },
    ]);
    const added = after.timeline.tracks[0]!.clips[3]!.id;
    expect(rolesOf(pulseForTransition(before, after, 1))).toEqual({ [added]: 'added' });
  });

  it('marks a trimmed clip changed and leaves the rest alone', () => {
    const after = apply(before, [{ type: 'trim_clip', clipId: 'two', start: 4, end: 6 }]);
    expect(rolesOf(pulseForTransition(before, after, 1))).toEqual({ two: 'changed' });
  });

  it('reads both halves of a split as changed: no new material arrived', () => {
    const after = apply(before, [{ type: 'split_clip', clipId: 'two', at: 6 }]);
    const pulse = pulseForTransition(before, after, 1);
    expect(Object.values(rolesOf(pulse))).toEqual(['changed', 'changed']);
    expect(pulse!.removed).toEqual([]);
  });

  it('reports a ripple-deleted clip as removed and does not mark the clips it only shifted', () => {
    const after = apply(before, [{ type: 'ripple_delete', trackId: 'v', start: 4, end: 8 }]);
    const pulse = pulseForTransition(before, after, 7);
    expect(rolesOf(pulse)).toEqual({});
    expect(pulse!.removed).toEqual([{ id: 'two', trackId: 'v', start: 4, end: 8, token: 7 }]);
  });

  it('marks a clip a range cut into as changed, not removed', () => {
    const after = apply(before, [{ type: 'delete_range', trackId: 'v', start: 3, end: 5 }]);
    const pulse = pulseForTransition(before, after, 1);
    expect(Object.values(rolesOf(pulse))).toEqual(['changed', 'changed']);
    expect(pulse!.removed).toEqual([]);
  });

  it('marks every cue when a caption track is restyled as a whole', () => {
    const after = apply(before, [
      { type: 'set_track_caption_style', trackId: 'c', captionStyle: null },
    ]);
    expect(rolesOf(pulseForTransition(before, after, 1))).toEqual({
      cue1: 'changed',
      cue2: 'changed',
    });
  });
});

describe('who gets the full treatment', () => {
  const before = start(projectWith(clip('one', 0, 4), clip('two', 4, 8)));
  const cut: AnyOperation[] = [
    { type: 'trim_clip', clipId: 'one', start: 0, end: 3 },
    { type: 'delete_range', trackId: 'v', start: 4, end: 8 },
    text('title', 5),
  ];

  it("keeps the editor's own edit quiet: no wave, no trace of the removed clip", () => {
    const pulse = pulseForTransition(before, apply(before, cut, 'user'), 1)!;
    expect([...pulse.clips.values()].every((entry) => !entry.agent && entry.delayMs === 0)).toBe(
      true,
    );
    expect(pulse.removed).toEqual([]);
  });

  it("keeps undo and redo of the assistant's edit quiet too", () => {
    const applied = apply(before, cut);
    const undone = { ...undoProject(applied.project, applied.history) };
    const undo = pulseForTransition(
      applied,
      { history: undone.history, timeline: undone.project.timeline },
      2,
    )!;
    expect(undo.clips.get('one')).toMatchObject({ kind: 'undo', agent: false, delayMs: 0 });
    // The clip the undo brought back is marked, so the eye finds it.
    expect(undo.clips.has('two')).toBe(true);
    const redone = redoProject(undone.project, undone.history);
    const redo = pulseForTransition(
      { history: undone.history, timeline: undone.project.timeline },
      { history: redone.history, timeline: redone.project.timeline },
      3,
    )!;
    expect(redo.clips.get('one')).toMatchObject({ kind: 'redo', agent: false });
  });

  it('plays the clips of one edit in timeline order, with shrinking gaps', () => {
    const after = apply(before, [text('late', 9), text('early', 3), text('middle', 6)]);
    const { clips } = pulseForTransition(before, after, 1)!;
    const [first, second, third] = ['early', 'middle', 'late'].map((id) => clips.get(id)!.delayMs);
    expect(first).toBe(0);
    expect(second!).toBeGreaterThan(0);
    expect(third! - second!).toBeLessThan(second!);
  });

  it('caps the wave however many clips one edit adds', () => {
    const many = Array.from({ length: 120 }, (_, index) => text(`cue_${index}`, 10 + index));
    const pulse = pulseForTransition(before, apply(before, many), 1)!;
    const delays = [...pulse.clips.values()].map((entry) => entry.delayMs);
    expect(delays).toHaveLength(120);
    expect(Math.max(...delays)).toBe(MAX_STAGGER_MS);
  });
});

describe('transitions that are not an edit', () => {
  const before = start(projectWith(clip('one', 0, 4)));

  it('ignores a render with the same history (seek, zoom, selection)', () => {
    expect(pulseForTransition(before, before, 1)).toBeNull();
  });

  it('ignores a snapshot the host sent again', () => {
    const landed = hostCommit(before, [text('a', 5)], 'run');
    const again = structuredClone({ history: landed.history, timeline: landed.timeline });
    expect(pulseForTransition(landed, again, 1)).toBeNull();
  });
});

describe('agent edits adopted from the desktop host', () => {
  const empty = start(projectWith());

  it('pulses for every edit of one run, not only the first', () => {
    const first = hostCommit(empty, [text('a', 5)], 'run-1');
    const second = hostCommit(first, [text('b', 6)], 'run-1');
    expect(second.history.entries).toHaveLength(first.history.entries.length);
    expect(rolesOf(pulseForTransition(empty, first, 1))).toEqual({ a: 'added' });
    const pulse = pulseForTransition(first, second, 2)!;
    expect(rolesOf(pulse)).toEqual({ b: 'added' });
    expect(pulse.clips.get('b')!.agent).toBe(true);
  });

  it('plays several edits that arrive in one snapshot together', () => {
    const later = hostCommit(hostCommit(empty, [text('a', 5)], 'run'), [text('b', 6)], 'run');
    expect(rolesOf(pulseForTransition(empty, later, 1))).toEqual({ a: 'added', b: 'added' });
  });

  it('pulses once the persisted history is at its entry cap', () => {
    const cap = DEFAULT_DURABLE_HISTORY_LIMITS.maxEntries;
    let step = empty;
    for (let index = 0; index < cap; index += 1)
      step = hostCommit(step, [text(`c${index}`, 5 + index)]);
    const next = hostCommit(step, [text('fresh', 5 + cap)]);
    expect(next.history.entries).toHaveLength(cap);
    expect(rolesOf(pulseForTransition(step, next, 1))).toEqual({ fresh: 'added' });
  });

  /** Histories alone, for the shapes the byte cap leaves behind. */
  const landed = (id: string, clipId = id): HistoryEntry => ({
    patch: {
      ...patch([{ type: 'trim_clip', clipId, start: 0, end: 1 }]),
      patchId: id as Patch['patchId'],
    },
    inverse: patch([]),
  });
  const timelineOf = (...ids: string[]): Timeline =>
    projectWith(...ids.map((id, index) => clip(id, index, index + 1))).timeline;
  const snapshot = (entries: HistoryEntry[], cursor = entries.length): EditSnapshot => ({
    history: { entries, cursor } satisfies EditHistory,
    timeline: timelineOf('a', 'b', 'c', 'd', 'e'),
  });

  it('finds the new edit when the byte cap drops several old entries at once', () => {
    const before = snapshot(['a', 'b', 'c', 'd'].map((id) => landed(id)));
    const after = snapshot(['d', 'e'].map((id) => landed(id)));
    expect(rolesOf(pulseForTransition(before, after, 1))).toEqual({ e: 'changed' });
  });

  it('pulses only the newest edit when nothing older survived the byte cap', () => {
    const after = snapshot([landed('b'), landed('c')]);
    expect(rolesOf(pulseForTransition(snapshot([landed('a')]), after, 1))).toEqual({
      c: 'changed',
    });
  });

  it('does not read a history the byte cap emptied as an undo', () => {
    expect(pulseForTransition(snapshot([landed('a')]), snapshot([]), 1)).toBeNull();
  });

  it('ignores an undo that comes back from the host as an inverse patch', () => {
    const undoneHere = snapshot([landed('a'), landed('b')], 1);
    const undo = landed('b__inverse', 'b');
    expect(
      pulseForTransition(undoneHere, snapshot([landed('a'), landed('b'), undo]), 1),
    ).toBeNull();
    const withNewEdit = snapshot([landed('a'), landed('b'), undo, landed('c')]);
    expect(rolesOf(pulseForTransition(undoneHere, withNewEdit, 1))).toEqual({ c: 'changed' });
  });
});

describe('mergePulses', () => {
  const empty = start(projectWith());

  it('is null when nothing plays', () => {
    expect(mergePulses([])).toBeNull();
  });

  it('keeps an earlier edit playing, and lets a clip finish appearing when the next edit changes it', () => {
    const added = hostCommit(empty, [text('a', 5), text('b', 6)], 'run');
    const graded = hostCommit(
      added,
      [{ type: 'trim_clip', clipId: 'a', start: 5, end: 5.5 }, text('c', 8)],
      'run',
    );
    const first = pulseForTransition(empty, added, 1)!;
    const second = pulseForTransition(added, graded, 2)!;
    const merged = mergePulses([first, second])!;
    expect(rolesOf(merged)).toEqual({ a: 'added', b: 'added', c: 'added' });
    // The same entries, so the clips already on screen are not rendered again.
    expect(merged.clips.get('a')).toBe(first.clips.get('a'));
    expect(merged.token).toBe(2);
  });
});
