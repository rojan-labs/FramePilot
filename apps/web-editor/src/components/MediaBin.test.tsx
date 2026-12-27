/**
 * Tests for the MediaBin import flow's engine-media attachment (plan Phase 8 —
 * real thumbnail previews). The DOM media probe and the disk copy are impure
 * (jsdom has no media pipeline), so the import module is mocked: the bin's job is
 * to thread the *derived* `AssetMedia` from `deriveEngineMedia` onto the asset it
 * adds (so the timeline filmstrip can draw real frames) and to keep importing when
 * derivation fails (engine down → skeleton, never a blocked import).
 */
import type { JSX } from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { Asset, AssetMedia, Clip, Folder, Project } from '@framepilot/timeline-schema';
import { parseProject } from '@framepilot/timeline-schema';
import { MediaBin } from './MediaBin.js';
import { buildAsset, placeImportedMedia, type DeriveMediaWatcher } from '../editor/import.js';
import { addAssetPatch } from '../editor/patch-builders.js';
import { STOCK_PLACEMENT_REJECTED } from '../editor/stock-download.js';
import { TimelineView } from './TimelineView.js';
import { useEditor } from '../editor/useEditor.js';
import { newProject } from '../editor/project.js';

const clipCount = (container: HTMLElement): number =>
  container.querySelectorAll('.clip-block').length;

// Mock the impure import helpers; `buildAsset` stays real so the test exercises
// the actual attach logic (engineMedia → asset.media).
const deriveEngineMedia = vi.fn<(path: string) => Promise<AssetMedia | undefined>>();
/** What the bin passed to follow the latest derivation. */
let watcher: DeriveMediaWatcher = {};
vi.mock('../editor/import.js', async () => {
  const actual = await vi.importActual<typeof import('../editor/import.js')>('../editor/import.js');
  return {
    ...actual,
    probeMediaFile: vi.fn(async (file: File) => ({
      path: 'blob:probe',
      fileName: file.name,
      durationSeconds: 10,
      kind: 'video' as const,
    })),
    placeImportedMedia: vi.fn(async () => ({
      path: 'media/p/clip.mp4',
      fileName: 'clip.mp4',
      durationSeconds: 10,
      kind: 'video' as const,
    })),
    deriveEngineMedia: (path: string, _ref: unknown, following: DeriveMediaWatcher) => {
      watcher = following;
      return deriveEngineMedia(path);
    },
  };
});

const project = newProject('Bin Test');

/** Render the MediaBin against a live editor store and return the store handle. */
function renderBin() {
  const { result } = renderHook(() => useEditor(project.timeline, { assets: [], folders: [] }));
  const view = render(<MediaBin editor={result.current} project={project} />);
  return { result, view };
}

