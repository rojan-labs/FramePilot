/**
 * @framepilot/ai-sdk/tool-context — the read-only context a tool runs against.
 *
 * Tools never reach outside this object: read tools read from it, mutating tools
 * resolve clip/track ids against `project.timeline` to build operations. Keeping
 * it small and explicit is part of the agent sandbox (PRD §18.2) — a tool cannot
 * touch the filesystem, the network, or any state not handed to it here.
 */
import type { Seconds } from '@framepilot/shared-types';
import type { Project } from '@framepilot/timeline-schema';

import type { LedgerSnapshot } from './ledger.js';
import type { Skill } from './skills.js';
import type { EditorInteractionContext } from './editor-context/interaction-context.js';
import type { ColorEvidenceReader } from './color-evidence.js';
import type { ScreenReading } from './domain-tools/color-check.js';

export interface ToolContext {
  readonly project: Project;
  /** Current host authority revision used to reject project-only stale interaction snapshots. */
  readonly projectRevision?: number;
  /**
   * Which turn of this conversation is running, counting the user's messages.
   *
   * Memory writes date themselves with it, so a preference can be given a TTL in
   * turns rather than in wall-clock time — "punchier than that" should not outlive
   * the cut it was said about, and turns are the only clock a conversation has.
   */
  readonly turn?: number;
  /** The user's current time selection, if any. */
  readonly selection?: { readonly start: Seconds; readonly end: Seconds };
  /** Authoritative live editor state captured for this turn; tools must not infer around it. */
  readonly interaction?: EditorInteractionContext;
  /** Run-scoped host evidence; exposed only to host-only domain tools, never serialized. */
  readonly evidence?: ColorEvidenceReader;
  /**
   * What the clips a solved colour tool works on measure as they are drawn now, by clip id
   * (`domain-tools/solved-color.ts#readColorOnScreen`). A clip nothing could render is absent.
   */
  readonly colorOnScreen?: ReadonlyMap<string, ScreenReading>;
  /**
   * The run's shot ledger (ADR 0175) — the same snapshot the context builder renders clip
   * rows from, handed to the tools so a result can carry the facts the row summarised.
   *
   * Optional and nullable throughout: perception is an optimization, so a tool must answer
   * from geometry alone when no ledger reached the run (no brain, no coverage yet, a host
   * that does not fetch one). Absent is "not measured", never "measured as normal".
   */
  readonly ledger?: LedgerSnapshot | null;
  /**
   * The skills available to `load_skill` (ADR 0057) — the only sanctioned way a
   * tool sees skill bodies. Still in-memory data handed to the tool: the sandbox
   * contract (no filesystem, no network) is unchanged.
   */
  readonly skills?: ReadonlyMap<string, Skill>;
  /**
   * The host ships the whole sticker library (the desktop installer's packaged set, plan/elements
   * EL6b), so `search_elements` offers every sticker, not only the curated ones every build has.
   */
  readonly packagedStickers?: boolean;
  /**
   * `false` where the host cannot copy a sticker into the project — the MCP server has no
   * materialiser (plan/elements 07 §7) — so `search_elements` offers shapes only and says why,
   * rather than ids no call there can use. Absent means it can.
   */
  readonly placesStickers?: boolean;
  /**
   * The numbers the editor's CURRENT request binds to a size or position — a unit (`20%`,
   * `200px`) or a shape word (`width 0.5`, `20 from the left`) attached to each
   * (`masking/geometry-provenance.ts#geometryNumbersIn`, AM1.6). Numbers from earlier messages,
   * or ones that merely appear ("20 seconds"), are not here.
   *
   * A mask's geometry may come from numbers the editor typed, and only from those: `create_mask`
   * refuses a `userShape` whose numbers are not here, which is what stops "the editor gave
   * numbers" from becoming a side door for coordinates the model made up.
   */
  readonly userNumbers?: readonly number[];
  /**
   * Candidate ids the editor's own messages contain — how the sidebar picker's choice arrives.
   *
   * `find_mask_targets` marks every candidate it could not decide between as pick-required,
   * and `create_mask` accepts such an id only when it is here. "Resolve the target or ask,
   * never guess" is thereby a property of the tool rather than of the model's restraint.
   */
  readonly userPickedCandidateIds?: readonly string[];
}
