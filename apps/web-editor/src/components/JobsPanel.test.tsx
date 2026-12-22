import type { JSX } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { CapabilityPackJobWire } from '@framepilot/shared-types';
import type { Asset, Timeline } from '@framepilot/timeline-schema';
import {
  anyJobRunning,
  countLiveJobs,
  createPackJobsStore,
  formatElapsed,
  formatEta,
  jobOutcomeMessages,
  JobOutcomeAnnouncer,
  JobsPanel,
  JobsRail,
  type PackJobsStore,
  useJobOutcomeAnnouncements,
  usePackJobs,
} from './JobsPanel.js';

/** A desktop bridge whose pushes the test drives. */
function fakeBridge(initial: readonly CapabilityPackJobWire[] = []) {
  let listener: ((jobs: readonly CapabilityPackJobWire[]) => void) | undefined;
  const unsubscribe = vi.fn(() => {
    listener = undefined;
  });
  return {
    capabilityPackJobs: vi.fn(async () => initial),
    onCapabilityPackJobsChanged: vi.fn((next: (jobs: readonly CapabilityPackJobWire[]) => void) => {
      listener = next;
      return unsubscribe;
    }),
    capabilityPackJobAction: vi.fn(async () => true),
    unsubscribe,
    push: (jobs: readonly CapabilityPackJobWire[]) => listener?.(jobs),
  };
}

const job = (overrides: Partial<CapabilityPackJobWire> = {}): CapabilityPackJobWire => ({
  id: 'job-1',
  kind: 'matte',
  label: 'Remove background',
  clipId: 'clip-7',
  priority: 'focused',
  state: 'running',
  progress: { phase: 'self_correct', completed: 30, total: 120, round: 2, etaSeconds: 300 },
  resumed: false,
  ...overrides,
});

