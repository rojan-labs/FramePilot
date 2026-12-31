/**
 * HomeScreen — the full-viewport launch screen shown when no project is open.
 *
 * Organised by what people come here to do, in that order:
 *
 * 1. **Continue** the project they had open last — almost every launch. A resume card at the
 *    top with a real primary button; plain Enter does the same.
 * 2. **Start** something: by the shape it will be watched in, or from footage. Beside the
 *    resume card, and the whole page on a first run. Footage dropped anywhere on this screen
 *    starts a project with it ({@link HomeStart}).
 * 3. **Find** an older project — the bin below, searchable and grouped by when each project
 *    was last worked on (Today, Yesterday, This week, …), because people remember projects by
 *    when, not by an alphabetical name.
 *
 * Every project is shown as its poster inside a program monitor at the project's own frame
 * shape, so a 9:16 short and a 16:9 cut are told apart before a name is read.
 *
 * On desktop the bin pages through every project in the projects folder (recently opened
 * first) and searching loads the rest; see {@link useHomeProjects}. Drawing it never parses
 * a full project file: frames and posters come from main's list.
 */
import { type JSX, memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Button } from '@framepilot/ui';
import { isDesktop, revealProject } from '../editor/bridge.js';
import { mediaSrc } from '../editor/media.js';
import { selectFootage } from '../editor/footageDrop.js';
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
  groupByDay,
  matchesQuery,
  relativeDay,
  relativeMoment,
  sizeLabel,
} from './homeProjectFormat.js';
import { UpdateButton } from './app-update/UpdateButton.js';
import { HomeStart, type NewProjectStart } from './HomeStart.js';
import { Tooltip } from './Tooltip.js';
import { useFileDrop } from './useFileDrop.js';
import { Contrast, Film, FolderOpen, Search, X } from './icons.js';
import './HomeScreen.css';
import { LOGO_URL } from '../public-asset.js';

