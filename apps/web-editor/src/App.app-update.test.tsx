/** The shell's half of in-app updates: Settings opens on About, and work is saved first. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { App } from './App.js';
import {
  STATES,
  installUpdateBridge,
  updateState,
} from './components/app-update/update-test-kit.js';

afterEach(() => {
  delete window.framepilot;
  localStorage.clear();
});

async function mountHome(...args: Parameters<typeof installUpdateBridge>) {
  const host = installUpdateBridge(args[0], {
    recentProjects: vi.fn(async () => []),
    onProjectChanged: vi.fn(() => () => {}),
    ...args[1],
  });
  render(<App />);
  await act(async () => {});
  return host;
}

describe('in-app updates in the shell', () => {
  it('opens Settings on About from the app menu, even over another section', async () => {
    const { updates, requestShow } = await mountHome(STATES.idle);
    requestShow();
    const settings = () => screen.getByRole('dialog', { name: 'Settings' });
    const tab = (name: string) => within(settings()).getByRole('tab', { name });
    expect(tab('About').getAttribute('aria-selected')).toBe('true');
    expect(within(settings()).getByText('FramePilot 0.1.1')).toBeDefined();
    expect(updates.check).toHaveBeenCalledOnce();

    fireEvent.click(tab('Privacy'));
    requestShow();
    expect(tab('About').getAttribute('aria-selected')).toBe('true');
  });

  it('shows how the last install ended on the home screen', async () => {
    await mountHome(
      updateState({ installResult: { outcome: 'applied', from: '0.1.1', to: '0.1.2' } }),
    );
    expect(screen.getByLabelText('notifications').textContent).toContain('Updated to 0.1.2');
  });
});
