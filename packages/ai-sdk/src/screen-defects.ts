/**
 * @framepilot/ai-sdk/screen-defects: picture defects a viewer notices, read off what is on
 * screen rather than off any one lane.
 *
 * ## Why this exists
 *
 * The critic judged cuts lane by lane. A cut the editor had covered with b-roll still read as
 * a jump, ten seconds taken out of a locked-off interview did not, and nothing at all measured
 * a one-frame shot or a five-frame hole. All three are questions about the finished frame:
 * what is on screen just before this moment, and what is on screen just after it.
 *
 * So every answer here comes from the frame plan the export composites (`framePlanAt`), which
 * already resolves layer order, crops, keyframed zooms, masks, transitions and hidden tracks.
 * A second reading of the lanes would be a second opinion about what is visible, and the two
 * would drift. The plan is asked only at the frames either side of an edit, so the cost grows
 * with the number of edits and not with the length of the programme.
 */
import {
  buildTimelineMap,
  framePlanAt,
  isElementAsset,
  spanIsFrozen,
  spanSequenceToSource,
  speechAssetIdsFor,
  type ClipSpan,
  type FramePlanLayer,
} from '@framepilot/editor-core';
import type { Asset, Clip, Project, TranscriptWord } from '@framepilot/timeline-schema';
import { secondsToFrame } from './frame-time.js';
import { clipKindOf } from './project-index.js';
import { joinsSameSourceShot, sourceShotAt, type SourceCuts } from './source-shots.js';
import { authoredBlackFrames } from './temporal-review.js';

/** Slack when comparing times and frame-pixel edges that should be equal. */
const TIME_SLACK_SECONDS = 1e-6;
const EDGE_SLACK_PX = 1;
/** Under half a frame at any rate, so an edge a hair off the grid is still that edge. */
const EDGE_SLACK_SECONDS = 1e-3;

/** A layer fainter than this shows nothing; one stronger than `OPAQUE` shows nothing through it. */
const INVISIBLE_OPACITY = 0.1;
const OPAQUE = 0.99;

/**
 * Two framings of one shot closer than this read as the same framing.
 *
 * The cutting guidance the model works from asks for about 20% of size between two shots of one
 * subject, and a punch-in of 115 to 130%. A tenth sits under all of that, so a deliberate
 * punch-in is never called a jump, and above the drift of a slow push, which hides nothing.
 */
const SAME_FRAMING_SCALE = 1.1;
/** The same tenth for a sideways or vertical reframe, as a share of the frame. */
const SAME_FRAMING_SHIFT = 0.1;
/** A tilt this small, in degrees, does not separate two shots. */
const SAME_FRAMING_TILT_DEGREES = 3;

/** A picture clip on a lane the export draws. */
interface PictureClip {
  readonly clip: Clip;
  readonly kind: 'video' | 'image';
  readonly startFrame: number;
  readonly endFrame: number;
}

/** Everything the three readings share, derived once per review. */
export interface Screen {
  readonly project: Project;
  readonly fps: number;
  /** Picture clips on shown lanes, in time order. Stickers are drawn over the picture, not it. */
  readonly pictures: readonly PictureClip[];
  /** The picture layers a viewer can see at a frame, front first. */
  readonly at: (frame: number) => readonly SeenLayer[];
}

/** One picture layer a viewer can see, and where its whole source sits in the frame. */
interface SeenLayer {
  readonly picture: PictureClip;
  readonly layer: FramePlanLayer;
}

const hasSize = (asset: Asset): boolean =>
  (asset.media?.width ?? 0) > 0 && (asset.media?.height ?? 0) > 0;

/**
 * The project in the shape the frame plan needs.
 *
 * An unmeasured picture is read as the shape of the frame. Without a size the plan has no
 * geometry, and the hidden-picture check already reads an unmeasured layer as covering: far more
 * of them are full-frame b-roll than windows. A clip that arrived without its `effects` or
 * `keyframes` list gets an empty one, because a review must not crash on the project an edit went
 * wrong on. A complete project is returned as it is, which keeps the plan's own index warm.
 */
