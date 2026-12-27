/**
 * The editor workspace for one open project (plan/PLAN.md Phase 3.2/3.3/4.3).
 *
 * A professional NLE layout: a full-height right AI/inspector rail (AI assistant /
 * clip inspector) runs the ENTIRE editor height on the right, while the
 * left+center MAIN column holds a top region — left authoring rail (media bin /
 * effects / overlays / captions) · center program monitor — over a timeline dock
 * (toolbar + multi-track timeline) that spans the main column's width. So the AI
 * rail sits alongside the timeline rather than above it. Every panel is driven by
 * the same patch-engine-backed {@link useEditor} store, so manual edits and AI edits
 * share one validate→apply→record path.
 *
 * Remounted per project (keyed by id in {@link App}) so opening a new project
 * resets the store and history cleanly.
 */
import {
  type JSX,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Asset, Project } from '@framepilot/timeline-schema';
import { DEFAULT_STOCK_STILL_SECONDS, type HistoryEntry } from '@framepilot/editor-core';
import {
  loadStickerCatalog,
  readMemory,
  recordRejected,
  type InteractionKeyframeRef,
  type SourceMonitorInteraction,
} from '@framepilot/ai-sdk';
import { WorkspaceShell, useDockHeight } from '@framepilot/ui';
import { useEditor } from '../editor/useEditor.js';
import { useEditorShortcuts } from '../editor/useShortcuts.js';
import type { Tool } from '../editor/shortcuts.js';
import { type RailSide, useRailLayout } from '../editor/useRailLayout.js';
import { oneOf, useViewPreference } from '../editor/useViewPreference.js';
import { useEditMode } from '../editor/useEditMode.js';
import { useTrackLayout } from '../editor/useTrackLayout.js';
import { assetIdsOf } from '../editor/project.js';
import { agentPatchesUndone } from '../editor/undo-rejection.js';
import { requestAiCaptionEmphasis } from '../editor/ai.js';
import { withOrientation } from '../editor/orientation.js';
import { selectionRange, webCodecsPreviewEligible } from '../editor/selectors.js';
import { useSettings } from '../editor/useSettings.js';
import { AgentFab } from './AgentFab.js';
import { projectForAi, restoreStrippedHistory } from '../editor/project-for-ai.js';
import { Toolbar } from './Toolbar.js';
import { TimelineRunLight } from './timeline/TimelineRunLight.js';
import { TimelineView } from './TimelineView.js';
import { WebCodecsPreviewPlayer } from './WebCodecsPreviewPlayer.js';
import { layerCompositorEnabled } from '../preview/compositor-flag.js';
import { PreviewPlayer } from './PreviewPlayer.js';
import { SourceMonitor } from './SourceMonitor.js';
import { Inspector } from './Inspector.js';
import { CaptionEditor } from './CaptionEditor.js';
import { AiSidebar, type AiSidebarHandle } from './ai/AiSidebar.js';
import type { RevealHandler } from './ai/EventNode.js';
import { MediaBin } from './MediaBin.js';
import { EffectsPanel } from './EffectsPanel.js';
import { OverlaysPanel } from './OverlaysPanel.js';
import { TransitionsPanel } from './TransitionsPanel.js';
import { MonitorHeaderPortal } from './MonitorHeaderPortal.js';
import { SoundsPanel } from './SoundsPanel.js';
import { ElementsPanel } from './elements/ElementsPanel.js';
import {
  addMusicTrackPatch,
  addShapePatch,
  addStickerPatch,
  replaceStickerPatch,
  addStockClipPatch,
  addStockOverlayPatch,
  stockAddedAnnouncement,
  stockPlacementBlockedReason,
} from '../editor/patch-builders.js';
import { elementsMaterialize, getBridge, isDesktop, stockDownload } from '../editor/bridge.js';
import { placeDroppedSticker } from '../editor/sticker-drop.js';
import { placeMonitorDrop, type MonitorDropItem } from '../editor/monitor-drop.js';
import type { StickerTarget } from '../editor/sticker-builders.js';
import type { FramePoint } from '../preview/frame-point.js';
import { stockDownloads } from '../editor/download-registry.js';
import { placeDroppedStock } from '../editor/stock-drop.js';
import { applyStockPatch } from '../editor/stock-download.js';
import {
  placedClipOf,
  shapeAddedAnnouncement,
  stickerAddedAnnouncement,
  stickerReplacedAnnouncement,
} from '../editor/element-announcements.js';
import { useLiveAnnouncement } from '../editor/useLiveAnnouncement.js';
import { Toasts, type ToastNotice } from './Toasts.js';
import { HistoryPanel } from './HistoryPanel.js';
import {
  anyJobRunning,
  countLiveJobs,
  createPackJobsStore,
  JobOutcomeAnnouncer,
  JobsRail,
  usePackJobs,
} from './JobsPanel.js';
import { FootageUnderstandingPanel } from './FootageUnderstandingPanel.js';
import { TranscriptionPanel } from './TranscriptionPanel.js';
import { Tooltip } from './Tooltip.js';
import { CommandPalette } from './CommandPalette.js';
import { useMatteJobCommits } from './inspector/masks/useMatteJob.js';
import { useMaskToolValue } from './inspector/masks/useMaskTools.js';
import type { SettingsFocusField, SettingsSection } from './SettingsDialog.js';
import { useAiConfig } from '../editor/useAiConfig.js';
import {
  Captions,
  ChevronLeft,
  ChevronRight,
  Folder,
  ICON_SIZE,
  Shapes,
  ListChecks,
  type LucideIcon,
  SlidersHorizontal,
  Sparkles,
  ArrowLeftRight,
  Music,
  Type,
  Wand2,
} from './icons.js';

export interface EditorProps {
  readonly project: Project;
  /** Host-owned optimistic-concurrency revision for AI run preconditions. */
  readonly projectRevision?: number;
  /** Changes when a host-validated project snapshot must replace editor store slices. */
  readonly projectSyncNonce?: number;
  /** Persist project changes (imported assets, learned AI memory) up to the app. */
  readonly onProjectChange?: (project: Project) => void;
  /** Replace the workspace after an authoritative desktop patch commit. */
  readonly onProjectCommit?: (project: Project, revision: number) => void;
  /** Persist the latest project and return its desktop path before transcription. */
  readonly ensureSavedForTranscription?: () => Promise<string | null>;
  /** Footage chosen in the New project dialog, for the bin to import once. */
  readonly startingFootage?: readonly File[];
  /** The bin has taken {@link startingFootage}; the shell can let go of the files. */
  readonly onStartingFootageTaken?: () => void;
  /** Whether the keyboard-help overlay is open (owned by {@link App}). */
  readonly helpOpen?: boolean;
  /** Toggle the keyboard-help overlay (`?`). */
  readonly onToggleHelp?: () => void;
  /**
   * Open the Settings dialog (`⌘,`), optionally deep-linked to a tab (H2) and to a control in it,
   * scrolled into view and focused.
   */
  readonly onOpenSettings?: (section?: SettingsSection, focusField?: SettingsFocusField) => void;
  /**
   * The Topbar's centre box (owned by {@link App}), where the Source/Program
   * switch and the monitor's view controls render.
   *
   * Absent — in a standalone Editor render or a test — and the band falls back
   * to its own row above the picture, so the monitor is never left without its
   * controls just because there is no application bar around it.
   */
  readonly monitorHeaderSlot?: HTMLElement | null;
  /** Whether the project history panel is open (owned by {@link App}). */
  readonly historyOpen?: boolean;
  /** Toggle the history panel (`⌘⇧H`). */
  readonly onToggleHistory?: () => void;
  /** Close the history panel (backdrop / Escape / after a control acts). */
  readonly onCloseHistory?: () => void;
  /** Whether the footage-understanding panel is open (owned by {@link App}). */
  readonly understandingOpen?: boolean;
  /** Close the footage-understanding panel (backdrop / Escape). */
  readonly onCloseUnderstanding?: () => void;
  /** Whether the transcription panel is open (owned by {@link App}). */
  readonly transcriptionOpen?: boolean;
  /** Close the transcription panel (backdrop / Escape). */
  readonly onCloseTranscription?: () => void;
}

