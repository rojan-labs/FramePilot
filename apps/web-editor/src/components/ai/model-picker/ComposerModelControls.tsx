/**
 * The model and effort the next message runs with, as two buttons in the composer.
 *
 * The one place either is chosen. Settings → AI holds what connects a provider: keys, sign-in
 * and server addresses.
 */
import { type JSX, useState } from 'react';
import { useAiConfig } from '../../../editor/useAiConfig.js';
import { EffortPicker } from './EffortPicker.js';
import { ModelPicker } from './ModelPicker.js';
import {
  activeProviderOf,
  effortForModel,
  effortsFor,
  isLoginProvider,
  type ModelChoice,
} from './modelChoices.js';
import { loadRecentModels, rememberModel } from './recentModels.js';

export interface ComposerModelControlsProps {
  /** Opens Settings → AI, where providers are connected. */
  readonly onOpenSettings?: () => void;
}

export function ComposerModelControls({ onOpenSettings }: ComposerModelControlsProps): JSX.Element {
  const { config, selectModel, setReasoningEffort, modelCatalogs, loadModelCatalog } =
    useAiConfig();
  const [recentModels, setRecentModels] = useState(loadRecentModels);
  const active = activeProviderOf(config);
  const loginProvider = active && isLoginProvider(active.name) ? active.name : undefined;
  const efforts = active ? effortsFor(active, modelCatalogs[loginProvider ?? 'openai-codex']) : [];

  const onSelect = ({ provider, id }: ModelChoice): void => {
    const info = config.providers.find((candidate) => candidate.name === provider);
    const listed = isLoginProvider(provider)
      ? modelCatalogs[provider]?.models.find((model) => model.id === id)
      : undefined;
    const effort = effortForModel(info?.reasoningEffort, listed);
    selectModel({
      provider,
      model: id,
      ...(effort === info?.reasoningEffort || effort === undefined
        ? {}
        : { reasoningEffort: effort }),
    });
    setRecentModels((recents) => rememberModel(recents, provider, id));
  };

  return (
    <div className="ai-model-controls">
      <ModelPicker
        config={config}
        catalogs={modelCatalogs}
        recentModels={recentModels}
        onLoadCatalog={loadModelCatalog}
        onSelect={onSelect}
        {...(onOpenSettings ? { onOpenSettings } : {})}
      />
      {active && loginProvider && efforts.length > 0 ? (
        <EffortPicker
          provider={loginProvider}
          value={active.reasoningEffort}
          efforts={efforts}
          onChange={(effort) => setReasoningEffort(loginProvider, effort)}
          onOpen={() => loadModelCatalog(loginProvider)}
        />
      ) : null}
    </div>
  );
}
