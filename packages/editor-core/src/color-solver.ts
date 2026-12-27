/**
 * The colour solver: grade parameters computed from measurements, not guessed
 * (`plan/visual-understanding/04-SOLVERS-COLOR-TRANSITIONS.md` §VU3.1).
 *
 * ## The problem
 *
 * `measure_color` returned real luma and chroma distributions and nothing had ever
 * consumed them (ADR 0175, "Nothing consumes measurements"). Across ten recorded
 * golden runs (`reports/golden/BASELINE.md`) every `apply_color_grade` the agent
 * issued carried numbers the model invented: guess rate 1.00. This module is the
 * missing consumer. It takes two measurements and returns the grade that moves
 * one toward the other, in the renderer's own parameters and inside the
 * renderer's own ranges.
 *
 * ## What is derived and what is measured
 *
 * VU3.1 asks for per-parameter response curves fitted by rendering a grid of parameter
 * values and measuring each one. The model here is **derived analytically from the
 * renderer's source** (`engine/python/framepilot_engine/render/color.py`) and the
 * measurement chain that produces the facts
 * (`engine/python/framepilot_engine/analysis/shot_stats.py`), and two render-backed
 * measurements have now been taken against it.
 *
 * ### 2026-09-08 — `fit-color-response.mjs`, float RGB, `mission-montage`, three clips
 *
 * Tint agreed with the derivation to within 5%; `WARMTH_PER_TEMPERATURE` (then a
 * grey-patch constant, 0.6936 per unit `luma.mean`) measured 0.567/0.633/0.576, a
 * repeatable ~15% under-shoot. That script reconstructs warmth from RGB through the
 * matrix under test, so it could not say whether the matrix or the renderer was wrong.
 * The `*_RESPONSE` fits from it (exposure 0.76-0.96, contrast 0.79-0.96, saturation
 * 0.63-0.81) are in that script's own units and are superseded below.
 *
 * ### 2026-09-29 — settled (#107): the ledger's own chain, through the real export
 *
 * `engine/python/tests/color_response_measure.py` exports each grid cell through
 * `export_video` and measures the FILE with tier-0's own `signalstats` graph. Five
 * real clips (`bay-aerial`, `beach-sunset`, `driver-beanie`, `camp-coffee`,
 * `raw_skating`; luma.mean 0.30-0.45), 2 s each, 25 exports per clip:
 *
 * | per unit temperature, per unit luma.mean | bay | beach | driver | camp | skate |
 * | --- | --- | --- | --- | --- | --- |
 * | measured, ledger units | 0.566 | 0.577 | 0.503 | 0.567 | 0.611 |
 * | this module's channel-mean model | 0.569 | 0.587 | 0.512 | 0.569 | 0.610 |
 * | the old grey-patch constant | 0.694 | 0.694 | 0.694 | 0.694 | 0.694 |
 * | renderer curve efficiency (measured ÷ derived) | 0.994 | 0.983 | 0.983 | 0.997 | 1.002 |
 *
 * What that says:
 *
 *  - **The renderer's curve is not shallower.** Measured against the zero-parameter
 *    prediction in the export's own chain, temperature lands at 0.983-1.002 of the
 *    derivation and tint at 0.991-1.001; the shortfall is clipping, and small.
 *  - **The constant had the wrong shape, not just the wrong value.** Three things,
 *    none of them the renderer: the ledger is LIMITED-range BT.709 (a chroma unit is
 *    224 codes, not 255: ×0.878); `luma.mean` carries the 16-code floor, so it is not
 *    the light the white balance multiplies; and temperature multiplies red and blue,
 *    so a frame with little blue warms less per unit (driver-beanie, 0.503). Modelling
 *    those — {@link whiteBalanceResponse} — predicts every clip to within 2% with no
 *    fitted parameter, so the solver now uses the model and there is no constant left
 *    to paste a fit into. The old one over-stated the response by ~23% and so
 *    under-corrected warmth by ~18%.
 *  - **A pure white-balance move now lands.** `apply_look warmer` (+0.10 warmth) on the
 *    five clips, rendered and measured: the old solver delivered 0.070-0.083, this one
 *    0.094-0.097.
 *  - **Saturation had to move ahead of white balance.** Saturation scales every
 *    pixel's chroma, warmth included; solved after the white balance, a match that raised
 *    saturation by 0.37 overshot the reference warmth by 0.043. Matches toward
 *    `beach-sunset` (warmth 0.167) now land within 0.010-0.020 of it (old: 0.004-0.049,
 *    the 0.004 being two errors cancelling). What is left is clipping in the contrast
 *    and saturation carry.
 *
 * What the shot's averages cannot say, from the same run:
 *
 *  - **Clipping depends on the footage.** Read as light, `EXPOSURE_RESPONSE` measures
 *    0.90-0.97, `CONTRAST_RESPONSE` 0.64-0.99 and `SATURATION_RESPONSE` 1.03-1.16. All three
 *    stay at 1.0: no constant fits two shots.
 *  - **White balance moves `satMean`** by up to 3.8× on a near-neutral frame (±0.5
 *    temperature). It is a mean of magnitudes, so the stored means cannot predict it.
 *
 * ### 2026-12-24 — a joint tone solve, and one correction from a render (#153)
 *
 * Exposure used to be solved as if contrast left the mean alone. Contrast pivots on mid-grey,
 * so it does not, and matches toward dark footage landed up to 3.1 stops under. The two are now
 * solved together. What the averages cannot say is read off a render of the graded shot, and
 * {@link correctColorMatch} solves once more for what it missed.
 *
 * Every ordered pair of seven real 720p clips, graded, exported through `export_video` and
 * measured with tier-0's own graph. Median / worst miss against the reference's own export:
 *
 * | 28 pairs whose white balance is in range | brightness | contrast | saturation | warmth |
 * | --- | --- | --- | --- | --- |
 * | exposure, then contrast (before) | 13.7% / 83% | 6.2% / 78% | 11.9% / 40% | 0.006 / 0.055 |
 * | solved together | 13.1% / 30% | 5.5% / 17% | 10.1% / 31% | 0.004 / 0.019 |
 * | solved together, corrected once | 1.9% / 19% | 2.8% / 11% | 2.4% / 26% | 0.002 / 0.018 |
 *
 * The other 14 pairs ask for more temperature or tint than the renderer has. They improve too
 * (all 42: brightness 16.5% to 3.1%, saturation 19.6% to 5.0%, medians), but stay partial.
 * No pair measured further from its reference than before.
 *
 * Exports encode BT.709 limited range and carry the tags (#154), so an exported file and its
 * sources read in one chain.
 *
 * ## The model, stage by stage
 *
 * The renderer's pipeline order is fixed:
 * exposure → white balance → contrast → shadows/highlights → saturation.
 *
 * | Parameter    | Effect on the pixels                         | Effect on the facts                          |
 * | ------------ | -------------------------------------------- | -------------------------------------------- |
 * | `exposure`   | `rgb *= 2**e`                                | luma and chroma both scale by `2**e`         |
 * | `temperature`| `R *= 1+0.3t`, `B *= 1-0.3t`                 | warmth moves by the red and blue it scales   |
 * | `tint`       | `G *= 1+0.3t`                                | green/magenta moves; warmth barely           |
 * | `contrast`   | `(rgb-0.5)*(1+c)+0.5`                        | luma spread and chroma both scale by `1+c`   |
 * | `shadows`    | `+0.5*s*(1-lum)**2`                          | lifts the low percentile                     |
 * | `highlights` | `+0.5*h*lum**2`                              | lifts the high percentile                    |
 * | `saturation` | `lum + (rgb-lum)*(1+s)`                      | `satMean` AND warmth scale by `1+s`          |
 *
 * Consequences that are easy to get wrong and that the solver handles: exposure,
 * contrast and saturation **all scale chroma**, so contrast and saturation are solved
 * first and the white-balance move is solved against what survives all three; and
 * shadows and highlights **both** touch **both** percentiles, so they are solved as one
 * 2x2 system rather than one at a time.
 *
 * ## What this module is not
 *
 * Pure and deterministic: same inputs, same output, no clock, no randomness, no
 * I/O. It emits parameters, never operations — the caller builds the
 * `apply_color_grade` effect that already exists, so validation, undo and render
 * are untouched. It does not import `@framepilot/ai-sdk`; the measurement shapes
 * below are structural restatements of that package's `MeasuredFacts` so a caller
 * holding one can pass it straight through.
 */
