/**
 * Where an agent placement of picture media actually goes.
 *
 * ## Why this exists
 *
 * Clips on one track can never overlap, so picture laid over picture needs a lane, and the
 * lane has to sit IN FRONT of what it covers or the new clip is composited behind it and
 * never seen. The export composites every picture track bottom-up with alpha and blend modes
 * (`render/compiler.py`), and since ADR 0180 the program monitor composites the same frame
 * plan in every build, so where a clip lands is the only question left: the monitor and the
 * export agree about any stack.
 *
 * ## What this module does about it
 *
 * - Any placement over existing picture lands on a layer in FRONT of everything it covers —
 *   an existing one when there is a usable one, otherwise a new layer opened at the visual
 *   front in the same patch, so it applies atomically and one undo removes both. That holds
 *   for a full-frame cutaway and for a scaled, positioned, cropped, faded, blended or masked
 *   one alike: picture-in-picture, a blurred-fill foreground and a split-screen panel are
 *   ordinary layered edits.
 * - A lane the caller names BEHIND a cut-out is kept: the backdrop shows round the subject, and
 *   in front it would hide the very cut-out it is for. A copy of the cut-out's own shot goes
 *   behind it whatever lane is named ({@link PictureCandidate.behindDepth}).
 * - A FRESH placement whose only problem is its shape gets the cover crop that makes it fill
 *   the frame (see {@link PicturePlacement.crop}), unless its caller chose the geometry.
 * - A placement that would hide what it covers is refused when it would swallow another
 *   cutaway whole (run `137d8fd0`): that clip would never be seen, which is a real defect
 *   whatever the monitor can show.
 * - `add_stock` asks for `cutawaysOnly`: its one job is a full-frame cutaway at a moment, it
 *   takes no geometry, and a stock clip that could not hide what it covers would leave the
 *   footage showing round its edges. That refusal names the route that CAN layer it.
 *
 * ADR 0140 refused every stacked placement, ADR 0169 allowed full-frame ones, and ADR 0170
 * made coverage a relation ({@link coverageVerdict}); all three were reasoned from a monitor
 * that painted one picture layer. ADR 0180's amendment of 2026-09-29 records the lift.
 *
 * Manual UI editing is deliberately out of scope: a person dragging a clip onto a second
 * layer can see both, chose it, and owns the result.
 *
 * ## Why it is not `editor-core`'s `picturePlacementConflict`
 *
 * That predicate measures occupancy over the whole timeline, including the
 * target track, because the Stock panel and `add_stock` pick the track
 * themselves and cannot be handed a new one. Here the track is named by the
 * caller and CAN be replaced — including when the named lane is itself where the
 * picture already is (AL45, below).
 */
import {
  masksOf,
  type Asset,
  type Clip,
  type CropRect,
  type Project,
  type Track,
} from '@framepilot/timeline-schema';
import type { Operation } from '@framepilot/editor-core';
import {
  assetHasSound,
  buildTimelineMap,
  clipRenderKind,
  coverageVerdict,
  isElementAsset,
  LANE_OVERLAP_EPSILON,
  mapTranscript,
  speechAssetIdsFor,
  snapSecondsToFrame,
  trackHasRoomFor,
  type CoverageVerdict,
  type FullFrameOpaqueFields,
  type ShapedClip,
  type SourceShape,
  nextNamedLaneId,
} from '@framepilot/editor-core';
import { spanIsHeard } from '../audible-sound.js';
import { projectNames } from '../names.js';
import { clipKindOf } from '../project-index.js';
import { timelineDurationSeconds } from '../state-block.js';
import { ToolRefusalError } from '../tool-refusal.js';

/** Clip kinds that are picture: they composite as layers of the frame. */
const PICTURE_KINDS: ReadonlySet<string> = new Set(['video', 'image']);

/** A placement to test: where it would land, and for how long. */
export interface PictureCandidate {
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  readonly assetId: string;
  /**
   * A clip already on the timeline that this candidate IS (a `move_clip`), so it
   * cannot conflict with itself sitting at its old position.
   */
  readonly ignoreClipId?: string;
  /**
   * The caller CHOSE this placement's geometry (`add_clip` with `crop`, including `null` for
   * the whole picture), so the placer never writes a cover crop over it. A blurred-fill
   * foreground is the same shot fitted whole over a cover-cropped copy of itself, and a
   * placer that "fixed" its bars would put back the very crop the recipe exists to avoid.
   */
  readonly keepGeometry?: boolean;
  /**
   * The compositing the placed clip will carry, when it is not a plain placement.
   *
   * `add_clip`/`add_clips` compute their crop (the auto-reframe, or the one the caller
   * named) BEFORE asking and pass it, because a crop is geometry: it decides whether the
   * clip hides what it covers, and so whether it can bury a cutaway. `move_clip` moves a
   * clip that already exists and may carry any compositing, so it passes the real one.
   */
  readonly compositing?: FullFrameOpaqueFields;
  /**
   * The slot of the cut-out this placement is the background of. It then lands behind that
   * track, on the lane named when that is behind it and nothing uncut lies between, and
   * otherwise on the nearest one that is, or on a new one directly behind the cut-out.
   */
  readonly behindDepth?: number;
}

/** One existing picture clip the candidate would sit on top of. */
export interface PictureConflict {
  readonly clipId: string;
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  /** The conflicting track's z-order slot — 0 is the visual front. */
  readonly depth: number;
  /** The covered clip's asset, so a refusal can name the file rather than the clip id. */
  readonly assetId: string;
  /**
   * The covered clip and its measured source shape, ready for
   * {@link coverageVerdict}. Coverage is a relation (ADR 0170): deciding it needs
   * the shape of what is under the candidate, not only the candidate's own
   * compositing, so the conflict list carries it rather than making the caller
   * re-derive it from the project.
   */
  readonly shaped: ShapedClip;
}

/**
 * An asset's measured source shape, or `undefined` when nothing probed it.
 *
 * Both dimensions or neither: half a shape is not a shape, and `Asset.media.width/height`
 * are "honestly absent rather than guessed at" since schema v21.
 */
export function sourceShapeOf(project: Project, assetId: string): SourceShape | undefined {
  const media = (project.assets ?? []).find((asset) => asset.id === assetId)?.media;
  const width = media?.width;
  const height = media?.height;
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  if (width <= 0 || height <= 0) return undefined;
  return { width, height };
}

/** Only `video` layers carry the picture chain; overlay/caption/audio composite separately. */
function carriesPicture(track: Track): boolean {
  return track.type === undefined || track.type === 'video';
}

