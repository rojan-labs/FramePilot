/**
 * Multi-clip WebCodecs program monitor (plan PREVIEW-WEBCODECS-COMPOSITOR.md,
 * P1 single-clip + P2 multi-clip continuity). Renders one `<canvas>` driven
 * by `WebCodecsPreviewEngine` as the proxy-backed program-monitor path:
 * play/pause/seek/scrub across cuts, gaps, and still
 * images, frame-exact at boundaries, gapless audio.
 *
 * Mounted by `Editor.tsx` when all video sources have bounded proxies. This component's
 * "time" is simply the
 * project's own timeline time — no per-clip source-time translation needed
 * (P1's single-clip version had to translate; P2's multi-clip EDL doesn't).
 */
import {
  type CSSProperties,
  type JSX,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Asset, CaptionStyle, Keyframe, TranscriptWord } from '@framepilot/timeline-schema';
import { SHAPE_EFFECT_TYPE, shapeDescriptor } from '@framepilot/timeline-schema';
import { createLogger } from '@framepilot/shared-types';
import {
  effectLayerMaskOwner,
  evaluateKeyframes,
  framePlanAt,
  resolveCaptionCue,
  shapeClipParams,
} from '@framepilot/editor-core';
import { useFramePlayhead, type UseEditor } from '../editor/useEditor.js';
import { previewMediaSrc, useMediaRevision } from '../editor/media.js';
import {
  assetKind,
  canvasPreviewEligible,
  clipCompositing,
  clipKind,
  colorGradeCssFilter,
  IDENTITY_GRADE,
  pictureSegments,
  effectLayersInApplyOrder,
} from '../editor/selectors.js';
import {
  overlayClips,
  setCaptionCuePatch,
  setCaptionStylePatch,
  setClipTransformPatch,
  setShapeParamsPatch,
  setTextParamsPatch,
  type OverlayClip,
} from '../editor/patch-builders.js';
import { useSettings } from '../editor/useSettings.js';
import { activeTimedItemsAt, buildTemporalIndex } from '../preview/temporal-index.js';
import { textOverlayStyle } from '../editor/textOverlay.js';
import { TextOverlayContent } from './TextOverlayContent.js';
import {
  WebCodecsPreviewEngine,
  type EngineSegment,
  type PreviewEngineCallbacks,
} from '../preview/engine/webcodecs-preview-engine.js';
import type { MaskPreviewRefusal } from '../preview/masks/mask-stack.js';
import { isMaskDebugView, type MaskDebugView } from '../preview/masks/mask-view.js';
import { MaskViewToggle } from './MaskViewToggle.js';
import { LayerPreviewEngine } from '../preview/engine/layer-preview-engine.js';
import { layerCompositorEnabled } from '../preview/compositor-flag.js';
import { maskToolsEnabled } from '../preview/mask-tools-flag.js';
import { timelineWithLiveMask, type LiveMaskPreview } from '../editor/mask-editing.js';
import { useMaskTools } from './inspector/masks/useMaskTools.js';
import { MaskCanvasTools } from './preview/MaskCanvasTools.js';
import { drawnPictureClips, selectedDrawnPicture } from '../preview/monitor-pictures.js';
import { maskToolTelemetry } from './preview/mask-tool-telemetry.js';
import { previewFailureMessage } from '../preview/preview-availability.js';
import { isDesktop } from '../editor/bridge-base.js';
import { CaptionOverlay } from './CaptionOverlay.js';
import { resolveTextRasterSource } from '../preview/engine/engine-text-rasters.js';
import { MonitorHeaderPortal } from './MonitorHeaderPortal.js';
import { PreviewAudioMixer } from './PreviewAudioMixer.js';
import { PreviewViewControls, type PreviewZoom } from './PreviewViewControls.js';
import { PreviewTransport } from './PreviewTransport.js';
import { PreviewTextEditor, type TextOverlayCommit } from './PreviewTextEditor.js';
import { TEXT_HIT_TARGET_STYLE } from '../editor/textOverlay.js';
import { PreviewShapeEditor, type ShapeCommit } from './PreviewShapeEditor.js';
import { shapeHitRect, shapePivot } from '../preview/shape-handles.js';
import { PreviewCaptionEditor } from './PreviewCaptionEditor.js';
import type { MonitorDropItem } from '../editor/monitor-drop.js';
import { clientPointToFrame, type FramePoint } from '../preview/frame-point.js';
import {
  ELEMENT_DND_TYPE,
  decodeElementDrag,
  dragCarriesElementKind,
} from './elements/element-dnd.js';
import { TransformBox } from './transform-box/TransformBox.js';
import { useMonitorFullscreen } from './useMonitorFullscreen.js';
import { FullscreenEscHint } from './MonitorFullscreenControls.js';
import { TransformChromeContext, TransformChromeLayer } from './transform-box/TransformChrome.js';
import {
  pictureTransformAfter,
  type PictureBaseTransform,
} from '../preview/transform-box/adapters.js';
import type { Box } from '../preview/transform-box/geometry.js';
import {
  combinePatches,
  keyframesWithBase,
  pictureBaseOf,
  pictureBoxAt,
  pictureTransformWrite,
  textOverlayClipTransform,
  timelineWithClipKeyframes,
  timelineWithEffectParams,
  transformAt,
} from '../preview/transform-box/monitor.js';

const log = createLogger('web-editor:webcodecs-preview');

/** No tracks soloed — the default when the caller doesn't pass any (mirrors PreviewPlayer). */
const NO_SOLO: ReadonlySet<string> = new Set();

/**
 * The Elements tiles the monitor takes (plan/elements 02 §3). Photos, videos and bin assets on the
 * monitor are deferred: their drags do not read as droppable here.
 */
const MONITOR_DROP_KINDS = ['sticker', 'shape'] as const;

export interface WebCodecsPreviewPlayerProps {
  readonly editor: UseEditor;
  readonly assets: readonly Asset[];
  readonly fps: number;
  readonly aspect?: number;
  /** Project canvas dimensions — drives the H4 transform px→frame conversion in
   * the canvas compositor (P3a). Defaults to 1280×720 when omitted. */
  readonly resolution?: { readonly width: number; readonly height: number };
  /** Change the project canvas from the shared monitor control. */
  readonly onChangeOrientation?: (presetId: string) => void;
  /** Shared Source/Program header lane for engine-independent monitor controls. */
  readonly headerControlsHost?: HTMLElement | null;
  /** Track ids currently soloed for preview monitoring (H0.4 J2); empty = none. */
  readonly soloedTrackIds?: ReadonlySet<string>;
  /**
   * Word-level project transcript — the text source for caption clips
   * (template-based captions, schema v10). Captions render as a DOM overlay on
   * top of the canvas (same `CaptionOverlay` as the video-pool player), never
   * inside the canvas compositor. Absent = captions don't preview.
   */
  readonly transcript?: readonly TranscriptWord[];
  /**
   * A sticker or shape tile dropped on the picture (plan/elements EL11): what it is and where on
   * the frame it was let go, for the host to place at the playhead. Only the layer compositor's
   * monitor takes drops; absent, the monitor takes none.
   */
  readonly onDropElement?: (item: MonitorDropItem, point: FramePoint) => void;
}

const DEFAULT_RESOLUTION = { width: 1280, height: 720 } as const;

/**
 * Whether a pointer event landed on the monitor's empty surface (the stage surround, the frame,
 * the canvas) rather than on an object, a handle or a control. Those surfaces carry
 * `data-monitor-backdrop`; everything clickable on top of them does not.
 */
function isMonitorBackdrop(target: EventTarget): boolean {
  return target instanceof HTMLElement && target.dataset.monitorBackdrop !== undefined;
}

/**
 * `items`, or the previous array when it holds the same elements in the same order (a shallow
 * copy), so an unchanged list keeps its identity across renders.
 */
function useStableItems<T>(items: readonly T[]): readonly T[];
function useStableItems<T>(items: readonly T[] | undefined): readonly T[] | undefined;
function useStableItems<T>(items: readonly T[] | undefined): readonly T[] | undefined {
  const held = useRef(items);
  const previous = held.current;
  const same =
    previous === items ||
    (previous !== undefined &&
      items !== undefined &&
      previous.length === items.length &&
      previous.every((item, index) => item === items[index]));
  if (!same) held.current = items;
  return held.current;
}

