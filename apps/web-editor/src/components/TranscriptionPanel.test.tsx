/**
 * Tests for the Transcription panel.
 *
 * The behavior that matters to an editor: the words show up grouped by the clip they
 * play over, clicking a line/word seeks, the word under the playhead is marked, footage
 * with no words is listed with a way to transcribe it, and a provider failure is
 * reported honestly instead of leaving a spinner or faking a transcript.
 */
import type { JSX } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyProjectPatch, type Patch } from '@framepilot/editor-core';
import type { Timeline, TranscriptWord } from '@framepilot/timeline-schema';
import type { UseEditor } from '../editor/useEditor.js';
import { beginTranscriptionJob, resetTranscriptionJobs } from '../editor/transcriptionJobs.js';
import { TranscriptionPanel } from './TranscriptionPanel.js';

const transcribe = vi.fn();
vi.mock('../editor/bridge.js', () => ({
  transcribeAsset: (req: unknown) => transcribe(req),
}));
vi.mock('../editor/useSettings.js', () => ({
  useSettings: () => ({ settings: { asrProvider: 'local-whisper' }, update: vi.fn() }),
}));

const timeline: Timeline = {
  tracks: [
    {
      id: 'v',
      type: 'video',
      clips: [
        {
          id: 'c1',
          assetId: 'interview',
          trackId: 'v',
          start: 0,
          end: 10,
          sourceStart: 0,
          sourceEnd: 10,
          effects: [],
          keyframes: [],
        },
      ],
    },
  ],
};

const assets = [
  { id: 'interview', path: '/media/interview.mp4', kind: 'video', durationSeconds: 10 },
  { id: 'broll', path: '/media/broll.mp4', kind: 'video', durationSeconds: 8 },
];

const transcript: readonly TranscriptWord[] = [
  { word: 'hello', start: 0, end: 0.5 },
  { word: 'world', start: 0.6, end: 1.1 },
];

/** A minimal editor whose playhead can be moved to drive the active-word highlight. */
function fakeEditor(words: readonly TranscriptWord[] = transcript): UseEditor & {
  setPlayhead: (t: number) => void;
  applyPatchChecked: ReturnType<typeof vi.fn>;
  seek: ReturnType<typeof vi.fn>;
} {
  let playhead = 0;
  const listeners = new Set<() => void>();
  return {
    state: { timeline, assets, transcript: words } as never,
    seek: vi.fn(),
    applyPatchChecked: vi.fn(() => []),
    getPlayhead: () => playhead,
    subscribePlayhead: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    setPlayhead: (t: number) => {
      playhead = t;
      for (const l of listeners) l();
    },
  } as unknown as UseEditor & {
    setPlayhead: (t: number) => void;
    applyPatchChecked: ReturnType<typeof vi.fn>;
    seek: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  transcribe.mockReset();
  resetTranscriptionJobs();
  window.localStorage.clear();
});

/** Words as the local engine saves them: old times fall on any hundredth of a second. */
const localWords = (assetId: string, starts: readonly number[]): readonly TranscriptWord[] =>
  starts.map((start, index) => ({
    word: `${assetId}-${String(index)}`,
    start,
    end: start + 0.2,
    assetId,
    confidence: null,
    speaker: null,
  }));
const OLD_STARTS = [0.13, 0.41, 0.77, 1.15];
const MEASURED_STARTS = [0.18, 0.44, 0.8, 1.2];

/** An editor that applies the transcript it is given, as the real one does. */
function liveEditor(
  words: readonly TranscriptWord[],
  over: Record<string, unknown> = {},
): ReturnType<typeof fakeEditor> {
  const editor = fakeEditor(words);
  Object.assign(editor.state, over);
  editor.applyPatchChecked.mockImplementation((patch: Patch) => {
    const next = applyProjectPatch({ ...editor.state, folders: [], markers: [] } as never, patch);
    (editor as { state: unknown }).state = { ...editor.state, transcript: next.transcript };
    return [];
  });
  return editor;
}