/**
 * Every picture clip the candidate would sit over, in timeline order — on every picture
 * lane, the one it names included.
 *
 * Touching edges do not count: butting a cutaway against the clip before it is
 * exactly what an editor does.
 *
 * The NAMED lane counts too (AL45). Two clips cannot share a lane at one time, so picture
 * already on the lane the caller named is picture the candidate covers, and it goes in front
 * like any other — which is what `add_clip` promises. This used to skip the named lane and
 * leave the overlap to the validator, and only a same-shot copy (a blurred-fill foreground,
 * AL39) was let through. Harness run 18 named `V1` for three split-screen panels over the
 * two V1 clips at 18.4–20.3s, nothing else was on screen there, so the placer found no
 * conflict, kept `V1`, and the validator refused all three.
 *
 * On every lane the overlap is judged on the frame grid the patch is snapped to
 * ({@link overlapsOnceSnapped}), so a placement that will butt against its neighbour once
 * snapped does not cover it.
 *
 * A non-picture candidate — a text overlay, a caption, an audio bed —
 * conflicts with nothing here by construction,
 * because those composite outside the picture chain and stacking them is the
 * whole reason layers exist.
 *
 * @param project - The project as the tool currently holds it.
 * @param candidate - The placement under test.
 * @returns The overlapping picture clips, or an empty array when there are none.
 */
export function pictureOverlapAcross(
  project: Project,
  candidate: PictureCandidate,
): readonly PictureConflict[] {
  if (!(candidate.end > candidate.start)) return [];
  const assetById = new Map<string, Asset>(
    (project.assets ?? []).map((asset) => [asset.id, asset]),
  );
  // The candidate's own kind, derived exactly as a placed clip's would be.
  const lane = project.timeline.tracks.find((track) => track.id === candidate.trackId);
  const candidateKind = clipRenderKind(
    candidate.assetId,
    assetById.get(candidate.assetId)?.kind,
    lane?.type,
  );
  if (!PICTURE_KINDS.has(candidateKind)) return [];

  const conflicts: PictureConflict[] = [];
  const overlaps = overlapsOnceSnapped(project, candidate);
  project.timeline.tracks.forEach((track, depth) => {
    if (!carriesPicture(track)) return;
    for (const clip of track.clips) {
      if (clip.id === candidate.ignoreClipId) continue;
      if (!PICTURE_KINDS.has(clipKindOf(clip, track, assetById))) continue;
      if (!overlaps(clip)) continue;
      conflicts.push({
        clipId: clip.id,
        trackId: track.id,
        start: clip.start,
        end: clip.end,
        depth,
        assetId: clip.assetId,
        shaped: { clip, source: sourceShapeOf(project, clip.assetId) },
      });
    }
  });
  return conflicts.sort((a, b) => a.start - b.start);
}

/** The candidate's span on the frame grid the patch is snapped to. */
function snappedSpan(
  project: Project,
  candidate: PictureCandidate,
): { readonly start: number; readonly end: number } {
  return {
    start: snapSecondsToFrame(candidate.start, project.fps),
    end: snapSecondsToFrame(candidate.end, project.fps),
  };
}

/**
 * Does a clip share time with the candidate once the patch is snapped? Touching edges do not.
 *
 * The clips already sit on the frame grid; the candidate's times are the model's, written to
 * three decimals, and are snapped when the patch is assembled (`quantizePatch`). Comparing the
 * raw times would lift a placement that ends 3 ms inside its neighbour and butts against it once
 * snapped. It did so against other lanes until run `skate-hype-10`: a background asked for up to
 * 32.767s ran 0.3 ms past the cut at 32.7667s, the uncut next shot counted as picture in front of
 * it, and five correct calls were refused. The slack is the lane pickers' own
 * ({@link LANE_OVERLAP_EPSILON}), so the two agree about what "room" means.
 */
function overlapsOnceSnapped(
  project: Project,
  candidate: PictureCandidate,
): (clip: Clip) => boolean {
  const { start, end } = snappedSpan(project, candidate);
  return (clip) =>
    clip.start < end - LANE_OVERLAP_EPSILON && clip.end > start + LANE_OVERLAP_EPSILON;
}

/** Does the clip's own mask cut a shape out of it, so that what is behind it shows? */
export function isCutOut(clip: Pick<Clip, 'masks'>): boolean {
  return masksOf(clip).some((mask) => mask.enabled && mask.target.kind === 'alpha');
}

/** Can the candidate go on this lane: a picture lane that renders, takes edits and has room? */
function laneTakes(project: Project, lane: Track, candidate: PictureCandidate): boolean {
  if (!carriesPicture(lane) || lane.hidden === true || lane.locked === true) return false;
  const { start, end } = snappedSpan(project, candidate);
  // A clip being moved along its own lane is not in its own way.
  const others = lane.clips.filter((clip) => clip.id !== candidate.ignoreClipId);
  return trackHasRoomFor({ ...lane, clips: others }, start, end);
}

/**
 * Whether the lane a placement names is seen behind cut-outs: there is a cut-out in front of it
 * at that moment, nothing there but cut-outs, and room on the lane.
 *
 * This is the backdrop of "the subject in colour over a treated background". Lifting it in front,
 * as every other placement over picture is, buried the subject under its own background.
 *
 * @param project - The project as the tool currently holds it.
 * @param candidate - The placement under test.
 */
export function isSeenBehindCutOuts(project: Project, candidate: PictureCandidate): boolean {
  const depth = project.timeline.tracks.findIndex((track) => track.id === candidate.trackId);
  const lane = project.timeline.tracks[depth];
  if (!lane || !laneTakes(project, lane, candidate)) return false;
  const inFront = pictureOverlapAcross(project, candidate).filter((c) => c.depth < depth);
  return inFront.length > 0 && inFront.every((conflict) => isCutOut(conflict.shaped.clip));
}

/** A time in the refusal sentence: whole seconds stay whole, the rest keep 2dp. */
function timeText(seconds: number): string {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(2).replace(/0+$/, '');
}

/**
 * The `cutawaysOnly` refusal, worded once: a stock cutaway that would not hide what it covers.
 *
 * It names the offending clip and track, says which property of the placement leaves the
 * footage showing, and gives the ways out. Deliberately NOT "try a different track" — every
 * track has the same answer, and a run told otherwise walks the placement across layers one
 * at a time.
 *
 * The reason comes from {@link CoverageVerdict} rather than being re-derived here. A second
 * copy of "which test failed first" would drift from the one that actually decides, and the
 * way it would drift is that the refusal starts naming a property the placement does not
 * have.
 *
 * @param project - The project, for the asset's name and measured shape.
 * @param candidate - The refused placement.
 * @param conflicts - What it would have covered, from {@link pictureOverlapAcross}.
 * @param verdict - Why it would not hide them.
 */