/** Upload one fake file through the bin's file input. */
async function uploadFile(view: ReturnType<typeof render>): Promise<void> {
  const input = view.getByLabelText('import media') as HTMLInputElement;
  const file = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // Let the async importFiles loop (probe → materialize → derive → patch) settle.
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('MediaBin import → engine media attach', () => {
  beforeEach(() => {
    deriveEngineMedia.mockReset();
  });

  it('attaches engine-derived media onto the imported asset', async () => {
    deriveEngineMedia.mockResolvedValue({
      peaks: [0.1, 0.2],
      peaksPerSecond: 10,
      thumbnailPaths: ['media/p/t0.jpg', 'media/p/t1.jpg'],
    });
    const { result, view } = renderBin();
    await uploadFile(view);

    expect(deriveEngineMedia).toHaveBeenCalledWith('media/p/clip.mp4');
    const asset: Asset | undefined = result.current.state.assets[0];
    expect(asset?.media).toEqual({
      peaks: [0.1, 0.2],
      peaksPerSecond: 10,
      thumbnailPaths: ['media/p/t0.jpg', 'media/p/t1.jpg'],
    });
  });

  it('still imports the asset (without media) when derivation fails', async () => {
    deriveEngineMedia.mockResolvedValue(undefined);
    const { result, view } = renderBin();
    await uploadFile(view);

    const asset: Asset | undefined = result.current.state.assets[0];
    expect(asset).toBeDefined();
    expect(asset?.path).toBe('media/p/clip.mp4');
    expect(asset?.media).toBeUndefined();
  });
});

describe('MediaBin finishes unprepared footage (#176)', () => {
  const clip = (name: string, media?: AssetMedia): Asset => ({
    id: name,
    path: `media/p/${name}.mp4`,
    kind: 'video',
    durationSeconds: 3532,
    ...(media ? { media } : {}),
  });
  let store: ReturnType<typeof useEditor>;
  function OpenedBin({ assets }: { readonly assets: readonly Asset[] }): JSX.Element {
    store = useEditor(project.timeline, { assets, folders: [] });
    return <MediaBin editor={store} project={project} />;
  }

  beforeEach(() => {
    deriveEngineMedia.mockReset();
    window.framepilot = {} as NonNullable<typeof window.framepilot>;
  });
  afterEach(() => {
    delete window.framepilot;
  });

  it('prepares only the clips an earlier session left without media or a proxy', async () => {
    deriveEngineMedia.mockImplementation(async (path) => ({ proxyPath: `${path}.proxy` }));
    const assets = [
      clip('interrupted'),
      clip('no_proxy', { peaks: [0.1] }),
      clip('ready', { proxyPath: 'ready.proxy' }),
      { id: 'still', path: 'media/p/still.png', kind: 'image' as const },
    ];
    await act(async () => void render(<OpenedBin assets={assets} />));
    expect(deriveEngineMedia.mock.calls).toEqual([
      ['media/p/interrupted.mp4'],
      ['media/p/no_proxy.mp4'],
    ]);
    expect(store.state.assets[1]!.media).toEqual({
      peaks: [0.1],
      proxyPath: 'media/p/no_proxy.mp4.proxy',
    });
    expect(store.state.history.entries).toHaveLength(0);
  });

  it('asks once for a clip the engine cannot prepare, even when the bin is reopened', async () => {
    deriveEngineMedia.mockResolvedValue({ peaks: [0.2] });
    const assets = [clip('unproxyable')];
    await act(async () => void render(<OpenedBin assets={assets} />));
    cleanup();
    await act(async () => void render(<OpenedBin assets={assets} />));
    expect(deriveEngineMedia).toHaveBeenCalledTimes(1);
  });
});

describe('MediaBin while a long proxy is made', () => {
  const reel: Asset = {
    id: 'reel',
    path: 'media/p/reel.mp4',
    kind: 'video',
    durationSeconds: 3532,
  };
  let store: ReturnType<typeof useEditor>;
  let finish: (media: AssetMedia | undefined) => void = () => {};
  function OpenedBin(): JSX.Element {
    store = useEditor(project.timeline, { assets: [reel], folders: [] });
    return <MediaBin editor={store} project={project} />;
  }

  beforeEach(() => {
    deriveEngineMedia.mockReset();
    deriveEngineMedia.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    window.framepilot = {} as NonNullable<typeof window.framepilot>;
  });
  afterEach(() => {
    delete window.framepilot;
  });

  it('attaches the waveform and pictures at once and counts the proxy up', async () => {
    const view = render(<OpenedBin />);
    await act(async () => watcher.onPartial?.({ peaks: [0.4] }, 0.42));
    expect(store.state.assets[0]!.media).toEqual({ peaks: [0.4] });
    const status = view.getByLabelText('preparing previews');
    expect(status.textContent).toBe('Preparing previews for 1 file… 42% You can edit meanwhile.');
    await act(async () => finish({ peaks: [0.4], proxyPath: 'reel.proxy' }));
    expect(store.state.assets[0]!.media).toEqual({ peaks: [0.4], proxyPath: 'reel.proxy' });
    expect(view.queryByLabelText('preparing previews')).toBeNull();
    expect(store.state.history.entries).toHaveLength(0);
  });

  it('stops wanting the proxy when the clip is removed, and asks again after undo', async () => {
    render(<OpenedBin />);
    expect(watcher.isWanted?.()).toBe(true);
    await act(
      async () =>
        void store.applyPatchChecked({
          id: 'remove_reel',
          operations: [{ type: 'remove_asset', assetId: 'reel' }],
        } as unknown as Parameters<typeof store.applyPatchChecked>[0]),
    );
    expect(store.state.assets).toHaveLength(0);
    expect(watcher.isWanted?.()).toBe(false);
    await act(async () => finish(undefined));
    await act(async () => void store.undo());
    expect(store.state.assets).toHaveLength(1);
    expect(deriveEngineMedia).toHaveBeenCalledTimes(2);
  });
});

describe('MediaBin file names (#171)', () => {
  function renderNames(assets: readonly Asset[]) {
    const named = parseProject({ ...newProject('Names'), assets: [...assets] });
    const { result } = renderHook(() =>
      useEditor(named.timeline, { assets: named.assets, folders: [] }),
    );
    return render(<MediaBin editor={result.current} project={named} />);
  }

  it('labels a card with the name the editor imported, and says what it is stored as on hover', async () => {
    const view = renderNames([
      { id: 'asset_ro_2', path: 'media/p/ro_2.mp4', kind: 'video', originalName: 'ro.mp4' },
    ]);
    const label = view.getByText('ro.mp4', { selector: '.bin-card-name' });
    expect(label.hasAttribute('title')).toBe(false);
    fireEvent.mouseEnter(label.parentElement!);
    const tip = await view.findByRole('tooltip');
    expect(tip.textContent).toBe('ro.mp4Stored in the project as ro_2.mp4');
  });

  it('says only the name when the file is stored under it', async () => {
    const view = renderNames([{ id: 'asset_cam', path: 'media/p/cam.mp4', kind: 'video' }]);
    fireEvent.mouseEnter(view.getByText('cam.mp4', { selector: '.bin-card-name' }).parentElement!);
    expect((await view.findByRole('tooltip')).textContent).toBe('cam.mp4');
  });
});

describe('MediaBin import outcome (#171)', () => {
  const taken: Asset = { id: 'asset_clip', path: 'media/p/other.mp4', kind: 'video' };
  let store: ReturnType<typeof useEditor>;
  function LiveBin(): JSX.Element {
    store = useEditor(project.timeline, { assets: [], folders: [] });
    return <MediaBin editor={store} project={project} />;
  }
  const placed = {
    path: 'media/p/clip.mp4',
    fileName: 'clip.mp4',
    durationSeconds: 10,
    kind: 'video' as const,
  };

  beforeEach(() => {
    deriveEngineMedia.mockReset().mockResolvedValue(undefined);
  });

  it('takes a free id when the agent added an asset while the file was being placed', async () => {
    const id = buildAsset(placed).id;
    let finishPlacing: (media: typeof placed) => void = () => undefined;
    vi.mocked(placeImportedMedia).mockReturnValueOnce(
      new Promise((resolve) => {
        finishPlacing = resolve;
      }),
    );
    const view = render(<LiveBin />);
    await uploadFile(view);
    act(() => store.applyPatch(addAssetPatch({ ...taken, id })));
    await act(async () => finishPlacing(placed));
    expect(store.state.assets.map((asset) => asset.path)).toEqual([
      'media/p/other.mp4',
      'media/p/clip.mp4',
    ]);
    expect(view.getByText('Imported 1 file.')).toBeTruthy();
  });

  it('says a refused import was refused, and derives nothing for it', async () => {
    const view = render(<LiveBin />);
    vi.spyOn(store, 'applyPatchChecked').mockReturnValue([
      { code: 'invalid', severity: 'error', message: 'Refused for a reason.' } as never,
    ]);
    await uploadFile(view);
    expect(store.state.assets).toEqual([]);
    expect(view.queryByText(/^Imported/)).toBeNull();
    expect(
      view.getByText(/Couldn't add clip\.mp4 to the bin: Refused for a reason\./),
    ).toBeTruthy();
    expect(deriveEngineMedia).not.toHaveBeenCalled();
  });
});

describe('MediaBin unified search (footage search v1, H1.5/J4)', () => {
  const asset: Asset = { id: 'asset_1', path: 'media/interview.mp4', kind: 'video' };
  const clip: Clip = {
    id: 'clip_1',
    assetId: asset.id,
    trackId: 'track_1',
    start: 0,
    end: 10,
    sourceStart: 0,
    sourceEnd: 10,
    effects: [],
    keyframes: [],
  };
  const timeline = { tracks: [{ id: 'track_1', type: 'video' as const, clips: [clip] }] };

  /** A project with a real transcript, mapped onto `clip` on the timeline. */
  function transcribedProject(): Project {
    return parseProject({
      ...newProject('Search Test'),
      assets: [asset],
      timeline,
      transcript: [
        { word: 'Thanks', start: 0, end: 1 },
        { word: 'for', start: 1, end: 2 },
        { word: 'watching', start: 2, end: 3 },
        { word: 'the', start: 3, end: 4 },
        { word: 'category', start: 4, end: 5 },
      ],
    });
  }

  /** Render the bin against a store already seeded with `project`'s asset/timeline. */
  function renderSearchBin(project: Project) {
    const { result } = renderHook(() =>
      useEditor(project.timeline, { assets: project.assets, folders: [] }),
    );
    const view = render(<MediaBin editor={result.current} project={project} />);
    return { result, view };
  }

  it('shows an honest empty state when there is no transcript yet', () => {
    const project = parseProject({ ...newProject('No Transcript'), assets: [asset] });
    const { view } = renderSearchBin(project);
    fireEvent.change(view.getByLabelText('search media and transcript'), {
      target: { value: 'watching' },
    });
    expect(view.getByText('Transcribe your footage to search what is said.')).toBeTruthy();
  });

  it('finds a whole-word transcript match and not a substring false-positive', () => {
    const project = transcribedProject();
    const { view } = renderSearchBin(project);
    const input = view.getByLabelText('search media and transcript');

    // "cat" must not match inside "category" (whole-word matching).
    fireEvent.change(input, { target: { value: 'cat' } });
    expect(view.queryByLabelText('transcript matches')).toBeNull();
    expect(view.getByText(/No spoken matches/)).toBeTruthy();

    // The whole word matches.
    fireEvent.change(input, { target: { value: 'category' } });
    expect(view.getByLabelText('transcript matches')).toBeTruthy();
    expect(view.getByText(/Thanks for watching the category/)).toBeTruthy();
  });

  it('seeks the playhead to the matched word on click', () => {
    const project = transcribedProject();
    const { result, view } = renderSearchBin(project);
    fireEvent.change(view.getByLabelText('search media and transcript'), {
      target: { value: 'watching' },
    });
    expect(result.current.getPlayhead()).toBe(0);

    const snippet = view.getByText('Thanks for watching the category');
    const resultButton = snippet.closest('button');
    expect(resultButton).toBeTruthy();
    act(() => {
      fireEvent.click(resultButton!);
    });
    // "watching" is the transcript's 3rd word, starting at t=2.
    expect(result.current.getPlayhead()).toBe(2);
  });

  it('also surfaces filename matches alongside transcript matches', () => {
    const project = transcribedProject();
    const { view } = renderSearchBin(project);
    fireEvent.change(view.getByLabelText('search media and transcript'), {
      target: { value: 'interview' },
    });
    expect(view.getByLabelText(`asset ${asset.id}`)).toBeTruthy();
  });
});

describe('MediaBin → Source monitor wiring (H1.7, J3)', () => {
  const asset: Asset = { id: 'asset_1', path: 'media/interview.mp4', kind: 'video' };
  const project = parseProject({ ...newProject('Source Test'), assets: [asset] });

  /** A card click/dblclick plus a sibling TimelineView to observe real clip placement. */
  function renderBinWithTimeline(onOpenInSource?: (a: Asset) => void) {
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      return (
        <>
          <MediaBin
            editor={editor}
            project={project}
            {...(onOpenInSource ? { onOpenInSource } : {})}
          />
          <TimelineView editor={editor} assets={project.assets} />
        </>
      );
    }
    return render(<Host />);
  }

  it('clicking a card calls onOpenInSource with that asset (does not add to timeline)', () => {
    const onOpenInSource = vi.fn();
    const view = renderBinWithTimeline(onOpenInSource);
    fireEvent.click(view.getByLabelText(`asset ${asset.id}`));
    expect(onOpenInSource).toHaveBeenCalledWith(asset);
    expect(clipCount(view.container)).toBe(0);
  });

  it('double-clicking a card still adds it to the timeline (existing behavior preserved)', () => {
    const onOpenInSource = vi.fn();
    const view = renderBinWithTimeline(onOpenInSource);
    fireEvent.doubleClick(view.getByLabelText(`asset ${asset.id}`));
    expect(clipCount(view.container)).toBe(1);
  });

  it('clicking the "add to timeline" icon button does not also fire onOpenInSource', () => {
    const onOpenInSource = vi.fn();
    const view = renderBinWithTimeline(onOpenInSource);
    // Named by its file, as the card is, not by its id.
    fireEvent.click(view.getByRole('button', { name: 'add interview.mp4 to timeline' }));
    expect(onOpenInSource).not.toHaveBeenCalled();
    expect(clipCount(view.container)).toBe(1);
  });

  it('rendering without onOpenInSource does not throw when a card is clicked', () => {
    const view = renderBinWithTimeline();
    expect(() => fireEvent.click(view.getByLabelText(`asset ${asset.id}`))).not.toThrow();
  });
});

describe('MediaBin and stickers (plan/elements EL6a)', () => {
  const sticker: Asset = {
    id: 'element_fluent3d_fire',
    path: 'media/p/elements/fluent3d/fire.webp',
    kind: 'image',
    media: { width: 318, height: 318 },
    source: {
      provider: 'fluent-emoji',
      remoteId: 'fire',
      license: 'mit',
      attributionRequired: false,
      attribution: 'Fluent Emoji by Microsoft (MIT)',
      fetchedAt: '2026-09-26T00:00:00.000Z',
    },
  };
  const project = parseProject({ ...newProject('Sticker Test'), assets: [sticker] });

  it('badges a sticker as an element and places it over the picture, not as footage', () => {
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      return (
        <>
          <MediaBin editor={editor} project={project} />
          <TimelineView editor={editor} assets={project.assets} />
        </>
      );
    }
    const view = render(<Host />);
    expect(view.getByText('Sticker')).toBeTruthy();
    fireEvent.doubleClick(view.getByLabelText(`asset ${sticker.id}`));
    expect(clipCount(view.container)).toBe(1);
    const lane = view.container.querySelector('.clip-block')?.closest('[data-track-type]');
    expect(lane?.getAttribute('data-track-type')).toBe('overlay');
  });
});

