import { describe, expect, it } from 'vitest';
import type { AiConfig, AiProviderInfo } from '@framepilot/shared-types';
import {
  activeProviderOf,
  effortForModel,
  effortsFor,
  modelGroups,
  modelLabel,
  type ModelChoice,
} from './modelChoices.js';

const CLAUDE: AiProviderInfo = {
  name: 'claude-agent-sdk',
  label: 'Claude (your Claude Code login)',
  model: 'claude-opus-5-6',
  ready: true,
};
const OPENROUTER: AiProviderInfo = {
  name: 'openrouter',
  label: 'OpenRouter',
  model: 'anthropic/claude-sonnet-4-5',
  ready: true,
};
const ANTHROPIC_NO_KEY: AiProviderInfo = {
  name: 'anthropic',
  label: 'Claude (Anthropic)',
  model: 'claude-opus-4-8',
  ready: false,
};
const MOCK: AiProviderInfo = { name: 'mock', label: 'Offline mock', model: 'mock', ready: true };

const config = (activeProvider: AiConfig['activeProvider'], ...providers: AiProviderInfo[]) => ({
  activeProvider,
  providers: [...providers, MOCK],
});
const base = { catalogs: {}, recentModels: {}, query: '' };

describe('activeProviderOf', () => {
  it('is nothing while the active provider is the mock or has no credential', () => {
    expect(activeProviderOf(config('mock', CLAUDE))).toBeUndefined();
    expect(activeProviderOf(config('anthropic', ANTHROPIC_NO_KEY))).toBeUndefined();
    expect(activeProviderOf(config('openrouter', OPENROUTER))).toBe(OPENROUTER);
  });
});

describe('modelLabel', () => {
  it('reads a Claude id the way the account list names it', () => {
    expect(modelLabel('claude-opus-5-6')).toBe('Opus 5.6');
    expect(modelLabel('claude-sonnet-5')).toBe('Sonnet 5');
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5-20251001');
  });

  it('drops the vendor from any other id, and prefers the name the account gives', () => {
    expect(modelLabel('openai/gpt-4o-mini')).toBe('GPT-4o-Mini');
    expect(modelLabel('meta/llama-3.1-70b-instruct')).toBe('llama-3.1-70b-instruct');
    expect(modelLabel('gpt-6-luna', [{ id: 'gpt-6-luna', label: 'Luna 6' }])).toBe('Luna 6');
  });
});

describe('modelGroups', () => {
  it('lists only providers that can run, the one in use first', () => {
    const groups = modelGroups({
      ...base,
      config: config('openrouter', ANTHROPIC_NO_KEY, CLAUDE, OPENROUTER),
    });
    expect(groups.map((group) => group.provider)).toEqual(['openrouter', 'claude-agent-sdk']);
    const current = groups
      .flatMap((group) => group.choices)
      .filter((choice): choice is ModelChoice => choice.kind === 'model' && choice.current);
    expect(current.map((choice) => choice.id)).toEqual([OPENROUTER.model]);
  });

  it('offers to read a login account it has not read, and stops once it has', () => {
    const unread = modelGroups({ ...base, config: config('claude-agent-sdk', CLAUDE) });
    expect(unread[0]?.choices.at(-1)).toMatchObject({ kind: 'load', label: 'Show all models' });
    const read = modelGroups({
      ...base,
      config: config('claude-agent-sdk', CLAUDE),
      catalogs: {
        'claude-agent-sdk': {
          status: 'ready',
          models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }],
        },
      },
    });
    // The saved model stays on the list when the account's list does not name it.
    expect(read[0]?.choices.map((choice) => choice.label)).toEqual(['Opus 5.6', 'Sonnet 5.5']);
  });

  it('keeps the reason and a retry when the account list could not be read', () => {
    const [group] = modelGroups({
      ...base,
      config: config('claude-agent-sdk', CLAUDE),
      catalogs: { 'claude-agent-sdk': { status: 'error', models: [], error: 'Not signed in.' } },
    });
    expect(group?.error).toBe('Not signed in.');
    expect(group?.choices.at(-1)).toMatchObject({ kind: 'load', label: 'Try again' });
  });

  it('lists the known models of a first-party provider, newest first', () => {
    const [group] = modelGroups({
      ...base,
      config: config('anthropic', { ...ANTHROPIC_NO_KEY, ready: true }),
    });
    const ids = group?.choices.map((choice) => (choice.kind === 'model' ? choice.id : '')) ?? [];
    expect(ids[0]).toBe('claude-opus-5-6');
    expect(ids).toContain('claude-opus-4-8');
    expect(ids.some((id) => /\d{8}$/.test(id))).toBe(false);
  });

  it('offers an id no list has, only with providers that could serve it', () => {
    const typed = (query: string) =>
      modelGroups({ ...base, query, config: config('claude-agent-sdk', CLAUDE, OPENROUTER) })
        .find((group) => group.provider === 'typed-id')
        ?.choices.map((choice) => choice.provider);
    expect(typed('mistralai/new-model')).toEqual(['openrouter']);
    expect(typed('claude-opus-6')).toEqual(['claude-agent-sdk', 'openrouter']);
    expect(typed('claude-opus-5-6')).toBeUndefined();
    expect(typed('two words')).toBeUndefined();
  });

  it('says what an unknown model and an auto-router cost', () => {
    const note = (query: string) => {
      const typed = modelGroups({ ...base, query, config: config('openrouter', OPENROUTER) }).at(-1)
        ?.choices[0];
      return typed?.kind === 'model' ? typed.note : undefined;
    };
    expect(note('some-unreleased-model')).toMatch(/assume a 128K context window/);
    expect(note('openrouter/auto')).toMatch(/different model per request/);
  });
});

describe('effort levels', () => {
  const catalog = {
    status: 'ready' as const,
    models: [
      {
        id: 'claude-opus-5-6',
        label: 'Opus 5.6',
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const,
      },
      { id: 'claude-haiku-4-5', label: 'Haiku 4.5', reasoningEfforts: [] },
    ],
  };

  it('offers the levels the model takes, and the shared three until those are known', () => {
    expect(effortsFor(CLAUDE, catalog)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(effortsFor(CLAUDE, undefined)).toEqual(['low', 'medium', 'high']);
    expect(effortsFor({ ...CLAUDE, reasoningEffort: 'max' }, undefined)).toContain('max');
  });

  it('offers a model newer than the account list what the listed models take', () => {
    expect(effortsFor({ ...CLAUDE, model: 'claude-opus-6' }, catalog)).toContain('max');
  });

  it('offers none for a model or a provider that takes none', () => {
    expect(effortsFor({ ...CLAUDE, model: 'claude-haiku-4-5' }, catalog)).toEqual([]);
    expect(effortsFor(OPENROUTER, undefined)).toEqual([]);
  });

  it('carries the effort to another model at the closest level it has', () => {
    const opus46 = {
      id: 'claude-opus-4-6',
      label: 'Opus 4.6',
      reasoningEfforts: ['low', 'medium', 'high', 'max'] as const,
    };
    expect(effortForModel('xhigh', opus46)).toBe('high');
    expect(effortForModel('max', opus46)).toBe('max');
    expect(effortForModel('high', { ...opus46, reasoningEfforts: [] })).toBeNull();
    expect(effortForModel('high', undefined)).toBe('high');
  });
});