export function pictureOverlapRefusal(
  project: Project,
  candidate: PictureCandidate,
  conflicts: readonly PictureConflict[],
  verdict: CoverageVerdict,
): string {
  const first = conflicts[0];
  /* v8 ignore next 2 -- callers only build a refusal from a non-empty conflict list and a
     failed verdict */
  if (!first || verdict.hides) return '';
  const others = conflicts.length > 1 ? ` (and ${String(conflicts.length - 1)} more)` : '';
  const file = projectNames(project).asset(candidate.assetId);
  const head =
    `Refused: "${file}" at ${timeText(candidate.start)}–${timeText(candidate.end)}s ` +
    `would sit on top of ${first.clipId} on ${first.trackId}${others}, and `;
  // Why a cutaway has to hide what it covers — an editorial rule, not a limit of the monitor,
  // which composites any stack (ADR 0180).
  const rule =
    'A stock cutaway placed at a moment replaces the picture there, so it has to hide what ' +
    'it covers. ';
  // The alternative that is legal WHATEVER the shapes are: a cutaway on the same track has
  // nothing under it to show round its edges.
  const hole =
    `cut a hole for it: split at ${timeText(candidate.start)}s and ` +
    `${timeText(candidate.end)}s and add it on the same track as a cutaway.`;
  // The route that layers it as it is: the bin, then add_clip, which puts any picture on a
  // front layer and takes a crop.
  const layered =
    ' To layer it as it is (picture-in-picture, a window), call add_stock without atSeconds ' +
    'and place it with add_clip.';

  if (verdict.reason === 'leaks') {
    const shape = sourceShapeOf(project, candidate.assetId);
    const size = shape ? `${String(shape.width)}x${String(shape.height)}` : 'letterboxed';
    return (
      `${head}"${file}" is ${size} and ${verdict.detail ?? 'it does not cover them'}. ` +
      `${rule}${hole.charAt(0).toUpperCase() + hole.slice(1)}${layered}`
    );
  }

  if (verdict.reason === 'unmeasured') {
    const covered = verdict.detail ?? first.clipId;
    // Never a crop: cropping to a shape nobody measured is a guess, and a wrong guess here
    // throws away picture in the wrong axis.
    const unknown =
      sourceShapeOf(project, candidate.assetId) === undefined
        ? `"${file}" has not been measured, so nothing can tell whether it covers ${covered}`
        : `${covered} has not been measured, so nothing can tell whether "${file}" covers it`;
    return (
      `${head}${unknown}. ${rule}Either ${hole} Or place it again once the engine has ` +
      "measured it — `list_assets` shows an asset's orientation and aspect instead of " +
      `\`shape: "unmeasured"\` once it has.${layered}`
    );
  }

  /* v8 ignore next 6 -- a stock placement carries no compositing of its own, so only the
     geometry arms above can refuse it; kept so the sentence is total over the verdict */
  const opacity =
    verdict.reason === 'blend'
      ? `it blends with what is under it (blendMode "${verdict.detail ?? ''}")`
      : verdict.reason === 'keyframes'
        ? 'it carries transform keyframes (a scaled, moved or faded layer)'
        : 'it carries a mask or a transition, so part of the frame shows through it';
  return `${head}${opacity}. ${rule}Either ${hole}${layered}`;
}

/** How a placer treats a placement that would not hide what it covers. */
export interface PicturePlacerOptions {
  /**
   * Refuse it (`picture_over_picture`) instead of layering it. `add_stock` asks for this: it
   * places a full-frame cutaway at a moment and takes no geometry, so a stock clip that could
   * not hide the footage under it would leave that footage showing round its edges. Every
   * other caller layers such a placement in front, as picture-in-picture.
   */
  readonly cutawaysOnly?: boolean;
}

/** A resolved picture placement: the lane it lands on, and what must exist first. */
export interface PicturePlacement {
  /** The lane the clip should be placed on. */
  readonly trackId: string;
  /**
   * Ops that must precede the placement. Empty when an existing lane was used; a
   * single `add_layer` when a front layer had to be opened. They ride the SAME
   * patch as the placement, so it applies atomically and one undo removes both.
   */
  readonly setupOps: readonly Operation[];
  /**
   * The cover crop the placer applied on the candidate's behalf so that it hides what it
   * covers — present only when the candidate came in uncropped, did not choose its own
   * geometry ({@link PictureCandidate.keepGeometry}), and would otherwise have letterboxed
   * over the picture it covers. The caller MUST write it onto the placed clip (`set_clip_crop` in the same
   * patch); the lane was chosen on the strength of it.
   *
   * WHY the placer does this rather than refusing: the refusal it replaces said "add it,
   * then set_clip_crop with crop {…}" — and the add was the thing being refused. Run
   * `cc907070` tried the same 1080x2048 stock clip nine times over a 1080x1920 sequence,
   * was told that sentence nine times, and never placed it. The crop is fully determined by
   * two measured shapes; there is nothing for the model to decide, so the runtime decides
   * it, and the `set_clip_crop` in the diff is how the editor sees that it did.
   */
  readonly crop?: CropRect;
}

/**
 * A non-colliding, self-describing id for an auto-opened layer.
 *
 * Deterministic so the same placement produces the same patch twice — the
 * property the patch/undo contract and the golden tests both rely on.
 */
function nextOpenedLayerId(
  project: Project,
  opened: readonly string[],
  holds: 'cutaway' | 'background',
): string {
  const lanes = [...project.timeline.tracks, ...opened.map((id) => ({ id }) as Track)];
  return nextNamedLaneId({ tracks: lanes }, holds);
}

/**
 * Resolves picture placements for one tool call, remembering what it has already
 * promised.
 *
 * Stateful by design and scoped to one call, exactly like `editor-core`'s
 * {@link createLaneAllocator}: `add_clips` builds every operation against the
 * timeline as it was before the call, so two entries that both need a front layer
 * would each open one and the patch would carry two `add_layer` ops with the same
 * id. The placer books each span as it hands it out, so a batch lays down exactly
 * like a sequence of single calls. Across CALLS the orchestrator threads the
 * turn's speculative working copy (`executeToolCalls`), so the second call sees
 * the layer the first opened.
 *
 * @param project - The project the placements are being planned against.
 * @param options - See {@link PicturePlacerOptions}.
 */