describe('MediaBin card affordances by kind', () => {
  const card = (view: ReturnType<typeof render>, id: string): HTMLElement =>
    view.getByLabelText(`asset ${id}`);

  function renderBinWith(assets: readonly Asset[]): ReturnType<typeof render> {
    const project = parseProject({ ...newProject('Kind Test'), assets: [...assets] });
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      return <MediaBin editor={editor} project={project} />;
    }
    return render(<Host />);
  }

  it('a still image shows neither a play overlay nor a duration badge', () => {
    const image: Asset = {
      id: 'img_1',
      path: 'media/photo.jpeg',
      kind: 'image',
      durationSeconds: 5, // default timeline length, NOT a media duration
    };
    const view = renderBinWith([image]);
    const el = card(view, 'img_1');
    expect(el.querySelector('.bin-card-play')).toBeNull();
    expect(el.querySelector('.bin-card-dur')).toBeNull();
  });

  it('a video keeps the play overlay and duration badge', () => {
    const video: Asset = {
      id: 'vid_1',
      path: 'media/clip.mp4',
      kind: 'video',
      durationSeconds: 5,
    };
    const view = renderBinWith([video]);
    const el = card(view, 'vid_1');
    expect(el.querySelector('.bin-card-play')).not.toBeNull();
    expect(el.querySelector('.bin-card-dur')?.textContent).toBe('0:05');
  });

  it('a video of unknown duration shows no badge rather than a dash placeholder', () => {
    const video: Asset = { id: 'vid_2', path: 'media/clip.mp4', kind: 'video' };
    const view = renderBinWith([video]);
    expect(card(view, 'vid_2').querySelector('.bin-card-dur')).toBeNull();
  });
});