const LEFT_TAB_IDS = [
  'media',
  'elements',
  'effects',
  'transitions',
  'overlays',
  'captions',
  'sounds',
] as const;
const RIGHT_TAB_IDS = ['ai', 'inspector', 'jobs'] as const;

type LeftTab = (typeof LEFT_TAB_IDS)[number];
type RightTab = (typeof RIGHT_TAB_IDS)[number];
type MonitorTab = 'program' | 'source';

/**
 * Which panel each rail is showing — remembered between sessions.
 *
 * These reset to Assets/AI/Program on every open until now, which an e2e reload proved
 * directly: set the left rail to Effects, reload, and it is back on Assets. The rails'
 * WIDTHS were persisted all along (`useRailLayout`), so the workspace came back the right
 * shape showing the wrong things.
 *
 * Coerced against the id lists above rather than a hand-written copy, so a renamed or
 * retired tab falls back to the default instead of selecting a panel that no longer exists.
 */

/**
 * The left rail. Elements sits second, after Assets — CapCut's Media → Elements order
 * (plan/elements, MD-E7): both are "things you place", and Elements is where every
 * photo, video, sticker and shape the user did not film comes from.
 */
const LEFT_TABS: readonly { id: LeftTab; label: string; icon: LucideIcon; tooltip?: string }[] = [
  { id: 'media', label: 'Assets', icon: Folder },
  {
    id: 'elements',
    label: 'Elements',
    icon: Shapes,
    tooltip: 'Elements: photos, videos, stickers, shapes',
  },
  { id: 'effects', label: 'Effects', icon: Sparkles },
  { id: 'transitions', label: 'Transitions', icon: ArrowLeftRight },
  { id: 'overlays', label: 'Text', icon: Type },
  { id: 'captions', label: 'Captions', icon: Captions },
  { id: 'sounds', label: 'Sounds', icon: Music },
];

/**
 * Tabs that need the main process to reach a third-party provider.
 *
 * Elements is here while its only sub-tabs are Photos and Videos (Pexels, through
 * main); it leaves the set once a sub-tab that works without main ships.
 */
const DESKTOP_ONLY_TABS: ReadonlySet<LeftTab> = new Set<LeftTab>(['sounds', 'elements']);

/**
 * A stored rail tab that was renamed, mapped to the tab that replaced it.
 *
 * `stock` became `elements` (plan/elements). Mapping it — rather than letting the
 * stored value fall back to Assets — lands someone who left the rail on Stock on the
 * panel that now holds the same photos and videos.
 */
const RENAMED_LEFT_TABS: Readonly<Record<string, LeftTab>> = { stock: 'elements' };

/**
 * The tabs actually shown.
 *
 * Sounds and Elements need the main process to reach a provider — the renderer's
 * CSP forbids it, deliberately — so in a plain browser those tabs are **absent**
 * rather than present-and-broken. A tab that opens a panel explaining it cannot
 * work is worse than no tab: it costs a click to learn nothing.
 */
function visibleLeftTabs(): readonly {
  id: LeftTab;
  label: string;
  icon: LucideIcon;
  tooltip?: string;
}[] {
  return isDesktop() ? LEFT_TABS : LEFT_TABS.filter((tab) => !DESKTOP_ONLY_TABS.has(tab.id));
}

const isLeftTab = oneOf<LeftTab>(LEFT_TAB_IDS);
const isRightTab = oneOf<RightTab>(RIGHT_TAB_IDS);

/** Jobs are pack jobs the desktop host schedules; a browser build has none, so no tab. */
function coerceRightTab(raw: unknown): RightTab | undefined {
  const tab = isRightTab(raw);
  if (tab === undefined) return undefined;
  return tab !== 'jobs' || isDesktop() ? tab : undefined;
}

/**
 * Restore a left tab only if THIS build actually renders it.
 *
 * Sounds and Stock are absent in a browser build (see {@link visibleLeftTabs}), and the
 * same person's preference travels between the two: set the rail to Stock on desktop, open
 * the web build, and a bare id check would select a panel with no tab to match it — a rail
 * showing something the tab strip says is not there. Checked at call time because
 * `isDesktop()` is a runtime fact, and only ever on the stored value, so the default is
 * untouched.
 */
export function coerceLeftTab(raw: unknown): LeftTab | undefined {
  const tab = isLeftTab(typeof raw === 'string' ? (RENAMED_LEFT_TABS[raw] ?? raw) : raw);
  if (tab === undefined) return undefined;
  return isDesktop() || !DESKTOP_ONLY_TABS.has(tab) ? tab : undefined;
}

const RIGHT_TABS: readonly { id: RightTab; label: string; icon: LucideIcon }[] = [
  { id: 'ai', label: 'AI', icon: Wand2 },
  { id: 'inspector', label: 'Inspector', icon: SlidersHorizontal },
  // BR6.12 (plan 05 "Jobs panel"): every background pack job in the project — background
  // removal, mask tracking — with pause, cancel and Show clip. Beside the Inspector because
  // Show clip lands there, and a tab (not an overlay) so it is one Tab/Enter away.
  { id: 'jobs', label: 'Jobs', icon: ListChecks },
];

function visibleRightTabs(): readonly { id: RightTab; label: string; icon: LucideIcon }[] {
  return isDesktop() ? RIGHT_TABS : RIGHT_TABS.filter((tab) => tab.id !== 'jobs');
}

interface RailTab<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly icon: LucideIcon;
  /** A small count after the label (the Jobs tab's live jobs); hidden at zero. */
  readonly count?: number;
  /** Draw the count in the accent: something is running, not just waiting. */
  readonly countHighlighted?: boolean;
}

interface RailTabsProps<T extends string> {
  readonly label: string;
  readonly tabs: readonly RailTab<T>[];
  readonly active: T;
  readonly onSelect: (id: T) => void;
}

