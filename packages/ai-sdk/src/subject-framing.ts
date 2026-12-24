/**
 * @framepilot/ai-sdk/subject-framing — aiming a crop at the subject, and noticing one that misses.
 *
 * The three things a run needs to know about a crop and where the subject is
 * (`subject-position.ts`): what the default fill crop should be, what it was aimed at, and which
 * finished clips cut their subject. All three read the same position and the same geometry, so a
 * crop the placement tools aimed is never one the check then complains about.
 */
import {
  assetDisplaySize,
  coverCropFor,
  framePlanAt,
  type AnyOperation,
} from '@framepilot/editor-core';
import type { Clip, CropRect, Project } from '@framepilot/timeline-schema';
import type { LedgerSnapshot } from './ledger.js';
import {
  bakedPictureAreas,
  boxOf,
  isPlainRectangle,
  isUnderFullFramePicture,
  pictureCrops,
  type PictureAreas,
} from './picture-area.js';
import {
  centreX,
  spanWords,
  subjectIn,
  subjectTracks,
  subjectWasMeasured,
  subjectWords,
  type Extent,
  type SubjectMoment,
  type SubjectPosition,
  type SubjectTracks,
} from './subject-position.js';

const WHOLE_SOURCE: CropRect = { x: 0, y: 0, width: 1, height: 1 };
/** A side of the subject this close to the source's edge is where the picture ends, not it. */
const AT_SOURCE_EDGE = 0.02;
/** Room left around the end of a subject that is held by one end, as a share of the window. */
const END_MARGIN = 0.05;
/** The share of what could be shown of a subject that has to be: a hand past the edge is fine. */
const HELD_SHARE = 0.8;
/** Where in a clip its framing is read: clear of the exact ends, where a fade or a cut lives. */
const CLIP_SAMPLE_SHARES = [0.02, 0.5, 0.98] as const;
/** Clips a note or a finding spells out before it counts the rest. */
const NAMED_IN_NOTE = 12;
const NAMED_IN_FINDING = 2;

// ── Aiming ──────────────────────────────────────────────────────────────────────────

interface Span {
  readonly from: number;
  readonly to: number;
}
const length = ({ from, to }: Span): number => to - from;
const middle = ({ from, to }: Span): number => (from + to) / 2;
const across = ({ left, right }: Extent): Span => ({ from: left, to: right });
const down = ({ top, bottom }: Extent): Span => ({ from: top, to: bottom });

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

/** Whether every moment of a movement fits a window that the whole movement does not. */
const eachFits = (moments: readonly Span[], window: number): boolean =>
  moments.every((moment) => length(moment) <= window);

/**
 * Where a window `window` wide starts to hold a subject across the picture.
 *
 * @param current - Where it starts now.
 */
function startAcross(position: SubjectPosition, window: number, current: number): number {
  const everyone = across(position.everyone);
  const main = across(position.main);
  if (length(everyone) <= window) return middle(everyone) - window / 2;
  const moments = position.path.map((moment) => across(moment.main));
  if (length(main) <= window || eachFits(moments, window)) return middle(main) - window / 2;
  // Wider than the window. One that runs off the picture is held by the end that is in it: a
  // wing seen from the cabin keeps its tip, where its middle is a slab of grey.
  const entersLeft = main.from <= AT_SOURCE_EDGE;
  const entersRight = main.to >= 1 - AT_SOURCE_EDGE;
  if (entersRight && !entersLeft) return main.from - window * END_MARGIN;
  if (entersLeft && !entersRight) return main.to + window * END_MARGIN - window;
  // Otherwise the box says where the subject ends and not which part of it matters, so the window
  // moves only as far as it must to show nothing but the subject.
  const starts = median(moments.map(({ from }) => from));
  const ends = median(moments.map(({ to }) => to));
  return Math.max(starts, Math.min(current, ends - window));
}

/** The same down the picture, where the end worth keeping is always the top: heads, not feet. */
function startDown(position: SubjectPosition, window: number): number {
  const everyone = down(position.everyone);
  const main = down(position.main);
  if (length(everyone) <= window) return middle(everyone) - window / 2;
  const moments = position.path.map((moment) => down(moment.main));
  if (length(main) <= window || eachFits(moments, window)) return middle(main) - window / 2;
  return main.from - window * END_MARGIN;
}

/** Crop fractions carry six places everywhere (`editor-core#coverCropFor`). */
const roundCrop = (value: number): number => Math.round(value * 1e6) / 1e6;