/**
 * Keyboard operability. Every card action used to be mouse-only — the card was a
 * plain `<div>` with click handlers — so a keyboard user could reach the bin and
 * then do nothing in it. The grid is now one tab stop with arrow navigation.
 */
describe('MediaBin keyboard grid', () => {
  const assets: readonly Asset[] = Array.from({ length: 5 }, (_, i) => ({
    id: `v_${i}`,
    path: `media/clip${i}.mp4`,
    kind: 'video' as const,
  }));

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  /** The bin plus a sibling timeline, so placement is observable. */
  function renderGrid(onOpenInSource?: (a: Asset) => void) {
    const project = parseProject({ ...newProject('Keyboard Test'), assets: [...assets] });
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      return (
        <>
          <MediaBin
            editor={editor}
            project={project}
            {...(onOpenInSource ? { onOpenInSource } : {})}
          />
          <TimelineView editor={editor} assets={project.assets} />
        </>
      );
    }
    return render(<Host />);
  }

  /** The tile's focusable open button for `id`. */
  const opener = (view: ReturnType<typeof render>, id: string): HTMLElement => {
    const el = view
      .getByLabelText(`asset ${id}`)
      .querySelector<HTMLButtonElement>('.bin-card-open');
    expect(el).not.toBeNull();
    return el!;
  };

  it('exposes exactly one tab stop for the whole grid (roving tabindex)', () => {
    const view = renderGrid();
    const tabbable = Array.from(view.container.querySelectorAll('.bin-card-open')).filter(
      (el) => el.getAttribute('tabindex') === '0',
    );
    expect(tabbable.length).toBe(1);
    // …and it is the FIRST card, so one Tab reaches the top of the grid.
    expect(tabbable[0]).toBe(opener(view, 'v_0'));
  });

  it('ArrowRight moves the tab stop (and focus) to the next card', () => {
    const view = renderGrid();
    act(() => opener(view, 'v_0').focus());
    fireEvent.keyDown(opener(view, 'v_0'), { key: 'ArrowRight' });
    expect(opener(view, 'v_1').getAttribute('tabindex')).toBe('0');
    expect(opener(view, 'v_0').getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(opener(view, 'v_1'));
  });

  it('ArrowDown moves by a whole row and ArrowLeft steps back', () => {
    const view = renderGrid();
    act(() => opener(view, 'v_0').focus());
    // Default density is 'L' (2 columns), so one row down is two cards on.
    fireEvent.keyDown(opener(view, 'v_0'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(opener(view, 'v_2'));
    fireEvent.keyDown(opener(view, 'v_2'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(opener(view, 'v_1'));
  });

  it('clamps at the grid edges instead of wrapping around', () => {
    const view = renderGrid();
    act(() => opener(view, 'v_0').focus());
    fireEvent.keyDown(opener(view, 'v_0'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(opener(view, 'v_0'));

    fireEvent.keyDown(opener(view, 'v_0'), { key: 'End' });
    expect(document.activeElement).toBe(opener(view, 'v_4'));
    fireEvent.keyDown(opener(view, 'v_4'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(opener(view, 'v_4'));

    fireEvent.keyDown(opener(view, 'v_4'), { key: 'Home' });
    expect(document.activeElement).toBe(opener(view, 'v_0'));
  });

  it('Enter opens the focused card in the Source monitor without placing it', () => {
    const onOpenInSource = vi.fn();
    const view = renderGrid(onOpenInSource);
    // Enter on a <button> is a click in a real browser; jsdom does not synthesize
    // it, so the click is what the keyboard path ultimately dispatches.
    fireEvent.click(opener(view, 'v_1'));
    expect(onOpenInSource).toHaveBeenCalledWith(assets[1]);
    expect(clipCount(view.container)).toBe(0);
  });

  it('Cmd+Enter places the focused card on the timeline', () => {
    const view = renderGrid();
    fireEvent.keyDown(opener(view, 'v_1'), { key: 'Enter', metaKey: true });
    expect(clipCount(view.container)).toBe(1);
  });

  it('Delete removes the focused card from the project', () => {
    const view = renderGrid();
    expect(view.getAllByLabelText(/^asset /).length).toBe(5);
    fireEvent.keyDown(opener(view, 'v_2'), { key: 'Delete' });
    expect(view.queryByLabelText('asset v_2')).toBeNull();
    expect(view.getAllByLabelText(/^asset /).length).toBe(4);
  });

  it('names the tile for assistive tech, including whether it is on the timeline', () => {
    const view = renderGrid();
    expect(opener(view, 'v_0').getAttribute('aria-label')).toBe('Open clip0.mp4');
    fireEvent.keyDown(opener(view, 'v_0'), { key: 'Enter', metaKey: true });
    expect(opener(view, 'v_0').getAttribute('aria-label')).toBe('Open clip0.mp4 (on the timeline)');
  });

  it('gives the windowed grid real list semantics', () => {
    const view = renderGrid();
    const list = view.getByRole('list', { name: 'assets' });
    // The positioned windowing wrappers are presentational, so the cards are the
    // list's items rather than being buried under generic divs.
    expect(list.querySelectorAll('[role="listitem"]').length).toBe(5);
  });
});

/**
 * Tests for the redesign brief's Media-sidebar features: the header count,
 * filter chips, sort, the used-on-timeline indicator, and density. Each spec's
 * view state is `localStorage`-persisted (`useMediaBinView`), so it must be
 * cleared between tests or a later test would inherit an earlier one's choice.
 */
describe('MediaBin redesign: header, filter, sort, used-indicator, density', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  function renderBinWith(
    assets: readonly Asset[],
    folders: readonly Folder[] = [],
  ): ReturnType<typeof render> {
    const project = newProject('Redesign Test');
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: [...assets], folders: [...folders] });
      return <MediaBin editor={editor} project={project} />;
    }
    return render(<Host />);
  }

  const video: Asset = { id: 'vid_1', path: 'media/clip.mp4', kind: 'video' };
  const audio: Asset = { id: 'aud_1', path: 'media/song.mp3', kind: 'audio' };
  const image: Asset = { id: 'img_1', path: 'media/photo.jpg', kind: 'image' };

  it('shows the asset count beside the panel title', () => {
    const view = renderBinWith([video, audio, image]);
    expect(view.getByText('· 3')).toBeTruthy();
  });

  it('filter chips narrow the grid to the selected kind', () => {
    const view = renderBinWith([video, audio, image]);
    expect(view.getByLabelText(`asset ${audio.id}`)).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Audio' }));

    expect(view.queryByLabelText(`asset ${video.id}`)).toBeNull();
    expect(view.getByLabelText(`asset ${audio.id}`)).toBeTruthy();
    expect(view.queryByLabelText(`asset ${image.id}`)).toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'All' }));
    expect(view.getByLabelText(`asset ${video.id}`)).toBeTruthy();
  });

  it('a filter flattens across folders, same as unified search', () => {
    const folder: Folder = { id: 'f1', name: 'Interviews', parentId: null };
    const foldered: Asset = { ...video, folderId: folder.id };
    const view = renderBinWith([foldered], [folder]);
    expect(view.getByLabelText('folder Interviews')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Video' }));

    expect(view.queryByLabelText('folder Interviews')).toBeNull();
    expect(view.getByLabelText(`asset ${foldered.id}`)).toBeTruthy();
  });

  it('shows a kind-specific empty state when a filter matches nothing', () => {
    const view = renderBinWith([video]);
    fireEvent.click(view.getByRole('button', { name: 'Audio' }));
    expect(view.getByText('No audio assets.')).toBeTruthy();
  });

  it('empty-by-filter offers a way back out; empty-by-nothing offers import', () => {
    const view = renderBinWith([video]);
    fireEvent.click(view.getByRole('button', { name: 'Audio' }));
    // The way out of an over-narrow filter is to widen it, not to import.
    const filtered = view.getByRole('note');
    expect(filtered.textContent).toContain('No audio assets.');
    expect(filtered.querySelector('button')?.textContent).toBe('Show all media');
    fireEvent.click(view.getByRole('button', { name: 'Show all media' }));
    expect(view.getByLabelText(`asset ${video.id}`)).toBeTruthy();

    // With nothing in the bin at all, the state names the gap and carries the action.
    const empty = renderBinWith([]);
    const firstRun = empty.getByRole('note');
    expect(firstRun.textContent).toContain('Add your footage');
    expect(firstRun.querySelector('button')?.textContent).toBe('Import media');
  });

  it('clears the search from the keyboard (Esc) and from the field control', () => {
    const view = renderBinWith([video]);
    const input = view.getByLabelText('search media and transcript');
    fireEvent.change(input, { target: { value: 'clip' } });
    expect(view.getByLabelText('search results')).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(view.queryByLabelText('search results')).toBeNull();

    fireEvent.change(input, { target: { value: 'clip' } });
    fireEvent.click(view.getByLabelText('clear search'));
    expect(view.queryByLabelText('search results')).toBeNull();
  });

  it('sorts by name across the flattened bin', () => {
    const assets: Asset[] = [
      { id: 'v_b', path: 'media/b.mp4', kind: 'video' },
      { id: 'v_a', path: 'media/a.mp4', kind: 'video' },
      { id: 'v_c', path: 'media/c.mp4', kind: 'video' },
    ];
    const view = renderBinWith(assets);
    fireEvent.click(screen.getByRole('combobox', { name: 'Sort media' }));
    fireEvent.click(screen.getByRole('option', { name: 'Name' }));

    const ids = Array.from(view.container.querySelectorAll('[aria-label^="asset "]')).map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(ids).toEqual(['asset v_a', 'asset v_b', 'asset v_c']);
  });

  it('shows a dot once an asset has a clip on the timeline, not before', () => {
    const project = newProject('Used Test');
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: [video], folders: [] });
      return <MediaBin editor={editor} project={project} />;
    }
    const view = render(<Host />);
    const getCard = () => view.getByLabelText(`asset ${video.id}`);
    expect(getCard().querySelector('.bin-card-used')).toBeNull();

    fireEvent.doubleClick(getCard());

    expect(getCard().querySelector('.bin-card-used')).not.toBeNull();
  });

  it('density re-flows the grid column count and persists the choice', () => {
    const assets = Array.from({ length: 5 }, (_, i) => ({
      id: `v_${i}`,
      path: `media/clip${i}.mp4`,
      kind: 'video' as const,
    }));
    const view = renderBinWith(assets);
    // Default density is 'L' — 2 columns, matching the bin's original layout.
    expect(
      view.container.querySelectorAll('.bin-grid-row')[0]?.querySelectorAll('.bin-card').length,
    ).toBe(2);

    fireEvent.click(view.getByRole('button', { name: 'S' }));
    expect(
      view.container.querySelectorAll('.bin-grid-row')[0]?.querySelectorAll('.bin-card').length,
    ).toBe(4);
    expect(view.getByLabelText('media bin').getAttribute('data-density')).toBe('S');
  });
});

