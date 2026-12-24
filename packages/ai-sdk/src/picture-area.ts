/**
 * @framepilot/ai-sdk/picture-area — black bars that are part of the footage.
 *
 * WHY: a clip's rectangle in the frame says where its SOURCE lands, and every check and every
 * line of context assumed the source is picture from edge to edge. A 2.39:1 film delivered in a
 * 16:9 file is not. Seven runs over one shipped its bars and none mentioned them, and their
 * captions sat half on the picture and half on the bar.
 *
 * The engine measures each source once (`analysis/picture_area.py`) and the shot ledger carries
 * the rectangle. This module is the one place that turns it into words and findings, so the
 * source list the model reads, `list_assets` and the checks can never describe it differently.
 *
 * Sources that were never measured, and sources with no bars, are simply absent from
 * {@link PictureAreas}: nothing here says anything about them, and a project without baked bars
 * pays for none of the geometry below.
 */
import {
  assetDisplaySize,
  coverCropFor,
  framePlanAt,
  resolveCaptionCue,
  type FramePlanLayer,
} from '@framepilot/editor-core';
import type { CaptionStyle, Clip, CropRect, Project, Track } from '@framepilot/timeline-schema';
import { captionFontPx } from './caption-style-facts.js';
import { resolveCaptionStyle } from './caption-style-resolve.js';
import type { LedgerSnapshot, PictureArea } from './ledger.js';
import { drawnTextRects, type PixelRect } from './overlay-fit.js';

/** The picture area of each source with baked bars, by asset id. Plain data: it keys caches. */
export type PictureAreas = Readonly<Record<string, PictureArea>>;

/** A side of the picture this close to the source's edge (a fraction of it) is that edge. */
const EDGE_EPSILON = 1e-6;
/** Bars thinner than this in the delivered frame are not something a viewer sees. */
const VISIBLE_BAR_MIN_PX = 2;
const VISIBLE_BAR_FRACTION = 0.005;
/**
 * Source pixels a suggested crop stays inside the measured edge. The measured row is the first
 * one that is mostly lit, and scaling leaves it half black; a crop to it shows a hairline.
 */
const CROP_INSET_PX = 2;
/** Where in a clip its framing is read: clear of the exact ends, where a fade or a cut lives. */
const CLIP_SAMPLE_SHARES = [0.02, 0.5, 0.98] as const;
/** Sources whose crops a finding spells out before it counts the rest. */
const NAMED_SOURCE_GROUPS = 2;
const NAMED_IDS = 3;
/**
 * How far text must reach past the picture's edge to be reported, in em of the text: the letter
 * metrics are a few pixels off either way, and a descender grazing the bar is not a defect.
 */
const EDGE_TOLERANCE_EM = 0.1;

const barsTopAndBottom = (area: PictureArea): boolean => area.height < 1 - EDGE_EPSILON;
const hasBars = (area: PictureArea): boolean =>
  barsTopAndBottom(area) || area.width < 1 - EDGE_EPSILON;

/**
 * The sources with bars baked into them, from the run's shot ledger.
 *
 * @param ledger - The run's snapshot, if it has one.
 * @returns Their picture areas by asset id, or `undefined` when no source has any.
 */
export function bakedPictureAreas(
  ledger: LedgerSnapshot | null | undefined,
): PictureAreas | undefined {
  const areas: Record<string, PictureArea> = {};
  for (const digest of ledger?.digests ?? []) {
    if (digest.pictureArea && hasBars(digest.pictureArea))
      areas[digest.assetId] = digest.pictureArea;
  }
  return Object.keys(areas).length > 0 ? areas : undefined;
}

/** A source's baked bars in words: `picture fills 75% of the frame height (black bars …)`. */
export function pictureAreaWords(area: PictureArea): string {
  return barsTopAndBottom(area)
    ? `picture fills ${percent(area.height)} of the frame height (black bars top and bottom)`
    : `picture fills ${percent(area.width)} of the frame width (black bars left and right)`;
}

const percent = (fraction: number): string => `${String(Math.round(fraction * 100))}%`;

// ── Where a layer's picture is in the delivered frame ───────────────────────────────

/** A drawn layer's box in frame pixels, and the part of it that is picture. */
interface PlacedPicture {
  readonly box: PixelRect;
  readonly picture: PixelRect;
}

