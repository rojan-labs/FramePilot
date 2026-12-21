/**
 * The setup nudge, end to end through the sidebar: the right one shows for the saved
 * AI config, its button does what it says, and a dismissed one stays gone.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { MemoryPersistence } from '../../ai/conversationPersistence.js';
import { resetConversationsRemountCache } from '../../ai/useConversations.js';
import type { AiSession } from '../../editor/ai.js';
import { AiSidebar, resetAiSidebarScrollCache } from './AiSidebar.js';

const projectWith = (assets: readonly Record<string, unknown>[]): Project =>
  parseProject({
    id: 'p',
    name: 'D',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets,
    timeline: { tracks: [] },
    transcript: [],
    aiMemory: {},
    history: [],
  });

const footage = projectWith([
  { id: 'a', name: 'take.mp4', path: 'media/take.mp4', kind: 'video', duration: 10 },
]);

const idle: AiSession = {
  async *run() {},
  abort() {},
  answer() {},
};

function saveConfig(config: Record<string, unknown>): void {
  localStorage.setItem(
    'framepilot.aiConfig',
    JSON.stringify({ keys: {}, models: {}, baseUrls: {}, ...config }),
  );
}

function renderSidebar(project: Project, onOpenSettings = vi.fn()) {
  render(
    <AiSidebar
      project={project}
      session={idle}
      persistence={new MemoryPersistence()}
      onOpenSettings={onOpenSettings}
    />,
  );
  return onOpenSettings;
}

afterEach(() => {
  localStorage.clear();
  resetAiSidebarScrollCache();
  resetConversationsRemountCache();
});

describe('AiSidebar setup nudge', () => {
  it('asks a Claude user with footage for a free TwelveLabs key, and opens Settings', () => {
    saveConfig({ activeProvider: 'anthropic', keys: { anthropic: 'sk-test' } });
    const onOpenSettings = renderSidebar(footage);

    expect(screen.getByText(/TwelveLabs has a free plan/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('shows nothing once the TwelveLabs key is saved', () => {
    saveConfig({ activeProvider: 'anthropic', keys: { anthropic: 'sk-test' }, twelveLabs: 'tl' });
    renderSidebar(footage);
    expect(screen.queryByText(/TwelveLabs/)).toBeNull();
  });

  it('stays dismissed after the sidebar remounts', () => {
    saveConfig({ activeProvider: 'anthropic', keys: { anthropic: 'sk-test' } });
    const { unmount } = render(
      <AiSidebar project={footage} session={idle} persistence={new MemoryPersistence()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss tip' }));
    expect(screen.queryByText(/TwelveLabs/)).toBeNull();
    unmount();

    renderSidebar(footage);
    expect(screen.queryByText(/TwelveLabs/)).toBeNull();
  });

  it('warns that the offline mock does not edit', () => {
    saveConfig({ activeProvider: 'mock' });
    renderSidebar(projectWith([]));
    expect(screen.getByText(/does not edit your footage/)).toBeTruthy();
  });
});
