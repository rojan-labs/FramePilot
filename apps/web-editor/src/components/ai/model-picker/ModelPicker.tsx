/**
 * The model button in the composer and the list it opens.
 *
 * One list across every connected provider, so changing model and changing provider are the
 * same action. Connecting a provider is Settings' job, and the last row goes there.
 *
 * Accessibility: focus moves into the search field, a `combobox` that drives the `listbox`
 * through `aria-activedescendant`. Arrows and Home/End move, Enter chooses, Escape closes and
 * returns focus to the button.
 */
import {
  type JSX,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { AiConfig, AiLoginProviderName } from '@framepilot/shared-types';
import type { ModelCatalogs } from '../../../editor/useAiConfig.js';
import { Check, ChevronDown, ICON_SIZE, Plus, Search } from '../../icons.js';
import { useAnchoredPopover } from '../../useAnchoredPopover.js';
import {
  activeProviderOf,
  isLoginProvider,
  modelGroups,
  modelLabel,
  type ModelChoice,
  type PickerChoice,
} from './modelChoices.js';
import type { RecentModels } from './recentModels.js';
import './ModelPicker.css';

export interface ModelPickerProps {
  readonly config: AiConfig;
  readonly catalogs: ModelCatalogs;
  readonly recentModels: RecentModels;
  readonly onLoadCatalog: (name: AiLoginProviderName) => void;
  readonly onSelect: (choice: ModelChoice) => void;
  /** Opens Settings → AI. Omitted where there is no settings dialog. */
  readonly onOpenSettings?: () => void;
}

export function ModelPicker({
  config,
  catalogs,
  recentModels,
  onLoadCatalog,
  onSelect,
  onOpenSettings,
}: ModelPickerProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const provider = activeProviderOf(config);
  const catalog =
    provider && isLoginProvider(provider.name) ? catalogs[provider.name] : undefined;
  const label = provider ? modelLabel(provider.model, catalog?.models) : 'Choose model';

  const groups = useMemo(
    () => (open ? modelGroups({ config, catalogs, recentModels, query }) : []),
    [open, config, catalogs, recentModels, query],
  );
  const choices = useMemo(() => groups.flatMap((group) => group.choices), [groups]);
  // While typing, the first match is what Enter should take; at rest it is the current model.
  const restingChoice =
    (query.trim() === ''
      ? choices.find((choice) => choice.kind === 'model' && choice.current)
      : undefined) ?? choices[0];
  const activeChoice = choices.find((choice) => choice.key === activeKey) ?? restingChoice;
  const optionId = (choice: PickerChoice): string => `${listId}-${choices.indexOf(choice)}`;

  const dismiss = useCallback(() => setOpen(false), []);
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const coords = useAnchoredPopover({
    open,
    triggerRef,
    popoverRef,
    prefer: 'up',
    onDismiss: dismiss,
    contentKey: groups
      .map((group) => `${group.choices.length}${group.loading}${group.error ?? ''}`)
      .join(),
  });

  const openPicker = (): void => {
    setQuery('');
    setActiveKey(null);
    setOpen(true);
    if (provider && isLoginProvider(provider.name)) onLoadCatalog(provider.name);
  };

  // Hidden until placed, and a hidden field cannot take focus.
  const placed = coords !== null;
  useEffect(() => {
    if (open && placed) inputRef.current?.focus();
  }, [open, placed]);

  const activeOptionId = activeChoice ? optionId(activeChoice) : undefined;
  useEffect(() => {
    if (!open || activeOptionId === undefined) return;
    document.getElementById(activeOptionId)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, placed, activeOptionId]);

  const choose = (choice: PickerChoice): void => {
    if (choice.kind === 'load') {
      onLoadCatalog(choice.provider);
      return;
    }
    onSelect(choice);
    close();
  };

  const moveTo = (index: number): void => {
    const next = choices[(index + choices.length) % choices.length];
    if (next) setActiveKey(next.key);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    // Tab leaves for the settings row, and past the last control it closes the list.
    if (event.target !== inputRef.current) return;
    const index = activeChoice ? choices.indexOf(activeChoice) : -1;
    const target = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: choices.length - 1 }[
      event.key
    ];
    if (target !== undefined) {
      // Home and End belong to the text while there is any.
      if (query !== '' && (event.key === 'Home' || event.key === 'End')) return;
      event.preventDefault();
      moveTo(target);
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (activeChoice) choose(activeChoice);
    }
  };

  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget;
    if (next && !event.currentTarget.contains(next) && next !== triggerRef.current) dismiss();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="ai-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={provider ? `Model: ${label}` : label}
        onClick={() => (open ? dismiss() : openPicker())}
      >
        <span className="ai-picker-trigger-label">{label}</span>
        <ChevronDown size={ICON_SIZE.sm} aria-hidden="true" className="ai-picker-caret" />
      </button>
      {open &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Choose a model"
            className="ai-picker"
            data-side={coords?.side}
            style={{
              top: coords?.top ?? 0,
              left: coords?.left ?? 0,
              visibility: placed ? 'visible' : 'hidden',
            }}
            onKeyDown={onKeyDown}
            onBlur={onBlur}
          >
            <div className="ai-picker-search">
              <Search size={ICON_SIZE.sm} aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-label="Search models"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={activeOptionId}
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                placeholder="Search, or paste a model id"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveKey(null);
                }}
              />
            </div>

            <div id={listId} role="listbox" aria-label="Models" className="ai-picker-list">
              {groups.map((group) => (
                <div
                  key={group.provider}
                  role="group"
                  aria-label={group.label}
                  className="ai-picker-group"
                >
                  <div className="ai-picker-group-label" aria-hidden="true">
                    {group.label}
                  </div>
                  {group.choices.map((choice) => (
                    <div
                      key={choice.key}
                      id={optionId(choice)}
                      role="option"
                      aria-selected={choice.kind === 'model' && choice.current}
                      className="ai-picker-option"
                      data-active={choice === activeChoice ? '' : undefined}
                      data-kind={choice.kind}
                      onMouseMove={() => setActiveKey(choice.key)}
                      onClick={() => choose(choice)}
                    >
                      <span className="ai-picker-option-text">
                        <span className="ai-picker-option-label">{choice.label}</span>
                        {choice.kind === 'model' && choice.note ? (
                          <span className="ai-picker-option-note">{choice.note}</span>
                        ) : null}
                      </span>
                      {choice.kind === 'model' && choice.current ? (
                        <Check
                          size={ICON_SIZE.sm}
                          aria-hidden="true"
                          className="ai-picker-option-check"
                        />
                      ) : null}
                    </div>
                  ))}
                  {group.loading ? (
                    <p className="ai-picker-status" role="status">
                      Reading your account's models…
                    </p>
                  ) : null}
                  {group.error ? (
                    <p className="ai-picker-status" role="alert">
                      {group.error}
                    </p>
                  ) : null}
                </div>
              ))}
              {groups.length === 0 ? (
                <p className="ai-picker-status">
                  {query.trim() === ''
                    ? 'Connect a provider to choose a model.'
                    : 'No model matches. Paste a full model id to use it.'}
                </p>
              ) : null}
            </div>

            {onOpenSettings ? (
              <button
                type="button"
                className="ai-picker-connect"
                onClick={() => {
                  dismiss();
                  onOpenSettings();
                }}
              >
                <Plus size={ICON_SIZE.sm} aria-hidden="true" />
                Connect a provider
              </button>
            ) : null}
          </div>,
          document.body,
        )}
    </>
  );
}