const right = (rect: PixelRect): number => rect.x + rect.width;
const bottom = (rect: PixelRect): number => rect.y + rect.height;

function intersection(a: PixelRect, b: PixelRect): PixelRect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(right(a), right(b)) - x),
    height: Math.max(0, Math.min(bottom(a), bottom(b)) - y),
  };
}

const contains = (rect: PixelRect, x: number, y: number): boolean =>
  x >= rect.x && x <= right(rect) && y >= rect.y && y <= bottom(rect);

/** Whether a layer is drawn as a plain opaque rectangle, so its pixels are where its box is. */
export function isPlainRectangle(layer: FramePlanLayer): boolean {
  return (
    layer.opacity >= 1 &&
    layer.blendMode === 'normal' &&
    layer.mask === null &&
    layer.geometry?.rotation === 0
  );
}

/** A drawn layer's box in frame pixels; `undefined` for text, whose size is a raster concern. */
export function boxOf(layer: FramePlanLayer): PixelRect | undefined {
  const { left, top, width, height } = layer.geometry ?? {};
  if (left == null || top == null || width == null || height == null) return undefined;
  return { x: left, y: top, width, height };
}

/** Whether the layer at `index` is hidden behind opaque footage that fills the frame. */
export function isUnderFullFramePicture(
  layers: readonly FramePlanLayer[],
  index: number,
  { width, height }: { readonly width: number; readonly height: number },
): boolean {
  return layers.slice(index + 1).some((above) => {
    const box = above.kind === 'picture' && isPlainRectangle(above) ? boxOf(above) : undefined;
    // A source a hair off the frame's shape fits to within a pixel or two of its edges.
    return (
      box !== undefined &&
      box.x <= VISIBLE_BAR_MIN_PX &&
      box.y <= VISIBLE_BAR_MIN_PX &&
      right(box) >= width - VISIBLE_BAR_MIN_PX &&
      bottom(box) >= height - VISIBLE_BAR_MIN_PX
    );
  });
}

/** Where a picture layer's box and picture land, through its crop and its placement. */
function placePicture(layer: FramePlanLayer, areas: PictureAreas): PlacedPicture | undefined {
  const box = boxOf(layer);
  if (box === undefined || layer.source === null) return undefined;
  const area = areas[layer.source.assetId];
  if (area === undefined) return { box, picture: box };
  const crop = layer.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const picture = {
    x: box.x + ((area.x - crop.x) / crop.width) * box.width,
    y: box.y + ((area.y - crop.y) / crop.height) * box.height,
    width: (area.width / crop.width) * box.width,
    height: (area.height / crop.height) * box.height,
  };
  return { box, picture: intersection(picture, box) };
}

// ── Clips that show their source's bars ─────────────────────────────────────────────

/** Whether the footage's own bars are on screen for this clip at `time`. */
function showsBarsAt(project: Project, clip: Clip, areas: PictureAreas, time: number): boolean {
  const { width, height } = project.resolution;
  const frame = { x: 0, y: 0, width, height };
  const layers = framePlanAt(project.timeline, project.assets, time, project.resolution).layers;
  const index = layers.findIndex((layer) => layer.clipId === clip.id && layer.role === 'clip');
  const layer = layers[index];
  if (layer === undefined || layer.matteOnly === true || !isPlainRectangle(layer)) return false;
  const placed = placePicture(layer, areas);
  if (placed === undefined) return false;
  if (isUnderFullFramePicture(layers, index, project.resolution)) return false;
  const seen = intersection(placed.box, frame);
  const picture = intersection(placed.picture, frame);
  const barX = Math.max(picture.x - seen.x, right(seen) - right(picture));
  const barY = Math.max(picture.y - seen.y, bottom(seen) - bottom(picture));
  return (
    barX > Math.max(VISIBLE_BAR_MIN_PX, width * VISIBLE_BAR_FRACTION) ||
    barY > Math.max(VISIBLE_BAR_MIN_PX, height * VISIBLE_BAR_FRACTION)
  );
}

const showsBars = (project: Project, clip: Clip, areas: PictureAreas): boolean =>
  CLIP_SAMPLE_SHARES.some((share) =>
    showsBarsAt(project, clip, areas, clip.start + (clip.end - clip.start) * share),
  );