function readableProject(project: Project): Project {
  const isMeasured = (asset: Asset): boolean => asset.kind === 'audio' || hasSize(asset);
  const isComplete = (clip: Partial<Clip>): boolean =>
    clip.effects !== undefined && clip.keyframes !== undefined;
  const { width, height } = project.resolution;
  const assets = project.assets.every(isMeasured)
    ? project.assets
    : project.assets.map((asset) =>
        isMeasured(asset) ? asset : { ...asset, media: { ...asset.media, width, height } },
      );
  const { tracks } = project.timeline;
  const timeline = tracks.every((track) => track.clips.every(isComplete))
    ? project.timeline
    : {
        ...project.timeline,
        tracks: tracks.map((track) => ({
          ...track,
          clips: track.clips.map((clip) => ({
            ...clip,
            effects: clip.effects ?? [],
            keyframes: clip.keyframes ?? [],
          })),
        })),
      };
  return assets === project.assets && timeline === project.timeline
    ? project
    : { ...project, assets, timeline };
}

function pictureClipsOf(project: Project, fps: number): readonly PictureClip[] {
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  return project.timeline.tracks
    .filter((track) => track.hidden !== true)
    .flatMap((track) => track.clips.map((clip) => ({ clip, track })))
    .flatMap(({ clip, track }): PictureClip[] => {
      const kind = clipKindOf(clip, track, assets);
      if (kind !== 'video' && kind !== 'image') return [];
      if (isElementAsset(assets.get(clip.assetId))) return [];
      const startFrame = secondsToFrame(clip.start, fps);
      const endFrame = secondsToFrame(clip.end, fps);
      return endFrame > startFrame ? [{ clip, kind, startFrame, endFrame }] : [];
    })
    .sort((a, b) => a.startFrame - b.startFrame || a.clip.id.localeCompare(b.clip.id));
}

/**
 * Does `front` hide `behind` at this instant?
 *
 * A layer that is arriving or leaving on a transition counts as hiding: the change of picture is
 * what the viewer is watching, and it covers a join beneath it.
 */
function hides(front: FramePlanLayer, behind: FramePlanLayer): boolean {
  if (front.blendMode !== 'normal') return false;
  if ((front.mask?.layers ?? []).some((mask) => mask.target.kind === 'alpha')) return false;
  if (front.transitions.length === 0 && front.opacity < OPAQUE) return false;
  const a = front.geometry;
  const b = behind.geometry;
  if (a?.left == null || a.top == null || a.width == null || a.height == null) return true;
  if (b?.left == null || b.top == null || b.width == null || b.height == null) return true;
  if (a.rotation % 180 !== 0) return false;
  return (
    a.left <= b.left + EDGE_SLACK_PX &&
    a.top <= b.top + EDGE_SLACK_PX &&
    a.left + a.width >= b.left + b.width - EDGE_SLACK_PX &&
    a.top + a.height >= b.top + b.height - EDGE_SLACK_PX
  );
}

/**
 * Prepare a project for the readings below.
 *
 * @param reviewed - The project as reviewed.
 * @param fps - The sequence rate every frame number is counted at.
 */
