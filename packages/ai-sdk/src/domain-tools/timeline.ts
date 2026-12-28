/**
 * Timeline tools — the sequence itself.
 *
 * The largest family, and the one whose reads and writes most need to agree: the
 * queries that report where a cut is (`get_timeline_map`, `map_time`,
 * `list_edit_boundaries`) and the operations that move one (`trim_clip`,
 * `ripple_delete`, `move_clip`) share a single definition of what a clip's
 * boundaries mean. Split across a read array and a mutate array, a change to that
 * definition could land on one side only — and a query that disagrees with the
 * edit it informs is the most expensive kind of drift here, because the model
 * reads the wrong number and then acts on it confidently.
 *
 * Semantic timeline intent — roll, slip, slide, J/L cuts, multicam — lives in
 * `professional-edit.ts`, which compiles it down to these same primitives.
 */
import { z } from 'zod/v4';
import {
  AudioRoleSchema,
  BlendModeSchema,
  CropRectSchema,
  effectLayersOf,
} from '@framepilot/timeline-schema';
import type { Clip, CropRect, Project, Timeline, Track } from '@framepilot/timeline-schema';
import {
  CLIP_TRANSFORM_PROPERTIES,
  addClipId,
  assetHasSound,
  assetsWithEstimatedWordTimes,
  buildTimelineMap,
  clipIsAudible,
  clipRenderKind,
  compileEditorCommand,
  coverCropFor,
  listCutawayEdges,
  listEditBoundaries,
  mapSequenceTime,
  mapSourceTime,
  mapTranscript,
  repeatedSourceOf,
  speechAssetIdsFor,
  primaryGrades,
  nextNamedLaneId,
} from '@framepilot/editor-core';
import type { Operation } from '@framepilot/editor-core';
import {
  buildAddStickerOps,
  createLaneAllocator,
  elementArtFraction,
  isElementAsset,
  stickerLane,
} from '@framepilot/editor-core';
import { maskSummaryFor } from '../masking/mask-row-facts.js';
import { treatmentSummary } from '../clip-treatments.js';
import { projectNames } from '../names.js';
import { defaultFillCrop } from '../subject-framing.js';
import { subjectIn, subjectTracks, subjectWords } from '../subject-position.js';
import {
  type PictureBlockView,
  cutHasFacts,
  cutIndexOf,
  cutKey,
  pictureBlockFor,
  pictureOf,
} from './picture-facts.js';

/** The per-call lane bookkeeping `addClipOperation` needs; see `createLaneAllocator`. */
type LaneAllocator = ReturnType<typeof createLaneAllocator>;
/**
 * Does a track carry sound the mix can address — an audio track, or a video track whose
 * clips play their own audio? Overlay, caption and effect lanes never do.
 */
function trackCarriesSound(track: Track): boolean {
  // An absent `type` is a video track (the schema's default, and how `carriesPicture`
  // reads it too), so it carries its clips' sound like an explicit one.
  return track.type === undefined || track.type === 'audio' || track.type === 'video';
}

/**
 * The stored speed for `set_clip_speed`'s rate and direction (schema v15, ADR 0090): `0` is a
 * freeze frame and a negative rate plays backwards.
 *
 * Direction is its own argument rather than a sign on `speed` for the reason the Inspector's
 * Speed panel keeps them apart: "play it backwards" is not a thought about a minus sign, and a
 * stray one would silently flip the clip. Run `6cb12e30` was asked for a freeze-frame and
 * reported it "not built" because the tool only took a positive rate.
 */
function signedClipSpeed(a: {
  readonly speed?: number | null | undefined;
  readonly playback?: 'forward' | 'reverse' | 'freeze' | undefined;
}): number | null {
  if (a.playback === 'freeze') return 0;
  if (a.playback === 'reverse') return -(a.speed ?? 1);
  return a.speed ?? null;
}

/** The per-call picture-layer bookkeeping; see `createPicturePlacer`. */
type PicturePlacer = ReturnType<typeof createPicturePlacer>;
import { frameToSeconds, rationalFrameRate, secondsToFrame } from '../frame-time.js';
import { readEditSignals } from '../proposers/edit-signals.js';
import type { ToolContext } from '../tool-context.js';
import type { ToolSpec } from '../tool-registry.js';
import { clipCandidates } from './clip-candidates.js';
import { createPicturePlacer, isCutOut, tracksCoveredByPictureInFront } from './picture-layers.js';
import { mutateTool, noArgs, readTool } from './tool-factories.js';
import { NothingToChangeError, ToolRefusalError } from '../tool-refusal.js';
import { unheardSpeechNote } from '../unheard-speech.js';
import { boolean, filterString, numeric, seconds } from './tool-args.js';

/**
 * The range that removes a whole clip — **snapped outward to the frame grid**.
 *
 * WHY outward, and not the clip's own numbers. `assembleEdit` quantizes every operation
 * to the frame grid before it validates and applies (`normalizeOperationTimes`), and its
 * rounding is *nearest*. A clip whose `end` sits off the grid — every clip a
 * non-frame-aligned import or an off-grid authoring path produced — therefore had its
 * delete range rounded back INSIDE itself, and the "delete" left a sub-frame husk of the
 * clip on the track while the tool card reported success.
 *
 * The husk is then undeletable: its own start and end round to the same frame, so the
 * next `delete_clip` on it assembles a zero-length range and the validator refuses it
 * with `delete_range.end must be greater than start.` The model, told the clip is still
 * there and that deleting it failed for a reason it cannot act on, asks again. That is
 * the `delete_clip` 48 % / `delete_clips` 33 % identical-repeat row in
 * `docs/reports/system-mission/01-call-classification.md`: in the mission runs, **29 of
 * 48** failed delete calls carry exactly that validator message, and the montage run's
 * own `get_timeline` shows the husk it kept re-deleting — `clip_005`, 8 ms wide, at
 * 134.6667–134.6747 s.
 *
 * Flooring the start and ceiling the end makes the range cover the clip's every frame, so
 * normalization is a no-op on it and the clip is actually gone. A clip already on the grid
 * is unaffected — floor and ceil of a grid value are that value — so this only ever
 * changes the off-grid case that was broken.
 */
const clipDeleteOp = (
  project: ToolContext['project'],
  clipId: string,
  ripple: boolean,
): { type: 'delete_range' | 'ripple_delete'; trackId: string; start: number; end: number } => {
  const timeline = project.timeline;
  const fps = project.fps;
  const found = findClipById(timeline, clipId);
  if (!found) {
    throw new Error(`Unknown clip "${clipId}". ${clipCandidates(project, clipId)}`);
  }
  return {
    type: ripple ? 'ripple_delete' : 'delete_range',
    trackId: found.track.id,
    start: frameToSeconds(secondsToFrame(found.clip.start, fps, 'floor'), fps),
    end: frameToSeconds(secondsToFrame(found.clip.end, fps, 'ceil'), fps),
  };
};

/**
 * Compact clip row for windowed listings (`get_clips`). Deliberately omits the
 * heavy nested payloads (effects, keyframes, caption style) and replaces them
 * with counts/flags, so a long-form timeline can be scanned cheaply; `get_clip`
 * returns the full clip when the detail is actually needed.
 *
 * `cropped` and `graded` are flags rather than payloads for the same reason — but they had to
 * be ADDED, and their absence was expensive. Crop was the one clip property with no cheap
 * observability: effects and keyframes had counts, speed rode along, and crop appeared in
 * nothing but the per-clip deep read. So "which of my 47 clips still need reframing" cost 47
 * tool calls, which means it was never asked, which is why two captured runs reframed a
 * handful of shots, lost track, and reported the job done. A flag is one call.
 */
const clipRow = (
  clip: Track['clips'][number],
  picture?: PictureBlockView,
  replaysSourceOf?: string,
): Record<string, unknown> => ({
  id: clip.id,
  trackId: clip.trackId,
  assetId: clip.assetId,
  start: clip.start,
  end: clip.end,
  sourceStart: clip.sourceStart,
  sourceEnd: clip.sourceEnd,
  ...(clip.speed !== undefined ? { speed: clip.speed } : {}),
  cropped: clip.crop !== undefined,
  // The whole shot's grade; masked corrections are counted in the treatments.
  graded: primaryGrades(clip).length > 0,
  effectCount: clip.effects.length,
  keyframeCount: clip.keyframes.length,
  // The dominant shot's facts, when the ledger has any (VU2.5). Omitted entirely when it
  // has none: a `picture: null` on every row of a 200-clip listing costs tokens to say
  // what the key's absence already says, and "not measured" must not read as "measured
  // and unremarkable".
  ...(picture === undefined ? {} : { picture }),
  // The earlier clip whose SOURCE this one plays again — a repeated take (TRACKING Q5). The
  // row had source in/out but nothing joined two rows, so "drop the duplicate takes" was
  // answered from asset identity and deleted two different moments of one camera file.
  // Omitted when the clip repeats nothing, which is the common case.
  ...(replaysSourceOf === undefined ? {} : { replaysSourceOf }),
  // What the clip's masks do (AM4.1). Omitted when it has none, which is nearly every clip.
  ...maskField(clip),
  ...treatmentField(clip),
});

/** What was done to the clip, in the standing timeline view's words. Omitted when nothing was. */
function treatmentField(clip: Track['clips'][number]): { treatments?: string } {
  const treatments = treatmentSummary(clip);
  return treatments === undefined ? {} : { treatments };
}

function maskField(clip: Track['clips'][number]): { masks?: string } {
  const masks = maskSummaryFor(clip);
  return masks === undefined ? {} : { masks };
}

const deleteSchema = z.object({ trackId: z.string(), start: seconds, end: seconds }).strict();

