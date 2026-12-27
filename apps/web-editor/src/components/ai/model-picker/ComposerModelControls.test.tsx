import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  AiConfig,
  AiConfigUpdate,
  AiModelOption,
  FramePilotBridge,
} from '@framepilot/shared-types';
import { applyBrowserUpdate, loadBrowserAiConfig } from '../../../editor/aiConfigStorage.js';
import { AiConfigProvider } from '../../../editor/useAiConfig.js';
import { SettingsProvider } from '../../../editor/useSettings.js';
import { ComposerModelControls } from './ComposerModelControls.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete window.framepilot;
});

const CLAUDE_MODELS: readonly AiModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', reasoningEfforts: ['low', 'medium', 'high', 'max'] },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', reasoningEfforts: [] },
];

/** A desktop host whose config really changes, so the buttons follow what was saved. */
function stubDesktop(readModels: () => Promise<readonly AiModelOption[]>) {
  let config: AiConfig = {
    activeProvider: 'claude-agent-sdk',
    providers: [
      {
        name: 'claude-agent-sdk',
        label: 'Claude (your Claude Code login)',
        model: 'claude-opus-5-5',
        ready: true,
      },
      { name: 'openrouter', label: 'OpenRouter', model: 'openai/gpt-4o-mini', ready: true },
    ],
  };
  const aiConfigSet = vi.fn(async (update: AiConfigUpdate) => {
    config = {
      ...config,
      activeProvider: update.activeProvider ?? config.activeProvider,
      providers: config.providers.map(({ reasoningEffort, ...provider }) => {
        const effort =
          provider.name === 'claude-agent-sdk' &&
          update.reasoningEfforts?.['claude-agent-sdk'] !== undefined
            ? update.reasoningEfforts['claude-agent-sdk']
            : reasoningEffort;
        return {
          ...provider,
          model: update.models?.[provider.name] ?? provider.model,
          ...(effort ? { reasoningEffort: effort } : {}),
        };
      }),
    };
    return config;
  });
  const aiModelCatalog = vi.fn(readModels);
  window.framepilot = {
    aiConfigGet: async () => config,
    aiConfigSet,
    aiModelCatalog,
  } as unknown as FramePilotBridge;
  return { aiConfigSet, aiModelCatalog };
}

function renderControls(onOpenSettings = vi.fn()) {
  render(
    <SettingsProvider>
      <AiConfigProvider>
        <ComposerModelControls onOpenSettings={onOpenSettings} />
      </AiConfigProvider>
    </SettingsProvider>,
  );
  return onOpenSettings;
}

describe('choosing a model in the composer', () => {
  it('reads the account list only when opened, and saves the choice', async () => {
    const { aiConfigSet, aiModelCatalog } = stubDesktop(async () => CLAUDE_MODELS);
    renderControls();
    const trigger = await screen.findByRole('button', { name: 'Model: Opus 5.5' });
    expect(aiModelCatalog).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Haiku 4.5' }));
    expect(aiModelCatalog).toHaveBeenCalledTimes(1);
    expect(aiConfigSet).toHaveBeenCalledWith({
      activeProvider: 'claude-agent-sdk',
      models: { 'claude-agent-sdk': 'claude-haiku-4-5' },
    });
    expect(screen.queryByRole('listbox')).toBeNull();
    // Haiku 4.5 takes no effort level, so there is nothing to choose.
    await screen.findByRole('button', { name: 'Model: Haiku 4.5' });
    expect(screen.queryByRole('combobox', { name: 'Effort' })).toBeNull();
  });

  it('switches provider and model in one save, from an id no list has', async () => {
    const { aiConfigSet } = stubDesktop(async () => CLAUDE_MODELS);
    renderControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Model: Opus 5.5' }));
    const search = await screen.findByRole('combobox', { name: 'Search models' });
    fireEvent.change(search, { target: { value: 'mistralai/new-model' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(aiConfigSet).toHaveBeenCalledWith({
      activeProvider: 'openrouter',
      models: { openrouter: 'mistralai/new-model' },
    });
    const trigger = await screen.findByRole('button', { name: 'Model: new-model' });
    expect(document.activeElement).toBe(trigger);
  });

  it('moves with the arrow keys and closes on Escape without changing anything', async () => {
    const { aiConfigSet } = stubDesktop(async () => CLAUDE_MODELS);
    renderControls();
    const trigger = await screen.findByRole('button', { name: 'Model: Opus 5.5' });
    fireEvent.click(trigger);
    await screen.findByRole('option', { name: 'Haiku 4.5' });
    const search = screen.getByRole('combobox', { name: 'Search models' });
    const highlighted = (): string | null | undefined =>
      document.getElementById(search.getAttribute('aria-activedescendant') ?? '')?.textContent;
    expect(highlighted()).toBe('Opus 5.5');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(highlighted()).toBe('Haiku 4.5');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(aiConfigSet).not.toHaveBeenCalled();
  });

  it('shows why the list could not be read, without the transport wording, and retries', async () => {
    let attempts = 0;
    stubDesktop(async () => {
      attempts += 1;
      if (attempts > 1) return CLAUDE_MODELS;
      throw new Error(
        "Error invoking remote method 'framepilot:ai:model-catalog': ProviderError: Run `claude login` and try again.",
      );
    });
    renderControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Model: Opus 5.5' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Run `claude login` and try again.',
    );
    fireEvent.click(screen.getByRole('option', { name: 'Try again' }));
    expect(await screen.findByRole('option', { name: 'Haiku 4.5' })).toBeTruthy();
  });

  it('sends a person with nothing connected to Settings', () => {
    applyBrowserUpdate({ activeProvider: 'mock' });
    const onOpenSettings = renderControls();
    fireEvent.click(screen.getByRole('button', { name: 'Choose model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect a provider' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(loadBrowserAiConfig().activeProvider).toBe('mock');
  });
});

describe('choosing the effort', () => {
  it('offers the levels the model takes and saves one, or goes back to automatic', async () => {
    const { aiConfigSet } = stubDesktop(async () => CLAUDE_MODELS);
    renderControls();
    const effort = await screen.findByRole('combobox', { name: 'Effort' });
    fireEvent.click(effort);
    fireEvent.click(await screen.findByRole('option', { name: /^Max/ }));
    expect(aiConfigSet).toHaveBeenLastCalledWith({
      reasoningEfforts: { 'claude-agent-sdk': 'max' },
    });
    await waitFor(() => expect(effort.textContent).toBe('Max'));

    fireEvent.click(effort);
    fireEvent.click(screen.getByRole('option', { name: /^Automatic/ }));
    expect(aiConfigSet).toHaveBeenLastCalledWith({
      reasoningEfforts: { 'claude-agent-sdk': null },
    });
  });
});
