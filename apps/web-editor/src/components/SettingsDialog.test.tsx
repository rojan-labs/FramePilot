/**
 * Tests for the Settings dialog: section navigation, that each control writes
 * through the settings store (persisted), and the reset action.
 */
import { clearProviderHealth, recordProviderSuccess } from '../editor/providerHealth.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SettingsProvider, loadSettings } from '../editor/useSettings.js';
import { AiConfigProvider } from '../editor/useAiConfig.js';
import { applyBrowserUpdate, loadBrowserAiConfig } from '../editor/aiConfigStorage.js';
import { loadUserMemory } from '../editor/userMemoryStorage.js';
import { SettingsDialog } from './SettingsDialog.js';
import type { FramePilotBridge } from '@framepilot/shared-types';
import { capabilitiesFor, DEFAULT_MAX_RUN_MINUTES, DEFAULT_MAX_RUN_USD } from '@framepilot/ai-sdk';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  delete window.framepilot;
});

/**
 * Stub `fetch` so the ASR status probe (network) never runs during unrelated tests.
 *
 * A route may return `wait`: a promise the response is held on until it
 * resolves. That models the real `POST /asr/setup`, which stays pending for the
 * whole download while the UI polls `/asr/setup/progress` alongside it.
 */
function stubAsrFetch(
  impl: (url: string) => { ok: boolean; status: number; json: unknown; wait?: Promise<void> },
): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const route = impl(url);
      if (route.wait) await route.wait;
      return {
        ok: route.ok,
        status: route.status,
        text: async () => JSON.stringify(route.json),
      };
    }),
  );
}

/** whisper-cli present, model not yet downloaded — the state Set up acts on. */
const ASR_STATUS_MISSING = {
  binaryAvailable: true,
  binaryPath: '/opt/whisper-cli',
  model: 'base.en',
  modelPresent: false,
  modelPath: '/home/.framepilot/models/ggml-base.en.bin',
  downloadSizeBytes: 147_964_211,
};

/** No setup has ever run in this engine process. */
const IDLE_PROGRESS = {
  state: 'idle',
  model: 'base.en',
  downloadedBytes: 0,
  totalBytes: null,
  error: null,
};

const open = (): void => {
  render(
    <SettingsProvider>
      <SettingsDialog open onClose={() => {}} />
    </SettingsProvider>,
  );
};

