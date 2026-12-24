/**
 * Where the timeline should look when the assistant lands an edit: stay, go to the edit, or
 * say which side it is on.
 *
 * Pure. `AgentEditFollow` measures the lanes, asks here, and does the scrolling.
 */
import type { Timeline } from '@framepilot/timeline-schema';
import type { EditPulse } from './edit-pulse.js';

/** A stretch of a track the assistant's edit touched, in timeline seconds. */
export interface TouchedSpan {
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
}

/** What is on screen along one axis, in the unit of whatever is compared with it. */
export interface VisibleRange {
  readonly start: number;
  readonly end: number;
}

/** What to do about an edit, given what is on screen. */
export type FollowDecision =
  /** Some of it can be seen already (or there is nothing to see). */
  | { readonly kind: 'stay' }
  /** Bring this moment into view. */
  | { readonly kind: 'follow'; readonly time: number }
  /** Leave the view alone and mark the side, or sides, the edit is on. */
  | { readonly kind: 'cue'; readonly left: boolean; readonly right: boolean };

const STAY: FollowDecision = { kind: 'stay' };

/** How far into the view a followed edit lands, so what comes before it stays in sight. */
const FOLLOW_LEAD = 0.15;

/**
 * The spans the pulse's newest edit touched, earliest first; empty unless the assistant made
 * it. A removed clip counts, where it used to be. Edits still playing from before do not: the
 * view already answered them.
 */
export function agentTouchedSpans(pulse: EditPulse, timeline: Timeline): readonly TouchedSpan[] {
  const spans: TouchedSpan[] = pulse.removed.filter((gone) => gone.token === pulse.token);
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      const touched = pulse.clips.get(clip.id);
      if (touched?.agent !== true || touched.token !== pulse.token) continue;
      spans.push({ trackId: track.id, start: clip.start, end: clip.end });
    }
  }
  return spans.sort((left, right) => left.start - right.start);
}

/** Whether any part of a span is on screen. Touching the edge is not being seen. */
export const isInView = (span: VisibleRange, view: VisibleRange): boolean =>
  span.end > view.start && span.start < view.end;

/**
 * Decide what the view does about an edit.
 *
 * @param spans - What the edit touched, from {@link agentTouchedSpans}.
 * @param view - The timeline seconds on screen.
 * @param following - The assistant may move the view: a run is live and the editor has not
 *   taken it over.
 */
export function decideFollow(
  spans: readonly TouchedSpan[],
  view: VisibleRange,
  following: boolean,
): FollowDecision {
  const first = spans[0];
  // An unmeasured timeline shows nothing, which is not the same as the edit being elsewhere.
  if (first === undefined || view.end <= view.start) return STAY;
  if (spans.some((span) => isInView(span, view))) return STAY;
  if (following) return { kind: 'follow', time: first.start };
  return {
    kind: 'cue',
    left: spans.some((span) => span.end <= view.start),
    right: spans.some((span) => span.start >= view.end),
  };
}

/**
 * The scroll offset that puts a followed edit near the start of the view.
 *
 * @param targetPx - Where the edit starts, in content px.
 * @param viewPx - Length of the view, px.
 * @param contentPx - Length of the scrollable content, px.
 */
export function followScrollOffset(targetPx: number, viewPx: number, contentPx: number): number {
  const furthest = Math.max(0, contentPx - viewPx);
  return Math.max(0, Math.min(furthest, targetPx - viewPx * FOLLOW_LEAD));
}