/**
 * Move a crop to where its subject is, keeping its size.
 *
 * @param crop - The window to move; its size is what fills the frame and never changes.
 * @param position - Where the subject is over the stretch the crop applies to.
 * @param within - The part of the source that is picture, when it has black bars of its own.
 * @returns The moved crop, always inside `within`.
 */
export function aimedCrop(
  crop: CropRect,
  position: SubjectPosition,
  within: CropRect = WHOLE_SOURCE,
): CropRect {
  const inside = (start: number, window: number, from: number, extent: number): number =>
    roundCrop(Math.max(from, Math.min(start, from + extent - window)));
  return {
    ...crop,
    x: inside(startAcross(position, crop.width, crop.x), crop.width, within.x, within.width),
    y: inside(startDown(position, crop.height), crop.height, within.y, within.height),
  };
}

/** The stretch of a source a placement plays. */
export interface PlayedStretch {
  readonly assetId: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

/**
 * The fill crop a placement gets when nobody chose one: a given centred crop, kept off the black
 * bars baked into the source and moved to the subject, as far as either was measured.
 *
 * @param project - For the source's size and the frame's.
 * @param played - The source and the stretch of it that plays.
 * @param centred - The centred crop that fills the frame.
 * @param ledger - The run's measured facts, if it has any.
 * @returns `centred` itself when nothing about the source was measured.
 */
export function defaultFillCrop(
  project: Project,
  played: PlayedStretch,
  centred: CropRect,
  ledger: LedgerSnapshot | null | undefined,
): CropRect {
  const area = bakedPictureAreas(ledger)?.[played.assetId];
  const crops = area === undefined ? undefined : pictureCrops(project, played.assetId, area);
  const fill = crops?.fill ?? centred;
  const position = subjectIn(
    subjectTracks(ledger),
    played.assetId,
    played.sourceStart,
    played.sourceEnd,
  );
  return position === undefined ? fill : aimedCrop(fill, position, crops?.keep);
}

// ── Saying what a crop was aimed at ─────────────────────────────────────────────────

/** Whether no fixed crop this wide holds the subject, because it travels further than that. */
const outrunsCrop = (position: SubjectPosition, crop: CropRect): boolean =>
  position.moves && length(across(position.main)) > crop.width;

const isSameCrop = (a: CropRect, b: CropRect): boolean =>
  (['x', 'y', 'width', 'height'] as const).every((side) => Math.abs(a[side] - b[side]) < 1e-5);

/** The first ids and a count of the rest, each with its own words. */
function named(entries: readonly string[], limit: number): string {
  const rest = entries.length - limit;
  return `${entries.slice(0, limit).join(', ')}${rest > 0 ? ` and ${String(rest)} more` : ''}`;
}

/**
 * What the crops a placement wrote on the run's behalf were aimed at.
 *
 * `add_clip` and `add_clips` crop a source that would otherwise letterbox. Run `cc907070` read
 * "Reframed clip" thirteen times against a brief that said "not just centre-cut" and nothing said
 * the crop was the centre cut, so the note says which crops hold a measured subject, which are
 * only centred, and why.
 *
 * @param toolName - The call that produced the operations.
 * @param ops - The operations it produced, after normalisation.
 * @param applied - The project with them applied.
 * @param ledger - The run's measured facts, if it has any.
 * @returns The note, or `''` when the call wrote no crop of its own.
 */
export function autoCropNote(
  toolName: string,
  ops: readonly AnyOperation[],
  applied: Project,
  ledger: LedgerSnapshot | null | undefined,
): string {
  if (toolName !== 'add_clip' && toolName !== 'add_clips') return '';
  const clips = new Map(
    applied.timeline.tracks.flatMap((track) => track.clips).map((clip) => [clip.id, clip]),
  );
  const aimed: string[] = [];
  const nobody: string[] = [];
  const unmeasured: string[] = [];
  let outrun = false;
  for (const op of ops) {
    if (op.type !== 'set_clip_crop' || !op.crop) continue;
    const clip = clips.get(op.clipId);
    // A crop the caller chose is its own business; only the default is announced.
    if (clip === undefined || !isDefaultCrop(applied, clip, op.crop, ledger)) continue;
    const position = positionIn(clip, subjectTracks(ledger));
    if (position !== undefined) {
      outrun ||= outrunsCrop(position, op.crop);
      aimed.push(
        `${clip.id} (${subjectWords(position)}${outrunsCrop(position, op.crop) ? ', further than the crop is wide' : ''})`,
      );
    } else (subjectWasMeasured(ledger, clip.assetId) ? nobody : unmeasured).push(clip.id);
  }
  const centred = [
    ...(nobody.length > 0 ? [`${named(nobody, NAMED_IN_NOTE)} (no subject found)`] : []),
    ...(unmeasured.length > 0
      ? [`${named(unmeasured, NAMED_IN_NOTE)} (subject not measured)`]
      : []),
  ].join(' and ');
  const what = [
    ...(aimed.length > 0
      ? [`aimed at the measured subject on ${named(aimed, NAMED_IN_NOTE)}`]
      : []),
    ...(centred === '' ? [] : [`centred on ${centred}`]),
  ];
  if (what.length === 0) return '';
  const look =
    centred === ''
      ? ' set_clip_crop moves the window'
      : ' Look at a centred one as shot with get_frame { assetId, sourceSeconds }, because the ' +
        'timeline shows it only through its crop; set_clip_crop moves the window';
  const follow = outrun
    ? ' and reframe_pan follows a subject that travels further than the crop is wide.'
    : ' and reframe_pan moves it over time.';
  return ` · fill crops: ${what.join('; ')}.${look}${follow}`;
}

function isDefaultCrop(
  project: Project,
  clip: Clip,
  crop: CropRect,
  ledger: LedgerSnapshot | null | undefined,
): boolean {
  const media = project.assets.find((asset) => asset.id === clip.assetId)?.media;
  const size = assetDisplaySize(media);
  const centred = size === null ? undefined : coverCropFor(size, project.resolution);
  // A size this cannot reproduce (a rotated source) is still announced: it was not the caller's.
  if (centred === undefined) return true;
  return isSameCrop(defaultFillCrop(project, clip, centred, ledger), crop);
}

const positionIn = (clip: Clip, tracks: SubjectTracks | undefined): SubjectPosition | undefined =>
  subjectIn(tracks, clip.assetId, clip.sourceStart, clip.sourceEnd);

// ── Noticing a subject the frame cuts ───────────────────────────────────────────────

/** The part of a clip's source the finished frame shows at a time, or `undefined` if unknowable. */
function shownSource(
  project: Project,
  clip: Clip,
  time: number,
): { readonly shown: Extent; readonly sourceTime: number | null } | undefined {
  const { width, height } = project.resolution;
  const layers = framePlanAt(project.timeline, project.assets, time, project.resolution).layers;
  const index = layers.findIndex((layer) => layer.clipId === clip.id && layer.role === 'clip');
  const layer = layers[index];
  if (layer === undefined || layer.matteOnly === true || !isPlainRectangle(layer)) return undefined;
  if (isUnderFullFramePicture(layers, index, project.resolution)) return undefined;
  const box = boxOf(layer);
  if (box === undefined || box.width <= 0 || box.height <= 0) return undefined;
  const crop = layer.crop ?? WHOLE_SOURCE;
  const acrossSource = (px: number): number =>
    crop.x + (Math.min(Math.max(px - box.x, 0), box.width) / box.width) * crop.width;
  const downSource = (px: number): number =>
    crop.y + (Math.min(Math.max(px - box.y, 0), box.height) / box.height) * crop.height;
  return {
    shown: {
      left: acrossSource(0),
      right: acrossSource(width),
      top: downSource(0),
      bottom: downSource(height),
    },
    sourceTime: layer.source?.time ?? null,
  };
}

const overlap = (a: Span, b: Span): number =>
  Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));

