/**
 * The laid-out size of a canvas, delivered when it is free to read.
 *
 * A zoom resizes every clip's canvases in one frame. Painting a canvas sets its backing size,
 * which invalidates layout, so a painter that then asks the NEXT canvas for `offsetWidth` makes
 * the browser lay the whole page out again, once per canvas. A ResizeObserver reports a size the
 * browser has already computed, first when it starts observing and then on every change, so
 * painters take their size from here and never ask.
 */
export interface CanvasBox {
  readonly width: number;
  readonly height: number;
}

/**
 * Report `canvas`'s size now and whenever it changes, in the whole pixels `offsetWidth` gives.
 * `onBox` may read styles but must leave painting to an animation frame: another canvas's
 * callback runs right after it.
 *
 * @returns Stops observing.
 */
export function observeCanvasBox(
  canvas: HTMLCanvasElement,
  onBox: (box: CanvasBox) => void,
): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver((entries) => {
    const rect = entries[entries.length - 1]?.contentRect;
    if (rect) onBox({ width: Math.round(rect.width), height: Math.round(rect.height) });
  });
  observer.observe(canvas);
  return () => observer.disconnect();
}