/** Locate a clip and its track, or `undefined` when the id is unknown. */
const findClipById = (
  timeline: Timeline,
  clipId: string,
): { track: Track; clip: Track['clips'][number] } | undefined => {
  for (const track of timeline.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return undefined;
};

// `get_clips` windowed listing: every filter is optional; `limit` bounds the page
// so a long-form timeline can never dump thousands of clips into one result.
const GET_CLIPS_DEFAULT_LIMIT = 50;
const GET_CLIPS_MAX_LIMIT = 200;
const getClipsSchema = z
  .object({
    trackId: filterString(),
    start: seconds.optional(),
    end: seconds.optional(),
    offset: numeric(z.number().int().nonnegative()).optional(),
    limit: numeric(z.number().int().min(1).max(GET_CLIPS_MAX_LIMIT)).optional(),
  })
  .strict();

// `read_edit_signals` takes the signals the model already gathered — map_footage
// chapters/highlights, analyze_silence ranges, detect_scenes cuts — and describes what is
// measurably there, in time order. It does NOT say which move to make: that used to be seven
// hardcoded rules with hand-tuned scores, and `proposers/edit-signals.ts` records why the
// authority moved to the agent. All inputs are optional so the model can describe whatever it
// has; transcript emphasis is measured from the project.
const proposeEditsSchema = z
  .object({
    chapters: z
      .array(
        z.object({
          t0: z.number(),
          t1: z.number(),
          title: z.string(),
          summary: z.string().optional(),
        }),
      )
      .optional(),
    highlights: z
      .array(
        z.object({
          t0: z.number(),
          t1: z.number(),
          label: z.string(),
          score: z.number().optional(),
        }),
      )
      .optional(),
    silences: z.array(z.object({ start: z.number(), end: z.number() })).optional(),
    sceneCuts: z.array(z.number()).optional(),
    /**
     * Accepted and ignored. It used to switch on a `reframe` candidate for every highlight —
     * a decision that is now the agent's (see `proposers/edit-signals.ts`). Kept on the
     * schema so a caller that still sends it is not refused, and because the TS↔Python
     * contract mirror pins this shape.
     */
    verticalTarget: boolean().optional(),
  })
  .strict();

// `get_transcript` window (all optional): only words overlapping [start, end) are
// returned, so an hour-long transcript can be read a section at a time instead of
// wholesale. No args keeps today's full-transcript behavior.
const transcriptWindowSchema = z
  .object({ start: seconds.optional(), end: seconds.optional() })
  .strict();

// `get_timeline` window (all optional): only clips overlapping [start, end) are returned.
// No args keeps the full-timeline behavior.
const timelineWindowSchema = z
  .object({ start: seconds.optional(), end: seconds.optional() })
  .strict();

// Either edge may be omitted and the clip's current one stands: "trim the end to 12s" is
// one number, and run `cc907070` sent exactly that and was refused with `start: expected
// number, received undefined`. Both omitted is nothing to do, and is refused as such.
const trimSchema = z
  .object({ clipId: z.string(), start: seconds.optional(), end: seconds.optional() })
  .strict()
  .refine((a) => a.start !== undefined || a.end !== undefined, {
    message: 'Give start, end, or both — the edge you leave out keeps its current value.',
  });
/**
 * The most placements one `add_clips` call may carry.
 *
 * A batch is still N operations to the turn's blast-radius bound, and the two default
 * bounds disagree — `orchestrator.ts` caps a turn at 100 operations, `kernel/conductor.ts`
 * at 200. Capping here at the SMALLER of the two means a batch that parses is a batch that
 * can be applied on either path. Beyond that the rejection has to come from the schema,
 * where it can say what the limit is: `Turn rejected: 120 operations exceeds the per-turn
 * cap` names no fix, so a model that hits it re-sends the same batch.
 *
 * Halved from 100 when a placement stopped costing exactly one operation: a measured
 * landscape source landing in a portrait project now carries its fill crop with it (see
 * {@link addClipOperation}), so the worst case is two operations per entry. At 100 entries
 * that montage assembled 200 operations and was refused by the 100-op path with precisely
 * the unactionable message this constant exists to avoid — and refused for a crop the model
 * never asked for. The bound is on OPERATIONS, so it has to be stated in the currency the
 * caps are: half of the smaller cap.
 */
export const MAX_CLIPS_PER_BATCH = 50;

/**
 * The centred crop that makes a source FILL a frame of a different aspect, or `undefined`
 * when the source is not wider than the frame and so needs no horizontal crop.
 *
 * The maths is the `vertical-reframe` skill's own, and it is dictated by the renderer:
 * `_apply_crop` cuts the rect out first and `_place_video_clip` then scales what is left
 * with `min(target_w/w, target_h/h)` — *contain*. Cut the source down to exactly the
 * target aspect and contain becomes cover, so the picture fills the frame with no bars.
 *
 * Full height (`height: 1`) and centred horizontally: keeping the whole vertical extent
 * throws away the least picture, and the middle is the only defensible guess without
 * subject evidence. It is a guess — see {@link autoReframeCrop} for why one is made at
 * all, and why it is announced rather than silent.
 *
 * @param source - Measured source pixel dimensions. Never guessed by the caller.
 * @param target - The project's output pixel dimensions.
 */
export function coverCropForFrame(
  source: { readonly width: number; readonly height: number },
  target: { readonly width: number; readonly height: number },
): CropRect | undefined {
  if (source.width <= 0 || source.height <= 0 || target.width <= 0 || target.height <= 0) {
    return undefined;
  }
  // The horizontal-only gate is this function's POLICY, not the maths (ADR 0170 moved the
  // maths to `editor-core#coverCropFor`, which crops either axis because the placement
  // refusal has to be able to suggest a rect for a taller source too). Padding a 4:5 still
  // in a 9:16 sequence is a real editorial choice; cropping its height silently is not one
  // `add_clip` should make on the run's behalf. See {@link autoReframeCrop}.
  if (source.width / source.height <= target.width / target.height) return undefined;
  return coverCropFor(source, target);
}

/**
 * Refuse a crop whose shape the renderer would letterbox.
 *
 * The compiler FITS a cropped source into the frame (`render/compiler.py`: "letterbox-fit
 * to the preset frame"), and `set_clip_crop` validated only the rect's bounds. Run
 * `df81d58e` (2026-09-08) replaced the correct auto 9:16 crop on every clip with
 * `{ x: 0.21875, width: 0.5625, height: 1 }` — 1080 × 1080 px of a 1920 × 1080 source, a
 * square in a 1080 × 1920 frame — and the tool said "Reframed clip". Exported: 420 px of
 * black above and below the speaker, the one outcome the brief had named as a failure.
 *
 * Only a MEASURED source is judged (`asset.media.width/height`); an unmeasured one has no
 * shape to compare. A 2 % tolerance absorbs rounding, and `allowLetterbox: true` says the
 * bars are the intent.
 */
function assertCropFillsFrame(ctx: ToolContext, clipId: string, crop: CropRect): void {
  const { resolution } = ctx.project;
  const clip = ctx.project.timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const asset = clip
    ? ctx.project.assets.find((candidate) => candidate.id === clip.assetId)
    : undefined;
  const width = asset?.media?.width;
  const height = asset?.media?.height;
  if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) return;
  const cropW = crop.width * width;
  const cropH = crop.height * height;
  const cropAspect = cropW / cropH;
  const frameAspect = resolution.width / resolution.height;
  if (Math.abs(cropAspect / frameAspect - 1) <= 0.02) return;
  const scale = Math.min(resolution.width / cropW, resolution.height / cropH);
  const bars =
    cropAspect > frameAspect
      ? `${String(Math.round((resolution.height - cropH * scale) / 2))} px of black above and below`
      : `${String(Math.round((resolution.width - cropW * scale) / 2))} px of black left and right`;
  const fill = coverCropFor({ width, height }, resolution);
  const suggestion = fill
    ? ` The frame-filling crop of this source is width ${String(+fill.width.toFixed(6))} × height ${String(+fill.height.toFixed(6))} (${String(Math.round(fill.width * width))}×${String(Math.round(fill.height * height))} px); to reframe, move x (0–${String(+(1 - fill.width).toFixed(6))}) and y (0–${String(+(1 - fill.height).toFixed(6))}), not the shape.`
    : '';
  throw new ToolRefusalError(
    `A ${String(Math.round(cropW))}×${String(Math.round(cropH))} px crop of this ${String(width)}×${String(height)} source is ` +
      `${ratioLabel(cropAspect)}, and the ${String(resolution.width)}×${String(resolution.height)} frame is ` +
      `${ratioLabel(frameAspect)}: the renderer fits it, so it exports with ${bars}.${suggestion} ` +
      'Pass allowLetterbox: true only if the bars are the intent.',
    { refusalCause: 'crop_letterboxes' },
  );
}

/** "9:16", "16:9", "1:1" — the small-integer ratio a viewer would name, else a decimal. */
function ratioLabel(aspect: number): string {
  const named: readonly [number, string][] = [
    [1, '1:1'],
    [9 / 16, '9:16'],
    [16 / 9, '16:9'],
    [4 / 5, '4:5'],
    [4 / 3, '4:3'],
    [3 / 4, '3:4'],
    [21 / 9, '21:9'],
  ];
  const hit = named.find(([value]) => Math.abs(aspect / value - 1) <= 0.02);
  return hit ? hit[1] : `${aspect.toFixed(2)}:1`;
}

/**
 * The crop `add_clip`/`add_clips` apply on their own, or `undefined` for "leave it alone".
 *
 * ## Why the engine makes this editorial call
 *
 * It is the one geometry a short-form run gets wrong in the same way every time. The
 * renderer FITS, so a landscape source placed in a portrait sequence with no crop exports
 * with black bars — never what "make me a vertical short" means — and the crop that fixes
 * it is fully determined by two numbers the host already holds. In the captured
 * talking-head run the model was never told the source was landscape (nothing had been
 * probed), placed it bare, and the letterboxed export was reported as a success. Geometry
 * the model has to remember, across a run, for every shot, is geometry that gets
 * forgotten: `checkReframeCoverage` was written because two earlier runs reframed the
 * opening shots and then stopped.
 *
 * ## Why that is safe to do
 *
 * - **Measured only.** No dimensions, no crop. A guessed shape would crop the wrong axis,
 *   and this returns `undefined` rather than assume anything (same rule as `model-view.ts`).
 * - **Reversible and visible.** It arrives as its own `set_clip_crop` operation in the same
 *   patch, so it shows up in the diff, in the tool-result note ("Reframed clip …"), and in
 *   one undo. `set_clip_crop` with `crop: null` puts the whole frame back.
 * - **Narrow.** Portrait project, `video` track, landscape source. A landscape sequence is
 *   left alone (a landscape source in it is the ordinary case), and an `overlay` track is
 *   left alone because a picture-in-picture is deliberately not full-bleed.
 *
 * ## What it does NOT do
 *
 * It does not look at the picture. {@link defaultFillCrop} then moves this centred window to
 * the subject the engine measured, and leaves it centred when nothing was measured, which can
 * behead an off-centre one. So every crop is announced with what it was aimed at
 * (`subject-framing.ts#autoCropNote`). Bars are the worse default of the two, because a bar is
 * wrong in every frame and a centred crop is wrong only sometimes.
 */
function autoReframeCrop(
  ctx: ToolContext,
  placement: { readonly trackId: string; readonly assetId: string },
): CropRect | undefined {
  const { resolution } = ctx.project;
  if (resolution.height <= resolution.width) return undefined;
  // The lane the CALLER NAMED, which is the lane the policy is about. Reading the RESOLVED
  // lane instead was a latent bug: a lane the picture placer had just opened
  // (`video_cutaway_N`) is not in the pre-turn timeline, so the lookup found nothing,
  // `track?.type !== 'video'` was true, and a lifted placement never reframed — the one
  // case where the source is most likely to be the wrong shape for the frame.
  const track = ctx.project.timeline.tracks.find((candidate) => candidate.id === placement.trackId);
  if (track?.type !== 'video') return undefined;
  const asset = ctx.project.assets.find((candidate) => candidate.id === placement.assetId);
  if (!asset || asset.kind === 'audio') return undefined;
  const width = asset.media?.width;
  const height = asset.media?.height;
  // Unmeasured is unknown, never square. `list_assets` says so out loud (`shape:
  // "unmeasured"`) so a run can see why nothing was reframed for it.
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  return coverCropForFrame({ width, height }, resolution);
}

/**
 * One placement, built the same way whether it arrived alone or in a batch.
 *
 * `sourceEnd` is derived rather than accepted: `add_clip` has no speed argument, so the
 * timeline span is the one authoritative duration and a caller-supplied source range could
 * only ever disagree with it. Shared by `add_clip` and `add_clips` so the two can never
 * drift — a batch that placed clips by slightly different rules than the singular tool
 * would be worse than no batch at all.
 *
 * Returns one or TWO operations: a measured landscape source landing on a video track of a
 * portrait project is followed by the `set_clip_crop` that makes it fill the frame (see
 * {@link autoReframeCrop}). The clip is named explicitly in that case so the crop can
 * address it — `add_clip` derives an id from `start`, and `start` is quantized to the frame
 * grid after this runs, so an id derived here from the raw value would not be the one the
 * clip ends up with.
 */
const roundSeconds = (n: number): string => (Math.round(n * 100) / 100).toString();

/**
 * One frame of slack, in seconds, for comparing placements.
 *
 * Everything on the timeline is quantized to the frame grid, so two placements that differ
 * by less than a frame are the same placement said twice — and an overlap narrower than a
 * frame is not an overlap, it is two clips butted together with float noise between them.
 */
function frameSlack(project: Project): number {
  const fps = Number.isFinite(project.fps) && project.fps > 0 ? project.fps : 30;
  return 1 / fps;
}

/** One placement of one asset: where it sits on the sequence and where it reads from. */
interface Placement {
  readonly assetId: string;
  readonly start: number;
  readonly end: number;
  readonly sourceStart: number;
}

/**
 * The crop a placement will show its source through, when that is known before the picture
 * placer runs: the caller named it (`add_clip`'s `crop`, `null` for the whole picture), or the
 * portrait auto-reframe computed it. `undefined` when only the placer can tell.
 */
type KnownGeometry =
  | {
      readonly crop: CropRect | undefined;
      /** The crop is the tool's own fill, not the caller's choice. */
      readonly isDefault: boolean;
    }
  | undefined;

/** Crop fractions are rounded to six places where they are derived; compare them the same way. */
const CROP_EPSILON = 1e-6;