/**
 * Import progress: probing, copying, and deriving media all take real time on
 * camera-scale files. Until the asset lands, the bin must SHOW the wait — a
 * placeholder card per file — instead of looking idle or empty.
 */
describe('MediaBin import skeleton', () => {
  beforeEach(() => {
    deriveEngineMedia.mockReset();
  });

  it('imports the footage chosen with a new project, once', async () => {
    deriveEngineMedia.mockResolvedValue(undefined);
    const emptyProject = newProject('From Footage');
    const files = [new File([new Uint8Array([1])], 'clip.mp4', { type: 'video/mp4' })];
    const onTaken = vi.fn();
    function Host({ footage }: { footage?: readonly File[] }): JSX.Element {
      const editor = useEditor(emptyProject.timeline, { assets: [], folders: [] });
      return (
        <MediaBin
          editor={editor}
          project={emptyProject}
          onStartingFootageTaken={onTaken}
          {...(footage ? { startingFootage: footage } : {})}
        />
      );
    }
    const view = render(<Host footage={files} />);
    // Adding the asset re-renders the bin with the same footage still in its props.
    await waitFor(() => expect(view.container.querySelectorAll('.bin-card')).toHaveLength(1));
    view.rerender(<Host footage={files} />);
    view.rerender(<Host />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.container.querySelectorAll('.bin-card')).toHaveLength(1);
    expect(onTaken).toHaveBeenCalledTimes(1);
  });

  it('shows a placeholder card per in-flight file and clears it when the file is placed', async () => {
    // Hold the placement (link or copy) open so the import is observably mid-flight.
    let release: () => void = () => {};
    vi.mocked(placeImportedMedia).mockImplementationOnce(
      (media) =>
        new Promise((resolve) => {
          release = () => resolve({ ...media, path: 'media/p/clip.mp4' });
        }),
    );
    deriveEngineMedia.mockResolvedValue(undefined);
    const emptyProject = newProject('Skeleton Test');
    function Host(): JSX.Element {
      const editor = useEditor(emptyProject.timeline, { assets: [], folders: [] });
      return <MediaBin editor={editor} project={emptyProject} />;
    }
    const view = render(<Host />);
    const input = view.getByLabelText('import media') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });

    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Mid-import: a shimmering placeholder card, and NOT the "no media yet" copy.
    expect(view.getByLabelText('importing clip.mp4')).toBeTruthy();
    expect(view.container.querySelector('.skeleton')).not.toBeNull();
    expect(view.queryByText(/Add your footage/)).toBeNull();

    await act(async () => {
      release();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.queryByLabelText('importing clip.mp4')).toBeNull();
    expect(view.getAllByLabelText(/^asset /).length).toBe(1);
  });

  it('puts the card in before the engine has derived anything, and attaches its media later (ADR 0201)', async () => {
    // A proxy is minutes of transcode for long 4K footage; the card must not wait for it.
    let release: (value: AssetMedia | undefined) => void = () => {};
    deriveEngineMedia.mockImplementation(
      () => new Promise<AssetMedia | undefined>((resolve) => (release = resolve)),
    );
    let live: ReturnType<typeof useEditor> | null = null;
    const emptyProject = newProject('Derive Later');
    function Host(): JSX.Element {
      const editor = useEditor(emptyProject.timeline, { assets: [], folders: [] });
      live = editor;
      return <MediaBin editor={editor} project={emptyProject} />;
    }
    const view = render(<Host />);
    const input = view.getByLabelText('import media') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });

    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });

    expect(view.getAllByLabelText(/^asset /).length).toBe(1);
    expect(view.getByLabelText('preparing previews').textContent).toContain('1 file');
    expect(live!.state.assets[0]!.media).toBeUndefined();
    const historyBefore = live!.history.entries.length;

    await act(async () => {
      release({ proxyPath: '.framepilot-derived/abc/proxy.mp4', peaks: [0.5] });
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });

    expect(live!.state.assets[0]!.media).toEqual({
      proxyPath: '.framepilot-derived/abc/proxy.mp4',
      peaks: [0.5],
    });
    expect(live!.history.entries.length).toBe(historyBefore);
    expect(view.queryByLabelText('preparing previews')).toBeNull();
  });
});

