/**
 * Generate the TS↔Python frame-grid parity fixture (ADR 0146).
 *
 * The TypeScript side OWNS the grid; the Python render engine asserts it. A fixture
 * generated from the TS implementation and read by a Python test is what keeps "asserts"
 * from quietly becoming "re-implements, slightly differently" — the failure mode where a
 * preview and an export disagree about which frame a cut is on.
 *
 * Same pattern as `generate-tool-parity-fixture.mjs`: the fixture is a build artefact, so
 * a change to the grid that anyone forgets to mirror fails the Python suite rather than
 * shipping.
 *
 * Usage: node scripts/generate-frame-grid-parity.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { rationalFrameRate, secondsToFrame, frameToSeconds, snapSecondsToFrame, sourceFrameIndex } =
  await import(pathToFileURL(join(HERE, '..', 'dist', 'frame-grid.js')).href);

/** Every rate the product plausibly meets, NTSC pull-downs included. */
const RATES = [23.976, 24, 25, 29.97, 30, 47.952, 50, 59.94, 60, 120];

/**
 * Times chosen to hit the cases that actually break: exact frames, values a hair either
 * side of a frame, the .5 tie, and a long timeline where a float rate would have drifted.
 */
const TIMES = [
  0, 0.0001, 0.5, 1, 1.5, 12.3874, 12.5, 21.87, 59.999, 60, 61.041_666_666, 600, 3600.5,
  14_399.9999,
];

/** Source frames whose start is asked for as people and the assistant write it, and either side. */
const SOURCE_FRAMES = [0, 1, 1684, 9335, 17_620];
const SOURCE_OFFSETS = [0, -0.0005, 0.0005, -0.0009, -0.0011, -0.004];
const atThreeDecimals = (seconds) => Math.round(seconds * 1000) / 1000;

/** A phone's uneven frames, with one that lasts a millisecond and a half. */
const UNEVEN_FRAME_TIMES = [0, 0.02, 0.06, 0.0615, 0.14, 0.24];

const out = {
  generatedBy: 'packages/editor-core/scripts/generate-frame-grid-parity.mjs',
  rule: 'nearest frame, ties away from zero; rational frame rates',
  rates: RATES.map((fps) => {
    const rate = rationalFrameRate(fps);
    return {
      fps,
      numerator: rate.numerator,
      denominator: rate.denominator,
      samples: TIMES.map((seconds) => ({
        seconds,
        frame: secondsToFrame(seconds, fps),
        snapped: snapSecondsToFrame(seconds, fps),
      })),
      frameRoundTrip: [0, 1, 2, 47, 1000, 100_000].map((frame) => ({
        frame,
        seconds: frameToSeconds(frame, fps),
      })),
      sourceFrames: SOURCE_FRAMES.flatMap((asked) => {
        const start = (asked * rate.denominator) / rate.numerator;
        return [atThreeDecimals(start), ...SOURCE_OFFSETS.map((offset) => start + offset)];
      })
        .filter((seconds) => seconds >= 0)
        .map((seconds) => ({
          seconds,
          frame: sourceFrameIndex(seconds, rate.numerator / rate.denominator),
        })),
    };
  }),
  unevenSource: {
    frameTimes: UNEVEN_FRAME_TIMES,
    samples: [-1, 0, 0.0195, 0.0185, 0.0596, 0.0603, 0.0609, 0.0614, 0.1391, 0.2, 9].map(
      (seconds) => ({ seconds, frame: sourceFrameIndex(seconds, null, UNEVEN_FRAME_TIMES) }),
    ),
  },
};

const target = join(HERE, '..', '..', '..', 'engine', 'python', 'tests', 'fixtures');
mkdirSync(target, { recursive: true });
const path = join(target, 'frame_grid_parity.json');
writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
console.log(`generate-frame-grid-parity: ${RATES.length} rate(s) → ${path}`);
