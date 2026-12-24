/**
 * The corrective pass (#153): a grade measured on a render, solved once more for what is left.
 *
 * `renderFrame` below is `render/color.py` on real pixels, clip and all, and `factsOf` is the
 * ledger's encoding of the result, so "landed" here means what it means on a render: the
 * clipping and the white-balance chroma the solver's model leaves out are in the numbers.
 */
import { describe, expect, it } from 'vitest';
import { COLOR_GRADE_PARAMETER_CONTRACTS } from './edit-value-contracts.js';
import {
  COLOR_LANDED_DISTANCE,
  colorMiss,
  colorMissDistance,
  correctColorMatch,
  correctExposure,
  lightFromLedgerLuma,
  lookAxes,
  lookReference,
  measurementMovedByStops,
  solveColorMatch,
  solveLook,
  type ColorMeasurement,
} from './color-solver.js';

type Rgb = readonly [number, number, number];
type Grade = Readonly<Record<string, number>>;

const KR = 0.2126;
const KB = 0.0722;
const KG = 1 - KR - KB;
const lumaOf = ([r, g, b]: Rgb): number => KR * r + KG * g + KB * b;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** `render/color.py#apply_color_grade`, stage for stage, clamped once at the end. */
function renderFrame(frame: readonly Rgb[], grade: Grade): Rgb[] {
  const axis = (name: string): number => grade[name] ?? 0;
  const gain = 2 ** axis('exposure');
  return frame.map(([r0, g0, b0]) => {
    let rgb: number[] = [
      r0 * gain * (1 + 0.3 * axis('temperature')),
      g0 * gain * (1 + 0.3 * axis('tint')),
      b0 * gain * (1 - 0.3 * axis('temperature')),
    ];
    rgb = rgb.map((v) => (v - 0.5) * (1 + axis('contrast')) + 0.5);
    const zone = clamp01(lumaOf(rgb.map(clamp01) as unknown as Rgb));
    const lift = 0.5 * (axis('shadows') * (1 - zone) ** 2 + axis('highlights') * zone ** 2);
    rgb = rgb.map((v) => v + lift);
    const y = lumaOf(rgb as unknown as Rgb);
    return rgb.map((v) => clamp01(y + (v - y) * (1 + axis('saturation')))) as unknown as Rgb;
  });
}

/** What tier-0 would store for `frame`: limited-range BT.709 planes, signalstats' statistics. */
function factsOf(frame: readonly Rgb[]): ColorMeasurement {
  const planes = frame.map((rgb) => {
    const y = lumaOf(rgb);
    return {
      y: 16 + 219 * y,
      u: (224 * (rgb[2] - y)) / (2 * (1 - KB)),
      v: (224 * (rgb[0] - y)) / (2 * (1 - KR)),
    };
  });
  const mean = (values: readonly number[]): number =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const sorted = planes.map((p) => p.y).sort((a, b) => a - b);
  const p10 = sorted[Math.floor(sorted.length * 0.1)]! / 255;
  const p90 = sorted[Math.floor(sorted.length * 0.9)]! / 255;
  const uMean = 128 + mean(planes.map((p) => p.u));
  const vMean = 128 + mean(planes.map((p) => p.v));
  return {
    luma: { mean: mean(sorted) / 255, p10, p90 },
    chroma: { uMean, vMean, satMean: mean(planes.map((p) => Math.hypot(p.u, p.v))) / 181.02 },
    warmth: (vMean - uMean) / 128,
    contrastIdx: p90 - p10,
  };
}

/** A frame of 400 pixels: a skewed luma ramp from `low` to `high`, each pixel its own hue. */
function frame(low: number, high: number, cast: Rgb, colour: number, skew = 1): Rgb[] {
  return Array.from({ length: 400 }, (_, index) => {
    const level = low + (high - low) * (index / 399) ** skew;
    const hue = index * 2.399963;
    return [
      clamp01(level * cast[0] + colour * Math.cos(hue)),
      clamp01(level * cast[1] + colour * 0.5 * Math.sin(hue * 1.7)),
      clamp01(level * cast[2] - colour * Math.cos(hue)),
    ] as const;
  });
}