import type { ProfessionalColorAdjustments, ProfessionalColorParameter } from './color-commands.js';
import { COLOR_GRADE_PARAMETER_CONTRACTS } from './edit-value-contracts.js';

// ---------------------------------------------------------------------------
// What a measurement looks like
// ---------------------------------------------------------------------------

/** Brightness distribution over a shot or a window, normalised 0..1 from the Y plane. */
export interface LumaMeasurement {
  readonly mean: number;
  /** Carried for the caller's reporting; no rule reads it. */
  readonly std?: number;
  /** signalstats `YLOW` — the 10th percentile, normalised. */
  readonly p10: number;
  /** signalstats `YHIGH` — the 90th percentile, normalised. */
  readonly p90: number;
}

/**
 * Chroma averages, in the units the tier-0 pass stores them in.
 *
 * `uMean`/`vMean` are RAW 8-bit signalstats averages (0..255, neutral at 128) —
 * the one pair of fields in `MeasuredFacts` that is not normalised, which is
 * exactly why the unit is restated here. `satMean` is 0..1.
 */
export interface ChromaMeasurement {
  readonly uMean: number;
  readonly vMean: number;
  readonly satMean: number;
}

/**
 * How far the greys of one tonal zone lean, as a mid grey would show it (ADR 0220).
 *
 * Read by `analysis/neutrals.py`: the cast of gravel, cloud or white cloth, whatever the shot's
 * subject is. The same light leans every zone alike, so readings of two zones compare.
 */
export interface NeutralMeasurement {
  readonly zone: 'shadows' | 'mids' | 'highlights';
  /** Positive is warm, on the scale of {@link ColorMeasurement.warmth}. */
  readonly warmth: number;
  /** Positive is magenta, negative green. */
  readonly greenMagenta: number;
  /** The part of the frame these greys are. */
  readonly coverage: number;
}

/**
 * Everything the solver reads about one shot.
 *
 * Structurally a subset of `MeasuredFacts` (`@framepilot/ai-sdk/ledger`).
 * **Both sides of a match must come from the same measurement chain** — the
 * ledger's tier-0 pass measures the ungraded source, `/review/temporal-evidence`
 * measures the rendered composite, and matching one against the other solves for
 * a difference that is partly the grade already applied.
 */
export interface ColorMeasurement {
  readonly luma: LumaMeasurement;
  readonly chroma: ChromaMeasurement;
  /** `(V - U) / 128`, clamped to -1..1. Positive is warm. */
  readonly warmth: number;
  /** `p90 - p10` of luma. */
  readonly contrastIdx: number;
  /** The zones that show greys. Absent or empty is "nothing neutral to read", never "no cast". */
  readonly neutrals?: readonly NeutralMeasurement[];
}

/**
 * Skin-coloured pixel readings, if the caller measured them.
 *
 * Supplied by a `scope` evidence request over the `skin_red`/`skin_green`/
 * `skin_blue` channels (`validation/temporal_evidence.py`), which qualify skin by
 * colour region rather than detecting faces. Channels are normalised 0..1;
 * `coverage` is that request's `coverage_ratio`.
 *
 * Low coverage means **no reading**, never "no drift" — the qualifier's own
 * contract. {@link SKIN_MIN_COVERAGE_RATIO} is where the solver stops believing it.
 */
export interface SkinMeasurement {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  /** Fraction of sampled pixels the qualifier selected. Absent means unknown. */
  readonly coverage?: number;
}

/** What the solver decided, and what it could not fit inside the contracts. */
export interface ColorSolution {
  /**
   * Only the axes that moved. An empty object is a no-op grade and the honest
   * answer when the two measurements already agree.
   */
  readonly params: ProfessionalColorAdjustments;
  /** True when any parameter hit a contract bound and the match is therefore partial. */
  readonly clamped: boolean;
  /** Which parameters hit a bound, in pipeline order. */
  readonly clampedParameters: readonly ProfessionalColorParameter[];
  /** True when {@link SKIN_MAX_HUE_SHIFT_DEGREES} shrank the white-balance move. */
  readonly skinCapped: boolean;
}

export interface ColorSolverOptions {
  /** The TARGET's skin reading — the footage the grade will be applied to. */
  readonly skin?: SkinMeasurement;
}

// ---------------------------------------------------------------------------
// Constants mirroring the renderer. Change these only when render/color.py changes.
// ---------------------------------------------------------------------------

/** `_TEMP_GAIN` in `render/color.py`: red/blue push per unit temperature. */
const RENDER_TEMPERATURE_GAIN = 0.3;

/** `_TINT_GAIN` in `render/color.py`: green push per unit tint. */
const RENDER_TINT_GAIN = 0.3;

/** `_ZONE_GAIN` in `render/color.py`: lift per unit shadows/highlights at full zone weight. */
const RENDER_ZONE_GAIN = 0.5;

/** `_LUMA` in `render/color.py` — Rec.709 weights. They sum to 1, which the solve relies on. */
const REC709_RED = 0.2126;
const REC709_GREEN = 0.7152;
const REC709_BLUE = 0.0722;

/** The renderer's contrast pivot: mid-grey in normalised light. */
const CONTRAST_PIVOT = 0.5;

/**
 * The flattest contrast a match may solve to, as a gain. At zero the frame is one grey, and a
 * bright low-contrast reference pulls the solve through it; a tenth keeps a picture there.
 */
const MIN_SOLVED_CONTRAST_GAIN = 0.1;

/** `_WARMTH_FULL` in `analysis/shot_stats.py`: half the 8-bit chroma range. */
const CHROMA_HALF_RANGE = 128;

/** Neutral 8-bit chroma. `uMean == vMean == 128` is a grey frame. */
const CHROMA_NEUTRAL = 128;

/** BT.709 Cb/Cr divisors: `2 * (1 - Kb)` and `2 * (1 - Kr)`. */
const BT709_CB_DIVISOR = 1.8556;
const BT709_CR_DIVISOR = 1.5748;

/**
 * The ledger's encoding: BT.709, LIMITED range (#107).
 *
 * Tier-0 reads the raw planes of the source file, and camera footage is tagged
 * `tv`/`bt709`: luma codes run 16..235 and chroma codes 128 ± 112. So `luma.mean` is
 * `(16 + 219 * light) / 255`, not `light`, and one unit of chroma difference is 224
 * codes, not 255. A shot read off a render (`shot_color` evidence) comes through the same
 * chain, so the two sit on one scale.
 *
 * The derivation this module shipped with assumed FULL range, and that — not the
 * renderer — is most of the "~15% under-shoot" #107 tracked; see the module docstring.
 */
const LEDGER_LUMA_FLOOR = 16;
const LEDGER_LUMA_SPAN = 219;
const LEDGER_CHROMA_SPAN = 224;
/** Tier-0 normalises luma codes by 255 (`_LUMA_FULL` in `shot_stats.py`). */
const LEDGER_CODE_SCALE = 255;

// ---------------------------------------------------------------------------
// RESPONSE COEFFICIENTS — the renderer's own arithmetic, before anything clips
// ---------------------------------------------------------------------------

/**
 * Measured `log2(light)` moved per unit of `exposure`: 1.0 before clipping.
 *
 * Exactly 1.0 in the renderer's arithmetic — `rgb *= 2**e` scales every sample,
 * so the mean scales with it — and below 1.0 in practice because the final clamp
 * eats the highlights first, by an amount only a render of the shot can say.
 */
const EXPOSURE_RESPONSE = 1.0;

/**
 * Measured `contrastIdx` ratio per unit of `1 + contrast`: 1.0 before clipping.
 *
 * 1.0 by construction: `(rgb - 0.5) * (1 + c) + 0.5` scales every distance from
 * the pivot, so `p90 - p10` scales with it. Clipping at both ends reduces it.
 */
const CONTRAST_RESPONSE = 1.0;

/**
 * Measured `satMean` ratio per unit of `1 + saturation`: 1.0 before clipping.
 *
 * 1.0 because the renderer scales the distance from each pixel's own luma, which
 * is what `satMean` averages. Clipping in saturated highlights reduces it.
 */
const SATURATION_RESPONSE = 1.0;

