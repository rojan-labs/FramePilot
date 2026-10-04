/**
 * Tests for {@link whyNotApplied}: the editor is told why a change did not happen, not what
 * the model should call instead. Every input is a note a desktop run actually produced.
 */
import { describe, expect, it } from 'vitest';
import {
  INCOMPLETE_INSTRUCTION_REASON,
  skippedChange,
  tallied,
  whyNotApplied,
} from './editor-reason.js';

describe('whyNotApplied', () => {
  it('keeps the fact and drops the wrapper and the instructions to the model', () => {
    expect(
      whyNotApplied(
        'Refused "set_element_animation": The start of "shape__layer_overlay_7_21700" is a cut ' +
          'on its own layer (21.7s). Use add_transition with fromClipId ' +
          '"shape__layer_overlay_7_19830" and toClipId "shape__layer_overlay_7_21700" to cross ' +
          'from one to the other, or move one of them onto another layer (move_clip).',
      ),
    ).toBe('The start of "shape__layer_overlay_7_21700" is a cut on its own layer (21.7s).');
  });

  it('does not end a statement at a decimal point', () => {
    expect(
      whyNotApplied(
        'Refused "add_text_layer": "■" is already on screen from 9.8s to 9.93s, on ' +
          'layer_video_2. Adding it again would composite the same words on top of themselves.',
      ),
    ).toBe('"■" is already on screen from 9.8s to 9.93s, on layer_video_2.');
  });

  it('removes the operation locator from a validator rejection', () => {
    expect(
      whyNotApplied(
        'Rejected "add_text_layer" — op 1 of 2 (add_text_overlay, 0.1s–1.567s): Track not ' +
          'found: T1. The tracks in this timeline are: fx_track_2000, A1, V1.',
      ),
    ).toBe('Track not found: T1.');
    expect(
      whyNotApplied(
        'rejected by the validator: op 3 of 9: Clips overlap on track V1; op 4 of 9: x',
      ),
    ).toBe('Clips overlap on track V1');
  });

  it('keeps a one-sentence reason whole', () => {
    expect(
      whyNotApplied(
        'Rejected "create_shape_mask" — This clip already has a grade, and only one grade per ' +
          'clip is rendered, so a second one limited to a mask would not show. Limit the ' +
          'existing grade instead: tell the editor to add the mask to that grade.',
      ),
    ).toBe(
      'This clip already has a grade, and only one grade per clip is rendered, so a second ' +
        'one limited to a mask would not show.',
    );
  });

  it('says an argument error is an incomplete instruction, never a schema path', () => {
    for (const note of [
      'Invalid arguments for "professional_audio": professional_audio controller rejected ' +
        'target_ambiguous: multiple_playhead_clips: text__titles_8967',
      'Rejected "set_text_style": Invalid arguments for "set_text_style": Clip not found: text__nope.',
    ]) {
      expect(whyNotApplied(note)).toBe(INCOMPLETE_INSTRUCTION_REASON);
    }
  });

  it('unwraps the repeat guard to the original reason', () => {
    expect(
      whyNotApplied(
        '"add_stock" already failed this run for this same reason: There is already picture ' +
          'on the timeline between 0.0s and 8.0s. Stock cannot sit on top of existing footage.',
      ),
    ).toBe('There is already picture on the timeline between 0.0s and 8.0s.');
  });

  it('bounds a reason that never ends', () => {
    const reason = whyNotApplied(`Refused "x_y": ${'word '.repeat(80)}`);
    expect(reason.length).toBeLessThanOrEqual(160);
    expect(reason.endsWith('…')).toBe(true);
  });

  it('returns blank for blank', () => {
    expect(whyNotApplied('   ')).toBe('');
  });
});

describe('skippedChange and tallied', () => {
  it('joins what was attempted to why', () => {
    expect(skippedChange('Restyling the text on “N”', 'it already looks that way')).toBe(
      'Restyling the text on “N”: it already looks that way',
    );
    expect(skippedChange('Restyling the text', '')).toBe('Restyling the text');
    expect(skippedChange('', 'no room on the track')).toBe('no room on the track');
  });

  it('says a repeated line once, with its count, in first-seen order', () => {
    expect(tallied(['a', 'b', 'a', 'a'])).toEqual(['a (×3)', 'b']);
  });
});
