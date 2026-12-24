/** Two clips cut from one recording draw their own part of it, even at the same width. */
import type { JSX } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { ClipWaveform, clearWaveformBitmapCache } from './ClipWaveform.js';

const drawn = vi.fn();
const context = { drawImage: drawn };

vi.mock('../editor/waveformRenderer.js', () => ({
  renderWaveform: (_ctx: unknown, peaks: readonly number[]) => {
    rendered.push([...peaks]);
  },
}));
const rendered: number[][] = [];

beforeEach(() => {
  rendered.length = 0;
  clearWaveformBitmapCache();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: ResizeObserverCallback) {}
      // The browser reports the size it has as soon as it is asked to watch.
      observe(): void {
        const entry = { contentRect: { width: 96, height: 32 } } as ResizeObserverEntry;
        this.report([entry], this as never);
      }
      disconnect(): void {}
    },
  );
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext(): unknown {
        return context;
      }
    },
  );
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ close: () => undefined }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('takes its size from the resize report, never by asking for layout', async () => {
  const asked = vi.spyOn(HTMLCanvasElement.prototype, 'offsetWidth', 'get').mockReturnValue(96);
  render(
    <ClipWaveform
      assetId="talk"
      media={{ peaks: [0.1, 0.2], peaksPerSecond: 1 }}
      assetPath={undefined}
      sourceStart={0}
      sourceEnd={2}
    />,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  expect(rendered[0]).toEqual([0.1, 0.2]);
  expect(asked).not.toHaveBeenCalled();
});

it('does not serve one clip the waveform of another part of the same recording', async () => {
  const media = { peaks: [0.1, 0.2, 0.8, 0.9], peaksPerSecond: 1 };
  const clip = (start: number): JSX.Element => (
    <ClipWaveform
      assetId="talk"
      media={media}
      assetPath={undefined}
      sourceStart={start}
      sourceEnd={start + 2}
    />
  );
  render(clip(0));
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  render(clip(2));
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  expect(new Set(rendered.map(String))).toEqual(new Set(['0.1,0.2', '0.8,0.9']));
});
