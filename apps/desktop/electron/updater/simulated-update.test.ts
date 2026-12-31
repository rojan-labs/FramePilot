import { RELEASE_NOTES_TIME_LIMIT_MS } from '@framepilot/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { cleanReleaseNotes } from './release-notes.js';
import {
  UPDATE_SIMULATE_ENV,
  loadSimulatedNotes,
  readUpdateSimulation,
} from './simulated-update.js';

const env = (value: string) => ({ [UPDATE_SIMULATE_ENV]: value });

describe('readUpdateSimulation', () => {
  it('reads a scenario and version in development', () => {
    expect(readUpdateSimulation(env('available:0.9.9'), false)).toEqual({
      scenario: 'available',
      version: '0.9.9',
    });
  });

  it('is ignored in a packaged app', () => {
    expect(readUpdateSimulation(env('available:0.9.9'), true)).toBeNull();
  });

  it.each(['', 'available', 'available:', 'nope:0.9.9', 'available:latest'])(
    'ignores %j',
    (value) => {
      expect(readUpdateSimulation(env(value), false)).toBeNull();
    },
  );
});

describe('loadSimulatedNotes', () => {
  it('gives notes like the real ones, after a wait the editor sits through', async () => {
    vi.useFakeTimers();
    const loading = loadSimulatedNotes();
    await vi.advanceTimersByTimeAsync(RELEASE_NOTES_TIME_LIMIT_MS - 1);
    const notes = await loading;
    vi.useRealTimers();
    expect(cleanReleaseNotes(notes)).toBe(notes);
    expect(notes.match(/^- /gmu)).toHaveLength(5);
  });
});
