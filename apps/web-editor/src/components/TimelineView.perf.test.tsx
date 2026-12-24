/**
 * Perf regression guard for the timeline lane render on a CAPTION-HEAVY project.
 *
 * The bug this exists to prevent: deciding whether a cut can carry a transition derives
 * the whole timeline's cut structure (a `buildTimelineMap` walk plus a full
 * `listEditBoundaries` pass, each allocating a span per clip). The lane render used to
 * ask that question **per junction, per re-render** — and `add_caption_layer` produces one
 * butt-joined clip per spoken cue, so a few minutes of speech is 150+ junctions on one
 * lane. Every horizontal scroll, zoom, selection change and drag frame therefore cost
 * hundreds of full-timeline walks, to draw affordances on cuts that a caption lane can
 * never take a transition at anyway.
 *
 * Three shape invariants (never wall-clock — a timing assertion in jsdom is a flake
 * generator), one per part of the fix:
 *
 *  1. A caption lane is never asked at all.
 *  2. A re-render that does not change the timeline re-derives nothing.
 *  3. The cut structure is derived once for the whole timeline, not once per junction.
 *
 * And one behaviour guard, because an optimisation that deletes the feature is not one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, type JSX } from 'react';
import type { Clip, Timeline, Track } from '@framepilot/timeline-schema';
import { SettingsProvider } from '../editor/useSettings.js';
import { type UseEditor, useEditor } from '../editor/useEditor.js';
import { EDIT_PULSE_MS } from '../editor/useEditPulse.js';

const counters = vi.hoisted(() => ({
  indexBuilds: 0,
  eligibilityChecks: 0,
  /** Ids of the clips whose block rendered, in order. */
  clipRenders: [] as string[],
  followRenders: 0,
}));

// Memoised like the real one, so it counts the renders its props cause.
vi.mock('./timeline/AgentEditFollow.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./timeline/AgentEditFollow.js')>();
  const { memo } = await import('react');
  return {
    ...actual,
    AgentEditFollow: memo((props: Parameters<typeof actual.AgentEditFollow>[0]) => {
      counters.followRenders += 1;
      return <actual.AgentEditFollow {...props} />;
    }),
  };
});

// Every clip block renders exactly one of these, so it stands in for the memoised clip.
vi.mock('./ClipProcessingBand.js', () => ({
  ClipProcessingBand: ({ clipId }: { clipId: string }) => {
    counters.clipRenders.push(clipId);
    return null;
  },
}));

vi.mock('@framepilot/editor-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@framepilot/editor-core')>();
  return {
    ...actual,
    buildTransitionBoundaryIndex: (
      ...args: Parameters<typeof actual.buildTransitionBoundaryIndex>
    ) => {
      counters.indexBuilds += 1;
      return actual.buildTransitionBoundaryIndex(...args);
    },
    transitionEligibilityIn: (...args: Parameters<typeof actual.transitionEligibilityIn>) => {
      counters.eligibilityChecks += 1;
      return actual.transitionEligibilityIn(...args);
    },
  };
});

const { TimelineView } = await import('./TimelineView.js');

const CUE_SECONDS = 0.4;

/** Butt-joined cues on one caption lane — the shape `add_caption_layer` produces. */
function captionCues(count: number): Clip[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `cue${i}`,
    assetId: 'm',
    trackId: 'c',
    start: i * CUE_SECONDS,
    end: (i + 1) * CUE_SECONDS,
    sourceStart: 0,
    sourceEnd: CUE_SECONDS,
    effects: [],
    keyframes: [],
  }));
}

/** `n` butt-joined media clips on one video lane — `n - 1` real, transitionable cuts. */
function mediaCuts(n: number): Track {
  return {
    id: 'v',
    type: 'video',
    clips: Array.from({ length: n }, (_, i) => ({
      id: `shot${i}`,
      assetId: 'm',
      trackId: 'v',
      start: i * 4,
      end: (i + 1) * 4,
      sourceStart: 0,
      sourceEnd: 4,
      effects: [],
      keyframes: [],
    })),
  };
}

class FakePointerEvent extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, props: PointerEventInit = {}) {
    super(type, props);
    this.pointerId = props.pointerId ?? 0;
  }
}

