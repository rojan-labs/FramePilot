/**
 * The three update surfaces over one bridge: what each phase shows, what each button sends,
 * and that nothing appears where updates do not exist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RELEASE_NOTES_TIME_LIMIT_MS, type AppUpdateState } from '@framepilot/shared-types';
import type { ExportProgressMessage } from '../../editor/bridge.js';
import { clearAgentActivity, publishAgentActivity } from '../../editor/agent-activity.js';
import { AppUpdateProvider } from '../../editor/useAppUpdate.js';
import { ToastQueueProvider } from '../Toasts.js';
import { AboutSettings } from './AboutSettings.js';
import { HomeUpdateToasts } from './HomeUpdateToasts.js';
import { RestartConfirm } from './RestartConfirm.js';
import { UpdateButton } from './UpdateButton.js';
import { STATES, installUpdateBridge, updateState } from './update-test-kit.js';

const saveProject = vi.fn(async () => true);
const onOpenSettings = vi.fn();

beforeEach(() => {
  saveProject.mockReset().mockResolvedValue(true);
  onOpenSettings.mockReset();
});

afterEach(() => {
  delete window.framepilot;
  clearAgentActivity();
});

async function mount(): Promise<void> {
  render(
    <ToastQueueProvider>
      <AppUpdateProvider projectOpen saveProject={saveProject} onOpenSettings={onOpenSettings}>
        <div data-testid="bar">
          <UpdateButton />
        </div>
        <AboutSettings />
        <HomeUpdateToasts />
        <RestartConfirm />
      </AppUpdateProvider>
    </ToastQueueProvider>,
  );
  // The first `getState()` answer.
  await act(async () => {});
}

const bar = () => within(screen.getByTestId('bar'));
const about = () => within(screen.getByRole('region', { name: 'Updates' }));
const toasts = () => screen.getByLabelText('notifications');

async function mountWith(state: AppUpdateState) {
  const host = installUpdateBridge(state);
  await mount();
  return host;
}

describe('with no update bridge', () => {
  it('shows nothing at all', async () => {
    await mount();
    expect(screen.getByTestId('bar').childElementCount).toBe(0);
    expect(screen.queryByRole('region', { name: 'Updates' })).toBeNull();
    expect(screen.queryByLabelText('notifications')).toBeNull();
  });
});

describe('the top bar', () => {
  it.each(['unsupported', 'idle', 'checking', 'upToDate', 'checkFailed'] as const)(
    'stays as it was in %s',
    async (name) => {
      await mountWith(STATES[name]);
      expect(bar().queryByRole('button')).toBeNull();
    },
  );

  it.each([
    ['available', 'Update to FramePilot 0.1.2', 'Update'],
    ['downloading', 'Downloading FramePilot 0.1.2, 42%', '42%'],
    ['checkingDownload', 'Checking… FramePilot 0.1.2', 'Checking…'],
    ['ready', 'Restart to update', 'Restart to update'],
    ['installing', 'Restarting…', 'Restarting…'],
    ['downloadFailed', 'Update to FramePilot 0.1.2, needs attention', 'Update'],
  ] as const)('names %s', async (name, accessibleName, visible) => {
    await mountWith(STATES[name]);
    expect(bar().getByRole('button', { name: accessibleName }).textContent).toBe(visible);
  });

  it('offers the version, its notes and the download', async () => {
    const { updates } = await mountWith(STATES.available);
    fireEvent.click(bar().getByRole('button', { name: /^Update to/ }));
    const popover = within(screen.getByRole('dialog', { name: 'FramePilot 0.1.2 is available' }));
    expect(popover.getByText('You have 0.1.1')).toBeDefined();
    expect(document.activeElement).toBe(popover.getByRole('button', { name: 'Download' }));
    fireEvent.click(popover.getByRole('button', { name: 'Full release notes' }));
    expect(updates.openReleasePage).toHaveBeenCalledOnce();
    fireEvent.click(popover.getByRole('button', { name: 'Download' }));
    expect(updates.download).toHaveBeenCalledOnce();
  });

  it('turns into a progress bar while open, and keeps the keyboard inside', async () => {
    const { push } = await mountWith(STATES.available);
    fireEvent.click(bar().getByRole('button', { name: /^Update to/ }));
    push(STATES.downloading);
    const popover = screen.getByRole('dialog', { name: 'Downloading 0.1.2' });
    expect(within(popover).getByText('180 of 425 MB')).toBeDefined();
    expect(within(popover).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42');
    expect(document.activeElement).toBe(popover);
  });

  it('drops the figures once everything has arrived and is being checked', async () => {
    const { push } = await mountWith(STATES.downloading);
    fireEvent.click(bar().getByRole('button', { name: /^Downloading/ }));
    push(STATES.checkingDownload);
    const popover = within(screen.getByRole('dialog', { name: 'FramePilot 0.1.2' }));
    expect(popover.getByText('Checking the download…')).toBeDefined();
    expect(popover.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
    expect(screen.queryByText(/425 MB|100%/)).toBeNull();
  });

  it.each([
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
    ['Later', () => fireEvent.click(screen.getByRole('button', { name: 'Later' }))],
  ])('closes on %s and returns focus to the button', async (_name, dismiss) => {
    const { updates } = await mountWith(STATES.available);
    const pill = bar().getByRole('button', { name: /^Update to/ });
    fireEvent.click(pill);
    dismiss();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(pill);
    expect(updates.download).not.toHaveBeenCalled();
  });

  it('says what failed and repeats that step', async () => {
    const { updates } = await mountWith(STATES.downloadFailed);
    fireEvent.click(bar().getByRole('button', { name: /needs attention/ }));
    const popover = within(screen.getByRole('dialog'));
    expect(popover.getByRole('alert').textContent).toBe(
      'The download stopped. Check your connection.',
    );
    fireEvent.click(popover.getByRole('button', { name: 'Try again' }));
    expect(updates.download).toHaveBeenCalledOnce();
    expect(updates.check).not.toHaveBeenCalled();
  });

  it('starts a failed install again from the download, which the host may have discarded', async () => {
    const { updates } = await mountWith({
      ...STATES.downloadFailed,
      error: { during: 'install', message: 'The downloaded update is damaged.' },
    });
    fireEvent.click(about().getByRole('button', { name: 'Try again' }));
    expect(updates.download).toHaveBeenCalledOnce();
    expect(updates.restartToInstall).not.toHaveBeenCalled();
  });
});

describe('a copy that cannot update in place', () => {
  it.each([
    ['not-in-applications', 'Move FramePilot to your Applications folder to update in place.'],
    ['folder-not-writable', "This copy can't be replaced from inside the app."],
    ['package-format', 'This package updates through a new download.'],
  ] as const)('explains %s and opens the download page', async (manual, reason) => {
    const { updates } = await mountWith({ ...STATES.available, manual });
    expect(about().getByText(reason)).toBeDefined();
    fireEvent.click(about().getByRole('button', { name: 'Open download page' }));
    fireEvent.click(bar().getByRole('button', { name: /^Update to/ }));
    const popover = within(screen.getByRole('dialog'));
    expect(popover.getByText(reason)).toBeDefined();
    fireEvent.click(popover.getByRole('button', { name: 'Open download page' }));
    expect(updates.openReleasePage).toHaveBeenCalledTimes(2);
    expect(updates.download).not.toHaveBeenCalled();
  });
});

describe('Settings → About', () => {
  it.each([
    ['idle', 'Not checked yet', 'Check for updates'],
    ['upToDate', "You're on the latest version", 'Check again'],
    ['available', 'Version 0.1.2 is available', 'Download 0.1.2'],
    ['ready', 'Version 0.1.2 is ready to install', 'Restart to update'],
    ['checkFailed', 'FramePilot could not reach the update server.', 'Try again'],
  ] as const)('%s: says so and offers one step', async (name, status, button) => {
    await mountWith(STATES[name]);
    expect(about().getByText(status).getAttribute('aria-live')).toBe('polite');
    expect(about().getByRole('button', { name: button })).toBeDefined();
  });

  it.each([
    ['checking', 'Checking for updates…', 'Checking…'],
    ['downloading', 'Downloading 0.1.2 · 42%', 'Downloading…'],
    ['checkingDownload', 'Checking the download…', 'Checking…'],
    ['installing', 'Restarting…', 'Restarting…'],
  ] as const)('%s: the button waits', async (name, status, button) => {
    const { updates } = await mountWith(STATES[name]);
    expect(
      screen.getByRole('region', { name: 'Updates' }).querySelector('[aria-live]')?.textContent,
    ).toBe(status);
    const action = about().getByRole('button', { name: button });
    expect(action.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(action);
    expect(updates.check).not.toHaveBeenCalled();
    expect(updates.download).not.toHaveBeenCalled();
  });

  it('has no button in a build that cannot check', async () => {
    const { push } = await mountWith(STATES.unsupported);
    expect(about().getByText('Updates are off in development builds.')).toBeDefined();
    expect(about().getAllByRole('button')).toHaveLength(1); // Copy version
    push(updateState({ phase: 'unsupported', unsupported: 'no-feed' }));
    expect(about().getByText('This build has no update source.')).toBeDefined();
  });

  it('checks, says when it last did, and copies the version', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { updates, push } = await mountWith(STATES.idle);
    fireEvent.click(about().getByRole('button', { name: 'Check for updates' }));
    expect(updates.check).toHaveBeenCalledOnce();
    push(updateState({ phase: 'up-to-date', lastCheckedAt: Date.now() - 2 * 60_000 }));
    expect(about().getByText('Checked 2 minutes ago')).toBeDefined();
    fireEvent.click(about().getByRole('button', { name: 'Copy version' }));
    await waitFor(() => about().getByRole('button', { name: 'Version copied' }));
    expect(writeText).toHaveBeenCalledWith('0.1.1');
    vi.unstubAllGlobals();
  });
});

describe('release notes', () => {
  const NOTES = 'Small fixes.\n\n- **Faster exports.** Up to twice as fast.';
  const heading = { name: 'What’s new' };
  const openPopover = () => {
    fireEvent.click(bar().getAllByRole('button')[0]!);
    return within(screen.getByRole('dialog'));
  };

  it.each(['available', 'downloading', 'checkingDownload', 'downloadFailed'] as const)(
    'shows them in the popover and in Settings: %s',
    async (name) => {
      await mountWith({ ...STATES[name], releaseNotes: NOTES });
      const popover = openPopover();
      expect(popover.getByRole('heading', heading)).toBeDefined();
      expect(popover.getByText('Faster exports.').tagName).toBe('STRONG');
      expect(about().getByText('Faster exports.')).toBeDefined();
    },
  );

  it('keeps them when the download finishes with the popover open', async () => {
    const { push } = await mountWith({ ...STATES.downloading, releaseNotes: NOTES });
    openPopover();
    push({ ...STATES.ready, releaseNotes: NOTES });
    const popover = within(screen.getByRole('dialog', { name: /ready to install/ }));
    expect(popover.getByText('Faster exports.')).toBeDefined();
  });

  it('holds their place for a moment, then says nothing about their absence', async () => {
    vi.useFakeTimers();
    try {
      await mountWith(STATES.available);
      const popover = openPopover();
      expect(popover.getByRole('heading', heading)).toBeDefined();
      act(() => void vi.advanceTimersByTime(RELEASE_NOTES_TIME_LIMIT_MS));
      expect(popover.queryByRole('heading', heading)).toBeNull();
      expect(about().queryByRole('heading', heading)).toBeNull();
      expect(popover.getByRole('button', { name: 'Download' })).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a keyboard stop only while there is something to scroll', async () => {
    const host = await mountWith({ ...STATES.available, releaseNotes: NOTES });
    const popover = openPopover();
    expect(popover.queryByRole('region')).toBeNull();
    const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    host.push({ ...STATES.available, releaseNotes: `${NOTES}\n- More.` });
    const scroller = popover.getByRole('region', heading);
    expect(scroller.tabIndex).toBe(0);
    const playheadShortcut = vi.fn();
    window.addEventListener('keydown', playheadShortcut);
    fireEvent.keyDown(scroller, { key: 'ArrowDown' });
    window.removeEventListener('keydown', playheadShortcut);
    expect(playheadShortcut).not.toHaveBeenCalled();
    fireEvent.keyDown(scroller, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    height.mockRestore();
  });
});

describe('restarting', () => {
  const ask = () => fireEvent.click(bar().getByRole('button', { name: 'Restart to update' }));
  const question = () => within(screen.getByRole('dialog'));

  it('restarts only once confirmed, and only after the project is saved', async () => {
    const { updates } = await mountWith(STATES.ready);
    ask();
    expect(screen.getByRole('dialog', { name: 'Restart FramePilot to install 0.1.2?' }));
    fireEvent.click(question().getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveProject).not.toHaveBeenCalled();
    expect(updates.restartToInstall).not.toHaveBeenCalled();

    ask();
    fireEvent.click(question().getByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(updates.restartToInstall).toHaveBeenCalledOnce());
    expect(saveProject.mock.invocationCallOrder[0]!).toBeLessThan(
      updates.restartToInstall.mock.invocationCallOrder[0]!,
    );
  });

  it('does not restart over a project it could not save', async () => {
    saveProject.mockResolvedValue(false);
    const { updates } = await mountWith(STATES.ready);
    ask();
    fireEvent.click(question().getByRole('button', { name: 'Restart to update' }));
    expect((await question().findByRole('alert')).textContent).toContain('could not be saved');
    expect(updates.restartToInstall).not.toHaveBeenCalled();
  });

  it('closes on Escape without letting the dialog underneath hear it', async () => {
    await mountWith(STATES.ready);
    const underneath = vi.fn();
    document.addEventListener('keydown', underneath);
    bar().getByRole('button', { name: 'Restart to update' }).focus();
    ask();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    document.removeEventListener('keydown', underneath);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(underneath).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(bar().getByRole('button', { name: 'Restart to update' }));
  });

  it('mentions an export or an AI edit only while one is running', async () => {
    let emit: (message: ExportProgressMessage) => void = () => {};
    installUpdateBridge(STATES.ready, {
      onExportProgress: (listener) => {
        emit = listener;
        return () => {};
      },
    });
    await mount();
    ask();
    expect(question().getByText('Your project is saved first.')).toBeDefined();
    act(() => emit({ requestId: 'r', status: 'running' }));
    expect(question().getByText(/The running export will be stopped\.$/)).toBeDefined();
    act(() => publishAgentActivity({ running: true, label: null }));
    expect(question().getByText(/The running export and AI edit will be stopped\.$/)).toBeDefined();
    act(() => emit({ requestId: 'r', status: 'completed' }));
    expect(question().getByText(/The running AI edit will be stopped\.$/)).toBeDefined();
  });
});

describe('toasts', () => {
  it('announces a finished download, not an update found in the background', async () => {
    const { push } = await mountWith(STATES.checking);
    push(STATES.available);
    expect(toasts().childElementCount).toBe(0);
    push(STATES.downloading);
    push(STATES.ready);
    expect(toasts().textContent).toContain('Update readyRestart FramePilot to install 0.1.2.');
    fireEvent.click(within(toasts()).getByRole('button', { name: 'Restart to update' }));
    expect(screen.getByRole('dialog', { name: /^Restart FramePilot/ })).toBeDefined();
  });

  it('says an update landed, once, and acknowledges it', async () => {
    const landed = updateState({
      currentVersion: '0.1.2',
      installResult: { outcome: 'applied', from: '0.1.1', to: '0.1.2' },
    });
    const { updates, push } = await mountWith(landed);
    push({ ...landed, phase: 'checking' });
    expect(toasts().childElementCount).toBe(1);
    expect(toasts().textContent).toContain('Updated to 0.1.2');
    expect(updates.acknowledgeInstallResult).toHaveBeenCalledOnce();
    fireEvent.click(within(toasts()).getByRole('button', { name: "What's new" }));
    expect(updates.openReleasePage).toHaveBeenCalledOnce();
  });

  it('says an update did not land, and leads back to it', async () => {
    const { updates } = await mountWith(
      updateState({ installResult: { outcome: 'not-applied', from: '0.1.1', to: '0.1.2' } }),
    );
    expect(toasts().textContent).toContain(
      'The update did not installFramePilot is still on 0.1.1.',
    );
    expect(updates.acknowledgeInstallResult).toHaveBeenCalledOnce();
    fireEvent.click(within(toasts()).getByRole('button', { name: 'Try again' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});

describe('the app menu’s Check for Updates', () => {
  it('opens Settings and runs a check', async () => {
    const { updates, requestShow } = await mountWith(STATES.idle);
    requestShow();
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(updates.check).toHaveBeenCalledOnce();
  });

  it('leaves a downloaded update alone', async () => {
    const { updates, requestShow } = await mountWith(STATES.ready);
    requestShow();
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(updates.check).not.toHaveBeenCalled();
  });
});