/** Whether a frame shows as much of a subject's width as it could, and any of its height. */
function holds(shown: Extent, subject: Extent): boolean {
  const possible = Math.min(length(across(shown)), length(across(subject)));
  return (
    overlap(across(shown), across(subject)) >= possible * HELD_SHARE &&
    overlap(down(shown), down(subject)) > 0
  );
}

/** The subjects at a source time, read between the two looks around it. */
function subjectsAt(path: readonly SubjectMoment[], time: number | null): readonly Extent[] {
  if (time === null) return path[0]!.prominent;
  const next = path.find((moment) => moment.t >= time) ?? path.at(-1)!;
  const previous = [...path].reverse().find((moment) => moment.t <= time) ?? path[0]!;
  const nearest = time - previous.t <= next.t - time ? previous : next;
  const share = next.t > previous.t ? (time - previous.t) / (next.t - previous.t) : 0;
  const between = (side: keyof Extent): number =>
    previous.main[side] + (next.main[side] - previous.main[side]) * share;
  const main = {
    left: between('left'),
    right: between('right'),
    top: between('top'),
    bottom: between('bottom'),
  };
  // Framing another subject of about the same size is a choice, not a miss.
  return [main, ...nearest.prominent];
}

const FRAMING_KEYFRAMES: ReadonlySet<string> = new Set(['x', 'y', 'scale', 'scaleX', 'scaleY']);

