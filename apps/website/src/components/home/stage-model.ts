/**
 * The hero editor's model: one recording, three things you can ask for, and
 * where every clip sits afterwards. Pure, so the geometry is unit-tested and
 * the component only draws.
 */

export interface StageState {
  /** Dead air removed. */
  cut: boolean;
  captions: boolean;
  /** Trimmed and reframed to a vertical short. */
  short: boolean;
}

export const EMPTY_STAGE: StageState = { cut: false, captions: false, short: false };

export type PromptId = 'cut' | 'captions' | 'short' | 'undo';

export interface StagePrompt {
  id: PromptId;
  text: string;
  /** The plan the agent shows while it works, one step per line. */
  plan: string[];
  /** What it reports having done, in the app's own words. */
  ops: string[];
  /** The run footer's summary of the change. */
  change: string;
  /** The grease-pencil remark once it lands. */
  note: string;
}

export const PROMPTS: StagePrompt[] = [
  {
    id: 'cut',
    text: 'cut the dead air',
    plan: ['Finding silence on A1', 'Deleting 3 ranges on V1'],
    ops: ['Deleted range V1 · 4.2s to 6.0s', 'Deleted range V1 · 11.0s to 13.4s', 'Deleted range V1 · 18.5s to 20.4s'],
    change: 'Deleted ranges',
    note: '6.1s of nothing. gone.',
  },
  {
    id: 'captions',
    text: 'add captions',
    plan: ['Transcribing A1', 'Adding captions to C1'],
    ops: ['Transcribed A1 · 41 words', 'Added 9 captions to C1'],
    change: 'Added captions',
    note: 'word-timed. still editable.',
  },
  {
    id: 'short',
    text: 'make it a vertical short',
    plan: ['Finding the strongest 10s', 'Reframing to 9:16'],
    ops: ['Kept the strongest 10s', 'Changed the frame to 9:16'],
    change: 'Reframed',
    note: 'ready to post.',
  },
  {
    id: 'undo',
    text: 'undo all of that',
    plan: ['Reverting 3 runs'],
    ops: ['Reverted 3 runs'],
    change: 'Undid runs',
    note: 'one undo. all back.',
  },
];

export function applyPrompt(state: StageState, id: PromptId): StageState {
  switch (id) {
    case 'cut':
      return { ...state, cut: true };
    case 'captions':
      return { ...state, captions: true };
    case 'short':
      return { ...state, cut: true, short: true };
    case 'undo':
      return EMPTY_STAGE;
  }
}

/** Source pieces of the recording, in seconds. `speech: false` is dead air. */
export interface Piece {
  id: string;
  start: number;
  end: number;
  speech: boolean;
  /** Kept when the edit is cut down to a short. */
  inShort: boolean;
}

export const PIECES: Piece[] = [
  { id: 's1', start: 0, end: 4.2, speech: true, inShort: false },
  { id: 'g1', start: 4.2, end: 6.0, speech: false, inShort: false },
  { id: 's2', start: 6.0, end: 11.0, speech: true, inShort: true },
  { id: 'g2', start: 11.0, end: 13.4, speech: false, inShort: false },
  { id: 's3', start: 13.4, end: 18.5, speech: true, inShort: true },
  { id: 'g3', start: 18.5, end: 20.4, speech: false, inShort: false },
  { id: 's4', start: 20.4, end: 24, speech: true, inShort: false },
];

export const SOURCE_SECONDS = 24;

export interface PlacedPiece extends Piece {
  /** Timeline position in seconds after the edit. */
  at: number;
  /** Visible length in seconds; zero once removed. */
  length: number;
  visible: boolean;
}

function isVisible(piece: Piece, state: StageState): boolean {
  if (state.short) return piece.inShort;
  if (!piece.speech) return !state.cut;
  return true;
}

/** Ripple layout: removed pieces collapse and everything after closes up. */
export function placePieces(state: StageState): PlacedPiece[] {
  let cursor = 0;
  return PIECES.map((piece) => {
    const visible = isVisible(piece, state);
    const length = visible ? piece.end - piece.start : 0;
    const placed = { ...piece, at: cursor, length, visible };
    cursor += length;
    return placed;
  });
}

export function totalSeconds(state: StageState): number {
  return placePieces(state).reduce((sum, piece) => sum + piece.length, 0);
}

/** Caption cues, positioned relative to the speech piece they belong to. */
export interface Cue {
  id: string;
  piece: string;
  offset: number;
  length: number;
  text: string;
}

export const CUES: Cue[] = [
  { id: 'c1', piece: 's1', offset: 0.2, length: 1.7, text: 'okay so' },
  { id: 'c2', piece: 's1', offset: 2.1, length: 1.9, text: 'quick update' },
  { id: 'c3', piece: 's2', offset: 0.2, length: 1.4, text: 'we shipped' },
  { id: 'c4', piece: 's2', offset: 1.8, length: 1.5, text: 'the new' },
  { id: 'c5', piece: 's2', offset: 3.5, length: 1.3, text: 'timeline' },
  { id: 'c6', piece: 's3', offset: 0.3, length: 2.1, text: 'and it cuts' },
  { id: 'c7', piece: 's3', offset: 2.6, length: 2.2, text: 'itself' },
  { id: 'c8', piece: 's4', offset: 0.2, length: 1.5, text: 'try it' },
  { id: 'c9', piece: 's4', offset: 1.9, length: 1.5, text: 'today' },
];

export interface PlacedCue extends Cue {
  at: number;
  visible: boolean;
}

export function placeCues(state: StageState): PlacedCue[] {
  const pieces = new Map(placePieces(state).map((piece) => [piece.id, piece]));
  return CUES.map((cue) => {
    const piece = pieces.get(cue.piece);
    const visible = state.captions && Boolean(piece?.visible);
    return { ...cue, at: (piece?.at ?? 0) + cue.offset, visible };
  });
}

/** The cue under the playhead, if any. */
export function cueAt(state: StageState, seconds: number): PlacedCue | null {
  return (
    placeCues(state).find((cue) => cue.visible && seconds >= cue.at && seconds < cue.at + cue.length) ?? null
  );
}

/** `7.5` → `00:00:07:12` at 24 fps. */
export function timecode(seconds: number, fps = 24): string {
  const whole = Math.floor(seconds);
  const frames = Math.floor((seconds - whole) * fps);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `00:${pad(Math.floor(whole / 60))}:${pad(whole % 60)}:${pad(frames)}`;
}

/** Deterministic waveform heights (0..1) so server and client draw the same bars. */
export function waveform(seed: number, count: number, speech: boolean): number[] {
  let value = seed * 9301 + 49297;
  const next = () => {
    value = (value * 9301 + 49297) % 233280;
    return value / 233280;
  };
  return Array.from({ length: count }, (_, index) => {
    if (!speech) return 0.04 + next() * 0.05;
    const envelope = 0.55 + 0.45 * Math.sin((index / count) * Math.PI * 3 + seed);
    return Math.max(0.12, Math.min(1, (0.25 + next() * 0.75) * envelope));
  });
}