describe('MediaBin — reveal in bin (UX-08)', () => {
  const assets: readonly Asset[] = [
    { id: 'v_0', path: 'media/intro.mp4', kind: 'video' as const },
    { id: 'v_1', path: 'media/broll.mp4', kind: 'video' as const },
  ];

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  /** One mounted bin whose reveal request can be flipped, as the real host does. */
  function renderRevealable() {
    const project = parseProject({ ...newProject('Reveal Test'), assets: [...assets] });
    function Host({ reveal }: { reveal?: { assetId: string; seq: number } }): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      return (
        <MediaBin
          editor={editor}
          project={project}
          {...(reveal ? { revealRequest: reveal } : {})}
        />
      );
    }
    const view = render(<Host />);
    return {
      view,
      reveal: async (assetId: string, seq: number) => {
        view.rerender(<Host reveal={{ assetId, seq }} />);
        await act(async () => {});
      },
    };
  }

  const opener = (id: string): Element | null =>
    screen.getByLabelText(`asset ${id}`).querySelector('.bin-card-open');

  it('gives the revealed card the grid’s focus', async () => {
    const { reveal } = renderRevealable();
    await reveal('v_1', 1);
    expect(document.activeElement).toBe(opener('v_1'));
  });

  // The card the user asked for may be filtered out of the list entirely. A reveal
  // that leaves the search box alone reveals nothing and looks broken — and the
  // caller (the timeline) has no way to know the bin is filtered.
  it('clears a search filter that is hiding the card', async () => {
    const { reveal } = renderRevealable();
    fireEvent.change(screen.getByLabelText('search media and transcript'), {
      target: { value: 'nothing-matches-this' },
    });
    expect(screen.queryByLabelText('asset v_1')).toBeNull();

    await reveal('v_1', 1);
    expect(screen.getByLabelText('asset v_1')).toBeTruthy();
    expect(document.activeElement).toBe(opener('v_1'));
  });

  // The second right-click on the same clip is exactly the case where the user has
  // scrolled away since the first, so the id alone cannot be the trigger.
  it('reveals the same asset again when the request repeats', async () => {
    const { reveal } = renderRevealable();
    await reveal('v_1', 1);
    (document.activeElement as HTMLElement | null)?.blur();
    await reveal('v_1', 2);
    expect(document.activeElement).toBe(opener('v_1'));
  });
});

/**
 * **Add as overlay** on the user's own images (plan/elements EL11, ADR 0193 amendment "bin
 * images"): a logo, a screenshot or a cut-out laid over the footage at the playhead through the
 * Pexels overlay's builder. Offered for images only: the user's own videos widen MD-E5 and are the
 * maintainer's call, sound has no picture, and a sticker is placed as a sticker.
 */
