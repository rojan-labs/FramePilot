/**
 * @framepilot/ai-sdk/context-builder — assembles model context (PRD §8.2).
 *
 * Gathers the system contract, a compact timeline summary, the transcript, the
 * current selection, the target platform, and learned project memory into the
 * ordered messages handed to a provider. Kept pure and deterministic so the same
 * project + prompt always produce the same context (testable, cacheable).
 */
import { summarizeReferences, type ReferenceProfile } from './references/profile.js';
import {
  estimateImageTokens,
  referenceImagesBlock,
  referenceImagesFor,
  type ReferenceImage,
} from './references/images.js';
import { createLogger, type Seconds } from '@framepilot/shared-types';
import {
  effectLayersOf,
  type Clip,
  type Project,
  type Timeline,
  type Track,
} from '@framepilot/timeline-schema';
import {
  assetsWithEstimatedWordTimes,
  clipRenderKind,
  isElementAsset,
  repeatedSourceOf,
} from '@framepilot/editor-core';
import { projectNames } from './names.js';
import type { AiImage, AiMessage } from './providers/types.js';
import type { ContextBudget, ContextTier } from './reliability/types.js';
import { readMemory } from './memory-store.js';
import { SYSTEM_PROMPT } from './prompts.js';
import { summarizeScopedMemory } from './scoped-memory.js';
import {
  renderSection,
  type ProjectState,
  type StateLayer,
  type StateRow,
  type StateSection,
} from './kernel/project-state-log.js';
import { renderRunStateBlock, renderStateBlock, type StateBlockInput } from './state-block.js';
import { type Skill, summarizeSkillsManifest } from './skills.js';
import type { UserMemory } from './user-memory.js';
import { indexFor } from './project-index.js';
import {
  type RetrievalQuery,
  deriveRetrievalQuery,
  rankedClipIds,
  rankedDialogue,
} from './context-retrieval.js';
import { semanticIndexFor } from './kernel/semantic-index/semantic-index.js';
import {
  summarizeEditorInteraction,
  type EditorInteractionContext,
} from './editor-context/interaction-context.js';
import { detectTranscriptLoop, type TranscriptLoop } from './transcript-loop.js';
import type { LedgerSnapshot } from './ledger.js';
import {
  subjectSourceWords,
  subjectTracks,
  withSubjectFacts,
  type SubjectTracks,
} from './subject-position.js';
import { bakedPictureAreas, pictureAreaWords, type PictureAreas } from './picture-area.js';
import { pictureFor, type PictureSlice } from './kernel/semantic-index/picture.js';
import { withElementFacts } from './element-row-facts.js';
import { withMaskFacts } from './masking/mask-row-facts.js';
import { TREATMENT_SEPARATOR, collapseTreatments, trackFlags } from './clip-treatments.js';
import { shotWords } from './kernel/context/shot-words.js';
import { summarizePictureDigest } from './kernel/context/picture-digest.js';
import { sourceUse } from './source-use.js';

const log = createLogger('ai-sdk:context-builder');

export type TargetPlatform = 'reels' | 'tiktok' | 'shorts' | 'linkedin' | 'x';

/**
 * A timeline clip or project asset the user explicitly pinned as extra context via
 * the composer's "@" picker (P8.7 narrow slice), independent of the auto-derived
 * selection chip. `label` is the display string computed at pin time (composer
 * side) so the prompt block stays a pure projection of what the chip already shows.
 */
export interface PinnedEntity {
  readonly kind: 'clip' | 'asset';
  readonly id: string;
  readonly label: string;
}

export interface ContextInput {
  readonly project: Project;
  /** Current host authority revision; distinct from the timeline's structural revision. */
  readonly projectRevision?: number;
  readonly userPrompt: string;
  /** Live, ephemeral editor state captured at turn submission. */
  readonly interaction?: EditorInteractionContext;
  readonly selection?: { readonly start: Seconds; readonly end: Seconds };
  readonly targetPlatform?: TargetPlatform;
  /**
   * Clips/assets the user pinned as extra context (P8.7 narrow slice), beyond the
   * auto-derived `selection`. Surfaced as its own "Pinned context" prompt block
   * (see {@link assembleContext}). Browser-only for now — `DesktopAiSession` does not
   * thread this over IPC yet (an explicit, documented gap; see `AiSessionInput.pinned`
   * in `apps/web-editor/src/editor/ai.ts`), mirroring the `variations`
   * precedent. Deferred: `@range`/`@marker`/`@track` entity kinds (P8.7 full scope).
   */
  readonly pinned?: readonly PinnedEntity[];
  /**
   * Prior conversation turns (oldest→newest), so multi-turn requests are coherent:
   * "make *it* shorter" / "undo that and try again" can resolve their referent
   * (plan `AGENT-ORCHESTRATION-RELIABILITY.md` R2 B1). Only the most-recent window is
   * threaded; the caller maps the conversation store's user/assistant messages here.
   */
  readonly history?: readonly AiMessage[];
  /**
   * The user's cross-project memory scope (redesign §16.1, K5.1). When present its
   * editorial defaults fill any preference the *project* memory leaves blank (project
   * wins — see `scoped-memory.ts`); when omitted, only project memory is injected.
   */
  readonly userMemory?: UserMemory;
  /**
   * Token budget for the assembled context (R2 B2). When the full context would
   * exceed it, the lowest-priority tiers are dropped first (transcript → timeline →
   * skills → memory → history → selection). Defaults to {@link DEFAULT_CONTEXT_BUDGET}.
   */
  readonly budget?: ContextBudget;
  /**
   * Skills to advertise as a compact manifest tier (ADR 0057): name + description +
   * tools per skill, with bodies fetched on demand via the `load_skill` tool. The
   * orchestrator's agent paths default this to {@link BUNDLED_SKILLS}; other modes
   * include it only when the caller opts in.
   */
  readonly skills?: readonly Skill[];
  /**
   * A pre-rendered digest of the project's narrative memory — recent corrections,
   * decisions, the last session's note, the user's cross-project style (plan B6.3).
   * Hosts build it with `summarizeSessionContext` (brain-client.ts) from the
   * sidecar's `/brain/session-context`; absent (browser build, no sidecar, nothing
   * learned yet) the block is simply not injected.
   *
   * Injected in the droppable `memory` tier, NOT as a mandatory block: it is the
   * narrative "what we've learned" layer, so under budget pressure it yields to the
   * timeline/transcript the request is actually about. Bound it before passing —
   * `assembleContext` drops tiers whole, it does not summarize them.
   */
  readonly sessionContext?: string;
  /**
   * Reference videos/images the editor attached, analyzed once into profiles (P3.4).
   * Rendered as a fixed block so a turn that says "like the reference" reads the
   * constraints, never re-analyzes.
   */
  readonly references?: readonly ReferenceProfile[];
  /**
   * The PICTURES of the image references above, for a model that reads images (EQ18).
   *
   * Attached as real image parts to the message that carries the request, and only for a
   * reference still listed in `references` — see `referenceImagesFor`. They ride with the
   * references block: priced into its budget, and dropped with it when the budget cannot
   * hold it, so the model never sees a picture it has no line of text about.
   *
   * The ORCHESTRATOR strips these for a model that cannot see (`Orchestrator#budgeted`), so
   * a host may pass them unconditionally; the desktop host also skips loading them then.
   */
  readonly referenceImages?: readonly ReferenceImage[];
  /**
   * The one-line visual-index status (plan MI6.2): coverage, vector count, and backend,
   * or the honest reason the model cannot see the footage (no key, not indexed, no
   * sidecar). Hosts build it with `summarizeVisualStatus` (brain-client.ts) from the
   * sidecar's `/brain/visual/status`; absent (browser build, no sidecar) the block is
   * simply not injected — the visual tools still degrade honestly when called.
   *
   * Rides the `timeline` tier: it is factual project state about the media the visual
   * tools act on, so it drops with the timeline under budget pressure (safe — the tools
   * report their own availability when invoked).
   */
  readonly visualStatus?: string;
  /**
   * Ids of the assets whose files the host found missing (ADR 0201): footage linked in place
   * whose original moved, was renamed or sits on a drive that is not connected. Only the host
   * can know this — the project file still names every path. Absent or empty ⇒ no block.
   *
   * Rides the `timeline` tier beside the media bin it qualifies.
   */
  readonly offlineMedia?: readonly string[];
  /**
   * A pre-rendered, compact chapter-segmented digest of the footage map (plan FI3.3):
   * chapters (t0–t1, title, one-line summary) and the top highlights, in time order,
   * bounded to a token budget. Hosts build it with `summarizeFootageMap` (footage-map.ts)
   * from the sidecar's `/brain/visual/footage-map`; absent (browser build, no sidecar,
   * not indexed, or no generative understanding) the block is simply not injected — the
   * `map_footage` tool still degrades honestly when called.
   *
   * Rides the `timeline` tier next to the visual status: it is the structural "what is
   * IN the footage, in order" map the model reasons over before planning an edit on long
   * or unfamiliar material. Long footage is summarized hierarchically here (chapters, top
   * highlights) — detail is retrieved on demand via describe_footage / search_visual,
   * never dumped. Drops with the timeline under budget pressure.
   */
  readonly footageMap?: string;
  /**
   * The run's shot ledger (ADR 0175): what one ffmpeg pass — and, where a pack or a key has
   * run, a label or a caption — knows about the picture of every asset the timeline
   * references. Hosts fetch it once per run with `LedgerClient.snapshot` (`ledger-client.ts`)
   * and pass it straight through; absent (no sidecar, no brain, an unread project) every
   * surface below degrades to exactly today's output.
   *
   * Two blocks read it, both on the `timeline` tier: the clip rows gain a words-only fact
   * suffix (`c12[61–66.4s] · MS man at desk · static · bright warm`), and the PICTURE digest
   * summarises the footage as a whole. Neither is a tool call and neither costs a frame,
   * which is the entire point — across ten recorded golden runs the model read the timeline
   * 192 times and looked at a frame zero times (`reports/golden/BASELINE.md`).
   */
  readonly ledger?: LedgerSnapshot | null;
}

