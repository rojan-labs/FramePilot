import { describe, expect, it, vi } from 'vitest';
import { AwakeClock, HEARTBEAT_MS } from './awake-clock.js';
import { SleepyMachine } from './__fixtures__/sleepy-machine.js';

const MINUTE = 60_000;

describe('AwakeClock.now', () => {
  it('counts the time awake', () => {
    const machine = new SleepyMachine();
    const clock = new AwakeClock(machine);
    clock.hold();
    const start = clock.now();
    machine.run(10 * MINUTE);
    expect(clock.now() - start).toBe(10 * MINUTE);
  });

  it('leaves out an hour asleep, to within one heartbeat', () => {
    const machine = new SleepyMachine();
    const clock = new AwakeClock(machine);
    clock.hold();
    const start = clock.now();
    machine.run(MINUTE);
    machine.sleep(60 * MINUTE);
    machine.run(MINUTE);
    expect(clock.now() - start).toBeLessThanOrEqual(2 * MINUTE + HEARTBEAT_MS);
    expect(clock.now() - start).toBeGreaterThanOrEqual(2 * MINUTE);
  });

  it('counts a hidden browser tab, whose timers run once a minute, as awake', () => {
    const machine = new SleepyMachine();
    const clock = new AwakeClock(machine);
    clock.hold();
    const start = clock.now();
    for (let i = 0; i < 5; i += 1) machine.sleep(MINUTE);
    expect(clock.now() - start).toBe(5 * MINUTE);
  });

  it('never goes back when the system clock is set back', () => {
    const machine = new SleepyMachine();
    const clock = new AwakeClock(machine);
    const start = clock.now();
    machine.clock -= 60 * MINUTE;
    expect(clock.now()).toBe(start);
  });
});

describe('AwakeClock.setTimeout', () => {
  it('fires after its time awake, not on waking up', () => {
    const machine = new SleepyMachine();
    const clock = new AwakeClock(machine);
    const fired = vi.fn();
    clock.setTimeout(fired, 2 * MINUTE);
    machine.run(MINUTE);
    machine.sleep(60 * MINUTE);
    expect(fired).not.toHaveBeenCalled();
    machine.run(2 * MINUTE);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it('leaves no timer behind once it fired or was cleared', () => {
    const machine = new SleepyMachine();
    const clock = new AwakeClock(machine);
    const cleared = vi.fn();
    clock.setTimeout(() => undefined, 1_000);
    const handle = clock.setTimeout(cleared, 1_000);
    clock.clearTimeout(handle);
    clock.clearTimeout(handle);
    clock.clearTimeout(undefined);
    machine.run(2_000);
    expect(cleared).not.toHaveBeenCalled();
    expect(machine.pending).toBe(0);
  });
});
