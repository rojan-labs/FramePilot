import type { TimerApi } from '../timeout.js';

/** A computer that can sleep: its clock runs on, its timers wait, and overdue ones fire on wake. */
export class SleepyMachine {
  public clock = 0;
  private readonly armed = new Map<number, { readonly due: number; readonly run: () => void }>();
  private nextId = 1;

  public readonly now = (): number => this.clock;

  public readonly timers: TimerApi = {
    setTimeout: (run, ms) => {
      const id = this.nextId;
      this.nextId += 1;
      this.armed.set(id, { due: this.clock + ms, run });
      return id;
    },
    clearTimeout: (id) => {
      this.armed.delete(id as number);
    },
  };

  /** How many timers are armed. */
  public get pending(): number {
    return this.armed.size;
  }

  /** Let `ms` pass awake, firing each timer when it is due. */
  public run(ms: number): void {
    const end = this.clock + ms;
    for (;;) {
      const next = [...this.armed].sort(([, a], [, b]) => a.due - b.due)[0];
      if (next === undefined || next[1].due > end) break;
      this.clock = Math.max(this.clock, next[1].due);
      this.armed.delete(next[0]);
      next[1].run();
    }
    this.clock = end;
  }

  /** Sleep for `ms`: nothing runs, then every overdue timer fires at once. */
  public sleep(ms: number): void {
    this.clock += ms;
    this.run(0);
  }
}
