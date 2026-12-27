/**
 * What a replace edit does to everything already done to the shot (PE11).
 *
 * `set_clip_media` keeps the clip whole: its place, length, grade, crop, animation, transitions
 * and speed. Three things on a clip belong to the FOOTAGE and not to the shot, so carrying them
 * over unchanged would put something wrong on the new picture. This module is the one place that
 * says what happens to each: masks that trace the old picture go, geometry measured in the old
 * picture's pixels or on its clock is moved onto the new one, and a silent shot stays silent.
 */
import {
  masksOf,
  type Asset,
  type Clip,
  type CropRect,
  type MaskLayer,
} from '@framepilot/timeline-schema';
import { effectToRemoveWith } from './mask-commands.js';
import { assetDisplaySize, type DisplaySize } from './mask-geometry.js';
import type { Operation } from './operations.js';

/** Two shapes this close are the same shape: 1920x1080 and 3840x2160, or 1920x1088. */
const SAME_SHAPE_TOLERANCE = 0.02;
const WHOLE_PICTURE: CropRect = { x: 0, y: 0, width: 1, height: 1 };
/** Animated on a clip, these say where the picture sits in the frame. */
const FRAMING_PROPERTIES: ReadonlySet<string> = new Set(['x', 'y', 'scale']);
const TIME_EPSILON = 1e-6;

/**
 * Whether a file carries sound: `false` for a still or a video the engine probed and found none
 * in, `undefined` when nobody has looked. The engine draws waveform peaks exactly for the files
 * that have sound, which is the render's own rule (`compiler.py#_audio_content_end`).
 */
export function assetHasSound(asset: Pick<Asset, 'kind' | 'media'>): boolean | undefined {
  if (asset.kind === 'audio') return true;
  if (asset.kind === 'image') return false;
  if ((asset.media?.peaks?.length ?? 0) > 0) return true;
  return assetDisplaySize(asset.media) === null ? undefined : false;
}

/** Whether a mask traces what was in the old picture: a cut-out, or a shape that was tracked. */
export const maskFollowsFootage = (mask: MaskLayer): boolean =>
  mask.kind === 'matte' || mask.tracking !== undefined;

const aspectOf = (size: DisplaySize, window: CropRect = WHOLE_PICTURE): number =>
  (size.width * window.width) / (size.height * window.height);
const sameShape = (a: number, b: number): boolean => Math.abs(a / b - 1) <= SAME_SHAPE_TOLERANCE;
const roundCrop = (value: number): number => Math.round(value * 1e6) / 1e6;

/** The largest window of a shape a picture holds. */
function largestWindow(aspect: number, size: DisplaySize): { width: number; height: number } {
  const relative = aspect / aspectOf(size);
  return { width: Math.min(1, relative), height: Math.min(1, 1 / relative) };
}

/**
 * The window of the new picture that takes the same room on screen as the old one did: the same
 * shape, as tight, around the same point.
 *
 * WHY only for a shot that was framed: crop fractions mean a different shape in a source of a
 * different shape, and the renderer fits what it is given, so carrying them over puts bars in the
 * export. A whole picture shown fitted, bars and all, was not framed and stays whole.
 *
 * @returns `undefined` when the framing needs no change, `null` for the whole picture.
 */
function cropForNewPicture(
  clip: Clip,
  from: DisplaySize,
  to: DisplaySize,
  frame: DisplaySize | undefined,
): CropRect | null | undefined {
  if (sameShape(aspectOf(from), aspectOf(to))) return undefined;
  const framed =
    clip.crop !== undefined ||
    clip.keyframes.some(({ property }) => FRAMING_PROPERTIES.has(property)) ||
    (frame !== undefined && sameShape(aspectOf(from), aspectOf(frame)));
  if (!framed) return undefined;
  const old = clip.crop ?? WHOLE_PICTURE;
  const aspect = aspectOf(from, old);
  const tightness = old.width / largestWindow(aspect, from).width;
  const largest = largestWindow(aspect, to);
  const width = roundCrop(Math.min(1, largest.width * tightness));
  const height = roundCrop(Math.min(1, largest.height * tightness));
  if (width === 1 && height === 1) return null;
  const around = (start: number, oldSize: number, size: number): number =>
    roundCrop(Math.max(0, Math.min(1 - size, start + oldSize / 2 - size / 2)));
  return {
    x: around(old.x, old.width, width),
    y: around(old.y, old.height, height),
    width,
    height,
  };
}