/** Whether two crops keep equally much of a source, wherever each is aimed. */
function sameWindowSize(a: CropRect | undefined, b: CropRect | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    Math.abs(a.width - b.width) <= CROP_EPSILON && Math.abs(a.height - b.height) <= CROP_EPSILON
  );
}

/** Whether two crops show the same part of a source. No crop is the whole source. */
function sameCrop(a: CropRect | undefined, b: CropRect | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    Math.abs(a.x - b.x) <= CROP_EPSILON &&
    Math.abs(a.y - b.y) <= CROP_EPSILON &&
    Math.abs(a.width - b.width) <= CROP_EPSILON &&
    Math.abs(a.height - b.height) <= CROP_EPSILON
  );
}

/**
 * Whether a copy of the same frames is a DIFFERENT picture because it shows them through a
 * different crop.
 *
 * A blurred-fill background and its foreground are one shot at one moment, twice: the back
 * copy cover-cropped to fill the frame, the front one whole and fitted over it. Refusing the
 * second copy as "invisible behind the first" refused the recipe. Only a crop known before the
 * placer runs can say so; without one the placer may still add the same cover crop, and the
 * copy would be the invisible duplicate the refusal exists for.
 */
function differentGeometry(geometry: KnownGeometry, existing: Framing): boolean {
  if (geometry === undefined) return false;
  // A new placement arrives with no keyframes, so a clip framed by them — a `reframe_pan`,
  // a punch-in, a Ken Burns — shows the same frames as a DIFFERENT picture whatever its crop
  // says. Harness run 16 panned an aerial with x/scale keyframes (the pan clears the crop),
  // then followed the blurred-fill recipe with `crop: null`; the two crops compared equal
  // (none and none) and the fitted foreground was refused as invisible behind a 3.16x zoom.
  //
  // Where a DEFAULT fill sits follows the subject over the stretch that plays, so two spans of
  // one shot can be aimed a hair apart. Both still fill the frame, and one hides the other.
  const same = geometry.isDefault ? sameWindowSize : sameCrop;
  return !same(geometry.crop, existing.crop) || framedByKeyframes(existing);
}

/** How a placed or booked copy shows its source: its crop, and the keyframes that move it. */
interface Framing {
  readonly crop?: CropRect | undefined;
  readonly keyframes?: readonly { readonly property: string }[];
}

/** The keyframe properties that move or size a picture: every clip transform but opacity. */
const FRAMING_PROPERTIES: ReadonlySet<string> = new Set(
  CLIP_TRANSFORM_PROPERTIES.filter((property) => property !== 'opacity'),
);

/** Whether a copy is positioned or sized by keyframes rather than by its crop alone. */
function framedByKeyframes(copy: Framing): boolean {
  return (copy.keyframes ?? []).some((keyframe) => FRAMING_PROPERTIES.has(keyframe.property));
}

/**
 * The stretch of sequence time two placements of one asset show the identical frames over.
 *
 * The test is the OFFSET, not the span: `sourceStart - start` is where the file is pinned
 * to the sequence, and two placements of one asset with the same pin show the same frames
 * wherever they overlap. A different pin is a different moment of the file at that instant.
 * Compared on the frame grid's own slack ({@link frameSlack}) so a placement recomputed a
 * float apart still counts as the same one, and so two clips that merely touch do not.
 */
function sameFrames(
  frame: number,
  a: Placement,
  b: Placement,
): { readonly overlapStart: number; readonly overlapEnd: number } | undefined {
  if (a.assetId !== b.assetId) return undefined;
  if (Math.abs(a.sourceStart - a.start - (b.sourceStart - b.start)) >= frame) return undefined;
  const overlapStart = Math.max(a.start, b.start);
  const overlapEnd = Math.min(a.end, b.end);
  // The whole-span duplicate is the special case of an overlap: a clip shorter than one
  // frame would fail the width test, so keep it explicit rather than losing it.
  const identical = Math.abs(a.start - b.start) < frame && Math.abs(a.end - b.end) < frame;
  if (!identical && overlapEnd - overlapStart <= frame) return undefined;
  return { overlapStart, overlapEnd };
}

/** The same asset, already reading the same source frames over the same sequence moment. */
interface SameFramesPlacement {
  readonly trackId: string;
  readonly clipId: string;
  /** The clip itself, for its crop and masks. */
  readonly clip: Clip;
  /** Its track's z-order slot; 0 is the front. */
  readonly depth: number;
  /** The stretch of sequence time both placements read the identical source frames over. */
  readonly overlapStart: number;
  readonly overlapEnd: number;
}

/**
 * The same asset already reading the same source frames over the same sequence moment.
 *
 * ## Why an exact match is not enough
 *
 * This started as an exact match on span AND source point, on the reasoning that only the
 * byte-identical placement is provably invisible. Run `137d8fd0` showed the hole: asset
 * 6381282 was placed at 0–9.9s from source 0, and then again at 0–28.3s from source 0. The
 * spans differ, so nothing matched — but the first 9.9 seconds of the second placement are
 * the identical frames at the identical moment, and one of them is behind the other for
 * every one of them.
 *
 * So the test is the OFFSET, not the span — see {@link sameFrames}, which the batch's own
 * {@link bookedPlacement} asks the same question of. A different pin is a different moment
 * of the file at that instant: a strange edit, but a real one, and not this function's to
 * refuse. See {@link addClipOperation}.
 *
 * @param doubles - Whether a clip reading the same frames doubles the new one: a shot hides behind
 *   a shot, a sound plays over a sound, and a shot and its own sound on an audio track do neither.
 */
function existingPlacement(
  project: Project,
  clip: Placement,
  doubles: (existing: Clip, track: Track) => boolean,
): SameFramesPlacement | undefined {
  const frame = frameSlack(project);
  for (const [depth, track] of project.timeline.tracks.entries()) {
    for (const existing of track.clips) {
      const shared = sameFrames(frame, existing, clip);
      if (!shared) continue;
      if (!doubles(existing, track)) continue;
      return { trackId: track.id, clipId: existing.id, clip: existing, depth, ...shared };
    }
  }
  return undefined;
}

/**
 * The same frames of this call's own batch, or `undefined` when the entry is new.
 *
 * `existingPlacement` reads the pre-call timeline and therefore cannot see an entry the
 * same `add_clips` batch booked a moment ago — the batch plans every entry against one
 * snapshot, which is the whole reason the lane allocators are per-call too. This was an
 * exact-key set (`asset@start-end:sourceStart`), which caught the byte-identical repeat
 * and nothing else; run `137d8fd0` placed asset 6381282 at 0–9.9s, 0–28.3s and 0–10s,
 * all from `sourceStart` 0, and a batch shaped like that would have passed. The batch
 * now asks the same question of itself that {@link existingPlacement} asks of the
 * timeline: same pin, overlapping moment, same frames.
 */
function bookedPlacement(
  project: Project,
  booked: readonly BookedPlacement[],
  clip: Placement,
  geometry: KnownGeometry,
): { readonly overlapStart: number; readonly overlapEnd: number } | undefined {
  const frame = frameSlack(project);
  for (const earlier of booked) {
    const shared = sameFrames(frame, earlier, clip);
    if (!shared) continue;
    if (differentGeometry(geometry, earlier)) continue;
    return shared;
  }
  return undefined;
}

/**
 * The cut-out showing the same frames over the same moment, or `undefined`. A copy of its shot
 * can only be meant as its background: in front it would hide the cut-out. Of several, the one
 * furthest from the viewer, so the background is behind them all.
 *
 * @param project - The project before the placement.
 * @param clip - The placement.
 */
export function cutOutOfSameFrames(
  project: Project,
  clip: Placement,
): { readonly clip: Clip; readonly trackId: string; readonly depth: number } | undefined {
  const frame = frameSlack(project);
  const cutOuts = project.timeline.tracks.flatMap((track, depth) =>
    track.type === 'audio'
      ? []
      : track.clips
          .filter((existing) => isCutOut(existing) && sameFrames(frame, existing, clip))
          .map((existing) => ({ clip: existing, trackId: track.id, depth })),
  );
  return cutOuts.at(-1);
}

/** A placement this call already handed out, with the crop it was placed through. */
interface BookedPlacement extends Placement {
  readonly crop: CropRect | undefined;
}

/**
 * "You already put these frames here", for picture: a second copy of a shot sits behind the first
 * and renders nothing. {@link sameSoundRefusal} says the same of sound, which doubles instead.
 *
 * @param ctx - For the asset's name.
 * @param clip - The refused placement.
 * @param existing - What is already there, or `undefined` when this same call placed it.
 * @param cutOut - The cut-out of the same frames, when `existing` may be its background.
 */
function sameFramesRefusal(
  ctx: ToolContext,
  clip: {
    readonly assetId: string;
    readonly start: number;
    readonly end: number;
    readonly crop?: CropRect | null | undefined;
  },
  existing: SameFramesPlacement | undefined,
  cutOut?: { readonly clip: Clip; readonly depth: number },
): string {
  const already =
    `"${projectNames(ctx.project).asset(clip.assetId)}" already shows these same frames ` +
    `${sharedSpan(clip, existing)}. `;
  if (existing !== undefined && cutOut !== undefined && existing.depth > cutOut.depth) {
    return (
      `${already}${existing.clipId} is already the background behind the cut-out ` +
      `${cutOut.clip.id}, and a second one would not be seen. Treat, trim or move ` +
      `${existing.clipId} instead.`
    );
  }
  return (
    `${already}A second copy of the same shot over the same moment cannot ` +
    `be seen behind the first. Place it at a different time, use a different shot, ` +
    `or ${lengthenRoute(existing)}.` +
    blurredFillRoute(clip.crop === null, existing) +
    treatedBackgroundRoute(existing)
  );
}

/**
 * The order that builds a subject cut out over a treated copy of its own shot. The skate runs of
 * 2026-12 laid the second copy first and cut it out after, and were refused each time without
 * being told that the other order lands.
 */
function treatedBackgroundRoute(existing: SameFramesPlacement | undefined): string {
  if (existing === undefined) return '';
  return (
    ` To show the subject cut out over a treated background, first cut out ${existing.clipId} ` +
    '(remove_background), then add this shot again on a track behind it and treat that copy.'
  );
}

/** "from 2s to 5s, on video_1": where the two copies coincide. */
function sharedSpan(
  clip: { readonly start: number; readonly end: number },
  existing: SameFramesPlacement | undefined,
): string {
  const from = roundSeconds(existing ? existing.overlapStart : clip.start);
  const to = roundSeconds(existing ? existing.overlapEnd : clip.end);
  return `from ${from}s to ${to}s${
    existing ? `, on ${existing.trackId}` : ' — this call placed it already'
  }`;
}

const lengthenRoute = (existing: SameFramesPlacement | undefined): string =>
  existing
    ? `to make the one that is there longer use trim_clip on ${existing.clipId}`
    : 'make that entry longer rather than adding a second one';

/**
 * The refusal for a sound that is already heard over the same seconds. Run `137d8fd0` finished
 * with one music track playing 0–60s on two lanes, which is not a mix: it is the same file 6dB
 * louder. When the copy that is there is a shot playing its own sound, what the call wants is that
 * sound on its own track, so the refusal names the one move that does it.
 *
 * @param shot - Whether `existing` is a shot, heard under its own picture.
 */
function sameSoundRefusal(
  ctx: ToolContext,
  clip: { readonly assetId: string; readonly start: number; readonly end: number },
  existing: SameFramesPlacement | undefined,
  shot: boolean,
): string {
  const route =
    existing && shot
      ? `${existing.clipId} is a shot playing its own sound. To put that sound on an audio ` +
        `track, use professional_edit separate_sound with clipIds ["${existing.clipId}"]; or ` +
        `mute the shot first (professional_audio level, muted: true) and add this again.`
      : `Place it at a different time, use different media, or ${lengthenRoute(existing)}.`;
  return (
    `"${projectNames(ctx.project).asset(clip.assetId)}" already plays these same seconds ` +
    `${sharedSpan(clip, existing)}. A second copy of the same sound over the same moment does ` +
    `not mix — it plays the same file over itself, twice as loud. ${route}`
  );
}