export function readScreen(reviewed: Project, fps: number): Screen {
  const project = readableProject(reviewed);
  const pictures = pictureClipsOf(project, fps);
  const byId = new Map(pictures.map((picture) => [picture.clip.id, picture]));
  const seen = new Map<number, readonly SeenLayer[]>();
  const at = (frame: number): readonly SeenLayer[] => {
    const known = seen.get(frame);
    if (known !== undefined) return known;
    // The middle of the frame, so a clip edge stored a rounding error off the grid still falls
    // on the side it was cut to.
    const plan = framePlanAt(
      project.timeline,
      project.assets,
      (frame + 0.5) / fps,
      project.resolution,
    );
    const visible: SeenLayer[] = [];
    // The plan lists layers back to front.
    for (const layer of [...plan.layers].reverse()) {
      if (layer.kind !== 'picture' || layer.role !== 'clip' || layer.matteOnly) continue;
      const picture = byId.get(layer.clipId ?? '');
      if (picture === undefined) continue;
      if (layer.transitions.length === 0 && layer.opacity <= INVISIBLE_OPACITY) continue;
      if (visible.some((front) => hides(front.layer, layer))) continue;
      visible.push({ picture, layer });
    }
    seen.set(frame, visible);
    return visible;
  };
  return { project, fps, pictures, at };
}

/** Where the whole source picture sits in the frame, as shares of it: a crop and a zoom alike. */
function framing(layer: FramePlanLayer, frame: { width: number; height: number }) {
  const { left, top, width, height, rotation } = layer.geometry ?? {};
  if (left == null || top == null || width == null || height == null) return undefined;
  const crop = layer.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const fullWidth = width / crop.width / frame.width;
  const fullHeight = height / crop.height / frame.height;
  return {
    width: fullWidth,
    height: fullHeight,
    left: left / frame.width - crop.x * fullWidth,
    top: top / frame.height - crop.y * fullHeight,
    rotation: rotation ?? 0,
  };
}

function sameFraming(a: SeenLayer, b: SeenLayer, frame: { width: number; height: number }) {
  const one = framing(a.layer, frame);
  const two = framing(b.layer, frame);
  if (one === undefined || two === undefined) return true;
  const ratio = (x: number, y: number): number => Math.max(x, y) / Math.min(x, y);
  return (
    ratio(one.width, two.width) < SAME_FRAMING_SCALE &&
    ratio(one.height, two.height) < SAME_FRAMING_SCALE &&
    Math.abs(one.left - two.left) < SAME_FRAMING_SHIFT &&
    Math.abs(one.top - two.top) < SAME_FRAMING_SHIFT &&
    Math.abs(one.rotation - two.rotation) < SAME_FRAMING_TILT_DEGREES
  );
}

// ---------------------------------------------------------------------------
// Whose words are in this clip?
// ---------------------------------------------------------------------------

/** Answers whether a stretch of an asset's own time has speech in it. */
export type SpokenIn = (assetId: string, fromSeconds: number, toSeconds: number) => boolean;

/**
 * Index the transcript by the asset that speaks it, so a clip can be asked about in a binary
 * search. Whether the sound is heard does not matter here: a muted talking head is still one.
 *
 * @param project - For the transcript and the assets an unattributed word may belong to.
 * @param isReal - Leaves out words nobody said (a speech-recognition loop).
 */
export function indexSpeech(project: Project, isReal: (word: TranscriptWord) => boolean): SpokenIn {
  const attributed = new Map<string, TranscriptWord[]>();
  const loose: TranscriptWord[] = [];
  for (const word of project.transcript) {
    if (!isReal(word)) continue;
    if (word.assetId == null) {
      loose.push(word);
      continue;
    }
    const own = attributed.get(word.assetId);
    if (own === undefined) attributed.set(word.assetId, [word]);
    else own.push(word);
  }
  for (const words of [loose, ...attributed.values()]) words.sort((a, b) => a.start - b.start);
  const looseOwners = speechAssetIdsFor(project.assets, project.transcript);
  const anyIn = (words: readonly TranscriptWord[], from: number, to: number): boolean => {
    let low = 0;
    let high = words.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (words[mid]!.start < from) low = mid + 1;
      else high = mid;
    }
    return low < words.length && words[low]!.start < to;
  };
  return (assetId, from, to) =>
    anyIn(attributed.get(assetId) ?? [], from, to) ||
    ((looseOwners?.has(assetId) ?? true) && anyIn(loose, from, to));
}

// ---------------------------------------------------------------------------
// Jump cuts
// ---------------------------------------------------------------------------

