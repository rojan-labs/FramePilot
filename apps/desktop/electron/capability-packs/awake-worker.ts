/**
 * Pack worker launches whose time limit leaves out sleep.
 *
 * A background removal may run for hours, so a laptop is often closed during one. The limit in
 * `@framepilot/capability-packs` runs on platform timers by default, which count the sleep and
 * fire on wake: a healthy worker was then killed as hung. That package does not depend on the AI
 * SDK, so the desktop passes the clock in.
 */
import { awakeClock } from '@framepilot/ai-sdk';
import {
  runCapabilityPackWorker,
  type CapabilityPackWorkerRunOptions,
} from '@framepilot/capability-packs/node';

/** {@link runCapabilityPackWorker}, with `timeoutMs` measured in time awake. */
export function runWorkerWhileAwake(
  options: CapabilityPackWorkerRunOptions,
): ReturnType<typeof runCapabilityPackWorker> {
  return runCapabilityPackWorker({ timers: awakeClock, ...options });
}