/** The two crops an editor chooses between for one source: fill the frame, or keep the shape. */
export function pictureCrops(
  project: Project,
  assetId: string,
  area: PictureArea,
): { readonly fill: CropRect; readonly keep: CropRect } | undefined {
  const size = assetDisplaySize(project.assets.find((asset) => asset.id === assetId)?.media);
  if (size === null) return undefined;
  const insetX = area.width < 1 - EDGE_EPSILON ? CROP_INSET_PX / size.width : 0;
  const insetY = barsTopAndBottom(area) ? CROP_INSET_PX / size.height : 0;
  const keep = {
    x: area.x + insetX,
    y: area.y + insetY,
    width: area.width - 2 * insetX,
    height: area.height - 2 * insetY,
  };
  const cover = coverCropFor(
    { width: size.width * keep.width, height: size.height * keep.height },
    project.resolution,
  ) ?? { x: 0, y: 0, width: 1, height: 1 };
  return {
    keep,
    fill: {
      x: keep.x + cover.x * keep.width,
      y: keep.y + cover.y * keep.height,
      width: cover.width * keep.width,
      height: cover.height * keep.height,
    },
  };
}

const cropWords = (crop: CropRect): string =>
  `{x: ${round4(crop.x)}, y: ${round4(crop.y)}, width: ${round4(crop.width)}, height: ${round4(crop.height)}}`;
const round4 = (value: number): string => String(Math.round(value * 10_000) / 10_000);

function firstIds(ids: readonly string[]): string {
  const rest = ids.length - NAMED_IDS;
  return `${ids.slice(0, NAMED_IDS).join(', ')}${rest > 0 ? `, plus ${String(rest)} more` : ''}`;
}

/**
 * The picture clips whose footage shows its own black bars, and the crop that removes them.
 *
 * A letterbox can be the look. So the finding names both crops: one fills the frame, the other
 * keeps the wide shape by cropping to the picture, which leaves the bars to the frame itself.
 * Either way the footage's bars are gone and the finding with them, so a deliberate choice is
 * made once and never warned about again.
 *
 * @param project - The project as it stands.
 * @param clips - Its picture clips.
 * @param areas - The sources with baked bars.
 * @returns The finding, or `undefined` when no clip shows any.
 */
export function bakedBarsFinding(
  project: Project,
  clips: readonly Clip[],
  areas: PictureAreas,
): string | undefined {
  const groups = new Map<string, string[]>();
  for (const clip of clips) {
    const area = areas[clip.assetId];
    if (area === undefined || !showsBars(project, clip, areas)) continue;
    const crops = pictureCrops(project, clip.assetId, area);
    const remedy =
      crops === undefined
        ? 'Crop to the picture with set_clip_crop to remove them.'
        : `set_clip_crop ${cropWords(crops.fill)} fills the frame; ` +
          `${cropWords(crops.keep)} with allowLetterbox keeps the shape on purpose.`;
    const key = `${pictureAreaWords(area)}. ${remedy}`;
    groups.set(key, [...(groups.get(key) ?? []), clip.id]);
  }
  if (groups.size === 0) return undefined;
  const named = [...groups]
    .slice(0, NAMED_SOURCE_GROUPS)
    .map(
      ([words, ids]) =>
        `${String(ids.length)} of ${String(clips.length)} picture clips show black bars that are ` +
        `part of the footage: ${words} Clips: ${firstIds(ids)}.`,
    );
  const rest = [...groups].slice(NAMED_SOURCE_GROUPS).reduce((sum, [, ids]) => sum + ids.length, 0);
  return [
    ...named,
    ...(rest > 0 ? [`${String(rest)} more clips from other sources show bars too.`] : []),
  ].join(' ');
}

// ── Text that crosses the edge of the picture ───────────────────────────────────────

/** Text on screen: whose it is, what it says, and where it certainly draws. */
export interface DrawnOverlay {
  readonly clip: Clip;
  readonly text: string;
  readonly rects: readonly PixelRect[];
  readonly fontPx: number;
}

/** The export's placement rules for a caption (`render/compiler.py` `_caption_position`). */
const CAPTION_EDGE_MARGIN = 0.08;
const CAPTION_SAFE_MIN_PERCENT = 10;
const CAPTION_SAFE_MAX_PERCENT = 90;
const CAPTION_DEFAULT_WIDTH_PERCENT = 90;
/** The unstyled caption's box, and a chip's padding where the style sets none, in em. */
const CAPTION_DEFAULT_PAD_EM = 0.35;

