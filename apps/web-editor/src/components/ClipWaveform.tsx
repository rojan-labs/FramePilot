/**
 * Canvas-based audio waveform for timeline clips.
 *
 * Responsiveness: a ResizeObserver watches the canvas element so any change
 * to the clip's CSS size (zoom in/out, trim, window resize) triggers an
 * immediate repaint at the correct physical resolution — no prop needed.
 *
 * Performance: the first paint goes through OffscreenCanvas → createImageBitmap
 * so the main thread isn't blocked. Subsequent identical sizes are served from
 * the ImageBitmap cache as a single drawImage() call.
 *
 * Playhead independence: this canvas only redraws when peak data or clip size
 * changes — never for playhead movement, which lives on a separate CSS layer.
 */
import { type JSX, useEffect, useRef } from 'react';
import type { AssetMedia } from '@framepilot/timeline-schema';
import { useWaveformPeaks } from '../editor/useWaveformPeaks.js';
import { renderWaveform, type WaveformStyle } from '../editor/waveformRenderer.js';
import { LruCache } from '../editor/lruCache.js';
import { observeCanvasBox, type CanvasBox } from '../editor/canvasBox.js';
import { subscribeThemeChange } from '../editor/theme-change.js';

// ── ImageBitmap cache ──────────────────────────────────────────────────────
// Key: "{source}:{bucketW}:{physH}:{colours}", where the source is an asset AND the range of it
// the clip plays: two clips cut from one recording at the same width are different waveforms.
//
// A continuous zoom gesture resizes every clip every animation frame, so keying
// on the EXACT physical width minted a brand-new ImageBitmap per frame — an
// unbounded cache of GPU-backed bitmaps that made repeated zooming lag the whole
// app. Two fixes: (1) quantize the width to WIDTH_BUCKET_PX buckets so nearby zoom
// levels reuse one bitmap (blitted scaled to the exact size — imperceptible for a
// waveform), and (2) bound the cache with an LRU that closes each evicted bitmap
// so its backing memory is freed immediately.
/** Cap on decoded waveform bitmaps kept alive (LRU-evicted, each `close()`d, beyond this). */
export const MAX_WAVEFORM_BITMAPS = 120;
const bitmapCache = new LruCache<string, ImageBitmap>(MAX_WAVEFORM_BITMAPS, (bmp) => bmp.close());

/** Drop every cached waveform bitmap (closing each) — called when the project changes (P6.2). */
export function clearWaveformBitmapCache(): void {
  bitmapCache.clear();
}

/** How many waveform bitmaps are cached right now (tests, resource probes). */
export function waveformBitmapCacheSize(): number {
  return bitmapCache.size;
}

/**
 * Cap on a waveform canvas's backing-store width (device px). A clip zoomed in
 * on a long timeline can be hundreds of thousands of CSS px wide; sizing the
 * canvas to match exceeds browser per-dimension canvas limits (~32k px) and
 * allocates hundreds of MB per clip that the GPU never reclaims — the "zoom in
 * and the whole app lags until restart" failure. The backing store is clamped
 * and CSS stretches it across the clip; for a waveform the stretch is
 * imperceptible (only the on-screen slice of a huge clip is visible anyway).
 */
export const MAX_WAVEFORM_BACKING_PX = 8192;

/** Device-px width bucket — nearby zoom levels share one cached bitmap. */
const WIDTH_BUCKET_PX = 48;
const bucketWidth = (physW: number): number =>
  Math.max(WIDTH_BUCKET_PX, Math.round(physW / WIDTH_BUCKET_PX) * WIDTH_BUCKET_PX);

// Stable empty-markers default so an omitted `markers` prop keeps a constant
// identity — otherwise a fresh `[]` each render re-fires the repaint effect
// (dep `[peaks, markers, assetId]`) on every parent re-render (perf slice 4).
const EMPTY_MARKERS: readonly number[] = [];

function cacheKey(
  source: string,
  bucketW: number,
  physH: number,
  style: Partial<WaveformStyle>,
): string {
  // The colours are part of the picture: the same peaks painted teal (a video band)
  // and blue (an audio clip), or in the other theme, are different bitmaps.
  return `${source}:${bucketW}:${physH}:${style.barColor ?? ''}:${style.background ?? ''}`;
}

/**
 * The CSS custom properties that colour a painted waveform, per layout variant
 * (ADR 0198 §5: a video clip's band is teal, an audio clip blue).
 */
