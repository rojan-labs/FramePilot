/**
 * Setup nudges: one short line above the composer when the editor's current setup is
 * working against what the user is trying to do.
 *
 * Each nudge is read from state the sidebar already holds (the AI config, the mode, the
 * project), never from the text of a request: the model reads requests (ADR 0196), and a
 * keyword guess here would misfire the same way the deleted routers did. At most one
 * nudge shows at a time, highest priority first, and a dismissed nudge stays dismissed.
 */
import type { AiProviderName } from '@framepilot/shared-types';

/** Every nudge the sidebar can show. The id is also its dismissal key. */
export type NudgeId = 'offline-mock' | 'chat-without-transcript' | 'twelvelabs-for-claude';

/** What the nudge's button does. The sidebar owns the effect. */
export type NudgeAction = 'open-settings' | 'switch-to-agent';

export interface Nudge {
  readonly id: NudgeId;
  readonly message: string;
  readonly action: NudgeAction;
  readonly actionLabel: string;
}

/** The state a nudge is chosen from. */
export interface NudgeInput {
  readonly provider: AiProviderName;
  /** False while the provider still needs a key; that has its own notice. */
  readonly providerReady: boolean;
  readonly mode: 'agent' | 'chat' | 'edit';
  readonly hasTwelveLabsKey: boolean;
  /** The project holds at least one video or image. */
  readonly hasPictures: boolean;
  /** The project holds at least one video or audio file. */
  readonly hasSound: boolean;
  readonly hasTranscript: boolean;
  readonly dismissed: ReadonlySet<NudgeId>;
}

const CLAUDE_PROVIDERS: ReadonlySet<AiProviderName> = new Set(['anthropic', 'claude-agent-sdk']);

const NUDGES: Record<NudgeId, Nudge> = {
  'offline-mock': {
    id: 'offline-mock',
    message:
      'The offline mock replies with canned text and does not edit your footage. Connect a model to edit for real.',
    action: 'open-settings',
    actionLabel: 'Connect',
  },
  'chat-without-transcript': {
    id: 'chat-without-transcript',
    message:
      'Chat answers from the transcript, and this project has none yet. Agent can transcribe it and edit.',
    action: 'switch-to-agent',
    actionLabel: 'Use Agent',
  },
  'twelvelabs-for-claude': {
    id: 'twelvelabs-for-claude',
    message:
      'Claude sees your footage more accurately with TwelveLabs: who is on screen, what happens in each shot, the text in frame. TwelveLabs has a free plan. Paste its API key in Settings.',
    action: 'open-settings',
    actionLabel: 'Add key',
  },
};

/** Highest priority first: a setup that cannot edit at all outranks one that edits less well. */
const RULES: readonly { readonly id: NudgeId; readonly applies: (s: NudgeInput) => boolean }[] = [
  { id: 'offline-mock', applies: (s) => s.provider === 'mock' },
  {
    id: 'chat-without-transcript',
    applies: (s) => s.mode === 'chat' && s.hasSound && !s.hasTranscript,
  },
  {
    id: 'twelvelabs-for-claude',
    applies: (s) => CLAUDE_PROVIDERS.has(s.provider) && s.hasPictures && !s.hasTwelveLabsKey,
  },
];

/**
 * Choose the nudge to show, if any.
 *
 * @param state - The sidebar's current setup.
 * @returns The highest-priority nudge that applies and was not dismissed, else `undefined`.
 */
export function pickNudge(state: NudgeInput): Nudge | undefined {
  if (!state.providerReady) return undefined;
  const rule = RULES.find((r) => !state.dismissed.has(r.id) && r.applies(state));
  return rule ? NUDGES[rule.id] : undefined;
}

const DISMISSED_STORAGE_KEY = 'framepilot.ai.dismissedNudges';

const isNudgeId = (value: unknown): value is NudgeId =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(NUDGES, value);

/** Read the dismissed nudges. Missing, garbled or unavailable storage reads as none. */
export function loadDismissedNudges(): ReadonlySet<NudgeId> {
  try {
    const raw = globalThis.localStorage?.getItem(DISMISSED_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter(isNudgeId) : []);
  } catch {
    return new Set();
  }
}

/** Persist the dismissed nudges. A UI preference, so it lives with the others in storage. */
export function saveDismissedNudges(dismissed: ReadonlySet<NudgeId>): void {
  try {
    globalThis.localStorage?.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...dismissed]));
  } catch {
    // Storage can be full or disabled; the nudge then comes back next session, which is harmless.
  }
}
