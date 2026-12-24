/**
 * The assistant's edits on the lanes: which overlay each clip gets, that a removed clip
 * leaves a trace, and that clips never lag behind the pointer because an edit landed.
 */
import type { JSX } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AnyOperation, Patch } from '@framepilot/editor-core';
import type { Clip, Timeline } from '@framepilot/timeline-schema';
import { type UseEditor, useEditor } from '../editor/useEditor.js';
import { EDIT_PULSE_MS } from '../editor/useEditPulse.js';
import { TimelineView } from './TimelineView.js';

const clip = (id: string, start: number, end: number): Clip => ({
  id,
  assetId: 'a',
  trackId: 'v',
  start,
  end,
  sourceStart: start,
  sourceEnd: end,
  effects: [],
  keyframes: [],
});

const timeline: Timeline = {
  tracks: [
    { id: 'v', type: 'video', clips: [clip('one', 0, 2), clip('two', 2, 4), clip('three', 4, 6)] },
  ],
};

let editor: UseEditor;
function Host(): JSX.Element {
  editor = useEditor(timeline, ['a']);
  return <TimelineView editor={editor} assets={[]} fps={30} />;
}

let patchNumber = 0;
function land(operations: AnyOperation[], createdBy: Patch['createdBy'] = 'agent'): void {
  act(() =>
    editor.applyPatch({
      patchId: `p${(patchNumber += 1)}` as Patch['patchId'],
      createdBy,
      reason: 'test',
      operations,
    }),
  );
}

const root = (): HTMLElement => screen.getByLabelText('timeline');
const overlay = (id: string): HTMLElement | null =>
  screen.getByLabelText(`clip ${id}`).querySelector('.clip-pulse');
const trim: AnyOperation = { type: 'trim_clip', clipId: 'three', start: 4, end: 5.5 };

class FakePointerEvent extends MouseEvent {
  readonly pointerId = 1;
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent =
    FakePointerEvent as unknown as typeof MouseEvent;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  render(<Host />);
  return () => vi.useRealTimers();
});

describe('an edit from the assistant', () => {
  it('shows a skeleton over a new clip and a sheen over a changed one, then nothing', () => {
    land([
      {
        type: 'add_clip',
        trackId: 'v',
        assetId: 'a',
        clipId: 'new',
        start: 8,
        end: 10,
        sourceStart: 0,
        sourceEnd: 2,
      },
      trim,
    ]);
    expect(overlay('new')!.className).toBe('clip-pulse is-apply is-agent is-added has-sheen');
    expect(overlay('three')!.className).toBe('clip-pulse is-apply is-agent is-changed has-sheen');
    expect(overlay('one')).toBeNull();
    // The wave runs along the timeline: the earlier clip first.
    expect(overlay('three')!.style.getPropertyValue('--pulse-delay')).toBe('0ms');
    expect(overlay('new')!.style.getPropertyValue('--pulse-delay')).not.toBe('0ms');

    act(() => void vi.advanceTimersByTime(EDIT_PULSE_MS));
    expect(document.querySelector('.clip-pulse')).toBeNull();
    expect(root().className).toBe('timeline');
  });

  it('leaves the shape of a removed clip where it stood', () => {
    land([{ type: 'ripple_delete', trackId: 'v', start: 2, end: 4 }]);
    const gone = document.querySelector<HTMLElement>('.clip-removed')!;
    const perSecond = editor.state.pxPerSecond;
    expect(gone.style.left).toBe(`${2 * perSecond}px`);
    expect(gone.style.width).toBe(`${2 * perSecond}px`);
    expect(gone.getAttribute('aria-hidden')).toBe('true');
    act(() => void vi.advanceTimersByTime(EDIT_PULSE_MS));
    expect(document.querySelector('.clip-removed')).toBeNull();
  });
});

describe("the editor's own edit", () => {
  it('keeps the quiet ring', () => {
    land([trim], 'user');
    expect(overlay('three')!.className).toBe('clip-pulse is-apply');
    expect(screen.getByLabelText('clip three').getAttribute('data-pulse')).toBe('apply');
    act(() => editor.undo());
    expect(overlay('three')!.className).toBe('clip-pulse is-undo');
  });
});

describe('the glide', () => {
  it('stops while a clip is dragged, so it stays under the pointer', () => {
    land([trim]);
    expect(root().classList.contains('is-gliding')).toBe(true);
    const one = screen.getByLabelText('clip one');
    fireEvent.pointerDown(one, { clientX: 10, clientY: 5, button: 0 });
    fireEvent.pointerMove(one, { clientX: 60, clientY: 5, buttons: 1 });
    expect(root().classList.contains('is-gliding')).toBe(false);
    expect(root().classList.contains('is-edit-pulse')).toBe(true);
  });

  it('stops when the zoom changes', () => {
    land([trim]);
    act(() => editor.setZoom(editor.state.pxPerSecond * 1.5));
    expect(root().classList.contains('is-gliding')).toBe(false);
  });
});