/**
 * The one way two copies of the same frames at the same moment ARE both seen: a blurred fill,
 * the shot whole and fitted in front of a soft copy of itself that fills the frame.
 *
 * Appended to every picture refusal rather than guessed from the call: run 16 was refused a
 * second copy it wanted for exactly this, took the refusal at its word, and blocked the
 * treatment as impossible. The route depends only on the call's crop and on whether the other
 * copy is on the timeline or in this same call.
 *
 * @param askedWhole - The refused call already asked for the whole picture (`crop: null`), so
 *   the copy that is there shows it too and has to be the one that changes.
 * @param existing - The copy on the timeline, or `undefined` when this call booked it.
 */
function blurredFillRoute(askedWhole: boolean, existing: SameFramesPlacement | undefined): string {
  if (existing === undefined) {
    return (
      ' For a blurred fill, give one of the two entries crop: null: that one shows the whole ' +
      'picture, in front of the other.'
    );
  }
  if (askedWhole) {
    return (
      ` For a blurred fill, one copy has to fill the frame: give ${existing.clipId} a fill ` +
      'crop with set_clip_crop and blur it (apply_color_grade type "blur"), then add this ' +
      'shot again with crop: null.'
    );
  }
  return (
    ` For a blurred fill, keep ${existing.clipId} as the background (blur it with ` +
    'apply_color_grade type "blur") and add this shot again with crop: null: it lands on a ' +
    'layer in front, the whole picture fitted.'
  );
}

/** Whether a clip on the timeline is sounding: a sound, or a shot heard under its picture. */
function playsItsSound(project: Project, clip: Clip, track: Track): boolean {
  const asset = project.assets.find((candidate) => candidate.id === clip.assetId);
  if (clipRenderKind(clip.assetId, asset?.kind, track.type) === 'audio') return true;
  return (
    track.hidden !== true &&
    clip.speed !== 0 &&
    clipIsAudible(track, clip) &&
    (asset === undefined || assetHasSound(asset) !== false)
  );
}

/** Refuse a file that would play nothing on an audio track, where its picture is not shown. */
function assertCarriesSound(ctx: ToolContext, assetId: string, trackId: string): void {
  const asset = ctx.project.assets.find((candidate) => candidate.id === assetId);
  if (asset === undefined || assetHasSound(asset) !== false) return;
  throw new ToolRefusalError(
    `"${projectNames(ctx.project).asset(assetId)}" has no sound, and ${trackId} is an audio ` +
      'track: it plays sound and shows no picture. Put it on a video track to show it, or use ' +
      'a file that has sound.',
  );
}

/**
 * A placement that is heard and not seen: an audio file, or footage on an audio track (ADR 0216).
 * No crop, no layer to be in front of; only the same sound twice over the same seconds is refused.
 */
function addSoundOperation(
  clip: Placement & { readonly trackId: string },
  ctx: ToolContext,
  lanes: LaneAllocator,
  booked: BookedPlacement[],
): Operation[] {
  assertCarriesSound(ctx, clip.assetId, clip.trackId);
  const existing = existingPlacement(ctx.project, clip, (other, track) =>
    playsItsSound(ctx.project, other, track),
  );
  if (existing) {
    const track = ctx.project.timeline.tracks.find(({ id }) => id === existing.trackId);
    const asset = ctx.project.assets.find(({ id }) => id === clip.assetId);
    const shot = clipRenderKind(clip.assetId, asset?.kind, track?.type) !== 'audio';
    throw new ToolRefusalError(sameSoundRefusal(ctx, clip, existing, shot));
  }
  const twice = bookedPlacement(ctx.project, booked, clip, undefined);
  if (twice) {
    const shared = { assetId: clip.assetId, start: twice.overlapStart, end: twice.overlapEnd };
    throw new ToolRefusalError(sameSoundRefusal(ctx, shared, undefined, false));
  }
  const lane = lanes.allocate(clip.trackId, clip.start, clip.end);
  booked.push({ ...clip, crop: undefined });
  return [
    ...lane.setupOps,
    {
      type: 'add_clip',
      trackId: lane.trackId,
      assetId: clip.assetId,
      start: clip.start,
      end: clip.end,
      sourceStart: clip.sourceStart,
      sourceEnd: clip.sourceStart + (clip.end - clip.start),
    },
  ];
}

function addClipOperation(
  clip: {
    readonly trackId: string;
    readonly assetId: string;
    readonly start: number;
    readonly end: number;
    readonly sourceStart: number;
    /**
     * The geometry the caller chose: a rect of the source, or `null` for the whole picture
     * fitted inside the frame. Absent means the default — fill the frame (the portrait
     * auto-reframe, or the placer's cover crop over picture).
     */
    readonly crop?: CropRect | null | undefined;
  },
  ctx: ToolContext,
  lanes: LaneAllocator,
  picture: PicturePlacer,
  /**
   * Placements already handed out by THIS call, so a batch cannot duplicate inside
   * itself. Appended to as each entry is booked and read by {@link bookedPlacement},
   * which applies the same pin-and-overlap rule to them that {@link existingPlacement}
   * applies to the clips that were on the timeline before the call.
   */
  booked: BookedPlacement[],
): Operation[] {
  // Resolve the lane rather than trusting the one that was named — by two
  // different rules, because picture and everything else fail differently.
  //
  // Clips on one track can never overlap, and a placement that collided used to
  // take the whole patch down with the validator's overlap error. For a sound that is
  // a dead end for an intent lanes exist to express, so it is relocated to a lane with room.
  //
  // Picture is answered by `picture-layers.ts` (ADR 0169) because "a lane with
  // room" is not enough for it: the clip has to end up in FRONT of everything it
  // covers or it is composited behind it and never seen. That placer keeps the named
  // lane when the lane can be seen, moves to an existing front lane when there is
  // one, and otherwise opens a front lane in the same patch — for a full-frame
  // cutaway and a picture-in-picture alike (ADR 0180 amendment, 2026-09-29).
  //
  // Both are allocators rather than lookups because `add_clips` plans every entry
  // against the same pre-call timeline: without booking each span as it is handed
  // out, two overlapping entries in one batch would both be told the lane was
  // free, and two entries needing a front layer would each open one with the same id.
  //
  // The auto-reframe crop is computed FIRST and handed to the placer. Under ADR 0170 a crop
  // is geometry, so the cover crop is exactly what lets a landscape source sit over picture
  // in a portrait project; deciding the placement against the bare clip and cropping
  // afterwards refused the very placement the reframe exists to make legal.
  // THE SAME SHOT AT THE SAME MOMENT, TWICE, IS INVISIBLE WORK.
  //
  // The placer's job is to find a lane for a clip that collides with picture, and it does
  // it well — for a clip that is genuinely NEW. It cannot tell that from the same clip
  // sent again, and when the collision is with an identical copy of itself the honest
  // answer is not "open another layer". Run `137d8fd0` placed `Video_6381282` over 0–9s
  // three times and finished with nineteen video lanes for a sixty-second edit; two of
  // those copies can never be seen, and every one of them costs a lane, a render pass and
  // a row in the editor's timeline.
  //
  // Nothing else catches it: a second placement really does change the project, so the
  // run's no-change guard cannot see it, and the copies share no track so the validator
  // cannot either.
  // A sticker is not footage (plan/elements 07 §4, MD-E4): the picture placer would take it for
  // a cutaway and the reframe would cover-crop it to the full frame. It goes where the Stickers
  // tab puts one, with the same transform, whatever lane was named.
  const elementAsset = ctx.project.assets.find((asset) => asset.id === clip.assetId);
  if (isElementAsset(elementAsset)) {
    return buildAddStickerOps(ctx.project, elementAsset!, clip.start, clip.end, {
      trackId: clip.trackId,
      artFraction: elementArtFraction(elementAsset),
    }).operations as Operation[];
  }
  const named = ctx.project.timeline.tracks.find((track) => track.id === clip.trackId);
  if (elementAsset?.kind === 'audio' || named?.type === 'audio') {
    return addSoundOperation(clip, ctx, lanes, booked);
  }
  // The caller's crop wins; otherwise the portrait auto-reframe (see `autoReframeCrop`).
  // A copy of a shot that is cut out there is its background, whatever track was named: it goes
  // behind the cut-out, where it is seen round the subject, and is framed like it so the two
  // line up. `backgroundNote` tells the run when that is not the track it named.
  const cutOut = cutOutOfSameFrames(ctx.project, clip);
  const chosen =
    clip.crop === undefined && cutOut !== undefined ? (cutOut.clip.crop ?? null) : clip.crop;
  const fillCrop = (centred: CropRect): CropRect =>
    defaultFillCrop(
      ctx.project,
      { ...clip, sourceEnd: clip.sourceStart + (clip.end - clip.start) },
      centred,
      ctx.ledger,
    );
  const centredFill = chosen === undefined ? autoReframeCrop(ctx, clip) : undefined;
  const reframe = centredFill === undefined ? undefined : fillCrop(centredFill);
  const planned: CropRect | undefined = chosen === undefined ? reframe : (chosen ?? undefined);
  const geometry: KnownGeometry =
    chosen !== undefined || reframe !== undefined
      ? { crop: planned, isDefault: chosen === undefined }
      : undefined;
  const alreadyThere = existingPlacement(
    ctx.project,
    clip,
    (existing, track) =>
      track.type !== 'audio' && !isCutOut(existing) && !differentGeometry(geometry, existing),
  );
  if (alreadyThere) {
    throw new ToolRefusalError(sameFramesRefusal(ctx, clip, alreadyThere, cutOut));
  }
  const alreadyBooked = bookedPlacement(ctx.project, booked, clip, geometry);
  if (alreadyBooked) {
    // Named by the SHARED frames, not by this entry's own span: what the model has to
    // change is the overlap, and on the 0–9.9s / 0–28.3s pair of run `137d8fd0` the
    // entry's own span (0–28.3s) is not the part that was already placed.
    throw new ToolRefusalError(
      sameFramesRefusal(
        ctx,
        { assetId: clip.assetId, start: alreadyBooked.overlapStart, end: alreadyBooked.overlapEnd },
        undefined,
      ),
    );
  }
  // Past both checks, a copy of the same frames on the lane it names is a LAYERED copy (its
  // framing differs). The placer counts picture on the named lane like picture on any other
  // (AL45), so it goes in front of the copy it covers without being told which one it is.
  const placed = picture.place({
    trackId: clip.trackId,
    assetId: clip.assetId,
    start: clip.start,
    end: clip.end,
    compositing: planned ? { crop: planned } : {},
    ...(chosen !== undefined ? { keepGeometry: true } : {}),
    ...(cutOut !== undefined ? { behindDepth: cutOut.depth } : {}),
  });
  // The placer's own cover crop wins when it applied one: it is the crop the lane was
  // chosen on (`PicturePlacement.crop`), and the placer only applies it to an uncropped
  // candidate whose caller chose no geometry, so the two never both exist. Aimed like the
  // reframe's: it fills the frame from wherever its window sits.
  const crop = placed.crop === undefined ? planned : fillCrop(placed.crop);
  // A background put on another track than the one named keeps the id the run expects from the
  // name it gave, so its later calls in the same step find the clip. Not when it named the
  // cut-out's own track: there that id is the cut-out's.
  const rerouted = cutOut !== undefined && placed.trackId !== clip.trackId;
  const idTrack = rerouted && clip.trackId !== cutOut.trackId ? clip.trackId : placed.trackId;
  const clipId =
    crop || rerouted
      ? addClipId(ctx.project.timeline, idTrack, clip.assetId, clip.start)
      : undefined;
  const add: Operation = {
    type: 'add_clip',
    trackId: placed.trackId,
    assetId: clip.assetId,
    start: clip.start,
    end: clip.end,
    sourceStart: clip.sourceStart,
    sourceEnd: clip.sourceStart + (clip.end - clip.start),
    ...(clipId ? { clipId } : {}),
  };
  booked.push({ ...clip, crop });
  const ops = [...placed.setupOps, add];
  if (!crop || !clipId) return ops;
  return [...ops, { type: 'set_clip_crop', clipId, crop }];
}

/** Refused entries of a batch given their whole refusal; the rest give only the reason. */
const FULL_BATCH_REFUSALS = 3;