export function createPicturePlacer(
  project: Project,
  options: PicturePlacerOptions = {},
): {
  place: (candidate: PictureCandidate) => PicturePlacement;
} {
  /** Spans booked during this call, per lane id, on top of what the timeline holds. */
  const booked = new Map<string, { start: number; end: number }[]>();
  /** Front layers opened during this call, newest first (each went in at `frontPictureIndex`). */
  const opened: string[] = [];
  /** Lanes opened during this call directly behind the track at `behind` (a pre-call slot). */
  const openedBehind: { readonly id: string; readonly behind: number }[] = [];
  /** Where a new front layer opens: just in front of the front-most picture lane. */
  const frontPictureIndex = Math.max(0, project.timeline.tracks.findIndex(carriesPicture));
  /**
   * Picture handed out by THIS call, in order.
   *
   * The burial check reads the pre-call project, so without this a batch could not see
   * itself: in run `137d8fd0` entry 2 of an `add_clips` covered entry 1 end to end, and
   * entry 1 was not on the timeline yet to be found as a conflict.
   */
  const placedThisCall: PlacedThisCall[] = [];

  const bookedHasRoom = (trackId: string, start: number, end: number): boolean =>
    !(booked.get(trackId) ?? []).some((span) => span.start < end && span.end > start);

  const book = (trackId: string, start: number, end: number): void => {
    const spans = booked.get(trackId);
    if (spans) spans.push({ start, end });
    else booked.set(trackId, [{ start, end }]);
  };

  /** Can a clip spanning `[start, end)` land on this existing lane and be seen? */
  const usableLane = (track: Track, start: number, end: number, frontOf: number): boolean => {
    const depth = project.timeline.tracks.indexOf(track);
    if (depth >= frontOf) return false; // behind the picture it must cover: invisible
    if (!carriesPicture(track)) return false;
    // A hidden lane renders nothing and a locked one refuses the edit; landing on
    // either would report success and produce no picture (the same bargain
    // `createLaneAllocator` refuses).
    if (track.hidden === true || track.locked === true) return false;
    return trackHasRoomFor(track, start, end) && bookedHasRoom(track.id, start, end);
  };

  /** The lane for the background of the cut-out at `cutOut`: see {@link PictureCandidate.behindDepth}. */
  const laneBehind = (candidate: PictureCandidate, cutOut: number): PicturePlacement => {
    const { tracks } = project.timeline;
    // Uncut picture between the cut-out and a lane would hide the background there.
    const hiding = pictureOverlapAcross(project, candidate)
      .filter((conflict) => conflict.depth > cutOut && !isCutOut(conflict.shaped.clip))
      .reduce((nearest, conflict) => Math.min(nearest, conflict.depth), Infinity);
    const usable = tracks.filter(
      (track, depth) =>
        depth > cutOut &&
        depth < hiding &&
        laneTakes(project, track, candidate) &&
        bookedHasRoom(track.id, candidate.start, candidate.end),
    );
    const lane =
      usable.find((track) => track.id === candidate.trackId) ??
      openedBehind.find(
        ({ id, behind }) => behind === cutOut && bookedHasRoom(id, candidate.start, candidate.end),
      ) ??
      usable[0];
    if (lane) return { trackId: lane.id, setupOps: [] };
    const layerId = nextOpenedLayerId(
      project,
      openedBehind.map(({ id }) => id),
      'background',
    );
    // Lanes this call already opened nearer the viewer have pushed the cut-out back a slot each.
    const pushed = opened.length + openedBehind.filter(({ behind }) => behind < cutOut).length;
    openedBehind.push({ id: layerId, behind: cutOut });
    return {
      trackId: layerId,
      setupOps: [{ type: 'add_layer', layerId, layerType: 'video', atIndex: cutOut + pushed + 1 }],
    };
  };

  return {
    place(candidate) {
      /** Book the span AND remember it, so a later entry in the same call can see it. */
      const take = (trackId: string, isCutaway: boolean): void => {
        book(trackId, candidate.start, candidate.end);
        placedThisCall.push({
          trackId,
          start: candidate.start,
          end: candidate.end,
          assetId: candidate.assetId,
          isCutaway,
        });
      };
      if (candidate.behindDepth !== undefined) {
        const placement = laneBehind(candidate, candidate.behindDepth);
        take(placement.trackId, false);
        return placement;
      }
      const conflicts = pictureOverlapAcross(project, candidate);
      if (conflicts.length === 0) {
        take(candidate.trackId, false);
        return { trackId: candidate.trackId, setupOps: [] };
      }
      if (
        isSeenBehindCutOuts(project, candidate) &&
        bookedHasRoom(candidate.trackId, candidate.start, candidate.end)
      ) {
        take(candidate.trackId, false);
        return { trackId: candidate.trackId, setupOps: [] };
      }
      // Coverage is a relation (ADR 0170): the front clip's compositing AND its fitted
      // rect against every rect it covers, in this project's frame. It no longer decides
      // WHETHER a placement lands (every stack previews as it exports, ADR 0180); it decides
      // whether a fresh placement gets a cover crop, and whether it can bury a cutaway.
      const source = sourceShapeOf(project, candidate.assetId);
      const behind = conflicts.map((conflict) => conflict.shaped);
      const verdictFor = (compositing: FullFrameOpaqueFields): CoverageVerdict =>
        coverageVerdict(
          { clip: { ...compositing, assetId: candidate.assetId }, source },
          behind,
          project.resolution,
        );
      let verdict = verdictFor(candidate.compositing ?? {});
      // A FRESH placement whose only problem is its shape gets the crop that fixes it — see
      // {@link PicturePlacement.crop}. A `move_clip` (`ignoreClipId`) keeps the compositing
      // it already carries, which the editor may have chosen, and a caller that chose its
      // own geometry (`keepGeometry`) keeps that.
      let appliedCrop: CropRect | undefined;
      if (
        !verdict.hides &&
        verdict.reason === 'leaks' &&
        verdict.coverCrop !== undefined &&
        candidate.ignoreClipId === undefined &&
        candidate.keepGeometry !== true &&
        candidate.compositing?.crop === undefined
      ) {
        const cropped = verdictFor({ ...(candidate.compositing ?? {}), crop: verdict.coverCrop });
        if (cropped.hides) {
          appliedCrop = verdict.coverCrop;
          verdict = cropped;
        }
      }
      if (!verdict.hides && options.cutawaysOnly === true) {
        throw new ToolRefusalError(pictureOverlapRefusal(project, candidate, conflicts, verdict), {
          refusalCause: 'picture_over_picture',
        });
      }
      const withCrop = (placement: PicturePlacement): PicturePlacement =>
        appliedCrop === undefined ? placement : { ...placement, crop: appliedCrop };
      // A FULL-FRAME placement is about to be lifted in front of everything it covers.
      // Before that: is anything it covers a cutaway it would swallow whole? Covering the
      // base A-roll is what a cutaway is for (ADR 0169) and stays legal; burying another
      // cutaway end to end is a clip nobody will ever see, and run `137d8fd0` did it thirteen
      // times at t=0 while reading `completed` every time. A window — see-through, scaled,
      // or cropped smaller than the frame — is a layered look still being built: a
      // split-screen panel lands centred and is moved afterwards, and refusing it for the
      // panel it briefly sits on would refuse the split.
      const front: ShapedClip = {
        clip: { ...(candidate.compositing ?? {}), ...(appliedCrop ? { crop: appliedCrop } : {}) },
        source,
      };
      // An unmeasured pair counts as hiding here exactly as it does in `occludes`: nothing can
      // say the bars miss the cutaway, and a burial nobody measured is still a burial.
      const hidesCovered = verdict.hides || verdict.reason === 'unmeasured';
      if (hidesCovered && occludes(project, front, wholeFrame(project))) {
        const buried = buriedCutaways(project, candidate, conflicts, placedThisCall);
        if (buried.length > 0) {
          throw new ToolRefusalError(hidesCutawayRefusal(project, candidate, buried), {
            refusalCause: 'hides_a_cutaway',
          });
        }
      }
      // Everything it covers must end up BEHIND it, so the lane has to sit in
      // front of the front-most thing it covers.
      const frontOf = conflicts.reduce((min, c) => Math.min(min, c.depth), Infinity);

      // The lane the caller named wins whenever it can be seen — the agent chose
      // it, and relocating a placement it did not ask to relocate is its own kind
      // of wrong. When the picture it covers is ON that lane, the lane has no room there
      // and cannot be in front of itself, so `usableLane` passes it over.
      const named = project.timeline.tracks.find((track) => track.id === candidate.trackId);
      if (named && usableLane(named, candidate.start, candidate.end, frontOf)) {
        take(named.id, true);
        return withCrop({ trackId: named.id, setupOps: [] });
      }
      // Then any lane already in front with room — front-most first, since
      // `tracks` is ordered front to back. This is what stops a montage opening a
      // fresh layer per clip: the second entry reuses the first entry's lane.
      const reusableOpen = opened.find((id) => bookedHasRoom(id, candidate.start, candidate.end));
      if (reusableOpen !== undefined) {
        take(reusableOpen, true);
        return withCrop({ trackId: reusableOpen, setupOps: [] });
      }
      const existing = project.timeline.tracks.find((track) =>
        usableLane(track, candidate.start, candidate.end, frontOf),
      );
      if (existing) {
        take(existing.id, true);
        return withCrop({ trackId: existing.id, setupOps: [] });
      }
      // Nothing usable: open a video layer in front of every picture lane. `video`
      // rather than `overlay` deliberately — a clip's kind comes from its asset,
      // so an `overlay` lane holding picture would still composite as picture at
      // export while this module's own occupancy scan stopped counting it, and the
      // next placement would be told the time was free.
      //
      // In front of the PICTURE, not in front of everything: a sticker, shape or title on
      // a graphics lane above the footage sits above a cutaway too. Index 0 put the b-roll
      // over them, and the export and the preview both stack by index (plan/elements 12 F).
      // Every conflict is on a picture lane, so this index is still in front of them all,
      // and each layer opened later in the call goes in front of the one before, as before.
      const layerId = nextOpenedLayerId(project, opened, 'cutaway');
      opened.unshift(layerId);
      take(layerId, true);
      return withCrop({
        trackId: layerId,
        setupOps: [{ type: 'add_layer', layerId, layerType: 'video', atIndex: frontPictureIndex }],
      });
    },
  };
}