/** A visible cut from a shot to itself, with the framing unchanged. */
export interface JumpCut {
  readonly frame: number;
  readonly fromClipId: string;
  readonly toClipId: string;
  /** Asset seconds where the outgoing picture stops and the incoming one resumes. */
  readonly stopsAt: number;
  readonly resumesAt: number;
  /** Whether the source was measured and no cut was found between the two sides. */
  readonly isMeasuredShot: boolean;
}

export interface JumpCutLimits {
  /** Source skipped up to here is no edit at all: the footage runs on across the seam. */
  readonly continuousSeconds: number;
  /** Source skipped up to here is the same moment of the same shot, whatever it shows. */
  readonly sameMomentSeconds: number;
}

/**
 * Every cut a viewer sees as the picture jumping: the same source on both sides, material
 * missing between them, and the same framing.
 *
 * How much was removed does not decide it. Ten seconds out of a seated speaker jumps as hard as
 * one. What a long skip does not prove by itself is that the two sides are the same SHOT: a
 * travel or ride montage cut from one long camera file joins the same asset at every cut, and
 * those are different places. Speech on both sides is the evidence available without looking
 * that one person is still sitting in front of one camera, so past `sameMomentSeconds` both
 * sides must have some.
 *
 * A source that cuts between the two sides settles it: they are different shots, whoever speaks.
 *
 * @param cuts - Where each measured source cuts (`source-shots.ts`).
 */
export function visibleJumpCuts(
  screen: Screen,
  spokenIn: SpokenIn,
  limits: JumpCutLimits,
  cuts?: SourceCuts,
): readonly JumpCut[] {
  const { project, fps } = screen;
  const uses = new Map<string, number>();
  for (const { clip } of screen.pictures) uses.set(clip.assetId, (uses.get(clip.assetId) ?? 0) + 1);
  // Only a source used twice can be cut to itself, which skips a many-source montage outright.
  const edges = new Set(
    screen.pictures
      .filter(({ clip, kind }) => kind === 'video' && (uses.get(clip.assetId) ?? 0) > 1)
      .flatMap(({ startFrame, endFrame }) => [startFrame, endFrame]),
  );
  if (edges.size === 0) return [];
  const spans = new Map(
    buildTimelineMap(project.timeline).spans.map((span) => [span.clipId, span]),
  );
  const speaks = ({ clip }: PictureClip): boolean =>
    spokenIn(clip.assetId, clip.sourceStart, clip.sourceEnd);
  const jumps: JumpCut[] = [];
  for (const frame of [...edges].sort((a, b) => a - b)) {
    if (frame <= 0) continue;
    const pair = replacedBySameSource(screen.at(frame - 1), screen.at(frame));
    if (pair === undefined) continue;
    const { from, to } = pair;
    // A transition is one of the ways to soften a jump, so the cut under it is not bare.
    if (from.layer.transitions.length > 0 || to.layer.transitions.length > 0) continue;
    const sources = sourceTimesAt(spans, from.picture, to.picture, frame / fps);
    if (sources === undefined) continue;
    const skipped = Math.abs(sources.resumesAt - sources.stopsAt);
    if (skipped <= limits.continuousSeconds + TIME_SLACK_SECONDS) continue;
    if (skipped > limits.sameMomentSeconds && !(speaks(from.picture) && speaks(to.picture))) {
      continue;
    }
    const isSameShot = joinsSameSourceShot(
      cuts,
      from.picture.clip,
      to.picture.clip,
      frame / fps,
      fps,
    );
    if (isSameShot === false) continue;
    if (!sameFraming(from, to, project.resolution)) continue;
    jumps.push({
      frame,
      fromClipId: from.picture.clip.id,
      toClipId: to.picture.clip.id,
      ...sources,
      isMeasuredShot: isSameShot === true,
    });
  }
  return jumps;
}

