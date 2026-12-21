/**
 * Contextual, tab-driven inspector for clip and effect-layer properties.
 *
 * The editing behavior remains owned by focused section modules and typed patch
 * builders. This shell follows the interaction model used by modern desktop editors:
 * a compact selection header, contextual category tabs, and a focused property page.
 */
import { type JSX, useEffect, useMemo, useState } from 'react';
import { MEASURE_MEDIA_FIRST, assetDisplaySize } from '@framepilot/editor-core';
import type { UseEditor } from '../editor/useEditor.js';
import {
  removeEffectLayerPatch,
  setClipBlurPatch,
  setEffectLayerEnabledPatch,
  setEffectLayerParamsPatch,
} from '../editor/patch-builders.js';
import { EffectInspector } from './EffectInspector.js';
import { EffectLayerMaskPanel } from './inspector/masks/EffectLayerMaskPanel.js';
import { MaskPanel } from './inspector/masks/MaskPanel.js';
import { maskToolStore, useMaskToolValue } from './inspector/masks/useMaskTools.js';
import { MaskTracking } from './inspector/masks/MaskTracking.js';
import { maskToolsEnabled } from '../preview/mask-tools-flag.js';
import {
  ArrowLeftRight,
  AudioLines,
  Copy,
  Crop as CropIcon,
  Gauge,
  ICON_SIZE,
  Layers,
  Palette,
  RotateCcw,
  Scan,
  Shapes,
  Smile,
  SlidersHorizontal,
  Sparkles,
  Type,
  Orbit,
  type LucideIcon,
} from './icons.js';
import { Tooltip } from './Tooltip.js';
import { InspectorRow } from './inspector/InspectorRow.js';
import { InspectorSection } from './inspector/InspectorSection.js';
import { visibleSections, type InspectorSectionDef } from './inspector/registry.js';
import { resolveInspectorSelection } from './inspector/selection.js';
import { useSectionState } from './inspector/useSectionState.js';
import { assetDisplayName } from '../editor/selectors-base.js';
import {
  IDENTITY_TRANSFORM,
  applyClipPropertiesPatch,
  readClipProperties,
  type ClipProperties,
} from './inspector/clipProperties.js';
import { AudioPanel } from './inspector/sections/AudioSection.js';
import { ColorPanel } from './inspector/sections/ColorSection.js';
import { SpeedPanel } from './inspector/sections/SpeedSection.js';
import { CropPanel } from './inspector/sections/CropSection.js';
import { BlendModePanel } from './inspector/sections/BlendSection.js';
import { TransitionPanel } from './inspector/sections/TransitionSection.js';
import { TextOverlayInspector } from './inspector/sections/TextSection.js';
import { ShapeInspector } from './inspector/sections/ShapeSection.js';
import { StickerInspector } from './inspector/sections/StickerSection.js';
import { AnimationInspector } from './inspector/sections/AnimationSection.js';
import { TransformPanel } from './inspector/sections/TransformSection.js';
import { ClipEffectList } from './inspector/sections/ClipEffectList.js';
import { oneOf, useViewPreference } from '../editor/useViewPreference.js';
import './Inspector.css';

export interface InspectorProps {
  readonly editor: UseEditor;
  /** Project frame rate, for source-range math in pack-driven mask jobs. */
  readonly fps?: number;
  /** Selected effect layers take precedence over clip selection. */
  readonly selectedEffectLayerIds?: readonly string[];
  readonly onClearEffectLayers?: () => void;
  /** Open Elements → Stickers to replace the selected sticker (plan/elements 02 §4.1). */
  readonly onReplaceSticker?: (clipId: string, name: string) => void;
  /** The export frame size, for the Sticker section's sharpness note (plan/elements EL6b.3). */
  readonly resolution?: { readonly width: number; readonly height: number };
  /**
   * A section to bring into view (its tab chosen, opened, scrolled to): the clip menu's
   * "Animation…" asks for `animation`. A new `nonce` asks again.
   */
  readonly focusSection?: { readonly id: string; readonly nonce: number } | null;
}

/** The frame a host that passes none (tests, stories) is taken to export at. */
const DEFAULT_RESOLUTION = { width: 1920, height: 1080 } as const;