describe('MediaBin — Add as overlay on the user’s own images', () => {
  const footage: Asset = { id: 'cam', path: 'media/cam.mp4', kind: 'video', durationSeconds: 30 };
  const logo: Asset = {
    id: 'asset_logo',
    path: 'media/logo.png',
    kind: 'image',
    durationSeconds: 5,
    media: { width: 400, height: 200 },
  };
  const song: Asset = { id: 'asset_song', path: 'media/song.mp3', kind: 'audio' };
  const sticker: Asset = {
    id: 'element_fluent3d_fire',
    path: 'media/p/elements/fluent3d/fire.webp',
    kind: 'image',
    media: { width: 318, height: 318 },
    source: {
      provider: 'fluent-emoji',
      remoteId: 'fire',
      license: 'mit',
      attributionRequired: false,
      attribution: 'Fluent Emoji by Microsoft (MIT)',
      fetchedAt: '2026-09-26T00:00:00.000Z',
    },
  };
  const talk: Clip = {
    id: 'clip_talk',
    assetId: footage.id,
    trackId: 'video_1',
    start: 0,
    end: 30,
    sourceStart: 0,
    sourceEnd: 30,
    effects: [],
    keyframes: [],
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  /**
   * The bin over a talking head, the playhead at 4 s; `live()` is the editor as last rendered.
   * `refuse` stands in for a timeline that refuses the patch (its checked apply says why).
   */
  function renderOverlayBin(onAnnounce?: (message: string) => void, refuse = false) {
    const project = parseProject({
      ...newProject('Overlay Test'),
      assets: [footage, logo, song, sticker],
      timeline: { tracks: [{ id: 'video_1', type: 'video', clips: [talk] }] },
    });
    let current: ReturnType<typeof useEditor> | null = null;
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      current = editor;
      return (
        <MediaBin
          editor={
            refuse
              ? {
                  ...editor,
                  applyPatchChecked: () =>
                    [
                      { code: 'overlap', severity: 'error', message: "Clips 'a' and 'b' overlap" },
                    ] as never,
                }
              : editor
          }
          project={project}
          {...(onAnnounce ? { onAnnounce } : {})}
          onOpenInSource={() => undefined}
        />
      );
    }
    const view = render(<Host />);
    const live = (): ReturnType<typeof useEditor> => current!;
    act(() => live().seek(4));
    return { view, live };
  }

  /** A card's overlay button, by the file name the card shows. */
  const overlayButton = (name: string): HTMLElement | null =>
    screen.queryByRole('button', { name: `add ${name} as an overlay` });
  const opener = (id: string): HTMLElement =>
    screen.getByLabelText(`asset ${id}`).querySelector<HTMLElement>('.bin-card-open')!;
  const clipsOf = (editor: ReturnType<typeof useEditor>) =>
    editor.state.timeline.tracks.flatMap((track) => track.clips);

  it('is offered on an image card, and not on video, audio or a sticker', () => {
    renderOverlayBin();
    expect(overlayButton('logo.png')).not.toBeNull();
    expect(overlayButton('cam.mp4')).toBeNull();
    expect(overlayButton('song.mp3')).toBeNull();
    expect(overlayButton('fire.webp')).toBeNull();
    // Out of the tab ring, like the card's other icon buttons: the grid is one tab stop.
    expect(overlayButton('logo.png')?.getAttribute('tabindex')).toBe('-1');
    // Its sibling Add is named by the file too, and the two names differ.
    expect(screen.getByRole('button', { name: 'add logo.png to timeline' })).toBeTruthy();
  });

  it('lays the image over the footage at the playhead, selected and announced', () => {
    const onAnnounce = vi.fn();
    const { live } = renderOverlayBin(onAnnounce);
    act(() => fireEvent.click(overlayButton('logo.png')!));

    const placed = clipsOf(live()).find((clip) => clip.assetId === logo.id);
    // At the playhead, over the footage, for the image's five seconds.
    expect(placed).toMatchObject({ start: 4, end: 9 });
    expect(placed?.keyframes.map((k) => [k.property, k.value])).toEqual([
      ['scale', 0.4],
      ['x', 0],
      ['y', 0],
    ]);
    // On a lane in front of the footage, which stays where it was.
    const lanes = live().state.timeline.tracks.map((track) => track.id);
    expect(lanes.indexOf(placed!.trackId)).toBeLessThan(lanes.indexOf('video_1'));
    expect(clipsOf(live()).find((clip) => clip.id === talk.id)).toMatchObject(talk);
    // The image was already the project's: the edit adds no asset.
    const last = live().state.history.entries.at(-1)!;
    expect(last.patch.operations.map((op) => op.type)).not.toContain('add_asset');
    expect(live().state.selection).toBe(placed!.id);
    expect(onAnnounce).toHaveBeenCalledWith('Added logo.png as an overlay at 0:04');
  });

  it('is on the focused card’s keyboard too: Cmd+Shift+Enter overlays, Cmd+Enter still adds', () => {
    const { live } = renderOverlayBin();
    fireEvent.keyDown(opener(logo.id), { key: 'Enter', metaKey: true, shiftKey: true });
    const overlays = clipsOf(live()).filter((clip) => clip.assetId === logo.id);
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({ start: 4 });
    // Ctrl on Windows and Linux, as Cmd+Enter's add is.
    act(() => live().seek(12));
    fireEvent.keyDown(opener(logo.id), { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(clipsOf(live()).filter((clip) => clip.assetId === logo.id)).toHaveLength(2);
    // A card with no overlay takes no overlay shortcut: nothing is placed.
    fireEvent.keyDown(opener(footage.id), { key: 'Enter', metaKey: true, shiftKey: true });
    expect(clipsOf(live())).toHaveLength(3);
  });

  it('names the shortcuts as the platform spells them: Control off a Mac, Meta on one', () => {
    renderOverlayBin();
    // jsdom is not a Mac: Control, and the title says Ctrl.
    expect(opener(logo.id).getAttribute('aria-keyshortcuts')).toBe(
      'Enter Control+Enter Control+Shift+Enter Delete Shift+F10',
    );
    expect(opener(logo.id).getAttribute('title')).toContain(
      'Ctrl+Enter: add to timeline · Ctrl+Shift+Enter: add as overlay',
    );
    // The overlay shortcut only where there is an overlay.
    expect(opener(footage.id).getAttribute('aria-keyshortcuts')).toBe(
      'Enter Control+Enter Delete Shift+F10',
    );
    expect(opener(footage.id).getAttribute('title')).not.toContain('overlay');
    cleanup();
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      renderOverlayBin();
      expect(opener(logo.id).getAttribute('aria-keyshortcuts')).toBe(
        'Enter Meta+Enter Meta+Shift+Enter Delete Shift+F10',
      );
      expect(opener(logo.id).getAttribute('title')).toContain('⌘⇧↩: add as overlay');
    } finally {
      platform.mockRestore();
    }
  });

  it('lasts the image’s five seconds, or until the programme ends if that is sooner', () => {
    // The talking head runs 30 s, far past five: the image keeps its own length.
    const { live } = renderOverlayBin();
    act(() => fireEvent.click(overlayButton('logo.png')!));
    // Near the end, it stops with the programme rather than running on over black.
    act(() => live().seek(27));
    act(() => fireEvent.click(overlayButton('logo.png')!));
    expect(
      clipsOf(live())
        .filter((clip) => clip.assetId === logo.id)
        .map((clip) => [clip.start, clip.end]),
    ).toEqual([
      [4, 9],
      [27, 30],
    ]);
  });

  it('says so in the bin when the timeline refuses it, and places nothing', () => {
    const onAnnounce = vi.fn();
    const { live } = renderOverlayBin(onAnnounce, true);
    act(() => fireEvent.click(overlayButton('logo.png')!));
    expect(screen.getByRole('status', { name: 'import status' }).textContent).toBe(
      STOCK_PLACEMENT_REJECTED,
    );
    expect(clipsOf(live()).some((clip) => clip.assetId === logo.id)).toBe(false);
    expect(live().state.selection).toBeNull();
    expect(onAnnounce).not.toHaveBeenCalled();
  });

  it('comes off in one undo, and the image stays in the bin', () => {
    const { live } = renderOverlayBin();
    const lanesBefore = live().state.timeline.tracks.map((track) => track.id);
    act(() => fireEvent.click(overlayButton('logo.png')!));
    expect(live().state.timeline.tracks).toHaveLength(lanesBefore.length + 1);
    act(() => live().undo());
    expect(live().state.timeline.tracks.map((track) => track.id)).toEqual(lanesBefore);
    expect(clipsOf(live()).some((clip) => clip.assetId === logo.id)).toBe(false);
    expect(live().state.assets.map((asset) => asset.id)).toContain(logo.id);
    expect(screen.getByLabelText(`asset ${logo.id}`)).toBeTruthy();
  });
});

/**
 * A card's secondary actions (the release-gate UI pass): Relink and Remove are named by the file
 * and are also under **More actions**, which the focused card opens with Shift+F10 — the keyboard
 * path Relink never had. At narrow card widths the menu is the only place they show (a container
 * query hides the direct buttons, which jsdom does not evaluate).
 */
describe('MediaBin — a card’s More actions', () => {
  const logo: Asset = {
    id: 'asset_logo',
    path: 'media/logo.png',
    kind: 'image',
    durationSeconds: 5,
    media: { width: 400, height: 200 },
  };
  const sticker: Asset = {
    id: 'element_fluent3d_fire',
    path: 'media/p/elements/fluent3d/fire.webp',
    kind: 'image',
    media: { width: 318, height: 318 },
    source: {
      provider: 'fluent-emoji',
      remoteId: 'fire',
      license: 'mit',
      attributionRequired: false,
      attribution: 'Fluent Emoji by Microsoft (MIT)',
      fetchedAt: '2026-09-26T00:00:00.000Z',
    },
  };

  afterEach(() => {
    delete (window as unknown as { framepilot?: unknown }).framepilot;
    localStorage.clear();
  });

  function renderMenuBin(relink?: ReturnType<typeof vi.fn>) {
    if (relink !== undefined) {
      (window as unknown as { framepilot?: unknown }).framepilot = {
        projectChooseRelinkFile: relink,
      };
    }
    const project = parseProject({
      ...newProject('Menu Test'),
      assets: [logo, sticker],
    });
    const onOpenInSource = vi.fn();
    let current: ReturnType<typeof useEditor> | null = null;
    function Host(): JSX.Element {
      const editor = useEditor(project.timeline, { assets: project.assets, folders: [] });
      current = editor;
      return <MediaBin editor={editor} project={project} onOpenInSource={onOpenInSource} />;
    }
    render(<Host />);
    return { onOpenInSource, live: () => current! };
  }

  const opener = (id: string): HTMLElement =>
    screen.getByLabelText(`asset ${id}`).querySelector<HTMLElement>('.bin-card-open')!;

  it('names Relink and Remove by the file, and offers both again under More actions', () => {
    renderMenuBin(vi.fn(async () => ({ ok: false, code: 'cancelled' })));
    expect(screen.getByRole('button', { name: 'relink logo.png' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'remove logo.png' })).toBeTruthy();
    const more = screen.getByRole('button', { name: 'More actions for logo.png' });
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(more.getAttribute('tabindex')).toBe('-1');
    expect(opener(logo.id).getAttribute('aria-keyshortcuts')).toContain('Shift+F10');
    fireEvent.click(more);
    const menu = screen.getByRole('menu', { name: 'More actions for logo.png' });
    expect(
      Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent),
    ).toEqual(['Relink media…', 'Remove from project']);
    expect(more.getAttribute('aria-expanded')).toBe('true');
  });

  it('opens from the focused card with Shift+F10, moves by arrow, and Escape gives focus back', () => {
    renderMenuBin(vi.fn(async () => ({ ok: false, code: 'cancelled' })));
    act(() => opener(logo.id).focus());
    fireEvent.keyDown(opener(logo.id), { key: 'F10', shiftKey: true });
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(opener(logo.id));
    // The context-menu key opens it as well.
    fireEvent.keyDown(opener(logo.id), { key: 'ContextMenu' });
    expect(screen.getByRole('menu', { name: 'More actions for logo.png' })).toBeTruthy();
  });

  it('removes from the menu without also opening the card in Source', () => {
    const { onOpenInSource, live } = renderMenuBin();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for logo.png' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from project' }));
    expect(live().state.assets.some((asset) => asset.id === logo.id)).toBe(false);
    expect(onOpenInSource).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('relinks from the menu: Relink’s keyboard path', async () => {
    const relink = vi.fn(async () => ({ ok: false, code: 'cancelled' }));
    renderMenuBin(relink);
    act(() => opener(logo.id).focus());
    fireEvent.keyDown(opener(logo.id), { key: 'F10', shiftKey: true });
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Relink media…' }));
    });
    expect(relink).toHaveBeenCalledWith(logo.id);
  });

  it('offers only Remove under More actions where there is no relink (the browser build)', () => {
    renderMenuBin();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for logo.png' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Remove from project',
    ]);
  });

  it('says a sticker card is a sticker from Elements', () => {
    renderMenuBin();
    expect(opener(sticker.id).getAttribute('aria-label')).toBe(
      'Open fire.webp, sticker from Elements',
    );
    // The badge says what it is, too: a sticker, not a vague "element".
    const card = screen.getByLabelText(`asset ${sticker.id}`);
    expect(card.querySelector('.bin-card-element')?.textContent).toBe('Sticker');
  });
});

