/**
 * The timeline's transient account of the last edits: when the assistant applies a patch (or
 * the editor hits undo), the lanes would otherwise snap to a new state and leave the before
 * and after to be compared by eye.
 *
 * What an edit did is derived in {@link pulseForTransition}; this hook only holds it for as
 * long as it plays. Like a toast, it clears itself after {@link EDIT_PULSE_MS} and is never
 * persisted.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditHistory } from '@framepilot/editor-core';
import type { Timeline } from '@framepilot/timeline-schema';
import {
  type EditPulse,
  type EditSnapshot,
  mergePulses,
  pulseForTransition,
} from './edit-pulse.js';

/** How long a pulse stays mounted. The longest highlight in `timeline-skin.css` fits inside it. */
export const EDIT_PULSE_MS = 1600;

interface PulseState extends EditSnapshot {
  /** Token of the latest edit that pulsed. */
  readonly token: number;
  /** Pulses still inside their window, oldest first. */
  readonly live: readonly EditPulse[];
}

/**
 * Watch the editor's history and expose the highlight currently playing, or `null`.
 *
 * @param history - `editor.state.history` from {@link useEditor}.
 * @param timeline - `editor.state.timeline`, from the same state.
 */
export function useEditPulse(history: EditHistory, timeline: Timeline): EditPulse | null {
  const [state, setState] = useState<PulseState>({ history, timeline, token: 0, live: [] });
  let { token, live } = state;

  // Derived while rendering, not in an effect, so the edit and its highlight reach the screen
  // in one commit. An effect lets the new clips paint bare first and turns the glide on after
  // the clips have already jumped.
  if (state.history !== history || state.timeline !== timeline) {
    const pulse = pulseForTransition(state, { history, timeline }, token + 1);
    if (pulse !== null) {
      token = pulse.token;
      live = [...live, pulse];
    }
    setState({ history, timeline, token, live });
  }

  // Each edit expires on its own clock: the next one, or a history update that lands no edit,
  // must neither cut it short nor leave it mounted.
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    if (token === 0) return;
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setState((current) => ({
        ...current,
        live: current.live.filter((pulse) => pulse.token !== token),
      }));
    }, EDIT_PULSE_MS);
    timers.current.add(timer);
  }, [token]);
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  return useMemo(() => mergePulses(live), [live]);
}
