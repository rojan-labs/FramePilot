/**
 * Edit-pulse derivation tests: given a history transition, the pulse must name
 * exactly the clips/tracks the edit touched, classify apply vs undo vs redo,
 * and attribute agent-authored patches — the data TimelineView's highlight
 * pass runs on.
 */
import { describe, expect, it } from 'vitest';
import {
  commitProjectPatch,
  DEFAULT_DURABLE_HISTORY_LIMITS,
  fromPersistedHistory,
  toPersistedHistory,
  type AnyOperation,
  type EditHistory,
  type HistoryEntry,
  type Patch,
} from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { newProject } from './project.js';
import { pulseForHistoryChange, touchedByOperations } from './useEditPulse.js';

const patch = (
  operations: AnyOperation[],
  createdBy: Patch['createdBy'] = 'user',
  id = 'p1',
): Patch => ({ patchId: id as Patch['patchId'], createdBy, reason: 'test', operations });

const entry = (forward: Patch, inverse: Patch): EditHistory['entries'][number] => ({
  patch: forward,
  inverse,
});

const emptyHistory: EditHistory = { entries: [], cursor: 0 };

describe('touchedByOperations', () => {
  it('collects clipId, embedded clip ids, and range-op track ids', () => {
    const { clipIds, trackIds } = touchedByOperations([
      { type: 'trim_clip', clipId: 'c1', start: 0, end: 2 } as unknown as AnyOperation,
      {
        type: 'add_clip',
        clip: { id: 'c2', trackId: 't1' },
      } as unknown as AnyOperation,
      { type: 'ripple_delete', trackId: 't2', start: 0, end: 1 } as unknown as AnyOperation,
    ]);
    expect(clipIds).toEqual(new Set(['c1', 'c2']));
    expect(trackIds).toEqual(new Set(['t2']));
  });
});

describe('pulseForHistoryChange', () => {
  const trim = { type: 'trim_clip', clipId: 'c1', start: 0, end: 2 } as unknown as AnyOperation;
  const untrim = { type: 'trim_clip', clipId: 'c1', start: 0, end: 4 } as unknown as AnyOperation;
  const applied: EditHistory = {
    entries: [entry(patch([trim], 'agent'), patch([untrim]))],
    cursor: 1,
  };

  it('returns null when the history reference is unchanged (seek/zoom renders)', () => {
    expect(pulseForHistoryChange(applied, applied, 1)).toBeNull();
  });

  it('classifies a fresh commit as apply and carries the author', () => {
    const pulse = pulseForHistoryChange(emptyHistory, applied, 1);
    expect(pulse).toMatchObject({ kind: 'apply', author: 'agent', token: 1 });
    expect(pulse!.clipIds).toEqual(new Set(['c1']));
  });

  it('classifies a cursor retreat as undo and includes inverse targets', () => {
    const undone: EditHistory = { entries: applied.entries, cursor: 0 };
    const pulse = pulseForHistoryChange(applied, undone, 2);
    expect(pulse).toMatchObject({ kind: 'undo', author: 'agent' });
    expect(pulse!.clipIds).toEqual(new Set(['c1']));
  });

  it('classifies a cursor advance over existing entries as redo', () => {
    const undone: EditHistory = { entries: applied.entries, cursor: 0 };
    const pulse = pulseForHistoryChange(undone, applied, 3);
    expect(pulse).toMatchObject({ kind: 'redo' });
  });

  it('returns null when only unrelated state changed (same cursor, new ref)', () => {
    const same: EditHistory = { entries: applied.entries, cursor: 1 };
    expect(pulseForHistoryChange(applied, same, 4)).toBeNull();
  });

  it('marks track-level pulses for ripple deletes', () => {
    const ripple = {
      type: 'ripple_delete',
      trackId: 't1',
      start: 0,
      end: 1,
    } as unknown as AnyOperation;
    const next: EditHistory = {
      entries: [entry(patch([ripple]), patch([]))],
      cursor: 1,
    };
    const pulse = pulseForHistoryChange(emptyHistory, next, 5);
    expect(pulse!.trackIds).toEqual(new Set(['t1']));
    expect(pulse!.author).toBe('user');
  });
});