export interface HomeScreenProps {
  /** Open the New project dialog, with a shape or footage already chosen if there is one. */
  readonly onNew: (start?: NewProjectStart) => void;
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

/** Skeleton tiles while the first page loads: about one row. */
const SKELETON_TILES = 5;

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
 * right however many columns the window allows, and across date groups.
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

/** "9:16 · 30 fps", or with the pixel size too ("9:16 · 1080 × 1920 · 30 fps"). */
function frameFacts(entry: HomeProjectEntry, withSize: boolean): string | null {
  const { frame } = entry;
  if (!frame) return null;
  return [
    aspectLabel(frame.width, frame.height),
    withSize ? sizeLabel(frame) : null,
    fpsLabel(frame.fps),
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The project's poster, in its own frame shape, inside a 16:9 monitor.
 *
 * Where the frame does not fill the monitor (a vertical project pillarboxes), the bars are
 * filled with a dimmed, blurred copy of the same poster, as video players do, so a 9:16
 * project reads as a picture rather than a black slab with a sliver in it. The sharp frame
 * on top still shows the true shape.
 */
function TileMonitor({ entry }: { entry: HomeProjectEntry }): JSX.Element {
  const [posterFailed, setPosterFailed] = useState(false);
  const { frame } = entry;
  const box = frame ? frameBox(frame) : null;
  const poster =
    entry.posterPath !== undefined && !posterFailed ? mediaSrc(entry.posterPath) : null;
  const boxed = box !== null && (box.widthPct < 99.5 || box.heightPct < 99.5);
  return (
    <span className="home-monitor" aria-hidden="true">
      {poster && boxed && <img className="home-poster-fill" src={poster} alt="" decoding="async" />}
      {box && frame ? (
        <span
          className="home-frame"
          data-has-poster={poster ? '' : undefined}
          style={{ width: `${box.widthPct}%`, height: `${box.heightPct}%` }}
        >
          {poster ? (
            <img
              className="home-poster"
              src={poster}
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

interface ResumeCardProps {
  readonly entry: HomeProjectEntry;
  readonly desktop: boolean;
  readonly revealLabel: string;
  readonly resumeHint: string;
  readonly onOpen: (path: string) => void;
}

/** The project to pick back up: poster, what it is, and the one button that matters. */
function ResumeCard({
  entry,
  desktop,
  revealLabel,
  resumeHint,
  onOpen,
}: ResumeCardProps): JSX.Element {
  const nameId = useId();
  const facts = frameFacts(entry, true);
  const dateWord = entry.recent ? 'Opened' : 'Changed';
  return (
    <section className="home-resume" aria-labelledby={nameId}>
      {/* The poster opens the project too, for the pointer; keyboard users have the button. */}
      <button
        type="button"
        className="home-resume-media"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => onOpen(entry.path)}
      >
        <TileMonitor entry={entry} />
      </button>
      <div className="home-resume-body">
        <p className="home-resume-eyebrow">
          {entry.date > 0 ? `${dateWord} ${relativeMoment(entry.date)}` : 'Last project'}
        </p>
        <h2 id={nameId} className="home-resume-name">
          {entry.name}
        </h2>
        {facts !== null && <p className="home-resume-facts tabular">{facts}</p>}
        <div className="home-resume-actions">
          <Button variant="primary" type="button" onClick={() => onOpen(entry.path)}>
            Continue editing
            <kbd className="home-kbd home-kbd--on-accent" aria-hidden="true">
              {resumeHint}
            </kbd>
          </Button>
          {desktop && (
            <Button variant="ghost" type="button" onClick={() => void revealProject(entry.path)}>
              <FolderOpen size={14} aria-hidden="true" />
              {revealLabel}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

interface ProjectTileProps {
  readonly entry: HomeProjectEntry;
  readonly index: number;
  readonly desktop: boolean;
  readonly revealLabel: string;
  readonly onOpen: (path: string) => void;
}

const ProjectTile = memo(function ProjectTile({
  entry,
  index,
  desktop,
  revealLabel,
  onOpen,
}: ProjectTileProps): JSX.Element {
  const facts = frameFacts(entry, false);
  const dateWord = entry.recent ? 'opened' : 'changed';
  return (
    <li
      className="home-tile"
      style={{ ['--tile-i' as string]: Math.min(index, MAX_STAGGERED_TILES) }}
    >
      <button
        type="button"
        className="home-tile-open"
        data-tile=""
        onClick={() => onOpen(entry.path)}
      >
        <TileMonitor entry={entry} />
        <span className="home-tile-copy">
          <span className="home-tile-name">{entry.name}</span>
          <span className="home-tile-meta">
            {facts !== null && <span className="home-tile-facts tabular">{facts}</span>}
            {entry.date > 0 && (
              <span className="home-tile-date tabular">
                <span className="sr-only">Last {dateWord} </span>
                {relativeDay(entry.date)}
              </span>
            )}
          </span>
        </span>
      </button>
      {desktop && (
        // Its own positioned box, a sibling of the open button (a button may not contain
        // another), so the corner placement never depends on how the tooltip wraps it.
        <span className="home-tile-tools">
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
        </span>
      )}
    </li>
  );
});

function TileGrid({
  entries,
  desktop,
  revealLabel,
  onOpen,
}: {
  entries: readonly HomeProjectEntry[];
  desktop: boolean;
  revealLabel: string;
  onOpen: (path: string) => void;
}): JSX.Element {
  return (
    <ul className="home-grid">
      {entries.map((entry, index) => (
        <ProjectTile
          key={entry.path}
          entry={entry}
          index={index}
          desktop={desktop}
          revealLabel={revealLabel}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}

/**
 * `alert`, not a toast: this is the answer to something the person just did (opened a project,
 * dropped a file), and a notice that disappears on its own is how "the button does nothing"
 * happened in the first place.
 */
function HomeAlert({
  message,
  onDismiss,
}: {
  readonly message: string;
  readonly onDismiss?: (() => void) | undefined;
}): JSX.Element {
  return (
    <div className="home-alert" role="alert">
      <span className="home-alert-text">{message}</span>
      {onDismiss !== undefined && (
        <Button
          variant="ghost"
          type="button"
          className="home-icon-button"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

function ResumeSkeleton(): JSX.Element {
  return (
    <div className="home-resume home-resume--loading" aria-hidden="true">
      <span className="home-resume-media">
        <span className="home-monitor home-skeleton" />
      </span>
      <div className="home-resume-body">
        <span className="home-skeleton home-skeleton-line home-skeleton-line--short" />
        <span className="home-skeleton home-skeleton-line home-skeleton-line--title" />
        <span className="home-skeleton home-skeleton-line home-skeleton-line--short" />
      </div>
    </div>
  );
}

function GridSkeleton(): JSX.Element {
  return (
    <ul className="home-grid home-grid--loading" aria-hidden="true">
      {Array.from({ length: SKELETON_TILES }, (_, index) => (
        <li key={index} className="home-tile">
          <span className="home-tile-open">
            <span className="home-monitor home-skeleton" />
            <span className="home-tile-copy">
              <span className="home-skeleton home-skeleton-line" />
              <span className="home-skeleton home-skeleton-line home-skeleton-line--short" />
            </span>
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
  const binRef = useRef<HTMLDivElement>(null);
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

  const matches = useMemo(
    () => projects.entries.filter((entry) => matchesQuery(entry.name, query)),
    [projects.entries, query],
  );
  // The project to resume: the first one listed, since recents come first.
  const resume = projects.entries[0];
  // Browsing leaves it out (its card is right above); a search still finds it.
  const groups = useMemo(() => groupByDay(projects.entries.slice(1)), [projects.entries]);
  const showGroupTitles = groups.length > 1;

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
    Array.from(binRef.current?.querySelectorAll<HTMLElement>('[data-tile]') ?? []);

  const onBinKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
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
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && matches.length > 0)) {
      event.preventDefault();
      if (event.key === 'Enter' && matches.length === 1) onOpenRecent(matches[0]!.path);
      else tiles()[0]?.focus();
    }
  };

  const [dropProblem, setDropProblem] = useState<string | null>(null);
  const startWithFiles = useCallback(
    (files: readonly File[]): void => {
      const footage = selectFootage(files);
      setDropProblem(footage.files.length === 0 ? footage.problem : null);
      // The dialog sorts them again, so it can say what it left out.
      if (footage.files.length > 0) onNew({ files });
    },
    [onNew],
  );
  const drop = useFileDrop(startWithFiles);

  const openButton = (
    <Tooltip
      label={desktop ? 'Open a project file' : 'Only available in the desktop app'}
      shortcut={desktop ? hint(CHORD.openProject) : null}
      placement="bottom"
    >
      <Button
        variant="ghost"
        type="button"
        aria-label="Open project"
        onClick={desktop ? onOpen : undefined}
        disabled={!desktop}
      >
        <FolderOpen size={14} aria-hidden="true" />
        <span className="home-action-label">Open…</span>
      </Button>
    </Tooltip>
  );

  const total = projects.total ?? projects.entries.length;
  const remaining = projects.total !== null ? projects.total - projects.entries.length : 0;
  const firstRun = !projects.loading && projects.entries.length === 0;
  const gridProps = { desktop, revealLabel, onOpen: onOpenRecent };

  return (
    <div className="home" {...drop.handlers}>
      <header className="home-header">
        <div className="home-header-column">
          <div className="home-brand">
            <img className="home-logo" src={LOGO_URL} alt="" width={22} height={22} />
            <span className="home-brand-name" translate="no">
              FramePilot
            </span>
          </div>
          <div className="home-header-actions">
            {/* First, so the buttons after it keep their place when an update arrives. */}
            <UpdateButton />
            {/* On a first run the start panel carries it, so the page offers one of each. */}
            {!firstRun && openButton}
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
          </div>
        </div>
      </header>

      <main className="home-main">
        <div className="home-content" aria-busy={projects.loading}>
          {openError != null && openError !== '' && (
            <HomeAlert message={openError} onDismiss={onDismissOpenError} />
          )}
          {dropProblem !== null && (
            <HomeAlert message={dropProblem} onDismiss={() => setDropProblem(null)} />
          )}

          <div className="home-top" data-first-run={firstRun ? '' : undefined}>
            {projects.loading && <ResumeSkeleton />}
            {resume && (
              <ResumeCard
                entry={resume}
                desktop={desktop}
                revealLabel={revealLabel}
                resumeHint={hint(CHORD.resume)}
                onOpen={onOpenRecent}
              />
            )}
            <HomeStart
              firstRun={firstRun}
              newHint={hint(CHORD.newProject)}
              onNew={onNew}
              onFiles={startWithFiles}
            >
              {firstRun ? (
                <>
                  {openButton}
                  {desktop && (
                    <Button variant="ghost" type="button" onClick={() => void revealProject('')}>
                      Show projects folder
                    </Button>
                  )}
                </>
              ) : undefined}
            </HomeStart>
          </div>

          {projects.loading ? (
            <GridSkeleton />
          ) : (
            <>
              {/* With one project, the resume card IS the whole list: an empty
                  "Recent projects" header and a search box over nothing read as a
                  broken load. The bin appears from the second project on. */}
              {(total > 1 || searching) && (
                <section className="home-bin" aria-labelledby={headingId}>
                  <div className="home-bin-head">
                    <h1 id={headingId} className="home-bin-title">
                      {listsAllProjects ? 'Projects' : 'Recent projects'}
                      <span
                        className="home-count tabular"
                        aria-label={`${total} ${total === 1 ? 'project' : 'projects'}`}
                      >
                        {total}
                      </span>
                    </h1>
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
                  </div>

                  <div ref={binRef} onKeyDown={onBinKeyDown}>
                    {searching ? (
                      matches.length === 0 ? (
                        <div className="home-no-match" role="status">
                          <p>
                            No projects match <q>{query.trim()}</q>
                            {projects.loadingMore ? ' yet…' : '.'}
                          </p>
                          <Button
                            variant="secondary"
                            size="sm"
                            type="button"
                            onClick={() => setQuery('')}
                          >
                            Clear search
                          </Button>
                        </div>
                      ) : (
                        <>
                          <TileGrid entries={matches} {...gridProps} />
                          <p className="sr-only" role="status">
                            {matches.length}{' '}
                            {matches.length === 1 ? 'project matches' : 'projects match'}
                          </p>
                        </>
                      )
                    ) : (
                      groups.map((group) => {
                        const groupId = `${headingId}-${group.label.replace(/\s+/g, '-')}`;
                        return (
                          <section
                            key={group.label}
                            className="home-group"
                            aria-labelledby={groupId}
                          >
                            <h2
                              id={groupId}
                              className={showGroupTitles ? 'home-group-title' : 'sr-only'}
                            >
                              {group.label}
                              <span className="home-group-count tabular">{group.items.length}</span>
                            </h2>
                            <TileGrid entries={group.items} {...gridProps} />
                          </section>
                        );
                      })
                    )}
                  </div>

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
              )}
            </>
          )}
        </div>
      </main>
      {drop.dragging && (
        <div className="home-drop" aria-hidden="true">
          <p className="home-drop-title">Drop to start a project</p>
          <p className="home-drop-hint">It takes the shape of your footage.</p>
        </div>
      )}
    </div>
  );
}
