/**
 * @framepilot/ai-sdk/reliability/awake-clock — time that stops while the computer sleeps.
 *
 * WHY no platform clock is used for this. `Date.now()` counts sleep everywhere, and on macOS so
 * does Node's monotonic clock: `process.hrtime()` and `performance.now()` read libuv's
 * `mach_continuous_time`. Measured on 2026-12-28 with Node 24.21 and Electron 45.8 (libuv
 * 1.52.1): both read 275,700 s on a Mac that had been awake for 148,240 s since boot. A pending
 * `setTimeout` counts sleep the same way and fires on wake.
 *
 * In a recorded run (`skate-hype-6`) the lid was closed for an hour. The 120 s timeout of two
 * healthy `get_frame` calls fired on wake, both were charged 952 s against a 900 s budget, and
 * the run was refused every look and measurement after that.
 *
 * So sleep is detected instead: while anything is being timed a heartbeat reads the clock every
 * {@link HEARTBEAT_MS}, and a gap far longer than a heartbeat is time the process did not run.
 */
import { realTimers, type TimerApi } from './timeout.js';

/** How often the clock is read while something is being timed. */
export const HEARTBEAT_MS = 15_000;

/**
 * The shortest gap between two readings that counts as sleep. Over 60 s, because a browser
 * slows the timers of a hidden tab to one a minute and that tab is still working. A shorter
 * sleep is counted as time awake.
 */
export const SLEEP_GAP_MS = 75_000;

/** The platform functions the clock is built from (injectable for deterministic tests). */
export interface AwakeClockSources {
  readonly now: () => number;
  readonly timers: TimerApi;
}

const systemSources: AwakeClockSources = { now: () => Date.now(), timers: realTimers };

/** One pending {@link AwakeClock.setTimeout}. */
interface AwakeTimer {
  raw: unknown;
  readonly release: () => void;
}

/** A clock, and timers, that only count the time the computer was awake. */
export class AwakeClock implements TimerApi {
  private lastReadingMs: number;
  private awakeMs = 0;
  private holds = 0;
  private heartbeat: unknown;

  public constructor(private readonly sources: AwakeClockSources = systemSources) {
    this.lastReadingMs = sources.now();
  }

  /**
   * Milliseconds awake since an arbitrary start: only the difference of two readings means
   * anything. An interval is only measured correctly while a {@link hold} is taken.
   */
  public readonly now = (): number => {
    const reading = this.sources.now();
    const gapMs = reading - this.lastReadingMs;
    this.lastReadingMs = reading;
    // The computer fell asleep somewhere within one heartbeat of the last reading.
    this.awakeMs += gapMs > SLEEP_GAP_MS ? HEARTBEAT_MS : Math.max(0, gapMs);
    return this.awakeMs;
  };

  /**
   * Keep the heartbeat running while an interval is being measured.
   *
   * @returns Call when the interval ends. Calling it again does nothing.
   */
  public readonly hold = (): (() => void) => {
    this.holds += 1;
    if (this.holds === 1) this.beat();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      if (this.holds > 0) return;
      this.sources.timers.clearTimeout(this.heartbeat);
    };
  };

  /** Like the platform's, but `ms` of time awake: a sleep postpones the handler. */
  public readonly setTimeout = (handler: () => void, ms: number): unknown => {
    const timer: AwakeTimer = { raw: undefined, release: this.hold() };
    const dueMs = this.now() + ms;
    const arm = (delayMs: number): void => {
      timer.raw = this.sources.timers.setTimeout(() => {
        const leftMs = dueMs - this.now();
        if (leftMs > 0) return arm(leftMs);
        timer.release();
        handler();
      }, delayMs);
    };
    arm(ms);
    return timer;
  };

  public readonly clearTimeout = (handle: unknown): void => {
    if (handle === undefined) return;
    const timer = handle as AwakeTimer;
    this.sources.timers.clearTimeout(timer.raw);
    timer.release();
  };

  private beat(): void {
    this.now();
    this.heartbeat = this.sources.timers.setTimeout(() => this.beat(), HEARTBEAT_MS);
  }
}

/** The process's awake clock. Shared, so a run's overlapping calls are timed on one scale. */
export const awakeClock = new AwakeClock();
