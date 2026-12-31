/**
 * A pretend update for development, so the update UI can be seen without a release:
 * `FRAMEPILOT_UPDATE_SIMULATE=<scenario>:<version>`. Never used in a packaged app.
 *
 * - `available:0.9.9` — offered, downloads with progress, "restarts" into an applied result.
 * - `manual:0.9.9` — offered, but this copy cannot install it (the release page is the way).
 * - `download-error:0.9.9` — offered, and every download fails part way.
 */
import type { UpdateBackend } from './update-backend.js';
import { UPDATE_MESSAGES, UpdateError } from './update-error.js';
import { isReleaseVersion } from './version.js';

/** The variable that turns the simulation on. */
export const UPDATE_SIMULATE_ENV = 'FRAMEPILOT_UPDATE_SIMULATE';

const SCENARIOS = ['available', 'manual', 'download-error'] as const;
type Scenario = (typeof SCENARIOS)[number];

/** A parsed simulation request. */
export interface UpdateSimulation {
  readonly scenario: Scenario;
  readonly version: string;
}

const CHECK_MS = 800;
const STEP_MS = 100;
const STEPS = 60;
const FAILING_STEP = 20;
const TOTAL_BYTES = 425_000_000;

/** Read {@link UPDATE_SIMULATE_ENV}; null when unset, malformed, or the app is packaged. */
export function readUpdateSimulation(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): UpdateSimulation | null {
  const value = env[UPDATE_SIMULATE_ENV];
  if (isPackaged || value === undefined) return null;
  const separator = value.indexOf(':');
  const scenario = SCENARIOS.find((name) => name === value.slice(0, separator));
  const version = value.slice(separator + 1);
  return scenario !== undefined && isReleaseVersion(version) ? { scenario, version } : null;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The backend that pretends. It touches neither the network nor the disk. */
export function createSimulatedBackend({ scenario, version }: UpdateSimulation): UpdateBackend {
  return {
    findNewerVersion: () => wait(CHECK_MS).then(() => version),
    restoreDownloaded: () => Promise.resolve(null),
    async download(_version, onProgress) {
      for (let step = 1; step <= STEPS; step += 1) {
        await wait(STEP_MS);
        if (scenario === 'download-error' && step === FAILING_STEP) {
          throw new UpdateError(UPDATE_MESSAGES.download, 'Simulated failure');
        }
        onProgress({
          percent: (step / STEPS) * 100,
          transferredBytes: Math.round((step / STEPS) * TOTAL_BYTES),
          totalBytes: TOTAL_BYTES,
          bytesPerSecond: Math.round(TOTAL_BYTES / ((STEPS * STEP_MS) / 1000)),
        });
      }
    },
    assertInstallable: () => wait(CHECK_MS),
    planBackup: () => null,
    install: () => undefined,
    removeBackup: () => Promise.resolve(),
    discardDownloaded: () => Promise.resolve(),
  };
}
