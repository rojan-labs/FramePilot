import { describe, expect, it } from 'vitest';
import {
  applyPrompt,
  cueAt,
  EMPTY_STAGE,
  placeCues,
  placePieces,
  PROMPTS,
  timecode,
  totalSeconds,
  waveform,
} from './stage-model';

describe('placePieces', () => {
  it('leaves the raw recording untouched', () => {
    expect(totalSeconds(EMPTY_STAGE)).toBeCloseTo(24);
    expect(placePieces(EMPTY_STAGE).every((piece) => piece.visible)).toBe(true);
  });

  it('removes dead air and ripples the rest closed', () => {
    const placed = placePieces(applyPrompt(EMPTY_STAGE, 'cut'));
    expect(totalSeconds({ ...EMPTY_STAGE, cut: true })).toBeCloseTo(17.9);
    expect(placed.filter((piece) => !piece.speech).every((piece) => piece.length === 0)).toBe(true);
    // The second speech piece now starts where the first one ends.
    expect(placed.find((piece) => piece.id === 's2')?.at).toBeCloseTo(4.2);
  });

  it('matches the 6.1 seconds the cut prompt claims to remove', () => {
    const removed = totalSeconds(EMPTY_STAGE) - totalSeconds({ ...EMPTY_STAGE, cut: true });
    expect(removed).toBeCloseTo(6.1);
    expect(PROMPTS.find((prompt) => prompt.id === 'cut')?.note).toContain('6.1s');
  });

  it('keeps only the short pieces, packed from zero', () => {
    const state = applyPrompt(EMPTY_STAGE, 'short');
    const kept = placePieces(state).filter((piece) => piece.visible);
    expect(kept.map((piece) => piece.id)).toEqual(['s2', 's3']);
    expect(kept[0].at).toBe(0);
    expect(totalSeconds(state)).toBeCloseTo(10.1);
  });
});

describe('applyPrompt', () => {
  it('undo returns to the raw recording whatever came before', () => {
    const edited = applyPrompt(applyPrompt(EMPTY_STAGE, 'captions'), 'short');
    expect(applyPrompt(edited, 'undo')).toEqual(EMPTY_STAGE);
  });
});

describe('captions', () => {
  it('are hidden until asked for', () => {
    expect(placeCues(EMPTY_STAGE).some((cue) => cue.visible)).toBe(false);
  });

  it('follow their clip when the cut moves it', () => {
    const raw = placeCues({ ...EMPTY_STAGE, captions: true }).find((cue) => cue.id === 'c3');
    const cut = placeCues({ cut: true, captions: true, short: false }).find((cue) => cue.id === 'c3');
    expect(raw?.at).toBeCloseTo(6.2);
    expect(cut?.at).toBeCloseTo(4.4);
  });

  it('drop out with the clips a short removes', () => {
    const cues = placeCues({ cut: true, captions: true, short: true });
    expect(cues.filter((cue) => cue.visible).map((cue) => cue.piece)).toEqual(['s2', 's2', 's2', 's3', 's3']);
  });

  it('finds the cue under the playhead', () => {
    const state = { ...EMPTY_STAGE, captions: true };
    expect(cueAt(state, 0.5)?.text).toBe('okay so');
    expect(cueAt(state, 5)).toBeNull();
  });
});

describe('timecode', () => {
  it('formats seconds as hh:mm:ss:ff', () => {
    expect(timecode(0)).toBe('00:00:00:00');
    expect(timecode(7.5)).toBe('00:00:07:12');
    expect(timecode(61)).toBe('00:01:01:00');
  });
});

describe('waveform', () => {
  it('is deterministic and quiet where there is no speech', () => {
    expect(waveform(3, 20, true)).toEqual(waveform(3, 20, true));
    expect(Math.max(...waveform(3, 20, false))).toBeLessThan(0.1);
  });
});