function RailTabs<T extends string>({
  label,
  tabs,
  active,
  onSelect,
}: RailTabsProps<T>): JSX.Element {
  return (
    <div className="rail-tabs" role="tablist" aria-label={label}>
      {tabs.map(({ id, label: tabLabel, icon: Icon, count = 0, countHighlighted = false }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={active === id}
          aria-controls={`rail-${id}`}
          // The count is the tab's description, not its name: the name stays "Jobs" so
          // `getByRole('tab', { name: 'Jobs', exact: true })` (and a person's mental label) hold.
          {...(count > 0 ? { 'aria-describedby': `rail-tab-${id}-count` } : {})}
          onClick={() => onSelect(id)}
        >
          <Icon className="rail-tab-icon" size={ICON_SIZE.sm} aria-hidden="true" />
          {tabLabel}
          {count > 0 && (
            <>
              <span
                className="rail-tab-count"
                aria-hidden="true"
                {...(countHighlighted ? { 'data-highlighted': 'true' } : {})}
              >
                {count}
              </span>
              <span id={`rail-tab-${id}-count`} hidden>
                {count} active
              </span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

export function Editor({
  project,
  projectRevision,
  projectSyncNonce = 0,
  onProjectChange,
  onProjectCommit,
  ensureSavedForTranscription,
  startingFootage,
  onStartingFootageTaken,
  helpOpen,
  onToggleHelp,
  onOpenSettings,
  historyOpen = false,
  onToggleHistory,
  onCloseHistory,
  understandingOpen = false,
  onCloseUnderstanding,
  transcriptionOpen = false,
  onCloseTranscription,
  monitorHeaderSlot = null,
}: EditorProps): JSX.Element {
  const editor = useEditor(project.timeline, {
    assets: project.assets,
    folders: project.folders,
    assetIds: assetIdsOf(project),
    markers: project.markers,
    transcript: project.transcript,
    history: project.history as readonly HistoryEntry[],
  });
  const appliedProjectSyncNonce = useRef(projectSyncNonce);
  const skipProjectLift = useRef(false);
  useLayoutEffect(() => {
    if (appliedProjectSyncNonce.current === projectSyncNonce) return;
    appliedProjectSyncNonce.current = projectSyncNonce;
    skipProjectLift.current = true;
    editor.replaceAuthoritativeProject(project);
  }, [editor.replaceAuthoritativeProject, project, projectSyncNonce]);
  const [leftTab, setLeftTab] = useViewPreference<LeftTab>('leftTab', 'media', coerceLeftTab);
  // The sticker the Inspector's Replace… is swapping (plan/elements 02 §4.1): opens Elements →
  // Stickers in replace mode until a sticker is picked or the swap is cancelled.
  const [stickerReplaceTarget, setStickerReplaceTarget] = useState<{
    readonly clipId: string;
    readonly name: string;
  } | null>(null);
  // The Inspector's Replace… and the clip menu's "Replace sticker…" open the same swap.
  const openStickerReplace = useCallback(
    (clipId: string, name: string) => {
      setStickerReplaceTarget({ clipId, name });
      setLeftTab('elements');
    },
    [setLeftTab],
  );
  /**
   * The swap is over (a sticker was picked, or it was cancelled from the panel): the keyboard goes
   * back to the Inspector's Replace…, where it was asked for, when the Inspector shows it. A swap
   * left by choosing another Elements tab keeps focus on that tab.
   */
  const endStickerReplace = useCallback((returnFocus: boolean) => {
    setStickerReplaceTarget(null);
    if (!returnFocus) return;
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('.sticker-section-replace')?.focus(),
    );
  }, []);
  // NOT persisted, deliberately. Program/Source is a mode the interaction drives — clicking
  // an asset switches to Source by itself — not a layout preference. Restoring "Source" on
  // open, with no asset loaded, reopens the editor onto an empty monitor: a worse first
  // frame than the edit you were working on.
  const [monitorTab, setMonitorTab] = useState<MonitorTab>('program');
  const [monitorHeaderControlsHost, setMonitorHeaderControlsHost] = useState<HTMLDivElement | null>(
    null,
  );
  /**
   * The monitor column, measured so the hoisted header band can be pinned to
   * exactly its left and right edges up in the application bar.
   *
   * Measured rather than derived from the persisted rail widths: those are one
   * input among several — a collapsed rail, the activity bar, a splitter drag
   * mid-gesture — and re-deriving the column's position from them would be a
   * second implementation of the layout that is wrong whenever the first
   * changes. The element already knows where it is.
   *
   * Both numbers are insets from the topbar's centre slot, not from the window,
   * so the band can never escape the space that slot reserves.
   */
  const stageMonitorRef = useRef<HTMLDivElement | null>(null);
  const [monitorBandInset, setMonitorBandInset] = useState<{
    readonly left: number;
    readonly right: number;
    /** Whether that edge really landed on the column's, and so earns a rule. */
    readonly rulesLeft: boolean;
    readonly rulesRight: boolean;
  } | null>(null);

  useEffect(() => {
    const stage = stageMonitorRef.current;
    if (stage === null || monitorHeaderSlot === null) {
      setMonitorBandInset(null);
      return;
    }
    const measure = (): void => {
      const column = stage.getBoundingClientRect();
      const slot = monitorHeaderSlot.getBoundingClientRect();
      // Minus one on each side so the band's own rules land ON the rail borders
      // rather than one pixel inside them: `.rail-left`'s `border-right` and
      // `.rail-right`'s `border-left` sit OUTSIDE the column's rect, and the
      // whole point is for the two hairlines to read as those same borders
      // carried up through the bar.
      //
      // Clamped at zero against the slot — the free span between the brand and
      // the window actions — so collapsing a rail widens the column past what
      // the bar can spare and the band stops at that edge instead of sliding
      // under Export.
      const left = column.left - 1 - slot.left;
      const right = slot.right - (column.right + 1);
      // A hairline is only drawn on the side that actually reached the column's
      // edge. Clamped, it would be a rule with nothing below it to continue —
      // which reads as a stray line, not as the rail border carried upward.
      setMonitorBandInset({
        left: Math.max(0, left),
        right: Math.max(0, right),
        rulesLeft: left >= 0,
        rulesRight: right >= 0,
      });
    };
    measure();
    // jsdom (unit tests) has no ResizeObserver — degrade to measuring on mount
    // plus window resize, like the toolbar/rail observers do.
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    observer.observe(monitorHeaderSlot);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [monitorHeaderSlot]);
  const [sourceAsset, setSourceAsset] = useState<Asset | undefined>(undefined);
  const openInSource = useCallback((asset: Asset) => {
    setSourceAsset(asset);
    setMonitorTab('source');
  }, []);
  const [rightTab, setRightTab] = useViewPreference<RightTab>('rightTab', 'ai', coerceRightTab);
  const openInspectorTab = useCallback(() => setRightTab('inspector'), [setRightTab]);
  const showJobClip = useCallback(
    (clipId: string) => {
      const clip = editor.state.timeline.tracks
        .flatMap((track) => track.clips)
        .find((candidate) => candidate.id === clipId);
      if (clip === undefined) return;
      editor.select(clipId);
      editor.seek(clip.start);
      setRightTab('inspector');
    },
    [editor, setRightTab],
  );
  // "Animation…" in the clip menu (plan/elements EL7): the clip, in the Inspector, its
  // Animation section in view. The nonce asks again for a second clip or a second time.
  const [inspectorFocus, setInspectorFocus] = useState<{
    readonly id: string;
    readonly nonce: number;
  } | null>(null);
  const animateClip = useCallback(
    (clipId: string) => {
      editor.select(clipId);
      setRightTab('inspector');
      setInspectorFocus((last) => ({ id: 'animation', nonce: (last?.nonce ?? 0) + 1 }));
    },
    [editor.select, setRightTab],
  );
  const dockLayout = useDockHeight();

  // Mirror live editable slices upward without turning restart serialization into
  // interaction work. The common commit/redo case reuses history.entries by reference;
  // undo/time-travel slices only the currently applied prefix. `persistProject` owns
  // collapse + count/byte bounds when a real checkpoint is written.
  const mirroredHistory = useRef(editor.state.history);
  useEffect(() => {
    const { timeline, assets, folders, markers, transcript, history } = editor.state;
    // An edit or undo that changes no slice (it set a value to what it was) still moves history.
    const historyMoved = history !== mirroredHistory.current;
    mirroredHistory.current = history;
    if (!onProjectChange) return;
    if (skipProjectLift.current) {
      skipProjectLift.current = false;
      return;
    }
    if (
      historyMoved ||
      timeline !== project.timeline ||
      assets !== project.assets ||
      folders !== project.folders ||
      markers !== project.markers ||
      transcript !== project.transcript
    ) {
      const appliedHistory =
        history.cursor === history.entries.length
          ? history.entries
          : history.entries.slice(0, history.cursor);
      onProjectChange({
        ...project,
        timeline,
        assets: assets as Project['assets'],
        folders: folders as Project['folders'],
        markers: markers as Project['markers'],
        transcript: transcript as Project['transcript'],
        history: appliedHistory as Project['history'],
      });
    }
  }, [
    editor.state.timeline,
    editor.state.assets,
    editor.state.folders,
    editor.state.markers,
    editor.state.transcript,
    editor.state.history,
  ]);

  // D10 follow-up: a GLOBAL undo (Cmd+Z, menu Undo, the History panel's click-to-jump —
  // anything that calls `editor.undo()`/`goto` other than AiSidebar's own "Undo run"
  // button, which already records this) is the same negative learning signal Undo run
  // carries: the user watched the edit on the timeline and took it back.
  //
  // This reacts to `project.history` (the PROP the effect above just lifted), not
  // `editor.state.history` directly. Folding this into that same effect would call
  // `onProjectChange` twice in ONE commit from the same stale, pre-lift `project`
  // closure — the second call would win and silently drop whichever update it didn't
  // itself carry forward. Reacting to the prop instead makes this a LATER, separate
  // render that reads the just-lifted `project` fresh, the same ordering `undoRun`
  // gets for free from being a button handler followed by this component's effect.
  //
  // The `next` this calls `onProjectChange` with carries `project`'s OWN
  // timeline/history unchanged, so the differ in `manual-patch-sync.ts` sees zero
  // patches and this falls through to the full-document autosave — the same path
  // `undoRun` relies on for the exact same reason (an aiMemory delta has no `Patch` to
  // replay), and the one that actually reaches disk on both browser and desktop.
  const previousProjectHistory = useRef(project.history);
  useEffect(() => {
    const previous = previousProjectHistory.current;
    previousProjectHistory.current = project.history;
    if (!onProjectChange) return;
    const undone = agentPatchesUndone(previous, project.history);
    if (undone.length === 0) return;
    const alreadyRejected = new Set(readMemory(project).rejectedEdits.map((edit) => edit.patchId));
    const toRecord = undone.filter((patch) => !alreadyRejected.has(patch.patchId));
    if (toRecord.length === 0) return;
    onProjectChange(toRecord.reduce((proj, patch) => recordRejected(proj, patch), project));
  }, [project, onProjectChange]);
  const { editMode, rippleOnDelete, setEditMode, toggleRippleOnDelete } = useEditMode();
  const [tool, setTool] = useState<Tool>('select');
  const trackLayout = useTrackLayout();
  const [selectedEffectLayerIds, setSelectedEffectLayerIds] = useState<readonly string[]>([]);
  const [selectedKeyframes, setSelectedKeyframes] = useState<readonly InteractionKeyframeRef[]>([]);
  const [sourceMonitorInteraction, setSourceMonitorInteraction] =
    useState<SourceMonitorInteraction>();
  useEffect(() => {
    if (!sourceAsset) return;
    if (editor.state.assets.some((asset) => asset.id === sourceAsset.id)) return;
    setSourceAsset(undefined);
    setSourceMonitorInteraction(undefined);
    setMonitorTab('program');
  }, [editor.state.assets, sourceAsset]);

  const rails = useRailLayout();
  const [railAnimating, setRailAnimating] = useState(false);
  const railAnimTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toggleRail = useCallback(
    (side: RailSide) => {
      setRailAnimating(true);
      rails.toggleCollapsed(side);
      if (railAnimTimer.current !== undefined) clearTimeout(railAnimTimer.current);
      railAnimTimer.current = setTimeout(() => setRailAnimating(false), 300);
    },
    [rails],
  );
  useEffect(
    () => () => {
      if (railAnimTimer.current !== undefined) clearTimeout(railAnimTimer.current);
    },
    [],
  );

  const [paletteOpen, setPaletteOpen] = useState(false);
  const { settings, update } = useSettings();
  // Whether Photos and Videos can browse: Elements opens on Stickers until they can.
  const pexelsKeyConfigured = useAiConfig().config.pexelsReady === true;
  // The editor as of the latest render, for work that finishes after an await (a sticker drop
  // waits for main's copy while edits go on).
  const liveEditor = useRef(editor);
  liveEditor.current = editor;
  // A failure outside the patch path, raised as a toast (a dropped sticker main could not copy).
  const [notice, setNotice] = useState<ToastNotice | null>(null);
  // What a clip that just landed says to a screen reader (plan/elements 02 §3): a Pexels
  // download ends seconds after the click, a sticker after main's copy, and every element lands
  // on a lane the panel it came from cannot show, so each arrival is announced, politely — the
  // region is emptied before each message, so the same arrival twice is read twice.
  const [addedAnnouncement, announceAdded] = useLiveAnnouncement();
  // Pack jobs (desktop only; a null bridge gives an inert store in the browser): followed here,
  // not only while the Jobs tab is open, so the tab can count live jobs from any tab and a job
  // that finishes or fails is said aloud wherever the editor is (JobOutcomeAnnouncer, through
  // the same polite region). The editor selects only a number and a boolean: the host pushes
  // the list on every progress tick, and those must not re-render the editor.
  const [packJobs] = useState(() => createPackJobsStore(getBridge()));
  useEffect(() => () => packJobs.dispose(), [packJobs]);
  const liveJobCount = usePackJobs(packJobs, countLiveJobs);
  const jobRunning = usePackJobs(packJobs, anyJobRunning);
  // What an element placement reads once main has copied a sticker in: the editor as it is then.
  const liveElementTarget = useCallback((): StickerTarget => {
    const live = liveEditor.current.state;
    return {
      timeline: live.timeline,
      assets: live.assets,
      folders: live.folders,
      resolution: project.resolution,
    };
  }, [project.resolution]);
  const dropSticker = useCallback(
    (elementId: string, atSeconds: number, trackId?: string): void => {
      void placeDroppedSticker(
        { materialize: elementsMaterialize, loadCatalog: loadStickerCatalog },
        {
          projectId: project.id,
          elementId,
          atSeconds,
          durationSeconds: settings.defaultOverlaySeconds,
          ...(trackId !== undefined ? { trackId } : {}),
          target: liveElementTarget,
        },
      ).then((placed) => {
        const say = (message: string): void =>
          setNotice((last) => ({ id: (last?.id ?? 0) + 1, message }));
        if (!placed.ok) {
          say(placed.message);
          return;
        }
        // Checked, so a patch the timeline refuses is said, not quietly dropped.
        const refusal = applyStockPatch(
          liveEditor.current.applyPatchChecked,
          placed.added.patch,
          'sticker dropped on a lane',
        );
        if (refusal !== null) {
          say(refusal);
          return;
        }
        liveEditor.current.select(placed.added.clipId);
        announceAdded(
          stickerAddedAnnouncement(
            placed.name,
            placedClipOf(placed.added.patch)?.start ?? atSeconds,
          ),
        );
      });
    },
    [project.id, liveElementTarget, settings.defaultOverlaySeconds, announceAdded],
  );
  /**
   * A sticker or shape tile dropped on the program monitor (plan/elements EL11, 02 §3): added at
   * the playhead, centred where it was dropped, selected and announced. A sticker main could not
   * copy says why in the Stickers tab's words; a patch the timeline refuses is said, not quietly
   * dropped.
   */
  const dropOnMonitor = useCallback(
    (item: MonitorDropItem, point: FramePoint): void => {
      void placeMonitorDrop(
        { materialize: elementsMaterialize, loadCatalog: loadStickerCatalog },
        {
          item,
          point,
          projectId: project.id,
          atSeconds: liveEditor.current.getPlayhead(),
          durationSeconds: settings.defaultOverlaySeconds,
          target: liveElementTarget,
        },
      ).then((placed) => {
        const say = (message: string): void =>
          setNotice((last) => ({ id: (last?.id ?? 0) + 1, message }));
        if (!placed.ok) {
          say(placed.message);
          return;
        }
        const refusal = applyStockPatch(
          liveEditor.current.applyPatchChecked,
          placed.added.patch,
          `${item.kind} dropped on the monitor`,
        );
        if (refusal !== null) {
          say(refusal);
          return;
        }
        // Selected, so the monitor shows its handles for the fine adjustment a drop invites.
        liveEditor.current.select(placed.added.clipId);
        announceAdded(placed.announcement);
      });
    },
    [project.id, liveElementTarget, settings.defaultOverlaySeconds, announceAdded],
  );
  /**
   * A Photos or Videos tile dropped on the timeline (plan/elements EL9): downloaded through the
   * panel's own flow, so its tile shows the progress and Cancel, then placed at the drop time
   * against the editor as it is when the bytes land.
   */
  const dropStock = useCallback(
    (remoteId: string, mediaKind: 'photo' | 'video', atSeconds: number, trackId?: string): void => {
      const atDrop = liveEditor.current.state;
      void placeDroppedStock(
        { download: stockDownload, registry: stockDownloads },
        {
          projectId: project.id,
          remoteId,
          kind: mediaKind,
          targetHeight: project.resolution?.height ?? 1080,
          ...(project.fps ? { targetFps: project.fps } : {}),
          atSeconds,
          ...(trackId !== undefined ? { trackId } : {}),
          atDrop: { timeline: atDrop.timeline, assets: atDrop.assets },
          target: () => {
            const live = liveEditor.current.state;
            return { timeline: live.timeline, assets: live.assets };
          },
          // Checked, so a patch the timeline refuses is said on the tile, not quietly dropped.
          apply: (added) => {
            const refusal = applyStockPatch(
              liveEditor.current.applyPatchChecked,
              added.patch,
              'Pexels drop',
            );
            if (refusal === null) liveEditor.current.select(added.clipId);
            return refusal;
          },
        },
      ).then((placed) => {
        const say = (message: string): void =>
          setNotice((last) => ({ id: (last?.id ?? 0) + 1, message }));
        if (!placed.ok) {
          // A cancel says nothing: the user pressed it. A failure is also on the tile.
          if (placed.message !== '') say(placed.message);
          return;
        }
        announceAdded(stockAddedAnnouncement(placed.asset, 'drop', placed.added.start));
        if (placed.notice !== null) say(placed.notice);
      });
    },
    [project.id, project.resolution, project.fps, announceAdded],
  );
  const toggleSnapping = useCallback(
    () => update({ snapping: !settings.snapping }),
    [update, settings.snapping],
  );
  useEditorShortcuts(editor, project.fps, {
    ...(onToggleHelp ? { onToggleHelp } : {}),
    ...(helpOpen !== undefined ? { helpOpen } : {}),
    ...(onOpenSettings ? { onOpenSettings } : {}),
    ...(onToggleHistory ? { onToggleHistory } : {}),
    onTogglePalette: () => setPaletteOpen((open) => !open),
    rippleOnDelete,
    onSetTool: setTool,
    onToggleSnapping: toggleSnapping,
    selectedEffectLayerIds,
    setSelectedEffectLayerIds,
  });

  const s = editor.state;
  const nonPlayheadKey = useMemo(
    () => ({}),
    [
      s.timeline,
      s.history,
      s.assets,
      s.folders,
      s.assetIds,
      s.issues,
      s.selection,
      s.selectedIds,
      s.pxPerSecond,
      s.markers,
      s.transcript,
      s.playing,
    ],
  );
  const onReveal = useCallback<RevealHandler>(
    (reference) => {
      if (reference.kind === 'clip') editor.select(reference.id);
    },
    [editor.select],
  );

  const aiSidebarRef = useRef<AiSidebarHandle>(null);
  const [pendingQuickEdit, setPendingQuickEdit] = useState<string | null>(null);
  const submitQuickEdit = useCallback(
    (text: string) => {
      setRightTab('ai');
      if (rails.right.collapsed) toggleRail('right');
      setPendingQuickEdit(text);
    },
    [rails.right.collapsed, toggleRail],
  );
  useEffect(() => {
    if (pendingQuickEdit === null || rightTab !== 'ai' || !aiSidebarRef.current) return;
    aiSidebarRef.current.runQuickEdit(pendingQuickEdit);
    setPendingQuickEdit(null);
  }, [pendingQuickEdit, rightTab]);

  const selectedIds = editor.state.selectedIds;
  const selectionRangeValue = useMemo(
    () => (selectedIds.length > 0 ? selectionRange(editor.state.timeline, selectedIds) : null),
    [editor.state.timeline, selectedIds],
  );
  const hasSelection = selectionRangeValue !== null;

  const round1 = (n: number): number => Math.round(n * 10) / 10;
  const selectionLabel = selectionRangeValue
    ? `${selectedIds.length === 1 ? '1 clip' : `${selectedIds.length} clips`}, ${round1(
        selectionRangeValue.start,
      )} to ${round1(selectionRangeValue.end)}s`
    : undefined;

  const programAssetById = useMemo(
    () => new Map(project.assets.map((asset) => [asset.id, asset])),
    [project.assets],
  );
  const useWebCodecsPreview = useMemo(
    // RD2.1: the layer compositor composites every timeline, so it needs no gate. The legacy
    // engine (kill switch) keeps its eligibility: coverage is a relation between the stacked
    // clips AND the frame they are fitted into (ADR 0170).
    () =>
      layerCompositorEnabled() ||
      webCodecsPreviewEligible(editor.state.timeline, programAssetById, project.resolution),
    [editor.state.timeline, programAssetById, project.resolution],
  );
  const ProgramPreview = useWebCodecsPreview ? WebCodecsPreviewPlayer : PreviewPlayer;
  // Stickers and shapes come from Elements, which the browser build does not offer.
  const elementsOffered = visibleLeftTabs().some((tab) => tab.id === 'elements');

  /**
   * "Open the Inspector when I click something" (Settings → Editing).
   *
   * Bound to a deliberate click on a clip, not to `state.selection` changing, so a
   * selection made by the AI mid-run — or by a marquee, or by an undo — never
   * yanks the rail out from under the user.
   *
   * When it does take the rail from a running agent, the run is not lost: it moves
   * to `AgentFab`, which is one click back to it.
   */
  const openInspectorOnSelect = settings.openInspectorOnSelect;
  const onItemActivate = useCallback(() => {
    if (openInspectorOnSelect) setRightTab('inspector');
  }, [openInspectorOnSelect, setRightTab]);

  const onAskAiForClip = useCallback(
    (clipId: string) => {
      editor.select(clipId);
      setPaletteOpen(true);
    },
    [editor.select],
  );

  /**
   * "Reveal in bin" (UX-08): switch the rail to the media bin and ask it to bring
   * the asset's card into view. The counter matters — revealing the same asset a
   * second time must move again, and by then the user has usually scrolled away.
   */
  const [revealRequest, setRevealRequest] = useState<
    { readonly assetId: string; readonly seq: number } | undefined
  >(undefined);
  const revealAssetInBin = useCallback((assetId: string) => {
    setLeftTab('media');
    setRevealRequest((previous) => ({ assetId, seq: (previous?.seq ?? 0) + 1 }));
  }, []);

  const mediaBinEl = useMemo(
    () => (
      <MediaBin
        editor={editor}
        project={project}
        {...(projectRevision === undefined ? {} : { projectRevision })}
        editMode={editMode}
        onOpenInSource={openInSource}
        {...(onProjectChange ? { onProjectChange } : {})}
        {...(onProjectCommit ? { onProjectCommit } : {})}
        {...(ensureSavedForTranscription ? { ensureSavedForTranscription } : {})}
        {...(revealRequest ? { revealRequest } : {})}
        {...(startingFootage ? { startingFootage } : {})}
        {...(onStartingFootageTaken ? { onStartingFootageTaken } : {})}
        onAnnounce={announceAdded}
      />
    ),
    [
      nonPlayheadKey,
      project,
      editMode,
      onProjectChange,
      openInSource,
      ensureSavedForTranscription,
      revealRequest,
      startingFootage,
      onStartingFootageTaken,
    ],
  );
  // The bin does the importing, so it has to be on screen when the footage arrives.
  useEffect(() => {
    if (startingFootage) setLeftTab('media');
  }, [startingFootage, setLeftTab]);
  const effectsEl = useMemo(() => <EffectsPanel editor={editor} />, [nonPlayheadKey]);
  const overlaysEl = useMemo(
    () => (
      <OverlaysPanel
        editor={editor}
        // Only where the Elements tab is offered (the desktop app): a link to an absent tab
        // would be a dead end.
        {...(visibleLeftTabs().some((tab) => tab.id === 'elements')
          ? { onOpenElements: () => setLeftTab('elements') }
          : {})}
      />
    ),
    [nonPlayheadKey],
  );
  const transitionsEl = useMemo(() => <TransitionsPanel editor={editor} />, [nonPlayheadKey]);
  const soundsEl = useMemo(
    () => (
      <SoundsPanel
        project={project}
        onAddMusic={(asset) => {
          // One patch: bin + music layer + clip. One undo takes all three back.
          editor.applyPatch(addMusicTrackPatch(editor.state.timeline, asset));
        }}
      />
    ),
    [nonPlayheadKey, project],
  );
  const elementsEl = useMemo(() => {
    // Recomputed with the playhead, because the answer changes as it moves —
    // the tile must be able to disable Add with a reason *before* the click.
    const assetById = new Map(project.assets.map((asset) => [asset.id, asset]));
    return (
      <ElementsPanel
        project={project}
        placementBlockedReasonFor={(durationSeconds) =>
          stockPlacementBlockedReason(
            editor.state.timeline,
            assetById,
            editor.state.playhead,
            durationSeconds,
          )
        }
        onAddStock={(asset) => {
          // Read the editor as it is when the download LANDS, not the render this
          // closure came from: a download takes seconds, and the playhead and the
          // timeline both move during them. (`editor` is a per-render snapshot.)
          const live = liveEditor.current.state;
          const liveAssetById = new Map(live.assets.map((a) => [a.id, a]));
          const patch = addStockClipPatch(live.timeline, liveAssetById, asset, live.playhead);
          if (patch === null) {
            // Said, not swallowed: the user watched this download. The tile
            // shows the sentence and keeps the asset out of the bin, so a retry
            // after moving the playhead is one click.
            return (
              stockPlacementBlockedReason(
                live.timeline,
                liveAssetById,
                live.playhead,
                asset.durationSeconds ?? DEFAULT_STOCK_STILL_SECONDS,
              ) ?? 'That spot is occupied. Move the playhead and try again.'
            );
          }
          // Checked, so a patch the timeline refuses is said on the tile, not quietly dropped.
          const refusal = applyStockPatch(
            liveEditor.current.applyPatchChecked,
            patch,
            'Pexels cutaway',
          );
          if (refusal !== null) return refusal;
          // Selected and said, as every placement is: the download ended seconds after the click.
          const placed = placedClipOf(patch);
          if (placed !== null) {
            liveEditor.current.select(placed.clipId);
            announceAdded(stockAddedAnnouncement(asset, 'cutaway', placed.start));
          }
          return null;
        }}
        onAddStockOverlay={(asset) => {
          // A picture-in-picture at the playhead as it is when the download lands, over whatever
          // is there: never refused for covering picture (ADR 0193).
          const live = liveEditor.current.state;
          const added = addStockOverlayPatch(
            { timeline: live.timeline, assets: live.assets },
            asset,
            live.playhead,
          );
          const refusal = applyStockPatch(
            liveEditor.current.applyPatchChecked,
            added.patch,
            'Pexels overlay',
          );
          if (refusal !== null) return refusal;
          // Selected, so the monitor shows its handles and the Inspector can resize it.
          liveEditor.current.select(added.clipId);
          announceAdded(stockAddedAnnouncement(asset, 'overlay', added.start));
          return null;
        }}
        // Straight to the key field: the Pexels group sits below the AI provider accordions.
        {...(onOpenSettings ? { onOpenSettings: () => onOpenSettings('ai', 'pexels-key') } : {})}
        pexelsKeyConfigured={pexelsKeyConfigured}
        onShowInAssets={revealAssetInBin}
        onAddShape={(presetId, colour) => {
          const at = liveEditor.current.getPlayhead();
          const added = addShapePatch(
            liveEditor.current.state.timeline,
            presetId,
            at,
            settings.defaultOverlaySeconds,
            { colour },
          );
          if (added === null) return 'That shape could not be added. Try another.';
          const refusal = applyStockPatch(
            liveEditor.current.applyPatchChecked,
            added.patch,
            'shape',
          );
          if (refusal !== null) return refusal;
          // Selected, so the Inspector opens on it and the monitor shows its handles.
          liveEditor.current.select(added.clipId);
          announceAdded(shapeAddedAnnouncement(presetId, placedClipOf(added.patch)?.start ?? at));
          return null;
        }}
        onAddSticker={(asset, item) => {
          // The editor as it is now, when main's copy has landed — not the render this closure
          // came from: the copy took a moment, and the playhead and timeline may have moved.
          const live = liveElementTarget();
          const at = liveEditor.current.getPlayhead();
          const added = addStickerPatch(live, asset, item.name, at, settings.defaultOverlaySeconds);
          if (added === null) return 'That sticker could not be added. Try another.';
          // Checked, so a patch the timeline refuses is said on the tile, not quietly dropped.
          const refusal = applyStockPatch(
            liveEditor.current.applyPatchChecked,
            added.patch,
            'sticker',
          );
          if (refusal !== null) return refusal;
          liveEditor.current.select(added.clipId);
          announceAdded(
            stickerAddedAnnouncement(item.name, placedClipOf(added.patch)?.start ?? at),
          );
          return null;
        }}
        stickerReplaceTarget={stickerReplaceTarget}
        onReplaceSticker={(asset, item) => {
          if (stickerReplaceTarget === null) return null;
          const target = stickerReplaceTarget;
          const patch = replaceStickerPatch(liveElementTarget(), target.clipId, asset, item.name);
          endStickerReplace(true);
          if (patch === null) return 'That sticker is no longer on the timeline. Add it again.';
          const refusal = applyStockPatch(
            liveEditor.current.applyPatchChecked,
            patch,
            'sticker replace',
          );
          if (refusal !== null) return refusal;
          liveEditor.current.select(target.clipId);
          announceAdded(stickerReplacedAnnouncement(target.name, item.name));
          return null;
        }}
        onCancelStickerReplace={endStickerReplace}
      />
    );
  }, [
    project,
    editor.state.playhead,
    editor.state.timeline,
    onOpenSettings,
    settings.defaultOverlaySeconds,
    stickerReplaceTarget,
    announceAdded,
    liveElementTarget,
    endStickerReplace,
    pexelsKeyConfigured,
  ]);
  const openTransitionLibrary = useCallback(() => setLeftTab('transitions'), []);
  const aiFacingProject = useMemo(
    () => projectForAi(project, editor.state),
    [
      project,
      editor.state.timeline,
      editor.state.assets,
      editor.state.folders,
      editor.state.markers,
      editor.state.transcript,
      editor.state.history,
    ],
  );
  /**
   * Re-hydrate what {@link projectForAi} stripped before an AI-derived project is lifted
   * for persistence.
   *
   * The sidebar's memory writes, its "undo run", and its browser-mode apply path all
   * derive their new Project from {@link aiFacingProject}, whose history is empty by
   * design. Handed straight to `onProjectChange`, that empty history reached App's history
   * differ as a transition from the user's real `[…]` to `[]` — an apparent undo of the
   * whole session, whose inverses were then committed to disk while the on-screen timeline
   * never moved. Nothing about the `Project`-typed prop made that visible at the call site,
   * so the boundary that strips the history closes it here.
   */
  const handleAiProjectChange = useCallback(
    (next: Project): void => {
      onProjectChange?.(restoreStrippedHistory(next, project));
    },
    [onProjectChange, project],
  );
  const aiSidebarEl = useMemo(
    () => (
      <AiSidebar
        key={aiFacingProject.id}
        ref={aiSidebarRef}
        project={aiFacingProject}
        {...(projectRevision === undefined ? {} : { projectRevision })}
        editor={editor}
        selectedEffectLayerIds={selectedEffectLayerIds}
        selectedKeyframes={selectedKeyframes}
        {...(sourceMonitorInteraction ? { sourceMonitor: sourceMonitorInteraction } : {})}
        {...(onProjectChange ? { onProjectChange: handleAiProjectChange } : {})}
        {...(onOpenSettings ? { onOpenSettings: () => onOpenSettings('ai') } : {})}
        onReveal={onReveal}
      />
    ),
    [
      nonPlayheadKey,
      aiFacingProject,
      projectRevision,
      handleAiProjectChange,
      onProjectChange,
      onProjectCommit,
      onOpenSettings,
      onReveal,
      selectedEffectLayerIds,
      selectedKeyframes,
      sourceMonitorInteraction,
    ],
  );
  const toastsEl = useMemo(
    () => <Toasts editor={editor} notice={notice} />,
    [nonPlayheadKey, notice],
  );
  const toolbarEl = useMemo(
    () => (
      <Toolbar
        editor={editor}
        editMode={editMode}
        onSetEditMode={setEditMode}
        rippleOnDelete={rippleOnDelete}
        onToggleRippleOnDelete={toggleRippleOnDelete}
        tool={tool}
        onSetTool={setTool}
        snapping={settings.snapping}
        onToggleSnapping={toggleSnapping}
      />
    ),
    [
      nonPlayheadKey,
      editMode,
      setEditMode,
      rippleOnDelete,
      toggleRippleOnDelete,
      tool,
      setTool,
      settings.snapping,
      toggleSnapping,
    ],
  );
  const timelineEl = useMemo(
    () => (
      <TimelineView
        editor={editor}
        assets={project.assets}
        fps={project.fps}
        resolution={project.resolution}
        editMode={editMode}
        trackLayout={trackLayout}
        onAskAiForClip={onAskAiForClip}
        onRevealAssetInBin={revealAssetInBin}
        onReplaceSticker={openStickerReplace}
        onAnimateClip={animateClip}
        onDropSticker={dropSticker}
        onAnnounce={announceAdded}
        // Photos and Videos come from main (desktop only), as the prop's doc says.
        {...(isDesktop() ? { onDropStock: dropStock } : {})}
        onOpenTransitionLibrary={openTransitionLibrary}
        tool={tool}
        selectedEffectLayerIds={selectedEffectLayerIds}
        onSelectEffectLayers={setSelectedEffectLayerIds}
        onKeyframeSelectionChange={setSelectedKeyframes}
        onItemActivate={onItemActivate}
      />
    ),
    [
      nonPlayheadKey,
      project.assets,
      project.fps,
      editMode,
      trackLayout,
      onAskAiForClip,
      onItemActivate,
      revealAssetInBin,
      openTransitionLibrary,
      animateClip,
      dropSticker,
      dropStock,
      announceAdded,
      tool,
      selectedEffectLayerIds,
    ],
  );

  // A background-removal job outlives the Inspector row that started it (BR6.4), so the finished
  // result is committed here, where the component is alive for the whole session, and lands on the
  // right clip even when the editor has moved on to another one.
  useMatteJobCommits(editor);

  // "Review" in the export dialog (BR6.6): select the clip and open the Inspector on it.
  // One field, not the whole store: the store changes on every move of a mask drag.
  const reviewRequest = useMaskToolValue((state) => state.reviewRequest);
  useEffect(() => {
    if (reviewRequest === null) return;
    editor.select(reviewRequest.clipId);
    setRightTab('inspector');
  }, [reviewRequest, editor.select, setRightTab]);

  return (
    <WorkspaceShell
      railAnimating={railAnimating}
      left={{
        collapsed: rails.left.collapsed,
        width: rails.leftWidth,
        onResize: (w) => rails.setWidth('left', w),
        onToggleCollapsed: () => toggleRail('left'),
        ariaLabel: 'library panels',
        expandLabel: 'Expand library panel',
        expandIcon: <ChevronRight size={ICON_SIZE.sm} aria-hidden="true" />,
        children: (
          <>
            {/* Icons only. The name lives in the tooltip and in `aria-label`, not
                in a 9px caption under every glyph: this is a fixed shelf of seven
                destinations an editor learns in a session, and printing the word
                under each one cost 18px of width and 12px of height per tab
                forever to teach something once.

                Two boxes, not one list: the tabs scroll when a short window
                cannot fit them all, while Collapse stays pinned to the bottom
                edge. Putting them in one scroller would push the only way to
                collapse the rail off-screen exactly when the window is too short
                to spare the width. */}
            <nav className="rail-activitybar" aria-label="Library">
              <div className="activity-tabs" role="tablist" aria-label="library tabs">
                {visibleLeftTabs().map(({ id, label, icon: Icon, tooltip }) => (
                  <Tooltip key={id} label={tooltip ?? label} placement="right">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={leftTab === id}
                      aria-controls={`rail-${id}`}
                      aria-label={label}
                      className={`activity-tab${leftTab === id ? ' is-active' : ''}`}
                      onClick={() => setLeftTab(id)}
                    >
                      {/* `sm` is the scale's documented size for tabs and list
                          rows; `md` is the toolbar size, and using it here made
                          the rail shout louder than the panel it opens. */}
                      <Icon size={ICON_SIZE.sm} aria-hidden="true" />
                    </button>
                  </Tooltip>
                ))}
              </div>
              {/* Collapse only. Preferences used to sit here too, duplicating the
                  Topbar's Settings button — which is the one with the ⌘, badge on
                  it. Two doors to the same dialog, and the rail's was the one
                  nobody could discover a shortcut from. */}
              <div className="activity-rail-footer">
                <Tooltip label="Collapse panel" placement="right">
                  <button
                    type="button"
                    className="activity-tab rail-collapse"
                    aria-label="Collapse library panel"
                    onClick={() => toggleRail('left')}
                  >
                    <ChevronLeft size={ICON_SIZE.sm} aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
            </nav>
            <div className="rail-left-body">
              <div
                className={`rail-body${leftTab === 'captions' ? '' : ' rail-body--padded'}`}
                id={`rail-${leftTab}`}
                role="tabpanel"
              >
                {leftTab === 'media' && mediaBinEl}
                {leftTab === 'effects' && effectsEl}
                {leftTab === 'transitions' && transitionsEl}
                {leftTab === 'sounds' && soundsEl}
                {leftTab === 'elements' && elementsEl}
                {leftTab === 'overlays' && overlaysEl}
                {leftTab === 'captions' && (
                  <CaptionEditor
                    editor={editor}
                    transcript={project.transcript}
                    fps={project.fps}
                    analyzeEmphasis={() => requestAiCaptionEmphasis(project, project.transcript)}
                  />
                )}
              </div>
            </div>
          </>
        ),
      }}
      right={{
        collapsed: rails.right.collapsed,
        width: rails.rightWidth,
        onResize: (w) => rails.setWidth('right', w),
        onToggleCollapsed: () => toggleRail('right'),
        ariaLabel: 'panels',
        expandLabel: 'Expand inspector panel',
        expandIcon: <ChevronLeft size={ICON_SIZE.sm} aria-hidden="true" />,
        children: (
          <>
            <div className="rail-head">
              <RailTabs
                label="rail tabs"
                tabs={visibleRightTabs().map((tab) =>
                  tab.id === 'jobs'
                    ? { ...tab, count: liveJobCount, countHighlighted: jobRunning }
                    : tab,
                )}
                active={rightTab}
                onSelect={setRightTab}
              />
              <button
                type="button"
                className="rail-collapse"
                aria-label="Collapse inspector panel"
                title="Collapse inspector panel"
                onClick={() => toggleRail('right')}
              >
                <ChevronRight size={ICON_SIZE.sm} aria-hidden="true" />
              </button>
            </div>
            {/* Unpadded for every tab: the AI sidebar and the Inspector both draw their own
                gutter and sticky header/footer, so a rail inset here double-indents the
                controls and detaches those bars from the rail edges. */}
            <div className="rail-body" id={`rail-${rightTab}`} role="tabpanel">
              <div className="rail-ai-persistent" hidden={rightTab !== 'ai'}>
                {aiSidebarEl}
              </div>
              {rightTab === 'inspector' && (
                <Inspector
                  editor={editor}
                  fps={project.fps}
                  resolution={project.resolution}
                  focusSection={inspectorFocus}
                  onReplaceSticker={openStickerReplace}
                  selectedEffectLayerIds={selectedEffectLayerIds}
                  onClearEffectLayers={() => setSelectedEffectLayerIds([])}
                />
              )}
              {rightTab === 'jobs' && (
                <JobsRail
                  timeline={editor.state.timeline}
                  assets={editor.state.assets}
                  onShowClip={showJobClip}
                  onOpenInspector={openInspectorTab}
                  store={packJobs}
                />
              )}
            </div>
          </>
        ),
      }}
      center={
        <div className="stage-monitor" ref={stageMonitorRef}>
          {/* The band lives in the application bar when there is one — see
              `.topbar-monitor`. `data-hoisted` is what drops its own background
              and bottom rule and pins it to the measured column edges: up there
              it is part of the bar's surface, not a strip laid over the picture. */}
          <MonitorHeaderPortal host={monitorHeaderSlot}>
            <div
              className="monitor-header"
              {...(monitorHeaderSlot ? { 'data-hoisted': 'true' } : {})}
              {...(monitorBandInset
                ? {
                    style: { left: monitorBandInset.left, right: monitorBandInset.right },
                    'data-rule-left': monitorBandInset.rulesLeft ? 'true' : undefined,
                    'data-rule-right': monitorBandInset.rulesRight ? 'true' : undefined,
                  }
                : {})}
            >
              <div
                className="monitor-tabs segmented"
                role="tablist"
                aria-label="monitor"
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                  const tabs = Array.from(
                    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                  );
                  const from = tabs.indexOf(event.target as HTMLButtonElement);
                  const next = tabs[event.key === 'ArrowRight' ? from + 1 : from - 1];
                  if (!next) return;
                  event.preventDefault();
                  next.focus();
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={monitorTab === 'source'}
                  aria-controls="monitor-source"
                  tabIndex={monitorTab === 'source' ? 0 : -1}
                  className={`monitor-tab${monitorTab === 'source' ? ' is-active' : ''}`}
                  onClick={() => setMonitorTab('source')}
                >
                  Source
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={monitorTab === 'program'}
                  aria-controls="monitor-program"
                  tabIndex={monitorTab === 'program' ? 0 : -1}
                  className={`monitor-tab${monitorTab === 'program' ? ' is-active' : ''}`}
                  onClick={() => setMonitorTab('program')}
                >
                  Program
                </button>
              </div>
              <div
                ref={setMonitorHeaderControlsHost}
                className="monitor-header-actions"
                aria-label="monitor view controls"
              />
            </div>
          </MonitorHeaderPortal>
          <div
            className="monitor-tab-body"
            id={monitorTab === 'source' ? 'monitor-source' : 'monitor-program'}
            role="tabpanel"
          >
            {monitorTab === 'source' ? (
              <SourceMonitor
                asset={sourceAsset}
                fps={project.fps}
                headerControlsHost={monitorHeaderControlsHost}
                onInteractionChange={setSourceMonitorInteraction}
              />
            ) : (
              <ProgramPreview
                editor={editor}
                assets={project.assets}
                fps={project.fps}
                aspect={project.resolution.width / project.resolution.height}
                resolution={project.resolution}
                headerControlsHost={monitorHeaderControlsHost}
                soloedTrackIds={trackLayout.soloedIds}
                transcript={project.transcript}
                // Only where Elements is offered (the desktop app), and only the layer
                // compositor's monitor takes a drop (the legacy one is not a drop target).
                {...(useWebCodecsPreview && elementsOffered
                  ? { onDropElement: dropOnMonitor }
                  : {})}
                {...(onProjectChange
                  ? {
                      onChangeOrientation: (presetId: string) => {
                        const next = withOrientation(project, presetId);
                        if (next !== project) onProjectChange(next);
                      },
                    }
                  : {})}
              />
            )}
          </div>
        </div>
      }
      dock={{
        height: dockLayout.height,
        onResize: dockLayout.setHeight,
        children: (
          <>
            <TimelineRunLight />
            {toolbarEl}
            {timelineEl}
          </>
        ),
      }}
      overlay={
        <>
          {/* Mounted unconditionally: it renders null unless a run is live and its
              panel is off screen, and it subscribes to the agent store directly, so
              this costs one subscription and never re-renders the editor. */}
          <AgentFab aiPanelVisible={rightTab === 'ai'} onOpenAi={() => setRightTab('ai')} />
          {toastsEl}
          <p className="sr-only" role="status" aria-live="polite" data-live="added">
            {addedAnnouncement}
          </p>
          <JobOutcomeAnnouncer store={packJobs} announce={announceAdded} />
          <HistoryPanel
            editor={editor}
            project={project}
            open={historyOpen}
            onClose={() => onCloseHistory?.()}
          />
          <FootageUnderstandingPanel
            editor={editor}
            project={project}
            open={understandingOpen}
            onClose={() => onCloseUnderstanding?.()}
          />
          <TranscriptionPanel
            editor={editor}
            open={transcriptionOpen}
            onClose={() => onCloseTranscription?.()}
            {...(ensureSavedForTranscription ? { ensureSavedForTranscription } : {})}
          />
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            hasSelection={hasSelection}
            {...(selectionLabel ? { selectionLabel } : {})}
            onSubmitScopedEdit={submitQuickEdit}
            onOpenAiSidebar={() => {
              setRightTab('ai');
              if (rails.right.collapsed) toggleRail('right');
            }}
          />
        </>
      }
    />
  );
}
