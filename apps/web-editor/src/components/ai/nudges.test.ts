import { afterEach, describe, expect, it } from 'vitest';
import { type NudgeInput, loadDismissedNudges, pickNudge, saveDismissedNudges } from './nudges.js';

const base: NudgeInput = {
  provider: 'claude-agent-sdk',
  providerReady: true,
  mode: 'agent',
  hasTwelveLabsKey: false,
  hasPictures: true,
  hasSound: true,
  hasTranscript: true,
  dismissed: new Set(),
};

describe('pickNudge', () => {
  it('suggests a free TwelveLabs key to a Claude user with footage and no key', () => {
    const nudge = pickNudge(base);
    expect(nudge?.id).toBe('twelvelabs-for-claude');
    expect(nudge?.message).toMatch(/free plan/);
    expect(nudge?.action).toBe('open-settings');
  });

  it('suggests it for the Anthropic API key route too', () => {
    expect(pickNudge({ ...base, provider: 'anthropic' })?.id).toBe('twelvelabs-for-claude');
  });

  it('stays quiet once a TwelveLabs key is saved, for other models, or with no pictures', () => {
    expect(pickNudge({ ...base, hasTwelveLabsKey: true })).toBeUndefined();
    expect(pickNudge({ ...base, provider: 'openai-codex' })).toBeUndefined();
    expect(pickNudge({ ...base, hasPictures: false })).toBeUndefined();
  });

  it('tells a mock user the mock does not edit, ahead of any other nudge', () => {
    expect(pickNudge({ ...base, provider: 'mock' })?.id).toBe('offline-mock');
  });

  it('sends a Chat user with untranscribed sound to Agent', () => {
    const nudge = pickNudge({ ...base, mode: 'chat', hasTranscript: false });
    expect(nudge?.id).toBe('chat-without-transcript');
    expect(nudge?.action).toBe('switch-to-agent');
    expect(pickNudge({ ...base, mode: 'agent', hasTranscript: false })?.id).toBe(
      'twelvelabs-for-claude',
    );
    expect(pickNudge({ ...base, mode: 'chat', hasSound: false, hasTranscript: false })?.id).toBe(
      'twelvelabs-for-claude',
    );
  });

  it('leaves a provider that still needs its key to the key notice', () => {
    expect(pickNudge({ ...base, providerReady: false })).toBeUndefined();
  });

  it('skips a dismissed nudge and falls through to the next one', () => {
    const state = { ...base, mode: 'chat' as const, hasTranscript: false };
    expect(pickNudge({ ...state, dismissed: new Set(['chat-without-transcript']) })?.id).toBe(
      'twelvelabs-for-claude',
    );
  });
});

describe('dismissed nudge storage', () => {
  afterEach(() => localStorage.clear());

  it('round-trips through storage', () => {
    saveDismissedNudges(new Set(['offline-mock']));
    expect([...loadDismissedNudges()]).toEqual(['offline-mock']);
  });

  it('reads garbled or unknown entries as none', () => {
    localStorage.setItem('framepilot.ai.dismissedNudges', '{not json');
    expect(loadDismissedNudges().size).toBe(0);
    localStorage.setItem('framepilot.ai.dismissedNudges', JSON.stringify(['gone', 7]));
    expect(loadDismissedNudges().size).toBe(0);
  });
});
