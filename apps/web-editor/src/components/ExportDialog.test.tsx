import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MaskLayerSchema, type Asset, type Timeline } from '@framepilot/timeline-schema';
import type { MatteValidationIssueWire } from '@framepilot/shared-types';
import { ExportDialog } from './ExportDialog.js';
import { OpenedMatteIssuesProvider } from '../editor/openedMattes.js';
import { maskToolStore } from './inspector/masks/useMaskTools.js';
import type { ExportProgressMessage, RendererBridge } from '../editor/bridge.js';

afterEach(() => {
  delete window.framepilot;
});

/** A save-as bridge stub that reports the user cancelling the dialog. */
const cancelledSaveAs: RendererBridge['exportSaveAs'] = vi.fn(async () => ({
  ok: false as const,
  error: 'cancelled',
}));

const DEFAULT_REQUEST_ID = 'req-1';

/**
 * Install a desktop bridge stubbing the async export triad
 * (`exportVideoStart`/`exportVideoCancel`/`onExportProgress`, H1.3b). Returns
 * `emit` to push a progress message to whatever listener the dialog
 * subscribed, and the `exportVideoStart`/`exportVideoCancel` spies.
 */
function installBridge(
  options: {
    requestId?: string | null;
    exportSaveAs?: RendererBridge['exportSaveAs'];
  } = {},
): {
  emit: (message: ExportProgressMessage) => void;
  exportVideoStart: RendererBridge['exportVideoStart'];
  exportVideoCancel: RendererBridge['exportVideoCancel'];
} {
  const requestId = options.requestId === undefined ? DEFAULT_REQUEST_ID : options.requestId;
  let listener: ((message: ExportProgressMessage) => void) | null = null;
  const exportVideoStart = vi.fn(async () => requestId as unknown as string);
  const exportVideoCancel = vi.fn();
  window.framepilot = {
    ping: vi.fn(),
    sidecarStatus: vi.fn(),
    openProject: vi.fn(),
    saveProject: vi.fn(),
    saveProjectDefault: vi.fn(),
    projectsDir: vi.fn(),
    revealProject: vi.fn(),
    recentProjects: vi.fn(),
    exportVideo: vi.fn(),
    exportVideoStart,
    exportVideoCancel,
    onExportProgress: vi.fn((cb: (message: ExportProgressMessage) => void) => {
      listener = cb;
      return () => {
        listener = null;
      };
    }),
    exportSaveAs: options.exportSaveAs ?? cancelledSaveAs,
    aiChat: vi.fn(),
    aiPlan: vi.fn(),
    aiEdit: vi.fn(),
  } as unknown as RendererBridge;
  return {
    emit: (message) => listener?.(message),
    exportVideoStart,
    exportVideoCancel,
  };
}

/** A credit-bearing asset, so the popover renders its longest optional section. */
function creditedAsset(id: string): Asset {
  return {
    id,
    path: `media/${id}.mp3`,
    kind: 'audio',
    source: {
      provider: 'openverse',
      remoteId: id,
      license: 'cc-by',
      attributionRequired: true,
      attribution: `"${id}" by Ada Lovelace is licensed under CC BY 4.0.`,
      creator: 'Ada Lovelace',
      fetchedAt: '2026-08-23T12:00:00.000Z',
    },
  };
}

/** Open the export dropdown — the trigger button's accessible name is "Export
 *  video" (`aria-label`), distinct from the popover's inner "Export" submit
 *  button, so this never collides with `getByRole('button', { name: 'Export' })`. */
function openExportMenu(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Export video' }));
}

const FRAME = { width: 1080, height: 1920, fps: 30 };

