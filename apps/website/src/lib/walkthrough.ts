/**
 * The install walkthrough as data: a list of beats, each saying what is on the drawn desktop and
 * where the pointer is. The component only turns the current beat into transitions, so jumping to a
 * step, looping and standing still are all "show another beat".
 */
import type { BuildId } from './releases';

export type StepIndex = 0 | 1 | 2;
export type WalkthroughKind = 'mac' | 'windows' | 'appimage' | 'deb';

/** Everything that can be on the drawn desktop, besides the browser behind it. */
export type Prop =
  | 'popover'
  | 'disk'
  | 'carried'
  | 'dropped'
  | 'settings'
  | 'smartscreen'
  | 'details'
  | 'setup'
  | 'installing'
  | 'terminal'
  | 'line1'
  | 'line2'
  | 'line3'
  | 'app';

export interface Beat {
  id: string;
  step: StepIndex;
  /** How long the beat lasts, its own movement included. */
  ms: number;
  show: readonly Prop[];
  /** The pointer's tip in design units; none hides the pointer. */
  at?: readonly [x: number, y: number];
  pressed?: boolean;
  /** The beat that explains its step on its own, for anyone who asked for less motion. */
  still?: boolean;
}

/** Where the drag lets go, relative to where the app icon sits in the disk window. */
export const DRAG = { x: 124, y: -4 } as const;

const PRESS_MS = 150;

const MAC: readonly Beat[] = [
  { id: 'rest', step: 0, ms: 700, show: [], at: [214, 330] },
  { id: 'to-downloads', step: 0, ms: 660, show: [], at: [281, 91] },
  { id: 'press-downloads', step: 0, ms: PRESS_MS, show: [], at: [281, 91], pressed: true },
  { id: 'popover', step: 0, ms: 1100, show: ['popover'], at: [281, 91], still: true },
  { id: 'to-file', step: 0, ms: 700, show: ['popover'], at: [362, 158] },
  { id: 'press-file', step: 0, ms: PRESS_MS, show: ['popover'], at: [362, 158], pressed: true },
  { id: 'release-file', step: 0, ms: 110, show: ['popover'], at: [362, 158] },
  { id: 'press-file-again', step: 0, ms: PRESS_MS, show: ['popover'], at: [362, 158], pressed: true },
  { id: 'disk', step: 1, ms: 1000, show: ['disk'], at: [362, 158] },
  { id: 'to-icon', step: 1, ms: 700, show: ['disk'], at: [192, 326] },
  { id: 'grab', step: 1, ms: 240, show: ['disk', 'carried'], at: [192, 326], pressed: true },
  { id: 'drag', step: 1, ms: 1000, show: ['disk', 'carried', 'dropped'], at: [192 + DRAG.x, 326 + DRAG.y], pressed: true, still: true },
  { id: 'drop', step: 1, ms: 800, show: ['disk', 'dropped'], at: [192 + DRAG.x, 326 + DRAG.y] },
  { id: 'blocked', step: 2, ms: 1500, show: ['settings'], at: [330, 400] },
  { id: 'to-open', step: 2, ms: 760, show: ['settings'], at: [389, 355], still: true },
  { id: 'press-open', step: 2, ms: PRESS_MS, show: ['settings'], at: [389, 355], pressed: true },
  { id: 'app', step: 2, ms: 2800, show: ['app'], at: [404, 268] },
];

const WINDOWS: readonly Beat[] = [
  { id: 'rest', step: 0, ms: 700, show: [], at: [214, 330] },
  { id: 'to-downloads', step: 0, ms: 660, show: [], at: [281, 118] },
  { id: 'press-downloads', step: 0, ms: PRESS_MS, show: [], at: [281, 118], pressed: true },
  { id: 'popover', step: 0, ms: 1100, show: ['popover'], at: [281, 118], still: true },
  { id: 'to-file', step: 0, ms: 700, show: ['popover'], at: [362, 214] },
  { id: 'press-file', step: 0, ms: PRESS_MS, show: ['popover'], at: [362, 214], pressed: true },
  { id: 'smartscreen', step: 1, ms: 1500, show: ['smartscreen'], at: [362, 214] },
  { id: 'to-more-info', step: 1, ms: 700, show: ['smartscreen'], at: [152, 314] },
  { id: 'press-more-info', step: 1, ms: PRESS_MS, show: ['smartscreen'], at: [152, 314], pressed: true },
  { id: 'details', step: 1, ms: 900, show: ['smartscreen', 'details'], at: [152, 314] },
  { id: 'to-run', step: 1, ms: 700, show: ['smartscreen', 'details'], at: [301, 397], still: true },
  { id: 'press-run', step: 1, ms: PRESS_MS, show: ['smartscreen', 'details'], at: [301, 397], pressed: true },
  { id: 'setup', step: 2, ms: 500, show: ['setup'], at: [330, 420] },
  { id: 'installing', step: 2, ms: 1700, show: ['setup', 'installing'], at: [330, 420] },
  { id: 'app', step: 2, ms: 2800, show: ['app'], at: [404, 268], still: true },
];

const APPIMAGE: readonly Beat[] = [
  { id: 'terminal', step: 0, ms: 900, show: ['terminal'] },
  { id: 'cd', step: 0, ms: 1300, show: ['terminal', 'line1'], still: true },
  { id: 'chmod', step: 1, ms: 2000, show: ['terminal', 'line1', 'line2'], still: true },
  { id: 'run', step: 2, ms: 1700, show: ['terminal', 'line1', 'line2', 'line3'] },
  { id: 'app', step: 2, ms: 2800, show: ['app'], still: true },
];

const DEB: readonly Beat[] = [
  { id: 'terminal', step: 0, ms: 900, show: ['terminal'] },
  { id: 'cd', step: 0, ms: 1300, show: ['terminal', 'line1'], still: true },
  { id: 'install', step: 1, ms: 1900, show: ['terminal', 'line1', 'line2'] },
  { id: 'installed', step: 1, ms: 1500, show: ['terminal', 'line1', 'line2', 'line3'], still: true },
  { id: 'app', step: 2, ms: 2800, show: ['app'], still: true },
];

const BEATS: Record<WalkthroughKind, readonly Beat[]> = { mac: MAC, windows: WINDOWS, appimage: APPIMAGE, deb: DEB };

const KINDS: Record<BuildId, WalkthroughKind> = {
  'mac-arm64': 'mac',
  'mac-x64': 'mac',
  'windows-x64': 'windows',
  'linux-appimage': 'appimage',
  'linux-deb': 'deb',
};

export function walkthroughKind(build: BuildId): WalkthroughKind {
  return KINDS[build];
}

export function walkthroughBeats(kind: WalkthroughKind): readonly Beat[] {
  return BEATS[kind];
}

/** Where a step begins when it is chosen by hand. */
export function firstBeatOf(beats: readonly Beat[], step: StepIndex): number {
  return beats.findIndex((beat) => beat.step === step);
}

/** The one beat that shows a step without motion. */
export function stillBeatOf(beats: readonly Beat[], step: StepIndex): number {
  return beats.findIndex((beat) => beat.step === step && beat.still);
}

export function nextBeat(beats: readonly Beat[], index: number): number {
  return (index + 1) % beats.length;
}
