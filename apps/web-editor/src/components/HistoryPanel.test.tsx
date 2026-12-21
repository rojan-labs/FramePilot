/**
 * Tests for the project history panel: empty state, edit rows with author
 * badges, the You/AI filter, and click/nav time-travel through the real store.
 */
import type { JSX } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Patch } from '@framepilot/editor-core';
import type { Project, Timeline } from '@framepilot/timeline-schema';
import { useEditor } from '../editor/useEditor.js';
import { trimClipPatch } from '../editor/patch-builders.js';
import { HistoryPanel } from './HistoryPanel.js';

const clipTimeline: Timeline = {
  tracks: [
    {
      id: 'v',
      type: 'video',
      clips: [
        {
          id: 'c1',
          assetId: 'a',
          trackId: 'v',
          start: 0,
          end: 4,
          sourceStart: 0,
          sourceEnd: 4,
          effects: [],
          keyframes: [],
        },
      ],
    },
  ],
};

const baseProject: Project = {
  id: 'p',
  name: 'Test',
  version: 9,
  fps: 30,
  resolution: { width: 1920, height: 1080 },
  transcript: [],
  angleGroups: [],
  aiMemory: {},
  history: [],
  timeline: clipTimeline,
  assets: [],
  folders: [],
  markers: [],
};

/** An agent-authored trim, so the author badge / filter can be exercised. */
const agentTrim = (): Patch => ({
  patchId: 'agent_1' as Patch['patchId'],
  createdBy: 'agent',
  reason: 'Tightened the intro',
  // Shrinks further than the user edit (→2), so it stays valid when applied after it.
  operations: [{ type: 'trim_clip', clipId: 'c1', start: 0, end: 1 }],
});

/** The agent's narration on a real run runs to paragraphs; this is one. */
const LONG_REASON =
  'I have strong music candidates and the best fit is a symphonic dubstep track ' +
  'with clear beats, percussion, drops and builds, so I am bringing it in and ' +
  'starting to build the visual library around its beat structure before I place ' +
  'a single cut on the timeline.';

const agentLongReasonTrim = (): Patch => ({
  patchId: 'agent_long' as Patch['patchId'],
  createdBy: 'agent',
  reason: LONG_REASON,
  operations: [{ type: 'trim_clip', clipId: 'c1', start: 0, end: 3 }],
});

function Host(): JSX.Element {
  const editor = useEditor(clipTimeline, { assetIds: ['a'] });
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          const patch = trimClipPatch(editor.state.timeline, 'c1', 0, 2);
          if (patch) editor.applyPatch(patch);
        }}
      >
        user-edit
      </button>
      <button type="button" onClick={() => editor.applyPatch(agentTrim())}>
        agent-edit
      </button>
      <button type="button" onClick={() => editor.applyPatch(agentLongReasonTrim())}>
        agent-long-edit
      </button>
      <span aria-label="clip end">{editor.state.timeline.tracks[0]!.clips[0]!.end}</span>
      <HistoryPanel editor={editor} project={baseProject} open onClose={() => {}} />
    </div>
  );
}

describe('HistoryPanel', () => {
  it('shows the empty state before any edit', () => {
    render(<Host />);
    expect(screen.getByText('No edits yet')).toBeDefined();
    // The header says the same thing in its own words, not a duplicate string.
    expect(screen.getByText('Nothing recorded yet')).toBeDefined();
  });

  it('folds a long AI reason behind More and reveals it on demand', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'agent-long-edit' }));
    const reason = screen.getByText(LONG_REASON);
    // Rendered in full (so it stays copyable and searchable) but clamped by CSS
    // until asked for — the flag the stylesheet keys off is on the element.
    expect(reason.getAttribute('data-clamped')).toBe('true');
    const more = screen.getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(screen.getByText(LONG_REASON).getAttribute('data-clamped')).toBe('false');
    expect(screen.getByRole('button', { name: 'Less' })).toBeDefined();
  });

  it('leaves a short AI reason unfolded, with no More control', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'agent-edit' }));
    expect(screen.getByText('Tightened the intro').getAttribute('data-clamped')).toBe('false');
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
  });

  it('counts each filter and keeps the chips queryable by their bare name', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'agent-edit' }));
    // The count is decoration: the accessible name is still the plain word.
    expect(screen.getByRole('button', { name: 'All' }).textContent).toContain('2');
    expect(screen.getByRole('button', { name: 'You' }).textContent).toContain('1');
    expect(screen.getByRole('button', { name: 'AI' }).textContent).toContain('1');
    // Position line: two edits, cursor at the end.
    expect(screen.getByText('2 edits · at the latest')).toBeDefined();
  });

  it('explains an author filter that matches nothing, and offers a way back', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'AI' }));
    expect(screen.getByText(/No edits by the AI yet/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.queryByText(/No edits by the AI yet/)).toBeNull();
    expect(screen.getByText('Trimmed clip')).toBeDefined();
  });

  it('reports the undone tail after stepping back', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'agent-edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('Step 1 of 2 · 1 undone')).toBeDefined();
  });

  it('lists an edit with a human label, the origin node, and the You badge', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    expect(screen.getByText('Trimmed clip')).toBeDefined();
    expect(screen.getByText('Project opened')).toBeDefined();
    // "You" also names the filter chip, so scope to the author badge.
    expect(screen.getByText('You', { selector: '.hist-author-badge' })).toBeDefined();
  });

  it('filters rows by author', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'agent-edit' }));
    // Both edits are trim_clip → two "Trimmed clip" labels.
    expect(screen.getAllByText('Trimmed clip')).toHaveLength(2);

    // Filter to AI: only the agent edit (with its reason) remains.
    fireEvent.click(screen.getByRole('button', { name: 'AI' }));
    expect(screen.getAllByText('Trimmed clip')).toHaveLength(1);
    expect(screen.getByText('Tightened the intro')).toBeDefined();
  });

  it('time-travels to the start via the nav control', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    expect(screen.getByLabelText('clip end').textContent).toBe('2');

    fireEvent.click(screen.getByRole('button', { name: 'Jump to start' }));
    expect(screen.getByLabelText('clip end').textContent).toBe('4');
  });

  it('jumps to a specific edit when its row is clicked', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'user-edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Jump to start' }));
    expect(screen.getByLabelText('clip end').textContent).toBe('4');

    // Redo back to the (now-dimmed) edit by clicking its row.
    fireEvent.click(screen.getByTitle('Redo to this point'));
    expect(screen.getByLabelText('clip end').textContent).toBe('2');
  });

  it('renders nothing when closed', () => {
    function ClosedHost(): JSX.Element {
      const editor = useEditor(clipTimeline, { assetIds: ['a'] });
      return <HistoryPanel editor={editor} project={baseProject} open={false} onClose={() => {}} />;
    }
    const { container } = render(<ClosedHost />);
    expect(container.querySelector('.history-panel')).toBeNull();
  });

  it('is modal in fact and now says so: focus is trapped and Tab cannot leave it', () => {
    render(<Host />);
    const panel = screen.getByRole('dialog', { name: 'Project history' });
    expect(panel.getAttribute('aria-modal')).toBe('true');
    // Opening moves focus into the panel; before the trap, focus stayed on whatever
    // the user last touched and Tab walked straight out under the dimmed backdrop
    // onto the editor controls the panel is covering.
    expect(panel.contains(document.activeElement)).toBe(true);

    const focusable = panel.querySelectorAll<HTMLElement>('button, a[href], input, select');
    focusable[focusable.length - 1]!.focus();
    fireEvent.keyDown(panel, { key: 'Tab' });
    expect(panel.contains(document.activeElement)).toBe(true);
  });
});