/**
 * What a change in the three channel MEANS does to the two chroma facts, in the
 * ledger's units (#107).
 *
 * DERIVED, and since 2026-09-29 MEASURED: the renderer's channel arithmetic
 * (`R *= 1 + 0.3t`, `G *= 1 + 0.3·tint`, `B *= 1 - 0.3t`) is linear in each channel,
 * so its effect on a frame's mean chroma is exactly its effect on the frame's mean
 * R/G/B, pushed through limited-range BT.709 into signalstats' U/V codes.
 * `engine/python/tests/color_response_measure.py` renders that through the real export
 * and measures it with tier-0's own filter graph; see the module docstring for the
 * numbers.
 *
 * @param deltaRed - Change in the mean red channel, in normalised light.
 * @param deltaGreen - Change in mean green.
 * @param deltaBlue - Change in mean blue.
 * @returns `[warmth, greenMagenta]` moved, in the ledger's -1..1 fact units.
 */
function chromaResponse(
  deltaRed: number,
  deltaGreen: number,
  deltaBlue: number,
): readonly [number, number] {
  const deltaLuma = REC709_RED * deltaRed + REC709_GREEN * deltaGreen + REC709_BLUE * deltaBlue;
  const deltaCr = (deltaRed - deltaLuma) / BT709_CR_DIVISOR;
  const deltaCb = (deltaBlue - deltaLuma) / BT709_CB_DIVISOR;
  const scale = LEDGER_CHROMA_SPAN / CHROMA_HALF_RANGE;
  return [scale * (deltaCr - deltaCb), scale * (deltaCr + deltaCb)];
}

/**
 * Normalised light behind a ledger luma fact: `(Y - 16) / 219`, clamped to 0..1.
 *
 * Clamped rather than trusted below the floor: a full-range still can read under 16,
 * and a negative light would flip the sign of every multiplicative response.
 */
export function lightFromLedgerLuma(lumaFact: number): number {
  return clamp01(unclampedLightFromLedgerLuma(lumaFact));
}

/**
 * {@link lightFromLedgerLuma} without the clamp, for values a look TARGET may legitimately
 * push past white: clamping those would hand the solver a residual the look never asked for.
 */
function unclampedLightFromLedgerLuma(lumaFact: number): number {
  return (finite(lumaFact) * LEDGER_CODE_SCALE - LEDGER_LUMA_FLOOR) / LEDGER_LUMA_SPAN;
}

/** The ledger luma fact normalised light writes: the inverse of {@link lightFromLedgerLuma}. */
function ledgerLumaFromLight(light: number): number {
  return (LEDGER_LUMA_FLOOR + LEDGER_LUMA_SPAN * light) / LEDGER_CODE_SCALE;
}

/**
 * The mean R'G'B' (normalised light) behind a mean light and its two chroma means.
 *
 * Exact for means: the BT.709 transform is linear, so the mean of the planes is the
 * transform of the mean channels. Each is clamped to 0..1 because out-of-gamut
 * averages cannot be multiplied back by a renderer that clamps.
 */
function channelMeans(
  light: number,
  { uMean, vMean }: Pick<ChromaMeasurement, 'uMean' | 'vMean'>,
): readonly [number, number, number] {
  const cb = (finite(uMean, CHROMA_NEUTRAL) - CHROMA_NEUTRAL) / LEDGER_CHROMA_SPAN;
  const cr = (finite(vMean, CHROMA_NEUTRAL) - CHROMA_NEUTRAL) / LEDGER_CHROMA_SPAN;
  const red = light + BT709_CR_DIVISOR * cr;
  const blue = light + BT709_CB_DIVISOR * cb;
  const green = (light - REC709_RED * red - REC709_BLUE * blue) / REC709_GREEN;
  return [clamp01(red), clamp01(green), clamp01(blue)];
}

/**
 * The white-balance 2x2 for one frame: what one unit of `temperature` and of `tint`
 * move warmth and green/magenta, given the channel means they will multiply.
 *
 * This replaces the old `WARMTH_PER_TEMPERATURE × luma` model. That model treated the
 * frame as a grey patch whose light equalled `luma.mean`; both halves were wrong for the
 * ledger's facts. Temperature multiplies RED and BLUE, so a frame with little blue has
 * little blue to take away and warms less per unit — the material dependence the first fit
 * saw as scatter — and `luma.mean` carries the limited-range floor, so it is not the light.
 * On a neutral grey of light `L` this reduces to `0.6092·L` warmth and `-0.0361·L`
 * green/magenta per unit temperature, and `-0.0361·L` / `-0.4408·L` per unit tint: the
 * old full-range derivation's 0.6936 / -0.0411 / -0.0411 / -0.5018 times 224/255.
 *
 * @returns `[[warmthPerTemperature, warmthPerTint], [gmPerTemperature, gmPerTint]]`,
 *   or `null` when the frame is black and no white balance moves it.
 */
function whiteBalanceResponse(
  channels: readonly [number, number, number],
): readonly [readonly [number, number], readonly [number, number]] | null {
  const [red, green, blue] = channels;
  if (Math.max(red, green, blue) < MEASUREMENT_EPSILON) return null;
  const [warmthPerTemperature, gmPerTemperature] = chromaResponse(
    RENDER_TEMPERATURE_GAIN * red,
    0,
    -RENDER_TEMPERATURE_GAIN * blue,
  );
  const [warmthPerTint, gmPerTint] = chromaResponse(0, RENDER_TINT_GAIN * green, 0);
  return [
    [warmthPerTemperature, warmthPerTint],
    [gmPerTemperature, gmPerTint],
  ];
}

// ---------------------------------------------------------------------------
// Editorial thresholds
// ---------------------------------------------------------------------------

/**
 * How far a shot's exposure may sit from the anchor before
 * {@link solveExposureNormalize} touches it, in stops.
 *
 * A third of a stop. Below it the difference between two adjacent shots is
 * inside the noise of the measurement and of the eye, and a grade on every clip
 * when three were wrong is not the edit anybody asked for.
 */
export const EXPOSURE_OUTLIER_STOPS = 1 / 3;

/**
 * The most a white-balance move may swing skin hue, in degrees.
 *
 * Skin of every tone occupies a narrow hue band; a few degrees is where a face
 * stops reading as lit differently and starts reading as sunburnt or jaundiced.
 * Four degrees is a colourist's rule of thumb, not a measured threshold, and it
 * caps only the temperature/tint stage — the one move that swings hue outright.
 */
export const SKIN_MAX_HUE_SHIFT_DEGREES = 4;

/**
 * Below this coverage the skin reading is discarded rather than believed.
 *
 * Two percent of the frame. The qualifier selects skin-*coloured* pixels, so a
 * wooden desk in an empty room can produce a reading; under this fraction there
 * is not enough of anything to constrain a grade, and a cap derived from noise
 * would quietly refuse a correct move.
 */
export const SKIN_MIN_COVERAGE_RATIO = 0.02;

/**
 * Below this a parameter is dropped instead of emitted.
 *
 * An 8-bit code value is 1/255 of the range. A parameter this small moves no
 * pixel by a whole code value, so emitting it would put a number in the project
 * file that the render cannot reproduce and the user cannot see.
 */
const NEGLIGIBLE_PARAMETER = 5e-4;

/** Parameters are reported to four decimals: finer than the renderer resolves. */
const PARAMETER_ROUNDING = 1e4;

/** Guard for every ratio: a measurement this close to zero cannot be divided by. */
const MEASUREMENT_EPSILON = 1e-6;

/** Guard for the 2x2 solves: below this the system is degenerate and the axis is skipped. */
const DETERMINANT_EPSILON = 1e-9;

/** Bisection steps for the skin cap. Fixed so the result is reproducible to ~1e-7. */
const SKIN_CAP_BISECTION_STEPS = 24;

/** Pipeline order — the order parameters are applied, reported and clamped in. */
const PARAMETER_ORDER: readonly ProfessionalColorParameter[] = [
  'exposure',
  'temperature',
  'tint',
  'contrast',
  'shadows',
  'highlights',
  'saturation',
];

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

const finite = (value: number, fallback = 0): number => (Number.isFinite(value) ? value : fallback);

/** Divide, or return `fallback` when the denominator cannot carry a ratio. */
function ratio(numerator: number, denominator: number, fallback = 1): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return fallback;
  if (Math.abs(denominator) < MEASUREMENT_EPSILON) return fallback;
  return numerator / denominator;
}

/** Solve `[[a, b], [c, d]] x = [e, f]`, or `null` when the system is degenerate. */
function solve2x2(
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
): readonly [number, number] | null {
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < DETERMINANT_EPSILON) return null;
  return [(e * d - b * f) / determinant, (a * f - e * c) / determinant];
}