/**
 * The FLOOR for an unfocused transcript slice — never the cap.
 *
 * It was the cap, as a compile-time constant, and the result was a project view flat in
 * project size: 600 words whether the recording was ten minutes (40% of it) or four hours
 * (1.7%). {@link allocateGroundingSlice} now grows the slice into whatever room the budget
 * leaves, and this is what it may never fall below — so a 32K-window model behaves exactly
 * as it did before, and the change can only ever add coverage.
 */
export const MIN_TRANSCRIPT_WORDS = 600;

/**
 * K2.2 slice bounds. `MIN_CLIPS_PER_LAYER` is the FLOOR for an unfocused layer's clip
 * listing (it was the cap — see {@link MIN_TRANSCRIPT_WORDS}); `TRANSCRIPT_FOCUS_PAD` is
 * the lead-in/out (seconds) included around a focus range when slicing the transcript, so
 * a word straddling the edge of the selection is not lost.
 */
export const MIN_CLIPS_PER_LAYER = 12;
const TRANSCRIPT_FOCUS_PAD = 2;

/**
 * How the room left over after everything else is split between the two grounding tiers.
 *
 * Evenly, on purpose. The failure mode this guards against is one tier starving the
 * other: a transcript that consumed the whole allowance would leave the model unable to
 * NAME a clip it wants to trim, and a timeline listing that consumed it would leave the
 * model cutting dialogue it never read. Whichever tier does not need its half gives the
 * remainder back to the other (see {@link allocateGroundingSlice}), so the split costs
 * nothing when only one of them is large.
 */
const TIMELINE_SHARE_OF_GROUNDING_ROOM = 0.5;

/**
 * How many times {@link largestFittingCount} may halve its search interval.
 *
 * The search is over a count, not a size, and its oracle is the real renderer — so the
 * answer is exact rather than estimated from a per-item token guess that drifts with clip
 * id length and time formatting. 14 iterations resolve any count up to 16,384, which is
 * past the 4,500-clip and 36,000-word scales the benchmark probes; beyond that the search
 * simply returns a slightly conservative count, which is the safe direction.
 */
const FIT_SEARCH_ITERATIONS = 14;

/** Most-recent prior turns threaded into context (keeps the prompt bounded). */
export const MAX_HISTORY_MESSAGES = 8;

/**
 * The bounded, most-recent window of prior user/assistant turns to thread into
 * context. System/tool roles are dropped (the current system contract is authoritative);
 * empty-content turns are skipped. Pure + deterministic.
 */
export function boundedHistory(
  history: readonly AiMessage[] | undefined,
  max: number = MAX_HISTORY_MESSAGES,
): AiMessage[] {
  if (!history || history.length === 0) return [];
  return history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0)
    .slice(-max);
}

// The shared system contract lives in prompts.ts (the single home for every
// model-facing prompt); re-exported here so existing importers keep working.
export { SYSTEM_PROMPT } from './prompts.js';

const round = (n: number): string => (Math.round(n * 1000) / 1000).toString();

