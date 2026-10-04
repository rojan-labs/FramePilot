/**
 * HomeScreen — the full-viewport launch screen shown when no project is open.
 *
 * Its one job is getting back into an edit: almost every launch reopens the last project,
 * so that project is the first, larger tile and plain Enter opens it. Starting something new
 * is the other job, one button (⌘N) away. Everything else is a bin of projects, each shown
 * as its poster inside a black program monitor at the project's own frame shape, so a 9:16
 * short and a 16:9 cut are told apart before a name is read.
 *
 * On desktop the bin pages through every project in the projects folder (recently opened
 * first) and searching loads the rest; see {@link useHomeProjects}. Drawing it never parses
 * a full project file: frames and posters come from main's list.
 */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Button } from '@framepilot/ui';
import { isDesktop, revealProject } from '../editor/bridge.js';
import { mediaSrc } from '../editor/media.js';
import { eventToChord, formatChord, isMacPlatform } from '../editor/shortcuts.js';
import { useSettings } from '../editor/useSettings.js';
import {
  HOME_PROJECT_PAGE_SIZE,
  useHomeProjects,
  type HomeProjectEntry,
} from './useHomeProjects.js';
import {
  aspectLabel,
  fpsLabel,
  frameBox,
  matchesQuery,
  relativeDay,
  relativeMoment,
  sizeLabel,
} from './homeProjectFormat.js';
import { Tooltip } from './Tooltip.js';
import { Contrast, Film, FolderOpen, Plus, Search, X } from './icons.js';
import './HomeScreen.css';

export interface HomeScreenProps {
  readonly onNew: () => void;
  readonly onOpen: () => void;
  readonly onOpenRecent: (path: string) => void;
  /**
   * Why the last open attempt failed, if it did.
   *
   * A project can fail to open for reasons the user can act on — the file was written by
   * a newer FramePilot, it is corrupt, its media has moved — and the main process returns
   * a good typed error for each. The renderer used to log it and return, so clicking a
   * recent project did nothing at all, with no way to tell "nothing happened" from
   * "something is wrong with that file".
   */
  readonly openError?: string | null;
  /** Dismiss the failure notice — it must not outlive the attempt it describes. */
  readonly onDismissOpenError?: () => void;
}

/** Chords the home screen answers to (canonical form, see `eventToChord`). */
const CHORD = {
  newProject: 'mod+n',
  openProject: 'mod+o',
  search: '/',
  findAlt: 'mod+f',
  resume: 'enter',
} as const;

/** Skeleton tiles while the first page loads: one featured plus a row's worth. */
const SKELETON_TILES = 7;

/** Tiles past this index enter together, so a long page never trickles in. */
const MAX_STAGGERED_TILES = 8;

/** True when a key event is typing into a field rather than a command. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  );
}

/** A modal (New project, Settings) owns the keyboard while it is open. */
const modalIsOpen = (): boolean => document.querySelector('[aria-modal="true"]') !== null;

/**
 * The tile to move to from `current` for an arrow key, read from the laid-out grid so it is
 * right however many columns the window allows (and around the double-size first tile).
 */
function neighbourTile(
  tiles: readonly HTMLElement[],
  current: HTMLElement,
  key: string,
): HTMLElement | undefined {
  const index = tiles.indexOf(current);
  if (key === 'ArrowRight') return tiles[index + 1];
  if (key === 'ArrowLeft') return tiles[index - 1];
  if (key === 'Home') return tiles[0];
  if (key === 'End') return tiles[tiles.length - 1];
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return undefined;
  const from = current.getBoundingClientRect();
  const centre = from.left + from.width / 2;
  const below = key === 'ArrowDown';
  const candidates = tiles
    .map((tile) => ({ tile, rect: tile.getBoundingClientRect() }))
    .filter(({ rect }) => (below ? rect.top >= from.bottom - 1 : rect.bottom <= from.top + 1));
  if (candidates.length === 0) return undefined;
  const rowEdge = below
    ? Math.min(...candidates.map(({ rect }) => rect.top))
    : Math.max(...candidates.map(({ rect }) => rect.bottom));
  const row = candidates.filter(({ rect }) =>
    below ? rect.top - rowEdge < 2 : rowEdge - rect.bottom < 2,
  );
  row.sort(
    (a, b) =>
      Math.abs(a.rect.left + a.rect.width / 2 - centre) -
      Math.abs(b.rect.left + b.rect.width / 2 - centre),
  );
  return row[0]?.tile;
}

