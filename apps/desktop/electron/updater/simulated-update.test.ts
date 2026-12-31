import { describe, expect, it } from 'vitest';
import { UPDATE_SIMULATE_ENV, readUpdateSimulation } from './simulated-update.js';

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