/**
 * Float slack for comparing frame-quantized times. Cut points land on the grid, so any
 * real gap is at least one frame wide and nothing this small is ever an editorial gap.
 */
const COVERAGE_EPSILON = 1e-6;

/**
 * Does `front` hide `covered` wherever the two overlap in time?
 *
 * Picture in front of a clip hides it only when the front layer is opaque and its fitted rect
 * contains the covered one's ({@link coverageVerdict}). A picture-in-picture, a fitted
 * blurred-fill foreground, a split-screen panel or a blended texture sits in front of the
 * picture it covers and hides none of it. Counting every clip in front as a cover was right
 * only while the agent could stack nothing else, and after the lift it would report the
 * A-roll under a picture-in-picture as buried.
 *
 * A covered clip that carries keyframes sits wherever they put it — a split-screen panel moved
 * to the top third, a window drifting across the frame — and the fitted-rect comparison only
 * knows the centred fit. So only a front layer that fills the WHOLE frame is sure to hide it.
 *
 * An UNMEASURED pair counts as hiding: nothing can say the bars miss it, and a cutaway nobody
 * measured is far more often full-frame b-roll than a window, so the hidden-picture advisory
 * errs toward saying so.
 *
 * @param project - For the measured shapes and the frame.
 * @param front - The clip nearer the viewer, or the compositing a placement would carry.
 * @param covered - What it sits over.
 */
function occludes(project: Project, front: ShapedClip, covered: ShapedClip): boolean {
  const target = (covered.clip.keyframes ?? []).length > 0 ? wholeFrame(project) : covered;
  const verdict = coverageVerdict(front, [target], project.resolution);
  return verdict.hides || verdict.reason === 'unmeasured';
}

/**
 * A stand-in for "a clip that fills the frame", for asking whether a lane is covered before
 * anything is on it: a measured source of exactly the frame's shape, fitted to all of it.
 */
function wholeFrame(project: Project): ShapedClip {
  return { clip: {}, source: project.resolution };
}

/**
 * The video tracks that picture IN FRONT of them already covers end to end — so
 * anything placed there would be composited behind it and never seen.
 *
 * ## Why the state summary needs this
 *
 * `arrangementLine` renders `b_roll [video] empty; v_main [video] 1 clips 0–49.77s` every
 * turn. In run `369e8c82` that was a standing invitation: an empty video track reads as a
 * free layer, and the run took it four times. Under ADR 0140 each attempt met a refusal;
 * under ADR 0169 the placement succeeds but is *lifted* to a new front layer, which is a
 * better outcome and still not what the line described. Either way the summary is what the
 * model plans from, and a lane that cannot show picture must not read as one that can.
 *
 * Z-ORDER, not merely time, is what changed with ADR 0169. Picture BEHIND a track does not
 * hide it; only picture in front does. So the sweep looks at the tracks nearer the viewer
 * (a lower index — see `editor-core/operations.ts#AddLayerOp`), which is exactly the
 * question {@link createPicturePlacer} asks when it decides a lane is unusable. And only
 * picture that FILLS the frame opaquely counts ({@link occludes}): a lane behind a
 * picture-in-picture is seen round it.
 *
 * Bounded like the line it feeds: one asset map, one pass over the clips to collect the
 * picture spans, then one sweep per video track. A project has few tracks.
 *
 * @param project - The project as the run currently holds it.
 * @returns The ids of the video tracks nothing placed on could be seen on. Empty when the
 *   sequence is empty, since an empty timeline hides nothing.
 */