const WAVEFORM_COLOR_PROPERTIES = {
  full: { barColor: '--clip-wave-audio', background: '--clip-wave-audio-bg' },
  band: { barColor: '--clip-wave-video', background: '--clip-wave-video-bg' },
} as const;

/**
 * Resolve a waveform canvas's colours from the theme.
 *
 * A canvas cannot resolve `var()`, so the colours are read from the canvas element's
 * computed style — once per paint, never per frame (paints are rAF-coalesced and only
 * run when the peaks or the clip's size change). A property the stylesheet does not set
 * is left out, so the renderer's defaults apply and a host without the timeline skin
 * paints exactly as it did before.
 *
 * @param canvas - The waveform canvas (inherits the custom properties from its clip).
 * @param variant - `full` for an audio clip, `band` for a video clip's strip.
 * @returns The colour overrides to pass to {@link renderWaveform}.
 */
export function waveformStyleFor(
  canvas: HTMLCanvasElement,
  variant: 'full' | 'band',
): Partial<WaveformStyle> {
  const computed = getComputedStyle(canvas);
  const properties = WAVEFORM_COLOR_PROPERTIES[variant];
  const barColor = computed.getPropertyValue(properties.barColor).trim();
  const background = computed.getPropertyValue(properties.background).trim();
  return {
    ...(barColor === '' ? {} : { barColor }),
    ...(background === '' ? {} : { background }),
  };
}

// ── Render pipeline ────────────────────────────────────────────────────────

/** The latest paint of each canvas, so a bitmap that decodes late never lands on a newer one. */
const latestPaint = new WeakMap<HTMLCanvasElement, symbol>();

/**
 * Paint one waveform canvas, serving and populating the bounded bitmap cache.
 *
 * Exported because the cache's bound and its release-on-evict behaviour are the
 * only things standing between a zoom gesture and hundreds of retained GPU
 * bitmaps — and jsdom has no layout engine, so the only way to test them is to
 * drive this step directly with a canvas whose size is declared.
 */
export async function paintCanvas(
  canvas: HTMLCanvasElement,
  peaks: readonly number[],
  markers: readonly number[],
  source: string,
  style: Partial<WaveformStyle> = {},
  box: CanvasBox = { width: canvas.offsetWidth, height: canvas.offsetHeight },
): Promise<void> {
  const dpr = window.devicePixelRatio || 1;
  const { width: cssW, height: cssH } = box;
  if (cssW <= 0 || cssH <= 0 || peaks.length === 0) return;

  const paint = Symbol('waveform paint');
  latestPaint.set(canvas, paint);

  const physW = Math.min(Math.round(cssW * dpr), MAX_WAVEFORM_BACKING_PX);
  const physH = Math.round(cssH * dpr);
  // Render/cache at a bucketed width so continuous zoom reuses one bitmap; the
  // exact-size canvas backing store then scales it on blit (drawImage stretch).
  const bucketW = bucketWidth(physW);
  const key = cacheKey(source, bucketW, physH, style);

  // ── Cache hit: instant blit (scaled from the bucket size to the exact size) ─
  const cached = bitmapCache.get(key);
  if (cached) {
    canvas.width = physW;
    canvas.height = physH;
    canvas.getContext('2d')?.drawImage(cached, 0, 0, physW, physH);
    return;
  }

  // ── Cache miss: render off-thread at the bucket width, then blit scaled ─────
  if (typeof OffscreenCanvas !== 'undefined') {
    const offscreen = new OffscreenCanvas(bucketW, physH);
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;
    renderWaveform(ctx, peaks, bucketW, physH, markers, style);
    const bmp = await createImageBitmap(offscreen);
    bitmapCache.set(key, bmp);
    // Guard: the canvas may have been painted again while we were awaiting.
    if (latestPaint.get(canvas) === paint) {
      canvas.width = physW;
      canvas.height = physH;
      canvas.getContext('2d')?.drawImage(bmp, 0, 0, physW, physH);
    }
  } else {
    // Synchronous fallback (no OffscreenCanvas support)
    canvas.width = physW;
    canvas.height = physH;
    const ctx = canvas.getContext('2d');
    if (ctx) renderWaveform(ctx, peaks, physW, physH, markers, style);
  }
}

/**
 * Paint a waveform canvas in the current theme's colours, falling back to a
 * synchronous render when the off-thread bitmap path fails.
 */