describe('a transcript with old, estimated word times (#179)', () => {
  const notice = (): HTMLElement | null =>
    screen.queryByText(/estimates from an older version of speech-to-text/);

  it('says which clip, and that undo brings the old words back', () => {
    render(
      <TranscriptionPanel
        editor={fakeEditor(localWords('interview', OLD_STARTS))}
        open
        onClose={vi.fn()}
      />,
    );
    expect(notice()?.textContent).toBe(
      'The word times in interview.mp4 are estimates from an older version of speech-to-text. ' +
        'They can be off, so a cut or caption timed to a word can miss. Transcribing again ' +
        'replaces the words and measures their times. Undo brings the old ones back.',
    );
  });

  it('says what happens to captions that are already made', () => {
    const editor = liveEditor(localWords('interview', OLD_STARTS), {
      timeline: {
        tracks: [
          ...timeline.tracks,
          {
            id: 'cap',
            type: 'caption',
            clips: [{ ...timeline.tracks[0]!.clips[0]!, id: 'cue', captionCue: { text: 'Hi' } }],
          },
        ],
      },
    });
    render(<TranscriptionPanel editor={editor} open onClose={vi.fn()} />);
    expect(notice()?.textContent).toContain(
      'Your captions keep their text and times. To give them the new times, generate them ' +
        'again, which replaces any caption text you edited.',
    );
  });

  it('says nothing about a current transcript, or a hosted one', () => {
    const { rerender } = render(
      <TranscriptionPanel
        editor={fakeEditor(localWords('interview', MEASURED_STARTS))}
        open
        onClose={vi.fn()}
      />,
    );
    expect(notice()).toBeNull();
    const hosted = localWords('interview', OLD_STARTS).map(({ word, start, end, assetId }) => ({
      word,
      start,
      end,
      assetId,
    }));
    rerender(<TranscriptionPanel editor={fakeEditor(hosted)} open onClose={vi.fn()} />);
    expect(notice()).toBeNull();
  });

  it('transcribes every affected clip from one action, saving once, and then goes away', async () => {
    const editor = liveEditor([
      ...localWords('interview', OLD_STARTS),
      ...localWords('broll', OLD_STARTS),
    ]);
    transcribe.mockImplementation(async ({ assetId }: { assetId: string }) => ({
      ok: true,
      assetId,
      words: localWords(assetId, MEASURED_STARTS),
    }));
    const save = vi.fn(async () => '/tmp/p.fp.json');
    const panel = (): JSX.Element => (
      <TranscriptionPanel
        editor={{ ...editor }}
        open
        onClose={vi.fn()}
        ensureSavedForTranscription={save}
      />
    );
    const { rerender } = render(panel());
    expect(notice()?.textContent).toContain('The word times in 2 clips are estimates');

    fireEvent.click(screen.getByRole('button', { name: 'Transcribe again' }));
    await waitFor(() => expect(editor.applyPatchChecked).toHaveBeenCalledTimes(2));
    expect(transcribe.mock.calls.map(([req]) => (req as { assetId: string }).assetId)).toEqual([
      'interview',
      'broll',
    ]);
    // The project on disk is written before the first clip only: a second save here would be of
    // the project as it was before the first clip's new words.
    expect(save).toHaveBeenCalledTimes(1);

    rerender(panel());
    expect(editor.state.transcript.map((word) => word.start)).toEqual([
      ...MEASURED_STARTS,
      ...MEASURED_STARTS,
    ]);
    expect(notice()).toBeNull();
  });

  it('keeps the old words, stops and reports it once when a clip fails', async () => {
    // B-roll is not on the timeline, so it could also be listed as footage without words.
    const editor = liveEditor([
      ...localWords('broll', OLD_STARTS),
      ...localWords('interview', OLD_STARTS),
    ]);
    Object.assign(editor.state, { assets: [assets[1], assets[0]] });
    transcribe.mockResolvedValue({ ok: false, error: 'Whisper model not installed.' });
    render(
      <TranscriptionPanel
        editor={editor}
        open
        onClose={vi.fn()}
        ensureSavedForTranscription={async () => '/tmp/p.fp.json'}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe again' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Whisper model not installed.',
    );
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(editor.applyPatchChecked).not.toHaveBeenCalled();
    expect(notice()).not.toBeNull();
  });
});