/** Cap the canvas buffer's long edge — a 1080×1920 project would otherwise
 * allocate a 2MP buffer per frame; scaling to fit this keeps the buffer small
 * while preserving the exact project aspect (so letterboxing matches export). */
const CANVAS_MAX_EDGE = 1280;

/** The production compositor's required browser surface. An unavailable API is
 * an in-monitor error, never a reason to switch rendering engines. */
function webCodecsRuntimeAvailable(): boolean {
  return (
    typeof VideoDecoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof EncodedVideoChunk !== 'undefined' &&
    typeof AudioContext !== 'undefined' &&
    typeof Worker !== 'undefined'
  );
}

/**
 * Text overlays the DOM layer draws instead of the canvas. A typed overlay needs the engine's
 * raster; where no engine is reachable (plain browser) the canvas fallback knows only the untyped
 * look, while the DOM draws the same typography CSS as the Text panel's tiles.
 */
function domDrawnOverlayIds(overlays: readonly OverlayClip[]): ReadonlySet<string> {
  if (resolveTextRasterSource() !== null) return new Set();
  return new Set(
    overlays
      .filter((overlay) => overlay.params.typography !== undefined)
      .map((overlay) => overlay.id),
  );
}

/**
 * An unselected overlay's DOM box, placed with the clip's own transform. When the canvas drew the
 * letters it only covers them; when the DOM draws them it carries the clip's opacity too.
 */
function overlayObjectStyle(
  overlay: OverlayClip,
  timeInClip: number,
  keyframes: readonly Keyframe[],
  resolution: { readonly width: number; readonly height: number },
  drawnInDom: boolean,
): CSSProperties {
  const style = textOverlayStyle(
    overlay.params,
    timeInClip,
    overlay.end - overlay.start,
    textOverlayClipTransform(transformAt(keyframes, timeInClip), resolution),
  );
  if (!drawnInDom) return { ...style, ...TEXT_HIT_TARGET_STYLE };
  const clipOpacity = evaluateKeyframes(keyframes, 'opacity', timeInClip) ?? 1;
  return { ...style, opacity: Number(style.opacity ?? 1) * clipOpacity };
}

