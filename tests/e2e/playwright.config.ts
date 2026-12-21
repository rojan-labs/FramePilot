import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright config for FramePilot E2E tests.
 *
 * Covers the PRD §16.1 critical flows that are reachable in the browser build of
 * `apps/web-editor`: create/load project → transcript → captions → trim/split →
 * timeline gestures → AI edit → review diff → apply → undo/redo → transport.
 * Real export/render is desktop-only (Electron + Python engine) and intentionally
 * out of scope here — see specs/preview-export-validate.spec.ts for the rationale.
 *
 * Reports are written under the repo-level `reports/e2e` tree so CI can upload
 * a single artifacts directory.
 *
 * Determinism guarantees (PRD §16, e2e-testing SKILL):
 *  - The web build runs fully in-browser with the offline **mock** AI provider
 *    (no network, no Electron, no Python engine).
 *  - `reducedMotion: 'reduce'` disables the app's CSS animations (the app honours
 *    `prefers-reduced-motion`) so screenshots and timing are stable.
 *  - A pinned 1280x800 viewport keeps visual baselines reproducible.
 */
/** Serve the production bundle instead of the dev server (see `webServer`). */
const SERVE_BUILD = process.env.FRAMEPILOT_E2E_SERVE === 'build';

export default defineConfig({
  testDir: './specs',
  // Keep the per-test artifacts dir OUTSIDE the HTML report dir; the HTML
  // reporter clears its own folder on each run, which would otherwise wipe these.
  outputDir: '../../reports/e2e-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Spread rather than `workers: undefined`: the config type is checked with
  // exactOptionalPropertyTypes, where an explicit undefined is NOT the same as an
  // absent key — and absent is what makes Playwright pick its own default
  // locally. Pre-existing type error, fixed here.
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: [
    ['list'],
    ['html', { outputFolder: '../../reports/e2e', open: 'never' }],
    ['json', { outputFile: '../../reports/e2e/results.json' }],
  ],
  // Perceptual tolerance for golden screenshots: a couple of anti-aliased pixels
  // may differ across machines; structural changes still fail the diff. Visual
  // baselines are environment-sensitive — regenerate with `--update-snapshots`.
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: 'disabled' },
  },
  use: {
    baseURL: process.env.FRAMEPILOT_WEB_URL ?? 'http://127.0.0.1:5173',
    viewport: { width: 1280, height: 800 },
    // Passed through contextOptions: this Playwright version's `UseOptions` type
    // does not declare `reducedMotion` at the top level, so declaring it there
    // was a type error while still working at runtime. Same effect, typed.
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore:
        /(preview-(spike|webcodecs-p[0-9]+|parity-oracle|scale-perf)|mask-key-parity|(masking|elements)-e2e-[a-z0-9-]+)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    // P0 WebCodecs feasibility spike (plan PREVIEW-WEBCODECS-COMPOSITOR.md).
    // Separate project because:
    //  - `channel: 'chrome'` uses real Google Chrome, not Playwright's bundled
    //    open-codecs Chromium — the bundled build has no H.264/AAC decode, so
    //    VideoDecoder.isConfigSupported would report the real proxy codec
    //    unsupported and the spike would "fail feasibility" falsely.
    //  - The autoplay-policy/background-throttling launch args below are
    //    spike-specific and would be an odd default for the main app suite.
    //  - The spec runs its gates as one serial describe block (see the spec
    //    file) rather than relying on a per-project worker cap — parallel
    //    workers would share one GPU process, which would make the
    //    decode-latency gates measure GPU contention instead of themselves.
    {
      name: 'preview-spike',
      testMatch: /preview-(spike|webcodecs-p[0-9]+)\.spec\.ts/,
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: {
          args: [
            '--autoplay-policy=no-user-gesture-required',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
          ],
        },
      },
    },
    // PX4 preview/export pixel parity oracle (plan/background-removal-ai/09-PREVIEW-EXPORT-PARITY.md).
    // Real Google Chrome for the same reason as `preview-spike` (H.264 WebCodecs decode). GPU
    // where available; on a GPU-less CI runner Chrome falls back to SwiftShader (CPU GL), which
    // newer Chrome only allows with `--enable-unsafe-swiftshader`. The thresholds are the same
    // either way. Needs `pnpm px4:frames` first (engine frames + synthetic media).
    // CI ONLY: do not run this project locally except for ONE --grep'd case (spec header).
    {
      name: 'preview-parity',
      testMatch: /preview-parity-oracle\.spec\.ts/,
      fullyParallel: false,
      // Memory bound: one browser, one page, one case at a time (see the spec header).
      workers: 1,
      // Deterministic by construction; a retry would re-render a whole case to hide a flake.
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: {
          args: [
            '--autoplay-policy=no-user-gesture-required',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--enable-unsafe-swiftshader',
          ],
        },
      },
    },
    // PX5 performance evidence on the Scale row (plan/background-removal-ai/PX5-BUDGETS.md). Real
    // Chrome for H.264 WebCodecs decode; SwiftShader allowed so CI can run the invariants. The
    // spec skips itself unless FRAMEPILOT_RUN_PERF=1 and needs `pnpm px5:fixture` first.
    // Workstations: ONE --grep'd variant at a time, under the footprint watchdog (spec header).
    {
      name: 'preview-perf',
      testMatch: /preview-scale-perf\.spec\.ts/,
      fullyParallel: false,
      workers: 1,
      // A retry would average a slow run away; the numbers are the point.
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        // The shared `video: retain-on-failure` records every run and only then discards it;
        // a screen recorder next to the thing being timed is part of the measurement.
        video: 'off',
        trace: 'off',
        launchOptions: {
          args: [
            '--autoplay-policy=no-user-gesture-required',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--enable-unsafe-swiftshader',
          ],
        },
      },
    },
    // Masking end to end (plan/background-removal-ai/07, E2E.1-E2E.8): the real editor in desktop
    // mode against the real desktop host modules and the engine (`specs/masking/fake-desktop.ts`
    // says what is simulated). Real Chrome for H.264 WebCodecs decode, SwiftShader allowed, as the
    // parity oracle. Needs uv + the engine, ffmpeg and a sidecar at MASKING_E2E_SIDECAR_URL, so it
    // runs in its own CI job (`masking-e2e`), never in the smoke project.
    // CI ONLY: do not run it on a workstation (the memory rule in AGENTS.md; each test renders).
    {
      name: 'masking-e2e',
      testMatch: /masking-e2e-[a-z0-9-]+\.spec\.ts/,
      fullyParallel: false,
      workers: 1,
      // Deterministic by construction: a retry would only hide a flake the report should show.
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: {
          args: [
            '--autoplay-policy=no-user-gesture-required',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--enable-unsafe-swiftshader',
          ],
        },
      },
    },
    // Elements end to end (plan/elements EL4a): the same fake desktop and real sidecar as
    // masking-e2e, for shapes and stickers. CI ONLY, in its own job (`elements-e2e`).
    {
      name: 'elements-e2e',
      testMatch: /elements-e2e-[a-z0-9-]+\.spec\.ts/,
      fullyParallel: false,
      workers: 1,
      // Deterministic by construction: a retry would only hide a flake the report should show.
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: {
          args: [
            '--autoplay-policy=no-user-gesture-required',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
            '--enable-unsafe-swiftshader',
          ],
        },
      },
    },
    // MK6.3 key gate (plan/background-removal-ai/06-PRECISION-AND-EVAL.md): the shipped key
    // shader on a real GPU, measured against the engine's colour charts. A project of its own
    // because it needs WebGL2 with float render targets, and a GPU-less runner only provides
    // them through SwiftShader, which newer Chromium admits only with the flag below. The spec
    // FAILS rather than skips without them: a gate that quietly disappears is not a gate.
    // It needs no page of its own (it renders into a canvas on `about:blank`), so it is fast
    // and safe to run next to the smoke suite.
    {
      name: 'mask-key-parity',
      testMatch: /mask-key-parity\.spec\.ts/,
      // Deterministic by construction; a retry would only hide a driver flake.
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: ['--enable-unsafe-swiftshader'] },
      },
    },
  ],

  // Vite binds to IPv6 `localhost` (::1) by default, so we pin it to the IPv4
  // loopback that `baseURL` uses. `reuseExistingServer` lets a dev server already
  // running locally be reused; CI always starts a fresh one.
  //
  // FRAMEPILOT_E2E_SERVE=build builds the editor and serves the production bundle instead of
  // the dev server. A spec that gates interaction time needs it: React 19's development build
  // captures a stack for every element it creates, so a shape click measured 183 ms on the dev
  // server and 14 ms built, and a mask drag's handler work 19 ms against 1.5 ms. The budgets
  // describe what the desktop app (a built bundle) does. Mask tools are on in the build, as
  // they are on the dev server, so the masking specs find their tab.
  webServer: SERVE_BUILD
    ? {
        command:
          'pnpm --filter @framepilot/web-editor build && ' +
          'pnpm --filter @framepilot/web-editor preview --host 127.0.0.1 --port 5173 --strictPort',
        env: { VITE_FRAMEPILOT_MASK_TOOLS: 'on' },
        url: 'http://127.0.0.1:5173',
        reuseExistingServer: !process.env.CI,
        timeout: 300_000,
      }
    : {
        command: 'pnpm --filter @framepilot/web-editor dev --host 127.0.0.1',
        url: 'http://127.0.0.1:5173',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
