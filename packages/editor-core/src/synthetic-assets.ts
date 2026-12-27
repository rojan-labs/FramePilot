/**
 * Synthetic asset ids and a clip's renderable kind: the one definition in TypeScript
 * (plan/elements EL3). The Python twin is `framepilot_engine/timeline/synthetic_assets.py`;
 * `tests/fixtures/clip-kind.json` holds both to the same answers.
 *
 * A text overlay or a caption cue has no media file. Its `assetId` is a sentinel naming what
 * draws it. Every module that asks "is this a title?", "does this clip read a source?" or "what
 * kind of clip is this?" asks here, so a new synthetic kind (a shape) is a change to this module,
 * not to seventeen. `synthetic-assets.guard.test.ts` fails if a sentinel is spelled, copied or
 * compared anywhere else.
 */
import type { Track } from '@framepilot/timeline-schema';

/** The asset id of a text overlay (`add_text_overlay`). Persisted: never change it. */
export const TEXT_OVERLAY_ASSET_ID = '__text__';
/** The asset id of a caption cue (`add_caption_layer`). Persisted: never change it. */
export const CAPTION_ASSET_ID = '__caption__';
/** The asset id of a shape (`add_shape`, schema v25). Persisted: never change it. */
export const SHAPE_ASSET_ID = '__shape__';

/** What a synthetic asset id draws. */
export type SyntheticClipKind = 'text' | 'caption' | 'shape';

const SYNTHETIC_KIND_BY_ASSET_ID: ReadonlyMap<string, SyntheticClipKind> = new Map([
  [TEXT_OVERLAY_ASSET_ID, 'text'],
  [CAPTION_ASSET_ID, 'caption'],
  [SHAPE_ASSET_ID, 'shape'],
]);

/** Every synthetic asset id: a clip carrying one has no asset in the bin, by design. */
export const SYNTHETIC_ASSET_IDS: ReadonlySet<string> = new Set(SYNTHETIC_KIND_BY_ASSET_ID.keys());

/** The renderable kind of a clip. Mirrors the engine's `clip_render_kind`. */
export type ClipRenderKind = 'video' | 'image' | 'audio' | SyntheticClipKind;

/** True when `assetId` is a sentinel rather than a bin asset. */
export function isSyntheticAssetId(assetId: string): boolean {
  return SYNTHETIC_KIND_BY_ASSET_ID.has(assetId);
}

/** What a synthetic id draws, or `null` for a media asset id. */
export function syntheticClipKind(assetId: string): SyntheticClipKind | null {
  return SYNTHETIC_KIND_BY_ASSET_ID.get(assetId) ?? null;
}

/**
 * Does this clip draw from a real, time-based source?
 *
 * Text overlays, caption cues and shapes have no such source. They are generated at render time
 * from their own parameters, so every instant of them is as available as every other, and
 * `sourceStart: 0` on one of them means "nothing to say" rather than "the file starts here".
 * Treating that 0 as a real in-point is what made a text overlay extendable forwards and
 * immovable backwards: its earliest possible start computed to exactly where it already was.
 */
export function hasTimeBasedSource(clip: { readonly assetId: string }): boolean {
  return !isSyntheticAssetId(clip.assetId);
}

/**
 * A clip's renderable kind, from its asset id, its asset's `kind` and its lane.
 *
 * The lane decides one thing: footage on an `audio` lane is sound (ADR 0216). It plays the
 * file's sound and draws nothing. Every other kind is the same on any lane. An id absent from
 * the bin (or an unknown asset kind) reads as `video`, as the renderer draws it.
 *
 * @param assetId - The clip's `assetId`.
 * @param assetKind - The bin asset's `kind`, or `null`/`undefined` when the bin has none.
 * @param laneType - The `type` of the track the clip is on. Required, so no caller can forget
 *   that a video file is not always picture.
 */
export function clipRenderKind(
  assetId: string,
  assetKind: string | null | undefined,
  laneType: Track['type'] | undefined,
): ClipRenderKind {
  const synthetic = syntheticClipKind(assetId);
  if (synthetic !== null) return synthetic;
  if (assetKind === 'audio') return 'audio';
  if (assetKind === 'image') return 'image';
  if (laneType === 'audio') return 'audio';
  return 'video';
}

/** The `track.type` of a lane that hosts clips of `kind`. Video and stills share one. */
export function laneTypeForKind(kind: ClipRenderKind): Track['type'] {
  switch (kind) {
    case 'audio':
      return 'audio';
    case 'caption':
      return 'caption';
    case 'text':
    case 'shape':
      return 'overlay';
    case 'video':
    case 'image':
      return 'video';
  }
}

/**
 * The clip kinds drawn as a layer in their own lane's place: video, stills, text overlays and
 * shapes. The frame plan walks every lane and draws exactly these (the export's compile loop
 * does the same), so a clip of one of these kinds is a picture another clip can read as its
 * track matte. Audio draws nothing; a caption cue is burned by its own pass over the whole
 * frame, not composited in its lane, so it is not one either.
 */
export const DRAWN_CLIP_KINDS: ReadonlySet<ClipRenderKind> = new Set([
  'video',
  'image',
  'text',
  'shape',
]);

/** True when a clip of `kind` is drawn as a picture layer in its lane (`DRAWN_CLIP_KINDS`). */
export function isDrawnClipKind(kind: ClipRenderKind): boolean {
  return DRAWN_CLIP_KINDS.has(kind);
}

/**
 * The lane types that host drawn clips (`laneTypeForKind` of each drawn kind): `video`
 * and `overlay`. A track matte may read a whole track of one of these types.
 */
export const PICTURE_LANE_TYPES: ReadonlySet<Track['type']> = new Set(
  [...DRAWN_CLIP_KINDS].map(laneTypeForKind),
);
