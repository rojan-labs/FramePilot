/**
 * @framepilot/ai-sdk/tool-registry — registered AI tools (PRD §8.3).
 *
 * The AI may ONLY edit through these approved, schema-validated tools (AGENTS.md
 * invariant 5). It never mutates project JSON directly: a mutating tool returns
 * typed {@link Operation}s that the orchestrator assembles into a reviewable,
 * validated, reversible {@link Patch}.
 *
 * ## Design
 *
 * Each tool carries a Zod `inputSchema` (the single source of truth for both
 * validation and the JSON Schema advertised to the model — derived via
 * `z.toJSONSchema`, so the two can never drift). A tool is one of:
 *
 * - **read** (`mutates: false`, `available: true`): returns JSON data from the
 *   project context (`get_timeline`, `get_transcript`, …).
 * - **mutate** (`mutates: true`, `available: true`): returns `Operation[]`
 *   built from validated args (`trim_clip`, `delete_range`, …).
 * - **action** (`mutates: false`, `available: true`): a side-effecting request
 *   the host executes (`render_preview`, `export_video`) — no patch, no data.
 * - **analysis** (`mutates: false`, `available: true`): an ffmpeg-backed read the
 *   host runs against the media and returns data for (`analyze_silence`,
 *   `detect_scenes`). Like an action, the in-process orchestrator does not run it
 *   (the render engine is Python-only, render-vs-preview rule) — the engine
 *   sidecar computes it. No patch, no in-process data.
 * - **unavailable** (`available: false`): registered for discoverability but its
 *   engine does not exist yet. Per the build-order invariant we must NOT fake the
 *   capability. None is registered today: `generate_mask` was the last, and
 *   `create_mask` replaced it once masks had a measured raster kind (plan 11). The
 *   kind stays, because the orchestrator's refusal of one — never a fabricated
 *   result — is a contract the next unbuilt tool inherits (`__fixtures__/unbuilt-tool.ts`
 *   is how the suites keep proving it).
 */
import { z } from 'zod/v4';
import { createLogger } from '@framepilot/shared-types';
// Value imports: reuse the schema package's own Zod schemas for the rich caption
// style / crop rect / blend-mode edits, so the tool arguments can NEVER drift from
// the persisted data model they write (single source of truth, ADR 0045/0047/0048).
import type { AnyOperation } from '@framepilot/editor-core';
import type { TranscriptWord } from '@framepilot/timeline-schema';

import type { ToolContext } from './tool-context.js';
import { EDIT_SHEET_MAX_TILES } from './edit-sheet.js';
import { type ModelAsset, toModelProject } from './model-view.js';
// Type-only import — erased at runtime, so no cycle with `tool-scope.ts` (which imports
// the `ToolSpec` type from here). These tag types live with the scoping logic.
import type { ToolCost, ToolLatency, ToolPermission } from './tool-scope.js';
import { AUDIO_TOOLS } from './domain-tools/audio.js';
import { COLOR_TOOLS } from './domain-tools/color.js';
import { SOLVED_COLOR_TOOLS } from './domain-tools/solved-color.js';
import { MOTION_TOOLS } from './domain-tools/motion.js';
import { CAPTION_TOOLS } from './domain-tools/captions.js';
import { TIMELINE_TOOLS } from './domain-tools/timeline.js';
import { GRAPHICS_TOOLS } from './domain-tools/graphics.js';
import { ELEMENT_TOOLS } from './domain-tools/elements.js';
import { MEDIA_TOOLS } from './domain-tools/media.js';
import { PROJECT_TOOLS } from './domain-tools/project.js';
import { VERIFICATION_TOOLS } from './domain-tools/verification.js';
import { TRACKING_MASK_TOOLS } from './domain-tools/tracking-mask.js';
import { MASKING_TOOLS } from './domain-tools/masking.js';
import {
  blankToUndefined,
  boolean,
  filterString,
  numeric,
  seconds,
} from './domain-tools/tool-args.js';
import {
  MODEL_PLAN_MAX_ITEMS,
  MODEL_PLAN_NOTE_CHARS,
  MODEL_PLAN_STATUSES,
  MODEL_PLAN_TASK_CHARS,
} from './kernel/model-plan.js';
import { analysisTool, askTool, noArgs, readTool } from './domain-tools/tool-factories.js';
// `tool-input-contract.ts` only imports the `ToolSpec`/`ToolParameterSchema` *types* from
// this module (also erased at runtime), so importing its runtime export here is safe.
import { advertisedParameters, shareFontList } from './tool-advertisement.js';
import { withToolInputContract } from './tool-input-contract.js';
import {
  DOMAIN_INDEX,
  LOADABLE_DOMAINS,
  domainMembers,
  skillsForDomains,
  type ToolDomain,
} from './tool-domains.js';
import { PROFESSIONAL_EDIT_TOOL } from './domain-tools/professional-edit.js';
import { PROFESSIONAL_MOTION_TOOL } from './domain-tools/professional-motion.js';
import { PROFESSIONAL_COLOR_TOOL } from './domain-tools/professional-color.js';
import { PROFESSIONAL_TRACKING_MASK_TOOL } from './domain-tools/professional-tracking-mask.js';
import {
  PROFESSIONAL_AUTOMATIC_TRACKING_TOOL,
  PROFESSIONAL_DETECT_SUBJECTS_TOOL,
} from './domain-tools/automatic-tracking.js';
import { PROFESSIONAL_AUDIO_TOOL } from './domain-tools/professional-audio.js';

