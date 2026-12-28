/**
 * Host watchdog for a running pack worker (BR4.12 H2, audit P17).
 *
 * A worker decodes untrusted media with native code, so the host bounds what one job may take
 * and ends it (the whole process group) when it takes more:
 *
 * - **Memory:** physical footprint of the worker's process group ≤ min(pack limit, 0.6 × RAM).
 *   Metric by platform, documented because they differ:
 *   - macOS: `top -l 1 -stats pid,mem` over every pid of the group (`ps -o pid= -g <pgid>`).
 *     `mem` is the physical footprint, which includes compressed and GPU-wired memory that RSS
 *     misses (BR0-FINDINGS memory incident 3: RSS read 4.6 GiB at a 16 GB footprint).
 *   - Linux: summed RSS of the group (`ps -o rss= -g <pgid>`).
 *   - Windows: working set of the worker process (`tasklist /FI "PID eq <pid>" /FO CSV /NH`);
 *     a Job Object memory limit needs native code (recorded in ADR 0114).
 * - **Stalled progress:** no progress message for 5 minutes, time asleep not counted.
 * - **Staging size**, polled while the job runs rather than only checked afterwards:
 *   - the declared outputs (everything but the worker's private `windows/` and `scratch/` and the
 *     host's `inputs/`) ≤ the job's byte ceiling;
 *   - the whole staging directory ≤ the job's staging budget (its outputs, the worker's scratch
 *     and checkpoints, the host's inputs; declared by the caller) and, when the volume reports
 *     it, ≤ free space at start − 1 GB. A volume that cannot report free space (some network,
 *     FUSE and cloud-sync mounts) still has the budget: the folder is never unbounded (BR4.12
 *     follow-up F1).
 *   The two are separate because a Smart Mask worker legitimately holds more than its artifact
 *   while it runs (BR3.14): decoded frames and spilled embeddings in `scratch/`, and each
 *   finished window's segments in `windows/` until the final join. Counting those against the
 *   artifact's ceiling killed healthy jobs on short clips (found in E2E.6).
 *
 * A breach calls `onBreach` once with its kind; the caller kills the group and reports
 * `resource_exhausted`. A memory sample the platform cannot take is skipped, never treated as a
 * breach. A staging folder the host cannot measure is the opposite: a subfolder the worker made
 * unreadable (or any other read failure but "it is gone") would otherwise count as 0 bytes and
 * hide what it holds, so it is a `disk` breach (BR4.12 follow-up F4).
 */
import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { awakeClock } from '@framepilot/ai-sdk';
import { createLogger, maskingEventPayload } from '@framepilot/shared-types';

const log = createLogger('desktop:capability-packs:worker-watchdog');

export type WatchdogBreach = 'memory' | 'stalled' | 'disk';

export const WATCHDOG_RAM_SHARE = 0.6;
export const WATCHDOG_STALL_MS = 5 * 60 * 1_000;
export const WATCHDOG_DISK_RESERVE_BYTES = 1024 * 1024 * 1024;
export const WATCHDOG_INTERVAL_MS = 2_000;
/**
 * Per-pack memory limits. The release schema has no field for it yet, so the limit is declared
 * here, next to the host that runs the pack. Smart Mask: the 8 GB footprint cap BR0 measured with.
 */
export const PACK_MEMORY_LIMIT_BYTES: Readonly<Record<string, number>> = {
  'framepilot.smart-mask': 8 * 1024 * 1024 * 1024,
};

export interface WatchdogLimits {
  readonly memoryBytes: number;
  readonly stallMs: number;
  /** The whole staging directory: min(the job's staging budget, free − 1 GB when known). */
  readonly stagingBytes: number;
  /** The declared outputs alone (the artifact's byte ceiling). */
  readonly outputBytes: number;
}

/** Staging entries that are not the artifact: the worker's private folders and the host's inputs. */
export const STAGING_PRIVATE_ENTRIES: readonly string[] = ['windows', 'scratch', 'inputs'];

export interface WatchdogProbes {
  /** Physical footprint of the process group, or `undefined` when it cannot be measured. */
  readonly footprintBytes: (pid: number) => Promise<number | undefined>;
  readonly directoryBytes: (directory: string) => Promise<number>;
  /** Bytes of the declared outputs; absent, the whole directory is held to both limits. */
  readonly outputBytes?: (directory: string) => Promise<number>;
  /**
   * Milliseconds, defaulting to {@link awakeClock}: a worker that slept with the computer is not
   * stalled. The watchdog's own ticks keep that clock's readings close together.
   */
  readonly now?: (() => number) | undefined;
}

export function watchdogLimits(options: {
  readonly packId: string;
  readonly totalMemoryBytes: number;
  readonly byteCeiling: number;
  /** Free bytes on the staging volume at start; `undefined` when the volume cannot say. */
  readonly freeBytesAtStart: number | undefined;
  /** The most the whole staging folder may hold for this job, whatever the volume reports. */
  readonly stagingBudgetBytes: number;
  readonly stallMs?: number;
}): WatchdogLimits {
  const packLimit = PACK_MEMORY_LIMIT_BYTES[options.packId] ?? Number.POSITIVE_INFINITY;
  const budget = Math.max(0, options.stagingBudgetBytes);
  const diskGuard =
    options.freeBytesAtStart === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, options.freeBytesAtStart - WATCHDOG_DISK_RESERVE_BYTES);
  return {
    memoryBytes: Math.min(packLimit, Math.floor(WATCHDOG_RAM_SHARE * options.totalMemoryBytes)),
    stallMs: options.stallMs ?? WATCHDOG_STALL_MS,
    stagingBytes: Math.min(budget, diskGuard),
    outputBytes: Math.max(0, options.byteCeiling),
  };
}

