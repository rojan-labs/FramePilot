/**
 * The user's stored choice about the local telemetry log (plan Phase 8
 * "Crash/telemetry (opt-in, local-first)").
 *
 * WHY this file exists at all: the switch used to be `FRAMEPILOT_TELEMETRY=1` and nothing else.
 * A packaged desktop app does not inherit the shell environment — double-clicking an icon gives
 * the process whatever the OS launcher provides — so on an installed copy that variable is
 * effectively unreachable, and the one control over a privacy feature was a control no user
 * could operate. A tiny JSON file in the app data dir gives Settings → Privacy something to
 * write, and keeps the answer across launches.
 *
 * Resolution order, mirroring every other "stored value with an environment fallback" in the
 * desktop host (`ai-config.ts`): a stored choice wins; otherwise the environment variable is
 * the default; otherwise off. The stored choice winning is the point — a variable left in a
 * developer's `.env` must not quietly switch recording back on for someone who turned it off.
 *
 * No `electron` import: it takes a file path, so it is unit-testable off a temp file.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { createLogger } from '@framepilot/shared-types';

import { telemetryEnabledFromEnv } from './telemetry.js';

const log = createLogger('desktop:telemetry-preference');

/** On-disk shape. One field today; an object so a later field needs no migration. */
interface StoredPreference {
  readonly enabled: boolean;
}

/**
 * Reads and writes whether the local telemetry log is on.
 *
 * Both operations tolerate failure: a privacy switch that throws on a read-only disk would take
 * the whole Settings dialog down with it, and the safe reading of "we could not tell" is off.
 */
export class TelemetryPreferenceStore {
  private cached: boolean | null = null;

  /**
   * @param filePath - Where the choice is stored (`telemetry-preference.json` in userData).
   * @param env - Environment to read the default from; `process.env` in the app.
   */
  public constructor(
    private readonly filePath: string,
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  /**
   * Whether recording is on: the stored choice, else the environment default, else off.
   *
   * @returns True when the local log should be written.
   */
  public enabled(): boolean {
    if (this.cached !== null) return this.cached;
    this.cached = this.readStored() ?? telemetryEnabledFromEnv(this.env);
    return this.cached;
  }

  /**
   * Record the user's choice and return what is now in force.
   *
   * @param enabled - True to start recording, false to stop.
   * @returns The stored value, which is `enabled` even if the write failed — the running
   *   process honours the choice immediately either way, and reporting the opposite would make
   *   the switch in Settings disagree with what the app is doing.
   */
  public setEnabled(enabled: boolean): boolean {
    this.cached = enabled;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const record: StoredPreference = { enabled };
      writeFileSync(this.filePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    } catch (error) {
      log.error('could not save the telemetry choice', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return enabled;
  }

  /** The stored choice, or null when this machine has never made one. */
  private readStored(): boolean | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const value = (parsed as Record<string, unknown> | null)?.['enabled'];
      return typeof value === 'boolean' ? value : null;
    } catch {
      return null;
    }
  }
}