/** The dominant kind of a layer's clips (by count), or 'empty'. */
function layerKindLabel(
  { clips, type }: Track,
  assetKinds: ReadonlyMap<string, string | undefined>,
): string {
  if (type === 'effect') return 'effects';
  if (clips.length === 0) return 'empty';
  const counts = new Map<string, number>();
  for (const clip of clips) {
    const kind = clipRenderKind(clip.assetId, assetKinds.get(clip.assetId), type);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
}

/** A time range the summary should zoom in on (R2 B3). */
export interface FocusRange {
  readonly start: Seconds;
  readonly end: Seconds;
}

/**
 * Select the clips a scoped summary shows in full (R2 B3): the clips overlapping the
 * focus range plus their immediate neighbours. When nothing overlaps (the focus sits
 * in a gap), the clips bounding that gap are chosen. Returns the set of clip ids to
 * render in detail; everything else is collapsed to a count/span. Pure + deterministic.
 */
export function focusedClipIds(clips: readonly Clip[], focus: FocusRange): Set<string> {
  const sorted = [...clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const overlaps = (c: Clip): boolean => c.start < focus.end && c.end > focus.start;
  const overlapIndices = sorted.map((c, i) => (overlaps(c) ? i : -1)).filter((i) => i >= 0);
  const ids = new Set<string>();
  if (overlapIndices.length > 0) {
    const first = overlapIndices[0]!;
    const last = overlapIndices[overlapIndices.length - 1]!;
    for (let i = Math.max(0, first - 1); i <= Math.min(sorted.length - 1, last + 1); i += 1) {
      ids.add(sorted[i]!.id);
    }
  } else {
    // Focus is in a gap/outside: include the clip ending before it and starting after it.
    const before = [...sorted].reverse().find((c) => c.end <= focus.start);
    const after = sorted.find((c) => c.start >= focus.end);
    if (before) ids.add(before.id);
    if (after) ids.add(after.id);
  }
  return ids;
}

/** The span (start→end) covering a set of clips. Callers guarantee `clips` is non-empty. */
function clipsSpan(clips: readonly Clip[]): { start: number; end: number } {
  return clips.reduce(
    (acc, c) => ({ start: Math.min(acc.start, c.start), end: Math.max(acc.end, c.end) }),
    { start: Infinity, end: 0 },
  );
}

/** The clips a layer lists, and what the listing says about the ones it leaves out. */
interface LayerListing {
  readonly listed: readonly Clip[];
  readonly tail: readonly string[];
}

/**
 * Choose which of a track's clips are listed, scoping to `focus` when given (B3) and otherwise
 * bounding the listing to `maxClips` (K2.2): a huge unfocused layer shows its first `maxClips`
 * clips and collapses the rest to a count/span, so the context slice stays bounded
 * (O(slice) tokens) instead of growing with the whole timeline.
 */
function listClips(
  clips: readonly Clip[],
  focus?: FocusRange,
  maxClips: number = Infinity,
  retrieval?: RetrievalQuery,
): LayerListing {
  const listing = (listed: readonly Clip[], omitted: readonly Clip[], why = ''): LayerListing => {
    if (omitted.length === 0) return { listed, tail: [] };
    const span = clipsSpan(omitted);
    return {
      listed,
      tail: [
        `…(+${omitted.length} more clip(s) over ${round(span.start)}–${round(span.end)}s${why}; get_clips lists them)`,
      ],
    };
  };
  const keeping = (keep: ReadonlySet<string>, why?: string): LayerListing =>
    listing(
      clips.filter((c) => keep.has(c.id)),
      clips.filter((c) => !keep.has(c.id)),
      why,
    );
  // P2.1/P2.2: ranked selection. The clips the request is about are chosen first, then the
  // room left over is filled — evenly across the whole timeline for a global request,
  // outward from the selection for a local one. Rendering stays in TIME order whatever the
  // rank, because a timeline read out of order is harder to reason about than one with
  // declared gaps in it.
  if (retrieval) {
    if (clips.length <= maxClips) return listing(clips, []);
    return keeping(rankedClipIds(clips, retrieval, maxClips));
  }
  if (!focus) return listing(clips.slice(0, maxClips), clips.slice(maxClips));
  return keeping(focusedClipIds(clips, focus), ', outside the focus');
}

/**
 * Per-clip picture words, keyed by clip id (ADR 0175 / VU2.3).
 *
 * The join is already done — {@link pictureFor} gives every picture clip its shots and its
 * dominant one, memoized per (project, ledger) — and the rendering is already written:
 * `shotWords` is the ONLY place a measurement becomes a word, so the clip row, the digest
 * and any later surface can never describe the same shot differently.
 *
 * Clips whose dominant shot says nothing are simply absent from the map, which is what makes
 * the no-ledger prompt byte-identical to today's.
 */
export function pictureRowFacts(slice: PictureSlice): ReadonlyMap<string, string> {
  const facts = new Map<string, string>();
  for (const clip of slice.clips) {
    if (!clip.dominant) continue;
    const words = shotWords(clip.dominant);
    if (words !== '') facts.set(clip.clipId, words);
  }
  return facts;
}

/**
 * Add `replays <clip> source` to the row of every picture clip that plays material an earlier
 * clip already plays (editor-core `repeatedSourceOf`).
 *
 * WHY on the row (TRACKING Q5): the rows the model plans from were `id[start–end]` — no source
 * range, nothing relating two clips — so asked to drop duplicate takes, a run deleted two
 * different moments of one camera file. The fact is geometric and cheap; it belongs where the
 * clip is named, not behind a tool call the model has no reason to make.
 *
 * With no repeats `facts` is returned as-is, so an ordinary project's prompt — and its cached
 * prefix — does not move by a byte.
 *
 * @param project - The project whose picture clips to check.
 * @param facts - The ledger's per-clip words, if any.
 * @returns The row facts with repeat markers merged in, or `facts` unchanged.
 */
export function withRepeatedSourceFacts(
  project: Project,
  facts: ReadonlyMap<string, string> | undefined,
): ReadonlyMap<string, string> | undefined {
  const repeats = repeatedSourceOf(project);
  if (repeats.size === 0) return facts;
  const merged = new Map(facts ?? []);
  for (const [clipId, original] of repeats) {
    const marker = `replays ${original} source`;
    const words = merged.get(clipId);
    merged.set(clipId, words === undefined || words === '' ? marker : `${words} · ${marker}`);
  }
  return merged;
}

/** What a layer is, apart from its number and what is on it. */
function layerFacts(track: Track, assetKinds: ReadonlyMap<string, string | undefined>): string {
  // The authored mix role rides on the line the model plans from. Without it a run that
  // had labelled its music track kept re-labelling it — twenty-two turns of "labelling
  // the music track so the duck has a target" in run `cc907070` — and later reported
  // that "no track carries a role label" over a timeline where one did.
  const role = track.role === undefined ? '' : `, role: ${track.role}`;
  // The flags too: a muted camera track under a voiceover read exactly like one that is
  // heard, and the run ducked and captioned against it.
  const flags = trackFlags(track)
    .map((flag) => `, ${flag}`)
    .join('');
  return `${layerKindLabel(track, assetKinds)}${role}${flags}`;
}

/** The parts of a row, without the ones that say nothing. */
const joinRow = (...parts: readonly (string | undefined)[]): string =>
  parts.filter((part) => part !== undefined && part !== '').join(TREATMENT_SEPARATOR);

/** The heads and rows of the timeline, and how much of it to list. */
interface TimelineListing {
  readonly assetKinds: ReadonlyMap<string, string | undefined>;
  readonly focus?: FocusRange | undefined;
  readonly maxClipsPerLayer: number;
  readonly retrieval?: RetrievalQuery | undefined;
  readonly facts?: ReadonlyMap<string, string> | undefined;
}

/** @param place - Where the layer sits, as its printed head says it: `Layer 1/3 (front`. */
function layerState(
  track: Track,
  place: string,
  { assetKinds, focus, maxClipsPerLayer, retrieval, facts }: TimelineListing,
): StateLayer {
  const layer = layerFacts(track, assetKinds);
  const head = `${place}, ${layer}) "${track.id}"`;
  // An effect lane holds effect layers, not clips; read by its clips it looked empty, and a
  // full-length grade over the film was reported as a lane with nothing on it.
  const effects = effectLayersOf(track);
  if (effects.length > 0) {
    const rows = effects.map(({ id, start, end, effectId }) => {
      const text = `${id}[${round(start)}–${round(end)}s] ${effectId}`;
      return { key: id, text, listed: text };
    });
    return { trackId: track.id, facts: layer, head, rows, tail: [] };
  }
  const { clips } = track;
  if (clips.length === 0) {
    return { trackId: track.id, facts: layer, head, rows: [], tail: ['empty'] };
  }
  const { listed, tail } = listClips(clips, focus, maxClipsPerLayer, retrieval);
  const listedClips = new Set(listed);
  // What was done to a clip rides on its row in `clip-treatments.ts`'s words, with whatever
  // every clip of the layer carries said once in the layer's head.
  const treatments = collapseTreatments(clips, listed);
  // The row is geometry plus, when the ledger knows the picture, the words for it (ADR
  // 0175 / VU2.3), then what was done to the clip. A clip with neither renders byte-for-byte
  // as it always has, so an unindexed, untreated project's prompt does not move at all.
  const rows = clips.map((clip): StateRow => {
    const known = joinRow(
      `${clip.id}[${round(clip.start)}–${round(clip.end)}s]`,
      facts?.get(clip.id),
    );
    return {
      key: clip.id,
      text: joinRow(known, treatments.own.get(clip.id)),
      ...(listedClips.has(clip) ? { listed: joinRow(known, treatments.rows.get(clip.id)) } : {}),
    };
  });
  const span = clipsSpan(clips);
  const extent = `${clips.length} clip(s), ${round(span.start)}–${round(span.end)}s`;
  const every =
    treatments.shared.length === 0
      ? ''
      : `; every clip: ${treatments.shared.join(TREATMENT_SEPARATOR)}`;
  return {
    trackId: track.id,
    facts: `${layer}, ${extent}`,
    head: `${head} (${extent}${every})`,
    rows,
    tail,
  };
}

/** The timeline as sections of the project state; {@link summarizeTimeline} is its text. */
function timelineState(timeline: Timeline, listing: TimelineListing): StateSection {
  const label = 'timeline summary';
  const count = timeline.tracks.length;
  if (count === 0) return { kind: 'layers', label, heading: 'Timeline: (empty)', layers: [] };
  const { focus } = listing;
  return {
    kind: 'layers',
    label,
    heading: focus
      ? `Timeline (focused on ${round(focus.start)}–${round(focus.end)}s; layers front→back):`
      : 'Timeline (layers front→back; index 0 renders on top):',
    layers: timeline.tracks.map((track, i) => {
      const z = i === 0 ? 'front' : i === count - 1 ? 'back' : 'mid';
      return layerState(track, `Layer ${i + 1}/${count} (${z}`, listing);
    }),
  };
}

/**
 * One-line-per-layer summary of the timeline (counts + spans, not full JSON).
 *
 * Layers are type-agnostic (Phase 2, ADR 0032): each is described by its **z-order**
 * — index 0 is the visual front, compositing runs front→back — and by the kind of
 * clips it actually holds, not a fixed track type. Passing `assetKinds` lets the
 * summary name media kinds (video/audio/image); without it, only text/caption (which
 * need no asset) are distinguished.
 *
 * When `focus` is given (R2 B3, a selection/target range), each layer shows the clips
 * overlapping the range plus their immediate neighbours in full and collapses the rest
 * to a count/span — so a huge timeline stays relevant and bounded around the request.
 * When no focus is given, `maxClipsPerLayer` (K2.2) bounds each layer's listing so the
 * slice never grows unboundedly with the timeline; overflow collapses to a count/span.
 *
 * `facts` (VU2.3) is the per-clip picture suffix from {@link pictureRowFacts}: rows for
 * clips it names gain ` · MS man at desk · static · bright warm`, bounded per row by
 * `shot-words.ts`. It changes NOTHING about how many clips are shown — the count bound and
 * the focus ranking are untouched — so the slice grows by a bounded suffix, never by a row.
 */
export function summarizeTimeline(
  timeline: Timeline,
  assetKinds: ReadonlyMap<string, string | undefined> = new Map(),
  focus?: FocusRange,
  maxClipsPerLayer: number = Infinity,
  retrieval?: RetrievalQuery,
  facts?: ReadonlyMap<string, string>,
): string {
  return renderSection(
    timelineState(timeline, { assetKinds, focus, maxClipsPerLayer, retrieval, facts }),
  );
}

/**
 * Transcript as plain text.
 *
 * Without `focus`: the head of the transcript, truncated to `maxWords` — an allocation
 * derived from the room the budget leaves ({@link allocateGroundingSlice}), floored at
 * {@link MIN_TRANSCRIPT_WORDS}, not a compile-time cap.
 *
 * With `focus` (K2.2): a **relevance slice** — the words spoken within the focus range
 * (± {@link TRANSCRIPT_FOCUS_PAD} seconds of lead-in/out), not the transcript head.
 * This turns "ship the first N words" into "ship what is actually being talked about
 * around the edit," and stays bounded even for one long unbroken monologue (word-level,
 * so it narrows regardless of utterance segmentation).
 *
 * @param maxWords - Unfocused word allowance. Defaults to the floor so a direct caller
 *   (tests, host code) gets the historical behaviour rather than an unbounded dump.
 */
export function summarizeTranscript(
  project: Project,
  focus?: FocusRange,
  maxWords: number = MIN_TRANSCRIPT_WORDS,
  retrieval?: RetrievalQuery,
): string {
  if (project.transcript.length === 0) return 'Transcript: (none)';
  // A transcript that loops is the recogniser's answer to quiet audio, not dialogue, and
  // handing the model 3,000 tokens of "I'll try to follow you later" on every call — run
  // `cc907070` did, 290 times, for a GoPro take whose brief said "no dialogue anywhere" —
  // is both the single largest fixed cost in the request and a standing invitation to cut
  // on words nobody said. One sentence says what the Critic will say at the end anyway.
  const loop = detectTranscriptLoop(project.transcript);
  if (loop) return loopedTranscriptStatement(project, loop);
  if (retrieval) return rankedTranscriptBlock(project, retrieval, maxWords);
  if (!focus) {
    const words = project.transcript.slice(0, maxWords).map((w) => w.word);
    const suffix = project.transcript.length > maxWords ? ' …(truncated)' : '';
    return `Transcript:\n${words.join(' ')}${suffix}`;
  }
  const from = focus.start - TRANSCRIPT_FOCUS_PAD;
  const to = focus.end + TRANSCRIPT_FOCUS_PAD;
  const inWindow = project.transcript.filter((w) => w.start < to && w.end > from);
  const label = `Transcript (focused on ${round(focus.start)}–${round(focus.end)}s):`;
  if (inWindow.length === 0) return `${label} (no dialogue in range)`;
  return `${label}\n${inWindow.map((w) => w.word).join(' ')}`;
}

/**
 * The one-line stand-in for a transcript the loop detector has judged fabricated.
 *
 * Names the phrase, the count and the share so the model can tell the editor exactly what
 * happened, and says what to do instead of reading it: treat the recording as having no
 * usable dialogue, and re-transcribe before trusting any word timing. The words are still on
 * the project and `get_transcript` still serves them; nothing is hidden, only not volunteered.
 */
function loopedTranscriptStatement(project: Project, loop: TranscriptLoop): string {
  const words = project.transcript.length;
  return (
    `Transcript: NOT USABLE — speech recognition looped over quiet audio. ${String(words)} ` +
    `transcribed words, of which "${loop.phrase}" repeats ${String(loop.repeats)} times back ` +
    `to back over ${round(loop.startSeconds)}–${round(loop.endSeconds)}s ` +
    `(${String(Math.round(loop.share * 100))}% of the recording). Treat this as a recording ` +
    'with no reliable dialogue: do not select, caption or cut on these words, and say so if ' +
    'the editor expected speech. Re-transcribe before trusting word timings.'
  );
}

/**
 * The transcript tier as RANKED, TIMED dialogue (P2.1/P2.2/P2.3).
 *
 * Three changes from the head-of-list block above, each one a finding:
 *
 * - **It is the Semantic Timeline Index's dialogue, not the raw word list.**
 *   `semantic-index-slice.ts` was built, tested and exported under plan K3 and had zero
 *   production consumers; `semanticIndexFor` segments the transcript into utterances at a
 *   0.6s gap, which is the unit a ranker can keep whole.
 * - **Every segment carries its start time.** A model asked to cut on a line could read
 *   the words but had no idea when they were said, so it guessed a time and the cut
 *   landed somewhere else. This is also what Phase 3 makes frame-exact.
 * - **The gaps are declared, with their spans.** A model that silently receives 6% of a
 *   recording reasons as though that is the recording. Saying "40 more stretches over
 *   12–58 min, read them with get_transcript" turns a fragment into a fragment the model
 *   knows is one, and knows how to complete.
 */
function rankedTranscriptBlock(
  project: Project,
  retrieval: RetrievalQuery,
  maxWords: number,
): string {
  const dialogue = semanticIndexFor(project).dialogue;
  // An index with no dialogue is not a reason to show nothing: fall back to exactly the
  // head-of-list behaviour Phase 1 shipped. A ranker may never reduce coverage.
  if (dialogue.length === 0) return summarizeTranscript(project, undefined, maxWords);
  const shown = rankedDialogue(dialogue, retrieval, maxWords);
  // Rule 2, enforced: a ranker may never reduce coverage below what Phase 1 would show.
  // One unbroken monologue is a single segment, and keeping whole records means it either
  // fits or it does not — so when nothing fits, fall back to the word-level head view
  // rather than hand the model an empty transcript with a note about it.
  if (shown.length === 0) return summarizeTranscript(project, undefined, maxWords);
  const lines = shown.map((segment) => `[${round(segment.start)}s] ${segment.text}`);
  if (shown.length === dialogue.length) return `Transcript (whole, timed):\n${lines.join('\n')}`;
  const kept = new Set(shown);
  const omitted = dialogue.filter((segment) => !kept.has(segment));
  const first = omitted[0]!;
  const last = omitted[omitted.length - 1]!;
  const scope =
    retrieval.scope === 'global' ? 'sampled across the whole recording' : 'around the selection';
  return [
    `Transcript (${shown.length} of ${dialogue.length} spoken stretches, ${scope}, timed):`,
    ...lines,
    `…(+${omitted.length} more stretch(es) of dialogue between ${round(first.start)}–${round(last.end)}s not shown; read any window with get_transcript)`,
  ].join('\n');
}

/**
 * Render the "Pinned context" prompt block for user-pinned clips/assets (P8.7).
 * Empty input renders nothing — callers only push this tier when `pinned` is
 * non-empty, so an empty pin list never claims context the model doesn't get.
 */
export function summarizePinned(pinned: readonly PinnedEntity[]): string {
  const lines = pinned.map((p) => `- [${p.kind}] ${p.label} (id: ${p.id})`);
  return ['Pinned context (user-selected, in addition to any selection above):', ...lines].join(
    '\n',
  );
}

/**
 * How many characters the media-bin block may occupy.
 *
 * A character budget rather than an asset count, for the reason the footage-map digest
 * learned the same lesson: a count sized for long video shows a fraction of a library of
 * stills. 61 photographs is a normal import and a small number of characters; ten hours of
 * rushes is a small number of assets and a large number of characters. The budget bounds
 * the thing that actually costs.
 */
const MEDIA_BIN_CHARS = 4000;

/**
 * What the seconds used and left may add on top of {@link MEDIA_BIN_CHARS}. Their own room, so
 * that on a large bin they give way before an asset's id does.
 */
const SOURCE_USE_CHARS = 4000;

/** The `- ` in front of a listed asset, which counts towards the character budgets. */
const BULLET_CHARS = 2;

/**
 * The media bin, and which of it is already on the timeline.
 *
 * ## Why the bin is in the project view at all
 *
 * It was not, and on an import-heavy project that was the single most expensive omission
 * in the prompt. `summarizeTimeline` describes the clips that have been PLACED; nothing
 * described the material waiting to be placed. So a montage run had to spend a
 * `list_assets` call to learn what it was editing, and more calls recalling the same list
 * once the result had left the request. Run `fc10301a` retrieved one unchanging list of 62 asset ids five times.
 *
 * The orchestrator's own comment states the rule this violated: "anything the run must not
 * forget has to live in the briefing" — or, for project state, in the project view. Asset
 * ids are precisely what a montage run must not forget.
 *
 * ## Why `placed` is the load-bearing column
 *
 * "Which of my 61 photos have I not used yet" is the question a montage asks on every
 * turn, and it is not answerable from the bin or the timeline alone — it is the join. A
 * run that can read it off its project view does not have to reconstruct it by diffing two
 * tool results.
 *
 * Rides the `timeline` tier: it is factual project state, and it drops with the timeline
 * under budget pressure — where `list_assets` remains available to answer on demand.
 */
/**
 * The block naming assets whose files are missing (ADR 0201), or `''` when none are.
 *
 * WHY the model needs it: the project still names every path, so nothing it reads says a file
 * is gone. Without this a run plans a cut, a caption pass or an export on footage the engine
 * cannot open, and the first sign is an engine error mid-run. The editor fixes it with one
 * button the model cannot press, so the block says exactly that. Names are the file names
 * the editor sees in the bin (ADR 0200: ids are for the model, not for the reply).
 */
export function summarizeOfflineMedia(
  project: Project,
  offlineIds: readonly string[] | undefined,
): string {
  if (offlineIds === undefined || offlineIds.length === 0) return '';
  const offline = new Set(offlineIds);
  const assets = project.assets.filter((asset) => offline.has(asset.id));
  if (assets.length === 0) return '';
  const names = projectNames(project);
  const named = assets
    .slice(0, OFFLINE_NAMED_LIMIT)
    .map((asset) => `${names.asset(asset.id)} (${asset.id})`)
    .join(', ');
  const more =
    assets.length > OFFLINE_NAMED_LIMIT
      ? `, and ${String(assets.length - OFFLINE_NAMED_LIMIT)} more`
      : '';
  return (
    `Media offline — ${String(assets.length)} asset(s): ${named}${more}. Their files were ` +
    'moved, renamed or are on a drive that is not connected. Their clips stay on the ' +
    'timeline and can be cut, moved and trimmed, but nothing can read their picture or ' +
    'sound: no export, transcript, analysis or frame. Only the editor can bring them back, ' +
    'with Relink… in the Media bin. When the request needs one of them, say which file is ' +
    'offline and carry on with the rest.'
  );
}

/** How many offline files the block names before it counts the rest. */
const OFFLINE_NAMED_LIMIT = 8;

/** How many files the word-times block names before it counts the rest. */
const ESTIMATED_TIMES_NAMED_LIMIT = 4;

/**
 * The block naming footage whose saved word times are old estimates (#179), or `''`.
 *
 * WHY: the words read the same either way, so nothing else tells the model that a cut aimed at
 * one may miss. A looped transcript is left out: its own statement already says not to use it.
 */
function summarizeEstimatedWordTimes(project: Project): string {
  const estimated = new Set(assetsWithEstimatedWordTimes(project.transcript));
  const assets = project.assets.filter((asset) => estimated.has(asset.id));
  if (assets.length === 0 || detectTranscriptLoop(project.transcript)) return '';
  const names = projectNames(project);
  const named = assets
    .slice(0, ESTIMATED_TIMES_NAMED_LIMIT)
    .map((asset) => `${names.asset(asset.id)} (${asset.id})`)
    .join(', ');
  const rest = assets.length - ESTIMATED_TIMES_NAMED_LIMIT;
  const one = assets.length === 1;
  return (
    `Word times are old estimates for ${named}${rest > 0 ? ` and ${String(rest)} more` : ''}: ` +
    `${one ? 'it was' : 'they were'} transcribed before FramePilot measured when each word is ` +
    'spoken. A word can start a few tenths of a second away from the time given for it, and ' +
    `seconds away over noise. Transcribing ${one ? 'it' : 'each'} again measures them. Captions ` +
    'already on the timeline keep their own text and times until they are made again.'
  );
}

/**
 * The bin, each source with the seconds of it that are in the film and the seconds that are not.
 *
 * @param project - The project whose bin is listed.
 * @param ledger - The run's shot ledger, which names the unused shots of a multi-shot source.
 */
export function summarizeMediaBin(project: Project, ledger?: LedgerSnapshot | null): string {
  const section = mediaBinState(project, ledger);
  return section === undefined ? '' : renderSection(section);
}

/** The bin as a section of the project state; absent when there is nothing in it. */
function mediaBinState(project: Project, ledger?: LedgerSnapshot | null): StateSection | undefined {
  const assets = project.assets;
  if (assets.length === 0) return undefined;
  const placed = new Set(
    project.timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.assetId)),
  );
  const unplaced = assets.filter((asset) => !placed.has(asset.id)).length;
  // WHY the block survives "everything is placed": it used to return '' here, and that
  // deleted the section on the exact turn it stopped being about what is left to place and
  // started being the only statement of each asset's SOURCE duration. Nothing else in the
  // context carries that — `summarizeTimeline` describes the trimmed clip, not the material
  // — so a captioning/pacing run bought the same one-asset bin back with `list_assets` five
  // times in one three-minute run. A digest line costs ~15 tokens; the re-read costs a turn.
  const heading =
    unplaced === 0
      ? `Media bin — ${String(assets.length)} asset(s), all placed:`
      : `Media bin — ${String(assets.length)} asset(s), ` +
        `${String(assets.length - unplaced)} placed, ${String(unplaced)} not yet used:`;
  const use = sourceUse(project, ledger);
  const rows: StateRow[] = [];
  const tail: string[] = [];
  let used = heading.length;
  let useChars = 0;
  let useOmitted = 0;
  for (const [index, asset] of assets.entries()) {
    const duration =
      typeof asset.durationSeconds === 'number' ? ` ${round(asset.durationSeconds)}s` : '';
    // A sticker is an image the agent must never treat as footage (plan/elements G9).
    const kind = isElementAsset(asset) ? 'sticker' : asset.kind;
    const words = use.get(asset.id) ?? '';
    const base = `${asset.id} [${kind}]${duration}`;
    const whole = joinRow(base, words !== '' ? words : placed.has(asset.id) ? 'placed' : '');
    if (tail.length > 0) {
      rows.push({ key: asset.id, text: whole });
      continue;
    }
    const showUse = words !== '' && useChars + words.length <= SOURCE_USE_CHARS;
    if (words !== '' && !showUse) useOmitted += 1;
    // The per-line "· placed" marks the minority case. With nothing left to place the
    // header has already said so for every line, and repeating it is pure per-turn weight.
    const row = joinRow(base, !showUse && unplaced > 0 && placed.has(asset.id) ? 'placed' : '');
    const lineChars = row.length + BULLET_CHARS;
    if (used + lineChars > MEDIA_BIN_CHARS) {
      // Say what was left out and how to get it, never trail off. A run told "+37 more"
      // with no route to them is a run that invents ids.
      tail.push(`…and ${String(assets.length - index)} more — call list_assets to read them all`);
      rows.push({ key: asset.id, text: whole });
      continue;
    }
    rows.push({ key: asset.id, text: whole, listed: showUse ? joinRow(row, words) : row });
    used += lineChars + 1;
    if (showUse) useChars += words.length;
  }
  if (useOmitted > 0) {
    tail.push(
      `What is left of ${String(useOmitted)} more placed source(s) did not fit here; ` +
        'get_clips gives the source range of every clip.',
    );
  }
  return {
    kind: 'rows',
    label: 'media bin',
    heading,
    ...(useChars > 0 ? { note: "Ranges are seconds of each source's own footage." } : {}),
    rows,
    tail,
  };
}