export class WorkerWatchdog {
  private pid: number | undefined;
  private readonly now: () => number;
  private lastProgress: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  private breached: WatchdogBreach | undefined;

  public constructor(
    private readonly limits: WatchdogLimits,
    private readonly probes: WatchdogProbes,
    private readonly options: {
      readonly stagingDirectory: string;
      readonly intervalMs?: number;
      readonly onBreach: (breach: WatchdogBreach) => void;
    },
  ) {
    this.now = probes.now ?? awakeClock.now;
    this.lastProgress = this.now();
  }

  public get breach(): WatchdogBreach | undefined {
    return this.breached;
  }

  public start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? WATCHDOG_INTERVAL_MS);
  }

  public attach(pid: number): void {
    this.pid = pid;
  }

  public progress(): void {
    this.lastProgress = this.now();
  }

  public stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One sample. Public for tests; the interval calls it. */
  public async tick(): Promise<void> {
    if (this.ticking || this.breached !== undefined) return;
    this.ticking = true;
    try {
      if (this.now() - this.lastProgress > this.limits.stallMs) return this.trip('stalled');
      const directory = this.options.stagingDirectory;
      const staged = await this.measure(() => this.probes.directoryBytes(directory));
      if (staged === undefined || staged > this.limits.stagingBytes) return this.trip('disk');
      const outputs =
        this.probes.outputBytes === undefined
          ? staged
          : await this.measure(() => this.probes.outputBytes!(directory));
      if (outputs === undefined || outputs > this.limits.outputBytes) return this.trip('disk');
      if (this.pid !== undefined) {
        const footprint = await this.probes.footprintBytes(this.pid).catch(() => undefined);
        if (footprint !== undefined && footprint > this.limits.memoryBytes) return this.trip('memory');
      }
    } finally {
      this.ticking = false;
    }
  }

  /** Bytes, or `undefined` when the folder could not be measured (fail closed, F4). */
  private async measure(probe: () => Promise<number>): Promise<number | undefined> {
    try {
      return await probe();
    } catch (error) {
      // The code only: fs messages carry paths.
      log.warn('workerWatchdogUnmeasurable', { code: errorCode(error) ?? 'unknown' });
      return undefined;
    }
  }

  private trip(breach: WatchdogBreach): void {
    if (this.breached !== undefined) return;
    this.breached = breach;
    this.stop();
    log.action('workerWatchdogBreach', maskingEventPayload('workerWatchdogBreach', { breach }));
    this.options.onBreach(breach);
  }
}

/**
 * Bytes under a directory, never following links.
 *
 * An entry that vanished while it was being walked (the worker removed it) counts as nothing.
 * Any other failure to read an entry throws: an unreadable folder is not an empty one (F4).
 */
export async function stagingBytes(
  directory: string,
  options: { readonly exclude?: readonly string[] } = {},
): Promise<number> {
  let total = 0;
  const excluded = new Set((options.exclude ?? []).map((name) => path.join(directory, name)));
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (excluded.has(current)) continue;
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      if (vanished(error)) continue;
      throw error;
    }
    if (stat.isDirectory()) {
      let entries: string[];
      try {
        entries = await readdir(current);
      } catch (error) {
        if (vanished(error)) continue;
        throw error;
      }
      for (const entry of entries) pending.push(path.join(current, entry));
    } else {
      total += stat.size;
    }
  }
  return total;
}

/** The entry is gone (removed, or replaced by a file mid-walk), not unreadable. */
function vanished(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

type Exec = (file: string, args: readonly string[]) => Promise<string>;

const execText: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: 5_000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) =>
      error === null ? resolve(stdout) : reject(error),
    );
  });

/** The platform footprint sampler described at the top of this file. */
export function processGroupFootprint(
  platform: NodeJS.Platform = process.platform,
  exec: Exec = execText,
): (pid: number) => Promise<number | undefined> {
  return async (pid) => {
    if (platform === 'win32') {
      const line = await exec('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
      const match = /"([\d.,\s]+)\s*K"\s*$/mu.exec(line.trim());
      return match === null ? undefined : Number(match[1]!.replace(/[^\d]/gu, '')) * 1024;
    }
    const pids = (await exec('ps', ['-o', 'pid=', '-g', String(pid)]))
      .split(/\s+/u)
      .filter((value) => /^\d+$/u.test(value));
    if (pids.length === 0) return undefined;
    if (platform === 'darwin') {
      const args = ['-l', '1', '-stats', 'pid,mem', ...pids.flatMap((value) => ['-pid', value])];
      return parseTopMem(await exec('top', args), new Set(pids));
    }
    const rss = await exec('ps', ['-o', 'rss=', '-g', String(pid)]);
    return rss.split(/\s+/u).filter((value) => /^\d+$/u.test(value)).reduce((sum, kb) => sum + Number(kb) * 1024, 0);
  };
}

/** Sum the `mem` column of `top -l 1 -stats pid,mem` rows for `pids` ("123M", "1.2G", "512K", "40B"). */
export function parseTopMem(output: string, pids: ReadonlySet<string>): number | undefined {
  const units: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  let total = 0;
  let found = false;
  for (const line of output.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+([\d.]+)([BKMGT])[+-]?\s*$/u.exec(line);
    if (match === null || !pids.has(match[1]!)) continue;
    total += Number(match[2]) * units[match[3]!]!;
    found = true;
  }
  return found ? Math.round(total) : undefined;
}
