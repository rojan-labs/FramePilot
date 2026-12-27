/**
 * @framepilot/ai-sdk/kernel/picture-windows — which seconds of the programme a patch can
 * have repainted.
 *
 * A colour reading is a render of one stretch of the timeline. Any grade used to retire every
 * reading in the run, so grading three shots sent the next colour tool back to re-render ten
 * others (#158). The edits listed here repaint only the seconds their clip is on screen, so a
 * reading of any other stretch still describes the picture. Every other operation answers
 * `undefined`, "could be anywhere": a stale reading costs more than an extra render.
 */
import {
  TRANSITION_EFFECT_TYPE,
  TRANSITION_OUT_EFFECT_TYPE,
  type AnyOperation,
} from '@framepilot/editor-core';
import type { Clip, Timeline } from '@framepilot/timeline-schema';

/** A stretch of the programme, in timeline seconds. */
export interface TimeWindow {
  readonly start: number;
  readonly end: number;
}

/** Edits that change one clip's picture and move nothing. */
const CLIP_RESTYLES: ReadonlySet<AnyOperation['type']> = new Set<AnyOperation['type']>([
  'apply_color_grade',
  'set_effect_params',
  'set_clip_crop',
  'set_clip_blend_mode',
  'set_clip_edge_style',
  'remove_clip_effect',
  'set_clip_media',
  'remove_mask',
  'paste_masks',
]);

/** Two clips closer than this meet at a cut. */
const CUT_TOLERANCE_SECONDS = 0.05;

const hasEffect = (clip: Clip, type: string): boolean =>
  clip.effects.some((effect) => effect.type === type);

/** Whether a transition at the cut from `from` to `to` draws one clip during the other. */
function blendsAcross(from: Clip, to: Clip): boolean {
  return (
    Math.abs(to.start - from.end) <= CUT_TOLERANCE_SECONDS &&
    (hasEffect(to, TRANSITION_EFFECT_TYPE) || hasEffect(from, TRANSITION_OUT_EFFECT_TYPE))
  );
}

/** The seconds `clipId` is drawn in, its transitions' neighbours included. */
function windowsOfClip(timeline: Timeline, clipId: string): readonly TimeWindow[] | undefined {
  for (const track of timeline.tracks) {
    const clip = track.clips.find((candidate) => candidate.id === clipId);
    if (clip === undefined) continue;
    return track.clips.filter(
      (other) => other === clip || blendsAcross(clip, other) || blendsAcross(other, clip),
    );
  }
  return undefined;
}

/**
 * The stretches of `timeline` the operations can have repainted.
 *
 * @param timeline - The timeline the operations were applied to.
 * @param operations - What was applied.
 * @returns The windows (possibly none), or `undefined` when they could be anywhere.
 */
export function repaintedWindows(
  timeline: Timeline,
  operations: readonly AnyOperation[],
): readonly TimeWindow[] | undefined {
  const windows: TimeWindow[] = [];
  for (const operation of operations) {
    if (operation.type === 'adjust_audio') continue;
    if (!CLIP_RESTYLES.has(operation.type) || !('clipId' in operation)) return undefined;
    const drawn = windowsOfClip(timeline, operation.clipId as string);
    if (drawn === undefined) return undefined;
    windows.push(...drawn.map(({ start, end }) => ({ start, end })));
  }
  return windows;
}
