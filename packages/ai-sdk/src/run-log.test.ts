import { describe, expect, it } from 'vitest';
import { MAX_RECORDED_INPUT_CHARS, recordedToolInput } from './run-log.js';

describe('recordedToolInput', () => {
  it('keeps nothing for a call that worked', () => {
    expect(recordedToolInput('completed', { clipId: 'c1' })).toBeUndefined();
  });

  it('keeps every argument of a failed or warned call', () => {
    const args = { ramp: [{ sourceTime: 0, rate: 0.5 }], clipId: 'c1' };
    expect(recordedToolInput('failed', args)).toEqual(args);
    expect(recordedToolInput('warning', args)).toEqual(args);
  });

  it('cuts an oversized call and says how long it was', () => {
    const recorded = recordedToolInput('failed', { text: 'x'.repeat(20_000) }) as {
      truncated: string;
      totalChars: number;
    };
    expect(recorded.truncated).toHaveLength(MAX_RECORDED_INPUT_CHARS);
    expect(recorded.totalChars).toBe(20_011);
  });
});
