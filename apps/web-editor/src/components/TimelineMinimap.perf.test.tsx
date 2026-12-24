/**
 * Perf regression guard: the sequence-wide strips (the timeline overview, the monitor's cut
 * ticks) must not add an element per clip. Each such element was a paint layer entry the browser
 * worked through on every frame of the whole window (docs/guides/performance-budgets.md).
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import type { Clip, Timeline } from '@framepilot/timeline-schema';
import { TimelineMinimap } from './TimelineMinimap.js';
import { PreviewScrubBar } from './PreviewScrubBar.js';

const timelineOf = (count: number): Timeline => ({
  tracks: [
    {
      id: 'v1',
      type: 'video',
      clips: Array.from({ length: count }, (_, i): Clip => ({
        id: `c${String(i)}`,
        assetId: 'a',
        trackId: 'v1',
        start: i,
        end: i + 1,
        sourceStart: 0,
        sourceEnd: 1,
        effects: [],
        keyframes: [],
      })),
    },
  ],
});

const overviewElements = (count: number): number =>
  render(
    <TimelineMinimap
      timeline={timelineOf(count)}
      trackOrder={['v1']}
      pxPerSecond={10}
      contentWidth={count * 10}
      scrollLeft={0}
      clientWidth={100}
      onScrollTo={() => undefined}
    />,
  ).container.querySelectorAll('*').length;

const scrubElements = (count: number): number =>
  render(
    <PreviewScrubBar
      durationSec={count}
      currentTimeSec={0}
      fps={30}
      editPoints={Array.from({ length: count }, (_, i) => i)}
      onSeek={() => undefined}
      formatTimeLabel={String}
    />,
  ).container.querySelectorAll('*').length;

describe('sequence-wide strips cost the same however long the edit is', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 300,
      left: 0,
    } as DOMRect);
  });
  afterEach(() => vi.restoreAllMocks());

  it('draws the overview in a fixed number of elements', () => {
    expect(overviewElements(1000)).toBe(overviewElements(2));
  });

  it('draws the cut ticks in a fixed number of elements', () => {
    expect(scrubElements(1000)).toBe(scrubElements(2));
  });
});