const INSPECTOR_TAB_IDS = [
  'basic',
  'text',
  'audio',
  'color',
  'mask',
  'transition',
  'effects',
] as const;

type InspectorTabId = (typeof INSPECTOR_TAB_IDS)[number];

/**
 * The tab the Inspector opens on — remembered between sessions.
 *
 * "Preferred" is the right word: the Inspector still follows the SELECTION first (a
 * transition selects the Transition tab, a caption the Text tab), so this only decides
 * where an ordinary clip lands. Someone grading a cut lives in Color and someone mixing
 * lives in Audio, and sending both back to Basic on every open is a click each of them
 * pays forever.
 */
const coerceInspectorTab = oneOf<InspectorTabId>(INSPECTOR_TAB_IDS);

interface InspectorTab {
  readonly id: InspectorTabId;
  readonly label: string;
}

const INSPECTOR_TABS: readonly InspectorTab[] = [
  { id: 'basic', label: 'Basic' },
  { id: 'text', label: 'Text' },
  { id: 'audio', label: 'Audio' },
  { id: 'color', label: 'Color' },
  { id: 'mask', label: 'Mask' },
  { id: 'transition', label: 'Transition' },
  { id: 'effects', label: 'Effects' },
];

const SECTION_TABS: Readonly<Record<string, InspectorTabId>> = {
  transform: 'basic',
  speed: 'basic',
  crop: 'basic',
  blend: 'basic',
  text: 'text',
  shape: 'basic',
  sticker: 'basic',
  animation: 'basic',
  audio: 'audio',
  color: 'color',
  mask: 'mask',
  transition: 'transition',
  effects: 'effects',
};

const SECTION_ICONS: Readonly<Record<string, LucideIcon>> = {
  transform: SlidersHorizontal,
  text: Type,
  shape: Shapes,
  sticker: Smile,
  // Motion, not the AI rail's wand: an element's animation is not an AI feature.
  animation: Orbit,
  color: Palette,
  speed: Gauge,
  audio: AudioLines,
  crop: CropIcon,
  blend: Layers,
  transition: ArrowLeftRight,
  mask: Scan,
  effects: Sparkles,
};

/**
 * The control a section asked for by name ("Animation…" in the clip menu) takes focus on: the
 * first thing a person sets there.
 */
const SECTION_FIRST_CONTROL: Readonly<Record<string, string>> = {
  animation: '[role="combobox"][aria-label="In animation"]',
};

/** What reset-all writes. Timing, transitions, fades, and ducking remain edit decisions. */
const identityProperties = (from: ClipProperties): ClipProperties => ({
  transform: IDENTITY_TRANSFORM,
  grade: {
    exposure: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    shadows: 0,
    highlights: 0,
  },
  speed: 1,
  crop: { x: 0, y: 0, width: 1, height: 1 },
  blendMode: 'normal',
  audio: { ...from.audio, gainDb: 0, muted: false, normalize: false },
});

function displayClipKind(trackType: string): string {
  return `${trackType.charAt(0).toUpperCase()}${trackType.slice(1)} clip`;
}

function sectionIcon(sectionId: string): JSX.Element {
  const Icon = SECTION_ICONS[sectionId] ?? SlidersHorizontal;
  return <Icon size={ICON_SIZE.sm} />;
}

function tabForSection(sectionId: string): InspectorTabId {
  return SECTION_TABS[sectionId] ?? 'basic';
}