export function tracksCoveredByPictureInFront(project: Project): ReadonlySet<string> {
  const assetById = new Map<string, Asset>(
    (project.assets ?? []).map((asset) => [asset.id, asset]),
  );
  const spansByDepth: { depth: number; spans: { start: number; end: number }[] }[] = [];
  let sequenceEnd = 0;
  project.timeline.tracks.forEach((track, depth) => {
    for (const clip of track.clips) sequenceEnd = Math.max(sequenceEnd, clip.end);
    if (!carriesPicture(track)) return;
    spansByDepth.push({
      depth,
      spans: track.clips
        .filter((clip) => PICTURE_KINDS.has(clipKindOf(clip, track, assetById)))
        .filter((clip) => occludes(project, shapedOf(project, clip), wholeFrame(project)))
        .map((clip) => ({ start: clip.start, end: clip.end })),
    });
  });
  if (sequenceEnd <= 0) return new Set();
  const blocked = new Set<string>();
  for (const { depth } of spansByDepth) {
    // The picture on the tracks IN FRONT, swept in time order: `covered` walks forward
    // only while the spans keep touching, so the first real gap ends the sweep and the
    // track still has somewhere its picture would show.
    const inFront = spansByDepth
      .filter((entry) => entry.depth < depth)
      .flatMap((entry) => entry.spans)
      .sort((a, b) => a.start - b.start);
    let covered = 0;
    for (const span of inFront) {
      if (span.start > covered + COVERAGE_EPSILON) break;
      covered = Math.max(covered, span.end);
    }
    if (covered + COVERAGE_EPSILON >= sequenceEnd) {
      const track = project.timeline.tracks[depth];
      /* v8 ignore next -- depth came from the same array */
      if (track) blocked.add(track.id);
    }
  }
  return blocked;
}

/** The asset table as a map, built once per sweep. */
function assetsById(project: Project): Map<string, Asset> {
  return new Map<string, Asset>((project.assets ?? []).map((asset) => [asset.id, asset]));
}

/**
 * Every span of picture on the tracks NEARER the viewer than `depth` (a lower index) that
 * hides `covered` ({@link occludes}).
 */
function pictureSpansInFrontOf(
  project: Project,
  depth: number,
  assetById: ReadonlyMap<string, Asset>,
  covered: ShapedClip,
): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  project.timeline.tracks.forEach((track, index) => {
    if (index >= depth) return;
    if (!carriesPicture(track)) return;
    for (const clip of track.clips) {
      if (!PICTURE_KINDS.has(clipKindOf(clip, track, assetById))) continue;
      if (!occludes(project, shapedOf(project, clip), covered)) continue;
      spans.push({ start: clip.start, end: clip.end });
    }
  });
  return spans;
}

/**
 * How much of `span` no span in `covers` sits over. Touching edges are free, exactly as
 * {@link pictureOverlapAcross} treats them.
 */
function uncoveredSeconds(
  span: { start: number; end: number },
  covers: readonly { start: number; end: number }[],
): number {
  let uncovered = 0;
  let cursor = span.start;
  for (const cover of [...covers].sort((a, b) => a.start - b.start)) {
    if (cover.start >= span.end) break;
    if (cover.end <= cursor) continue;
    if (cover.start > cursor) uncovered += cover.start - cursor;
    cursor = Math.max(cursor, cover.end);
    if (cursor >= span.end) return uncovered;
  }
  if (span.end > cursor) uncovered += span.end - cursor;
  return uncovered;
}

/**
 * How many seconds of a picture clip a viewer can actually see.
 *
 * A picture clip is visible exactly where no picture on a track NEARER the viewer (a lower
 * index) hides it ({@link occludes}); the monitor and the export composite the same stack
 * (ADR 0180), so they agree on the answer.
 *
 * @param project - The project as it stands.
 * @param trackIndex - The clip's own z-order slot; 0 is the visual front.
 * @param clip - The clip to measure.
 * @returns Seconds of the clip's span nothing in front covers. 0 when it is fully buried.
 */
export function visiblePictureSeconds(project: Project, trackIndex: number, clip: Clip): number {
  const assetById = assetsById(project);
  const track = project.timeline.tracks[trackIndex];
  if (track === undefined || !PICTURE_KINDS.has(clipKindOf(clip, track, assetById))) return 0;
  return uncoveredSeconds(
    { start: clip.start, end: clip.end },
    pictureSpansInFrontOf(project, trackIndex, assetById, shapedOf(project, clip)),
  );
}

/** A stretch of the edit over which the viewer sees the same picture layers. */
export interface PictureOnScreen {
  readonly start: number;
  readonly end: number;
  /** The picture clips that show, nearest the viewer first. Empty where there is no picture. */
  readonly clipIds: readonly string[];
}

/**
 * The edit as the viewer sees it: one entry each time the picture on screen changes.
 *
 * Read from what SHOWS, not from any one track: a cutaway over A-roll is its own entry and so
 * is the A-roll either side of it, a clip buried behind another never appears, and a cut
 * beneath a picture-in-picture counts because it is seen round the window. A stretch with no
 * picture is an entry too, because black is what the viewer gets there. Stickers are left out:
 * one popping on does not change the shot it sits on.
 *
 * @param project - The project as it stands.
 * @returns Entries in time order, covering the timeline from 0 to its end.
 */
export function pictureChanges(project: Project): readonly PictureOnScreen[] {
  const assetById = assetsById(project);
  const layers = project.timeline.tracks
    .filter((track) => carriesPicture(track) && track.hidden !== true)
    .flatMap((track) =>
      track.clips.filter(
        (clip) =>
          PICTURE_KINDS.has(clipKindOf(clip, track, assetById)) &&
          !isElementAsset(assetById.get(clip.assetId)),
      ),
    );
  const end = timelineDurationSeconds(project.timeline);
  const edges = [...new Set([0, end, ...layers.flatMap((clip) => [clip.start, clip.end])])]
    .filter((edge) => edge >= 0 && edge <= end)
    .sort((a, b) => a - b);
  const halfFrame = 0.5 / project.fps;
  const changes: { start: number; end: number; clipIds: string[] }[] = [];
  edges.slice(1).forEach((to, index) => {
    const from = changes.at(-1)?.end ?? 0;
    // Float noise between two clips that meet is not a moment anyone sees.
    if (to - (edges[index] ?? 0) < halfFrame) return;
    const middle = ((edges[index] ?? 0) + to) / 2;
    const showing: ShapedClip[] = [];
    const clipIds: string[] = [];
    for (const clip of layers) {
      if (clip.start > middle || clip.end <= middle) continue;
      const shaped = shapedOf(project, clip);
      if (showing.some((front) => occludes(project, front, shaped))) continue;
      showing.push(shaped);
      clipIds.push(clip.id);
    }
    const last = changes.at(-1);
    if (last && last.clipIds.join() === clipIds.join()) last.end = to;
    else changes.push({ start: from, end: to, clipIds });
  });
  return changes;
}