beforeEach(() => {
  localStorage.clear();
  counters.indexBuilds = 0;
  counters.eligibilityChecks = 0;
  counters.clipRenders = [];
  counters.followRenders = 0;
  (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent =
    FakePointerEvent as unknown as typeof MouseEvent;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
});

function renderTimeline(timeline: Timeline): void {
  function Host(): JSX.Element {
    const editor = useEditor(timeline, ['m']);
    return <TimelineView editor={editor} assets={[]} fps={30} />;
  }
  render(
    <SettingsProvider>
      <Host />
    </SettingsProvider>,
  );
}

describe('TimelineView perf — caption-heavy timelines', () => {
  it('never asks whether a caption cue can carry a transition', () => {
    // 200 cues ⇒ 199 abutting cuts. The old lane render ran a full-timeline eligibility
    // derivation at every one of them, all to answer "no, captions cannot take one".
    renderTimeline({ tracks: [{ id: 'c', type: 'caption', clips: captionCues(200) }] });
    expect(counters.eligibilityChecks).toBe(0);
    expect(counters.indexBuilds).toBe(0);
  });

  it('re-derives nothing when a re-render does not change the timeline', () => {
    // A selection change rebuilds the lane subtree — the same class of re-render as a
    // horizontal scroll, a zoom tick, or a drag frame, and the reason the old cost was
    // paid continuously rather than once.
    renderTimeline({
      tracks: [mediaCuts(12), { id: 'c', type: 'caption', clips: captionCues(200) }],
    });
    const afterMount = { ...counters };
    expect(afterMount.eligibilityChecks).toBeGreaterThan(0); // the video lane's real cuts

    fireEvent.click(screen.getByLabelText('clip shot3'));

    expect(counters.eligibilityChecks).toBe(afterMount.eligibilityChecks);
    expect(counters.indexBuilds).toBe(afterMount.indexBuilds);
  });

  it('derives the cut structure once for the timeline, not once per cut', () => {
    renderTimeline({ tracks: [mediaCuts(30)] });
    // 29 cuts, each asked exactly once — but sharing ONE prepared index between them.
    expect(counters.eligibilityChecks).toBe(29);
    expect(counters.indexBuilds).toBe(1);
  });

  it('still offers the affordance at a real cut on a video lane', () => {
    renderTimeline({ tracks: [mediaCuts(2)] });
    expect(document.querySelector('.clip-transition-add')).not.toBeNull();
  });
});

describe('TimelineView perf — opening a long project', () => {
  it('mounts only a window of ruler ticks before the lanes are measured', () => {
    // A 1 h sequence has thousands of ticks. Mounting them all for the one render before the
    // viewport is known was the largest style and layout cost of opening a long project.
    let ticksInFirstCommit = -1;
    const timeline: Timeline = { tracks: [mediaCuts(900)] };
    function Host(): JSX.Element {
      const editor = useEditor(timeline, ['m']);
      useLayoutEffect(() => {
        if (ticksInFirstCommit === -1) {
          ticksInFirstCommit = document.querySelectorAll('.ruler-tick').length;
        }
      });
      return <TimelineView editor={editor} assets={[]} fps={30} />;
    }
    render(
      <SettingsProvider>
        <Host />
      </SettingsProvider>,
    );
    expect(ticksInFirstCommit).toBeGreaterThan(0);
    expect(ticksInFirstCommit).toBeLessThan(500);
  });
});

describe('TimelineView perf — an edit highlight', () => {
  it('adds no render pass when it starts, and renders only the touched clips when it ends', () => {
    vi.useFakeTimers();
    try {
      let editor!: UseEditor;
      const selectEffectLayers = (): void => {};
      const timeline: Timeline = {
        tracks: [mediaCuts(20), { id: 'c', type: 'caption', clips: captionCues(60) }],
      };
      function Host(): JSX.Element {
        editor = useEditor(timeline, ['m']);
        // Stable, as the editor passes it: the component's own default is a new function on
        // every render, and that alone would render every clip.
        return (
          <TimelineView
            editor={editor}
            assets={[]}
            fps={30}
            onSelectEffectLayers={selectEffectLayers}
          />
        );
      }
      render(
        <SettingsProvider>
          <Host />
        </SettingsProvider>,
      );

      counters.clipRenders = [];
      act(() =>
        editor.applyPatch({
          patchId: 'grade' as never,
          createdBy: 'agent',
          reason: 'test',
          operations: [
            { type: 'trim_clip', clipId: 'shot18', start: 72, end: 75 },
            { type: 'trim_clip', clipId: 'shot19', start: 76, end: 79 },
          ],
        }),
      );
      expect(document.querySelectorAll('.clip-pulse')).toHaveLength(2);
      // The edit itself renders the mounted clips once (their handlers read the timeline).
      // The highlight arrives in that same pass: no clip renders twice.
      expect(new Set(counters.clipRenders).size).toBe(counters.clipRenders.length);

      counters.clipRenders = [];
      act(() => void vi.advanceTimersByTime(EDIT_PULSE_MS));
      expect(document.querySelector('.clip-pulse')).toBeNull();
      expect(counters.clipRenders).toEqual(['shot18', 'shot19']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TimelineView perf — following the assistant', () => {
  it('costs nothing on a scroll frame', () => {
    renderTimeline({ tracks: [mediaCuts(20)] });
    const lanes = document.querySelector<HTMLElement>('.lane-scroll')!;
    expect(counters.followRenders).toBeGreaterThan(0);
    counters.followRenders = 0;
    for (const scrollLeft of [10, 20, 30]) {
      lanes.scrollLeft = scrollLeft;
      fireEvent.scroll(lanes);
    }
    expect(counters.followRenders).toBe(0);
  });
});
