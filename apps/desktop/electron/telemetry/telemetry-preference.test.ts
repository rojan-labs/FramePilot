/**
 * TelemetryPreferenceStore: stored choice wins, the environment is only a default, and a
 * write that fails never takes the app down with it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TelemetryPreferenceStore } from './telemetry-preference.js';

describe('TelemetryPreferenceStore', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fp-telemetry-'));
    file = join(dir, 'telemetry-preference.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is off when nothing is stored and nothing is set', () => {
    expect(new TelemetryPreferenceStore(file, {}).enabled()).toBe(false);
  });

  it('takes the environment as the default before the user has chosen', () => {
    expect(new TelemetryPreferenceStore(file, { FRAMEPILOT_TELEMETRY: '1' }).enabled()).toBe(true);
  });

  it('prefers a stored "off" over an environment variable that says on', () => {
    // The point of storing the choice: a variable left in someone's .env must not quietly
    // switch recording back on for a user who turned it off in Settings.
    new TelemetryPreferenceStore(file, {}).setEnabled(false);
    expect(new TelemetryPreferenceStore(file, { FRAMEPILOT_TELEMETRY: '1' }).enabled()).toBe(false);
  });

  it('persists a stored "on" across launches', () => {
    expect(new TelemetryPreferenceStore(file, {}).setEnabled(true)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ enabled: true });
    expect(new TelemetryPreferenceStore(file, {}).enabled()).toBe(true);
  });

  it('falls back to the environment default when the file is corrupt', () => {
    writeFileSync(file, 'not json at all', 'utf8');
    expect(new TelemetryPreferenceStore(file, {}).enabled()).toBe(false);
    expect(new TelemetryPreferenceStore(file, { FRAMEPILOT_TELEMETRY: 'true' }).enabled()).toBe(
      true,
    );
  });

  it('still reports the choice when it cannot be written', () => {
    // A directory where the file should be: the write throws, and the running process must
    // still honour what the user just asked for.
    const unwritable = new TelemetryPreferenceStore(join(file, 'nested.json'), {});
    expect(unwritable.setEnabled(true)).toBe(true);
    expect(unwritable.enabled()).toBe(true);
  });
});