const log = createLogger('ai-sdk:tool-registry');

// ---------------------------------------------------------------------------
// Tool kinds
// ---------------------------------------------------------------------------

/**
 * How a tool executes — which is also *who* executes it.
 *
 * `ask` is its own class because it is the only tool whose answer comes from a **human**:
 * it runs neither in-process (`read`/`mutate`) nor on the engine sidecar
 * (`analysis`/`action`), but as a round trip to whatever UI is driving the run. That is
 * why it cannot be an `action` — those dispatch to the sidecar executor, and no sidecar
 * can answer a question about what the editor wants.
 */
export type ToolKind = 'read' | 'mutate' | 'action' | 'analysis' | 'ask' | 'unavailable';

/** Minimal JSON-Schema-like shape for a tool's parameters. */
export type ToolParameterSchema = Record<string, unknown>;

/**
 * One registered tool. `parse` validates untrusted args (throws `ZodError`).
 * `buildOps` is present only for available mutating tools; `read` only for read
 * tools. Both close over the tool's typed schema, erasing the generic so the
 * registry is a homogeneous list.
 */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  /** True when the tool proposes a timeline patch rather than read-only data. */
  readonly mutates: boolean;
  /** False when the underlying engine capability does not exist yet. */
  readonly available: boolean;
  readonly kind: ToolKind;
  /** JSON Schema advertised to the model (derived from the Zod schema). */
  readonly parameters: ToolParameterSchema;
  /**
   * Optional registry metadata (K6.2). Additive and TS-only — never emitted in
   * {@link toolDescriptors}, so the MCP/Python descriptor parity is unaffected. When a
   * field is omitted it is *derived* from the tool's kind by `tool-scope.ts#toolMetadata`,
   * so existing tools need no annotation. Declaring them lets a tool refine its scope
   * (capability/permission tags for scoped descriptors) and cost/latency hints.
   */
  readonly version?: string;
  readonly capabilities?: readonly string[];
  readonly permissions?: readonly ToolPermission[];
  readonly cost?: ToolCost;
  readonly latency?: ToolLatency;
  /**
   * True when only a running FramePilot host can serve this tool, so it is not part
   * of the MCP surface.
   *
   * Two distinct reasons put a tool here, and both come down to the same thing:
   * the standalone MCP server is a separate process that talks to the Python
   * sidecar, with no Electron main and no editor in front of it. Advertising a
   * tool it cannot execute would promise a capability that surface does not have.
   *
   * 1. **It needs a human looking at the app.** `ask_user` is the case (ADR 0055):
   *    the MCP server has no UI to render a question in and nobody to answer it. An
   *    external MCP client is itself an agent with its own user; if it wants to ask
   *    something it asks them directly. Same reason it is absent from the Python
   *    registry — the sidecar cannot ask anyone anything.
   * 2. **It needs the Electron main process.** `search_music`/`add_music` are the
   *    case: the provider network and the project media directory both live in
   *    main, and there is no sidecar route to fall back to because the sidecar has
   *    no business holding a provider connection (ADR 0139).
   */
  readonly hostUiOnly?: boolean;
  /**
   * Opt this tool OUT of concurrent execution even though its kind is normally
   * concurrency-safe (E1, plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md). For reads
   * whose execution is *stateful for the run* beyond the read memo — `load_skill` is
   * the case: it pins the playbook into the run's bounded skill ledger, and the
   * "already loaded / over the limit" answers depend on the order pins land.
   * Absent ⇒ concurrency is decided purely by {@link kind} (see {@link concurrencySafe}).
   */
  readonly serialOnly?: boolean;
  /**
   * True when this tool's OPERATION COUNT is derived from the project rather than
   * chosen by the model — so its operations do not count against the per-turn and
   * per-run blast-radius bounds (see `kernel/conductor.ts#AGENT_MAX_OPS_PER_TURN`).
   *
   * `caption_the_edit` is the case that forced the distinction. It emits one
   * `delete_range` per existing cue plus two operations per new one, and how many
   * cues there are is a fact about the transcript, not a decision the model made:
   * a 50-second talking head re-captions in ~110 operations and a three-minute one
   * in ~400. Counting those against a bound that exists to stop a runaway model made
   * the bound a ceiling on video length instead, and captioning anything past about
   * 45 seconds could not succeed at any setting — the model's only visible signal
   * being that its change "couldn't be applied to the timeline".
   *
   * This is not an escape hatch for a tool that emits a lot of operations. It is for
   * a tool whose fan-out the model cannot influence through its arguments, and whose
   * every operation has already passed the validator against the working copy. The
   * ops still count toward what the run reports and toward the patch it commits;
   * they are simply not evidence that the model is running away.
   */
  readonly derivedFanOut?: boolean;
  /**
   * Operation types this tool attaches ON ITS OWN to each placement it makes — a companion
   * the model did not compose — so they do not count against the blast-radius bounds the
   * way {@link derivedFanOut} ops do not. `add_clip`/`add_clips` fill-crop a landscape
   * source for a portrait frame, which made every clip count twice: a 111-clip rebuild was
   * refused as 222 operations.
   */
  readonly derivedOpTypes?: readonly string[];
  /** Validate untrusted tool arguments. Throws `ZodError` on mismatch. */
  parse(rawArgs: unknown): unknown;
  /**
   * Build operations from validated args (mutating + available only). Returns
   * timeline ops and/or project (asset/folder) ops — both are valid patch content.
   */
  readonly buildOps?: (rawArgs: unknown, ctx: ToolContext) => AnyOperation[];
  /** Read project data from context (read tools only). */
  /** A read's value, or a promise of it (a read may load shipped data on first use). */
  readonly read?: (rawArgs: unknown, ctx: ToolContext) => unknown;
}

