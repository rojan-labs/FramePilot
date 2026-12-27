/**
 * The frame a new project starts with: shape, size and frame rate.
 *
 * The shapes are the monitor's own canvas presets ({@link ORIENTATION_PRESETS}), so what a
 * project is created as and what the editor later calls it are one vocabulary. The choice is
 * remembered on this machine: people who cut vertical shorts cut the next one vertical too.
 */
import { createLogger } from '@framepilot/shared-types';
import { DEFAULT_FPS } from './project.js';
import {
  CUSTOM_ORIENTATION_ID,
  ORIENTATION_PRESETS,
  type OrientationPreset,
  type Resolution,
} from './orientation.js';

const log = createLogger('project-format');

const STORAGE_KEY = 'framepilot.newProjectFormat';

/** Frame sizes by the short edge, the way the export dialog names them. */
export const FRAME_SIZES = [
  { shortEdge: 720, label: '720p' },
  { shortEdge: 1080, label: '1080p' },
  { shortEdge: 1440, label: '1440p' },
  { shortEdge: 2160, label: '4K' },
] as const;

export const DEFAULT_SHORT_EDGE = 1080;

/** Rates offered for a new project. */
export const FRAME_RATES: readonly number[] = [24, 25, 30, 50, 60];

/** Smallest and largest side a custom frame may have, in pixels. */
export const MIN_FRAME_SIDE = 240;
export const MAX_FRAME_SIDE = 7680;

/** Two shapes closer than this read as the same shape (1920×1080 and 1920×1088). */
const SHAPE_TOLERANCE = 0.02;

/** The presets from tallest to widest: the order they stand in side by side. */
export const FRAME_SHAPES: readonly OrientationPreset[] = [...ORIENTATION_PRESETS].sort(
  (a, b) => aspectOf(a.resolution) - aspectOf(b.resolution),
);

/** A new project's frame. `shape` is a preset id, or {@link CUSTOM_ORIENTATION_ID}. */
export interface ProjectFormat {
  readonly shape: string;
  readonly resolution: Resolution;
  readonly fps: number;
}

export const DEFAULT_PROJECT_FORMAT: ProjectFormat = {
  shape: '9:16',
  resolution: { width: 1080, height: 1920 },
  fps: DEFAULT_FPS,
};

/** Width over height. */
export function aspectOf(frame: Resolution): number {
  return frame.width / frame.height;
}

/** Nearest even number: video encoders refuse an odd side. */
const toEven = (value: number): number => Math.round(value / 2) * 2;

/** The preset shape at a size, e.g. 9:16 at 2160 → 2160 × 3840. */
export function resolutionFor(shape: OrientationPreset, shortEdge: number): Resolution {
  const { width, height } = shape.resolution;
  const scale = shortEdge / Math.min(width, height);
  return { width: toEven(width * scale), height: toEven(height * scale) };
}

/** The preset a frame has the shape of, or `null`. */
export function shapeOf(frame: Resolution): OrientationPreset | null {
  const aspect = aspectOf(frame);
  return (
    FRAME_SHAPES.find(
      (shape) => Math.abs(aspectOf(shape.resolution) / aspect - 1) <= SHAPE_TOLERANCE,
    ) ?? null
  );
}

/** The format with another shape, keeping its size step and rate. */
export function withShape(format: ProjectFormat, shapeId: string): ProjectFormat {
  const shape = FRAME_SHAPES.find((candidate) => candidate.id === shapeId);
  if (!shape) return { ...format, shape: CUSTOM_ORIENTATION_ID };
  const shortEdge = Math.min(format.resolution.width, format.resolution.height);
  const size = FRAME_SIZES.some((option) => option.shortEdge === shortEdge)
    ? shortEdge
    : DEFAULT_SHORT_EDGE;
  return { ...format, shape: shape.id, resolution: resolutionFor(shape, size) };
}

/**
 * The format shaped like a piece of footage. A preset shape keeps the chosen size (4K footage
 * is usually cut in a 1080p project); an unusual shape takes the footage's own pixels.
 */
export function matchFootage(format: ProjectFormat, footage: Resolution): ProjectFormat {
  const shape = shapeOf(footage);
  if (shape) return withShape(format, shape.id);
  return {
    ...format,
    shape: CUSTOM_ORIENTATION_ID,
    resolution: { width: toEven(footage.width), height: toEven(footage.height) },
  };
}

/** Why one side of a frame cannot be used, or `null` when it can. */
export function sideProblem(side: number): string | null {
  if (!Number.isInteger(side) || side < MIN_FRAME_SIDE || side > MAX_FRAME_SIDE) {
    return `Each side needs to be ${MIN_FRAME_SIDE} to ${MAX_FRAME_SIDE} pixels.`;
  }
  return side % 2 === 0 ? null : 'Use even numbers: video needs them.';
}

/** Why a frame cannot be used, or `null` when it can. */
export function frameProblem({ width, height }: Resolution): string | null {
  return sideProblem(width) ?? sideProblem(height);
}

/** The format used last time, or the default when there is none (or it is damaged). */
export function loadLastFormat(storage: Storage = localStorage): ProjectFormat {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT_PROJECT_FORMAT;
    const saved = JSON.parse(raw) as Partial<ProjectFormat>;
    const { resolution, fps } = saved;
    if (!resolution || frameProblem(resolution) !== null) return DEFAULT_PROJECT_FORMAT;
    if (typeof fps !== 'number' || !FRAME_RATES.includes(fps)) return DEFAULT_PROJECT_FORMAT;
    // The shape is read back from the pixels unless the frame was typed in by hand.
    const shape =
      saved.shape === CUSTOM_ORIENTATION_ID
        ? CUSTOM_ORIENTATION_ID
        : (shapeOf(resolution)?.id ?? CUSTOM_ORIENTATION_ID);
    return { shape, resolution: { width: resolution.width, height: resolution.height }, fps };
  } catch (error) {
    log.warn('the last project format could not be read', { error: String(error) });
    return DEFAULT_PROJECT_FORMAT;
  }
}

/** Remember the format for the next project. Best effort: a full store costs only the memory. */
export function saveLastFormat(format: ProjectFormat, storage: Storage = localStorage): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(format));
  } catch (error) {
    log.warn('the project format could not be remembered', { error: String(error) });
  }
}
