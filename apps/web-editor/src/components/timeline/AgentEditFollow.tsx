/**
 * Keeps the assistant's edits in sight while it works.
 *
 * During a run the lanes go to each edit that lands off screen, until the editor touches the
 * timeline: from then on the view is theirs for the rest of the run, and an edit they cannot
 * see only lights the edge it is behind. The next run starts following again.
 *
 * WHY it jumps instead of scrolling smoothly: every scrolled pixel renders the timeline (the
 * minimap mirrors the offset) and every viewport crossed rebuilds the lanes, at the moment the
 * edit itself has just rendered them. One jump is one lane render, and because it happens
 * before the browser paints, the highlight starts on lanes that are already in place.
 */
import {
  type JSX,
  type RefObject,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Timeline } from '@framepilot/timeline-schema';
import { getAgentActivity, subscribeAgentActivity } from '../../editor/agent-activity.js';
import {
  agentTouchedSpans,
  decideFollow,
  followScrollOffset,
  isInView,
  type TouchedSpan,
} from '../../editor/agent-follow.js';
import type { EditPulse } from '../../editor/edit-pulse.js';
import { type LaneRowBand, pxToSeconds, secondsToPx } from '../../editor/selectors.js';

/** How long an edge cue stays mounted. Its animation in `timeline-skin.css` fits inside it. */
export const EDGE_CUE_MS = 1200;

/**
 * Input that means "I am driving". Input, not `scroll` events: the lanes also scroll when
 * playback follows the playhead, when we follow an edit, and when an edit shortens the cut.
 */
const TAKEOVER_EVENTS = ['wheel', 'pointerdown', 'dragenter', 'keydown'] as const;
/** The keys that scroll a focused scroller or step the playhead. Others (undo) do not count. */
const NAVIGATION_KEYS: ReadonlySet<string> = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

interface EdgeCue {
  readonly token: number;
  readonly left: boolean;
  readonly right: boolean;
}

export interface AgentEditFollowProps {
  readonly pulse: EditPulse | null;
  readonly timeline: Timeline;
  readonly pxPerSecond: number;
  /** The committed playhead: it moves on a seek or a pause, never during playback. */
  readonly playhead: number;
  /** Something else owns the view right now: playback following the playhead, or a drag. */
  readonly viewHeld: boolean;
  /** Where each track's row sits, from the top of the lanes. */
  readonly rowBands: readonly LaneRowBand[];
  /** The timeline section. Input inside it takes the view over. */
  readonly rootRef: RefObject<HTMLElement | null>;
  readonly laneScrollRef: RefObject<HTMLElement | null>;
  readonly stackScrollRef: RefObject<HTMLElement | null>;
  readonly tracksRef: RefObject<HTMLElement | null>;
  /** Move the lanes, and mount what the new position shows before the next paint. */
  readonly onFollow: (scrollLeft: number) => void;
}

/** Scroll the stack to the first touched row, unless one of them can be seen already. */
function followRow(
  spans: readonly TouchedSpan[],
  rowBands: readonly LaneRowBand[],
  stack: HTMLElement,
  rulerHeight: number,
): void {
  const rows = spans.flatMap(
    (span) => rowBands.find((band) => band.trackId === span.trackId) ?? [],
  );
  const first = rows[0];
  // The ruler is pinned over the top of the stack, so that much of it shows no rows.
  const visibleHeight = stack.clientHeight - rulerHeight;
  if (first === undefined || visibleHeight <= 0) return;
  const view = { start: stack.scrollTop, end: stack.scrollTop + visibleHeight };
  if (rows.some((row) => isInView({ start: row.top, end: row.top + row.height }, view))) return;
  stack.scrollTop = followScrollOffset(first.top, visibleHeight, stack.scrollHeight - rulerHeight);
}