const isFramedByKeyframes = (clip: Clip): boolean =>
  clip.keyframes.some(({ property }) => FRAMING_KEYFRAMES.has(property));

/** What the frame shows of a clip whose subject it cuts for most of its length. */
function cutSubject(
  project: Project,
  clip: Clip,
  position: SubjectPosition,
): { readonly shown: Extent } | undefined {
  // Without framing keyframes the frame shows exactly the crop, and most clips are settled by
  // that; only the rest are worth planning frames for.
  if (!isFramedByKeyframes(clip)) {
    const { x, y, width, height } = clip.crop ?? WHOLE_SOURCE;
    const shown = { left: x, right: x + width, top: y, bottom: y + height };
    if (position.path.every(({ prominent }) => prominent.some((one) => holds(shown, one)))) {
      return undefined;
    }
  }
  const views = CLIP_SAMPLE_SHARES.flatMap((share) => {
    const view = shownSource(project, clip, clip.start + (clip.end - clip.start) * share);
    return view === undefined ? [] : [view];
  });
  const missed = views.filter(
    ({ shown, sourceTime }) =>
      !subjectsAt(position.path, sourceTime).some((subject) => holds(shown, subject)),
  );
  return missed.length * 2 > views.length ? { shown: missed[0]!.shown } : undefined;
}

/** The way to hold the subject, in the terms the tool that does it takes. */
function remedyFor(clip: Clip, position: SubjectPosition, bounds: CropRect | undefined): string {
  const crop = clip.crop;
  const from = centreX(position.path[0]!.main).toFixed(2);
  const to = centreX(position.path.at(-1)!.main).toFixed(2);
  if (crop !== undefined && outrunsCrop(position, crop)) {
    return `it moves, so no fixed crop holds it: reframe_pan from x ${from} to ${to}`;
  }
  if (crop === undefined || isFramedByKeyframes(clip)) {
    return `reframe_pan from x ${from}${position.moves ? ` to ${to}` : ''} holds it`;
  }
  const { x, y } = aimedCrop(crop, position, bounds);
  const fourPlaces = (value: number): string => String(Math.round(value * 10_000) / 10_000);
  return crop.height < 1
    ? `crop x ${fourPlaces(x)}, y ${fourPlaces(y)} holds it`
    : `crop x ${fourPlaces(x)} holds it`;
}

/**
 * The picture clips whose measured subject is cut by the edge of the frame, or outside it.
 *
 * Judged on what the frame shows, so a pan counts by where it is and a clip hidden behind other
 * footage does not count at all. A subject wider than the frame is only asked to fill it.
 *
 * @param project - The project as it stands.
 * @param clips - Its picture clips.
 * @param tracks - What was seen in its sources.
 * @param areas - The sources with baked bars, so a suggested crop stays off them.
 * @returns The finding, or `undefined` when every measured subject is in frame.
 */
export function cutSubjectFinding(
  project: Project,
  clips: readonly Clip[],
  tracks: SubjectTracks,
  areas: PictureAreas | undefined,
): string | undefined {
  const cut = clips.flatMap((clip) => {
    const position = positionIn(clip, tracks);
    if (position === undefined) return [];
    const found = cutSubject(project, clip, position);
    if (found === undefined) return [];
    const area = areas?.[clip.assetId];
    const bounds = area === undefined ? undefined : pictureCrops(project, clip.assetId, area)?.keep;
    const { main } = position;
    return [
      `${clip.id} (subject at x ${spanWords(main.left, main.right)}, crop shows ` +
        `${spanWords(found.shown.left, found.shown.right)}; ${remedyFor(clip, position, bounds)})`,
    ];
  });
  if (cut.length === 0) return undefined;
  return (
    `The frame edge cuts the measured subject on ${String(cut.length)} of ` +
    `${String(clips.length)} picture clips: ${named(cut, NAMED_IN_FINDING)}.`
  );
}