const DUSK = frame(0.02, 0.5, [0.95, 1, 1.12], 0.04, 1.8);
const DAY = frame(0.1, 1, [1, 1, 0.98], 0.05, 0.8);
const SUNSET = frame(0.05, 0.75, [1.12, 0.98, 0.8], 0.06, 1.4);
const HAZE = frame(0.3, 0.7, [1, 1, 1.05], 0.03, 1);

const PAIRS: readonly (readonly [string, readonly Rgb[], readonly Rgb[]])[] = [
  ['dusk to haze', DUSK, HAZE],
  ['haze to dusk', HAZE, DUSK],
  ['day to dusk', DAY, DUSK],
  ['day to sunset', DAY, SUNSET],
  ['haze to sunset', HAZE, SUNSET],
  ['dusk to sunset', DUSK, SUNSET],
];

const distanceTo = (rendered: ColorMeasurement, wanted: ColorMeasurement): number =>
  colorMissDistance(colorMiss(rendered, wanted));

describe('the tone solve lands brightness and contrast together', () => {
  // Contrast pivots on mid-grey, so raising it on a dark shot darkens it again. Solving
  // exposure as if contrast left the mean alone sent real dark-to-dark matches 1.6 to 3.1
  // stops under their reference (#153).
  it('does not crush a shot whose match needs more contrast around a dark mean', () => {
    const reference = factsOf(DUSK);
    const { params } = solveColorMatch(factsOf(HAZE), reference);
    const landed = colorMiss(factsOf(renderFrame(HAZE, params as Grade)), reference);
    expect(Math.abs(landed.stops)).toBeLessThan(0.35);
  });

  it('keeps the light of a dark shot when only its contrast is off', () => {
    const base = factsOf(DUSK);
    const light = lightFromLedgerLuma(base.luma.mean);
    const spread = base.contrastIdx * 0.5;
    const flatter = { ...base, contrastIdx: spread };
    const { params } = solveColorMatch(base, flatter);
    const gain = 2 ** (params.exposure ?? 0);
    const mean = (light * gain - 0.5) * (1 + (params.contrast ?? 0)) + 0.5;
    expect(mean).toBeCloseTo(light, 3);
  });
});

