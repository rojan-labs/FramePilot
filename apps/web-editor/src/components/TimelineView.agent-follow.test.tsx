/**
 * The view during an assistant run: it goes to an edit nobody could see, the editor's first
 * touch takes it back for the rest of the run, and then an edit only lights the edge.
 */
import type { JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { AnyOperation, Patch } from '@framepilot/editor-core';
import type { Clip, Timeline, Track } from '@framepilot/timeline-schema';
import { clearAgentActivity, publishAgentActivity } from '../editor/agent-activity.js';
import { type UseEditor, useEditor } from '../editor/useEditor.js';
import { EDGE_CUE_MS } from './timeline/AgentEditFollow.js';
import { TimelineView } from './TimelineView.js';

const VIEW_WIDTH_PX = 800;
const STACK_HEIGHT_PX = 200;
const SHOTS = 200;

const shot = (index: number): Clip => ({
  id: `shot${index}`,
  assetId: 'a',
  trackId: 'v',
  start: index * 4,
  end: (index + 1) * 4,
  sourceStart: 0,
  sourceEnd: 4,
  effects: [],
  keyframes: [],
});
const emptyTrack = (id: string): Track => ({ id, type: 'video', clips: [] });
const timeline: Timeline = {
  tracks: [
    { id: 'v', type: 'video', clips: Array.from({ length: SHOTS }, (_, i) => shot(i)) },
    ...Array.from({ length: 12 }, (_, i) => emptyTrack(`extra${i}`)),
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
const trim = (index: number, seconds = 3): AnyOperation => ({
  type: 'trim_clip',
  clipId: `shot${index}`,
  start: index * 4,
  end: index * 4 + seconds,
});

const lanes = (): HTMLElement => document.querySelector<HTMLElement>('.lane-scroll')!;
const stack = (): HTMLElement => document.querySelector<HTMLElement>('.timeline-vscroll')!;
const cues = (): string[] =>
  [...document.querySelectorAll('.agent-edge-cue')].map((cue) => cue.className);
const startRun = (): void => act(() => publishAgentActivity({ running: true, label: null }));
const endRun = (): void => act(() => clearAgentActivity());

class FakePointerEvent extends MouseEvent {
  readonly pointerId = 1;
}

/** jsdom lays nothing out: give the two scrollers a size. */
function stubSize(name: 'clientWidth' | 'clientHeight' | 'scrollWidth' | 'scrollHeight'): void {
  const sizes = {
    clientWidth: { 'lane-scroll': VIEW_WIDTH_PX },
    clientHeight: { 'timeline-vscroll': STACK_HEIGHT_PX },
    scrollWidth: { 'lane-scroll': 1_000_000 },
    scrollHeight: { 'timeline-vscroll': 10_000 },
  }[name] as Record<string, number>;
  vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) {
    return sizes[this.className] ?? 0;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent =
    FakePointerEvent as unknown as typeof MouseEvent;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  for (const name of ['clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight'] as const) {
    // jsdom defines these on Element; the spy needs them on the prototype it patches.
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => 0 });
    stubSize(name);
  }
  render(<Host />);
});
afterEach(() => {
  endRun();
  vi.restoreAllMocks();
  for (const name of ['clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight'] as const) {
    Reflect.deleteProperty(HTMLElement.prototype, name);
  }
  vi.useRealTimers();
});

describe('while the assistant works', () => {
  it('goes to an edit off screen, with its highlight mounted in the same commit', () => {
    startRun();
    expect(screen.queryByLabelText('clip shot150')).toBeNull();
    land([trim(150)]);
    const startPx = 600 * editor.state.pxPerSecond;
    expect(lanes().scrollLeft).toBeLessThan(startPx);
    expect(lanes().scrollLeft + VIEW_WIDTH_PX).toBeGreaterThan(startPx);
    // No `scroll` event has been sent: the lanes there are mounted already.
    expect(screen.getByLabelText('clip shot150').querySelector('.clip-pulse')).not.toBeNull();
    expect(cues()).toEqual([]);
  });

  it('stays put when a touched clip is on screen', () => {
    startRun();
    land([trim(0), trim(150)]);
    expect(lanes().scrollLeft).toBe(0);
    expect(cues()).toEqual([]);
  });

  it('goes to where a clip was removed', () => {
    startRun();
    land([{ type: 'ripple_delete', trackId: 'v', start: 600, end: 604 }]);
    expect(lanes().scrollLeft).toBeGreaterThan(0);
    expect(document.querySelector('.clip-removed')).not.toBeNull();
  });

  it("does not follow the editor's own edits or an undo", () => {
    startRun();
    land([trim(150)], 'user');
    act(() => editor.undo());
    expect(lanes().scrollLeft).toBe(0);
    expect(cues()).toEqual([]);
  });

  it('scrolls the stack to a track below it', () => {
    startRun();
    land([
      {
        type: 'add_clip',
        trackId: 'extra11',
        assetId: 'a',
        clipId: 'new',
        start: 0,
        end: 2,
        sourceStart: 0,
        sourceEnd: 2,
      },
    ]);
    expect(lanes().scrollLeft).toBe(0);
    expect(stack().scrollTop).toBeGreaterThan(0);
  });
});

describe('once the editor takes the view', () => {
  const takeovers: [string, () => void][] = [
    ['a wheel scroll', () => void fireEvent.wheel(lanes(), { deltaX: 40 })],
    ['a press on a clip', () => void fireEvent.pointerDown(screen.getByLabelText('clip shot1'))],
    ['a scroll key', () => void fireEvent.keyDown(lanes(), { key: 'End' })],
    ['a zoom', () => act(() => editor.setZoom(editor.state.pxPerSecond * 1.5))],
    ['a seek', () => act(() => editor.seek(3))],
  ];
  it.each(takeovers)('%s stops the following for the rest of the run', (_name, takeOver) => {
    startRun();
    takeOver();
    const held = lanes().scrollLeft;
    land([trim(150)]);
    expect(lanes().scrollLeft).toBe(held);
    expect(cues()).toEqual(['agent-edge-cue is-right']);
    act(() => void vi.advanceTimersByTime(EDGE_CUE_MS));
    expect(cues()).toEqual([]);

    endRun();
    startRun();
    land([trim(150, 2)]);
    expect(lanes().scrollLeft).toBeGreaterThan(held);
  });

  it('is not triggered by scrolling nobody asked for, or by other keys', () => {
    startRun();
    land([trim(100)]);
    // What the browser sends after our own move, then after an edit shortens the lanes.
    fireEvent.scroll(lanes());
    fireEvent.scroll(lanes());
    fireEvent.keyDown(lanes(), { key: 'z', metaKey: true });
    const before = lanes().scrollLeft;
    land([trim(180)]);
    expect(lanes().scrollLeft).toBeGreaterThan(before);
  });
});

describe('with no run live', () => {
  it('leaves the view alone and lights the edge', () => {
    land([trim(150)]);
    expect(lanes().scrollLeft).toBe(0);
    expect(cues()).toEqual(['agent-edge-cue is-right']);
  });
});