/** The project's poster, in its own frame shape, inside a black 16:9 monitor. */
function TileMonitor({ entry }: { entry: HomeProjectEntry }): JSX.Element {
  const [posterFailed, setPosterFailed] = useState(false);
  const { frame } = entry;
  const box = frame ? frameBox(frame) : null;
  const showPoster = entry.posterPath !== undefined && !posterFailed;
  return (
    <span className="home-monitor" aria-hidden="true">
      {box && frame ? (
        <span
          className="home-frame"
          data-has-poster={showPoster ? '' : undefined}
          style={{ width: `${box.widthPct}%`, height: `${box.heightPct}%` }}
        >
          {showPoster ? (
            <img
              className="home-poster"
              src={mediaSrc(entry.posterPath!)}
              alt=""
              width={480}
              height={Math.round((480 * frame.height) / frame.width)}
              loading="lazy"
              decoding="async"
              onError={() => setPosterFailed(true)}
            />
          ) : (
            <span className="home-frame-size tabular">{sizeLabel(frame)}</span>
          )}
        </span>
      ) : (
        <Film className="home-monitor-glyph" size={20} />
      )}
    </span>
  );
}

interface ProjectTileProps {
  readonly entry: HomeProjectEntry;
  readonly index: number;
  readonly featured: boolean;
  readonly desktop: boolean;
  readonly revealLabel: string;
  readonly resumeHint: string;
  readonly onOpen: (path: string) => void;
}

const ProjectTile = memo(function ProjectTile({
  entry,
  index,
  featured,
  desktop,
  revealLabel,
  resumeHint,
  onOpen,
}: ProjectTileProps): JSX.Element {
  const { frame } = entry;
  const shape = frame ? aspectLabel(frame.width, frame.height) : null;
  const dateWord = entry.recent ? 'Opened' : 'Changed';
  const facts = frame
    ? [shape, featured ? sizeLabel(frame) : null, fpsLabel(frame.fps)].filter(Boolean).join(' · ')
    : null;
  return (
    <li
      className="home-tile"
      data-featured={featured ? '' : undefined}
      style={{ ['--tile-i' as string]: Math.min(index, MAX_STAGGERED_TILES) }}
    >
      <button
        type="button"
        className="home-tile-open"
        data-tile=""
        title={entry.path}
        onClick={() => onOpen(entry.path)}
      >
        <TileMonitor entry={entry} />
        <span className="home-tile-copy">
          {featured && entry.date > 0 && (
            <span className="home-tile-eyebrow">
              {dateWord} {relativeMoment(entry.date)}
            </span>
          )}
          <span className="home-tile-name">{entry.name}</span>
          <span className="home-tile-meta">
            {facts !== null && <span className="home-tile-facts">{facts}</span>}
            {!featured && entry.date > 0 && (
              <span className="home-tile-date tabular" title={`Last ${dateWord.toLowerCase()}`}>
                {relativeDay(entry.date)}
              </span>
            )}
            {featured && (
              <span className="home-tile-resume">
                Continue
                <kbd className="home-kbd" aria-hidden="true">
                  {resumeHint}
                </kbd>
              </span>
            )}
          </span>
        </span>
      </button>
      {desktop && (
        // A sibling of the open button, not inside it: a button may not contain another.
        <Tooltip label={revealLabel} placement="left">
          <button
            type="button"
            className="home-tile-reveal"
            aria-label={`${revealLabel}: ${entry.name}`}
            onClick={() => void revealProject(entry.path)}
          >
            <FolderOpen size={14} aria-hidden="true" />
          </button>
        </Tooltip>
      )}
    </li>
  );
});