describe('TranscriptionPanel', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <TranscriptionPanel editor={fakeEditor()} open={false} onClose={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('groups the words under the clip they play over and seeks on click', () => {
    const editor = fakeEditor();
    render(<TranscriptionPanel editor={editor} open onClose={vi.fn()} />);

    expect(screen.getByText('interview.mp4')).toBeTruthy();
    fireEvent.click(screen.getByText('hello'));
    expect(editor.seek).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByLabelText('seek to 0:00'));
    expect(editor.seek).toHaveBeenCalledTimes(2);
  });

  it('marks the word under the playhead', () => {
    const editor = fakeEditor();
    render(<TranscriptionPanel editor={editor} open onClose={vi.fn()} />);
    act(() => editor.setPlayhead(0.7));
    expect(screen.getByText('world').getAttribute('data-active')).toBe('true');
    expect(screen.getByText('hello').getAttribute('data-active')).toBeNull();
  });

  it('filters lines by the search query', () => {
    render(<TranscriptionPanel editor={fakeEditor()} open onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('search transcription'), {
      target: { value: 'nothing' },
    });
    expect(screen.getByText(/No lines match/)).toBeTruthy();
  });

  it('lists footage with no words and transcribes it through the trusted host', async () => {
    const editor = fakeEditor();
    transcribe.mockResolvedValue({
      ok: true,
      assetId: 'broll',
      words: [{ word: 'later', start: 0, end: 0.4 }],
    });
    render(
      <TranscriptionPanel
        editor={editor}
        open
        onClose={vi.fn()}
        ensureSavedForTranscription={async () => '/tmp/p.fp.json'}
      />,
    );

    expect(screen.getByText('broll.mp4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    await waitFor(() => expect(editor.applyPatchChecked).toHaveBeenCalledTimes(1));
    expect(transcribe.mock.calls[0]?.[0]).toMatchObject({ assetId: 'broll' });
  });

  it('shows progress for an import-triggered job instead of a duplicate action', async () => {
    beginTranscriptionJob('broll', 'whisper-cli');
    render(<TranscriptionPanel editor={fakeEditor()} open onClose={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Transcribe' })).toBeNull();
    expect(await screen.findByRole('progressbar', { name: 'Transcribing broll.mp4' })).toBeTruthy();
  });

  it('reports a provider failure instead of pretending it worked', async () => {
    const editor = fakeEditor();
    transcribe.mockResolvedValue({ ok: false, error: 'Whisper model not installed.' });
    render(
      <TranscriptionPanel
        editor={editor}
        open
        onClose={vi.fn()}
        ensureSavedForTranscription={async () => '/tmp/p.fp.json'}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Whisper model not installed.',
    );
    expect(editor.applyPatchChecked).not.toHaveBeenCalled();
  });

  it('says transcription needs the desktop app when there is no trusted host', async () => {
    render(<TranscriptionPanel editor={fakeEditor()} open onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Transcribe' }));
    expect((await screen.findByRole('alert')).textContent).toContain('desktop app');
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('is honest when nothing has been transcribed yet', () => {
    render(<TranscriptionPanel editor={fakeEditor([])} open onClose={vi.fn()} />);
    expect(screen.getByText(/Nothing transcribed yet/)).toBeTruthy();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<TranscriptionPanel editor={fakeEditor()} open onClose={onClose} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('is modal in fact and now says so: focus is trapped and Tab cannot leave it', () => {
    render(<TranscriptionPanel editor={fakeEditor()} open onClose={vi.fn()} />);
    const panel = screen.getByRole('dialog', { name: 'Transcription' });
    expect(panel.getAttribute('aria-modal')).toBe('true');
    // The panel dims the app behind it, but focus used to stay outside it and Tab
    // walked straight out onto the controls the backdrop is covering.
    expect(panel.contains(document.activeElement)).toBe(true);

    const focusable = panel.querySelectorAll<HTMLElement>('button, a[href], input, select');
    focusable[focusable.length - 1]!.focus();
    fireEvent.keyDown(panel, { key: 'Tab' });
    expect(panel.contains(document.activeElement)).toBe(true);
  });
});