/** The front-most picture that left the screen and the one from the same source that replaced it. */
function replacedBySameSource(
  before: readonly SeenLayer[],
  after: readonly SeenLayer[],
): { readonly from: SeenLayer; readonly to: SeenLayer } | undefined {
  const idOf = (seen: SeenLayer): string => seen.picture.clip.id;
  const stayed = new Set(before.map(idOf).filter((id) => after.some((seen) => idOf(seen) === id)));
  for (const from of before) {
    if (stayed.has(idOf(from)) || from.picture.kind !== 'video') continue;
    const to = after.find(
      (seen) => !stayed.has(idOf(seen)) && seen.picture.clip.assetId === from.picture.clip.assetId,
    );
    if (to !== undefined) return { from, to };
  }
  return undefined;
}

/** Where in the asset each side of a cut reads, at the cut. */
function sourceTimesAt(
  spans: ReadonlyMap<string, ClipSpan>,
  from: PictureClip,
  to: PictureClip,
  seconds: number,
): { readonly stopsAt: number; readonly resumesAt: number } | undefined {
  const outgoing = spans.get(from.clip.id);
  const incoming = spans.get(to.clip.id);
  if (outgoing === undefined || incoming === undefined) return undefined;
  return { stopsAt: sourceAt(outgoing, seconds), resumesAt: sourceAt(incoming, seconds) };
}

/**
 * The asset second a span reads at a sequence instant. At its own edges that is its in or out
 * point as stored: a speed ramp's rate varies, so running its nominal speed to the end lands
 * somewhere it never read.
 */
function sourceAt(span: ClipSpan, seconds: number): number {
  const reversed = span.speed < 0;
  const isAt = (edge: number): boolean => Math.abs(seconds - edge) <= EDGE_SLACK_SECONDS;
  if (!spanIsFrozen(span) && isAt(span.end)) return reversed ? span.sourceStart : span.sourceEnd;
  if (isAt(span.start)) return reversed ? span.sourceEnd : span.sourceStart;
  return spanSequenceToSource(span, seconds);
}

// ---------------------------------------------------------------------------
// Flash frames
// ---------------------------------------------------------------------------

/**
 * A whole shot shorter than this is a mistake whatever it shows.
 *
 * Fast edits do use a two or three frame flash of another shot on purpose. At 24 to 30 fps that
 * is 67 ms and up, so this catches one frame there and three at 60 fps.
 */
const STRAY_SHOT_SECONDS = 0.06;

/**
 * A leftover shorter than this is a mistake: a sliver of the shot beside it that a trim or a
 * ripple left behind, or the layer beneath showing for a moment between two cutaways.
 *
 * Nobody flashes a shot against itself, or uncovers a talking head for four frames, so the limit
 * can sit higher than for a whole shot. A sixth of a second is an eighth note at 180 BPM, under
 * the shortest cut a fast beat asks for: up to four frames at 30 fps.
 */
const LEFTOVER_SECONDS = 1 / 6;

/** A picture on screen too briefly to be read as a shot. */
export interface FlashFrame {
  readonly frame: number;
  readonly frames: number;
  readonly clipId: string;
}

const lastsUnder = (frames: number, seconds: number, fps: number): boolean =>
  frames / fps < seconds - TIME_SLACK_SECONDS;