/**
 * Every entry of an `add_clips` call, or one refusal that names each entry it could not place.
 *
 * Stopping at the first cost a step per bad entry: run `skate-hype-10` fixed the one entry it
 * was told about and met the next.
 */
function addClipsOperations(
  clips: readonly Parameters<typeof addClipOperation>[0][],
  ctx: ToolContext,
): Operation[] {
  // ONE allocator and ONE picture placer for the whole batch, so entry N sees
  // the lanes — and the front layer — entries 1..N-1 already took.
  const lanes = createLaneAllocator(ctx.project.timeline);
  const picture = createPicturePlacer(ctx.project);
  const booked: BookedPlacement[] = [];
  const refused: { readonly entry: number; readonly error: ToolRefusalError }[] = [];
  const operations = clips.flatMap((clip, index) => {
    try {
      return addClipOperation(clip, ctx, lanes, picture, booked);
    } catch (error) {
      if (!(error instanceof ToolRefusalError)) throw error;
      refused.push({ entry: index + 1, error });
      return [];
    }
  });
  const first = refused[0];
  if (!first) return operations;
  if (refused.length === 1) throw first.error;
  const reasons = refused.map(({ entry, error }, index) => {
    const reason = index < FULL_BATCH_REFUSALS ? error.message : error.message.split('. ')[0]!;
    return `Entry ${String(entry)}: ${reason}`;
  });
  throw new ToolRefusalError(
    `${String(refused.length)} of the ${String(clips.length)} entries were refused, so none ` +
      `landed. ${reasons.join(' ')}`,
    {
      ...(first.error.refusalCause ? { refusalCause: first.error.refusalCause } : {}),
      editorReason: first.error.editorReason ?? first.error.message.split('. ')[0]!,
    },
  );
}

/** The clock a replacement's in-point is counted on: a source second, to the millisecond. */
const SOURCE_CLOCK_HZ = 1000;

