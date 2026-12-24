/** The run light follows the shared activity store and costs nothing between runs. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { clearAgentActivity, publishAgentActivity } from '../../editor/agent-activity.js';
import { TimelineRunLight } from './TimelineRunLight.js';

const light = (): Element | null => document.querySelector('.timeline-run-light');

afterEach(() => act(clearAgentActivity));

describe('TimelineRunLight', () => {
  it('is mounted only while a run is live', async () => {
    render(<TimelineRunLight />);
    expect(light()).toBeNull();
    act(() => publishAgentActivity({ running: true, label: null }));
    expect(light()?.getAttribute('aria-hidden')).toBe('true');
    act(clearAgentActivity);
    await waitFor(() => expect(light()).toBeNull());
  });

  it('does not render again for each step of the run', () => {
    const commits = vi.fn();
    render(
      <Profiler id="light" onRender={commits}>
        <TimelineRunLight />
      </Profiler>,
    );
    act(() => publishAgentActivity({ running: true, label: null }));
    commits.mockClear();
    act(() => publishAgentActivity({ running: true, label: 'Reading the timeline' }));
    act(() => publishAgentActivity({ running: true, label: 'Cutting the pauses' }));
    expect(commits).not.toHaveBeenCalled();
  });
});