function captionCentre(
  style: CaptionStyle | undefined,
  box: PixelRect,
  frame: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } {
  const inside = (start: number, inner: number, extent: number): number =>
    inner >= extent ? (extent - inner) / 2 : Math.min(Math.max(start, 0), extent - inner);
  const centred = (percentOf: number, inner: number, extent: number): number =>
    inside((extent * percentOf) / 100 - inner / 2, inner, extent) + inner / 2;
  if (style?.xPercent === undefined && style?.yPercent === undefined) {
    const margin = Math.floor(frame.height * CAPTION_EDGE_MARGIN);
    const top =
      style?.position === 'top'
        ? margin
        : style?.position === 'middle'
          ? (frame.height - box.height) / 2
          : frame.height - box.height - margin;
    return { x: frame.width / 2, y: inside(top, box.height, frame.height) + box.height / 2 };
  }
  const safe = (value: number): number =>
    style.safeArea === false
      ? value
      : Math.min(CAPTION_SAFE_MAX_PERCENT, Math.max(CAPTION_SAFE_MIN_PERCENT, value));
  return {
    x: centred(safe(style.xPercent ?? 50), box.width, frame.width),
    y: centred(safe(style.yPercent ?? 50), box.height, frame.height),
  };
}

/** Where one caption draws, laid out as the export lays it out; `undefined` when it cannot say. */
function drawnCaption(project: Project, track: Track, clip: Clip): DrawnOverlay | undefined {
  const style = resolveCaptionStyle(clip, track);
  if (style?.rotation !== undefined && style.rotation !== 0) return undefined;
  const cue = resolveCaptionCue(clip, project.transcript);
  // One word at a time is one line, whatever the cue's own line breaks.
  const text = style?.display === 'active-word' ? (cue.words[0]?.word ?? cue.text) : cue.text;
  const chip = style === undefined ? { color: '#000000' } : style.background;
  const drawn = drawnTextRects(
    {
      text,
      fontSize: captionFontPx(style, project.resolution),
      boxWidthPercent: style?.maxWidthPercent ?? CAPTION_DEFAULT_WIDTH_PERCENT,
      ...(style?.fontFamily === undefined ? {} : { fontFamily: style.fontFamily }),
      ...(style?.fontWeight === undefined ? {} : { fontWeight: style.fontWeight }),
      ...(style?.textAlign === undefined ? {} : { align: style.textAlign }),
      ...(chip === undefined ? {} : { background: chip.color }),
      typography: {
        ...(style?.fontStyle === undefined ? {} : { fontStyle: style.fontStyle }),
        ...(style?.textTransform === undefined ? {} : { textTransform: style.textTransform }),
        ...(style?.letterSpacing === undefined ? {} : { letterSpacing: style.letterSpacing }),
        ...(style?.lineHeight === undefined ? {} : { lineHeight: style.lineHeight }),
        ...(style?.outlineWidth === undefined ? {} : { outlineWidth: style.outlineWidth }),
        background: {
          paddingX: style?.background?.paddingX ?? CAPTION_DEFAULT_PAD_EM,
          paddingY: style?.background?.paddingY ?? CAPTION_DEFAULT_PAD_EM,
        },
      },
    },
    project.resolution,
  );
  if (drawn === undefined) return undefined;
  const centre = captionCentre(style, drawn.box, project.resolution);
  const dx = centre.x - (drawn.box.x + drawn.box.width / 2);
  const dy = centre.y - (drawn.box.y + drawn.box.height / 2);
  return {
    clip,
    text,
    fontPx: drawn.fontPx,
    rects: drawn.rects.map((rect) => ({ ...rect, x: rect.x + dx, y: rect.y + dy })),
  };
}

/** What is behind a point: picture (and its rectangle), black, or something that hides both. */
type Behind =
  { readonly kind: 'picture'; readonly picture: PixelRect } | { readonly kind: 'black' };

