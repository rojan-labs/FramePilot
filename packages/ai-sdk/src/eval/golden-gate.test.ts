/**
 * The golden gate's perception rows, exercised as CI runs it.
 *
 * Frames looked at are REPORTED, not gated. They were a ceiling at a floor of zero, so a run
 * that looked through its own cut before delivering it failed on its first frame (ADR 0175,
 * amended 2026-12-24). What looking costs is still gated, as tokens per accepted edit.
 *
 * A missing `perception` block still fails, with an explicit flag as the human escape hatch:
 * the guess rate is read from the same block, and a gate that warns is not a gate.
 *
 * Driven as a SUBPROCESS against real artifacts rather than by importing the script: the
 * exit code is the contract CI depends on, and a unit test of an internal function would
 * not have caught either failure above.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const GATE = join(REPO, 'packages', 'ai-sdk', 'scripts', 'golden-gate.mjs');
const BASELINE = join(REPO, 'reports', 'golden', 'baseline.json');

/** Run the gate exactly as `ci.yml` does. Returns its exit code, never throwing. */
function gate(runFile: string, ...flags: string[]): number {
  try {
    execFileSync('node', [GATE, runFile, ...flags], { encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }
}

/** The shape these tests reach into: the run's golden block and its perception figures. */
interface GoldenRunDoc {
  golden: { perception?: { framesSeenPerEdit?: number } & Record<string, unknown> } & Record<
    string,
    unknown
  >;
}

function writeVariant(mutate: (doc: GoldenRunDoc) => void): string {
  const doc = JSON.parse(readFileSync(BASELINE, 'utf8')) as GoldenRunDoc;
  mutate(doc);
  const file = join(mkdtempSync(join(tmpdir(), 'framepilot-gate-')), 'run.json');
  writeFileSync(file, JSON.stringify(doc, null, 2));
  return file;
}

describe('golden gate — perception', () => {
  it('passes the committed baseline, which is armed', () => {
    // If this fails, `reports/golden/baseline.json` or `floor.json` lost its perception
    // block and the guess rate is unguarded on every CI run.
    expect(gate(BASELINE)).toBe(0);
  });

  it('FAILS when the input carries no perception block', () => {
    // The exact condition the arming commit was written to remove. It used to print
    // "⚠ NOT MEASURED" and exit 0.
    const unarmed = writeVariant((doc) => {
      delete doc.golden.perception;
    });
    expect(gate(unarmed)).toBe(2);
  });

  it('passes an unarmed input only when a human types the waiver', () => {
    const unarmed = writeVariant((doc) => {
      delete doc.golden.perception;
    });
    expect(gate(unarmed, '--allow-unmeasured-perception')).toBe(0);
  });

  it.each([0, 0.4, 1.4, 12])('passes a run that looked %d times per accepted edit', (frames) => {
    const looked = writeVariant((doc) => {
      if (doc.golden.perception) doc.golden.perception.framesSeenPerEdit = frames;
    });
    expect(gate(looked)).toBe(0);
  });

  it('still fails a run whose looking cost more tokens than its edits were worth', () => {
    const costly = writeVariant((doc) => {
      if (doc.golden.perception) doc.golden.perception.framesSeenPerEdit = 1.4;
      doc.golden.tokensPerAcceptedEdit = Number(doc.golden.tokensPerAcceptedEdit) * 1.5;
    });
    expect(gate(costly)).toBe(2);
  });
});
