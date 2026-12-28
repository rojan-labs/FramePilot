import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AwakeClock } from '@framepilot/ai-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWorkerWhileAwake } from './awake-worker.js';

const MINUTE_MS = 60_000;
const TICK_MS = 1_000;

/** A computer whose timers, like macOS's, count sleep and fire on wake. */
class Machine {
  private nowMs = 0;
  private readonly pending = new Map<
    symbol,
    { readonly dueMs: number; readonly run: () => void }
  >();

  public readonly now = (): number => this.nowMs;

  public readonly timers = {
    setTimeout: (run: () => void, ms: number): unknown => {
      const handle = Symbol('timer');
      this.pending.set(handle, { dueMs: this.nowMs + ms, run });
      return handle;
    },
    clearTimeout: (handle: unknown): void => void this.pending.delete(handle as symbol),
  };

  public get pendingTimers(): number {
    return this.pending.size;
  }

  public work(ms: number): void {
    for (let elapsed = 0; elapsed < ms; elapsed += TICK_MS) this.sleep(TICK_MS);
  }

  /** Let time pass in one step, then fire everything that came due. */
  public sleep(ms: number): void {
    this.nowMs += ms;
    for (const [handle, timer] of [...this.pending]) {
      if (timer.dueMs <= this.nowMs && this.pending.delete(handle)) timer.run();
    }
  }
}

describe('runWorkerWhileAwake', () => {
  let root: string;
  let machine: Machine;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'framepilot-awake-worker-'));
    await writeFile(path.join(root, 'shot.mp4'), 'fixture');
    machine = new Machine();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Start a worker that never answers. */
  async function startHangingWorker(): Promise<{
    readonly child: ChildProcess;
    readonly run: Promise<unknown>;
  }> {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: 'pipe' });
    const run = runWorkerWhileAwake({
      entrypoint: '/signed/worker',
      mediaRoot: root,
      request: {
        type: 'request',
        protocolVersion: 1,
        requestId: 'track:clip-1',
        projectRevision: 1,
        capability: 'tracking.region',
        media: {
          handleId: 'media:clip-1',
          assetId: 'asset-1',
          absolutePath: path.join(root, 'shot.mp4'),
          sourceStartSeconds: 0,
          sourceEndSeconds: 2,
          fps: 30,
          firstFrame: 0,
          lastFrameExclusive: 60,
        },
        parameters: { region: { x: 0.2, y: 0.2, width: 0.3, height: 0.3 } },
      },
      launch: () => child,
      timeoutMs: 30 * MINUTE_MS,
      timers: new AwakeClock(machine),
    }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(machine.pendingTimers).toBeGreaterThan(0));
    return { child, run };
  }

  it('does not kill a worker because the computer slept, and still stops one that hangs', async () => {
    const { child, run } = await startHangingWorker();
    machine.work(10 * MINUTE_MS);
    machine.sleep(8 * 60 * MINUTE_MS);
    machine.work(19 * MINUTE_MS);
    expect(child.killed).toBe(false);

    machine.work(2 * MINUTE_MS);
    expect(child.killed).toBe(true);
    await expect(run).resolves.toMatchObject({ code: 'timed_out' });
    expect(machine.pendingTimers).toBe(0);
  });
});