/** Take off every mask that traces the old picture, with the grade or blur only it limited. */
function removeFootageMasks(clip: Clip): { ops: Operation[]; left: MaskLayer[] } {
  const ops: Operation[] = [];
  let rest = clip;
  for (const mask of masksOf(clip).filter(maskFollowsFootage)) {
    // Left behind, a blur or a darkening meant for one face would cover the whole shot.
    const effectId = effectToRemoveWith(rest, mask, true);
    ops.push(
      effectId === null
        ? { type: 'remove_mask', clipId: clip.id, maskId: mask.id }
        : { type: 'remove_clip_effect', clipId: clip.id, effectId },
    );
    rest = {
      ...rest,
      effects: rest.effects.filter((effect) => effect.id !== effectId),
      masks: masksOf(rest).filter((other) => other !== mask),
    };
  }
  return { ops, left: masksOf(rest).slice() };
}

/** Mute a clip and leave the rest of its sound as it is set. */
function mute(clip: Clip): Operation {
  const gainDb = clip.effects.find((effect) => effect.type === 'audio_gain')?.params.gainDb;
  return {
    type: 'adjust_audio',
    clipId: clip.id,
    gainDb: typeof gainDb === 'number' ? gainDb : 0,
    muted: true,
  };
}

/** Whether a mask stores instants on its footage's clock. */
const isTimed = (mask: MaskLayer): boolean =>
  mask.keyframes.length > 0 || (mask.kind === 'path' && mask.pathKeyframes.length > 0);

/** Re-place the masks that stay: same spot in the picture, same moment of the shot. */
function moveMasks(
  clip: Clip,
  masks: readonly MaskLayer[],
  from: DisplaySize | null,
  to: DisplaySize | null,
  sourceStart: number,
): { before: Operation[]; after: Operation[] } {
  const none = { before: [], after: [] };
  if (masks.length === 0) return none;
  // An unmeasured picture has no pixels to convert between, so its masks keep their numbers.
  const oldSize = from !== null && to !== null ? from : { width: 1, height: 1 };
  const newSize = from !== null && to !== null ? to : oldSize;
  const resized = oldSize.width !== newSize.width || oldSize.height !== newSize.height;
  const retimed =
    Math.abs(sourceStart - clip.sourceStart) > TIME_EPSILON && masks.some((mask) => isTimed(mask));
  if (!resized && !retimed) return none;
  return {
    before: masks.map((mask) => ({ type: 'remove_mask', clipId: clip.id, maskId: mask.id })),
    after: [
      {
        type: 'paste_masks',
        clipId: clip.id,
        masks,
        ids: masks.map((mask) => mask.id),
        from: { assetId: clip.assetId, ...oldSize, sourceStart: clip.sourceStart },
        to: newSize,
      },
    ],
  };
}

/** One shot, the footage it shows now and the footage it is to show. */
export interface ReplaceShotInput {
  readonly clip: Clip;
  readonly from: Asset | undefined;
  readonly to: Asset;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  /** `false` on an audio track, where a clip of a video file is its sound and shows nothing. */
  readonly showsPicture: boolean;
  /** The sequence's frame, which tells a shot that fills it from one shown whole with bars. */
  readonly frame?: DisplaySize | undefined;
}

/**
 * The operations that put new footage in a shot's place.
 *
 * Reading the same file from another second is the same picture, and its masks are stored on the
 * file's own clock, so that case is the media operation alone. So is a clip that is only sound.
 *
 * @param input - The shot, both files, and the source range that keeps its length and speed.
 */
export function replaceShotOperations(input: ReplaceShotInput): Operation[] {
  const { clip, from, to, sourceStart, sourceEnd } = input;
  const media: Operation = {
    type: 'set_clip_media',
    clipId: clip.id,
    assetId: to.id,
    sourceStart,
    sourceEnd,
  };
  if (clip.assetId === to.id || !input.showsPicture) return [media];
  const oldSize = assetDisplaySize(from?.media);
  const newSize = assetDisplaySize(to.media);
  const removed = removeFootageMasks(clip);
  const moved = moveMasks(clip, removed.left, oldSize, newSize, sourceStart);
  const crop =
    oldSize === null || newSize === null
      ? undefined
      : cropForNewPicture(clip, oldSize, newSize, input.frame);
  // Nothing was heard here, and swapping the picture must not add a sound nobody asked for.
  const staysSilent =
    from !== undefined && assetHasSound(from) === false && assetHasSound(to) !== false;
  return [
    ...removed.ops,
    ...moved.before,
    media,
    ...moved.after,
    ...(crop === undefined ? [] : [{ type: 'set_clip_crop' as const, clipId: clip.id, crop }]),
    ...(staysSilent ? [mute(clip)] : []),
  ];
}