export const TIMELINE_TOOLS: readonly ToolSpec[] = [
  readTool(
    {
      name: 'get_timeline',
      description:
        "The timeline's tracks and clips in full. Pass start/end (timeline seconds) " +
        'to read only the clips playing in that window; on a long sequence read ' +
        'sections, or use get_clips.',
    },
    // The same window `get_transcript` takes, for the same reason and in the same words.
    // Run 4c9b5f82 asked for `{start: 0, end: 50}` and then `{start: 0, end: 37}`, was told
    // `Unrecognized keys: "start", "end"` both times, and spent two of its seventeen model
    // calls learning that a read it had every reason to expect does not exist. A window on
    // a long timeline is the obvious ask; refusing it taught nothing and cost two turns.
    timelineWindowSchema,
    (a, ctx) => {
      const timeline = ctx.project.timeline;
      if (a.start === undefined && a.end === undefined) return timeline;
      const start = a.start ?? Number.NEGATIVE_INFINITY;
      const end = a.end ?? Number.POSITIVE_INFINITY;
      return {
        ...timeline,
        tracks: timeline.tracks.map((track) => ({
          ...track,
          clips: track.clips.filter((clip) => clip.end > start && clip.start < end),
        })),
      };
    },
  ),
  readTool(
    {
      name: 'get_transcript',
      description:
        'The word-level transcript in source time: where each word sits in the ' +
        'original recording, which matches the timeline only before any cut. To ' +
        'place captions or markers, or to point at a moment of the edit, use ' +
        'get_mapped_transcript instead. Pass start/end (source seconds) to read a ' +
        'window; on a long recording read sections, not the whole thing.',
    },
    transcriptWindowSchema,
    (a, ctx) => {
      const start = a.start ?? Number.NEGATIVE_INFINITY;
      const end = a.end ?? Number.POSITIVE_INFINITY;
      if (a.start === undefined && a.end === undefined) return ctx.project.transcript;
      return ctx.project.transcript.filter((w) => w.end > start && w.start < end);
    },
  ),
  readTool(
    {
      name: 'read_edit_signals',
      description:
        'Lay out what is measurably there across the edit, in time order: the facts ' +
        'to choose a move from, never the move. Pass the signals you have gathered ' +
        '(map_footage chapters and highlights, analyze_silence ranges, ' +
        'detect_scenes cuts); transcript emphasis is measured from the project for ' +
        'you. Returns [{ kind: highlight|chapter|silence|emphasis|scene_change, t0, ' +
        "t1, observation, from }] in timeline seconds, with each chapter's shape " +
        '(length, highlights inside, words spoken) and each silence long enough to ' +
        'notice. from says whether a signal was supplied by you or measured here: a ' +
        'chapter you supplied without reading the footage is still only your claim. ' +
        'It does not rank or recommend — which move an observation deserves (a ' +
        'punch-in, a reframe, a ramp, a cut, nothing) is your judgment. Does not ' +
        'edit the timeline.',
      capabilities: ['analysis', 'visual'],
    },
    proposeEditsSchema,
    (a, ctx) =>
      readEditSignals({
        ...(a.chapters ? { chapters: a.chapters } : {}),
        ...(a.highlights ? { highlights: a.highlights } : {}),
        ...(a.silences ? { silences: a.silences } : {}),
        ...(a.sceneCuts ? { sceneCuts: a.sceneCuts } : {}),
        transcript: ctx.project.transcript,
      }),
  ),
  readTool(
    {
      name: 'get_timeline_summary',
      description:
        'A compact overview of the timeline: total length and, per track, its id, ' +
        'type, flags, mix role, clip count and first/last clip times, plus marker ' +
        'and transcript-word counts. Orient with this on a large project; it is far ' +
        'cheaper than get_timeline.',
    },
    noArgs,
    (_args, ctx) => {
      // Which video tracks nothing could be SEEN on, because picture in front of them
      // already covers the whole sequence. `arrangementLine` reports the same fact from
      // the same helper — a run that reads this tool and a run that reads the arrangement
      // fact must hold the timeline in the same terms, and run `369e8c82` spent fifteen
      // minutes placing stock onto an "empty" track neither of them said was unusable.
      const blocked = tracksCoveredByPictureInFront(ctx.project);
      const tracks = ctx.project.timeline.tracks.map((track) => ({
        id: track.id,
        type: track.type,
        clipCount: track.clips.length,
        firstClipStart: track.clips.length ? Math.min(...track.clips.map((c) => c.start)) : null,
        lastClipEnd: track.clips.length ? Math.max(...track.clips.map((c) => c.end)) : null,
        ...(track.type === 'effect' ? { effectCount: effectLayersOf(track).length } : {}),
        ...(blocked.has(track.id) ? { hiddenBehindPicture: true } : {}),
        ...(track.muted !== undefined ? { muted: track.muted } : {}),
        ...(track.locked !== undefined ? { locked: track.locked } : {}),
        ...(track.hidden !== undefined ? { hidden: track.hidden } : {}),
        // The mix role an editor (or set_track_flags) authored — the label duck_roles works
        // by, and the one flag a run could not read back anywhere (run `cc907070`).
        ...(track.role !== undefined ? { role: track.role } : {}),
      }));
      return {
        durationSeconds: tracks.reduce((max, t) => Math.max(max, t.lastClipEnd ?? 0), 0),
        trackCount: tracks.length,
        clipCount: tracks.reduce((sum, t) => sum + t.clipCount, 0),
        tracks,
        markerCount: ctx.project.markers.length,
        transcriptWordCount: ctx.project.transcript.length,
      };
    },
  ),
  readTool(
    {
      name: 'get_timeline_map',
      description:
        'The authoritative source↔timeline timing of every clip: assetId, source ' +
        "in/out, timeline in/out, speed and track, plus the timeline's length and " +
        'revision. Read it to relate a moment in the footage to a moment of the ' +
        'edit. Any cut, trim, move or speed change makes an earlier reading stale; ' +
        'the revision tells you. It takes no arguments and returns every clip — on ' +
        'a long timeline read a window with get_clips instead.',
    },
    noArgs,
    (_args, ctx) => buildTimelineMap(ctx.project.timeline),
  ),
  readTool(
    {
      name: 'map_time',
      description:
        'Convert one time between the footage and the edit, accounting for trims, ' +
        'speed and reuse. { sourceTime, assetId } asks where a moment of footage ' +
        'plays: the answer is a list, empty if it was cut and several entries if it ' +
        'is used more than once. { sequenceTime } asks what plays at a timeline ' +
        'time. No arguments returns the whole timeline map.',
    },
    z
      .object({
        sourceTime: seconds.optional(),
        assetId: filterString(),
        sequenceTime: seconds.optional(),
      })
      .strict(),
    (a, ctx) => {
      const map = buildTimelineMap(ctx.project.timeline);
      const fps = ctx.project.fps;
      // P3.2: the answer carries the FRAME, not only the second. `map_time` exists so the
      // model does not do this arithmetic itself — "it accounts for trims, speed, and
      // reuse" — and a frame number is the natural completion of that promise now that a
      // frame is a real thing on this timeline (ADR 0146). Only SEQUENCE frames are
      // reported: a source asset may run at its own rate, which this tool is not given.
      if (a.sequenceTime !== undefined) {
        return {
          at: mapSequenceTime(map, a.sequenceTime),
          sequenceFrame: secondsToFrame(a.sequenceTime, fps),
          fps,
          revision: map.revision,
        };
      }
      // No timestamp asked about ⇒ hand back the whole mapping rather than
      // erroring: every read tool must answer usefully with no arguments, and
      // the map is the right answer to "tell me about the timing".
      if (a.sourceTime === undefined) return { ...map, fps };
      const assetId = a.assetId ?? ctx.project.assets[0]?.id;
      if (assetId === undefined) {
        throw new Error('map_time needs an assetId — this project has no assets.');
      }
      return {
        hits: mapSourceTime(map, assetId, a.sourceTime).map((hit) => ({
          ...hit,
          sequenceFrame: secondsToFrame(hit.sequenceTime, fps),
        })),
        fps,
        revision: map.revision,
      };
    },
  ),
  readTool(
    {
      name: 'get_mapped_transcript',
      description:
        'The transcript as it plays on the edited timeline: only the words that ' +
        'survived the cuts, each with its timeline time, its source time and the ' +
        'clip carrying it — so anything you read here is audible. Build captions, ' +
        'markers and any quote of the video from this. Also returns the runs: ' +
        'stretches of continuous speech with their timeline bounds and word counts. ' +
        'A caption cue may span picture cuts but must not cross a run boundary, ' +
        'because the words either side were never spoken in one breath; split cues ' +
        'at run bounds. Pass start/end (timeline seconds) to read a window.',
    },
    transcriptWindowSchema,
    (a, ctx) => {
      const map = buildTimelineMap(ctx.project.timeline);
      // The timings the model cuts on. An unattributed word matching any asset reports
      // narration as audible inside a silent b-roll clip, and every cut placed from that
      // reading is wrong before the model does anything.
      const mapped = mapTranscript(
        map,
        ctx.project.transcript,
        speechAssetIdsFor(ctx.project.assets, ctx.project.transcript),
      );
      const start = a.start ?? Number.NEGATIVE_INFINITY;
      const end = a.end ?? Number.POSITIVE_INFINITY;
      const words = mapped.words.filter((w) => w.end > start && w.start < end);
      // WHY runs do not carry their words: `MappedTranscript.runs[].words` repeats every
      // word object already in `words`, so the payload was exactly twice the size of the
      // information in it — 81 words serialized to 27 KB. A run recall then cost six
      // turns of paging at the recall budget, which is how a caption run spent its whole
      // step allowance retrieving a transcript it had already been given.
      //
      // Nothing is lost. A run is a time span, and the words inside it are the words
      // whose midpoint falls in that span — the same ownership rule `verify_captions`
      // applies, so what this returns and what the verifier enforces cannot disagree.
      const runs = mapped.runs
        .filter((r) => r.end > start && r.start < end)
        .map((run) => ({
          clipId: run.clipId,
          assetId: run.assetId,
          start: run.start,
          end: run.end,
          wordCount: words.filter((w) => {
            const mid = (w.start + w.end) / 2;
            return mid >= run.start - 1e-6 && mid <= run.end + 1e-6;
          }).length,
        }));
      // P3.2: word-accurate captioning is frame-accurate captioning or it is neither. The
      // frame span is what a trim can actually be aimed at — "cut before she says but"
      // means a frame, and the model should not be deriving it from a float.
      const fps = ctx.project.fps;
      // NEAREST, deliberately — see `frame-round-trip.test.ts`. A floor would place the
      // cut a frame early; the reported frame is the one closest to where the word
      // actually begins, and that decision is not what the word-boundary defect was about.
      const timedWords = words.map((w) => ({
        ...w,
        startFrame: secondsToFrame(w.start, fps),
        endFrame: secondsToFrame(w.end, fps),
        // The SAME instants as the frames, expressed in seconds.
        //
        // Every cut tool takes seconds, and `quantizePatch` rounds whatever it is given to
        // the nearest frame. So a run that read the right frame here and then passed the
        // word's raw `start` — which is what the tools accept — had its cut rounded back
        // across the word edge by the quantizer. It was doing everything asked of it. The
        // fix is not another instruction: it is to stop publishing two answers to "when
        // does this word begin". `start`/`end` remain in the payload as the measurement;
        // these two are the edit points, and they are what the digest shows.
        startSeconds: frameToSeconds(secondsToFrame(w.start, fps), fps),
        endSeconds: frameToSeconds(secondsToFrame(w.end, fps), fps),
      }));
      // No word maps although the transcript survives the cuts: every clip carrying it is
      // silenced (desktop run `001be135`, a recap's muted soundtrack under a voiceover nobody
      // had transcribed). An empty list alone reads as "the edit has no speech" — say whose
      // speech is muted and what audible asset has no transcript (`unheard-speech.ts`).
      const unheard = mapped.words.length === 0 ? unheardSpeechNote(ctx.project, map) : '';
      const spoken = new Set(words.map((w) => w.assetId));
      const estimated = assetsWithEstimatedWordTimes(ctx.project.transcript).filter((id) =>
        spoken.has(id),
      );
      return {
        words: timedWords,
        runs,
        droppedCount: mapped.droppedCount,
        fps,
        revision: mapped.revision,
        ...(estimated.length === 0
          ? {}
          : {
              wordTimes:
                `word times for ${estimated.join(', ')} are old estimates, transcribing ` +
                `${estimated.length === 1 ? 'it' : 'each'} again measures them`,
            }),
        ...(unheard === '' ? {} : { note: unheard }),
      };
    },
  ),
  readTool(
    {
      name: 'list_edit_boundaries',
      description:
        'Every real cut in the sequence — where one clip ends and the next begins — ' +
        'with the two clip ids, the timeline time and the longest transition the ' +
        'cut can carry. A transition can only go at one of these; a turning point ' +
        'inside a continuous clip is not a cut until you split the clip there. ' +
        'Where the footage has been measured each cut also carries delta (how far ' +
        'apart the two shots are in luma, warmth, shot size, setting and motion; ' +
        'signed, the incoming shot minus the outgoing) and flags (jump_cut, ' +
        'exposure_jump, wb_jump, size_jump, black_in, soft_in). Records with ' +
        'cutaway: "in"|"out" are where a shot laid over other picture enters or ' +
        'leaves; add_transitions with includeCutaways treats those.',
    },
    noArgs,
    (_args, ctx) => {
      // P3.2: a boundary HAS a frame. This module's whole reason for existing is that a
      // cut is a boundary rather than an effect on a clip; a boundary an editor can name
      // is one they can name in frames, and a transition's ceiling is a frame count
      // before it is a duration.
      const fps = ctx.project.fps;
      // VU2.5: the same cut, measured. `delta` is signed to − from throughout, and every
      // field is `null` when the tier that answers it has not run — never 0, which would
      // read as "no difference". This is the input `add_transitions` reads, so a model
      // that wants to explain a choice can read exactly what the policy read.
      const cuts = cutIndexOf(pictureOf(ctx));
      const onTracks = listEditBoundaries(ctx.project.timeline, ctx.project.assets).map(
        (boundary) => {
          const cut = cuts.get(cutKey(boundary.fromClipId, boundary.toClipId));
          return {
            ...boundary,
            frame: secondsToFrame(boundary.at, fps),
            maxTransitionFrames: secondsToFrame(boundary.maxTransitionSeconds, fps),
            fps,
            ...(cut === undefined || !cutHasFacts(cut)
              ? {}
              : { delta: cut.delta, flags: cut.flags }),
          };
        },
      );
      // A cutaway's entrance and exit are not cuts on any track, and until they were listed
      // here the agent told an editor who asked for transitions three times that "the edit
      // has only one real cut" (captured runs, 2026-09-21..23). Listed after the cuts and
      // marked, so a reader that only knows cuts still reads the cuts exactly as before.
      const cutaways = listCutawayEdges(ctx.project.timeline).map((edge) => ({
        cutaway: edge.edge,
        trackId: edge.trackId,
        clipId: edge.clipId,
        at: edge.at,
        frame: secondsToFrame(edge.at, fps),
        ...(edge.beneathClipId === undefined ? {} : { beneathClipId: edge.beneathClipId }),
        maxTransitionSeconds: edge.maxTransitionSeconds,
        maxTransitionFrames: secondsToFrame(edge.maxTransitionSeconds, fps),
        fps,
        ...(edge.existingKind === undefined ? {} : { transition: edge.existingKind }),
      }));
      return [...onTracks, ...cutaways];
    },
  ),
  readTool(
    {
      name: 'get_clips',
      description:
        'List clips as compact rows — ids, timeline times, source in/out, cropped ' +
        'and graded flags, effect and keyframe counts — optionally for one trackId ' +
        'and/or a start/end window (timeline seconds), paged with offset/limit ' +
        '(default 50, max 200). Returns { clips, total, hasMore }. Use it instead ' +
        'of get_timeline on a long project, and get_clip for one clip in full. ' +
        'cropped checks reframing across a whole cut in one call: an uncropped clip ' +
        "whose source shape differs from the project's renders with black bars. " +
        'Where the footage has been measured each row also carries picture — the ' +
        "main shot's framing, motion, exposure, warmth and description, with how " +
        'each is known and how confidently.',
    },
    getClipsSchema,
    (a, ctx) => {
      const start = a.start ?? Number.NEGATIVE_INFINITY;
      const end = a.end ?? Number.POSITIVE_INFINITY;
      const matched = ctx.project.timeline.tracks
        .filter((track) => a.trackId === undefined || track.id === a.trackId)
        .flatMap((track) => track.clips)
        .filter((clip) => clip.end > start && clip.start < end)
        .sort((x, y) => x.start - y.start || x.trackId.localeCompare(y.trackId));
      const offset = a.offset ?? 0;
      const limit = a.limit ?? GET_CLIPS_DEFAULT_LIMIT;
      const page = matched.slice(offset, offset + limit);
      const slice = pictureOf(ctx);
      const repeats = repeatedSourceOf(ctx.project);
      return {
        clips: page.map((clip) =>
          clipRow(clip, pictureBlockFor(slice, clip.id, 'compact'), repeats.get(clip.id)),
        ),
        total: matched.length,
        hasMore: offset + page.length < matched.length,
      };
    },
  ),
  readTool(
    {
      name: 'get_clip',
      description:
        'One clip in full: effects, keyframes, styling, its trackId, and picture — ' +
        'every shot the clip shows and what is measured or recognised about it. The ' +
        'deep read to pair with get_clips.',
    },
    z.object({ clipId: z.string() }).strict(),
    (a, ctx) => {
      const found = findClipById(ctx.project.timeline, a.clipId);
      if (!found) {
        return { error: `Unknown clip "${a.clipId}". ${clipCandidates(ctx.project, a.clipId)}` };
      }
      // The deep read carries every shot this clip shows, not just the dominant one: a
      // clip spanning a scene change has two, and a decision about the second cannot be
      // made from a summary of the first.
      const picture = pictureBlockFor(pictureOf(ctx), a.clipId, 'full');
      const { assetId, sourceStart, sourceEnd } = found.clip;
      const subject = subjectIn(subjectTracks(ctx.ledger), assetId, sourceStart, sourceEnd);
      return {
        trackId: found.track.id,
        clip: found.clip,
        ...treatmentField(found.clip),
        ...(picture === undefined ? {} : { picture }),
        ...(subject === undefined ? {} : { subject: subjectWords(subject) }),
      };
    },
  ),
  readTool(
    {
      name: 'get_selected_range',
      description:
        "The editor's selected timeline range (start/end seconds), or null when " +
        'nothing is selected.',
    },
    noArgs,
    (_args, ctx) => ctx.selection ?? null,
  ),
  mutateTool(
    {
      name: 'replace_clip',
      description:
        'Swap what a clip shows for another asset, or for another part of the same ' +
        'one, in place: a better take, a shot with something in it that must go. It ' +
        "keeps the clip's place, length, speed, grade, crop, animation, drawn masks " +
        'and transitions, which delete_clip and add_clip would throw away. sourceStart ' +
        'is the source second to start from. Cut-outs and tracked masks of the old ' +
        'footage are removed. The result says what was kept and what is heard now.',
      // Compiled by editor-core, which exists in TypeScript only; MCP serves it by name
      // (`UI_INDEPENDENT_HOST_TOOLS`).
      hostUiOnly: true,
      derivedOpTypes: [
        'set_clip_crop',
        'remove_mask',
        'paste_masks',
        'remove_clip_effect',
        'adjust_audio',
      ],
    },
    z.object({ clipId: z.string(), assetId: z.string(), sourceStart: seconds.default(0) }).strict(),
    (a, ctx) => {
      const result = compileEditorCommand({
        timeline: ctx.project.timeline,
        assets: ctx.project.assets,
        sequenceRate: rationalFrameRate(ctx.project.fps),
        frame: ctx.project.resolution,
        command: {
          type: 'replace_edit',
          timelineRevision: ctx.project.timeline.revision ?? 0,
          clipId: a.clipId,
          assetId: a.assetId,
          sourceIn: {
            domain: 'source',
            frame: Math.round(a.sourceStart * SOURCE_CLOCK_HZ),
            rate: { numerator: SOURCE_CLOCK_HZ, denominator: 1 },
          },
        },
      });
      if (result.status === 'compiled') return [...result.patch.operations] as Operation[];
      if (result.code === 'no_op') {
        throw new NothingToChangeError(result.detail, 'it already shows that part of the footage');
      }
      if (result.code === 'missing_clip') {
        throw new ToolRefusalError(
          `Unknown clip "${a.clipId}". ${clipCandidates(ctx.project, a.clipId)}`,
        );
      }
      throw new ToolRefusalError(result.detail);
    },
  ),
  mutateTool(
    {
      name: 'trim_clip',
      description:
        "Set a clip's start and/or end in timeline seconds (leave one out to keep " +
        "it); the source in/out follows, scaled by the clip's speed. Use it to " +
        "tighten or extend one clip's edges. To change what a clip shows, or which " +
        'part of its asset it reads, without moving it, use replace_clip.',
    },
    trimSchema,
    (a, ctx) => {
      const found = findClipById(ctx.project.timeline, a.clipId);
      // An unknown clip is left to the validator, which names the ids that do exist; the
      // missing edge then has nothing to default to and is passed through as given.
      const start = a.start ?? found?.clip.start ?? Number.NaN;
      const end = a.end ?? found?.clip.end ?? Number.NaN;
      if (!found && (Number.isNaN(start) || Number.isNaN(end))) {
        throw new ToolRefusalError(
          `trim_clip: no clip "${a.clipId}" on the timeline to read the missing edge from — ` +
            'get_clips lists the ids, or pass both start and end.',
        );
      }
      return [{ type: 'trim_clip', clipId: a.clipId, start, end }];
    },
  ),
  mutateTool(
    {
      name: 'split_clip',
      description: 'Split a clip in two at a timeline time inside it.',
    },
    z.object({ clipId: z.string(), at: seconds }).strict(),
    (a) => [{ type: 'split_clip', clipId: a.clipId, at: a.at }],
  ),
  mutateTool(
    {
      name: 'delete_range',
      description:
        'Delete a timeline range (seconds) on one track, leaving a gap. Use ' +
        'ripple_delete instead when the gap should close, and delete_clip / delete_clips ' +
        'when you mean specific clips — ids are safer than times worked out by hand.',
    },
    deleteSchema,
    (a) => [{ type: 'delete_range', trackId: a.trackId, start: a.start, end: a.end }],
  ),
  mutateTool(
    {
      name: 'delete_clip',
      description:
        'Delete one clip by id. ripple: true also closes the gap (later clips on ' +
        'its track shift earlier).',
    },
    z.object({ clipId: z.string(), ripple: boolean().optional() }).strict(),
    (a, ctx) => [clipDeleteOp(ctx.project, a.clipId, a.ripple ?? false)],
  ),
  mutateTool(
    {
      name: 'delete_clips',
      description:
        'Delete several clips by id in one call (max 50). ripple: true closes each ' +
        'gap (later clips shift earlier).',
    },
    z
      .object({
        clipIds: z.array(z.string()).min(1).max(50),
        ripple: boolean().optional(),
      })
      .strict(),
    (a, ctx) => {
      const ripple = a.ripple ?? false;
      const ops = [...new Set(a.clipIds)].map((clipId) =>
        clipDeleteOp(ctx.project, clipId, ripple),
      );
      // Ripple shifts everything after each cut earlier, so delete back-to-front:
      // the ranges were computed against the CURRENT timeline and stay correct
      // only while nothing before them has moved.
      return ripple ? ops.sort((x, y) => y.start - x.start) : ops;
    },
  ),
  mutateTool(
    {
      name: 'ripple_delete',
      description:
        'Delete a timeline range (seconds) on one track and close the gap — later ' +
        'clips shift earlier. The usual way to cut dead air.',
    },
    deleteSchema,
    (a) => [{ type: 'ripple_delete', trackId: a.trackId, start: a.start, end: a.end }],
  ),
  mutateTool(
    {
      name: 'reorder_clips',
      description:
        'Reorder one track\'s clips ("put the last shot first", "swap these two"). ' +
        'Pass the track and all its clip ids in the new order; they are re-laid end ' +
        'to end, each keeping its length and media, so nothing is added or lost. ' +
        'The order you send is final: do not re-apply a positional instruction to ' +
        'the result of your own reorder. move_clip cannot reorder, and deleting and ' +
        're-adding clips can lose footage.',
    },
    z
      .object({
        trackId: z.string(),
        clipIds: z
          .array(z.string())
          .min(1)
          .max(500)
          .describe("All the track's clip ids, each once, in play order"),
      })
      .strict(),
    (a, ctx) => {
      const track = ctx.project.timeline.tracks.find((t) => t.id === a.trackId);
      if (!track) {
        throw new ToolRefusalError(
          `reorder_clips: no track "${a.trackId}". The tracks in this timeline are: ` +
            `${ctx.project.timeline.tracks.map((t) => t.id).join(', ')}.`,
        );
      }
      // THE ORDER ASKED FOR IS THE ORDER THAT IS ALREADY THERE.
      //
      // `reorder_clips` re-lays the whole track, so it is the one tool where "do it again"
      // is indistinguishable from "do nothing" — and a no-op that reports `completed` is
      // worse than an error, because it resets every run-stopper as if a clip had moved
      // (the same failure `conductor.ts` records for a fader re-set to the dB it was
      // already at, ten times). Live run `vu-ledger-all/reorder-last-first` shows where
      // that leads: five accepted reorders re-deriving "move the last one to the front"
      // against the track each one had just changed, rotating five clips back to their
      // ORIGINAL order and reporting "Applied 5 edits".
      //
      // Answered as already done, which is recoverable and informative: it tells the model the
      // arrangement it wants is the arrangement it has, the fact it was failing to notice, and
      // it earns no progress credit (`conductor.ts#onTurnResult`).
      const current = [...track.clips].sort((x, y) => x.start - y.start).map((c) => c.id);
      if (current.length === a.clipIds.length && current.every((id, i) => id === a.clipIds[i])) {
        throw new NothingToChangeError(
          `Track "${a.trackId}" is already in that exact order (${current.join(' → ')}), so ` +
            'nothing moved. If you have just reordered it, that edit landed: read the track ' +
            'before ordering it again.',
          'the clips are already in that order',
        );
      }
      return [{ type: 'reorder_clips', trackId: a.trackId, clipIds: a.clipIds }];
    },
  ),
  mutateTool(
    {
      name: 'tighten_clips',
      description:
        'Tighten pacing in one call: every clip on a track (or inside a start/end ' +
        'window of it) longer than shotSeconds is trimmed to that length — its ' +
        'opening kept, its tail cut — and the gaps are closed so the shots run end ' +
        'to end. Pass keepClipIds for shots to leave as they are (the first and ' +
        'last, a hero shot). Use it for "tighter", "faster", "punchier" or "shorter ' +
        'cuts" on footage already in order, instead of deleting the section and ' +
        're-adding it. It changes shot length, not playback speed (set_clip_speed).',
    },
    z
      .object({
        trackId: z.string().min(1),
        shotSeconds: numeric(z.number().min(0.1).max(60)),
        start: seconds.optional(),
        end: seconds.optional(),
        keepClipIds: z.array(z.string().min(1)).max(200).optional(),
      })
      .strict(),
    (a, ctx) => {
      const track = ctx.project.timeline.tracks.find((t) => t.id === a.trackId);
      if (!track) {
        throw new ToolRefusalError(
          `tighten_clips: no track "${a.trackId}". The tracks in this timeline are: ` +
            `${ctx.project.timeline.tracks.map((t) => t.id).join(', ')}.`,
        );
      }
      if (a.start !== undefined && a.end !== undefined && a.end <= a.start) {
        throw new ToolRefusalError('tighten_clips: end must be after start.');
      }
      const keep = new Set(a.keepClipIds ?? []);
      const lo = a.start ?? Number.NEGATIVE_INFINITY;
      const hi = a.end ?? Number.POSITIVE_INFINITY;
      const inWindow = track.clips.filter((c) => c.start >= lo && c.end <= hi);
      const targets = inWindow.filter((c) => !keep.has(c.id) && c.end - c.start > a.shotSeconds);
      const considered = inWindow.filter((c) => !keep.has(c.id));
      if (targets.length === 0 && considered.length > 0) {
        const longest = Math.max(...considered.map((c) => c.end - c.start));
        throw new NothingToChangeError(
          `On ${track.id} there is nothing to tighten: of ${String(considered.length)} clip(s) considered ` +
            `the longest is ${longest.toFixed(2)}s, and shotSeconds is ${String(a.shotSeconds)}. ` +
            'For a tighter cut, lower shotSeconds or widen the window.',
          'every shot is already that short',
        );
      }
      if (targets.length === 0) {
        const longest = inWindow.reduce((m, c) => Math.max(m, c.end - c.start), 0);
        throw new ToolRefusalError(
          `tighten_clips: nothing to tighten on ${track.id}${a.start !== undefined || a.end !== undefined ? ' in that window' : ''} — ` +
            `${String(inWindow.length)} clip(s) considered, the longest is ${longest.toFixed(2)}s, ` +
            `and shotSeconds is ${String(a.shotSeconds)}. Lower shotSeconds, widen the window, or drop keepClipIds.`,
        );
      }
      const trims: Operation[] = targets.map((c) => ({
        type: 'trim_clip' as const,
        clipId: c.id,
        start: c.start,
        end: c.start + a.shotSeconds,
      }));
      // Re-lay the whole track in its current order: `reorder_clips` closes every gap the
      // trims opened without deleting or adding anything (ADR 0173).
      const order = [...track.clips].sort((x, y) => x.start - y.start).map((c) => c.id);
      return [...trims, { type: 'reorder_clips' as const, trackId: track.id, clipIds: order }];
    },
  ),
  mutateTool(
    {
      name: 'move_clip',
      description:
        'Move one clip to a track at a new timeline start (its length unchanged). ' +
        'To reorder a track use reorder_clips.',
    },
    z.object({ clipId: z.string(), toTrackId: z.string(), toStart: seconds }).strict(),
    (a, ctx) => {
      // Moving picture over picture is the same question `add_clip` answers, so it
      // goes through the same placer: the clip lands in front of what it covers (on a
      // layer opened here when there is none), and a full-frame one that would swallow a
      // cutaway whole is refused in the same words. Unlike a fresh placement
      // this clip ALREADY carries compositing — a crop, a punch-in, a blend mode —
      // so the real fields are handed over rather than assumed empty. An unknown
      // clip is left to the validator, which names the ids that do exist.
      const found = findClipById(ctx.project.timeline, a.clipId);
      if (!found) {
        return [
          { type: 'move_clip', clipId: a.clipId, toTrackId: a.toTrackId, toStart: a.toStart },
        ];
      }
      // A sticker moves like one placed from the Stickers tab: to a graphics lane with room,
      // never through the picture placer (plan/elements 07 §4).
      if (isElementAsset(ctx.project.assets.find((asset) => asset.id === found.clip.assetId))) {
        const without: Timeline = {
          ...ctx.project.timeline,
          tracks: ctx.project.timeline.tracks.map((track) => ({
            ...track,
            clips: track.clips.filter((clip) => clip.id !== a.clipId),
          })),
        };
        const lane = stickerLane(
          { timeline: without, assets: ctx.project.assets },
          a.toStart,
          a.toStart + (found.clip.end - found.clip.start),
          a.toTrackId,
        );
        return [
          ...lane.setupOps,
          { type: 'move_clip', clipId: a.clipId, toTrackId: lane.trackId, toStart: a.toStart },
        ];
      }
      const lane = ctx.project.timeline.tracks.find((track) => track.id === a.toTrackId);
      if (lane?.type === 'audio') {
        assertCarriesSound(ctx, found.clip.assetId, lane.id);
        return [
          { type: 'move_clip', clipId: a.clipId, toTrackId: a.toTrackId, toStart: a.toStart },
        ];
      }
      const placed = createPicturePlacer(ctx.project).place({
        trackId: a.toTrackId,
        assetId: found.clip.assetId,
        start: a.toStart,
        end: a.toStart + (found.clip.end - found.clip.start),
        ignoreClipId: a.clipId,
        compositing: found.clip,
      });
      return [
        ...placed.setupOps,
        { type: 'move_clip', clipId: a.clipId, toTrackId: placed.trackId, toStart: a.toStart },
      ];
    },
  ),
  mutateTool(
    {
      name: 'add_track',
      description:
        'Create an empty track. Clips on one track cannot overlap, so a new track ' +
        'is how things that play together stack — text overlays, captions, an audio ' +
        'bed — when no existing track is free there. Picture placed over footage ' +
        'rarely needs it: add_clip opens a track in front itself. type audio is ' +
        'for sound: footage there is heard and not seen. The others (video, ' +
        'caption, overlay) set the label and icon only. atIndex is the stacking slot, 0 being the front (nearest the ' +
        'viewer); left out, the track is added in front. Pass id to name the track ' +
        'for what it holds (titles, music, narration) and use it as trackId in the ' +
        'same step; otherwise an id is generated and appears in the next timeline ' +
        'read. role labels the sound of a video or audio track for the mix, as ' +
        'set_track_flags does.',
      capabilities: ['edit', 'tracks'],
    },
    z
      .object({
        type: z.enum(['video', 'audio', 'caption', 'overlay']).default('overlay'),
        atIndex: numeric(z.number().int().nonnegative()).optional(),
        id: filterString(),
        role: AudioRoleSchema.optional(),
      })
      .strict()
      .refine((a) => a.role === undefined || a.type === 'video' || a.type === 'audio', {
        message: 'role labels sound, so it needs type video or audio.',
      }),
    (a, ctx) => [
      {
        type: 'add_layer',
        layerId: a.id ?? nextNamedLaneId(ctx.project.timeline, a.type),
        layerType: a.type,
        atIndex: a.atIndex ?? 0,
        ...(a.role === undefined ? {} : { role: a.role }),
      },
    ],
  ),
  mutateTool(
    {
      name: 'remove_track',
      description:
        'Remove a track and every clip on it. Prefer deleting the specific clips; ' +
        'remove a populated track only when that is what the request asks for.',
      capabilities: ['edit', 'tracks'],
    },
    z.object({ trackId: z.string() }).strict(),
    (a) => [{ type: 'remove_layer', layerId: a.trackId }],
  ),
  mutateTool(
    {
      name: 'move_track',
      description:
        'Move a track to another stacking slot; toIndex 0 is the front (nearest the ' +
        'viewer). Clips are untouched. Use it to put an overlay above the footage ' +
        'it should cover, or b-roll behind a text overlay.',
      capabilities: ['edit', 'tracks'],
    },
    z.object({ trackId: z.string(), toIndex: numeric(z.number().int().nonnegative()) }).strict(),
    (a) => [{ type: 'move_layer', layerId: a.trackId, toIndex: a.toIndex }],
  ),
  mutateTool(
    {
      name: 'add_clip',
      description:
        'Place an asset from the bin on a track. start/end are timeline seconds; ' +
        'sourceStart is where playback begins in the asset (default 0), so one ' +
        'asset can be placed many times from different points. The clip plays at ' +
        '1×, reading the source from sourceStart for the length of its timeline ' +
        'span; a sourceEnd you send is ignored. Copy assetId from the asset list ' +
        'and trackId from the timeline: they are different ids. Clips on one track ' +
        'cannot overlap. On an audio track a video file plays its sound and shows ' +
        'nothing. On any other, video or an image placed over footage already ' +
        'there lands on a track in front of it (one is opened if needed; the result ' +
        'says where) and fills the frame: a cutaway. For a layered look — ' +
        'picture-in-picture, a split-screen panel, a blurred-fill foreground — pass ' +
        'crop (source fractions {x, y, width, height}, or null for the whole ' +
        'picture fitted inside the frame with transparent bars), then scale or move ' +
        'it with add_keyframes, or fade, blend or mask it; the preview composites ' +
        'every layer as the export does. In a portrait project, a source measured ' +
        'as landscape and placed without crop gets a fill crop so it does not export ' +
        'with black bars: on its subject where one was measured, centred where not. ' +
        'The result says which; move it with set_clip_crop. A source list_assets ' +
        'marks shape: "unmeasured" gets no crop; set one yourself.',
      // The crop rides along with the placement it belongs to — see `ToolSpec.derivedOpTypes`.
      derivedOpTypes: ['set_clip_crop'],
    },
    z
      .object({
        trackId: z.string(),
        assetId: z.string(),
        start: seconds,
        end: seconds,
        sourceStart: seconds.default(0),
        // Backward-compatible input only. add_clip has no speed argument, so sourceEnd
        // is derived below from the one authoritative duration (end - start). Keeping
        // this optional field accepts older MCP/provider calls without letting a model
        // create an internally inconsistent clip.
        sourceEnd: seconds.optional(),
        /** The part of the source to show; null = the whole picture, fitted. See addClipOperation. */
        crop: CropRectSchema.nullable().optional(),
      })
      .strict(),
    (a, ctx) =>
      addClipOperation(
        a,
        ctx,
        createLaneAllocator(ctx.project.timeline),
        createPicturePlacer(ctx.project),
        // One placement, so nothing can precede it within the call.
        [],
      ),
  ),
  mutateTool(
    {
      name: 'add_clips',
      description:
        'Place many assets on one track in one call and one undo — add_clip, once per entry. ' +
        'Use it to lay out a sequence: a montage, a b-roll pass, photos to the music. ' +
        "Entries are { assetId, start, end, sourceStart? } and follow add_clip's rules: " +
        'timeline seconds, real asset ids, no overlaps on the track, the source range ' +
        'derived for you, and the same fill crop for landscape sources in a portrait ' +
        'project. The call is validated as a whole: if one entry is rejected none land and ' +
        'the reason names the entry — fix that one and send the batch again. At ' +
        `most ${String(MAX_CLIPS_PER_BATCH)} entries per call; split a longer sequence ` +
        'across calls.',
      // One placement per entry: the fill crop each landscape entry gets is part of it, not
      // a second edit the model chose. Desktop run `001be135` placed 111 clips and was
      // refused as "222 operations" over the per-turn cap. See `ToolSpec.derivedOpTypes`.
      derivedOpTypes: ['set_clip_crop'],
    },
    z
      .object({
        trackId: z.string(),
        clips: z
          .array(
            z
              .object({
                assetId: z.string(),
                start: seconds,
                end: seconds,
                sourceStart: seconds.default(0),
                sourceEnd: seconds.optional(),
              })
              .strict(),
          )
          .min(1)
          .max(MAX_CLIPS_PER_BATCH),
      })
      .strict(),
    (a, ctx) =>
      addClipsOperations(
        a.clips.map((clip) => ({ ...clip, trackId: a.trackId })),
        ctx,
      ),
  ),
  mutateTool(
    {
      name: 'set_track_flags',
      description:
        'Mute, lock, hide or label a track; only the fields you send change. muted ' +
        'silences its audio in the render, hidden drops its picture, locked ' +
        'prevents edits. role labels a track that carries sound as dialogue, music ' +
        'or sfx — the mix roles professional_audio duck_roles works in — and null ' +
        "removes the label. Roles are never guessed from a track's name (a lane " +
        'called "Music 2" often holds a voice-over), so label the track, then duck ' +
        'by role. A video track takes a role when its clips carry the sound you ' +
        'mean (camera audio, wind, a recorded voice): label that track.',
    },
    z
      .object({
        trackId: z.string(),
        muted: boolean().optional(),
        locked: boolean().optional(),
        hidden: boolean().optional(),
        role: z.union([AudioRoleSchema, z.null()]).optional(),
      })
      .strict()
      .refine(
        (a) =>
          a.muted !== undefined ||
          a.locked !== undefined ||
          a.hidden !== undefined ||
          a.role !== undefined,
        { message: 'Set at least one of muted/locked/hidden/role.' },
      ),
    (a, ctx) => {
      // A role on a track that carries no sound is meaningless — the schema calls it
      // "harmless elsewhere", which is exactly how a mislabelled project gets built.
      // Refused here, at the boundary, where the sentence can name the track's type.
      // A VIDEO track carries sound — its clips' own audio — and is the only place a
      // camera's wind or a recorded voice can live, so it takes a role like an audio
      // track does. Run `cc907070` was asked to "duck the wind right down" under music;
      // the wind was the GoPro's own track, this refusal said "name the audio track
      // carrying it", and there was none. `add_music`'s duckUnderTrackId already accepts
      // a video track for the same reason.
      if (a.role !== undefined) {
        const track = ctx.project.timeline.tracks.find((candidate) => candidate.id === a.trackId);
        if (track !== undefined && !trackCarriesSound(track)) {
          throw new ToolRefusalError(
            `role labels a track that carries sound, and "${a.trackId}" is a ${track.type} ` +
              'track. Mix roles describe sound; name the audio track — or the video track ' +
              'whose clips carry it.',
          );
        }
      }
      return [
        {
          type: 'set_track_flags',
          trackId: a.trackId,
          ...(a.muted !== undefined ? { muted: a.muted } : {}),
          ...(a.locked !== undefined ? { locked: a.locked } : {}),
          ...(a.hidden !== undefined ? { hidden: a.hidden } : {}),
          ...(a.role !== undefined ? { role: a.role } : {}),
        },
      ];
    },
  ),
  mutateTool(
    {
      name: 'set_clip_speed',
      description:
        "Set a clip's constant playback speed: 2 plays it twice as fast, 0.5 at " +
        "half speed, speed: null resets to 1×. The clip's timeline length is " +
        'recomputed from its unchanged source in/out, so a speed-up shortens the ' +
        'clip and a slow-down lengthens it. playback: "reverse" plays it backwards ' +
        '(at speed, default 1×). playback: "freeze" (no speed) holds the clip\'s ' +
        'first frame, silent, for the length the clip already has — to freeze a ' +
        'moment for N seconds, split_clip at that moment and N seconds later, then ' +
        'freeze the middle piece.',
      capabilities: ['edit', 'timing'],
    },
    z
      .object({
        clipId: z.string(),
        speed: numeric(z.number().positive().nullable()).optional(),
        playback: z.enum(['forward', 'reverse', 'freeze']).optional(),
      })
      .strict()
      .refine(
        (a) =>
          a.playback === 'freeze'
            ? a.speed === undefined
            : a.playback === 'reverse' || a.speed !== undefined,
        {
          message:
            'Give speed (a rate, or null for 1×) — or playback: "freeze", which takes no speed.',
        },
      ),
    (a) => [{ type: 'set_clip_speed', clipId: a.clipId, speed: signedClipSpeed(a) }],
  ),
  mutateTool(
    {
      name: 'set_clip_speed_ramp',
      description:
        "Ramp a clip's speed over its length — fast in, slow on the moment, back up " +
        'after. Give points along the clip in source seconds from its own start (0 ' +
        "= the clip's in point), each with a playback rate: [{sourceTime:0, " +
        'rate:2}, {sourceTime:1.5, rate:0.25}, {sourceTime:2.5, rate:1}]. By ' +
        'default the clip keeps its timeline length and the curve is fitted into it ' +
        'by changing how much source it consumes (keepDuration: true), so the cuts ' +
        'around it do not move. keepDuration: false keeps the source range instead ' +
        "and lets the clip's length follow the curve; later clips on the track must " +
        'then have room. ramp: null clears it back to a constant speed. Use it for ' +
        'slow-motion emphasis on an impact or a landing; use set_clip_speed when ' +
        'one rate covers the whole clip.',
      capabilities: ['edit', 'timing'],
    },
    z
      .object({
        clipId: z.string(),
        ramp: z
          .array(
            z.object({
              sourceTime: numeric(z.number().nonnegative()),
              rate: numeric(z.number().positive()),
              easing: z
                .enum(['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold', 'bezier'])
                .optional(),
            }),
          )
          .min(2)
          .max(24)
          .nullable(),
        keepDuration: boolean().optional(),
      })
      .strict(),
    (a) => [
      {
        type: 'set_clip_speed_ramp',
        clipId: a.clipId,
        // Fitted by default: a ramp lives inside a cut that is already timed, and the
        // length-changing form ran into the next clip on every attempt in run
        // `cc907070`. `ramp: null` clears the curve; there is nothing to fit.
        ...(a.ramp === null ? {} : { keepDuration: a.keepDuration ?? true }),
        ramp:
          a.ramp === null
            ? null
            : // The id is ours, not the model's: a ramp point is identified by where it
              // sits, and asking for an id invites collisions the schema then rejects.
              a.ramp.map((point, index) => ({
                id: `ramp_${a.clipId}_${String(index)}`,
                sourceTime: point.sourceTime,
                rate: point.rate,
                easing: point.easing ?? 'linear',
              })),
      },
    ],
  ),
  mutateTool(
    {
      name: 'set_clip_crop',
      description:
        'Crop a clip to a rectangle of its source frame, given as 0..1 fractions { ' +
        'x, y, width, height } from the top-left corner. crop: null clears it back ' +
        'to the full frame. Use it to reframe 16:9 footage into a 9:16 crop centred ' +
        'on the subject.',
      capabilities: ['edit', 'reframe'],
    },
    z
      .object({
        clipId: z.string(),
        crop: CropRectSchema.nullable(),
        /** Bars are the intent (a deliberate pillarbox), so an off-aspect rect is allowed. */
        allowLetterbox: z.boolean().optional(),
      })
      .strict(),
    (a, ctx) => {
      if (a.crop !== null && a.allowLetterbox !== true) assertCropFillsFrame(ctx, a.clipId, a.crop);
      return [{ type: 'set_clip_crop', clipId: a.clipId, crop: a.crop }];
    },
  ),
  mutateTool(
    {
      name: 'set_clip_blend_mode',
      description:
        "Set how a clip composites over the layers beneath it: 'screen', " +
        "'multiply', 'overlay', 'soft-light' and the like; blendMode: null resets " +
        "to 'normal'. For clips laid over other picture — light leaks, textures, " +
        'glows.',
      capabilities: ['edit', 'compositing'],
    },
    z.object({ clipId: z.string(), blendMode: BlendModeSchema.nullable() }).strict(),
    (a) => [{ type: 'set_clip_blend_mode', clipId: a.clipId, blendMode: a.blendMode }],
  ),
];