/** Every picture that is on screen for only a flash, by the limits above. */
export function flashFrames(screen: Screen): readonly FlashFrame[] {
  const edges = [
    ...new Set(screen.pictures.flatMap(({ startFrame, endFrame }) => [startFrame, endFrame])),
  ].sort((a, b) => a - b);
  const isUnder = (frames: number, seconds: number): boolean =>
    lastsUnder(frames, seconds, screen.fps);
  /** What is on screen just before edge `i`, and from it on. Nothing plays outside the edges. */
  const upTo = (i: number): readonly SeenLayer[] => (i <= 0 ? [] : screen.at(edges[i]! - 1));
  const from = (i: number): readonly SeenLayer[] =>
    i >= edges.length - 1 ? [] : screen.at(edges[i]!);
  const spans = new Map(
    buildTimelineMap(screen.project.timeline).spans.map((span) => [span.clipId, span]),
  );
  /** The layer in a neighbouring stretch that this picture carries on in, if it does. */
  const carriesOn = (seen: SeenLayer, into: readonly SeenLayer[], edge: number) =>
    into.find((other) => {
      if (other.picture === seen.picture) return true;
      if (other.picture.clip.assetId !== seen.picture.clip.assetId) return false;
      const sources = sourceTimesAt(spans, seen.picture, other.picture, edge / screen.fps);
      return (
        sources !== undefined &&
        Math.abs(sources.stopsAt - sources.resumesAt) <= 1 / screen.fps + TIME_SLACK_SECONDS &&
        sameFraming(seen, other, screen.project.resolution)
      );
    });
  const found = new Map<string, FlashFrame>();
  for (let i = 0; i < edges.length - 1; i += 1) {
    if (!isUnder(edges[i + 1]! - edges[i]!, LEFTOVER_SECONDS)) continue;
    // Read at the middle: a shot fading in is not yet visible on its first frame.
    for (const seen of screen.at(Math.floor((edges[i]! + edges[i + 1]! - 1) / 2))) {
      let first = i;
      let last = i;
      let head: SeenLayer = seen;
      let tail: SeenLayer = seen;
      for (;;) {
        const earlier = carriesOn(head, upTo(first), edges[first]!);
        const later = carriesOn(tail, from(last + 1), edges[last + 1]!);
        if (earlier === undefined && later === undefined) break;
        if (earlier !== undefined) [head, first] = [earlier, first - 1];
        if (later !== undefined) [tail, last] = [later, last + 1];
        if (!isUnder(edges[last + 1]! - edges[first]!, LEFTOVER_SECONDS)) break;
      }
      const frames = edges[last + 1]! - edges[first]!;
      const { clip, startFrame, endFrame } = seen.picture;
      const isLeftover =
        endFrame - startFrame > frames ||
        [...upTo(first), ...from(last + 1)].some(
          (beside) => beside.picture.clip.assetId === clip.assetId,
        );
      if (!isUnder(frames, isLeftover ? LEFTOVER_SECONDS : STRAY_SHOT_SECONDS)) continue;
      const frame = edges[first]!;
      found.set(`${String(frame)}:${head.picture.clip.id}`, { frame, frames, clipId: clip.id });
    }
  }
  return [...found.values()];
}

/** A few frames of another shot of its own source, at one end of a clip. */
export interface StrayShot {
  readonly clipId: string;
  readonly edge: 'start' | 'end';
  /** Sequence frame of the first stray frame, and how many there are. */
  readonly frame: number;
  readonly frames: number;
  /** Source second of the cut they lie across. */
  readonly sourceCut: number;
}

/**
 * Every clip that begins or ends on a leftover of another shot of its source.
 *
 * {@link flashFrames} reads clips, and here the flash is inside one: the range runs a frame or
 * two across a cut the source already has. A split that plays straight on is left out, because
 * the stray frames belong to the shot beside them and the viewer sees only the source's own cut.
 *
 * @param cuts - Where each measured source cuts (`source-shots.ts`).
 */
export function strayShotFrames(
  screen: Screen,
  cuts: SourceCuts | undefined,
): readonly StrayShot[] {
  return screen.pictures.flatMap((picture) =>
    (['start', 'end'] as const).flatMap((edge) => strayShotAt(screen, cuts, picture, edge) ?? []),
  );
}