/**
 * The chroma axis `warmth` discards: `(uMean + vMean - 256) / 128`, positive magenta.
 *
 * Warmth is the difference of the two chroma means; this is their sum. Together
 * they span the plane, which is what makes temperature and tint separable at all.
 */
function greenMagenta(measurement: ColorMeasurement): number {
  const { uMean, vMean } = measurement.chroma;
  return (
    (finite(uMean, CHROMA_NEUTRAL) + finite(vMean, CHROMA_NEUTRAL) - 2 * CHROMA_NEUTRAL) /
    CHROMA_HALF_RANGE
  );
}

/** The chroma means behind `warmth = (v - u) / 128` and `gm = (u + v - 256) / 128`. */
function chromaMeansOf(warmth: number, gm: number): Pick<ChromaMeasurement, 'uMean' | 'vMean'> {
  return {
    uMean: CHROMA_NEUTRAL + ((gm - warmth) * CHROMA_HALF_RANGE) / 2,
    vMean: CHROMA_NEUTRAL + ((gm + warmth) * CHROMA_HALF_RANGE) / 2,
  };
}

/** A colour cast on the two axes white balance has. */
export interface ColorLean {
  readonly warmth: number;
  readonly greenMagenta: number;
}

/** `REFERENCE_LIGHT` in `analysis/neutrals.py`: the light of the grey a lean is stated on. */
const NEUTRAL_REFERENCE_LIGHT = 0.5;

/** The mean lean of `neutrals`, each weighed by `weightOf`. */
function meanLean(
  neutrals: readonly NeutralMeasurement[],
  weightOf: (reading: NeutralMeasurement) => number,
): ColorLean {
  const total = neutrals.reduce((sum, reading) => sum + weightOf(reading), 0);
  const mean = (read: (reading: NeutralMeasurement) => number): number =>
    ratio(
      neutrals.reduce((sum, reading) => sum + read(reading) * weightOf(reading), 0),
      total,
      0,
    );
  return { warmth: mean((r) => r.warmth), greenMagenta: mean((r) => r.greenMagenta) };
}

/** How far a shot's greys lean over all its zones, or `undefined` when it shows none. */
export function greyLean({ neutrals = [] }: ColorMeasurement): ColorLean | undefined {
  return neutrals.length === 0 ? undefined : meanLean(neutrals, (reading) => reading.coverage);
}

/**
 * The lean of two shots' greys, read from the zones both show where there are any: a cloud beside
 * a cloud says more than a cloud beside gravel. `undefined` when either shows none.
 */
export function pairedGreys(
  a: ColorMeasurement,
  b: ColorMeasurement,
): readonly [ColorLean, ColorLean] | undefined {
  const [leanA, leanB] = [greyLean(a), greyLean(b)];
  if (leanA === undefined || leanB === undefined) return undefined;
  const coverageIn = (measurement: ColorMeasurement, zone: string): number =>
    measurement.neutrals?.find((reading) => reading.zone === zone)?.coverage ?? 0;
  const shared = (reading: NeutralMeasurement): number =>
    Math.min(coverageIn(a, reading.zone), coverageIn(b, reading.zone));
  const onShared = (neutrals: readonly NeutralMeasurement[] = []): ColorLean =>
    meanLean(neutrals, shared);
  return a.neutrals?.some((reading) => shared(reading) > 0) === true
    ? [onShared(a.neutrals), onShared(b.neutrals)]
    : [leanA, leanB];
}