describe('SettingsDialog', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <SettingsProvider>
        <SettingsDialog open={false} onClose={() => {}} />
      </SettingsProvider>,
    );
    expect(container.querySelector('.settings-dialog')).toBeNull();
  });

  it('switches the time display to seconds and persists it', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Seconds' }));
    expect(loadSettings().timeDisplay).toBe('seconds');
  });

  it('toggles a switch (snapping) and persists it', () => {
    open();
    fireEvent.click(screen.getByText('Editing'));
    const snap = screen.getByRole('switch', { name: 'Snap to edges' });
    expect(snap.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(snap);
    expect(snap.getAttribute('aria-checked')).toBe('false');
    expect(loadSettings().snapping).toBe(false);
  });

  it('edits the default overlay duration', () => {
    open();
    fireEvent.click(screen.getByText('Editing'));
    fireEvent.change(screen.getByLabelText('Default overlay duration'), {
      target: { value: '5' },
    });
    expect(loadSettings().defaultOverlaySeconds).toBe(5);
  });

  it('toggles playback defaults', () => {
    open();
    fireEvent.click(screen.getByText('Playback'));
    fireEvent.click(screen.getByRole('switch', { name: 'Loop playback' }));
    expect(loadSettings().loopByDefault).toBe(true);
  });

  it('marks complementary desktop sections for a compact two-card layout', () => {
    const { container } = render(
      <SettingsProvider>
        <SettingsDialog open onClose={() => {}} />
      </SettingsProvider>,
    );
    expect(container.querySelector('.settings-panel-content--display')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Playback' }));
    expect(container.querySelector('.settings-panel-content--playback')).toBeTruthy();
  });

  it('embeds the keyboard cheat-sheet in the Shortcuts section', () => {
    open();
    fireEvent.click(screen.getByText('Shortcuts'));
    expect(screen.getByLabelText('Search shortcuts')).toBeDefined();
  });

  it('saves a provider API key and model from the AI section (no bridge → localStorage)', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    // Anthropic's row is the one expanded by default, so its fields are the visible
    // ones and the labels are scoped to that row rather than repeating the provider name.
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-abc' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]!);
    expect(loadBrowserAiConfig().keys.anthropic).toBe('sk-abc');

    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'claude-x' } });
    expect(loadBrowserAiConfig().models.anthropic).toBe('claude-x');
  });

  it('switches the active provider from the AI section via the Select (H11)', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Active provider' }));
    fireEvent.click(screen.getByRole('option', { name: 'NVIDIA NIM' }));
    expect(loadBrowserAiConfig().activeProvider).toBe('nvidia');
  });

  it('lists the hosted providers in the picker, and no longer offers GitHub', () => {
    // GitHub Models / GitHub Copilot were removed from the product 2026-08-07. Asserted
    // as an absence, not just deleted from the list, so re-adding them is a decision
    // rather than an accident.
    open();
    fireEvent.click(screen.getByText('AI'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Active provider' }));
    expect(screen.getByRole('option', { name: 'OpenRouter' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'DeepSeek' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /GitHub/i })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'DeepSeek' }));
    expect(loadBrowserAiConfig().activeProvider).toBe('deepseek');
  });

  it('gives every provider the picker offers a settings row of its own', () => {
    // The regression this guards: the picker was built from the HOST's provider list
    // while the accordions below were built from a hardcoded browser roster. On desktop
    // those diverged — `claude-agent-sdk` was selectable but had no panel, so choosing it
    // left another provider's API-key field open underneath as if it were the one being
    // configured. One source of truth, asserted rather than assumed.
    open();
    fireEvent.click(screen.getByText('AI'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Active provider' }));
    const offered = screen
      .getAllByRole('option')
      .map((option) => option.textContent ?? '')
      .filter((label) => label !== 'Offline mock');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Active provider' }), {
      key: 'Escape',
    });

    for (const label of offered) {
      expect(screen.getByRole('button', { name: `${label} settings` })).toBeTruthy();
    }
  });

  it('gives the Claude-login provider a panel with directions and a model field, and no key box', async () => {
    // The desktop case the browser roster cannot reach: `claude-agent-sdk` is offered by
    // the host, so it must get a real settings row. A key field here would be a dead end —
    // the credential is an OS-keychain login — so the row has to explain how signing in
    // works instead, while still letting the model be set.
    window.framepilot = {
      aiConfigGet: vi.fn(async () => ({
        activeProvider: 'claude-agent-sdk' as const,
        providers: [
          {
            name: 'claude-agent-sdk' as const,
            label: 'Claude (your Claude Code login)',
            model: 'claude-opus-5',
            ready: true,
          },
        ],
      })),
      aiConfigSet: vi.fn(async () => ({
        activeProvider: 'claude-agent-sdk' as const,
        providers: [
          {
            name: 'claude-agent-sdk' as const,
            label: 'Claude (your Claude Code login)',
            model: 'claude-opus-5',
            ready: true,
          },
        ],
      })),
      aiModelCatalog: vi.fn(async () => [
        { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
        { id: 'claude-opus-5', label: 'Claude Opus 5' },
      ]),
    } as unknown as FramePilotBridge;

    // The shared `open()` helper renders without AiConfigProvider, so it never reads the
    // bridge — this case needs the desktop provider tree.
    render(
      <SettingsProvider>
        <AiConfigProvider>
          <SettingsDialog open onClose={() => {}} />
        </AiConfigProvider>
      </SettingsProvider>,
    );
    fireEvent.click(screen.getByText('AI'));
    await screen.findByRole('button', { name: 'Claude (your Claude Code login) settings' });

    // The ACTIVE provider's row is the one that opens, so its fields are the visible ones.
    await waitFor(() => expect(document.getElementById('ai-model-claude-agent-sdk')).toBeTruthy());
    expect(document.getElementById('ai-key-claude-agent-sdk')).toBeNull();
    expect(screen.getByText('How this signs in')).toBeTruthy();
    expect(screen.getAllByText('claude login').length).toBeGreaterThan(0);
    // Models come from the authenticated Claude Code catalog, not a bundled list.
    fireEvent.click(screen.getByRole('button', { name: 'Load models' }));
    await waitFor(() => {
      expect(window.framepilot?.aiModelCatalog).toHaveBeenCalledWith('claude-agent-sdk');
    });

    // The model is picked from the app's Select, not a native datalist.
    const picker = document.getElementById('ai-model-claude-agent-sdk') as HTMLElement;
    expect(picker.getAttribute('role')).toBe('combobox');
    fireEvent.click(picker);
    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Claude Sonnet 5' }));
    await waitFor(() => {
      expect(window.framepilot?.aiConfigSet).toHaveBeenCalledWith({
        models: { 'claude-agent-sdk': 'claude-sonnet-5' },
      });
    });

    // A custom id is still possible, so a model newer than this build stays usable.
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole('option', { name: 'Custom model id…' }));
    expect(screen.getByRole('textbox', { name: 'Custom model id' })).toBeTruthy();

    fireEvent.click(screen.getByRole('combobox', { name: 'Reasoning' }));
    fireEvent.click(screen.getByRole('option', { name: 'High' }));
    await waitFor(() => {
      expect(window.framepilot?.aiConfigSet).toHaveBeenCalledWith({
        reasoningEfforts: { 'claude-agent-sdk': 'high' },
      });
    });
  });

  it('connects Codex through the desktop ChatGPT login and never shows an API-key field', async () => {
    const connected = {
      activeProvider: 'openai-codex' as const,
      providers: [
        {
          name: 'openai-codex' as const,
          label: 'Codex (your ChatGPT login)',
          model: 'gpt-6-luna',
          ready: true,
        },
      ],
    };
    window.framepilot = {
      aiConfigGet: vi.fn(async () => ({ ...connected, providers: connected.providers.map((p) => ({ ...p, ready: false })) })),
      aiConfigSet: vi.fn(async () => connected),
      aiModelCatalog: vi.fn(async () => [
        { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
        { id: 'gpt-6-codex', label: 'GPT-6 Codex' },
      ]),
      chatGptLoginStart: vi.fn(async () => connected),
      chatGptLoginCancel: vi.fn(async () => undefined),
      chatGptLogout: vi.fn(async () => ({ ...connected, providers: connected.providers.map((p) => ({ ...p, ready: false })) })),
    } as unknown as FramePilotBridge;

    render(
      <SettingsProvider>
        <AiConfigProvider>
          <SettingsDialog open onClose={() => {}} />
        </AiConfigProvider>
      </SettingsProvider>,
    );
    fireEvent.click(screen.getByText('AI'));
    await screen.findByRole('button', { name: 'Codex (your ChatGPT login) settings' });
    await waitFor(() => expect(document.getElementById('ai-model-openai-codex')).toBeTruthy());
    expect(document.getElementById('ai-key-openai-codex')).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue with ChatGPT' })).toBeTruthy();
    expect(screen.getByText(/opens in your browser/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
    await screen.findByRole('button', { name: 'Disconnect' });
    expect(window.framepilot?.chatGptLoginStart).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(window.framepilot?.aiModelCatalog).toHaveBeenCalledWith('openai-codex');
    });
    const modelPicker = screen.getByRole('combobox', { name: 'Model' });
    fireEvent.click(modelPicker);
    expect(screen.getByRole('option', { name: 'GPT-6 Luna' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'GPT-6 Codex' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'GPT-6 Codex' }));
    await waitFor(() => {
      expect(window.framepilot?.aiConfigSet).toHaveBeenCalledWith({
        models: { 'openai-codex': 'gpt-6-codex' },
      });
    });

    fireEvent.click(screen.getByRole('combobox', { name: 'Reasoning' }));
    fireEvent.click(screen.getByRole('option', { name: 'Medium' }));
    await waitFor(() => {
      expect(window.framepilot?.aiConfigSet).toHaveBeenCalledWith({
        reasoningEfforts: { 'openai-codex': 'medium' },
      });
    });
  });

  it('expands a collapsed provider row to reveal its fields (accordion)', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    // Every row labels its field just "API key", so identity comes from the input id.
    expect(document.getElementById('ai-key-openrouter')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter settings' }));
    const keyField = document.getElementById('ai-key-openrouter') as HTMLInputElement;
    expect(keyField).toBeTruthy();
    fireEvent.change(keyField, { target: { value: 'sk-or-1' } });
    fireEvent.keyDown(keyField, { key: 'Enter' });
    expect(loadBrowserAiConfig().keys.openrouter).toBe('sk-or-1');
  });

  it('warns that an unknown model id makes the context capacity a guess', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter settings' }));
    const modelField = document.getElementById('ai-model-openrouter') as HTMLInputElement;
    fireEvent.change(modelField, { target: { value: 'openrouter/auto' } });

    // A hint, not a validation error: the value still saves exactly as typed, because a
    // model newer than the bundled catalog must stay usable.
    expect(loadBrowserAiConfig().models.openrouter).toBe('openrouter/auto');
    expect(screen.getByText(/Context capacity will be assumed at 128K tokens/)).toBeTruthy();
    expect(screen.getByRole('note')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(/each model keeps its own prompt cache/);
  });

  it('says nothing about capacity or caching for a model the catalog knows', () => {
    // Guard the premise: if this id ever leaves the catalog the test must fail loudly
    // rather than pass because both hints are absent for the wrong reason.
    expect(capabilitiesFor('openrouter', 'anthropic/claude-sonnet-4-5').source).toBe('known_model');
    open();
    fireEvent.click(screen.getByText('AI'));
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter settings' }));
    fireEvent.change(document.getElementById('ai-model-openrouter') as HTMLInputElement, {
      target: { value: 'anthropic/claude-sonnet-4-5' },
    });
    expect(screen.queryByText(/Context capacity will be assumed/)).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('warns about capacity but not caching for an unknown id that is not auto-routed', () => {
    expect(capabilitiesFor('openrouter', 'some-unreleased-model').source).toBe('provider_default');
    open();
    fireEvent.click(screen.getByText('AI'));
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter settings' }));
    fireEvent.change(document.getElementById('ai-model-openrouter') as HTMLInputElement, {
      target: { value: 'some-unreleased-model' },
    });
    expect(screen.getByText(/Context capacity will be assumed at 128K tokens/)).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('expands the collapsed DeepSeek row to reveal its fields (accordion)', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    // Every row labels its field just "API key", so identity comes from the input id.
    expect(document.getElementById('ai-key-deepseek')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek settings' }));
    const keyField = document.getElementById('ai-key-deepseek') as HTMLInputElement;
    expect(keyField).toBeTruthy();
    fireEvent.change(keyField, { target: { value: 'sk-ds-1' } });
    fireEvent.keyDown(keyField, { key: 'Enter' });
    expect(loadBrowserAiConfig().keys.deepseek).toBe('sk-ds-1');
  });

  it('expands the collapsed Google row to reveal its fields (accordion)', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    // Every row labels its field just "API key", so identity comes from the input id.
    expect(document.getElementById('ai-key-google')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Google (Gemini) settings' }));
    const keyField = document.getElementById('ai-key-google') as HTMLInputElement;
    expect(keyField).toBeTruthy();
    fireEvent.change(keyField, { target: { value: 'AIza-1' } });
    fireEvent.keyDown(keyField, { key: 'Enter' });
    expect(loadBrowserAiConfig().keys.google).toBe('AIza-1');
  });

  it('does not expose per-tier model routing', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    expect(screen.queryByRole('tab', { name: 'Routing' })).toBeNull();
    expect(screen.queryByText('Small (fast)')).toBeNull();
  });

  it('toggles the dev/pro "Show AI usage details" setting, off by default (P7.2)', () => {
    open();
    fireEvent.click(screen.getByText('AI'));
    const toggle = screen.getByRole('switch', { name: 'Show AI usage details' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(loadSettings().showAiUsageDetails).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(loadSettings().showAiUsageDetails).toBe(true);
  });

  // goal.md Workstream D: the run budget is a SETTING — set once here, applied to every
  // agent run — rather than a pair of fields under the composer plus a line the run
  // emitted before every first model call.
  describe('AI → Run budget', () => {
    const openBudget = (): { usd: HTMLInputElement; minutes: HTMLInputElement } => {
      open();
      fireEvent.click(screen.getByText('AI'));
      return {
        usd: screen.getByLabelText('Stop a run after, dollars') as HTMLInputElement,
        minutes: screen.getByLabelText('Stop a run after, minutes') as HTMLInputElement,
      };
    };

    it('renders the stored budget and the sentence that makes the numbers mean something', () => {
      const { usd, minutes } = openBudget();
      expect(usd.value).toBe(String(DEFAULT_MAX_RUN_USD));
      expect(minutes.value).toBe(String(DEFAULT_MAX_RUN_MINUTES));
      expect(screen.getByText('Stop a run after')).toBeTruthy();
      expect(
        screen.getByText(
          'The AI stops at the next step once a run reaches either limit, and tells you what it applied.',
        ),
      ).toBeTruthy();
    });

    it('commits on blur and persists through the shared settings store', () => {
      const { usd, minutes } = openBudget();
      fireEvent.change(usd, { target: { value: '2.5' } });
      // Typing alone is a draft — nothing is stored until the field is committed.
      expect(loadSettings().maxRunUsd).toBe(DEFAULT_MAX_RUN_USD);
      fireEvent.blur(usd);
      fireEvent.change(minutes, { target: { value: '7' } });
      fireEvent.blur(minutes);
      expect(loadSettings()).toMatchObject({ maxRunUsd: 2.5, maxRunMinutes: 7 });
      // One key, not a second budget-only one.
      expect(localStorage.getItem('framepilot.ai.maxUsd')).toBeNull();
      expect(localStorage.getItem('framepilot.ai.maxMinutes')).toBeNull();
    });

    it('commits on Enter without leaving the field by hand', () => {
      const { minutes } = openBudget();
      // Enter commits by blurring the field, so the field has to be focused — which it
      // always is for the keyboard user this is for.
      minutes.focus();
      fireEvent.change(minutes, { target: { value: '9' } });
      fireEvent.keyDown(minutes, { key: 'Enter' });
      expect(document.activeElement).not.toBe(minutes);
      expect(loadSettings().maxRunMinutes).toBe(9);
    });

    it('clamps a typed value into range rather than storing an impossible bound', () => {
      const { usd, minutes } = openBudget();
      fireEvent.change(usd, { target: { value: '999' } });
      fireEvent.blur(usd);
      fireEvent.change(minutes, { target: { value: '0' } });
      fireEvent.blur(minutes);
      expect(usd.value).toBe('50');
      expect(minutes.value).toBe('1');
      expect(loadSettings()).toMatchObject({ maxRunUsd: 50, maxRunMinutes: 1 });
    });

    it('keeps the committed budget when the field is left as nonsense', () => {
      const { usd } = openBudget();
      fireEvent.change(usd, { target: { value: '3' } });
      fireEvent.blur(usd);
      fireEvent.change(usd, { target: { value: 'lots' } });
      fireEvent.blur(usd);
      expect(usd.value).toBe('3');
      expect(loadSettings().maxRunUsd).toBe(3);
    });
  });

  // Media understanding became automatic: the standalone "Embeddings" sub-view, its
  // NVIDIA key field, its auto-index toggle and its manual "Index now" button are all
  // gone. What survives — and what these cover — is the key that switches the backend
  // on, and an honest read of coverage that never fakes readiness.
  describe('AI → Media intelligence', () => {
    const openAi = (): void => {
      open();
      fireEvent.click(screen.getByText('AI'));
    };

    it('shows and persists the TwelveLabs key', () => {
      applyBrowserUpdate({ twelveLabs: 'tlk-existing' });
      openAi();
      const input = screen.getByLabelText('TwelveLabs API key') as HTMLInputElement;
      expect(input.value).toBe('tlk-existing');
      fireEvent.change(input, { target: { value: 'tlk-new' } });
      expect(loadBrowserAiConfig().twelveLabs).toBe('tlk-new');
    });

    it('says plainly that no key means local facts only, rather than implying failure', () => {
      openAi();
      expect(screen.getByText('Local facts only')).toBeTruthy();
      // And says what those local facts ARE. "Nothing is indexed" was never true after
      // measurement became keyless (ADR 0175), and it is the sentence that would keep a
      // user hunting for a key they do not need.
      expect(screen.getByText(/imported footage is still measured on this device/)).toBeTruthy();
      expect(screen.getByText(/Nothing leaves this machine/)).toBeTruthy();
    });

    it('reports TwelveLabs ready once a key is configured', () => {
      applyBrowserUpdate({ twelveLabs: 'tlk-1' });
      openAi();
      expect(screen.getByText('TwelveLabs ready')).toBeTruthy();
    });

    it('shows and persists the on-device embeddings key', () => {
      applyBrowserUpdate({ nvidiaEmbeddings: 'nvapi-existing' });
      openAi();
      const input = screen.getByLabelText('On-device embeddings key') as HTMLInputElement;
      expect(input.value).toBe('nvapi-existing');
      fireEvent.change(input, { target: { value: 'nvapi-new' } });
      expect(loadBrowserAiConfig().nvidiaEmbeddings).toBe('nvapi-new');
    });

    it('reports the on-device backend when only an embeddings key is set', () => {
      applyBrowserUpdate({ nvidiaEmbeddings: 'nvapi-1' });
      openAi();
      expect(screen.getByText('On-device ready')).toBeTruthy();
      expect(screen.queryByText('Local facts only')).toBeNull();
    });

    // The engine resolves TwelveLabs before the on-device embedder, so with both keys set
    // the badge must name the hosted backend — a user reading "On-device" while media
    // leaves the machine is the failure this guards.
    it('names the hosted backend and explains priority when both keys are set', () => {
      applyBrowserUpdate({ twelveLabs: 'tlk-1', nvidiaEmbeddings: 'nvapi-1' });
      openAi();
      expect(screen.getByText('TwelveLabs ready')).toBeTruthy();
      expect(screen.getByText(/TwelveLabs takes priority/)).toBeTruthy();
    });

    it('offers no manual indexing controls — preparation is automatic', () => {
      openAi();
      expect(screen.queryByRole('button', { name: 'Index now' })).toBeNull();
      expect(screen.queryByRole('switch', { name: 'Auto-index imported media' })).toBeNull();
      expect(screen.getByText(/There is no manual indexing step/)).toBeTruthy();
    });

    it('asks for a project rather than showing coverage for nothing', () => {
      openAi();
      expect(screen.getByText('Open a project to see media-understanding coverage.')).toBeTruthy();
    });

    const stubVisualFetch = (visualStatus: Record<string, unknown>): void => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const body = String(url).includes('/brain/visual/status')
            ? visualStatus
            : { binaryAvailable: false, model: 'base', modelPresent: false };
          return {
            ok: true,
            status: 200,
            json: async () => body,
            text: async () => JSON.stringify(body),
          };
        }),
      );
    };

    const openAiForProject = (projectId: string): void => {
      render(
        <SettingsProvider>
          <SettingsDialog open initialSection="ai" projectId={projectId} onClose={() => {}} />
        </SettingsProvider>,
      );
    };

    it('renders live coverage from /brain/visual/status', async () => {
      stubVisualFetch({
        available: true,
        backend: 'sqlite-vec',
        counts: { assets: 2, spans: 40, vectors: 40, captions: 8 },
        indexedAssets: 2,
        totalAssets: 4,
        keyConfigured: true,
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/2\/4 assets prepared/)).toBeTruthy());
    });

    /**
     * The coverage line's state matrix (ADR 0175).
     *
     * One number for three independent tiers could only ever be a lie in one direction or
     * the other: it read "prepared" when nothing had run, and — once measurement became
     * keyless — it would read "not prepared" for footage that HAD been measured. Each
     * case below is a state a real install sits in.
     */
    describe('per-tier coverage', () => {
      const withCoverage = (
        coverage: Record<string, number>,
        over: Record<string, unknown> = {},
      ): void =>
        stubVisualFetch({
          available: true,
          backend: 'brute-force',
          counts: { assets: 61 },
          indexedAssets: 61,
          totalAssets: 61,
          keyConfigured: false,
          coverage,
          ...over,
        });

      it('says what ran and why the rest did not, on an install with no key', () => {
        withCoverage({ measured: 61, labelled: 0, described: 0, total: 61 });
        openAiForProject('p1');
        return waitFor(() =>
          expect(
            screen.getByText(
              /measured 61\/61 · labelled 0\/61 · described 0\/61: labelled needs an embedding key · described needs a vision provider/,
            ),
          ).toBeTruthy(),
        );
      });

      it('calls a fully measured project complete — the floor is what needs nothing', async () => {
        withCoverage({ measured: 61, labelled: 0, described: 0, total: 61 });
        openAiForProject('p1');
        await waitFor(() => expect(screen.getByText(/measured 61\/61/)).toBeTruthy());
        expect(screen.getByText('completed')).toBeTruthy();
      });

      it('blames no provider for a zero tier whose provider IS configured', async () => {
        applyBrowserUpdate({ nvidiaEmbeddings: 'nvapi-1', twelveLabs: 'tlk-1' });
        withCoverage({ measured: 61, labelled: 0, described: 0, total: 61 });
        openAiForProject('p1');
        await waitFor(() => expect(screen.getByText(/measured 61\/61/)).toBeTruthy());
        expect(screen.queryByText(/needs an embedding key/)).toBeNull();
      });

      // TwelveLabs fills search and a chapter summary per stretch, never a shot's subject,
      // action or setting. Counting its key as the described tier's provider hid the one
      // sentence that says why described stays at zero on a TwelveLabs project.
      it('still asks for a vision provider when only a TwelveLabs key is set', async () => {
        applyBrowserUpdate({ twelveLabs: 'tlk-1' });
        withCoverage({ measured: 61, labelled: 0, described: 0, total: 61 });
        openAiForProject('p1');
        await waitFor(() =>
          expect(
            screen.getByText(/described 0\/61: .*described needs a vision provider/),
          ).toBeTruthy(),
        );
      });

      it('reports every tier covered without a trailing excuse', async () => {
        applyBrowserUpdate({ nvidiaEmbeddings: 'nvapi-1', twelveLabs: 'tlk-1' });
        withCoverage({ measured: 61, labelled: 61, described: 61, total: 61 });
        openAiForProject('p1');
        await waitFor(() =>
          expect(
            screen.getByText('measured 61/61 · labelled 61/61 · described 61/61.'),
          ).toBeTruthy(),
        );
      });

      it('does not print 0/0 tiers before anything has been measured', async () => {
        // Coverage counts shot ROWS, and there are none until tier 0 writes some. The
        // three-tier line would then answer a question about 61 assets with 0/0.
        withCoverage({ measured: 0, labelled: 0, described: 0, total: 0 }, { indexedAssets: 0 });
        openAiForProject('p1');
        await waitFor(() => expect(screen.getByText(/0\/61 assets prepared/)).toBeTruthy());
        expect(screen.queryByText(/measured 0\/0/)).toBeNull();
      });

      it('says it is MEASURING, not embedding, while the floor is still filling', async () => {
        withCoverage(
          { measured: 12, labelled: 0, described: 0, total: 61 },
          {
            indexedAssets: 12,
            lastJob: {
              jobId: 'job-1',
              state: 'running',
              progress: 0.2,
              cursor: 12,
              total: 61,
              updatedAt: new Date().toISOString(),
            },
          },
        );
        openAiForProject('p1');
        await waitFor(() => expect(screen.getByText(/measuring footage \(12\/61\)/)).toBeTruthy());
        expect(screen.getByText('running')).toBeTruthy();
      });

      it('keeps the running badge when the floor is full but the job is not done', async () => {
        applyBrowserUpdate({ twelveLabs: 'tlk-1' });
        withCoverage(
          { measured: 61, labelled: 61, described: 12, total: 61 },
          {
            lastJob: {
              jobId: 'job-1',
              state: 'running',
              progress: 0.8,
              cursor: 49,
              total: 61,
              updatedAt: new Date().toISOString(),
            },
          },
        );
        openAiForProject('p1');
        await waitFor(() => expect(screen.getByText(/described 12\/61/)).toBeTruthy());
        expect(screen.getByText('running')).toBeTruthy();
      });
    });

    it('shows in-flight progress while a preparation job runs', async () => {
      stubVisualFetch({
        available: true,
        backend: 'brute-force',
        counts: { assets: 0 },
        indexedAssets: 0,
        totalAssets: 3,
        keyConfigured: true,
        lastJob: {
          jobId: 'job-1',
          state: 'running',
          progress: 0.33,
          cursor: 1,
          total: 3,
          // Fresh: a job whose last advance is old reads as stalled, which is a
          // different row (see the stalled test below).
          updatedAt: new Date().toISOString(),
        },
      });
      openAiForProject('p1');
      // A percentage alone cannot distinguish slow from broken, so the row names what
      // the wait is actually on.
      await waitFor(() =>
        expect(
          screen.getByText(/0\/3 assets prepared · 33%, embedding frames \(1\/3\)/),
        ).toBeTruthy(),
      );
    });

    it('names the hosted backend when that is what the wait is on', async () => {
      stubVisualFetch({
        available: true,
        backend: 'twelvelabs',
        counts: { videos: 1 },
        indexedAssets: 1,
        totalAssets: 4,
        keyConfigured: true,
        lastJob: {
          jobId: 'job-1',
          state: 'running',
          progress: 0.25,
          cursor: 1,
          total: 4,
          updatedAt: new Date().toISOString(),
        },
      });
      openAiForProject('p1');
      await waitFor(() =>
        expect(screen.getByText(/uploading to TwelveLabs \(1\/4\)/)).toBeTruthy(),
      );
    });

    it('names the assets that could not be prepared, and offers to retry just those', async () => {
      // Per-asset reasons used to live only in a sidecar log line nobody sees, so a
      // partly-prepared project looked identical to a fully-prepared one.
      stubVisualFetch({
        available: true,
        backend: 'sqlite-vec',
        counts: { assets: 2 },
        indexedAssets: 2,
        totalAssets: 3,
        keyConfigured: true,
        failures: [{ assetId: 'broken_clip', reason: 'ffmpeg produced no frame' }],
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/1 could not be prepared/)).toBeTruthy());
      expect(screen.getByText(/broken_clip: ffmpeg produced no frame/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Retry 1 failed' })).toBeTruthy();
    });

    it('calls a job that has not advanced in a long time stalled, not running', async () => {
      // The reported defect's exact shape, caught even when the engine never got to mark
      // the job failed: `running` at 0%, for six minutes, three times over.
      stubVisualFetch({
        available: true,
        backend: 'twelvelabs',
        counts: { videos: 0 },
        indexedAssets: 0,
        totalAssets: 61,
        keyConfigured: true,
        lastJob: {
          jobId: 'job-1',
          state: 'running',
          progress: 0,
          cursor: 0,
          total: 61,
          updatedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
        },
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/has not advanced since/)).toBeTruthy());
      expect(screen.getByRole('button', { name: 'Retry preparation' })).toBeTruthy();
    });

    it('says a rejected key is rejected and points at the field', async () => {
      stubVisualFetch({
        available: true,
        backend: 'twelvelabs',
        counts: {},
        indexedAssets: 0,
        totalAssets: 4,
        keyConfigured: true,
        lastJob: {
          jobId: 'job-1',
          state: 'failed',
          progress: 0,
          error: 'invalid_api_key',
          cursor: 0,
          total: 4,
          updatedAt: new Date().toISOString(),
        },
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/That key was rejected/)).toBeTruthy());
    });

    it('offers no recovery action when nothing has gone wrong', async () => {
      // The product's contract is that there is no manual indexing step. Recovery is
      // recovery from a NAMED failure, never a general "Index now".
      stubVisualFetch({
        available: true,
        backend: 'sqlite-vec',
        counts: { assets: 4 },
        indexedAssets: 4,
        totalAssets: 4,
        keyConfigured: true,
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/4\/4 assets prepared/)).toBeTruthy());
      expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    });

    it('reports a stopped preparation job as a failure, never as progress', async () => {
      // The reported defect's most misleading symptom: a job that had already
      // given up (three retries, same provider error) rendered as a blue
      // "running" badge reading `0/61 assets prepared · 0%`, forever.
      stubVisualFetch({
        available: true,
        backend: 'twelvelabs',
        counts: { videos: 0 },
        indexedAssets: 0,
        totalAssets: 61,
        keyConfigured: true,
        lastJob: {
          jobId: 'job-1',
          state: 'failed',
          progress: 0,
          error: 'TwelveLabs API error (HTTP 404) (resource_not_exists).',
          cursor: 0,
          total: 61,
          updatedAt: '2026-08-27T19:28:47Z',
        },
      });
      openAiForProject('p1');
      await waitFor(() =>
        expect(screen.getByText(/Preparation stopped: TwelveLabs API error/)).toBeTruthy(),
      );
      expect(screen.queryByText(/· 0%/)).toBeNull();
    });

    describe('says whether the keys or the service failed', () => {
      const stopped = (over: Record<string, unknown>) =>
        stubVisualFetch({
          available: true,
          backend: 'sqlite-vec',
          counts: {},
          indexedAssets: 0,
          totalAssets: 3,
          keyConfigured: true,
          coverage: { measured: 9, labelled: 0, described: 9, total: 9 },
          ...over,
        });

      it('names a gone embeddings service, and says the keys are not the problem', async () => {
        applyBrowserUpdate({ nvidiaEmbeddings: 'nvapi-1' });
        stopped({
          reason: 'the embeddings service answered HTTP 410 (gone)',
          lastJob: {
            jobId: 'job-1',
            state: 'done',
            progress: 1,
            cursor: 3,
            total: 3,
            updatedAt: new Date().toISOString(),
          },
        });
        openAiForProject('p1');
        await waitFor(() =>
          expect(
            screen.getByText(
              'measured 9/9 · labelled 0/9 · described 9/9. The embeddings service FramePilot uses is no longer available, so new footage cannot be searched by what is on screen. This is not a problem with your keys. For video, a TwelveLabs key in Settings brings that search back.',
            ),
          ).toBeTruthy(),
        );
        expect(screen.getByRole('button', { name: 'Retry preparation' })).toBeTruthy();
      });

      it('sends an account without access to the account, not away from the keys', async () => {
        applyBrowserUpdate({ nvidiaEmbeddings: 'nvapi-1' });
        stopped({
          reason:
            'the embeddings service answered HTTP 404 (this account has no access to the model)',
        });
        openAiForProject('p1');
        await waitFor(() =>
          expect(
            screen.getByText(
              "measured 9/9 · labelled 0/9 · described 9/9. The NVIDIA account behind your embeddings key does not have access to the embeddings model FramePilot uses, so new footage cannot be searched by what is on screen. Access is granted to that account on NVIDIA's site. Until then, a TwelveLabs key in Settings brings that search back for video.",
            ),
          ).toBeTruthy(),
        );
        expect(screen.queryByText(/not a problem with your keys/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Retry preparation' })).toBeTruthy();
      });

      it('does not claim to embed frames while the rest of that job runs', async () => {
        stopped({
          reason: 'the embeddings service answered HTTP 410 (gone)',
          lastJob: {
            jobId: 'job-1',
            state: 'running',
            progress: 0.5,
            cursor: 3,
            total: 3,
            updatedAt: new Date().toISOString(),
          },
        });
        openAiForProject('p1');
        await waitFor(() =>
          expect(screen.getByText(/50%, reading the rest of the footage\.$/)).toBeTruthy(),
        );
        expect(screen.queryByText(/embedding frames/)).toBeNull();
      });

      it('gives failing keys their own sentence, never the engine token', async () => {
        stopped({
          coverage: { measured: 3, labelled: 0, described: 0, total: 9 },
          lastJob: {
            jobId: 'job-1',
            state: 'failed',
            progress: 0.5,
            error: 'all_keys_failing',
            cursor: 3,
            total: 3,
            updatedAt: new Date().toISOString(),
          },
        });
        openAiForProject('p1');
        await waitFor(() =>
          expect(
            screen.getByText(
              /Preparation stopped: Every footage-understanding key is failing right now: rejected or rate-limited\. Check the keys in Settings, or wait and try again\.$/,
            ),
          ).toBeTruthy(),
        );
        expect(screen.queryByText(/all_keys_failing/)).toBeNull();
      });
    });

    it('reads a cancelled preparation as idle, not as a fault', async () => {
      stubVisualFetch({
        available: true,
        backend: 'sqlite-vec',
        counts: { assets: 1 },
        indexedAssets: 1,
        totalAssets: 4,
        keyConfigured: true,
        lastJob: {
          jobId: 'job-2',
          state: 'failed',
          progress: 0.25,
          error: 'cancelled by user',
          cursor: 1,
          total: 4,
          updatedAt: '2026-08-27T19:28:47Z',
        },
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/Preparation was cancelled/)).toBeTruthy());
    });

    it('says an empty project is idle rather than perpetually running', async () => {
      stubVisualFetch({
        available: true,
        backend: 'sqlite-vec',
        counts: { assets: 0 },
        indexedAssets: 0,
        totalAssets: 0,
        keyConfigured: true,
      });
      openAiForProject('p1');
      await waitFor(() => expect(screen.getByText(/No media to prepare yet/)).toBeTruthy());
    });

    it('reports an unreachable engine honestly (no fake success)', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('ECONNREFUSED');
        }),
      );
      openAiForProject('p1');
      await waitFor(() =>
        expect(screen.getByText(/media engine is currently unreachable/)).toBeTruthy(),
      );
    });
  });
  it('resets every preference to defaults', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Seconds' }));
    expect(loadSettings().timeDisplay).toBe('seconds');
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(loadSettings().timeDisplay).toBe('timecode');
  });

  it('opens on the requested tab via initialSection (H2 deep-link)', () => {
    render(
      <SettingsProvider>
        <SettingsDialog open initialSection="ai" onClose={() => {}} />
      </SettingsProvider>,
    );
    const aiTab = screen.getByRole('tab', { name: 'AI' });
    expect(aiTab.getAttribute('aria-selected')).toBe('true');
  });

  it('supports roving keyboard navigation between settings sections', () => {
    open();
    const displayTab = screen.getByRole('tab', { name: 'Display' });
    displayTab.focus();
    fireEvent.keyDown(displayTab, { key: 'ArrowDown' });

    const editingTab = screen.getByRole('tab', { name: 'Editing' });
    expect(editingTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(editingTab);
    expect(screen.getByRole('heading', { name: 'Timeline behavior' })).toBeTruthy();
  });

  it('surfaces local, provider, and footage readiness without exposing secrets', () => {
    render(
      <SettingsProvider>
        <SettingsDialog open projectId="project-1" onClose={() => {}} />
      </SettingsProvider>,
    );
    const readiness = screen.getByRole('complementary', { name: 'System readiness' });
    expect(readiness.textContent).toContain('PreferencesLocal');
    // UX-11: a stored credential earns "key saved", not a claim that it works.
    expect(readiness.textContent).toContain('AI providerOffline mock · key saved');
    expect(readiness.textContent).toContain('FootageProject open');
  });

  it('upgrades the provider row only once that provider has actually answered (UX-11)', () => {
    recordProviderSuccess('mock', new Date('2026-08-29T10:00:00Z'));
    render(
      <SettingsProvider>
        <SettingsDialog open projectId="project-1" onClose={() => {}} />
      </SettingsProvider>,
    );
    const readiness = screen.getByRole('complementary', { name: 'System readiness' });
    expect(readiness.textContent).toContain('AI providerOffline mock');
    expect(readiness.textContent).not.toContain('key saved');
    // A success for a DIFFERENT provider must not vouch for this one.
    clearProviderHealth();
    recordProviderSuccess('deepseek');
    cleanup();
    render(
      <SettingsProvider>
        <SettingsDialog open projectId="project-1" onClose={() => {}} />
      </SettingsProvider>,
    );
    expect(screen.getByRole('complementary', { name: 'System readiness' }).textContent).toContain(
      'key saved',
    );
  });

  it('closes on Escape', () => {
    let open = true;
    render(
      <SettingsProvider>
        <SettingsDialog open onClose={() => (open = false)} />
      </SettingsProvider>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(open).toBe(false);
  });

  it('edits a cross-project preference in Memory and persists it (K5.1b)', () => {
    open();
    fireEvent.click(screen.getByText('Memory'));
    const caption = screen.getByLabelText('Caption style');
    fireEvent.change(caption, { target: { value: 'karaoke' } });
    fireEvent.blur(caption);
    expect(loadUserMemory().captionStyle).toBe('karaoke');

    const platforms = screen.getByLabelText('Favourite export platforms');
    fireEvent.change(platforms, { target: { value: 'reels, shorts' } });
    fireEvent.blur(platforms);
    expect(loadUserMemory().favoriteExportPlatforms).toEqual(['reels', 'shorts']);
  });

  it('shows local whisper-cli status and offers Set up when the model is missing (H0.1)', async () => {
    const calls: string[] = [];
    stubAsrFetch((url) => {
      calls.push(url);
      if (url.includes('/asr/status')) return { ok: true, status: 200, json: ASR_STATUS_MISSING };
      if (url.includes('/asr/setup/progress'))
        return { ok: true, status: 200, json: IDLE_PROGRESS };
      return { ok: true, status: 200, json: { model: 'base.en', path: '/x' } };
    });
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() =>
      expect(screen.getByText('One-time 141.1 MB model download required.')).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await waitFor(() => expect(calls.some((u) => u.endsWith('/asr/setup'))).toBe(true));
  });

  it('uses the signed Capability Pack approval path in desktop instead of Python setup', async () => {
    const calls: string[] = [];
    stubAsrFetch((url) => {
      calls.push(url);
      if (url.includes('/asr/status')) return { ok: true, status: 200, json: ASR_STATUS_MISSING };
      if (url.includes('/asr/setup/progress'))
        return { ok: true, status: 200, json: IDLE_PROGRESS };
      return { ok: false, status: 500, json: { error: 'legacy setup must not run' } };
    });
    const identity = {
      id: 'framepilot.local-whisper',
      version: '1.0.0',
      releaseDigest: 'a'.repeat(64),
      artifactDigest: 'b'.repeat(64),
      os: 'darwin' as const,
      arch: 'arm64' as const,
    };
    const host = {
      capabilityPackPropose: vi.fn(async () => ({
        ok: true as const,
        proposal: {
          proposalId: 'c'.repeat(64),
          identity,
          capabilities: ['asr.whisper.local'],
          displayName: 'Local Whisper',
          description: 'Local professional transcription.',
          downloadBytes: 574_041_195,
          installedBytes: 620_000_000,
          licenses: [{ spdx: 'MIT', name: 'MIT', noticeUrl: 'https://example.com' }],
          privacy: {
            execution: 'local' as const,
            mediaLeavesDevice: false,
            disclosure: 'Runs locally.',
          },
        },
      })),
      capabilityPackInstall: vi.fn(async () => ({ ok: true as const, operationId: 'operation-1' })),
      onCapabilityPackProgress: vi.fn(() => () => undefined),
    } as unknown as FramePilotBridge;
    window.framepilot = host;
    open();
    fireEvent.click(screen.getByText('AI'));
    await screen.findByRole('button', { name: 'Set up' });

    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(await screen.findByText(/Local Whisper · 547\.4 MB/)).toBeTruthy();
    expect(calls.some((url) => url.endsWith('/asr/setup'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Approve exact version and download' }));
    await waitFor(() =>
      expect(host.capabilityPackInstall).toHaveBeenCalledWith({
        proposalId: 'c'.repeat(64),
        identity,
        approvedSizeBytes: 574_041_195,
        approvedLicenseSpdx: ['MIT'],
        approvedMediaEgress: false,
        approvedAt: expect.any(String),
      }),
    );
  });

  it('shows a real byte-level progress bar while the model downloads', async () => {
    let releaseSetup = (): void => {};
    const setupSettled = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    let downloaded = 0;
    let started = false;
    stubAsrFetch((url) => {
      if (url.includes('/asr/status')) return { ok: true, status: 200, json: ASR_STATUS_MISSING };
      if (url.includes('/asr/setup/progress')) {
        if (!started) return { ok: true, status: 200, json: IDLE_PROGRESS };
        downloaded += 20_000_000;
        return {
          ok: true,
          status: 200,
          json: {
            state: 'downloading',
            model: 'base.en',
            downloadedBytes: downloaded,
            totalBytes: 147_964_211,
            error: null,
          },
        };
      }
      started = true;
      return { ok: true, status: 200, json: { model: 'base.en', path: '/x' }, wait: setupSettled };
    });
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));

    // Real measured progress, not a spinner: a determinate bar whose value tracks the
    // engine's byte counts. The exact percent depends on how many polls have landed, so
    // assert the properties that matter rather than one frame of the animation.
    const bar = await screen.findByRole('progressbar');
    await waitFor(() => expect(Number(bar.getAttribute('aria-valuenow'))).toBeGreaterThan(0));
    const percent = Number(bar.getAttribute('aria-valuenow'));
    expect(percent).toBeLessThanOrEqual(100);
    expect(screen.getByText(`Downloading local model · ${percent}%`)).toBeTruthy();
    expect(bar.className).not.toContain('indeterminate');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe(`${percent}%`);

    releaseSetup();
  });

  it('offers Cancel mid-download and reports that nothing was installed', async () => {
    let releaseSetup = (): void => {};
    const setupSettled = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    let cancelled = false;
    let started = false;
    stubAsrFetch((url) => {
      if (url.includes('/asr/status')) return { ok: true, status: 200, json: ASR_STATUS_MISSING };
      if (url.includes('/asr/setup/cancel')) {
        cancelled = true;
        return { ok: true, status: 200, json: { ...IDLE_PROGRESS, state: 'cancelled' } };
      }
      if (url.includes('/asr/setup/progress')) {
        if (!started) return { ok: true, status: 200, json: IDLE_PROGRESS };
        return {
          ok: true,
          status: 200,
          json: {
            state: cancelled ? 'cancelled' : 'downloading',
            model: 'base.en',
            downloadedBytes: 1_000_000,
            totalBytes: 147_964_211,
            error: null,
          },
        };
      }
      started = true;
      return { ok: false, status: 409, json: { detail: 'cancelled' }, wait: setupSettled };
    });
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));

    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    fireEvent.click(cancel);
    releaseSetup();

    await waitFor(() =>
      expect(
        screen.getByText(/Setup cancelled. The local model was not installed\./),
      ).toBeTruthy(),
    );
  });

  it('adopts a setup already running in the engine when the dialog is reopened', async () => {
    stubAsrFetch((url) => {
      if (url.includes('/asr/status')) return { ok: true, status: 200, json: ASR_STATUS_MISSING };
      return {
        ok: true,
        status: 200,
        json: {
          state: 'downloading',
          model: 'base.en',
          downloadedBytes: 74_000_000,
          totalBytes: 147_964_211,
          error: null,
        },
      };
    });
    open();
    fireEvent.click(screen.getByText('AI'));

    const bar = await screen.findByRole('progressbar');
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('50'));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
  });

  it('shows a setup-help popup with a docs link when whisper-cli is missing (H0.1 follow-up)', async () => {
    const calls: string[] = [];
    stubAsrFetch((url) => {
      calls.push(url);
      if (url.includes('/asr/setup/progress'))
        return { ok: true, status: 200, json: IDLE_PROGRESS };
      return {
        ok: true,
        status: 200,
        json: { ...ASR_STATUS_MISSING, binaryAvailable: false, binaryPath: null },
      };
    });
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByText('whisper-cli is not installed.')).toBeTruthy());
    // Pressing Set up must not start a download that cannot succeed; it explains the
    // missing prerequisite inline and links the guide instead.
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(screen.getByText(/Install whisper-cli first, then return here/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open setup guide' })).toHaveProperty(
      'href',
      'https://framepilot.app/docs/local-transcription-setup',
    );
    expect(calls.some((u) => u.endsWith('/asr/setup'))).toBe(false);
  });

  it('shows the engine’s own failure message when setup fails (H0.1 follow-up)', async () => {
    stubAsrFetch((url) => {
      if (url.includes('/asr/status')) return { ok: true, status: 200, json: ASR_STATUS_MISSING };
      if (url.includes('/asr/setup/progress')) {
        return {
          ok: true,
          status: 200,
          json: {
            state: 'error',
            model: 'base.en',
            downloadedBytes: 147_964_211,
            totalBytes: 147_964_211,
            error: "Downloaded model 'base.en' failed checksum verification.",
          },
        };
      }
      return { ok: false, status: 422, json: { detail: 'checksum' } };
    });
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    await waitFor(() => expect(screen.getByText(/checksum/)).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Open setup guide' })).toHaveProperty(
      'href',
      'https://framepilot.app/docs/local-transcription-setup',
    );
  });

  it('reports the local engine unreachable honestly (never fakes readiness)', async () => {
    stubAsrFetch(() => ({ ok: false, status: 500, json: {} }));
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByText('The local engine is unreachable.')).toBeTruthy());
  });

  it('migrates a legacy Groq ASR selection back to Local', async () => {
    stubAsrFetch(() => ({
      ok: true,
      status: 200,
      json: {
        binaryAvailable: true,
        binaryPath: '/x',
        model: 'base.en',
        modelPresent: true,
        modelPath: '/x',
      },
    }));
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByText('Speech-to-text')).toBeTruthy());
    // The retired provider is not selectable and its key field is gone, so a stored
    // legacy preference can only resolve to Local — it cannot keep sending audio out.
    expect(screen.queryByRole('button', { name: 'Groq' })).toBeNull();
    expect(screen.queryByLabelText('Groq speech-to-text API key')).toBeNull();
    expect(screen.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('uses the shared TwelveLabs key for word-level transcription', async () => {
    stubAsrFetch(() => ({
      ok: true,
      status: 200,
      json: {
        binaryAvailable: true,
        binaryPath: '/x',
        model: 'large-v3-turbo-q5_0',
        modelPresent: true,
        modelPath: '/x',
      },
    }));
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByText('Speech-to-text')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'TwelveLabs' }));
    expect(loadSettings().asrProvider).toBe('twelvelabs');
    expect(
      screen.getByText(/same key powers transcription and semantic footage understanding/),
    ).toBeTruthy();
    // Two fields carry this label once TwelveLabs is selected (transcription and media
    // intelligence share the key), so address the transcription one by id.
    const keyField = document.getElementById('asr-twelvelabs-key') as HTMLInputElement;
    fireEvent.change(keyField, { target: { value: 'tlk-shared' } });
    expect(loadBrowserAiConfig().twelveLabs).toBe('tlk-shared');
    expect(keyField).toHaveProperty('type', 'password');
  });

  it('migrates a legacy NVIDIA ASR selection back to Local', async () => {
    stubAsrFetch(() => ({
      ok: true,
      status: 200,
      json: {
        binaryAvailable: true,
        binaryPath: '/x',
        model: 'base.en',
        modelPresent: true,
        modelPath: '/x',
      },
    }));
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByText('Speech-to-text')).toBeTruthy());
    // The retired provider is not selectable and its key field is gone, so a stored
    // legacy preference can only resolve to Local — it cannot keep sending audio out.
    expect(screen.queryByRole('button', { name: 'NVIDIA' })).toBeNull();
    expect(screen.queryByLabelText('NVIDIA speech-to-text API key')).toBeNull();
    expect(screen.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('toggles transcription between on-demand and automatically-on-import', async () => {
    stubAsrFetch(() => ({
      ok: true,
      status: 200,
      json: {
        binaryAvailable: true,
        binaryPath: '/x',
        model: 'base.en',
        modelPresent: true,
        modelPath: '/x',
      },
    }));
    open();
    fireEvent.click(screen.getByText('AI'));
    await waitFor(() => expect(screen.getByText('Speech-to-text')).toBeTruthy());
    expect(loadSettings().transcribeOnImport).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'On import' }));
    expect(loadSettings().transcribeOnImport).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'On demand' }));
    expect(loadSettings().transcribeOnImport).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // Photos & videos (Pexels) — key custody and the quota readout
  // ---------------------------------------------------------------------------

  describe('Photos & videos (Pexels)', () => {
    /**
     * Render inside a real {@link AiConfigProvider}.
     *
     * The other tests get away without one because their keys round-trip through
     * the localStorage fallback. The Pexels key deliberately does not: it is
     * desktop-only and write-only, so the fallback no-ops rather than pretending
     * a browser save worked.
     */
    const openWithAiConfig = (): void => {
      render(
        <SettingsProvider>
          <AiConfigProvider>
            <SettingsDialog open onClose={() => {}} />
          </AiConfigProvider>
        </SettingsProvider>,
      );
    };

    /**
     * A bridge host with a controllable quota snapshot.
     *
     * `aiConfigGet` must return a real `AiConfig` — the provider hands whatever
     * it gets straight to the tree, so a browser-storage shape here would leave
     * the AI section unable to render at all.
     */
    function stubStockHost(
      snapshot: import('@framepilot/shared-types').StockQuotaSnapshot,
      options: { pexelsReady?: boolean } = {},
    ): FramePilotBridge {
      const config = {
        activeProvider: 'nvidia' as const,
        providers: [],
        pexelsReady: options.pexelsReady ?? false,
      };
      const host = {
        stockQuota: vi.fn(async () => snapshot),
        onStockQuotaChanged: vi.fn(() => () => undefined),
        aiConfigGet: vi.fn(async () => config),
        aiConfigSet: vi.fn(async () => config),
      } as unknown as FramePilotBridge;
      window.framepilot = host;
      return host;
    }

    const MONTHLY = {
      limit: 20000,
      remaining: 18431,
      resetAt: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString(),
      observedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
    };

    it('offers a key field with no quota block before a key exists', async () => {
      stubStockHost({ kind: 'no_key' });
      openWithAiConfig();
      fireEvent.click(screen.getByText('AI'));
      expect(await screen.findByLabelText('Pexels API key')).toBeTruthy();
      // No key, no quota to speak of — a bar here would be inventing one.
      expect(screen.queryByRole('progressbar', { name: /Monthly Pexels/ })).toBeNull();
    });

    it('says "not measured yet" rather than showing a guessed maximum', async () => {
      stubStockHost({ kind: 'unmeasured' });
      openWithAiConfig();
      fireEvent.click(screen.getByText('AI'));
      expect(await screen.findByText(/Not measured yet/)).toBeTruthy();
      expect(screen.queryByText(/20,000/)).toBeNull();
    });

    it('renders the monthly figures, the reset, and when it saw them', async () => {
      stubStockHost({ kind: 'measured', monthly: MONTHLY });
      openWithAiConfig();
      fireEvent.click(screen.getByText('AI'));

      expect(await screen.findByText(/18,431 of 20,000 requests left/)).toBeTruthy();
      // "Monthly" is in the label because the hourly cap is invisible to us; a
      // bar labelled just "quota" is a lie waiting for the first 429.
      expect(screen.getByText('Monthly API quota')).toBeTruthy();
      expect(screen.getByText(/^Resets /)).toBeTruthy();
      // Last-observed, not live: the same key used elsewhere moves these.
      expect(screen.getByText(/^As of /)).toBeTruthy();

      const bar = screen.getByRole('progressbar', { name: 'Monthly Pexels API quota remaining' });
      expect(bar.getAttribute('aria-valuenow')).toBe('92');
    });

    it('states the hourly limit beside a healthy monthly bar, not instead of it', async () => {
      stubStockHost({
        kind: 'hourly_limited',
        monthly: { ...MONTHLY, remaining: 19400 },
        since: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
        retryAfterSeconds: 120,
      });
      openWithAiConfig();
      fireEvent.click(screen.getByText('AI'));

      // Both facts are true at once, and the panel has to hold both.
      expect(await screen.findByText(/19,400 of 20,000 requests left/)).toBeTruthy();
      expect(screen.getByText('Hourly limit')).toBeTruthy();
      expect(screen.getByText(/roughly 200 requests an hour/)).toBeTruthy();
      expect(screen.getByText(/Retry in about 2 min/)).toBeTruthy();
    });

    it('saves a key through to the main-process store', async () => {
      const host = stubStockHost({ kind: 'unmeasured' });
      openWithAiConfig();
      fireEvent.click(screen.getByText('AI'));

      const field = await screen.findByLabelText('Pexels API key');
      fireEvent.change(field, { target: { value: '  563492ad-secret  ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save Pexels API key' }));

      await waitFor(() =>
        expect(host.aiConfigSet).toHaveBeenCalledWith(
          expect.objectContaining({ pexelsApiKey: '563492ad-secret' }),
        ),
      );
    });

    it('opens with the key field in view and focused when asked for it', async () => {
      stubStockHost({ kind: 'no_key' });
      const scrolled = vi.fn();
      const scrollIntoView = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = scrolled;
      render(
        <SettingsProvider>
          <AiConfigProvider>
            <SettingsDialog open initialSection="ai" focusField="pexels-key" onClose={() => {}} />
          </AiConfigProvider>
        </SettingsProvider>,
      );
      const field = await screen.findByLabelText('Pexels API key');
      await waitFor(() => expect(document.activeElement).toBe(field));
      expect(scrolled).toHaveBeenCalled();
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
    });

    it('never renders the key back, because it is write-only', async () => {
      stubStockHost({ kind: 'measured', monthly: MONTHLY }, { pexelsReady: true });
      openWithAiConfig();
      fireEvent.click(screen.getByText('AI'));

      // The custody boundary, visible in the UI: there is a state, not a value.
      expect(await screen.findByText('Configured')).toBeTruthy();
      expect(screen.queryByLabelText('Pexels API key')).toBeNull();
      expect(screen.getByRole('button', { name: 'Replace the Pexels API key' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Clear the Pexels API key' })).toBeTruthy();
    });
  });
});

describe('Memory — this project', () => {
  const projectWithMemory = () =>
    ({
      id: 'p1',
      name: 'p1',
      version: 1,
      fps: 30,
      resolution: { width: 1080, height: 1920 },
      assets: [],
      folders: [],
      timeline: {
        tracks: [
          { id: 'v1', type: 'video', clips: [{ id: 'c1', assetId: 'a', trackId: 'v1', start: 0, end: 2, sourceStart: 0, sourceEnd: 2, effects: [], keyframes: [] }] },
          { id: 'cap', type: 'caption', clips: [] },
        ],
      },
      transcript: [],
      markers: [{ id: 'm1', time: 0, label: 'Hook' }],
      aiMemory: {
        captionStyle: 'white chip, dark ink',
        preferredPacing: 'fast',
        exportPlatforms: ['reels'],
        acceptedEdits: [{ patchId: 'a', reason: 'ok' }],
        rejectedEdits: [],
        provenance: { captionStyle: { source: 'user', turn: 2 } },
      },
      history: [],
    }) as unknown as import('@framepilot/timeline-schema').Project;

  const openMemory = (onApplyPatch = vi.fn()) => {
    render(
      <SettingsProvider>
        <AiConfigProvider>
          <SettingsDialog
            open
            onClose={() => {}}
            initialSection="memory"
            projectId="p1"
            project={projectWithMemory()}
            onApplyPatch={onApplyPatch}
          />
        </AiConfigProvider>
      </SettingsProvider>,
    );
    return onApplyPatch;
  };

  it('shows the preferences saved on the project, with where they came from', () => {
    openMemory();
    const list = screen.getByLabelText('Project memory');
    expect(list.tagName).toBe('DL');
    expect(list.textContent).toContain('white chip, dark ink');
    expect(list.textContent).toContain('you said so');
    expect(list.textContent).toContain('fast');
    expect(list.textContent).toContain('reels');
    expect(list.textContent).toContain('1 accepted · 0 rejected');
  });

  it('resets AI memory only after confirming, as one set_ai_memory patch', () => {
    const apply = openMemory();
    fireEvent.click(screen.getByRole('button', { name: 'Reset AI memory' }));
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Reset AI memory' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset AI memory' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0].operations).toEqual([{ type: 'set_ai_memory', memory: {} }]);
  });

  it('resets the timeline as one patch removing every track and marker', () => {
    const apply = openMemory();
    expect(screen.getByText(/Removes 2 tracks, 1 clip and 1 marker/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset timeline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0].operations.map((op: { type: string }) => op.type)).toEqual([
      'remove_layer',
      'remove_layer',
      'remove_marker',
    ]);
  });

  it('offers nothing to reset without a project', () => {
    render(
      <SettingsProvider>
        <AiConfigProvider>
          <SettingsDialog open onClose={() => {}} initialSection="memory" />
        </AiConfigProvider>
      </SettingsProvider>,
    );
    expect(screen.getByText('Open a project to see what it remembers.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Reset timeline' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

/**
 * Settings → Privacy: the only control over the local diagnostics log, and the one place that
 * says where it is written. Before this section the switch was an environment variable a
 * packaged app never sees.
 */
describe('SettingsDialog privacy section', () => {
  it('shows the diagnostics switch off, turns it on through the host, and names the file', async () => {
    const setTelemetryPreference = vi.fn(async (enabled: boolean) => ({
      enabled,
      logPath: '/home/u/.config/FramePilot/telemetry.log',
    }));
    window.framepilot = {
      telemetryPreference: vi.fn(async () => ({
        enabled: false,
        logPath: '/home/u/.config/FramePilot/telemetry.log',
      })),
      setTelemetryPreference,
    } as unknown as FramePilotBridge;

    open();
    fireEvent.click(screen.getByRole('tab', { name: 'Privacy' }));

    const toggle = await screen.findByRole('switch', { name: 'Keep a local diagnostics log' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(screen.getByTestId('telemetry-log-path').textContent).toContain(
      '/home/u/.config/FramePilot/telemetry.log',
    );

    fireEvent.click(toggle);
    await waitFor(() => expect(setTelemetryPreference).toHaveBeenCalledWith(true));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  });

  it('says the browser keeps no log instead of offering a switch that does nothing', async () => {
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'Privacy' }));

    expect(screen.queryByRole('switch', { name: 'Keep a local diagnostics log' })).toBeNull();
    expect(await screen.findByText(/browser build keeps no diagnostics log/i)).toBeTruthy();
  });
});