/**
 * Media linked in place goes offline when its original moves (ADR 0201): the card says so, the
 * bin counts it, and Relink reconnects it through the host instead of making an edit.
 */
describe('MediaBin — media offline', () => {
  const interview: Asset = {
    id: 'asset_interview',
    path: 'media/p/interview.mov',
    kind: 'video',
    durationSeconds: 42,
  };
  const broll: Asset = {
    id: 'asset_broll',
    path: 'media/p/broll.mov',
    kind: 'video',
    durationSeconds: 8,
  };

  afterEach(() => {
    delete (window as unknown as { framepilot?: unknown }).framepilot;
  });

  it('badges the offline card, counts it, and relinks it from the banner', async () => {
    let offline = ['media/p/interview.mov'];
    const relinkMedia = vi.fn(async () => {
      offline = [];
      return { ok: true, relinked: ['media/p/interview.mov'] };
    });
    (window as unknown as { framepilot?: unknown }).framepilot = {
      mediaStatus: vi.fn(async ({ assetPaths }: { assetPaths: string[] }) => ({
        ok: true,
        entries: assetPaths.map((path) => ({
          path,
          online: !offline.includes(path),
          linkedTo: offline.includes(path) ? '/Volumes/SSD/DAY1/interview.mov' : null,
        })),
      })),
      relinkMedia,
    };
    const binProject = parseProject({ ...newProject('Offline Test'), assets: [interview, broll] });
    function Host(): JSX.Element {
      const editor = useEditor(binProject.timeline, { assets: binProject.assets, folders: [] });
      return <MediaBin editor={editor} project={binProject} />;
    }
    await act(async () => {
      render(<Host />);
    });

    const card = screen.getByLabelText(`asset ${interview.id}`);
    expect(card.className).toContain('is-offline');
    expect(card.querySelector('.bin-card-offline')?.getAttribute('title')).toContain(
      '/Volumes/SSD/DAY1/interview.mov',
    );
    expect(screen.getByLabelText(`asset ${broll.id}`).className).not.toContain('is-offline');
    expect(screen.getByText(/1 clip is offline/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Relink…' }));
    });

    expect(relinkMedia).toHaveBeenCalledWith({
      projectId: binProject.id,
      target: { path: 'media/p/interview.mov', kind: 'video', durationSeconds: 42 },
      others: [],
    });
    expect(screen.getByText('Relinked 1 clip.')).toBeTruthy();
    expect(screen.queryByText(/clip is offline/)).toBeNull();
    expect(screen.getByLabelText(`asset ${interview.id}`).className).not.toContain('is-offline');
  });
});
