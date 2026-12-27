/**
 * Select — token-styled dropdown primitive (master-prompt §4).
 *
 * A keyboard-operable listbox replacing bare `<select>` elements so dropdowns
 * match the design system (and can show icons + shortcut hints + a check on the
 * active option, which native `<option>` cannot). Presentational only: the parent
 * owns `value` and decides what a change means.
 *
 * Accessibility: a `combobox` trigger controls a `listbox` popover of `option`s;
 * the active option carries `aria-selected`. Arrow/Home/End move the highlight,
 * Enter/Space commit, Escape closes, and an outside press dismisses (mirrors
 * {@link Menu}). Typeahead jumps to options by first letter.
 */
import {
  type JSX,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, ReactNode } from 'react';
import { Check, ChevronDown, ICON_SIZE } from './icons.js';
import { useAnchoredPopover } from './useAnchoredPopover.js';

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  /** Optional leading glyph. */
  readonly icon?: ReactNode;
  /** Optional trailing hint (e.g. a keyboard shortcut). */
  readonly hint?: string;
  /**
   * Inline style for the option's label — a font picker draws each family's
   * name in that family, so the list is a specimen rather than a list of names.
   */
  readonly labelStyle?: CSSProperties;
  readonly disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly options: readonly SelectOption<T>[];
  /** Accessible name for the trigger. */
  readonly label: string;
  /** Shown when no option matches `value`. */
  readonly placeholder?: string;
  readonly id?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  /**
   * Direction the option list opens. `down` (default) is normal; `up` opens above
   * the trigger — required when the Select is docked at the bottom of a region so
   * the menu is not clipped/covered by lower-stacked chrome (e.g. the timeline).
   */
  readonly popoverPlacement?: 'down' | 'up';
  /** What the options are, shown above them when the trigger alone does not say. */
  readonly heading?: string;
  /** Called as the list opens, for options that are worth fetching only once asked for. */
  readonly onOpen?: () => void;
}

export function Select<T extends string = string>({
  value,
  onChange,
  options,
  label,
  placeholder = 'Select…',
  id,
  className,
  disabled,
  popoverPlacement = 'down',
  heading,
  onOpen,
}: SelectProps<T>): JSX.Element {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const selected = options.find((o) => o.value === value);

  const close = useCallback(() => setOpen(false), []);
  const openMenu = useCallback(() => {
    const current = options.findIndex((o) => o.value === value);
    setActive(current >= 0 ? current : 0);
    setOpen(true);
    onOpen?.();
  }, [onOpen, options, value]);

  const coords = useAnchoredPopover({
    open,
    triggerRef,
    popoverRef,
    prefer: popoverPlacement,
    onDismiss: close,
    contentKey: options.length,
  });

  const commit = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option || option.disabled) return;
      onChange(option.value);
      setOpen(false);
    },
    [onChange, options],
  );

  /** Step the highlight to the next non-disabled option in `dir`. */
  const move = useCallback(
    (dir: 1 | -1) => {
      setActive((current) => {
        const n = options.length;
        for (let step = 1; step <= n; step += 1) {
          const next = (current + dir * step + n * step) % n;
          if (!options[next]?.disabled) return next;
        }
        return current;
      });
    },
    [options],
  );

  const onTriggerKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (!open) {
        if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openMenu();
        }
        return;
      }
      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          move(1);
          break;
        case 'ArrowUp':
          event.preventDefault();
          move(-1);
          break;
        case 'Home':
          event.preventDefault();
          setActive(0);
          break;
        case 'End':
          event.preventDefault();
          setActive(options.length - 1);
          break;
        case 'Enter':
        case ' ':
          event.preventDefault();
          commit(active);
          break;
        case 'Escape':
          event.preventDefault();
          setOpen(false);
          break;
        default:
          // Typeahead: jump to the first option whose label starts with the key.
          if (event.key.length === 1) {
            const idx = options.findIndex((o) =>
              o.label.toLowerCase().startsWith(event.key.toLowerCase()),
            );
            if (idx >= 0) setActive(idx);
          }
      }
    },
    [active, commit, move, open, openMenu, options],
  );

  const activeId = useMemo(() => `${listId}-opt-${active}`, [listId, active]);

  // Keep the highlighted option in view as the keyboard moves it: a long list
  // (the caption font picker has ~90 families) scrolls inside the popover, and
  // arrow keys or typeahead would otherwise highlight options nobody can see.
  useEffect(() => {
    if (!open) return;
    document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeId, coords]);

  return (
    <div className={`select ${className ?? ''}`}>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        className="select-trigger"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={label}
        aria-activedescendant={open ? activeId : undefined}
        disabled={disabled}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="select-value">
          {selected?.icon && (
            <span className="select-value-icon" aria-hidden="true">
              {selected.icon}
            </span>
          )}
          <span className="select-value-label" style={selected?.labelStyle}>
            {selected ? selected.label : placeholder}
          </span>
        </span>
        <ChevronDown size={ICON_SIZE.sm} aria-hidden="true" className="select-caret" />
      </button>
      {open &&
        createPortal(
          <ul
            ref={popoverRef}
            id={listId}
            role="listbox"
            className="select-popover select-popover--portal"
            data-side={coords?.side}
            aria-label={label}
            style={{
              top: coords?.top ?? 0,
              left: coords?.left ?? 0,
              minWidth: coords?.minWidth,
              // Hide until the first measure lands so it never flashes at (0,0).
              visibility: coords ? 'visible' : 'hidden',
            }}
          >
            {heading !== undefined && (
              <li role="presentation" className="select-heading">
                {heading}
              </li>
            )}
            {options.map((option, index) => (
              <li
                key={option.value}
                id={`${listId}-opt-${index}`}
                role="option"
                aria-selected={option.value === value}
                aria-disabled={option.disabled || undefined}
                className={`select-option${index === active ? ' is-active' : ''}${
                  option.disabled ? ' is-disabled' : ''
                }`}
                onMouseEnter={() => setActive(index)}
                onClick={() => commit(index)}
              >
                {option.icon && (
                  <span className="select-option-icon" aria-hidden="true">
                    {option.icon}
                  </span>
                )}
                <span className="select-option-label" style={option.labelStyle}>
                  {option.label}
                </span>
                {option.hint && <span className="select-option-hint">{option.hint}</span>}
                <span className="select-option-check" aria-hidden="true">
                  {option.value === value && <Check size={ICON_SIZE.sm} />}
                </span>
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </div>
  );
}
