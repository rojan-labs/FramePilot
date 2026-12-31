import { describe, expect, it } from 'vitest';
import { firstBeatOf, nextBeat, stillBeatOf, walkthroughBeats, walkthroughKind, type StepIndex, type WalkthroughKind } from './walkthrough';

const KINDS: WalkthroughKind[] = ['mac', 'windows', 'appimage', 'deb'];
const STEPS: StepIndex[] = [0, 1, 2];

describe('walkthroughKind', () => {
  it('gives both Mac builds the same show and each Linux package its own', () => {
    expect(walkthroughKind('mac-arm64')).toBe('mac');
    expect(walkthroughKind('mac-x64')).toBe('mac');
    expect(walkthroughKind('windows-x64')).toBe('windows');
    expect(walkthroughKind('linux-appimage')).toBe('appimage');
    expect(walkthroughKind('linux-deb')).toBe('deb');
  });
});

describe.each(KINDS)('%s beats', (kind) => {
  const beats = walkthroughBeats(kind);

  it('plays the steps in order and loops', () => {
    const order = beats.map((beat) => beat.step);
    expect(order).toEqual([...order].sort());
    expect(nextBeat(beats, beats.length - 1)).toBe(0);
  });

  it('can start any step, and has one still for each', () => {
    for (const step of STEPS) {
      expect(beats[firstBeatOf(beats, step)].step).toBe(step);
      expect(beats[stillBeatOf(beats, step)].step).toBe(step);
      expect(beats.filter((beat) => beat.step === step && beat.still)).toHaveLength(1);
    }
  });
});