/** A clip with its measured source shape, for {@link occludes}. */
function shapedOf(project: Project, clip: Clip): ShapedClip {
  return { clip, source: sourceShapeOf(project, clip.assetId) };
}

/**
 * Does picture that FILLS the frame sit BEHIND this clip for the whole of its span?
 *
 * Then the clip's own bars — a fitted blurred-fill foreground, a scaled picture-in-picture,
 * a split-screen panel — show that picture, not black, and "renders with black bars" is not
 * true of it. The picture behind is judged on its own: if IT letterboxes, it is the clip the
 * reframing check names.
 *
 * @param project - The project as it stands.
 * @param clip - A picture clip on one of the project's tracks.
 * @returns TRUE when every moment of the clip has frame-filling picture behind it.
 */
export function backedByFullFramePicture(project: Project, clip: Clip): boolean {
  const depth = project.timeline.tracks.findIndex((track) =>
    track.clips.some((candidate) => candidate.id === clip.id),
  );
  if (depth < 0) return false;
  const assetById = assetsById(project);
  const behind: { start: number; end: number }[] = [];
  project.timeline.tracks.forEach((track, index) => {
    if (index <= depth) return;
    if (!carriesPicture(track) || track.hidden === true) return;
    for (const back of track.clips) {
      if (!PICTURE_KINDS.has(clipKindOf(back, track, assetById))) continue;
      if (!occludes(project, shapedOf(project, back), wholeFrame(project))) continue;
      behind.push({ start: back.start, end: back.end });
    }
  });
  if (behind.length === 0) return false;
  return uncoveredSeconds({ start: clip.start, end: clip.end }, behind) <= COVERAGE_EPSILON;
}

/** A picture clip nothing on the timeline ever shows. */
export interface HiddenPictureClip {
  readonly clipId: string;
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  readonly assetId: string;
}

/**
 * Every picture clip that is buried end to end by picture in front of it that HIDES it
 * ({@link occludes}) — so the A-roll under a picture-in-picture, a split-screen panel or a
 * blurred-fill foreground is not reported.
 *
 * ## Why this has to be measurable
 *
 * Run `137d8fd0` finished a sixty-second highlight with 25 tracks, and 37 of its 48
 * picture clips — including every clip of the main riding track — could never be seen.
 * Each burial was reported as a success ("Add layer; Added clip video_cutaway_9 ·
 * 0s–17.3s"), because lifting a full-frame placement onto a new front layer is exactly
 * what ADR 0169 asks for and nothing counted what the lift left underneath.
 *
 * {@link createPicturePlacer} now refuses the burial as it happens; this is the same
 * question asked of a finished project, for the Critic and for anything else that has to
 * report a timeline whose picture is mostly invisible work.
 *
 * @param project - The project as it stands.
 * @returns The buried clips in track order, front lane first. Empty when everything shows.
 */
export function hiddenPictureClips(project: Project): readonly HiddenPictureClip[] {
  const assetById = assetsById(project);
  const heard = clipsHeard(project, assetById);
  const hidden: HiddenPictureClip[] = [];
  project.timeline.tracks.forEach((track, depth) => {
    if (!carriesPicture(track)) return;
    for (const clip of track.clips) {
      if (!PICTURE_KINDS.has(clipKindOf(clip, track, assetById))) continue;
      const inFront = pictureSpansInFrontOf(project, depth, assetById, shapedOf(project, clip));
      if (inFront.length === 0) continue;
      if (uncoveredSeconds({ start: clip.start, end: clip.end }, inFront) > COVERAGE_EPSILON) {
        continue;
      }
      // Covered by a frame-for-frame copy of itself is not buried: its picture IS on screen,
      // through the copy. That is a cut-out sandwich (`add_text_behind_subject` puts a copy
      // of the clip in front, matte and all), and the clip underneath carries the sound —
      // the check's "Remove them" pointed the agent at the one clip with the speech on it.
      if (hasSynchronizedCopyInFront(project, depth, clip)) continue;
      // Covered while it is heard is the A-roll under a cutaway, or the place whose sound carries
      // the scene. "Remove them" would cut the soundbite (Moon Watch e2e run, 2026-10-03).
      if (heard.has(clip.id)) continue;
      hidden.push({
        clipId: clip.id,
        trackId: track.id,
        start: clip.start,
        end: clip.end,
        assetId: clip.assetId,
      });
    }
  });
  return hidden;
}

/**
 * The clips whose sound reaches the mix, known from their file or from words mapped through them.
 * A file nobody measured and nobody transcribed is not claimed to be heard.
 */
function clipsHeard(project: Project, assetById: ReadonlyMap<string, Asset>): ReadonlySet<string> {
  const map = buildTimelineMap(project.timeline);
  const words =
    project.transcript.length === 0
      ? []
      : mapTranscript(
          map,
          project.transcript,
          speechAssetIdsFor(project.assets, project.transcript),
        ).words;
  const speaking = new Set(words.map((word) => word.clipId));
  const trackById = new Map(project.timeline.tracks.map((track) => [track.id, track]));
  return new Set(
    map.spans
      .filter((span) => {
        const asset = assetById.get(span.assetId);
        const hasSound =
          speaking.has(span.clipId) || (asset !== undefined && assetHasSound(asset) === true);
        return hasSound && spanIsHeard(span, trackById.get(span.trackId), asset);
      })
      .map((span) => span.clipId),
  );
}

/** Seconds within which two clips count as the same placement of the same material. */
const SYNC_EPSILON = 1e-3;

/** Whether a track in front of `depth` plays exactly this clip's frames at exactly its times. */
function hasSynchronizedCopyInFront(project: Project, depth: number, clip: Clip): boolean {
  return project.timeline.tracks
    .slice(0, depth)
    .some((track) =>
      track.clips.some(
        (other) =>
          other.id !== clip.id &&
          other.assetId === clip.assetId &&
          Math.abs(other.start - clip.start) <= SYNC_EPSILON &&
          Math.abs(other.end - clip.end) <= SYNC_EPSILON &&
          Math.abs(other.sourceStart - clip.sourceStart) <= SYNC_EPSILON &&
          (other.speed ?? 1) === (clip.speed ?? 1),
      ),
    );
}

