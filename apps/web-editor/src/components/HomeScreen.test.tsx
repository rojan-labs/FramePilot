import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectListEntry, ProjectListRequest } from '@framepilot/shared-types';
import type { RendererBridge } from '../editor/bridge.js';
import { ORIENTATION_PRESETS } from '../editor/orientation.js';
import { SettingsProvider } from '../editor/useSettings.js';
import { AppUpdateProvider } from '../editor/useAppUpdate.js';
import { STATES, installUpdateBridge } from './app-update/update-test-kit.js';
import { HomeScreen } from './HomeScreen.js';
import { HOME_PROJECT_PAGE_SIZE } from './useHomeProjects.js';

const SETTINGS_KEY = 'framepilot.settings';

function installDesktopRecents(count: number): void {
  const now = Date.now();
  window.framepilot = {
    recentProjects: vi.fn(async () =>
      Array.from({ length: count }, (_, index) => ({
        path: `/projects/project-${index + 1}.fp.json`,
        name: `Project ${index + 1}`,
        openedAt: now - index * 60_000,
      })),
    ),
    revealProject: vi.fn(async () => ({ ok: true })),
  } as unknown as RendererBridge;
}

/**
 * A desktop that pages through `count` projects in the folder, the first `recentCount` of
 * them recently opened, the way main's `projectList` channel does.
 */
function installDesktopProjects(
  count: number,
  recentCount = 0,
  extra: (index: number) => Partial<ProjectListEntry> = () => ({}),
) {
  const now = Date.now();
  const all: ProjectListEntry[] = Array.from({ length: count }, (_, index) => ({
    path: `/projects/project-${index + 1}.fp.json`,
    name: `Project ${index + 1}`,
    lastActiveAt: now - index * 60_000,
    recent: index < recentCount,
    ...extra(index),
  }));
  const listProjects = vi.fn(async ({ offset, limit }: ProjectListRequest) => ({
    ok: true as const,
    entries: all.slice(offset, offset + limit),
    total: all.length,
  }));
  const recentProjects = vi.fn(async () => []);
  const revealProject = vi.fn(async () => ({ ok: true as const }));
  window.framepilot = { recentProjects, listProjects, revealProject } as unknown as RendererBridge;
  return { listProjects, recentProjects, revealProject };
}

function renderHome(props: Partial<Parameters<typeof HomeScreen>[0]> = {}): void {
  render(
    <SettingsProvider>
      <HomeScreen onNew={() => {}} onOpen={() => {}} onOpenRecent={() => {}} {...props} />
    </SettingsProvider>,
  );
}

/** Project tiles only: the start panel's shapes are list items too. */
const tiles = (): HTMLElement[] =>
  screen.getAllByRole('listitem').filter((item) => item.matches('.home-tile'));

afterEach(() => {
  delete window.framepilot;
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('HomeScreen', () => {
  it('keeps a long recent-project list available instead of truncating it', async () => {
    installDesktopRecents(12);
    renderHome();

    await screen.findByText('Project 12');
    // The last project leads in its own card; the other eleven are tiles.
    expect(screen.getByRole('heading', { level: 2, name: 'Project 1' })).toBeDefined();
    expect(tiles()).toHaveLength(11);
    expect(screen.getByRole('button', { name: /New project/ })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Open project' })).toBeDefined();
  });

  it('uses one appearance control and toggles the persisted theme', async () => {
    installDesktopRecents(0);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ theme: 'dark' }));
    renderHome();

    const toggles = screen.getAllByRole('button', { name: 'Toggle theme' });
    expect(toggles).toHaveLength(1);
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(toggles[0]!);

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}')).toMatchObject({
      theme: 'light',
    });
  });

  it('says why a project would not open, instead of doing nothing', async () => {
    // Main returns a typed reason — a newer schema version, a corrupt file, a missing
    // migration — and the renderer used to log it and return, so clicking a recent
    // project produced no visible result at all and there was no way to tell "nothing
    // happened" from "something is wrong with that file".
    installDesktopRecents(1);
    const onDismiss = vi.fn();
    renderHome({
      openError: 'This project was written by a newer version of FramePilot.',
      onDismissOpenError: onDismiss,
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('newer version of FramePilot');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalled();
  });

  it('shows no failure notice when nothing failed', async () => {
    installDesktopRecents(1);
    renderHome();
    await screen.findByText('Project 1');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a skeleton, not the first-run page, until the first list arrives', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    window.framepilot = {
      recentProjects: vi.fn(async () => []),
      listProjects: vi.fn(async () => {
        await gate;
        return { ok: true as const, entries: [], total: 0 };
      }),
    } as unknown as RendererBridge;
    renderHome();

    expect(screen.queryByText('Start your first project')).toBeNull();
    expect(document.querySelector('.home-content')?.getAttribute('aria-busy')).toBe('true');
    expect(document.querySelector('.home-resume--loading')).not.toBeNull();

    await act(async () => release());
    expect(await screen.findByText('Start your first project')).toBeDefined();
  });

  it('greets a first run with the way to start, not an empty list', async () => {
    installDesktopProjects(0);
    const onNew = vi.fn();
    renderHome({ onNew });

    await screen.findByText('Start your first project');
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(
      within(screen.getByRole('region')).getByRole('button', { name: /New project/ }),
    );
    expect(onNew).toHaveBeenCalled();
  });
});