export function Inspector({
  editor,
  fps = 30,
  selectedEffectLayerIds = [],
  onClearEffectLayers = () => {},
  onReplaceSticker,
  resolution = DEFAULT_RESOLUTION,
  focusSection = null,
}: InspectorProps): JSX.Element {
  const { selection: selectionId, selectedIds, timeline, playhead, assets } = editor.state;
  const selection = useMemo(
    () =>
      resolveInspectorSelection(timeline, selectionId, selectedIds, selectedEffectLayerIds, assets),
    [timeline, selectionId, selectedIds, selectedEffectLayerIds, assets],
  );
  // RD2.1: with the mask stack UI turned off the Mask tab is hidden; saved masks still render.
  const [maskToolsOn] = useState(maskToolsEnabled);
  const sections = useMemo(
    () => visibleSections(selection).filter((section) => maskToolsOn || section.id !== 'mask'),
    [selection, maskToolsOn],
  );
  const tabs = useMemo(
    () =>
      INSPECTOR_TABS.filter((tab) =>
        sections.some((section) => tabForSection(section.id) === tab.id),
      ),
    [sections],
  );
  const sectionState = useSectionState();

  // "Review" in the export dialog asked for this clip's background removal (BR6.6).
  // One field, not the whole store: the store changes on every move of a mask drag.
  const reviewRequest = useMaskToolValue((state) => state.reviewRequest);
  const [preferredTab, setPreferredTab] = useViewPreference<InspectorTabId>(
    'inspectorTab',
    'basic',
    coerceInspectorTab,
  );
  const [copied, setCopied] = useState<ClipProperties | null>(null);
  // MK9.1: an adjustment lane's Effect / Mask tabs (the mask limits where the adjustment lands).
  const [laneTab, setLaneTab] = useState<'effect' | 'mask'>('effect');

  // Hooks run before any early return: the Mask tab opens for the clip the export dialog named.
  useEffect(() => {
    if (reviewRequest !== null) setPreferredTab('mask');
  }, [reviewRequest, setPreferredTab]);
  // "Animation…" in the clip menu: its tab, opened, in view.
  const focusNonce = focusSection?.nonce;
  useEffect(() => {
    if (focusSection === null) return;
    setPreferredTab(tabForSection(focusSection.id));
    if (!sectionState.isOpen(focusSection.id)) sectionState.setOpen(focusSection.id, true);
    requestAnimationFrame(() => {
      const section = document.querySelector<HTMLElement>(
        `[data-inspector-section="${focusSection.id}"]`,
      );
      section?.scrollIntoView?.({ block: 'nearest' });
      // And the keyboard with it: the next key edits the section, not what was focused before.
      const first = SECTION_FIRST_CONTROL[focusSection.id];
      if (first !== undefined) section?.querySelector<HTMLElement>(first)?.focus();
    });
    // Once per request: the nonce, not the section state, says when to act.
  }, [focusNonce]);

  if (selection.kind === 'effect-layer' && selection.effectLayer !== null) {
    const { layer } = selection.effectLayer;
    return (
      <section className="inspector inspector-pro inspector-pro-effect" aria-label="inspector">
        <header className="inspector-clipbar">
          <span className="inspector-clip-icon" aria-hidden="true">
            <Sparkles size={ICON_SIZE.md} />
          </span>
          <div className="inspector-clip-copy">
            <strong>Effect layer</strong>
            <span title={layer.id}>{layer.id}</span>
          </div>
        </header>
        <nav className="inspector-tabs" role="tablist" aria-label="effect inspector categories">
          {(['effect', 'mask'] as const)
            .filter((tab) => maskToolsOn || tab === 'effect')
            .map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                className={`inspector-tab${laneTab === tab ? ' is-active' : ''}`}
                aria-selected={laneTab === tab}
                onClick={() => setLaneTab(tab)}
              >
                {tab === 'effect' ? 'Effect' : 'Mask'}
              </button>
            ))}
        </nav>
        {selection.effectLayerIds.length > 1 && (
          <p className="inspector-multi">
            {selection.effectLayerIds.length} effects selected. Editing the first.
          </p>
        )}
        {maskToolsOn && laneTab === 'mask' ? (
          <div className="inspector-tab-page" role="tabpanel" aria-label="Mask controls">
            <EffectLayerMaskPanel key={`${layer.id}-masks`} editor={editor} layer={layer} />
          </div>
        ) : (
          <div className="inspector-tab-page inspector-effect-page">
            <EffectInspector
              layer={layer}
              onPreview={(params) => {
                void params;
              }}
              onCommit={(params, intensity) => {
                const patch = setEffectLayerParamsPatch(timeline, layer.id, params, intensity);
                if (patch) editor.applyPatch(patch);
              }}
              onToggleEnabled={(enabled) => {
                const patch = setEffectLayerEnabledPatch(timeline, layer.id, enabled);
                if (patch) editor.applyPatch(patch);
              }}
              onRemove={() => {
                const patch = removeEffectLayerPatch(timeline, layer.id);
                if (patch) editor.applyPatch(patch);
                onClearEffectLayers();
              }}
            />
          </div>
        )}
      </section>
    );
  }

  if (selection.primary === null) {
    return (
      // Four elements said one thing: a glyph in a filled tile, a tracked all-caps
      // `PROPERTIES` kicker, "It's empty here", and the instruction. The kicker
      // repeated the panel's own tab, and "It's empty here" described the panel
      // rather than telling the user anything. What is left names the state and
      // gives the one action that leaves it.
      <section className="inspector inspector-pro inspector-empty-state" aria-label="inspector">
        <span className="inspector-empty-icon" aria-hidden="true">
          <SlidersHorizontal size={ICON_SIZE.lg} />
        </span>
        <h2>Nothing selected</h2>
        <p className="inspector-empty">
          Click a clip, transition, text layer or effect on the timeline to edit it here.
        </p>
      </section>
    );
  }

  const { clip, track } = selection.primary;
  const clipAsset = editor.state.assets.find((asset) => asset.id === clip.assetId);
  const clipMedia = clipAsset?.media;
  // The export applies clip picture effects to footage and stills only (`_apply_color_grade`).
  const takesPictureEffects = clipAsset?.kind === 'video' || clipAsset?.kind === 'image';
  const clipRelative = Math.max(0, Math.min(clip.end - clip.start, playhead - clip.start));
  const targetIds = selection.clips.map((location) => location.clip.id);
  const multi = selection.kind === 'multi-clip';
  const clipKind = displayClipKind(track.type);
  // The file name the timeline shows on the clip; ids are for patches, not people.
  const clipTitle = assetDisplayName(clipAsset, clipKind);
  const activeTab = tabs.some((tab) => tab.id === preferredTab) ? preferredTab : 'basic';
  const activeTabLabel = INSPECTOR_TABS.find((tab) => tab.id === activeTab)?.label ?? 'Basic';

  const applyProperties = (properties: ClipProperties, reason: string): void => {
    const patch = applyClipPropertiesPatch(timeline, targetIds, properties, reason);
    if (patch) editor.applyPatch(patch);
  };

  const sectionBody = (section: InspectorSectionDef): JSX.Element | null => {
    switch (section.id) {
      case 'transform':
        return (
          <TransformPanel
            key={`${clip.id}-transform`}
            editor={editor}
            clip={clip}
            clipTime={clipRelative}
          />
        );
      case 'text':
        return <TextOverlayInspector key={`text-${clip.id}`} editor={editor} clip={clip} />;
      case 'shape':
        return <ShapeInspector key={`shape-${clip.id}`} editor={editor} clip={clip} />;
      case 'animation':
        return (
          <AnimationInspector
            key={`animation-${clip.id}`}
            editor={editor}
            clip={clip}
            resolution={resolution}
          />
        );
      case 'sticker':
        return (
          <StickerInspector
            key={`sticker-${clip.id}`}
            editor={editor}
            clip={clip}
            asset={clipAsset}
            resolution={resolution}
            {...(onReplaceSticker ? { onReplace: onReplaceSticker } : {})}
          />
        );
      case 'color':
        return <ColorPanel key={clip.id} editor={editor} clip={clip} />;
      case 'speed':
        return <SpeedPanel key={`${clip.id}-speed`} editor={editor} clip={clip} />;
      case 'audio':
        return <AudioPanel key={`${clip.id}-audio`} editor={editor} clip={clip} track={track} />;
      case 'crop':
        return <CropPanel key={`${clip.id}-crop`} editor={editor} clip={clip} />;
      case 'blend':
        return <BlendModePanel key={`${clip.id}-blend`} editor={editor} clip={clip} />;
      case 'transition':
        return <TransitionPanel key={`${clip.id}-transition`} editor={editor} clip={clip} />;
      case 'mask':
        // Only while its tab is showing: a mounted MaskPanel hands the clip to the monitor,
        // which then swaps the transform box for the mask toolbar. Sections on hidden tabs
        // stay mounted, so without this the toolbar covered the picture on every tab.
        if (activeTab !== 'mask') return null;
        return (
          <>
            <MaskPanel key={`${clip.id}-masks`} editor={editor} clip={clip} />
            <MaskTracking editor={editor} clip={clip} fps={fps} />
          </>
        );
      case 'effects':
        return (
          <ClipEffectList
            clip={clip}
            canAddMask={assetDisplaySize(clipMedia) !== null}
            cannotAddReason={MEASURE_MEDIA_FIRST}
            onAddMask={(effectId) => {
              // Arm the next drawn shape for this effect, then send the editor to the Mask
              // tab, where the panel publishes the clip and the monitor shows the tools.
              maskToolStore.startMaskFor({ kind: 'effect', effectId });
              setPreferredTab('mask');
            }}
            {...(takesPictureEffects && !multi
              ? {
                  onSetBlur: (amount: number) => {
                    const patch = setClipBlurPatch(editor.state.timeline, clip.id, amount);
                    if (patch) editor.applyPatch(patch);
                  },
                }
              : {})}
          />
        );
      default:
        return null;
    }
  };

  return (
    <section className="inspector inspector-pro" aria-label="inspector">
      <header className="inspector-clipbar">
        <span className="inspector-clip-icon" aria-hidden="true">
          <Layers size={ICON_SIZE.md} />
        </span>
        <div className="inspector-clip-copy">
          <strong title={clip.id}>
            {multi ? `${selection.clips.length} clips selected` : clipTitle}
          </strong>
          <span>
            {clipKind} · {clip.start.toFixed(2)}s to {clip.end.toFixed(2)}s
          </span>
        </div>
        <div className="inspector-clip-actions" role="group" aria-label="clip properties">
          <Tooltip label="Copy properties">
            <button
              type="button"
              className="inspector-icon-button"
              aria-label="copy properties"
              onClick={() => setCopied(readClipProperties(selection.primary!))}
            >
              <Copy size={ICON_SIZE.sm} aria-hidden="true" />
            </button>
          </Tooltip>
          <button
            type="button"
            className="inspector-text-button"
            aria-label="paste properties"
            disabled={copied === null}
            onClick={() => {
              if (copied !== null) {
                applyProperties(copied, `Paste properties onto ${targetIds.length} clip(s)`);
              }
            }}
          >
            Paste
          </button>
          {multi && (
            <button
              type="button"
              className="inspector-text-button"
              aria-label="apply to selected"
              onClick={() =>
                applyProperties(
                  readClipProperties(selection.primary!),
                  `Apply ${clip.id}'s properties to ${targetIds.length} clips`,
                )
              }
            >
              Apply all
            </button>
          )}
          <Tooltip label="Reset all properties">
            <button
              type="button"
              className="inspector-icon-button"
              aria-label="reset all properties"
              onClick={() =>
                applyProperties(
                  identityProperties(readClipProperties(selection.primary!)),
                  `Reset properties on ${targetIds.length} clip(s)`,
                )
              }
            >
              <RotateCcw size={ICON_SIZE.sm} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </header>

      <nav className="inspector-tabs" role="tablist" aria-label="inspector categories">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className={`inspector-tab${activeTab === tab.id ? ' is-active' : ''}`}
            aria-selected={activeTab === tab.id}
            aria-controls="inspector-tab-panel"
            onClick={() => setPreferredTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {multi && (
        <p className="inspector-multi" aria-label="multi-selection">
          {selection.clips.length} clips selected. Editing {clipTitle} as the primary clip. Shared
          changes apply to the selection.
        </p>
      )}

      <div
        id="inspector-tab-panel"
        className="inspector-tab-page"
        role="tabpanel"
        aria-label={`${activeTabLabel} controls`}
      >
        <div className="inspector-sections" aria-label="property sections">
          {sections.map((section) => (
            <div
              key={section.id}
              className="inspector-section-slot"
              data-inspector-section={section.id}
              hidden={tabForSection(section.id) !== activeTab}
            >
              <InspectorSection
                title={section.title}
                label={section.label}
                icon={sectionIcon(section.id)}
                open={sectionState.isOpen(section.id)}
                onToggle={(open) => sectionState.setOpen(section.id, open)}
              >
                {sectionBody(section)}
              </InspectorSection>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export { InspectorRow };