/**
 * Is this clip a CUTAWAY rather than the base?
 *
 * A cutaway has picture behind it somewhere in its span; the base A-roll has nothing
 * behind it at all. The distinction is the whole of ADR 0169: covering the base is what a
 * cutaway is FOR, so that stays legal however completely it covers it. Covering another
 * cutaway end to end is not an edit, it is a clip nobody will ever see.
 */
function isCutaway(
  project: Project,
  depth: number,
  span: { readonly start: number; readonly end: number },
  assetById: ReadonlyMap<string, Asset>,
): boolean {
  return project.timeline.tracks.some((track, index) => {
    if (index <= depth) return false;
    if (!carriesPicture(track)) return false;
    return track.clips.some(
      (behind) =>
        PICTURE_KINDS.has(clipKindOf(behind, track, assetById)) &&
        behind.start < span.end - COVERAGE_EPSILON &&
        behind.end > span.start + COVERAGE_EPSILON,
    );
  });
}

/** A picture span this call has already handed out, so a later entry can see it. */
interface PlacedThisCall {
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  readonly assetId: string;
  /** True when the placement went in FRONT of picture — i.e. it is itself a cutaway. */
  readonly isCutaway: boolean;
}

/** A buried clip, named for the refusal sentence. */
interface BuriedClip {
  /** The clip's id, or `''` when this same call placed it and it has no id yet. */
  readonly clipId: string;
  readonly trackId: string;
  readonly start: number;
  readonly end: number;
  readonly assetId: string;
}

/** Does the candidate's span swallow this one whole, so nothing of it is left to see? */
function swallows(
  candidate: PictureCandidate,
  span: { readonly start: number; readonly end: number },
): boolean {
  return (
    candidate.start <= span.start + COVERAGE_EPSILON && candidate.end >= span.end - COVERAGE_EPSILON
  );
}

/**
 * The refusal for a placement that would bury a cutaway, worded once.
 *
 * Remedy first, because the sentence's job is the next move: the run that produced this
 * defect read thirteen "completed" summaries and never learned it had hidden anything, so
 * the first thing it must read now is what to do instead.
 *
 * @param project - The project, for the asset names.
 * @param candidate - The refused placement.
 * @param buried - The cutaways it would swallow whole, front-most first.
 */
function hidesCutawayRefusal(
  project: Project,
  candidate: PictureCandidate,
  buried: readonly BuriedClip[],
): string {
  /* v8 ignore next -- callers only build this from a non-empty list */
  if (buried.length === 0) return '';
  const named = buried
    .slice(0, 2)
    .map(
      (clip) =>
        `"${projectNames(project).asset(clip.assetId)}" on ${clip.trackId} ` +
        `(${timeText(clip.start)}–${timeText(clip.end)}s)`,
    )
    .join(' and ');
  const more = buried.length > 2 ? `, and ${String(buried.length - 2)} more` : '';
  const first = buried[0];
  /* v8 ignore next -- the list is non-empty */
  const firstId = first ? first.clipId : '';
  // A clip this same call placed has no id yet, so `delete_clip` cannot name it; the move
  // there is to send the batch without that entry. (`delete_clip` is the tool's real
  // name — this sentence used to say `remove_clip`, which exists nowhere, so the one
  // remedy it offered by name was one the model could not make.)
  const drop =
    firstId === ''
      ? 'drop one of the two from this call'
      : `take the cutaway out first with delete_clip ${firstId}`;
  return (
    `Refused: put "${projectNames(project).asset(candidate.assetId)}" somewhere ` +
    `${buried.length > 1 ? 'those cutaways are' : 'that cutaway is'} not, or ${drop}, ` +
    'or shorten one of them with trim_clip. ' +
    `At ${timeText(candidate.start)}–${timeText(candidate.end)}s it goes in FRONT of the ` +
    `picture it covers (ADR 0169), and it covers the whole of ${named}${more}, so nothing ` +
    `of ${buried.length > 1 ? 'them' : 'it'} would ever be seen. Covering the A-roll is ` +
    'what a cutaway is for; burying ' +
    'another cutaway only spends a lane and a render pass on a clip no viewer will see.'
  );
}

/**
 * The cutaways a legal, about-to-be-lifted placement would swallow whole.
 *
 * Three conditions, and each one is load-bearing:
 *
 * - **it is a cutaway**, not the base — the base has no picture behind it, and ADR 0169
 *   exists precisely so a cutaway may cover it;
 * - **it is at least partly visible now** — a clip that was already buried before this
 *   call is an inherited defect, and an inherited defect is an advisory (the Critic's
 *   `hidden_picture` reports it), never a reason to refuse the run's next edit;
 * - **its whole span is inside the candidate's** — a partial cover leaves frames of it on
 *   screen, which is an ordinary layered edit and nobody's mistake.
 *
 * @param project - The project as the call holds it, before any of its operations.
 * @param candidate - The placement about to be lifted.
 * @param conflicts - What it covers, from {@link pictureOverlapAcross}.
 * @param placedThisCall - Picture this same call already handed out.
 */
function buriedCutaways(
  project: Project,
  candidate: PictureCandidate,
  conflicts: readonly PictureConflict[],
  placedThisCall: readonly PlacedThisCall[],
): readonly BuriedClip[] {
  const assetById = assetsById(project);
  const buried: BuriedClip[] = [];
  for (const conflict of conflicts) {
    if (!swallows(candidate, conflict)) continue;
    if (!isCutaway(project, conflict.depth, conflict, assetById)) continue;
    const visible = uncoveredSeconds(
      conflict,
      pictureSpansInFrontOf(project, conflict.depth, assetById, conflict.shaped),
    );
    if (visible <= COVERAGE_EPSILON) continue;
    buried.push({
      clipId: conflict.clipId,
      trackId: conflict.trackId,
      start: conflict.start,
      end: conflict.end,
      assetId: conflict.assetId,
    });
  }
  for (const placed of placedThisCall) {
    // Whatever lane it landed on, a span this call already booked cannot share a lane with
    // one that overlaps it, and a lifted placement goes in front of what it covers — so a
    // span swallowed whole by this candidate is one this candidate would bury.
    if (!placed.isCutaway) continue;
    if (!swallows(candidate, placed)) continue;
    buried.push({
      clipId: '',
      trackId: placed.trackId,
      start: placed.start,
      end: placed.end,
      assetId: placed.assetId,
    });
  }
  return buried;
}