/** Hue angle in degrees of a normalised RGB triple. Achromatic returns 0. */
function hueDegrees(red: number, green: number, blue: number): number {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const spread = max - min;
  if (spread < MEASUREMENT_EPSILON) return 0;
  let hue: number;
  if (max === red) hue = ((green - blue) / spread) % 6;
  else if (max === green) hue = (blue - red) / spread + 2;
  else hue = (red - green) / spread + 4;
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

/** Signed shortest angular distance between two hues, in degrees. */
function hueDistance(from: number, to: number): number {
  const delta = ((to - from + 540) % 360) - 180;
  return Math.abs(delta);
}

// ---------------------------------------------------------------------------
// Clamping and assembly
// ---------------------------------------------------------------------------

interface RawGrade {
  exposure: number;
  temperature: number;
  tint: number;
  contrast: number;
  shadows: number;
  highlights: number;
  saturation: number;
}

const zeroGrade = (): RawGrade => ({
  exposure: 0,
  temperature: 0,
  tint: 0,
  contrast: 0,
  shadows: 0,
  highlights: 0,
  saturation: 0,
});

interface ClampResult {
  readonly value: number;
  readonly hitBound: boolean;
}

/** Clamp one parameter to its contract, saying whether the contract bit. */
function clampToContract(name: ProfessionalColorParameter, value: number): ClampResult {
  const contract = COLOR_GRADE_PARAMETER_CONTRACTS[name];
  const safe = finite(value);
  if (contract === undefined) return { value: safe, hitBound: false };
  if (safe < contract.min) return { value: contract.min, hitBound: true };
  if (safe > contract.max) return { value: contract.max, hitBound: true };
  return { value: safe, hitBound: false };
}

const round = (value: number): number =>
  Math.round(value * PARAMETER_ROUNDING) / PARAMETER_ROUNDING;

/**
 * Drop the axes that did not move and report the ones the contracts refused.
 *
 * Rounding happens last so that clamping is judged on the solved value: a
 * parameter is reported clamped because the contract refused it, never because
 * four decimals happened to land on a bound.
 */
function assemble(
  grade: RawGrade,
  clampedParameters: readonly ProfessionalColorParameter[],
  skinCapped: boolean,
): ColorSolution {
  const params: Record<string, number> = {};
  for (const name of PARAMETER_ORDER) {
    const value = round(grade[name]);
    if (Math.abs(value) >= NEGLIGIBLE_PARAMETER) params[name] = value;
  }
  return {
    params: params as ProfessionalColorAdjustments,
    clamped: clampedParameters.length > 0,
    clampedParameters: PARAMETER_ORDER.filter((name) => clampedParameters.includes(name)),
    skinCapped,
  };
}

// ---------------------------------------------------------------------------
// The skin cap
// ---------------------------------------------------------------------------

/** Skin hue after a white-balance move, in the renderer's own arithmetic. */
function skinHueAfter(skin: SkinMeasurement, temperature: number, tint: number): number {
  return hueDegrees(
    skin.red * (1 + RENDER_TEMPERATURE_GAIN * temperature),
    skin.green * (1 + RENDER_TINT_GAIN * tint),
    skin.blue * (1 - RENDER_TEMPERATURE_GAIN * temperature),
  );
}

/**
 * How much of the solved white-balance move survives skin protection: 1 for all
 * of it, 0 for none.
 *
 * The cap scales temperature and tint **together**, so the direction of the
 * correction is preserved and only its magnitude gives way — a cap that moved
 * one axis and not the other would introduce a colour cast of its own while
 * claiming to protect against one.
 *
 * Found by bisection rather than inverted analytically because hue is a
 * piecewise function of which channel is largest, and the largest channel can
 * change mid-move. Fixed iteration count, so it is deterministic.
 */
function skinCapScale(
  skin: SkinMeasurement | undefined,
  temperature: number,
  tint: number,
): number {
  if (skin === undefined) return 1;
  if (skin.coverage !== undefined && skin.coverage < SKIN_MIN_COVERAGE_RATIO) return 1;
  const baseHue = hueDegrees(skin.red, skin.green, skin.blue);
  const shiftAt = (scale: number): number =>
    hueDistance(baseHue, skinHueAfter(skin, temperature * scale, tint * scale));
  if (shiftAt(1) <= SKIN_MAX_HUE_SHIFT_DEGREES) return 1;

  let low = 0;
  let high = 1;
  for (let step = 0; step < SKIN_CAP_BISECTION_STEPS; step += 1) {
    const mid = (low + high) / 2;
    if (shiftAt(mid) <= SKIN_MAX_HUE_SHIFT_DEGREES) low = mid;
    else high = mid;
  }
  return low;
}

// ---------------------------------------------------------------------------
// The match
// ---------------------------------------------------------------------------

/**
 * The grade that moves `target`'s measurements toward `reference`'s.
 *
 * Each stage is solved against what the stages before it in the RENDERER leave
 * behind; the chroma-scaling stages are solved first so the white balance can be
 * solved net of them (numbers are the renderer's stage order):
 *
 * 1. and 3. **exposure** and **contrast** together, from the mean light and the
 *    `contrastIdx` ratio, because contrast pivots on mid-grey and so moves the mean too;
 * 5. **saturation** from the `satMean` ratio net of the exposure and contrast
 *    scaling;
 * 2. **temperature/tint** as a 2x2 solve against the warmth and green/magenta
 *    residuals, evaluated at the post-exposure channel means and net of the chroma
 *    scaling that exposure, contrast and saturation apply. The residuals are of the two
 *    shots' greys where both show some, and of their frame averages where not: an average
 *    has the subject in it, and matching moss to lava on averages puts magenta in the moss;
 * 4. **shadows/highlights** as a 2x2 solve against the p10/p90 residuals after
 *    exposure and contrast, because each parameter touches both percentiles.
 *
 * Every stage is clamped to {@link COLOR_GRADE_PARAMETER_CONTRACTS} *before* the
 * next stage predicts from it, so a match the contracts cannot reach degrades
 * into the closest one they can rather than into an incoherent one.
 *
 * @param target - Measurements of the footage the grade will be applied to.
 * @param reference - Measurements of the look to move toward.
 * @param options - Optional skin reading for {@link SKIN_MAX_HUE_SHIFT_DEGREES}.
 * @returns The parameters, plus whether the contracts or the skin cap made the
 *   match partial. Identical measurements return an empty parameter set.
 */
export function solveColorMatch(
  target: ColorMeasurement,
  reference: ColorMeasurement,
  options: ColorSolverOptions = {},
): ColorSolution {
  return solveStages(target, reference, options);
}

/** The shadow and highlight lifts a correction keeps instead of solving again. */
type HeldZones = Pick<ProfessionalColorAdjustments, 'shadows' | 'highlights'>;

/** {@link solveColorMatch}, optionally with the zone lifts fixed. */
function solveStages(
  target: ColorMeasurement,
  reference: ColorMeasurement,
  options: ColorSolverOptions,
  heldZones?: HeldZones,
): ColorSolution {
  const grade = zeroGrade();
  const clampedParameters: ProfessionalColorParameter[] = [];
  const note = (name: ProfessionalColorParameter, result: ClampResult): number => {
    if (result.hitBound) clampedParameters.push(name);
    return result.value;
  };

  // 1) and 3) Exposure and contrast, as one system. Light, not the luma fact: the renderer
  //    multiplies light, and the fact carries a 16-code floor that makes one stop read as
  //    about 0.6 on a dark frame (#153). Contrast pivots on mid-grey, so it moves the mean of
  //    every shot that is not mid-grey: with gain `g` and contrast `k`, the mean lands at
  //    `(g·m - 0.5)·k + 0.5` and the spread at `g·k·s`. Solving `g` from the mean alone and
  //    `k` from what was left, as this did, sent real matches toward dark footage 1.6 to 3.1
  //    stops under their reference. A spread is a difference, so the floor cancels in it.
  const targetMean = lightFromLedgerLuma(target.luma.mean);
  const referenceMean = Math.max(0, unclampedLightFromLedgerLuma(reference.luma.mean));
  const spreadRatio = ratio(finite(reference.contrastIdx), finite(target.contrastIdx));
  const wantedContrastGain = 1 + (targetMean * spreadRatio - referenceMean) / CONTRAST_PIVOT;
  const reachableContrastGain = Math.max(MIN_SOLVED_CONTRAST_GAIN, wantedContrastGain);
  grade.contrast = note(
    'contrast',
    clampToContract('contrast', ratio(reachableContrastGain - 1, CONTRAST_RESPONSE, 0)),
  );
  const contrastGain = 1 + grade.contrast * CONTRAST_RESPONSE;
  const exposedMean = (referenceMean - CONTRAST_PIVOT) / contrastGain + CONTRAST_PIVOT;
  const meanRatio = ratio(exposedMean, targetMean);
  // A reference with no spread wants the light all but gone; the contract bounds how far.
  const exposureStops = Math.log2(Math.max(MEASUREMENT_EPSILON, meanRatio));
  grade.exposure = note(
    'exposure',
    clampToContract('exposure', ratio(exposureStops, EXPOSURE_RESPONSE, 0)),
  );
  /** What the render will really multiply by, given the clamp. */
  const exposureGain = 2 ** (grade.exposure * EXPOSURE_RESPONSE);

  // 5) Saturation, solved before white balance for the same reason as contrast:
  //    `lum + (rgb - lum) * (1 + s)` scales every pixel's chroma, so it scales warmth
  //    too. Solved after, as it was until #107, a match that raised saturation by a
  //    third raised the cast the white balance had just set by a third as well —
  //    render-measured on `bay-aerial` → `beach-sunset`, +0.043 warmth past the
  //    reference. Shadows and highlights add the same offset to all three channels,
  //    which leaves absolute chroma alone, so only exposure and contrast are
  //    discounted here. What this still ignores is the reverse coupling, white
  //    balance's effect on `satMean`; {@link correctColorMatch} closes it from a render.
  const satAfter = finite(target.chroma.satMean) * exposureGain * contrastGain;
  const satFactor = ratio(finite(reference.chroma.satMean), satAfter);
  grade.saturation = note(
    'saturation',
    clampToContract('saturation', ratio(satFactor - 1, SATURATION_RESPONSE, 0)),
  );
  const saturationGain = 1 + grade.saturation * SATURATION_RESPONSE;

  // 2) White balance. Chroma reaches the measurement having been scaled by
  //    exposure, then by contrast, then by saturation, so the warmth the WB stage
  //    must produce is the reference's divided by both gains, less what the source
  //    carries through exposure.
  // `ratio`, not a bare `=== 0` guard: every other divisor in this module goes through
  // MEASUREMENT_EPSILON, and this one guarded only EXACT zero. A contrast solve landing a
  // hair above zero produced a vast carry that drove the 2x2 white-balance solve to absurd
  // temperature and tint before the contract clamp caught it. Reachable depends on
  // CONTRAST_RESPONSE, which is no longer certain to be 1.0 now that it is measurable.
  const chromaCarry = ratio(1, contrastGain * saturationGain, 0);
  const greys = pairedGreys(target, reference);
  // A grey of the shot's mean light stands for its greys: a lean is a share of the light, so it is
  // scaled to the light that grey has before the grade and after it.
  const leanAt = (lean: ColorLean, light: number): ColorLean => ({
    warmth: (lean.warmth * light) / NEUTRAL_REFERENCE_LIGHT,
    greenMagenta: (lean.greenMagenta * light) / NEUTRAL_REFERENCE_LIGHT,
  });
  const cast =
    greys === undefined
      ? { warmth: finite(target.warmth), greenMagenta: greenMagenta(target) }
      : leanAt(greys[0], targetMean);
  const wantedCast =
    greys === undefined
      ? { warmth: finite(reference.warmth), greenMagenta: greenMagenta(reference) }
      : leanAt(
          greys[1],
          clamp01((targetMean * exposureGain - CONTRAST_PIVOT) * contrastGain + CONTRAST_PIVOT),
        );
  const warmthResidual = wantedCast.warmth * chromaCarry - cast.warmth * exposureGain;
  const greenMagentaResidual =
    wantedCast.greenMagenta * chromaCarry - cast.greenMagenta * exposureGain;
  // The white-balance response is proportional to the channels it multiplies, which
  // after stage 1 are the exposed channel means. A black frame has no response, and no
  // temperature value would produce the residual — the clamp then says so.
  const [red, green, blue] = channelMeans(
    targetMean,
    greys === undefined ? target.chroma : chromaMeansOf(cast.warmth, cast.greenMagenta),
  );
  const response = whiteBalanceResponse([
    clamp01(red * exposureGain),
    clamp01(green * exposureGain),
    clamp01(blue * exposureGain),
  ]);
  const whiteBalance =
    response === null
      ? null
      : solve2x2(
          response[0][0],
          response[0][1],
          response[1][0],
          response[1][1],
          warmthResidual,
          greenMagentaResidual,
        );
  if (whiteBalance !== null) {
    grade.temperature = note('temperature', clampToContract('temperature', whiteBalance[0]));
    grade.tint = note('tint', clampToContract('tint', whiteBalance[1]));
  }
  const capScale = skinCapScale(options.skin, grade.temperature, grade.tint);
  grade.temperature *= capScale;
  grade.tint *= capScale;

  if (heldZones !== undefined) {
    grade.shadows = heldZones.shadows ?? 0;
    grade.highlights = heldZones.highlights ?? 0;
    return assemble(grade, clampedParameters, capScale < 1);
  }
  // 4) Shadows and highlights, from the percentile residual that survives 1 and 3.
  //    Both parameters move both percentiles, so this is one system, not two.
  const lowAfter = clamp01(
    (unclampedLightFromLedgerLuma(target.luma.p10) * exposureGain - CONTRAST_PIVOT) * contrastGain +
      CONTRAST_PIVOT,
  );
  const highAfter = clamp01(
    (unclampedLightFromLedgerLuma(target.luma.p90) * exposureGain - CONTRAST_PIVOT) * contrastGain +
      CONTRAST_PIVOT,
  );
  const zones = solve2x2(
    RENDER_ZONE_GAIN * (1 - lowAfter) ** 2,
    RENDER_ZONE_GAIN * lowAfter ** 2,
    RENDER_ZONE_GAIN * (1 - highAfter) ** 2,
    RENDER_ZONE_GAIN * highAfter ** 2,
    // The reference percentiles are clamped as well: a target above white or below
    // black is unreachable, and solving for it spends a parameter that the render
    // then throws away. This only ever bites on a synthetic look target — a real
    // measurement is already inside the range.
    lightFromLedgerLuma(reference.luma.p10) - lowAfter,
    lightFromLedgerLuma(reference.luma.p90) - highAfter,
  );
  if (zones !== null) {
    grade.shadows = note('shadows', clampToContract('shadows', zones[0]));
    grade.highlights = note('highlights', clampToContract('highlights', zones[1]));
  }

  return assemble(grade, clampedParameters, capScale < 1);
}

// ---------------------------------------------------------------------------
// Exposure normalisation
// ---------------------------------------------------------------------------

/** One shot to consider for normalisation. */
export interface MeasuredShot {
  /** Whatever the caller keys grades by — a clip id, usually. */
  readonly id: string;
  readonly measurement: ColorMeasurement;
}

/**
 * What to normalise toward: the run's own median, or one named shot.
 *
 * Median by default because it is the choice that does not require the caller to
 * have already decided which shot is right.
 */
export type ExposureAnchor = 'median' | { readonly clipId: string };

/** A grade for one shot that sat outside the tolerance. */
export interface ExposureCorrection {
  readonly id: string;
  readonly params: ProfessionalColorAdjustments;
  readonly clamped: boolean;
  readonly clampedParameters: readonly ProfessionalColorParameter[];
  /** How far this shot sat from the anchor, in stops. Signed: negative is darker. */
  readonly deviationStops: number;
}

export interface ExposureNormalizeResult {
  /** The luma mean everything was measured against, in the ledger's fact units. */
  readonly anchorLumaMean: number;
  /** The shot the anchor came from, when it came from one. */
  readonly anchorId?: string;
  readonly corrections: readonly ExposureCorrection[];
  /** Shots left alone, and the whole point of the tolerance. */
  readonly untouchedIds: readonly string[];
}

/** The median of a list of numbers; even lengths take the mean of the middle pair. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * Exposure-only grades for the shots that sit outside {@link EXPOSURE_OUTLIER_STOPS}
 * of the anchor, and nothing at all for the rest.
 *
 * Exposure only, deliberately: "normalize exposure" is a request to make the
 * brightness agree, and a full colour match on every outlier would change looks
 * the user did not ask about. A shot that needs more than exposure is a
 * `match_color` job.
 *
 * @param shots - The shots to consider. Order is preserved in the result.
 * @param anchor - The brightness to converge on. An unknown `clipId` falls back
 *   to the median rather than refusing, and the returned `anchorId` says which
 *   was used.
 * @returns The corrections and, explicitly, the ids left untouched.
 */
export function solveExposureNormalize(
  shots: readonly MeasuredShot[],
  anchor: ExposureAnchor = 'median',
): ExposureNormalizeResult {
  const lightOf = (shot: MeasuredShot): number => lightFromLedgerLuma(shot.measurement.luma.mean);
  const usable = shots.filter((shot) => lightOf(shot) > MEASUREMENT_EPSILON);
  if (usable.length === 0) {
    return { anchorLumaMean: 0, corrections: [], untouchedIds: shots.map((shot) => shot.id) };
  }

  const named = anchor === 'median' ? undefined : usable.find((shot) => shot.id === anchor.clipId);
  const anchorLight = named === undefined ? median(usable.map(lightOf)) : lightOf(named);

  const corrections: ExposureCorrection[] = [];
  const untouchedIds: string[] = [];
  for (const shot of shots) {
    const meanRatio = ratio(anchorLight, lightOf(shot), Number.NaN);
    if (!Number.isFinite(meanRatio) || meanRatio <= MEASUREMENT_EPSILON) {
      untouchedIds.push(shot.id);
      continue;
    }
    const deviationStops = -Math.log2(meanRatio);
    if (Math.abs(deviationStops) <= EXPOSURE_OUTLIER_STOPS) {
      untouchedIds.push(shot.id);
      continue;
    }
    const clamp = clampToContract('exposure', ratio(Math.log2(meanRatio), EXPOSURE_RESPONSE, 0));
    const value = round(clamp.value);
    if (Math.abs(value) < NEGLIGIBLE_PARAMETER) {
      untouchedIds.push(shot.id);
      continue;
    }
    corrections.push({
      id: shot.id,
      params: { exposure: value },
      clamped: clamp.hitBound,
      clampedParameters: clamp.hitBound ? ['exposure'] : [],
      deviationStops: round(deviationStops),
    });
  }
  return {
    anchorLumaMean: ledgerLumaFromLight(anchorLight),
    ...(named === undefined ? {} : { anchorId: named.id }),
    corrections,
    untouchedIds,
  };
}

// ---------------------------------------------------------------------------
// Looks
// ---------------------------------------------------------------------------

export const LOOK_INTENTS = [
  'warmer',
  'cooler',
  'punchier',
  'flatter',
  'brighter',
  'darker',
  'cinematic',
  'clean',
] as const;
export type LookIntent = (typeof LOOK_INTENTS)[number];

export const LOOK_AMOUNTS = ['subtle', 'medium', 'strong'] as const;
export type LookAmount = (typeof LOOK_AMOUNTS)[number];

/**
 * How far each amount goes, as a multiplier on the medium step.
 *
 * One scalar rather than three tables so that `subtle < medium < strong` holds by
 * construction on every axis of every look, and cannot be broken by editing one
 * row. Additive deltas are multiplied by it; ratios are raised to it.
 */
const LOOK_AMOUNT_SCALE: Readonly<Record<LookAmount, number>> = {
  subtle: 0.5,
  medium: 1,
  strong: 1.75,
};

/**
 * A look, stated in FACT units before any parameter is involved.
 *
 * This is the whole point of the indirection: "warmer" is `+0.10` of measured
 * warmth, and the solver works out what temperature that costs on *this* footage.
 * Stating looks as parameter values instead would make "warmer" mean a different
 * amount of warmer on every clip, which is the behaviour VU3 exists to remove.
 */
interface LookDelta {
  /** Multiplies the mean light behind the luma fact, in stops. */
  readonly exposureStops?: number;
  /** Added to measured warmth, on the -1..1 scale. */
  readonly warmthDelta?: number;
  /** Multiplies the measured spread around the mean, and so `contrastIdx`. */
  readonly contrastRatio?: number;
  /** Multiplies measured `satMean`. */
  readonly satRatio?: number;
  /** Added to the light behind the measured p10 — a shadow lift the contrast ratio does not give. */
  readonly shadowLift?: number;
  /** Fraction of the cast removed: the greys' where the shot shows any. 1 is fully neutral. */
  readonly neutralize?: number;
}

/**
 * The medium step of each look.
 *
 * Two rules held throughout. Looks that touch both contrast and saturation move
 * saturation *further* than contrast, because contrast already scales chroma —
 * a punchier look whose satRatio merely matched its contrastRatio would come back
 * with a negative saturation, which is arithmetically true and editorially
 * absurd. And every number is a taste judgement about the fact scale, not a
 * measurement: they are the one part of this module the fit does not touch.
 */
const LOOK_DELTAS: Readonly<Record<LookIntent, LookDelta>> = {
  /** A visible push toward tungsten without moving the exposure. */
  warmer: { warmthDelta: 0.1 },
  cooler: { warmthDelta: -0.1 },
  /** More separation and more colour, with colour leading so the grade reads richer. */
  punchier: { contrastRatio: 1.15, satRatio: 1.25 },
  flatter: { contrastRatio: 1 / 1.15, satRatio: 1 / 1.25 },
  /** A third of a stop — the smallest step that reliably reads as a change. */
  brighter: { exposureStops: 0.35 },
  darker: { exposureStops: -0.35 },
  /**
   * Cool, lifted, restrained: the film convention is a slightly cool cast, blacks
   * that sit off the floor, and less saturation than the camera gave you.
   */
  cinematic: { warmthDelta: -0.05, satRatio: 0.9, contrastRatio: 1.1, shadowLift: 0.03 },
  /** Take the cast out and leave everything else where it is. */
  clean: { neutralize: 0.6 },
};

/**
 * Build the measurement the look asks for, so the same solver can hit it.
 *
 * The delta names one or two axes; every other fact is carried forward through
 * the transform the named axes *imply*, not held still. Exposure and contrast
 * both scale chroma in the renderer, so a "brighter" whose target warmth stayed
 * at the baseline number would be asking the solver to cool the shot back down —
 * a white-balance move nobody requested, inside a brightness look.
 */
function lookTarget(baseline: ColorMeasurement, delta: LookDelta, scale: number): ColorMeasurement {
  const gain = 2 ** ((delta.exposureStops ?? 0) * scale);
  const spread = (delta.contrastRatio ?? 1) ** scale;
  const satRatio = (delta.satRatio ?? 1) ** scale;
  /** What exposure and contrast between them do to every chroma reading. */
  const chromaCarry = gain * spread;
  /**
   * What the cast carries: saturation scales every pixel's chroma, so a punchier look
   * deepens the cast with it. Leaving it out asked the solver — which now discounts
   * saturation from the white-balance residual (#107) — to take a fifth of the cast
   * out of a "punchier", a white-balance move nobody requested.
   */
  const castCarry = chromaCarry * satRatio;
  const neutralize = Math.min(1, (delta.neutralize ?? 0) * scale);
  const keep = 1 - neutralize;

  // Deliberately unclamped. A strong brighten asks for a p90 above 1.0, which no
  // frame can hold; clamping the TARGET here would hand the solver a contrast and
  // white-balance residual that is an artefact of the clamp rather than of the
  // look, and it would come back as a temperature move inside a brightness
  // request. The renderer clips on its own, and the clamp report is where that
  // gets said.
  // Worked in light, which is what the renderer scales, and written back as facts.
  const baseMean = lightFromLedgerLuma(baseline.luma.mean);
  const meanLight = baseMean * gain;
  const spreadFromMean = (percentile: number): number =>
    (unclampedLightFromLedgerLuma(percentile) - baseMean) * gain * spread;
  const mean = ledgerLumaFromLight(meanLight);
  const p10 = ledgerLumaFromLight(
    meanLight + spreadFromMean(baseline.luma.p10) + (delta.shadowLift ?? 0) * scale,
  );
  const p90 = ledgerLumaFromLight(meanLight + spreadFromMean(baseline.luma.p90));

  const warmth = Math.max(
    -1,
    Math.min(1, finite(baseline.warmth) * castCarry * keep + (delta.warmthDelta ?? 0) * scale),
  );
  const gm = greenMagenta(baseline) * castCarry * keep;
  return {
    luma: { mean, p10, p90 },
    chroma: {
      ...chromaMeansOf(warmth, gm),
      satMean: Math.max(0, finite(baseline.chroma.satMean) * chromaCarry * satRatio),
    },
    warmth,
    contrastIdx: p90 - p10,
    // Only a look that takes a cast out aims at the greys. The others move or carry the whole
    // picture, and a reference without greys is solved on it.
    ...(delta.neutralize === undefined || baseline.neutrals === undefined
      ? {}
      : { neutrals: leanedBy(baseline.neutrals, (lean) => lean * keep) }),
  };
}

/** `neutrals` with every lean put through `warmth` and `greenMagenta`. */
function leanedBy(
  neutrals: readonly NeutralMeasurement[],
  warmth: (lean: number) => number,
  magenta: (lean: number) => number = warmth,
): readonly NeutralMeasurement[] {
  return neutrals.map((reading) => ({
    ...reading,
    warmth: warmth(reading.warmth),
    greenMagenta: magenta(reading.greenMagenta),
  }));
}

/**
 * The grade that gives `baseline` the named look, at the named strength.
 *
 * The look is expressed as a delta in fact units, converted into a synthetic
 * reference measurement, and then solved by {@link solveColorMatch} — so a look
 * and a match go through one inversion and cannot disagree about what a
 * parameter does. The consequence that matters: "warmer, medium" is the same
 * *measured* amount of warmer on dark footage and bright footage, and costs a
 * different `temperature` on each.
 *
 * @param intent - Which axis to move.
 * @param amount - How far, ordered `subtle < medium < strong` on every axis.
 * @param baseline - What the footage measures now.
 * @param options - Optional skin reading for the white-balance cap.
 * @returns The parameters, with the same clamping and skin-cap reporting as a match.
 */
export function solveLook(
  intent: LookIntent,
  amount: LookAmount,
  baseline: ColorMeasurement,
  options: ColorSolverOptions = {},
): ColorSolution {
  return solveColorMatch(baseline, lookReference(intent, amount, baseline), options);
}

/**
 * What `baseline` would measure with the named look on it: the reference {@link solveLook}
 * solves toward, and what a render of the look is judged against.
 */
export function lookReference(
  intent: LookIntent,
  amount: LookAmount,
  baseline: ColorMeasurement,
): ColorMeasurement {
  return lookTarget(baseline, LOOK_DELTAS[intent], LOOK_AMOUNT_SCALE[amount]);
}

/** What a grade can be aimed at. `cast` is warmth and green/magenta together. */
export type ColorAxis = 'brightness' | 'contrast' | 'saturation' | 'cast';

/** Every axis: what a match aims at. */
export const COLOR_AXES: readonly ColorAxis[] = ['brightness', 'contrast', 'saturation', 'cast'];

/**
 * The axes a look asks to move.
 *
 * The others follow from the renderer, so a render of the look is not judged on them:
 * correcting a "brighter" for the contrast its clipping cost gave back part of the brightness
 * the editor asked for.
 */
export function lookAxes(intent: LookIntent): readonly ColorAxis[] {
  const delta = LOOK_DELTAS[intent];
  const moved: Readonly<Record<ColorAxis, boolean>> = {
    brightness: delta.exposureStops !== undefined,
    contrast: delta.contrastRatio !== undefined,
    saturation: delta.satRatio !== undefined,
    cast: delta.warmthDelta !== undefined || delta.neutralize !== undefined,
  };
  return COLOR_AXES.filter((axis) => moved[axis]);
}

/** What `baseline` would measure `stops` brighter, before anything clips. */
export function measurementMovedByStops(
  baseline: ColorMeasurement,
  stops: number,
): ColorMeasurement {
  return lookTarget(baseline, { exposureStops: stops }, 1);
}

// ---------------------------------------------------------------------------
// The corrective pass
// ---------------------------------------------------------------------------

/** How far a measured render sits from what it was meant to measure. Zero is landed. */
export interface ColorMiss {
  /** Brightness, in stops. Negative is too dark. */
  readonly stops: number;
  /** Contrast, as a fraction of the wanted spread: `0.1` is 10% too much. */
  readonly contrast: number;
  /** Saturation, as a fraction of the wanted `satMean`. */
  readonly saturation: number;
  /** Measured warmth less the wanted warmth, on the -1..1 scale: of the greys where both show any. */
  readonly warmth: number;
  /** The green/magenta axis warmth discards; positive is too magenta. */
  readonly greenMagenta: number;
}

/**
 * A grade nearer than this to its target is not corrected. 0.03 of a stop is 2% of
 * brightness, which is inside what one 8-bit code moves on a dark shot.
 */
export const COLOR_LANDED_DISTANCE = 0.03;

/** The chroma shift weighed like one stop of light: the medium step of "warmer". */
const CHROMA_SHIFT_PER_STOP = 0.1;

/** Half a code of light: the least a measurement can resolve, and a floor for its ratios. */
const LIGHT_RESOLUTION = 0.5 / LEDGER_LUMA_SPAN;

/** `_SAT_FULL` in `analysis/shot_stats.py`: what `satMean` is normalised by. */
const LEDGER_SATURATION_SCALE = 181.02;

/**
 * The least part of `satMean` read as chroma that varies across the frame.
 *
 * Correlated planes leave almost nothing once the average cast is taken out, and a ratio of two
 * such remainders is noise. Measured over 42 real pairs, 0.2 to 0.5 all converge; 0.3 lands
 * saturation nearest (median miss 3% against 7% at 0.5).
 */
const MIN_VARYING_CHROMA_SHARE = 0.3;

/** One correction moves an aim by at most this factor either way. */
const MAX_AIM_STEP = 2;

const boundedStep = (factor: number): number =>
  Math.min(MAX_AIM_STEP, Math.max(1 / MAX_AIM_STEP, finite(factor, 1)));

/** `measured` against `wanted`. An axis outside `axes` was not aimed at and reads zero. */
export function colorMiss(
  measured: ColorMeasurement,
  wanted: ColorMeasurement,
  axes: readonly ColorAxis[] = COLOR_AXES,
): ColorMiss {
  const on = (axis: ColorAxis, miss: number): number => (axes.includes(axis) ? miss : 0);
  const light = (reading: ColorMeasurement): number =>
    Math.max(LIGHT_RESOLUTION, unclampedLightFromLedgerLuma(reading.luma.mean));
  const averageCast = (reading: ColorMeasurement): ColorLean => ({
    warmth: finite(reading.warmth),
    greenMagenta: greenMagenta(reading),
  });
  const [cast, wantedCast] = pairedGreys(measured, wanted) ?? [
    averageCast(measured),
    averageCast(wanted),
  ];
  return {
    stops: on('brightness', Math.log2(light(measured) / light(wanted))),
    contrast: on('contrast', ratio(finite(measured.contrastIdx), finite(wanted.contrastIdx)) - 1),
    saturation: on(
      'saturation',
      ratio(finite(measured.chroma.satMean), finite(wanted.chroma.satMean)) - 1,
    ),
    warmth: on('cast', cast.warmth - wantedCast.warmth),
    greenMagenta: on('cast', cast.greenMagenta - wantedCast.greenMagenta),
  };
}

/** One figure for a {@link ColorMiss}, in stops: what decides which of two renders is nearer. */
export function colorMissDistance(miss: ColorMiss): number {
  const inStops = (fraction: number): number =>
    Math.log2(Math.max(MEASUREMENT_EPSILON, 1 + fraction));
  return Math.hypot(
    miss.stops,
    inStops(miss.contrast),
    inStops(miss.saturation),
    miss.warmth / CHROMA_SHIFT_PER_STOP,
    miss.greenMagenta / CHROMA_SHIFT_PER_STOP,
  );
}

/**
 * The part of `satMean` that is not the frame's average cast.
 *
 * `satMean` averages the LENGTH of each pixel's chroma, so a cast adds to it as well as
 * saturation does, which is why white balance moves it by up to 3.8x (#153). The saturation
 * parameter answers for this part and white balance for the cast, so correcting each from its
 * own reading stops the two chasing one number.
 */
function varyingChroma(measurement: ColorMeasurement): number {
  const { uMean, vMean, satMean } = measurement.chroma;
  const cast = Math.hypot(
    finite(uMean, CHROMA_NEUTRAL) - CHROMA_NEUTRAL,
    finite(vMean, CHROMA_NEUTRAL) - CHROMA_NEUTRAL,
  );
  const total = finite(satMean);
  const varying = total ** 2 - (cast / LEDGER_SATURATION_SCALE) ** 2;
  return Math.sqrt(Math.max(varying, (MIN_VARYING_CHROMA_SHARE * total) ** 2));
}

/** A solve as it was made: what it read, what it aimed at, and the grade that came out. */
export interface ColorAttempt {
  readonly baseline: ColorMeasurement;
  readonly reference: ColorMeasurement;
  readonly solution: ColorSolution;
}

/**
 * The same match solved once more, aimed past its reference by as much as a render of the
 * first grade fell short.
 *
 * What the solver leaves out depends on the footage: clipping cost contrast anywhere from 1% to
 * 36%, and white balance's effect on `satMean` cannot be read from the stored means (#153). A
 * render of the graded shot has both in it. Re-solving from the same baseline, rather than
 * stacking a second grade, keeps every stage's clamp and the skin cap in force.
 *
 * Shadows and highlights keep their first values. They place the percentiles, and solving them
 * again undoes the brightness correction: over 42 real pairs the median brightness miss was
 * 0.11 stops with them free and 0.03 with them held.
 *
 * One step, not a loop. The caller renders the result and keeps whichever grade measured nearer.
 *
 * @param attempt - The first solve.
 * @param measured - What a render of that grade measures.
 * @param wanted - What it was meant to measure, in the same units and over the same frames.
 * @param options - The options the first solve was given.
 * @param axes - What the solve was aimed at; the other axes keep the aim they had. A solve made on
 *   greys has to be measured on greys, so `cast` belongs here only where the render still shows them.
 */
export function correctColorMatch(
  attempt: ColorAttempt,
  measured: ColorMeasurement,
  wanted: ColorMeasurement,
  options: ColorSolverOptions = {},
  axes: readonly ColorAxis[] = COLOR_AXES,
): ColorSolution {
  const { baseline, reference, solution } = attempt;
  const miss = colorMiss(measured, wanted, axes);
  const referenceLight = unclampedLightFromLedgerLuma(reference.luma.mean);
  const warmth = finite(reference.warmth) - miss.warmth;
  const gm = greenMagenta(reference) - miss.greenMagenta;
  const satStep = axes.includes('saturation')
    ? boundedStep(ratio(varyingChroma(wanted), varyingChroma(measured)))
    : 1;
  const solveAt = (saturationStep: number): ColorSolution =>
    solveStages(
      baseline,
      {
        luma: {
          ...reference.luma,
          mean: ledgerLumaFromLight(referenceLight * boundedStep(2 ** -miss.stops)),
        },
        chroma: {
          ...chromaMeansOf(warmth, gm),
          satMean: finite(reference.chroma.satMean) * saturationStep,
        },
        warmth,
        contrastIdx: finite(reference.contrastIdx) * boundedStep(ratio(1, 1 + miss.contrast)),
        ...(reference.neutrals === undefined
          ? {}
          : {
              neutrals: leanedBy(
                reference.neutrals,
                (lean) => lean - miss.warmth,
                (lean) => lean - miss.greenMagenta,
              ),
            }),
      },
      options,
      solution.params,
    );
  const corrected = solveAt(satStep);
  if (satStep >= 1 || castRanOut(solution) || !castRanOut(corrected)) return corrected;
  // Saturation scales the cast white balance puts in, so taking all of an overshoot out can
  // ask for more temperature than there is. A wrong cast shows sooner than extra colour, so
  // saturation comes down only as far as the cast stays in reach.
  let outOfReach = satStep;
  let inReach = 1;
  let nearest = solveAt(inReach);
  for (let step = 0; step < SATURATION_SEARCH_STEPS; step += 1) {
    const middle = (outOfReach + inReach) / 2;
    const attemptAtMiddle = solveAt(middle);
    if (castRanOut(attemptAtMiddle)) {
      outOfReach = middle;
    } else {
      inReach = middle;
      nearest = attemptAtMiddle;
    }
  }
  return nearest;
}

/** Halvings of the saturation step: eight place it within a quarter of a percent. */
const SATURATION_SEARCH_STEPS = 8;

/** White balance ran into the end of its range. */
const castRanOut = ({ clampedParameters }: ColorSolution): boolean =>
  clampedParameters.includes('temperature') || clampedParameters.includes('tint');

/**
 * An exposure move scaled by how much of it a render delivered.
 *
 * @param exposure - The stops the first grade asked for.
 * @param before - The shot without that grade.
 * @param measured - The shot with it.
 * @param wanted - The brightness it was meant to reach.
 */
export function correctExposure(
  exposure: number,
  before: ColorMeasurement,
  measured: ColorMeasurement,
  wanted: ColorMeasurement,
): ColorSolution {
  const delivered = colorMiss(measured, before).stops;
  const asked = colorMiss(wanted, before).stops;
  // A move that measured backwards or not at all says nothing about its own size.
  const step = delivered * asked > 0 ? boundedStep(asked / delivered) : MAX_AIM_STEP;
  const result = clampToContract('exposure', exposure * step);
  const grade = { ...zeroGrade(), exposure: result.value };
  return assemble(grade, result.hitBound ? ['exposure'] : [], false);
}