function AgentEditFollowImpl({
  pulse,
  timeline,
  pxPerSecond,
  playhead,
  viewHeld,
  rowBands,
  rootRef,
  laneScrollRef,
  stackScrollRef,
  tracksRef,
  onFollow,
}: AgentEditFollowProps): JSX.Element | null {
  const [cue, setCue] = useState<EdgeCue | null>(null);
  /** The assistant may move the view: a run is live and the editor has not taken over. */
  const followingRef = useRef(false);

  // Listens only while a run is live, and reads the store without subscribing React to it:
  // the step label changes with every tool call.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const takeOver = (event: Event): void => {
      if (event instanceof KeyboardEvent && !NAVIGATION_KEYS.has(event.key)) return;
      followingRef.current = false;
    };
    const stopListening = (): void => {
      for (const type of TAKEOVER_EVENTS) root.removeEventListener(type, takeOver, true);
    };
    let live = false;
    const onActivity = (): void => {
      const { running } = getAgentActivity();
      if (running === live) return;
      live = running;
      followingRef.current = running;
      if (!running) return stopListening();
      for (const type of TAKEOVER_EVENTS) {
        // Capture: a clip gesture may stop the event before it bubbles this far.
        root.addEventListener(type, takeOver, { capture: true, passive: true });
      }
    };
    onActivity();
    const unsubscribe = subscribeAgentActivity(onActivity);
    return () => {
      unsubscribe();
      stopListening();
    };
  }, [rootRef]);

  // Zoom and seeks also come from outside the timeline (toolbar, shortcuts, transcript). The
  // assistant changes neither, so a new value is always the editor's doing.
  const positionRef = useRef({ pxPerSecond, playhead });
  useLayoutEffect(() => {
    const last = positionRef.current;
    if (last.pxPerSecond === pxPerSecond && last.playhead === playhead) return;
    positionRef.current = { pxPerSecond, playhead };
    followingRef.current = false;
  }, [pxPerSecond, playhead]);

  const answeredTokenRef = useRef(0);
  useLayoutEffect(() => {
    const lanes = laneScrollRef.current;
    if (pulse === null || lanes === null || pulse.token === answeredTokenRef.current) return;
    answeredTokenRef.current = pulse.token;

    const spans = agentTouchedSpans(pulse, timeline);
    if (spans.length === 0) return;
    const visible = (): { start: number; end: number } => ({
      start: pxToSeconds(lanes.scrollLeft, pxPerSecond),
      end: pxToSeconds(lanes.scrollLeft + lanes.clientWidth, pxPerSecond),
    });
    const following = followingRef.current && !viewHeld;
    const decision = decideFollow(spans, visible(), following);
    if (decision.kind === 'cue') {
      setCue({ token: pulse.token, left: decision.left, right: decision.right });
    }
    if (decision.kind === 'follow') {
      const targetPx = secondsToPx(decision.time, pxPerSecond);
      onFollow(followScrollOffset(targetPx, lanes.clientWidth, lanes.scrollWidth));
    }
    const stack = stackScrollRef.current;
    if (!following || stack === null) return;
    const view = visible();
    const shown = spans.filter((span) => isInView(span, view));
    followRow(shown, rowBands, stack, tracksRef.current?.offsetTop ?? 0);
  }, [
    pulse,
    timeline,
    pxPerSecond,
    viewHeld,
    rowBands,
    laneScrollRef,
    stackScrollRef,
    tracksRef,
    onFollow,
  ]);

  useEffect(() => {
    if (cue === null) return undefined;
    const timer = setTimeout(() => setCue(null), EDGE_CUE_MS);
    return () => clearTimeout(timer);
  }, [cue]);

  if (cue === null) return null;
  // Keyed by edit, so a second one on the same side plays again.
  return (
    <>
      {cue.left && (
        <div key={`left-${cue.token}`} className="agent-edge-cue is-left" aria-hidden="true" />
      )}
      {cue.right && (
        <div key={`right-${cue.token}`} className="agent-edge-cue is-right" aria-hidden="true" />
      )}
    </>
  );
}

/** Memoised: `TimelineView` renders on every scroll frame and none of these props change. */
export const AgentEditFollow = memo(AgentEditFollowImpl);
