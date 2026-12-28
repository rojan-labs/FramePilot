/**
 * The refresher that keeps a run's cached prompt alive during a long wait. The clock and the
 * timers are the test's own, so nothing here waits and nothing is left pending.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimerApi } from '../reliability/timeout.js';
import {
  PROMPT_CACHE_EDITOR_REFRESH_LIMIT,
  PROMPT_CACHE_REFRESH_LIMIT,
  PROMPT_CACHE_REFRESH_MS,
  PromptCacheRefresher,
} from './prompt-cache-refresh.js';

/** A clock that only moves when told to, firing what comes due on the way. */
function manualClock() {
  let time = 0;
  let nextId = 1;
  const scheduled = new Map<number, { readonly at: number; readonly handler: () => void }>();
  const timers: TimerApi = {
    setTimeout: (handler, ms) => {
      scheduled.set(nextId, { at: time + ms, handler });
      return nextId++;
    },
    clearTimeout: (handle) => void scheduled.delete(handle as number),
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    timers,
    now: () => time,
    pending: () => scheduled.size,
    /** Time passes with no timer firing, as while the machine sleeps. */
    jump: (ms: number) => void (time += ms),
    async advance(ms: number): Promise<void> {
      const end = time + ms;
      for (;;) {
        const due = [...scheduled].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
        const [first] = due;
        if (first === undefined) break;
        scheduled.delete(first[0]);
        time = Math.max(time, first[1].at);
        first[1].handler();
        await settle();
      }
      time = end;
    },
  };
}

describe('PromptCacheRefresher', () => {
  let refresher: PromptCacheRefresher<string> | undefined;
  afterEach(() => refresher?.cancel());

  function setup(
    refresh: (request: string, signal: AbortSignal) => Promise<void> = async () => {},
    signal?: AbortSignal,
  ) {
    const clock = manualClock();
    const spy = vi.fn(refresh);
    refresher = new PromptCacheRefresher({
      refresh: spy,
      signal,
      timers: clock.timers,
      now: clock.now,
    });
    return { clock, spy, refresher };
  }

  it('refreshes the last request 240 s after its call started', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    await clock.advance(90_000);
    refresher.callEnded('step 1');
    await clock.advance(PROMPT_CACHE_REFRESH_MS - 90_000 - 1);
    expect(spy).not.toHaveBeenCalled();
    await clock.advance(1);
    expect(spy.mock.calls.map(([request]) => request)).toEqual(['step 1']);
  });

  it('keeps a 24-minute step cached to its end', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 10');
    await clock.advance(24 * 60_000);
    expect(spy).toHaveBeenCalledTimes(6);
    expect(clock.pending()).toBe(1);
  });

  it('stops much sooner while the editor has not answered', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 1');
    await refresher.whileEditorAnswers(() => clock.advance(20 * PROMPT_CACHE_REFRESH_MS));
    expect(spy).toHaveBeenCalledTimes(PROMPT_CACHE_EDITOR_REFRESH_LIMIT);
    // The prompt lapsed long before the answer, so nothing pays to write it.
    expect(clock.pending()).toBe(0);
  });

  it('counts the question on its own in a step that also runs tools', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 1');
    await clock.advance(5 * PROMPT_CACHE_REFRESH_MS);
    // Answered in the minute after the question's last refresh, with the prompt still cached.
    await refresher.whileEditorAnswers(() => clock.advance(3 * PROMPT_CACHE_REFRESH_MS + 60_000));
    expect(spy).toHaveBeenCalledTimes(5 + PROMPT_CACHE_EDITOR_REFRESH_LIMIT);
    await clock.advance(20 * PROMPT_CACHE_REFRESH_MS);
    // The tools after the answer go on, up to the limit of the whole wait.
    expect(spy).toHaveBeenCalledTimes(PROMPT_CACHE_REFRESH_LIMIT);
  });

  it('does not start again when an answer arrives after the wait ended', async () => {
    const { clock, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 1');
    await expect(
      refresher.whileEditorAnswers(async () => {
        refresher.cancel();
        throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    expect(clock.pending()).toBe(0);
  });

  it('re-arms, and lets the cache lapse after the limit', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 1');
    await clock.advance(2 * PROMPT_CACHE_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(2);
    await clock.advance(20 * PROMPT_CACHE_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(PROMPT_CACHE_REFRESH_LIMIT);
    expect(clock.pending()).toBe(0);
  });

  it('gives every wait its own limit', async () => {
    const { clock, spy, refresher } = setup();
    for (const step of ['step 1', 'step 2']) {
      refresher.callStarted();
      refresher.callEnded(step);
      await clock.advance(20 * PROMPT_CACHE_REFRESH_MS);
    }
    expect(spy).toHaveBeenCalledTimes(2 * PROMPT_CACHE_REFRESH_LIMIT);
  });

  it('sends nothing once the next call has started', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 1');
    refresher.callStarted();
    expect(clock.pending()).toBe(0);
    await clock.advance(PROMPT_CACHE_REFRESH_MS);
    expect(spy).not.toHaveBeenCalled();
  });

  it('aborts a refresh still in flight when the next call starts, and does not re-arm', async () => {
    const { clock, spy, refresher } = setup(
      (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    refresher.callStarted();
    refresher.callEnded('step 1');
    await clock.advance(PROMPT_CACHE_REFRESH_MS);
    const signal = spy.mock.calls[0]![1];
    expect(signal.aborted).toBe(false);
    refresher.callStarted();
    expect(signal.aborted).toBe(true);
    await clock.advance(PROMPT_CACHE_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
  });

  it('stops when the run is aborted, and stays stopped', async () => {
    const run = new AbortController();
    const { clock, spy, refresher } = setup(undefined, run.signal);
    refresher.callStarted();
    refresher.callEnded('step 1');
    run.abort();
    expect(clock.pending()).toBe(0);
    refresher.callEnded('step 1');
    await clock.advance(PROMPT_CACHE_REFRESH_MS);
    expect(spy).not.toHaveBeenCalled();
  });

  it('swallows a failure and tries no more in that wait', async () => {
    const { clock, spy, refresher } = setup(async () => {
      throw new Error('usage limit');
    });
    refresher.callStarted();
    refresher.callEnded('step 1');
    await clock.advance(20 * PROMPT_CACHE_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
  });

  it('does not pay to write a cache that lapsed while the machine slept', async () => {
    const { clock, spy, refresher } = setup();
    refresher.callStarted();
    refresher.callEnded('step 1');
    clock.jump(2_982_000);
    await clock.advance(0);
    expect(spy).not.toHaveBeenCalled();
    expect(clock.pending()).toBe(0);
  });

  it('sends nothing after a call that itself outlasted the refresh time', async () => {
    const { clock, refresher } = setup();
    refresher.callStarted();
    await clock.advance(PROMPT_CACHE_REFRESH_MS);
    refresher.callEnded('step 1');
    expect(clock.pending()).toBe(0);
  });
});
