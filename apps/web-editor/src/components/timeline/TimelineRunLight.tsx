/**
 * The light along the timeline dock's top edge while the assistant is working.
 *
 * It reads the same store as `AgentFab` instead of a prop from the editor, for the reason
 * that store exists: a prop would render the editor, the preview and the timeline again to
 * switch one 2px strip. The snapshot is only the `running` flag, so the step label, which
 * changes with every tool call, does not reach this component either. Nothing is mounted
 * while no run is live.
 */
import { type JSX, useSyncExternalStore } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  getAgentActivity,
  getAgentActivityServerSnapshot,
  subscribeAgentActivity,
} from '../../editor/agent-activity.js';

/** Long enough that the light arrives and leaves rather than blinking. */
const FADE_SECONDS = 0.4;

export function TimelineRunLight(): JSX.Element {
  const running = useSyncExternalStore(
    subscribeAgentActivity,
    () => getAgentActivity().running,
    () => getAgentActivityServerSnapshot().running,
  );
  return (
    <AnimatePresence>
      {running && (
        <motion.div
          // The run is announced by the AI panel and `AgentFab`; this is its picture.
          aria-hidden="true"
          className="timeline-run-light"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: FADE_SECONDS }}
        />
      )}
    </AnimatePresence>
  );
}