/** A block with no rows to compare as a section of the project state; absent when empty. */
function textState(label: string, text: string): StateSection | undefined {
  return text === '' ? undefined : { kind: 'text', label, text };
}

/** Orientation of a frame from its pixel dimensions. */
function orientationOf(width: number, height: number): 'landscape' | 'portrait' | 'square' {
  if (width === height) return 'square';
  return width > height ? 'landscape' : 'portrait';
}

const SOURCE_MEDIA_CHARS = 1800;

/**
 * The per-asset facts an editor reads off a thumbnail and the model cannot: file name,
 * source duration, source dimensions, and whether the source's orientation matches the
 * sequence's.
 *
 * WHY: in the mission montage ledger the model spent five `recall_evidence` calls and
 * five `describe_footage` calls asking "is this landscape, will it letterbox?" — facts the
 * project file already holds. Stated once, in one line per asset, they cost ~15 tokens
 * each and remove those requests. Assets with no known dimensions are listed by kind only;
 * nothing is guessed.
 *
 * @param project - The project whose bin is listed.
 * @param areas - Sources measured to have black bars baked in; only those say anything more.
 * @param subjects - Where each source's subject was seen; only sources that show one say more.
 */
export function summarizeSourceMedia(
  project: Project,
  areas: PictureAreas = {},
  subjects?: SubjectTracks,
): string {
  const section = sourceMediaState(project, areas, subjects);
  return section === undefined ? '' : renderSection(section);
}