describe('HomeScreen starting a project', () => {
  const clip = (name = 'clip.mp4', type = 'video/mp4'): File => new File(['x'], name, { type });
  const dragOf = (files: readonly File[]) => ({ dataTransfer: { types: ['Files'], files } });

  it('offers every canvas shape and starts a project in the one picked', async () => {
    installDesktopProjects(2);
    const onNew = vi.fn();
    renderHome({ onNew });
    await screen.findByText('Project 2');

    for (const shape of ORIENTATION_PRESETS) {
      expect(screen.getByRole('button', { name: new RegExp(`, ${shape.label},`) })).toBeDefined();
    }
    fireEvent.click(screen.getByRole('button', { name: /^Start a vertical project/ }));
    expect(onNew).toHaveBeenCalledWith({ shape: '9:16' });
  });

  it('starts a plain project without passing the click along as a choice', async () => {
    installDesktopProjects(2);
    const onNew = vi.fn();
    renderHome({ onNew });
    fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
    expect(onNew).toHaveBeenCalledWith();
  });

  it('starts a project from footage dropped anywhere on the screen', async () => {
    installDesktopProjects(2);
    const onNew = vi.fn();
    renderHome({ onNew });
    const tile = await screen.findByText('Project 2');
    const file = clip();

    fireEvent.dragEnter(tile, dragOf([file]));
    expect(screen.getByText('Drop to start a project')).toBeDefined();
    fireEvent.drop(tile, dragOf([file]));

    expect(onNew).toHaveBeenCalledWith({ files: [file] });
    expect(screen.queryByText('Drop to start a project')).toBeNull();
  });

  it('keeps the drop overlay while the pointer crosses the page, and drops it on leaving', async () => {
    installDesktopProjects(2);
    renderHome();
    const tile = await screen.findByText('Project 2');
    const home = document.querySelector('.home')!;

    fireEvent.dragEnter(home, dragOf([]));
    fireEvent.dragEnter(tile, dragOf([]));
    fireEvent.dragLeave(home, dragOf([]));
    expect(screen.getByText('Drop to start a project')).toBeDefined();
    fireEvent.dragLeave(tile, dragOf([]));
    expect(screen.queryByText('Drop to start a project')).toBeNull();
  });

  it('says why a dropped file cannot start a project', async () => {
    installDesktopProjects(2);
    const onNew = vi.fn();
    renderHome({ onNew });
    const tile = await screen.findByText('Project 2');
    fireEvent.drop(tile, dragOf([clip('notes.pdf', 'application/pdf')]));

    expect(onNew).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('notes.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('HomeScreen tiles', () => {
  it('shows each project in its own frame shape, with its poster', async () => {
    installDesktopProjects(2, 1, (index) =>
      index === 0
        ? {
            frame: { width: 1080, height: 1920, fps: 30 },
            posterPath: '/projects/.framepilot-derived/home-posters/a.jpg',
          }
        : { frame: { width: 1920, height: 1080, fps: 29.97 } },
    );
    const { container } = render(
      <SettingsProvider>
        <HomeScreen onNew={() => {}} onOpen={() => {}} onOpenRecent={() => {}} />
      </SettingsProvider>,
    );

    await screen.findByText('Project 2');
    // The last opened project leads, with its full frame spelled out.
    expect(screen.getByText('9:16 · 1080 × 1920 · 30 fps')).toBeDefined();
    expect(screen.getByText('16:9 · 29.97 fps')).toBeDefined();
    const poster = container.querySelector('img.home-poster');
    expect(poster?.getAttribute('src')).toBe(
      `fp-media://local/${encodeURIComponent('/projects/.framepilot-derived/home-posters/a.jpg')}`,
    );
    // A project without a poster still shows its frame, sized as the frame.
    expect(screen.getByText('1920 × 1080')).toBeDefined();
  });

  it('opens a listed project the same way as a recent one', async () => {
    installDesktopProjects(12);
    const onOpenRecent = vi.fn();
    renderHome({ onOpenRecent });

    fireEvent.click(await screen.findByRole('button', { name: /^Project 3(?!\d)/ }));

    expect(onOpenRecent).toHaveBeenCalledWith('/projects/project-3.fp.json');
  });

  it('reveals a project in the file manager from its tile', async () => {
    const { revealProject } = installDesktopProjects(3);
    renderHome();

    fireEvent.click(await screen.findByRole('button', { name: /: Project 2$/ }));

    expect(revealProject).toHaveBeenCalledWith('/projects/project-2.fp.json');
  });
});

describe('HomeScreen organisation', () => {
  it('opens the last project from its resume card', async () => {
    installDesktopProjects(3, 1);
    const onOpenRecent = vi.fn();
    renderHome({ onOpenRecent });

    fireEvent.click(await screen.findByRole('button', { name: 'Continue editing' }));

    expect(onOpenRecent).toHaveBeenCalledWith('/projects/project-1.fp.json');
  });

  it('groups older projects by when they were last worked on', async () => {
    const day = 86_400_000;
    installDesktopProjects(4, 0, (index) => ({
      lastActiveAt: Date.now() - [0, 1, 10, 90][index]! * day,
    }));
    renderHome();
    await screen.findByText('Project 4');

    expect(screen.getByRole('region', { name: /^This week/ })).toBeDefined();
    expect(screen.getByRole('region', { name: /^This month/ })).toBeDefined();
    expect(
      within(screen.getByRole('region', { name: /^Earlier/ })).getByText('Project 4'),
    ).toBeDefined();
  });

  it('finds the resumed project through search too', async () => {
    installDesktopProjects(3, 1);
    renderHome();
    await screen.findByText('Project 3');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Project 1' } });

    expect(tiles()).toHaveLength(1);
    expect(within(tiles()[0]!).getByText('Project 1')).toBeDefined();
  });
});

describe('HomeScreen keyboard', () => {
  it('resumes the last project on Enter when nothing is focused', async () => {
    installDesktopProjects(4, 2);
    const onOpenRecent = vi.fn();
    renderHome({ onOpenRecent });
    await screen.findByText('Project 4');

    fireEvent.keyDown(document.body, { key: 'Enter' });

    expect(onOpenRecent).toHaveBeenCalledWith('/projects/project-1.fp.json');
  });

  it('starts a project on ⌘N/Ctrl+N and opens one on ⌘O/Ctrl+O', async () => {
    installDesktopProjects(1);
    const onNew = vi.fn();
    const onOpen = vi.fn();
    renderHome({ onNew, onOpen });
    await screen.findByText('Project 1');

    fireEvent.keyDown(document.body, { key: 'n', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'o', ctrlKey: true });

    expect(onNew).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('leaves the keyboard to an open dialog', async () => {
    installDesktopProjects(2);
    const onOpenRecent = vi.fn();
    const onNew = vi.fn();
    renderHome({ onOpenRecent, onNew });
    await screen.findByText('Project 2');
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);

    fireEvent.keyDown(document.body, { key: 'Enter' });
    fireEvent.keyDown(document.body, { key: 'n', metaKey: true });

    expect(onOpenRecent).not.toHaveBeenCalled();
    expect(onNew).not.toHaveBeenCalled();
    dialog.remove();
  });

  it('focuses search on /', async () => {
    installDesktopProjects(2);
    renderHome();
    await screen.findByText('Project 2');

    fireEvent.keyDown(document.body, { key: '/' });

    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search projects' }));
  });
});

describe('HomeScreen search', () => {
  it('filters by name and loads every page so the whole folder is searched', async () => {
    const { listProjects } = installDesktopProjects(30);
    renderHome();
    await screen.findByText('Project 12');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'project 2' } });

    // Projects 2, 12 and 20–29; 25–29 live on a page that had not been loaded yet.
    await screen.findByText('Project 29');
    expect(tiles()).toHaveLength(12);
    expect(listProjects).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
  });

  it('says when nothing matches and offers to clear the search', async () => {
    installDesktopProjects(3);
    renderHome();
    await screen.findByText('Project 3');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nope' } });
    expect(screen.getByText(/No projects match/)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(tiles()).toHaveLength(2);
  });

  it('clears on Escape', async () => {
    installDesktopProjects(3);
    renderHome();
    await screen.findByText('Project 3');
    const search = screen.getByRole('searchbox') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'Project 1' } });
    fireEvent.keyDown(search, { key: 'Escape' });

    expect(search.value).toBe('');
  });
});