function SkeletonGrid(): JSX.Element {
  return (
    <ul className="home-grid" aria-hidden="true" data-skeleton="">
      {Array.from({ length: SKELETON_TILES }, (_, index) => (
        <li key={index} className="home-tile" data-featured={index === 0 ? '' : undefined}>
          <span className="home-monitor home-skeleton" />
          <span className="home-tile-copy">
            <span className="home-skeleton home-skeleton-line" />
            <span className="home-skeleton home-skeleton-line home-skeleton-line--short" />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function HomeScreen({
  onNew,
  onOpen,
  onOpenRecent,
  openError,
  onDismissOpenError,
}: HomeScreenProps): JSX.Element {
  const desktop = isDesktop();
  const isMac = useMemo(isMacPlatform, []);
  const projects = useHomeProjects(desktop);
  const listsAllProjects = projects.source === 'all';
  const { settings, update: updateSettings } = useSettings();
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true,
  );
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  const headingId = useId();

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const onChange = (event: MediaQueryListEvent): void => setSystemPrefersDark(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const effectiveTheme: 'light' | 'dark' =
    settings.theme === 'system' ? (systemPrefersDark ? 'dark' : 'light') : settings.theme;

  const toggleTheme = useCallback(() => {
    updateSettings({ theme: effectiveTheme === 'dark' ? 'light' : 'dark' });
  }, [effectiveTheme, updateSettings]);

  const searching = query.trim() !== '';
  const { loadAll, hasMore } = projects;
  // A search covers the whole folder, not just the pages shown so far.
  useEffect(() => {
    if (searching && hasMore) loadAll();
  }, [searching, hasMore, loadAll]);

  const visible = useMemo(
    () =>
      searching
        ? projects.entries.filter((entry) => matchesQuery(entry.name, query))
        : projects.entries,
    [projects.entries, query, searching],
  );
  // The project to resume: the first one listed (recents come first), never a search hit.
  const resume = !searching ? projects.entries[0] : undefined;

  const hint = useCallback((chord: string) => formatChord(chord, isMac), [isMac]);
  const revealLabel = isMac ? 'Show in Finder' : 'Show in folder';

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || modalIsOpen()) return;
      const chord = eventToChord(event);
      if (chord === CHORD.newProject) {
        event.preventDefault();
        onNew();
        return;
      }
      if (chord === CHORD.openProject && desktop) {
        event.preventDefault();
        onOpen();
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (chord === CHORD.search || chord === CHORD.findAlt) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      // Enter with nothing focused resumes the last project. A focused control keeps its own
      // Enter, so this never fires "behind" a button the user is on.
      const nothingFocused =
        document.activeElement === null || document.activeElement === document.body;
      if (chord === CHORD.resume && nothingFocused && resume) {
        event.preventDefault();
        onOpenRecent(resume.path);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [desktop, onNew, onOpen, onOpenRecent, resume]);

  const tiles = (): HTMLElement[] =>
    Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-tile]') ?? []);

  const onGridKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    const current = event.target as HTMLElement;
    if (!current.matches('[data-tile]')) return;
    const next = neighbourTile(tiles(), current, event.key);
    if (next) {
      event.preventDefault();
      next.focus();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      searchRef.current?.focus();
    }
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (query !== '') setQuery('');
      else event.currentTarget.blur();
      return;
    }
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && visible.length > 0)) {
      event.preventDefault();
      if (event.key === 'Enter' && visible.length === 1) onOpenRecent(visible[0]!.path);
      else tiles()[0]?.focus();
    }
  };

  const openButton = (
    <Tooltip
      label={desktop ? 'Open a project file' : 'Only available in the desktop app'}
      shortcut={desktop ? hint(CHORD.openProject) : null}
    >
      <Button
        variant="secondary"
        type="button"
        aria-label="Open project"
        onClick={desktop ? onOpen : undefined}
        disabled={!desktop}
      >
        <FolderOpen size={14} aria-hidden="true" />
        Open…
      </Button>
    </Tooltip>
  );

  const total = projects.total ?? projects.entries.length;
  const remaining = projects.total !== null ? projects.total - projects.entries.length : 0;
  const firstRun = !projects.loading && projects.entries.length === 0;

  return (
    <div className="home">
      <header className="home-header">
        <div className="home-brand">
          <img className="home-logo" src="/logo.png" alt="" width={22} height={22} />
          <span className="home-brand-name" translate="no">
            FramePilot
          </span>
        </div>
        <Tooltip
          label={effectiveTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          placement="bottom"
        >
          <Button
            variant="ghost"
            className="home-icon-button"
            type="button"
            aria-label="Toggle theme"
            onClick={toggleTheme}
          >
            <Contrast size={16} aria-hidden="true" />
          </Button>
        </Tooltip>
      </header>

      <main className="home-main">
        <div className="home-content">
          <div className="home-toolbar">
            <h1 id={headingId} className="home-title">
              {listsAllProjects ? 'Projects' : 'Recent projects'}
              {!projects.loading && total > 0 && (
                <span className="home-count tabular" aria-label={`${total} projects`}>
                  {total}
                </span>
              )}
            </h1>
            {/* On a first run the empty state carries these, so the page offers one of each. */}
            {!firstRun && (
              <div className="home-actions">
                <label className="home-search">
                  <Search className="home-search-icon" size={14} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    className="home-search-input"
                    type="search"
                    name="project-search"
                    aria-label="Search projects"
                    placeholder="Search projects…"
                    autoComplete="off"
                    spellCheck={false}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={onSearchKeyDown}
                  />
                  <kbd className="home-kbd home-search-kbd" aria-hidden="true">
                    /
                  </kbd>
                </label>
                {openButton}
                <Tooltip label="Start a new project" shortcut={hint(CHORD.newProject)}>
                  <Button variant="primary" type="button" onClick={onNew}>
                    <Plus size={14} aria-hidden="true" />
                    New project
                  </Button>
                </Tooltip>
              </div>
            )}
          </div>

          {openError != null && openError !== '' && (
            // `alert`, not a toast: this is the answer to a click the user just made, and a
            // notice that disappears on its own is how "the button does nothing" happened
            // in the first place.
            <div className="home-alert" role="alert">
              <span className="home-alert-text">{openError}</span>
              {onDismissOpenError !== undefined && (
                <Button
                  variant="ghost"
                  type="button"
                  className="home-icon-button"
                  aria-label="Dismiss"
                  onClick={onDismissOpenError}
                >
                  <X size={14} aria-hidden="true" />
                </Button>
              )}
            </div>
          )}

          <section className="home-bin" aria-labelledby={headingId} aria-busy={projects.loading}>
            {projects.loading ? (
              <SkeletonGrid />
            ) : firstRun ? (
              <div className="home-empty">
                <span className="home-monitor home-empty-monitor" aria-hidden="true">
                  <span className="home-empty-frame" />
                </span>
                <div className="home-empty-copy">
                  <p className="home-empty-title">No projects yet</p>
                  <p className="home-empty-body">
                    Start a project, bring in your footage, and FramePilot will help you cut it.
                  </p>
                  <div className="home-empty-actions">
                    <Button variant="primary" type="button" onClick={onNew}>
                      <Plus size={14} aria-hidden="true" />
                      New project
                      <kbd className="home-kbd home-kbd--on-accent" aria-hidden="true">
                        {hint(CHORD.newProject)}
                      </kbd>
                    </Button>
                    {openButton}
                    {desktop && (
                      <Button variant="ghost" type="button" onClick={() => void revealProject('')}>
                        Show projects folder
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ) : visible.length === 0 ? (
              <div className="home-no-match" role="status">
                <p>
                  No projects match <q>{query.trim()}</q>
                  {projects.loadingMore ? ' yet…' : '.'}
                </p>
                <Button variant="secondary" size="sm" type="button" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              </div>
            ) : (
              <ul className="home-grid" ref={gridRef} onKeyDown={onGridKeyDown}>
                {visible.map((entry, index) => (
                  <ProjectTile
                    key={entry.path}
                    entry={entry}
                    index={index}
                    featured={entry === resume}
                    desktop={desktop}
                    revealLabel={revealLabel}
                    resumeHint={hint(CHORD.resume)}
                    onOpen={onOpenRecent}
                  />
                ))}
              </ul>
            )}

            {searching && !firstRun && visible.length > 0 && (
              <p className="sr-only" role="status">
                {visible.length} {visible.length === 1 ? 'project matches' : 'projects match'}
              </p>
            )}

            {!searching && projects.hasMore && projects.total !== null && (
              <div className="home-more">
                <span className="home-more-count tabular">
                  {projects.entries.length} of {projects.total}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  loading={projects.loadingMore}
                  onClick={projects.loadMore}
                >
                  Show {Math.min(remaining, HOME_PROJECT_PAGE_SIZE)} more
                </Button>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