// ---------------------------------------------------------------------------
// Shared schema fragments
// ---------------------------------------------------------------------------

/** Duration of a clip on the timeline, or `undefined` if it is not present. */

/** Ground model-selected emphasis terms in the actual caption text/transcript. */

/**
 * Evidence handles are rendered to the model as `[ev_17]`, and a model that copies the
 * rendering back verbatim — brackets and all — was asking for `ev_17`. Run `df81d58e`
 * (2026-09-08) did exactly that and got a warning instead of its evidence. The brackets
 * are the briefing's typography, not part of the id, so they are stripped here.
 */
const bareEvidenceId = (value: unknown): unknown =>
  typeof value === 'string' ? value.trim().replace(/^\[+\s*|\s*\]+$/g, '') : value;

const recallEvidenceSchema = z
  .object({
    evidenceId: z.preprocess(bareEvidenceId, z.string().min(1)),
    query: filterString(),
    // Character offset into the stored payload. Without it the tail of anything larger
    // than EVIDENCE_RECALL_CHARS was unreachable by any argument, so a run that needed
    // the end of a catalog or a clip list could only re-read the same head forever.
    offset: z.number().int().nonnegative().optional(),
  })
  .strict();

/** A model-written string with its surrounding whitespace dropped before it is measured. */
const trimmed = (value: unknown): unknown => (typeof value === 'string' ? value.trim() : value);

/**
 * One deliverable of the model's plan (`kernel/model-plan.ts`). `blocked` without a note is
 * refused: an item the run gives up on must say why no tool can do it, or "blocked" is just
 * a way to end the run early with the work unexplained.
 */
const planItemSchema = z
  .object({
    task: z.preprocess(trimmed, z.string().min(1).max(MODEL_PLAN_TASK_CHARS)),
    status: z.enum(MODEL_PLAN_STATUSES),
    // The limit and the fix in one sentence: "Too big: expected string to have <=240
    // characters" cost harness runs 8, 10, 13 and 18 a turn each without saying what to cut.
    note: z.preprocess(
      blankToUndefined,
      z
        .string()
        .max(
          MODEL_PLAN_NOTE_CHARS,
          `A note is at most ${String(MODEL_PLAN_NOTE_CHARS)} characters — shorten it to the ` +
            'edit that delivered the item, or why no tool can do it.',
        )
        .optional(),
    ),
  })
  .strict()
  .refine((item) => item.status !== 'blocked' || item.note !== undefined, {
    message: 'A blocked item needs a note saying why no available tool can do it.',
    path: ['note'],
  })
  // Harness run 7 marked "Sound: … SFX layer" done with no effect ever searched for or
  // placed. A done item names the edit that delivered it; with nothing delivered there is
  // nothing honest to write, which is the point.
  .refine((item) => item.status !== 'done' || item.note !== undefined, {
    message: 'A done item needs a note naming the edit that delivered it (e.g. "add_music ×3").',
    path: ['note'],
  });

