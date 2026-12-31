/**
 * The page every installer link lands on (`/download/started?build=…`): which build it is for,
 * what to do with the file on that system, and the rule that one visit saves one file.
 */
import { buildHref, type BuildId, type LatestRelease, type ReleaseAsset } from './releases';
import type { DesktopPlatform } from './platform';

export const STARTED_PATH = '/download/started';

const BUILD_IDS = ['mac-arm64', 'mac-x64', 'windows-x64', 'linux-appimage', 'linux-deb'] as const satisfies readonly BuildId[];

/** The page that saves this build's installer and says what to do with it. */
export function startedPageHref(build: BuildId): string {
  return `${STARTED_PATH}?build=${build}`;
}

/**
 * Where an installer link goes: the started page when the release has the file, otherwise the
 * releases page, because a started page with nothing to start would be a dead end.
 */
export function downloadLink(release: LatestRelease | null, build: BuildId): string {
  return release?.builds[build] ? startedPageHref(build) : buildHref(release, build);
}

/** The build named in the query, or null for a missing or unknown one. */
export function parseBuildId(value: string | null): BuildId | null {
  return BUILD_IDS.find((id) => id === value) ?? null;
}

const PLATFORM_BUILD: Record<DesktopPlatform, BuildId> = {
  mac: 'mac-arm64',
  windows: 'windows-x64',
  linux: 'linux-appimage',
  other: 'mac-arm64',
};

export interface StartedDownload {
  /** The build whose steps are shown. */
  build: BuildId;
  /** The file to save, or null when there is nothing to save. */
  asset: ReleaseAsset | null;
}

/**
 * What the page is about. An unknown build still gets steps, the ones for the visitor's own
 * system, but no file: the page then points at the releases page instead of a broken link.
 */
export function resolveStarted(
  release: LatestRelease | null,
  requested: BuildId | null,
  platform: DesktopPlatform,
): StartedDownload {
  if (!requested) return { build: PLATFORM_BUILD[platform], asset: null };
  return { build: requested, asset: release?.builds[requested] ?? null };
}

/* ------------------------------------------------------------------ */
/* The steps                                                            */
/* ------------------------------------------------------------------ */

/** Running text with the few words the visitor has to find on screen, or type, picked out. */
export type RichText = readonly (string | { label: string } | { code: string })[];

export interface InstallStep {
  title: string;
  detail?: RichText;
  /** A shell command this step runs. */
  command?: string;
}

export type InstallSteps = readonly [InstallStep, InstallStep, InstallStep];

const MAC_STEPS: InstallSteps = [
  { title: 'Open your Downloads', detail: ['Double-click the file once it has finished saving.'] },
  { title: 'Drag FramePilot to Applications', detail: ['Both are in the window that opens.'] },
  {
    title: 'Open it',
    detail: [
      'The first time, macOS asks once because the app is not notarized yet: System Settings, Privacy & Security, ',
      { label: 'Open Anyway' },
      '.',
    ],
  },
];

const WINDOWS_STEPS: InstallSteps = [
  { title: 'Open your Downloads', detail: ['Run the installer once it has finished saving.'] },
  {
    title: 'Let it past SmartScreen',
    detail: [
      'If Windows stops the installer, choose ',
      { label: 'More info' },
      ', then ',
      { label: 'Run anyway' },
      '. The app is not code-signed yet.',
    ],
  },
  { title: 'Click through setup', detail: ['FramePilot opens when it finishes.'] },
];

const OPEN_TERMINAL: InstallStep = {
  title: 'Open a terminal in Downloads',
  detail: ['Once the file has finished saving.'],
  command: 'cd ~/Downloads',
};

/* With no file to name, the shell can still find it: both patterns match any version. */
const ANY_APPIMAGE = 'FramePilot-*.AppImage';
const ANY_DEB = 'framepilot_*_amd64.deb';

function appImageSteps(fileName = ANY_APPIMAGE): InstallSteps {
  return [
    OPEN_TERMINAL,
    { title: 'Make the file runnable', command: `chmod +x ${fileName}` },
    {
      title: 'Run it',
      command: `./${fileName}`,
      detail: ['It needs FUSE 2. On Ubuntu 24.04 and later, first run ', { code: 'sudo apt install libfuse2t64' }, '.'],
    },
  ];
}

function debSteps(fileName = ANY_DEB): InstallSteps {
  return [
    OPEN_TERMINAL,
    { title: 'Install the package', command: `sudo apt install ./${fileName}` },
    { title: 'Open FramePilot', detail: ['It is in your applications menu.'] },
  ];
}

/** The three steps from the saved file to an open app, for one build. */
export function installSteps(build: BuildId, fileName?: string): InstallSteps {
  switch (build) {
    case 'mac-arm64':
    case 'mac-x64':
      return MAC_STEPS;
    case 'windows-x64':
      return WINDOWS_STEPS;
    case 'linux-appimage':
      return appImageSteps(fileName);
    case 'linux-deb':
      return debSteps(fileName);
  }
}

const FILE_NAME_TAIL = 10;

/**
 * Splits a file name so a narrow line can cut its middle and keep what tells files apart: the
 * product at the start, the architecture and type at the end.
 */
export function splitFileName(name: string): { head: string; tail: string } {
  const cut = Math.max(0, name.length - FILE_NAME_TAIL);
  return { head: name.slice(0, cut), tail: name.slice(cut) };
}

/* ------------------------------------------------------------------ */
/* One visit, one file                                                  */
/* ------------------------------------------------------------------ */

const STARTED_MARK = 'framepilotDownload';

type HistoryEntry = Pick<History, 'state' | 'replaceState'>;

/**
 * Claims this history entry's one automatic download.
 *
 * WHY the history entry holds the mark: it survives exactly what must not save the file again
 * (React's double effect in development, a refresh, Back and Forward), while a new click makes a
 * new entry and is allowed to.
 *
 * @returns true the first time for this entry and build, false after that
 */
export function claimDownload(history: HistoryEntry, build: BuildId): boolean {
  const state: Record<string, unknown> = history.state && typeof history.state === 'object' ? history.state : {};
  if (state[STARTED_MARK] === build) return false;
  // Keeps the router's own state, which lives in the same object.
  history.replaceState({ ...state, [STARTED_MARK]: build }, '');
  return true;
}