describe('ExportDialog', () => {
  it('shows the trigger but keeps the popover closed until clicked', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Export video' })).toBeDefined();
    expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull();
    openExportMenu();
    expect(screen.getByRole('dialog', { name: 'Export video' })).toBeDefined();
  });

  it('closes the popover on Escape', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    expect(screen.getByRole('dialog', { name: 'Export video' })).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull();
  });

  it('traps focus inside the popover and returns it to the Export button', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Export video' });
    trigger.focus();
    openExportMenu();
    const popover = screen.getByRole('dialog', { name: 'Export video' });
    expect(popover.contains(document.activeElement)).toBe(true);

    // Tab from the last control wraps back into the popover rather than walking
    // out into the topbar behind it.
    const inside = [...popover.querySelectorAll<HTMLElement>('button, input, select')];
    const last = inside.at(-1)!;
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(inside[0]);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps the action bar out of the scrolling body, whatever the options add', () => {
    // Regression: the popover itself was the scroller, so the footer scrolled
    // with the options — a project with a credits list pushed the Export button
    // below the fold and the user had to scroll a settings list to reach the
    // button the popover exists for. The footer must be a SIBLING of the body.
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[creditedAsset('cc-by-1'), creditedAsset('cc-by-2')]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    const dialog = screen.getByRole('dialog', { name: 'Export video' });
    const body = dialog.querySelector('.export-body')!;
    const foot = dialog.querySelector('.export-foot')!;
    expect(body).not.toBeNull();
    expect(foot).not.toBeNull();
    expect(body.contains(foot)).toBe(false);
    expect(foot.contains(screen.getByRole('button', { name: 'Export' }))).toBe(true);
  });

  it('summarises the audio section it collapses, so nothing set is hidden silently', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    expect(screen.getByText('Unprocessed')).toBeDefined();
    fireEvent.click(screen.getByLabelText('Reduce background noise'));
    expect(screen.getByText('1 filter on')).toBeDefined();
    fireEvent.click(screen.getByLabelText('Apply limiter'));
    expect(screen.getByText('2 filters on')).toBeDefined();
  });

  it('states what the chosen settings actually render, in the project aspect, with a size estimate', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    expect(screen.getByTestId('export-summary').textContent).toBe(
      '1080 × 1920 · 30 fps · MP4 (H.264) · about 31 MB',
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Resolution' }));
    fireEvent.click(screen.getByRole('option', { name: '720p' }));
    expect(screen.getByTestId('export-summary').textContent).toContain('720 × 1280');
    fireEvent.click(screen.getByRole('combobox', { name: 'Codec' }));
    fireEvent.click(screen.getByRole('option', { name: 'HEVC / H.265 (smaller files)' }));
    expect(screen.getByTestId('export-summary').textContent).toContain('HEVC (H.265)');
  });

  it('stays open when you press an option in one of its own dropdowns', () => {
    // The regression this pins closed the dialog on every settings change. `Select`
    // portals its listbox into `document.body` so the dropdown is not clipped by the
    // popover's overflow, and the popover's outside-press handler asked only whether
    // the press landed inside its own subtree — so picking "720p" read as "clicked
    // away". Every dropdown in the export popover was unusable.
    //
    // It has to be a real `pointerdown`: the other tests here use `fireEvent.click`,
    // which never dispatches one, which is exactly why this survived 32 tests and was
    // only caught by the desktop e2e.
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('combobox', { name: 'Resolution' }));

    const option = screen.getByRole('option', { name: '720p' });
    fireEvent.pointerDown(option, { bubbles: true });
    fireEvent.click(option);

    expect(screen.queryByRole('dialog', { name: 'Export video' })).not.toBeNull();
    expect(screen.getByTestId('export-summary').textContent).toContain('720 × 1280');
  });

  it('still closes when the press really is outside', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    expect(screen.queryByRole('dialog', { name: 'Export video' })).not.toBeNull();

    fireEvent.pointerDown(document.body, { bubbles: true });

    expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull();
  });

  it('caps the resolution at what the sources hold and says so instead of upscaling', () => {
    const assets = [
      { id: 'a', path: 'a.mp4', kind: 'video' as const, media: { width: 1280, height: 720 } },
    ];
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={assets}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    expect(screen.getByTestId('export-summary').textContent).toContain('720 × 1280');
    expect(screen.getByText(/capped there instead of being upscaled/)).toBeDefined();
    fireEvent.click(screen.getByRole('combobox', { name: 'Resolution' }));
    expect(
      screen.getByRole('option', { name: '2160p (upscaled, sources are 720p)' }),
    ).toBeDefined();
  });

  it('takes a custom video bitrate and offers the tier it overrides as the placeholder (P7.3)', async () => {
    const { exportVideoStart } = installBridge();
    const ensureSaved = vi.fn(async () => '/p/project.fp.json');
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={ensureSaved}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();

    const field = screen.getByLabelText('Video bitrate in kbit/s') as HTMLInputElement;
    // Empty means "follow the tier", and the placeholder states what that tier resolves to.
    expect(field.value).toBe('');
    expect(field.placeholder).toMatch(/^\d+ \(recommended\)$/);

    fireEvent.change(field, { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exportVideoStart).toHaveBeenCalled());
    expect(exportVideoStart).toHaveBeenCalledWith(
      expect.objectContaining({ settings: expect.objectContaining({ bitrateKbps: 12345 }) }),
    );
  });

  it('clearing the bitrate — or picking a quality — goes back to the ladder (P7.3)', async () => {
    const { exportVideoStart } = installBridge();
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn(async () => '/p/project.fp.json')}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    const field = screen.getByLabelText('Video bitrate in kbit/s') as HTMLInputElement;

    fireEvent.change(field, { target: { value: '9000' } });
    fireEvent.change(field, { target: { value: '' } });
    expect(field.value).toBe('');

    // A stale override silently outranking a freshly chosen tier is the worst of both.
    fireEvent.change(field, { target: { value: '9000' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Quality' }));
    fireEvent.click(screen.getByRole('option', { name: 'High' }));
    expect((screen.getByLabelText('Video bitrate in kbit/s') as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(exportVideoStart).toHaveBeenCalled());
    const sent = vi.mocked(exportVideoStart).mock.calls[0]![0] as unknown as {
      settings: Record<string, unknown>;
    };
    expect(sent.settings['bitrateKbps']).toBeUndefined();
    expect(sent.settings['quality']).toBe('high');
  });

  it('shows a desktop-only note and disables Export in the browser', () => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    expect(screen.getByRole('note').textContent).toContain('desktop app');
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('saves then starts the export with the chosen settings + burn-in, shows queued→running, prompts Save As, and reveals the output', async () => {
    const { emit, exportVideoStart } = installBridge();
    const ensureSaved = vi.fn(async () => '/p/project.fp.json');
    const onReveal = vi.fn();

    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={ensureSaved}
        onReveal={onReveal}
      />,
    );
    openExportMenu();

    fireEvent.click(screen.getByRole('combobox', { name: 'Format' }));
    fireEvent.click(screen.getByRole('option', { name: 'MOV' }));
    fireEvent.click(screen.getByLabelText('Burn captions into the video'));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    await waitFor(() => expect(ensureSaved).toHaveBeenCalled());
    await waitFor(() => expect(exportVideoStart).toHaveBeenCalled());
    expect(exportVideoStart).toHaveBeenCalledWith({
      projectPath: '/p/project.fp.json',
      settings: {
        resolution: '1080p',
        fps: 'source',
        quality: 'recommended',
        videoCodec: 'h264',
        container: 'mov',
      },
      burnCaptions: true,
      denoise: false,
      limiter: false,
    });

    emit({ requestId: DEFAULT_REQUEST_ID, status: 'queued' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Queued'));

    emit({ requestId: DEFAULT_REQUEST_ID, status: 'running' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Rendering'));

    emit({
      requestId: DEFAULT_REQUEST_ID,
      status: 'completed',
      result: { ok: true, outputPath: '/out/final.mp4', state: 'completed' },
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reveal in folder' })).toBeDefined(),
    );
    // The default (cancelled) Save As stub means the original sandboxed render
    // is still what "Reveal in folder" points at.
    fireEvent.click(screen.getByRole('button', { name: 'Reveal in folder' }));
    expect(onReveal).toHaveBeenCalledWith('/out/final.mp4');
  });

  it('burns the captions the timeline carries unless the editor says otherwise', async () => {
    // The 2026-09-23 export shipped 0 of 45 caption cues: the box started unticked on every
    // open while the monitor burned them in, so the editor never knew to tick it.
    const { exportVideoStart } = installBridge();
    const captioned = {
      tracks: [
        {
          id: 'captions',
          type: 'caption',
          clips: [
            {
              id: 'cue_1',
              assetId: '__caption__',
              trackId: 'captions',
              start: 0,
              end: 1,
              sourceStart: 0,
              sourceEnd: 1,
              effects: [],
            },
          ],
        },
      ],
    } as unknown as Timeline;
    const view = render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn(async () => '/p/project.fp.json')}
        onReveal={vi.fn()}
        projectId="p_burn_default"
        timeline={captioned}
      />,
    );
    openExportMenu();
    const box = screen.getByLabelText('Burn captions into the video') as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() =>
      expect(exportVideoStart).toHaveBeenCalledWith(
        expect.objectContaining({ burnCaptions: true }),
      ),
    );

    // An explicit untick is the editor's decision and survives the next open.
    fireEvent.click(box);
    view.unmount();
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
        projectId="p_burn_default"
        timeline={captioned}
      />,
    );
    openExportMenu();
    expect(
      (screen.getByLabelText('Burn captions into the video') as HTMLInputElement).checked,
    ).toBe(false);
  });

  it('shows a time-left estimate from measured progress and remembers the export (P7.6)', async () => {
    const { emit } = installBridge();
    const ensureSaved = vi.fn(async () => '/p/project.fp.json');
    const onReveal = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <ExportDialog
          frame={FRAME}
          durationSeconds={30}
          assets={[]}
          ensureSaved={ensureSaved}
          onReveal={onReveal}
          projectId="proj_eta"
        />,
      );
      openExportMenu();
      expect(screen.queryByRole('region', { name: 'Recent exports' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      await waitFor(() => expect(ensureSaved).toHaveBeenCalled());

      vi.setSystemTime(new Date('2026-08-29T10:00:00Z'));
      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'running',
        stage: 'rendering_frames',
        progress: 0.1,
      });
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain('10%'));
      // Too little progress since the first sample → no estimate yet (never a guess).
      expect(screen.getByRole('status').textContent).not.toContain('left');

      vi.setSystemTime(new Date('2026-08-29T10:00:10Z'));
      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'running',
        stage: 'rendering_frames',
        progress: 0.5,
      });
      // 40% took 10 s → the remaining 50% takes about 12.5 s.
      await waitFor(() =>
        expect(screen.getByRole('status').textContent).toContain('about 13s left'),
      );

      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'completed',
        result: { ok: true, outputPath: '/out/final.mp4', state: 'completed' },
      });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Reveal in folder' })).toBeDefined(),
      );
      const recent = await screen.findByRole('region', { name: 'Recent exports' });
      expect(recent.textContent).toContain('final.mp4');
      expect(recent.textContent).toContain('1080p · MP4');
      fireEvent.click(screen.getByRole('button', { name: 'Reveal final.mp4 in folder' }));
      expect(onReveal).toHaveBeenCalledWith('/out/final.mp4');
    } finally {
      vi.useRealTimers();
    }
  });

  it('prompts Save As after export and reports the chosen destination', async () => {
    const exportSaveAs = vi.fn(async () => ({
      ok: true as const,
      path: '/Users/me/Downloads/proj123.mp4',
    }));
    const { emit } = installBridge({ exportSaveAs });
    const onReveal = vi.fn();

    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={async () => '/p/project.fp.json'}
        onReveal={onReveal}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    emit({
      requestId: DEFAULT_REQUEST_ID,
      status: 'completed',
      result: { ok: true, outputPath: '/sandbox/exports/proj123.mp4', state: 'completed' },
    });

    // The file leads, the folder sits under it; the whole path is on hover.
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('proj123.mp4'));
    expect(screen.getByRole('status').textContent).toContain('Saved to /Users/me/Downloads');
    expect(exportSaveAs).toHaveBeenCalledWith({
      sourcePath: '/sandbox/exports/proj123.mp4',
      suggestedName: 'proj123.mp4',
    });
    // Once saved, "Save As…" (retry) is gone and reveal points at the saved copy.
    expect(screen.queryByRole('button', { name: 'Save As…' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reveal in folder' }));
    expect(onReveal).toHaveBeenCalledWith('/Users/me/Downloads/proj123.mp4');
  });

  it('offers a Save As retry when the user dismisses the initial dialog', async () => {
    const exportSaveAs = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'cancelled' })
      .mockResolvedValueOnce({ ok: true, path: '/Users/me/Movies/proj123.mp4' });
    const { emit } = installBridge({ exportSaveAs });

    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={async () => '/p/project.fp.json'}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    emit({
      requestId: DEFAULT_REQUEST_ID,
      status: 'completed',
      result: { ok: true, outputPath: '/sandbox/exports/proj123.mp4', state: 'completed' },
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save As…' })).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Save As…' }));

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Saved to /Users/me/Movies'),
    );
    expect(exportSaveAs).toHaveBeenCalledTimes(2);
  });

  describe('after the dialog closes', () => {
    function renderDialog(): void {
      render(
        <ExportDialog
          frame={FRAME}
          durationSeconds={30}
          assets={[]}
          ensureSaved={async () => '/p/project.fp.json'}
          onReveal={vi.fn()}
        />,
      );
    }
    const trigger = (): HTMLElement => screen.getByRole('button', { name: 'Export video' });
    const closeDialog = (): void => {
      // The header's ✕ (the footer has a "Close" too).
      fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
    };

    it('shows the render on the Export button while it runs', async () => {
      const { emit } = installBridge();
      renderDialog();
      openExportMenu();
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      closeDialog();

      emit({ requestId: DEFAULT_REQUEST_ID, status: 'queued' });
      await waitFor(() => expect(trigger().textContent).toBe('Queued…'));

      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'running',
        stage: 'rendering_frames',
        progress: 0.42,
      });
      await waitFor(() => expect(trigger().textContent).toBe('Exporting 42%'));
      expect(trigger().style.getPropertyValue('--export-progress')).toBe('42%');
      // The name stays put (every test and e2e addresses it); the progress is its description.
      expect(trigger().getAttribute('aria-label')).toBe('Export video');
      const description = document.getElementById(trigger().getAttribute('aria-describedby')!);
      expect(description?.textContent).toBe('Exporting 42%');
    });

    it('says Exported when the render finishes with the dialog closed', async () => {
      const { emit } = installBridge({
        exportSaveAs: vi.fn(async () => ({ ok: true as const, path: '/Users/me/out.mp4' })),
      });
      renderDialog();
      openExportMenu();
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      closeDialog();

      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'completed',
        result: { ok: true, outputPath: '/sandbox/exports/out.mp4', state: 'completed' },
      });

      await waitFor(() => expect(trigger().textContent).toBe('Exported'));
      // Opening it shows the result the user has not seen yet.
      openExportMenu();
      expect(screen.getByRole('status').textContent).toContain('Export complete');
    });

    it('shows what the engine noticed as a note on a completed export, not an error', async () => {
      const warning = 'The last 0.4 s is black. If that is your fade out, ignore this.';
      const exportSaveAs = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'cancelled' })
        .mockResolvedValueOnce({ ok: true, path: '/Users/me/out.mp4' });
      const { emit } = installBridge({ exportSaveAs });
      renderDialog();
      openExportMenu();
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'completed',
        result: {
          ok: true,
          outputPath: '/sandbox/exports/out.mp4',
          state: 'completed',
          warnings: [warning],
        },
      });

      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(warning));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(trigger().textContent).toBe('Exported');
      // Saving it afterwards keeps the note.
      fireEvent.click(screen.getByRole('button', { name: 'Save As…' }));
      await waitFor(() =>
        expect(screen.getByRole('status').textContent).toContain('Export complete'),
      );
      expect(screen.getByRole('status').textContent).toContain(warning);
    });

    it('Done returns the dialog to its settings, not the last result', async () => {
      const { emit } = installBridge({
        exportSaveAs: vi.fn(async () => ({ ok: true as const, path: '/Users/me/out.mp4' })),
      });
      renderDialog();
      openExportMenu();
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      emit({
        requestId: DEFAULT_REQUEST_ID,
        status: 'completed',
        result: { ok: true, outputPath: '/sandbox/exports/out.mp4', state: 'completed' },
      });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toBeDefined());

      fireEvent.click(screen.getByRole('button', { name: 'Done' }));

      expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull();
      expect(trigger().textContent).toBe('Export');
      openExportMenu();
      expect(screen.queryByRole('button', { name: 'Reveal in folder' })).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByRole('button', { name: 'Export' })).toBeDefined();
    });
  });

  it('forwards the chosen master-audio options', async () => {
    const { exportVideoStart } = installBridge();
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={async () => '/p/project.fp.json'}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();

    fireEvent.click(screen.getByRole('combobox', { name: 'Loudness preset' }));
    fireEvent.click(screen.getByRole('option', { name: 'Social (-14 LUFS)' }));
    fireEvent.click(screen.getByLabelText('Reduce background noise'));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    await waitFor(() => expect(exportVideoStart).toHaveBeenCalled());
    expect(exportVideoStart).toHaveBeenCalledWith(
      expect.objectContaining({ loudness: 'social', denoise: true, limiter: false }),
    );
  });

  it('forwards the chosen EQ preset and compression toggle (plan H1.4)', async () => {
    const { exportVideoStart } = installBridge();
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={async () => '/p/project.fp.json'}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();

    fireEvent.click(screen.getByRole('combobox', { name: 'EQ preset' }));
    fireEvent.click(screen.getByRole('option', { name: 'Voice clarity' }));
    fireEvent.click(screen.getByLabelText('Even out volume (voice compression)'));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    await waitFor(() => expect(exportVideoStart).toHaveBeenCalled());
    expect(exportVideoStart).toHaveBeenCalledWith(
      expect.objectContaining({ eq: 'voice-clarity', compression: 'voice' }),
    );
  });

  it('reports when the project could not be saved before export', async () => {
    installBridge();
    const ensureSaved = vi.fn(async () => null);
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={ensureSaved}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not save'));
  });

  it('surfaces a render failure from the engine', async () => {
    const { emit } = installBridge();
    const ensureSaved = vi.fn(async () => '/p/project.fp.json');
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={ensureSaved}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    emit({
      requestId: DEFAULT_REQUEST_ID,
      status: 'failed',
      result: {
        ok: false,
        error: "The video encoder failed. Open details for the encoder's own message.",
        detail: 'ffmpeg: Error while opening encoder for output stream #0:0',
      },
    });

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('The video encoder failed'),
    );
    // The raw encoder text is there for whoever needs it, behind a disclosure.
    expect(screen.getByText('Details')).toBeDefined();
    expect(screen.getByText(/Error while opening encoder/)).toBeDefined();
  });

  it('shows a Cancel export button while queued/running and wires it to exportVideoCancel', async () => {
    const { emit, exportVideoCancel } = installBridge();
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={async () => '/p/project.fp.json'}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    emit({ requestId: DEFAULT_REQUEST_ID, status: 'queued' });
    const cancelButton = await screen.findByRole('button', { name: 'Cancel export' });
    fireEvent.click(cancelButton);

    expect(exportVideoCancel).toHaveBeenCalledWith(DEFAULT_REQUEST_ID);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Cancelling'));
    // The live status sits in the pinned footer beside the buttons, not at the
    // end of the scrolling options, so progress never needs scrolling to.
    const foot = screen
      .getByRole('dialog', { name: 'Export video' })
      .querySelector('.export-foot')!;
    expect(foot.contains(screen.getByRole('status'))).toBe(true);

    emit({
      requestId: DEFAULT_REQUEST_ID,
      status: 'cancelled',
      result: { ok: false, error: 'Export cancelled.' },
    });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Export cancelled.'),
    );
  });

  it('stays open across a close/reopen and keeps in-progress state (never loses an export in flight)', async () => {
    const { emit } = installBridge();
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        ensureSaved={async () => '/p/project.fp.json'}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    emit({ requestId: DEFAULT_REQUEST_ID, status: 'running' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Rendering'));

    // Close via the popover's header X (disambiguated from the footer's "Close"
    // button by its title — both share the accessible name "Close").
    fireEvent.click(screen.getByTitle('Close (Esc)'));
    expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull();
    openExportMenu();

    expect(screen.getByRole('status').textContent).toContain('Rendering');
  });
  it('names the unchecked background-removal moments without blocking the export (BR6.6)', () => {
    const matte = MaskLayerSchema.parse({
      id: 'm1',
      kind: 'matte',
      artifact: {
        key: 'a'.repeat(64),
        files: [{ name: 'matte.mkv', sha256: 'b'.repeat(64) }],
        width: 64,
        height: 36,
        coverage: { sourceStart: 0, sourceEnd: 4 },
        packId: 'smart-mask',
        packVersion: '1',
        modelDigests: ['b'.repeat(64)],
      },
      review: { flagged: [{ start: 1, end: 1.5 }], approved: [], locked: [] },
    });
    const timeline = {
      revision: 1,
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: [
            {
              id: 'c1',
              assetId: 'a1',
              trackId: 'v1',
              start: 0,
              end: 4,
              sourceStart: 0,
              sourceEnd: 4,
              effects: [],
              keyframes: [],
              masks: [matte],
            },
          ],
        },
      ],
    } as unknown as Timeline;

    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={30}
        assets={[]}
        timeline={timeline}
        ensureSaved={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();

    expect(screen.getByText(/1 background removal moment hasn't been checked/)).toBeDefined();
    // Never a block: the export button is still there, and Review is an offer beside it.
    expect(screen.getByRole('button', { name: 'Review' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Export' })).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(maskToolStore.getState().reviewRequest?.clipId).toBe('c1');
  });
});

describe('ExportDialog — mattes main found broken when the project opened (BR4.15)', () => {
  const KEY = 'a'.repeat(64);
  const MISSING_REMEDY = 'Background removal data is missing. Run Remove background again.';

  function matteTimeline(): Timeline {
    const matte = MaskLayerSchema.parse({
      id: 'm1',
      kind: 'matte',
      artifact: {
        key: KEY,
        files: [{ name: 'matte.mkv', sha256: 'b'.repeat(64) }],
        width: 64,
        height: 36,
        coverage: { sourceStart: 0, sourceEnd: 4 },
        packId: 'smart-mask',
        packVersion: '1',
        modelDigests: ['b'.repeat(64)],
      },
      review: { flagged: [], approved: [], locked: [] },
    });
    return {
      revision: 1,
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: [
            {
              id: 'c1',
              assetId: 'a1',
              trackId: 'v1',
              start: 0,
              end: 4,
              sourceStart: 0,
              sourceEnd: 4,
              effects: [],
              keyframes: [],
              masks: [matte],
            },
          ],
        },
      ],
    } as unknown as Timeline;
  }

  const broken = (artifactKey = KEY): MatteValidationIssueWire => ({
    clipId: 'c1',
    maskId: 'm1',
    artifactKey,
    code: 'matte_missing',
    status: 'broken',
    remedy: MISSING_REMEDY,
  });

  /** A desktop bridge whose re-check answers only when the test says so. */
  function installRecheck(): (answer: unknown) => void {
    installBridge();
    let answer: (value: unknown) => void = () => {};
    const recheck = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    Object.assign(window.framepilot!, { matteRecheckMedia: recheck });
    return (value) => answer(value);
  }

  function renderOpened(issues: readonly MatteValidationIssueWire[]): void {
    render(
      <OpenedMatteIssuesProvider issues={issues}>
        <ExportDialog
          frame={FRAME}
          durationSeconds={30}
          assets={[]}
          timeline={matteTimeline()}
          ensureSaved={vi.fn()}
          onReveal={vi.fn()}
        />
      </OpenedMatteIssuesProvider>,
    );
    openExportMenu();
  }

  it("shows the remedy at once, before main's re-check answers", () => {
    installRecheck();
    renderOpened([broken()]);
    expect(screen.getByRole('alert').textContent).toBe(MISSING_REMEDY);
  });

  it('keeps showing it when the re-check cannot answer', async () => {
    const answer = installRecheck();
    renderOpened([broken()]);
    await act(async () => answer({ ok: false, code: 'no_project', error: 'No project is open.' }));
    expect(screen.getByRole('alert').textContent).toBe(MISSING_REMEDY);
  });

  it("lets main's answer replace the open-time finding, never adding a second copy", async () => {
    const answer = installRecheck();
    renderOpened([broken()]);
    await act(async () => answer({ ok: true, issues: [] }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops a finding about an artifact the clip no longer uses (re-run since open)', () => {
    installRecheck();
    renderOpened([broken('c'.repeat(64))]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

/** ADR 0201: a clip whose linked original moved cannot be exported until it is relinked. */
describe('ExportDialog — media offline', () => {
  afterEach(() => {
    delete window.framepilot;
  });

  const clipAsset: Asset = {
    id: 'a1',
    path: 'media/p/A001.mov',
    kind: 'video',
    durationSeconds: 4,
  };
  const timeline = {
    tracks: [
      {
        id: 'v1',
        type: 'video',
        clips: [{ id: 'c1', assetId: 'a1', start: 0, end: 4, sourceStart: 0, sourceEnd: 4 }],
      },
    ],
  } as unknown as Timeline;

  it('names the offline clip and will not start the export', async () => {
    const { exportVideoStart } = installBridge();
    const ensureSaved = vi.fn(async () => '/projects/p.fp.json');
    window.framepilot = {
      ...window.framepilot!,
      mediaStatus: vi.fn(async () => ({
        ok: true as const,
        entries: [{ path: 'media/p/A001.mov', online: false, linkedTo: '/Volumes/SSD/A001.mov' }],
      })),
    } as RendererBridge;

    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={4}
        assets={[clipAsset]}
        timeline={timeline}
        ensureSaved={ensureSaved}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();

    await waitFor(() =>
      expect(
        screen.getByText('A001.mov is offline. Relink it in the Media bin before exporting.'),
      ).toBeDefined(),
    );
    const exportButton = screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(exportButton.disabled).toBe(true);
    expect(exportVideoStart).not.toHaveBeenCalled();
    expect(ensureSaved).not.toHaveBeenCalled();
  });
});

describe('ExportDialog, text the export cannot shape (issue #172)', () => {
  const engineSays = (health: object): void => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(health))),
    );
  };
  beforeEach(() => engineSays({ status: 'ok', shapesText: false }));
  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.framepilot;
  });

  const cue = (id: string, start: number, text: string): unknown => ({
    id,
    assetId: '__caption__',
    start,
    end: start + 1,
    effects: [],
    captionCue: { text, words: [] },
  });
  const overlay = (id: string, start: number, text: string): unknown => ({
    id,
    assetId: '__text__',
    start,
    end: start + 1,
    effects: [{ id: `${id}_t`, type: 'text', params: { text }, keyframes: [] }],
  });
  const openWith = (captions: unknown[], overlays: unknown[] = []): void => {
    render(
      <ExportDialog
        frame={FRAME}
        durationSeconds={90}
        assets={[]}
        timeline={
          {
            tracks: [
              { id: 't', type: 'overlay', clips: overlays },
              { id: 'c', type: 'caption', clips: captions },
            ],
          } as unknown as Timeline
        }
        ensureSaved={vi.fn(async () => '/projects/p.fp.json')}
        onReveal={vi.fn()}
      />,
    );
    openExportMenu();
  };

  it('counts the captions, names the script and the first time, and still exports', async () => {
    const { exportVideoStart } = installBridge();
    openWith([cue('a', 1, 'hello'), cue('b', 65.4, 'नमस्ते दोस्तों'), cue('c', 70, 'क्या होगा')]);

    expect((await screen.findByRole('alert')).textContent).toBe(
      '2 captions use Devanagari (Hindi, Marathi). They look right in the preview, but the ' +
        'exported video will draw some of their letters separated, misplaced or out of order. ' +
        'The first one is at 1:05. You can still export.',
    );
    const exportButton = screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(exportButton.disabled).toBe(false);
    fireEvent.click(exportButton);
    await waitFor(() => expect(exportVideoStart).toHaveBeenCalled());
  });

  it('covers one text overlay in the singular', async () => {
    installBridge();
    openWith([], [overlay('t1', 3, 'مرحبا')]);
    expect((await screen.findByRole('alert')).textContent).toBe(
      '1 text overlay uses Arabic. It looks right in the preview, but the exported video will ' +
        'draw some of its letters separated, misplaced or out of order. It is at 0:03. You can ' +
        'still export.',
    );
  });

  it('says nothing when the engine shapes text', async () => {
    engineSays({ status: 'ok', shapesText: true });
    installBridge();
    openWith([cue('a', 1, 'नमस्ते')], [overlay('t1', 3, 'مرحبا')]);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['is from before it could say so', () => engineSays({ status: 'ok' })],
    [
      'cannot be asked',
      () =>
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => {
            throw new Error('ECONNREFUSED');
          }),
        ),
    ],
  ])('warns when the engine %s', async (_name, arrange) => {
    arrange();
    installBridge();
    openWith([cue('a', 1, 'नमस्ते')]);
    expect((await screen.findByRole('alert')).textContent).toContain(
      '1 caption uses Devanagari (Hindi, Marathi).',
    );
  });

  it('drops the captions from the warning when they are not burned in', async () => {
    installBridge();
    openWith([cue('a', 1, 'नमस्ते')], [overlay('t1', 3, 'שלום')]);
    expect((await screen.findByRole('alert')).textContent).toContain(
      '1 caption and 1 text overlay use Devanagari (Hindi, Marathi) and Hebrew.',
    );
    fireEvent.click(screen.getByLabelText('Burn captions into the video'));
    expect(screen.getByRole('alert').textContent).toContain('1 text overlay uses Hebrew.');
  });

  it('says nothing for Latin, Cyrillic, Chinese, Japanese and Korean text', () => {
    installBridge();
    openWith(
      [cue('a', 0, 'déjà vu'), cue('b', 1, 'Привет'), cue('c', 2, '你好 こんにちは 안녕하세요')],
      [overlay('t1', 3, 'Tiếng Việt')],
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