/** The source facts as a section of the project state; absent when the bin is empty. */
function sourceMediaState(
  project: Project,
  areas: PictureAreas = {},
  subjects?: SubjectTracks,
): StateSection | undefined {
  if (project.assets.length === 0) return undefined;
  const sequence = orientationOf(project.resolution.width, project.resolution.height);
  const names = projectNames(project);
  const rows: StateRow[] = [];
  const tail: string[] = [];
  let used = 0;
  for (const [index, asset] of project.assets.entries()) {
    const name = names.asset(asset.id);
    // Source duration, stated wherever the asset is stated. It is the fact runs re-bought
    // `list_assets` for, and repeating it here costs ~3 tokens and makes the bin digest's
    // absence under budget pressure survivable.
    const duration =
      typeof asset.durationSeconds === 'number' ? ` · ${round(asset.durationSeconds)}s` : '';
    const width = asset.media?.width ?? null;
    const height = asset.media?.height ?? null;
    let shape = '';
    if (isElementAsset(asset)) {
      // Its square canvas says nothing about letterboxing: it is placed over the picture.
      shape = ' · sticker, drawn over the picture (not footage)';
    } else if (asset.kind !== 'audio' && width !== null && height !== null) {
      const orientation = orientationOf(width, height);
      const fit =
        orientation === sequence
          ? 'matches the sequence'
          : `sequence is ${sequence}: fills the frame only with a crop, else letterboxed`;
      shape = ` · ${String(width)}×${String(height)} ${orientation} — ${fit}`;
    } else if (asset.kind === 'audio') {
      shape = ' · audio';
    }
    const area = areas[asset.id];
    const bars = area === undefined ? '' : ` · ${pictureAreaWords(area)}`;
    const seen = subjectSourceWords(subjects, asset.id);
    const subject = seen === undefined ? '' : ` · ${seen}`;
    const text = `${asset.id} ${name}${duration}${shape}${bars}${subject}`;
    const lineChars = text.length + BULLET_CHARS;
    const fits = tail.length === 0 && used + lineChars <= SOURCE_MEDIA_CHARS;
    if (!fits && tail.length === 0) {
      tail.push(
        `…and ${String(project.assets.length - index)} more — call list_assets for their dimensions`,
      );
    }
    rows.push({ key: asset.id, text, ...(fits ? { listed: text } : {}) });
    used += lineChars + 1;
  }
  return {
    kind: 'rows',
    label: 'source media',
    heading: 'Source media (file · duration · dimensions · fit in this sequence):',
    rows,
    tail,
  };
}

/**
 * Rough token estimate for budgeting (R2 B2). Uses the standard ≈4-chars-per-token
 * heuristic — deliberately dependency-free; an exact tokenizer is a §7-gated upgrade.
 * Conservative headroom in {@link ContextBudget} absorbs the heuristic's drift.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Default budget. Generous on purpose: small/medium projects never trim (behaviour
 * unchanged), so the budgeter is a safety net that only engages for very large
 * timelines/transcripts. Callers can pass a tighter `budget` on {@link ContextInput}.
 */
export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  contextWindow: 190_000,
  maxOutputTokens: 4096,
  headroom: 2000,
};

/**
 * The room the assembled prompt may occupy = window − reserved output − headroom −
 * the fixed prompt cost the assembler does not build ({@link ContextBudget.reservedPromptTokens}).
 *
 * The last term is the one that was missing. `assembleContext` sums the system prompt,
 * the tiers, the history and the request — and then the caller attaches ~17,500 tokens of
 * tool schemas and a mode instruction it never saw, so "fits the budget" was a statement
 * about roughly a fifth of the prompt.
 */
export function budgetTokens(budget: ContextBudget): number {
  return Math.max(
    0,
    budget.contextWindow -
      budget.maxOutputTokens -
      budget.headroom -
      (budget.reservedPromptTokens ?? 0),
  );
}

/**
 * A context block tagged with the tier it belongs to (for priority dropping) and a
 * stable `label` naming what it actually is. Several blocks share a tier — the visual
 * status, the footage map and the timeline summary are all `timeline` — so the tier
 * alone cannot answer "what is taking up the room"; the label can (ADR 0080).
 */
interface TieredBlock {
  readonly tier: ContextTier;
  readonly label: string;
  readonly text: string;
  /** The structure `text` was rendered from, for a block that is project state. */
  readonly state?: StateSection;
  /** What the block costs beyond its text — the images that travel with it. */
  readonly extraTokens?: number;
}

/** Everything about the project that an edit can change rides one tier, so it drops together. */
function stateBlock(state: StateSection): TieredBlock {
  return { tier: 'timeline', label: state.label, text: renderSection(state), state };
}

/** A block's whole cost: its text plus anything that rides with it. */
function blockTokens(block: TieredBlock): number {
  return estimateTokens(block.text) + (block.extraTokens ?? 0);
}

/**
 * Priority order in which tiers are DROPPED to fit the budget — lowest value first.
 * Mirrors `CONTEXT_TIERS` (system > prompt > selection > pinned > history > memory >
 * timeline > transcript): `system` and `prompt` are mandatory and never appear here.
 */
const DROP_ORDER: readonly ContextTier[] = [
  'transcript',
  'timeline',
  'skills',
  'memory',
  'history',
  'pinned',
  'selection',
];