export function WebCodecsPreviewPlayer({
  editor,
  assets: assetsProp,
  fps,
  aspect = 16 / 9,
  resolution = DEFAULT_RESOLUTION,
  onChangeOrientation,
  headerControlsHost,
  soloedTrackIds = NO_SOLO,
  transcript: transcriptProp,
  onDropElement,
}: WebCodecsPreviewPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  // A relinked clip keeps its path; its URL changes with this so the engine loads it again.
  const mediaRevision = useMediaRevision();
  // RD2.1: the frame-plan layer compositor, or the legacy flat-EDL engine (kill switch).
  const [layered] = useState(layerCompositorEnabled);
  const engineRef = useRef<WebCodecsPreviewEngine | LayerPreviewEngine | null>(null);
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const lastReportedTimeRef = useRef(0);
  // The user's play/pause intent. A Play click can arrive BEFORE the async
  // load finishes (engine.play() then no-ops on empty segments — the click
  // would be silently dropped, freezing rapid-cut montages whose load is
  // slow). We record the intent and honor it when the load completes.
  const playIntentRef = useRef(false);
  const { settings, update } = useSettings();
  const [showGrade, setShowGrade] = useState(true);
  const [previewZoom, setPreviewZoom] = useState<PreviewZoom>('fit');
  const loopRef = useRef(settings.loopByDefault);
  loopRef.current = settings.loopByDefault;
  const durationRef = useRef(0);
  // Mute is a separate preference from level so un-muting restores the level the
  // user had, rather than jumping to unity — collapsed to one gain here.
  const monitorGain = settings.previewMuted ? 0 : settings.previewVolume;

  const { isFullscreen, toggleFullscreen, exitFullscreen } = useMonitorFullscreen(previewRef);

  // Held while their elements are the same objects: the editor copies both arrays into every
  // project it hands up, so one edit arrived here twice (new timeline, then new-but-equal
  // arrays) and reloaded the monitor's project twice.
  const assets = useStableItems(assetsProp);
  const transcript = useStableItems(transcriptProp);
  const assetById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  // `resolution` is the project frame the canvas composites into, and coverage is a relation
  // between the stacked clips and that frame (ADR 0170).
  // The layer compositor draws every timeline; only the legacy engine needs the gate.
  const eligible = layered || canvasPreviewEligible(editor.state.timeline, assetById, resolution);
  const segments = useMemo(
    () => (eligible && !layered ? pictureSegments(editor.state.timeline, assetById) : []),
    [eligible, layered, editor.state.timeline, assetById],
  );

  // --- On-canvas transform (revamp Phase 3) ---------------------------------
  // The handles act on the picture clip CURRENTLY SHOWN, so they can only appear
  // when the selected clip is that one — a box framing a clip the monitor is not
  // displaying would point at nothing.
  //
  // Read from `editor.state.playhead` (the reducer's committed position), NOT the
  // live clock: the clock deliberately bypasses React so the canvas owner is not
  // re-rendered every display frame, and subscribing here would undo that. The
  // committed playhead is stale only DURING playback, which is exactly when nobody
  // is dragging handles; any discrete seek updates it.
  // A live bounding-box drag on the selected picture: its base transform as the release will
  // store it. Previewed through the compositor (below), never as a CSS transform.
  const [transformOverride, setTransformOverride] = useState<PictureBaseTransform | null>(null);
  // A live bounding-box or end-handle drag on the selected shape: what the release will store.
  const [liveShape, setLiveShape] = useState<{
    readonly clipId: string;
    readonly edit: ShapeCommit;
  } | null>(null);
  // The frame plan at the committed playhead: which pictures are drawn, and where the selected
  // one's box is (the same computation the compositor draws from).
  const monitorPlan = useMemo(
    () => framePlanAt(editor.state.timeline, assets, editor.state.playhead, resolution),
    [editor.state.timeline, assets, resolution, editor.state.playhead],
  );
  // Every picture clip the frame plan draws now, back to front (not under-layers).
  const drawnPictures = useMemo(
    () => (layered ? drawnPictureClips(monitorPlan, editor.state.timeline) : null),
    [layered, monitorPlan, editor.state.timeline],
  );
  const shownPicture = useMemo(() => {
    // The front-most picture: what a click on the monitor selects.
    if (drawnPictures !== null) return drawnPictures[drawnPictures.length - 1] ?? null;
    const at = editor.state.playhead;
    return (
      segments.find((seg) => seg.clip !== null && seg.start <= at && at < seg.end)?.clip ?? null
    );
  }, [drawnPictures, segments, editor.state.playhead]);
  // The clip the handles and mask tools act on: the selected one among the drawn pictures, even
  // when another picture covers it (a clip under a cut-out or a track matte source still needs
  // its masks drawn).
  const selectedPicture =
    drawnPictures !== null
      ? selectedDrawnPicture(drawnPictures, editor.state.selectedIds)
      : shownPicture && editor.state.selectedIds.includes(shownPicture.id)
        ? shownPicture
        : null;
  const transformSelected = selectedPicture !== null;
  // MK4.1 (RD2.1 flag): with the Inspector's mask panel open for the selected picture, the
  // monitor edits its masks instead of its transform.
  const [maskToolsOn] = useState(maskToolsEnabled);
  const maskTools = useMaskTools();
  const clipMaskEditing =
    maskToolsOn && selectedPicture !== null && maskTools.panelClipId === selectedPicture.id;
  // MK9.1: an adjustment lane's Mask tab puts the monitor tools in FRAME space for the lane. The
  // lane is handed over as its clip-shaped stand-in, so the same tools draw it.
  const laneOwner = useMemo(() => {
    const laneId = maskTools.panelClipId;
    if (!maskToolsOn || clipMaskEditing || laneId === null) return null;
    for (const track of editor.state.timeline.tracks) {
      const layer = track.effectLayers?.find((candidate) => candidate.id === laneId);
      if (layer !== undefined) return effectLayerMaskOwner(layer);
    }
    return null;
  }, [maskToolsOn, clipMaskEditing, maskTools.panelClipId, editor.state.timeline]);
  const maskEditing = clipMaskEditing || laneOwner !== null;
  // Click away to deselect. With a picture under the playhead the full-frame select-hit catches
  // the click and resolves it to that picture; with none (text over black, or the surround
  // outside the frame) nothing did, and the bounding box stayed up. Both the press and the click
  // must be on empty surface: a handle dragged out past the box ends its click on the stage.
  const backdropPressRef = useRef(false);
  const onStagePointerDown = (event: ReactPointerEvent): void => {
    backdropPressRef.current = isMonitorBackdrop(event.target);
  };
  const onStageClick = (event: ReactMouseEvent): void => {
    const pressedBackdrop = backdropPressRef.current;
    backdropPressRef.current = false;
    if (!pressedBackdrop || !isMonitorBackdrop(event.target)) return;
    // The mask tools own clicks on the frame while they are drawing.
    if (maskEditing || editor.state.selectedIds.length === 0) return;
    editor.select(null);
  };
  const [stageHost, setStageHost] = useState<HTMLDivElement | null>(null);
  // The bounding box's chrome layer over the frame (see TransformChrome).
  const [chromeHost, setChromeHost] = useState<HTMLElement | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  // The frame's layout width, for the mask tools' zoom. Measured when mask editing starts and on
  // resize, never while rendering: this component re-renders on every pointer move of a mask
  // drag (it follows the live geometry), and reading `offsetWidth` in render forced a style and
  // layout of the whole editor inside each move - the pattern MK4.6 took out of MaskCanvasTools.
  const [frameWidth, setFrameWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!maskEditing || frame === null) return undefined;
    const measure = (): void => setFrameWidth(frame.offsetWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [maskEditing]);
  const liveMask = useMemo((): LiveMaskPreview | null => {
    if (!maskEditing) return null;
    if (maskTools.live !== null) return maskTools.live;
    return maskTools.liveScalars;
  }, [maskEditing, maskTools.live, maskTools.liveScalars]);
  // Every clip's keyframes by id: a text overlay's or a shape's transform places it.
  const keyframesById = useMemo(
    () =>
      new Map(
        editor.state.timeline.tracks.flatMap((track) =>
          track.clips.map((clip) => [clip.id, clip.keyframes] as const),
        ),
      ),
    [editor.state.timeline],
  );
  // What the monitor draws while a mask or a bounding-box drag is live; the committed timeline
  // otherwise. A transform drag is expressed exactly as its commit will store it (time-0 base
  // keyframes), so the picture under the hand is the picture the release keeps.
  const previewTimeline = useMemo(() => {
    const masked =
      liveMask === null
        ? editor.state.timeline
        : timelineWithLiveMask(editor.state.timeline, liveMask);
    let live = masked;
    if (transformOverride !== null && selectedPicture !== null) {
      live = timelineWithClipKeyframes(
        live,
        selectedPicture.id,
        keyframesWithBase(
          selectedPicture.keyframes,
          pictureTransformWrite(selectedPicture, transformOverride),
        ),
      );
    }
    if (liveShape !== null) {
      const { clipId, edit } = liveShape;
      if (edit.params !== undefined) {
        live = timelineWithEffectParams(live, clipId, SHAPE_EFFECT_TYPE, edit.params);
      }
      if (edit.transform !== undefined) {
        const keyframes = keyframesById.get(clipId) ?? [];
        live = timelineWithClipKeyframes(
          live,
          clipId,
          keyframesWithBase(keyframes, pictureTransformWrite({ keyframes }, edit.transform)),
        );
      }
    }
    return live;
  }, [
    editor.state.timeline,
    liveMask,
    transformOverride,
    selectedPicture,
    liveShape,
    keyframesById,
  ]);
  const livePreviewing = liveMask !== null || transformOverride !== null || liveShape !== null;
  // MK3.3: the mask view switch appears only while the selected picture carries an enabled mask.
  const maskViewClipId =
    selectedPicture !== null && (selectedPicture.masks ?? []).some((mask) => mask.enabled)
      ? selectedPicture.id
      : null;
  const pictureBase = useMemo(
    () => pictureBaseOf(selectedPicture?.keyframes ?? []),
    [selectedPicture],
  );
  // The selected picture's box: where the frame plan draws it. Before the media is probed the
  // plan cannot place it, and the box frames the picture fitted to the frame, from the stored
  // transform alone (what a probed picture of the frame's own aspect would be).
  const pictureBox = useMemo((): Box | null => {
    if (selectedPicture === null) return null;
    const placed = pictureBoxAt(monitorPlan, selectedPicture.id);
    if (placed !== null) return placed;
    return {
      cx: resolution.width / 2 + pictureBase.x,
      cy: resolution.height / 2 + pictureBase.y,
      width: resolution.width * pictureBase.scale * pictureBase.scaleX,
      height: resolution.height * pictureBase.scale * pictureBase.scaleY,
      rotation: pictureBase.rotation,
    };
  }, [selectedPicture, monitorPlan, pictureBase, resolution.width, resolution.height]);
  const commitPictureTransform = (next: PictureBaseTransform): void => {
    if (!selectedPicture) return;
    const patch = setClipTransformPatch(
      editor.state.timeline,
      selectedPicture.id,
      pictureTransformWrite(selectedPicture, next),
    );
    if (patch) editor.applyPatch(patch);
  };

  // --- A sticker or shape dropped on the picture (plan/elements EL11, 02 §3) ------------------
  // The stage is the drop zone — the picture and the letterbox around it — so a drop in the black
  // beside a 9:16 picture still lands, on the picture's nearest edge. Where it lands is measured
  // against the frame's own box: the picture itself, after any zoom or pan. The legacy engine
  // (kill switch) is not a drop target: it previews one picture layer, and a drop there could not
  // be shown as placed.
  const takesElementDrops = layered && onDropElement !== undefined;
  const [elementDropOver, setElementDropOver] = useState(false);
  // Enters minus leaves: crossing the frame, the handles or a caption fires a leave on what the
  // pointer left, and a plain flag would flicker the ring off while it is still over the monitor.
  const elementDropDepth = useRef(0);
  // Only the types are readable before the drop; the tile names its kind among them.
  const carriesDroppable = (event: React.DragEvent<HTMLDivElement>): boolean =>
    dragCarriesElementKind(event.dataTransfer.types, MONITOR_DROP_KINDS);
  const onStageDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!carriesDroppable(event)) return;
    event.preventDefault();
    elementDropDepth.current += 1;
    setElementDropOver(true);
  };
  const onStageDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!carriesDroppable(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setElementDropOver(true);
  };
  const onStageDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!carriesDroppable(event)) return;
    elementDropDepth.current = Math.max(0, elementDropDepth.current - 1);
    if (elementDropDepth.current === 0) setElementDropOver(false);
  };
  const onStageDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    elementDropDepth.current = 0;
    setElementDropOver(false);
    const item = decodeElementDrag(event.dataTransfer.getData(ELEMENT_DND_TYPE));
    const frame = frameRef.current;
    if (item === null || item.kind === 'stock' || onDropElement === undefined || frame === null) {
      return;
    }
    event.preventDefault();
    const point = clientPointToFrame(
      { x: event.clientX, y: event.clientY },
      frame.getBoundingClientRect(),
    );
    if (point === null) return;
    log.action('element dropped on the monitor', { kind: item.kind, x: point.x, y: point.y });
    onDropElement(item, point);
  };

  const edl: EngineSegment[] = useMemo(
    () =>
      segments.map((seg): EngineSegment => {
        // A missing asset (removed from the bin, reference gone stale) plays
        // as a gap rather than erroring the whole engine — the same
        // graceful-degradation posture as the asset-less clip case below.
        const asset = seg.clip ? assetById.get(seg.clip.assetId) : undefined;
        if (!seg.clip || !asset) {
          return { projectStart: seg.start, projectEnd: seg.end, sourceStart: 0, sourceEnd: 0 };
        }
        const kind = assetKind(asset) === 'image' ? ('image' as const) : ('video' as const);
        const base = clipCompositing(seg.clip, asset.media);
        // A live canvas drag previews by overriding this clip's BASE keyframes —
        // the compositor draws from keyframes, not from a CSS transform the way the
        // retired DOM player did. Expressed exactly as `setClipTransformPatch` will
        // commit it, so the picture does not jump on release. Changing this changes
        // `compositingSignature`, which the existing in-place refresh effect turns
        // into an `applyCompositing` call — no decoder reload for a drag.
        const dragged =
          transformOverride !== null && seg.clip.id === selectedPicture?.id
            ? {
                ...base,
                keyframes: keyframesWithBase(
                  base.keyframes,
                  pictureTransformWrite(seg.clip, transformOverride),
                ),
              }
            : base;
        const compositing = showGrade ? dragged : { ...dragged, grade: IDENTITY_GRADE };
        return {
          projectStart: seg.start,
          projectEnd: seg.end,
          sourceId: seg.clip.assetId,
          url: previewMediaSrc(asset),
          kind,
          // The SEGMENT's source range, not the clip's. They differ only when a
          // clip in front covers part of this one and splits it in two (ADR 0169);
          // the engine maps source time from the segment's `projectStart`, so the
          // second half must start where it actually resumes.
          sourceStart: seg.sourceStart,
          sourceEnd: seg.sourceEnd,
          // Transform/crop/grade/blend for the canvas pass (P3a). Refreshed in
          // place by the compositing effect below so an edit doesn't reload the
          // decoder (which the media-identity-keyed mount effect guards against).
          // Export parity: the render compiler defers transitions on stills
          // ("a still has no motion to transition"), so the preview skips them
          // on image segments too.
          compositing:
            kind === 'image' && compositing.transition !== null
              ? { ...compositing, transition: null }
              : compositing,
        };
      }),
    // `mediaRevision`: `previewMediaSrc` reads it, so a relinked clip gets a new url.
    [segments, assetById, showGrade, mediaRevision],
  );

  const isGraded = useMemo(
    () =>
      segments.some(
        (segment) =>
          segment.clip !== null &&
          colorGradeCssFilter(clipCompositing(segment.clip).grade) !== 'none',
      ),
    [segments],
  );

  // A stable signature of the EDL's media identity — the mount effect below
  // reloads the engine only when THIS changes, not on every unrelated patch
  // (undo/redo, an edit to a different clip) that changes `editor` identity.
  const edlSignature = useMemo(
    () =>
      JSON.stringify(
        edl.map((s) => [
          s.projectStart,
          s.projectEnd,
          s.sourceId,
          s.url,
          s.sourceStart,
          s.sourceEnd,
        ]),
      ),
    [edl],
  );

  // A signature of just the compositing (transform/crop/grade/blend) of every
  // segment — changes when the user tweaks a grade/transform but the media EDL
  // is unchanged. Drives an in-place refresh (below) that does NOT reload the
  // decoder, so adjusting a grade slider doesn't re-demux/re-decode the media.
  const compositingSignature = useMemo(
    () => JSON.stringify(edl.map((s) => s.compositing ?? null)),
    [edl],
  );

  // Text/caption overlays composited on top of the picture (P3b). Independent
  // of the media EDL — an overlay spans cuts/gaps freely and never touches the
  // decoder — so it's pushed via setOverlays and refreshed on its own signature.
  const overlays = useMemo(
    () => (eligible ? overlayClips(editor.state.timeline, assetById) : []),
    [eligible, editor.state.timeline, assetById],
  );
  const activeOverlays = useMemo(
    () =>
      overlays.filter(
        (overlay) => overlay.start <= editor.state.playhead && editor.state.playhead < overlay.end,
      ),
    [editor.state.playhead, overlays],
  );
  const selectedOverlay =
    [...activeOverlays]
      .reverse()
      .find((overlay) => editor.state.selectedIds.includes(overlay.id)) ?? null;
  // A selected text object moves from the canvas painter into the DOM editor.
  // Excluding it here prevents doubled glyphs while preserving pixel-identical
  // canvas rendering for every object that is not being manipulated.
  const domOverlayIds = useMemo(() => domDrawnOverlayIds(overlays), [overlays]);
  const hiddenOverlayIds = useMemo(
    () => new Set(selectedOverlay ? [...domOverlayIds, selectedOverlay.id] : domOverlayIds),
    [domOverlayIds, selectedOverlay?.id],
  );
  const canvasOverlays = useMemo(
    () => overlays.filter((overlay) => !hiddenOverlayIds.has(overlay.id)),
    [overlays, hiddenOverlayIds],
  );
  const overlaySignature = useMemo(() => JSON.stringify(canvasOverlays), [canvasOverlays]);

  /** One on-canvas text overlay edit as ONE patch: its params, its transform, or both. */
  const commitTextEdit = (clipId: string, edit: TextOverlayCommit): void => {
    const timeline = editor.state.timeline;
    const patch = combinePatches(
      edit.params === undefined ? null : setTextParamsPatch(timeline, clipId, edit.params),
      edit.transform === undefined
        ? null
        : setClipTransformPatch(
            timeline,
            clipId,
            pictureTransformWrite({ keyframes: keyframesById.get(clipId) ?? [] }, edit.transform),
          ),
    );
    if (patch) editor.applyPatch(patch);
  };

  // Shapes at the playhead (plan/elements EL4a), back to front so the front one's hit target is
  // on top. The engine draws them into the canvas; here they only need selecting and handles.
  const activeShapes = useMemo(() => {
    const at = editor.state.playhead;
    return [...editor.state.timeline.tracks]
      .reverse()
      .filter((track) => track.hidden !== true)
      .flatMap((track) =>
        track.clips.filter(
          (clip) => clip.start <= at && at < clip.end && shapeClipParams(clip) !== null,
        ),
      );
  }, [editor.state.timeline, editor.state.playhead]);
  const selectedShape =
    [...activeShapes].reverse().find((clip) => editor.state.selectedIds.includes(clip.id)) ?? null;
  /** One shape gesture as ONE patch: its params (box or ends), its turn, or both. */
  const commitShapeEdit = (clipId: string, edit: ShapeCommit): void => {
    const timeline = editor.state.timeline;
    const changes = edit.params;
    const segment = changes !== undefined && ('x1' in changes || 'x2' in changes);
    const keyframes = keyframesById.get(clipId) ?? [];
    const patch = combinePatches(
      changes === undefined
        ? null
        : setShapeParamsPatch(timeline, clipId, changes, segment ? 'ends' : 'box'),
      edit.transform === undefined
        ? null
        : setClipTransformPatch(
            timeline,
            clipId,
            pictureTransformWrite({ keyframes }, edit.transform),
          ),
    );
    if (patch) editor.applyPatch(patch);
  };

  // Effect layers (schema v13, ADR 0088), in APPLY order. The order comes from the
  // shared selector rather than being re-derived here — it is the same rule the
  // export engine walks, and two orders would make a stacked effect look different
  // in preview than in the file.
  const effectLayers = useMemo(
    () => effectLayersInApplyOrder(editor.state.timeline),
    [editor.state.timeline],
  );
  const effectSignature = useMemo(() => JSON.stringify(effectLayers), [effectLayers]);

  // Caption clips: rendered as a DOM `CaptionOverlay` on top of the canvas —
  // excluded from the canvas overlay compositor above. Text comes from the
  // SHARED `resolveCaptionCue` (ADR 0071): the clip's own cue when it has one,
  // otherwise derived from the transcript by overlap. No local derivation here —
  // that is exactly how the preview and the export used to disagree.
  const captionClips = useMemo(() => {
    if (!eligible) return [];
    const words = transcript ?? [];
    const clips: {
      clipId: string;
      start: number;
      end: number;
      style: (typeof editor.state.timeline.tracks)[number]['clips'][number]['captionStyle'];
      trackStyle: (typeof editor.state.timeline.tracks)[number]['captionStyle'];
      lines: readonly (readonly TranscriptWord[])[];
      text: string;
      drawn: boolean;
    }[] = [];
    // Layer compositor: captions burn into the frame when the monitor shows them. With the
    // engine reachable (desktop), styled captions are drawn in the frame too — the export's own
    // raster, above the effect lanes — and this DOM layer keeps only their editing handles.
    // Without it (plain browser), the DOM layer still draws them.
    if (layered && !settings.previewBurnCaptions) return [];
    const compositorDrawsStyled = layered && resolveTextRasterSource() !== null;
    for (const track of editor.state.timeline.tracks) {
      if (track.hidden) continue;
      for (const clip of track.clips) {
        if (clipKind(clip, track, assetById) !== 'caption') continue;
        if (layered && clip.captionStyle === undefined && track.captionStyle === undefined)
          continue;
        const cue = resolveCaptionCue(clip, words);
        if (cue.lines.every((line) => line.length === 0)) continue;
        clips.push({
          clipId: clip.id,
          start: clip.start,
          end: clip.end,
          style: clip.captionStyle,
          trackStyle: track.captionStyle,
          lines: cue.lines,
          text: cue.text,
          drawn: !compositorDrawsStyled,
        });
      }
    }
    return clips;
  }, [
    eligible,
    layered,
    settings.previewBurnCaptions,
    editor.state.timeline,
    assetById,
    transcript,
  ]);

  // Canvas buffer dimensions: the project aspect (so non-16:9 projects aren't
  // distorted and letterboxing matches export), scaled so the long edge is at
  // most CANVAS_MAX_EDGE.
  const { canvasWidth, canvasHeight } = useMemo(() => {
    const scale = Math.min(1, CANVAS_MAX_EDGE / Math.max(resolution.width, resolution.height));
    return {
      canvasWidth: Math.max(1, Math.round(resolution.width * scale)),
      canvasHeight: Math.max(1, Math.round(resolution.height * scale)),
    };
  }, [resolution.width, resolution.height]);

  // Project time is authoritative even while media is still loading or when a
  // source fails and is represented as a gap. Basing transport duration on the
  // decoder made an unavailable source collapse every seek back to zero.
  // The layer compositor builds no EDL, so its transport length is the timeline's own end (the
  // engine's `durationSeconds`): an EDL-derived 0 clamped every transport step to the start.
  const durationSec = useMemo(
    () =>
      layered
        ? editor.state.timeline.tracks.reduce(
            (end, track) => track.clips.reduce((clipEnd, clip) => Math.max(clipEnd, clip.end), end),
            0,
          )
        : edl.reduce((duration, segment) => Math.max(duration, segment.projectEnd), 0),
    [layered, edl, editor.state.timeline],
  );
  durationRef.current = durationSec;
  const [error, setError] = useState<string | null>(null);
  const [previewReduced, setPreviewReduced] = useState(false);
  const [textApproximate, setTextApproximate] = useState(false);
  const [maskRefusal, setMaskRefusal] = useState<MaskPreviewRefusal | null>(null);
  /** BR5.1: a presented clip's background removal holds no frame for this moment. */
  const [matteProcessing, setMatteProcessing] = useState(false);
  const [maskView, setMaskView] = useState<MaskDebugView>('off');
  // The review list switches the monitor to Overlay when the editor opens a flagged moment
  // (BR6.5): a flagged moment is about WHAT was removed, which only Overlay shows.
  useEffect(() => {
    const requested = maskTools.requestedMaskView;
    if (requested !== null && isMaskDebugView(requested)) setMaskView(requested);
  }, [maskTools.requestedMaskView]);

  // ONE persistent engine per mounted canvas. An EDL change streams through
  // engine.loadSegments below, which is INCREMENTAL (already-loaded sources,
  // decoder sessions, and decoded audio are reused; only new media loads) —
  // disposing/recreating the engine per edit used to re-fetch, re-demux, and
  // re-decode the audio of EVERY source on real desktop-sized projects, a
  // multi-second freeze after every cut/trim.
  const hasSegments = layered
    ? editor.state.timeline.tracks.some((track) => track.clips.length > 0)
    : edl.length > 0;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasSegments) return;
    if (!webCodecsRuntimeAvailable()) {
      setError(
        previewFailureMessage('WebCodecs preview is unavailable in this browser.', isDesktop()),
      );
      editorRef.current.setPlaying(false);
      return;
    }

    let engine: WebCodecsPreviewEngine | LayerPreviewEngine;
    try {
      const callbacks: PreviewEngineCallbacks = {
        onDurationChange: (duration) => {
          durationRef.current = duration;
        },
        onTimeUpdate: (timeSec) => {
          lastReportedTimeRef.current = timeSec;
          // The external playhead clock updates only its tiny subscribers. Do
          // not put live time in this component's React state: re-rendering the
          // canvas owner every display frame caused avoidable commit/paint work
          // around the imperative compositor.
          editorRef.current.seekTransient(timeSec);
        },
        onPlayingChange: (isPlaying) => {
          // Playback stopping (end of timeline, pause, tab-hidden) ends the
          // shared transport intent so every transport surface and the audio
          // mixer stop together. Engine playback is never a second authority.
          if (!isPlaying) {
            const currentEngine = engineRef.current;
            const ended =
              durationRef.current > 0 &&
              (currentEngine?.currentTimeSec ?? 0) >= durationRef.current - 1 / Math.max(1, fps);
            if (loopRef.current && ended && editorRef.current.state.playing && currentEngine) {
              void currentEngine.seek(0).then(() => currentEngine.play());
              return;
            }
            playIntentRef.current = false;
            const latestEditor = editorRef.current;
            if (latestEditor.state.playing) latestEditor.setPlaying(false);
          }
        },
        onRenderScaleChange: (scale) => setPreviewReduced(scale < 1),
        onTextApproximateChange: setTextApproximate,
        onMaskRefusalChange: setMaskRefusal,
        onMatteProcessingChange: setMatteProcessing,
        onError: (message) => {
          log.error('webcodecs preview engine error', { message });
          setError(previewFailureMessage(message, isDesktop()));
          // A fatal decoder error is shown in place. Switching to a renderer
          // with different effects semantics would make the monitor misleading.
          editorRef.current.setPlaying(false);
        },
      };
      engine = layered
        ? new LayerPreviewEngine(canvas, callbacks)
        : new WebCodecsPreviewEngine(canvas, callbacks, resolution);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'WebCodecs preview failed to start.';
      log.error('webcodecs preview failed to start', { message });
      setError(previewFailureMessage(message, isDesktop()));
      editorRef.current.setPlaying(false);
      return;
    }
    engineRef.current = engine;
    // Debug/e2e hook: exposes the live engine so the jitter/perf spec can read
    // debugStats(). Harmless in production (just a reference); mirrors the
    // spike harness's window hook.
    (window as unknown as { __fpPreviewEngine?: typeof engine }).__fpPreviewEngine = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
      // Release the debug hook too: it is a GC root, so leaving it set keeps the
      // disposed engine — and every decoded AudioBuffer still referenced by it —
      // alive until some later engine happens to overwrite the slot.
      const debugHost = window as unknown as { __fpPreviewEngine?: typeof engine };
      if (debugHost.__fpPreviewEngine === engine) delete debugHost.__fpPreviewEngine;
    };
    // Keyed on hasSegments only: the engine outlives every EDL/patch change
    // (loadSegments below is the update path) and is torn down only when the
    // timeline empties or the component unmounts. (The repo's lint baseline
    // has no react-hooks plugin, so this is documented rather than
    // suppressed.)
  }, [hasSegments]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || edl.length === 0 || !(engine instanceof WebCodecsPreviewEngine)) return;
    // Overlays are drawn on top of whatever the load's seek presents, so set
    // them BEFORE loadSegments' seek fires. Effects post-process that same
    // composite, so they go in at the same point for the same reason.
    engine.setOverlays(canvasOverlays);
    engine.setEffectLayers(effectLayers);
    void engine.loadSegments(edl).then(() => {
      if (engine.isPlaying || engine.isStarting) return;
      // Honor a Play pressed during the load (its engine.play() no-op'd on the
      // not-yet-loaded segments). Otherwise present the current playhead. Both
      // paths avoid the seek-vs-play race that used to freeze rapid-cut
      // montages, whose many-segment load is slow enough to lose it reliably.
      if (playIntentRef.current) {
        void engine.play();
      } else {
        void engine.seek(editor.getPlayhead());
      }
    });
    // Keyed on the EDL's media identity only (edlSignature) — `edl`/`editor`
    // identity churns on every patch (undo/redo, unrelated edits) and would
    // otherwise reload media mid-playback for no reason.
  }, [edlSignature, hasSegments]);

  // The editor transport is the single authority (keyboard, toolbar, monitor
  // button, tab-hidden stop). The engine follows it; a Play requested during
  // async media loading is retained and honored by loadSegments above.
  useEffect(() => {
    playIntentRef.current = editor.state.playing;
    const engine = engineRef.current;
    if (!engine) return;
    if (editor.state.playing) {
      void engine.play();
    } else {
      engine.pause();
    }
  }, [editor.state.playing, hasSegments]);

  // Refresh compositing in place when a grade/transform/crop/blend edit lands
  // (same media EDL). Keyed on the compositing signature only — never reloads
  // the decoder. The (re)mount effect below seeds the last-applied signature
  // because `loadSegments` already applied the current compositing, so the
  // apply-effect no-ops on mount and only fires on a genuine later change
  // (including a revert back to the mount baseline). Declaration order matters:
  // on a media reload both effects run and this one must seed the ref first.
  const appliedSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    appliedSignatureRef.current = compositingSignature;
  }, [edlSignature]);
  useEffect(() => {
    if (appliedSignatureRef.current === compositingSignature) return;
    const engine = engineRef.current;
    if (engine instanceof WebCodecsPreviewEngine) engine.applyCompositing(edl);
    appliedSignatureRef.current = compositingSignature;
  }, [compositingSignature, edl]);

  // Refresh overlays in place when a text/caption edit lands (add, retext,
  // reposition, restyle). Same seed-on-mount pattern as compositing: the mount
  // effect already called setOverlays, so this fires only on a genuine later
  // change and never reloads the decoder.
  const appliedOverlaySignatureRef = useRef<string | null>(null);
  useEffect(() => {
    appliedOverlaySignatureRef.current = overlaySignature;
  }, [edlSignature]);
  useEffect(() => {
    if (appliedOverlaySignatureRef.current === overlaySignature) return;
    const engine = engineRef.current;
    if (engine instanceof WebCodecsPreviewEngine) engine.setOverlays(canvasOverlays);
    appliedOverlaySignatureRef.current = overlaySignature;
  }, [overlaySignature, canvasOverlays]);

  // Same signature-guarded pattern for effect layers: adding, moving, trimming,
  // retuning or bypassing one re-presents the current frame WITHOUT reloading a
  // decoder, which is what makes "the preview updates immediately while you
  // adjust" true rather than aspirational.
  const appliedEffectSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    appliedEffectSignatureRef.current = effectSignature;
  }, [edlSignature]);
  useEffect(() => {
    if (appliedEffectSignatureRef.current === effectSignature) return;
    const engine = engineRef.current;
    if (engine instanceof WebCodecsPreviewEngine) engine.setEffectLayers(effectLayers);
    appliedEffectSignatureRef.current = effectSignature;
  }, [effectSignature, effectLayers]);

  // Orientation change (project resolution) — the canvas buffer resizes via the
  // width/height attributes below (which clears it); tell the engine the new
  // resolution so the H4 transform math + letterbox aspect update and the frame
  // is re-presented. Skips the mount (the constructor already has it).
  const seededResolutionRef = useRef(false);
  useEffect(() => {
    if (!seededResolutionRef.current) {
      seededResolutionRef.current = true;
      return;
    }
    const engine = engineRef.current;
    if (engine instanceof WebCodecsPreviewEngine) engine.setResolution(resolution);
  }, [resolution.width, resolution.height]);

  // Layer compositor: the whole timeline goes to the engine, which re-plans every frame. Loading
  // is incremental (sources persist across edits), so an edit only re-presents.
  const mediaUrls = useMemo(() => {
    const urls = new Map<string, string>();
    for (const asset of assets) urls.set(asset.id, previewMediaSrc(asset));
    return urls;
  }, [assets, mediaRevision]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!layered || !(engine instanceof LayerPreviewEngine)) return;
    engine.setMaskView(maskView, maskViewClipId);
  }, [layered, maskView, maskViewClipId]);
  // A mask drag re-composites at pointer rate, but each present decodes and rasterises: only the
  // newest live geometry is sent, once the one in flight has been presented (latest wins), so a
  // slow raster never queues a backlog behind the hand.
  //
  // MK4.6: the raster is also deferred to the next animation frame rather than started inside the
  // effect that the pointer move just ran. Both run on the main thread, so starting a ~19 ms
  // raster synchronously with the move delays the *next* pointer event by that whole raster — the
  // first Chrome measurement showed the pointer-to-commit p95 tracking the raster p95 almost
  // exactly. Handing the frame back first lets the browser deliver queued input, and at most one
  // raster is outstanding per frame either way.
  const livePresent = useRef<{
    inFlight: boolean;
    pending: (() => Promise<void>) | null;
    frame: number | null;
  }>({
    inFlight: false,
    pending: null,
    frame: null,
  });
  useEffect(() => {
    const engine = engineRef.current;
    if (!layered || !(engine instanceof LayerPreviewEngine) || !livePreviewing) return;
    const requested = performance.now();
    const present = (): Promise<void> =>
      engine
        .setProject({
          timeline: previewTimeline,
          assets,
          mediaUrls,
          projectResolution: resolution,
          canvasSize: { width: canvasWidth, height: canvasHeight },
          projectFps: fps,
          ...(transcript ? { transcript } : {}),
          hiddenOverlayIds,
          burnCaptions: settings.previewBurnCaptions,
        })
        .then(() => maskToolTelemetry.record('composite', performance.now() - requested));
    const slot = livePresent.current;
    const drain = (): void => {
      const next = slot.pending;
      slot.pending = null;
      if (next === null) {
        slot.inFlight = false;
        return;
      }
      void next().finally(drain);
    };
    if (slot.inFlight) {
      slot.pending = present;
      return;
    }
    slot.inFlight = true;
    if (slot.frame !== null) cancelAnimationFrame(slot.frame);
    slot.frame = requestAnimationFrame(() => {
      slot.frame = null;
      void present().finally(drain);
    });
    // Keyed on the live preview only: committed timelines go through the effect below.
  }, [previewTimeline]);
  useEffect(() => {
    const engine = engineRef.current;
    if (!layered || !(engine instanceof LayerPreviewEngine)) return;
    if (livePreviewing) return;
    void engine
      .setProject({
        timeline: editor.state.timeline,
        assets,
        mediaUrls,
        projectResolution: resolution,
        canvasSize: { width: canvasWidth, height: canvasHeight },
        projectFps: fps,
        ...(transcript ? { transcript } : {}),
        hiddenOverlayIds,
        burnCaptions: settings.previewBurnCaptions,
      })
      .then(() => {
        if (engine.isPlaying || engine.isStarting) return;
        if (playIntentRef.current) void engine.play();
      });
  }, [
    layered,
    hasSegments,
    editor.state.timeline,
    livePreviewing,
    assets,
    mediaUrls,
    resolution.width,
    resolution.height,
    canvasWidth,
    canvasHeight,
    fps,
    transcript,
    hiddenOverlayIds,
    settings.previewBurnCaptions,
  ]);

  // External seeks (timeline ruler, "at playhead" actions) while paused: move
  // the canvas to match. Guarded against our own onTimeUpdate echo by
  // comparing against the last value THIS component reported.
  // Keyed on `hasSegments`, not the EDL: the layer compositor builds no EDL, and gating on it
  // left paused ruler/transcript seeks unseen by that engine, whose next project reload then
  // re-presented its stale time and dragged the editor playhead back to it.
  //
  // While playing, the same subscription carries the engine's own clock echo (every tick) and a
  // genuine jump (the scrub bar, a marker, "go to"); only the jump differs from what the engine
  // last reported. The layer compositor continues playback from the new time. The legacy
  // engine still ignores it, as it always has (its seek pauses).
  useEffect(() => {
    if (!hasSegments) return undefined;
    return editor.subscribePlayhead(() => {
      const engine = engineRef.current;
      // isStarting: play() is mid-startup (audio clock resuming) — isPlaying is
      // still false but a seek here would cancel the just-requested playback.
      if (!engine || engine.isStarting) return;
      if (engine.isPlaying && !(engine instanceof LayerPreviewEngine)) return;
      const projectTime = editor.getPlayhead();
      if (Math.abs(projectTime - lastReportedTimeRef.current) < 1 / Math.max(1, fps)) return;
      lastReportedTimeRef.current = projectTime;
      void engine.seek(projectTime);
    });
  }, [hasSegments, editor, fps]);

  // Monitor volume/mute (revamp Phase 2). Pushed to the engine's master gain bus,
  // which applies to sources ALREADY playing — so the control works mid-playback
  // instead of only taking effect at the next seek. Safe before any media has
  // loaded: the engine retains the value until its audio bus exists.
  useEffect(() => {
    engineRef.current?.setVolume(monitorGain);
  }, [monitorGain, hasSegments]);

  // Solo (H0.4 J2) is monitoring state: the layered engine folds it into what it plays.
  useEffect(() => {
    const engine = engineRef.current;
    if (engine instanceof LayerPreviewEngine) engine.setSoloedTracks(soloedTrackIds);
  }, [soloedTrackIds, hasSegments]);

  // Tab-hidden pause (P4): a backgrounded tab throttles rAF and gains nothing
  // from decoding ahead, so pause playback when the document is hidden (the
  // pump only runs while playing, so this also stops decode). The user resumes
  // explicitly on return — we don't auto-resume.
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.hidden && engineRef.current?.isPlaying) {
        engineRef.current.pause();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  return (
    <section
      className="preview"
      aria-label="preview"
      data-preview-engine="webcodecs"
      ref={previewRef}
    >
      {isFullscreen && <FullscreenEscHint />}
      {/* The layer compositor plays every clip's sound itself, on the clock the picture follows,
          with the export's mix (`preview/audio/program-audio.ts`). The flat-EDL engine only plays
          footage, so audio clips there ride the hidden element mixer. Either way the monitor
          volume governs everything you hear. */}
      {layered ? null : (
        <PreviewAudioMixer
          editor={editor}
          assets={assets}
          soloedTrackIds={soloedTrackIds}
          monitorVolume={monitorGain}
        />
      )}
      <div
        className="preview-stage"
        ref={setStageHost}
        data-monitor-backdrop=""
        onPointerDown={onStagePointerDown}
        onClick={onStageClick}
        {...(takesElementDrops
          ? {
              onDragEnter: onStageDragEnter,
              onDragOver: onStageDragOver,
              onDragLeave: onStageDragLeave,
              onDrop: onStageDrop,
            }
          : {})}
      >
        <TransformChromeContext.Provider value={chromeHost}>
          <div
            className={`preview-frame${elementDropOver ? ' is-element-drop' : ''}`}
            ref={frameRef}
            data-monitor-backdrop=""
            style={{
              ['--aspect' as string]: String(aspect),
              transform:
                maskEditing && maskTools.zoom !== 'fit'
                  ? `translate(${maskTools.pan.x}px, ${maskTools.pan.y}px) scale(${maskTools.frameScale})`
                  : previewZoom === 'fit'
                    ? undefined
                    : `scale(${Number(previewZoom) / 100})`,
            }}
          >
            <div className="webcodecs-preview" data-monitor-backdrop="">
              <canvas
                ref={canvasRef}
                data-monitor-backdrop=""
                // The layer compositor sizes its canvas when it presents. Assigning `width` or
                // `height` clears a canvas even to the same value, and a React commit landing
                // after a presented frame blanked it (CI oracle: first read of a case).
                {...(layered ? {} : { width: canvasWidth, height: canvasHeight })}
                className="webcodecs-preview-canvas"
                aria-label="preview"
                role="img"
              />
              <WebCodecsCaptionLayer
                editor={editor}
                fps={fps}
                captionClips={captionClips}
                transcript={transcript ?? []}
              />
              {(previewReduced || textApproximate || maskRefusal !== null || matteProcessing) &&
                !error && (
                  <div
                    className="webcodecs-preview-reduced"
                    role="status"
                    title={maskRefusal?.message}
                  >
                    {[
                      previewReduced ? 'Preview reduced' : null,
                      textApproximate ? 'Preview text approximate' : null,
                      matteProcessing ? 'Background not removed at this moment' : null,
                      maskRefusal === null
                        ? null
                        : maskRefusal.task !== null
                          ? 'Mask not previewed yet'
                          : 'Mask not drawn: fix the mask to preview or export it',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
              {error && (
                <div className="webcodecs-preview-error" role="alert">
                  {error}
                </div>
              )}
            </div>
            {/* On-canvas transform (revamp Phase 3). This monitor had NO canvas
              manipulation at all — select-hit and transform box lived on the
              retired `PreviewPlayer`, so when WebCodecs became the sole engine the
              affordance silently left the product. The coordinate math is
              unchanged from there: the canvas buffer carries the project aspect and
              fills `.preview-frame`, so the frame rect IS the project canvas area
              and a percent-based box needs no measuring. */}
            {/* Click the picture to select the clip that made it — the route into the
              handles for a user who has not touched the timeline. Keyed off the
              SHOWN clip, not the selected one: once selected, the transform box
              takes over this area and a hit-target behind it would fight it. */}
            {shownPicture && !transformSelected && (
              <button
                type="button"
                className="preview-select-hit"
                aria-label={`select clip ${shownPicture.id} in preview`}
                onClick={() => editor.select(shownPicture.id)}
              />
            )}
            {laneOwner !== null && (
              <MaskCanvasTools
                key={`mask-tools-lane-${laneOwner.id}`}
                editor={editor}
                clip={laneOwner}
                assets={assets}
                resolution={resolution}
                chromeHost={stageHost}
                owner="effect_layer"
                {...(frameWidth !== null ? { frameWidth } : {})}
              />
            )}
            {clipMaskEditing && selectedPicture && (
              <MaskCanvasTools
                key={`mask-tools-${selectedPicture.id}`}
                editor={editor}
                clip={selectedPicture}
                assets={assets}
                resolution={resolution}
                chromeHost={stageHost}
                {...(frameWidth !== null ? { frameWidth } : {})}
              />
            )}
            {transformSelected && selectedPicture && pictureBox && !maskEditing && (
              <TransformBox
                // Keyed by clip: switching selection starts a fresh gesture rather than carrying
                // the previous clip's live box across.
                key={selectedPicture.id}
                box={pictureBox}
                resolution={resolution}
                label="Transform selected clip"
                sizeValue={{
                  now: Math.round(pictureBase.scale * 100),
                  text: `${Math.round(pictureBase.scale * 100)}%`,
                }}
                rotateLabel="Rotate clip"
                resetLabel="reset clip transform"
                snapping={settings.snapping}
                onPreview={(box, gesture) =>
                  setTransformOverride(
                    box === null
                      ? null
                      : pictureTransformAfter(pictureBase, pictureBox, box, gesture),
                  )
                }
                onCommit={(box, gesture) =>
                  commitPictureTransform(
                    pictureTransformAfter(pictureBase, pictureBox, box, gesture),
                  )
                }
                onReset={() =>
                  commitPictureTransform({
                    scale: 1,
                    scaleX: 1,
                    scaleY: 1,
                    x: 0,
                    y: 0,
                    rotation: 0,
                  })
                }
              />
            )}
            {/* Selection is a UI layer, never baked into preview pixels. The canvas
              compositor owns ordinary text; the selected object is temporarily
              represented by the shared DOM editor so timeline selection has the
              same visible, reversible manipulation path as direct selection.

              Interaction follows NLE object isolation: a single click resolves
              to the background picture, while a double-click selects the topmost
              object under the pointer. Keyboard activation selects the object
              directly because there is no keyboard equivalent of double-click. */}
            {/* Shapes: a transparent target per shape at the playhead (double-click or Enter
              selects it, like a text object), and the selected one's handles. */}
            <div className="preview-shapes" role="group" aria-label="preview shapes">
              {activeShapes.map((clip) => {
                const params = shapeClipParams(clip)!;
                const local = editor.state.playhead - clip.start;
                const now = transformAt(clip.keyframes, local);
                // By what it is, as the catalogue names it: a clip id means nothing to a listener.
                const shapeName =
                  (typeof params.shape === 'string'
                    ? shapeDescriptor(params.shape)?.name
                    : undefined) ?? 'shape';
                if (selectedShape?.id === clip.id) {
                  return (
                    <PreviewShapeEditor
                      key={clip.id}
                      clipId={clip.id}
                      name={shapeName}
                      params={params}
                      resolution={resolution}
                      transform={now}
                      baseTransform={pictureBaseOf(clip.keyframes)}
                      onCommit={(edit) => commitShapeEdit(clip.id, edit)}
                      onLive={(edit) =>
                        setLiveShape(edit === null ? null : { clipId: clip.id, edit })
                      }
                    />
                  );
                }
                const pivot = shapePivot(params);
                const hit = shapeHitRect(params, resolution.width / resolution.height);
                return (
                  <div
                    key={clip.id}
                    className="preview-shape-editor"
                    style={{
                      transformOrigin: `${pivot.x}% ${pivot.y}%`,
                      transform:
                        `translate(${(now.x / resolution.width) * 100}%, ` +
                        `${(now.y / resolution.height) * 100}%) rotate(${-now.rotation}deg) ` +
                        `scale(${now.scale * now.scaleX}, ${now.scale * now.scaleY})`,
                    }}
                  >
                    <span
                      className="preview-shape-hit"
                      style={{
                        left: `${hit.left}%`,
                        top: `${hit.top}%`,
                        width: `${hit.width}%`,
                        height: `${hit.height}%`,
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`Select ${shapeName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        editor.select(shownPicture?.id ?? null);
                      }}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        editor.select(clip.id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        editor.select(clip.id);
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="preview-overlays" aria-label="preview objects">
              {activeOverlays.map((overlay) =>
                selectedOverlay?.id === overlay.id ? (
                  <PreviewTextEditor
                    key={overlay.id}
                    params={overlay.params}
                    timeInClip={editor.state.playhead - overlay.start}
                    duration={overlay.end - overlay.start}
                    resolution={resolution}
                    keyframes={keyframesById.get(overlay.id) ?? []}
                    onCommit={(edit) => commitTextEdit(overlay.id, edit)}
                  />
                ) : (
                  <p
                    key={overlay.id}
                    className="preview-overlay-object-hit"
                    style={overlayObjectStyle(
                      overlay,
                      editor.state.playhead - overlay.start,
                      keyframesById.get(overlay.id) ?? [],
                      resolution,
                      domOverlayIds.has(overlay.id),
                    )}
                    role="button"
                    tabIndex={0}
                    aria-label={`select text overlay ${overlay.id} in preview`}
                    onClick={(event) => {
                      event.stopPropagation();
                      editor.select(shownPicture?.id ?? null);
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      editor.select(overlay.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      editor.select(overlay.id);
                    }}
                  >
                    <TextOverlayContent
                      params={overlay.params}
                      hitTarget={!domOverlayIds.has(overlay.id)}
                      at={{
                        timeInClip: editor.state.playhead - overlay.start,
                        duration: overlay.end - overlay.start,
                      }}
                    />
                  </p>
                ),
              )}
            </div>
            {settings.gridByDefault && <div className="preview-grid" aria-hidden="true" />}
            {settings.safeAreaGuidesByDefault && (
              <div className="preview-safe-area" aria-hidden="true" />
            )}
          </div>
          {/* The bounding box draws here: over the frame, unclipped and unscaled by the zoom. */}
          <TransformChromeLayer
            frameRef={frameRef}
            onHost={setChromeHost}
            watch={`${previewZoom}|${maskTools.zoom}|${maskTools.pan.x}|${maskTools.pan.y}|${maskTools.frameScale}`}
          />
        </TransformChromeContext.Provider>
      </div>
      <PreviewTransport
        editor={editor}
        durationSec={durationSec}
        fps={fps}
        {...(isFullscreen ? { onExitFullscreen: exitFullscreen } : {})}
      />
      <MonitorHeaderPortal host={headerControlsHost}>
        {layered && maskViewClipId !== null && (
          <MaskViewToggle value={maskView} onChange={setMaskView} />
        )}
        <PreviewViewControls
          resolution={resolution}
          {...(onChangeOrientation ? { onChangeOrientation } : {})}
          isGraded={isGraded}
          showGrade={showGrade}
          onToggleGrade={() => setShowGrade((visible) => !visible)}
          /* Loop is deliberately NOT passed: it lives in the transport now, with
             the rest of playback (revamp Phase 2, F3). Passing it here too would
             put two loop buttons in the same monitor. */
          showGrid={settings.gridByDefault}
          onToggleGrid={() => update({ gridByDefault: !settings.gridByDefault })}
          showSafeArea={settings.safeAreaGuidesByDefault}
          onToggleSafeArea={() =>
            update({ safeAreaGuidesByDefault: !settings.safeAreaGuidesByDefault })
          }
          zoom={previewZoom}
          onZoomChange={setPreviewZoom}
          onToggleFullscreen={toggleFullscreen}
        />
      </MonitorHeaderPortal>
    </section>
  );
}

type CaptionPreviewClip = {
  readonly clipId: string;
  readonly start: number;
  readonly end: number;
  readonly style: NonNullable<Parameters<typeof CaptionOverlay>[0]>['style'];
  readonly trackStyle: NonNullable<Parameters<typeof CaptionOverlay>[0]>['trackStyle'];
  readonly lines: readonly (readonly TranscriptWord[])[];
  readonly text: string;
  /** Whether this layer draws the caption; `false` when the compositor burns it into the frame. */
  readonly drawn: boolean;
};

/** The only React subtree that updates on each live tick. Keeping it separate
 * leaves the imperative canvas node completely outside the 60 fps React path. */
function WebCodecsCaptionLayer({
  editor,
  fps,
  captionClips,
  transcript,
}: {
  readonly editor: UseEditor;
  readonly fps: number;
  readonly captionClips: readonly CaptionPreviewClip[];
  readonly transcript: readonly TranscriptWord[];
}): JSX.Element {
  const currentTimeSec = useFramePlayhead(editor, fps);
  // Caption data changes at edit cadence, while this component renders at
  // project-frame cadence. Index once per authored change so an hour-long,
  // 7,000-cue movie does not scan all captions 30–60 times every second.
  const captionIndex = useMemo(() => buildTemporalIndex(captionClips), [captionClips]);
  const active = activeTimedItemsAt(captionIndex, currentTimeSec);
  return (
    <>
      {active.map((caption) => (
        <div key={caption.clipId} className="preview-caption-object">
          {caption.drawn && (
            <CaptionOverlay
              style={caption.style}
              trackStyle={caption.trackStyle}
              lines={caption.lines}
              time={currentTimeSec}
            />
          )}
          <PreviewCaptionEditor
            clipId={caption.clipId}
            style={caption.style}
            trackStyle={caption.trackStyle}
            text={caption.text}
            selected={editor.state.selectedIds.includes(caption.clipId)}
            onSelect={() => editor.select(caption.clipId)}
            onStyleCommit={(stylePatch: Partial<CaptionStyle>) => {
              const patch = setCaptionStylePatch(editor.state.timeline, caption.clipId, {
                ...(caption.style ?? {}),
                ...stylePatch,
              });
              if (patch) editor.applyPatch(patch);
            }}
            onTextCommit={(text) => {
              const patch = setCaptionCuePatch(
                editor.state.timeline,
                caption.clipId,
                text,
                transcript,
              );
              if (patch) editor.applyPatch(patch);
            }}
          />
        </div>
      ))}
    </>
  );
}

/* The monitor's own transport was replaced by the shared `PreviewTransport`
   (revamp Phase 2): it adds prev/next edit point, loop, volume/mute and a real
   pointer-accurate scrub bar with the project's cut ticks, in place of the plain
   stepped `<input type=range>` this component used to render. Keeping a second
   copy here would have been two control sets to keep in step. */