function behind(
  layers: readonly FramePlanLayer[],
  areas: PictureAreas,
  x: number,
  y: number,
): Behind | undefined {
  for (const layer of [...layers].reverse()) {
    if (layer.kind === 'text' || layer.kind === 'caption' || layer.matteOnly === true) continue;
    // A drawn shape or a colour under the text is its own backing: no opinion about the point.
    if (layer.kind !== 'picture') return undefined;
    const placed = placePicture(layer, areas);
    if (placed === undefined || !isPlainRectangle(layer)) return undefined;
    if (contains(placed.picture, x, y)) return { kind: 'picture', picture: placed.picture };
    if (contains(placed.box, x, y)) return { kind: 'black' };
  }
  return { kind: 'black' };
}

/** The picture's two edges a text crosses, as fractions of the frame, and on which axis. */
interface CrossedEdge {
  readonly axis: 'height' | 'width';
  readonly from: number;
  readonly to: number;
}

function crossedEdge(
  project: Project,
  areas: PictureAreas,
  overlay: DrawnOverlay,
): CrossedEdge | undefined {
  const { width, height } = project.resolution;
  const time = (overlay.clip.start + overlay.clip.end) / 2;
  const layers = framePlanAt(project.timeline, project.assets, time, project.resolution).layers;
  const inset = EDGE_TOLERANCE_EM * overlay.fontPx;
  const across = (points: readonly (readonly [number, number])[]): PixelRect | undefined => {
    const seen = points.map(([x, y]) => behind(layers, areas, x, y));
    const onPicture = seen.find((point) => point?.kind === 'picture');
    const onBlack = seen.some((point) => point?.kind === 'black');
    return onPicture?.kind === 'picture' && onBlack ? onPicture.picture : undefined;
  };
  const down = across(
    overlay.rects.flatMap((rect) => {
      const x = rect.x + rect.width / 2;
      return [[x, rect.y + inset] as const, [x, bottom(rect) - inset] as const];
    }),
  );
  if (down !== undefined) {
    return { axis: 'height', from: down.y / height, to: bottom(down) / height };
  }
  const sideways = across(
    overlay.rects.flatMap((rect) => {
      const y = rect.y + rect.height / 2;
      return [[rect.x + inset, y] as const, [right(rect) - inset, y] as const];
    }),
  );
  return sideways === undefined
    ? undefined
    : { axis: 'width', from: sideways.x / width, to: right(sideways) / width };
}

/**
 * Captions and text overlays drawn partly on the picture and partly on a black bar.
 *
 * @param project - The project as it stands.
 * @param overlays - Its placed text overlays, already laid out.
 * @param areas - The sources with baked bars.
 * @returns The finding, or `undefined` when all text is wholly on one or the other.
 */
export function textAcrossPictureEdgeFinding(
  project: Project,
  overlays: readonly DrawnOverlay[],
  areas: PictureAreas,
): string | undefined {
  const captions = project.timeline.tracks
    .filter((track) => track.type === 'caption' && track.hidden !== true)
    .flatMap((track) => track.clips.map((clip) => drawnCaption(project, track, clip)))
    .filter((caption) => caption !== undefined);
  const crossing = (texts: readonly DrawnOverlay[]) =>
    texts.flatMap((text) => {
      const edge = crossedEdge(project, areas, text);
      return edge === undefined ? [] : [{ id: text.clip.id, edge }];
    });
  const badCaptions = crossing(captions);
  const badOverlays = crossing(overlays);
  const edge = (badCaptions[0] ?? badOverlays[0])?.edge;
  if (edge === undefined) return undefined;
  const who = [
    ...(badCaptions.length > 0
      ? [`${String(badCaptions.length)} of ${String(captions.length)} captions`]
      : []),
    ...(badOverlays.length > 0
      ? [
          `${String(badOverlays.length)} text overlay${badOverlays.length === 1 ? '' : 's'} ` +
            `(${firstIds(badOverlays.map(({ id }) => id))})`,
        ]
      : []),
  ].join(' and ');
  const setting = edge.axis === 'height' ? 'yPercent' : 'xPercent';
  const tools = [
    ...(badCaptions.length > 0 ? ['set_track_caption_style'] : []),
    ...(badOverlays.length > 0 ? ['set_text_style'] : []),
  ].join(' and ');
  return (
    `Half on the picture and half on the black bar: ${who}. The picture runs from ` +
    `${percent(edge.from)} to ${percent(edge.to)} of the frame ${edge.axis}. Move the text wholly ` +
    `onto one side of that edge (${setting} with ${tools}), or crop the footage to fill the frame.`
  );
}