/**
 * One assembled block, with what it cost and whether it survived the budgeter.
 *
 * This is the raw material for the request's context manifest (ADR 0080): the UI and the
 * dev inspector must be able to say *which* content moved between two requests, and an
 * omitted section is as informative as an included one — "the transcript was dropped to
 * fit" is the honest answer to "why did the number change", where a bare total is not.
 */
export interface AssembledSection {
  readonly tier: ContextTier;
  readonly label: string;
  readonly tokenEstimate: number;
  readonly included: boolean;
}

/** The manifest's name for the STATE header, which an edit run sends in a shorter form. */
export const PROJECT_HEADER_LABEL = 'project header';

/** The messages plus a full account of what went in, what did not, and what it cost. */
export interface AssembledContext {
  readonly messages: AiMessage[];
  readonly trimmed: readonly ContextTier[];
  /**
   * Every block the assembler built, in display order, including the ones it dropped.
   * Estimates only — {@link estimateTokens} is a heuristic, and the manifest labels the
   * figure as an estimate until the provider reports real input usage.
   */
  readonly sections: readonly AssembledSection[];
  /** Tokens removed by tier-dropping this request; zero when nothing was trimmed. */
  readonly droppedTokenEstimate: number;
  /**
   * The same user content, split where it stops being stable for the run (P1.3).
   *
   * Only the TIMELINE summary changes between turns of one run: it is rendered from the
   * mutating working copy, so every applied patch rewrites it. The transcript, the
   * footage map, the visual status, the selection, the memory tiers and the skills
   * manifest are all fixed for the run's duration.
   *
   * That distinction is worth money. A provider caches a byte-identical PREFIX, so
   * anything stable that sits after something volatile is re-billed at full price every
   * turn. Growing the grounding slice (P1.3) put ~9,000 more tokens into the prompt, and
   * with the whole block in the volatile tail the cacheable share fell from 85% to 45%
   * — the phase's own risk table says that must not happen. The agent loop reads this
   * split, puts `stable` above its cache boundary and hands `project` to the run history,
   * which sends one full copy and then only what changed (ADR 0213).
   *
   * `messages` is UNCHANGED and still carries the whole block in its historical order:
   * every non-agent route keeps exactly the prompt it had.
   */
  readonly split: ContextSplit;
  /**
   * The reference pictures that went in, already labelled (EQ18) — empty when none were
   * given or the references block was dropped. `messages` carries them on its last
   * message; a route that rebuilds its own messages from `split` (the agent loop) reads
   * them here and attaches them itself.
   */
  readonly referenceImages: readonly AiImage[];
}

/** The assembled user content, apart by how often each part changes in a run (P1.3). */
export interface ContextSplit {
  /**
   * Fixed for the run: header, transcript, memory, skills, the request — everything but
   * the timeline.
   */
  readonly stable: string;
  /** The timeline tier, as it stands this turn; absent when the tier was dropped for room. */
  readonly project?: ProjectState;
  /** Written again every turn: the STATE header, without its layers, and any omissions. */
  readonly volatile: string;
}

/**
 * The largest count in `[floor, total]` whose rendering fits `room` tokens.
 *
 * Binary search with the REAL renderer as its oracle, not a per-item token estimate: a
 * clip line's cost depends on the id length and the time formatting, and a transcript
 * word's on the word, so an estimate drifts by tier and by project. The common case —
 * the whole thing fits — is answered by the first probe and never enters the search.
 *
 * Returns `floor` when even the floor does not fit. That is deliberate: the floor is
 * today's behaviour, this change may only ever ADD coverage, and a request that cannot
 * afford the floor is exactly the case `DROP_ORDER` already handles. Pure.
 */
function largestFittingCount(
  floor: number,
  total: number,
  room: number,
  render: (count: number) => string,
): number {
  if (total <= floor) return total;
  if (estimateTokens(render(total)) <= room) return total;
  let low = floor;
  let high = total;
  for (let i = 0; i < FIT_SEARCH_ITERATIONS && high - low > 1; i += 1) {
    const mid = Math.floor((low + high) / 2);
    if (estimateTokens(render(mid)) <= room) low = mid;
    else high = mid;
  }
  return low;
}

/** What the two grounding tiers may spend, as record counts rather than tokens. */
export interface GroundingAllocation {
  readonly maxClipsPerLayer: number;
  readonly maxTranscriptWords: number;
}

/**
 * Turn the room left after everything else into per-tier record allowances (P1.3).
 *
 * `MAX_CLIPS_PER_LAYER = 12` and `MAX_TRANSCRIPT_WORDS = 600` were compile-time
 * constants that consulted neither the budget, the model, nor the capacity the manifest
 * computes — so the project view was FLAT IN PROJECT SIZE, about 1,350 tokens whether the
 * video ran ten minutes or four hours. On Opus at sixty minutes that meant showing the
 * model 2.1% of its cuts while ~114,000 tokens of its window sat unused.
 *
 * Three rules make this safe to ship without a per-model regression matrix:
 *
 * 1. **Floored at the old constants.** Coverage can only go up. A 32K-window model
 *    behaves exactly as it did.
 * 2. **Neither tier starves the other.** Each gets a share of the room; whichever needs
 *    less hands the remainder back, so the split costs nothing when only one is large.
 * 3. **The search is exact, not estimated** — see {@link largestFittingCount}.
 *
 * A focused request is not allocated at all: `focus` selects by relevance, and the
 * timeline path already renders the focus neighbourhood in full regardless of any cap.
 *
 * @param room - Tokens left for the two grounding tiers after everything else is paid.
 * @returns The per-tier allowances, floored at the historical constants.
 */
export function allocateGroundingSlice(
  project: Project,
  assetKinds: ReadonlyMap<string, string | undefined>,
  room: number,
  focus?: FocusRange,
  retrieval?: RetrievalQuery,
  facts?: ReadonlyMap<string, string>,
): GroundingAllocation {
  const timeline = project.timeline;
  const maxClips = timeline.tracks.reduce((n, track) => Math.max(n, track.clips.length), 0);
  const totalWords = project.transcript.length;
  if (room <= 0) {
    return { maxClipsPerLayer: MIN_CLIPS_PER_LAYER, maxTranscriptWords: MIN_TRANSCRIPT_WORDS };
  }
  // Rule 2, first half: the timeline gets its guaranteed share, or everything the
  // transcript does not need — whichever is larger. A project with little or no dialogue
  // must not have half the room reserved for a tier that will not spend it.
  // With retrieval wired (Phase 2) a selection is a BIAS, not a boundary — the request
  // still gets whatever room it can use, and the ranker decides what fills it. Only the
  // pre-Phase-2 focus path is pinned to the floor, because there the selection really did
  // bound what could be shown.
  const bounded = focus !== undefined && retrieval === undefined;
  const transcriptNeed = bounded
    ? 0
    : estimateTokens(summarizeTranscript(project, undefined, totalWords, retrieval));
  const timelineRoom = Math.max(
    Math.floor(room * TIMELINE_SHARE_OF_GROUNDING_ROOM),
    room - transcriptNeed,
  );
  const maxClipsPerLayer = bounded
    ? MIN_CLIPS_PER_LAYER
    : largestFittingCount(MIN_CLIPS_PER_LAYER, maxClips, timelineRoom, (count) =>
        summarizeTimeline(timeline, assetKinds, focus, count, retrieval, facts),
      );
  // Rule 2, second half, symmetrically: the transcript gets everything the timeline did
  // not actually spend, measured on the real render rather than on its allowance.
  const spentOnTimeline = estimateTokens(
    summarizeTimeline(timeline, assetKinds, focus, maxClipsPerLayer, retrieval, facts),
  );
  const transcriptRoom = Math.max(0, room - spentOnTimeline);
  const maxTranscriptWords = bounded
    ? MIN_TRANSCRIPT_WORDS
    : largestFittingCount(MIN_TRANSCRIPT_WORDS, totalWords, transcriptRoom, (count) =>
        // The REAL renderer, so the "…(truncated)" marker and the declared-omission tail
        // are priced too. Probing with a hand-rolled approximation is how an allocation
        // comes back a few tokens over and the budgeter drops the whole tier it was sizing.
        summarizeTranscript(project, undefined, count, retrieval),
      );
  return { maxClipsPerLayer, maxTranscriptWords };
}

/**
 * What the MODEL is told about a tier that did not fit (P2.3).
 *
 * A dropped tier already reaches the UI and the manifest as an omitted section with a
 * reason (ADR 0080). The model was told nothing — so a run whose transcript tier was
 * trimmed reasoned as though the project has no dialogue, which is not a smaller answer
 * but a wrong one.
 *
 * Each line names what is missing AND the call that returns it, which is the standard
 * `clearedWithHandle` was written to establish: a marker that offers a re-read with no
 * address to read from is an apology, not an instruction.
 */
const TIER_RECOVERY: Partial<Record<ContextTier, string>> = {
  transcript: 'the dialogue — read any window with get_transcript',
  timeline: 'the timeline arrangement — read it with get_timeline_summary or get_clips',
  skills: 'the skills manifest — load a playbook by name with load_skill',
  memory: 'the project memory and session notes — this project may have preferences you cannot see',
  history: 'earlier turns of this conversation',
  pinned: 'the entities the user pinned',
  selection: "the user's current selection — ask before assuming an edit is project-wide",
};

/**
 * Recovery lines for BLOCKS that share a tier with something else.
 *
 * A tier is a budget priority, not a description of content, and two blocks can honestly
 * share one: the references block rides `pinned` because an attachment the editor made and
 * an entity the editor pinned are worth about the same when the budget is tight. What they
 * are NOT worth is the same sentence. Dropping the references and telling the model "the
 * entities the user pinned" were left out is a false account of the omission, in the one
 * block whose whole job is an honest account of it — and a model told the wrong thing is
 * missing compensates for the wrong thing.
 *
 * Keyed by the block's own label, so an added block that shares a tier either declares its
 * own line here or is reported by its tier's line; there is no way for it to be reported as
 * something it is not.
 */