function strayShotAt(
  screen: Screen,
  cuts: SourceCuts | undefined,
  { clip, kind, startFrame, endFrame }: PictureClip,
  edge: StrayShot['edge'],
): StrayShot | undefined {
  const own = cuts?.[clip.assetId] ?? [];
  if (kind !== 'video') return undefined;
  if (!own.some((cut) => cut > clip.sourceStart && cut < clip.sourceEnd)) return undefined;
  const { fps } = screen;
  const inward = edge === 'start' ? 1 : -1;
  const edgeFrame = edge === 'start' ? startFrame : endFrame - 1;
  const shotOf = (shown: Clip, frame: number) => sourceShotAt(cuts, shown, frame / fps, fps);
  const stray = shotOf(clip, edgeFrame);
  let frames = 1;
  while (shotOf(clip, edgeFrame + inward * frames) === stray) {
    frames += 1;
    if (!lastsUnder(frames, LEFTOVER_SECONDS, fps)) return undefined;
  }
  const main = shotOf(clip, edgeFrame + inward * frames);
  // Half the clip or more is the shot, not a leftover on it.
  if (stray === undefined || main === undefined || frames * 2 >= endFrame - startFrame) {
    return undefined;
  }
  if (!screen.at(edgeFrame).some((seen) => seen.picture.clip.id === clip.id)) return undefined;
  const beside = edgeFrame - inward;
  const isCarriedOn =
    beside >= 0 &&
    screen
      .at(beside)
      .some(
        ({ picture }) =>
          picture.clip.assetId === clip.assetId && shotOf(picture.clip, beside) === stray,
      );
  if (isCarriedOn) return undefined;
  return {
    clipId: clip.id,
    edge,
    frame: Math.min(edgeFrame, edgeFrame + inward * (frames - 1)),
    frames,
    sourceCut: own[stray < main ? main - 1 : main]!,
  };
}

/** A stray in words, after the clip's name: shared by the edit's result and the check. */
export function strayShotWords({ edge, frames, sourceCut }: StrayShot): string {
  return (
    `${edge === 'start' ? 'opens' : 'ends'} with ${String(frames)} ` +
    `frame${frames === 1 ? '' : 's'} of another shot ` +
    `(its source cuts at ${String(Math.round(sourceCut * 1000) / 1000)}s)`
  );
}

// ---------------------------------------------------------------------------
// Short holes
// ---------------------------------------------------------------------------

/** A few frames with no picture on any shown lane. */
export interface BlackHole {
  readonly frame: number;
  readonly frames: number;
}

/**
 * Holes in the picture shorter than `underFrames`, at the head or between two shots.
 *
 * Longer ones and the tail belong to `picture_coverage`. Two authored beats are left out: a
 * shot that fades to or from black there, and text or a shape written for the black, which is
 * one that spends at least half its own time in the hole. A watermark or a lower third that
 * merely runs across it is not.
 */
export function shortBlackHoles(screen: Screen, underFrames: number): readonly BlackHole[] {
  const holes: BlackHole[] = [];
  let cursor = 0;
  for (const { startFrame, endFrame } of screen.pictures) {
    const frames = startFrame - cursor;
    if (frames > 0 && frames < underFrames) holes.push({ frame: cursor, frames });
    cursor = Math.max(cursor, endFrame);
  }
  if (holes.length === 0) return holes;
  const fades = authoredBlackFrames(screen.project);
  const cards = cardsOverPicture(screen.project);
  return holes.filter(({ frame, frames }) => {
    if ((frame > 0 && fades(frame - 1)) || fades(frame + frames)) return false;
    const from = frame / screen.fps;
    const to = (frame + frames) / screen.fps;
    return !cards.some(
      (card) => Math.min(card.end, to) - Math.max(card.start, from) >= (card.end - card.start) / 2,
    );
  });
}

/** Text, shapes and stickers on shown lanes: what an editor puts on black on purpose. */
function cardsOverPicture(project: Project): readonly Clip[] {
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  return project.timeline.tracks
    .filter((track) => track.hidden !== true)
    .flatMap((track) =>
      track.clips.filter((clip) => {
        const kind = clipKindOf(clip, track, assets);
        return kind === 'text' || kind === 'shape' || isElementAsset(assets.get(clip.assetId));
      }),
    );
}
