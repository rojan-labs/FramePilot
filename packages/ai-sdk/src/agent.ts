/**
 * @framepilot/ai-sdk/agent — types for full agent mode (PRD §7.4, Phase 7).
 *
 * Agent mode runs a multi-step autonomous edit: the model plans, calls tools, and
 * the orchestrator turns each tool call into a validated, reversible patch applied
 * to a *working copy* of the project. The loop logs every action and stops when the
 * model is done (no more tool calls), when it stops making progress, or at a step
 * cap. The result is reviewable — it is NOT auto-applied to the user's project: the
 * human approves the combined patch (AGENTS.md invariant 4), and because that patch
 * is a single reversible {@link Patch}, applying it is one-click-revertible.
 *
 * The loop itself lives on the {@link Orchestrator} (the sole patch assembler);
 * this module only defines the data it returns.
 */
import type { Patch } from '@framepilot/editor-core';
import type { PatchCommitLedger } from './kernel/commit-ledger.js';
import type { EditResult } from './assemble.js';
import type { CritiqueReport, RenderValidationInput } from './critic.js';
import type { TargetPlatform } from './context-builder.js';
import type { AnalysisCaps } from './kernel/cost/analysis-caps.js';
import type { DeliverableLength } from './kernel/command-classifier.js';
import type { ModelPlanItem, ModelPlanRecord } from './kernel/model-plan.js';

/** One turn of the agent loop. */
export interface AgentStep {
  /** 1-based step index. */
  readonly index: number;
  /** The model's rationale text for this turn (WHY). */
  readonly rationale: string;
  /** Names of the tools the model invoked this turn. */
  readonly toolCalls: readonly string[];
  /** The validated patch this step produced, if it edited the timeline. */
  readonly patch?: Patch;
  /** True when the step advanced the working timeline (a valid, novel edit). */
  readonly applied: boolean;
  /** Human-readable note (e.g. why a step was skipped or rejected). */
  readonly note: string;
}

/** The reviewable result of an agent run. */
export interface AgentRun {
  /** The goal the agent worked toward (the user's request). */
  readonly goal: string;
  /**
   * The up-front numbered plan the agent committed to before acting (R3 C4), when
   * `planFirst` is enabled. Present for legibility; the loop still validates every
   * step independently. Absent when planning was not requested.
   */
  readonly plan?: readonly string[];
  /** Every turn the agent took, in order (the run's record). */
  readonly steps: readonly AgentStep[];
  /**
   * The combined, validated edit: all applied operations bundled into one patch,
   * diffed against the original timeline. Apply this to commit the whole run; a
   * single Undo reverts it. May be an empty (no-op) patch if nothing was applied.
   */
  readonly result: EditResult;
  /** The agent's self-check over the resulting project (PRD §8.6). */
  readonly critique: CritiqueReport;
  /** Flat, human-readable log of every action taken. */
  readonly log: readonly string[];
}

/**
 * What a run is being asked to do, read by the model that routed the message
 * (`kernel/command-classifier.ts`) rather than by patterns over its text.
 */
export interface RequestReading {
  /**
   * The request the run works toward: the message itself, or — when it only asks to carry
   * on ("load the tools and complete the task") — the earlier request that states the work.
   */
  readonly objectiveText: string;
  /** The finished length that request states, with the words that state it. */
  readonly deliverableLength?: DeliverableLength;
  /**
   * When the message CONTINUES an earlier request (the reader's grounded `continues`), the
   * plan the last run on that request ended with, items as they were (AL5, #149). The run
   * starts with it as its own plan: the briefing shows it, and the run keeps going while an
   * item is open. Absent for a new request — a new request never inherits a plan.
   */
  readonly continuedPlan?: readonly ModelPlanItem[];
}

/** What a resumed run carries over from the run it continues; see {@link AgentOptions.resume}. */
export interface ResumeCheckpoint {
  readonly log: readonly string[];
  readonly stepsCompleted: number;
  /** Canonical causal ledger captured with the checkpoint. Read with `parseWorkingState`. */
  readonly working?: unknown;
  /**
   * The model's plan captured with the checkpoint (`CheckpointEvent.modelPlan`), so the
   * resumed run carries on with its own list. Read with `parseModelPlan`; anything it cannot
   * read is dropped and the run plans again.
   */
  readonly modelPlan?: unknown;
}

