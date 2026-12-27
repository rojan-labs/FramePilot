/** A cast is solved on what should be grey, not on the subject (ADR 0220). */
import { describe, expect, it } from 'vitest';
import {
  colorMiss,
  correctColorMatch,
  pairedGreys,
  solveColorMatch,
  solveLook,
  type ColorMeasurement,
  type NeutralMeasurement,
} from './color-solver.js';

type Zone = NeutralMeasurement['zone'];

const grey = (
  zone: Zone,
  warmth: number,
  greenMagenta: number,
  coverage = 0.2,
): NeutralMeasurement => ({ zone, warmth, greenMagenta, coverage });

/** A shot whose frame average is `frame` and whose greys are `neutrals`. */
function shot(
  frame: { readonly warmth: number; readonly magenta: number },
  ...neutrals: readonly NeutralMeasurement[]
): ColorMeasurement {
  return {
    luma: { mean: 0.45, p10: 0.2, p90: 0.7 },
    chroma: {
      uMean: 128 + (frame.magenta - frame.warmth) * 64,
      vMean: 128 + (frame.magenta + frame.warmth) * 64,
      satMean: 0.15,
    },
    warmth: frame.warmth,
    contrastIdx: 0.5,
    neutrals,
  };
}

const MOSS = { warmth: 0.13, magenta: -0.09 };
const LAVA = { warmth: -0.01, magenta: 0.05 };

describe('a match between shots that both show greys', () => {
  it('leaves the white balance alone when only the subjects differ', () => {
    const { params } = solveColorMatch(
      shot(MOSS, grey('mids', 0, 0)),
      shot(LAVA, grey('mids', 0, 0)),
    );
    expect(params.temperature ?? 0).toBeCloseTo(0, 3);
    expect(params.tint ?? 0).toBeCloseTo(0, 3);
  });

  it('takes out a cast the frame average hides', () => {
    const { params } = solveColorMatch(
      shot(MOSS, grey('mids', 0, 0.04)),
      shot(MOSS, grey('mids', 0, 0)),
    );
    expect(params.tint).toBeGreaterThan(0.1);
  });

  it('falls back to the averages when either shot shows none', () => {
    const { params } = solveColorMatch(shot(MOSS), shot(LAVA, grey('mids', 0, 0)));
    expect(params.temperature).toBeLessThan(-0.1);
  });
});

describe('pairedGreys', () => {
  it('compares the zones both shots show', () => {
    const sky = grey('highlights', -0.05, 0, 0.5);
    const paired = pairedGreys(
      shot(MOSS, grey('mids', 0.01, 0), sky),
      shot(MOSS, grey('mids', 0.03, 0)),
    );
    expect(paired?.map(({ warmth }) => warmth)).toEqual([0.01, 0.03]);
  });

  it('compares what each shows when they share no zone', () => {
    const paired = pairedGreys(
      shot(MOSS, grey('shadows', 0.02, 0)),
      shot(MOSS, grey('highlights', -0.02, 0)),
    );
    expect(paired?.map(({ warmth }) => warmth)).toEqual([0.02, -0.02]);
  });
});

describe('looks', () => {
  it('"clean" balances the greys and never the subject', () => {
    expect(solveLook('clean', 'strong', shot(MOSS, grey('mids', 0, 0))).params).toEqual({});
    const cast = solveLook('clean', 'strong', shot(MOSS, grey('mids', 0, 0.04))).params;
    expect(cast.tint).toBeGreaterThan(0.1);
    expect(cast.saturation).toBeUndefined();
  });

  it('"punchier" is no white-balance move on a shot with a cast in its greys', () => {
    const { params } = solveLook('punchier', 'medium', shot(LAVA, grey('mids', 0, 0.04)));
    expect(params.tint).toBeUndefined();
    expect(params.temperature).toBeUndefined();
  });
});

describe('the corrective pass', () => {
  it('is judged and corrected on the greys', () => {
    const baseline = shot(MOSS, grey('mids', 0, 0.05));
    const reference = shot(MOSS, grey('mids', 0, 0));
    const solution = solveColorMatch(baseline, reference);
    const halfway = shot(LAVA, grey('mids', 0, 0.02));
    expect(colorMiss(halfway, reference).greenMagenta).toBeCloseTo(0.02, 6);
    const corrected = correctColorMatch({ baseline, reference, solution }, halfway, reference, {}, [
      'cast',
    ]);
    expect(corrected.params.tint).toBeGreaterThan(solution.params.tint ?? 0);
  });
});
