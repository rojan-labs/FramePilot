import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveTierProviderConfigs } from '@framepilot/ai-sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AiConfigStore } from '../electron/ai/ai-config.js';
import { applyRunModel, applyRunModelToTiers, parseRunModelOverride } from './harness-model.js';

const RUN_MODEL = 'claude-opus-5-6';

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'harness-model-'));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe('parseRunModelOverride', () => {
  it('refuses an empty model and an effort the app does not have', () => {
    expect(() => parseRunModelOverride('claude-agent-sdk', { model: ' ' })).toThrow(
      '--model needs',
    );
    expect(() => parseRunModelOverride('claude-agent-sdk', { reasoningEffort: 'ultra' })).toThrow(
      'low, medium, high, xhigh, max',
    );
  });

  it('refuses a flag the provider would ignore', () => {
    expect(() => parseRunModelOverride('mock', { model: RUN_MODEL })).toThrow('mock');
    expect(() => parseRunModelOverride('openrouter', { reasoningEffort: 'high' })).toThrow(
      'openrouter',
    );
  });
});

describe('applyRunModel', () => {
  it('replaces model and effort for the run provider only, and never touches ai-config.json', () => {
    const file = path.join(scratch, 'ai-config.json');
    const saved = JSON.stringify({
      activeProvider: 'claude-agent-sdk',
      'claude-agent-sdk': { model: 'claude-opus-5-5', reasoningEffort: 'low' },
      openrouter: { model: 'vendor/other' },
    });
    writeFileSync(file, saved);
    const store = new AiConfigStore(file);
    const override = parseRunModelOverride('claude-agent-sdk', {
      model: RUN_MODEL,
      reasoningEffort: 'high',
    });

    expect(applyRunModel(store.resolveConfig('claude-agent-sdk'), override)).toMatchObject({
      model: RUN_MODEL,
      reasoningEffort: 'high',
    });
    expect(applyRunModel(store.resolveConfig('openrouter'), override).model).toBe('vendor/other');
    store.flush();
    expect(readFileSync(file, 'utf8')).toBe(saved);
  });

  it('keeps the configured values when no flag is passed', () => {
    const config = {
      name: 'claude-agent-sdk',
      model: 'claude-opus-5-5',
      reasoningEffort: 'low',
    } as const;
    expect(applyRunModel(config, parseRunModelOverride('claude-agent-sdk', {}))).toEqual(config);
  });
});

describe('applyRunModelToTiers', () => {
  it('moves a tier that inherits the provider model and keeps one that names its own', () => {
    const env = {
      FRAMEPILOT_TIER_SMALL_MODEL: 'claude-haiku-5-5',
      FRAMEPILOT_TIER_MID_PROVIDER: 'claude-agent-sdk',
      FRAMEPILOT_TIER_LARGE_PROVIDER: 'openrouter',
    };
    const configs = resolveTierProviderConfigs('claude-agent-sdk', env);
    const applied = applyRunModelToTiers(
      configs,
      parseRunModelOverride('claude-agent-sdk', { model: RUN_MODEL }),
      env,
    );
    expect(applied.small?.model).toBe('claude-haiku-5-5');
    expect(applied.mid?.model).toBe(RUN_MODEL);
    expect(applied.large).toEqual(configs.large);
  });
});