function paintWithFallback(
  canvas: HTMLCanvasElement,
  peaks: readonly number[],
  markers: readonly number[],
  source: string,
  style: Partial<WaveformStyle>,
  box: CanvasBox,
): void {
  paintCanvas(canvas, peaks, markers, source, style, box).catch(() => {
    const dpr = window.devicePixelRatio || 1;
    const physW = Math.min(Math.round(box.width * dpr), MAX_WAVEFORM_BACKING_PX);
    const physH = Math.round(box.height * dpr);
    canvas.width = physW;
    canvas.height = physH;
    const ctx = canvas.getContext('2d');
    if (ctx) renderWaveform(ctx, peaks, physW, physH, markers, style);
  });
}

// ── Component ──────────────────────────────────────────────────────────────

export interface ClipWaveformProps {
  assetId: string;
  media: AssetMedia | undefined;
  assetPath: string | undefined;
  sourceStart: number;
  sourceEnd: number;
  /** Relative event positions (0..1) — rendered as orange ticks at clip bottom. */
  markers?: readonly number[];
  /**
   * Layout mode. `full` (default) fills the whole clip — used by audio-only clips.
   * `band` confines the canvas to a thin strip at the clip bottom (positioned by
   * CSS) — used by video clips that sit above a filmstrip picture layer. The render
   * math is identical; only the canvas's CSS box differs.
   */
  variant?: 'full' | 'band';
}

export function ClipWaveform({
  assetId,
  media,
  assetPath,
  sourceStart,
  sourceEnd,
  markers = EMPTY_MARKERS,
  variant = 'full',
}: ClipWaveformProps): JSX.Element | null {
  const { peaks } = useWaveformPeaks(assetId, media, assetPath, sourceStart, sourceEnd);
  const source = `${assetId}:${String(sourceStart)}:${String(sourceEnd)}`;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Stable ref so ResizeObserver callback always sees latest peaks/markers.
  const peaksRef = useRef<readonly number[]>(peaks);
  const markersRef = useRef<readonly number[]>(markers);
  const boxRef = useRef<CanvasBox | null>(null);
  peaksRef.current = peaks;
  markersRef.current = markers;

  // Mounted only once there are peaks (the canvas does not exist before), so the
  // observers below are keyed on that too — keyed on `assetId` alone they ran while
  // the canvas was still absent and never attached when the peaks arrived later.
  const hasPeaks = peaks.length > 0;

  // ── Repaint on resize and on a theme switch ──────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let rafId = 0;
    const scheduleRepaint = (): void => {
      const box = boxRef.current;
      if (!box) return;
      // Read here, not in the frame callback: there another clip has already painted, and
      // reading a style after a paint makes the browser recalculate it.
      const style = waveformStyleFor(canvas, variant);
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        paintWithFallback(canvas, peaksRef.current, markersRef.current, source, style, box);
      });
    };

    const stop = observeCanvasBox(canvas, (box) => {
      boxRef.current = box;
      scheduleRepaint();
    });
    // A theme switch changes the colours `waveformStyleFor` reads but not the canvas
    // size, so no resize is ever reported for it. One shared theme watcher (not one
    // per clip) schedules the repaint; the new palette is a new cache key.
    const unsubscribeTheme = subscribeThemeChange(scheduleRepaint);

    return () => {
      stop();
      unsubscribeTheme();
      cancelAnimationFrame(rafId);
    };
  }, [source, variant, hasPeaks]);

  // ── Repaint when peaks arrive / change ────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || peaks.length === 0) return;
    // Not laid out yet: the first size report paints it.
    const box = boxRef.current;
    if (!box) return;
    const style = waveformStyleFor(canvas, variant);
    const rafId = requestAnimationFrame(() => {
      paintWithFallback(canvas, peaks, markers, source, style, box);
    });
    return () => cancelAnimationFrame(rafId);
  }, [peaks, markers, source, variant]);

  // No peaks yet and no skeleton — return null so the clip background shows.
  if (peaks.length === 0) return null;

  const canvasClass =
    variant === 'band' ? 'clip-waveform-canvas clip-waveform--band' : 'clip-waveform-canvas';

  return (
    <>
      <canvas ref={canvasRef} className={canvasClass} aria-hidden="true" />
      <div className="clip-waveform-sel-overlay" aria-hidden="true" />
    </>
  );
}