describe('JobsPanel', () => {
  it('never draws a one-unit step as a finished job: model loading is named and uncounted', () => {
    render(
      <JobsPanel
        jobs={[job({ progress: { phase: 'prepare', completed: 1, total: 1 }, resumed: true, startedAt: Date.now() - 95 * 60_000 })]}
        onAction={vi.fn()}
      />,
    );
    expect(screen.getByText('Loading models')).toBeTruthy();
    expect(screen.queryByText('prepare')).toBeNull();
    const bar = screen.getByRole('progressbar', { name: 'Remove background progress' });
    expect(bar.getAttribute('aria-valuenow')).toBeNull();
    expect(bar.getAttribute('data-indeterminate')).toBe('true');
    expect(screen.getByText(/1 h 35 min so far/)).toBeTruthy();
  });

  it('draws the whole job, and the job\u2019s time left, when the pack reports whole-job frames', () => {
    render(
      <JobsPanel
        jobs={[
          job({
            progress: { phase: 'segment', completed: 12, total: 240, etaSeconds: 40, overallCompleted: 600, overallTotal: 1500, jobEtaSeconds: 300 },
          }),
        ]}
        onAction={vi.fn()}
      />,
    );
    const bar = screen.getByRole('progressbar', { name: 'Remove background progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByText('40%')).toBeTruthy();
    expect(screen.getByText('Finding the subject')).toBeTruthy();
    expect(screen.getByText('About 5 min left')).toBeTruthy();
    expect(screen.queryByText(/in this step/)).toBeNull();
  });

  it('says a running job is pausing, not paused, until it reaches a checkpoint', () => {
    render(<JobsPanel jobs={[job({ pausePending: true })]} onAction={vi.fn()} />);
    expect(screen.getByText('Pausing after this step')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Pause Remove background' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('formats elapsed time to the minute', () => {
    expect(formatElapsed(20)).toBe('Just started');
    expect(formatElapsed(12 * 60)).toBe('12 min so far');
    expect(formatElapsed(2 * 3600)).toBe('2 h so far');
  });

  it('shows name, clip, phase with round, progress and ETA for a running job', () => {
    render(<JobsPanel jobs={[job()]} onAction={vi.fn()} onShowClip={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Jobs' })).toBeTruthy();
    expect(screen.getByText('1 active')).toBeTruthy();
    expect(screen.getByText('Clip clip-7')).toBeTruthy();
    expect(screen.getByText(/Self-correcting \(round 2\)/)).toBeTruthy();
    expect(screen.getByText('About 5 min left in this step')).toBeTruthy();
    expect(screen.getByText('30 of 120')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Remove background progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('25');
  });

  it('offers pause, cancel and show clip for a running job and wires each to its action', () => {
    const onAction = vi.fn();
    const onShowClip = vi.fn();
    render(<JobsPanel jobs={[job()]} onAction={onAction} onShowClip={onShowClip} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause Remove background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show clip for Remove background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Remove background' }));
    expect(onAction.mock.calls).toEqual([
      ['job-1', 'pause'],
      ['job-1', 'cancel'],
    ]);
    expect(onShowClip).toHaveBeenCalledWith('clip-7');
    expect(screen.queryByRole('button', { name: 'Resume Remove background' })).toBeNull();
  });

  it('names paused, export-paused, resumed, failed and finished states with the right actions', () => {
    const onAction = vi.fn();
    render(
      <JobsPanel
        jobs={[
          job({ id: 'p', state: 'paused' }),
          job({ id: 'e', label: 'Export-paused job', state: 'paused_export', resumed: true }),
          job({ id: 'f', label: 'Failed job', state: 'failed', error: 'Disk full or folder not writable.' }),
          { ...job({ id: 'd', label: 'Done job', state: 'completed' }), clipId: undefined } as unknown as CapabilityPackJobWire,
        ]}
        onAction={onAction}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume Remove background' }));
    expect(onAction).toHaveBeenCalledWith('p', 'resume');
    expect(screen.getByRole('listitem', { name: 'Export-paused job: Paused during export' })).toBeTruthy();
    expect(screen.getByText(/Resumed after restart/)).toBeTruthy();
    expect(screen.getByText('Disk full or folder not writable.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel Done job' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Show clip/ })).toBeNull();
    expect(screen.queryAllByRole('progressbar')).toHaveLength(2);
    expect(screen.getByText('2 active')).toBeTruthy();
  });

  it('lists live jobs above finished ones, each group in host order', () => {
    render(
      <JobsPanel
        jobs={[
          job({ id: 'f', label: 'Failed job', state: 'failed', error: 'Out of memory.' }),
          job({ id: 'r', label: 'Running job' }),
          job({ id: 'd', label: 'Done job', state: 'completed' }),
          job({ id: 'q', label: 'Queued job', state: 'queued' }),
        ]}
        onAction={vi.fn()}
      />,
    );
    const active = screen.getByRole('list', { name: 'Active' });
    const finished = screen.getByRole('list', { name: 'Finished' });
    expect(within(active).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual([
      'Running job: Running',
      'Queued job: Waiting',
    ]);
    expect(within(finished).getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual([
      'Failed job: Failed',
      'Done job: Done',
    ]);
    const headings = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(headings).toEqual(['Active', 'Finished']);
    // A failed job's reason stays whole and readable.
    expect(screen.getByText('Out of memory.').className).toContain('jobs-row-error');
  });

  it('hides a group with nothing in it', () => {
    render(<JobsPanel jobs={[job({ state: 'completed' })]} onAction={vi.fn()} />);
    expect(screen.queryByRole('list', { name: 'Active' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Finished' })).toBeTruthy();
  });

  it('keeps a long job name and clip name reachable when they are cut short', () => {
    const label = 'Remove background from the whole interview, every take';
    render(<JobsPanel jobs={[job({ label })]} onAction={vi.fn()} clipLabel={() => 'a-very-long-camera-file-name-A001_C002.mov'} />);
    expect(screen.getByText(label).getAttribute('title')).toBe(label);
    expect(screen.getByText('a-very-long-camera-file-name-A001_C002.mov').getAttribute('title')).toBe(
      'a-very-long-camera-file-name-A001_C002.mov',
    );
  });

  it('asks before cancelling: Keep is focused, Escape backs out to Cancel, Stop cancels once', () => {
    const onAction = vi.fn();
    render(<JobsPanel jobs={[job()]} onAction={onAction} />);
    const cancel = screen.getByRole('button', { name: 'Cancel Remove background' });
    fireEvent.click(cancel);
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText('Cancel this job? Its progress is lost.')).toBeTruthy();
    // The row's other actions give way to the question.
    expect(screen.queryByRole('button', { name: 'Pause Remove background' })).toBeNull();
    const keep = screen.getByRole('button', { name: 'Keep Remove background running' });
    expect(document.activeElement).toBe(keep);
    fireEvent.keyDown(keep, { key: 'Escape' });
    expect(screen.queryByText('Cancel this job? Its progress is lost.')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel Remove background' }));
    expect(onAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep Remove background running' }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Pause Remove background' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Remove background' }));
    expect(onAction.mock.calls).toEqual([['job-1', 'cancel']]);
  });

  it('says Keep job, not Keep running, for a paused job', () => {
    render(<JobsPanel jobs={[job({ state: 'paused' })]} onAction={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    expect(screen.getByRole('button', { name: 'Keep Remove background' }).textContent).toBe('Keep job');
    expect(screen.queryByText('Keep running')).toBeNull();
  });

  it('drops an open cancel confirm when the job stops being live', () => {
    const { rerender } = render(<JobsPanel jobs={[job()]} onAction={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    expect(screen.getByText('Cancel this job? Its progress is lost.')).toBeTruthy();
    rerender(<JobsPanel jobs={[job({ state: 'completed' })]} onAction={vi.fn()} />);
    expect(screen.queryByText('Cancel this job? Its progress is lost.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop Remove background' })).toBeNull();
  });

  it('after Stop, focus lands on the panel heading once the job is cancelled, not on the page', () => {
    const onAction = vi.fn();
    const { rerender } = render(<JobsPanel jobs={[job()]} onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Remove background' }));
    expect(onAction).toHaveBeenCalledWith('job-1', 'cancel');
    rerender(<JobsPanel jobs={[job({ state: 'cancelled' })]} onAction={onAction} />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Jobs' }));
  });

  it('a job that finishes under an open confirm does not drop focus to the page', () => {
    const { rerender } = render(<JobsPanel jobs={[job()]} onAction={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep Remove background running' }));
    rerender(<JobsPanel jobs={[job({ state: 'completed' })]} onAction={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Jobs' }));
  });

  it('leaves focus alone when it is already somewhere else', () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      const { rerender } = render(<JobsPanel jobs={[job()]} onAction={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel Remove background' }));
      outside.focus();
      rerender(<JobsPanel jobs={[job({ state: 'completed' })]} onAction={vi.fn()} />);
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('explains an empty tab: what lands here and where to start one', () => {
    render(<JobsPanel jobs={[]} onAction={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Jobs' })).toBeTruthy();
    expect(screen.getByText('Nothing running')).toBeTruthy();
    expect(screen.getByText('Background removal runs here while you keep editing.')).toBeTruthy();
    expect(screen.getByText('Start one from a clip’s Inspector → Mask.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open Inspector' })).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('offers Open Inspector from the empty state only when it can switch the rail', () => {
    const onOpenInspector = vi.fn();
    const { rerender } = render(<JobsPanel jobs={[]} onAction={vi.fn()} onOpenInspector={onOpenInspector} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Inspector' }));
    expect(onOpenInspector).toHaveBeenCalledTimes(1);
    rerender(<JobsPanel jobs={[job()]} onAction={vi.fn()} onOpenInspector={onOpenInspector} />);
    expect(screen.queryByRole('button', { name: 'Open Inspector' })).toBeNull();
  });

  it('formats ETAs in plain words', () => {
    expect(formatEta(20)).toBe('Less than a minute left');
    expect(formatEta(3_600)).toBe('About 1 h left');
    expect(formatEta(5_400)).toBe('About 1 h 30 min left');
  });
});

describe('createPackJobsStore', () => {
  it('follows the host only while something listens, once, and sends actions', async () => {
    const bridge = fakeBridge([job()]);
    const store = createPackJobsStore(bridge);
    // Creating it asks nothing of the host.
    expect(bridge.capabilityPackJobs).not.toHaveBeenCalled();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = store.subscribe(first);
    const stopSecond = store.subscribe(second);
    expect(bridge.onCapabilityPackJobsChanged).toHaveBeenCalledTimes(1);
    expect(bridge.capabilityPackJobs).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(store.getSnapshot()).toHaveLength(1));
    const pushed = [job({ state: 'completed' })];
    bridge.push(pushed);
    expect(store.getSnapshot()).toBe(pushed);
    expect(first).toHaveBeenCalledTimes(2);
    store.act('job-1', 'cancel');
    expect(bridge.capabilityPackJobAction).toHaveBeenCalledWith({ jobId: 'job-1', action: 'cancel' });
    stopFirst();
    expect(bridge.unsubscribe).not.toHaveBeenCalled();
    stopSecond();
    expect(bridge.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('keeps a push that lands before the first answer', async () => {
    let answer: (jobs: readonly CapabilityPackJobWire[]) => void = () => undefined;
    const bridge = { ...fakeBridge(), capabilityPackJobs: vi.fn(() => new Promise<readonly CapabilityPackJobWire[]>((resolve) => (answer = resolve))) };
    const store = createPackJobsStore(bridge);
    store.subscribe(() => undefined);
    const pushed = [job({ state: 'paused' })];
    bridge.push(pushed);
    answer([job()]);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot()).toBe(pushed);
  });

  it('stops on dispose', () => {
    const bridge = fakeBridge();
    const store = createPackJobsStore(bridge);
    const listener = vi.fn();
    store.subscribe(listener);
    store.dispose();
    expect(bridge.unsubscribe).toHaveBeenCalledTimes(1);
    bridge.push([job()]);
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toEqual([]);
  });

  it('is inert and empty without a bridge (the browser build)', () => {
    const store = createPackJobsStore(null);
    const listener = vi.fn();
    store.subscribe(listener)();
    store.act('job-1', 'pause');
    expect(store.getSnapshot()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('usePackJobs', () => {
  function CountProbe({ store, onRender }: { readonly store: PackJobsStore; readonly onRender: () => void }): JSX.Element {
    onRender();
    const count = usePackJobs(store, countLiveJobs);
    const running = usePackJobs(store, anyJobRunning);
    return <span data-testid="probe">{`${count} ${running}`}</span>;
  }

  it('does not re-render a count reader on a progress-only push', () => {
    const bridge = fakeBridge();
    const store = createPackJobsStore(bridge);
    const onRender = vi.fn();
    render(<CountProbe store={store} onRender={onRender} />);
    act(() => bridge.push([job({ progress: { phase: 'segment', completed: 1, total: 10 } })]));
    expect(screen.getByTestId('probe').textContent).toBe('1 true');
    const renders = onRender.mock.calls.length;
    act(() => bridge.push([job({ progress: { phase: 'segment', completed: 2, total: 10 } })]));
    act(() => bridge.push([job({ progress: { phase: 'segment', completed: 3, total: 10, etaSeconds: 40 } })]));
    expect(onRender).toHaveBeenCalledTimes(renders);
    act(() => bridge.push([job({ state: 'paused' })]));
    expect(screen.getByTestId('probe').textContent).toBe('1 false');
    expect(onRender).toHaveBeenCalledTimes(renders + 1);
  });
});

describe('countLiveJobs', () => {
  it('counts running, waiting and paused jobs, not finished ones', () => {
    expect(
      countLiveJobs([
        job({ id: 'a' }),
        job({ id: 'b', state: 'queued' }),
        job({ id: 'c', state: 'paused_export' }),
        job({ id: 'd', state: 'completed' }),
        job({ id: 'e', state: 'failed' }),
        job({ id: 'f', state: 'cancelled' }),
      ]),
    ).toBe(3);
    expect(countLiveJobs([])).toBe(0);
  });
});

describe('job outcome announcements', () => {
  it('names a job that finished or failed after being live, and nothing else', () => {
    const before = new Map<string, CapabilityPackJobWire['state']>([
      ['a', 'running'],
      ['b', 'paused'],
      ['c', 'running'],
      ['d', 'completed'],
    ]);
    expect(
      jobOutcomeMessages(before, [
        job({ id: 'a', state: 'completed' }),
        job({ id: 'b', label: 'Second clip', state: 'failed' }),
        job({ id: 'c', state: 'cancelled' }),
        job({ id: 'd', state: 'completed' }),
        job({ id: 'new', state: 'completed' }),
      ]),
    ).toEqual(['Remove background finished', 'Second clip failed']);
  });

  it('the announcer leaf speaks once on running to completed and renders nothing', () => {
    const bridge = fakeBridge();
    const store = createPackJobsStore(bridge);
    const announce = vi.fn();
    const { container } = render(<JobOutcomeAnnouncer store={store} announce={announce} />);
    act(() => bridge.push([job()]));
    act(() => bridge.push([job({ progress: { phase: 'segment', completed: 5, total: 10 } })]));
    act(() => bridge.push([job({ state: 'failed' })]));
    act(() => bridge.push([job({ state: 'failed' })]));
    expect(announce.mock.calls).toEqual([['Remove background failed']]);
    expect(container.innerHTML).toBe('');
  });

  it('speaks once on running to completed, never on progress ticks or the first list', () => {
    const announce = vi.fn();
    const { rerender } = renderHook(({ jobs }) => useJobOutcomeAnnouncements(jobs, announce), {
      initialProps: { jobs: [job({ id: 'old', state: 'completed' })] as readonly CapabilityPackJobWire[] },
    });
    rerender({ jobs: [job({ progress: { phase: 'segment', completed: 1, total: 10 } })] });
    rerender({ jobs: [job({ progress: { phase: 'segment', completed: 2, total: 10 } })] });
    expect(announce).not.toHaveBeenCalled();
    rerender({ jobs: [job({ state: 'completed' })] });
    rerender({ jobs: [job({ state: 'completed' })] });
    expect(announce.mock.calls).toEqual([['Remove background finished']]);
  });
});

describe('JobsRail', () => {
  const timeline = { tracks: [] } as unknown as Timeline;
  const assets: readonly Asset[] = [];

  it('reads the store it is given and never touches its own bridge', async () => {
    const unused = fakeBridge();
    const shared = fakeBridge([job({ state: 'paused' })]);
    const store = createPackJobsStore(shared);
    render(<JobsRail timeline={timeline} assets={assets} onShowClip={vi.fn()} bridge={unused} store={store} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume Remove background' }));
    expect(shared.capabilityPackJobAction).toHaveBeenCalledWith({ jobId: 'job-1', action: 'resume' });
    expect(shared.onCapabilityPackJobsChanged).toHaveBeenCalledTimes(1);
    expect(unused.capabilityPackJobs).not.toHaveBeenCalled();
    expect(unused.onCapabilityPackJobsChanged).not.toHaveBeenCalled();
  });

  it('subscribes itself when no list is given', async () => {
    const bridge = {
      capabilityPackJobs: vi.fn(async () => [job()]),
      onCapabilityPackJobsChanged: vi.fn(() => () => undefined),
      capabilityPackJobAction: vi.fn(async () => true),
    };
    render(<JobsRail timeline={timeline} assets={assets} onShowClip={vi.fn()} bridge={bridge} />);
    expect(await screen.findByRole('button', { name: 'Pause Remove background' })).toBeTruthy();
    expect(bridge.onCapabilityPackJobsChanged).toHaveBeenCalledTimes(1);
  });
});