const BLOCK_RECOVERY: Readonly<Record<string, string>> = {
  // Its tier's line offers `get_clips`, which does not yet return picture facts — and the
  // failure this block exists to prevent is precisely "the model concluded the footage is
  // featureless", so its omission notice must not read as one.
  'picture digest':
    'what the footage LOOKS like across its assets (people, settings, framing, motion, ' +
    'exposure, quality) — it did not fit, which says nothing about the footage; do not ' +
    'describe what is on screen without looking',
  references:
    'the references the editor attached and their measured targets — no tool can re-read ' +
    'them, so do not claim to have matched a reference you cannot see; ask instead',
};

/** One dropped block, as much of it as the omission notice needs. */
export interface DroppedBlock {
  readonly tier: ContextTier;
  readonly label: string;
}

/**
 * Render the declared-omission block, or '' when everything fit.
 *
 * Takes the blocks that were dropped rather than the bare tier names so a block with its
 * own {@link BLOCK_RECOVERY} line is named for what it is. Tiers with nothing assembled
 * under them (`history`, whose content lives outside `tiered`) are still reported through
 * their tier line, which is why the tier fallback stays. Lines are de-duplicated: two
 * blocks in the same tier with no line of their own describe one omission to the model.
 */
export function summarizeDroppedTiers(dropped: readonly DroppedBlock[]): string {
  const lines = [
    ...new Set(
      dropped
        .map(({ tier, label }) => BLOCK_RECOVERY[label] ?? TIER_RECOVERY[tier])
        .filter((line): line is string => line !== undefined),
    ),
  ].map((line) => `- ${line}`);
  if (lines.length === 0) return '';
  return [
    'NOT IN THIS PROMPT (it did not fit, so do not treat its absence as absence from the',
    'project):',
    ...lines,
  ].join('\n');
}

/**
 * Assemble the tiered, token-budgeted model context (R2 B2). Builds every tier, then
 * drops the lowest-priority tiers first until the estimated total fits the budget,
 * reporting which tiers were trimmed so the caller can surface an honest notice.
 *
 * @param input - Project + prompt + optional selection/platform/history/budget.
 * @returns The ordered messages and the list of trimmed tiers.
 */