/** Commit on the desktop host, then adopt its snapshot, exactly as an agent edit reaches the renderer. */
function hostCommit(project: Project, id: string, runId?: string): Project {
  const added = {
    type: 'add_text_overlay',
    trackId: 'layer_t',
    text: id,
    start: project.timeline.tracks.find((t) => t.id === 'layer_t')!.clips.length,
    end: project.timeline.tracks.find((t) => t.id === 'layer_t')!.clips.length + 1,
    clipId: id,
  } as AnyOperation;
  const step = commitProjectPatch(
    project,
    fromPersistedHistory(project.history as readonly HistoryEntry[]),
    patch([added], 'agent', `patch_${id}`),
    1,
    runId,
  );
  return {
    ...step.project,
    history: toPersistedHistory(step.history, DEFAULT_DURABLE_HISTORY_LIMITS),
  };
}

const adopted = (project: Project): EditHistory =>
  fromPersistedHistory(project.history as readonly HistoryEntry[]);

const textProject = (): Project => {
  const base = newProject('Pulse', { id: 'pulse' });
  return {
    ...base,
    timeline: { ...base.timeline, tracks: [{ id: 'layer_t', type: 'overlay', clips: [] }] },
  };
};

describe('agent edits adopted from the desktop host', () => {
  it('pulses for every edit of one run, not only the first', () => {
    const first = hostCommit(textProject(), 'a', 'run-1');
    const second = hostCommit(first, 'b', 'run-1');
    const pulse = pulseForHistoryChange(adopted(first), adopted(second), 1);
    expect(pulse).toMatchObject({ kind: 'apply', author: 'agent' });
    expect([...pulse!.clipIds]).toEqual(['b']);
  });

  it('pulses once the persisted history is at its entry cap', () => {
    let project = textProject();
    const cap = DEFAULT_DURABLE_HISTORY_LIMITS.maxEntries;
    for (let index = 0; index < cap; index += 1) project = hostCommit(project, `c${index}`);
    const next = hostCommit(project, 'fresh');
    expect(next.history).toHaveLength(cap);
    const pulse = pulseForHistoryChange(adopted(project), adopted(next), 1);
    expect(pulse).toMatchObject({ kind: 'apply', author: 'agent' });
    expect([...pulse!.clipIds]).toEqual(['fresh']);
  });

  const landed = (id: string): HistoryEntry =>
    entry(
      patch([{ type: 'trim_clip', clipId: id, start: 0, end: 1 } as AnyOperation], 'agent', id),
      patch([], 'agent', `${id}__inverse`),
    );
  const history = (...entries: HistoryEntry[]): EditHistory => ({
    entries,
    cursor: entries.length,
  });

  it('finds the new edit when the byte cap drops several old entries at once', () => {
    const before = history(landed('a'), landed('b'), landed('c'), landed('d'));
    const after = history(landed('d'), landed('e'));
    expect([...pulseForHistoryChange(before, after, 1)!.clipIds]).toEqual(['e']);
  });

  it('pulses only the newest edit when nothing older survived the byte cap', () => {
    const after = history(landed('x'), landed('y'));
    expect([...pulseForHistoryChange(history(landed('a')), after, 1)!.clipIds]).toEqual(['y']);
  });

  it('does not read a history the byte cap emptied as an undo', () => {
    expect(pulseForHistoryChange(history(landed('a')), history(), 1)).toBeNull();
  });

  it('ignores an undo that comes back from the host as an inverse patch', () => {
    const undoneHere: EditHistory = { entries: [landed('a'), landed('b')], cursor: 1 };
    const undo = entry(patch([], 'agent', 'b__inverse'), patch([], 'agent', 'b'));
    const synced = history(landed('a'), landed('b'), undo);
    expect(pulseForHistoryChange(undoneHere, synced, 1)).toBeNull();
    const withNewEdit = history(landed('a'), landed('b'), undo, landed('c'));
    expect([...pulseForHistoryChange(undoneHere, withNewEdit, 1)!.clipIds]).toEqual(['c']);
  });
});
