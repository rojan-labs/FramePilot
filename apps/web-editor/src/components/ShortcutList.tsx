/**
 * Searchable, grouped keyboard-shortcut list (plan 3.4 Part 3 / Part 6).
 *
 * Generated entirely from the {@link SHORTCUTS} registry so it can never drift
 * from the keys the handler actually honours. Used both by the `?` help overlay
 * ({@link ShortcutHelp}) and the Settings dialog's Keyboard section, so there is
 * one rendering of the cheat-sheet in the app.
 */
import { type JSX, useMemo, useState } from 'react';
import {
  type PanelKey,
  type Shortcut,
  type ShortcutGroup,
  PANEL_KEYS,
  SHORTCUTS,
  formatChord,
  isMacPlatform,
} from '../editor/shortcuts.js';
import { ICON_SIZE, Search } from './icons.js';

/**
 * Display order of the registry groups.
 *
 * Exported so a test can assert it covers every group the registry declares:
 * 'Tools' was missing here for as long as the Blade tool has existed, and the
 * only symptom was that B simply did not appear in the `?` overlay or in
 * Settings — a shortcut nobody could discover.
 */
export const GROUP_ORDER: readonly ShortcutGroup[] = [
  'Tools',
  'Transport',
  'Editing',
  'Selection',
  'Markers',
  'View',
  'History',
  'AI',
  'Help',
];

/** Does a shortcut match the search query (over label, group, and key glyphs)? */
function matches(shortcut: Shortcut | PanelKey, query: string, isMac: boolean): boolean {
  if (query === '') return true;
  const haystack = [
    shortcut.label,
    'group' in shortcut ? shortcut.group : shortcut.panel,
    ...shortcut.keys.map((chord) => formatChord(chord, isMac)),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(query.toLowerCase());
}

export interface ShortcutListProps {
  /** Optional ref to focus the search field (the overlay autofocuses it). */
  readonly searchRef?: React.RefObject<HTMLInputElement | null>;
}

export function ShortcutList({ searchRef }: ShortcutListProps): JSX.Element {
  const [query, setQuery] = useState('');
  const isMac = useMemo(() => isMacPlatform(), []);

  const grouped = useMemo(() => {
    const global = GROUP_ORDER.map(
      (group): { group: string; items: readonly (Shortcut | PanelKey)[] } => ({
        group,
        items: SHORTCUTS.filter((s) => s.group === group && matches(s, query, isMac)),
      }),
    );
    // Panel keys after the global ones: they work only with focus inside their panel.
    const panels = [...new Set(PANEL_KEYS.map((key) => key.panel))].map((panel) => ({
      group: panel,
      items: PANEL_KEYS.filter((key) => key.panel === panel && matches(key, query, isMac)),
    }));
    return [...global, ...panels].filter((section) => section.items.length > 0);
  }, [query, isMac]);

  return (
    <>
      <div className="shortcut-search">
        <Search size={ICON_SIZE.sm} aria-hidden="true" />
        <input
          ref={searchRef}
          type="text"
          value={query}
          placeholder="Search shortcuts…"
          aria-label="Search shortcuts"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="shortcut-groups">
        {grouped.length === 0 && <p className="panel-empty">No shortcuts match “{query}”.</p>}
        {grouped.map(({ group, items }) => (
          <section key={group} className="shortcut-group" aria-label={group}>
            <h3>{group}</h3>
            <ul>
              {items.map((shortcut) => (
                <li key={shortcut.id}>
                  <span className="shortcut-label">{shortcut.label}</span>
                  <span className="shortcut-keys">
                    {shortcut.keys.map((chord) => (
                      <kbd key={chord} className="tabular">
                        {formatChord(chord, isMac)}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