describe('HomeScreen project list (desktop)', () => {
  it(`shows the first ${HOME_PROJECT_PAGE_SIZE} projects in the folder, recent ones first`, async () => {
    const { listProjects, recentProjects } = installDesktopProjects(23, 2);
    renderHome();

    await screen.findByText('Project 1');
    expect(screen.getByRole('heading', { name: /^Projects/ })).toBeDefined();
    expect(tiles()).toHaveLength(11);
    expect(screen.queryByText('Project 13')).toBeNull();
    expect(screen.getByText('12 of 23')).toBeDefined();
    expect(listProjects).toHaveBeenCalledWith({ offset: 0, limit: 12 });
    expect(recentProjects).not.toHaveBeenCalled();
  });

  it('appends the next page on Show more and hides it once every project is shown', async () => {
    const { listProjects } = installDesktopProjects(30);
    renderHome();
    await screen.findByText('Project 12');

    fireEvent.click(screen.getByRole('button', { name: 'Show 12 more' }));
    await screen.findByText('Project 24');
    expect(tiles()).toHaveLength(23);
    expect(screen.getByText('24 of 30')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Show 6 more' }));
    await screen.findByText('Project 30');
    expect(tiles()).toHaveLength(29);
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
    expect(listProjects.mock.calls.map(([request]) => request)).toEqual([
      { offset: 0, limit: 12 },
      { offset: 12, limit: 12 },
      { offset: 24, limit: 12 },
    ]);
  });

  it('offers no Show more when every project fits on the first page', async () => {
    installDesktopProjects(4);
    renderHome();
    await screen.findByText('Project 4');
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
  });

  it('keeps the list and Show more when a later page fails', async () => {
    const { listProjects } = installDesktopProjects(23);
    renderHome();
    await screen.findByText('Project 12');
    listProjects.mockRejectedValueOnce(new Error('main went away'));

    fireEvent.click(screen.getByRole('button', { name: 'Show 11 more' }));

    await waitFor(() => expect(listProjects).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Show 11 more' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(tiles()).toHaveLength(11);
  });

  it('falls back to recent projects when the desktop cannot list the folder yet', async () => {
    // A dev app still running an older preload has `recentProjects` but no `listProjects`.
    installDesktopRecents(3);
    renderHome();

    await screen.findByText('Project 3');
    expect(screen.getByRole('heading', { name: /^Recent projects/ })).toBeDefined();
    expect(tiles()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
  });

  it('falls back to recent projects when listing the folder fails', async () => {
    installDesktopRecents(2);
    window.framepilot = {
      ...window.framepilot,
      listProjects: vi.fn(async () => {
        throw new Error('No handler registered for framepilot:project:list');
      }),
    } as unknown as RendererBridge;
    renderHome();

    await screen.findByText('Project 2');
    expect(screen.getByRole('heading', { name: /^Recent projects/ })).toBeDefined();
  });

  it('keeps the browser list as it was, with Open… explained as desktop-only', async () => {
    renderHome();
    expect(await screen.findByText('Start your first project')).toBeDefined();
    expect(
      (screen.getByRole('button', { name: 'Open project' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('an available update', () => {
  it('is offered in the header, before any project is open', async () => {
    installUpdateBridge(STATES.available);
    render(
      <SettingsProvider>
        <AppUpdateProvider
          projectOpen={false}
          saveProject={async () => true}
          onOpenSettings={() => {}}
        >
          <HomeScreen onNew={() => {}} onOpen={() => {}} onOpenRecent={() => {}} />
        </AppUpdateProvider>
      </SettingsProvider>,
    );
    const header = within(screen.getByRole('banner'));
    fireEvent.click(await header.findByRole('button', { name: 'Update to FramePilot 0.1.2' }));
    expect(header.getByRole('dialog', { name: 'FramePilot 0.1.2 is available' })).toBeDefined();
  });
});