const updatePlanSchema = z
  .object({
    items: z.array(planItemSchema).min(1).max(MODEL_PLAN_MAX_ITEMS),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool specs
//
// The spec builders these are written against now live in
// `domain-tools/tool-factories.ts`, so a domain family can own its tools without
// importing the registry it is composed into (P1.2).
// ---------------------------------------------------------------------------
// Read tools (PRD §8.3)
// ---------------------------------------------------------------------------

/**
 * The media bin as a count, for a reader that wants project state rather than asset ids.
 *
 * Names the recovery call in the same breath, so a run that DOES need the ids has one
 * obvious move and never has to guess that `list_assets` exists.
 */
function assetTally(assets: readonly ModelAsset[]): {
  readonly total: number;
  readonly byKind: Record<string, number>;
  readonly note: string;
} {
  const byKind: Record<string, number> = {};
  for (const asset of assets) byKind[asset.kind] = (byKind[asset.kind] ?? 0) + 1;
  return {
    total: assets.length,
    byKind,
    note: 'Asset ids are not listed here — call list_assets for them.',
  };
}

/** How many words are previewed before the summary defers to the real read. */
const TRANSCRIPT_PREVIEW_WORDS = 12;

/**
 * The transcript as a TALLY, for the same measured reason the bin is one.
 *
 * A captured run (`145ec3f3`) read `get_project_state` nine times; six of those
 * returned byte-identical payloads, and 19,219 of each payload's 21,000 characters
 * — **91%** — were the transcript. One read was consuming about a quarter of the
 * model's whole context window, for a 47-second video with 149 words. A ten-minute
 * podcast would not fit at all.
 *
 * `get_mapped_transcript` already returns the transcript, windowed, and returns it
 * as it plays AFTER the edit — which is the version anything downstream should be
 * reasoning about anyway. So this keeps the facts a reader of project state actually
 * needs (is there a transcript, how long is the speech, what is it about) and names
 * the call that returns the rest, exactly as {@link assetTally} does for the bin.
 */
function transcriptTally(transcript: readonly TranscriptWord[]): {
  readonly words: number;
  readonly startSeconds: number | null;
  readonly endSeconds: number | null;
  readonly preview: string;
  readonly note: string;
} {
  const first = transcript[0];
  const last = transcript[transcript.length - 1];
  const preview = transcript
    .slice(0, TRANSCRIPT_PREVIEW_WORDS)
    .map((word) => word.word)
    .join(' ');
  return {
    words: transcript.length,
    startSeconds: first?.start ?? null,
    endSeconds: last?.end ?? null,
    preview: transcript.length > TRANSCRIPT_PREVIEW_WORDS ? `${preview}…` : preview,
    note:
      transcript.length === 0
        ? 'This project has no transcript yet — call transcribe to create one.'
        : 'Words are not listed here — call get_mapped_transcript for the transcript as it plays after your edits.',
  };
}

// `list_assets` filters (all optional): narrow the bin to one media `kind` and/or a
// single `folderId`. Mirrors the Python `ListAssetsArgs` so the schema-parity guard
// stays green.

const readTools: ToolSpec[] = [
  readTool(
    {
      name: 'get_project_state',
      description:
        'The live project: settings, timeline, markers and memory. Read it here, ' +
        'not from the project file on disk. The media bin and the transcript come ' +
        'back as counts only — list_assets has the asset ids, get_mapped_transcript ' +
        'the words as they play after your edits. On a long project prefer ' +
        'get_timeline_summary or get_clips.',
    },
    noArgs,
    // The bin is summarised rather than listed, and the reason is measured. `list_assets`
    // returns the same array, and a run that calls both — which run `fc10301a` did, 35
    // seconds apart — pays for ~5,000 tokens of asset ids twice and files two evidence
    // handles for one fact, competing for the retained-handle budget. What this tool adds
    // over `list_assets` is everything ELSE: fps, resolution, the timeline, the
    // transcript, markers, project memory. The tally keeps the one bin fact a reader of
    // project state actually needs — how much material there is, and of what kind — and
    // names the call that returns the rest.
    (_args, ctx) => {
      const { assets, transcript, ...rest } = toModelProject(ctx.project);
      return {
        ...rest,
        assetSummary: assetTally(assets),
        transcriptSummary: transcriptTally(transcript),
      };
    },
  ),
  readTool(
    {
      name: 'recall_evidence',
      description:
        'Re-open something you already read this run. Every read is filed under a ' +
        'handle like [ev_3], shown beside it in the run so far; pass the handle to ' +
        'get the full result back — more than the preview there shows, at no cost, ' +
        'and unchanged since you read it. query narrows it to the parts matching ' +
        'any of its words. When a result says it was truncated at N characters, ' +
        'call again with offset N to read on.',
    },
    recallEvidenceSchema,
    // The store lives on the run's HostCallContext, not the ToolContext, so the agent
    // loop answers this call before the generic read path (see `runAgentCall`). This
    // body is the honest degraded answer for surfaces that have no store — never a lie
    // about what was recalled.
    () => ({ recalled: false, reason: 'No evidence store is attached to this run.' }),
  ),
  // -------------------------------------------------------------------------
  // Timeline mapping + verification (ADR 0076)
  //
  // These exist because the model used to do this arithmetic in its head. Asked
  // to caption an edited timeline, it would read the source transcript, reason
  // in prose about "source time minus segment source start plus segment timeline
  // start", and emit cue times from that. It is wrong the moment a clip has a
  // speed, a range is reused, a word straddles a cut, or the timeline changes
  // after the offsets were computed — and nothing detected it, because every
  // operation still returned success.
  //
  // So: the engine computes the mapping and the model reads it, and there are
  // tools that let a completion claim be checked instead of asserted.
  // -------------------------------------------------------------------------
  readTool(
    {
      name: 'load_skill',
      description:
        "Load a skill named in the skills manifest: an experienced editor's notes " +
        'on a kind of work. Load it before that work. Returns { name, description, ' +
        'tools, body }, or the valid names when the name is unknown.',
      capabilities: ['skills'],
      // E1: pins into the run's ordered, bounded skill ledger — see ToolSpec.serialOnly.
      serialOnly: true,
    },
    z.object({ name: z.string() }).strict(),
    (a, ctx) => {
      const skill = ctx.skills?.get(a.name);
      if (skill) return skill;
      return {
        error: `Unknown skill "${a.name}".`,
        available: [...(ctx.skills?.keys() ?? [])],
      };
    },
  ),
  readTool(
    {
      name: 'load_tools',
      // The cap is stated because the model cannot see the schema's bound and a call that
      // breaches it fails whole. Run `e8cb2636` opened by asking for more domains than
      // that, was refused "Too big: expected array to have <=4 items", and recovered with
      // two calls covering seven — so the cap restrained nothing and cost a call on the
      // very first turn, learning a number this sentence could have told it.
      description:
        'Load the specialised tools for a kind of work; they stay for the rest of the run. ' +
        'Call it before that work, in the same step as the reads that set it up. Up to 4 ' +
        'domains per call; make a second call for more. Domains — ' +
        DOMAIN_INDEX +
        '. Returns the tool names now loaded.',
      capabilities: ['skills'],
      // Pins into the run's tool ledger, so ordering is stateful — see load_skill above
      // and `ToolSpec.serialOnly`.
      serialOnly: true,
      // Progressive disclosure is a property of a TS orchestrator RUN: the ledger this
      // call writes to is `HostCallContext.loadedToolDomains`, which lives for the length
      // of one run and decides what the next request advertises. The Python sidecar has
      // no such ledger and does not assemble the request, and an external MCP client
      // brings its own agent and its own tool selection — so for both of them this call
      // would report having loaded something and change nothing. Registering a spec
      // neither surface can honour is the drift the parity tests exist to catch, so it
      // stays out of both. Deliberately NOT in `UI_INDEPENDENT_HOST_TOOLS`.
      hostUiOnly: true,
    },
    z
      .object({
        domains: z
          .array(z.enum(LOADABLE_DOMAINS as [string, ...string[]]))
          .min(1)
          .max(4, 'Load at most 4 domains per call — make a second call for the rest.'),
      })
      .strict(),
    // The pin itself happens in the orchestrator (it owns the run-scoped ledger, exactly
    // as it does for `load_skill`); this returns what the pin will make reachable.
    (a, ctx) => ({
      loaded: a.domains,
      tools: a.domains.flatMap((domain) => [
        ...domainMembers(domain as Exclude<ToolDomain, 'core'>),
      ]),
      skills: skillsForDomains(a.domains, ctx.skills?.values() ?? []),
    }),
  ),
  readTool(
    {
      name: 'update_plan',
      description:
        'Write your plan for this request and keep it current. Send the full list ' +
        'every call (an earlier item you leave out is kept as it was — an item ' +
        'leaves the plan only as done or blocked): one item per deliverable the ' +
        "request asks for, in the request's own terms and order. A section that " +
        'names several treatments is one item per treatment, so blocking one never ' +
        'hides the rest. Status is pending, in_progress, done or blocked. done ' +
        'needs a note naming the edit that delivered it (a part you skipped is not ' +
        'done); blocked needs a note saying why no tool can do it. Returns the ' +
        'counts and the next open item. Does not edit the timeline.',
      capabilities: ['planning'],
      // The plan is run-scoped state whose order matters (the last list wins), so two
      // calls in one turn must land in the order the model wrote them.
      serialOnly: true,
      // Same reason as `load_tools`: the plan lives in a TS orchestrator RUN — the
      // conductor holds it and decides from it whether a reply ends the run. The Python
      // sidecar runs no loop and an external MCP client brings its own agent, so for both
      // this call would record a plan nothing honours. Deliberately NOT in
      // `UI_INDEPENDENT_HOST_TOOLS` either.
      hostUiOnly: true,
    },
    updatePlanSchema,
    // Recording the plan happens in the orchestrator (it owns the run, as it does for
    // `load_tools`); this returns the validated list it records.
    (a) => ({ items: a.items }),
  ),
];

// ---------------------------------------------------------------------------
// Mutating tools (PRD §8.3) — every one returns typed, reversible operations
// ---------------------------------------------------------------------------

// The agent chooses only the real project asset. Word timestamps are produced
// by the trusted host's ASR provider and never accepted from the model.

// ---------------------------------------------------------------------------
// Action tools + not-yet-available tools
// ---------------------------------------------------------------------------

// Analysis tools mirror the Python Pydantic args in
// engine/python/.../ai_tools/registry.py (AnalyzeSilenceArgs / DetectScenesArgs)
// — same field names, all optional, so the schema-parity guard stays green.

/** Most sources one `get_frame { sources }` sheet shows (engine `MAX_SHEET_SOURCES`). */
export const GET_FRAME_MAX_SOURCES = 12;

/** The range of a `get_frame { shots }` sheet. Both ends optional: `{}` is the whole edit. */
const editShotsSchema = z
  .object({ start: seconds.optional(), end: seconds.optional() })
  .strict()
  .refine((range) => range.end === undefined || range.end > (range.start ?? 0), {
    message: 'shots: end must be greater than start.',
  });

const getFrameSchema = z
  .object({
    // Timeline time, not source time: the model reasons about the edit, and every other
    // timing tool in this registry is timeline-relative too.
    timeSeconds: seconds
      .optional()
      .describe('A moment of the EDIT, in timeline seconds. Omit when you pass assetId.'),
    // A source file as shot — the whole uncropped frame, before it is placed or cropped.
    // Run `6cb12e30` could only see clips through the timeline (after placing them, through
    // their crop), put 26 of them on a blind centre crop, and re-cropped the passenger shot
    // the wrong way because the passenger sat in the part of the 16:9 frame it never saw.
    assetId: z
      .string()
      .min(1)
      .optional()
      .describe('Look at this media file as shot instead of the edit. Omit timeSeconds.'),
    sourceSeconds: seconds
      .optional()
      .describe('With assetId: the moment in the SOURCE file (default its start).'),
    // Many sources as shot on ONE labelled sheet. Run `d8d2e445` was told to look at every
    // clip before cutting, had 20 sources, looked at 3 (one picture per call) and put 29
    // clips on blind centre crops. The engine tiles each source view into one grid
    // (`render/source_sheet.py`), numbered in this order.
    sources: z
      .array(
        z
          .object({
            assetId: z.string().min(1),
            sourceSeconds: seconds
              .optional()
              .describe('The moment in this source (default: its middle).'),
          })
          .strict(),
      )
      .min(1)
      .max(GET_FRAME_MAX_SOURCES)
      .optional()
      .describe(
        `Up to ${String(GET_FRAME_MAX_SOURCES)} media files as shot, tiled into ONE ` +
          'labelled image (tile 1 = the first entry). Omit timeSeconds and assetId.',
      ),
    // The cut itself, shot by shot. Two runs on 2026-12-24 delivered cuts nobody had looked
    // through ("I haven't watched the cut through"), because a timeline look was one frame per
    // call. The model names a range, never the moments: which picture is on screen when is
    // the timeline's to know (`domain-tools/picture-layers.ts#pictureChanges`).
    shots: editShotsSchema
      .optional()
      .describe(
        'The EDIT shot by shot on numbered sheets, in timeline seconds. {} is the whole edit.',
      ),
    times: z
      .array(seconds)
      .min(1)
      .max(EDIT_SHEET_MAX_TILES)
      .optional()
      .describe(
        `Up to ${String(EDIT_SHEET_MAX_TILES)} moments of the EDIT you name, on one numbered sheet.`,
      ),
    // Small default (see the engine's DEFAULT_MAX_DIMENSION): an image costs input
    // tokens in proportion to its pixels, and most framing/legibility questions are
    // answered at 512px. Raised only when the question is genuinely about fine detail.
    maxDimension: numeric(z.number().int().min(128).max(1280)).optional(),
    // Captions are burned in by default — soft captions are invisible in a still, and
    // "do the captions look right?" is the most common reason to look at one.
    burnCaptions: boolean().optional(),
  })
  .strict()
  // Top-level exclusivity is enforced here rather than as a schema `oneOf`, which the
  // Anthropic API refuses under `input_schema` (see `tool-input-contract.ts#mapTimeParameters`);
  // the field descriptions carry the rule to the model.
  .refine(
    (a) =>
      [a.timeSeconds, a.shots, a.times, a.assetId, a.sources].filter((value) => value !== undefined)
        .length === 1,
    {
      message:
        'get_frame takes timeSeconds (a moment of the edit), shots (the edit shot by shot), ' +
        'times (moments of the edit on one sheet), assetId (a source file as shot) ' +
        'or sources (several source files on one sheet), exactly one of them.',
    },
  )
  .refine((a) => a.sourceSeconds === undefined || a.assetId !== undefined, {
    message: 'sourceSeconds is a time in a source file, so it needs assetId.',
  });
const sessionContextSchema = z.object({}).strict();
const analysisTools: ToolSpec[] = [
  analysisTool(
    {
      name: 'get_frame',
      description:
        'Look at the picture. The edit is rendered by the export engine, so what ' +
        'you see is what will be delivered. With timeSeconds: one frame of the ' +
        'timeline, to check one change — caption placement and legibility, framing ' +
        'after a punch-in or reframe, a text overlay against the footage, a grade. ' +
        'With shots: the cut on numbered sheets, a tile for every picture the ' +
        'viewer sees plus the first and last frame, for looking through a piece ' +
        'before you hand it over; { shots: {} } is the whole edit, ' +
        '{ shots: { start, end } } a stretch of it. One call shows up to 34 shots; ' +
        'the result names the clip on each tile and any shots left out. With times: up to 12 ' +
        'moments you name on one sheet, to compare them. With assetId (and ' +
        'sourceSeconds): a media file as shot, whole and uncropped — look before you ' +
        'choose a shot or set a crop. With sources: [{ assetId, sourceSeconds? }] ' +
        '(up to 12): one numbered sheet of sources as shot, for surveying footage or ' +
        'choosing between takes. Follow a sheet with a single look at a tile that ' +
        'needs detail.',
      capabilities: ['vision'],
    },
    getFrameSchema,
  ),
  analysisTool(
    {
      name: 'session_context',
      description:
        'What is already known about this project and editor: the media bin digest, ' +
        'what happened last session, the edits they accepted and the ones they ' +
        'rejected (do not repeat those), and their working style across projects. ' +
        'Read it at the start of a session. A remembered decision answers only the ' +
        'question asked then, with the tools of that day; the current request ' +
        'outranks it.',
    },
    sessionContextSchema,
  ),
];

/**
 * `ask_user` (P12) — the model's own question, in its own words.
 *
 * Nothing here is a fixed prompt: the model supplies the `question` and, when a choice
 * makes sense, its own `options`. The orchestration carries whatever it authors, so
 * situations nobody enumerated in advance ("this footage has no faces to track — what do
 * you want instead?") work the same as the ones we did. Omit `options` for a genuinely
 * open question and the editor types a free-text answer.
 *
 * Bounds are for the UI, not the vocabulary: a question long enough to scroll or a list
 * of ten choices is a worse question, not a richer one.
 */
const askOptionSchema = z
  .object({
    label: z.string().min(1).max(80),
    /** One line on what picking this means — shown under the label. */
    description: z.string().max(240).optional(),
  })
  .strict();

const askUserSchema = z
  .object({
    question: z.string().min(1).max(600),
    options: z.array(askOptionSchema).min(2).max(5).optional(),
  })
  .strict();

const askTools: ToolSpec[] = [
  askTool(
    {
      name: 'ask_user',
      description:
        'Ask the editor a question and wait for the answer, when only they can ' +
        'settle it: the request is ambiguous, what they want cannot be done and you ' +
        'are offering alternatives, or it turns on taste or on what they know about ' +
        'the footage. Write the question and, when it is a choice, 2–5 concrete ' +
        'options (a short label each, plus a description when the consequence is ' +
        'not obvious); leave options out to invite a typed answer. The run pauses, ' +
        'the options are shown as choices, and their answer comes back as the ' +
        'result. This is the only way to ask: a question written in your reply ' +
        'cannot be answered. Does not edit the timeline.',
    },
    askUserSchema,
  ),
];

/** Tool registry mirroring PRD §8.3. */
/**
 * The public manifest: one list, composed from the domain modules that own the specs.
 *
 * Order is organisational only. `toolDescriptors` sorts by name before serialising
 * — an explicit prompt-cache invariant — so nothing here can reach a provider.
 *
 * What remains declared in *this* file is the agent's session surface rather than
 * a domain: reading project state, re-opening an evidence handle, loading a skill,
 * grabbing a frame, and asking the human a question. Those are how a run works,
 * not what it edits, and there is no editing domain that owns them.
 */
export const TOOL_REGISTRY: readonly ToolSpec[] = [
  ...readTools,
  ...analysisTools,
  ...askTools,
  ...TIMELINE_TOOLS,
  ...MEDIA_TOOLS,
  ...MOTION_TOOLS,
  ...COLOR_TOOLS,
  ...SOLVED_COLOR_TOOLS,
  ...TRACKING_MASK_TOOLS,
  ...MASKING_TOOLS,
  ...AUDIO_TOOLS,
  ...CAPTION_TOOLS,
  ...GRAPHICS_TOOLS,
  ...ELEMENT_TOOLS,
  ...PROJECT_TOOLS,
  ...VERIFICATION_TOOLS,
  // Resolver-gated professional intent, one module per domain.
  PROFESSIONAL_EDIT_TOOL,
  PROFESSIONAL_MOTION_TOOL,
  PROFESSIONAL_COLOR_TOOL,
  PROFESSIONAL_TRACKING_MASK_TOOL,
  PROFESSIONAL_AUTOMATIC_TRACKING_TOOL,
  PROFESSIONAL_DETECT_SUBJECTS_TOOL,
  PROFESSIONAL_AUDIO_TOOL,
];

/** Look up a tool spec by name. */
export const getTool = (name: string): ToolSpec | undefined => {
  const tool = TOOL_REGISTRY.find((t) => t.name === name);
  if (!tool) log.warn('getTool → lookup missed', { name });
  return tool;
};

/**
 * May this call run concurrently with its neighbours in the same turn (E1,
 * plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md)?
 *
 * Safe by default only for `read`/`analysis` kinds — the two that never produce
 * operations, never advance the turn's speculative working copy, and whose per-run
 * memos (`readCache`/`hostCache`) are keyed per call and consulted before dispatch.
 * `mutate`/`action`/`ask`/`unavailable` are never safe: mutations thread the working
 * copy call-to-call, actions have host side effects, and an ask blocks on a human.
 * A per-tool {@link ToolSpec.serialOnly} opts a stateful read back out.
 *
 * `args` is validated against the tool's schema here; a parse failure — or anything
 * else this predicate throws — conservatively means **not** safe (the call still runs,
 * just serially, and fails its own card through the normal path).
 */
export function concurrencySafe(tool: ToolSpec, args: unknown): boolean {
  try {
    if (tool.serialOnly === true) return false;
    if (tool.kind !== 'read' && tool.kind !== 'analysis') return false;
    tool.parse(args);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tool descriptors (name + JSON Schema) advertised to a provider.
 *
 * Each entry is built through {@link withToolInputContract} — the same immutable,
 * per-tool wrapper `selectTools`/`selectAutonomousTools` (`tool-scope.ts`) apply — so a
 * provider always sees the relational/semantic schema tightening (e.g. `map_time`'s
 * one-domain description, the `add_keyframes` property enum, `add_transition`'s
 * `discover_transitions` wording) instead of the raw registry entry. `TOOL_REGISTRY`
 * itself is never mutated; wrapping happens fresh on every call.
 *
 * What only a validator reads is then dropped and the font list is said once
 * (`tool-advertisement.ts`). Only providers see that step: the MCP server and the Python
 * mirror build from the contract itself.
 *
 * Sorted by name — a deterministic byte order, not `localeCompare` (locale-dependent) —
 * so the serialized tool block is byte-identical across turns, runs, and registry
 * insertion-order refactors. Prompt-cache stability is an explicit invariant (E3.3,
 * plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md): the tool array is part of the
 * provider's cache-key prefix, and an order change silently voids every cached prefix.
 */
export const toolDescriptors = (
  filter?: (tool: ToolSpec) => boolean,
): { name: string; description: string; parameters: ToolParameterSchema }[] =>
  shareFontList(
    TOOL_REGISTRY.filter((t) => t.available && (filter ? filter(t) : true))
      .map(withToolInputContract)
      .map((t) => ({
        name: t.name,
        description: t.description,
        parameters: advertisedParameters(t.parameters),
      }))
      // Tool names are unique (registry shape test), so a two-way comparison suffices.
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  );