describe('correctColorMatch', () => {
  for (const [name, source, look] of PAIRS) {
    it(`closes on the reference after one measured render: ${name}`, () => {
      const baseline = factsOf(source);
      const reference = factsOf(look);
      const solution = solveColorMatch(baseline, reference);
      const first = factsOf(renderFrame(source, solution.params as Grade));
      const corrected = correctColorMatch({ baseline, reference, solution }, first, reference);
      const second = factsOf(renderFrame(source, corrected.params as Grade));
      expect(distanceTo(second, reference)).toBeLessThan(distanceTo(first, reference));
      expect(Math.abs(colorMiss(second, reference).stops)).toBeLessThan(0.1);
    });
  }

  it('changes nothing when the render landed exactly on the target', () => {
    const baseline = factsOf(DAY);
    const reference = factsOf(SUNSET);
    const solution = solveColorMatch(baseline, reference);
    const corrected = correctColorMatch({ baseline, reference, solution }, reference, reference);
    expect(corrected.params).toEqual(solution.params);
  });

  it('is judged against what the render was meant to reach, not the facts it was solved from', () => {
    // The clip shows a darker part of its shot than the ledger averaged: the same grade then
    // renders under the reference, and only the measured gap says so.
    const baseline = factsOf(DAY);
    const reference = factsOf(SUNSET);
    const solution = solveColorMatch(baseline, reference);
    const dimmer = measurementMovedByStops(reference, -0.5);
    const corrected = correctColorMatch({ baseline, reference, solution }, dimmer, reference);
    expect(corrected.params.exposure!).toBeGreaterThan(solution.params.exposure! + 0.3);
  });

  it('holds the shadow and highlight lifts of the first solve', () => {
    const baseline = factsOf(DAY);
    const reference = factsOf(DUSK);
    const solution = solveColorMatch(baseline, reference);
    const first = factsOf(renderFrame(DAY, solution.params as Grade));
    const corrected = correctColorMatch({ baseline, reference, solution }, first, reference);
    expect(corrected.params.shadows).toBe(solution.params.shadows);
    expect(corrected.params.highlights).toBe(solution.params.highlights);
  });

  it('stays inside the renderer’s ranges and finite for any reading', () => {
    const baseline = factsOf(DUSK);
    const reference = factsOf(DAY);
    const solution = solveColorMatch(baseline, reference);
    const black: ColorMeasurement = {
      luma: { mean: 16 / 255, p10: 16 / 255, p90: 16 / 255 },
      chroma: { uMean: 128, vMean: 128, satMean: 0 },
      warmth: 0,
      contrastIdx: 0,
    };
    for (const reading of [black, factsOf(DUSK), factsOf(SUNSET), factsOf(HAZE)]) {
      const { params } = correctColorMatch({ baseline, reference, solution }, reading, reference);
      for (const [name, value] of Object.entries(params)) {
        const contract = COLOR_GRADE_PARAMETER_CONTRACTS[name]!;
        expect(value).toBeGreaterThanOrEqual(contract.min);
        expect(value).toBeLessThanOrEqual(contract.max);
      }
    }
  });

  it('stops cutting saturation where the cast would go out of reach', () => {
    // A near-neutral interview matched to a warm shot, as measured on real exports. The first
    // grade came back 31% over-saturated and 0.2 stops bright. Saturation carries the white
    // balance, so taking the whole 31% out asks for more temperature than there is; that
    // correction measured worse and was dropped, brightness fix and all.
    const baseline: ColorMeasurement = {
      luma: { mean: 0.343, p10: 0.063, p90: 0.661 },
      chroma: { uMean: 132.421, vMean: 122.293, satMean: 0.05 },
      warmth: -0.079,
      contrastIdx: 0.598,
    };
    const reference: ColorMeasurement = {
      luma: { mean: 0.238, p10: 0.088, p90: 0.473 },
      chroma: { uMean: 119.342, vMean: 137.276, satMean: 0.075 },
      warmth: 0.14,
      contrastIdx: 0.384,
    };
    const solution = solveColorMatch(baseline, reference);
    expect(solution.clamped).toBe(false);
    const rendered: ColorMeasurement = {
      luma: { mean: 0.267, p10: 0.105, p90: 0.481 },
      chroma: { uMean: 119.383, vMean: 136.902, satMean: 0.098 },
      warmth: 0.137,
      contrastIdx: 0.376,
    };
    const corrected = correctColorMatch({ baseline, reference, solution }, rendered, reference);
    expect(corrected.clamped).toBe(false);
    expect(corrected.params.temperature!).toBeGreaterThan(0.95);
    expect(corrected.params.saturation!).toBeLessThan(solution.params.saturation! - 0.1);
    expect(corrected.params.exposure!).toBeLessThan(solution.params.exposure!);
  });

  it('is deterministic', () => {
    const baseline = factsOf(HAZE);
    const reference = factsOf(SUNSET);
    const solution = solveColorMatch(baseline, reference);
    const first = factsOf(renderFrame(HAZE, solution.params as Grade));
    const once = correctColorMatch({ baseline, reference, solution }, first, reference);
    expect(correctColorMatch({ baseline, reference, solution }, first, reference)).toEqual(once);
  });
});

