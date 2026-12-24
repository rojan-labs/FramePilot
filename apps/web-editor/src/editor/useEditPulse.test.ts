/** The pulse's lifetime: on screen with its edit, gone on its own clock. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  commitProjectPatch,
  emptyHistory,
  type AnyOperation,
  type EditHistory,
  type Patch,
} from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { newProject } from './project.js';
import { EDIT_PULSE_MS, useEditPulse } from './useEditPulse.js';

interface Step {
  readonly project: Project;
  readonly history: EditHistory;
}

const base = newProject('Pulse', { id: 'pulse' });
const initial: Step = {
  project: {
    ...base,
    timeline: { ...base.timeline, tracks: [{ id: 't', type: 'overlay', clips: [] }] },
  },
  history: emptyHistory(),
};

function addText(from: Step, id: string, start: number): Step {
  const operation: AnyOperation = {
    type: 'add_text_overlay',
    trackId: 't',
    text: id,
    start,
    end: start + 1,
    clipId: id,
  };
  const patch: Patch = {
    patchId: id as Patch['patchId'],
    createdBy: 'agent',
    reason: 'test',
    operations: [operation],
  };
  return commitProjectPatch(from.project, from.history, patch);
}

const render = () => {
  const commits: (string[] | null)[] = [];
  const hook = renderHook(
    ({ project, history }: Step) => {
      const pulse = useEditPulse(history, project.timeline);
      commits.push(pulse === null ? null : [...pulse.clips.keys()]);
      return pulse;
    },
    { initialProps: initial },
  );
  return { ...hook, commits };
};

const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms));

describe('useEditPulse', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('returns the pulse in the same render as the edit, then clears it', () => {
    const { result, rerender } = render();
    expect(result.current).toBeNull();
    rerender(addText(initial, 'a', 0));
    expect([...result.current!.clips.keys()]).toEqual(['a']);
    wait(EDIT_PULSE_MS);
    expect(result.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still clears when a snapshot with no new edit arrives while it plays', () => {
    const { result, rerender } = render();
    const edited = addText(initial, 'a', 0);
    rerender(edited);
    wait(EDIT_PULSE_MS / 2);
    // The host sends the same project again: new objects, no new edit.
    rerender(structuredClone(edited));
    expect(result.current).not.toBeNull();
    wait(EDIT_PULSE_MS / 2);
    expect(result.current).toBeNull();
  });

  it('lets each of two quick edits play out in full', () => {
    const { result, rerender } = render();
    const first = addText(initial, 'a', 0);
    rerender(first);
    wait(400);
    rerender(addText(first, 'b', 1));
    expect([...result.current!.clips.keys()]).toEqual(['a', 'b']);
    wait(EDIT_PULSE_MS - 400);
    expect([...result.current!.clips.keys()]).toEqual(['b']);
    wait(400);
    expect(result.current).toBeNull();
  });

  it('drops its timers when the timeline goes away', () => {
    const { rerender, unmount } = render();
    rerender(addText(initial, 'a', 0));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