export function assembleContext(input: ContextInput): AssembledContext {
  const { project, userPrompt, selection, targetPlatform } = input;
  const budget = budgetTokens(input.budget ?? DEFAULT_CONTEXT_BUDGET);

  // Entity lookup via the shared project index (built once per project snapshot,
  // reused by names/describe/tool reads) — context assembly no longer re-walks
  // the asset list on every turn.
  const projectIndex = indexFor(project);
  const assetKinds = new Map([...projectIndex.assetById].map(([id, asset]) => [id, asset.kind]));
  // Mandatory blocks (never dropped): the structured STATE block (P1.3 — project facts,
  // selection, playhead, revision in a fixed key order) + platform. The user request is
  // appended last, always.
  const headerInput: StateBlockInput = {
    project,
    ...(input.projectRevision === undefined ? {} : { projectRevision: input.projectRevision }),
    ...(selection ? { selection } : {}),
    ...(input.interaction ? { interaction: input.interaction } : {}),
  };
  const header = renderStateBlock(headerInput);
  const mandatory: string[] = [header];
  if (targetPlatform) mandatory.push(`Target platform: ${targetPlatform}`);

  // Droppable, priority-tiered blocks, in their display order. The timeline and
  // transcript tiers are index-slice RETRIEVALS (K2.2), not whole-document dumps:
  // - timeline: when a selection exists it is scoped to it (B3, clips near the
  //   selection in full, the rest collapsed); otherwise each layer's listing is bounded
  //   to the allocation below so the slice never grows unboundedly with the timeline.
  // - transcript: when a selection exists it is a relevance window (the dialogue around
  //   the selection) drawn from the semantic index, not the transcript head.
  //
  // The FIXED blocks are built first, because the two grounding tiers are allocated out
  // of what is left after them (P1.3): their sizes are a budget decision, not a
  // compile-time constant, and the budget is only knowable once everything else is
  // priced. They are spliced back into their display positions below, so the assembled
  // message text is byte-identical to what this order has always produced.
  // The selected range and playhead live in the STATE block above; the interaction
  // summary carries only what the block does not (clip/track/effect/keyframe ids,
  // source monitor).
  const fixed: TieredBlock[] = [];
  if (input.interaction) {
    fixed.push({
      tier: 'selection',
      label: 'editor interaction state',
      text: summarizeEditorInteraction(input.interaction),
    });
  }
  if (input.pinned && input.pinned.length > 0) {
    fixed.push({ tier: 'pinned', label: 'pinned context', text: summarizePinned(input.pinned) });
  }
  const memory = summarizeScopedMemory(readMemory(project), input.userMemory);
  if (memory)
    fixed.push({
      tier: 'memory',
      label: 'project memory',
      text: `Project memory (honour these preferences):\n${memory}`,
    });
  // The narrative memory tier (B6.3) rides alongside the typed preferences above,
  // under the same `memory` tier — they are one concern to the budgeter, and both
  // yield together when the request's own material needs the room.
  const offeredReferenceImages = referenceImagesFor(input.references ?? [], input.referenceImages);
  const referencesBlock = summarizeReferences(input.references ?? []);
  if (referencesBlock !== '') {
    fixed.push({
      tier: 'pinned',
      label: 'references',
      text: referencesBlock,
      ...(offeredReferenceImages.length > 0
        ? {
            extraTokens: offeredReferenceImages.reduce(
              (sum, image) => sum + estimateImageTokens(image),
              estimateTokens(referenceImagesBlock(offeredReferenceImages)),
            ),
          }
        : {}),
    });
  }
  if (input.sessionContext && input.sessionContext.trim() !== '') {
    fixed.push({
      tier: 'memory',
      label: 'session context',
      text: `What we have learned on this project so far:\n${input.sessionContext.trim()}`,
    });
  }
  if (input.skills && input.skills.length > 0) {
    const manifest = summarizeSkillsManifest(input.skills);
    if (manifest) fixed.push({ tier: 'skills', label: 'skills manifest', text: manifest });
  }

  const history = boundedHistory(input.history);
  const dropped = new Set<ContextTier>();

  // Cost of the current selection of tiers + mandatory + prompt + system + history.
  const promptBlock = `User request:\n${userPrompt}`;

  // The two grounding tiers grow into whatever the rest of the prompt leaves (P1.3).
  // Everything above is already priced; the visual status and footage map are counted
  // here too, because they ride the timeline tier and are not the assembler's to size.
  const visualStatus = input.visualStatus?.trim() ?? '';
  const footageMap = input.footageMap?.trim() ?? '';
  // The picture surfaces (ADR 0175 / VU2.3, VU2.4). Both are pure projections of the run's
  // ledger snapshot: the row facts join clips to shots (memoized per project+ledger, so the
  // budgeter's repeated re-renders cost one derivation), and the digest reads asset rows
  // only. With no ledger, `pictureRowFacts` is empty and the digest is omitted — the
  // assembled prompt is then byte-identical to what it has always been.
  // Masked clips say so on their row (AM4.1), and stickers and shapes say what they are, where
  // they sit and how they move (plan/elements EL8.2); a project with neither gets `facts` back
  // untouched, so its prompt does not move by a byte either.
  const subjects = subjectTracks(input.ledger);
  const rowFacts = withElementFacts(
    project,
    withMaskFacts(
      project,
      withRepeatedSourceFacts(
        project,
        withSubjectFacts(
          project,
          input.ledger
            ? pictureRowFacts(pictureFor(project, projectIndex, input.ledger))
            : undefined,
          subjects,
        ),
      ),
    ),
  );
  const pictureDigest = summarizePictureDigest(input.ledger) ?? '';
  // Priced here for the same reason: it rides the timeline tier and must not eat the
  // grounding slice that the transcript and clip retrievals are sized from.
  const sourceMedia = sourceMediaState(project, bakedPictureAreas(input.ledger), subjects);
  // The bin is priced here for the same reason, and it was not. Unpriced, it was spent
  // twice: the grounding slice was sized as though the block were free, the assembled
  // prompt then overshot the budget by exactly the bin's size, and DROP_ORDER answered a
  // ~15-token overshoot by dropping the WHOLE transcript tier. Counting it costs the
  // transcript slice a few words instead of all of them.
  const mediaBin = mediaBinState(project, input.ledger);
  const offlineMedia = summarizeOfflineMedia(project, input.offlineMedia);
  const estimatedWordTimes = summarizeEstimatedWordTimes(project);
  // Everything known about the project besides the timeline, in display order.
  const besideTimeline: readonly StateSection[] = [
    // The bin sits directly under the timeline summary: together they are "what has been
    // placed" and "what there is to place", which is the pair a montage reasons over.
    mediaBin,
    // Offline media qualifies the bin, so it reads directly under it (ADR 0201).
    textState('media offline', offlineMedia),
    // Source facts (file, dimensions, orientation vs the sequence) ride with the bin: they
    // are what the model otherwise re-derives with recall/describe calls (P1.3a).
    sourceMedia,
    // The visual-index status line (MI6.2) sits with the timeline it describes, so the
    // model reads "what it can see" right next to "what is on the timeline".
    textState('visual index status', visualStatus),
    // The footage map (FI3.3) sits right after the visual status: it is the time-ordered
    // structural digest of what is IN the footage, the map the model consults before
    // planning cuts/zooms/reframes on long or unfamiliar material.
    textState('footage map', footageMap),
    // The PICTURE digest (VU2.4) closes the group: the map says what happens in the footage
    // over time, this says what it LOOKS like — people, settings, framing, motion, exposure,
    // and how much of it has actually been read. It sits after the map so the two "what is in
    // the footage" blocks read together, and it drops with them under budget pressure.
    textState('picture digest', pictureDigest),
  ].filter((section) => section !== undefined);
  const spentElsewhere = [
    SYSTEM_PROMPT,
    ...mandatory,
    ...fixed.map((b) => b.text),
    ...besideTimeline.map(renderSection),
    estimatedWordTimes,
    promptBlock,
    ...history.map((m) => m.content),
  ].reduce((sum, text) => sum + estimateTokens(text), 0);
  // P2.2: what this turn is about, read from pinned entities, the selection and the
  // request's own words, with a declared precedence. Pure — no model call, no I/O.
  const retrieval = deriveRetrievalQuery({
    userPrompt,
    ...(selection ? { selection } : {}),
    ...(input.pinned ? { pinned: input.pinned } : {}),
  });
  const allocation = allocateGroundingSlice(
    project,
    assetKinds,
    budget - spentElsewhere,
    selection,
    retrieval,
    rowFacts,
  );

  const tiered: TieredBlock[] = [
    timelineState(project.timeline, {
      assetKinds,
      focus: selection,
      maxClipsPerLayer: allocation.maxClipsPerLayer,
      retrieval,
      facts: rowFacts,
    }),
    ...besideTimeline,
  ].map(stateBlock);
  if (project.transcript.length > 0) {
    tiered.push({
      tier: 'transcript',
      label: 'transcript slice',
      text: summarizeTranscript(project, selection, allocation.maxTranscriptWords, retrieval),
    });
  }
  if (estimatedWordTimes !== '') {
    tiered.push({ tier: 'transcript', label: 'word times', text: estimatedWordTimes });
  }
  tiered.push(...fixed);
  const cost = (): number => {
    const kept = tiered.filter((b) => !dropped.has(b.tier));
    const historyCost = dropped.has('history')
      ? 0
      : history.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const blockCost = kept.reduce(
      (sum, b) => sum + blockTokens(b),
      [...mandatory, promptBlock].reduce(
        (sum, t) => sum + estimateTokens(t),
        estimateTokens(SYSTEM_PROMPT),
      ),
    );
    return blockCost + historyCost;
  };

  // Drop lowest-priority tiers until we fit (or nothing droppable remains present).
  for (const tier of DROP_ORDER) {
    if (cost() <= budget) break;
    const present = tier === 'history' ? history.length > 0 : tiered.some((b) => b.tier === tier);
    if (present) dropped.add(tier);
  }

  // Report the BLOCKS that went, not just the tiers: a tier can carry two unrelated blocks
  // (`pinned` holds both the pinned entities and the references), and naming only the tier
  // tells the model the wrong thing was omitted. A dropped tier with no assembled block —
  // `history` lives outside `tiered` — falls back to its tier line.
  const droppedBlocks: DroppedBlock[] = [...dropped].flatMap((tier) => {
    const blocks = tiered.filter((b) => b.tier === tier);
    return blocks.length > 0 ? blocks.map(({ label }) => ({ tier, label })) : [{ tier, label: '' }];
  });
  const omissionBlock = summarizeDroppedTiers(droppedBlocks);
  const keptTiers = tiered.filter((b) => !dropped.has(b.tier));
  const keptBlocks = keptTiers.map((b) => b.text);
  const keptHistory = dropped.has('history') ? [] : history;
  const userContent = [
    ...mandatoryOrdered(header, keptBlocks, mandatory),
    ...(omissionBlock === '' ? [] : [omissionBlock]),
    promptBlock,
  ].join('\n\n');
  // The run-stability split (P1.3). The timeline tier is the only thing here that a turn
  // can change, so everything else — including the platform line and the request — is
  // prefix a provider can cache for the whole run.
  //
  // `promptBlock` belongs in `stable`, and used to be in `volatile` against the sentence
  // directly above. The editor's request does not change between turns of a run, so
  // sitting below the agent loop's cache boundary bought nothing and cost the whole
  // request at full price on every turn. It is not a rounding error on a long brief: a
  // captured run (`f1d5285e`) carried a 2,672-token spec and re-billed it uncached on
  // every model call of the run, which is precisely the "why is my prompt on every
  // request" the manifest kept showing and nothing explained.
  //
  // The omission block rides with the timeline instead, because it is the one thing here
  // that genuinely re-renders: which tiers had to be dropped is a function of the budget
  // this turn, and the timeline growing is what moves it.
  //
  // AND SO DOES THE STATE HEADER, which used to lead `stable` and quietly cost the run
  // everything the split was built to save. `renderStateBlock` embeds the timeline's
  // duration, resolution, per-track clip counts and revision, so essentially every applied
  // edit rewrites it — and it sat at BYTE ZERO of the cacheable prefix. A provider caches a
  // byte-identical prefix, so one changed character there voids the whole thing: the
  // transcript slice, the memory tiers, the session context, the references, the skills
  // manifest and the editor's own brief were all re-billed at full price on the next turn.
  // A captured run reported `cachedInputTokens: 0`.
  //
  // `state-block.ts` used to claim that its fixed key order "keeps the prompt-cache prefix
  // byte-stable from turn to turn". A fixed key order does nothing of the sort when the
  // VALUES move every turn; that claim has been removed from that file and it now points
  // here, because this line is the rule. Moved into `volatile` the block costs ~40-60
  // tokens re-billed per turn instead of the whole stable body, and it still reads before
  // the briefing.
  //
  // The timeline tier went further (ADR 0213, amended 2026-12-30): most of it does not change
  // from one step to the next either, so the run is handed its structure and sends the changes.
  const projectState = keptTiers.flatMap((b) => (b.state === undefined ? [] : [b.state]));
  const stableBlocks = keptTiers.filter((b) => b.state === undefined).map((b) => b.text);
  const split: ContextSplit = {
    stable: [...stableBlocks, ...mandatory.filter((m) => m !== header), promptBlock].join('\n\n'),
    ...(projectState.length === 0 ? {} : { project: projectState }),
    volatile: [
      renderRunStateBlock(headerInput),
      ...(omissionBlock === '' ? [] : [omissionBlock]),
    ].join('\n\n'),
  };

  // The per-section account (ADR 0080). Mandatory blocks are reported too, so the
  // manifest adds up to the whole user message rather than only its droppable part.
  const allSections: AssembledSection[] = [
    {
      tier: 'system',
      label: 'system contract',
      tokenEstimate: estimateTokens(SYSTEM_PROMPT),
      included: true,
    },
    {
      tier: 'prompt',
      label: PROJECT_HEADER_LABEL,
      tokenEstimate: estimateTokens(header),
      included: true,
    },
    ...mandatory
      .filter((m) => m !== header)
      .map((text) => ({
        tier: 'prompt' as const,
        label: 'target platform',
        tokenEstimate: estimateTokens(text),
        included: true,
      })),
    ...tiered.map((block) => ({
      tier: block.tier,
      label: block.label,
      tokenEstimate: blockTokens(block),
      included: !dropped.has(block.tier),
    })),
    {
      tier: 'history',
      label: `conversation history (${keptHistory.length} of ${history.length} turn(s))`,
      tokenEstimate: history.reduce((sum, m) => sum + estimateTokens(m.content), 0),
      included: !dropped.has('history') && history.length > 0,
    },
    {
      tier: 'prompt',
      label: 'user request',
      tokenEstimate: estimateTokens(promptBlock),
      included: true,
    },
  ];
  const sections = allSections.filter((section) => section.tokenEstimate > 0);

  const droppedTokenEstimate = sections
    .filter((section) => !section.included)
    .reduce((sum, section) => sum + section.tokenEstimate, 0);

  if (dropped.size > 0) {
    log.warn('context.compaction.completed', {
      trimmed: [...dropped],
      budget,
      removedTokenEstimate: droppedTokenEstimate,
    });
  } else {
    log.debug('context.assembly.completed', { tiers: tiered.map((b) => b.tier) });
  }

  // The pictures go only where their text went: a dropped references block takes its
  // images with it (see `ContextInput.referenceImages`).
  const referenceImages = dropped.has('pinned') ? [] : offeredReferenceImages;
  const imagesText = referenceImagesBlock(referenceImages);
  return {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      ...keptHistory,
      referenceImages.length > 0
        ? { role: 'user', content: `${userContent}\n\n${imagesText}`, images: referenceImages }
        : { role: 'user', content: userContent },
    ],
    trimmed: [...dropped],
    sections,
    droppedTokenEstimate,
    split,
    referenceImages,
  };
}

/**
 * Interleave the mandatory header/platform blocks with the kept tiered blocks in their
 * original display order: header, timeline, transcript, selection, memory, then any
 * remaining mandatory (platform). Keeps the message text stable when nothing is trimmed.
 */
function mandatoryOrdered(header: string, keptBlocks: string[], mandatory: string[]): string[] {
  const platform = mandatory.filter((m) => m !== header);
  return [header, ...keptBlocks, ...platform];
}

/**
 * Build the ordered message context for a completion request.
 *
 * @param input - Project + prompt + optional selection/platform/history/budget.
 * @returns `[system, …history, context+prompt]` messages ready to send to a provider.
 */
export function buildContext(input: ContextInput): AiMessage[] {
  return assembleContext(input).messages;
}