describe('a look is corrected on what it asked to move', () => {
  it('names the axes of each look', () => {
    expect(lookAxes('brighter')).toEqual(['brightness']);
    expect(lookAxes('warmer')).toEqual(['cast']);
    expect(lookAxes('clean')).toEqual(['cast']);
    expect(lookAxes('punchier')).toEqual(['contrast', 'saturation']);
    expect(lookAxes('cinematic')).toEqual(['contrast', 'saturation', 'cast']);
  });

  it('leaves the other axes out of the miss and out of the correction', () => {
    const baseline = factsOf(DAY);
    const reference = lookReference('warmer', 'medium', baseline);
    const solution = solveLook('warmer', 'medium', baseline);
    // Half the warmth arrived, and the frame came back darker, flatter and duller.
    const short: ColorMeasurement = {
      luma: { ...baseline.luma, mean: baseline.luma.mean * 0.9 },
      chroma: { ...lookReference('warmer', 'subtle', baseline).chroma, satMean: 0.01 },
      warmth: baseline.warmth + 0.05,
      contrastIdx: baseline.contrastIdx * 0.9,
    };
    const axes = lookAxes('warmer');
    const miss = colorMiss(short, reference, axes);
    expect(miss.warmth).toBeCloseTo(-0.05, 6);
    expect([miss.stops, miss.contrast, miss.saturation]).toEqual([0, 0, 0]);
    const corrected = correctColorMatch(
      { baseline, reference, solution },
      short,
      reference,
      {},
      axes,
    );
    expect(corrected.params.temperature!).toBeGreaterThan(solution.params.temperature! * 1.3);
    expect(Object.keys(corrected.params).sort()).toEqual(Object.keys(solution.params).sort());
  });
});

describe('correctExposure', () => {
  const before = factsOf(DAY);

  it('asks for the stops the render lost to clipping', () => {
    // +1 stop asked, 0.8 measured: the same shot needs 1.25 to be measured at 1.
    const corrected = correctExposure(
      1,
      before,
      measurementMovedByStops(before, 0.8),
      measurementMovedByStops(before, 1),
    );
    expect(corrected.params).toEqual({ exposure: 1.25 });
    expect(corrected.clamped).toBe(false);
  });

  it('is bounded to twice the first move, and to the renderer’s range', () => {
    const wanted = measurementMovedByStops(before, 1);
    expect(correctExposure(1, before, before, wanted).params).toEqual({ exposure: 2 });
    const far = correctExposure(4, before, measurementMovedByStops(before, 1), wanted);
    expect(far.params).toEqual({ exposure: 4 });
    const clamped = correctExposure(
      4,
      before,
      measurementMovedByStops(before, 1),
      measurementMovedByStops(before, 3),
    );
    expect(clamped.params).toEqual({ exposure: 5 });
    expect(clamped.clampedParameters).toEqual(['exposure']);
  });
});

describe('colorMiss', () => {
  it('names each axis by how far off it is', () => {
    const wanted = factsOf(HAZE);
    const brighter = measurementMovedByStops(wanted, 0.5);
    const miss = colorMiss(brighter, wanted);
    expect(miss.stops).toBeCloseTo(0.5, 6);
    // Exposure scales the spread and the chroma with the light.
    expect(miss.contrast).toBeCloseTo(Math.SQRT2 - 1, 6);
    expect(miss.saturation).toBeCloseTo(Math.SQRT2 - 1, 6);
    expect(distanceTo(wanted, wanted)).toBe(0);
    expect(distanceTo(brighter, wanted)).toBeGreaterThan(COLOR_LANDED_DISTANCE);
  });

  it('is finite against a black or colourless target', () => {
    const wanted: ColorMeasurement = {
      luma: { mean: 16 / 255, p10: 16 / 255, p90: 16 / 255 },
      chroma: { uMean: 128, vMean: 128, satMean: 0 },
      warmth: 0,
      contrastIdx: 0,
    };
    expect(Number.isFinite(distanceTo(factsOf(DAY), wanted))).toBe(true);
  });
});