/** Options controlling an agent run. */
export interface AgentOptions {
  /**
   * Hard cap on model turns (safety backstop). Defaults to 30 — sized for a
   * movie/documentary-length plan (many scenes, multiple analysis passes), not just a
   * single short-form ask.
   */
  readonly maxSteps?: number;
  /**
   * Blast-radius bound: max mutating operations a single turn may contribute before
   * the turn is rejected as too large (R3 C1). Defaults to 100.
   */
  readonly maxOpsPerTurn?: number;
  /**
   * Blast-radius bound: max cumulative operations across the whole run before the
   * loop stops with a diagnostic (R3 C1). Defaults to 800.
   */
  readonly maxOpsPerRun?: number;
  /**
   * Cost bound on the run in USD; the run stops at a turn boundary once its metered
   * spend reaches it and reports what it applied. Defaults to
   * `DEFAULT_MAX_RUN_USD` (`kernel/conductor.ts`). Never trips on an unpriced provider.
   */
  readonly maxUsd?: number;
  /**
   * Wall-clock bound on the run in minutes, checked at turn boundaries. Defaults to
   * `DEFAULT_MAX_RUN_MINUTES`. A host that needs a hard mid-turn stop still uses the
   * abort signal; this is the bound the editor is told about before the run starts.
   */
  readonly maxMinutes?: number;
  /**
   * Whether to grant one bounded Critic-driven repair pass after the run when fixable
   * findings remain (R3 C3). Still human-approved; never auto-applies. Defaults to true.
   */
  readonly autoRepair?: boolean;
  /**
   * Whether the agent drafts an up-front numbered plan before acting (R3 C4). The plan
   * is surfaced on {@link AgentRun.plan} and threaded into the loop's context. Defaults
   * to false (opt-in; costs one extra model call).
   */
  readonly planFirst?: boolean;
  /**
   * Plan-approval gate (P11.3): when `planFirst` drafts a HIGH-BLAST-RADIUS plan
   * (more than `PLAN_APPROVAL_STEP_THRESHOLD` steps — see `kernel/conductor.ts`), pause
   * before the first turn and require the creator's approve/cancel decision instead of
   * running straight through. A plain, serialisable boolean — the DECISION to gate is
   * part of the run's config, but the live approve/cancel resolution mechanism is a
   * separate, non-serialisable {@link AgentRunControls.planApproval} passed alongside
   * (never part of this options object — see `run-controls.ts`). Defaults to false
   * (unchanged behavior unless a host opts in and also wires the resolver).
   */
  readonly requirePlanApproval?: boolean;
  /** Target output duration the Critic checks against (e.g. 45s). */
  readonly durationTargetSeconds?: number;
  /**
   * The request as `streamAuto`'s command reader understood it. Set by the orchestrator,
   * never by a host: the run's objective, its acceptance criteria and the Critic's
   * duration check all read from it, so they are one reading of one request. Absent on
   * entry points that skip the reader (`streamAgent` called directly), which fall back to
   * the message as typed and state no length criterion — see {@link RequestReading}.
   */
  readonly requestReading?: RequestReading;
  /** Target platform, threaded into the Critic's export-settings check. */
  readonly targetPlatform?: TargetPlatform;
  /** Results of an auto preview render's validation, fed to the Critic. */
  readonly render?: RenderValidationInput;
  /**
   * Resume an interrupted run (R3 C2) from the persisted {@link CheckpointEvent} of a
   * cancelled one: its run history, how many turns had completed, its task memory and plan.
   *
   * The edits are NOT here. Every turn commits as it lands (ADR 0122), so the project the
   * run is given already holds them, minus any the editor undid since. Replaying them
   * applied each one twice (#151).
   */
  readonly resume?: ResumeCheckpoint;
  /**
   * The plans earlier runs in this conversation ended with, one per request
   * (`modelPlanRecordsFromEvents` over the conversation log). Read ONLY by `streamAuto`, and
   * only when the reader says the message continues an earlier request: the record for that
   * request becomes {@link RequestReading.continuedPlan}. Any other message ignores them.
   */
  readonly priorPlans?: readonly ModelPlanRecord[];
  /**
   * The PREVIOUS run's persisted causal ledger, for the same conversation and project
   * (context-management P5.1).
   *
   * Distinct from {@link AgentOptions.resume}, which is a within-run crash checkpoint that
   * rebuilds a project from the ops it already applied. This is the other boundary: a new
   * request, in the same session, that should not have to re-learn the footage. The host
   * supplies the last run's `RunSnapshot.workingState`; the Conductor filters it through
   * `carryForwardWorkingState`, which carries only `revision_independent` facts and
   * committed decisions and drops everything that belonged to the run that made it.
   *
   * `unknown` on purpose: it comes off disk and is validated by `parseWorkingState`, which
   * returns `null` rather than throwing for anything it cannot understand. A host that
   * hands over rubbish costs the run its inherited facts, never its correctness.
   */
  readonly carriedForward?: unknown;
  /**
   * Per-run analysis budget overrides (plan B5.4): caps on frames extracted, ffmpeg
   * seconds, and transcription minutes the run may spend on host analysis. A partial
   * override merges over {@link DEFAULT_ANALYSIS_CAPS}; omit to use the defaults.
   */
  readonly analysisCaps?: Partial<AnalysisCaps>;
  /**
   * Diminishing-returns stop tuning (E4, plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md).
   * After `turns` consecutive turns that each produced fewer than `minOutputTokens`
   * output tokens AND applied no edit, the run stops with an honest "converged"
   * notice (distinct from the stall notice — this is "nothing more to add", not
   * "spinning"). Turns whose provider reports no usage never count toward the streak —
   * without a token delta there is nothing to prove diminishing returns with.
   * Defaults: `DIMINISHING_RETURNS_TURNS` / `DIMINISHING_RETURNS_MIN_OUTPUT_TOKENS`
   * (`kernel/conductor.ts`).
   */
  readonly diminishingReturns?: {
    readonly turns?: number;
    readonly minOutputTokens?: number;
  };
  /**
   * Where the HOST records what it actually did with each proposed patch
   * (`kernel/commit-ledger.ts`).
   *
   * Local validation is the last word only where there is nothing else to consult. On
   * desktop the host re-checks every patch against the authoritative project and can refuse
   * it — wrong project open, revision moved, media not on disk — and it used to stamp that
   * verdict onto the outgoing event for the UI and tell the run nothing. A captured run
   * therefore recorded `succeeded` for two edits the project never received, and its own
   * briefing then listed them under "ALREADY APPLIED — do not repeat".
   *
   * Optional, and deliberately non-serialisable: a surface with no host arbiter (the browser
   * build, MCP, the tests) passes none and behaves exactly as before.
   */
  readonly commitLedger?: PatchCommitLedger;
}

/** The result of a standalone review/critic pass (PRD §8.6). */
export interface ReviewResult {
  /** A human-readable headline + per-check summary. */
  readonly text: string;
  /** The structured report the UI renders. */
  readonly report: CritiqueReport;
}
