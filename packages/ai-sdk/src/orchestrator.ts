/**
 * @framepilot/ai-sdk/orchestrator — AI orchestrator (PRD §8.2).
 *
 * The orchestrator is the ONLY component that turns a model's tool calls into a
 * timeline {@link Patch}. It builds context, asks the provider for tool calls,
 * validates each call's args against the tool's schema, runs the tool handler to
 * get typed {@link Operation}s, assembles a reviewable patch, validates it
 * (PRD §8.5), and computes a before/after diff. The model never produces a raw
 * mutation — this is where AGENTS.md invariant 5 is enforced.
 *
 * Modes implemented here: chat, plan, edit, autocomplete (plan/PLAN.md §4.2) and —
 * Phase 7 — the multi-step `agent` loop and the `review` critic pass.
 */
import { plainPlanLabel } from './plan-label.js';
import {
  DEFAULT_SILENCE_CUT,
  SilenceRangesPayloadSchema,
  noCutsNote,
  silenceCutOps,
  describeSilenceSkips,
} from './silence-cut.js';
import {
  type AnyOperation,
  type ValidationIssue,
  applyProjectPatch,
  distinctAssetNames,
  isElementAsset,
  pictureEndSeconds,
  pictureOccupancySignature,
  projectChanged,
} from '@framepilot/editor-core';
import { createLogger } from '@framepilot/shared-types';
import {
  DEFAULT_DUCK_DB,
  MusicAssetPayloadSchema,
  buildAddMusicOps,
  musicDuckEmptyTrackNote,
  musicDuckRefusalKey,
  musicDuckSidechainIssue,
} from './music-placement.js';
import { StockAssetPayloadSchema, stockOpsFromPayload } from './stock-placement.js';
import {
  StickerAssetPayloadSchema,
  stickerOpsFromCall,
  type StickerCallArgs,
} from './sticker-placement.js';
import {
  AUTOMATIC_TRACKING_TOOL_NAME,
  AutomaticTrackingMeasurementSchema,
  automaticTrackingOpsFromMeasurement,
} from './domain-tools/automatic-tracking.js';
import { clipCandidates } from './domain-tools/clip-candidates.js';
import { cutColorTable, isCutColorReading } from './domain-tools/cut-color.js';
import {
  type LandedGrades,
  checkColorSolve,
  colorSolveNote,
  readColorOnScreen,
} from './domain-tools/solved-color.js';
import { magnificationNote } from './domain-tools/magnification-note.js';
import type { NoteReader } from './clip-id-list.js';
import { sourceSheetReading, type SheetTileFact } from './source-sheet.js';
import { emphasisCoverageNote, trackStyleNote } from './caption-style-facts.js';
import { spokenFillerNote } from './filler-words.js';
import { fontCoverageNote } from './font-coverage.js';
import { lockupLineNote, lockupShapeNote, outlineNote } from './lockup-lines.js';
import { keepTogetherNote } from './domain-tools/captions.js';
import { transitionsNote } from './domain-tools/transition-planning.js';
import { tracksCoveredByPictureInFront } from './domain-tools/picture-layers.js';
import {
  TranscriptWordSchema,
  type Asset,
  type CaptionStyle,
  type Clip,
  type Folder,
  type Project,
  type Track,
} from '@framepilot/timeline-schema';
import type { AgentOptions, AgentRun, AgentStep, RequestReading, ReviewResult } from './agent.js';
import { statedDuration } from './acceptance.js';
import { referenceDirectives, shotLengthTolerance } from './references/directives.js';
import { referenceImagesBlock } from './references/images.js';
import { type EditResult, assembleEdit, describeValidationIssue } from './assemble.js';
import {
  TOOL_CONCURRENCY_ENV,
  mapBounded,
  partitionConcurrencyBatches,
  resolveToolConcurrency,
} from './concurrency.js';
import {
  PROJECT_HEADER_LABEL,
  type AssembledSection,
  type ContextInput,
  assembleContext,
  buildContext,
  estimateTokens,
} from './context-builder.js';
import {
  type CritiqueOptions,
  type MeasuredSubject,
  type CritiqueReport,
  critique,
  repairTrailingSoundOverrun,
  standingFindings,
  timelineDuration,
  reconcileInheritedFailures,
} from './critic.js';
import { describeOperation, describeToolCall } from './describe.js';
import {
  type AiEvent,
  type AskOption,
  type PlanStep,
  type RunStatus,
  type ToolResultImage,
  type ToolStatus,
  type TurnEmitter,
  type TurnRef,
  turnKeyOf,
  createTurnEmitter,
  isTerminalStatus,
} from './events.js';
import {
  type CommandClassification,
  type EarlierRequest,
  FALLBACK_CLASSIFICATION,
  buildClassifierMessages,
  earlierRequestsFrom,
  parseClassification,
  projectHeaderOf,
} from './kernel/command-classifier.js';
import type { Command } from './kernel/commands.js';
import type {
  AgentTurnResult,
  AwaitApprovalEffect,
  CallEdit,
  ConductorResult,
  ConductorState,
  DescribedAction,
  DraftPlanEffect,
  FinalizeEffect,
  ResumeEffect,
  RunTurnEffect,
  RunVerifyEffect,
} from './kernel/conductor.js';
import {
  type ToolDomain,
  domainsForSkill,
  DOMAIN_INDEX,
  domainIndexFor,
  everyDomainLoaded,
  domainMembers,
  initialToolDomains,
  toolDomain,
  toolIsAdvertised,
} from './tool-domains.js';
import {
  AGENT_MAX_OPS_PER_RUN,
  AGENT_MAX_OPS_PER_TURN,
  DIMINISHING_RETURNS_MIN_OUTPUT_TOKENS,
  DIMINISHING_RETURNS_TURNS,
  PLAN_STEP_HEADROOM,
  STALL_CONFIRM_TURNS,
  maxWallMsFor,
  type RepairOutcome,
  runObjectiveText,
  type TurnCallFact,
  turnLearnedSomethingNew,
} from './kernel/conductor.js';
import { type AnalysisBudget, createAnalysisBudget } from './kernel/cost/analysis-caps.js';
import { estimateUsd, runPricingFor } from './kernel/cost/cost-meter.js';
import type { TierPrice } from './kernel/cost/cost-meter.js';
import { toolRole } from './kernel/stage-policy.js';
import { musicMapReading, parseMusicMap, type BeatWindow } from './music-map.js';
import { beatNote } from './kernel/beat-note.js';
import { currentPlacement, placementNote, unchangedNote } from './kernel/placement-note.js';
import { gradeNote } from './kernel/grade-note.js';
import { replaceNote } from './kernel/replace-note.js';
import { backgroundNote } from './kernel/background-note.js';
import { sourceShotNote } from './kernel/source-shot-note.js';
import { soundNote } from './kernel/sound-note.js';
import {
  gradeParamWords,
  TREATMENT_SEPARATOR,
  trackBracket,
  treatmentSummary,
} from './clip-treatments.js';
import { verificationNote } from './kernel/verification-note.js';
import { heardWordsNote } from './heard-speech.js';
import { quotedSpeechNote } from './quoted-speech.js';
import { classifyTool } from './tool-classification.js';
import { buildStateBriefing, distil } from './kernel/briefing.js';
import {
  MODEL_PLAN_OVERFLOW_REFUSAL,
  type ModelPlanItem,
  describeToolDomains,
  mergeModelPlan,
  modelPlanEcho,
  modelPlanObjectiveKey,
  modelPlanSteps,
  nextOpenItem,
  planForContinuation,
  planItemLabel,
  unloadedDomainsForBlocked,
} from './kernel/model-plan.js';
import { createNarrationFilter } from './kernel/narration.js';
import { withResolvedAssetId } from './catalogue-asset-id.js';
import { describeUnrecovered, ensureContextInvariants } from './kernel/context/invariants.js';
import { EvidenceStore, evidenceScopeFor, type EvidenceEntry } from './kernel/evidence-store.js';
import {
  RunHistory,
  historyBudget,
  type HistoryCompaction,
  type TurnPicture,
} from './kernel/run-history.js';
import { PromptCacheRefresher } from './kernel/prompt-cache-refresh.js';
import { cacheRefreshRequest } from './providers/cache-refresh.js';
import { repaintedWindows } from './kernel/picture-windows.js';
import { hostRefusalFor, type HostPatchRefusal } from './kernel/commit-ledger.js';
import { PlacedClipNames, editTargets } from './kernel/edit-targets.js';
import { recordHostRefusal } from './kernel/working-state.js';
import type { CutLooks, RunStage, RunWorkingState } from './kernel/working-state.js';
import { type ConductorHandlers, runAgentGraph } from './kernel/agent-graph.js';
import {
  type EffectRuntime,
  type EffectRuntimeObserver,
  type StructuredEffectExecutor,
  createEffectRuntime,
} from './kernel/effect-runtime.js';
import { EditorRunLifecycleProjector } from './kernel/editor-run-projection.js';
import type { EditorRunStageEvent } from './kernel/editor-run-lifecycle.js';
import { type ModelTier } from './kernel/proposers/types.js';
import { type RunRecording, createRecordingEffectRuntime } from './kernel/replay/replay.js';
import type { TemporalEvidenceAcquirer } from './temporal-evidence-client.js';
import {
  authoredBlackFrames,
  describePartialTemporalReview,
  PARTIAL_REVIEW_PREFIX,
  planTemporalEvidenceForEdit,
  reviewTemporalEvidence,
  type TemporalEvidenceRequest,
  type TemporalReviewReport,
} from './temporal-review.js';
import type { ProjectVisionFrameAcquirer } from './vision-evidence-client.js';
import { planVisionObjectivesForEdit } from './vision-objective-planner.js';
import {
  reviewVisionObjectives,
  type VisionJudge,
  type VisionMediaEgressConsent,
  type VisionReviewerIdentity,
} from './vision-review.js';
import { cutCoverage, shotsShownAt } from './cut-coverage.js';
import { type ProjectNames, projectNames } from './names.js';
import {
  AGENT_PLAN_DRAFT_INSTRUCTION,
  PLAN_MODE_INSTRUCTION,
  questionModeInstruction,
  framesBlock,
  agentModeInstruction,
  agentPlanBlock,
  PROJECT_IS_IN_THE_HISTORY,
  agentSteeringBlock,
  repairPassInstruction,
} from './prompts.js';
import type {
  AiCompletionRequest,
  AiImage,
  AiMessage,
  AiProvider,
  AiResponse,
  ProviderChunk,
  ToolCall,
} from './providers/types.js';
import {
  cachesPromptPrefix,
  capabilitiesFor,
  isRouterAlias,
  supportsVision,
  type CapabilitySource,
} from './providers/model-capabilities.js';
import {
  type ContextManifest,
  type DurableMemoryStatus,
  buildRequestManifest,
  type RequestManifestInput,
  effectiveInputTokens,
  memoryStatusFrom,
  toolSchemaCost,
  withProviderUsage,
} from './kernel/context/manifest.js';
import { ProviderError } from './reliability/types.js';
import type { ContextBudget, ContextTier, Usage } from './reliability/types.js';
import { plainRunFailure } from './reliability/plain-failure.js';
import {
  unavailableToolNote,
  unknownToolNote,
  unusableHostPayload,
} from './reliability/refusal-notes.js';
import type {
  AgentRunControls,
  AskUser,
  AskUserOption,
  LateReviewControl,
  ProjectFrame,
} from './run-controls.js';
import type { LedgerSnapshot } from './ledger.js';
import { bakedPictureAreas } from './picture-area.js';
import { CutListener, type CutsHeard } from './cut-listening.js';
import { knownPauses } from './pauses.js';
import { knownSourceCuts } from './source-shots.js';
import { autoCropNote } from './subject-framing.js';
import { subjectTracks } from './subject-position.js';
import { aspectLabel } from './state-block.js';
import { indexFor } from './project-index.js';
import { pictureFor } from './kernel/semantic-index/picture.js';
import {
  verifyPictureAfterApply,
  type PictureVerificationReport,
  type PictureVisionControls,
} from './kernel/picture-verification.js';
import { createSteeringQueue } from './run-controls.js';
import { combineSignals } from './reliability/signals.js';
import { awakeClock } from './reliability/awake-clock.js';
import { createRunDeadline } from './reliability/deadline.js';
import { neverSucceededTools } from './reliability/unfinished-work.js';
import type { NeverSucceededTool, ToolAttempt } from './reliability/unfinished-work.js';
import type { TimerApi } from './reliability/timeout.js';
import {
  MODEL_WAIT_HEARTBEAT_MS,
  modelWaitLabel,
  withWaitHeartbeat,
} from './reliability/wait-heartbeat.js';
import {
  REVIEW_CONCURRENCY_ENV,
  REVIEW_STEERING_PREAMBLE,
  ReviewFindingQueue,
  describeFindings,
  resolveReviewConcurrency,
  touchedRegionOf,
  type ReviewFinding,
  type ReviewFindingScope,
  type TouchedRegion,
} from './review-findings.js';
import { BUNDLED_SKILLS, skillsByName, skillsOnOffer } from './skills.js';
import { rebaseEditorInteractionContext } from './editor-context/interaction-context.js';
import { MAX_IDENTITY_KEY_CHARS, boundedKeySegment } from './stable-key.js';
import type { ToolContext } from './tool-context.js';
import {
  flagMaskForReviewOps,
  maskingOpsFromMeasurement,
  preflightMaskingCall,
  UnusableMaskingPayloadError,
  type MaskingMeasuredEdit,
} from './domain-tools/masking.js';
import {
  framesToSourceRanges,
  spotCheckIsWarranted,
  spotCheckMask,
  type MaskSpotCheckControls,
  type MaskSpotCheckResult,
} from './masking/spot-check.js';
import { MASKING_HOST_MUTATION_TOOL_NAMES, type MaskReviewReport } from './masking/contracts.js';
import { assertMaskGeometrySourced, geometryNumbersIn } from './masking/geometry-provenance.js';
import { candidateIdsIn } from './masking/candidate-id.js';
import {
  maskReviewSentence,
  maskTargetsDigest,
  maskTargetsForRecall,
} from './masking/review-report.js';
import {
  ToolInvocationError,
  describeArgValidationError,
  operationsForCall,
  sanitizeToolArgs,
} from './tool-dispatch.js';
import { type HostToolExecutor, type HostToolOutcome } from './tool-executor.js';
import { ToolRefusalError, type RefusalCause } from './tool-refusal.js';
import { withToolInputContract } from './tool-input-contract.js';
import { concurrencySafe, getTool, toolDescriptors } from './tool-registry.js';
import type { EditorVoice } from './editor-voice.js';
import { editorVoiceFor } from './editor-voice-registry.js';
import { skippedChange, tallied, whyNotApplied } from './editor-reason.js';
import { recordToolRun, recordedToolInput } from './run-log.js';
import { IMPLICIT_ONLY_TOOL_NAMES, QUESTION_ROUTE_PERMISSIONS, selectTools } from './tool-scope.js';

/**
 * The tier account of a request whose project is told by the run history: the timeline-tier rows
 * become one row for what the history holds of them, and the header row counts the shorter header
 * an edit run sends. A tier dropped for room keeps its own rows, which say what is missing.
 */
function agentSections(
  assembled: readonly AssembledSection[],
  headerTokens: number,
  projectTokens: number,
): AssembledSection[] {
  const moved = assembled.filter(({ tier, included }) => tier === 'timeline' && included);
  return [
    ...assembled
      .filter((section) => !moved.includes(section))
      .map((section) =>
        section.label === PROJECT_HEADER_LABEL
          ? { ...section, tokenEstimate: headerTokens }
          : section,
      ),
    ...(moved.length === 0
      ? []
      : [
          {
            tier: 'timeline' as const,
            // The parts are named so a run's own record still says whether, for one, a footage
            // map was in the request (GAP-020).
            label: `project state (${moved.map(({ label }) => label).join(', ')})`,
            tokenEstimate: projectTokens,
            included: true,
          },
        ]),
  ];
}

/**
 * The tool context for the next call in the same step, once a call has advanced the working
 * project. The interaction snapshot is re-stamped with it: `toolContext` rebases it once per
 * step, so without this a second edit in one step (run-10: `adjust_audio` took the timeline
 * @43 -> @45 before `professional_audio` ran) left every selection-authored tool after it
 * refusing `stale_context` against a selection that still meant the same clips.
 *
 * @param ctx - The context the previous call ran with.
 * @param project - The project that call produced.
 * @returns `ctx` on `project`, its interaction rebased when the selection is intact.
 */
function advanceToolContext(ctx: ToolContext, project: Project): ToolContext {
  return {
    ...ctx,
    project,
    ...(ctx.interaction
      ? {
          interaction: rebaseEditorInteractionContext(
            ctx.interaction,
            project,
            ctx.projectRevision,
          ),
        }
      : {}),
  };
}

export type { EditResult } from './assemble.js';

/**
 * Fixed number of candidate takes an opt-in `edit`-mode **variations** run proposes
 * (H1.5 / AGENT-NATIVE-COMPLETION-PLAN.md P13.1 — "variations / A-B compare"). Deliberately
 * a small constant, not a user-tunable dial: each extra candidate is one more REAL,
 * separately billed model call, and the cost-honesty invariant (lens §2.5.6, P7.1/P7.2)
 * means that cost must always be shown, never hidden behind a bigger "give me more options"
 * knob.
 */
export const EDIT_VARIATION_COUNT = 2;

/**
 * Per-candidate sampling `temperature` (reuses the knob every {@link AiProvider} already
 * accepts — see providers/types.ts's `AiCompletionRequest.temperature` — no new sampling
 * machinery). Candidate 0 stays at the provider's own default (`undefined`) so it matches
 * exactly what a plain, non-variations `edit()`/`streamEdit()` call already produces;
 * candidate 1 explores a higher-temperature alternative take. Kept in lockstep with
 * {@link EDIT_VARIATION_COUNT} (one entry per candidate).
 */
const VARIATION_TEMPERATURES: readonly (number | undefined)[] = [undefined, 0.9];

/**
 * What one model call needs to know about its own context, beyond the payload.
 *
 * `tier` and `contextWindow` were the whole of it; the rest is what the context manifest
 * (ADR 0080) needs so the composer can explain a change in occupancy instead of just
 * showing a number that moved. Every added field is optional — a caller that supplies
 * none still gets a manifest derived from the payload, only coarser.
 */
export interface ModelCallContext {
  readonly tier: ModelTier;
  readonly contextWindow: number;
  /** Whether `contextWindow` is the model's real window or the provider's floor. */
  readonly windowSource?: CapabilitySource;
  /** Tokens held back for the reply; defaults to the selected model's output cap. */
  readonly reservedOutputTokens?: number;
  /**
   * Whether {@link reservedOutputTokens} is a cap someone actually CHOSE — a caller's
   * `budget.maxOutputTokens` — rather than the figure derived from the model's
   * capabilities. See {@link outputRoomFor}: a derived figure for a model we do not
   * recognise is a guess, and a guess must not go on the wire as a hard limit.
   */
  readonly explicitOutputCap?: boolean;
  /**
   * The tier account from `assembleContext`. The ONLY way a dropped section reaches the
   * manifest — a trimmed tier leaves no trace in the payload, so a payload-derived
   * manifest cannot know compaction happened.
   */
  readonly assembled?: {
    readonly sections: readonly AssembledSection[];
    readonly droppedTokenEstimate: number;
    readonly historyCompaction?: HistoryCompaction;
  };
  /** The run's durable memory, so the UI can say what survived a shrinking prompt. */
  readonly memory?: DurableMemoryStatus;
}

/**
 * The model window for a run, shared by context assembly and UI telemetry.
 *
 * An explicit `budget` on the request wins — a caller that deliberately constrains the
 * prompt has said what it means. Otherwise the window comes from the provider and model
 * actually selected (ADR 0080), so switching model in Settings moves the capacity the
 * composer shows instead of leaving one hardcoded 190K in place for every provider.
 */
function contextWindowFor(input: ContextInput, provider?: AiProvider): number {
  if (input.budget?.contextWindow !== undefined) return input.budget.contextWindow;
  return capabilitiesFor(provider?.name, provider?.modelId).contextWindow;
}

/** What a request manifest records about the provider that serves the request. */
function manifestProvider(
  provider: AiProvider,
): Pick<RequestManifestInput, 'provider' | 'model' | 'effortFor'> {
  return {
    provider: provider.name,
    ...(provider.modelId ? { model: provider.modelId } : {}),
    // Called on the provider: its answer reads the provider's own config.
    ...(provider.effortFor ? { effortFor: (requested) => provider.effortFor?.(requested) } : {}),
  };
}

/** The tokens held back for the model's reply — never available to the prompt. */
function reservedOutputFor(input: ContextInput, provider?: AiProvider): number {
  if (input.budget?.maxOutputTokens !== undefined) return input.budget.maxOutputTokens;
  return capabilitiesFor(provider?.name, provider?.modelId).maxOutputTokens;
}

/**
 * The `maxTokens` to put on the wire for one model call, or `undefined` to send none.
 *
 * ## Why an assumed ceiling must NOT be sent
 *
 * `maxOutputTokens` does two different jobs, and the conservative-floor rule is right for
 * one of them and actively harmful for the other:
 *
 * - **Reserving room in the context budget.** Under-promising is safe: the prompt is
 *   trimmed a little early and the request succeeds.
 * - **The `max_tokens` we put on the wire.** Under-promising is not safe at all. It does
 *   not make the request safer; it *cuts the model off mid-reply*.
 *
 * For a model the catalog does not carry, `capabilitiesFor` returns the provider's floor
 * and says so via `source: 'provider_default'` — "we do not know this model". Sending that
 * guess as a hard cap asserts a limit nobody measured.
 *
 * Run `e8cb2636` is what that costs. `openrouter/auto` is not in the catalog, so every
 * request went out with `max_tokens: 8192` — and three consecutive steps came back having
 * spent **exactly 8,192** output tokens. Two recovered on their retry; the third did not,
 * and the run stopped with the stock footage it had just downloaded still sitting in the
 * bin, unplaced. The model was never near its own limit. It was near ours.
 *
 * So a derived figure for an unrecognised model is omitted, and the provider applies the
 * model's real maximum: `@langchain/openai` sends no `max_tokens` when it is not given one,
 * and `@langchain/anthropic` — whose API requires the field — fills in its own per-model
 * default. A cap a caller actually CHOSE is always sent, and a recognised model's ceiling
 * is a measured number, so both still go on the wire.
 *
 * The reservation is unchanged: the budget still holds the conservative figure back, which
 * is the half of this that was always right. Exported for tests.
 */
export function outputRoomFor(
  provider: AiProvider | undefined,
  modelCall: { readonly reservedOutputTokens?: number; readonly explicitOutputCap?: boolean },
): number | undefined {
  const capability = capabilitiesFor(provider?.name, provider?.modelId);
  const assumed = capability.source === 'provider_default' && modelCall.explicitOutputCap !== true;
  if (assumed) return undefined;
  const reserved = modelCall.reservedOutputTokens ?? capability.maxOutputTokens;
  return Math.max(1, Math.min(reserved, capability.maxOutputTokens));
}

/**
 * Headroom kept for the estimator's own drift. Same value the default budget has always
 * used; named here because it now applies to every model rather than only to the one
 * hardcoded 190K window.
 */
const BUDGET_HEADROOM_TOKENS = 2000;

/**
 * Resolve the budget the trimmer decides against for THIS request (context-management
 * P1.2).
 *
 * Two bugs, one fix. Until this existed, no production caller ever set `budget`: every
 * request in the app trimmed against `DEFAULT_CONTEXT_BUDGET`'s 183,904 tokens whatever
 * model was selected — 159,328 more room than `ollama/qwen2.5-coder` has, and 799,136
 * less than Gemini's. `contextWindowFor` already resolved the real window, but only for
 * the manifest the UI reads, never for the trimmer that acts on it. And the assembler
 * cannot see the tool schemas, the mode instruction or the pinned playbooks the caller
 * attaches afterwards, which on a planning turn is the larger part of the prompt.
 *
 * An explicitly supplied budget still wins, in whole: a caller that constrains the prompt
 * has said what it means, and `contextWindowFor`'s precedence rule is the same one.
 *
 * @param input - The request being assembled.
 * @param provider - The provider/model actually selected.
 * @param reservedPromptTokens - Fixed cost this route pays outside `assembleContext`.
 */
/**
 * Which surface a turn advertises: the agent's editing surface, or the read-only question
 * surface. An agent turn is never narrowed further by the harness — no stage, recovery or
 * commit-only scope withholds a tool the run has loaded (ADR 0199).
 */
export type AgentToolScope = 'agent' | 'question';

export function resolveContextBudget(
  input: ContextInput,
  provider: AiProvider | undefined,
  reservedPromptTokens: number,
): ContextBudget {
  const capabilities = capabilitiesFor(provider?.name, provider?.modelId);
  return {
    contextWindow: input.budget?.contextWindow ?? capabilities.contextWindow,
    maxOutputTokens: input.budget?.maxOutputTokens ?? capabilities.maxOutputTokens,
    headroom: input.budget?.headroom ?? BUDGET_HEADROOM_TOKENS,
    reservedPromptTokens: input.budget?.reservedPromptTokens ?? reservedPromptTokens,
  };
}

/**
 * The cost a delegated run starts with: what the caller already spent on this turn
 * before handing off (today: {@link Orchestrator.streamAuto}'s ADR 0055 classifier call).
 *
 * `modelCalls` counts calls, not tokens, and is the reason this is a named type rather
 * than the bare `{tokens, usd}` it used to be: a provider that answers a streamed call
 * without a usage report prices to zero, and a run that is zero *because nothing was
 * called* must not be confused with one that is zero *because nobody reported*. See
 * `kernel/cost/usage-summary.ts`.
 */
export interface RunCostSeed {
  readonly tokens: number;
  readonly usd: number;
  /** Model calls already made for this turn. Absent ⇒ unknown, counted as none. */
  readonly modelCalls?: number;
  /** See {@link UsageEvent.priced} — `false` means `usd` is a placeholder, not a price. */
  readonly priced?: boolean;
  /** See {@link UsageEvent.cacheReadTokens}. Absent ⇒ the seed reported no split. */
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
}

/**
 * Convert a provider response's actually-reported usage into the run-level
 * `{tokens, usd}` pair a `usage` event carries (P7.1/P7.2 cost-honesty). Never
 * fabricated: a call that reported no usage (or wasn't made at all — `usage` is
 * `undefined`) prices to a zero cost, exactly like every other cost site in this file
 * (see {@link Orchestrator.editVariations}).
 */
function costFromUsage(
  usage:
    | {
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly cacheReadInputTokens?: number;
        readonly cacheCreationInputTokens?: number;
      }
    | undefined,
  tier: ModelTier = 'mid',
  /**
   * The run's prices, or `undefined` when this SDK cannot price the model that served
   * the call — see {@link RunPricing}. Unpriced means `usd` stays 0, which is what
   * `budgetExhausted` has always documented and could never actually get.
   */
  prices?: Readonly<Record<ModelTier, TierPrice>>,
): { tokens: number; usd: number; cacheRead: number; cacheCreation: number } {
  if (!usage) return { tokens: 0, usd: 0, cacheRead: 0, cacheCreation: 0 };
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  // Cached prompt tokens are real, billed tokens (`cost-meter.ts#TokenUsage`). Counting
  // only the uncached slice reported 14,642 tokens for a 32-call run whose every request
  // carried ~24,700 cached input tokens (run `df81d58e`).
  const cacheRead = usage.cacheReadInputTokens ?? 0;
  const cacheCreation = usage.cacheCreationInputTokens ?? 0;
  return {
    tokens: input + output + cacheRead + cacheCreation,
    // Kept apart as well as summed: `tokens` alone cannot say whether the prompt cache is
    // working, and the adapters report the split on every call.
    cacheRead,
    cacheCreation,
    usd:
      prices === undefined
        ? 0
        : estimateUsd(tier, { input, output, cacheRead, cacheCreation }, prices),
  };
}

/**
 * Default cap on agent turns (safety backstop against a non-terminating model). Mirrors
 * `kernel/conductor.ts#DEFAULT_MAX_AGENT_STEPS` exactly — see that file's comment for
 * why this was raised from 8 to 30 (movie/documentary-length plans need real headroom).
 */
const DEFAULT_MAX_AGENT_STEPS = 30;

/**
 * Blast-radius bounds for one agent run (R3 C1).
 *
 * Both are imported, not declared. This file used to hold its own smaller `maxOpsPerTurn`
 * (100) and enforce it in the streaming path, while `kernel/conductor.ts` held 200 and
 * reported it — so a 101-to-200-operation turn was dropped by the enforcing half and never
 * seen by the reporting half. See {@link AGENT_MAX_OPS_PER_TURN} for what that cost.
 */
const DEFAULT_MAX_OPS_PER_TURN = AGENT_MAX_OPS_PER_TURN;
const DEFAULT_MAX_OPS_PER_RUN = AGENT_MAX_OPS_PER_RUN;
const USER_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1_000;

/** How much of one title's words and style a `get_clip` digest carries. */
const TITLE_DIGEST_CHARS = 400;

/** The default when no executor declares anything unroutable: nothing is withheld. */
const EMPTY_TOOL_NAMES: ReadonlySet<string> = new Set();

/** What a turn is told when its patch is the one already standing on the timeline. */
const ALREADY_IN_PLACE = 'already in place — this exact change is already on the timeline';
/**
 * The `update_plan` echo's account of what a blocked item has not yet tried: the tool
 * domains this run never loaded, each with its summary (`kernel/model-plan.ts`). Empty when
 * nothing is blocked or every domain is loaded.
 */
function unloadedDomainsNote(
  items: readonly ModelPlanItem[],
  loaded: ReadonlySet<ToolDomain>,
): string {
  const unloaded = unloadedDomainsForBlocked(items, loaded);
  if (unloaded.length === 0) return '';
  return (
    ` Before leaving an item blocked: you have not loaded ${describeToolDomains(unloaded)}. ` +
    'Blocked is right only when none of these can do it — load_tools, then try.'
  );
}

/** A tool's picture as its card carries it: the bytes and what they show, nothing else. */
function toolResultImage(image: AiImage): ToolResultImage {
  return {
    mediaType: image.mediaType,
    base64: image.base64,
    ...(image.label === undefined ? {} : { label: image.label }),
    ...(image.width === undefined ? {} : { width: image.width }),
    ...(image.height === undefined ? {} : { height: image.height }),
  };
}

/**
 * The refusal for a call that names a tool this host does not offer (unroutable here, or
 * switched off). Keyed by the tool's name only, so a repeat is one guard key.
 */
function toolNotOnThisSurfaceNote(name: string): string {
  return (
    `"${name}" is not available here, so nothing was changed. Use only the tools you were ` +
    'offered, and tell the editor if what they asked for needs this one.'
  );
}

/**
 * How many model turns the question route (`streamChat`) may spend on tools (E5.5)
 * before it must answer. Small on purpose: a Q&A turn reads and asks — it never edits —
 * so a handful of lookups plus one `ask_user` round-trip is the whole legitimate need.
 * The final turn is issued WITHOUT tools, so the loop always ends in a real answer.
 */
const QUESTION_ROUTE_TOOL_TURNS = 4;

/**
 * How many skill playbooks one run may pin into its context (ADR 0057).
 *
 * A pinned body rides in EVERY later turn, so this is the one place the pin costs
 * context budget (R2 B2) — the bundle allows up to {@link MAX_SKILLS} (32) skills at
 * ~3 KB each, which a model that loads indiscriminately could turn into a ~100 KB
 * per-turn prompt. Bounded the way every other budget here is: by whole records with
 * an explicit, honest refusal — never a silent mid-body cut (the exact defect this
 * ledger exists to fix). Set above the ~5 skills a real multi-discipline run loads
 * (beat sync + keyframes + grading + audio + transitions), so the cap is a backstop
 * against a spinning model, not a limit a legitimate run meets.
 */
const MAX_PINNED_SKILLS = 8;

/**
 * Tools whose successful result is EVIDENCE ABOUT WHAT IS IN THE FOOTAGE.
 *
 * `detect_scenes` is deliberately absent: it reports where hard cuts are, and on an unedited
 * single take it legitimately returns none — which says nothing about where the interesting
 * moments sit (see `withEmptyAnalysisReading`). Metadata, timings and the timeline summary are
 * not evidence about content either.
 */
const CONTENT_EVIDENCE_TOOLS: ReadonlySet<string> = new Set([
  'map_footage',
  'describe_footage',
  'search_visual',
  'get_frame',
  'get_mapped_transcript',
  'transcribe',
]);

/**
 * How many new picture clips a run may place on the strength of no content evidence at all
 * before its report says so.
 *
 * Not a block — the editor may well want the first thirty seconds, and refusing that would be
 * worse than saying nothing. But a montage assembled from a long recording with nothing read
 * about what is IN it is a guess, and in the captured run the guess was presented as though it
 * were grounded ("the footage map gives chapters" — no footage map was ever read). Three is
 * the point where "I trimmed this" becomes "I chose these moments".
 */
const UNEVIDENCED_SHOT_CAVEAT_THRESHOLD = 3;

/**
 * How many times one agent step re-issues its model call after an UNUSABLE response.
 *
 * Two failures land after a 200 and so cannot be retried by `ResilientProvider` (which
 * replays a stream only before its first chunk): an empty completion, and a reply that stops
 * mid-clause without asking for a tool. Both are the provider dropping work, not the model
 * having nothing to say — and both used to end the run. One extra attempt is enough to ride
 * out a dropped request without turning a real dead end into a loop.
 */
const MAX_UNUSABLE_TURN_RETRIES = 1;

/**
 * How hard every agent step thinks — one value for the whole run.
 *
 * It used to drop to `low` once the run's derived stage reached `apply`/`enhance`, on the
 * theory that a step executing a locked plan "has already done its deciding". In an edit the
 * deciding IS the executing: desktop run `001be135` placed its voiceover on step two, so the
 * step that matched a seven-minute narration to its footage — 137 picks of which shot goes
 * under which line — ran at `low`, and laid the footage out in source order. Latency is
 * paid for in the cost/time budget the editor sets, not by thinking less about the cut.
 */
const AGENT_STEP_REASONING_EFFORT = 'medium' as const;

/**
 * How many times one run may re-read the shot ledger mid-run.
 *
 * Each re-read changes the prompt prefix, so it trades one cache miss for the facts about
 * footage the run itself acquired (`AgentRunControls.refreshLedger`). Three is enough for
 * the shape this exists for — gather, place, then reason about what was gathered — and
 * small enough that a run cannot spend its cache discovering that an asset is still
 * indexing.
 */
const MAX_LEDGER_REFRESHES = 3;

/**
 * How long a run that has just said it is done waits for the review of its own edits.
 *
 * Reviews render frames through the engine, so the review of the LAST edit usually settles
 * after the model's final reply; with no wait it could only be reported, never fixed (run
 * d8d2e445). A minute covers a typical review batch without letting one stalled render hold
 * a finished run open indefinitely. Anything still pending after it is reported at the end
 * of the run exactly as before (ADR 0187). The run's Stop signal and wall-clock budget cut
 * the wait short too.
 */
export const LATE_REVIEW_WAIT_MS = 60_000;

/**
 * Bin assets the timeline references, as ids. Synthetic clip ids (a caption, a title) that
 * name no bin asset are left out: they can never have ledger rows.
 */
function placedBinAssetIds(project: Project): Set<string> {
  const inBin = new Set(project.assets.map((asset) => asset.id));
  const placed = new Set<string>();
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) {
      if (clip.assetId && inBin.has(clip.assetId)) placed.add(clip.assetId);
    }
  }
  return placed;
}

/**
 * Which placed assets a mid-run ledger refresh should ask about (VU8).
 *
 * Two kinds of asset, both on the timeline and both with no rows in the current snapshot:
 *
 * - footage the run ACQUIRED — it may still be indexing, so it is asked about again at later
 *   boundaries until it has rows (the refresh cap bounds that);
 * - any other bin asset the host has never been asked about. The host reads the ledger once,
 *   at run start, scoped to what the timeline references then — so a run that STARTS on an
 *   empty timeline (run d8d2e445) had no picture facts for the footage it went on to place
 *   from the bin: `apply_look` found every clip unmeasured and the model abandoned colour.
 *   Those assets were imported before the run and are usually long measured, so one ask each
 *   is enough; asking again every turn would spend the prompt cache on an asset whose
 *   answer has not changed.
 *
 * @param placed - Bin assets the timeline references now (`placedBinAssetIds`).
 * @param ledger - The run's current snapshot.
 * @param acquired - Assets this run put in the bin.
 * @param asked - Assets the host has already been asked about (seeded with the run start's).
 * @returns The asset ids to refresh, in timeline order; empty when nothing needs a re-read.
 */
function ledgerRefreshCandidates(
  placed: ReadonlySet<string>,
  ledger: LedgerSnapshot | null | undefined,
  acquired: ReadonlySet<string>,
  asked: ReadonlySet<string>,
): string[] {
  const measured = new Set((ledger?.shots ?? []).map((shot) => shot.assetId));
  return [...placed].filter(
    (assetId) => !measured.has(assetId) && (acquired.has(assetId) || !asked.has(assetId)),
  );
}

/**
 * The frame the host reports, when it differs from the run's working copy.
 *
 * A reading that is not a usable frame (a non-integer or non-positive size, a non-positive
 * rate) is ignored rather than trusted: the working copy's frame passed schema validation at
 * run start, and a host bug must not swap it for one no render could use.
 *
 * @param current - The run's working copy.
 * @param live - What the host reports now (`AgentRunControls.readProjectFrame`).
 * @returns The new frame, or `undefined` when there is nothing to change.
 */
export function changedProjectFrame(
  current: ProjectFrame,
  live: ProjectFrame | undefined,
): ProjectFrame | undefined {
  if (live === undefined) return undefined;
  const { width, height } = live.resolution;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    return undefined;
  }
  if (!Number.isFinite(live.fps) || live.fps <= 0) return undefined;
  const same =
    width === current.resolution.width &&
    height === current.resolution.height &&
    live.fps === current.fps;
  return same ? undefined : { resolution: { width, height }, fps: live.fps };
}

/** "16:9 (1920×1080, 23.976 fps)" — a frame as an editor says it. */
export function describeProjectFrame(frame: ProjectFrame): string {
  const { width, height } = frame.resolution;
  const fps = Number(frame.fps.toFixed(3));
  return `${aspectLabel(width, height)} (${String(width)}×${String(height)}, ${String(fps)} fps)`;
}

/**
 * Why this step's response cannot be used, or `undefined` when it can.
 *
 * - `empty` — no prose and no tool call at all. There is nothing to act on and nothing to
 *   show; the provider reported silence.
 * - `truncated` — the PROVIDER said it stopped early (`finish_reason: 'length'` /
 *   `stop_reason: 'max_tokens'`) and the reply asked for no tool, so the step ends on an
 *   unfinished sentence with nothing proposed. Only the provider's own verdict counts here:
 *   judging the prose instead would retry finished two-word answers ("all done") and still
 *   miss a fragment that happens to end on a period.
 */
/**
 * The message appended to a retry after a cut-off reply. Exported for tests.
 *
 * WHY a message and not a silent retry: the model has no way to know its last reply was
 * truncated — from its side the conversation simply continues — so an identical retry
 * produces an identical, identically cut-off reply. Telling it, and asking for smaller
 * steps, is what turns the second attempt into a different one.
 */
export function truncationRetryHint(dropped: readonly string[] = []): string {
  const base =
    'Your previous reply was cut off before any tool call completed, so nothing was ' +
    'applied. Do the same work in smaller pieces: make at most four tool calls now, ' +
    'with short arguments, and continue with the rest on the next turn.';
  if (dropped.length === 0) return base;
  // Naming the tools is what makes the second attempt DIFFERENT. Without it the model
  // has no way to know which of its asks never arrived — the conversation, from its side,
  // simply continues — so it repeats the same batch and it is cut at the same place.
  const names = [...new Set(dropped)].join(', ');
  return (
    `${base} The arguments for ${names} arrived incomplete and were discarded, so ` +
    'nothing from that call ran. Re-issue it on its own, with the shortest arguments ' +
    'that still do the job.'
  );
}

/**
 * What to tell the creator when a step came back with no answer and no tool call.
 *
 * Two very different causes wear the same empty completion, and only one of them is the
 * provider's fault:
 *
 * - the request was dropped after a 200 — an overloaded or rate-limited gateway;
 * - the model spent its ENTIRE output budget on reasoning and had nothing left to say
 *   with. A reasoning model behind a conservative output cap does this readily, and the
 *   billing proves it: the turn is charged for the whole reservation.
 *
 * The captured run was the second, charged 8,192 output tokens against an 8,192-token
 * reservation, and was told the provider was overloaded — an explanation that pointed the
 * creator at the one thing they could not have changed. The fix for that run is a bigger
 * output reservation or a smaller step, and the message now says so.
 *
 * `usage` absent ⇒ nothing was reported, so the cause is unknowable and the message stays
 * the general one. Exported for tests.
 */
export function emptyResponseDetail(
  usage: Usage | undefined,
  /** The `max_tokens` this request actually carried, or `undefined` when it carried none. */
  sentOutputCap: number | undefined,
): string {
  const spent = usage?.outputTokens ?? 0;
  if (sentOutputCap !== undefined && spent > 0 && spent >= sentOutputCap) {
    return (
      `The model used its entire output allowance (${spent} tokens) without producing an ` +
      'answer or a tool call, on every attempt — a reasoning model can spend the whole ' +
      'budget thinking. Ask for a smaller step, or raise the output limit for this model.'
    );
  }
  return (
    'The model returned an empty response — no answer and no tool call, on every ' +
    'attempt. This is usually the provider dropping the request (overloaded or ' +
    'rate-limited).'
  );
}

export function unusableTurnReason(
  turn: {
    readonly text: string;
    readonly calls: readonly unknown[];
    readonly truncated?: boolean;
    readonly droppedToolCalls?: readonly string[];
  },
  appliedOpsSoFar: number,
  stage: RunStage | undefined,
): 'empty' | 'truncated' | undefined {
  if (turn.calls.length > 0) return undefined;
  const dropped = (turn.droppedToolCalls ?? []).length > 0;
  // WHAT WE KNOW ABOUT WHY IT STOPPED COMES FIRST. Reading the empty case first — as this
  // did — labels a reply the provider explicitly cut off at its token ceiling as a dropped
  // request, and the two are retried differently: `empty` replays the turn verbatim, which
  // for a model that has just spent its whole output budget produces the identical empty
  // reply. In the captured run both attempts billed 8,192 output tokens and returned
  // nothing, and the run failed telling the creator the gateway was overloaded.
  if (turn.truncated === true || dropped) {
    // A turn that ASKED for tools and lost every one of them to a cut-off stream was still
    // asking: the run has more to do whatever it has already applied. That misreading is
    // what ended the captured run's first turn as "completed" on a sentence that stopped
    // mid-word, with the motion work it had promised one line earlier never attempted.
    if (dropped) return 'truncated';
    // Cut off with nothing said and nothing asked. There is no answer here to keep.
    if (turn.text.trim() === '') return 'truncated';
    // A truncated reply after work has landed is survivable — the run keeps the edits and
    // the reducer settles it — and a run already at verify/complete may finish on prose.
    if (appliedOpsSoFar > 0) return undefined;
    if (stage === 'verify' || stage === 'complete') return undefined;
    return 'truncated';
  }
  return turn.text.trim() === '' ? 'empty' : undefined;
}

// Named `orchestratorLog` (not `log`) because the agent-run closure has a local
// `log: string[]` action ledger that would otherwise shadow it.
const orchestratorLog = createLogger('ai-sdk:orchestrator');

/** Fallback chitchat reply when the classifier routes to small talk but supplies no text. */
const DEFAULT_CHITCHAT_REPLY =
  "Hi! I'm your editing copilot. Tell me what you'd like to do with your timeline — " +
  'trim silences, add captions, punch in, build an intro, or anything else.';

/**
 * Critic checks an agent CAN plausibly fix by editing the timeline, so a repair pass
 * targets only these (R3 C3). Render-gated checks (black frames) are excluded — the
 * agent can't fix pixels without a preview render (honestly gated, not stubbed).
 */
/**
 * Checks the repair pass is allowed to act on — and, by construction, the checks whose
 * detail text names a tool that can actually fix them.
 *
 * A check the agent cannot act on trains it to ignore the critic, so membership here is a
 * claim: *an existing tool addresses this, and the finding says which*. Phase 4 adds the
 * two editorial checks where that claim is unambiguous:
 *
 * - `word_severed` → the boundary moves to the nearest word edge (`trim_clip` /
 *   `split_clip`, aimed at a `startFrame` from `get_mapped_transcript`). A cut inside a
 *   word is not a matter of taste.
 * - `transition_fit` → re-issue `add_transition` at the length the boundary can carry. The
 *   engine silently shortens an over-long ramp, so what the run described to the editor is
 *   not what the timeline has; that is a factual mismatch, not a preference.
 *
 * The other four editorial checks are deliberately absent, each for its own reason:
 * `jump_cut` and `dead_air` ship as `warn` until they have been observed correct on real
 * runs (the phase's own risk rule — `warn` informs the model, `fail` triggers repair);
 * `audio_slam` cannot say which cuts want an offset; and `shot_rhythm` is diagnostic by design —
 * "fixing" it would produce random re-trimming that satisfies a variance metric and looks
 * worse.
 */
const FIXABLE_CHECKS = new Set<string>([
  'duration_target',
  'request_match',
  'audio_clipping',
  'word_severed',
  'transition_fit',
  // Run `fc10301a` shipped a timeline whose last 23.7 of 47.8 seconds were black, and the
  // repair pass never looked at it: the set covered the checks that were cheap to wire,
  // not the ones that describe what the viewer sees. `picture_coverage` is the most
  // user-visible failure the Critic can report and its trailing-hole case has a
  // deterministic fix (`repairTrailingSoundOverrun`), which runs before the model is
  // asked. `reframe_coverage` is a mix of reframed and unreframed picture — the model
  // knows which clips are missing a crop because the detail text names them.
  'picture_coverage',
  'reframe_coverage',
]);

/**
 * A leading list marker: a number ("1." / "1)") or a bullet ("-" / "*" / "•") followed by
 * whitespace. The bullet needs the space: without it the first asterisk of a bold step
 * (`**Trim the intro**`) was taken for a bullet and the label kept a stray `*`.
 */
const PLAN_MARKER = /^\s*(?:\d+[.)]\s*|[-*•]\s+)/;

/**
 * Parse a model's plan text into a clean list of step lines (R3 C4). Strips blank
 * lines, any leading "1." / "1)" / "- " markers and inline markdown; caps the count so a
 * runaway response can't bloat the ledger. Pure.
 */
export function parsePlanLines(text: string, max = 12): string[] {
  return text
    .split('\n')
    .map((line) => plainPlanLabel(line.replace(PLAN_MARKER, '')))
    .filter((line) => line.length > 0)
    .slice(0, max);
}

/** A line that begins with a numbered ("1." / "1)") or bulleted ("-" / "*" / "•") marker. */
const PLAN_LIST_ITEM = /^\s*(?:\d+[.)]|[-*•])\s+/;

/**
 * Split a plan-draft response into its two surfaces (AGENT-NATIVE-UX U2, "clean todo"):
 * the **actionable steps** (the numbered/bulleted list → the todo ledger) and the
 * surrounding **prose** (an intro sentence, or a trailing question the agent asks →
 * a chat message). Cursor-style: the checklist holds only real steps; narration and
 * questions live in the conversation, never as fake todo rows.
 *
 * A response that uses list markers is split on them. A response with no markers at
 * all keeps the legacy behavior — every line is a step — so a plain numberless plan
 * still yields a ledger rather than vanishing into prose. Pure.
 */
export function parseAgentPlan(text: string, max = 12): { message: string; steps: string[] } {
  const steps: string[] = [];
  const prose: string[] = [];
  for (const line of text.split('\n')) {
    if (PLAN_LIST_ITEM.test(line)) {
      const step = plainPlanLabel(line.replace(PLAN_MARKER, ''));
      if (step) steps.push(step);
    } else if (line.trim()) {
      prose.push(line.trim());
    }
  }
  // No markers → the model wrote no list; fall back to the legacy "every line is a step"
  // parse so a numberless plan still produces a ledger (behavior-preserving).
  if (steps.length === 0) return { message: '', steps: parsePlanLines(text, max) };
  return { message: prose.join('\n'), steps: steps.slice(0, max) };
}

/** AI orchestration modes (PRD §8.2). */
export type AiMode = 'chat' | 'plan' | 'edit' | 'agent' | 'autocomplete' | 'review';

/**
 * Identifies the conversation/turn a streaming run emits into, plus an optional
 * {@link AbortSignal} that interrupts it (Phase 11 M1, ADR 0033). The signal is
 * threaded to the provider so abort cancels the upstream request, not just the loop.
 */
export interface StreamOptions extends TurnRef {
  readonly signal?: AbortSignal;
  /** Logical durable run id; provider attempts keep this while `turnId` may change. */
  readonly runId?: string;
}

/** One editing route compiled behind the shared EditorRun entry point. */
export type EditorRunRequest =
  | {
      readonly route: 'edit';
      readonly variations?: boolean;
    }
  | {
      readonly route: 'agent';
      readonly agentOptions?: AgentOptions;
      readonly initialCost?: RunCostSeed;
    };

/** Live, deliberately non-serialisable controls kept outside the EditorRun request. */
export interface VisionRunReviewControls {
  readonly acquire: ProjectVisionFrameAcquirer;
  readonly judge: VisionJudge;
  readonly reviewer: VisionReviewerIdentity;
  readonly mediaEgressConsent?: VisionMediaEgressConsent;
}

/**
 * The bounded evidence routes an agent run may use to VERIFY what it just applied
 * (`kernel/picture-verification.ts`, VU7).
 *
 * The same live objects {@link EditorRunControls} already carries, threaded one level
 * further down so the agent loop can reach them at the moment of an apply. They are
 * deliberately not on {@link AgentRunControls}: that interface lives in `run-controls.ts`,
 * and {@link VisionRunReviewControls} is declared here, so putting them there would make
 * the two modules import each other.
 *
 * Absent on every route that wires nothing — and an absent route is not a failure. A
 * verification with no way to look settles as `unverified`, which is a fact the model can
 * read, never a reason the apply did not stand.
 */
export interface AgentReviewControls {
  readonly temporalEvidence?: TemporalEvidenceAcquirer;
  readonly visionReview?: VisionRunReviewControls;
}

export interface EditorRunControls {
  readonly agent?: AgentRunControls;
  /** Serializable lifecycle side channel for durable host projection and recovery. */
  readonly onLifecycleEvent?: (event: EditorRunStageEvent) => void;
  /** Host-owned deterministic render-evidence acquisition; absent preserves legacy behavior. */
  readonly temporalEvidence?: TemporalEvidenceAcquirer;
  /** Optional semantic gate. Requests are planned by the SDK; hosts only supply bounded IO. */
  readonly visionReview?: VisionRunReviewControls;
}

/**
 * Where {@link Orchestrator.streamAssistant} routes a run's streamed text:
 * a live assistant message (`assistant`) or nowhere (`silent`). Agent-mode turn
 * text streams into per-turn assistant *segments* (U1) — the reasoning node is
 * reserved for actual model thinking, so no sink writes to it.
 */
type StreamSink =
  | {
      readonly kind: 'assistant';
      readonly id: string;
      /**
       * Route reasoning-model chain-of-thought (`reasoning-delta` chunks) into a live
       * reasoning panel. Enabled for chat/edit (the turn's single reasoning node) AND for
       * agent steps, which pass a {@link StreamSink.reasoningKey} so each step's thinking
       * is its own interleaved accordion instead of clobbering a shared per-run node.
       */
      readonly captureReasoning?: boolean;
      /**
       * Scopes the captured reasoning to a per-step node (`${turnId}:reasoning:${key}`),
       * and opens that node EAGERLY so the step shows a "Thinking…" row from the moment it
       * starts. Omitted ⇒ the node is scoped to this call's assistant segment instead (see
       * `reasoningScope` in {@link Orchestrator.streamAssistant}) and opens lazily. Only
       * meaningful with `captureReasoning`.
       */
      readonly reasoningKey?: string | number;
    }
  | { readonly kind: 'silent' };

/**
 * Yield a provider's response as {@link ProviderChunk}s, preferring its native
 * `stream()` and falling back to draining `complete()` for providers that do not
 * implement streaming (ADR 0033) — so a non-streaming provider still works, just
 * not incrementally.
 */
async function* providerChunks(
  provider: AiProvider,
  request: AiCompletionRequest,
  signal?: AbortSignal,
): AsyncGenerator<ProviderChunk> {
  if (provider.stream) {
    yield* provider.stream(request, signal);
    return;
  }
  const response = await provider.complete(request, signal);
  if (response.reasoning) yield { type: 'reasoning-delta', text: response.reasoning };
  if (response.text) yield { type: 'text-delta', text: response.text };
  for (const call of response.toolCalls ?? []) yield { type: 'tool-call', call };
  // A `complete()`-only provider's real usage (P7.1) previously vanished here — never
  // forwarded as a chunk, so no caller draining this fallback ever saw it (C1). Mirrors
  // the streaming providers' convention (see `anthropic.ts`'s `parseAnthropicSse`): a
  // `usage` chunk immediately before the terminal `done`.
  if (response.usage) {
    yield {
      type: 'usage',
      usage: {
        inputTokens: response.usage.inputTokens ?? 0,
        outputTokens: response.usage.outputTokens ?? 0,
      },
    };
  }
  yield { type: 'done', text: response.text };
}

/**
 * Narrow one raw `question` gate payload entry to an {@link AskUserOption}, dropping it
 * when malformed. Extracted to its own top-level function (rather than inline in
 * {@link Orchestrator.controlEffectExecutor}) so its defensive guard — the ask_user
 * tool's Zod schema (`askOptionSchema`) requires every option to be an object with a
 * string `label` before this effect is ever dispatched — has an isolated coverage scope.
 */
/* v8 ignore start -- see the doc comment: not reachable from the schema-gated caller. */
function parseAskOption(option: unknown): AskUserOption[] {
  if (typeof option !== 'object' || !option) return [];
  const candidate = option as { label?: unknown; description?: unknown };
  if (typeof candidate.label !== 'string') return [];
  /* v8 ignore stop */
  return [
    {
      label: candidate.label,
      ...(typeof candidate.description === 'string' ? { description: candidate.description } : {}),
    },
  ];
}

/**
 * Await an external control while making runtime cancellation/timeout authoritative.
 *
 * v8 ignore reasoning for this whole function: the sole caller (controlEffectExecutor,
 * via runStructuredWithPolicy) always passes a live AbortController's signal — never
 * undefined — and the Conductor short-circuits an already-cancelled run before ever
 * dispatching the plan-approval/question effect that reaches here. So `signal` is
 * always defined and never already-aborted at the moment this function runs; the
 * `!signal` early return, the synchronous `signal.aborted` pre-check, and the
 * non-Error/non-string reason fallback are kept for a future control (or a race this
 * function is deliberately defensive against) but are not reachable from today's two
 * callers.
 */
/* v8 ignore start */
async function waitWithSignal<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  const abortError = (): Error =>
    signal.reason instanceof Error
      ? signal.reason
      : new Error(typeof signal.reason === 'string' ? signal.reason : 'Effect cancelled.');
  if (signal.aborted) throw abortError();
  /* v8 ignore stop */
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(abortError());
    signal.addEventListener('abort', abort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      /* v8 ignore start -- both current callers (plan-approval/question gates)
         resolve their promise, never reject it; kept for a future control whose
         `pending` genuinely can. */
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
      /* v8 ignore stop */
    );
  });
}

/** Human labels for the context tiers, for the honest trim notice (R2 B2). */
const TIER_LABELS: Record<ContextTier, string> = {
  system: 'system contract',
  prompt: 'request',
  selection: 'selection detail',
  pinned: 'pinned context',
  history: 'earlier conversation',
  memory: 'project memory',
  skills: 'skills manifest',
  timeline: 'full timeline detail',
  transcript: 'transcript',
};

/**
 * Emit one {@link NotificationEvent} per tier dropped to fit the model's context
 * window — never silent (R2 B2). No-op when nothing was trimmed.
 */
function* trimNotices(
  emit: ReturnType<typeof createTurnEmitter>,
  trimmed: readonly ContextTier[],
): Generator<AiEvent> {
  for (const tier of trimmed) {
    yield emit.notification(
      `Context was large, so the ${TIER_LABELS[tier]} was trimmed to fit the model's window.`,
    );
  }
}

/**
 * One operation as a line an editor can read: the action, WHAT it happened to, and the
 * detail when there is one.
 *
 * The subject is the point. `describeOperation` returns an empty `detail` for anything with
 * no start/end — every caption-style op, among others — so a caller that renders
 * `${action}: ${detail}` unconditionally produced the captured run's completion report:
 *
 *     - Set track caption style:
 *     - Set track caption style:
 *     …eight times, each a dangling colon over nothing.
 *
 * Naming the track instead ("Set track caption style Caption 1") is the difference between a
 * receipt and a shrug. Shared by the tool-result note and the completion report so the two
 * cannot drift into describing the same edit differently.
 */
function operationLine(op: AnyOperation, names?: ProjectNames): string {
  const described = describeOperation(op, names);
  const ref = described.refs[0]?.label;
  const head = [described.action, ref].filter(Boolean).join(' ');
  return described.detail ? `${head} · ${described.detail}` : head;
}

/**
 * A patch's reason when its turn said nothing: what its operations did.
 *
 * The fallback was the literal "Agent step" — which the editor then read on the patch card
 * and the receipt, and which the project's memory of accepted edits kept (run `6cb12e30`
 * stored it for four of its patches, where it told the next run nothing).
 */
function operationsReason(ops: readonly AnyOperation[], names: ProjectNames): string {
  const lines = [...new Set(receiptLines(ops, names).map((line) => line.text))];
  if (lines.length === 0) return 'Agent step';
  const shown = lines.slice(0, OPERATIONS_REASON_LINES).join('; ');
  const more = lines.length - OPERATIONS_REASON_LINES;
  return more > 0 ? `${shown}; and ${String(more)} more` : shown;
}

/** How many distinct operation lines a silent turn's patch reason names. */
const OPERATIONS_REASON_LINES = 3;

/**
 * Summarize applied operations into one past-tense line for a tool-result note /
 * agent log, e.g. `Trimmed Intro.mp4 · 0s–3.2s; Added captions`. Uses `names` to
 * resolve clip/track/asset ids to friendly labels. Returns '' for no ops.
 *
 * ## Why the CALL is named when the operations cannot name it
 *
 * Several tools are higher-level intents that compile down to a shared operation.
 * `auto_emphasize_captions` — "read the transcript, pick the words that carry the meaning,
 * and accent them" — emits one `set_track_caption_style`, exactly like the plain
 * `set_track_caption_style` tool does. Described by its operation alone, both calls produce
 * the identical line:
 *
 *     Set track caption style Caption 1
 *
 * That line is not just a cosmetic mismatch with the activity card, which correctly reads
 * "Emphasising key words in the captions". It is what the RUN remembers: this note is the
 * tool result, the agent log entry, and the `ALREADY APPLIED — do not repeat` row in the
 * state briefing. In the captured run the model therefore could not tell its four styling
 * calls apart from its emphasis attempts; it read "the track style has been set multiple
 * times" turn after turn, kept re-deriving what was still outstanding, and the emphasis it
 * was actually trying to land never did.
 *
 * So when the call's own name is not among the operations it produced, the note leads with
 * what was ASKED FOR and follows with what CHANGED — the same `intent → outcome` idiom the
 * briefing's {@link distil} uses. When the tool and the operation are the same thing
 * (`trim_clip` → `trim_clip`), naming both would only restate it, and the line is unchanged.
 */
/**
 * The sentence `caption_the_edit` owes the run about how its cues will LOOK, or `''`.
 *
 * The tool writes cue text and cue timing. It does not touch the track's design, and its
 * note — one line per operation — never mentioned the omission, so a run had no way to
 * tell a styled caption track from an unstyled one except by reading the track back.
 *
 * Run `e8cb2636` did not read it back. It captioned the edit, told the editor the cues
 * were "already styled to a boxed template", and moved on. Nothing was styled; the claim
 * was invented out of the silence. That is the same shape as every other honesty fix in
 * this file: the fact existed at the moment the note was written and was not put in it.
 *
 * Said only when there is something to say. A track that already carries a style gets no
 * sentence, because there is nothing left to do about it.
 *
 * Exported for tests.
 */
/** Whether a tool answered that the timeline already meets the request ({@link NothingToChangeError}). */
function isNothingToChange(error: unknown): error is ToolInvocationError {
  return error instanceof ToolInvocationError && error.code === 'nothing_to_change';
}

/**
 * What is true of a text or caption look and shows in no operation: fonts that cannot draw the
 * words they were given, and what a whole-track restyle cannot reach
 * (`caption-style-facts.ts#trackStyleNote`). True of a look just set and of one already there.
 */
function lookNote(call: ToolCall, project: Project, exportShapesText: boolean): string {
  return (
    fontCoverageNote(call.name, project, call.arguments, exportShapesText) +
    (call.name === 'set_track_caption_style'
      ? trackStyleNote(project, (call.arguments as { trackId?: unknown }).trackId, exportShapesText)
      : '')
  );
}

export function captionStyleNote(project: Project, trackId: unknown): string {
  if (typeof trackId !== 'string') return '';
  const track = project.timeline.tracks.find((candidate) => candidate.id === trackId);
  if (track === undefined || track.captionStyle !== undefined) return '';
  return (
    ' These cues carry no track style yet, so they render in the plain default look — ' +
    'set_track_caption_style is what gives them a design, and auto_emphasize_captions ' +
    'is what makes individual words pop.'
  );
}

/**
 * How many operation lines a tool-result note spells out before the rest are counted.
 *
 * Unbounded, `caption_the_edit` on a nine-minute talk wrote a 1,399-operation note — every
 * deleted cue and every added one, 44,570 characters — and the run history carries it into
 * every later turn: `s9-live-all`'s `captions-plain` billed 23.6k then 41.4k uncached input
 * tokens per call on the two calls after a re-caption, against 6.7k before it. The model
 * needs what landed and how much; it cannot use seven hundred timestamps.
 */
const NOTE_OPERATION_LINES = 8;

/** One receipt line and the operations it stands for. */
interface ReceiptLine {
  readonly text: string;
  readonly ops: readonly AnyOperation[];
}

/**
 * Operation lines, with the same line from DIFFERENT clips said once with a clip count.
 *
 * A clip is labelled by its source file, so clips cut from one file share a label. Harness
 * run 11's `normalize_exposure` graded three different clips of `passenger.mp4` and its
 * receipt read "Applied color grade passenger.mp4" three times — which says one clip was
 * graded three times. "Applied color grade passenger.mp4 (3 clips)" says what happened.
 * Two operations on the SAME clip keep their own lines: that really is the clip twice.
 */
function receiptLines(ops: readonly AnyOperation[], names?: ProjectNames): ReceiptLine[] {
  const lines = ops.map((op) => ({ op, text: operationLine(op, names), clipId: clipIdOf(op) }));
  const clipsByText = new Map<string, Set<string>>();
  for (const line of lines) {
    if (line.clipId === undefined) continue;
    const clips = clipsByText.get(line.text) ?? new Set<string>();
    clips.add(line.clipId);
    clipsByText.set(line.text, clips);
  }
  const folded = new Map<string, AnyOperation[]>();
  const receipt: ReceiptLine[] = [];
  for (const line of lines) {
    const clipCount = clipsByText.get(line.text)?.size ?? 0;
    if (clipCount < 2) {
      receipt.push({ text: line.text, ops: [line.op] });
      continue;
    }
    const group = folded.get(line.text);
    if (group !== undefined) {
      group.push(line.op);
      continue;
    }
    const ops: AnyOperation[] = [line.op];
    folded.set(line.text, ops);
    receipt.push({ text: `${line.text} (${String(clipCount)} clips)`, ops });
  }
  return receipt;
}

/** The clip an operation targets, when it names exactly one. */
function clipIdOf(op: AnyOperation): string | undefined {
  const clipId = (op as { clipId?: unknown }).clipId;
  return typeof clipId === 'string' ? clipId : undefined;
}

export function summarizeOperations(
  ops: readonly AnyOperation[],
  names?: ProjectNames,
  call?: { readonly name: string; readonly arguments: unknown },
): string {
  const lines = receiptLines(ops, names);
  let outcome: string;
  if (lines.length <= NOTE_OPERATION_LINES) {
    outcome = lines.map((line) => line.text).join('; ');
  } else {
    // The rest by ACTION, so a re-caption reads "Added captions ×694, Deleted range ×700"
    // rather than as a wall of cue times.
    const rest = new Map<string, number>();
    const unshown = lines.slice(NOTE_OPERATION_LINES).flatMap((line) => line.ops);
    for (const op of unshown) {
      const action = describeOperation(op, names).action;
      rest.set(action, (rest.get(action) ?? 0) + 1);
    }
    const tally = [...rest.entries()].map(([action, n]) => `${action} ×${String(n)}`).join(', ');
    const shown = lines
      .slice(0, NOTE_OPERATION_LINES)
      .map((line) => line.text)
      .join('; ');
    outcome = `${shown}; …and ${String(unshown.length)} more (${tally})`;
  }
  if (!call || outcome === '') return outcome;
  if (ops.some((op) => op.type === call.name)) return outcome;
  return `${describeToolCall(call, names)} → ${outcome}`;
}

/**
 * How much of a turn signature stays readable before it is replaced by its digest.
 *
 * A signature is only ever compared for equality and embedded in an idempotency key,
 * which the run contract caps at {@link MAX_IDENTITY_KEY_CHARS} (`run-contracts.ts`'s
 * `identityKeySchema`). Serialising every argument verbatim made that cap a function of
 * how much editing one turn did: a montage turn that cut thirty clips produced a
 * multi-kilobyte key, and the whole run snapshot then failed to parse —
 * `effects.6.idempotencyKey: Too big` — taking the run down with it.
 */
const IDENTITY_PREFIX_RESERVE_CHARS = 160; // room for `${runId}:${planId}:${decisionId}:` plus the eventual digest suffix `boundedKeySegment` appends if the composite key still overflows.
const SIGNATURE_PREFIX_CHARS = MAX_IDENTITY_KEY_CHARS - IDENTITY_PREFIX_RESERVE_CHARS;

/**
 * `@revision` for a call that asks about the timeline, `''` for every other call: the one
 * definition of when the same words are a new question. {@link turnSignature} says why each
 * kind of call falls on its side.
 *
 * @param call - The call, by name.
 * @param revision - The run's applied-work counter when the call was made.
 */
function timelineStamp(call: ToolCall, revision: number | string): string {
  const { role, scope } = classifyTool(call.name, getTool(call.name)?.kind);
  return scope === 'timeline_dependent' && role !== 'mutation' ? `@${String(revision)}` : '';
}

/**
 * A stable, bounded signature of a turn's tool calls (names, arguments, and — for a call
 * whose answer depends on the timeline — the revision it was asked at), used to detect a
 * *spinning* agent: a turn that made no progress and repeats a signature we have already
 * seen make no progress means the model is stuck, so the run should stop. A novel
 * no-progress turn is allowed to continue (e.g. a no-op "organize" when the bin is
 * already tidy, or a first failed call the model can now retry from the surfaced error).
 *
 * Long turns keep a readable head and carry a digest of the whole thing, so two turns
 * that differ only past the cut-off still compare as different.
 *
 * ## Why the revision is part of the signature
 *
 * It was not, and the omission terminated a healthy run. `get_timeline` + `list_assets`
 * with no arguments is the same STRING whether the timeline holds nothing or holds
 * thirty-four clips, so a montage that reads the arrangement between batches — which it
 * must, because applying a patch invalidates its timeline evidence — collides with itself
 * on its second batch and is stopped as a spin. Run `fc10301a` was killed exactly there,
 * with eleven of thirty steps unspent, on a read that had returned an entirely different
 * timeline from the one banked four turns earlier (revision 71 → 75).
 *
 * Only a timeline-dependent QUESTION carries the revision, and the distinction is the
 * whole rule:
 *
 * - A read or inspection is a question, and its answer changes when the timeline does.
 *   Asking it again after the run has landed more work is new work, so the run's applied-
 *   work counter belongs in its identity. Deliberately that counter and not
 *   `project.timeline.revision`: the latter bumps only when an operation changes the
 *   source↔sequence mapping, so a grade or a gain change would leave two genuinely
 *   different `get_clips` answers sharing one signature — the very collision this is for.
 * - A `load_skill` or a `detect_beats` answers the same at every revision, so stamping one
 *   would defeat the guard for the run it was built for — the model asking one unchanging
 *   question forever.
 * - A MUTATION is an intent, not a question. Re-proposing the same edit turn after turn is
 *   repeating yourself whether or not earlier ones landed, and stamping the revision would
 *   make an applying-but-runaway agent look novel every turn to the browser loop's
 *   exact-repeat guard. The streamed run has no such guard (ADR 0199); its repeat skip
 *   compares the revision itself, so the same mutation after another edit still runs.
 */
function turnSignature(calls: readonly ToolCall[], revision: number): string {
  const full = calls
    .map((c) => `${c.name}${timelineStamp(c, revision)}:${JSON.stringify(c.arguments)}`)
    .join('|');
  return boundedKeySegment(full, SIGNATURE_PREFIX_CHARS);
}

/**
 * Read arguments that select a WINDOW into an otherwise fixed body of data, rather than
 * naming a different subject. Dropped from a read's {@link callNoveltyKey} — see there
 * for why — but never from its {@link callMemoKey}.
 */
const WINDOW_ARG_KEYS = new Set(['start', 'end']);

/** Nothing dropped: every argument is part of what the call asks. */
const NO_ARG_KEYS: ReadonlySet<string> = new Set();

/**
 * Analysis arguments that TUNE a call without changing the question it asks: how many
 * results to return, how sensitive the detector is, which slice of an asset to look at,
 * whether to bypass a cache. Dropped from an unasseted analysis call's
 * {@link callNoveltyKey} for exactly the reason a threshold is dropped from an asseted
 * one — asking the same question with a bigger `limit` is the same question.
 *
 * `timeRange` rides here rather than in {@link WINDOW_ARG_KEYS} so the read branch keeps
 * the key it has always produced; the two sets are read by different branches on purpose.
 */
const ANALYSIS_TUNING_ARG_KEYS = new Set([
  'limit',
  'k',
  'threshold',
  'minDuration',
  'refresh',
  'wait',
  'start',
  'end',
  'timeRange',
]);

/**
 * The identity-bearing arguments of a call, rendered as a stable, order-independent
 * string. `drop` names the arguments that do not confer identity.
 */
function identifyingArgs(call: ToolCall, drop: ReadonlySet<string>): string {
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  return Object.keys(args)
    .filter((k) => !drop.has(k))
    .sort()
    .map((k) => `${k}=${JSON.stringify(args[k])}`)
    .join(',');
}

/**
 * The **memo key** for one call: what {@link HostCallContext.evidence} stores a read's
 * result under. Always the FULL arguments, because the memo serves real data back to the
 * model and a coarser key would answer `get_transcript{start:60,end:180}` with the words
 * from `{start:0,end:60}`. Correctness first: novelty accounting is allowed to be
 * approximate, cached data never is.
 */
/**
 * Identity of a call for the redundant-call memo. Exported for tests.
 *
 * `get_frame` is keyed by WHAT it looks at, not how large the picture is: the mission
 * montage ledger shows the model rendering the same six timestamps at 640 px and again at
 * 480 px (11 renders, ~50 s) because the second batch had a different `maxDimension` and so
 * a different memo key. A smaller re-render of a frame the run already holds is redundant
 * by any editorial standard; the stored evidence is recalled instead.
 */
export function callMemoKey(call: ToolCall): string {
  if (call.name === 'get_frame' && call.arguments && typeof call.arguments === 'object') {
    const { maxDimension: _size, ...rest } = call.arguments as Record<string, unknown>;
    return `${call.name}:${JSON.stringify(rest)}`;
  }
  // The track is measured whole, so every `detect_beats` on one asset has one result. Its
  // `start`/`end` choose which beats of it are read out (`music-map.ts`), and the retired
  // `hardSync`/`sensitivity` choose nothing; re-running the engine for either buys nothing.
  if (call.name === 'detect_beats' && call.arguments && typeof call.arguments === 'object') {
    return `${call.name}:${JSON.stringify({ assetId: (call.arguments as Record<string, unknown>).assetId })}`;
  }
  return `${call.name}:${JSON.stringify(call.arguments)}`;
}

/**
 * Take a retired project read again, for a recall of its handle.
 *
 * @returns The current reading's entry, or `undefined` when the handle is not a retired project
 *   read, or what it asked about is no longer in the project.
 */
async function rereadProject(
  evidence: EvidenceStore,
  handle: string,
  ctx: ToolContext,
): Promise<EvidenceEntry | undefined> {
  const expired = evidence.expiredHandle(handle);
  const tool = expired === undefined ? undefined : getTool(expired.source);
  if (expired?.args === undefined || tool?.kind !== 'read' || !tool.read) return undefined;
  const key = callMemoKey({ id: handle, name: expired.source, arguments: expired.args });
  const current = evidence.lookup(key);
  if (current !== undefined) return current;
  try {
    const value = await tool.read(sanitizeToolArgs(tool, expired.args), ctx);
    return evidence.put({
      key,
      source: expired.source,
      descriptor: expired.descriptor,
      data: evidencePayload(expired.source, value),
      args: expired.args,
    });
  } catch {
    // The clip or track it read is gone. The caller's stale notice says what the handle was.
    return undefined;
  }
}

/**
 * The one-phrase answer a VERIFICATION read gives, for its card. `undefined` for every
 * other read, whose card is correctly just the action it performed.
 *
 * These tools exist to answer a yes/no question, and the answer is the reason the run
 * called them. Leaving it out of the card makes a passing check and a failing one
 * indistinguishable at a glance — see the call site.
 */
function readVerdict(toolName: string, value: unknown): string | undefined {
  if (toolName !== 'verify_captions' && toolName !== 'verify_transitions') return undefined;
  if (typeof value !== 'object' || value === null) return undefined;
  const result = value as {
    readonly ok?: unknown;
    readonly issues?: unknown;
    readonly cueCount?: unknown;
    readonly speechCoverage?: unknown;
    readonly transitionCount?: unknown;
    readonly boundaryCount?: unknown;
  };
  if (result.ok !== true && result.ok !== false) return undefined;
  const issues = Array.isArray(result.issues) ? result.issues.length : 0;
  if (result.ok === false) {
    return issues === 1 ? '1 problem' : `${String(issues)} problems`;
  }
  if (toolName === 'verify_captions' && typeof result.cueCount === 'number') {
    return `in sync, ${String(result.cueCount)} cue(s)`;
  }
  if (toolName === 'verify_transitions' && typeof result.transitionCount === 'number') {
    return `all good, ${String(result.transitionCount)} transition(s)`;
  }
  return 'all good';
}

/**
 * The byte-identity of a MUTATING call, with argument order normalised away.
 *
 * {@link callMemoKey} stringifies the arguments as they arrived, so `{clipId, gainDb}`
 * and `{gainDb, clipId}` are two keys for one call. That is harmless for a read memo and
 * useless here: run `137d8fd0` sent `adjust_audio` with the same clip and the same −12 dB
 * fifteen times in one order and ten times in the other, and a key that cannot see through
 * the ordering cannot see that they are the same instruction.
 *
 * Only the top level is sorted — a nested params object's order is the model's own and
 * has never varied in a captured run, and recursing would cost more than it buys.
 */
function appliedCallKey(call: ToolCall): string {
  const args = call.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return `${call.name}:${JSON.stringify(args)}`;
  }
  const record = args as Record<string, unknown>;
  const sorted = Object.keys(record)
    .sort()
    .map((key) => [key, record[key]] as const);
  return `${call.name}:${JSON.stringify(Object.fromEntries(sorted))}`;
}

/**
 * The **novelty key** for one call: what the reducer uses to decide whether this call
 * could have taught the model anything it did not already have (see `TurnCallFact`).
 * Deliberately coarser than both {@link turnSignature} and {@link callMemoKey}: it
 * answers "is this a new question?", not "is this the same bytes?".
 *
 * Coarser for **analysis** tools that name an asset — keyed by `name + assetId`,
 * dropping the tuning arguments. That is the precise fix for the spin the no-progress
 * guard exists to catch: `analyze_silence` on the same track at one threshold, then two more,
 * is the same question asked three ways, and re-analysing the same media cannot
 * reveal something new about it. Analysing a DIFFERENT asset is genuinely new, and
 * keying on the asset keeps it so.
 *
 * An analysis that names NO asset is keyed by its identity-bearing arguments instead
 * (`query`, `kind`, `orientation`, …) minus {@link ANALYSIS_TUNING_ARG_KEYS}. The
 * premise above — "re-analysing the same media cannot reveal something new" — has no
 * media to stand on for a catalogue search, and reading it as `name:*` meant every
 * search a run ever made was the same question. The body names the run that killed.
 *
 * Coarser for **reads** in the same spirit, and for a failure seen in the wild that the
 * analysis rule alone did not cover: a run that re-read the transcript every turn at a
 * different window (`{0,60}` → `{0,120}` → `{60,180}` → …) looked novel on every turn,
 * reset the stall streak on every turn, and researched until the step cap without ever
 * editing. Window arguments ({@link WINDOW_ARG_KEYS}) therefore do not confer novelty —
 * re-reading a different slice of the same unchanged transcript is the same question,
 * exactly as re-running the same analysis at a new threshold is. Identity-bearing
 * arguments (`clipId`, `assetId`, `name`, …) are KEPT, so reading a different clip, asset
 * or skill stays genuinely novel.
 *
 * A question about the TIMELINE also carries the run's applied-work counter
 * ({@link timelineStamp}): a finishing pass re-reads the cut after the run's own edits, and
 * each answer is new. Without it, four turns of checking the work ended the run as stalled.
 * Asked twice with no edit between, it is still one question.
 *
 * Note this only governs how much *runway* a repeat buys the run. The model still gets
 * correct, fresh data for the window it asked for — that is {@link callMemoKey}'s job.
 */
/**
 * The question an `ask_user` call is putting to the editor, or `undefined` when the call
 * is not an ask (or its arguments do not parse). Pure — used to emit the `ask` event
 * before the turn blocks; the authoritative validation stays in `runAgentCall`, which
 * fails the call's own card when the model malformed it.
 */
function askQuestionFor(
  call: ToolCall,
): { question: string; options?: readonly AskOption[] } | undefined {
  const tool = getTool(call.name);
  if (tool?.kind !== 'ask') return undefined;
  try {
    return tool.parse(sanitizeToolArgs(tool, call.arguments)) as {
      question: string;
      options?: readonly AskOption[];
    };
  } catch {
    return undefined;
  }
}

export function callNoveltyKey(call: ToolCall, revision: number | string = 0): string {
  const tool = getTool(call.name);
  const asked = `${call.name}${timelineStamp(call, revision)}`;
  // `add_sticker` is analysis-KIND only because the desktop host runs it; it PLACES a sticker,
  // and its `start`/`end` say where, not how closely to look. Dropped as tuning arguments, the
  // same emoji at two moments keyed as one call and the second placement "learned nothing".
  if (call.name === 'add_sticker') return `${asked}:${identifyingArgs(call, NO_ARG_KEYS)}`;
  // The model's plan tells the run nothing about the footage or the timeline — the model
  // wrote it. Keyed on the name alone, so rewriting the plan never reads as LEARNING (only
  // the run's first call is ever first-seen) and a run that does nothing but re-plan still
  // reaches the stall guard. What a plan change DOES buy is decided by the conductor's
  // done rule, which reads the plan itself (`kernel/model-plan.ts#modelPlanDigest`).
  if (call.name === 'update_plan') return call.name;
  if (tool?.kind === 'analysis') {
    const assetId = (call.arguments as { assetId?: unknown }).assetId;
    // An asseted analysis keys on the asset alone — see the doc above: re-running
    // `analyze_silence` on the same track at a new threshold is one question asked twice.
    if (typeof assetId === 'string') return `${asked}:${assetId}`;
    // An analysis with NO asset is a different animal, and collapsing it to `name:*` was
    // a real, run-ending bug. `search_music` / `search_stock` / `search_media` /
    // `search_visual` / `find_similar` are `analysis`-kind but take no `assetId`: their
    // whole identity is the `query`. Every search a run made therefore shared one key,
    // so the SECOND search of a run — however different its query, however many new
    // tracks or clips it returned — was scored "learned nothing new". A captured run
    // (`f1d5285e`) searched music four times with four queries, was credited with
    // nothing for three of them, hit `STALL_CONFIRM_TURNS` on turn four and terminated
    // having applied no edit. A request that needs many searches (80–120 stock clips for
    // a montage) could not survive its own second turn.
    //
    // So key on what the call actually asks — the query, the media kind, the orientation
    // — minus the tuning arguments that do not change the question
    // ({@link ANALYSIS_TUNING_ARG_KEYS}). The spin this branch exists to catch is
    // untouched: a re-run of the SAME query still produces the same key, and an
    // argument-free analysis (`map_footage` over the whole project) still collapses to
    // one key exactly as before.
    return `${asked}:${identifyingArgs(call, ANALYSIS_TUNING_ARG_KEYS)}`;
  }
  if (tool?.kind === 'read') {
    return `${asked}:${identifyingArgs(call, WINDOW_ARG_KEYS)}`;
  }
  return `${asked}:${JSON.stringify(call.arguments)}`;
}

/**
 * The specific {@link RunStatus} a turn's tool calls honestly represent (C2,
 * plan/ORCHESTRATOR-GAP-CLOSURE.md): `reading` when every call is a plain data read,
 * `searching` when every call is read/analysis with at least one ffmpeg-backed
 * analysis call (detect_beats/analyze_silence/… — closer to "searching the media"
 * than a plain read), and `running_tool` for anything else — a mutating/action call,
 * a mix that includes one, or an unknown/unavailable tool name (conservative
 * default: never claims a more specific status for a call that isn't even a real,
 * resolvable tool).
 */
function statusForToolCalls(calls: readonly ToolCall[]): RunStatus {
  const kinds = calls.map((c) => getTool(c.name)?.kind);
  // A question outranks whatever else the turn is doing: the run is about to STOP and
  // wait for a person, and saying "Reading…" while it does would be a lie.
  if (kinds.includes('ask')) return 'awaiting_answer';
  if (kinds.every((k) => k === 'read')) return 'reading';
  if (kinds.every((k) => k === 'read' || k === 'analysis')) return 'searching';
  return 'running_tool';
}

export { ToolInvocationError };

/** Optional collaborators the host injects into an {@link Orchestrator}. */
export interface OrchestratorOptions {
  /**
   * The host ships the whole sticker library (the desktop installer's packaged set, plan/elements
   * EL6b): `search_elements` then offers every sticker `add_sticker` can place here.
   */
  readonly packagedStickers?: boolean;
  /**
   * Whether the engine that will render the export shapes text (`shapesText` on its `/health`,
   * ADR 0210). Read when a result is written, because the engine can come up after the host. Left
   * out, or false, a caption or text overlay in Hindi, Arabic, Thai and the like is reported as
   * one the export draws wrong (issue #172).
   */
  readonly exportShapesText?: () => boolean;
  /**
   * Runs analysis/action tools on the host (engine sidecar). Without it such
   * calls fail honestly — the orchestrator NEVER fabricates a host result.
   */
  readonly executor?: HostToolExecutor;
  /**
   * Tools this host has switched OFF — a kill switch such as RD2.1's AI masking flag
   * (`masking/feature-flag.ts`). Read on every request, so a switch flipped at runtime holds
   * from the next one.
   *
   * Unioned with the executor's `unroutableTools` and enforced in EVERY mode: not offered to
   * the model in agent, question, edit or autocomplete, and refused if a call names one
   * anyway. It is not an executor method because a host may have no executor (the browser
   * with no sidecar configured), and a kill switch that depended on one would switch nothing
   * there.
   */
  readonly disabledTools?: () => Iterable<string>;
  /**
   * Dev/debug affordance (P7.3, plan/AGENT-NATIVE-COMPLETION-PLAN.md): when true, every
   * effect an agent run executes is captured via
   * `createRecordingEffectRuntime` and, once the run settles, handed to
   * {@link OrchestratorOptions.onRecording} — a dev console or test can then replay it
   * with `createReplayEffectRuntime` and **zero** provider/host calls (`replay.ts`).
   * OFF by default (no cost in the common path); not a replay UI/inspector — that
   * dev panel is P7.5, explicitly out of scope here.
   */
  readonly recordEffects?: boolean;
  /** Receives the just-completed run's {@link RunRecording} when `recordEffects` is on. */
  readonly onRecording?: (recording: RunRecording) => void;
  /**
   * Eval affordance (goal.md Phase 0, `scripts/mission-baseline.mjs --replay`): build each
   * run's {@link EffectRuntime} from a recording instead of the live provider/executor —
   * `createReplayEffectRuntime(recording)` — so a golden case can be re-scored with zero
   * model or host calls. A factory, because a replay runtime holds a cursor and each run
   * needs a fresh one. Composes with `recordEffects`. Never set by a product host.
   */
  readonly replayRuntime?: () => EffectRuntime;
  /** Awaited durable audit observer for every fine-grained runtime effect. */
  readonly effectObserver?: EffectRuntimeObserver;
  /**
   * Per-{@link ModelTier} provider overrides (goal.md Workstream E): the cheap, mechanical
   * calls need not run on the model the editing turns need. Today exactly one call is
   * stamped `tier: 'small'` — the ADR 0055 route classifier — so a host that sets
   * `FRAMEPILOT_TIER_SMALL_*` pays small-model prices for routing and nothing else.
   *
   * Opt-in and normally absent: hosts build it from `resolveTierProviderConfigs`, which
   * returns no entries unless those variables are set. With it absent every call runs on
   * the constructor's provider, exactly as before.
   *
   * `replayRuntime` bypasses this by design — a replayed run makes no provider calls at
   * all, so which provider WOULD have served a tier is not a question it can answer.
   */
  readonly tierProviders?: Partial<Record<ModelTier, AiProvider>>;
}

/** Per-call host context threaded through {@link Orchestrator.runAgentCall}. */
interface HostCallContext {
  /** The run's vision reviewer, for the one look an AI mask may get (masking/spot-check.ts). */
  readonly maskSpotCheck?: MaskSpotCheckControls;
  /** The run's evidence route, for the render a solved grade is measured on before it is written. */
  readonly temporalEvidence?: TemporalEvidenceAcquirer;
  /** The run's abort signal — Stop cancels an in-flight host tool too. */
  readonly signal?: AbortSignal;
  /** The sole execution boundary for host I/O, deduplication, and durable observation. */
  readonly effectRuntime: EffectRuntime;
  /**
   * The run's evidence store (`kernel/evidence-store.ts`): every read's full payload,
   * keyed by call and reachable by handle for the rest of the run.
   *
   * Two jobs at once, and it must do both. As a **memo**, a repeat read on unchanged
   * state is answered from here and marked non-novel, so re-reading teaches the reducer
   * nothing and costs nothing. As a **retrieval surface**, the payload stays available —
   * a hit returns the data, and `recall_evidence` can fetch more of it later. The old
   * `readCache` did only the first job while claiming the second ("this is already in
   * your context"), which is how the agent ended up with no path back to its own
   * findings.
   *
   * Invalidation is scoped to what an applied patch actually changed, not blanket —
   * see {@link EvidenceStore.invalidate}. Paths without a store simply re-execute reads,
   * which is always safe (reads are side-effect free).
   */
  readonly evidence?: EvidenceStore;
  /**
   * Every MUTATING call this run has already applied, by byte-identity
   * ({@link appliedCallKey}).
   *
   * A per-run mutable ledger rather than a field on the Orchestrator, which serves
   * concurrent runs and must not hold it.
   *
   * WHY it exists: a repeat of an applied edit is not caught by anything else. The turn
   * loop's `appliedPatchIds` compares PATCHES, and a re-placement lands on a different
   * lane so its patch id differs; `seenFailureKeys` only remembers refusals. Run
   * `137d8fd0` therefore applied **66 mutating calls that were byte-identical repeats of
   * an edit it had already made** — the same −12 dB on the same clip fifteen times, the
   * same transition nine times, the same colour grade four times, `add_track "captions"`
   * four times. The user's timeline came out with nineteen video layers for a
   * sixty-second edit, the same stock clip on three of them, and the music bed and the
   * title card each placed twice.
   */
  readonly appliedCalls?: Set<string>;
  /**
   * The run's analysis budget (plan B5.4). Threaded into the host executor so a
   * capped call (frames extracted, ffmpeg seconds, transcription minutes) that
   * would exceed the per-run budget fails honestly instead of running. Non-optional:
   * every `HostCallContext` this file constructs threads the run's up-front
   * `createAnalysisBudget()` result — never a budget-less call.
   */
  readonly analysisBudget: AnalysisBudget;
  /**
   * The run's history, which holds the playbooks it loaded (ADR 0057). A skill is
   * therefore fetched ONCE: a repeat `load_skill` is answered by pointing at the copy
   * already in context instead of re-pasting multiple KB into the turn's log note.
   * Non-optional for the same reason as {@link analysisBudget}: every `HostCallContext`
   * this file constructs threads the run's history.
   */
  readonly history: RunHistory;
  /**
   * Per-run ledger of the tool domains this run has pinned (progressive disclosure —
   * see `tool-domains.ts`). Only the core set is advertised up front, unless the provider
   * caches the prompt prefix (`initialToolDomains`); `load_tools` adds
   * a domain here and it stays for the rest of the run, exactly as a loaded skill does.
   * Non-optional for the same reason as {@link history}: every `HostCallContext`
   * this file constructs threads the run's ledger.
   */
  readonly loadedToolDomains: Set<ToolDomain>;
  /**
   * The model's plan as the run holds it at this call: the conductor's list when the turn
   * began, updated by each `update_plan` call the turn makes (they are serial). An update is
   * merged into it rather than replacing it (`kernel/model-plan.ts#mergeModelPlan`, AL44), so
   * the handler has to know what the plan said. Absent on surfaces that hold no plan.
   */
  readonly modelPlan?: { items: readonly ModelPlanItem[] | undefined };
  /**
   * Resolves the model's own questions (P12). Optional on purpose: only a surface with a
   * live editor in front of it can answer, so the non-streaming paths leave it out and
   * `ask_user` degrades honestly rather than inventing what the editor "said".
   */
  readonly askUser?: AskUser;
  /**
   * Records a durable note for later runs (see `AgentRunControls.rememberDecision`).
   * Optional and fire-and-forget: absent ⇒ nothing is recorded.
   */
  readonly rememberDecision?: (note: { readonly title: string; readonly body: string }) => void;
}

/** What one tool call settled to — {@link Orchestrator.runAgentCall}'s result. */
interface AgentCallOutcome {
  ops: AnyOperation[];
  note: string;
  summary: string;
  /**
   * What this call CONCLUDED, for `distil` to record as a fact — as opposed to
   * {@link summary}, which is the short action label the tool card shows.
   *
   * They are the same string for most calls, and for an in-process read they must not
   * be: a read's `summary` is its descriptor ("Reading the timeline"), so the fact
   * `distil` built read "Reading the timeline → Reading the timeline". A run's whole
   * memory of what it had learned was a list of restatements of what it had DONE, which
   * is why a real montage run re-derived the project's shape on six consecutive turns,
   * re-read the media bin it had already read, and spent 391 seconds in one thinking
   * block. The digest that belongs there was already being computed one line away, for
   * the run history. Absent ⇒ `summary` is the conclusion too.
   */
  finding?: string;
  status: ToolStatus;
  data?: unknown;
  /**
   * This `failed` outcome came from the run's DETERMINISTIC refusal path — schema
   * validation of the arguments, or the per-call validator probe — so the same call
   * against the same arrangement is refused with the same sentence every time.
   *
   * The discriminator has to exist, and it has to be opt-in. `status: 'failed'` alone is
   * shared by around twenty return sites in this file, most of them HOST outcomes: a
   * sidecar restart, a download timeout, a provider 5xx. Those are transient, and
   * remembering one as proof that a tool cannot work would be a worse bug than the retry
   * loop the memory exists to stop. So a failure is transient unless the branch that
   * produced it says otherwise here.
   *
   * A HOST outcome says otherwise the only way it can — by declaring a
   * {@link HostToolOutcome.refusalCause}, which the host-tool branch converts into this
   * flag. That is a policy verdict the host read off the project (ADR 0140's picture rule,
   * checked before the download), not work that failed, and it is the whole of the
   * exception: an undeclared host `failed` is still transient however often it repeats.
   *
   * Consumed by `executeToolCalls` to build `TurnCallFact.failureKey`; absent ⇒ nothing
   * about this failure is remembered for the rest of the run.
   */
  deterministicFailure?: boolean;
  /**
   * The call was WITHHELD — by the stage, the recovery turn, the candidate bank, or the
   * pin cap — rather than answered. Its note is a policy sentence, not a finding, and
   * `distil` must not file it under "ESTABLISHED — do not gather again": run `cc907070`
   * carried "search_stock withheld — place what this run already found" and "detect_beats
   * held back — this turn is for acting" into its next session as facts about the footage.
   */
  withheld?: boolean;
  /**
   * The call landed nothing because the timeline **already said what it asked for** —
   * distinct from landing nothing because something went wrong. See the no-change branch
   * in `runAgentCall`, and {@link applyAgentTurn}'s use of it: a turn that is satisfied
   * did not fail, and filing it as failed is the lie that had run `35746d4c` told twenty-
   * four times that its captions had failed while they sat on the timeline.
   */
  satisfied?: boolean;
  /**
   * This call put a question to the editor. See {@link applyAgentTurn}: a turn that asks
   * does not apply its own edits, because every operation in it was composed by the same
   * model response that asked, and therefore before any answer existed.
   */
  askedQuestion?: boolean;
  /**
   * Which RULE refused this call, when a policy refusal named one
   * (`tool-refusal.ts#RefusalCause`). `deterministicFailureKey` keys run memory on this
   * in preference to the sentence, because a refusal sentence is written to be acted on
   * and therefore varies with the placement: run `369e8c82` was refused ADR 0140's
   * picture-over-picture rule four times and banked four keys. Absent ⇒ the failure is
   * remembered by its text, exactly as before.
   *
   * Set from the thrown {@link ToolInvocationError} on the in-process path, and from
   * {@link HostToolOutcome.refusalCause} when a HOST declared one — one vocabulary, so a
   * rule refused before a download and the same rule refused after it are one key.
   */
  refusalCause?: RefusalCause;
  /**
   * The text {@link deterministicFailureKey} should key on, when it must differ from the
   * sentence the model reads.
   *
   * A refusal's sentence carries the REMEDY, and a good remedy names things that vary
   * with the project — the tracks that would have worked, the ids that do exist. Keying on
   * it then makes the same refusal of the same argument look new every time the project
   * moves. `add_music`'s empty-duck refusal is the captured case: appending the candidate
   * track list (a strictly better refusal) meant placing a clip on an UNRELATED track gave
   * the identical rule a fresh key, so the repeat guard could not fire.
   *
   * Absent ⇒ `data` is the identity, exactly as before. Same separation as
   * `conductor.ts`'s `rejectionKey` beside its `rejection`: guards key on this, humans
   * read the sentence.
   */
  failureKeyText?: string;
  /** The working copy advanced by this call's validated ops (mutating calls only). */
  project?: Project;
  /**
   * How many proposed ops this call lost (drives the empty-run notice AND the ledger).
   *
   * Non-zero is the ONLY route a call that landed nothing has into the run's durable
   * account of itself: the conductor reads it as `lostOpsPerCall` and files the turn as a
   * `failed` operation whose reason is {@link AgentCallOutcome.note}. Absent ⇒ the run
   * reports as though the call never tried.
   *
   * The unit is operations where operations were built (`ops.length`, the validator
   * probes and the generic mutate path), and one where the call was refused before it
   * built any — one refused call being one thing the run could not do.
   */
  rejectedOpCount?: number;
  /**
   * Why this call did not go through, in the EDITOR's words — the tool's own
   * `ToolRefusalError.editorReason` when it gave one. Absent ⇒ the reason shown is the
   * first statement of the model-facing failure (`editor-reason.ts#whyNotApplied`).
   * Never read by the model: {@link note} is its copy.
   */
  editorReason?: string;
  /**
   * How many of this call's applied ops are DERIVED fan-out rather than model-composed
   * choices, and so do not count against the blast-radius bounds. See
   * `ToolSpec.derivedFanOut`. Absent ⇒ zero.
   */
  derivedOpCount?: number;
  /**
   * The run's memo served this call — no engine work ran and no new information
   * arrived. Absent ⇒ false. Feeds the reducer's productive/spinning split.
   */
  fromCache?: boolean;
  /**
   * Images this call produced (`get_frame`), which the run history then
   * carries as real image content. Never enters `note` — see `HostToolOutcome.images`.
   */
  images?: readonly AiImage[];
  /**
   * The plan this `update_plan` call recorded (`kernel/model-plan.ts`). Carried out of the
   * call rather than written to a ledger here: the plan belongs to the conductor, which
   * decides from it whether a reply ends the run, so `executeToolCalls` shows it to the
   * editor and hands the turn's last one to the reducer.
   */
  modelPlan?: readonly ModelPlanItem[];
}

/**
 * `{ derivedOpCount }` when this tool's fan-out is the project's, not the model's.
 *
 * One helper because the op-producing returns come in two shapes — the generic
 * `operationsFor` path and the host-backed branches (`transcribe`, `remove_silences`,
 * `add_music`, `add_stock`) — and the first version of this stamped only the generic one.
 * `remove_silences` is where that mattered: it emits one ripple_delete per measured
 * silence, ~250 on a twenty-minute interview, so the bound meant to stop a runaway model
 * was again a ceiling on recording length. See `ToolSpec.derivedFanOut`.
 */
const derivedOps = (name: string, ops: readonly unknown[]): { derivedOpCount?: number } => {
  const tool = getTool(name);
  if (tool?.derivedFanOut === true) return { derivedOpCount: ops.length };
  const companions = tool?.derivedOpTypes;
  if (companions === undefined || companions.length === 0) return {};
  const count = ops.filter((op) =>
    companions.includes((op as { readonly type?: unknown } | null)?.type as string),
  ).length;
  return count > 0 ? { derivedOpCount: count } : {};
};

/** Bound a JSON value to a short single-line preview for model-facing notes. */
function previewJson(value: unknown, max = 240): string {
  const data = JSON.stringify(value) ?? 'null';
  return data.length > max ? `${data.slice(0, max)}…` : data;
}

/**
 * Analysis-result preview cap. Wider than {@link previewJson}'s 240-char default so a
 * detect_beats/analyze_silence payload's numbers survive in the fed-back note instead
 * of being sliced off (the same class of bug as the read digest below).
 */
const ANALYSIS_PREVIEW_MAX = 1200;

/**
 * How many records (assets, folders, clips, transcript words) a read digest lists in
 * full before collapsing the tail to a count. A read exists to hand the agent REAL ids;
 * capping by RECORD COUNT (not characters) guarantees whole ids are never cut mid-token,
 * and the "N more" tail tells the model to narrow (filter) rather than invent ids.
 */
const READ_DIGEST_MAX_ITEMS = 300;

/**
 * The same cap for WORD-level transcript reads, which are a different scale of record.
 *
 * 300 is the right bound for ids: a library of 300 assets is a large library, and a run
 * that needs the 301st can filter. A transcript is not like that. The north-star case
 * (`.agents/rules/product-discipline.mdc` §1) is a 5–15 minute recording, which is
 * 750–2,250 words, and the whole point of Phase 1 is that the model chooses its hook from
 * the WHOLE recording rather than from its first 40%. Capping at 300 would have swapped a
 * 25-word keyhole for a 300-word one.
 *
 * 2,000 covers the north-star case in full at roughly 20k tokens — real money, but money
 * spent on the one thing the model cannot reason without, and only when it explicitly asks
 * for the transcript. Past that the tail says how many words were dropped and how to read
 * them, and the tool description already tells the model to read a long recording in
 * windows.
 */
const WORD_DIGEST_MAX_ITEMS = 2000;

/**
 * Visual evidence is much denser than an id listing: each packet can carry a scene
 * caption plus overlapping dialogue. Keep a useful time-ordered/ranked window, then
 * drop whole packets with an explicit tail rather than cutting JSON mid-caption.
 */
const VISUAL_DIGEST_MAX_PACKETS = 24;

const round2 = (n: number): string => (Math.round(n * 100) / 100).toString();

/**
 * The arrangement in one line, computed from a project rather than read back from a tool.
 *
 * This is the sentence `get_timeline` would have produced, and it exists so a run that
 * just applied a patch does not have to spend a turn asking what it did. The revision
 * bump correctly invalidates every timeline fact the run held (a cut moves the ids the
 * next patch is written against) — but the run authored that cut and is handed the
 * resulting project, so the knowledge is already in hand and only the bookkeeping said
 * otherwise. Run `fc10301a` alternated apply / re-read for its entire second half.
 *
 * Deliberately the same shape as `get_timeline_summary`'s digest — sequence length, track
 * and clip counts, then a row per track with its span — so a run that reads the tool and a
 * run that reads this fact hold the timeline in the same terms.
 *
 * A video track nothing placed on could be SEEN on says so on its own row. Run `369e8c82`
 * read `b_roll [video] empty; v_main [video] 1 clips 0–49.77s` every turn and took the
 * invitation four times, because the narration on `v_main` covers the whole sequence and
 * `b_roll` sits behind it. Under ADR 0169 the placement is no longer refused — `add_clip`
 * lifts a full-frame shot onto a new front layer — but the row still has to say so, because
 * this line is what the run PLANS from and a lane that shows nothing must not read as one
 * that does.
 *
 * Bounded by construction: one row per track, and a project has few of those.
 */
export function arrangementLine(project: Project): string {
  const tracks = project.timeline.tracks;
  const clipCount = tracks.reduce((total, track) => total + track.clips.length, 0);
  const end = tracks.reduce(
    (max, track) => track.clips.reduce((m, clip) => Math.max(m, clip.end), max),
    0,
  );
  const blocked = tracksCoveredByPictureInFront(project);
  const rows = tracks
    .map((track) => {
      // Same words `get_timeline_summary`'s `hiddenBehindPicture` flag stands for, so the
      // constraint the run reads here and the answer it gets from the tool are one rule.
      const noRoom = blocked.has(track.id)
        ? ` — hidden behind picture 0–${round2(end)}s (a clip added here lands on a new front layer)`
        : '';
      // The mix role and flags are part of the arrangement: the role is what
      // `professional_audio` ducks by, and a run that cannot see it re-labels the same track
      // every turn; a muted track that reads like a heard one gets captioned and ducked under.
      const kind = trackBracket(track);
      if (track.clips.length === 0) return `${track.id} ${kind} empty${noRoom}`;
      const first = track.clips.reduce((m, c) => Math.min(m, c.start), Infinity);
      const last = track.clips.reduce((m, c) => Math.max(m, c.end), 0);
      return `${track.id} ${kind} ${String(track.clips.length)} clips ${round2(first)}–${round2(last)}s${noRoom}`;
    })
    .join('; ');
  return `Timeline now: sequence ${round2(end)}s, ${String(tracks.length)} tracks, ${String(clipCount)} clips — ${rows}`;
}
const round3 = (n: number): string => (Math.round(n * 1000) / 1000).toString();
const round4 = (n: number): string => (Math.round(n * 10_000) / 10_000).toString();

/**
 * One line per asset: id + kind + duration + folder + filename, then what `list_assets` knows of
 * its picture: the bars baked into it and where its subject is. Ids are never elided.
 */
function assetLine(
  a: Asset & { readonly blackBars?: string; readonly subject?: string },
  name: string,
): string {
  // A sticker is an image the agent must never treat as footage (plan/elements G9).
  const parts = [a.id, isElementAsset(a) ? 'sticker' : a.kind];
  if (typeof a.durationSeconds === 'number') parts.push(`${round2(a.durationSeconds)}s`);
  if (a.folderId) parts.push(`in:${a.folderId}`);
  return [`${parts.join(' ')} (${name})`, a.blackBars, a.subject].filter(Boolean).join(' · ');
}

const folderLine = (f: Folder): string =>
  `${f.id} "${f.name}"${f.parentId ? ` under ${f.parentId}` : ''}`;

const clipLine = (c: Clip): string =>
  [`${c.id} asset=${c.assetId} ${round2(c.start)}–${round2(c.end)}s`, treatmentSummary(c)]
    .filter((part) => part !== undefined)
    .join(TREATMENT_SEPARATOR);

/**
 * One line per clip record that carries SOURCE timing — the `get_clips` row shape and the
 * `get_timeline_map` span shape, which differ only in their id field and their tail.
 *
 * Why source in/out is spelled out rather than left in the JSON: the sequence half of a
 * clip's timing reaches the model from three places (the context block's
 * `clipId[start–end s]`, `get_timeline`'s digest, this line), and the source half reached
 * it from none of them once the payload was cut. A run asked to vary where each clip
 * STARTS IN ITS ASSET was then reading the millisecond suffix of the clip id as if it were
 * a source offset — it encodes the timeline start (`deriveClipId`), so that guess is a
 * trap, and the only cure is to print the real number.
 *
 * `speed` is shown only when it is not 1x: at 1x it is noise on every row, and off 1x it
 * is the reason source and sequence spans disagree. A row that carries `treatments`
 * (`clip-treatments.ts`) has the speed worded in them, so it is not said twice.
 */
function sourceTimedClipLine(record: Record<string, unknown>): string {
  const id = String(record.id ?? record.clipId ?? 'unknown-clip');
  const num = (value: unknown): string => (typeof value === 'number' ? round2(value) : '?');
  const speed = typeof record.speed === 'number' ? record.speed : 1;
  const treatments =
    typeof record.treatments === 'string' ? `${TREATMENT_SEPARATOR}${record.treatments}` : '';
  const rate = speed === 1 || treatments !== '' ? '' : ` ×${round2(speed)}`;
  const effects =
    typeof record.effectCount === 'number' && record.effectCount > 0
      ? ` fx=${record.effectCount}`
      : '';
  const keyframes =
    typeof record.keyframeCount === 'number' && record.keyframeCount > 0
      ? ` kf=${record.keyframeCount}`
      : '';
  return (
    `- ${id} asset=${String(record.assetId ?? '?')} track=${String(record.trackId ?? '?')} ` +
    `seq ${num(record.start)}–${num(record.end)}s ` +
    `src ${num(record.sourceStart)}–${num(record.sourceEnd)}s${rate}${effects}${keyframes}${treatments}`
  );
}

/** The records of a clip-listing payload, or `undefined` when this is not one. */
function clipRecords(
  obj: Record<string, unknown>,
  key: string,
): Record<string, unknown>[] | undefined {
  const value = obj[key];
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : undefined;
}

/**
 * Render up to {@link READ_DIGEST_MAX_ITEMS} records, then collapse the remainder to a
 * "(… N more …)" line so a huge library/timeline stays bounded WITHOUT silently cutting
 * a partial JSON that reads as complete. `narrow` (when given) tells the model how to
 * see the omitted records instead of guessing at them.
 */
function boundedRecords<T>(
  items: readonly T[],
  render: (item: T) => string,
  noun: string,
  narrow?: string,
  limit: number = READ_DIGEST_MAX_ITEMS,
): string {
  if (items.length === 0) return `no ${noun}`;
  const lines = items.slice(0, limit).map(render);
  if (items.length > limit) {
    const omitted = items.length - limit;
    lines.push(`(… ${omitted} more ${noun} not shown${narrow ? `; ${narrow}` : ''})`);
  }
  return lines.join('\n');
}

/**
 * Digest a verification report: the verdict, then the issue KINDS with counts, then one
 * worked example of each.
 *
 * WHY not previewJson: `verify_captions` and `verify_transitions` had no digest arm, so
 * both fell to a 1200-escaped-character JSON slice — and because `briefing.ts#distil`
 * takes the FIRST LINE of a digest as the run's durable fact, the run's memory of its own
 * verification became `{"ok":false,"issues":[{"code":"caption_spans_cut","clipId":"cap…`,
 * cut mid-string. A run cannot act on that: it knows something failed and not what.
 *
 * Forty cues with two problems each is also sixty-eight lines of near-identical prose,
 * which is the other half of the same defect — a report nobody can read is a report
 * nobody acts on. Grouping by code answers "what is wrong here" in one line and keeps
 * one full detail per kind so the fix is still specific.
 */
function verificationDigest(obj: Record<string, unknown>, subject: string): string | undefined {
  // Absent `issues` is not "no issues" — it is a payload of a different shape, and saying
  // "verified clean" about one would be the exact dishonesty this module exists to end.
  // Undefined hands the caller back to the bounded JSON preview.
  if (!Array.isArray(obj.issues)) return undefined;
  const issues = obj.issues as Record<string, unknown>[];
  const count = typeof obj[`${subject}Count`] === 'number' ? obj[`${subject}Count`] : undefined;
  const checked =
    count === undefined ? '' : `, ${String(count)} ${subject}${count === 1 ? '' : 's'} checked`;
  if (obj.ok === true || issues.length === 0) {
    return `verified clean${checked}`;
  }
  const byCode = new Map<string, Record<string, unknown>[]>();
  for (const issue of issues) {
    const code = String(issue.code ?? 'unknown');
    byCode.set(code, [...(byCode.get(code) ?? []), issue]);
  }
  const kinds = [...byCode.entries()].sort((a, b) => b[1].length - a[1].length);
  const head = `NOT verified${checked} — ${issues.length} issue${
    issues.length === 1 ? '' : 's'
  } of ${kinds.length} kind${kinds.length === 1 ? '' : 's'}: ${kinds
    .map(([code, group]) => `${group.length}x ${code}`)
    .join(', ')}`;
  const examples = kinds.map(([code, group]) => {
    const first = group[0] as Record<string, unknown>;
    return `${code}: ${String(first.detail ?? '')}`;
  });
  return [head, ...examples].join('\n');
}

/**
 * Digest a catalog whose IDS are the deliverable, grouped by category.
 *
 * `apply_effect` and `add_transition` refuse an id that is not in the catalog — correctly
 * — so a catalog the model cannot read whole is a catalog it cannot use, and it is right
 * to refuse to guess. This is the same defect ADR 0128 fixed for
 * `discover_caption_styles`, on the two sibling catalogs it did not reach.
 */
/**
 * `search_elements` rows as one line each (plan/elements EL5.6): the id add_shape takes, how it
 * is placed, its knobs with ranges and its styles — every id survives, tags do not. The generic
 * JSON preview cut twelve rows off mid-record.
 */
function elementSearchDigest(obj: Record<string, unknown>): string | undefined {
  if (!Array.isArray(obj.results)) return undefined;
  const rows = obj.results as Record<string, unknown>[];
  if (rows.length === 0) {
    return (
      (typeof obj.note === 'string' ? `${obj.note} ` : '') +
      `nothing matches "${String(obj.query ?? '')}" — try a plainer word (fire, party, check, ` +
      'box, arrow, star, bubble) or list a collection or category with an empty query'
    );
  }
  const lines = rows.map((row) => {
    if (row.kind === 'sticker') {
      return `- ${String(row.elementId)} ${String(row.glyph ?? '')} "${String(row.name)}" (sticker, ${String(row.look)}, ${String(row.category)})`;
    }
    const knobs = Array.isArray(row.knobs)
      ? (row.knobs as Record<string, unknown>[])
          .map((k) => `${String(k.name)} ${String(k.min)}–${String(k.max)}`)
          .join(', ')
      : '';
    const styles = Array.isArray(row.styles)
      ? (row.styles as Record<string, unknown>[]).map((style) => String(style.id)).join(', ')
      : '';
    const look = typeof row.look === 'string' ? `${row.look}, ` : '';
    return `- ${String(row.elementId)} "${String(row.name)}" (${look}${String(row.category)}, ${String(
      row.frame,
    )}${knobs ? `; knobs ${knobs}` : ''}${row.labelled === true ? '; takes a label' : ''})${
      styles ? ` styles: ${styles}` : ''
    }`;
  });
  return [
    `${String(obj.returned ?? rows.length)} of ${String(obj.total ?? rows.length)} ${
      obj.kind === 'shape' ? 'shapes' : obj.kind === 'sticker' ? 'stickers' : 'elements'
    }`,
    ...(typeof obj.note === 'string' ? [obj.note] : []),
    ...lines,
  ].join('\n');
}

function catalogDigest(
  obj: Record<string, unknown>,
  key: string,
  idField: string,
  noun: string,
): string | undefined {
  if (!Array.isArray(obj[key])) return undefined;
  const entries = obj[key] as Record<string, unknown>[];
  if (entries.length === 0) {
    // With a query, say what was asked, how big the catalogue is, and that another word
    // will not conjure the effect — the run in `cc907070` tried seven for "sharpen".
    if (typeof obj.query === 'string' && typeof obj.total === 'number') {
      const categories = Array.isArray(obj.categories)
        ? (obj.categories as Record<string, unknown>[])
            .map((c) => String(c.id ?? ''))
            .filter((id) => id !== '')
        : [];
      return (
        `no ${noun} match "${obj.query}" — none of the ${String(obj.total)} ${noun} in this ` +
        `build is one, and another wording will not find it${
          categories.length > 0 ? ` (categories: ${categories.join(', ')})` : ''
        }. Browse a category or the whole catalogue if a different effect would do; ` +
        'otherwise tell the editor this build has no such effect.'
      );
    }
    return `no ${noun} match (${String(obj.matched ?? 0)} in catalog)`;
  }
  const head = `${String(obj.returned ?? entries.length)} of ${String(
    obj.matched ?? entries.length,
  )} matching ${noun}`;
  // One line per entry, under its category: the id, its default length and what it looks
  // like. Ids alone were not enough to choose with — run d8d2e445 spent a `recall_evidence`
  // on each of its two discover results just to read the descriptions and lengths this
  // digest had dropped. Params stay in the payload (and in `recall_evidence`): they are what
  // a SECOND look is for, once an entry has been chosen.
  const byCategory = new Map<string, string[]>();
  for (const entry of entries) {
    const category = String(entry.category ?? 'other');
    byCategory.set(category, [
      ...(byCategory.get(category) ?? []),
      catalogEntryLine(entry, idField),
    ]);
  }
  return [
    head,
    ...[...byCategory.entries()].flatMap(([category, lines]) => [`${category}:`, ...lines]),
  ].join('\n');
}

/** The effects read for their numbers: a correction is tuned from the values it has. */
const VALUED_EFFECTS: ReadonlySet<unknown> = new Set(['color_grade', 'blur']);

/**
 * One effect of a clip in the `get_clip` digest. The type alone sent skate runs 6 and 8 to
 * `recall_evidence` for every clip they had just read, to learn the grade they were correcting.
 */
function effectDigest(effect: Record<string, unknown>): string {
  const type = String(effect.type);
  if (!VALUED_EFFECTS.has(effect.type)) return type;
  return `${type} (${gradeParamWords({ params: (effect.params ?? {}) as Clip['effects'][number]['params'] })})`;
}

/** Longest catalogue description a digest line carries; the catalogue's own run ≤ ~90. */
const MAX_CATALOG_DESCRIPTION_CHARS = 90;

/** `- id (default 2s) — description`, omitting whichever part the entry does not carry. */
function catalogEntryLine(entry: Record<string, unknown>, idField: string): string {
  const duration =
    typeof entry.defaultDuration === 'number' && entry.defaultDuration > 0
      ? ` (default ${round3(entry.defaultDuration)}s)`
      : '';
  const description =
    typeof entry.description === 'string' && entry.description.trim() !== ''
      ? ` — ${boundedDescription(entry.description.trim())}`
      : '';
  return `- ${String(entry[idField])}${duration}${description}`;
}

/** Cut at the last word boundary within the cap, so a line never ends mid-word. */
function boundedDescription(text: string): string {
  if (text.length <= MAX_CATALOG_DESCRIPTION_CHARS) return text;
  const cut = text.slice(0, MAX_CATALOG_DESCRIPTION_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/**
 * The text overlay styles as the model reads them: grouped by category, each id with what it
 * is for and its one-line look. Both are the point of the call — an id like "sticker" or
 * "chrome" does not say what lands on screen or when to reach for it — so they are rendered
 * here rather than left in the payload. Typefaces, when asked for, follow grouped the same
 * way with their character; when not, one line says they can be (ADR 0202).
 * `undefined` for a payload of another shape (the house rule: never report an empty result
 * about something that was not a result).
 */
function textOverlayStyleDigest(obj: Record<string, unknown>): string | undefined {
  const fonts = Array.isArray(obj.fonts) ? (obj.fonts as Record<string, unknown>[]) : undefined;
  if (!Array.isArray(obj.styles)) return fonts ? fontDigest(obj, fonts).join('\n') : undefined;
  const styles = obj.styles as Record<string, unknown>[];
  const note = typeof obj.note === 'string' ? [obj.note] : [];
  const fontLines = fonts
    ? fontDigest(obj, fonts)
    : typeof obj.fontCount === 'number'
      ? [
          `${String(obj.fontCount)} bundled typefaces are described too: pass fonts ("all" or a ` +
            'category) to read what each is like and choose for this piece.',
        ]
      : [];
  if (styles.length === 0) {
    const asked = typeof obj.query === 'string' ? ` "${obj.query}"` : '';
    return [
      `no text overlay style matches${asked} (${String(obj.total ?? 0)} in catalog); browse a category or the whole list`,
      ...fontLines,
    ].join('\n');
  }
  const byCategory = new Map<string, string[]>();
  for (const style of styles) {
    const category = String(style.category ?? 'other');
    const entries = byCategory.get(category) ?? [];
    const useFor = typeof style.useFor === 'string' ? ` — ${style.useFor}` : '';
    entries.push(`${String(style.styleId)}${useFor} (${String(style.look ?? '')})`);
    byCategory.set(category, entries);
  }
  return [
    ...note,
    `${String(styles.length)} of ${String(obj.total ?? styles.length)} text overlay styles — pass the id as add_text_layer \`style\`:`,
    ...[...byCategory.entries()].map(([category, entries]) => `${category}: ${entries.join('; ')}`),
    ...fontLines,
  ].join('\n');
}

/** Typefaces grouped by category: family, weights, character and what pairs with it. */
function fontDigest(obj: Record<string, unknown>, fonts: readonly Record<string, unknown>[]) {
  const note = typeof obj.fontNote === 'string' ? [obj.fontNote] : [];
  const byCategory = new Map<string, string[]>();
  for (const font of fonts) {
    const category = String(font.category ?? 'other');
    const entries = byCategory.get(category) ?? [];
    const pairs = Array.isArray(font.pairsWith) ? font.pairsWith.map(String).join(', ') : '';
    entries.push(
      `${String(font.family)} ${String(font.weights ?? '')} — ${String(font.character ?? '')}` +
        (pairs === '' ? '' : ` Pairs with ${pairs}.`),
    );
    byCategory.set(category, entries);
  }
  return [
    ...note,
    `${String(fonts.length)} bundled typefaces — pass the family as fontFamily, a weight in its range as fontWeight:`,
    ...[...byCategory.entries()].map(
      ([category, entries]) => `${category}: ${entries.join(' | ')}`,
    ),
  ];
}

function assetsDigest(assets: readonly Asset[]): string {
  const names = distinctAssetNames(assets);
  return `${assets.length} asset${assets.length === 1 ? '' : 's'}:\n${boundedRecords(
    assets,
    (asset) => assetLine(asset, names.get(asset.id) ?? asset.id),
    'assets',
    'filter list_assets by kind/folderId to see the rest',
  )}`;
}

/**
 * One-line rendering of a caption track's committed style.
 *
 * WHY the digest must carry this: `timelineDigest` rendered track id/type/flags/clips and
 * nothing else, so the fact distilled from a `get_timeline` read was "5 tracks, 87 clips:
 * …". The style — the single field a "restyle the captions" request is ABOUT — lived only
 * in the raw payload, which sits in a rolling last-N-steps log window. Two turns later the
 * run had forgotten the answer it had already read and went looking for it again. A digest
 * that omits the field the request names is what turns a read into a loop.
 */
function captionStyleLine(style: CaptionStyle): string {
  const parts: string[] = [`template=${style.templateId ?? 'none'}`];
  if (style.display) parts.push(style.display);
  if (style.fontFamily) parts.push(style.fontFamily);
  const accent = style.accent;
  if (accent && accent.mode !== 'none') {
    const words = accent.keywords?.length ? ` (${accent.keywords.length} keywords)` : '';
    parts.push(`accent=${accent.mode}${words}`);
  }
  return parts.join(' · ');
}

function timelineDigest(tracks: readonly Track[]): string {
  if (tracks.length === 0) return 'timeline: no tracks';
  // Head line first, because the first line of a digest becomes the run's FACT about
  // this read (`distil`). Without it the fact was one arbitrary track's clip list.
  const clips = tracks.reduce((sum, t) => sum + t.clips.length, 0);
  // The committed caption style belongs in the HEAD, not on the per-track line below it.
  // ADR 0128 added it to this digest so the answer would survive the payload being cleared —
  // but `distil` keeps only the first line, so it never reached the fact, and the run that
  // asked "use a different caption style" still had a memory that said
  // `5 tracks, 87 clips: layer_caption_4(40), …` and went looking for what it had read.
  // Only caption/overlay tracks carry a style and a project has one or two, so this costs
  // a clause, not a paragraph.
  const styled = tracks
    .filter((t) => t.captionStyle !== undefined)
    .map((t) => `${t.id} style: ${captionStyleLine(t.captionStyle as CaptionStyle)}`);
  const head = `${tracks.length} track${tracks.length === 1 ? '' : 's'}, ${clips} clip${
    clips === 1 ? '' : 's'
  }: ${tracks.map((t) => `${t.id}(${t.clips.length})`).join(', ')}${
    styled.length > 0 ? ` — ${styled.join('; ')}` : ''
  }`;
  return [head]
    .concat(
      tracks.map((t) => {
        const style = t.captionStyle ? ` style: ${captionStyleLine(t.captionStyle)}` : '';
        const trackHead = `${t.id} ${trackBracket(t)}${style}`;
        const body =
          t.clips.length === 0 ? 'empty' : `\n${boundedRecords(t.clips, clipLine, 'clips')}`;
        return `${trackHead}: ${body}`;
      }),
    )
    .join('\n');
}

/**
 * Model-facing digest of a READ tool's result. A read's whole purpose is to give the
 * agent the REAL ids it must reference next; the old code fed back `previewJson(value)`,
 * a blind 240-char slice of the JSON, which for anything but a tiny project dropped
 * almost every asset id. The model — having "seen" list_assets succeed but with the ids
 * cut off — then fabricated plausible sequential ids (asset_img_9723, asset_img_9724, …)
 * that the validator correctly rejected as unknown assets. This digest keeps EVERY id,
 * drops heavy fields (path→filename, media/effects/keyframes), and bounds huge lists by
 * dropping WHOLE records with an explicit "N more" line — never a silent mid-list cut.
 * The full untruncated object still reaches the UI popup via the call's `data`.
 */
/** One digest line per `search_media` hit — every id and time survives (B2.3). */
function searchHitLine(hit: Record<string, unknown>): string {
  const type = String(hit.type ?? 'hit');
  const ids = [hit.assetId, hit.markerId].filter((id): id is string => typeof id === 'string');
  const time =
    typeof hit.start === 'number'
      ? typeof hit.end === 'number' && hit.end !== hit.start
        ? ` ${hit.start}–${hit.end}s`
        : ` @${hit.start}s`
      : '';
  const placements = Array.isArray(hit.placements)
    ? hit.placements
        .map((p) => {
          const placement = (p ?? {}) as Record<string, unknown>;
          return `${String(placement.clipId)} ${String(placement.start)}–${String(placement.end)}s`;
        })
        .join(', ')
    : '';
  const snippet = typeof hit.snippet === 'string' ? ` "${hit.snippet}"` : '';
  return `- ${type}${ids.length ? ` ${ids.join(' ')}` : ''}${time}:${snippet}${
    placements ? ` → on timeline: ${placements}` : ''
  }`;
}

/** Collapse provider prose to one readable line without cutting evidence mid-thought. */
function evidenceText(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

/** One complete visual-evidence record: identity, asset time, rank, provenance, evidence. */
function visualPacketLine(packet: Record<string, unknown>): string {
  const assetId = typeof packet.assetId === 'string' ? packet.assetId : 'unknown-asset';
  const sceneId =
    typeof packet.sceneId === 'string' || typeof packet.sceneId === 'number'
      ? String(packet.sceneId)
      : 'unknown';
  const t0 = typeof packet.t0 === 'number' ? round2(packet.t0) : '?';
  const t1 = typeof packet.t1 === 'number' ? round2(packet.t1) : '?';
  // RRF scores are intentionally small; four decimals preserve useful ordering that
  // two-decimal display would flatten into a row of identical 0.02 values.
  const score = typeof packet.score === 'number' ? round4(packet.score) : '?';
  const sources = Array.isArray(packet.sources)
    ? packet.sources.filter((source): source is string => typeof source === 'string')
    : [];
  const caption = evidenceText(packet.caption);
  const transcript = evidenceText(packet.transcriptOverlap);
  return [
    `- asset=${assetId} scene=${sceneId} asset-time=${t0}–${t1}s rrf=${score} sources=${sources.length > 0 ? sources.join(',') : 'none'}`,
    `  visible caption: ${caption || '(none)'}`,
    `  overlapping dialogue: ${transcript || '(none)'}`,
  ].join('\n');
}

/**
 * Model-facing visual result. The generic JSON preview used to cut the packet list at
 * 1200 characters, often leaving only a low-value safety/status caption and hiding the
 * later concrete scene descriptions. This keeps whole packets and teaches the model
 * what RRF and missing/generic captions do (and do not) prove.
 */
function visualEvidenceDigest(obj: Record<string, unknown>): string {
  const packets = (Array.isArray(obj.packets) ? obj.packets : []) as Record<string, unknown>[];
  const reason = evidenceText(obj.reason);
  if (packets.length === 0) return reason ? `no visual evidence: ${reason}` : 'no visual evidence';

  const backend = typeof obj.backend === 'string' ? ` via ${obj.backend}` : '';
  const shown = packets.slice(0, VISUAL_DIGEST_MAX_PACKETS).map(visualPacketLine);
  if (packets.length > VISUAL_DIGEST_MAX_PACKETS) {
    shown.push(
      `(… ${packets.length - VISUAL_DIGEST_MAX_PACKETS} more visual packets not shown; narrow assetIds/timeRange or refine the query)`,
    );
  }
  return [
    `${packets.length} visual evidence packet${packets.length === 1 ? '' : 's'}${backend}.`,
    'rrf is fused retrieval rank, not confidence. Ground an edit in a concrete visible',
    'caption plus its asset time and sources; generic safety/status text or a missing',
    'caption is not enough evidence of what the shot shows.',
    ...shown,
  ].join('\n');
}

/**
 * Provider record fields the model can never act on, dropped before a result is STORED as
 * evidence.
 *
 * The digest arms for `search_stock`/`search_music` say it outright — "provider URLs never
 * reach it at all" — and on the search path that is true. It stopped being true the moment
 * the run reopened the same result: `recall_evidence` renders the stored payload, and the
 * stored payload was the provider's whole record. A three-clip recall came back as ~900
 * tokens of licence links, creator profile URLs, and a `variants` array of six renditions
 * for every item.
 *
 * None of it is reachable. `add_stock` and `add_music` take a `remoteId` and nothing else
 * — the host picks the rendition from the project's own height (`ai/stock-host.ts`) — so a
 * variant id is not a choice the model gets to make, and a licence URL is not a page it
 * can open. What it needs to choose a shot and place it survives: the id, the title, the
 * length, the shape, the creator, and whether a credit is owed.
 *
 * Run `2131d2c5` spent 546,932 tokens and 63 recalls on this, and downloaded nothing.
 */
const UNACTIONABLE_PROVIDER_FIELDS: ReadonlySet<string> = new Set([
  'variants',
  'licenseUrl',
  'sourceUrl',
  'creatorUrl',
  'attribution',
  'hasPreview',
]);

/** The record lists a sourcing payload is a list OF, by the key each tool returns them under. */
const SOURCING_RECORD_KEY: Record<string, string> = {
  search_stock: 'items',
  search_music: 'tracks',
};

/**
 * What a result should look like in the evidence store — not necessarily what the provider
 * returned.
 *
 * Identity for every tool but the two catalogue searches, whose records carry a large tail
 * of fields no tool accepts (see {@link UNACTIONABLE_PROVIDER_FIELDS}). Projecting at
 * STORE time rather than at recall time keeps `EvidenceStore`'s record filtering and
 * paging working exactly as they do — it is still an object with an array-valued property,
 * just without the dead weight — and it means the run's memory holds what the run can use.
 */
export function evidencePayload(toolName: string, value: unknown): unknown {
  // The model never handles coordinates (plan 11 rule 1), so a recalled target list carries
  // the ids, labels and scores it can act on and not the boxes it cannot. The sidebar picker
  // reads the full result from the tool event, which this projection does not touch.
  if (toolName === 'find_mask_targets') return maskTargetsForRecall(value);
  const recordKey = SOURCING_RECORD_KEY[toolName];
  if (recordKey === undefined || typeof value !== 'object' || value === null) return value;
  const obj = value as Record<string, unknown>;
  const records = obj[recordKey];
  if (!Array.isArray(records)) return value;
  return {
    ...obj,
    [recordKey]: records.map((record) =>
      typeof record === 'object' && record !== null
        ? Object.fromEntries(
            Object.entries(record as Record<string, unknown>).filter(
              ([field]) => !UNACTIONABLE_PROVIDER_FIELDS.has(field),
            ),
          )
        : record,
    ),
  };
}

/** What the model reads from a host tool's result. */
function analysisReading(call: ToolCall, data: unknown, project: Project): string {
  const music = call.name === 'detect_beats' ? parseMusicMap(data) : undefined;
  if (music === undefined) return summarizeReadResult(call.name, data, project.assets);
  // Read against the project as it stands, not when it was measured: the same track reads in
  // timeline seconds once it is placed.
  const tool = getTool(call.name)!;
  const window = tool.parse(sanitizeToolArgs(tool, call.arguments)) as BeatWindow;
  return musicMapReading(music, project, window);
}

/**
 * A `## <assetId> (<path>)` heading in the brain's media-bin summary.
 *
 * Anchored to the line start so an id containing "## " (there are none, but the pattern
 * should not depend on that) cannot open a section from the middle of a body line.
 */
const BIN_SUMMARY_HEADING = /^## (\S+) \(([^)]*)\)$/;

/**
 * The sentence a `load_tools` answer ends with when skills cover the loaded work, or `''`
 * so a load no skill touches reads exactly as it did before skills were named.
 *
 * Run `001be135` loaded one of 25 skills in 31 calls. The manifest names them at the top of
 * the prompt; this names them at the moment the run turns to the work (ADR 0199: inform).
 */
function skillsForWorkSentence(skills: readonly string[]): string {
  if (skills.length === 0) return '';
  return ` Skills for this work — load_skill the ones that fit before you start: ${skills.join(', ')}.`;
}

/**
 * The brain's media-bin summary, reconciled against the bin the project ACTUALLY has.
 *
 * ## Why the memory has to be filtered before the model reads it
 *
 * `binSummary` is the project brain's record of every asset it has ever analysed. The
 * brain accumulates; the bin does not. Remove a track, re-import a recording, and the
 * summary still describes what used to be there — and `session_context` handed that to the
 * model as present-tense fact about the project.
 *
 * Run `e8cb2636` is what it costs. The summary listed
 * `music_openverse_63510d28_…` from an earlier session; `list_assets`, called twice in the
 * same run, returned one asset and no music at all. The agent reasonably placed the track
 * it had been told the project held, and `add_clip` came back "Unknown asset
 * 'music_openverse_63510d28_…'". The bed never landed, and the run's closing summary
 * carried the failure to the creator as a change that "did not land".
 *
 * The same summary named the recording as `ISOM_Batch1_Assignment1.mp4` when the bin held
 * `ISOM_Batch1_Assignment1_2.mp4` under that id — the user had re-imported it. So the path
 * is refreshed from the live asset too: a memory is allowed to be old, and is not allowed
 * to be wrong about what is on disk right now.
 *
 * Analysis for assets still in the bin is kept untouched — that is the whole value of the
 * memory, and none of it is invalidated by an unrelated asset leaving.
 *
 * Exported for tests.
 */
export function reconcileBinSummary(
  summary: string,
  assets: readonly { readonly id: string; readonly path: string }[],
): string {
  const byId = new Map(assets.map((asset) => [asset.id, asset.path]));
  const lines = summary.split('\n');
  const kept: string[] = [];
  let dropped = 0;
  // `undefined` until the first heading: everything before it is the file's own header,
  // which belongs to no asset and is always kept.
  let keepingSection: boolean | undefined;
  for (const line of lines) {
    const heading = BIN_SUMMARY_HEADING.exec(line);
    if (heading) {
      const [, assetId] = heading as unknown as [string, string, string];
      const path = byId.get(assetId);
      keepingSection = path !== undefined;
      if (!keepingSection) {
        dropped += 1;
        continue;
      }
      kept.push(`## ${assetId} (${path})`);
      continue;
    }
    if (keepingSection === false) continue;
    kept.push(line);
  }
  if (dropped === 0) return summary;
  // Trailing blank lines left behind by a dropped section would otherwise accumulate.
  while (kept.length > 0 && (kept[kept.length - 1] as string).trim() === '') kept.pop();
  const noun = dropped === 1 ? 'asset is' : 'assets are';
  return (
    `${kept.join('\n')}\n\n_${dropped} analysed ${noun} no longer in this project's bin and ` +
    'have been left out of this summary; call list_assets for what the bin holds now._\n'
  );
}

export function summarizeReadResult(
  toolName: string,
  value: unknown,
  /** The project's live media bin, when the caller has it (see {@link reconcileBinSummary}). */
  assets: readonly { readonly id: string; readonly path: string }[] = [],
): string {
  const obj = (value ?? {}) as Record<string, unknown>;
  switch (toolName) {
    case 'search_media':
    case 'find_similar': {
      // A hit's whole purpose is the ids/times the model must reference next —
      // same rationale as the list_assets digest, so nothing here is sliced away.
      // find_similar returns the same hit shape (B3.3), so one digest serves both.
      const hits = (Array.isArray(obj.hits) ? obj.hits : []) as Record<string, unknown>[];
      if (hits.length === 0) return 'no matches';
      return `${hits.length} match${hits.length === 1 ? '' : 'es'}:\n${boundedRecords(
        hits,
        searchHitLine,
        'matches',
        'refine the query or raise limit to see the rest',
      )}`;
    }
    case 'search_visual':
    case 'describe_footage':
      // A FAILED call's `data` is a string, not a payload — the engine-unreachable
      // instruction, say. Digesting it as "no visual evidence" threw away the one
      // sentence telling the model what to do next. An absent `packets` key on a real
      // OBJECT payload still reports no evidence, as it always has.
      if (typeof value !== 'object' || value === null)
        return previewJson(value, ANALYSIS_PREVIEW_MAX);
      return visualEvidenceDigest(obj);
    case 'search_music': {
      // A JSON blob of track rows, cut mid-string, is exactly what the model
      // cannot act on: it needs the `remoteId` to pass to `add_music` and the
      // credit flag to say something true about the licence afterwards. Both
      // survive here; the URLs and licence links never reach the model at all.
      const tracks = (obj.tracks ?? []) as Array<Record<string, unknown>>;
      if (!Array.isArray(tracks) || tracks.length === 0) {
        return 'no tracks matched — try a broader mood word';
      }
      const lines = tracks.map((track) => {
        const seconds = typeof track.durationSeconds === 'number' ? track.durationSeconds : 0;
        const length = `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
        const credit =
          track.attributionRequired === true
            ? `credit ${typeof track.creator === 'string' ? track.creator : 'required'}`
            : 'no credit';
        return `${String(track.remoteId)} · ${String(track.title)} · ${length} · ${String(track.license)} (${credit})`;
      });
      return `${tracks.length} track${tracks.length === 1 ? '' : 's'}:\n${lines.join('\n')}`;
    }
    case 'add_music': {
      // What the run needs on its next turn: the track is down, where it went,
      // and whether it owes a credit. The full provenance record lives in the
      // project; repeating it here would be tokens spent on a licence URL the
      // model never opens.
      const asset = (obj.asset ?? {}) as Record<string, unknown>;
      const source = (asset.source ?? {}) as Record<string, unknown>;
      const seconds = typeof asset.durationSeconds === 'number' ? asset.durationSeconds : 0;
      const credit =
        source.attributionRequired === true
          ? `requires crediting ${typeof source.creator === 'string' ? source.creator : 'the creator'} (saved with the project)`
          : 'no credit required';
      return `added ${String(asset.path ?? 'track')} · ${seconds.toFixed(1)}s · ${String(source.license ?? 'unknown licence')} · ${credit}`;
    }
    case 'search_stock': {
      // The model needs the `remoteId` to pass to `add_stock`, the kind (they
      // are separate catalogues), and enough shape to judge whether a shot fits
      // the frame. Provider URLs never reach it at all.
      const items = (obj.items ?? []) as Array<Record<string, unknown>>;
      if (!Array.isArray(items) || items.length === 0) {
        return 'nothing matched — try a broader subject word';
      }
      const lines = items.map((item) => {
        const seconds = typeof item.durationSeconds === 'number' ? item.durationSeconds : null;
        const length =
          seconds === null
            ? 'still'
            : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
        const shape =
          typeof item.width === 'number' && typeof item.height === 'number'
            ? `${item.width}×${item.height}`
            : 'unknown size';
        const by = typeof item.creator === 'string' ? ` · by ${item.creator}` : '';
        return `${String(item.remoteId)} · ${String(item.title)} · ${length} · ${shape}${by}`;
      });
      // Carried through because it changes what the run should do next: a run
      // with 40 requests left should stop browsing and commit.
      const left =
        typeof obj.requestsLeftThisMonth === 'number'
          ? `\n(${obj.requestsLeftThisMonth} provider requests left this month)`
          : '';
      // Said here because run `137d8fd0` did not know it: it built `stock_pexels_<id>`
      // asset ids from these rows and asked to describe them before downloading anything.
      const notYetAssets =
        '\nThese are catalogue entries, not project assets: add_stock one and use the asset ' +
        'id it returns before describe_footage or detect_beats can read it.';
      return `${items.length} result${items.length === 1 ? '' : 's'}:\n${lines.join('\n')}${left}${notYetAssets}`;
    }
    case 'add_stock': {
      // What the run needs on its next turn: the file is down, where it went,
      // and where it is going. The full provenance record lives in the project;
      // repeating it here would spend tokens on a licence URL nobody opens.
      //
      // "downloaded", never "added": this digests the HOST's payload, which is
      // proof of a download and nothing more. The placement is authored by the
      // `add_stock` arm above and reported in its own note, so a payload that
      // reaches this digest by another route must not claim a timeline change.
      const asset = (obj.asset ?? {}) as Record<string, unknown>;
      const source = (asset.source ?? {}) as Record<string, unknown>;
      const seconds = typeof asset.durationSeconds === 'number' ? asset.durationSeconds : null;
      const length = seconds === null ? 'still' : `${seconds.toFixed(1)}s`;
      const at = typeof obj.atSeconds === 'number' ? ` at ${obj.atSeconds.toFixed(1)}s` : '';
      const by = typeof source.creator === 'string' ? ` · by ${source.creator}` : '';
      return `downloaded ${String(asset.path ?? 'file')} · ${length}${at} · ${String(
        source.license ?? 'unknown licence',
      )}${by}`;
    }
    case 'session_context': {
      // The sections are markdown the user effectively wrote (their rejections,
      // their reasons). previewJson would JSON-escape and mid-cut them; the
      // engine already bounded every section (B6.3), so pass them through as
      // prose. Empty sections are omitted rather than shown as noise.
      const sections: readonly (readonly [label: string, key: string])[] = [
        ['Rejected before (do not repeat)', 'corrections'],
        ['Accepted before', 'decisions'],
        ['Working style (all projects)', 'soul'],
        ['Last session', 'sessionNote'],
        ['Media bin', 'binSummary'],
      ];
      const blocks = sections
        .map(([label, key]) => {
          const body = typeof obj[key] === 'string' ? obj[key].trim() : '';
          // The bin summary is the one section that makes claims the project can
          // contradict, so it is the one section reconciled against it.
          return [label, key === 'binSummary' ? reconcileBinSummary(body, assets).trim() : body];
        })
        .filter(([, body]) => body !== '')
        .map(([label, body]) => `${label}:\n${body}`);
      return blocks.length === 0 ? 'nothing learned about this project yet' : blocks.join('\n\n');
    }
    case 'list_assets': {
      const assets = (obj.assets ?? []) as Asset[];
      const folders = (obj.folders ?? []) as Folder[];
      const folderPart = folders.length
        ? `\n${folders.length} folder${folders.length === 1 ? '' : 's'}:\n${boundedRecords(folders, folderLine, 'folders')}`
        : '';
      return `${assetsDigest(assets)}${folderPart}`;
    }
    case 'get_project_state': {
      const project = value as Project;
      const folders = project.folders ?? [];
      const folderPart = folders.length ? ` · ${folders.length} folders` : '';
      return `${assetsDigest(project.assets ?? [])}${folderPart}\ntimeline:\n${timelineDigest(
        project.timeline?.tracks ?? [],
      )}\ntranscript: ${(project.transcript ?? []).length} words`;
    }
    case 'get_timeline': {
      const tracks = (obj.tracks ?? []) as Track[];
      return timelineDigest(tracks);
    }
    // Every read whose whole point is SOURCE timing used to land in the `default` arm
    // below, which is `previewJson` at 1200 escaped characters — about four records. A
    // 42-clip project's timeline map is ~8.8 KB, a 50-row `get_clips` page ~12 KB, so the
    // run was handed the first four rows, a bare `…`, and no way to tell how much was
    // missing. It then reasoned about the clips it could not see: this is the identical
    // defect the `detect_beats` digest below already exists to fix, on the tools that
    // answer "where in the asset does this clip start?" — the question the montage run was
    // actually asked. Bound by whole records, ids and both time pairs intact.
    case 'get_clips': {
      const clips = clipRecords(obj, 'clips');
      // Defensive: a payload without a `clips` array is not this shape.
      if (!clips) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const total = typeof obj.total === 'number' ? obj.total : clips.length;
      const more =
        obj.hasMore === true
          ? ` — more remain; raise offset to page on (total ${total})`
          : ` of ${total} total`;
      return `${clips.length} clip${clips.length === 1 ? '' : 's'}${more}:\n${boundedRecords(
        clips,
        sourceTimedClipLine,
        'clips',
        'narrow get_clips by trackId/start/end or page with offset',
      )}`;
    }
    case 'get_timeline_map':
    case 'map_time': {
      // `map_time` answers three shapes; only the no-argument one is the whole map.
      // P3.2: the two POINTED shapes now answer in frames, and they used to reach the
      // model as a JSON preview — the one call whose entire job is "do not do this
      // arithmetic yourself" was handing back something the model had to parse.
      if (Array.isArray(obj.hits)) {
        const hits = obj.hits as Record<string, unknown>[];
        if (hits.length === 0) {
          return 'that moment of footage is not in the sequence — it was cut, or it is outside the clip';
        }
        return `${hits.length} place${hits.length === 1 ? '' : 's'} in the sequence (${String(
          obj.fps ?? '?',
        )}fps):\n${boundedRecords(
          hits,
          (hit) =>
            `frame ${String(hit.sequenceFrame ?? '?')} (${round3(Number(hit.sequenceTime))}s) in ${String(hit.clipId)} on ${String(hit.trackId)}`,
          'places',
        )}`;
      }
      if (typeof obj.sequenceFrame === 'number') {
        const at = (obj.at ?? null) as Record<string, unknown> | null;
        const where =
          at === null
            ? 'nothing is playing there — a gap, or past the end of the sequence'
            : `${String(at.clipId)} on ${String(at.trackId)}, source time ${round3(Number(at.sourceTime))}s of ${String(at.assetId)}`;
        return `frame ${String(obj.sequenceFrame)} at ${String(obj.fps ?? '?')}fps: ${where}`;
      }
      const spans = clipRecords(obj, 'spans');
      if (!spans) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const duration = typeof obj.duration === 'number' ? round2(obj.duration) : '?';
      return `timeline map, ${spans.length} clip${
        spans.length === 1 ? '' : 's'
      }, sequence duration ${duration}s, ${String(obj.fps ?? '?')}fps, revision ${String(
        obj.revision ?? '?',
      )}:\n${boundedRecords(
        spans,
        sourceTimedClipLine,
        'clips',
        'read a window with get_clips (trackId/start/end, offset/limit) instead',
      )}`;
    }
    case 'get_timeline_summary': {
      // The cheap orientation read. Through `previewJson` its per-track rows were the
      // first thing cut, which defeats the only reason to prefer it over get_timeline.
      const tracks = (Array.isArray(obj.tracks) ? obj.tracks : []) as Record<string, unknown>[];
      const duration =
        typeof obj.durationSeconds === 'number' ? `${round2(obj.durationSeconds)}s` : '?';
      const head = `sequence ${duration}, ${String(obj.trackCount ?? tracks.length)} tracks, ${String(
        obj.clipCount ?? '?',
      )} clips, ${String(obj.transcriptWordCount ?? 0)} transcript words`;
      if (tracks.length === 0) return head;
      return `${head}:\n${boundedRecords(
        tracks,
        (t) =>
          `${String(t.id)} ${trackBracket(t as unknown as Track)} ${String(t.clipCount ?? 0)} clips${
            typeof t.firstClipStart === 'number' && typeof t.lastClipEnd === 'number'
              ? ` ${round2(t.firstClipStart)}–${round2(t.lastClipEnd)}s`
              : ''
            // The same words `arrangementLine` uses for the same fact, per its doc comment:
            // the tool and the arrangement fact must describe the timeline identically, or
            // a run that read one plans against a constraint the other never mentioned.
          }${
            t.hiddenBehindPicture === true
              ? ` — hidden behind picture 0–${duration} (a clip added here lands on a new front layer)`
              : ''
          }`,
        'tracks',
      )}`;
    }
    case 'get_clip': {
      // A single clip read for its ids and BOTH time pairs; JSON-escaped at 1200 chars a
      // caption clip's cue words alone could push its style and source range off the end.
      const clip = (obj.clip ?? {}) as Record<string, unknown>;
      if (typeof clip.id !== 'string') return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const cue = clip.captionCue as Record<string, unknown> | undefined;
      const row = sourceTimedClipLine({ ...clip, treatments: obj.treatments });
      const lines = [`${row} on ${String(obj.trackId ?? clip.trackId)}`];
      if (typeof obj.subject === 'string') lines.push(obj.subject);
      const effects = (Array.isArray(clip.effects) ? clip.effects : []) as Record<
        string,
        unknown
      >[];
      if (effects.length > 0) {
        lines.push(`effects: ${effects.map(effectDigest).join(', ')}`);
      }
      // A title's words and style ARE what a title is read for. Listing only the effect's
      // type ("effects: text") sent run `6cb12e30` to recall_evidence after every one of
      // eleven get_clip calls, just to learn what each title said.
      for (const effect of effects) {
        if (effect.type !== 'text') continue;
        const { text, ...style } = (effect.params ?? {}) as Record<string, unknown>;
        const styled = Object.entries(style)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`)
          .join(', ');
        lines.push(
          `text overlay "${String(text ?? '')}" (${styled || 'default style'}) [effect ${String(effect.id)}]`.slice(
            0,
            TITLE_DIGEST_CHARS,
          ),
        );
      }
      if (clip.captionStyle) {
        lines.push(`cue style override: ${captionStyleLine(clip.captionStyle as CaptionStyle)}`);
      }
      if (cue && typeof cue.text === 'string') {
        const words = Array.isArray(cue.words) ? cue.words.length : 0;
        lines.push(
          `cue (${words} words, from revision ${String(cue.derivedFromRevision ?? '?')}): ${cue.text.replace(/\n/g, ' / ')}`,
        );
      }
      return lines.join('\n');
    }
    case 'get_mapped_transcript': {
      // The words carry the SEQUENCE timings every cue is built from. previewJson gave
      // back about four of them, so a run asked to caption 81 words received five.
      const words = (Array.isArray(obj.words) ? obj.words : []) as Record<string, unknown>[];
      if (words.length === 0) {
        // "Carries no speech" is false when the words survive the cuts but every clip that
        // plays them is muted; the tool says which asset and what to transcribe instead.
        return typeof obj.note === 'string'
          ? obj.note
          : 'no mapped words — the edited timeline carries no speech';
      }
      const dropped =
        typeof obj.droppedCount === 'number' && obj.droppedCount > 0
          ? `, ${obj.droppedCount} dropped by cuts`
          : '';
      // The RUN bounds ride in the head, because they are the segmentation contract: a cue
      // may cross any number of picture cuts and no run boundary. This line becomes the
      // run's durable fact (`briefing.ts#distil` keeps the first line), so a later turn
      // knows where it may break a cue without re-reading anything.
      const runs = (Array.isArray(obj.runs) ? obj.runs : []) as Record<string, unknown>[];
      const runPart =
        runs.length === 0
          ? ''
          : ` in ${runs.length} speech run${runs.length === 1 ? '' : 's'} (${runs
              .slice(0, 8)
              .map((r) => `${round3(Number(r.start))}–${round3(Number(r.end))}s`)
              .join(', ')}${runs.length > 8 ? ', …' : ''})`;
      const head = `${words.length} mapped words${dropped}${runPart}, ${String(
        obj.fps ?? '?',
      )}fps, revision ${String(obj.revision ?? '?')}${
        typeof obj.wordTimes === 'string' ? `; ${obj.wordTimes}` : ''
      }`;
      // Sequence times only: the source times are in the payload for anyone who recalls
      // it, but a cue is authored against the sequence and doubling the numbers here
      // halves how many words fit.
      // P3.2: frames alongside seconds. A trim aimed at a word boundary has to be aimed
      // at a FRAME, and asking the model to derive one from a float is asking it to do the
      // arithmetic this tool exists to do for it.
      // The seconds shown are the EDIT POINTS (`startSeconds`/`endSeconds`), which are the
      // frames above expressed in seconds — not the raw measured word times. Publishing
      // both invited the run to read the frame and then pass the float, which
      // `quantizePatch` rounded back across the word edge; three turns of the session-6
      // run went that way. Whichever number the model copies now, it names the same frame.
      // The measurement is still in the payload for a recall.
      return `${head}:\n${boundedRecords(
        words,
        (w) =>
          `f${String(w.startFrame ?? '?')}–${String(w.endFrame ?? '?')} ` +
          `(${round3(Number(w.startSeconds ?? w.start))}–${round3(Number(w.endSeconds ?? w.end))}s) ` +
          `${String(w.word)}`,
        'words',
        'narrow get_mapped_transcript to a window',
        WORD_DIGEST_MAX_ITEMS,
      )}`;
    }
    case 'discover_caption_styles': {
      // The template IDS are the whole deliverable: `set_track_caption_style` rejects an
      // id that is not in the catalog, so a truncated list is a list the run cannot use.
      // previewJson cut it mid-entry after ~18 of 51, and the style actually applied to
      // the project was past the cut — the run could neither name what it had nor pick
      // something different, and stalled without making an edit.
      const templates = (Array.isArray(obj.templates) ? obj.templates : []) as Record<
        string,
        unknown
      >[];
      const fonts = (Array.isArray(obj.fonts) ? obj.fonts : []) as Record<string, unknown>[];
      // The note (a zero-match re-ask), the units sentence and each chip's numbers are
      // rendered here because THIS is what the model reads — a payload field the digest
      // drops might as well not exist. Run `df81d58e` overrode a chip it had never seen a
      // number for.
      const note = typeof obj.note === 'string' ? [obj.note] : [];
      const units = typeof obj.units === 'string' ? [`units: ${obj.units}`] : [];
      if (templates.length === 0)
        return [
          ...note,
          `no caption templates match (${String(obj.matched ?? 0)} in catalog)`,
        ].join('\n');
      const matched = Number(obj.matched ?? templates.length);
      const head =
        matched > 0
          ? `${String(obj.returned ?? templates.length)} of ${String(matched)} matching templates, ${fonts.length} bundled fonts`
          : `${String(templates.length)} near-miss templates (0 strict matches), ${fonts.length} bundled fonts`;
      const chip = (t: Record<string, unknown>): string => {
        const bg = t.background as Record<string, unknown> | undefined;
        if (!bg) return '';
        const n = (v: unknown) => (typeof v === 'number' ? String(v) : '·');
        return ` [chip ${String(bg.color ?? '')} pad ${n(bg.paddingX)}/${n(bg.paddingY)} r${n(bg.radius)}]`;
      };
      const byCategory = new Map<string, string[]>();
      for (const t of templates) {
        const category = String(t.category ?? 'other');
        const ids = byCategory.get(category) ?? [];
        ids.push(`${String(t.templateId)}${chip(t)}`);
        byCategory.set(category, ids);
      }
      const catalog = [...byCategory.entries()].map(
        ([category, ids]) => `${category}: ${ids.join(', ')}`,
      );
      // Which writing systems a font can draw, for every font that is not Latin-only: a
      // Devanagari word set in a Latin-only face renders as boxes in the export.
      const fontList = `fonts (Latin unless marked): ${fonts
        .map((f) => {
          const scripts = Array.isArray(f.scripts)
            ? (f.scripts as unknown[]).filter(
                (script): script is string =>
                  typeof script === 'string' && script !== 'latin' && script !== 'latin-ext',
              )
            : [];
          return scripts.length > 0
            ? `${String(f.family)} [${scripts.join(', ')}]`
            : String(f.family);
        })
        .join(', ')}`;
      return [...note, head, ...catalog, ...units, fontList].join('\n');
    }
    case 'load_tools': {
      // The names, not the JSON. What the model needs from this call is which tools it
      // may now reach; the default preview would render that as an escaped object.
      const loaded = Array.isArray(obj.loaded) ? obj.loaded.map(String) : [];
      const names = Array.isArray(obj.tools) ? obj.tools.map(String) : [];
      const skills = Array.isArray(obj.skills) ? obj.skills.map(String) : [];
      return `${loaded.join(', ')} loaded — now available: ${names.join(', ')}${skillsForWorkSentence(skills)}`;
    }
    case 'load_skill': {
      // ADR 0057 §6: load_skill returns the FULL skill — the body IS the deliverable,
      // and the model asked for it precisely because it does not already know it. The
      // default JSON preview below truncated a ~3 KB playbook to 1200 JSON-ESCAPED
      // chars (about a third, cut mid-sentence), so the model never received the craft
      // instructions it requested; it then re-called load_skill turn after turn trying
      // to get them, burning the run's no-progress budget until the Conductor stopped
      // it with zero edits applied. Bodies are already bounded where it is correct to
      // bound them — at parse time, by MAX_SKILL_BODY_CHARS — so passing one through
      // whole is budgeted, not unbounded. Rendered as prose (not JSON) so the markdown
      // reads as the playbook it is rather than an escaped blob.
      if (typeof obj.body !== 'string') {
        // The unknown-skill shape ({ error, available }). Rendered as a sentence rather
        // than escaped JSON: its first line also becomes the run's FACT about this call
        // (`distil`), and a fact cut off mid-way through a JSON array of skill names is
        // not a conclusion the next turn can act on.
        if (typeof obj.error === 'string') {
          const available = Array.isArray(obj.available)
            ? obj.available.filter((n): n is string => typeof n === 'string')
            : [];
          return `${obj.error}${available.length > 0 ? ` Available: ${available.join(', ')}.` : ''}`;
        }
        return previewJson(value, ANALYSIS_PREVIEW_MAX);
      }
      // A string `body` means this is a parsed Skill, so `name`/`description` are
      // present by SkillSchema — no defensive branching needed for them here.
      return `${String(obj.name)} — ${String(obj.description)}\n\n${obj.body}`;
    }
    case 'verify_captions':
      return verificationDigest(obj, 'cue') ?? previewJson(value, ANALYSIS_PREVIEW_MAX);
    case 'verify_transitions':
      return verificationDigest(obj, 'transition') ?? previewJson(value, ANALYSIS_PREVIEW_MAX);
    case 'list_edit_boundaries': {
      // The cut list is what caption and transition placement is authored against: a
      // transition can only go at one of these, and a cue may not bridge one. It had no
      // digest, so a 45-cut sequence (~12.8 KB) reached the run as four escaped records
      // and a bare `…`, and its durable fact was the first 180 characters of that.
      if (!Array.isArray(value)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const records = value as Record<string, unknown>[];
      const boundaries = records.filter((record) => record.cutaway === undefined);
      const cutaways = records.filter((record) => record.cutaway !== undefined);
      // A cutaway's entrance and exit, listed in their own section: they are where b-roll
      // meets the A-roll, and reading "no cuts" over a b-roll-heavy short is what told the
      // agent there was nowhere to put a transition.
      const cutawaySection =
        cutaways.length === 0
          ? ''
          : `\n${cutaways.length} cutaway edge${cutaways.length === 1 ? '' : 's'} (a shot over ` +
            `other picture entering or leaving — add_transitions includeCutaways treats them):\n` +
            boundedRecords(
              cutaways,
              (c) =>
                `frame ${String(c.frame ?? '?')} (${round3(Number(c.at))}s) ${String(c.trackId)} ` +
                `${String(c.clipId)} ${c.cutaway === 'in' ? 'enters' : 'leaves'} over ` +
                `${String(c.beneathClipId ?? 'the picture beneath')} (max ${round2(
                  Number(c.maxTransitionSeconds),
                )}s)${typeof c.transition === 'string' ? ` — has ${c.transition}` : ''}`,
              'cutaway edges',
            );
      if (boundaries.length === 0) {
        return cutaways.length === 0
          ? 'no cuts — the sequence is one continuous clip per track'
          : `no cuts where two clips touch on one track${cutawaySection}`;
      }
      return `${boundaries.length} cut${boundaries.length === 1 ? '' : 's'}:\n${boundedRecords(
        boundaries,
        // P3.2: the frame leads, because that is the unit the cut actually has. A
        // professional editor does not think in 12.3874s; they think frame 371.
        (b) =>
          `frame ${String(b.frame ?? '?')} (${round3(Number(b.at))}s) ${String(b.trackId)} ` +
          `${String(b.fromClipId)} → ${String(b.toClipId)} (max transition ${String(
            b.maxTransitionFrames ?? '?',
          )} frames / ${round2(Number(b.maxTransitionSeconds))}s)`,
        'cuts',
      )}${cutawaySection}`;
    }
    case 'analyze_silence': {
      // An empty `ranges` really does mean "ran and found nothing"; an ABSENT one means
      // this is not a silence response, and reporting silence about it would be a lie.
      if (!Array.isArray(obj.ranges)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const ranges = obj.ranges as Record<string, unknown>[];
      if (ranges.length === 0) {
        return typeof obj.reason === 'string' && obj.reason !== ''
          ? `no silence detected — ${obj.reason}`
          : 'no silent gaps found in the audio';
      }
      const total = ranges.reduce((sum, r) => sum + Number(r.duration ?? 0), 0);
      // The level is the whole meaning of the count. Without it a run on wind-only audio
      // reported "silences catalogued" to an editor who had asked whether there was any
      // REAL silence and said they doubted it (run `137d8fd0`, 728 measured under the
      // default floor). Say what was measured, and that it is a level and not a verdict.
      const level =
        typeof obj.noiseFloorDb === 'number'
          ? ` under ${String(obj.noiseFloorDb)} dB (a level, not a judgement: quiet ambience counts)`
          : '';
      return `${ranges.length} silent gap${ranges.length === 1 ? '' : 's'}${level}, ${round2(
        total,
      )}s total, in ${String(obj.assetId ?? '?')}:\n${boundedRecords(
        ranges,
        (r) =>
          `${round3(Number(r.start))}–${round3(Number(r.end))}s (${round2(Number(r.duration))}s)`,
        'gaps',
        'raise minSilenceSeconds to see only the long ones',
      )}`;
    }
    case 'detect_scenes': {
      if (!Array.isArray(obj.cuts)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const cuts = obj.cuts as Record<string, unknown>[];
      if (cuts.length === 0) return `no scene cuts detected in ${String(obj.assetId ?? '?')}`;
      return `${cuts.length} scene cut${cuts.length === 1 ? '' : 's'} in ${String(
        obj.assetId ?? '?',
      )}:\n${boundedRecords(
        cuts,
        (c) => `${round3(Number(c.time))}s`,
        'cuts',
        'raise threshold to see only the strong ones',
      )}`;
    }
    case 'discover_effects':
      return (
        catalogDigest(obj, 'effects', 'effectId', 'effects') ??
        previewJson(value, ANALYSIS_PREVIEW_MAX)
      );
    case 'discover_transitions':
      return (
        catalogDigest(obj, 'transitions', 'kind', 'transitions') ??
        previewJson(value, ANALYSIS_PREVIEW_MAX)
      );
    case 'discover_text_overlay_styles':
      return textOverlayStyleDigest(obj) ?? previewJson(value, ANALYSIS_PREVIEW_MAX);
    case 'search_elements':
      return elementSearchDigest(obj) ?? previewJson(value, ANALYSIS_PREVIEW_MAX);
    case 'detect_subjects': {
      // Detections are evidence the model reasons over (who is on screen, when),
      // so the digest names counts and frame coverage instead of slicing raw JSON.
      // The per-frame boxes remain available in the card's details popup.
      const total = typeof obj.totalDetections === 'number' ? obj.totalDetections : 0;
      if (total === 0) return 'no subjects detected — an honest empty result, not a guess';
      const byLabel = (obj.byLabel ?? {}) as Record<string, number>;
      const labelPart =
        Object.entries(byLabel)
          .map(([label, count]) => `${count} ${label}`)
          .join(', ') || `${total} detections`;
      const frames = typeof obj.framesWithDetections === 'number' ? obj.framesWithDetections : 0;
      return `${labelPart} across ${frames} frame${frames === 1 ? '' : 's'} in ${String(
        obj.clipId ?? '?',
      )}`;
    }
    case 'get_transcript': {
      // The load-bearing one. `previewJson` handed back a 1200-CHARACTER slice of the raw
      // word JSON — about 25 words of a 1,500-word recording, cut mid-record, with no count
      // and no instruction to narrow. A run asked to find the strongest hook could only ever
      // find it in the first thirty seconds, because that was the only material it had.
      // Words, not JSON: SOURCE times (the tool's whole warning) and the word itself.
      const words = (Array.isArray(value) ? value : []) as Record<string, unknown>[];
      if (!Array.isArray(value)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      if (words.length === 0)
        return 'no transcript words — this project has no transcript yet (run transcribe first)';
      const first = Number(words[0]?.start ?? 0);
      const last = Number(words[words.length - 1]?.end ?? 0);
      // SOURCE is stated in the head because the source/sequence distinction is exactly what
      // the tool description warns about, and this line becomes the run's durable fact
      // (`briefing.ts#distil` keeps the first line) — a fact that does not say which clock
      // it is on is a fact the next turn can misread onto the timeline.
      return `${words.length} transcript words in SOURCE time (the original recording, not the edited timeline), ${round3(first)}–${round3(last)}s:\n${boundedRecords(
        words,
        (w) => `${round3(Number(w.start))}–${round3(Number(w.end))}s ${String(w.word)}`,
        'words',
        'narrow get_transcript to a start/end window',
        WORD_DIGEST_MAX_ITEMS,
      )}`;
    }
    case 'map_footage': {
      // Chapters and highlights are the story shape the run plans against, and the head line
      // becomes its durable fact — so the chapter count and the mapped span ride there.
      const chapters = (Array.isArray(obj.chapters) ? obj.chapters : []) as Record<
        string,
        unknown
      >[];
      const highlights = (Array.isArray(obj.highlights) ? obj.highlights : []) as Record<
        string,
        unknown
      >[];
      // An ABSENT chapters array is a payload of a different shape, not an empty map — the
      // house rule for every digest here.
      if (!Array.isArray(obj.chapters)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const durationSec = typeof obj.durationSec === 'number' ? obj.durationSec : 0;
      const backend = typeof obj.backend === 'string' ? ` via ${obj.backend}` : '';
      const reason = typeof obj.reason === 'string' ? obj.reason.trim() : '';
      if (chapters.length === 0 && highlights.length === 0) {
        return reason !== ''
          ? `no footage map: ${reason}`
          : 'no footage map — this footage has no chapters or highlights yet';
      }
      const overview = typeof obj.summary === 'string' ? obj.summary.trim() : '';
      const head =
        `${chapters.length} chapter${chapters.length === 1 ? '' : 's'} and ` +
        `${highlights.length} highlight${highlights.length === 1 ? '' : 's'} over ` +
        `${round2(durationSec)}s of footage${backend}`;
      const span = (record: Record<string, unknown>): string =>
        `${round2(Number(record.t0))}–${round2(Number(record.t1))}s`;
      const lines: string[] = [head];
      if (overview !== '') lines.push(`summary: ${overview}`);
      if (chapters.length > 0) {
        lines.push(
          boundedRecords(
            chapters,
            (c) => {
              const title = String(c.title ?? 'untitled');
              const detail = typeof c.summary === 'string' ? ` — ${c.summary.trim()}` : '';
              return `chapter ${span(c)} ${title}${detail}`;
            },
            'chapters',
            'pass an assetId to map one asset at a time',
          ),
        );
      }
      if (highlights.length > 0) {
        lines.push(
          boundedRecords(
            highlights,
            (h) => {
              const score = typeof h.score === 'number' ? ` (salience ${round2(h.score)})` : '';
              return `highlight ${span(h)} ${String(h.label ?? 'unlabelled')}${score}`;
            },
            'highlights',
            'pass an assetId to map one asset at a time',
          ),
        );
      }
      return lines.join('\n');
    }
    case 'read_edit_signals': {
      // Measured spans the run acts on in the same turn: 11 of 60 survived the JSON slice.
      // Whole records, in the time order the tool promises.
      if (!Array.isArray(value)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const signals = value as Record<string, unknown>[];
      if (signals.length === 0)
        return 'no edit signals — nothing measurable was supplied or found in this stretch';
      return `${signals.length} edit signal${signals.length === 1 ? '' : 's'} in time order:\n${boundedRecords(
        signals,
        (s) =>
          `${String(s.kind)} ${round2(Number(s.t0))}–${round2(Number(s.t1))}s ${String(
            s.observation,
          )} (${String(s.from)})`,
        'signals',
        'supply fewer signals, or narrow the ones you pass in',
      )}`;
    }
    case 'transcribe': {
      // An acknowledgement whose payload happens to carry every word. Repeating the words
      // here would bill the whole transcript twice in one run — once as the acknowledgement
      // and again on the get_transcript the model makes anyway — so the digest states what
      // landed and names the call that returns it. A declared omission with an address,
      // never a silent one.
      if (!Array.isArray(obj.words)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const words = obj.words as Record<string, unknown>[];
      if (words.length === 0)
        return 'transcribed no words — this asset carries no recognizable speech';
      const first = Number(words[0]?.start ?? 0);
      const last = Number(words[words.length - 1]?.end ?? 0);
      return (
        `transcribed ${words.length} timed words, ${round3(first)}–${round3(last)}s of source ` +
        `audio${typeof obj.assetId === 'string' ? ` in ${obj.assetId}` : ''}; the words are on ` +
        'the project now — read them with get_transcript (the full list is not repeated here)'
      );
    }
    case 'check_caption_legibility':
    case 'measure_loudness':
    case 'listen_to_edit':
    case 'measure_subject': {
      // Geometry the model places text by: the host already wrote it as lines (head, face
      // band, width per band, the title answer). A JSON slice would cut the band list and
      // the title answer — the two parts the call is made for.
      return typeof obj.reading === 'string'
        ? obj.reading
        : previewJson(value, ANALYSIS_PREVIEW_MAX);
    }
    case 'get_frame': {
      // The picture rides as an image part on this turn; the digest is the FACTS about it,
      // because that is what the run history keeps once the image is gone.
      // A sheet of the cut wrote its own: which clip is on which tile, and what is not on it.
      if (typeof obj.reading === 'string') return obj.reading;
      if (Array.isArray(obj.tiles)) return sourceSheetReading(obj.tiles as SheetTileFact[]);
      if (typeof obj.timeSeconds !== 'number') return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const size =
        typeof obj.width === 'number' && typeof obj.height === 'number' && obj.width > 0
          ? ` ${obj.width}×${obj.height}`
          : '';
      // A source frame is a moment of a FILE, uncropped — not of the edit.
      const source = typeof obj.assetId === 'string' ? obj.assetId : undefined;
      const span = source === undefined ? 'timeline' : 'file';
      const duration =
        typeof obj.durationSeconds === 'number'
          ? ` of a ${round2(obj.durationSeconds)}s ${span}`
          : '';
      // A clamped frame is a different moment than the one asked about. Saying so is the
      // difference between "the end looks wrong" and reasoning about the wrong frame.
      const clamped =
        obj.clamped === true && typeof obj.requestedTimeSeconds === 'number'
          ? ` — CLAMPED from the ${round2(obj.requestedTimeSeconds)}s you asked for, which is outside the ${span}`
          : '';
      const what =
        source === undefined
          ? 'frame'
          : `${source} as shot (whole uncropped source frame, not the edit)`;
      return `${what} at ${round2(obj.timeSeconds)}s${duration},${size} shown as an image${clamped}`;
    }
    case 'index_media': {
      // A progress record, not a record list — but previewJson still cut it, and "how far
      // did indexing get" is precisely the number that decides whether search_visual is
      // worth calling yet.
      if (typeof obj.total !== 'number' && typeof obj.indexed !== 'number')
        return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const indexed = typeof obj.indexed === 'number' ? obj.indexed : 0;
      const total = typeof obj.total === 'number' ? obj.total : 0;
      const cursor = typeof obj.cursor === 'number' ? obj.cursor : total;
      const reason = typeof obj.reason === 'string' && obj.reason !== '' ? ` — ${obj.reason}` : '';
      const remaining =
        cursor < total
          ? `; ${total - cursor} asset${total - cursor === 1 ? '' : 's'} still to go, call index_media again to continue`
          : '';
      return `indexed ${indexed} span${indexed === 1 ? '' : 's'} across ${cursor}/${total} asset${total === 1 ? '' : 's'}${remaining}${reason}`;
    }
    case 'measure_color': {
      if (isCutColorReading(value)) return cutColorTable(value);
      // The numbers are deliberately NOT rendered. `measure_color`'s contract is that the
      // model passes the revision-bound HANDLE to professional_color match_reference and
      // never copies the measurements — printing a hundred percentile readings into the log
      // is an invitation to do exactly the thing the tool description forbids, at the cost of
      // the channel coverage that actually decides whether a match can run.
      if (!Array.isArray(obj.samples) || typeof obj.clipId !== 'string')
        return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const samples = obj.samples as Record<string, unknown>[];
      const channels = [...new Set(samples.map((s) => String(s.channel)))];
      const startFrame = typeof obj.startFrame === 'number' ? obj.startFrame : 0;
      const endFrame = typeof obj.endFrame === 'number' ? obj.endFrame : 0;
      const occluded =
        obj.occlusionFree === true
          ? 'no other visible layer contaminated the sample'
          : 'ANOTHER VISIBLE LAYER CONTAMINATED THE SAMPLE — this reading is not a clean measurement of the shot';
      return (
        `measured ${String(obj.clipId)} over frames ${startFrame}–${endFrame} at revision ` +
        `${String(obj.projectRevision ?? '?')}: ${channels.length} channel${channels.length === 1 ? '' : 's'} ` +
        `(${channels.join(', ')}) across ${samples.length} reading${samples.length === 1 ? '' : 's'}; ${occluded}. ` +
        'The distributions themselves are held as evidence and deliberately not printed — pass ' +
        'this measurement handle to professional_color match_reference; never retype the numbers.'
      );
    }
    case 'get_selected_range': {
      // Two numbers — but "null" previewed as a bare `null` reads as a failed read rather
      // than as the user having selected nothing, and the two lead to opposite plans.
      if (value === null || value === undefined)
        return 'nothing is selected — the user has not marked a range, so any edit is on the whole timeline unless you say otherwise';
      if (typeof obj.start !== 'number' || typeof obj.end !== 'number')
        return previewJson(value, ANALYSIS_PREVIEW_MAX);
      return `selection ${round3(obj.start)}–${round3(obj.end)}s (${round2(obj.end - obj.start)}s) in timeline time`;
    }
    case 'find_mask_targets':
      return maskTargetsDigest(value) ?? previewJson(value, ANALYSIS_PREVIEW_MAX);
    case 'get_masks': {
      const masks = (Array.isArray(obj.masks) ? obj.masks : []) as Record<string, unknown>[];
      if (!Array.isArray(obj.masks)) return previewJson(value, ANALYSIS_PREVIEW_MAX);
      if (masks.length === 0) return `${String(obj.clipId ?? '?')} has no masks`;
      return `${masks.length} mask${masks.length === 1 ? '' : 's'} on ${String(obj.clipId ?? '?')}:\n${masks
        .map(
          (mask) =>
            `${String(mask.maskId)} · ${String(mask.kind)} · limits ${String(mask.target)} · ${
              mask.tracked === true ? 'tracked' : 'not tracked'
            } · ${String(mask.review)}${
              Number(mask.flaggedCount) > 0 ? ` (${String(mask.flaggedCount)} flagged)` : ''
            }${mask.underTransition === undefined ? '' : ` · ${String(mask.underTransition)}`}`,
        )
        .join('\n')}`;
    }
    case 'track_subject_automatically': {
      // Per-frame geometry, one record per frame: previewJson cut it after a handful of
      // sample rows, which is both useless and misleading. The samples are applied to the
      // mask by the tracked patch — the model never reasons over the coordinates — so the
      // digest reports the measurement and says plainly that the samples are not shown.
      const samples = (Array.isArray(obj.samples) ? obj.samples : []) as Record<string, unknown>[];
      const plan = (obj.plan ?? {}) as Record<string, unknown>;
      if (!Array.isArray(obj.samples) || typeof plan.clipId !== 'string')
        return previewJson(value, ANALYSIS_PREVIEW_MAX);
      const fps = typeof plan.fps === 'number' && plan.fps > 0 ? plan.fps : 0;
      const startSeconds = typeof plan.startSeconds === 'number' ? plan.startSeconds : 0;
      const span =
        fps > 0
          ? `${round2(startSeconds)}–${round2(startSeconds + samples.length / fps)}s`
          : `from ${round2(startSeconds)}s`;
      const engine = typeof obj.engine === 'string' ? obj.engine : 'unknown engine';
      const backend = typeof obj.backend === 'string' ? ` (${obj.backend})` : '';
      return (
        `tracked ${samples.length} frame${samples.length === 1 ? '' : 's'} of ${String(plan.clipId)} ` +
        `mask ${String(plan.maskEffectId ?? '?')} over ${span} with ${engine}${backend}. ` +
        'The per-frame positions are applied to the mask by the tracked patch and are not ' +
        'listed here; you never supply or edit them yourself.'
      );
    }
    default:
      // Reads whose payload is a handful of scalars, or prose the model asked for
      // verbatim: a (generously) bounded JSON preview is honest for those. The set is
      // asserted explicitly in `orchestrator.test.ts` — "every read tool either has a
      // digest or is on the list of reads that do not need one" — so a new read tool
      // cannot land here by accident the way ten of them already had.
      return previewJson(value, ANALYSIS_PREVIEW_MAX);
  }
}

/** Compact `key: value` rendering of a call's args for the tool card (U4). */
function summarizeArgs(args: Record<string, unknown>, max = 80): string {
  const line = Object.entries(args)
    .map(([key, value]) => `${key}: ${previewJson(value, 24)}`)
    .join(', ');
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/**
 * Hand the run's applied, validated work to the user when the perceptual gate did
 * not clear it.
 *
 * Every one of these exits used to `return` with the staged diffs still in hand,
 * which destroyed them: a run that had planned, called tools, proposed, validated
 * and applied real edits ended as a bare warning and a Retry button, with no way
 * to see or keep what it had done. The gate's job is to stop an edit being
 * presented as *checked* — not to delete it.
 *
 * So the edits are released marked `unverified`, which the diff contract already
 * defines as "a human-review proposal that must never enter an auto-commit path".
 * That is the same gate the unreachable-reviewer path uses, and it is the correct
 * one here too: what differs between "could not check" and "checked, and this
 * looks wrong" is how much the user is told, not whether the work survives. The
 * caller passes the concrete finding so the warning says which it is.
 *
 * Cancellation stays fail-closed and never reaches here: the user withdrew the
 * question, so surfacing an answer to it would be wrong.
 */
/**
 * Where in the programme a finding should send the user.
 *
 * The earliest start among the clips the edit touched: a review talks about the change, and
 * the change begins there. Undefined when the edit touched no clip (a track-level mute, say)
 * — better to offer no jump than to send someone to 0:00 and let them conclude the finding
 * is about the opening.
 */
/**
 * The frame an evidence request is about, whatever kind it is.
 *
 * A frame request carries `atFrame`; the windowed kinds (range, audio, loudness, motion,
 * comparison) carry `startFrame`. Probed rather than switched on `kind` so a new request
 * shape that carries either is located without a second place to update.
 */
export function requestFrame(request: TemporalEvidenceRequest): number | undefined {
  const record = request as unknown as Record<string, unknown>;
  for (const key of ['atFrame', 'startFrame']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

/**
 * Where the earliest FAILING piece of temporal evidence sits, in seconds.
 *
 * `ReviewFinding.atSeconds` is documented as "where in the programme it sits, for a jump
 * affordance", and it was filled with {@link earliestTouchedSecond} — the start of the
 * earliest clip the reviewed TURN touched, stamped identically on every finding that turn
 * produced. That is where the edit was, not where the defect is.
 *
 * Run `25e06a6f` reported `Program ending is black (frame 1493)` — 49.767s of a 49.8s
 * programme — twice, at `0s` and at `0.067s`, because the turns that triggered those
 * reviews had touched a clip starting at zero. An editor following the jump lands at the
 * top of the timeline to look at a defect in its final frame.
 *
 * The failing request knows its own frame, so the finding is placed from that, earliest
 * first when several failed. A review that fails with no frame anywhere (a whole-programme
 * check) still falls back to the turn's location, which is better than nothing.
 */
export function failingReviewSecond(
  requests: readonly TemporalEvidenceRequest[],
  failing: readonly { readonly requestId: string; readonly atFrame?: number }[],
  fps: number,
): number | undefined {
  if (!(Number.isFinite(fps) && fps > 0)) return undefined;
  const frameById = new Map(requests.map((request) => [request.requestId, requestFrame(request)]));
  // The evidence's own offending frame first; the request's window start only when the
  // evidence named none.
  const frames = failing
    .map((check) => check.atFrame ?? frameById.get(check.requestId))
    .filter((frame): frame is number => frame !== undefined);
  return frames.length === 0 ? undefined : Math.min(...frames) / fps;
}

function earliestTouchedSecond(project: Project, region: TouchedRegion): number | undefined {
  let earliest: number | undefined;
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) {
      if (!region.clipIds.has(clip.id)) continue;
      if (earliest === undefined || clip.start < earliest) earliest = clip.start;
    }
  }
  return earliest;
}

/**
 * The silence this run actually measured, with the handle it is filed under (P4.3).
 *
 * The dead-air check can always answer from the mapped transcript, so this is a sharpening
 * rather than a dependency — but a finding that cites `ev_7` is one the editor (and the
 * next turn) can go and read, where a bare number is one they have to take on trust. That
 * is the same standard `clearedWithHandle` established: a marker with no address is an
 * apology, not an instruction.
 *
 * Only `analyze_silence` payloads are read, and only their `ranges`. A store scan that
 * guessed at shapes would be a second, undeclared contract with every analysis tool.
 */
/**
 * The faces the run measured (`measure_subject`), for the critic's element-over-a-face advisory
 * (plan/elements EL8.1): each payload's subject box between the top of the head and the
 * shoulder line — "text above the shoulders and below the head top is on the face" — over the
 * span it was measured for. A payload without both lines names no face and is skipped.
 */
function measuredSubjects(evidence: EvidenceStore): Pick<CritiqueOptions, 'subjects'> {
  const subjects: MeasuredSubject[] = [];
  for (const entry of evidence.entries()) {
    if (entry.source !== 'measure_subject') continue;
    const data = (entry.data ?? {}) as Record<string, unknown>;
    const box = data.box;
    const { start, end, headTop, shoulders } = data;
    if (
      !Array.isArray(box) ||
      box.length !== 4 ||
      !box.every((value) => typeof value === 'number') ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      typeof headTop !== 'number' ||
      typeof shoulders !== 'number' ||
      shoulders <= headTop
    ) {
      continue;
    }
    const [x0, , x1] = box as [number, number, number, number];
    subjects.push({
      start,
      end,
      face: { x: x0, y: headTop, width: x1 - x0, height: shoulders - headTop },
    });
  }
  return subjects.length === 0 ? {} : { subjects };
}

function measuredSilences(evidence: EvidenceStore): Pick<CritiqueOptions, 'silences'> {
  for (const entry of [...evidence.entries()].reverse()) {
    if (entry.source !== 'analyze_silence') continue;
    const data = (entry.data ?? {}) as Record<string, unknown>;
    if (!Array.isArray(data.ranges)) continue;
    const ranges = (data.ranges as Record<string, unknown>[])
      .filter((r) => typeof r.start === 'number' && typeof r.end === 'number')
      .map((r) => ({ start: r.start as number, end: r.end as number }));
    return { silences: { ranges, handle: entry.id } };
  }
  return {};
}

/**
 * The clip ids a rejected patch was withholding.
 *
 * `editor-core` rejects a bad clip reference with `Clip not found: <id>` and stops there —
 * correctly, since it must not import the AI layer, and it already names the clip and the
 * operation. But the model reads only this note, and "not found" alone leaves it re-issuing
 * the same id or spending a turn on `get_clips`. This is the same repair `dca15af` made for
 * tracks, applied where validation issues become the model's note: append the real ids once,
 * for the first unknown clip in the batch (a batch tool usually mistyped one id, and eight
 * copies of the timeline listing would cost more than the rejection itself).
 *
 * Matched on the message rather than on `missing_reference`: the same `Clip not found: <id>`
 * reaches here as `unsupported_operation` when the semantic contract replay is what rejected
 * it, and the reader cannot tell — or care — which gate caught the typo.
 *
 * @param project - The working copy the operations were validated against.
 * @param issues - The error-severity issues, in the order they are reported.
 * @returns The candidates line, or `''` when no issue names an unknown clip.
 */
function unknownClipHelp(project: Project, issues: readonly ValidationIssue[]): string {
  for (const issue of issues) {
    const named = /Clip not found: ([^\s,;]+)/.exec(issue.message);
    if (named) return clipCandidates(project, named[1]!);
  }
  return '';
}

export class Orchestrator {
  private readonly executor: HostToolExecutor | undefined;
  /** See {@link OrchestratorOptions.disabledTools}. */
  private readonly disabledTools: (() => Iterable<string>) | undefined;
  /** P7.3 dev/debug affordance — see {@link OrchestratorOptions.recordEffects}. */
  private readonly recordEffects: boolean;
  private readonly onRecording: ((recording: RunRecording) => void) | undefined;
  private readonly replayRuntime: (() => EffectRuntime) | undefined;
  private readonly effectObserver: EffectRuntimeObserver | undefined;
  /** See {@link OrchestratorOptions.tierProviders}. Empty unless the host opted in. */
  private readonly tierProviders: Partial<Record<ModelTier, AiProvider>>;
  /** See {@link OrchestratorOptions.packagedStickers}. */
  private readonly packagedStickers: boolean;
  /** See {@link OrchestratorOptions.exportShapesText}. */
  private readonly exportShapesText: () => boolean;
  /**
   * The editor voice of each run in flight, by {@link turnKeyOf}.
   *
   * Held here rather than threaded, because the two places that need it share nothing else:
   * {@link streamAssistant} projects the model's prose as it streams, and {@link spoken}
   * projects every other event on its way out. A `TurnRef` cannot carry it — the reducer
   * serialises that into every checkpoint.
   */
  private readonly voices = new Map<string, EditorVoice>();

  public constructor(
    private readonly provider: AiProvider,
    options: OrchestratorOptions = {},
  ) {
    this.executor = options.executor;
    this.disabledTools = options.disabledTools;
    this.recordEffects = options.recordEffects ?? false;
    this.onRecording = options.onRecording;
    this.replayRuntime = options.replayRuntime;
    this.effectObserver = options.effectObserver;
    this.tierProviders = options.tierProviders ?? {};
    this.packagedStickers = options.packagedStickers === true;
    this.exportShapesText = options.exportShapesText ?? (() => false);
  }

  /**
   * The provider serving one {@link ModelTier}: its configured override, else the
   * host-selected provider. The direct-call twin of the effect runtime's own tier lookup,
   * for the one model call that does not go through a run runtime (the classifier).
   */
  private providerForTier(tier: ModelTier): AiProvider {
    return this.tierProviders[tier] ?? this.provider;
  }

  /**
   * The provider that answers an agent or question step: both run on the `mid` tier through the
   * run's effect runtime. What a step may be sent (window, output room, pictures) is this
   * provider's to say, not the host-selected one's.
   */
  private stepProvider(): AiProvider {
    return this.providerForTier('mid');
  }

  /**
   * What ONE model call may honestly be charged at (TRACKING M5): the price class of the
   * model that ACTUALLY serves `tier` — a configured tier provider, else the run's own — or
   * `undefined` (unpriced) when this SDK cannot price that model.
   *
   * WHY per call, not per run: a tier is a routing label, not a model. The classifier was
   * billed as `small` and the repair pass as `large` whatever served them, so an Opus run with
   * no tier providers charged its own routing call at Haiku rates and a Sonnet run's repair at
   * Opus rates, and a cheap classifier configured on another provider was priced from the run
   * provider's table. A call is priced by the model that answered it, or not at all.
   */
  private pricingForCall(
    tier: ModelTier,
  ):
    | { readonly tier: ModelTier; readonly prices: Readonly<Record<ModelTier, TierPrice>> }
    | undefined {
    const pricing = runPricingFor(this.providerForTier(tier));
    return pricing === undefined
      ? undefined
      : { tier: pricing.primaryTier, prices: pricing.prices };
  }

  /**
   * Build the {@link EffectRuntime} for one run, wrapped
   * in {@link createRecordingEffectRuntime} when `recordEffects` is on (P7.3). `finish` must
   * be called once the run settles (on every terminal path) so a recording run always hands
   * its `RunRecording` to `onRecording` — plain (non-recording) runs get a no-op `finish`.
   */
  private createRunRuntime(structuredExecutor?: StructuredEffectExecutor): {
    runtime: EffectRuntime;
    finish: () => void;
  } {
    const base = this.replayRuntime
      ? this.replayRuntime()
      : createEffectRuntime({
          provider: this.provider,
          ...(Object.keys(this.tierProviders).length === 0
            ? {}
            : { tierProviders: this.tierProviders }),
          ...(this.effectObserver === undefined ? {} : { observer: this.effectObserver }),
          ...(this.executor ? { executor: this.executor } : {}),
          ...(structuredExecutor ? { structuredExecutor } : {}),
        });
    if (!this.recordEffects) return { runtime: base, finish: () => {} };
    const recorder = createRecordingEffectRuntime(base);
    let finished = false;
    return {
      runtime: recorder.runtime,
      // Every caller's normal-completion and settle-on-throw paths are mutually
      // exclusive for one run, so `finish` is never actually called twice; kept
      // idempotent defensively.
      /* v8 ignore start */
      finish: () => {
        if (finished) return;
        finished = true;
        this.onRecording?.(recorder.takeRecording());
      },
      /* v8 ignore stop */
    };
  }

  /** Adapt live browser or durable desktop controls to typed user-wait effects. */
  private controlEffectExecutor(controls: AgentRunControls): StructuredEffectExecutor | undefined {
    if (!controls.planApproval && !controls.askUser) return undefined;
    return {
      run: async (effect, signal) => {
        /* v8 ignore start -- this executor is only ever wired as the `user_wait`
           handler; render/verification/persistence effects
           have their own dedicated handling. Kept exhaustive against the wider
           StructuredRuntimeEffect union so a future effect kind routed here is a
           runtime error, not a silent no-op. */
        if (effect.kind !== 'user_wait') {
          throw new Error(`Control executor cannot run effect "${effect.kind}".`);
        }
        /* v8 ignore stop */
        if (effect.gateKind === 'plan_approval') {
          /* v8 ignore start -- the kernel only issues a plan_approval gate when
             `controls.planApproval` is wired and always with a string[] payload. */
          if (!controls.planApproval || !Array.isArray(effect.payload)) {
            throw new Error('Plan approval effect has no matching control or valid steps.');
          }
          /* v8 ignore stop */
          const steps = effect.payload.filter((step): step is string => typeof step === 'string');
          return waitWithSignal(controls.planApproval.requestApproval(steps), signal);
        }
        // Falling through both gateKind checks below (never entering either block) means
        // `effect.gateKind === 'patch_review'` — defined in the protocol (run-contracts.ts)
        // ahead of the patch-review UI that will issue it, so no caller produces it yet.
        // v8 attributes the untaken branch to the "question" block's closing brace; kept
        // exhaustive (with the terminal throw) so wiring that UI without updating this
        // executor is a runtime error, not a silent hang.
        /* v8 ignore start */
        if (effect.gateKind === 'question') {
          if (!controls.askUser || typeof effect.payload !== 'object' || !effect.payload) {
            throw new Error('Question effect has no matching control or valid payload.');
          }
          const payload = effect.payload as { question?: unknown; options?: unknown };
          if (typeof payload.question !== 'string') {
            throw new Error('Question effect requires a question.');
          }
          const options = Array.isArray(payload.options)
            ? payload.options.flatMap(parseAskOption)
            : undefined;
          return waitWithSignal(
            controls.askUser.requestAnswer(effect.gateId, payload.question, options),
            signal,
          );
        }
        throw new Error(`Unsupported user-wait gate "${effect.gateKind}".`);
        /* v8 ignore stop */
      },
    };
  }

  /**
   * What keeps one agent run's cached prompt alive between its model calls, or `undefined` when
   * the provider that serves the run's steps has no cache to keep. A replayed run gets none: its
   * answers come from a recording, so there is nothing to refresh and nothing may be spent.
   *
   * @param onRefreshed - Told what each finished refresh was billed.
   */
  private promptCacheRefresher(
    onRefreshed: (request: AiCompletionRequest, usage: Usage | undefined) => void,
    run: { readonly signal?: AbortSignal; readonly timers?: TimerApi | undefined } = {},
  ): PromptCacheRefresher<AiCompletionRequest> | undefined {
    const provider = this.providerForTier('mid');
    if (this.replayRuntime !== undefined) return undefined;
    if (!cachesPromptPrefix(provider.name) || !provider.refreshPromptCache) return undefined;
    return new PromptCacheRefresher<AiCompletionRequest>({
      ...run,
      refresh: async (request, signal) => {
        onRefreshed(request, await provider.refreshPromptCache?.(request, signal));
      },
    });
  }

  /** Complete one model request through the caller's run runtime. */
  private async completeModel(
    request: AiCompletionRequest,
    signal: AbortSignal | undefined,
    effectRuntime: EffectRuntime,
    tier: ModelTier = 'mid',
  ): Promise<AiResponse> {
    const result = await effectRuntime.run({ kind: 'model', request, tier }, signal);
    /* v8 ignore start -- a `{ kind: 'model' }` request always settles a `{ kind: 'model' }`
       result (see effect-runtime.ts's runModel); kept as a defensive type-narrowing guard. */
    if (result.kind !== 'model') {
      throw new Error('Model effect returned an unexpected result.');
    }
    /* v8 ignore stop */
    return result.response;
  }

  private toolContext(input: ContextInput): ToolContext {
    return {
      project: input.project,
      // What the EDITOR wrote — not the model, not a tool. It is the one source two masking
      // rules trust. The numbers a `userShape` may carry come from the CURRENT request only,
      // and only those bound to a size or position there (AM1.6): a "20" from three messages
      // ago, or one next to "seconds", is not a coordinate (masking/geometry-provenance.ts).
      // A pick-required candidate becomes usable from any of the editor's messages
      // (masking/candidate-id.ts), because the sidebar picker writes the id into one.
      userNumbers: geometryNumbersIn(input.userPrompt),
      userPickedCandidateIds: candidateIdsIn(editorWords(input)),
      ...(this.packagedStickers ? { packagedStickers: true } : {}),
      ...(input.projectRevision === undefined ? {} : { projectRevision: input.projectRevision }),
      // The turn number is the conversation's own clock: the user's messages so far
      // plus the one being answered. Derived rather than plumbed, so every caller
      // that passes history gets dated memory writes without changing its call.
      turn: (input.history ?? []).filter((m) => m.role === 'user').length + 1,
      ...(input.selection ? { selection: input.selection } : {}),
      // The shot ledger the context builder renders clip rows from, handed to the tools as
      // well (VU2.5). By reference, not copied: it is an immutable snapshot, and the
      // picture slice derived from it is memoized per `(index, ledger)` — so a tool that
      // returns facts costs a map lookup rather than a re-derivation.
      ...(input.ledger === undefined ? {} : { ledger: input.ledger }),
      // Re-stamped, not passed through. The snapshot is captured once when the turn
      // starts, and in agent mode the agent's own first edit would otherwise make every
      // selection-authored tool refuse `stale_context` for the rest of the run — see
      // `rebaseEditorInteractionContext`. A selection whose clips have moved is still
      // refused; only an intact one is carried forward.
      ...(input.interaction
        ? {
            interaction: rebaseEditorInteractionContext(
              input.interaction,
              input.project,
              input.projectRevision,
            ),
          }
        : {}),
      // ADR 0057: hand the load_skill tool its lookup map. Bundled skills are the
      // default; ContextInput.skills overrides for tests/host configuration.
      skills: skillsByName(input.skills ?? BUNDLED_SKILLS),
    };
  }

  /**
   * Agent-path input normalization (ADR 0057): default the skills manifest to the
   * SDK's bundled skills so every agent run advertises them with zero host wiring.
   * Chat/edit modes stay manifest-free unless the caller opts in via
   * {@link ContextInput.skills}.
   */
  private withSkills(input: ContextInput): ContextInput {
    if (input.skills) return input;
    return { ...input, skills: skillsOnOffer(BUNDLED_SKILLS, this.unroutableToolNames()) };
  }

  /**
   * Turn one mutating tool call into operations. Read/action calls return [] so
   * a model that inspects state mid-edit doesn't break the flow. Throws a
   * {@link ToolInvocationError} for unknown/unavailable tools or invalid args.
   * Delegates to the shared {@link operationsForCall} (`tool-dispatch.ts`, P3.2) —
   * the live planner path's `propose_edit` task uses the exact same logic.
   */
  private operationsFor(call: ToolCall, ctx: ToolContext): AnyOperation[] {
    // The offer is filtered too; this holds for a model that names a tool it was not shown.
    if (this.unroutableToolNames().has(call.name)) {
      throw new ToolRefusalError(toolNotOnThisSurfaceNote(call.name));
    }
    return operationsForCall(call, ctx);
  }

  /** {@link operationsFor}, reading "the timeline already meets this" as no operations. */
  private operationsStillNeeded(call: ToolCall, ctx: ToolContext): AnyOperation[] {
    try {
      return this.operationsFor(call, ctx);
    } catch (error) {
      if (isNothingToChange(error)) return [];
      throw error;
    }
  }

  /**
   * What this host cannot or will not run: the executor's unroutable tools plus the ones the
   * host switched off ({@link OrchestratorOptions.disabledTools}). The executor's own set is
   * returned untouched when nothing is switched off, so the common path allocates nothing.
   */
  private unroutableToolNames(): ReadonlySet<string> {
    const fromExecutor = this.executor?.unroutableTools?.() ?? EMPTY_TOOL_NAMES;
    const disabled = [...(this.disabledTools?.() ?? [])];
    if (disabled.length === 0) return fromExecutor;
    return new Set([...fromExecutor, ...disabled]);
  }

  /** A new agent run's tool-domain ledger, already full when the provider caches the prefix. */
  private newToolDomainLedger(): Set<ToolDomain> {
    return initialToolDomains(this.startsWithEveryTool(), this.unroutableToolNames());
  }

  /** Does an agent run here start with every tool domain, leaving nothing to load? */
  private startsWithEveryTool(): boolean {
    return cachesPromptPrefix(this.stepProvider().name);
  }

  /** The mutating tools the single-shot modes (edit, variations, autocomplete) offer. */
  private mutatingToolsOnOffer(): ReturnType<typeof toolDescriptors> {
    const unroutable = this.unroutableToolNames();
    return toolDescriptors((tool) => tool.mutates && !unroutable.has(tool.name));
  }

  /** Build + validate + diff a patch from a set of operations. */
  private assemble(input: ContextInput, operations: AnyOperation[], reason: string): EditResult {
    return assembleEdit(input.project, operations, reason);
  }

  /**
   * Build the Critic options for an agent/review pass from the run input + options.
   * Shared by {@link agent}, {@link streamAgent}, and {@link review} so the self-check
   * behaves identically on every surface. `producedChanges` is omitted (not `false`)
   * when unknown so the standalone review keeps its current semantics.
   */
  private critiqueOptions(
    input: ContextInput,
    options: AgentOptions,
    producedChanges?: boolean,
    /**
     * The run's evidence store (P4.3). The critic is another consumer of the run's
     * context, and it used to get a THINNER view than the planner did: a run that could
     * see the whole transcript while planning saw only the timeline while reviewing, and
     * would approve cuts it would have rejected. Optional because the standalone `review`
     * route has no run behind it — an absent store means "nothing was gathered", which is
     * different from "nothing was found" and is reported as such by the checks.
     */
    evidence?: EvidenceStore,
    /** What the run has heard at its cuts, on the routes that listen. */
    cutsHeard?: CutsHeard,
  ): CritiqueOptions {
    // A request that stated a RANGE ("20–35 seconds") also stated its own tolerance; using
    // the 2s default over the range's midpoint would fail a 34-second cut the brief allowed.
    const stated = statedDuration(options);
    const durationTargetSeconds = stated?.seconds;
    const durationToleranceSeconds = stated?.toleranceSeconds;
    // The measured half of "make it feel like this" (P3.4). The reference's numbers reach
    // the Critic WITHOUT passing through the model: a run cannot forget, round or re-derive
    // a target it never had to restate, and the check the run is graded by and the target
    // the plan was given are one reading of one analysis.
    const directives = referenceDirectives(input.references ?? []);
    const medianShotTargetSeconds = directives.medianShotSeconds;
    const medianShotToleranceSeconds = shotLengthTolerance(directives);
    const medianShotSource = directives.applied.find((c) => c.line.startsWith('Pacing:'));
    const pictureAreas = bakedPictureAreas(input.ledger);
    const subjects = subjectTracks(input.ledger);
    const sourceCuts = knownSourceCuts(input.ledger);
    const pauses = knownPauses(input.ledger);
    return {
      userPrompt: input.userPrompt,
      ...(producedChanges !== undefined ? { producedChanges } : {}),
      ...(durationTargetSeconds !== undefined ? { durationTargetSeconds } : {}),
      ...(durationToleranceSeconds !== undefined ? { durationToleranceSeconds } : {}),
      ...(medianShotTargetSeconds !== undefined ? { medianShotTargetSeconds } : {}),
      ...(medianShotToleranceSeconds !== undefined ? { medianShotToleranceSeconds } : {}),
      ...(medianShotSource !== undefined
        ? { medianShotSource: `${medianShotSource.profileId}: ${medianShotSource.line}` }
        : {}),
      ...(options.targetPlatform !== undefined ? { targetPlatform: options.targetPlatform } : {}),
      ...(options.render !== undefined ? { render: options.render } : {}),
      ...(evidence ? measuredSilences(evidence) : {}),
      ...(evidence ? measuredSubjects(evidence) : {}),
      ...(pictureAreas === undefined ? {} : { pictureAreas }),
      ...(subjects === undefined ? {} : { subjectTracks: subjects }),
      ...(sourceCuts === undefined ? {} : { sourceCuts }),
      ...(pauses === undefined ? {} : { pauses }),
      ...(cutsHeard === undefined ? {} : { cutsHeard }),
    };
  }

  /** Q&A over transcript/timeline; no mutation (PRD §7.1, §8.2). */
  public async chat(input: ContextInput): Promise<AiResponse> {
    // No tools on this route, so nothing is attached after assembly — but the WINDOW is
    // still the selected model's rather than a hardcoded 190K.
    return this.provider.complete({ messages: buildContext(this.budgeted(input, 0)) });
  }

  /** Structured plan; no mutation, no render. */
  public async plan(input: ContextInput): Promise<AiResponse> {
    const messages = [
      ...buildContext(this.budgeted(input, estimateTokens(PLAN_MODE_INSTRUCTION))),
      { role: 'user' as const, content: PLAN_MODE_INSTRUCTION },
    ];
    // A plan turn forbids tool calls, so advertising tool schemas is pure token waste
    // (~541 tok of read-tool descriptors) AND contradictory prompting that can nudge a
    // weaker model into emitting a tool call anyway. Send no tools.
    return this.provider.complete({ messages });
  }

  /** Cmd+K small reviewable edit → returns a validated, diffable patch (PRD §7.2). */
  public async edit(input: ContextInput): Promise<EditResult> {
    const editTools = this.mutatingToolsOnOffer();
    const response = await this.provider.complete({
      messages: buildContext(this.budgeted(input, toolSchemaCost(editTools))),
      tools: editTools,
    });
    const ctx = this.toolContext(input);
    const operations = (response.toolCalls ?? []).flatMap((call) =>
      this.operationsStillNeeded(call, ctx),
    );
    const reason = response.text || 'AI edit';
    return this.assemble(input, operations, reason);
  }

  /**
   * Propose {@link EDIT_VARIATION_COUNT} independent candidate takes on the SAME `edit`-mode
   * request (H1.5 / AGENT-NATIVE-COMPLETION-PLAN.md P13.1 — "variations / A-B compare").
   *
   * Each candidate is produced by its OWN real `provider.complete()` call — sampled at a
   * different `temperature`, reusing the provider abstraction's existing knob rather than
   * inventing new sampling machinery — and turned into a patch through the exact same
   * `assemble()`/`assembleEdit()` path {@link edit} uses for a single proposal (never a
   * parallel proposal pipeline). A candidate that calls no tool, or whose tool calls all
   * fail to resolve to operations, contributes no variant — a run only ever returns real,
   * reviewable candidates, never a fabricated empty one.
   *
   * Non-streaming by design (unlike {@link streamEdit}'s live token deltas): a provider's
   * `stream()` transport has no way to carry real token `usage` on its terminal chunk — only
   * `complete()`'s {@link AiResponse.usage} does (providers/types.ts) — and this method's
   * entire point is an HONEST combined cost across every candidate (never just the first),
   * so every candidate call goes through `complete()`. `cost` is `{tokens: 0, usd: 0}` when no
   * candidate's response reported real usage (e.g. every provider stays honest per P7.1 — no
   * provider ever fabricates a token count when it can't read one off its own response).
   */
  public async editVariations(
    input: ContextInput,
    signal?: AbortSignal,
  ): Promise<{
    readonly variants: readonly EditResult[];
    readonly cost: { tokens: number; usd: number };
  }> {
    const tools = this.mutatingToolsOnOffer();
    const messages = buildContext(this.budgeted(input, toolSchemaCost(tools)));
    const ctx = this.toolContext(input);
    const variants: EditResult[] = [];
    // Same rule as the agent loop: an unpriced provider reports 0, not a tier-table guess.
    const variationPricing = runPricingFor(this.provider);
    let tokens = 0;
    let usd = 0;
    for (const temperature of VARIATION_TEMPERATURES.slice(0, EDIT_VARIATION_COUNT)) {
      const response = await this.provider.complete(
        { messages, tools, ...(temperature !== undefined ? { temperature } : {}) },
        signal,
      );
      if (response.usage) {
        const inputTok = response.usage.inputTokens ?? 0;
        const outputTok = response.usage.outputTokens ?? 0;
        tokens += inputTok + outputTok;
        usd +=
          variationPricing === undefined
            ? 0
            : // The class of the model that answered (M5) — these calls go straight to
              // `this.provider`, so a fixed tier label mispriced every non-default model.
              estimateUsd(
                variationPricing.primaryTier,
                { input: inputTok, output: outputTok },
                variationPricing.prices,
              );
      }
      const operations: AnyOperation[] = [];
      for (const call of response.toolCalls ?? []) {
        try {
          operations.push(...this.operationsFor(call, ctx));
        } catch {
          // A malformed call drops only THIS candidate's operations from that call — it
          // never discards the run (mirrors streamEdit's per-call recovery below).
        }
      }
      // Nothing reviewable from this candidate (no tool call, or every call rejected) —
      // contribute no variant rather than a fabricated empty diff.
      if (operations.length === 0) continue;
      variants.push(this.assemble(input, operations, response.text || 'AI edit'));
    }
    return { variants, cost: { tokens, usd } };
  }

  /** Next-best-edit suggestions: each tool call becomes its own small patch (PRD §7.5). */
  public async autocomplete(input: ContextInput): Promise<EditResult[]> {
    const suggestTools = this.mutatingToolsOnOffer();
    const response = await this.provider.complete({
      messages: buildContext(this.budgeted(input, toolSchemaCost(suggestTools))),
      tools: suggestTools,
    });
    const ctx = this.toolContext(input);
    const reason = response.text || 'Suggested edit';
    return (response.toolCalls ?? [])
      .map((call) => this.operationsStillNeeded(call, ctx))
      .filter((ops) => ops.length > 0)
      .map((ops) => this.assemble(input, ops, reason));
  }

  // -------------------------------------------------------------------------
  // Agent mode (PRD §7.4) — multi-step autonomous edit + self-check
  // -------------------------------------------------------------------------

  /**
   * The tools a turn advertises, scoped by route (E5,
   * plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md).
   *
   * - `'agent'` (the default — every existing caller): the full editing surface,
   *   identical to {@link toolDescriptors}.
   * - `'question'`: the read-only Q&A surface — `read`/`analysis`/`ask` kinds only, via
   *   the K6.2 scope seam ({@link selectTools} under {@link QUESTION_ROUTE_PERMISSIONS}).
   *   A question turn cannot apply ops, so a mutating or rendering descriptor in its
   *   prompt is pure token cost plus an invitation to promise an edit it cannot make.
   *   As of E5.5 the question route (`streamChat`) really sends this surface and
   *   executes its calls — including `ask_user` (P12), which pauses on the run's
   *   AskUser gate exactly as in agent mode. Out-of-scope calls are refused there.
   *
   * Nothing else narrows an agent turn. A stage-scoped surface (ADR 0075 §3.6), a one-turn
   * "action recovery" surface and a commit-only surface each withheld tools the run had
   * loaded, and each grew a list of exemptions every time it stranded a run — `get_frame`,
   * `detect_beats`, `transcribe`, `measure_color`, `render_preview`, `add_stock`… Desktop
   * run `001be135` placed its voiceover first, which put the run in `apply`, and was told
   * `describe_footage` was "held back for this stage" on its second step — so it matched a
   * seven-minute narration to footage it was not allowed to look at. ADR 0199 removed all
   * three: what a turn can call is what the run has loaded.
   *
   * The registry itself is untouched either way: the MCP surface builds straight from
   * `TOOL_REGISTRY`. Public so hosts and tests can inspect the exact advertised surface
   * per route.
   */
  /**
   * Can this run's model read an image?
   *
   * The same predicate {@link agentTools} filters `vision` descriptors with and
   * `agentModeInstruction` gates its get_frame paragraph on — exposed so context that is
   * assembled OUTSIDE the orchestrator can agree with it. `summarizeVisualStatus` is the
   * case: it advises what to reach for when content search is unavailable, and advising a
   * sightless run to look at a frame contradicts the tool list the same turn carries.
   */
  public canSeeFrames(): boolean {
    const provider = this.stepProvider();
    return supportsVision(provider.name, provider.modelId);
  }

  /** Whether this run is offered `get_frame` and there is picture in the edit to look at. */
  private canLookAtCut(project: Project): boolean {
    return (
      this.canSeeFrames() &&
      !this.unroutableToolNames().has('get_frame') &&
      pictureEndSeconds(project.timeline) > 0
    );
  }

  public agentTools(
    scope: AgentToolScope = 'agent',
    /**
     * Tool domains this run has pinned (progressive disclosure — `tool-domains.ts`).
     * Absent means "advertise everything", which is what the budget reservation and the
     * MCP-facing callers want; a live agent turn always passes the run's ledger.
     */
    loadedDomains?: ReadonlySet<ToolDomain>,
  ): ReturnType<typeof toolDescriptors> {
    const questionScope =
      scope === 'question'
        ? new Set(selectTools({ permissions: [...QUESTION_ROUTE_PERMISSIONS] }).map((t) => t.name))
        : undefined;
    // A tool whose entire output is a picture is worse than useless to a model that
    // cannot see one: the frame is billed as input tokens and the answer is a confident
    // description of an image the model never received. Withhold the descriptor entirely
    // rather than let it be called and fail (see `supportsVision`).
    const sighted = this.canSeeFrames();
    // What this HOST cannot fulfil is not offered. Statically known, declared by the
    // executor (`HostToolExecutor.unroutableTools`), and the reason is upstream of every
    // guard: a tool the model can see, it will call. Run 6 of 2026-09-05 called
    // `render_preview` eight times on a surface with no route for it, and paid the two
    // render descriptors' schema on every one of its 308 requests besides.
    const unroutable = this.unroutableToolNames();
    // A run that started with every domain has nothing to load, and a question turn there
    // is offered its whole surface anyway. If the host switches a domain ON mid-run the
    // ledger no longer covers it, and `load_tools` returns.
    const nothingToLoad =
      this.startsWithEveryTool() &&
      (loadedDomains === undefined
        ? questionScope !== undefined
        : everyDomainLoaded(loadedDomains, unroutable));
    const offered = toolDescriptors((tool) => {
      if (unroutable.has(tool.name)) return false;
      if (nothingToLoad && tool.name === 'load_tools') return false;
      // Lifecycle work the orchestrator owns is never model-selectable. `tool-scope.ts`
      // declares this and `autonomous-tool-contract.ts` throws over it, but the filter lived
      // only in `selectTools` — so the ONE surface with a live editor in front of it offered
      // `index_media` as an ordinary call, and a model could start a paced, billable indexing
      // job inside a run whose budget assumed it could not.
      if ((IMPLICIT_ONLY_TOOL_NAMES as readonly string[]).includes(tool.name)) return false;
      if (!sighted && tool.capabilities?.includes('vision')) return false;
      if (questionScope !== undefined && !questionScope.has(tool.name)) return false;
      // A plan is what an agent RUN is held to: its conductor continues while an item is
      // open. A question turn has no conductor, so the call would draw a checklist nothing
      // honours — and bill its schema on every question.
      if (questionScope !== undefined && tool.name === 'update_plan') return false;
      // Progressive disclosure. The core set plus whatever this run has asked for; see
      // `tool-domains.ts` for the measurement that made this necessary.
      return loadedDomains === undefined || toolIsAdvertised(tool.name, loadedDomains);
    });
    // `load_tools` names every domain; it must not name one this host cannot offer.
    return withDomainIndexFor(unroutable, offered);
  }

  /**
   * The same request, with the budget the trimmer will actually decide against
   * (context-management P1.2). Every route resolves it this way, so switching model in
   * Settings moves the room the trimmer uses and not only the number the composer shows.
   *
   * @param reservedPromptTokens - What this route attaches AFTER assembly: its tool
   *   schemas, its mode instruction, its pinned playbooks. Zero is honest for a route
   *   that attaches none of them.
   */
  /**
   * The input every route assembles its context from: the budget resolved for THIS
   * provider, and the reference pictures withheld from a model that cannot read them.
   *
   * The withholding lives here because every route assembles through this method, so no
   * route can be the one that bills a text-only model for an image it will answer about
   * blind — the same rule that keeps `get_frame` off its tool list (`agentTools`). The
   * measured reference lines still go: they are the text-only model's whole reference.
   */
  private budgeted(
    input: ContextInput,
    reservedPromptTokens: number,
    provider: AiProvider = this.provider,
  ): ContextInput {
    const { referenceImages, ...rest } = input;
    const sighted =
      referenceImages !== undefined &&
      referenceImages.length > 0 &&
      supportsVision(provider.name, provider.modelId);
    return {
      ...rest,
      ...(sighted ? { referenceImages } : {}),
      budget: resolveContextBudget(input, provider, reservedPromptTokens),
    };
  }

  /**
   * The cost of the WIDEST tool set an agent run can advertise.
   *
   * Widest, not per-stage, on purpose: the stage policy narrows the set mid-run (F5), and
   * a budget that shrank and grew with it would let a turn fit under a reservation the
   * NEXT turn exceeds. Reserving the maximum means the room the trimmer works with is
   * stable for the whole run, which is also what P5.3 makes literally true. Memoized —
   * the set is a pure function of this orchestrator's provider and model.
   */
  private agentToolCostMemo: number | undefined;
  private agentToolCost(): number {
    this.agentToolCostMemo ??= toolSchemaCost(
      this.agentTools('agent', this.startsWithEveryTool() ? this.newToolDomainLedger() : undefined),
    );
    return this.agentToolCostMemo;
  }

  /**
   * Per-run memo for {@link agentStableInstruction} (E3.2,
   * plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md). Keyed by the run's history — a per-run
   * object, so entries can never leak across runs — and revalidated on the plan's identity
   * (drafted once per run).
   */
  private readonly stableInstructionMemo = new WeakMap<
    RunHistory,
    {
      plan: readonly string[] | undefined;
      text: string;
      /** The same head, as manifest rows. */
      sections: readonly AssembledSection[];
    }
  >();

  /**
   * The RUN-STABLE head of an agent turn (E3.2): the agent contract + the committed plan.
   * Assembled once per run and reused byte-identically by every turn AND the repair pass, so
   * the provider's prompt-cache prefix survives across turns. Nothing the run gathers belongs
   * here: the head sits in front of the run history, so a byte added to it bills the whole
   * history again. A playbook loaded mid-run is therefore pinned in the history
   * ({@link RunHistory.pinPlaybook}).
   *
   * Its sections are its manifest rows. `assembleContext` does not build this block, so
   * without rows of its own it is swept into "additional request content".
   */
  private agentStableInstruction(
    history: RunHistory,
    plan: readonly string[] | undefined,
  ): { readonly text: string; readonly sections: readonly AssembledSection[] } {
    const hit = this.stableInstructionMemo.get(history);
    if (hit && hit.plan === plan) return hit;
    // The contract is STATIC — no escalating "you must edit now" nudge. The model decides
    // when it is ready to edit; the harness's job is to make that decision cheap and
    // honest, not to override it. Redundant reads are suppressed at the tool layer (a
    // repeat read is served from the run memo, marked non-novel), and a run that stops
    // making progress converges on its own (see the Conductor's STALL_CONFIRM_TURNS) — so
    // there is nothing left for a prompt hack to force. The vision protocol is always in
    // the contract, consistent with the tools the same run advertises (`agentTools`); a
    // run that cannot complete it fails those calls gracefully at execution time.
    const instruction = agentModeInstruction({
      canSeeFrames: this.canSeeFrames(),
      everyToolLoaded: this.startsWithEveryTool(),
    });
    const planBlock = agentPlanBlock(plan);
    const head = {
      plan,
      text: `${instruction}${planBlock}`,
      sections: [
        {
          tier: 'system' as const,
          label: 'agent contract',
          tokenEstimate: estimateTokens(instruction),
          included: true,
        },
        {
          tier: 'system' as const,
          label: 'committed plan',
          tokenEstimate: estimateTokens(planBlock),
          included: true,
        },
      ].filter((section) => section.tokenEstimate > 0),
    };
    this.stableInstructionMemo.set(history, head);
    return head;
  }

  /** Build the per-turn context: agent instruction, run history, then the state of the project. */
  private agentMessages(
    input: ContextInput,
    working: Project,
    /** What the run said, did and saw. Compacted here, against this request's own room. */
    history: RunHistory,
    plan?: readonly string[],
    steeringMessage?: string,
    /**
     * The run's task memory (ADR 0075). When present, its briefing gives the model the
     * run's present state beside the history of how it got there; the legacy loop has none.
     *
     * Named `taskMemory` rather than `working` because `working` already means the
     * PROJECT working copy throughout this file — two different things one turn holds
     * at once, and confusing them would be a silent, expensive bug.
     */
    taskMemory?: RunWorkingState,
    /**
     * The run's options, so the turn's WHERE YOU STAND block is measured against the same
     * acceptance reading the final self-check will use (GAP-014). Defaulted rather than
     * required: the repair pass and the legacy loop pass none, and an empty reading yields
     * an empty block rather than a wrong one.
     */
    agentOptions: AgentOptions = {},
    /**
     * The plan the model wrote with `update_plan`, which the conductor holds the run to.
     * Shown in the briefing so the model sees the list it must keep current — it replaces
     * the whole list on every call. Absent before the model writes one.
     */
    modelPlan?: readonly ModelPlanItem[],
    /** What the run has heard at its cuts so far. */
    cutsHeard?: CutsHeard,
  ): {
    readonly messages: AiMessage[];
    /**
     * The TIER account `assembleContext` produced, carried out so the request manifest can
     * name what the project view actually held (GAP-020).
     *
     * It used to be discarded. The agent folds every tier into one turn-varying message,
     * and `buildRequestManifest` falls back to a per-MESSAGE account when it is given no
     * assembled sections — so every manifest in an agent run read `system contract`,
     * `user turn 1`, `user turn 2`, `user request`, `tool definitions` and nothing else.
     * Whether the footage map, the media bin, the timeline summary or the transcript slice
     * were in the prompt was unanswerable from the run's own record, and a trimmed tier
     * left no trace at all: compaction is invisible in a payload-derived account, which is
     * the one thing this field exists to carry.
     *
     * Run `fc10301a` claimed to have "absorbed all the photo descriptions from the footage
     * map" on a turn where no footage map existed. Nothing in 41 manifests could falsify
     * it.
     */
    readonly assembled: {
      readonly sections: readonly AssembledSection[];
      readonly droppedTokenEstimate: number;
      readonly historyCompaction: HistoryCompaction;
    };
  } {
    const stableHead = this.agentStableInstruction(history, plan);
    const playbookTokens = history.textTokens('playbook');
    const reservedTokens = this.agentToolCost() + estimateTokens(stableHead.text) + playbookTokens;
    // P1.2: the agent turn's budget subtracts what `buildContext` does not assemble — the
    // widest tool set the run can advertise, this run's stable head (the agent contract and
    // the committed plan), and every playbook pinned so far. Playbooks arrive mid-run, so a
    // budget that ignored them shrank the room after the trimmer had already decided.
    const assembled = assembleContext({
      ...this.budgeted(input, reservedTokens, this.stepProvider()),
      project: working,
    });
    const base = assembled.messages;
    // E3.2 (prompt-prefix cache stability), corrected. The head (contract + plan) is
    // byte-identical across a run — but it used to be emitted AFTER
    // `buildContext`'s project block, which re-renders the timeline summary from the
    // MUTATING working copy. So every applied patch changed the prefix ahead of the head
    // and re-billed all of it.
    //
    // The head therefore now sits in its own message directly after the system + history
    // prefix, flagged `cacheBoundary` so the Anthropic provider can put a breakpoint at
    // its end. Everything genuinely turn-varying — the STATE header, the briefing,
    // steering — follows the run history, in the final message.
    // `assembleContext` returns [system, ...history, project+request] — always at least
    // two messages, and the last is always the project block, so the split is total.
    const stablePrefix = base.slice(0, -1);
    // P1.3, second half. Growing the grounding slice put ~9,000 more tokens into the
    // prompt, and with the whole project block in this turn-varying message the cacheable
    // prefix share fell from 85% to 45% — coverage bought with cache, which is not a
    // trade the phase is allowed to make.
    //
    // The transcript, the memory tiers and the skills manifest are fixed for the run, so they
    // belong ABOVE the cache boundary with the stable head rather than below it. The project
    // is told through the run history, whole once and then only what changed (ADR 0213).
    // `AssembledContext.split` draws those lines; `messages` is unchanged, so every
    // non-agent route keeps the prompt it had.
    const {
      stable: stableContext,
      volatile: volatileContext,
      project: projectState,
    } = assembled.split;
    // The history may take only room that exists: measured the way the manifest measures it,
    // window − output − headroom − what is already assembled.
    const budget = resolveContextBudget(input, this.stepProvider(), reservedTokens);
    const assembledTokens = assembled.sections
      .filter((section) => section.included)
      .reduce((sum, section) => sum + section.tokenEstimate, 0);
    const remainingCapacity =
      budget.contextWindow -
      budget.maxOutputTokens -
      budget.headroom -
      (budget.reservedPromptTokens ?? 0) -
      assembledTokens;
    // `assembledTokens` prices one full copy of the project, which this request may add. What
    // the history already holds of it comes on top.
    const historyRoom = (): number => remainingCapacity - history.textTokens('state');
    // No copy stays when the tier was dropped, because the turn message says it is not here;
    // nor when the older copies no longer fit, because the newest one alone does.
    if (projectState === undefined || historyRoom() < 0) history.forgetProject();
    const historyCompaction = history.fit(historyBudget(historyRoom()));
    if (projectState !== undefined) history.showProject(projectState);
    const projectTokens = history.textTokens('state');
    const historyMessages = history.messages();
    const currentCut = history.currentCutLine();
    const steeringBlock = agentSteeringBlock(steeringMessage);
    // The briefing (ADR 0075 §3.3) is the run's present state; the history above it is how the
    // run got there. The briefing repeats what the history shows only once an entry has been
    // dropped from it whole, because this message is written again on every call.
    // WHERE YOU STAND: everything the self-check would say about the working copy as it is
    // now, for the findings this run is answerable for (`critic.ts#standingFindings`). Pure
    // and render-free — the same checks the end of the run reports — and in front of the
    // model after every edit, so it weighs them while it can still act instead of hearing
    // them as orders after it has said it is done (ADR 0199).
    const briefing = taskMemory
      ? buildStateBriefing(
          taskMemory,
          standingFindings(
            working,
            this.critiqueOptions(input, agentOptions, true, undefined, cutsHeard),
            input.project,
          ),
          modelPlan,
          this.canLookAtCut(working) ? cutCoverage(working, taskMemory.cutLooks.seen) : undefined,
          history.holdsWholeRun,
        )
      : '';
    const turnMessage: AiMessage = {
      role: 'user',
      content: `${volatileContext}${
        projectState === undefined ? '' : `\n\n${PROJECT_IS_IN_THE_HISTORY}`
      }${briefing}${steeringBlock}${
        !history.hasEntries ? '\n\nNo actions taken yet.' : ''
      }${currentCut === '' ? '' : `\n\n${currentCut}`}`,
    };
    // The editor's reference pictures (EQ18) ride BELOW the cache boundary, in a message of
    // their own. Below, because the Agent SDK provider renders everything at or above the
    // boundary into its system prompt, and a system prompt is text — an image there is
    // silently dropped (`claude-agent-sdk.ts#renderMessages`). Their own message, not the
    // turn's, because they are the same bytes every turn: kept ahead of the one message
    // that varies, a provider that caches prefixes automatically can still reuse them.
    const referenceImages = assembled.referenceImages;
    const referenceMessages: AiMessage[] =
      referenceImages.length > 0
        ? [
            {
              role: 'user',
              content: referenceImagesBlock(referenceImages),
              images: referenceImages,
            },
          ]
        : [];
    return {
      messages: [
        ...stablePrefix,
        { role: 'user', content: stableContext },
        { role: 'user', content: stableHead.text, cacheBoundary: true },
        ...referenceMessages,
        ...historyMessages,
        turnMessage,
      ],
      assembled: {
        // The stable head is not assembled by `assembleContext`, so it has to be added
        // here or `withRemainder` buckets it.
        sections: [
          ...agentSections(assembled.sections, estimateTokens(volatileContext), projectTokens),
          ...stableHead.sections,
          // The briefing and the per-turn steering are built HERE, not by `assembleContext`,
          // so without rows of their own they fall into `withRemainder`'s "additional
          // request content" — 9,944 tokens by the last turn of run `df81d58e`, a quarter
          // of the request, unattributed.
          ...(briefing === ''
            ? []
            : [
                {
                  tier: 'system' as const,
                  label: 'run briefing',
                  tokenEstimate: estimateTokens(briefing),
                  included: true,
                },
              ]),
          ...(!history.hasEntries
            ? []
            : [
                {
                  tier: 'skills' as const,
                  // The COUNT is in the label because it is the number that explains the size.
                  label:
                    history.playbookCount === 1
                      ? 'pinned playbook (1)'
                      : `pinned playbooks (${String(history.playbookCount)})`,
                  tokenEstimate: playbookTokens,
                  included: true,
                },
                {
                  tier: 'history' as const,
                  label: 'run history',
                  tokenEstimate: history.textTokens(),
                  included: true,
                },
                {
                  tier: 'history' as const,
                  label: 'run history pictures',
                  tokenEstimate: history.shownPictureTokens(),
                  included: true,
                },
              ].filter((section) => section.tokenEstimate > 0)),
          ...(steeringBlock === ''
            ? []
            : [
                {
                  tier: 'system' as const,
                  label: 'turn steering',
                  tokenEstimate: estimateTokens(steeringBlock),
                  included: true,
                },
              ]),
        ],
        droppedTokenEstimate: assembled.droppedTokenEstimate,
        historyCompaction,
      },
    };
  }

  /**
   * Run one tool call inside the agent loop. Unlike {@link edit}, a problem here is
   * *recovered* (logged and fed back to the model) rather than thrown, so one bad
   * call never aborts the whole run. Returns the mutating operations (possibly empty)
   * plus three human-readable views:
   * - `note`: the model-facing log line (bounded — reads carry a truncated preview so
   *   the prompt stays small, R2 B4).
   * - `summary`: the SHORT one-liner shown on the tool card in the chat.
   * - `data`: the FULL, untruncated result (a read's returned object / a failure's full
   *   reason), surfaced in the tool's "View details" popup so the user sees everything.
   *
   * A mutating call is validated HERE, against the caller's working copy — not only
   * at turn end. An invalid call fails its own card with the validator's reason (so
   * the UI never shows a checkmark for an edit that will not land) and contributes no
   * ops; a valid call returns `project`, the working copy with its ops applied, which
   * the caller threads into the next call so every call in a turn is checked against
   * the timeline as it will actually exist.
   */
  private async runAgentCall(
    call: ToolCall,
    ctx: ToolContext,
    // Non-optional: this private method has exactly 3 callers (below), all of which
    // always compute + pass real project names and a `HostCallContext` — never a
    // names-less or host-less call.
    names: ProjectNames,
    host: HostCallContext,
  ): Promise<AgentCallOutcome> {
    orchestratorLog.action('tool call', { tool: call.name, args: call.arguments });
    const registered = getTool(call.name);
    const desc = describeToolCall(call, names);
    if (!registered) {
      // One verdict, one sentence: the concurrent path below (`withheldCallOutcome`) meets
      // the same invented name and used to answer it in better words than this one, which
      // said only that the call was refused — not that the name does not exist, and not to
      // stop sending it.
      const note = unknownToolNote(call.name);
      orchestratorLog.warn('tool call refused — unknown', { tool: call.name });
      // BANKED. A name the registry has never heard of will not appear in it on the next
      // turn, so this is the most deterministic failure a run can have — and without both
      // `data` and the flag, `deterministicFailureKey` produced no key and the model could
      // invent the same non-existent tool every single turn. That is the exact loop
      // `withheldCallOutcome`'s unknown-tool branch was written to end.
      return {
        ops: [],
        note,
        // The card keeps the short verdict; the note carries the instruction. Same split
        // as `withheldCallOutcome`'s unknown-tool branch, which this now shares words with.
        summary: `Refused unknown tool "${call.name}"`,
        status: 'failed',
        data: note,
        deterministicFailure: true,
      };
    }
    if (!registered.available) {
      // "not available yet" invited the next turn to try again; `available` is a
      // build-time constant, so the answer never changes within a run (goal.md C, run
      // `369e8c82`). The producer says that and closes the call off.
      const note = unavailableToolNote(call.name);
      return { ops: [], note, summary: note, status: 'warning' };
    }
    // The mutate path (`operationsFor` → `operationsForCall`, tool-dispatch.ts) already
    // wraps every builder through `withToolInputContract`. This branch handles the
    // ask/action/analysis/read kinds directly, so it needs the same wrapping — otherwise
    // the relational/semantic assertions in tool-input-contract.ts (window ordering,
    // map_time's mutually-exclusive time domains, …) silently never run on this path,
    // even though the provider-facing schema (toolDescriptors) advertises them.
    const tool = withToolInputContract(registered);
    // P12: a question for the human. It resolves from the UI, never the engine — see
    // `ToolKind`. The caller emits the `ask` event before we block here (only the
    // event-streaming path can), so a surface without one degrades honestly below.
    if (tool.kind === 'ask') {
      const args = sanitizeToolArgs(tool, call.arguments);
      let parsed: { question: string; options?: readonly AskUserOption[] };
      try {
        parsed = tool.parse(args) as typeof parsed;
      } catch (cause) {
        const note = `Invalid arguments for "${call.name}": ${describeArgValidationError(cause, call.name, call.arguments)}`;
        return {
          ops: [],
          note,
          summary: note,
          status: 'failed',
          data: note,
          deterministicFailure: true,
        };
      }
      if (!host.askUser) {
        // No one is listening — the non-streaming paths (the legacy loop, the repair
        // pass) have no UI to ask through. Say so plainly and tell the model to decide
        // for itself and disclose the assumption. NEVER fabricate an answer: an invented
        // "the editor said yes" is the worst possible result of asking.
        const note =
          'Could not ask the editor — this run has no way to reach them. Do not ask ' +
          'again. Use your best judgement, and say plainly in your summary what you ' +
          `assumed. (You asked: "${parsed.question}")`;
        return {
          ops: [],
          note,
          summary: 'No one available to answer',
          status: 'warning',
          askedQuestion: true,
        };
      }
      const answerResult = await host.effectRuntime.run(
        {
          kind: 'user_wait',
          control: {
            effectId: call.id,
            taskId: `question:${call.id}`,
            idempotencyKey: `user_wait:question:${call.id}`,
            resourceClass: 'user',
            timeoutMs: USER_WAIT_TIMEOUT_MS,
            retryClass: 'never',
            sideEffectClass: 'idempotent',
          },
          gateKind: 'question',
          gateId: call.id,
          payload: {
            question: parsed.question,
            ...(parsed.options
              ? {
                  options: parsed.options.map((option) => ({
                    label: option.label,
                    ...(option.description ? { description: option.description } : {}),
                  })),
                }
              : {}),
          },
        },
        host.signal,
      );
      /* v8 ignore start -- a `{ kind: 'user_wait', gateKind: 'question' }` request always
         settles a matching structured outcome (see effect-runtime.ts's runStructured);
         kept as a defensive type-narrowing guard. */
      if (
        answerResult.kind !== 'structured' ||
        answerResult.effectKind !== 'user_wait' ||
        typeof answerResult.outcome !== 'object' ||
        !answerResult.outcome
      ) {
        throw new Error(`Question effect "${call.id}" returned an unexpected result.`);
      }
      /* v8 ignore stop */
      const answer = answerResult.outcome as { readonly kind?: unknown; readonly answer?: unknown };
      /* v8 ignore start -- the question gate's control executor (controlEffectExecutor)
         only ever settles `{ kind: 'cancelled' }` or `{ kind: 'answered', answer: string }`. */
      if (
        answer.kind !== 'cancelled' &&
        !(answer.kind === 'answered' && typeof answer.answer === 'string')
      ) {
        throw new Error(`Question effect "${call.id}" returned an invalid answer.`);
      }
      /* v8 ignore stop */
      if (answer.kind === 'cancelled') {
        // The editor dismissed the question instead of answering — that is a stop, and
        // `cancelled` is the status the turn loop already treats as one.
        return {
          ops: [],
          note: `The editor dismissed the question "${parsed.question}" and stopped the run.`,
          summary: 'Question dismissed',
          status: 'cancelled',
          askedQuestion: true,
        };
      }
      /* v8 ignore start -- TS-narrowing guard only: the check above already proved
         `answer.kind === 'answered' && typeof answer.answer === 'string'` once
         `cancelled` is excluded. */
      if (typeof answer.answer !== 'string') {
        throw new Error(`Question effect "${call.id}" returned an invalid answer.`);
      }
      /* v8 ignore stop */
      const answerText = answer.answer;
      // The editor just told the run something only they knew. Record it durably, or the
      // next run asks again — or worse, proceeds on its own guess: in the captured session
      // the editor chose the vertical framing in answer to this very question, and the
      // following run rebuilt the montage with no crop at all.
      //
      // The question is the ASSISTANT's words, and describes the tools as they were then —
      // desktop run 88c8b27d read a stored "text overlays can't take a font family" (true on
      // 2026-09-28, false a day later) as the editor's decision, and set a brief that named
      // Playfair and Inter in the default face. Only the answer is the editor's, and it
      // settles that question, not the next request.
      host.rememberDecision?.({
        title: `The assistant asked: ${parsed.question}`,
        body:
          `The editor answered: ${answerText}. That settles this question until they say ` +
          'otherwise; a later request that asks for something else is them changing it.',
      });
      return {
        ops: [],
        // The answer IS the result: it lands in the run history, so the next turn plans
        // from what the editor actually said.
        note:
          `Asked the editor: "${parsed.question}" → they answered: ` +
          `"${answerText}". Follow this answer.`,
        summary: answerText,
        status: 'completed',
        data: { question: parsed.question, answer: answerText },
        askedQuestion: true,
      };
    }
    if (tool.kind === 'action' || tool.kind === 'analysis') {
      // The orchestrator never runs ffmpeg (render-vs-preview rule): render/export
      // actions AND the ffmpeg-backed analysis tools execute on the host/engine
      // sidecar via the injected executor, and the loop AWAITS the real result.
      // Args are schema-validated here first so a malformed call fails fast
      // without a host round-trip.
      // A catalogue id the run was handed is resolved to the bin asset our own code
      // derived from it, BEFORE the host is asked. See `catalogue-asset-id.ts`: the
      // transformation is ours, so reversing it is exact, and an ambiguous id falls
      // through untouched to the existing "known asset ids" error.
      const args = withResolvedAssetId(
        call.name,
        sanitizeToolArgs(tool, call.arguments) as Record<string, unknown>,
        ctx.project.assets,
      );
      // Asset existence is decided HERE, not by the host's 404: it is a function of the
      // project and the argument alone, so it can be keyed and remembered, and it gives the
      // same answer the withheld path gives — see `unknownAssetRefusal`.
      const namedAsset = (args as { assetId?: unknown }).assetId;
      if (
        typeof namedAsset === 'string' &&
        namedAsset.trim() !== '' &&
        !ctx.project.assets.some((asset) => asset.id === namedAsset)
      ) {
        return unknownAssetRefusal(call.name, namedAsset, ctx.project);
      }
      try {
        tool.parse(args);
      } catch (cause) {
        const note = `Invalid arguments for "${call.name}": ${describeArgValidationError(cause, call.name, call.arguments)}`;
        return {
          ops: [],
          note,
          summary: note,
          status: 'failed',
          data: note,
          deterministicFailure: true,
        };
      }
      // A masking call that cannot land is refused BEFORE a pack worker runs for it: numbers
      // the editor never typed, or a candidate they were asked to choose and have not. Both
      // are verdicts over the conversation, which only this side holds (plan 11 rules 1, 2).
      if (MASKING_HOST_MUTATION_TOOL_NAMES.includes(call.name)) {
        try {
          preflightMaskingCall(call.name, args, ctx);
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause);
          const note = `Rejected "${call.name}" — ${reason}`;
          return {
            ops: [],
            note,
            summary: note,
            status: 'failed',
            data: reason,
            deterministicFailure: true,
            rejectedOpCount: 1,
          };
        }
      }
      const result = await host.effectRuntime.run(
        {
          kind: 'host_tool',
          call: { ...call, arguments: args as Record<string, unknown> },
          project: ctx.project,
          ...(ctx.interaction === undefined ? {} : { interaction: ctx.interaction }),
          analysisBudget: host.analysisBudget,
          // So a visual read can join its packets to the shot ledger (VU2.5).
          ...(ctx.ledger === undefined ? {} : { ledger: ctx.ledger }),
        },
        host.signal,
      );
      /* v8 ignore start -- a `{ kind: 'host_tool' }` request always settles a
         `{ kind: 'host_tool' }` result (see effect-runtime.ts's runHostTool); kept as a
         defensive type-narrowing guard. */
      if (result.kind !== 'host_tool') {
        throw new Error(`Host effect "${call.name}" returned an unexpected result.`);
      }
      /* v8 ignore stop */
      const outcome: HostToolOutcome = result.outcome;
      const runtimeCached = result.cached;
      // EVERY host-tool payload is stored, not just `measure_color`'s.
      //
      // The read path (below) has always stored its results and handed the model a handle,
      // which is what makes the run history's "[old result cleared — recall …]" marker an
      // honest offer. The HOST path stored nothing but a colour measurement, so the same
      // marker was a lie for every sidecar and provider result the run had seen: cleared
      // from the prompt, absent from the store, and citable by no fact
      // (`distil` below attaches an `evidenceId` only when `evidence.lookup` finds one —
      // which is why every fact in the captured run carried `evidenceIds: []`).
      //
      // For `search_stock`/`search_music` that gap is not merely wasteful, it is
      // unrecoverable: "re-read if needed" means another METERED provider request whose
      // ordering is not stable, and the short-TTL cache misses on any rewording. A captured
      // run reached the edit with no candidate left in context and invented an asset path
      // rather than re-query — twice, in two independent attempts.
      //
      // Storing is safe for the whole group by construction: `EvidenceStore.put` derives
      // invalidation from `tool-classification.ts`, which is explicit and parity-tested for
      // every registered tool, so a timeline-dependent result is still evicted by the next
      // applied patch exactly as before. This changes what is RECOVERABLE, never what is
      // considered current.
      const hostEvidence =
        outcome.status === 'completed' && outcome.data !== undefined
          ? host.evidence?.put({
              key: callMemoKey(call),
              source: call.name,
              descriptor: desc,
              data: evidencePayload(call.name, outcome.data),
            })
          : undefined;
      // `transcribe` is a host-backed mutation: the model supplies only asset identity,
      // the trusted executor supplies the timestamps, and the orchestrator turns those
      // validated words into the same reversible project operation as manual
      // transcription. An empty/malformed host payload never clears existing words.
      if (call.name === 'transcribe' && outcome.status === 'completed') {
        const record = (outcome.data ?? {}) as Record<string, unknown>;
        const parsedWords = TranscriptWordSchema.array().safeParse(record.words);
        if (!parsedWords.success || parsedWords.data.length === 0) {
          // Shared with the desktop's `hostTranscribe` override, which returns its own
          // failed outcome and never reaches this branch — two copies of this sentence
          // meant the fix for one was invisible on the product's primary surface.
          const note = unusableHostPayload('transcribe');
          return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
        }
        // Scoped to the transcribed asset, always. An unattributed `set_transcript` is a
        // WHOLE-PROJECT replacement (`project-operations.ts`), and the desktop's hosted ASR
        // adapters return words without an `assetId` — so transcribing one clip through
        // groq/nvidia replaced every other asset's transcript with words belonging to none.
        const transcribedAssetId =
          typeof record.assetId === 'string' && record.assetId !== ''
            ? record.assetId
            : typeof call.arguments.assetId === 'string' && call.arguments.assetId !== ''
              ? call.arguments.assetId
              : undefined;
        const words =
          transcribedAssetId === undefined
            ? parsedWords.data
            : parsedWords.data.map((word) => ({ ...word, assetId: transcribedAssetId }));
        const ops: AnyOperation[] = [
          {
            type: 'set_transcript',
            words,
            ...(transcribedAssetId === undefined ? {} : { assetId: transcribedAssetId }),
          },
        ];
        const probe = assembleEdit(ctx.project, ops, 'Transcribe media', 'agent');
        /* v8 ignore start -- set_transcript is a whole-array replace with no timeline
           references to check (see validator.ts), so a schema-valid word array can
           never fail validation; kept defensive, not reachable. */
        if (!probe.validation.valid) {
          return hostBackedValidatorRejection('transcribe', probe.validation.issues, ops);
        }
        /* v8 ignore stop */
        // The transcript itself was just rewritten, so transcript-derived evidence is
        // genuinely stale — the one case where source-material knowledge does not survive.
        host.evidence?.invalidate(
          ops.map((op) => op.type),
          call.name,
        );
        return {
          ops,
          note: outcome.summary,
          summary: outcome.summary,
          status: 'completed',
          ...derivedOps(call.name, ops),
          project: applyProjectPatch(ctx.project, probe.patch),
          data: outcome.data,
        };
      }
      // `add_music` is a host-backed mutation, exactly like `transcribe`: the host
      // downloads and materializes the file, and the orchestrator turns what came
      // back into the SAME reversible operations the Sounds panel builds by hand.
      // The host never edits the timeline (AGENTS.md invariant 5).
      if (call.name === 'remove_silences' && outcome.status === 'completed') {
        // The measurement came back; the cuts are arithmetic (plan/system-mission P4.1).
        const parsed = SilenceRangesPayloadSchema.safeParse(outcome.data);
        if (!parsed.success) {
          const note = unusableHostPayload('remove_silences');
          return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
        }
        const args = (call.arguments ?? {}) as Record<string, unknown>;
        const options = {
          minSilenceSeconds:
            typeof args.minSilenceSeconds === 'number'
              ? args.minSilenceSeconds
              : DEFAULT_SILENCE_CUT.minSilenceSeconds,
          keepSeconds:
            typeof args.keepSeconds === 'number'
              ? args.keepSeconds
              : DEFAULT_SILENCE_CUT.keepSeconds,
          ...(typeof args.trackId === 'string' ? { trackId: args.trackId } : {}),
        };
        const { ops, cuts, removedSeconds, skips } = silenceCutOps(
          ctx.project,
          parsed.data,
          options,
        );
        if (ops.length === 0) {
          // An empty cut list is NEVER evidence that the recording is tight — `ranges` is
          // filtered inside ffmpeg, so it is empty by construction whenever the threshold
          // overshoots. `noCutsNote` says what was actually measured; `warning` (not
          // `completed`) keeps what lands in run memory as "not measurable at this
          // threshold", never "no dead air".
          const note = noCutsNote(parsed.data, options);
          orchestratorLog.debug('remove_silences produced no cuts', {
            assetId: parsed.data.assetId,
            minSilenceSeconds: options.minSilenceSeconds,
            rangesAtThreshold: parsed.data.ranges.length,
            measuredCount: parsed.data.measuredCount ?? null,
            longestSeconds: parsed.data.longestSeconds ?? null,
          });
          return { ops: [], note, summary: note, status: 'warning', data: outcome.data };
        }
        const probe = assembleEdit(ctx.project, ops, 'Remove dead air', 'agent');
        if (!probe.validation.valid) {
          return hostBackedValidatorRejection('remove_silences', probe.validation.issues, ops);
        }
        // "3 of 4": the count the measurement returned is the number the model read, and a
        // summary that only names the cuts leaves it to guess where the rest went.
        const skipped = describeSilenceSkips(skips);
        const measured = parsed.data.ranges.length;
        const summary =
          `Removed ${String(cuts.length)}${measured > cuts.length ? ` of ${String(measured)} measured` : ''} ` +
          `silence(s), ${removedSeconds.toFixed(1)}s in total${skipped ? ` (${skipped})` : ''}`;
        return {
          ops,
          note: `${summary}. Breath of ${String(options.keepSeconds)}s kept on each side; the timeline is ${removedSeconds.toFixed(1)}s shorter.`,
          summary,
          status: 'completed',
          ...derivedOps(call.name, ops),
          project: applyProjectPatch(ctx.project, probe.patch),
          data: outcome.data,
        };
      }
      if (call.name === 'add_music' && outcome.status === 'completed') {
        const parsed = MusicAssetPayloadSchema.safeParse(outcome.data);
        if (!parsed.success) {
          // Fail closed. A download that produced nothing placeable must not be
          // reported as a completed edit on an unchanged timeline (ADR 0083).
          const note = unusableHostPayload('add_music');
          return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
        }
        const { asset, atSeconds, duckUnderTrackId } = parsed.data;
        // A duck at a track that does not exist (or has no clips) would validate
        // cleanly and then render as NO duck — the bed plays full level while the
        // model reports it dropped under the voice. Fail with the specific
        // sentence instead of letting that through.
        const duckIssue = musicDuckSidechainIssue(ctx.project, duckUnderTrackId);
        const duckKey = musicDuckRefusalKey(ctx.project, duckUnderTrackId);
        if (duckIssue !== null) {
          const note = `Rejected "add_music" — ${duckIssue}`;
          // IN-PROCESS, despite arriving after a completed paid download — the same reading
          // the post-download stock refusal below gets, for the same reasons. The download
          // SUCCEEDED (this branch runs only under `status === 'completed'`); what refuses
          // is `musicDuckSidechainIssue` reading the orchestrator's own working copy, an
          // `editor-core` predicate over the track list with the same verdict every time.
          // A policy decision reached by a different route, not host work, so the call
          // site's "host work is never keyed" invariant is untouched: a download timeout or
          // a provider 5xx still settles as a plain host `failed` and still gets no key.
          //
          // Keyed on the TEXT, not on a new `RefusalCause`, and the difference from run
          // `369e8c82`'s picture rule is the whole argument. There the sentence varied with
          // the asset and the timestamps — incidental detail around one unchanging rule, so
          // four attempts banked four keys and matched none. Here the only thing that varies
          // is the `duckUnderTrackId` the sentence names, which is the argument the refusal
          // is asking the model to CORRECT. Two attempts with the same bad id are the loop
          // and share a key; two attempts with different bad ids are two genuinely different
          // corrections, and each deserves its own answer naming its own id. A rule-shaped
          // cause would collapse them and quote back a sentence about a track the model is
          // no longer asking for. A cause invented on speculation is vocabulary with no
          // captured loop behind it.
          //
          // `data` carries the SENTENCE, not the raw host payload: a key promises
          // `repeatedFailureOutcome` something to quote back, and an object yields no key
          // at all (`deterministicFailureKey` requires a non-empty string).
          //
          // `rejectedOpCount: 1` files it through the ledger's existing route so the remedy
          // — "pass the id of the dialogue track", "omit duckUnderTrackId" — reaches the
          // briefing's "FAILED — fix the cause" section instead of ageing out of the context
          // window with the tool result. One, not `ops.length`: the refusal is reached
          // before `buildAddMusicOps` runs, so no operations were ever built to count.
          return {
            ops: [],
            note,
            summary: note,
            status: 'failed',
            data: duckIssue,
            deterministicFailure: true,
            // The sentence names the tracks that WOULD work, and that list grows as the
            // run places clips — so the sentence cannot be the identity any more.
            ...(duckKey === null ? {} : { failureKeyText: duckKey }),
            rejectedOpCount: 1,
          };
        }
        // Already in the bin. Deterministic asset ids make a re-add land as a
        // `duplicate_asset` validation error whose text ("Asset id already
        // exists: music_openverse_ov_1") reads to the model as a bug rather than
        // as an answer. Said plainly here, before an edit is even assembled.
        if (ctx.project.assets.some((existing) => existing.id === asset.id)) {
          // "Place it from the bin" is the Sounds panel's instruction — true for a human
          // looking at a bin, and a dead end for the caller here, which has no hands and
          // no panel. Captured run `369e8c82` read it and gave up on the call. Name the
          // tool and hand over the id it needs, the same way `localMusicAssetRefusal`
          // already answers the sibling "that is a local id" case.
          const note =
            `That track is already in your media bin as asset "${asset.id}" — it was not ` +
            `downloaded again. Place it with add_clip on an audio track (assetId ` +
            `"${asset.id}"), or search for a different track.`;
          return { ops: [], note, summary: note, status: 'warning', data: note };
        }
        const ops = buildAddMusicOps(ctx.project.timeline, asset, atSeconds, duckUnderTrackId);
        const probe = assembleEdit(ctx.project, ops, 'Add background music', 'agent');
        if (!probe.validation.valid) {
          return hostBackedValidatorRejection('add_music', probe.validation.issues, ops);
        }
        // Tell the model about the credit rather than leaving it a surprise for the
        // user at publish time: it can then mention it in its own summary.
        const creditNote = asset.source.attributionRequired
          ? ` This track requires crediting ${asset.source.creator ?? 'its creator'} — the credit is saved with the project and appears under Export → Credits.`
          : ' This track needs no credit.';
        // Say what was actually authored, so the model never narrates a duck that
        // did not happen.
        const emptyTarget = musicDuckEmptyTrackNote(ctx.project, duckUnderTrackId);
        const duckNote =
          duckUnderTrackId === undefined
            ? ''
            : ` The bed ducks ${String(DEFAULT_DUCK_DB)} dB under "${duckUnderTrackId}".` +
              (emptyTarget === null ? '' : ` ${emptyTarget}`);
        return {
          ops,
          note: `${outcome.summary}${creditNote}${duckNote}`,
          summary: outcome.summary,
          status: 'completed',
          project: applyProjectPatch(ctx.project, probe.patch),
          data: outcome.data,
        };
      }
      // `add_sticker` (plan/elements EL6a.7): the host copied the sticker's file into the
      // project; the placement is the Stickers tab's own (`buildAddStickerOps`), never the stock
      // cutaway path, which would cover-crop a sticker to the full frame.
      if (call.name === 'add_sticker' && outcome.status === 'completed') {
        const parsed = StickerAssetPayloadSchema.safeParse(outcome.data);
        if (!parsed.success) {
          const note = unusableHostPayload('add_sticker');
          return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
        }
        const placed = stickerOpsFromCall(
          ctx.project,
          parsed.data,
          call.arguments as unknown as StickerCallArgs,
        );
        const ops = [...placed.operations];
        const probe = assembleEdit(ctx.project, ops, 'Add sticker', 'agent');
        if (!probe.validation.valid) {
          return hostBackedValidatorRejection('add_sticker', probe.validation.issues, ops);
        }
        return {
          ops,
          note:
            `${outcome.summary} Placed as clip "${placed.clipId}" on ${placed.trackId} from ` +
            `${placed.start.toFixed(1)}s to ${placed.end.toFixed(1)}s. Stickers need no credit.` +
            (placed.safeAreaNote === undefined ? '' : ` ${placed.safeAreaNote}`),
          summary: outcome.summary,
          status: 'completed',
          project: applyProjectPatch(ctx.project, probe.patch),
          data: outcome.data,
        };
      }
      // `add_stock` is the picture twin of `add_music`: the host downloaded the
      // rendition and materialized the file, and the orchestrator turns what came
      // back into the SAME reversible operations the Stock panel builds by hand
      // (`buildAddStockOps`, shared in editor-core). The host never edits the
      // timeline (AGENTS.md invariant 5).
      if (call.name === 'add_stock' && outcome.status === 'completed') {
        const parsed = StockAssetPayloadSchema.safeParse(outcome.data);
        if (!parsed.success) {
          // Fail closed. A download that produced nothing placeable must not be
          // reported as a completed edit on an unchanged timeline (ADR 0083) —
          // quota and disk were spent either way, and saying "added" about a
          // timeline that did not move is the one outcome the user cannot see.
          const note = unusableHostPayload('add_stock');
          return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
        }
        const { asset: stockAsset } = parsed.data;
        // Same as `add_music`: a deterministic id means a re-add would surface a
        // raw `duplicate_asset` message instead of an answer.
        if (ctx.project.assets.some((existing) => existing.id === stockAsset.id)) {
          // Same dead end as `add_music`'s, and the same fix: this path's own success note
          // three branches down already tells the model "place it with add_clip", so the
          // refusal must not send it looking for a bin it cannot touch.
          const note =
            `That clip is already in your media bin as asset "${stockAsset.id}" — it was ` +
            `not downloaded again. Place it with add_clip (assetId "${stockAsset.id}"), ` +
            `or search for a different one.`;
          return { ops: [], note, summary: note, status: 'warning', data: note };
        }
        const placement = stockOpsFromPayload(ctx.project, parsed.data);
        if (!placement.ok) {
          const note = `Rejected "add_stock" — ${placement.reason}`;
          // BANKED — and this sits on the IN-PROCESS side of the metered line, despite
          // arriving after a paid download.
          //
          // The download SUCCEEDED: this branch runs only under `status === 'completed'`.
          // What refuses here is `stockOpsFromPayload` reading the orchestrator's own
          // working copy through `editor-core`'s occupancy predicate — ADR 0140's
          // picture-over-picture rule, unchanged for `add_stock`, which picks the track
          // itself and so cannot be handed a front layer the way `add_clip` now is
          // (ADR 0169). Same inputs, same verdict every time. It is a policy decision
          // reached by a different route, not a host failure, so the call-site invariant
          // ("host work never reaches this test") still holds: a download timeout, a
          // provider 5xx, or `stock-host.ts`'s pre-download refusal all settle as a plain
          // host `failed` and still get no key.
          //
          // Un-keyed, this was the run `369e8c82` loop with a bill attached. The sentence
          // names the requested span AND the free moment, so 4.5s → 4.2s → 4.2s read as
          // three unrelated failures; each repeat spends another download. Keying is the
          // strictly cheaper side: the key is computed only once the call has SETTLED, so
          // it cannot stop the second download, but it ends the loop before the third.
          // A CORRECTED placement is never touched — a free span (or an omitted
          // `atSeconds`, which is bin-only) does not fail, so it has no key to match.
          //
          // `data` carries the SENTENCE, not the structured `refusal` record: a key
          // promises `repeatedFailureOutcome` a sentence to quote back, and the record had
          // no reader — the model reads `note`, the card's popup reads this.
          return {
            ops: [],
            note,
            summary: note,
            status: 'failed',
            data: placement.reason,
            deterministicFailure: true,
            // The same trace the HOST-side refusal of this rule now files (see the host
            // tail). Without it, one rule refused before the download left a `failed`
            // ledger row carrying its remedy and the same rule refused after it left
            // nothing — and run `369e8c82`'s lesson is that a remedy living only in a tool
            // result ages out of the window with it. One, not `ops.length`: the refusal is
            // reached before any operation is built.
            rejectedOpCount: 1,
            // The RULE the placer refused under — the same vocabulary `add_clip` uses, so
            // run memory calls one rule one thing. Keys stay per-tool (`add_stock:…` vs
            // `add_clip:…`), so sharing the cause never blocks one tool on the other's
            // refusal. Since ADR 0169 applies to `add_stock` too, an occupied span is
            // usually LIFTED rather than refused, and what reaches here is the narrower
            // "would not hide what it covers" / "would bury a cutaway" verdict.
            refusalCause: placement.refusalCause,
          };
        }
        const ops = [...placement.operations];
        const probe = assembleEdit(ctx.project, ops, 'Add stock media', 'agent');
        if (!probe.validation.valid) {
          return hostBackedValidatorRejection('add_stock', probe.validation.issues, ops);
        }
        // Same reasoning as `add_music`: tell the model about the credit now, so
        // it can mention it, rather than leaving it a surprise at publish time.
        const creditNote = stockAsset.source.attributionRequired
          ? ` This clip requires crediting ${stockAsset.source.creator ?? 'its creator'} — the credit is saved with the project and appears under Export → Credits.`
          : ' This clip needs no credit.';
        // Never "Placed at 0.0s" for a bin-only download: the model narrates from this note,
        // and a position it can see on the timeline is the one thing it must not invent.
        const whereNote =
          placement.start === undefined
            ? ' It is in your media bin, not on the timeline yet — place it with add_clip.'
            : ` Placed at ${placement.start.toFixed(1)}s.`;
        return {
          ops,
          note: `${outcome.summary}${whereNote}${creditNote}`,
          summary: outcome.summary,
          status: 'completed',
          project: applyProjectPatch(ctx.project, probe.patch),
          data: outcome.data,
        };
      }
      // `track_subject_automatically` is the pack-worker twin of `transcribe`:
      // a trusted host executor measured the media in an isolated Capability
      // Pack worker, and the orchestrator turns that validated measurement into
      // the same reversible `track_object` patch as the manual path. A missing
      // plan, unknown engine, or unusable track never becomes a fabricated edit.
      if (call.name === AUTOMATIC_TRACKING_TOOL_NAME && outcome.status === 'completed') {
        const parsedMeasurement = AutomaticTrackingMeasurementSchema.safeParse(outcome.data);
        if (!parsedMeasurement.success) {
          // The constant, not `call.name`: the producer throws on a tool it has no
          // sentence for, and this branch is already gated on that exact name.
          const note = unusableHostPayload(AUTOMATIC_TRACKING_TOOL_NAME);
          return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
        }
        try {
          const ops = automaticTrackingOpsFromMeasurement(parsedMeasurement.data, ctx);
          assertMaskGeometrySourced(ops);
          const probe = assembleEdit(ctx.project, ops, 'Track subject automatically', 'agent');
          if (!probe.validation.valid) {
            return hostBackedValidatorRejection(call.name, probe.validation.issues, ops);
          }
          return {
            ops,
            note: outcome.summary,
            summary: outcome.summary,
            status: 'completed',
            project: applyProjectPatch(ctx.project, probe.patch),
            data: outcome.data,
          };
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause);
          const note = `Rejected "${call.name}" — ${reason}`;
          // KEYED, on the same argument as the probe above and for a stricter reason than
          // the probe has. Everything this `try` can throw is a pure verdict over the
          // working copy: `compileTrackingCommand`'s eleven rejection codes (`missing_mask`,
          // `locked_track`, `unusable_track`, …) read the timeline and the compiled samples,
          // and `validateProfessionalOperationBatch` runs the validator and the
          // apply/invert round-trip. Same measurement, same project, same sentence, every
          // time — so without a key this refusal could be re-earned every turn for the
          // length of the run, and each repeat re-runs an isolated pack worker over the
          // media, which is the most expensive loop any of these branches can spin.
          //
          // The guard cannot pre-empt that worker even so: a key is read off a SETTLED
          // outcome (see the repeat gate in `executeToolCalls`), so the measurement is
          // always made and only the prose of a call that already failed is replaced. And a
          // re-measure that produces a usable track never fails, so it never has a key to
          // match — a corrected mask is never refused for an earlier one's verdict.
          //
          // `rejectedOpCount: 1`, not a count of operations, and the difference from the
          // probe above is the point: the throw comes out of the op BUILDER, so no
          // operation was ever built to count. One refused call is one thing the run could
          // not do — the same reading `b7f1fd3` gave the refusal paths. Without it a run
          // whose only work was a refused track reported "reviewed the footage but never
          // made a change", and the compiler's remedy ("draw a rectangle mask on the clip
          // first", "the track is too unreliable") aged out of the context window with the
          // tool result, exactly as run `369e8c82`'s did.
          return {
            ops: [],
            note,
            summary: note,
            status: 'failed',
            data: reason,
            deterministicFailure: true,
            rejectedOpCount: 1,
          };
        }
      }
      // The masking domain's host-measured edits (plan 11): the desktop executor measured the
      // media in a pack worker; the measurement becomes the SAME editor-core commands the
      // Inspector dispatches. A malformed payload, a measurement for another clip or a
      // compiler refusal never becomes a fabricated mask.
      if (MASKING_HOST_MUTATION_TOOL_NAMES.includes(call.name) && outcome.status === 'completed') {
        return await maskingOutcomeFromMeasurement(
          call,
          outcome,
          ctx,
          host.maskSpotCheck,
          host.signal,
        );
      }
      // A cached replay reports the call itself (`desc`), not the original outcome's
      // summary text — the summary can be data-derived ("No silent ranges") and would
      // otherwise read as a freshly fabricated result rather than a served-from-cache one.
      const base = runtimeCached ? desc : outcome.summary;
      // A CACHED REPLAY RE-ATTACHES ITS PICTURE, and the freshness of that picture is now
      // the CONTRACT's problem, not this line's.
      //
      // This used to argue that a hit proves the picture is current, because the memo key
      // carries `timeline.revision`. It does not: the revision tracks the source↔sequence
      // MAPPING and stands still through every picture-only edit (grade, effect, keyframe,
      // punch-in, mask), so the memo happily replayed a pre-grade frame at the call made to
      // check the grade. `get_frame` and `measure_color` therefore declare
      // `cacheScope: 'none'` (tool-contract.ts) and never reach this branch at all.
      //
      // What survives here are the reads whose contract genuinely permits a replay. For
      // those the re-attach is still right, and dropping it was the more expensive mistake.
      // A question turn shows a frame once, and a run
      // history drops pictures for room, so the model may have no image
      // and no way to get one: the replay told it "you were shown this, answer from what you
      // saw" about a picture that had already left its context, and said asking again was
      // futile. In the captured run that produced a confident, wrong diagnosis of the
      // framing — the model reasoned about a frame it could not see — and two turns of
      // edits chasing it. Re-attaching costs one image; being blind cost the run.
      const data = outcome.data;
      // Built from `data`, NOT `outcome.data`: this preview is what the model actually
      // reads (the payload is digested into the note), so a rewrite that skipped it would
      // fix the card and leave the model with the same false claim.
      const preview = data !== undefined ? ` → ${analysisReading(call, data, ctx.project)}` : '';
      // THE ONE HOST FAILURE THE RUN IS ALLOWED TO REMEMBER — the one that says so itself.
      //
      // The call site of `deterministicFailureKey` states that host work is never keyed,
      // and that stays true of every host failure that merely HAPPENED: a sidecar restart,
      // a download timeout, a provider 5xx, an unresolvable id, a missing key. Keying one
      // of those would refuse, for the rest of the run, work the next attempt would have
      // completed. The exception is narrow and opt-in: a host that declares a
      // `refusalCause` is asserting the outcome is a POLICY verdict it reached from the
      // project it was handed — `stock-host.ts` answering ADR 0140's picture-over-picture
      // rule before spending the download, through the same `editor-core` predicate
      // `add_clip` uses. Undeclared, that refusal was the last unbounded arm of run
      // `369e8c82`'s loop, and on desktop it is the arm a b-roll request reaches FIRST.
      //
      // `deterministicFailure` as well as the cause, because the key function gates on the
      // flag BEFORE it ever looks at the cause — a cause alone would be inert — and because
      // the flag is documented as the single opt-in discriminator every `failed` branch
      // answers for itself. The host has now answered it.
      //
      // `data` carries the SENTENCE, for the same reason the post-download refusal's does:
      // a key promises `repeatedFailureOutcome` something to quote back, and a host refusal
      // usually returns no `data` at all. Set AFTER the `data` spread and after `note` is
      // built, so the model's note keeps reading as the refusal itself rather than gaining
      // a `→ …` echo of its own sentence.
      const declaredRefusal =
        outcome.status === 'failed' && outcome.refusalCause !== undefined
          ? outcome.refusalCause
          : undefined;
      return {
        ops: [],
        note: `${base}${runtimeCached ? ' (cached)' : ''}${preview}${hostEvidence ? ` [${hostEvidence.id}]` : ''}`,
        summary: `${base}${runtimeCached ? ' (cached)' : ''}`,
        status: outcome.status,
        ...(runtimeCached ? { fromCache: true } : {}),
        ...(data !== undefined ? { data } : {}),
        ...(outcome.images && outcome.images.length > 0 ? { images: outcome.images } : {}),
        ...(declaredRefusal === undefined
          ? {}
          : {
              deterministicFailure: true,
              refusalCause: declaredRefusal,
              data: typeof data === 'string' && data.trim() !== '' ? data : outcome.summary,
              // THE REMEDY HAS TO OUTLIVE THE TOOL RESULT, and a bounded loop alone does
              // not give it that. `28a5322` stopped the declared refusal repeating; it left
              // the model able to lose the remedy to compaction anyway and be told only
              // that something is forbidden, never what to do instead. Run `369e8c82`'s
              // briefing never once carried the picture-over-picture rule for exactly that
              // reason: only a landed patch's `describedActions` reach `recordOperation`,
              // so a refusal's sentence lived in a tool result and aged out with it.
              //
              // This is the route the in-process refusals already take — the per-call
              // rejection tally the conductor reads as `lostOpsPerCall`, which files the
              // turn as a `failed` operation whose `failureReason` is this note. No
              // parallel ledger, and the host side now leaves the same trace as the branch
              // that refuses the same rule after the download.
              //
              // One, not a count of operations: the host refused before the orchestrator
              // built any. The count is what the empty-run notice tallies, and one refused
              // call is one thing the run could not do.
              rejectedOpCount: 1,
            }),
      };
    }
    if (tool.kind === 'read' && tool.read) {
      try {
        // `recall_evidence` reads the RUN's evidence store, which lives on the host
        // context rather than the ToolContext, so it is answered here instead of through
        // the registry body. This is the retrieval half of the fix: without it, a payload
        // the model has seen once is gone the moment compaction trims the log, and the
        // only way back to it is to re-run the read.
        if (call.name === 'recall_evidence') {
          const args = sanitizeToolArgs(tool, call.arguments) as {
            evidenceId: string;
            query?: string;
            offset?: number;
          };
          if (!host.evidence) {
            const note = `${desc} → this run keeps no evidence store, so nothing can be recalled; work from what your context already shows.`;
            return { ops: [], note, summary: desc, status: 'warning', data: note };
          }
          // An edit retires every reading of the cut, including the ones the same step took
          // before it. A project read costs nothing to take again, so the answer is the current
          // reading: refusing it cost a step (skate runs 6 and 8, eleven refused recalls).
          const reread = await rereadProject(host.evidence, args.evidenceId, ctx);
          const recalled = host.evidence.recall(
            reread?.id ?? args.evidenceId,
            args.query,
            args.offset,
          );
          if (recalled !== undefined && reread !== undefined) {
            return {
              ops: [],
              note:
                `${desc} → the timeline changed after ${args.evidenceId}, so this is the same ` +
                `read taken now: ${recalled} [${reread.id}]`,
              summary: desc,
              status: 'completed',
              data: recalled,
            };
          }
          if (recalled === undefined) {
            const known = host.evidence
              .entries()
              .map((e) => e.id)
              .join(', ');
            // A HANDLE THE RUN THREW AWAY IS NOT A HANDLE THAT NEVER EXISTED. The store
            // invalidates a reading when an applied patch makes it untrue, and until now
            // that left the same "no such handle" a made-up id gets — so the model, which
            // was holding a real reference, went and re-ran reconnaissance instead of the
            // one tool that would refresh it. 27 of run `137d8fd0`'s recalls landed here.
            const expired = host.evidence.expiredHandle(args.evidenceId);
            const note =
              expired === undefined
                ? `${desc} → no such handle "${args.evidenceId}"${
                    known ? `. You have: ${known}` : ' — you have not read anything yet this run'
                  }.`
                : `${desc} → "${args.evidenceId}" (${expired.descriptor}) went stale when the ` +
                  `timeline changed, so it is no longer true of this project. Run ` +
                  `${expired.source} again for the current reading.${
                    known ? ` Still current: ${known}.` : ''
                  }`;
            return { ops: [], note, summary: desc, status: 'warning', data: note };
          }
          // A recall is explicitly NOT novel: it returns what the run already knew, so it
          // must never look like progress to the reducer.
          return {
            ops: [],
            note: `${desc} → ${recalled}`,
            summary: desc,
            status: 'completed',
            fromCache: true,
            data: recalled,
          };
        }
        // THE TOOL BOUNDARY GETS ITS OWN CATCH, and it is the only thing under it.
        //
        // Everything after this line — the `load_skill` bookkeeping, the evidence
        // lookup/put, `evidencePayload`, `summarizeReadResult` — is orchestrator plumbing
        // that used to sit under the same catch as this call. So a `TypeError` in a
        // summarizer was reported to the model as `Invalid arguments for "get_transcript"`,
        // a cause it could do nothing about, and `deterministicFailure: true` banked it into
        // `seenFailureKeys`: the read was then refused for the REST OF THE RUN with
        // "Retrying it cannot succeed." A transient defect of OURS became permanent
        // capability loss, attributed to the model. The outer catch answers for the plumbing
        // now — retryably, and unbanked.
        let value: unknown;
        try {
          // Awaited: a read may load shipped data on first use (the sticker catalogue).
          value = await tool.read(sanitizeToolArgs(tool, call.arguments), ctx);
        } catch (cause) {
          // A refusal from the registered, contracted tool boundary IS the model's to fix —
          // a bad window, an unknown id, the wrong kind of clip — so it keeps the argument
          // wording and stays banked, exactly as it was.
          const note = `Invalid arguments for "${call.name}": ${describeArgValidationError(cause, call.name, call.arguments)}`;
          return {
            ops: [],
            note,
            summary: note,
            status: 'failed',
            data: note,
            deterministicFailure: true,
          };
        }
        // ADR 0057: a loaded playbook is an entry of its own in the run history, which is
        // never cleared, so it must NOT also ride in this call's note, which can be. Pin it
        // once here; answer a repeat load by pointing at the pinned copy.
        const skill = value as { name?: unknown; body?: unknown; tools?: unknown };
        if (
          call.name === 'load_skill' &&
          typeof skill.name === 'string' &&
          typeof skill.body === 'string'
        ) {
          const alreadyLoaded = host.history.hasPlaybook(skill.name);
          // Budget bound (see MAX_PINNED_SKILLS): refuse the pin honestly and tell the
          // model to work with what it already has, rather than growing every later
          // turn's prompt without limit. Never a silent truncation of the body.
          if (!alreadyLoaded && host.history.playbookCount >= MAX_PINNED_SKILLS) {
            const note = `${desc} → not loaded: you already have ${host.history.playbookCount} playbooks in the run history, which is the limit. Work with those and make the edit now.`;
            return { ops: [], note, summary: note, status: 'warning', data: value, withheld: true };
          }
          if (!alreadyLoaded) {
            host.history.pinPlaybook(skill.name, summarizeReadResult(call.name, value));
          }
          // A playbook and the tools it tells the run to use arrive together. Loading the
          // caption playbook and then discovering the caption tools are not advertised is
          // a round trip the run should never have to spend, and the pairing is a fact
          // about the skill, not a judgement the model has to make — derived from the
          // skill's own `tools:` list, so a playbook that names `match_color` pins the
          // colour domain without anyone remembering to say so (`domainsForSkill`).
          for (const domain of domainsForSkill(
            skill.name,
            Array.isArray(skill.tools) ? (skill.tools as string[]) : [],
          )) {
            host.loadedToolDomains.add(domain);
          }
          return {
            ops: [],
            note: `${desc} → ${
              alreadyLoaded
                ? 'already loaded earlier this run — its full playbook is above, in the run history; use it rather than loading it again.'
                : 'loaded — its full playbook is above, in the run history, and stays there for the whole run.'
            }`,
            summary: desc,
            // Naming the playbook is the whole fact: a briefing that says "Reading the
            // pacing playbook → Reading the pacing playbook" does not tell the next turn
            // which craft instructions it is already holding.
            finding: `${skill.name} playbook loaded — its instructions are pinned in your context`,
            status: 'completed',
            data: value,
          };
        }
        // Progressive disclosure (`tool-domains.ts`): the pin lives here, with the run's
        // ledger, for the same reason `load_skill`'s does — the tool itself is a pure
        // function of its arguments and the orchestrator owns run-scoped state.
        //
        // Deliberately NOT memoized below. A repeat `load_tools` is cheap, idempotent, and
        // its answer is the list of names now reachable; routing it through the read memo
        // would answer "unchanged since you last read it" to a call whose entire purpose is
        // to change what the next request advertises.
        if (call.name === 'load_tools') {
          const loaded = (value as { loaded?: readonly string[] }).loaded ?? [];
          const fresh = loaded.filter(
            (domain) => !host.loadedToolDomains.has(domain as ToolDomain),
          );
          for (const domain of loaded) host.loadedToolDomains.add(domain as ToolDomain);
          // Only what this host will actually run: `footage` lists `index_media`, which no
          // run is ever offered, and telling the model a tool is "available from your next
          // turn" and then never advertising it costs it a guess.
          const unroutable = this.unroutableToolNames();
          const names = loaded
            .flatMap((domain) => domainMembers(domain as Exclude<ToolDomain, 'core'>))
            .filter((name) => !unroutable.has(name));
          // Playbooks already pinned are left out: naming one again invites a reload the
          // load_skill guard then has to refuse.
          const skills = ((value as { skills?: readonly string[] }).skills ?? []).filter(
            (name) => !host.history.hasPlaybook(name),
          );
          const note =
            (fresh.length > 0
              ? `${desc} → loaded ${fresh.join(', ')} — these tools are available from your next turn: ${names.join(', ')}.`
              : `${desc} → already loaded earlier this run; these tools are already available to you: ${names.join(', ')}. Use them now rather than loading again.`) +
            skillsForWorkSentence(skills);
          return {
            ops: [],
            note,
            summary: desc,
            finding: `tools loaded: ${loaded.join(', ')}`,
            status: 'completed',
            data: value,
          };
        }
        // The model's plan (`kernel/model-plan.ts`). Answered here, never through the read
        // memo, for the same reason as `load_tools` above: the call's whole purpose is to
        // change run state, and "unchanged since you last read it" is not an answer to it.
        // The validated list rides out on the outcome; the conductor owns it from there.
        //
        // The call's list is MERGED into the plan, not swapped for it (AL44): an earlier item
        // it leaves out is kept with its last status, and the echo says which. Harness run 18
        // sent two items over a 24-item plan and the four blocked ones vanished unreported.
        if (call.name === 'update_plan') {
          const sent = (value as { items: readonly ModelPlanItem[] }).items;
          const merged = mergeModelPlan(host.modelPlan?.items, sent);
          if (merged === undefined) {
            return {
              ops: [],
              note: `${desc} → ${MODEL_PLAN_OVERFLOW_REFUSAL}`,
              summary: MODEL_PLAN_OVERFLOW_REFUSAL,
              status: 'failed',
              data: MODEL_PLAN_OVERFLOW_REFUSAL,
              deterministicFailure: true,
            };
          }
          const items = merged.items;
          if (host.modelPlan) host.modelPlan.items = items;
          const echo =
            modelPlanEcho(items, merged.carried) +
            // On a run that started with everything, a domain missing from the ledger is one
            // this host cannot offer: naming it would send the model to load nothing.
            (this.startsWithEveryTool() ? '' : unloadedDomainsNote(items, host.loadedToolDomains));
          return {
            ops: [],
            note: `${desc} → ${echo}`,
            summary: desc,
            status: 'completed',
            data: echo,
            modelPlan: items,
          };
        }
        // Read memoization (see HostCallContext.evidence): a read is a pure function of
        // the working copy, which changes only when an edit lands. A repeat read on
        // unchanged state is answered from the store and marked non-novel, so re-reading
        // costs nothing and counts as no progress.
        //
        // The hit RETURNS THE DATA. It used to answer "this is already in your context;
        // act on it rather than reading it again" and route the payload to the UI popup —
        // while compaction had cleared that payload from the context two turns earlier
        // with "re-read if needed". The model was invited to re-read and then refused the
        // words, and its only escape was to vary the window, which is precisely the
        // research spin ADR 0074 observed. A memo that withholds is not a memo.
        const readKey = callMemoKey(call);
        const memoized = host.evidence?.lookup(readKey);
        if (memoized) {
          // The same digest the first read gave, not the payload's JSON: `get_clip` came back
          // as 900 characters of effect parameters, cut mid-record.
          const digest = summarizeReadResult(call.name, memoized.data, ctx.project.assets);
          return {
            ops: [],
            note: `${desc} → ${host.evidence!.preview(memoized, digest)} [${memoized.id}, unchanged since you last read it]`,
            summary: memoized.descriptor,
            status: 'completed',
            fromCache: true,
            data: memoized.data,
          };
        }
        const stored = host.evidence?.put({
          key: readKey,
          source: call.name,
          descriptor: desc,
          data: evidencePayload(call.name, value),
          args: call.arguments,
        });
        // Card shows the short action label; the model log keeps an id-preserving digest
        // (so it never has to invent asset/clip ids) plus the evidence handle that makes
        // the full payload retrievable for the rest of the run; the popup gets the full
        // object (`data`).
        const preview = summarizeReadResult(call.name, value, ctx.project.assets);
        const note = stored ? `${desc} → ${preview} [${stored.id}]` : `${desc} → ${preview}`;
        // A CHECK'S CARD HAS TO CARRY ITS VERDICT. Every other read's card is right to be
        // the action label — "Reading the timeline" is the whole story. A verification is
        // not: run `137d8fd0` shows fourteen rows reading "Checking caption sync" and
        // "Checking transitions", one of which found 287 of 287 words uncaptioned and the
        // rest of which passed, and nothing on any of them said which was which.
        const verdict = readVerdict(call.name, value);
        return {
          ops: [],
          note,
          summary: verdict === undefined ? desc : `${desc} — ${verdict}`,
          // The card wants the label; the run's memory wants the conclusion.
          finding: preview,
          status: 'completed',
          data: value,
        };
      } catch (cause) {
        // Only the PLUMBING can reach here now — the tool boundary answered for itself
        // above — so this is our fault, not the model's. Untyped, and deliberately without
        // `deterministicFailure`, so `deterministicFailureKey` banks nothing and the next
        // attempt is allowed to succeed.
        const reason = cause instanceof Error ? cause.message : String(cause);
        orchestratorLog.error('read tool failed unexpectedly', { tool: call.name, reason });
        const note =
          `"${call.name}" failed unexpectedly: ${reason}. This is not a problem with your ` +
          'arguments — try it again, or reach for a different tool.';
        return { ops: [], note, summary: `${desc} — failed`, status: 'failed', data: note };
      }
    }
    // Same split on the mutating path. `operationsFor` is the tool boundary and throws a
    // typed `ToolInvocationError`; `assembleEdit`, `summarizeOperations` and
    // `applyProjectPatch` below are not, and a throw from any of them was being
    // relabelled as the model's bad arguments AND banked as permanent.
    let ops: AnyOperation[];
    // ONE context for the tool and for the note that explains it: the note (`colorSolveNote`)
    // re-derives the tool's plan, so it has to see the same readings (AL29).
    let toolCtx: ToolContext = host.evidence ? { ...ctx, evidence: host.evidence } : ctx;
    if (host.temporalEvidence !== undefined) {
      toolCtx = await readColorOnScreen(
        call.name,
        toolCtx,
        call.arguments,
        host.temporalEvidence,
        host.signal,
      );
    }
    try {
      ops = this.operationsFor(call, toolCtx);
    } catch (error) {
      // The timeline already meets the request. An answer, and nothing lost: no rejected
      // operation to report, nothing for the "Not done" list, no failure to remember.
      if (isNothingToChange(error)) {
        return {
          ops: [],
          note: `${desc}: ${error.message}${lockupLineNote(call.name, ctx.project, call.arguments)}${lookNote(call, ctx.project, this.exportShapesText())}`,
          summary: `${desc}: ${error.editorSummary}`,
          status: 'warning',
          // As a refusal does: the sentence that names the id, for reading an exported run.
          data: error.message,
          satisfied: true,
        };
      }
      // `operationsForCall` only ever throws `ToolInvocationError` (unknown/unavailable/
      // invalid args/refusal) — all four are the model's to act on and all four are worth
      // banking.
      //
      // A REFUSAL is worded differently on purpose. The other three are mistakes, and
      // "Rejected … Invalid arguments for …" is the right thing to say about a mistake. A
      // refusal is the tool declining a call it understood — the picture-over-picture rule
      // of ADR 0140, a caption cue that would cross a cut — and telling the model its
      // arguments were invalid sends it to fix a `start` that was already correct instead
      // of taking the alternative the sentence names. So the sentence stands alone.
      const refusal =
        error instanceof ToolInvocationError && error.code === 'refusal' ? error : undefined;
      const refused = refusal !== undefined;
      const reason = error instanceof Error ? error.message : String(error);
      const note = refused
        ? `Refused "${call.name}": ${reason}`
        : `Rejected "${call.name}": ${reason}`;
      orchestratorLog.warn(
        refused ? 'tool call refused — policy' : 'tool call rejected — invalid args',
        { tool: call.name, reason },
      );
      return {
        ops: [],
        note,
        summary: note,
        status: 'failed',
        data: reason,
        deterministicFailure: true,
        // The rule's name, so run memory identifies the refusal by what it IS rather than
        // by a sentence that changes with every placement (see `deterministicFailureKey`).
        ...(refusal?.refusalCause ? { refusalCause: refusal.refusalCause } : {}),
        // The editor's half of the refusal: the tool's own reason, or the sentence's first
        // statement. The note above is the model's half and never reaches the Skipped card.
        ...(refusal ? { editorReason: whyNotApplied(refusal.editorSummary) } : {}),
        // A refusal loses its call's work, and until now it left NO trace in the run's
        // working state: only a landed patch's `describedActions` reach `recordOperation`,
        // so the remedy lived in a tool result and aged out of the window with it. Run
        // `369e8c82`'s briefing never once carried the picture-over-picture rule. The
        // ledger's existing route in is the per-call rejection tally the conductor reads
        // as `lostOpsPerCall`, which files the turn as a `failed` operation carrying this
        // note — and the note is the refusal sentence, remedy included. One, not
        // `ops.length`: the throw came out of `buildOps`, so no operations were ever built
        // to count.
        ...(refused ? { rejectedOpCount: 1 } : {}),
      };
    }
    // Where the solved grades really land, measured on a render before they are written; each
    // is corrected once for what it missed (#153). With no render the first solve stands.
    let landedGrades: LandedGrades | undefined;
    if (ops.length > 0 && host.temporalEvidence !== undefined) {
      const checked = await checkColorSolve(
        call.name,
        toolCtx,
        call.arguments,
        host.temporalEvidence,
        host.signal,
      );
      if (checked !== undefined) {
        ops = [...checked.operations];
        landedGrades = checked.landed;
      }
    }
    try {
      if (ops.length === 0) {
        // A mutating tool can legitimately have nothing to do — e.g. manage_assets
        // when the bin is already organized. Say so plainly instead of implying an
        // edit happened: the user sees the call made no change, and the agent loop
        // feeds this note back so the model moves on to the real edit rather than
        // repeating the no-op or halting on it.
        // The tool's own account of WHY rides along. `add_transitions reason:"auto"` leaves a
        // cut hard when nothing has recognised what either side shows, and said so only on
        // the path that built operations — so a run where every cut stayed hard got
        // "nothing to change", reissued the identical call, and ended with no text at all.
        const nothingFor = (reader: NoteReader): string =>
          `${desc} — nothing to change` +
          colorSolveNote(call.name, toolCtx, call.arguments, undefined, reader) +
          transitionsNote(call.name, toolCtx, call.arguments);
        return {
          ops,
          note: nothingFor('model'),
          summary: nothingFor('editor'),
          status: 'warning',
        };
      }
      // Validate against the working copy NOW, not at turn end: an invalid call
      // (overlapping clips, unknown ids, …) fails its own card with the validator's
      // reason — which also reaches the model via the log so it can fix the cause —
      // instead of showing a checkmark and having the whole turn rejected later.
      const probe = assembleEdit(ctx.project, ops, 'validation probe', 'agent');
      if (!probe.validation.valid) {
        // Locate each issue, do not just quote it. A batch tool builds one operation per
        // cue/entry, so an unlocated reason is the same sentence for every one of them and
        // the model's only move is to reissue the identical call. `probe.patch.operations`
        // is the list the issues were raised against — normalized when the rejection came
        // after quantization, raw when it came before.
        const errors = probe.validation.issues.filter((i) => i.severity === 'error');
        const located = errors
          .map((i) => describeValidationIssue(i, probe.patch.operations))
          .join('; ');
        const clipHelp = unknownClipHelp(ctx.project, errors);
        // `Clip not found: clip_zz` ends without one, and two sentences need the stop.
        const problems =
          clipHelp === '' ? located : `${located}${located.endsWith('.') ? '' : '.'} ${clipHelp}`;
        const note = `Rejected "${call.name}" — ${problems}`;
        orchestratorLog.warn('tool call rejected — validator', { tool: call.name, problems });
        return {
          ops: [],
          note,
          summary: `${desc} — rejected: ${problems}`,
          status: 'failed',
          data: problems,
          rejectedOpCount: ops.length,
          deterministicFailure: true,
        };
      }
      // The NORMALIZED operations, not the raw ones the tool built.
      //
      // `assembleEdit` quantizes to the frame grid before it validates and applies, so the
      // working copy this call hands to the next one already holds the snapped times. The
      // raw ops were returned anyway, and the run accumulated numbers it had never
      // validated and that did not describe its own working copy. While `add_clip` was
      // exempt from the grid the two happened to be equal and nothing showed; the moment
      // it was not, a turn placing abutting clips rejected its own second call — the model
      // had computed `0.75` from the ungridded beat, clip one's end had already snapped to
      // 0.7667, and 0.75 now overlapped it. Both would have snapped to the same frame; the
      // seam was between raw and normalized, not between the two clips.
      //
      // One set of numbers, from here to the turn's patch to the ledger. `quantizePatch`
      // is idempotent, so re-normalizing at turn end is a no-op.
      const normalized = [...probe.patch.operations];
      const applied = applyProjectPatch(ctx.project, probe.patch);
      // A VALID EDIT THAT CHANGED NOTHING STILL HAS TO SAY SO.
      //
      // Writing the value a field already holds applies cleanly and reports success, and
      // nothing in the answer distinguishes that from work. Run `137d8fd0` made 65
      // `adjust_audio` calls, seven of them setting one clip to the −18 dB it was already
      // at, each answered "Adjusted audio WIZARDS_DRIVE.mp3" — so it set it again.
      //
      // The operations are NOT dropped. A re-derivation that comes out identical is still
      // the tool doing its job (`caption_the_edit` re-deriving cues off an unchanged
      // timeline is the standing case), and withholding it would make the turn's op count
      // depend on what the timeline happened to already say. Only the sentence changes,
      // which is the part the model reads.
      const changed = projectChanged(ctx.project, applied);
      // A REPEAT THAT CHANGES NOTHING IS THE ONE CASE WORTH WITHHOLDING.
      //
      // Neither signal is enough alone. "Changed nothing" on its own is legitimate —
      // `caption_the_edit` re-deriving cues off an unchanged timeline is the tool doing
      // its job, and two incident regressions pin that its operations must still flow.
      // "Byte-identical repeat" on its own is legitimate too — the same call after a cut
      // is exactly how captions are repaired. Together they are neither: the run already
      // made this call, and making it again moves nothing. Withholding is provably safe,
      // because `applyProjectPatch` has just demonstrated the result is the same project.
      //
      // Run `137d8fd0` did this 66 times, and the timeline it produced is what that looks
      // like: nineteen video layers for a sixty-second edit, one stock clip on three of
      // them, the music bed and the title card each placed twice.
      const callKey = appliedCallKey(call);
      if (!changed && host.appliedCalls?.has(callKey) === true) {
        const summary =
          `${desc} — already done, and doing it again moved nothing. This run has ` +
          'made this exact call before and the project is unchanged by it, so the ' +
          'operations were not applied a second time. Go on to the next part of the request.';
        // The model's copy also carries what the clips hold, so it can set a different
        // value without a read; the card keeps the sentence (`kernel/placement-note.ts`).
        const holds = currentPlacement(normalized, ctx.project);
        const note =
          (holds === '' ? summary : `${summary} It holds: ${holds}.`) +
          soundNote(normalized, ctx.project, ctx.project);
        orchestratorLog.warn('withheld a repeated call that changed nothing', {
          tool: call.name,
          opCount: normalized.length,
        });
        return { ops: [], note, summary, status: 'warning', satisfied: true };
      }
      host.appliedCalls?.add(callKey);
      // Two readers: the card keeps whole sentences, the model's copy is read again on every
      // later call and says the same facts in fewer words.
      const outcomeFor = (reader: NoteReader): string =>
        summarizeOperations(normalized, names, call) +
        (call.name === 'caption_the_edit'
          ? captionStyleNote(applied, (call.arguments as { trackId?: unknown }).trackId)
          : '') +
        // What `keepTogether` could not protect, and the fonts that cannot draw the words they
        // were given — both facts the operations do not show (desktop run `001be135`: a phrase
        // that matched nothing, and a Latin-only accent font over Devanagari, five restyles).
        keepTogetherNote(call.name, applied, call.arguments) +
        lookNote(call, applied, this.exportShapesText()) +
        // How many cues the accent actually reached — read from the applied project, so a
        // second identical pass reads as the no-op it is (`caption-style-facts.ts`).
        (call.name === 'auto_emphasize_captions'
          ? emphasisCoverageNote(
              applied,
              (call.arguments as { trackId?: unknown }).trackId,
              this.exportShapesText(),
            )
          : '') +
        // What the solve could NOT do, and which cuts were deliberately left hard. Both are
        // decisions that leave no trace in the operations, so the summary of the patch
        // cannot carry them — and a silence reads as "done exactly", which sends the run
        // back to re-grade or to fill in the transitions it withheld on purpose. Computed
        // against `ctx.project`, the pre-patch working copy the tool itself decided from.
        colorSolveNote(call.name, toolCtx, call.arguments, landedGrades, reader) +
        transitionsNote(call.name, toolCtx, call.arguments) +
        // How far a zoom magnifies the source, from the export's geometry on the applied
        // state, so a soft upscale is a choice rather than a surprise (magnification-note.ts).
        magnificationNote(call.name, ctx.project, applied, call.arguments, reader) +
        // The check the model used to spend a step asking for, run on the state the edit
        // produced (`kernel/verification-note.ts`). On the card too: "verified" is the answer.
        verificationNote(call.name, applied);
      // The card gets the sentence; the model's copy also gets where things landed, or what
      // they already hold — either answer is what it used to spend a whole round trip reading
      // back (`kernel/placement-note.ts`). Clip ids are precision for the model, noise on a card.
      const summary = changed
        ? outcomeFor('editor')
        : `${outcomeFor('editor')} — nothing moved: the project already said exactly this.`;
      const note =
        outcomeFor('model') +
        (changed
          ? placementNote(normalized, ctx.project, applied) +
            // A copy of a cut-out's shot that went behind it, not where the call said.
            backgroundNote(call, normalized, ctx.project) +
            // A clip that now begins or ends a few frames into another shot of its source.
            sourceShotNote(ctx.project, applied, knownSourceCuts(toolCtx.ledger)) +
            // What the shot kept from the footage it replaced (`kernel/replace-note.ts`).
            replaceNote(normalized, ctx.project, applied) +
            // What the fill crops this call added were aimed at (`subject-framing.ts`).
            autoCropNote(call.name, normalized, applied, toolCtx.ledger) +
            // The words the touched clips now play: source seconds alone let a run describe a
            // closing line its clip ran past (`heard-speech.ts`).
            heardWordsNote(ctx.project, applied, knownPauses(toolCtx.ledger)) +
            // Text that quotes the speech, where the two disagree (`quoted-speech.ts`).
            quotedSpeechNote(ctx.project, applied, knownPauses(toolCtx.ledger)) +
            spokenFillerNote(call.name, applied, call.arguments) +
            // What a line of a title still keeps after the whole of it was restyled.
            lockupLineNote(call.name, applied, call.arguments) +
            // The outline half the call left out and the tool filled in.
            outlineNote(call.name, applied, call.arguments) +
            // How wide its lines are and how far apart.
            lockupShapeNote(call.name, applied, call.arguments) +
            // How far the cuts sit from the beat of music this run has mapped (`beat-note.ts`).
            beatNote(ctx.project, applied, host.evidence?.entries() ?? [])
          : unchangedNote(normalized, ctx.project)) +
        // What the sound is now set to, so a level is not tuned blind and re-measured to find
        // out (`kernel/sound-note.ts`).
        soundNote(normalized, ctx.project, applied) +
        // The base grade and the masked corrections now on a corrected shot (`kernel/grade-note.ts`).
        gradeNote(normalized, ctx.project, applied);
      orchestratorLog.action('tool produced ops', {
        tool: call.name,
        opCount: normalized.length,
        note,
      });
      // Invalidate what this patch actually changed — the ARRANGEMENT — and nothing more
      // (§3.7). This used to be a blanket `clear()`, which threw away the transcript and
      // the footage map every time a cut landed, forcing the run to buy its own
      // reconnaissance again. A ripple delete cannot change the words that were spoken.
      // The tool's name rides along so a reading this retires can say WHAT retired it
      // ("measured before normalize_exposure changed the picture"), not just that it is gone.
      const windows = repaintedWindows(ctx.project.timeline, normalized);
      host.evidence?.invalidate(
        normalized.map((op) => op.type),
        call.name,
        windows === undefined ? undefined : { windows, fps: ctx.project.fps },
      );
      return {
        ops: normalized,
        note,
        summary,
        status: 'completed',
        // A tool whose op count the model cannot influence does not spend the run's
        // blast-radius budget (see `ToolSpec.derivedFanOut`).
        ...derivedOps(call.name, normalized),
        project: applied,
      };
    } catch (error) {
      // The old comment here claimed only a `ToolInvocationError` for invalid args could
      // reach this point. That was never true: everything above except `operationsFor` is
      // orchestrator work, so a throw from `assembleEdit`, `summarizeOperations`
      // or `applyProjectPatch` was reported as the model's bad
      // arguments and banked as permanent — losing the tool for the rest of the run over a
      // fault it had no part in. Retryable by omission: no `deterministicFailure`, so
      // `deterministicFailureKey` returns nothing.
      const reason = error instanceof Error ? error.message : String(error);
      orchestratorLog.error('tool call failed unexpectedly', { tool: call.name, reason });
      const note =
        `"${call.name}" failed unexpectedly: ${reason}. This is not a problem with your ` +
        'arguments — try it again, or reach for a different tool.';
      return { ops: [], note, summary: `${desc} — failed`, status: 'failed', data: note };
    }
  }

  /**
   * Draft an up-front numbered plan (R3 C4) with a read-only planning turn — the model
   * commits to steps before acting, improving legibility and giving the repair pass a
   * target. Returns `[]` on an empty/toolless response (the loop still works without it).
   * The run's abort signal is threaded through so Stop cancels this call too — it is a
   * plain `complete()`, not a stream, and used to keep running after abort.
   */
  private async generateAgentPlan(
    input: ContextInput,
    signal: AbortSignal | undefined,
    effectRuntime: EffectRuntime,
  ): Promise<{ message: string; steps: string[] }> {
    const messages: AiMessage[] = [
      ...buildContext(this.budgeted(input, estimateTokens(AGENT_PLAN_DRAFT_INSTRUCTION))),
      { role: 'user', content: AGENT_PLAN_DRAFT_INSTRUCTION },
    ];
    // No tools on a plan turn: the model must not call one here, so their schemas are
    // wasted tokens and contradict the instruction (see plan()).
    const response = await this.completeModel({ messages }, signal, effectRuntime);
    // Split the response: the numbered list seeds the todo ledger, the prose (intro /
    // question) is surfaced to chat by the caller — never as fake checklist rows (U2).
    return parseAgentPlan(response.text || '');
  }

  /**
   * One bounded Critic-driven repair pass (R3 C3). If the run left *fixable* findings
   * (see {@link FIXABLE_CHECKS}), ask the model to fix ONLY those with the smallest
   * edits, run that single turn through the same validate→apply gate, and return the
   * (possibly advanced) working project + a repair step. Never auto-applies; exactly
   * one pass. Returns `null` when there is nothing fixable or the model declined.
   */
  private async attemptRepair(args: {
    input: ContextInput;
    working: Project;
    /** The run's history, playbooks included, so the repair neither loses nor re-fetches one. */
    history: RunHistory;
    report: CritiqueReport;
    /**
     * The same options the report was produced with, so a deterministic repair settles the
     * SAME question the check that failed asked. Recomputing them here would let the two
     * drift — the repair could refuse a trim the check demanded, or make one it did not.
     */
    critiqueOptions: CritiqueOptions;
    stepIndex: number;
    appliedPatchIds: Set<string>;
    /** The run's applied-call ledger (see `HostCallContext.appliedCalls`). */
    appliedCalls?: Set<string>;
    maxOpsPerTurn: number;
    /** The run's abort signal, so Stop cancels the repair `complete()` call too. */
    signal?: AbortSignal;
    /** The run's effect boundary, shared so repair I/O remains observable and deduplicated. */
    effectRuntime: EffectRuntime;
    /**
     * Where the repair call's context account goes (ADR 0080). The pass runs through
     * `complete()`, which emits nothing on its own, so without this it was the one model
     * call in a run that no recording, meter or latency decomposition ever saw — 26 s of it
     * in run `c68947dc` (TRACKING.md §X4). Called twice: the estimate at send, the settled
     * usage after.
     */
    onContextUsage?: (payload: Parameters<TurnEmitter['contextUsage']>[0]) => void;
    /** The run's tool-domain ledger, so a repair keeps the tools the run loaded. */
    loadedToolDomains: Set<ToolDomain>;
    // Non-optional: both callers (below) always thread the run's up-front
    // `createAnalysisBudget()` result — never a budget-less repair pass.
    /** The run's analysis budget (B5.4), so a repair pass's analysis is capped too. */
    analysisBudget: AnalysisBudget;
    /**
     * Reports the repair call's real usage (C1), if the provider reported any. Optional
     * so {@link agent} — the legacy non-streaming method, which does not track run cost —
     * can keep calling this unchanged; {@link agentRun}'s `runVerify` handler passes one
     * to fold the repair pass's spend into the streaming run's cost accumulator.
     */
    onUsage?: (
      usage: { readonly inputTokens?: number; readonly outputTokens?: number } | undefined,
    ) => void;
    /**
     * The run's task memory (ADR 0075), so the repair turn is briefed with everything the
     * run established rather than being handed a bare instruction. A repair is the last
     * turn of the SAME run; withholding what that run learned is how a fix ends up
     * re-deriving the context it is fixing against.
     */
    taskMemory?: RunWorkingState;
  }): Promise<{
    step: AgentStep;
    working: Project;
    ops: AnyOperation[];
    /**
     * What this pass did — carried even when `ops` is empty, so a repair that RAN and
     * produced nothing can be told apart from one that never ran. See
     * `VerifyResult.repairOutcome`; the four arms name four different next steps.
     */
    outcome: RepairOutcome;
  } | null> {
    const fixable = args.report.checks.filter(
      (c) => c.status === 'fail' && FIXABLE_CHECKS.has(c.id),
    );
    // The only branch that returns before a model call is made: nothing failed that this
    // pass knows how to fix, so there is no spend and nothing to report.
    if (fixable.length === 0) return null;

    // Some failures have an answer the Critic can compute, and asking a model for those is
    // strictly worse: it costs a large-model call, it can decline, and it can propose
    // something else. Run `fc10301a` failed on 23.7 seconds of black under a music bed
    // that outran the picture — two numbers and a trim — and its repair pass produced
    // nothing at all. Try the arithmetic first; fall through to the model for the rest.
    const deterministic = repairTrailingSoundOverrun(args.working, args.critiqueOptions);
    if (deterministic.length > 0) {
      const edit = assembleEdit(args.working, [...deterministic], 'Repair pass', 'agent');
      if (edit.validation.valid) {
        const names = projectNames(args.working);
        const note = deterministic
          .map((op) => describeOperation(op, names))
          .map((d) => `${d.action}${d.detail ? ` ${d.detail}` : ''}`)
          .join('; ');
        return {
          step: {
            index: args.stepIndex,
            rationale: 'Trimmed the sound back to where the picture ends.',
            toolCalls: ['trim_clip'],
            applied: true,
            // Prefixed like every other repair record, so a reader (and the two tests
            // that look for one) sees repair turns under one name whatever produced them.
            note: `Repair pass: ${note}`,
          },
          working: applyProjectPatch(args.working, edit.patch),
          // The PATCH's operations, not the raw ones: `assembleEdit` quantizes to the
          // frame grid, and these are pushed to `repairOps`/`cumulativeOps` — the run's
          // ledger of what it did. Reporting the pre-snap numbers there would make the
          // ledger disagree with the timeline over the same edit.
          ops: [...edit.patch.operations],
          outcome: { kind: 'applied', opCount: edit.patch.operations.length, note },
        };
      }
      // The computed trim did not validate — say so rather than applying nothing in
      // silence, then let the model try.
      orchestratorLog.warn('deterministic picture-coverage repair failed validation', {
        issues: edit.validation.issues,
      });
    }

    const instruction = repairPassInstruction(fixable.map((c) => `${c.label}: ${c.detail}`));
    const messages = [
      ...this.agentMessages(
        args.input,
        args.working,
        args.history,
        undefined,
        undefined,
        args.taskMemory,
      ).messages,
      { role: 'user' as const, content: instruction },
    ];
    const repairRequest: AiCompletionRequest = {
      messages,
      // The repair pass is the LAST TURN OF THE SAME RUN, so it advertises the same set that
      // run's turns did — what it loaded — which also keeps the prompt-prefix stability the
      // tool block's cache key depends on (E3.3).
      tools: this.agentTools('agent', args.loadedToolDomains),
      // With no effort named, the Agent SDK runs a step at its own `high`.
      reasoningEffort: AGENT_STEP_REASONING_EFFORT,
    };
    const repairProvider = this.providerForTier('large');
    const repairCapabilities = capabilitiesFor(repairProvider.name, repairProvider.modelId);
    const repairManifest = buildRequestManifest({
      requestId: `repair:${String(args.stepIndex)}`,
      ...manifestProvider(repairProvider),
      contextWindow: contextWindowFor(args.input, repairProvider),
      windowSource: repairCapabilities.source,
      reservedOutputTokens: reservedOutputFor(args.input, repairProvider),
      request: repairRequest,
      ...(args.taskMemory ? { memory: memoryStatusFrom(args.taskMemory) } : {}),
    });
    args.onContextUsage?.({
      usedTokens: repairManifest.usage.estimatedInputTokensBeforeSend,
      contextWindow: repairManifest.usage.modelContextLimit,
      estimated: true,
      manifest: repairManifest,
    });
    const response = await this.completeModel(
      repairRequest,
      args.signal,
      args.effectRuntime,
      'large',
    );
    if (response.usage?.inputTokens !== undefined) {
      const settled = withProviderUsage(repairManifest, response.usage);
      args.onContextUsage?.({
        usedTokens: effectiveInputTokens(settled),
        contextWindow: settled.usage.modelContextLimit,
        estimated: false,
        manifest: settled,
      });
    }
    // Reported UNCONDITIONALLY, `undefined` usage included: the call happened, and the
    // run's accumulator counts calls separately from tokens so a provider that priced
    // nothing still shows up as spend of unknown size rather than as no spend.
    args.onUsage?.(response.usage);
    const calls = response.toolCalls ?? [];
    if (calls.length === 0) {
      return {
        step: {
          index: args.stepIndex,
          rationale: response.text || 'Repair pass',
          toolCalls: [],
          applied: false,
          note: 'Repair pass: proposed no change.',
        },
        working: args.working,
        ops: [],
        outcome: { kind: 'no_calls' },
      };
    }

    // Thread the repair turn's speculative working copy call-to-call (see executeToolCalls).
    let ctx = this.toolContext({ ...args.input, project: args.working });
    let names = projectNames(args.working);
    const turnOps: AnyOperation[] = [];
    const notes: string[] = [];
    let satisfied = false;
    let askedQuestion = false;
    for (const call of calls) {
      const {
        ops,
        note,
        project,
        satisfied: callSatisfied,
        askedQuestion: callAsked,
      } = await this.runAgentCall(call, ctx, names, {
        ...(args.signal ? { signal: args.signal } : {}),
        effectRuntime: args.effectRuntime,
        history: args.history,
        loadedToolDomains: args.loadedToolDomains,
        // Every caller of `attemptRepair` threads the run's `analysisBudget` (created
        // once, up front, and always truthy) straight through — see `HostCallContext`.
        analysisBudget: args.analysisBudget,
        // The repair pass is the SAME run: an edit it re-issues unchanged is as much a
        // repeat as one a turn re-issues.
        ...(args.appliedCalls ? { appliedCalls: args.appliedCalls } : {}),
      });
      turnOps.push(...ops);
      notes.push(note);
      if (callSatisfied === true) satisfied = true;
      if (callAsked === true) askedQuestion = true;
      if (project) {
        ctx = advanceToolContext(ctx, project);
        names = projectNames(project);
      }
    }
    if (turnOps.length === 0) {
      // Per-call validation rejected every proposed repair op — record the honest
      // non-applied attempt (with the validator's reasons) instead of dropping it;
      // a repair turn that proposed nothing at all stays a silent no-op.
      const rejections = notes.filter((n) => n.startsWith('Rejected'));
      return {
        step: {
          index: args.stepIndex,
          rationale: response.text || 'Repair pass',
          toolCalls: calls.map((c) => c.name),
          applied: false,
          note: `Repair pass: ${notes.join('; ')}`,
        },
        working: args.working,
        ops: [],
        outcome:
          rejections.length > 0
            ? { kind: 'all_rejected', reasons: rejections }
            : { kind: 'no_calls' },
      };
    }
    // Respect the per-turn blast-radius bound even during repair.
    if (turnOps.length > args.maxOpsPerTurn) {
      return {
        step: {
          index: args.stepIndex,
          rationale: response.text || 'Repair pass',
          toolCalls: calls.map((c) => c.name),
          applied: false,
          note: `Repair pass: ${String(turnOps.length)} operations exceeds the per-turn cap of ${String(args.maxOpsPerTurn)}.`,
        },
        working: args.working,
        ops: [],
        outcome: { kind: 'over_cap', opCount: turnOps.length, cap: args.maxOpsPerTurn },
      };
    }

    const step = this.applyAgentTurn({
      index: args.stepIndex,
      rationale: response.text || 'Repair pass',
      toolCalls: calls.map((c) => c.name),
      notes,
      turnOps,
      working: args.working,
      appliedPatchIds: args.appliedPatchIds,
      ...(satisfied ? { satisfied: true } : {}),
      ...(askedQuestion ? { askedQuestion: true } : {}),
    });
    const record: AgentStep = { ...step.record, note: `Repair pass: ${step.record.note}` };
    return step.applied
      ? {
          step: record,
          working: step.working,
          ops: turnOps,
          outcome: { kind: 'applied', opCount: turnOps.length, note: step.record.note },
        }
      : {
          step: record,
          working: args.working,
          ops: [],
          // The turn-level assemble rejected what the per-call checks let through, so the
          // notes carry the validator's reasons.
          outcome: { kind: 'all_rejected', reasons: [step.record.note] },
        };
  }

  /**
   * Multi-step autonomous edit (PRD §7.4). The model plans and calls tools; each
   * turn's mutating tool calls become one validated, reversible patch applied to a
   * working copy. The loop stops when the model stops calling tools, stops making
   * progress (a repeated or no-op edit), or hits the step cap. After the run, one
   * bounded Critic-driven repair pass (R3 C3) may fix remaining findings. The returned
   * run is reviewable and NOT applied to the user's project — the human approves it.
   */
  public async agent(input: ContextInput, options: AgentOptions = {}): Promise<AgentRun> {
    const { runtime, finish } = this.createRunRuntime();
    try {
      return await this.agentWithRuntime(input, options, runtime);
    } finally {
      finish();
    }
  }

  private async agentWithRuntime(
    input: ContextInput,
    options: AgentOptions,
    effectRuntime: EffectRuntime,
  ): Promise<AgentRun> {
    // This loop meters no spend, so a refresh's usage is only in the log.
    const cacheRefresher = this.promptCacheRefresher((_request, usage) => {
      orchestratorLog.action('prompt cache refreshed', { usage });
    });
    try {
      return await this.agentLoop(input, options, effectRuntime, cacheRefresher);
    } finally {
      cacheRefresher?.cancel();
    }
  }

  private async agentLoop(
    input: ContextInput,
    options: AgentOptions,
    effectRuntime: EffectRuntime,
    cacheRefresher: PromptCacheRefresher<AiCompletionRequest> | undefined,
  ): Promise<AgentRun> {
    input = this.withSkills(input);
    const maxSteps = options.maxSteps ?? DEFAULT_MAX_AGENT_STEPS;
    const maxOpsPerTurn = options.maxOpsPerTurn ?? DEFAULT_MAX_OPS_PER_TURN;
    const maxOpsPerRun = options.maxOpsPerRun ?? DEFAULT_MAX_OPS_PER_RUN;
    const steps: AgentStep[] = [];
    const history = new RunHistory(this.canSeeFrames(), (handle) => evidence.canOpen(handle));
    const cumulativeOps: AnyOperation[] = [];
    const appliedPatchIds = new Set<string>();
    const noProgressSignatures = new Set<string>();
    // Convergence streak — consecutive turns that made no progress. Parity mirror of the
    // Conductor's `stallStreak` (conductor.ts onTurnResult): the sole behavioral stop.
    // No recon budget, no edit nudge — the model decides when to edit; the harness only
    // stops the run once it can prove no further progress is being made.
    let stallStreak = 0;
    // E4 parity mirror of the Conductor's diminishing-returns stop (token delta).
    const diminishingTurns = options.diminishingReturns?.turns ?? DIMINISHING_RETURNS_TURNS;
    const diminishingMinOutputTokens =
      options.diminishingReturns?.minOutputTokens ?? DIMINISHING_RETURNS_MIN_OUTPUT_TOKENS;
    let recentOutputDeltas: number[] = [];
    const seenCallKeys = new Set<string>();
    // Per-run evidence store (see `HostCallContext.evidence`): a repeat read on an
    // unchanged working copy is served from here, marked non-novel, so it never looks
    // like progress — and, unlike the memo it replaces, it serves the DATA back.
    const evidence = new EvidenceStore();
    // Per-run ledger of mutating calls already applied — see `HostCallContext.appliedCalls`.
    const appliedCalls = new Set<string>();
    const loadedToolDomains = this.newToolDomainLedger();
    // Per-run analysis budget (B5.4): caps frames/ffmpeg-seconds/transcription across
    // the whole run so a spinning loop hits an honest ceiling, not the compute wall.
    const analysisBudget = createAnalysisBudget(options.analysisCaps);
    let working: Project = input.project;

    // R3 C4: optionally draft an up-front plan the loop then follows. Only the actionable
    // steps thread into the loop context; the prose (if any) is a chat surface, not a step.
    const plan = options.planFirst
      ? (await this.generateAgentPlan(input, undefined, effectRuntime)).steps
      : undefined;
    // W3.4 (parity with the Conductor's `onDraftPlanResult`): a plan the run cannot
    // execute is a promise we break, so the budget widens to fit the plan just drafted —
    // never shrinks. This is a resource rail, not a behavioral bound.
    const stepBudget = plan?.length
      ? Math.max(maxSteps, plan.length + PLAN_STEP_HEADROOM)
      : maxSteps;

    for (let index = 1; index <= stepBudget; index += 1) {
      const request: AiCompletionRequest = {
        messages: this.agentMessages(input, working, history, plan, undefined, undefined, options)
          .messages,
        // Re-read every turn: `load_tools` pins a domain mid-run and the next request
        // must advertise it (progressive disclosure — `tool-domains.ts`).
        tools: this.agentTools('agent', loadedToolDomains),
      };
      cacheRefresher?.callStarted();
      const response = await this.completeModel(request, undefined, effectRuntime);
      if ((response.toolCalls ?? []).length > 0) cacheRefresher?.callEnded(request);
      const rationale = response.text || '';
      const calls = response.toolCalls ?? [];

      if (calls.length === 0) {
        // No tool calls — the model considers the goal met.
        if (rationale.trim() === '') history.note(`Step ${index}: finished — no further edits.`);
        else history.say(index, rationale);
        steps.push({
          index,
          rationale,
          toolCalls: [],
          applied: false,
          note: 'No tool calls — agent finished.',
        });
        break;
      }

      history.say(index, rationale);

      // Thread the turn's speculative working copy call-to-call (see executeToolCalls).
      let ctx = this.toolContext({ ...input, project: working });
      let names = projectNames(working);
      const turnOps: AnyOperation[] = [];
      const notes: string[] = [];
      let turnSatisfied = false;
      let turnAskedQuestion = false;
      const callFacts: TurnCallFact[] = [];
      const pictures: TurnPicture[] = [];
      /** Ops a tool derived from the project — excluded from the bound (see below). */
      let derivedOpCount = 0;
      for (const call of calls) {
        const {
          ops,
          note,
          project,
          status,
          fromCache,
          images,
          derivedOpCount: callDerivedOps,
          satisfied: callSatisfied,
          askedQuestion: callAskedQuestion,
        } = await this.runAgentCall(call, ctx, names, {
          effectRuntime,
          evidence,
          appliedCalls,
          history,
          loadedToolDomains,
          analysisBudget,
        });
        turnOps.push(...ops);
        notes.push(note);
        if (callSatisfied === true) turnSatisfied = true;
        if (callAskedQuestion === true) turnAskedQuestion = true;
        if (callDerivedOps) derivedOpCount += callDerivedOps;
        for (const image of images ?? []) pictures.push({ image, editsBefore: turnOps.length });
        // Parity with the streaming loop's `executeToolCalls` (K1.2): both control paths
        // must judge progress identically, or the parity harness diverges.
        callFacts.push({
          key: callNoveltyKey(call, cumulativeOps.length),
          status,
          fromCache: fromCache === true,
          role: toolRole(call.name, getTool(call.name)?.mutates === true),
        });
        if (project) {
          ctx = advanceToolContext(ctx, project);
          names = projectNames(project);
        }
      }

      // Blast-radius bound (R3 C1): a single runaway turn that tries to make an
      // implausible number of edits is rejected wholesale with a diagnostic, not
      // applied — the human can still re-prompt with a narrower goal. It counts what the
      // MODEL composed; operations a tool derived from the project are excluded, on the
      // same terms as the streaming path (`ToolSpec.derivedFanOut`).
      if (turnOps.length - derivedOpCount > maxOpsPerTurn) {
        const note = `Turn rejected: ${turnOps.length - derivedOpCount} operations exceeds the per-turn cap of ${maxOpsPerTurn}.`;
        steps.push({ index, rationale, toolCalls: calls.map((c) => c.name), applied: false, note });
        history.record({
          step: index,
          notes,
          outcome: note,
          pictures,
          edits: { count: turnOps.length, landed: false },
        });
        break;
      }

      const step = this.applyAgentTurn({
        index,
        rationale,
        toolCalls: calls.map((c) => c.name),
        notes,
        turnOps,
        working,
        appliedPatchIds,
        ...(turnSatisfied ? { satisfied: true } : {}),
        ...(turnAskedQuestion ? { askedQuestion: true } : {}),
      });
      steps.push(step.record);
      history.record({
        step: index,
        notes,
        ...(step.outcome === undefined ? {} : { outcome: step.outcome }),
        pictures,
        edits: { count: turnOps.length, landed: step.applied },
      });

      if (step.applied) {
        working = step.working;
        cumulativeOps.push(...turnOps);
        // A real edit landed — the run is progressing, so the convergence streak resets,
        // and so does the diminishing-returns delta window (E4 parity with the reducer).
        stallStreak = 0;
        recentOutputDeltas = [];
        // Blast-radius bound (R3 C1): stop once the run has accumulated its op budget,
        // even if the model would keep going — the combined patch is still reviewable.
        if (cumulativeOps.length >= maxOpsPerRun) {
          history.note(
            `Step ${index}: reached the per-run cap of ${maxOpsPerRun} operations — stopping.`,
          );
          break;
        }
        continue;
      }
      // A turn that landed nothing — validator-rejected ops, a repeated edit, a no-op
      // organize, or pure inspection — is NOT a dead end: the reason is already in the
      // log the model reads next turn. Judge progress exactly as the streaming Conductor
      // does (conductor.ts onTurnResult): a turn progressed if it attempted an edit (a
      // rejected op is a bounded retry) or learned something new; re-reading what the run
      // already has is neither. Two provable non-progress turns in a row — or an exact
      // verbatim repeat — mean the run has converged and stops.
      const attemptedEdit = turnOps.length > 0;
      const progressed = attemptedEdit || turnLearnedSomethingNew(callFacts, [...seenCallKeys]);
      for (const fact of callFacts) seenCallKeys.add(fact.key);
      stallStreak = progressed ? 0 : stallStreak + 1;
      // E4 parity mirror of the Conductor's diminishing-returns window (conductor.ts
      // onTurnResult): a zero-edit turn extends the low-delta window with its reported
      // output tokens; a turn with no reported usage resets it (no delta, no proof).
      const outputDelta = response.usage?.outputTokens;
      recentOutputDeltas =
        outputDelta === undefined
          ? []
          : [...recentOutputDeltas, outputDelta].slice(-diminishingTurns);
      // The run's applied-work counter. The legacy loop keeps no ledger, so the number of
      // operations it has landed is the same monotonic fact by another name.
      const signature = turnSignature(calls, cumulativeOps.length);
      if (noProgressSignatures.has(signature) || stallStreak >= STALL_CONFIRM_TURNS) {
        break;
      }
      // E4.2 (parity with the reducer): enough consecutive tiny, zero-edit turns mean
      // the run has converged — honestly finished, not spinning — so stop it here.
      if (
        recentOutputDeltas.length >= diminishingTurns &&
        recentOutputDeltas.every((d) => d < diminishingMinOutputTokens)
      ) {
        history.note(
          `Step ${index}: converged — the last ${diminishingTurns} turns each produced under ${diminishingMinOutputTokens} output tokens with no applied edits; stopping.`,
        );
        break;
      }
      noProgressSignatures.add(signature);
    }

    // No more steps: only the repair pass may still call, and it is not worth waiting for.
    cacheRefresher?.cancel();
    let report = critique(
      working,
      // P4.3: the run's evidence, so the critic reviews with what the run learned rather
      // than with a thinner view than its own planner had.
      this.critiqueOptions(input, options, cumulativeOps.length > 0, evidence),
    );

    // R3 C3: one bounded Critic-driven repair pass if fixable findings remain.
    if ((options.autoRepair ?? true) && !report.ok) {
      const repair = await this.attemptRepair({
        input,
        working,
        history,
        report,
        critiqueOptions: this.critiqueOptions(input, options, cumulativeOps.length > 0, evidence),
        stepIndex: steps.length + 1,
        appliedPatchIds,
        appliedCalls,
        maxOpsPerTurn,
        effectRuntime,
        loadedToolDomains,
        analysisBudget,
      });
      if (repair) {
        steps.push(repair.step);
        history.note(`Repair: ${repair.step.note}`);
        if (repair.ops.length > 0) {
          working = repair.working;
          cumulativeOps.push(...repair.ops);
          // re-check after the repair (changes now applied)
          report = critique(
            working,
            this.critiqueOptions(input, options, cumulativeOps.length > 0, evidence),
          );
        }
      }
    }

    const result = assembleEdit(
      input.project,
      cumulativeOps,
      input.userPrompt || 'Agent edit',
      'agent',
    );

    return {
      goal: input.userPrompt,
      ...(plan ? { plan } : {}),
      steps,
      result,
      critique: report,
      log: history.lines(),
    };
  }

  /**
   * Assemble one turn's operations into a validated patch and decide whether it
   * advances the working timeline. A turn advances only when its patch is valid and
   * its content is novel (a repeated patch id means the model is going in circles).
   */
  private applyAgentTurn(args: {
    index: number;
    rationale: string;
    toolCalls: string[];
    notes: string[];
    turnOps: AnyOperation[];
    working: Project;
    appliedPatchIds: Set<string>;
    /**
     * Some call in this turn reported the timeline already matched it. Only consulted
     * when the turn landed no operations — see the zero-op branch below.
     */
    satisfied?: boolean;
    /**
     * Some call in this turn put a question to the editor. The turn's operations are then
     * withheld — see the branch below.
     */
    askedQuestion?: boolean;
  }): {
    record: AgentStep;
    applied: boolean;
    /** The turn landed nothing because the timeline already matched it (see below). */
    satisfied?: boolean;
    /**
     * WHY the turn was rejected, with nothing else in it.
     *
     * The record's `note` is the model-facing log line, and every tool call in the turn
     * contributes to it — reads included. Reporting THAT to the editor as the reason a
     * change did not validate printed a media-bin JSON dump under "Skipped: 8 proposed
     * changes did not validate", with the actual reason at the end of it. The user-facing
     * line is built from this field instead.
     */
    rejection?: string;
    /** {@link rejection} for the editor: no validator, tool or id in it. */
    rejectionLabel?: string;
    /**
     * The refusal's STABLE identity — the same refusal twice produces the same key,
     * however much of the message varies with the offending values.
     *
     * `rejection` is the sentence the editor and the model both read, so it names the
     * exact times, counts and ids that need fixing. That is right for the message and
     * fatal for a guard: `conductor.ts#repeatedRejection` compared whole sentences, so
     * `beat-sync` r1's twenty-nine consecutive beat-grid refusals — identical rule,
     * different off-grid times — never matched each other, and the run spent twenty
     * minutes and $3.93 re-issuing the same rejected edit. Guards key on this; humans
     * read `rejection`.
     */
    rejectionKey?: string;
    /**
     * HOW MUCH of the proposal the refusal is still refusing — the count of offending
     * boundaries, validator errors, or operations over the cap. Never a severity.
     *
     * {@link rejectionKey} answers "the same wall again?"; this answers "is the run getting
     * through it?". See `conductor.ts#onTurnResult`, where a repeated refusal whose scale
     * has fallen to a new low is credited as progress instead of stall.
     */
    rejectionScale?: number;
    /** The edits wait for the editor's answer; see `AgentTurnResult.heldForAnswer`. */
    heldForAnswer?: boolean;
    /** What the record's note adds to the calls' own notes: what became of the whole turn. */
    outcome?: string;
    working: Project;
    edit?: EditResult;
  } {
    const { index, rationale, toolCalls, notes, working, appliedPatchIds } = args;
    // Every tool call contributes exactly one note, so a turn that reached here
    // (calls.length > 0) always has a non-empty baseNote.
    const baseNote = notes.join('; ');

    if (args.turnOps.length === 0) {
      return {
        record: { index, rationale, toolCalls, applied: false, note: baseNote },
        applied: false,
        // Same distinction the identical-patch branch below draws, reached earlier: a
        // turn whose every operation was a no-op never assembles a patch, so its id can
        // never match a banked one. Without this it read as a turn that landed nothing —
        // which the reducer files as `failed`, and the model then hunts for a cause that
        // does not exist.
        ...(args.satisfied === true ? { satisfied: true } : {}),
        working,
      };
    }

    // ASKING IS NOT EDITING.
    //
    // Every operation in a turn comes from ONE model response, so a turn that calls
    // `ask_user` composed its edits BEFORE any answer existed — including the answer it
    // was asking for. Applying them anyway is the run acting on the guess it just told
    // the editor it could not make.
    //
    // The golden case `clarify-which-clip` is this, three runs out of three: "Cut the
    // clip a bit shorter" over five clips and no selection, the agent correctly asks
    // which one — and reframes all five in the same turn. The run reported "Applied 5
    // edits", the rubric expected an untouched timeline, and the editor got work they
    // never asked for while their question sat open.
    //
    // The ops are withheld, not rejected: nothing about them was invalid, and the note
    // says to make them again once the answer is in. A turn that only asks is unaffected
    // (it has no ops), and a run whose next turn re-issues them loses one step — which is
    // what asking a question costs, and is the point of asking one.
    if (args.askedQuestion === true) {
      const outcome =
        `asked the editor a question, so this turn's ` +
        `${String(args.turnOps.length)} edit(s) were not applied — they were composed ` +
        'before the answer. Make them on the next turn, in light of what they said.';
      return {
        record: { index, rationale, toolCalls, applied: false, note: `${baseNote}; ${outcome}` },
        applied: false,
        outcome,
        heldForAnswer: true,
        working,
      };
    }

    const turnOps = args.turnOps;

    const edit = assembleEdit(
      working,
      turnOps,
      rationale || operationsReason(turnOps, projectNames(working)),
      'agent',
    );
    /* v8 ignore start -- defense in depth: every op in `turnOps` already passed its own
     * per-call probe (`runAgentCall`'s `assembleEdit(ctx.project, ops, …)`) against the
     * exact speculative state this whole-turn recombination replays against, so
     * `edit.validation` can only fail here if that invariant is broken by future code
     * (e.g. a new call site that pushes into `turnOps` without probing first). */
    if (!edit.validation.valid) {
      const errors = edit.validation.issues.filter((i) => i.severity === 'error');
      const problems = errors.map((i) => i.message).join('; ');
      // Codes, not messages: an overlap shrinking from 3s to 1s is the SAME refusal, and
      // keying it on the sentence made the guard read two unrelated failures.
      const problemKey = [...new Set(errors.map((i) => i.code))].sort().join(',');
      return {
        record: {
          index,
          rationale,
          toolCalls,
          patch: edit.patch,
          applied: false,
          note: `${baseNote}; rejected by validator: ${problems}`,
        },
        applied: false,
        outcome: `rejected by validator: ${problems}`,
        rejection: `rejected by the validator: ${problems}`,
        // The editor's copy: the first problem, without the validator's name on it.
        rejectionLabel: skippedChange(
          'These changes did not fit the timeline together',
          whyNotApplied(problems),
        ),
        rejectionKey: `validator:${problemKey}`,
        // The number of errors left to fix: a turn that took eight overlaps down to one is
        // converging, and must not be filed as the same nothing as one that took eight to
        // eight (`conductor.ts#onTurnResult`).
        rejectionScale: errors.length,
        working,
      };
    }
    /* v8 ignore stop */
    // Apply at project scope so a turn may organize the bin (add_asset /
    // manage_assets) and edit the timeline in the same run.
    const nextWorking: Project = applyProjectPatch(working, edit.patch);
    // An id this run already applied, whose effect is still on the timeline, is a NO-OP, and
    // the distinction from a rejection matters more than it looks: the reducer files a
    // landed-nothing turn as a `failed` operation, which the state briefing renders under
    // "FAILED — fix the cause, do not retry unchanged". In the captured run that told the
    // model its caption emphasis had failed twenty-four times, when in fact it had succeeded
    // and was sitting on the timeline. The model dutifully looked for a cause to fix, found
    // none, and tried again. `satisfied` carries the truth through to the reducer so the run
    // is told it is DONE, not broken.
    //
    // The id alone cannot say that: it hashes the operations and nothing else, so an edit
    // that returns to an earlier value (−18 dB, −6 dB, −18 dB again) has the id of the first
    // one while the timeline holds the second. The project answers instead, as the desktop
    // host's `repeatWouldChangeNothing` does.
    if (appliedPatchIds.has(edit.patch.patchId) && !projectChanged(working, nextWorking)) {
      return {
        record: {
          index,
          rationale,
          toolCalls,
          patch: edit.patch,
          applied: false,
          note: `${baseNote}; ${ALREADY_IN_PLACE}`,
        },
        applied: false,
        outcome: ALREADY_IN_PLACE,
        satisfied: true,
        working,
      };
    }

    appliedPatchIds.add(edit.patch.patchId);
    return {
      record: { index, rationale, toolCalls, patch: edit.patch, applied: true, note: baseNote },
      applied: true,
      working: nextWorking,
      edit,
    };
  }

  // -------------------------------------------------------------------------
  // Review mode (PRD §8.6) — the deterministic Critic over the current project
  // -------------------------------------------------------------------------

  /**
   * Run the Critic over the project as-is and return a human-readable review plus
   * the structured report. This is deterministic and needs no model call; pass a
   * render-validation result in {@link AgentOptions.render} to include the
   * black-frame / audio-clipping checks.
   */
  public async review(input: ContextInput, options: AgentOptions = {}): Promise<ReviewResult> {
    const report = critique(input.project, this.critiqueOptions(input, options));
    return { text: formatReport(report), report };
  }

  // -------------------------------------------------------------------------
  // Streaming modes (Phase 11 M1, ADR 0033) — emit AiEvents, honor AbortSignal
  // -------------------------------------------------------------------------

  /**
   * Drain a provider stream, accumulating text and tool calls, routing each text
   * chunk to the requested {@link StreamSink}:
   * - `assistant`: yield a live message delta (chat/plan/edit token stream; agent
   *   turn segments).
   * - `silent`: accumulate without emitting.
   *
   * Returns the final text, the collected tool calls, and whether the signal aborted.
   */
  /**
   * The context manifest for one outgoing request (ADR 0080).
   *
   * Built from the payload the provider will actually receive, so tool schemas and the
   * agent loop's self-assembled messages are counted rather than silently omitted. When
   * the caller supplies the assembler's tier account, that richer breakdown replaces the
   * payload-derived one and compaction becomes reportable.
   *
   * @param request - The exact request about to be sent.
   * @param sink - The turn's assistant sink; its id makes the manifest's `requestId`
   *   stable and unique per step, so two manifests can be diffed without ambiguity.
   * @param modelCall - Window, reservation, and any richer context the caller has.
   * @param provider - The provider that serves this request, not the host-selected one.
   */
  /**
   * The tool-schema cost of the previous request this orchestrator sent (P5.3).
   *
   * The tool block sits ABOVE the messages in the provider's cache hierarchy, so changing
   * it re-bills everything cached beneath at full price. The stage policy swaps the
   * descriptor set twice in a nine-turn run and that cost was invisible — the cost meter
   * sees input tokens, not *why* they were not cached. Comparing consecutive requests
   * turns it into a number the manifest reports.
   */
  private previousToolSchemaTokens: number | undefined;

  private manifestFor(
    request: AiCompletionRequest,
    sink: StreamSink,
    modelCall: ModelCallContext,
    provider: AiProvider,
  ): ContextManifest {
    const capabilities = capabilitiesFor(provider.name, provider.modelId);
    const previous = this.previousToolSchemaTokens;
    this.previousToolSchemaTokens = toolSchemaCost(request.tools);
    return buildRequestManifest({
      ...(previous === undefined ? {} : { previousToolSchemaTokens: previous }),
      /* v8 ignore next -- no caller currently constructs a `{ kind: 'silent' }` sink; the union member exists for a future silent-stream caller. */
      requestId: sink.kind === 'assistant' ? sink.id : 'silent',
      ...manifestProvider(provider),
      contextWindow: modelCall.contextWindow,
      windowSource: modelCall.windowSource ?? capabilities.source,
      /* v8 ignore next -- unreachable: every streamAssistant caller supplies reservedOutputTokens via reservedOutputFor(), which always returns a number, so the capabilities fallback never runs today. */
      reservedOutputTokens: modelCall.reservedOutputTokens ?? capabilities.maxOutputTokens,
      request,
      ...(modelCall.assembled ? { assembled: modelCall.assembled } : {}),
      ...(modelCall.memory ? { memory: modelCall.memory } : {}),
    });
  }

  private async *streamAssistant(
    emit: TurnEmitter,
    request: AiCompletionRequest,
    signal: AbortSignal | undefined,
    sink: StreamSink,
    effectRuntime?: EffectRuntime,
    // Defaults to the SELECTED model's window, not a global constant: a caller that
    // omits `modelCall` still reports occupancy against the room it actually has.
    modelCall: ModelCallContext = {
      tier: 'mid',
      contextWindow: capabilitiesFor(this.provider.name, this.provider.modelId).contextWindow,
    },
    /**
     * The silence heartbeat for this call (`reliability/wait-heartbeat.ts`).
     *
     * Opt-in per caller, and today only the agent turn opts in: run `369e8c82` hung inside
     * the agent loop's twentieth model call, and the single-call routes (chat, edit, plan)
     * have a composer that is visibly disabled and a run that is over in one step — they
     * are not the surface where a user was left guessing for thirty-nine minutes. Absent ⇒
     * no timer is armed and the stream is drained exactly as it was before this existed.
     */
    wait?: { readonly timers?: TimerApi; readonly intervalMs?: number },
    /**
     * Told of every usage report as it arrives, a failed attempt's included, so what was billed
     * is metered even when the call is stopped or throws. The returned `usage` is the answering
     * attempt's alone, which is the size of the context the model read.
     */
    onBilled?: (usage: Usage) => void,
  ): AsyncGenerator<
    AiEvent,
    {
      text: string;
      calls: ToolCall[];
      aborted: boolean;
      usage?: Usage;
      truncated?: boolean;
      droppedToolCalls?: readonly string[];
    }
  > {
    // A run runtime routes by tier; without one the call goes to the host-selected provider.
    const serving = effectRuntime?.streamModel
      ? this.providerForTier(modelCall.tier)
      : this.provider;
    let text = '';
    // The narration boundary (kernel/narration.ts). Assistant text reaches the UI as live
    // deltas, so this has to sit on the delta path rather than on the settled string: a
    // filter that only ran at the end would let "I'll continue from the interpret stage."
    // render and then snap away. `text` accumulates what the filter LET THROUGH, so the
    // string the editor read, the string stored as the patch reason, and the string the
    // reducer signatures the turn by are all the same string — there is no second, dirtier
    // copy of the message anywhere downstream.
    const narration = createNarrationFilter();
    // The second boundary on the same stream (`editor-voice.ts`): what the narration filter
    // lets through is then said in the editor's words, so an id or a tool name the model
    // wrote never renders. Same reason it sits on the deltas, and same guarantee — `text`
    // is what was shown.
    const spokenProse = this.voices.get(emit.turnKey)?.stream();
    /** `surfaced` and anything the voice was holding, as the editor may read it. */
    const inEditorWords = (surfaced: string, end: boolean): string => {
      if (spokenProse === undefined) return surfaced;
      const shown = surfaced === '' ? '' : spokenProse.push(surfaced);
      return end ? shown + spokenProse.flush() : shown;
    };
    const calls: ToolCall[] = [];
    // What the attempt that answered reported (C1), if anything. `ResilientProvider` sends the
    // usage of failed attempts ahead of it, so the last report is the answer's; what all of
    // them cost goes to `onBilled`. Never fabricated: stays `undefined` when no `usage` chunk
    // arrives (see `providerChunks`).
    let usage: Usage | undefined;
    // The provider's own "I stopped because I ran out of room" (see `ProviderChunk`'s
    // `done.truncated`). Never inferred from the prose.
    let truncated = false;
    // Tool calls the stream carried but could not be reassembled (see `done.droppedToolCalls`).
    // Named so the retry can tell the model WHICH ask never arrived — a blind retry of a
    // turn whose `add_clip` was cut in half asks for the same thing the same way.
    let droppedToolCalls: readonly string[] = [];
    // Built once, just before the call, and reused when the provider settles.
    let manifest: ContextManifest | undefined;
    const captureReasoning = sink.kind === 'assistant' && sink.captureReasoning === true;
    // Per-step scoping key (agent steps); undefined ⇒ scoped to this call's segment below.
    // Every current caller passes a `{ kind: 'assistant' }` sink; the `silent` variant
    // has no constructor anywhere today, kept for a future caller.
    /* v8 ignore start */
    const explicitKey = sink.kind === 'assistant' ? sink.reasoningKey : undefined;
    /* v8 ignore stop */
    // ONE REASONING NODE PER MODEL CALL — the invariant that keeps a turn's thinking
    // blocks distinct, ordered, and interleaved with the tool cards between them.
    //
    // A model call is exactly the unit that produces one contiguous block of thinking, so
    // the node is scoped to the assistant SEGMENT this call streams into (segment ids are
    // already unique per call — `seg-2`, `seg-final`, …), not to the turn. Scoping it to
    // the turn is what made the question route's tool loop overwrite its own thinking:
    // think → call tools → think again all landed on `${turnId}:reasoning`, so the second
    // block replaced the first *in place*, above the tool cards it actually came after,
    // and the earlier rationale was simply lost. Deriving the scope here rather than
    // trusting each caller to pass a unique key means a future multi-call route cannot
    // reintroduce the bug by forgetting one.
    //
    // The turn's primary segment stays UNKEYED so single-call routes (edit, plan, the
    // first chat turn) keep their exact `${turnId}:reasoning` id — event ids are persisted
    // and compared for parity (K1.2), so only the calls that would have collided move.
    /* v8 ignore next -- `silent` sinks never capture reasoning; see above. */
    const segment = sink.kind === 'assistant' ? sink.id : emit.assistantId;
    const segmentKey = segment.startsWith(`${emit.assistantId}:`)
      ? segment.slice(emit.assistantId.length + 1)
      : undefined;
    const reasoningKey = explicitKey ?? segmentKey;
    /**
     * The waiting bar's stable id, scoped to THIS model call (`wait:seg-20`, `wait:seg-20:retry-1`).
     *
     * `emit.progress` upserts by id, so every beat of one silent call updates the same
     * single row instead of stacking a new line every four minutes — and a later step's
     * wait gets its own row, in its own place in the transcript, rather than reviving the
     * previous step's. It also does NOT consume the turn's `seq` counter, so a run that
     * beats and a run that does not produce byte-identical ids for every other event.
     */
    const waitKey = `wait:${segmentKey ?? 'main'}`;
    /** The last wait announced, if any — the row exists only once this is set. */
    let waitLabel: string | undefined;
    // Per-step reasoning (agent, explicitly keyed) opens its shimmer EAGERLY so every step
    // shows its own "Thinking…" → "Thought for Ns" (U3) in order, even when the model
    // streams no reasoning tokens. A segment-scoped node (chat/edit) stays LAZY so a call
    // with no model thinking shows no empty row — which is why eagerness follows the
    // EXPLICIT key, not the derived one.
    const perStepReasoning = captureReasoning && explicitKey !== undefined;
    // Reasoning is opt-in ON THE WIRE: without this the model still thinks, but returns
    // none of it, and the step's row settles as an unopenable "Thought for Ns" — the row
    // was never the bug, the unasked-for thinking was. Asked for only on the calls whose
    // thinking is displayed (never the classifier/critic calls, which have nowhere to
    // show it), and degraded by the provider when a model refuses the parameter.
    // Ask the provider for the output room the manifest reserved. Without an explicit
    // `maxTokens` every adapter/bridge falls back to its own default (8,192 on the
    // OpenAI-compatible path), so a long tool-call batch was cut mid-JSON, classified
    // "truncated", retried once at the same cap, and the run failed — while the window
    // accounting believed 128k of output was available (plan/system-mission P1.1).
    const outputRoom = request.maxTokens ?? outputRoomFor(serving, modelCall);
    const withOutputRoom: AiCompletionRequest =
      outputRoom === undefined ? request : { ...request, maxTokens: outputRoom };
    const modelRequest: AiCompletionRequest = captureReasoning
      ? { ...withOutputRoom, reasoningEffort: withOutputRoom.reasoningEffort ?? 'medium' }
      : withOutputRoom;
    let reasoning = '';
    let reasoningOpened = false;
    // Settle the reasoning row (stops the "Thinking…" shimmer) — on normal end and on an
    // abort mid-thought alike, so a cancelled turn never leaves it spinning. Empty
    // reasoning settles to `[]` so it renders the compact "Thought for Ns" line, not a
    // blank accordion.
    const settleReasoning = (): AiEvent | undefined =>
      reasoningOpened
        ? emit.reasoning(reasoning ? [reasoning] : [], true, reasoningKey)
        : undefined;
    if (perStepReasoning) {
      reasoningOpened = true;
      yield emit.reasoning([], false, reasoningKey);
    }
    // Settle exactly once. The `finally` guarantees it even when the provider throws
    // mid-stream (or the consumer stops early), so a per-step shimmer is never left
    // spinning after a failed run — the settle event is delivered before the throw
    // propagates to `streamAgent`'s catch/`settle`.
    let settled = false;
    try {
      // The pre-send account (ADR 0080): every section, its cost, what compaction
      // removed, and the durable memory that outlives this request — so a change in the
      // number always arrives with its cause attached.
      // `modelRequest`, not `request`: the manifest records the effort AS SENT, and the
      // default this method applies to a displayed-reasoning call is part of what is sent.
      manifest = this.manifestFor(modelRequest, sink, modelCall, serving);
      yield emit.contextUsage({
        usedTokens: manifest.usage.estimatedInputTokensBeforeSend,
        contextWindow: manifest.usage.modelContextLimit,
        estimated: true,
        manifest,
      });
      const chunks =
        effectRuntime?.streamModel?.(
          { kind: 'model_stream', request: modelRequest, tier: modelCall.tier },
          signal,
        ) ?? providerChunks(serving, modelRequest, signal);
      // A CALL THAT IS WAITING SAYS IT IS WAITING (run `369e8c82`: a manifest at 15:16:45,
      // then nothing at all until the user force-quit at 15:55:33). Every chunk — text,
      // reasoning, tool-call fragment — resets the silence, so a call that streams says
      // nothing extra; only a call that has genuinely gone quiet does.
      for await (const step of withWaitHeartbeat(chunks, {
        intervalMs: wait ? (wait.intervalMs ?? MODEL_WAIT_HEARTBEAT_MS) : 0,
        ...(wait?.timers ? { timers: wait.timers } : {}),
        ...(signal ? { signal } : {}),
      })) {
        if (step.kind === 'waiting') {
          waitLabel = modelWaitLabel(step.waitedMs);
          // `progress`, not `notification`: the editor renders a progress node as an
          // indeterminate shimmer that updates in place and vanishes when it settles —
          // ongoing progress, not a new fact filed in the transcript. A notice per beat
          // would leave ten permanent info cards behind a slow call.
          yield emit.progress(waitLabel, 0, waitKey);
          continue;
        }
        const chunk = step.chunk;
        // Read before the stop below: a provider reports what a stopped call was billed AFTER
        // the abort, as the last thing it sends.
        if (chunk.type === 'usage') {
          usage = chunk.usage;
          onBilled?.(chunk.usage);
        }
        if (signal?.aborted) {
          settled = true;
          // A cancelled turn still owns whatever the narration filter was holding: it is a
          // half-written sentence about the edit, not chatter (chatter was already dropped
          // the moment its terminator arrived), and swallowing it would make a cancelled
          // reply read as if the model said nothing at all.
          const tail = inEditorWords(narration.flush(), true);
          if (tail !== '') {
            text += tail;
            if (sink.kind === 'assistant') yield emit.delta(sink.id, tail);
          }
          const settle = settleReasoning();
          if (settle) yield settle;
          return { text, calls, aborted: true, ...(usage ? { usage } : {}) };
        }
        if (chunk.type === 'text-delta') {
          const surfaced = inEditorWords(narration.push(chunk.text), false);
          if (surfaced !== '') {
            text += surfaced;
            if (sink.kind === 'assistant') {
              yield emit.delta(sink.id, surfaced);
            }
          }
        } else if (chunk.type === 'reasoning-delta') {
          if (captureReasoning) {
            reasoning += chunk.text;
            if (!reasoningOpened) {
              reasoningOpened = true;
              // Open with an empty line; the delta below extends it (mirrors assistant).
              yield emit.reasoning([''], false, reasoningKey);
            }
            yield emit.reasoningDelta(chunk.text, reasoningKey);
          }
        } else if (chunk.type === 'tool-call') {
          calls.push(chunk.call);
        } else if (chunk.type === 'done') {
          // The text is already accumulated from the deltas; what only 'done' carries is
          // whether the provider cut the reply off.
          truncated = chunk.truncated === true;
          droppedToolCalls = chunk.droppedToolCalls ?? [];
        }
      }
      settled = true;
      // Release the tail the filter never got a terminator for (a message that ends without
      // punctuation). `flush` still refuses it when it is unmistakable run chatter.
      const tail = inEditorWords(narration.flush(), true);
      if (tail !== '') {
        text += tail;
        if (sink.kind === 'assistant') yield emit.delta(sink.id, tail);
      }
      const settle = settleReasoning();
      if (settle) yield settle;
      // Replace the estimate with what the provider actually charged, keeping the
      // pre-send figure on the manifest so the heuristic's drift stays measurable.
      if (usage?.inputTokens !== undefined && manifest) {
        const settled = withProviderUsage(manifest, usage);
        yield emit.contextUsage({
          usedTokens: effectiveInputTokens(settled),
          contextWindow: settled.usage.modelContextLimit,
          estimated: false,
          manifest: settled,
        });
      }
      return {
        text,
        calls,
        aborted: signal?.aborted ?? false,
        ...(usage ? { usage } : {}),
        ...(truncated ? { truncated: true } : {}),
        ...(droppedToolCalls.length > 0 ? { droppedToolCalls } : {}),
      };
    } finally {
      if (!settled) {
        const settle = settleReasoning();
        if (settle) yield settle;
      }
      // Settle the waiting row on EVERY exit — answered, aborted, deadline, or a consumer
      // that stopped draining. A bar left under 1 shimmers forever (`ProgressBar` renders
      // nothing at all once it reaches 1), and "waiting" outliving the wait is the same
      // class of lie as the spinner that outlived run `369e8c82`. Skipped entirely when no
      // beat ever fired, so a healthy call adds no event of any kind.
      if (waitLabel !== undefined) yield emit.progress(waitLabel, 1, waitKey);
    }
  }

  /**
   * Run one turn's tool calls through the host executor (Phase T mechanics),
   * emitting each card's `running`→terminal transition plus its result, and
   * collecting the operations/notes/statuses the caller's decision logic acts on.
   *
   * Extracted from the agent loop (K1.2, plan/AI-ORCHESTRATION-REDESIGN.md) so the
   * legacy `streamAgent` loop AND the new Conductor `run_turn` handler execute a
   * turn's tools identically — the "extract & share" strangler step that keeps the
   * two control paths from diverging. Pure mechanics: no stop/continue decisions,
   * no plan-ledger updates (those stay with the caller). Stops early — but never
   * fabricates a result — the moment a call comes back `cancelled`.
   */
  private async *executeToolCalls(
    emit: TurnEmitter,
    calls: readonly ToolCall[],
    ctx: ToolContext,
    names: ProjectNames,
    effectRuntime: EffectRuntime,
    /** The run's evidence store (see `HostCallContext.evidence`) — memo + retrieval. */
    evidence: EvidenceStore,
    /** The run's history, which holds its playbooks so each is loaded once (ADR 0057). */
    history: RunHistory,
    /** The run's tool-domain ledger (see `HostCallContext.loadedToolDomains`). */
    loadedToolDomains: Set<ToolDomain>,
    /** Answers the model's questions (P12); absent ⇒ `ask_user` degrades honestly. */
    askUser: AskUser | undefined,
    signal: AbortSignal | undefined,
    now: () => number,
    // Non-optional: both agent and tool-using question loops always thread the run's
    // up-front `createAnalysisBudget()` result — never a budget-less call.
    analysisBudget: AnalysisBudget,
    /** Enforce an exceptional route-scoped descriptor set at execution time. */
    allowedToolNames?: ReadonlySet<string>,
    /**
     * Names that {@link allowedToolNames} withholds ONLY because their tool domain is not
     * pinned yet (progressive disclosure — `tool-domains.ts`).
     *
     * A model that names one of these has guessed a real tool correctly and is being
     * refused over token economy, not policy. Refusing it would cost a turn and teach it
     * nothing, so the domain is pinned and the call runs.
     */
    domainGatedToolNames?: ReadonlySet<string>,
    /** Mutating calls this run already applied (see `HostCallContext.appliedCalls`). */
    appliedCalls?: Set<string>,
    /** Durable note sink for what the editor tells the run (see `rememberDecision`). */
    rememberDecision?: (note: { readonly title: string; readonly body: string }) => void,
    /**
     * `name:error` keys the run has already been refused with (`ConductorState.seenFailureKeys`).
     * A call that settles to one of them is replaced by {@link repeatedFailureOutcome}
     * instead of handing the model the same sentence a second time.
     */
    seenFailureKeys?: ReadonlySet<string>,
    /** The run's vision reviewer, for an AI mask's spot check. Absent ⇒ the check is `not_run`. */
    maskSpotCheck?: MaskSpotCheckControls,
    /**
     * The key the run's plan is filed under (`ConductorState.modelPlanObjectiveKey`), stamped
     * on the plan event an `update_plan` call produces so a later run continuing the same
     * request can pick the list up (AL5). Absent ⇒ the event carries the steps only.
     */
    modelPlanObjectiveKey?: string,
    /**
     * The model's plan as the conductor holds it when the turn begins, so an `update_plan`
     * call is merged into it (see `HostCallContext.modelPlan`). Absent ⇒ no plan yet.
     */
    priorModelPlan?: readonly ModelPlanItem[],
    /** The run's evidence route (see `HostCallContext.temporalEvidence`). */
    temporalEvidence?: TemporalEvidenceAcquirer,
    /**
     * The run's applied-work counter when the turn began (see {@link callNoveltyKey}).
     * Absent on a question turn, which edits nothing.
     */
    appliedWork: number | string = 0,
    /** Where this run's clips went, for matching a refused call to the one that made it good. */
    placedClips: PlacedClipNames = new PlacedClipNames(),
  ): AsyncGenerator<
    AiEvent,
    {
      turnOps: AnyOperation[];
      notes: string[];
      turnStatuses: ToolStatus[];
      /** Some call reported the timeline already matched it. See `AgentCallOutcome.satisfied`. */
      satisfied: boolean;
      /** Some call put a question to the editor. See `AgentCallOutcome.askedQuestion`. */
      askedQuestion: boolean;
      /** Calls the harness refused this turn (commit-only latch, recovery surface). */
      withheldCallCount: number;
      rejectedOpCount: number;
      derivedOpCount: number;
      rejectionNotes: string[];
      /** The refused calls, one per note. */
      rejectedCalls: ToolCall[];
      /** The same rejections for the editor, one per note. */
      rejectionLabels: string[];
      /** What each editing call set out to change, in call order (see `CallEdit`). */
      callEdits: CallEdit[];
      /** Per-call progress facts the reducer folds (see `TurnCallFact`). */
      callFacts: TurnCallFact[];
      /**
       * Every settled call of this turn, for the run-level "Not done" account
       * (GOLDEN-C.19 — see `reliability/unfinished-work.ts`). Carried separately from
       * `callFacts`, which is keyed by NOVELTY and deliberately carries neither the tool's
       * name nor a host failure's text.
       */
      toolAttempts: ToolAttempt[];
      /**
       * Pictures this turn's tool calls rendered (`get_frame`), for the run history. Empty on
       * every turn that did not look at a frame.
       */
      frames: TurnPicture[];
      /** See `AgentTurnResult.cutLooks`. */
      cutLooks?: CutLooks;
      /**
       * The cards of the calls that PROPOSED this turn's operations, so a whole-turn
       * rejection can settle them honestly (see `settleProposalCards`).
       *
       * A tool card is settled the moment its own call returns, which is before the turn
       * gate runs — necessarily, because the card is what makes the run watchable. So a
       * turn the gate then rejects leaves a wall of green checkmarks behind it: run
       * `ea8e46ec` showed the editor sixty-one "Added clip Video 1 · 0s–0.5s" rows, in the
       * past tense, for clips that never reached the timeline, six times over.
       */
      proposalCards: ProposalCard[];
      /**
       * The last plan an `update_plan` call recorded this turn (the list is replaced
       * whole, so the last one wins). Absent when the turn did not touch the plan.
       */
      modelPlan?: readonly ModelPlanItem[];
    }
  > {
    const turnOps: AnyOperation[] = [];
    let modelPlan: readonly ModelPlanItem[] | undefined;
    const notes: string[] = [];
    const turnStatuses: ToolStatus[] = [];
    /** Did any call report the timeline already matched it? See `AgentCallOutcome.satisfied`. */
    let satisfied = false;
    /** Did any call put a question to the editor? See `AgentCallOutcome.askedQuestion`. */
    let askedQuestion = false;
    let withheldCallCount = 0;
    const frames: TurnPicture[] = [];
    /** Looks at the cut this turn, and the shots they showed. */
    let cutLookCount = 0;
    const shotsSeen: string[] = [];
    const callFacts: TurnCallFact[] = [];
    const toolAttempts: ToolAttempt[] = [];
    // Per-call validator rejections (ops proposed but refused) — the honest
    // empty-run notice is built from these when the whole run lands nothing.
    let rejectedOpCount = 0;
    let derivedOpCount = 0;
    const rejectionNotes: string[] = [];
    const rejectedCalls: ToolCall[] = [];
    /** One per entry of `rejectionNotes`, for the editor — see `AgentTurnResult.rejectionLabels`. */
    const rejectionLabels: string[] = [];
    const callEdits: CallEdit[] = [];
    const proposalCards: ProposalCard[] = [];
    // The turn's speculative working copy: each validated mutating call advances it,
    // so the NEXT call is validated against the timeline as it will actually exist
    // (a second overlay landing on an occupied range fails ITS card immediately, and
    // a later call may reference clips an earlier call in the same turn created).
    let turnCtx = ctx;
    let turnNames = names;
    const hostContext: HostCallContext = {
      ...(signal ? { signal } : {}),
      effectRuntime,
      evidence,
      ...(appliedCalls ? { appliedCalls } : {}),
      history,
      loadedToolDomains,
      modelPlan: { items: priorModelPlan },
      ...(askUser ? { askUser } : {}),
      ...(rememberDecision ? { rememberDecision } : {}),
      ...(maskSpotCheck ? { maskSpotCheck } : {}),
      ...(temporalEvidence ? { temporalEvidence } : {}),
      // `analysisBudget` is created once up front (always truthy) and threaded
      // through every turn of this loop — see `HostCallContext.analysisBudget`.
      analysisBudget,
    };
    /**
     * May this call run — and, if the only thing standing in its way is an unpinned tool
     * domain, pin it so that it can.
     *
     * Idempotent and safe to ask repeatedly: the concurrency planner asks before the
     * executor does, and both must get the same answer for one call.
     */
    const admitCall = (call: ToolCall): boolean => {
      if (allowedToolNames === undefined || allowedToolNames.has(call.name)) return true;
      // Not advertised to a run that starts with every tool, but a call to it is answered
      // with "already loaded" rather than refused.
      if (call.name === 'load_tools') return true;
      if (domainGatedToolNames?.has(call.name) !== true) return false;
      const domain = toolDomain(call.name);
      if (domain === undefined || domain === 'core') return false;
      loadedToolDomains.add(domain);
      orchestratorLog.action('tool domain pinned by use', { tool: call.name, domain });
      return true;
    };
    // The card shows the human title plus a compact args line (U4) so the
    // user can see WHAT the call was asked to do without opening details.
    const cardExtraFor = (call: ToolCall): { title: string; argsSummary?: string } => {
      const argsLine = summarizeArgs(call.arguments);
      return {
        title: describeToolCall(call, turnNames),
        ...(argsLine ? { argsSummary: argsLine } : {}),
      };
    };

    // E1 (plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md): partition the turn into
    // batches — runs of consecutive concurrency-safe calls (read/analysis kinds, see
    // `concurrencySafe`) dispatch together against a bounded pool so their sidecar
    // round-trips overlap; every other call stays a strictly serial singleton, because
    // mutations thread the speculative working copy call-to-call (the correctness
    // backbone — see the `turnCtx` comment above).
    const batches = partitionConcurrencyBatches(
      calls,
      (call) => {
        if (!admitCall(call)) return false;
        const tool = getTool(call.name);
        if (!tool || !tool.available) return false;
        return concurrencySafe(tool, sanitizeToolArgs(tool, call.arguments));
      },
      // Duplicate calls never share a batch: the later one lands in a later batch, so
      // the memo (`evidence`/Effect Runtime) still answers it and marks it non-novel —
      // exactly the serial semantics the spin guard's callFacts depend on.
      (call) => callNoveltyKey(call),
    );
    // `process` always exists under the test runner; the typeof guard is for browser
    // bundles (same defensive stance as providers/index.ts#readEnv).
    const poolSize = resolveToolConcurrency(
      /* v8 ignore next */
      typeof process !== 'undefined' ? process.env[TOOL_CONCURRENCY_ENV] : undefined,
    );

    // 03 — warm this turn's sourcing downloads CONCURRENTLY before the serial pass.
    //
    // `add_stock`/`add_music` are declared `concurrency: 'serial'` in `tool-contract.ts`
    // and must stay that way: their COMMIT computes placement from `ctx.project` and
    // probes it, `buildAddStockOps` derives `nextLayerId` from `timeline.tracks.length`
    // and mints deterministic clip ids, so two placements computed against the same stale
    // project would emit colliding layer and clip ids in one patch.
    //
    // But that row governs two operations with opposite requirements. The COMMIT is
    // milliseconds and order-dependent. The ACQUIRE is a `net.fetch` of a third-party file
    // — no project state, and where all the latency lives: in captured run `e36235cc` the
    // eighteen `add_stock` calls ran strictly serially for ~960 seconds, 16 of the run's 30
    // minutes, with six failing. `search_stock` was already parallel; this was not.
    //
    // Warming rather than restructuring: the host's download is idempotent and
    // ledger-deduplicated (`stock-service.ts`), so once a file is on disk the serial call
    // that follows hits the dedupe path at zero bytes and returns immediately. The serial
    // commit still runs against the advanced `turnCtx`, exactly as before. A warm that
    // fails is discarded in silence — the serial call will make the same request and report
    // the failure through the normal path, so an error is never reported twice or early.
    const warmable = calls.filter(
      (call) => (call.name === 'add_stock' || call.name === 'add_music') && admitCall(call),
    );
    if (warmable.length > 1) {
      orchestratorLog.action('warming sourcing downloads', {
        count: warmable.length,
        pool: poolSize,
      });
      await mapBounded(warmable, poolSize, async (call) => {
        const tool = getTool(call.name);
        if (!tool) return;
        try {
          await effectRuntime.run(
            {
              kind: 'host_tool',
              call: {
                ...call,
                arguments: sanitizeToolArgs(tool, call.arguments) as Record<string, unknown>,
              },
              project: turnCtx.project,
              analysisBudget,
            },
            signal,
          );
        } catch {
          // Deliberately swallowed — see above.
        }
      });
    }

    let stopped = false;
    for (const batch of batches) {
      // This batch's settled calls, ALWAYS in original call order (mapBounded returns
      // input order, never completion order). `announced` = the `running` card was
      // already emitted live (serial path); a concurrent call's events are all deferred
      // to the fold below instead, so the observable event sequence is byte-identical
      // to serial execution (golden-tested) — concurrency changes wall-clock only.
      let settled: {
        call: ToolCall;
        outcome: AgentCallOutcome;
        runtimeMs: number;
        announced: boolean;
      }[];
      if (batch.concurrent && batch.calls.length > 1) {
        settled = await mapBounded([...batch.calls], poolSize, async (call) => {
          const started = now();
          const outcome = await this.runAgentCall(call, turnCtx, turnNames, hostContext);
          return { call, outcome, runtimeMs: now() - started, announced: false };
        });
      } else {
        // Serial singleton — the classic live flow.
        const call = batch.calls[0] as ToolCall;
        yield emit.toolCall(call.id, call.name, 'running', cardExtraFor(call));
        // P12: surface the model's question BEFORE blocking on it — the card is already
        // `running`, and this is what gives the host something to render and answer. Only
        // this streaming path can do it, which is why `runAgentCall` degrades honestly for
        // the paths that cannot. A malformed ask emits nothing and fails its own card in
        // `runAgentCall` instead of rendering a prompt built from junk. (An `ask` is never
        // concurrency-safe, so it always takes this branch.)
        const inScope = admitCall(call);
        const asked = inScope ? askQuestionFor(call) : undefined;
        if (asked) yield emit.ask(call.id, asked.question, asked.options);
        const started = now();
        // AWAITED host execution (Phase T): the card stays `running` for as long
        // as the analysis/action actually takes, and the returned data reaches
        // the model's next turn via the log note. Abort mid-call settles the
        // card as `cancelled`, never a checkmark.
        if (!inScope) withheldCallCount += 1;
        const outcome: AgentCallOutcome = inScope
          ? await this.runAgentCall(call, turnCtx, turnNames, hostContext)
          : withheldCallOutcome(call, turnCtx.project);
        settled = [{ call, outcome, runtimeMs: now() - started, announced: true }];
      }

      // Fold the batch in original call order (reference pattern #2): results, notes,
      // callFacts, emitted events, and the stop-on-cancelled point are exactly what
      // serial execution produces for the same outcomes.
      for (const { call, outcome: settledOutcome, runtimeMs, announced } of settled) {
        // A repeat is caught the moment its refusal SETTLES, not before it runs, and the
        // difference is not a detail. The key is `name:error` and the error is produced by
        // the attempt — so the only thing knowable before execution is the tool's name,
        // and blocking on that would refuse an `add_clip` at 30s because an earlier one
        // overlapped a clip at 3s. Refusing a corrected retry is a worse bug than the loop.
        //
        // Nothing is wasted by letting it settle: every branch that can produce a
        // `deterministicFailure` is side-effect-free (schema parse, op build, validator
        // probe). Host work that merely FAILED still never reaches this test — a timeout,
        // a 5xx, an unresolvable id and a missing key are all transient and are given no
        // key. The single exception is a host that DECLARES a `refusalCause`
        // (`tool-executor.ts#HostToolOutcome`): that is a policy verdict the host reached
        // from the project, not work it attempted, and `stock-host.ts` reaches it before
        // spending the download — so letting it settle still costs nothing.
        const bankedKey = deterministicFailureKey(call.name, settledOutcome);
        const isRepeat = bankedKey !== undefined && seenFailureKeys?.has(bankedKey) === true;
        if (isRepeat) {
          orchestratorLog.warn('tool call refused — already failed this run', {
            tool: call.name,
            error: settledOutcome.data,
          });
        }
        const outcome = isRepeat
          ? repeatedFailureOutcome(call, settledOutcome.data as string)
          : settledOutcome;
        const cardExtra = cardExtraFor(call);
        if (!announced) {
          /* v8 ignore start -- E1.3 assertion: a concurrency-safe call must never produce
             ops or advance the working copy — every read/analysis outcome returns neither
             by construction (`runAgentCall`), so this only fires for a misregistered tool
             kind. Fail loud in dev; in prod, log and fold the outcome in original call
             order below (deterministic — exactly what serial execution would have done). */
          if (outcome.ops.length > 0 || outcome.project) {
            const message =
              `Concurrency-safe call "${call.name}" unexpectedly returned ` +
              `${outcome.ops.length} ops — misregistered tool kind?`;
            orchestratorLog.error(message, { tool: call.name });
            if (typeof process !== 'undefined' && process.env.NODE_ENV !== 'production') {
              throw new Error(message);
            }
          }
          /* v8 ignore stop */
          yield emit.toolCall(call.id, call.name, 'running', cardExtra);
        }
        const failedInput = recordedToolInput(outcome.status, call.arguments);
        yield emit.toolCall(call.id, call.name, outcome.status, {
          runtimeMs,
          ...cardExtra,
          ...(failedInput === undefined ? {} : { input: failedInput }),
        });
        // Card gets the SHORT summary; the popup gets the FULL result (`data`), and a
        // picture the model is about to be shown goes with it, so the editor can open the
        // card and see exactly what the model judged (EQ18).
        yield emit.toolResult(call.id, {
          summary: outcome.summary,
          ...(outcome.data !== undefined ? { result: outcome.data } : {}),
          ...(outcome.images && outcome.images.length > 0
            ? { images: outcome.images.map(toolResultImage) }
            : {}),
        });
        // The model's plan becomes the editor's checklist the moment it is written, through
        // the same `plan` event a drafted plan uses — one checklist per run, updated in
        // place, so no host needs to know which of the two wrote it.
        if (outcome.modelPlan !== undefined) {
          modelPlan = outcome.modelPlan;
          yield emit.plan(
            modelPlanSteps(outcome.modelPlan),
            modelPlanObjectiveKey === undefined
              ? undefined
              : { objectiveKey: modelPlanObjectiveKey, items: outcome.modelPlan },
          );
        }
        // NOTE: `timeline_action` cards are emitted only AFTER the turn's ops pass
        // the validator and are applied (by the caller) — not here. Emitting them
        // per-op at call time claimed "Trimmed clip …" for edits the validator later
        // rejected (e.g. a trim that overlaps its neighbour), so a run could show a
        // wall of "Trimmed clip" rows yet produce an EMPTY combined diff with nothing
        // to apply. Actions now reflect what actually landed.
        if (outcome.ops.length > 0) {
          proposalCards.push({ id: call.id, name: call.name, arguments: call.arguments });
        }
        turnOps.push(...outcome.ops);
        notes.push(outcome.note);
        turnStatuses.push(outcome.status);
        if (outcome.satisfied === true) satisfied = true;
        if (outcome.askedQuestion === true) askedQuestion = true;
        // Dev-only hit counter (opt-in via FRAMEPILOT_RUNS_LOG) — see run-log.ts.
        {
          const tool = getTool(call.name);
          const argsSummary = summarizeArgs(call.arguments);
          recordToolRun({
            ts: new Date().toISOString(),
            tool: call.name,
            ...(tool ? { kind: tool.kind, mutates: tool.mutates } : {}),
            status: outcome.status,
            runtimeMs,
            summary: outcome.summary,
            fromCache: outcome.fromCache === true,
            ...(argsSummary ? { argsSummary } : {}),
            ...(failedInput === undefined ? {} : { input: failedInput }),
            ...(outcome.status === 'failed' && typeof outcome.data === 'string'
              ? { error: outcome.data }
              : {}),
          });
        }
        // A picture is of the working copy as it stood when it was rendered, which a later
        // call of this same turn may change.
        for (const image of outcome.images ?? []) {
          frames.push({ image, editsBefore: turnOps.length });
        }
        // Only a look that came back with a picture of the edit: the model saw nothing
        // otherwise. Measured on the copy the pictures were rendered from, which a later
        // call of this same turn may change.
        const momentsShown = outcome.images?.flatMap((image) => image.timelineSeconds ?? []) ?? [];
        if (momentsShown.length > 0) {
          cutLookCount += 1;
          shotsSeen.push(...shotsShownAt(turnCtx.project, momentsShown));
        }
        // The three facts the reducer needs to tell reconnaissance from spinning. They are
        // only knowable HERE — the novelty key, the settled status, and whether the memo
        // served the call — so they travel with the turn instead of being recomputed.
        {
          // What this call means for the task stage (ADR 0075). Derived from the registry
          // rather than the model's description of what it was doing.
          const role = toolRole(call.name, getTool(call.name)?.mutates === true);
          // Distil WHILE THE PAYLOAD IS FRESH — the one moment the old design threw it
          // away instead of concluding anything from it.
          const distilled = distil({
            toolName: call.name,
            role,
            descriptor: describeToolCall(call, turnNames),
            summary: outcome.finding ?? outcome.summary,
            scope: evidenceScopeFor(call.name),
            // A withheld call learned nothing; filing its policy sentence as a fact is
            // how "search_stock withheld" reached the next session's ESTABLISHED list.
            status: outcome.withheld === true ? 'withheld' : outcome.status,
            fromCache: outcome.fromCache === true,
            ...(evidence.lookup(callMemoKey(call))
              ? { evidenceId: evidence.lookup(callMemoKey(call))!.id }
              : {}),
          });
          const failureKey = deterministicFailureKey(call.name, outcome);
          callFacts.push({
            key: callNoveltyKey(call, appliedWork),
            status: outcome.status,
            fromCache: outcome.fromCache === true,
            role,
            ...(distilled ? { distilled } : {}),
            ...(failureKey === undefined ? {} : { failureKey }),
          });
        }
        // The run-level record of what this tool managed. `data` over `summary` because a
        // repeat refusal's summary is the wrapper ("Refused repeat of …") while its `data`
        // is the ORIGINAL error — the sentence the editor needs in the "Not done" block.
        // A name the registry has never heard of is not unfinished WORK — there was no
        // tool to finish. Run `cc907070` invented `get_track_flags`, and its receipt told
        // the editor "Get track flags — never succeeded: There is no tool called …" as if
        // a step of the brief had been dropped.
        if (getTool(call.name)) {
          toolAttempts.push({
            tool: call.name,
            status: outcome.status,
            ...(outcome.status === 'failed'
              ? { failureReason: typeof outcome.data === 'string' ? outcome.data : outcome.summary }
              : {}),
          });
        }
        if (outcome.rejectedOpCount) {
          rejectedOpCount += outcome.rejectedOpCount;
          rejectionNotes.push(outcome.note);
          rejectedCalls.push(call);
          // The same refusal for the editor: what was attempted, then why it did not
          // happen. `data` over `note` for the reason `toolAttempts` gives above — it is
          // the original error, where the note may be the repeat guard's wrapper.
          const label = skippedChange(
            describeToolCall(call, turnNames),
            outcome.editorReason ??
              whyNotApplied(
                typeof outcome.data === 'string' && outcome.data.trim() !== ''
                  ? outcome.data
                  : outcome.note,
              ),
          );
          rejectionLabels.push(label);
          callEdits.push({
            targets: editTargets(call, (id) => placedClips.meant(id, turnCtx.project.timeline)),
            refusal: { opCount: outcome.rejectedOpCount, label },
          });
        } else if (outcome.ops.length > 0 || outcome.satisfied === true) {
          callEdits.push({ targets: editTargets(call) });
        }
        if (outcome.derivedOpCount) derivedOpCount += outcome.derivedOpCount;
        if (outcome.project) {
          placedClips.placed(call.arguments['trackId'], outcome.ops, turnCtx.project.timeline);
          turnCtx = advanceToolContext(turnCtx, outcome.project);
          turnNames = projectNames(outcome.project);
          // The clips this call just made have names now; the cards that follow use them.
          this.voices.get(emit.turnKey)?.observe(outcome.project);
        }
        // The user stopped the run while this call was in flight — don't start
        // the turn's remaining calls; the caller settles the turn as cancelled.
        // (E1.4: mid-batch abort folds this call as `cancelled` — never a checkmark —
        // and skips every remaining call and batch, matching the serial semantics.)
        if (outcome.status === 'cancelled') {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
    return {
      turnOps,
      notes,
      turnStatuses,
      satisfied,
      askedQuestion,
      withheldCallCount,
      rejectedOpCount,
      derivedOpCount,
      rejectionNotes,
      rejectedCalls,
      rejectionLabels,
      callEdits,
      callFacts,
      toolAttempts,
      frames,
      ...(cutLookCount === 0 ? {} : { cutLooks: { count: cutLookCount, seen: shotsSeen } }),
      proposalCards,
      ...(modelPlan === undefined ? {} : { modelPlan }),
    };
  }

  /**
   * Classify one command with a single small model call (ADR 0055). Never throws: an
   * unparseable reply, an unavailable provider, or an abort all degrade to the safe
   * {@link FALLBACK_CLASSIFICATION} (`edit`) so a routing hiccup runs the agent rather
   * than crashing the turn.
   */
  private async classifyCommand(
    input: ContextInput,
    signal?: AbortSignal,
  ): Promise<{
    classification: CommandClassification;
    /** The earlier messages the reader was shown; `classification.continues` indexes it. */
    readonly earlierRequests: readonly EarlierRequest[];
    /** The classifier call's real usage (C1), if the provider reported any. */
    usage?: { readonly inputTokens?: number; readonly outputTokens?: number };
    readonly contextTokens: number;
    readonly contextEstimated: boolean;
    /** The classifier request's own context account (ADR 0080). */
    readonly manifest: ContextManifest;
  }> {
    const header = projectHeaderOf(input.project, input.targetPlatform);
    // One list for the prompt and for grounding the reply: `continues` is a position in it.
    const earlierRequests = earlierRequestsFrom(input.history);
    const shownEarlier = earlierRequests.map((request) => request.shown);
    const messages = buildClassifierMessages({
      userText: input.userPrompt,
      header,
      ...(input.selection ? { selection: input.selection } : {}),
      hasSelection: input.selection !== undefined,
      ...(shownEarlier.length > 0 ? { earlierRequests: shownEarlier } : {}),
    });
    // Routing is the cheapest judgement the orchestrator makes, so it is the one call
    // stamped `small`: with `FRAMEPILOT_TIER_SMALL_*` configured it runs on a cheap model
    // and the editing turn still runs on the host-selected one. Unset, this IS
    // `this.provider` and nothing about the call changes.
    const provider = this.providerForTier('small');
    orchestratorLog.action('classifyCommand → request', {
      provider: provider.name,
      model: provider.modelId,
      userTextChars: input.userPrompt.length,
    });
    const estimatedInput = messages.reduce(
      (sum, message) => sum + estimateTokens(message.content),
      0,
    );
    // Classification is a small, self-contained call with no assembled tiers behind it,
    // so its manifest is payload-derived: honest about being coarse, but every figure
    // real. It is what makes the "thinking" phase's occupancy explainable too. The limits
    // come from the provider that ACTUALLY serves this call — a small model's context
    // window is smaller, and a manifest reporting the large model's would understate
    // occupancy for the one request it describes.
    const capabilities = capabilitiesFor(provider.name, provider.modelId);
    // A route is read off a two-line JSON contract; there is nothing to deliberate, and
    // the call sits on every turn's critical path (3.7 s p50 on claude-agent-sdk, §W4).
    const classifyRequest: AiCompletionRequest = { messages, reasoningEffort: 'low' };
    const manifest = buildRequestManifest({
      requestId: 'classify',
      ...manifestProvider(provider),
      contextWindow: contextWindowFor(input, provider),
      windowSource: capabilities.source,
      reservedOutputTokens: reservedOutputFor(input, provider),
      request: classifyRequest,
    });
    try {
      const response = await provider.complete(classifyRequest, signal);
      const classification =
        parseClassification(response.text, {
          request: input.userPrompt,
          earlierRequests: shownEarlier,
        }) ?? FALLBACK_CLASSIFICATION;
      orchestratorLog.action('classifyCommand ← response', {
        provider: provider.name,
        route: classification.route,
        ...(classification.continues === undefined ? {} : { continues: classification.continues }),
        ...(classification.deliverableLength === undefined
          ? {}
          : { deliverableLength: classification.deliverableLength }),
        usage: response.usage,
      });
      return {
        classification,
        earlierRequests,
        contextTokens: response.usage?.inputTokens ?? estimatedInput,
        contextEstimated: response.usage?.inputTokens === undefined,
        manifest: response.usage ? withProviderUsage(manifest, response.usage) : manifest,
        ...(response.usage ? { usage: response.usage } : {}),
      };
    } catch (error) {
      orchestratorLog.warn('classifyCommand failed — defaulting to edit', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        classification: FALLBACK_CLASSIFICATION,
        earlierRequests,
        contextTokens: estimatedInput,
        contextEstimated: true,
        manifest,
      };
    }
  }

  /**
   * Run `stream` in the editor's voice (`editor-voice.ts`, ADR 0200): every event that
   * leaves the SDK has its editor-visible text projected, so no internal id, tool name or
   * parameter name reaches the person reading the sidebar.
   *
   * One voice per turn. The routes nest ({@link streamAuto} → {@link streamEditorRun} →
   * {@link streamAgent}), and the innermost one must not close the voice the outermost one
   * is still speaking in, so only the call that opened it removes it. Projecting twice is
   * projecting once — the projection is idempotent.
   */
  private async *spoken(
    ref: TurnRef,
    project: Project,
    stream: AsyncGenerator<AiEvent>,
  ): AsyncGenerator<AiEvent> {
    const key = turnKeyOf(ref);
    const opened = !this.voices.has(key);
    const voice = this.voices.get(key) ?? editorVoiceFor(project);
    if (opened) this.voices.set(key, voice);
    try {
      for await (const event of stream) yield voice.event(event);
    } finally {
      if (opened) this.voices.delete(key);
    }
  }

  /**
   * The intelligent, model-routed entry point (ADR 0055). One classification call reads the
   * *whole* command and picks the honest path — a greeting gets a direct reply (no
   * planning), a read-only question gets an answer (which may include LOOKING at frames),
   * an analysis-dependent edit gets the bounded planner, and everything else
   * (novel/creative/multi-step edits) runs the agent. This is what fixes the two keyword-
   * router failure modes documented in {@link ./kernel/command-classifier.ts}: greedy
   * template hijack and "hi" → full planning.
   *
   * Each non-chitchat route delegates to the SAME sub-stream the explicit modes use, so the
   * downstream behavior (events, self-check, cost) is identical — only the *decision* is now
   * model-made instead of keyword-made.
   */
  public streamAuto(
    input: ContextInput,
    options: StreamOptions,
    autoOptions: {
      readonly agentOptions?: AgentOptions;
      readonly controls?: AgentRunControls;
      readonly onLifecycleEvent?: (event: EditorRunStageEvent) => void;
      readonly temporalEvidence?: TemporalEvidenceAcquirer;
      readonly visionReview?: VisionRunReviewControls;
    } = {},
  ): AsyncGenerator<AiEvent> {
    return this.spoken(options, input.project, this.autoRoute(input, options, autoOptions));
  }

  /** {@link streamAuto} before the editor voice is applied. */
  private async *autoRoute(
    input: ContextInput,
    options: StreamOptions,
    autoOptions: {
      readonly agentOptions?: AgentOptions;
      readonly controls?: AgentRunControls;
      readonly onLifecycleEvent?: (event: EditorRunStageEvent) => void;
      readonly temporalEvidence?: TemporalEvidenceAcquirer;
      readonly visionReview?: VisionRunReviewControls;
    },
  ): AsyncGenerator<AiEvent> {
    const emit = createTurnEmitter(options);
    // A transient "thinking" while we classify — never an editing/planning status, so a
    // chitchat/question turn never trips the sidebar's "nothing changed" editing notice.
    yield emit.status('thinking');
    const {
      classification,
      earlierRequests,
      usage: classifierUsage,
      contextTokens,
      contextEstimated,
      manifest: classifierManifest,
    } = await this.classifyCommand(input, options.signal);
    yield emit.contextUsage({
      usedTokens: contextTokens,
      contextWindow: classifierManifest.usage.modelContextLimit,
      estimated: contextEstimated,
      manifest: classifierManifest,
    });
    if (options.signal?.aborted) {
      yield emit.status('cancelled');
      return;
    }
    orchestratorLog.action('streamAuto classified', {
      route: classification.route,
      conversationId: options.conversationId,
      // WHICH model made the routing call, and what it cost. Routing runs on the `small`
      // tier, so a run that routed oddly is often a run that routed on a different model
      // than the reader assumes; without these the log cannot tell those apart.
      provider: classifierManifest.provider,
      model: classifierManifest.model,
      ...(classifierUsage === undefined ? {} : { usage: classifierUsage }),
    });
    const sharedEditorControls: EditorRunControls = {
      ...(autoOptions.onLifecycleEvent === undefined
        ? {}
        : { onLifecycleEvent: autoOptions.onLifecycleEvent }),
      ...(autoOptions.temporalEvidence === undefined
        ? {}
        : { temporalEvidence: autoOptions.temporalEvidence }),
      ...(autoOptions.visionReview === undefined ? {} : { visionReview: autoOptions.visionReview }),
    };
    switch (classification.route) {
      case 'chitchat':
        yield emit.assistant(emit.assistantId, classification.reply ?? DEFAULT_CHITCHAT_REPLY);
        yield emit.status('completed');
        return;
      case 'question':
        // E5.5: the question route asks through the same gate as agent mode — thread
        // the run's controls so `ask_user` can pause on a real answer instead of
        // degrading to "no one available".
        yield* this.streamChat(input, options, {
          ...(autoOptions.controls ? { controls: autoOptions.controls } : {}),
        });
        return;
      case 'edit': {
        // Mark the turn as editing up front so an edit that ultimately applies nothing
        // still gets the sidebar's honest "nothing changed" notice — independent of which
        // statuses the delegated agent loop happens to emit (runOutcome.foldTurnEvent).
        yield emit.status('editing');
        // C1: the classifier call that routed here already spent real tokens — seed the
        // agent run's cost accumulator with it so the single terminal `usage` event this
        // run emits is the run's TRUE combined cost, not just the agent loop's own calls.
        // Priced by the model that ACTUALLY routed (M5): `providerForTier('small')` is a
        // configured cheap model or, with none configured, the run's own provider — never
        // "whatever `small` costs" on someone else's price table.
        const classifierPricing = this.pricingForCall('small');
        const classifierCost = costFromUsage(
          classifierUsage,
          classifierPricing?.tier ?? 'small',
          classifierPricing?.prices,
        );
        // What the run is being asked for, as the reader just read it. A continuation's
        // objective is the whole earlier request it continues, not the reader's excerpt.
        const continued =
          classification.continues === undefined
            ? undefined
            : earlierRequests[classification.continues - 1];
        // A continuation picks up the plan the last run on that request ended with (AL5);
        // a new request never does — `priorPlans` is read on this branch only.
        const continuedPlan =
          continued === undefined
            ? undefined
            : planForContinuation(autoOptions.agentOptions?.priorPlans, continued.full);
        const requestReading: RequestReading = {
          objectiveText: continued === undefined ? input.userPrompt : continued.full,
          ...(classification.deliverableLength === undefined
            ? {}
            : { deliverableLength: classification.deliverableLength }),
          ...(continuedPlan === undefined ? {} : { continuedPlan }),
        };
        yield* this.streamEditorRun(
          input,
          options,
          {
            route: 'agent',
            agentOptions: { ...(autoOptions.agentOptions ?? {}), requestReading },
            initialCost: {
              tokens: classifierCost.tokens,
              usd: classifierCost.usd,
              cacheReadTokens: classifierCost.cacheRead,
              cacheWriteTokens: classifierCost.cacheCreation,
              modelCalls: 1,
              // A routing call on a model this SDK cannot price makes the whole run's dollar
              // figure a placeholder, not a price.
              priced: classifierPricing !== undefined,
            },
          },
          {
            ...sharedEditorControls,
            agent: autoOptions.controls ?? {},
          },
        );
        return;
      }
    }
  }

  /**
   * Streaming Q&A (PRD §7.1): status → assistant deltas → terminal message.
   *
   * E5.5 (plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md): the question route now has
   * REAL tool use under its E5 scope — `read`/`analysis`/`ask` kinds only (see
   * {@link agentTools}). A Q&A turn can look things up and, crucially, put a question
   * back to the editor (`ask_user`, P12): the ask event pauses the stream on the run's
   * {@link AskUser} gate and the answer feeds the next turn, exactly as in agent mode.
   * Without `chatOptions.controls.askUser` an ask degrades honestly (`runAgentCall`).
   * Mutating/render calls are refused with an honest failed card — a question turn has
   * no apply step, so executing one would edit nothing and claim otherwise.
   */
  public streamChat(
    input: ContextInput,
    options: StreamOptions,
    chatOptions: { readonly controls?: AgentRunControls } = {},
  ): AsyncGenerator<AiEvent> {
    return this.spoken(options, input.project, this.chatRoute(input, options, chatOptions));
  }

  /** {@link streamChat} before the editor voice is applied. */
  private async *chatRoute(
    input: ContextInput,
    options: StreamOptions,
    chatOptions: { readonly controls?: AgentRunControls },
  ): AsyncGenerator<AiEvent> {
    const emit = createTurnEmitter(options);
    yield emit.status('thinking');
    const tools = this.agentTools('question');
    // The budget is resolved BEFORE assembly (P1.2), from the model actually selected and
    // inclusive of what this route attaches afterwards: the question-scope tool schemas
    // and the route contract. Assembling first and budgeting second is how the trimmer
    // came to decide against a fraction of the prompt.
    const assembled = assembleContext(
      this.budgeted(
        input,
        toolSchemaCost(tools) +
          estimateTokens(questionModeInstruction({ canSeeFrames: this.canSeeFrames() })),
        this.stepProvider(),
      ),
    );
    yield* trimNotices(emit, assembled.trimmed);
    const inScopeNames = new Set(tools.map((t) => t.name));
    // The rolling conversation this route owns: context + the route contract (what makes
    // ask_user the ONLY channel for questions — without it the model's chat prior wins
    // and it writes the question as unclickable markdown), then per-turn assistant text +
    // tool results (role 'tool'; providers without native tool messages fold it to user).
    const messages: AiMessage[] = [
      ...assembled.messages,
      {
        role: 'user',
        content: questionModeInstruction({
          canSeeFrames: this.canSeeFrames(),
        }),
      },
    ];
    const ctx = this.toolContext(input);
    const names = projectNames(input.project);
    /** Where the last turn's frame images sit in `messages`, so they can be dropped. */
    let frameMessageIndex: number | undefined;
    // Per-run read memo/budget — same roles as the agent loop's, scoped to this turn.
    const evidence = new EvidenceStore();
    const history = new RunHistory(this.canSeeFrames(), (handle) => evidence.canOpen(handle));
    const loadedToolDomains = new Set<ToolDomain>();
    const analysisBudget = createAnalysisBudget();
    const { runtime: effectRuntime, finish: finishEffects } = this.createRunRuntime(
      this.controlEffectExecutor(chatOptions.controls ?? {}),
    );
    const releaseClock = awakeClock.hold();
    try {
      for (let turn = 1; turn < QUESTION_ROUTE_TOOL_TURNS; turn += 1) {
        const segmentId = turn === 1 ? emit.assistantId : `${emit.assistantId}:seg-${turn}`;
        const result = yield* this.streamAssistant(
          emit,
          { messages, tools },
          options.signal,
          {
            kind: 'assistant',
            id: segmentId,
            captureReasoning: true,
          },
          effectRuntime,
          {
            tier: 'mid',
            contextWindow: contextWindowFor(input, this.stepProvider()),
            reservedOutputTokens: reservedOutputFor(input, this.stepProvider()),
            explicitOutputCap: input.budget?.maxOutputTokens !== undefined,
            assembled,
          },
        );
        if (result.aborted) {
          yield emit.status('cancelled');
          return;
        }
        if (result.calls.length === 0) {
          yield emit.assistant(segmentId, result.text);
          yield emit.status('completed');
          return;
        }
        // The turn called tools: settle its text segment (if any), run the calls, and
        // thread the results into the next turn's messages.
        if (result.text.trim()) yield emit.assistant(segmentId, result.text.trim());
        const notes: string[] = [];
        const heldPlaybooks = history.playbookCount;
        /** Frames this turn's `get_frame` calls rendered, for the NEXT request's images. */
        let frames: readonly AiImage[] = [];
        const inScope: ToolCall[] = [];
        for (const call of result.calls) {
          if (inScopeNames.has(call.name)) {
            inScope.push(call);
            continue;
          }
          // Out-of-scope (mutating/render/unknown) — refuse with an honest failed card,
          // never a checkmark for an edit this route cannot apply.
          const note =
            `Refused "${call.name}" — a question turn can read, analyse, and ask, but ` +
            'never edit or render. Answer from what you know, or tell the editor what ' +
            'to ask for so an editing run can do it.';
          yield emit.toolCall(call.id, call.name, 'running', { title: call.name });
          yield emit.toolCall(call.id, call.name, 'failed', { title: call.name });
          yield emit.toolResult(call.id, { summary: note });
          notes.push(note);
        }
        if (inScope.length > 0) {
          // `awaiting_answer` when an ask is among them — the honest "paused on a person".
          yield emit.status(statusForToolCalls(inScope));
          const executed = yield* this.executeToolCalls(
            emit,
            inScope,
            ctx,
            names,
            effectRuntime,
            evidence,
            history,
            loadedToolDomains,
            chatOptions.controls?.askUser,
            options.signal,
            awakeClock.now,
            analysisBudget,
            // A question turn can `ask_user` too, and an answer given there is just as
            // worth keeping as one given mid-edit. It never edits, so it needs no
            // applied-call ledger.
            undefined,
            undefined,
            undefined,
            chatOptions.controls?.rememberDecision,
          );
          notes.push(...executed.notes);
          if (executed.turnStatuses.includes('cancelled')) {
            yield emit.status('cancelled');
            return;
          }
          frames = executed.frames.map((picture) => picture.image);
        }
        messages.push(
          { role: 'assistant', content: result.text.trim() || '(requested tool calls)' },
          // A playbook is pinned in the run history, which this route never sends, so its text
          // rides ahead of the note that says it is above. Sent once: `messages` keeps it.
          {
            role: 'tool',
            content: [...history.playbooks().slice(heldPlaybooks), ...notes].join('\n'),
          },
        );
        // The frames this turn rendered ride their own message to the NEXT request as
        // real image content. `get_frame`'s tool note says the frame "is attached as an
        // image"; without this push that claim was false on every Q&A turn, so the model
        // either refused to answer a question about footage it was told it could see, or
        // described a picture it never received. Images ride a `user` message because
        // that is the only role every wire format in `message-content.ts` accepts them
        // on, and the text carries `framesBlock` so several frames stay distinguishable.
        //
        // Attached ONCE. This route answers in a few turns and carries no run history to
        // budget or cache its pictures (ADR 0213), so an image left on `messages` is re-billed
        // on every later turn. The previous turn's frame message is therefore stripped back to
        // its words before the new one lands.
        //
        // The strip is unconditional, not paired with a new attachment: a turn that adds
        // no frame (it asked something else, or the run memo answered a repeat) must
        // still not leave the previous turn's picture hanging in the transcript, or the
        // model keeps answering about a moment it looked at two turns ago.
        if (frameMessageIndex !== undefined) {
          messages[frameMessageIndex] = {
            role: 'user',
            content: `${messages[frameMessageIndex]!.content}\n(Those images were attached to an earlier turn and are no longer shown.)`,
          };
          frameMessageIndex = undefined;
        }
        if (frames.length > 0) {
          frameMessageIndex = messages.length;
          messages.push({
            role: 'user',
            content: framesBlock(frames).trimStart(),
            images: frames,
          });
        }
        yield emit.status('thinking');
      }
      // Tool budget spent: one last call WITHOUT tools, so the model MUST answer — the
      // route always terminates in a real assistant message, never a dangling tool call.
      const finalId = `${emit.assistantId}:seg-final`;
      const final = yield* this.streamAssistant(
        emit,
        { messages },
        options.signal,
        { kind: 'assistant', id: finalId, captureReasoning: true },
        effectRuntime,
        {
          tier: 'mid',
          contextWindow: contextWindowFor(input, this.stepProvider()),
          reservedOutputTokens: reservedOutputFor(input, this.stepProvider()),
          explicitOutputCap: input.budget?.maxOutputTokens !== undefined,
          assembled,
        },
      );
      if (final.aborted) {
        yield emit.status('cancelled');
        return;
      }
      yield emit.assistant(finalId, final.text);
      yield emit.status('completed');
    } finally {
      releaseClock();
      finishEffects();
    }
  }

  /** Streaming plan (PRD §7.3): a read-only, no-mutation, numbered edit plan. */
  public streamPlan(input: ContextInput, options: StreamOptions): AsyncGenerator<AiEvent> {
    return this.spoken(options, input.project, this.planRoute(input, options));
  }

  /** {@link streamPlan} before the editor voice is applied. */
  private async *planRoute(input: ContextInput, options: StreamOptions): AsyncGenerator<AiEvent> {
    const emit = createTurnEmitter(options);
    yield emit.status('planning');
    yield emit.reasoning(['Drafting an edit plan'], false);
    // No tools on a plan turn (see below), so the only unassembled cost is the mode
    // instruction — a real number, and the honest one to reserve.
    const assembled = assembleContext(this.budgeted(input, estimateTokens(PLAN_MODE_INSTRUCTION)));
    yield* trimNotices(emit, assembled.trimmed);
    const messages = [
      ...assembled.messages,
      { role: 'user' as const, content: PLAN_MODE_INSTRUCTION },
    ];
    // No tools on a plan turn: the model must not call one, so their schemas are wasted
    // tokens and contradict the "plan only" instruction (see plan()).
    const result = yield* this.streamAssistant(
      emit,
      { messages },
      options.signal,
      { kind: 'assistant', id: emit.assistantId },
      undefined,
      {
        tier: 'mid',
        contextWindow: contextWindowFor(input, this.provider),
        reservedOutputTokens: reservedOutputFor(input, this.provider),
        explicitOutputCap: input.budget?.maxOutputTokens !== undefined,
        assembled,
      },
    );
    yield emit.reasoning(['Drafting an edit plan'], true);
    if (result.aborted) {
      yield emit.status('cancelled');
      return;
    }
    yield emit.assistant(emit.assistantId, result.text);
    yield emit.status('completed');
  }

  /**
   * Streaming Cmd+K edit (PRD §7.2): assistant deltas → timeline-action cards →
   * a terminal {@link DiffEvent} wrapping the validated {@link EditResult}. The
   * validated-patch path is unchanged; nothing auto-applies (invariant 5).
   *
   * `editOptions.variations` (H1.5/P13.1, opt-in) runs {@link editVariations} instead —
   * see {@link streamEditVariations} for why that path is non-streaming and how its cost
   * is surfaced. Omitted/`false` is the exact, unchanged single-proposal behavior below.
   */
  /**
   * Single execution adapter for every timeline-mutating route.
   *
   * During migration this delegates to the proven route drivers byte-for-byte. Hosts
   * call this boundary so lifecycle, policy, and durable execution can converge without
   * browser/desktop dispatch forks or a flag day rewrite of the route internals.
   */
  public streamEditorRun(
    input: ContextInput,
    options: StreamOptions,
    request: EditorRunRequest,
    controls: EditorRunControls = {},
  ): AsyncGenerator<AiEvent> {
    return this.spoken(
      options,
      input.project,
      this.editorRunRoute(input, options, request, controls),
    );
  }

  /** {@link streamEditorRun} before the editor voice is applied. */
  private async *editorRunRoute(
    input: ContextInput,
    options: StreamOptions,
    request: EditorRunRequest,
    controls: EditorRunControls,
  ): AsyncGenerator<AiEvent> {
    const projector = controls.onLifecycleEvent
      ? new EditorRunLifecycleProjector({
          runId: options.runId ?? options.turnId,
          route: request.route,
          now: options.now ?? Date.now,
          emit: controls.onLifecycleEvent,
        })
      : undefined;
    let workingProject = input.project;
    const acquireTemporalEvidence = controls.temporalEvidence;
    const visionReview = controls.visionReview;
    const reviewRequested = acquireTemporalEvidence !== undefined || visionReview !== undefined;
    // Review is a READER (see `review-findings.ts`). It never proposes a patch, so the turn
    // loop remains the run's only writer and no turn ever waits on the review of the turn
    // before it. That is what lets an edit reach the timeline the moment it validates,
    // instead of after a multi-minute render batch.
    const findings = new ReviewFindingQueue(
      resolveReviewConcurrency(
        typeof process !== 'undefined' ? process.env[REVIEW_CONCURRENCY_ENV] : undefined,
      ),
    );
    // Findings reach the agent through the SAME queue a human's mid-run steering uses:
    // `runTurn` pops it at the top of every turn and folds it into that turn's context. A
    // finding is precisely that kind of next-boundary interjection, so it needs no channel
    // of its own. One is created when the host wired none, so the repair path exists on
    // every route rather than only the ones with a steering-capable UI attached.
    const steering = controls.agent?.steering ?? createSteeringQueue();
    /**
     * Events the late-review wait produced inside the agent loop, where this generator
     * cannot yield. Flushed ahead of the next event the loop emits.
     */
    const lateEvents: AiEvent[] = [];
    // The wait the loop makes once, when the model says it is done (`LATE_REVIEW_WAIT_MS`).
    // Declared before `steerFindings` is, but only ever called from inside the run below.
    const lateReviews: LateReviewControl = {
      hasPending: () => findings.hasPending,
      settle: async (signal) => {
        const live = await findings.drainUntil(signal);
        const repaired = findings.takeResolved();
        const exhausted = steerFindings(live);
        lateEvents.push(
          ...publishFindings(live, repaired),
          ...exhausted.map((finding) => unfixedFindingWarning(finding)),
        );
        // `admitForSteering` splits `live` into steered and exhausted, so any difference
        // is a finding that went onto the steering channel.
        return live.length > exhausted.length;
      },
    };
    const effectiveControls: EditorRunControls = reviewRequested
      ? { ...controls, agent: { ...(controls.agent ?? {}), steering, lateReviews } }
      : controls;
    const evidenceBase = (): { conversationId: string; turnId: string; ts: number } => ({
      conversationId: options.conversationId,
      turnId: options.turnId,
      ts: (options.now ?? Date.now)(),
    });
    const findingEvent = (finding: ReviewFinding, resolved: boolean): AiEvent => ({
      ...evidenceBase(),
      // Keyed by the finding, so a later `resolved` update REPLACES its card rather than
      // adding a second one claiming the same defect twice (the view reducer upserts by id).
      id: `${options.turnId}:finding:${finding.id}`,
      type: 'review_finding',
      turnIndex: finding.turnIndex,
      detail: finding.detail,
      resolved,
      lineage: finding.lineage,
      ...(finding.planStepId === undefined ? {} : { planStepId: finding.planStepId }),
      ...(finding.atSeconds === undefined ? {} : { atSeconds: finding.atSeconds }),
    });
    const publishFindings = function* (
      live: readonly ReviewFinding[],
      resolved: readonly ReviewFinding[],
    ): Generator<AiEvent> {
      for (const finding of resolved) yield findingEvent(finding, true);
      for (const finding of live) yield findingEvent(finding, false);
    };
    /**
     * Hand fresh findings to the agent — once per defect class.
     *
     * A finding whose class has already had its attempt is NOT re-pushed: it stays on the
     * user's screen as an open finding, but it no longer buys a turn. Unbounded re-steering
     * is what turned one unfixable defect (a black frame at every cut, caused by the
     * transition model rather than by any proposal) into a run that spent its whole budget
     * being told to fix it. The cap lives in `review-findings.ts`.
     */
    /** Said once per defect class, the moment the run stops retrying it. */
    const unfixedFindingWarning = (finding: ReviewFinding): AiEvent => ({
      ...evidenceBase(),
      id: `${options.turnId}:finding-unfixed:${finding.id}`,
      type: 'warning',
      text: `The review still reports this after a correction attempt, so the run is not retrying it again: ${finding.detail} It is likely a render or transition-model defect rather than something this edit can fix.`,
    });
    const steerFindings = (live: readonly ReviewFinding[]): readonly ReviewFinding[] => {
      if (live.length === 0) return [];
      const { steer, exhausted } = findings.admitForSteering(live);
      if (steer.length > 0) {
        steering.push(
          [
            REVIEW_STEERING_PREAMBLE,
            'Fix only these, then carry on with the request:',
            ...steer.map((finding, index) => `${String(index + 1)}. ${finding.detail}`),
          ].join('\n'),
        );
        findings.markDelivered(steer);
      }
      return exhausted;
    };
    try {
      // Fallback ordinal for routes whose diffs carry no `turnIndex` (the single-proposal
      // the `edit` route emits one `scope:'run'` diff). Findings still need a
      // monotonic key to compare against later edits.
      let turnOrdinal = 0;
      for await (const event of this.legacyEditorRun(input, options, request, effectiveControls)) {
        // Anything the late-review wait found goes out before whatever the run does next —
        // so the finding's card precedes the turn that acts on it.
        if (lateEvents.length > 0) yield* lateEvents.splice(0);
        if (event.type === 'diff' && event.edit.validation.valid && event.edit.diff) {
          const before = event.scope === 'turn' ? workingProject : input.project;
          workingProject = applyProjectPatch(before, event.edit.patch);
          const turnIndex = event.turnIndex ?? turnOrdinal;
          turnOrdinal = turnIndex + 1;
          // Recorded for EVERY committed edit, reviewed or not: this is what later decides
          // whether an older finding still describes the live timeline.
          findings.recordTurn(turnIndex, touchedRegionOf(event.edit.diff));
          if (reviewRequested) {
            // A STARTER, not a started promise: the queue admits reviews under a
            // concurrency bound and declines outright any whose region a later turn has
            // already rewritten, so it must control when (and whether) the sidecar work
            // begins. Starting it here would restore the unbounded fan-out this queue
            // exists to prevent (see `ReviewFindingQueue`).
            const reviewed = workingProject;
            findings.track(turnIndex, (reviewSignal) => {
              // Either the user cancelling the run or the queue retiring a superseded
              // review must stop the render; whichever fires first wins.
              const combined = combineSignals(options.signal, reviewSignal);
              return this.reviewTurn({
                before,
                after: reviewed,
                edit: event.edit,
                turnIndex,
                ...(event.planStepId === undefined ? {} : { planStepId: event.planStepId }),
                ...(acquireTemporalEvidence === undefined
                  ? {}
                  : { temporal: acquireTemporalEvidence }),
                ...(visionReview === undefined ? {} : { vision: visionReview }),
                signal: combined.signal,
              }).finally(() => {
                combined.dispose();
              });
            });
          }
          // The edit goes out BEFORE any review is consulted. This ordering is the whole
          // point of the change and must not be reversed for convenience.
          projector?.observe(event);
          yield event;
          if (reviewRequested) {
            const settled = await findings.drainSettled();
            const repaired = findings.takeResolved();
            const exhausted = steerFindings(settled);
            yield* publishFindings(settled, repaired);
            // Say it out loud the moment the run stops retrying, rather than letting the
            // editor watch the same finding reappear and assume something is still working
            // on it. Named per defect, not per frame.
            for (const finding of exhausted) yield unfixedFindingWarning(finding);
          }
          continue;
        }
        if (event.type === 'status' && isTerminalStatus(event.status) && reviewRequested) {
          // The single place this run waits, and it is after the user already has every
          // edit. A finding that lands here is too late to steer — the agent has stopped —
          // so it surfaces unresolved for the user to act on. Reporting it is the honest
          // account; dropping it because the run is "done" would hide a real defect.
          //
          // Say what the wait IS. The terminal status is held until the reviews settle, and
          // without a status of its own the panel kept showing the last one — "Generating…"
          // — under a reply that was already written. Run `fb90e58d` sat there 77 seconds
          // while the engine rendered review frames; the editor pressed Stop, which
          // cancelled the review and stamped a finished turn "cancelled". `verifying` is
          // what the panel keys the skip on (`AiSidebar`): Stop or a new message ends the
          // check, never the turn.
          if (findings.hasPending && event.status !== 'cancelled') {
            const checking: AiEvent = {
              ...evidenceBase(),
              id: `${options.turnId}:review-checking`,
              type: 'status',
              status: 'verifying',
            };
            projector?.observe(checking);
            yield checking;
          }
          const remaining = await findings.drainAll();
          const repaired = findings.takeResolved();
          yield* publishFindings(remaining, repaired);
          // The completion summary was already written from the DETERMINISTIC self-check, so
          // a run could tell the editor "all checks passed" while its own perceptual review
          // was still holding an unresolved defect. Amend the account here: the edits did
          // land and are valid, and this is what the review found about them.
          //
          // Split by whether the run ever GOT to act, because the two say very different
          // things to the person reading them and the old wording said only the second.
          // A review of the last turn's edit settles after the agent has stopped — in run
          // 4c9b5f82, twenty-six milliseconds after the run reported `completed` — so the
          // finding was never steered on, never attempted, and was reported in language
          // ("they are not perceptually clean") that reads as a verdict the run stood
          // behind rather than as work it never reached. Saying which one it is costs a
          // sentence and tells the editor whether asking again is worth anything.
          const unattempted = remaining.filter(
            (finding) => !findings.hasExhaustedSteering(finding),
          );
          const attempted = remaining.filter((finding) => findings.hasExhaustedSteering(finding));
          if (attempted.length > 0) {
            const notice: AiEvent = {
              ...evidenceBase(),
              id: `${options.turnId}:review-unresolved`,
              type: 'warning',
              text: `The perceptual review finished with ${String(attempted.length)} unresolved finding${attempted.length === 1 ? '' : 's'} that a correction attempt did not fix. Your edits are applied and validated, but they are not perceptually clean: ${describeFindings(attempted)}`,
            };
            projector?.observe(notice);
            yield notice;
          }
          if (unattempted.length > 0) {
            const notice: AiEvent = {
              ...evidenceBase(),
              id: `${options.turnId}:review-unattempted`,
              type: 'warning',
              text: `The review of the last edit came back after the run had finished, so nothing was done about it: ${describeFindings(unattempted)} Your edits are applied and validated. Ask me to fix this and I will start from what the review found.`,
            };
            projector?.observe(notice);
            yield notice;
          }
          // An unreachable reviewer is not a verdict about the edit, so it neither fails the
          // run nor lets it claim the work was checked. Say plainly which of the two happened.
          const failures = findings.reviewFailures;
          const endedByEditor = options.signal?.aborted === true;
          if (failures.length > 0 && endedByEditor) {
            // The editor ended the check themselves (Stop, or a new message during it). Their
            // own action is not a reviewer that "could not run": one plain line, not the
            // engine's "acquisition was cancelled" once per batch.
            const skipped: AiEvent = {
              ...evidenceBase(),
              id: `${options.turnId}:review-skipped`,
              type: 'notification',
              text: 'Review skipped — it was still checking when you moved on. Your edits are applied and validated, but were not perceptually checked.',
            };
            projector?.observe(skipped);
            yield skipped;
          }
          for (const [index, failure] of (endedByEditor ? [] : failures).entries()) {
            const notice: AiEvent = {
              ...evidenceBase(),
              id: `${options.turnId}:review-unavailable:${String(index)}`,
              type: 'warning',
              // A partial review DID run; it must neither be called one that could not, nor
              // be mistaken for a whole one.
              text: failure.startsWith(PARTIAL_REVIEW_PREFIX)
                ? `${failure} Your edits are applied and validated; the moments not checked were not perceptually checked.`
                : `Review could not run: ${failure} Your edits are applied and validated, but were not perceptually checked.`,
            };
            projector?.observe(notice);
            yield notice;
          }
        }
        projector?.observe(event);
        yield event;
      }
      if (lateEvents.length > 0) yield* lateEvents.splice(0);
      projector?.finishWithoutTerminal('Legacy editor route ended without a terminal status.');
    } catch (error) {
      projector?.finishWithoutTerminal(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private async acquireVisionRunReview(
    workingProject: Project,
    latestEdit: EditResult,
    controls: VisionRunReviewControls,
    signal?: AbortSignal,
  ): Promise<{
    readonly report: Awaited<ReturnType<typeof reviewVisionObjectives>>;
    readonly passed: boolean;
    /**
     * Whether the reviewer actually reached an adverse verdict, as opposed to
     * never having run.
     *
     * `passed === false` alone conflates two very different things: "I looked and
     * this is wrong" (`fail`) and "I could not look" (`unverified` — no reviewer
     * configured, no identity lineage, cancelled, or cloud review without
     * media-egress consent). They must not be treated alike: a refusal to run is
     * not evidence about the edit, and a privacy refusal in particular must never
     * be softened into a quality opinion.
     */
    readonly judged: boolean;
    readonly detail: string;
    readonly lineage: readonly string[];
  } | null> {
    const requests = planVisionObjectivesForEdit({ project: workingProject, edit: latestEdit });
    if (requests.length === 0) return null;
    const report = await reviewVisionObjectives({
      requests,
      projectRevision: workingProject.timeline.revision ?? 0,
      acquire: (request) => controls.acquire(workingProject, request, signal),
      judge: controls.judge,
      reviewer: controls.reviewer,
      ...(controls.mediaEgressConsent === undefined
        ? {}
        : { mediaEgressConsent: controls.mediaEgressConsent }),
      ...(signal === undefined ? {} : { signal }),
    });
    const passed = critique(workingProject, { vision: report }).checks.some(
      (check) => check.id === 'vision_review' && check.status === 'pass',
    );
    const unresolved = report.checks.filter((check) => check.status !== 'pass');
    // What the review saw, without the request id it was filed under: the id is this
    // module's bookkeeping (it stays in `lineage`), and the editor reads this sentence.
    const detail = unresolved
      .map((check) => check.reason)
      .join(' ')
      .slice(0, 1000);
    return {
      report,
      passed,
      judged: report.checks.some((check) => check.status === 'fail'),
      detail: detail || `${report.checks.length} semantic objective(s) confirmed.`,
      lineage: [
        `vision:revision=${report.projectRevision}`,
        `vision:transport=${controls.reviewer.transport}`,
        `vision:provider=${controls.reviewer.provider}`,
        `vision:model=${controls.reviewer.model}`,
        `vision:prompt=${controls.reviewer.promptVersion}`,
        ...(controls.reviewer.packVersion === undefined
          ? []
          : [`vision:pack=${controls.reviewer.packVersion}`]),
        ...(controls.mediaEgressConsent === undefined
          ? []
          : [`vision:consent=${controls.mediaEgressConsent.consentId}`]),
        `vision:decision=${passed ? 'pass' : 'fail'}`,
        ...report.checks.map((check) => `vision:request=${check.requestId}:${check.status}`),
        ...report.checks.flatMap((check) =>
          check.frames.map((frame) => `vision:frame=${check.requestId}:${frame}`),
        ),
      ],
    };
  }

  private async acquireTemporalRunReview(
    originalProject: Project,
    workingProject: Project,
    latestEdit: EditResult,
    acquire: TemporalEvidenceAcquirer,
    signal?: AbortSignal,
  ): Promise<{
    readonly report: TemporalReviewReport;
    readonly passed: boolean;
    readonly repairable: boolean;
    readonly detail: string;
    readonly lineage: readonly string[];
    /** How many checks the evidence actually failed (unchecked moments are not failures). */
    readonly failedChecks: number;
    /**
     * The account of a review that stopped early, naming the moments it did not check (#99).
     * Absent when the acquisition came back whole.
     */
    readonly partial?: string;
    /**
     * Where in the programme the earliest FAILING evidence sits, when it has a frame.
     *
     * The finding's own location, as opposed to the reviewed turn's. See
     * {@link failingReviewSecond}.
     */
    readonly atSeconds?: number;
  } | null> {
    const durationFrames = Math.max(
      1,
      Math.ceil(timelineDuration(workingProject.timeline) * workingProject.fps),
    );
    const requests = planTemporalEvidenceForEdit({
      projectRevision: workingProject.timeline.revision ?? 0,
      edit: {
        ...latestEdit,
        diff: {
          before: originalProject.timeline,
          after: workingProject.timeline,
          summary: latestEdit.diff?.summary ?? [],
        },
      },
      sequenceFps: workingProject.fps,
      durationFrames,
    });
    if (requests.length === 0) return null;
    const acquisition = await acquire(workingProject, requests, signal);
    const report = reviewTemporalEvidence(
      requests,
      acquisition.results,
      authoredBlackFrames(workingProject),
    );
    const passed = critique(workingProject, { temporal: report }).checks.some(
      (check) => check.id === 'temporal_evidence' && check.status === 'pass',
    );
    // An acquisition that stopped early (#99) left some requests NOT CHECKED, and a moment
    // nobody looked at is not a defect: it goes in the account, never in the findings.
    // Without `incomplete`, a missing result is the engine's omission and fails as before.
    const partial =
      acquisition.incomplete === undefined
        ? undefined
        : describePartialTemporalReview(requests, report, acquisition.incomplete);
    const failing = report.checks.filter((check) =>
      partial === undefined ? check.status !== 'pass' : check.status === 'fail',
    );
    // The issues name the frames they were found at; the request id (`edit_range_300`,
    // `representative_0_0`) is this module's bookkeeping and stays in `lineage`. Printed in
    // front of each issue it reached the editor as the opening word of every finding.
    const detail = [failing.map((check) => check.issues.join(' ')).join(' '), partial ?? '']
      .filter((part) => part.length > 0)
      .join(' ')
      .slice(0, 1000);
    const atSeconds = failingReviewSecond(requests, failing, workingProject.fps);
    return {
      report,
      passed,
      repairable: failing.length > 0 && failing.every((check) => check.status === 'fail'),
      detail,
      failedChecks: failing.length,
      ...(partial === undefined ? {} : { partial }),
      ...(atSeconds === undefined ? {} : { atSeconds }),
      lineage: [
        `temporal:revision=${report.projectRevision}`,
        `temporal:render-settings=${acquisition.renderSettings.identity}`,
        `temporal:decision=${passed ? 'pass' : 'fail'}`,
        ...report.evidenceRequestIds.map((requestId) => `temporal:request=${requestId}`),
      ],
    };
  }

  /**
   * Review one already-applied edit and report what is wrong with it, if anything.
   *
   * This is the read-only half of the old perceptual gate. It runs the same acquirers and
   * the same {@link critique} checks, and differs in exactly one respect: it cannot write.
   * Where the gate used to call back into {@link streamEdit} for a bounded repair — making
   * the run's second writer, and forcing every turn to wait for the review of the turn
   * before it — this returns findings. The agent repairs them in an ordinary turn.
   *
   * Never throws for an edit-quality reason. A rejection here means the REVIEWER failed, and
   * {@link ReviewFindingQueue} records that as a failure rather than a verdict, because an
   * unreachable reviewer says nothing at all about the edit.
   */
  private async reviewTurn(args: {
    readonly before: Project;
    readonly after: Project;
    readonly edit: EditResult;
    readonly turnIndex: number;
    readonly planStepId?: string;
    readonly temporal?: TemporalEvidenceAcquirer;
    readonly vision?: VisionRunReviewControls;
    readonly signal?: AbortSignal;
  }): Promise<readonly ReviewFinding[]> {
    const region = touchedRegionOf(args.edit.diff);
    const scope: ReviewFindingScope = {
      projectRevision: args.after.timeline.revision ?? 0,
      patchId: args.edit.patch.patchId,
      trackIds: region.trackIds,
      clipIds: region.clipIds,
    };
    // The turn's location, used only when a finding cannot place itself.
    const turnSecond = earliestTouchedSecond(args.after, region);
    const found: ReviewFinding[] = [];
    let partialOnly: string | undefined;
    const base = {
      turnIndex: args.turnIndex,
      scope,
      ...(args.planStepId === undefined ? {} : { planStepId: args.planStepId }),
      ...(turnSecond === undefined ? {} : { atSeconds: turnSecond }),
    };

    if (args.temporal) {
      const review = await this.acquireTemporalRunReview(
        args.before,
        args.after,
        args.edit,
        args.temporal,
        args.signal,
      );
      if (review?.partial !== undefined && review.failedChecks === 0) {
        partialOnly = review.partial;
      } else if (review && !review.passed) {
        found.push({
          ...base,
          // The failing evidence places itself; `base`'s turn location is the fallback.
          ...(review.atSeconds === undefined ? {} : { atSeconds: review.atSeconds }),
          id: `temporal:${args.edit.patch.patchId}`,
          detail: review.detail || 'Temporal review could not confirm this edit.',
          lineage: review.lineage,
        });
      }
    }

    if (args.vision) {
      const vision = await this.acquireVisionRunReview(
        args.after,
        args.edit,
        args.vision,
        args.signal,
      );
      // `judged` separates "I looked and this is wrong" from "I could not look" — a cloud
      // reviewer without media-egress consent refuses rather than disapproves, and softening
      // that privacy refusal into a quality opinion would quietly reverse the user's default
      // (ADR 0120).
      if (vision && !vision.passed && vision.judged) {
        found.push({
          ...base,
          id: `vision:${args.edit.patch.patchId}`,
          detail: vision.detail,
          lineage: vision.lineage,
        });
      }
    }

    // Nothing it looked at was wrong, but it did not look at everything. That is neither a
    // finding (nothing is known to be wrong) nor a clean review (a clean review resolves
    // delivered findings in its region, and part of that region went unseen), so it is
    // reported the way an unreachable reviewer is — with its own wording at the end of the
    // run (see PARTIAL_REVIEW_PREFIX where the failures are published).
    if (partialOnly !== undefined && found.length === 0) throw new Error(partialOnly);
    return found;
  }

  /**
   * Verify, with pixels, what an apply just did to the screen (VU7, ADR 0175 §4).
   *
   * This is the wiring the two finished modules were waiting for. The reducer is pure and
   * holds no project, and `streamEditorRun`'s review queue returns `ReviewFinding[]` — the
   * STEERING channel, which a verification must never enter. The agent loop's turn handler
   * is the one place that holds the project before the patch, the project after it, and
   * the run's shot ledger at the same moment, so the derivation happens here and the
   * finished report travels to the reducer on {@link AgentTurnResult.pictureVerification}.
   *
   * **It cannot fail an apply.** Every degradation — no ledger, no evidence route, a
   * throw, a cancelled run — returns `undefined` or a report of `unverified` checks, and
   * the caller ignores the outcome when deciding whether the turn applied.
   *
   * @param args - The projects either side of the patch, the run's ledger, the patch id
   *   that namespaces the evidence requests, and the host's bounded IO.
   * @returns The report to fold as facts, or `undefined` when there is nothing to say.
   */
  private async verifyAppliedPicture(args: {
    readonly before: Project;
    readonly after: Project;
    readonly ledger: LedgerSnapshot | null | undefined;
    readonly patchId: string;
    readonly review: AgentReviewControls;
    readonly hasBudgetHeadroom: boolean;
    readonly signal?: AbortSignal;
  }): Promise<PictureVerificationReport | undefined> {
    // No ledger means no shot facts, so every cut delta would be null and every candidate
    // would be a guess. A keyless install simply records nothing here.
    if (!args.ledger) return undefined;
    try {
      const before = pictureFor(args.before, indexFor(args.before), args.ledger);
      const after = pictureFor(args.after, indexFor(args.after), args.ledger);
      const vision: PictureVisionControls | undefined = args.review.visionReview
        ? {
            acquire: args.review.visionReview.acquire,
            judge: args.review.visionReview.judge,
            reviewer: args.review.visionReview.reviewer,
            ...(args.review.visionReview.mediaEgressConsent === undefined
              ? {}
              : { mediaEgressConsent: args.review.visionReview.mediaEgressConsent }),
            provider: this.provider.name,
            ...(this.provider.modelId === undefined ? {} : { model: this.provider.modelId }),
            hasBudgetHeadroom: args.hasBudgetHeadroom,
          }
        : undefined;
      const report = await verifyPictureAfterApply({
        project: args.after,
        before,
        after,
        patchId: args.patchId,
        ...(args.review.temporalEvidence === undefined
          ? {}
          : { acquireTemporal: args.review.temporalEvidence }),
        ...(vision === undefined ? {} : { vision }),
        ...(args.signal === undefined ? {} : { signal: args.signal }),
      });
      return report.checks.length > 0 ? report : undefined;
    } catch (error) {
      // Rule 4, enforced at the seam as well as inside the module: a verification that
      // throws costs the run one log line, never its edit.
      orchestratorLog.warn('picture verification failed — the apply stands, unverified', {
        error: String(error),
        patchId: args.patchId,
      });
      return undefined;
    }
  }

  private legacyEditorRun(
    input: ContextInput,
    options: StreamOptions,
    request: EditorRunRequest,
    controls: EditorRunControls,
  ): AsyncGenerator<AiEvent> {
    switch (request.route) {
      case 'edit':
        return this.streamEdit(input, options, request.variations ? { variations: true } : {});
      case 'agent':
        return this.streamAgent(
          input,
          options,
          request.agentOptions ?? {},
          controls.agent ?? {},
          request.initialCost ?? { tokens: 0, usd: 0, modelCalls: 0 },
          // VU7: the host's evidence routes reach the agent loop, which is the only place
          // that holds the before/after project AND the shot ledger at the moment of an
          // apply. `streamEditorRun`'s own review queue is a different channel with a
          // different job — it STEERS, and a verification must never steer.
          {
            ...(controls.temporalEvidence === undefined
              ? {}
              : { temporalEvidence: controls.temporalEvidence }),
            ...(controls.visionReview === undefined ? {} : { visionReview: controls.visionReview }),
          },
        );
    }
  }

  public streamEdit(
    input: ContextInput,
    options: StreamOptions,
    editOptions: { readonly variations?: boolean } = {},
  ): AsyncGenerator<AiEvent> {
    return this.spoken(options, input.project, this.editRoute(input, options, editOptions));
  }

  /** {@link streamEdit} before the editor voice is applied. */
  private async *editRoute(
    input: ContextInput,
    options: StreamOptions,
    editOptions: { readonly variations?: boolean },
  ): AsyncGenerator<AiEvent> {
    if (editOptions.variations) {
      yield* this.streamEditVariations(input, options);
      return;
    }
    const emit = createTurnEmitter(options);
    yield emit.status('editing');
    const editTools = this.mutatingToolsOnOffer();
    const assembled = assembleContext(this.budgeted(input, toolSchemaCost(editTools)));
    yield* trimNotices(emit, assembled.trimmed);
    const result = yield* this.streamAssistant(
      emit,
      { messages: assembled.messages, tools: editTools },
      options.signal,
      { kind: 'assistant', id: emit.assistantId, captureReasoning: true },
      undefined,
      {
        tier: 'mid',
        contextWindow: contextWindowFor(input, this.provider),
        reservedOutputTokens: reservedOutputFor(input, this.provider),
        explicitOutputCap: input.budget?.maxOutputTokens !== undefined,
        assembled,
      },
    );
    if (result.aborted) {
      yield emit.status('cancelled');
      return;
    }
    const reason = result.text || 'AI edit';
    yield emit.assistant(emit.assistantId, reason);

    const ctx = this.toolContext(input);
    // Recover per call: one malformed tool call must not discard the other,
    // valid calls of the same edit. Each failure is surfaced as a warning; the
    // run only fails when EVERY call was rejected (there is no edit to review).
    const operations: AnyOperation[] = [];
    const callErrors: string[] = [];
    /** What the timeline already met: an answer for the editor, never a failure. */
    const alreadySo: string[] = [];
    for (const call of result.calls) {
      try {
        operations.push(...this.operationsFor(call, ctx));
      } catch (error) {
        if (isNothingToChange(error)) {
          alreadySo.push(error.editorSummary);
          continue;
        }
        // The editor reads this (a warning, and the failure card when every call was
        // rejected), so it gets the plain summary — the raw schema text is machine-speak.
        callErrors.push((error as ToolInvocationError).editorSummary);
      }
    }
    for (const message of [...callErrors, ...alreadySo]) yield emit.warning(message);
    if (result.calls.length > 0 && operations.length === 0 && callErrors.length > 0) {
      yield emit.error(callErrors.join('; '), { retryable: true });
      yield emit.status('failed');
      return;
    }
    // Everything asked for is already so: said above, and there is no edit to review.
    if (operations.length === 0 && alreadySo.length > 0) {
      yield emit.status('completed');
      return;
    }
    const names = projectNames(input.project);
    for (const op of operations) {
      const described = describeOperation(op, names);
      yield emit.timelineAction(described.action, described.detail, described.refs);
    }
    yield emit.diff(this.assemble(input, operations, reason));
    yield emit.status('completed');
  }

  /**
   * The opt-in variations run behind `streamEdit(..., { variations: true })` (H1.5/P13.1).
   *
   * Non-streaming under the hood ({@link editVariations} uses `provider.complete()`, not
   * live token deltas) because a `stream()` transport has no channel for real token usage
   * on its terminal chunk, and this feature's entire point is an HONEST combined cost
   * across every real candidate call — never just the first one (P7.1/P7.2 cost-honesty).
   * The turn still reads as one coherent run: a status, the FIRST candidate's rationale +
   * timeline-action cards (a preview of what "Take A" contains), a single `diff` event
   * carrying every candidate in `variants`, a `usage` event with the REAL combined cost,
   * then `completed` — so the existing per-turn cost chip (`AiSidebar`'s `signals.cost`
   * fold) picks it up with no separate UI plumbing.
   */
  private async *streamEditVariations(
    input: ContextInput,
    options: StreamOptions,
  ): AsyncGenerator<AiEvent> {
    const emit = createTurnEmitter(options);
    yield emit.status('editing');
    const assembled = assembleContext(
      this.budgeted(input, toolSchemaCost(this.mutatingToolsOnOffer())),
    );
    yield* trimNotices(emit, assembled.trimmed);
    const { variants, cost } = await this.editVariations(input, options.signal);
    if (options.signal?.aborted) {
      yield emit.status('cancelled');
      return;
    }
    if (variants.length === 0) {
      yield emit.assistant(emit.assistantId, 'No alternative edits could be proposed.');
      yield emit.status('failed');
      return;
    }
    const primary = variants[0]!;
    yield emit.assistant(emit.assistantId, primary.text);
    const names = projectNames(input.project);
    for (const op of primary.patch.operations) {
      const described = describeOperation(op, names);
      yield emit.timelineAction(described.action, described.detail, described.refs);
    }
    yield emit.diff(primary, variants.length > 1 ? variants : undefined);
    yield emit.usage(cost);
    yield emit.status('completed');
  }

  /**
   * Streaming agent run (PRD §7.4): the multi-step tool-calling agent, emitting live
   * `reasoning`/`plan`/`tool_call`/`tool_result`/`timeline_action` events and a terminal
   * combined {@link DiffEvent}. As of K1.3 this is a thin driver over the Conductor
   * kernel: it compiles the run into a {@link Command} + execution handlers
   * ({@link agentRun}) and drives them through {@link runAgentGraph}, which owns the run
   * state machine (budget caps, spin guard, checkpoint/resume, verify + repair). The
   * public signature and `AsyncGenerator<AiEvent>` surface are unchanged — a drop-in.
   *
   * The Conductor's `finalize` handler settles the run (diff + report + reasoning +
   * status) on every normal or cancelled exit; the `try/catch` here reproduces the old
   * loop's error path: a provider call that throws mid-run (or an abort racing a
   * non-streaming `complete()`) is settled by {@link agentRun}'s `settle` — a retryable
   * error card + the partial diff, or a plain `cancelled`, then the terminal status. The
   * validated-patch gate is unchanged; nothing auto-applies.
   *
   * `initialCost` (C1) seeds the run's cost accumulator — {@link streamAuto} passes the
   * ADR 0055 classifier call's real usage here so this run's single terminal `usage`
   * event is the whole turn's true combined cost, not just the agent loop's own calls.
   * Every other caller omits it (defaults to zero), unaffected.
   */
  public streamAgent(
    input: ContextInput,
    options: StreamOptions,
    agentOptions: AgentOptions = {},
    controls: AgentRunControls = {},
    initialCost: RunCostSeed = { tokens: 0, usd: 0, modelCalls: 0 },
    review: AgentReviewControls = {},
  ): AsyncGenerator<AiEvent> {
    return this.spoken(
      options,
      input.project,
      this.agentRoute(input, options, agentOptions, controls, initialCost, review),
    );
  }

  /** {@link streamAgent} before the editor voice is applied. */
  private async *agentRoute(
    input: ContextInput,
    options: StreamOptions,
    agentOptions: AgentOptions,
    controls: AgentRunControls,
    initialCost: RunCostSeed,
    review: AgentReviewControls,
  ): AsyncGenerator<AiEvent> {
    orchestratorLog.action('streamAgent start', {
      provider: this.stepProvider().name,
      prompt: input.userPrompt?.slice(0, 200),
      planFirst: agentOptions.planFirst ?? false,
      requirePlanApproval: agentOptions.requirePlanApproval ?? false,
      conversationId: options.conversationId,
    });
    const { command, handlers, settle, dispose } = this.agentRun(
      input,
      options,
      agentOptions,
      controls,
      initialCost,
      review,
    );
    try {
      yield* runAgentGraph(command, handlers, options.signal);
      orchestratorLog.action('streamAgent finished', { conversationId: options.conversationId });
    } catch (error) {
      orchestratorLog.error('streamAgent threw — settling partial run', { error: String(error) });
      yield* settle(error);
    } finally {
      // Normal completion, error, Stop, deadline — and the fourth path neither `finalize`
      // nor `settle` reaches: a consumer that stops draining this generator. An armed
      // deadline is a live `setTimeout`, and a leaked one keeps the process alive.
      dispose();
    }
  }

  /**
   * Compile one agent run into the Conductor {@link Command}, its execution handlers,
   * and a throw-settling generator (K1.2/K1.3, plan/AI-ORCHESTRATION-REDESIGN.md §7).
   *
   * Each handler seeds its emitter at the reducer's current `state.seq` and returns the
   * advanced `endSeq`, so the split control/execution event stream stays byte-identical
   * to the old single-emitter loop. They reuse the SAME turn mechanics —
   * {@link generateAgentPlan}, {@link streamAssistant}, {@link executeToolCalls},
   * {@link applyAgentTurn}, {@link attemptRepair}, {@link critique}, `assembleEdit` —
   * so the run's control flow cannot diverge from how a turn actually executes. The
   * run's mutable execution state (working copy, log, reasoning, applied ops, memos)
   * lives in this closure; the reducer owns the run's decision state.
   *
   * `settle` reproduces the old loop's `catch`/`finally`: when a provider call throws
   * (or an abort races a non-streaming call), the terminal diff + reasoning + status
   * are emitted from the closure's partial state, seeded at `seqAtThrow()` (the seq the
   * throwing handler had reached) so ids stay byte-identical to the old loop.
   *
   * {@link streamAgent} drives this via {@link runAgentGraph}; {@link agentConductorHandlers}
   * exposes just the handlers for the parity harness.
   */
  private agentRun(
    input: ContextInput,
    options: StreamOptions,
    agentOptions: AgentOptions,
    controls: AgentRunControls = {},
    initialCost: RunCostSeed = { tokens: 0, usd: 0, modelCalls: 0 },
    review: AgentReviewControls = {},
  ): {
    command: Command;
    handlers: ConductorHandlers;
    settle: (error: unknown) => AsyncGenerator<AiEvent>;
    /** Clear the run's deadline and let go of its clock. Idempotent; a leaked timer holds the process open. */
    dispose: () => void;
  } {
    // `async function*` handlers below carry their own `this`; capture the instance so
    // they can reuse the orchestrator's shared turn mechanics without `.bind` (which
    // would erase their contextual parameter types).
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- generator handlers need the instance
    const self = this;
    // ADR 0057: agent runs advertise the bundled skills manifest by default.
    input = this.withSkills(input);
    // Time awake, for the run's limit and its tools' runtimes: a closed lid spends neither
    // (ADR 0168, amended 2026-12-28).
    const now = options.now ?? awakeClock.now;
    const timers = controls.timers ?? awakeClock;
    const releaseClock = awakeClock.hold();
    const runStartedAt = now();
    const signal = options.signal;
    /**
     * THE RUN'S OWN CLOCK, armed on the step that is in flight.
     *
     * The Conductor's budget check reads `runElapsedMs`, and `turnBase` below stamps that
     * only when a turn FINISHES — so the wall-clock bound covered the gaps between model
     * calls and never a call itself. Run `369e8c82` was given 37 minutes, hung inside its
     * twentieth model call at 15:16:45, and was still hanging at 15:55:33 when the app
     * closed: the limit expired at 15:24:11 and nothing was there to notice. A step that
     * does not return was unbounded.
     *
     * Same number as the reducer's cap, from the same function, so the two can never
     * disagree about when this run is over.
     */
    const deadline = createRunDeadline(
      maxWallMsFor(agentOptions.maxMinutes),
      options.signal,
      timers,
    );
    /**
     * The signal for the run's IN-FLIGHT step work — the model stream and the turn's tool
     * calls (which is also what reaches `withRetry`, so a retry loop is cut off too).
     *
     * Deliberately not threaded into the plan draft, the approval gate, or the verify /
     * repair pass. None of those sits inside the turn loop, and none has a route that could
     * turn an abort into a report: `toVerify` issues a `run_verify` effect, so a deadline
     * that aborted the whole run would kill the very verification it triggered and the run
     * would report nothing — the exact failure this exists to remove, reproduced by the fix.
     * They stay on the editor's Stop signal, where an abort means what it says.
     */
    const runSignal = deadline.signal;
    /** The run stopped on its own clock rather than on the editor's Stop. */
    const deadlineStopped = (): boolean =>
      deadline.expired() && !(options.signal?.aborted ?? false);
    const maxOpsPerTurn = agentOptions.maxOpsPerTurn ?? DEFAULT_MAX_OPS_PER_TURN;
    // Every effect this executor runs waits on the editor, which is when the cached prompt gets
    // the lower refresh limit.
    const editorWaits = this.controlEffectExecutor(controls);
    const { runtime: effectRuntime, finish: finishEffects } = this.createRunRuntime(
      editorWaits && {
        run: (effect, waitSignal) => {
          const answer = () => editorWaits.run(effect, waitSignal);
          return cacheRefresher ? cacheRefresher.whileEditorAnswers(answer) : answer();
        },
      },
    );
    // Per-run evidence store (see `HostCallContext.evidence`): a repeat read on an
    // unchanged working copy is served from here and marked non-novel, so re-reading is
    // never mistaken for progress. Cleared inside `runAgentCall` when an edit lands.
    const evidence = new EvidenceStore();
    // Per-run ledger of mutating calls already applied — see `HostCallContext.appliedCalls`.
    const appliedCalls = new Set<string>();
    const placedClips = new PlacedClipNames();
    const loadedToolDomains = self.newToolDomainLedger();
    // Said once per run, on the first turn (see `isRouterAlias`).
    let routerAliasWarned = false;
    // Per-run analysis budget (B5.4) — same role as the non-streaming loop's; shared
    // across the run's turns AND its repair pass so the ceiling is truly per-run.
    const analysisBudget = createAnalysisBudget(agentOptions.analysisCaps);
    // The same key the conductor files the run's plan under (`runObjectiveText` is shared).
    const planObjectiveKey = modelPlanObjectiveKey(runObjectiveText(agentOptions, input));
    const appliedPatchIds = new Set<string>();
    const history = new RunHistory(this.canSeeFrames(), (handle) => evidence.canOpen(handle));
    let plan: readonly string[] | undefined;
    let working: Project = input.project;
    /**
     * The project as the run found it — what the self-check grades the run's changes
     * against — with any frame the editor switched to since (`adoptLiveProjectFrame`).
     * Graded against the run-start frame, the editor's own switch to 16:9 reads as
     * pillarboxing the run caused.
     */
    let baselineProject: Project = input.project;
    /** How many times the editor has changed the frame under this run (see `turnSignature`). */
    let frameChanges = 0;
    // The run's editor voice (`editor-voice.ts`). A route that wrapped this run in
    // `spoken` has already opened one; the parity seam (`agentConductorHandlers`) has no
    // route around it, so the run opens its own and `dispose` closes it.
    const voiceKey = turnKeyOf(options);
    const ownsVoice = !self.voices.has(voiceKey);
    const voice = self.voices.get(voiceKey) ?? editorVoiceFor(input.project);
    if (ownsVoice) self.voices.set(voiceKey, voice);
    /**
     * The run's picture facts. Fixed for the run by design — it renders into the prompt
     * prefix — except for placed footage it has no rows for (see the VU8 refresh).
     */
    let ledger = input.ledger;
    /** Assets this run put in the bin, so a refresh can be scoped to them. */
    const acquiredAssetIds = new Set<string>();
    /**
     * Assets the host has already been asked about. Seeded with what the timeline referenced
     * at run start, because that is exactly the set the host's initial read covered.
     */
    const ledgerAskedAssetIds = placedBinAssetIds(input.project);
    /** How many mid-run ledger re-reads this run has spent. */
    let ledgerRefreshes = 0;
    /** The run hearing its own cuts (ADR 0218). A host with no evidence route cannot. */
    const cuts =
      review.temporalEvidence === undefined
        ? undefined
        : new CutListener(review.temporalEvidence, input.project, knownPauses(ledger), runSignal);
    /** Whether this run has spent its one wait for late reviews (see `LATE_REVIEW_WAIT_MS`). */
    let lateReviewsAwaited = false;
    // Mirror of the reducer's cumulative applied ops; feeds the completion report and
    // keeps the closure's view of "what landed" in lockstep with the reducer.
    const cumulativeOps: AnyOperation[] = [];
    /**
     * Patches this run has proposed and the HOST has not yet ruled on
     * (`kernel/commit-ledger.ts`).
     *
     * Local validation is the last word only where nothing else can speak. On desktop the
     * host re-checks each patch against the authoritative project and can refuse it — wrong
     * project open, revision moved, media not on disk — and it used to record that verdict
     * for the UI alone. So the run's ledger read `succeeded` for two edits a captured
     * project never received, and the briefing then listed them under "ALREADY APPLIED — do
     * not repeat", guaranteeing the run would never retry the work it still owed.
     *
     * Collected at turn boundaries rather than inline, because the graph's event queue is a
     * fire-and-forget push: the diff may not have reached the host when the turn's generator
     * resumes. By the next turn it has — a model call sits in between — and `finalize` is
     * the backstop for the last one.
     */
    const unsettledPatches: {
      patchId: string;
      intent: string;
      workingBefore: Project;
      opCount: number;
      derivedOpCount: number;
    }[] = [];
    const hostRefusals: HostPatchRefusal[] = [];
    /**
     * Collect the host's verdicts on everything still outstanding.
     *
     * A refusal REWINDS the working copy to the state before the refused patch. Continuing
     * to edit against a project the authority never accepted is how a run builds a second,
     * private timeline and reports it as the user's — the failure this whole mechanism
     * exists to end. Later patches are rewound with it: they were built on top of work that
     * does not exist, so they cannot be salvaged independently.
     */
    const reconcileHostVerdicts = async (): Promise<void> => {
      const ledger = agentOptions.commitLedger;
      if (ledger === undefined || unsettledPatches.length === 0) return;
      const outstanding = unsettledPatches.splice(0);
      // AWAIT the verdicts rather than sampling them. There is no ordering to sample
      // against — the graph queue is a fire-and-forget push, so a diff may or may not have
      // reached the host by any point the run chooses to look, and in practice it usually
      // had not. Waiting is also the property that matters: a turn is never planned against
      // an edit whose fate is unknown. A ledger's presence is the host's promise to rule on
      // every patch exactly once (`deferred` included), so this cannot outlive the run.
      const verdicts = await Promise.all(
        outstanding.map(async (patch) => ({
          patch,
          reason: hostRefusalFor(await ledger.settled(patch.patchId)),
        })),
      );
      const firstRefused = verdicts.findIndex((v) => v.reason !== undefined);
      if (firstRefused === -1) return;
      for (const { patch, reason } of verdicts.slice(firstRefused)) {
        // Everything from the first refusal on is unsalvageable, refused or not: a later
        // patch was validated against a timeline that only ever existed in this run's own
        // copy. Reported as the same loss, because that is what it is.
        const cause = reason ?? verdicts[firstRefused]!.reason!;
        hostRefusals.push({
          patchId: patch.patchId,
          intent: patch.intent,
          reason: cause,
          opCount: patch.opCount,
          derivedOpCount: patch.derivedOpCount,
        });
        history.note(`The editor could not write "${patch.intent}" — ${cause}`);
        // FORGET the id as well as the ops. `patchIdFor` is a pure content hash of the
        // normalized operations, so the corrected retry of a refused edit — which is very
        // often the byte-identical call, because the refusal was the host's ("wrong project
        // open", "revision moved"), not the model's — recomputes the SAME id. Left in
        // `appliedPatchIds` it hit the no-op branch in `applyTurnEdit` and came back
        // "already in place — this exact change is already on the timeline" with
        // `satisfied: true`, which is excluded from the rejection path: green cards, a
        // completion report claiming the edit, and a project that never received it.
        //
        // Removing it restores the only honest state — the run has NOT applied this patch —
        // so a retry is assembled, validated and offered to the host again.
        appliedPatchIds.delete(patch.patchId);
      }
      const removedOps = verdicts
        .slice(firstRefused)
        .reduce((total, v) => total + v.patch.opCount, 0);
      working = verdicts[firstRefused]!.patch.workingBefore;
      history.cutChanged('after the edits the editor could not write were taken back');
      cumulativeOps.splice(Math.max(0, cumulativeOps.length - removedOps));
    };
    /**
     * Fold the host's CURRENT project frame into the working copy (see
     * `AgentRunControls.readProjectFrame`).
     *
     * The frame is the one project setting the editor changes outside any patch, so nothing
     * else carries it into a run in flight. When it moved, the working copy takes it, every
     * reading that rested on the old frame is retired (or the next read is answered from the
     * store with the old size), the editor is told the run saw it, and the returned line is
     * what the model reads. The project state line follows the working copy on its own; the
     * note is for the log above it, which still holds the old readings and, usually, the
     * question that asked for the change.
     *
     * Never fails the run: a host that cannot answer leaves the frame as it was.
     *
     * @returns The model-facing note when the frame changed, else `undefined`.
     */
    async function* adoptLiveProjectFrame(
      emit: TurnEmitter,
    ): AsyncGenerator<AiEvent, string | undefined> {
      if (!controls.readProjectFrame) return undefined;
      let live: ProjectFrame | undefined;
      try {
        live = await controls.readProjectFrame();
      } catch (error) {
        orchestratorLog.warn("project frame read failed; keeping the run's frame", {
          error: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
      const next = changedProjectFrame(working, live);
      if (next === undefined) return undefined;
      const before = describeProjectFrame(working);
      const after = describeProjectFrame(next);
      working = { ...working, resolution: next.resolution, fps: next.fps };
      baselineProject = { ...baselineProject, resolution: next.resolution, fps: next.fps };
      frameChanges += 1;
      history.cutChanged(`after the switch to ${after}`);
      evidence.invalidateProjectFrame(`the switch to ${after}`);
      orchestratorLog.action('project frame changed mid-run', { before, after });
      yield emit.notification(`Now editing in ${after}.`);
      return (
        `The editor changed the project from ${before} to ${after}. The project state now ` +
        'shows the new frame; readings taken before the change no longer hold.'
      );
    }
    // C1: the run's real, priced cost — accumulated across the classifier call (seeded
    // via `initialCost`), each turn's `streamAssistant` call (`meterSpend`), and the Critic
    // repair pass (`runVerify`/`attemptRepair`'s `onUsage`). Mirrors `editVariations`'s
    // plain-number accumulator (no `CostLedger` needed — the agent loop's direct
    // provider calls have no per-call tier to fold by). Emitted once, in `finalize`/
    // `settle`, alongside the terminal diff.
    // Resolved ONCE per run, here, because this is where the provider that will serve it
    // is known. `undefined` ⇒ unpriced: tokens are still metered, the USD cap simply does
    // not fire on a figure this SDK would have had to invent (see `RunPricing`).
    // The editing turns run as `{ kind: 'model', tier: 'mid' }` effects, so the model that
    // answers them is `providerForTier('mid')` — a configured mid provider, else the run's
    // own. Pricing them from `this.provider` regardless was M5's last form.
    const pricing = runPricingFor(this.providerForTier('mid'));
    let usageTokens = initialCost.tokens;
    let usageUsd = initialCost.usd;
    let usageCacheRead = initialCost.cacheReadTokens ?? 0;
    let usageCacheWrite = initialCost.cacheWriteTokens ?? 0;
    // True once any call ran on a model this SDK cannot price (M5) — reported usage or not, since
    // a call that reported nothing is spend of unknown size, not a measured $0. Then `usd` is a
    // placeholder for the whole run, whatever the other calls were priced at.
    let unpricedSpend = initialCost.priced === false;
    /**
     * Did any call this run return real evidence about what is IN the footage?
     *
     * The completion report says so when a montage was assembled without any (see
     * `UNEVIDENCED_SHOT_CAVEAT_THRESHOLD`) — the captured run chose nine source spans out of
     * 575 seconds with nothing read about the content, and told the editor its choices came
     * from a footage map it had never asked for.
     */
    let sawContentEvidence = false;
    /**
     * Every settled tool call of the run, in call order, for the completion report's
     * "Not done" block (GOLDEN-C.19 — `reliability/unfinished-work.ts`).
     *
     * Held here rather than in the reducer for the same reason `sawContentEvidence` is: it
     * is an observation the RUNTIME makes about calls it executed, and the pure reducer has
     * neither the tool's name nor a host failure's text.
     */
    const toolAttempts: ToolAttempt[] = [];
    // How many model calls this run actually made — incremented at every call site
    // REGARDLESS of whether the provider reported usage for it. This is what lets the
    // sidebar tell a deterministic recipe (0 calls, honestly free) apart from a run
    // whose provider returned no usage report (calls > 0, cost unknown, and emphatically
    // not "no AI needed"). See `UsageEvent.modelCalls`.
    /* v8 ignore next -- unreachable today: every caller either omits `initialCost` entirely (the default already sets `modelCalls: 0`) or passes it with `modelCalls` explicitly stamped (see `streamAuto`'s edit route), so the `?? 0` never actually fires. */
    let modelCalls = initialCost.modelCalls ?? 0;
    /** Settled accounts of the refreshes sent since the last model call, for the next one to emit. */
    const refreshManifests: ContextManifest[] = [];
    /** Add what one model call (or one failed attempt at it) was billed to the run's spend. */
    const meterSpend = (usage: Usage): void => {
      const cost = costFromUsage(usage, pricing?.primaryTier ?? 'mid', pricing?.prices);
      usageTokens += cost.tokens;
      usageUsd += cost.usd;
      usageCacheRead += cost.cacheRead;
      usageCacheWrite += cost.cacheCreation;
    };
    /** Refreshes sent in the present wait. */
    let refreshCount = 0;
    /** The step whose tools the run is waiting on; names a refresh's manifest. */
    let refreshedStep = 0;
    // Tools and the editor's answer to `ask_user` both run between two model calls of one turn,
    // so this covers both. A resumed run is a new `agentRun` and starts without one.
    const cacheRefresher = self.promptCacheRefresher(
      (request, usage) => {
        const sent = cacheRefreshRequest(request);
        if (sent === undefined) return;
        modelCalls += 1;
        if (pricing === undefined || usage === undefined) unpricedSpend = true;
        if (usage === undefined) return;
        meterSpend(usage);
        refreshCount += 1;
        const provider = self.providerForTier('mid');
        refreshManifests.push(
          withProviderUsage(
            buildRequestManifest({
              requestId: `cache-refresh:${String(refreshedStep)}:${String(refreshCount)}`,
              ...manifestProvider(provider),
              contextWindow: contextWindowFor(input, provider),
              windowSource: capabilitiesFor(provider.name, provider.modelId).source,
              reservedOutputTokens: reservedOutputFor(input, provider),
              request: sent,
            }),
            usage,
          ),
        );
      },
      // Not the awake clock: the provider's cache expires while the computer sleeps.
      { signal: runSignal, timers: controls.timers },
    );
    // The emitter of the handler currently executing; `settle` reads its seq so a mid-run
    // throw continues the run's one-off id sequence exactly where it stopped. Seeded with a
    // zero-seq emitter so the reader is total even before the first handler runs — a throw
    // only originates inside a handler that has already swapped in its own emitter, so this
    // seed is unreachable in practice and matches the old loop's seq-0 fallback.
    let activeEmit = createTurnEmitter(options, 0);
    const seqAtThrow = (): number => activeEmit.seq();

    // One run id for the whole streamed run (plan B5.3), stamped on every per-turn diff
    // (ADR 0056) + the repair diff so a host can collapse the burst into a SINGLE
    // review/undo step. Derived from the run's stable turn id (deterministic — golden
    // snapshots stay stable across runs) rather than a clock/random value.
    const analysisRunId = `run:${options.turnId}`;

    /** A turn result with the fixed fields the reducer ignores for early exits. */
    /**
     * Every `agent_turn` result leaves through here, which is why the host's refusals are
     * attached here and not at the one exit that happens to produce an edit.
     *
     * They are collected at the START of a turn (`reconcileHostVerdicts`) and belong to
     * whatever result that turn produces — including the turn where the model says it is
     * done, which is exactly when the last patch's verdict lands and exactly the result the
     * first version of this fix missed.
     */
    const turnBase = (
      stepIndex: number,
      endSeq: number,
      over: Partial<AgentTurnResult>,
    ): AgentTurnResult => ({
      kind: 'agent_turn',
      stepIndex,
      aborted: false,
      done: false,
      anyToolCancelled: false,
      anyToolFailed: false,
      turnOpCount: 0,
      rejectedOpCount: 0,
      rejectionNotes: [],
      applied: false,
      appliedOps: [],
      describedActions: [],
      signature: '',
      callFacts: [],
      note: '',
      planSteps: [],
      planStepIndex: 0,
      intent: '',
      log: history.lines(),
      endSeq,
      // The run's meter and clock, so the reducer can hold the run to its budget.
      runUsd: usageUsd,
      runElapsedMs: now() - runStartedAt,
      ...(hostRefusals.length > 0 ? { hostRefusals: hostRefusals.splice(0) } : {}),
      ...over,
    });

    /**
     * Wait, once per run and for at most `LATE_REVIEW_WAIT_MS`, for the reviews of this
     * run's edits when the model says it is done, so the last edit's finding can steer.
     *
     * Bounded three ways: the budget timer, the editor's Stop, and the run's wall-clock
     * deadline (both carried by `runSignal`). A run that was stopped does not steer, even if
     * a finding arrived during the wait — the editor ended it. Status `verifying` is what the
     * panel shows while the reply is written and the run checks it (`AiSidebar`).
     *
     * The cuts still being listened to are waited for on the same clock: what is heard there is
     * in WHERE YOU STAND, so words the model has not been told it lost are worth a turn too.
     *
     * @returns True when the model's next turn has something to read that this one did not.
     */
    const awaitLateReviews = async function* (emit: TurnEmitter): AsyncGenerator<AiEvent, boolean> {
      const reviews = controls?.lateReviews;
      if (lateReviewsAwaited || (reviews === undefined && cuts === undefined)) return false;
      lateReviewsAwaited = true;
      if (reviews?.hasPending() || cuts?.busy) yield emit.status('verifying');
      // A second deadline, armed on the wait alone: the same timer-plus-cancel pairing the
      // run's own clock uses, combined with `runSignal` so either end stops it.
      const budget = createRunDeadline(LATE_REVIEW_WAIT_MS, runSignal, timers);
      try {
        const [steered, wordsLost] = await Promise.all([
          reviews?.settle(budget.signal) ?? false,
          cuts?.settle(budget.signal) ?? false,
        ]);
        return (steered || wordsLost) && !runSignal.aborted;
      } finally {
        budget.dispose();
      }
    };

    const stepHandlers: ConductorHandlers = {
      // R3 C4: draft the up-front plan (a read-only model call). The reducer seeds the
      // ledger + emits `plan`/`status('thinking')`; here we emit `status('planning')`
      // and thread the labels into every turn's context.
      draftPlan: async function* (
        _effect: DraftPlanEffect,
        state: ConductorState,
      ): AsyncGenerator<AiEvent, ConductorResult> {
        const emit = createTurnEmitter(state.turnRef, state.seq);
        activeEmit = emit;
        yield emit.status('planning');
        const drafted = await self.generateAgentPlan(input, signal, effectRuntime);
        orchestratorLog.action('agent plan drafted', {
          steps: drafted.steps,
          hasProse: Boolean(drafted.message),
        });
        plan = drafted.steps;
        // The plan's prose (intro line / a clarifying question) is a CHAT message, not a
        // todo row (U2): surface it as its own assistant segment so the checklist stays
        // clean. The numbered steps flow on to the reducer as the ledger labels.
        if (drafted.message) yield emit.assistant(`${emit.assistantId}:plan-note`, drafted.message);
        return { kind: 'draft_plan', labels: [...drafted.steps], endSeq: emit.seq() };
      },

      // R3 C2: continue an interrupted run. The project already holds its edits (ADR 0122), so
      // there is nothing to replay — only the run's own memory to restore.
      resume: async function* (
        _effect: ResumeEffect,
        state: ConductorState,
      ): AsyncGenerator<AiEvent, ConductorResult> {
        const emit = createTurnEmitter(state.turnRef, state.seq);
        activeEmit = emit;
        // onCommand only emits `resume` when a checkpoint is present.
        const checkpoint = agentOptions.resume!;
        history.restore(checkpoint.log);
        // A settled, informational reasoning block keyed to its own node so it doesn't
        // collide with the per-step thinking blocks (no per-run reasoning node anymore).
        yield emit.reasoning(
          [`Resuming after step ${checkpoint.stepsCompleted} — your earlier edits are kept`],
          true,
          'resume',
        );
        return {
          kind: 'resume',
          log: history.lines(),
          stepsCompleted: checkpoint.stepsCompleted,
          endSeq: emit.seq(),
        };
      },

      // P11.3: pause the run and await the creator's approve/cancel decision on a
      // high-blast-radius drafted plan. `controls.planApproval` is the live,
      // non-serialisable resolver a host wires (see `run-controls.ts`); when the
      // reducer gated the plan but no resolver was wired (a bug elsewhere, or a
      // non-UI caller like a test/parity harness), default to `approved` rather than
      // hanging the run forever — never a silent deadlock.
      awaitApproval: async function* (
        effect: AwaitApprovalEffect,
        state: ConductorState,
      ): AsyncGenerator<AiEvent, ConductorResult> {
        const emit = createTurnEmitter(state.turnRef, state.seq);
        activeEmit = emit;
        if (!controls.planApproval) {
          // The reducer gated this plan but no host resolver was wired — degrade
          // honestly and loudly rather than hang the run forever on an unresolvable
          // Promise (never a silent deadlock).
          yield emit.warning(
            'Plan approval was required but no approval handler was wired — continuing automatically.',
          );
          return { kind: 'approval', decision: 'approved', endSeq: emit.seq() };
        }
        const approval = await effectRuntime.run(
          {
            kind: 'user_wait',
            control: {
              effectId: `${options.turnId}:plan-approval`,
              taskId: `${options.turnId}:plan`,
              idempotencyKey: `user_wait:plan:${options.turnId}`,
              resourceClass: 'user',
              timeoutMs: USER_WAIT_TIMEOUT_MS,
              retryClass: 'never',
              sideEffectClass: 'idempotent',
            },
            gateKind: 'plan_approval',
            gateId: `${options.turnId}:plan-approval`,
            payload: effect.planSteps.map((step) => step.label),
          },
          signal,
        );
        /* v8 ignore start -- a `{ kind: 'user_wait', gateKind: 'plan_approval' }` request
           always settles a matching structured outcome (see effect-runtime.ts's
           runStructured); kept as a defensive type-narrowing guard. */
        if (
          approval.kind !== 'structured' ||
          approval.effectKind !== 'user_wait' ||
          (approval.outcome !== 'approved' && approval.outcome !== 'cancelled')
        ) {
          throw new Error('Plan approval effect returned an unexpected decision.');
        }
        /* v8 ignore stop */
        const decision = approval.outcome;
        return { kind: 'approval', decision, endSeq: emit.seq() };
      },

      // One agent turn: stream the model into its own segment, run the turn's tools,
      // flip the ledger step to `running`, assemble+validate the patch. The reducer
      // emits the terminal plan/timeline events + decides stop/continue.
      runTurn: async function* (
        effect: RunTurnEffect,
        state: ConductorState,
      ): AsyncGenerator<AiEvent, ConductorResult> {
        const emit = createTurnEmitter(state.turnRef, state.seq);
        activeEmit = emit;
        const index = effect.stepIndex;

        // Top-of-loop stop (streamAgent's `if (signal.aborted) break`) — now reading the
        // run signal, so an expired deadline stops the loop here too. Which of the two
        // fired decides how the run settles: Stop cancels, the clock running out reports.
        if (runSignal.aborted) {
          return turnBase(
            index,
            emit.seq(),
            deadlineStopped() ? { deadlineExpired: true } : { aborted: true },
          );
        }

        // P11.4 mid-run steering: pop any message the editor queued while this run was
        // in flight and fold it into THIS turn's context — a queued, next-boundary
        // interjection (not an instant mid-step redirect; see `run-controls.ts`).
        const steeringMessage = controls.steering?.take();
        if (steeringMessage) {
          history.steer(steeringMessage);
          // An editor's own words are echoed back verbatim — that IS the receipt, and the
          // steering input clears its "queued" note off this exact text. The review's
          // instruction is not the editor's words: it is an internal prompt carrying request
          // ids and raw measurements, and echoing it printed
          // "edit_audio_0: Audio peak 0.08913551514039704 dBFS exceeds -0.1 dBFS" on screen
          // as product copy. The findings already have their own cards, so this says only
          // that the run is acting on them.
          yield emit.notification(
            steeringMessage.startsWith(REVIEW_STEERING_PREAMBLE)
              ? 'Acting on what the review found in the edits so far.'
              : `Steering applied: "${steeringMessage}"`,
          );
        }

        // The host has had a turn's worth of time (a model call) to rule on the previous
        // turn's patch. Collect the verdict BEFORE this turn reads the project, so a turn
        // is never planned against edits the authority refused.
        await reconcileHostVerdicts();
        // The editor may have changed the project's frame since the last turn — typically
        // because the run asked them to. Read AFTER the verdicts: a refusal rewinds `working`
        // to a copy that predates the change, and this puts the change back on top of it.
        const frameNotice = yield* adoptLiveProjectFrame(emit);
        if (frameNotice) history.note(frameNotice);
        // A router alias is not a model. `openrouter/auto` normalises to the id `auto`,
        // which matches no capability entry: the run assumes a 128k window and withholds
        // `get_frame`, because it cannot know the routed model can see an image. Run
        // `df81d58e` (2026-09-08) shipped a full-frame white caption chip and a
        // letterboxed crop this way — both one frame-grab from obvious — and nothing had
        // told the editor the run was blind by configuration.
        if (!routerAliasWarned && isRouterAlias(self.stepProvider().modelId)) {
          routerAliasWarned = true;
          yield emit.warning(
            `"${self.stepProvider().modelId ?? ''}" is a router alias, not a model id: FramePilot cannot ` +
              'tell which model will answer, so this run assumes a conservative context window ' +
              'and cannot offer get_frame — it has no way to know the model can see an image. ' +
              'For work that has to be looked at (captions, reframes, colour), choose a ' +
              'specific model under the message box.',
          );
        }
        const names = projectNames(working);
        const segmentId = `${emit.assistantId}:seg-${index}`;
        // Pre-request invariants (ADR 0080). A turn that goes out with no objective or
        // no next action leaves the model nothing to continue from, so it re-explores the
        // whole project — the behaviour that reads as "the agent forgot everything".
        // Repair what state already implies; say so plainly when it cannot be repaired,
        // rather than letting the model compensate by starting over.
        /* v8 ignore next -- RunTurnEffect.working is optional on the type (additive, for the legacy loop and older fixtures per its own doc comment), but every REAL run_turn effect dispatched here comes from conductor.ts#runTurnEffect, which always sets working unconditionally — the undefined side is not reachable through the live gateway/conductor path today. */
        // Apply the verdicts just collected to THIS turn's briefing, not only to the fold
        // that follows it. The reducer corrects the ledger when the turn ends — but the
        // prompt is built now, and a briefing that lists a refused edit under
        // "ALREADY APPLIED — do not repeat" tells the model the one thing it still owes is
        // already done. That is a whole wasted turn, on the turn that could have fixed it.
        const briefedWorking =
          effect.working && hostRefusals.length > 0
            ? hostRefusals.reduce(
                (acc, refusal) => recordHostRefusal(acc, refusal.patchId, refusal.reason),
                effect.working,
              )
            : effect.working;
        const invariants = briefedWorking ? ensureContextInvariants(briefedWorking) : undefined;
        if (invariants && invariants.unrecovered.length > 0) {
          yield emit.warning(describeUnrecovered(invariants.unrecovered));
          // Integrity loss is an execution barrier. Do not call the model and do not
          // expose mutating tools while the durable ledger cannot authorize this turn.
          //
          // This note names no next action ON PURPOSE, and it is the one failure in this
          // file that should not (goal.md C; exempted by name in
          // `model-facing-failure.gate.test.ts`). It carries `done: true`, so the model is
          // never called again and never reads it: the reducer files it as the failed plan
          // step's detail, for the editor. There is also no move to name — the run's own
          // objective and committed plan are what could not be recovered, so every tool
          // the model could be pointed at would act on a ledger this turn just refused to
          // trust. The move belongs to the person, and `describeUnrecovered` above is what
          // reaches them.
          return turnBase(index, emit.seq(), {
            done: true,
            unanswered: true,
            note: 'Run paused because its objective or committed plan could not be recovered.',
          });
        }
        /* v8 ignore next -- see the guard above: `effect.working` is always defined on the live path, so `invariants` is always defined too once we reach here, and the `?? effect.working` fallback never runs. */
        const taskMemory = invariants?.state ?? briefedWorking;
        // C2: the turn's assistant text is about to stream, before its tool calls (if
        // any) are even known — `generating` is the specific, honest status for that
        // phase (vs. the generic `editing` the caller set for the whole run).
        yield emit.status('generating');
        /** One attempt at this turn's model call. Re-callable — see the retry below. */
        // Built once per attempt and held, so the manifest can report the TIER account
        // rather than falling back to one row per message (GAP-020).
        const built = () =>
          self.agentMessages(
            // The self-check's "before" (`standingFindings`) is the baseline, so it carries a
            // frame the editor switched to; `working` is passed separately for everything else.
            // The ledger is the run's current one: a run that started on an empty timeline
            // read nothing about its footage until it placed some.
            { ...input, project: baselineProject, ...(ledger === undefined ? {} : { ledger }) },
            working,
            history,
            plan,
            steeringMessage,
            taskMemory,
            agentOptions,
            effect.modelPlan,
            cuts?.heard(),
          );
        cuts?.markShown();
        const streamOnce = async function* (attempt: number, prompt = built()) {
          cacheRefresher?.callStarted();
          for (const manifest of refreshManifests.splice(0)) {
            yield emit.contextUsage({
              usedTokens: effectiveInputTokens(manifest),
              contextWindow: manifest.usage.modelContextLimit,
              estimated: false,
              manifest,
            });
          }
          const request: AiCompletionRequest = {
            messages: prompt.messages,
            // Everything the run has loaded, every turn (ADR 0199).
            tools: self.agentTools('agent', loadedToolDomains),
            reasoningEffort: AGENT_STEP_REASONING_EFFORT,
          };
          // Counted before the call, so one that throws is not reported as no call at all.
          modelCalls += 1;
          if (pricing === undefined) unpricedSpend = true;
          const answer = yield* self.streamAssistant(
            emit,
            request,
            runSignal,
            // Per-step thinking (U3, redesign §12): each step captures the model's
            // reasoning into its OWN node `${turnId}:reasoning:${index}`, so an agent run's
            // thinking blocks stay distinct, ordered, and interleaved with that step's tool
            // cards — never a single per-run accordion that later steps overwrite. A retry
            // gets its own segment id so it cannot overwrite the attempt it replaces.
            {
              kind: 'assistant',
              id: attempt === 0 ? segmentId : `${segmentId}:retry-${String(attempt)}`,
              captureReasoning: true,
              reasoningKey: index,
            },
            effectRuntime,
            {
              tier: 'mid',
              contextWindow: contextWindowFor(input, self.stepProvider()),
              reservedOutputTokens: reservedOutputFor(input, self.stepProvider()),
              explicitOutputCap: input.budget?.maxOutputTokens !== undefined,
              // What the project view actually held, tier by tier — the only way a dropped
              // section reaches the manifest, since a trimmed tier leaves no trace in the
              // payload. See `agentMessages`'s return type.
              assembled: prompt.assembled,
              // The run's durable memory rides with the request so the composer can say
              // "memory intact" while the prompt itself shrinks between turns.
              /* v8 ignore next -- taskMemory is always defined on the live path (see the effect.working guard above), so the empty-object fallback never runs. */
              ...(taskMemory ? { memory: memoryStatusFrom(taskMemory) } : {}),
            },
            // The waiting heartbeat, on the one call that actually went silent for
            // thirty-nine minutes. Same injected timers as the run's deadline — one clock
            // abstraction for the run, not two — and the same `runSignal`, so Stop and the
            // deadline end the beat exactly where they end the call.
            { timers },
            meterSpend,
          );
          // Only a reply with tool calls is followed by a wait and another call.
          if (!answer.aborted && answer.calls.length > 0) {
            refreshedStep = index;
            refreshCount = 0;
            cacheRefresher?.callEnded(request);
          }
          return answer;
        };
        let turn = yield* streamOnce(0);
        // A DROPPED OR CUT-OFF STEP IS NOT AN ANSWER, so retry it here rather than let the
        // run end on it. `ResilientProvider` cannot help: it retries a stream only before
        // the first chunk, and both failures arrive after a 200 — an empty completion, or a
        // reply that stops mid-clause with no tool call. In the captured run the second one
        // ended a three-and-a-half-minute turn on the words "Rebuilding the 30 seconds as a
        // 23-shot", and the first failed a whole run the UI had labelled retryable.
        let unusable = unusableTurnReason(turn, state.cumulativeOps.length, effect.stage);
        for (
          let attempt = 1;
          unusable !== undefined && !turn.aborted && attempt <= MAX_UNUSABLE_TURN_RETRIES;
          attempt += 1
        ) {
          history.note(
            `Step ${index}: ${unusable} model response — retrying (attempt ${attempt}).`,
          );
          // A cut-off reply retried verbatim is cut off again at the same place (both
          // montage baseline failures, plan/system-mission P1.1e). The retry says why the
          // last attempt was unusable and asks for the same work in smaller pieces.
          const retryPrompt = built();
          const retryMessages =
            unusable === 'truncated'
              ? [
                  ...retryPrompt.messages,
                  {
                    role: 'user' as const,
                    content: truncationRetryHint(turn.droppedToolCalls ?? []),
                  },
                ]
              : retryPrompt.messages;
          turn = yield* streamOnce(attempt, { ...retryPrompt, messages: retryMessages });
          unusable = unusableTurnReason(turn, state.cumulativeOps.length, effect.stage);
        }
        if (unusable === 'truncated' && !turn.aborted) {
          // Publishing the fragment would make a cut-off sentence the run's last word.
          //
          // Two shapes, and telling them apart is the whole point of the message. With
          // nothing applied the run genuinely produced no edit. With edits already on the
          // timeline the run STOPPED EARLY holding real work — which used to be reported
          // as an ordinary finish, so a run that was cut off halfway through the plan it
          // had just narrated closed as "completed" with the rest silently abandoned.
          const applied = state.cumulativeOps.length > 0;
          yield emit.warning(
            applied
              ? 'The model ran out of output room mid-reply on every attempt, so this run stopped early. The edits from the earlier steps are kept — ask for the rest in a smaller step.'
              : 'The model ran out of output room mid-reply and asked for no tool call, on every attempt. Nothing was applied. Retry, or ask for a smaller step.',
          );
          return turnBase(index, emit.seq(), {
            done: true,
            unanswered: true,
            note: applied
              ? 'The model response was truncated; the run stopped early with the earlier edits kept.'
              : 'The model response was truncated before it proposed anything.',
          });
        }
        if (turn.aborted) {
          return turnBase(
            index,
            emit.seq(),
            deadlineStopped() ? { deadlineExpired: true } : { aborted: true },
          );
        }

        if (turn.calls.length === 0) {
          // A turn with NEITHER prose NOR a tool call is not a finished run — it is a turn
          // that never happened. The provider had nothing to report (a gateway that fails
          // after 200 headers, a truncated stream, a model that returned an empty
          // completion), and reading that silence as "the model has nothing to add" is how
          // an upstream outage used to reach the creator as "Done — no further edits." on a
          // timeline nothing had touched. Say what actually happened instead: honour work
          // earlier turns already landed, and fail loudly when there is none.
          if (!turn.text.trim()) {
            // The bounded retry above has already been spent, so this is the provider
            // failing repeatedly rather than a single dropped request.
            //
            // Unless it BILLED for the whole reply. A reasoning model handed a small output
            // cap can spend every one of those tokens thinking and emit no visible answer:
            // the wire carries an empty completion, but the cause is a budget, not an
            // outage. Measured against the cap actually SENT, never against the budget's
            // reservation — with no cap on the wire the model stopped for its own reasons
            // and nothing here is entitled to name one.
            const detail = emptyResponseDetail(
              turn.usage,
              outputRoomFor(self.stepProvider(), {
                reservedOutputTokens: reservedOutputFor(input, self.stepProvider()),
                explicitOutputCap: input.budget?.maxOutputTokens !== undefined,
              }),
            );
            // The closure's list, not the reducer's: a refusal collected at the start of this
            // turn has not been folded yet, and work the host refused is not "kept". That turn
            // still returns, because it is what carries the refusal to the editor.
            if (cumulativeOps.length > 0 || hostRefusals.length > 0) {
              const kept =
                cumulativeOps.length > 0 ? ' The edits from earlier steps are kept.' : '';
              history.note(`Step ${index}: empty model response.${kept}`);
              yield emit.warning(`${detail}${kept}`);
              return turnBase(index, emit.seq(), { done: true, unanswered: true, note: detail });
            }
            history.note(`Step ${index}: empty model response — nothing to apply.`);
            // `detail` is already the editor's sentence (it names the cause and the next
            // step), so the failure card keeps it instead of the generic server copy.
            throw new ProviderError(detail, 'server', { editorMessage: detail });
          }
          history.say(index, turn.text);
          yield emit.assistant(segmentId, turn.text);
          // The model has declared itself finished. If nothing in its plan is open, the run is
          // about to verify, so this is the last moment a review of its edits can still change
          // anything: wait for them (bounded, once per run), and a finding buys one turn. That
          // is evidence the model has not seen; nothing else re-opens a finished reply
          // (ADR 0199 — the deterministic checks were in front of it every turn).
          const lateReviewSteering =
            !(effect.modelPlan && nextOpenItem(effect.modelPlan)) &&
            (yield* awaitLateReviews(emit));
          return turnBase(index, emit.seq(), {
            done: true,
            ...(lateReviewSteering ? { lateReviewSteering: true } : {}),
          });
        }

        const intent = turn.calls.map((c) => describeToolCall(c, names)).join(', ');
        if (turn.text.trim()) yield emit.assistant(segmentId, turn.text.trim());
        history.say(index, turn.text);

        const ctx = self.toolContext({
          ...input,
          project: working,
          // The run-scoped snapshot, which is `input.ledger` until the run places
          // footage the snapshot has no rows for (see the refresh below).
          ...(ledger === undefined ? {} : { ledger }),
        });
        // U2: turns map positionally onto the seeded ledger; past it — or with none —
        // each turn appends its own derived step.
        const stepIdx = index - 1 < effect.ledgerLength ? index - 1 : effect.planSteps.length;
        const seeded = effect.planSteps[stepIdx];
        const running: PlanStep = seeded
          ? { ...seeded, status: 'running', detail: intent }
          : { id: `step-${index}`, label: intent, status: 'running' };
        const planSteps: PlanStep[] = seeded
          ? effect.planSteps.map((s, i) => (i === stepIdx ? running : s))
          : [...effect.planSteps, running];
        // Only render a checklist when a plan was actually drafted up front. Unplanned
        // agent runs keep `planSteps` in reducer state (below, for status/threshold logic)
        // but emit NO plan node — otherwise the ledger grows one pinned row per step for
        // the whole run. The step's own reasoning + tool cards are the visible activity.
        //
        // Nor once the MODEL owns the plan (`update_plan`): the checklist is one node per
        // run, so a positional ledger row would overwrite the model's list on screen.
        if (effect.ledgerLength > 0 && effect.modelPlan === undefined) {
          yield emit.plan([...planSteps]);
        }

        // C2: the turn's calls are now known — announce the specific, honest status for
        // what they're about to do before running them (never per-call, just once here).
        yield emit.status(statusForToolCalls(turn.calls));
        // The run's own applied-work counter, read BEFORE this turn's calls run — the
        // signature describes "these calls, asked against this arrangement".
        // A frame change is not an applied edit, so the revision does not move with it; the
        // count does, so an identical edit re-sent after the switch (a reframe for the new
        // shape) is a new edit rather than "already landed".
        const revision = taskMemory?.currentProjectRevision ?? 0;
        const frameStamp = frameChanges > 0 ? `#frame${String(frameChanges)}` : '';
        const signature = turnSignature(turn.calls, revision) + frameStamp;
        /* v8 ignore next 5 -- taskMemory is always defined on the live path (see the effect.working guard above), so the `undefined` side never runs. */
        const decisionId = taskMemory
          ? taskMemory.plan.decisionIds[Math.min(stepIdx, taskMemory.plan.decisionIds.length - 1)]
          : undefined;
        /* v8 ignore next 4 -- unreachable on the live path: by the time any run_turn effect fires, `commitExecutionPlan` has already run (immediately in onCommand for a plain run, or in onDraftPlanResult before the first turn for planFirst), so `plan.id`/decisionId are always set here; the `null` fallback guards a total function, not a live case today. */
        const idempotencyPrefix =
          taskMemory?.plan.id && decisionId
            ? `${taskMemory.runId}:${taskMemory.plan.id}:${decisionId}:${signature}:`
            : null;
        if (
          taskMemory &&
          idempotencyPrefix &&
          taskMemory.operations.some(
            (operation) =>
              operation.status === 'succeeded' &&
              operation.idempotencyKey.startsWith(idempotencyPrefix) &&
              // Only while the timeline is still exactly as that call left it. A mutation's
              // arguments resolve against the CURRENT timeline, so the same call after any
              // other edit is a different edit: re-captioning after a recut has to rebuild
              // the cues for the new cut. The signature leaves the revision out of a
              // mutation (see `turnSignature`), so the revision is checked here, against the
              // run's applied-work counter the row recorded when it landed.
              operation.projectRevisionAfter === taskMemory.currentProjectRevision,
          )
        ) {
          // The same calls re-sent with nothing landed since would only repeat that edit:
          // run `1603cd9c` re-sent the batch of markers it had just placed. This used to
          // settle the run (`done: true`, runs `df81d58e` and `1603cd9c`, 2026-09-08); it
          // answers as an applied no-op does (`AgentTurnResult.satisfied`), and the stall
          // streak decides whether the run is stuck. It used to skip the call whatever had
          // changed since, and told the editor "moving on to what the request still needs"
          // — a promise, repeated under a caption regeneration in run `001be135`.
          const repeatNote =
            'Not run: these exact calls already landed earlier in this run and no edit has ' +
            'landed since, so the timeline already holds their result — running them again ' +
            'would only repeat that edit.';
          history.note(`Step ${index}: repeated an already-applied turn — skipped. ${repeatNote}`);
          yield emit.notification(
            'Not run again: the same edits already landed earlier in this run, and nothing ' +
              'has changed since.',
          );
          return turnBase(index, emit.seq(), {
            satisfied: true,
            note: repeatNote,
            intent: 'Repeated an already-applied turn',
          });
        }
        const {
          turnOps,
          notes,
          turnStatuses,
          satisfied: executedSatisfied,
          askedQuestion: executedAskedQuestion,
          withheldCallCount,
          rejectedOpCount,
          derivedOpCount,
          rejectionNotes,
          rejectedCalls,
          rejectionLabels,
          callEdits,
          callFacts,
          toolAttempts: turnToolAttempts,
          frames,
          cutLooks,
          proposalCards,
          modelPlan: turnModelPlan,
        } = yield* self.executeToolCalls(
          emit,
          turn.calls,
          ctx,
          names,
          effectRuntime,
          evidence,
          history,
          loadedToolDomains,
          controls.askUser,
          runSignal,
          now,
          analysisBudget,
          // What this run has loaded — the surface the model was shown.
          new Set(self.agentTools('agent', loadedToolDomains).map((tool) => tool.name)),
          // The same set with every domain pinned: the names this turn withholds for token
          // economy alone. `admitCall` loads their domain and runs them rather than spending
          // a turn refusing a correct guess.
          new Set(self.agentTools('agent').map((tool) => tool.name)),
          appliedCalls,
          controls.rememberDecision,
          // The run's proven-refusal memory, so a call that settles to a refusal this run
          // has already had is answered with "that cannot work" instead of the same
          // sentence again (see `ConductorState.seenFailureKeys`).
          effect.seenFailureKeys ? new Set(effect.seenFailureKeys) : undefined,
          // The same reviewer picture verification uses; a mask's spot check is one more
          // bounded question to it, never a second reviewer.
          review.visionReview,
          planObjectiveKey,
          effect.modelPlan,
          review.temporalEvidence,
          `${String(revision)}${frameStamp}`,
          placedClips,
        );
        // Some calls survived the stream and some did not. The survivors already ran, so the
        // turn is usable — but the model must be told which of its asks never arrived, or it
        // will read the next turn's timeline as proof that the missing call did nothing and
        // move on without it.
        for (const lost of new Set(turn.droppedToolCalls ?? [])) {
          // The instruction has to close off the WRONG move as well as name the right
          // one — the comment above is the whole reason this note exists, and a model that
          // reads the next turn's timeline as proof the call did nothing moves on without
          // it (goal.md C; `reliability/next-action.ts`).
          const note =
            `"${lost}" was not run: its arguments arrived incomplete and were discarded. ` +
            'Nothing from that call happened. Do not use the timeline as proof it did ' +
            'nothing; call it again on its own.';
          notes.push(note);
        }
        if (
          turnToolAttempts.some(
            (attempt) => attempt.status === 'completed' && CONTENT_EVIDENCE_TOOLS.has(attempt.tool),
          )
        ) {
          sawContentEvidence = true;
        }
        toolAttempts.push(...turnToolAttempts);
        const anyToolFailed = turnStatuses.includes('failed');
        const common = {
          planSteps,
          planStepIndex: stepIdx,
          withheldCallCount,
          intent,
          // The turn's own prose, so the reducer can tell whether four differently-worded
          // turns were the same turn (ADR 0075 §3.5).
          rationale: turn.text,
          signature,
          callFacts,
          ...(cutLooks === undefined ? {} : { cutLooks }),
          rejectedOpCount,
          derivedOpCount,
          rejectionNotes,
          rejectionCalls: rejectedCalls.map((call) => turnSignature([call], revision) + frameStamp),
          rejectionLabels,
          callEdits,
          // E4.1: the turn's real reported usage, so the reducer can measure the
          // output-token delta this turn actually produced (diminishing-returns stop).
          ...(turn.usage ? { usage: turn.usage } : {}),
          // The plan the model wrote this turn, for the reducer to hold the run to.
          ...(turnModelPlan === undefined ? {} : { modelPlan: turnModelPlan }),
        };

        // Stop mid-turn: the interrupted turn is not applied; its step says why.
        if (turnStatuses.includes('cancelled')) {
          history.record({
            step: index,
            notes,
            outcome: 'stopped by the editor mid-turn; none of its edits were applied.',
            pictures: frames,
            edits: { count: turnOps.length, landed: false },
          });
          return turnBase(index, emit.seq(), {
            ...common,
            anyToolCancelled: true,
            anyToolFailed,
            turnOpCount: turnOps.length,
          });
        }

        // Blast-radius bound. It counts what the MODEL composed: operations a tool
        // derived from the project (`ToolSpec.derivedFanOut`) are excluded, because a
        // caption pass whose length is a fact about the transcript is not a runaway turn.
        //
        // The reducer emits the `failed` step + warning — but this branch states the
        // reason itself rather than relying on that. It used to return `...common` alone,
        // so `turnBase`'s `note: ''` default travelled to the reducer as the reason the
        // turn was refused, and the editor was shown a rejection count with three empty
        // strings where the reasons should have been. A veto that cannot say why is worse
        // than no veto: the model reads this note next turn and had nothing to fix.
        if (turnOps.length - derivedOpCount > maxOpsPerTurn) {
          yield* settleProposalCards(emit, proposalCards);
          const overCap =
            `Turn rejected: ${turnOps.length - derivedOpCount} model-composed operations ` +
            `exceeds the per-turn cap of ${maxOpsPerTurn}. Make the change in smaller steps.`;
          history.record({
            step: index,
            notes,
            outcome: overCap,
            pictures: frames,
            edits: { count: turnOps.length, landed: false },
          });
          return turnBase(index, emit.seq(), {
            ...common,
            anyToolFailed,
            note: overCap,
            rejection: overCap,
            rejectionLabel:
              `Too many changes were proposed in one step (${String(turnOps.length - derivedOpCount)}; ` +
              `a step takes up to ${String(maxOpsPerTurn)})`,
            // The cap message names the op count, which changes every attempt.
            rejectionKey: 'over-cap',
            // …and the overage IS the measurement of how far over it still is, so a turn
            // that halves its batch is credited as converging rather than as a repeat.
            rejectionScale: turnOps.length - derivedOpCount - maxOpsPerTurn,
            turnOpCount: turnOps.length,
          });
        }

        const applied = self.applyAgentTurn({
          index,
          rationale: turn.text,
          toolCalls: turn.calls.map((c) => c.name),
          notes,
          turnOps,
          working,
          appliedPatchIds,
          ...(executedSatisfied ? { satisfied: true } : {}),
          ...(executedAskedQuestion ? { askedQuestion: true } : {}),
        });
        // A whole-turn rejection un-settles the cards that proposed it. Not a cosmetic
        // detail: those cards are the editor's only live account of the run, and past-tense
        // green rows for edits that never reached the timeline is the difference between
        // watching a run and being told a story about one.
        //
        // `satisfied` is deliberately excluded — a turn that landed nothing because the
        // timeline already said what it asked for did not fail, and marking it failed is
        // the same lie in the other direction.
        if (applied.rejection !== undefined) yield* settleProposalCards(emit, proposalCards);
        const describedActions: DescribedAction[] = [];
        const workingBefore = working;
        if (applied.applied) {
          working = applied.working;
          cumulativeOps.push(...turnOps);
          // Footage the RUN acquired, which is the only footage whose facts can arrive
          // mid-run (`AgentRunControls.refreshLedger`).
          for (const op of turnOps) {
            if (op.type === 'add_asset') acquiredAssetIds.add(op.asset.id);
          }
          for (const op of turnOps) {
            const d = describeOperation(op, names);
            describedActions.push({ action: d.action, detail: d.detail, refs: d.refs });
          }
          // Per-turn diff (ADR 0056): surface each validated turn's patch the moment it
          // lands so the host commits it mid-run instead of waiting for the whole run.
          // The finalize/settle paths emit NO combined diff — these turn-scoped diffs are
          // the run's only applyable output.
          if (applied.edit) {
            // The step this edit IS the outcome of, so a host can render it as that step's
            // own result rather than a second card restating what the step already says.
            // Taken from the ledger rather than rebuilt from the index, so the two cannot
            // drift apart.
            //
            // Only when a plan was actually DRAFTED. An unplanned run still carries
            // `planSteps` internally for status tracking but never renders a checklist
            // (see conductor.ts's `ledgerLength > 0`), so stamping one here would point the
            // host at a step that does not exist on screen and the receipt would vanish.
            const planStepId = plan && plan.length > 0 ? planSteps[stepIdx]?.id : undefined;
            agentOptions.commitLedger?.reopen(applied.edit.patch.patchId);
            yield emit.diff(applied.edit, undefined, {
              scope: 'turn',
              turnIndex: index,
              runId: analysisRunId,
              ...(planStepId === undefined ? {} : { planStepId }),
            });
            // NOT adjudicated here. The graph buffers events (`kernel/agent-graph.ts`'s
            // queue is a fire-and-forget push), so the host may not have seen this diff yet
            // when the generator resumes — the verdict is collected at the NEXT turn
            // boundary and at finalize instead, by `reconcileHostVerdicts` below.
            unsettledPatches.push({
              patchId: applied.edit.patch.patchId,
              intent: applied.record.note,
              workingBefore,
              opCount: turnOps.length,
              derivedOpCount,
            });
          }
        }
        // VU8 — footage placed mid-run becomes visible to the run.
        //
        // The ledger is read once per `runAiStream` call, which in agent mode is the whole
        // multi-turn run, and the host scopes that read to what the timeline references AT
        // START. So two kinds of footage carry no picture facts for the rest of the run: an
        // asset the agent sources at minute six (measured about ninety seconds later), and —
        // on a run that starts from an empty timeline — every bin asset it places at all.
        // Without them `match_color`, `apply_look` and `add_transitions` decline and rows
        // have no shot words. Re-reading every turn would spend the prompt cache the fixed
        // snapshot exists to protect, so this asks only about placed assets the snapshot has
        // no rows for (see `ledgerRefreshCandidates`), in ONE request, at a turn boundary, at
        // most `MAX_LEDGER_REFRESHES` times. A host with no reader (the browser build) leaves
        // the snapshot exactly as it was.
        if (applied.applied && controls?.refreshLedger && ledgerRefreshes < MAX_LEDGER_REFRESHES) {
          const unmeasured = ledgerRefreshCandidates(
            placedBinAssetIds(working),
            ledger,
            acquiredAssetIds,
            ledgerAskedAssetIds,
          );
          if (unmeasured.length > 0) {
            ledgerRefreshes += 1;
            for (const assetId of unmeasured) ledgerAskedAssetIds.add(assetId);
            const refreshed = await controls.refreshLedger(unmeasured, runSignal);
            if (refreshed) {
              orchestratorLog.action('mid-run ledger refresh', {
                assets: unmeasured.length,
                shots: refreshed.shots.length,
                refreshes: ledgerRefreshes,
              });
              ledger = refreshed;
            }
          }
        }
        // VU7 — pixels verify, they do not plan. Runs only for an apply that landed, only
        // over the cuts THIS patch is answerable for, and strictly after the diff has
        // already been emitted above: the editor has the edit before anything is decoded.
        // Its outcome is folded as facts by the reducer and reaches nothing else — the
        // turn's `applied` flag below is computed without reference to it.
        const pictureVerification = applied.applied
          ? await self.verifyAppliedPicture({
              before: workingBefore,
              after: working,
              ledger,
              patchId: applied.edit?.patch.patchId ?? `step-${String(index)}`,
              review,
              // The same meter the reducer holds the run to. A run at its ceiling still
              // verifies deterministically; it just does not buy image payloads.
              hasBudgetHeadroom: usageUsd < state.config.maxUsd,
              signal: runSignal,
            })
          : undefined;
        // After the picture check, which the engine would otherwise make wait its turn.
        if (applied.applied) cuts?.follow(working, knownPauses(ledger));
        history.record({
          step: index,
          notes,
          ...(applied.outcome === undefined ? {} : { outcome: applied.outcome }),
          pictures: frames,
          edits: { count: turnOps.length, landed: applied.applied },
        });
        return turnBase(index, emit.seq(), {
          ...common,
          anyToolFailed,
          turnOpCount: turnOps.length,
          applied: applied.applied,
          appliedOps: applied.applied ? [...turnOps] : [],
          // Which banked refusals this edit clears (`tool-refusal.ts`). Computed here
          // because the reducer is pure: it has the ops but not the project they landed on,
          // and "did any picture move" is a question about the timeline, not the op types —
          // a `delete_range` on a caption track and one on a video track are the same type.
          ...(applied.applied
            ? {
                pictureArrangementChanged:
                  pictureOccupancySignature(workingBefore.timeline, workingBefore.assets) !==
                  pictureOccupancySignature(working.timeline, working.assets),
              }
            : {}),
          // The timeline the run just made, so the next turn does not have to ask.
          // See `AgentTurnResult.arrangement` and `arrangementLine`.
          ...(applied.applied ? { arrangement: arrangementLine(working) } : {}),
          describedActions,
          note: applied.record.note,
          ...(applied.edit ? { patchId: applied.edit.patch.patchId } : {}),
          ...(applied.rejection === undefined ? {} : { rejection: applied.rejection }),
          ...(applied.rejectionLabel === undefined
            ? {}
            : { rejectionLabel: applied.rejectionLabel }),
          ...(applied.rejectionKey === undefined ? {} : { rejectionKey: applied.rejectionKey }),
          ...(applied.rejectionScale === undefined
            ? {}
            : { rejectionScale: applied.rejectionScale }),
          ...(applied.satisfied === true ? { satisfied: true } : {}),
          ...(applied.heldForAnswer === true ? { heldForAnswer: true } : {}),
          ...(pictureVerification === undefined ? {} : { pictureVerification }),
        });
      },

      // The deterministic self-check, reported by the reducer as notices (ADR 0199).
      runVerify: async function* (
        _effect: RunVerifyEffect,
        state: ConductorState,
      ): AsyncGenerator<AiEvent, ConductorResult> {
        const emit = createTurnEmitter(state.turnRef, state.seq);
        activeEmit = emit;
        // No step follows this, so nothing will read the cached prompt again.
        cacheRefresher?.cancel();
        // The critique re-reads the whole cut (on a long timeline, seconds); the sidebar
        // says "Checking the edit" for this status instead of a silent spinner.
        yield emit.status('verifying');
        // The backstop for the LAST turn's patch, which no later turn boundary will reach.
        // Critiquing a timeline the authoritative project never received would grade the
        // run's private copy and report the verdict as if it were the user's.
        await reconcileHostVerdicts();
        // The last edits may have made cuts nobody has heard yet, and the report says what was.
        const listening = createRunDeadline(LATE_REVIEW_WAIT_MS, runSignal, timers);
        try {
          await cuts?.settle(listening.signal);
        } finally {
          listening.dispose();
        }
        // P4.3: the run's evidence, so the critic reviews with what the run learned rather
        // than with a thinner view than its own planner had.
        const verifyOptions = self.critiqueOptions(
          { ...input, ...(ledger === undefined ? {} : { ledger }) },
          agentOptions,
          cumulativeOps.length > 0,
          evidence,
          cuts?.heard(),
        );
        // The self-check grades what the run CHANGED. A defect the footage already had —
        // measured on the project the run started from, with the same reading — is said as
        // an advisory (`reconcileInheritedFailures`). It REPORTS: no repair pass edits behind
        // the model's back, and no finding re-opens or fails the run (ADR 0199).
        const report = reconcileInheritedFailures(
          critique(baselineProject, verifyOptions),
          critique(working, verifyOptions),
        );
        const named = (status: 'fail' | 'warn'): { label: string; detail: string }[] =>
          report.checks
            .filter((c) => c.status === status)
            .map((c) => ({ label: c.label, detail: c.detail }));
        return {
          kind: 'verify',
          ok: report.ok,
          summary: report.summary,
          failedChecks: named('fail'),
          // Advisory checks reached the editor as a COUNT and nothing else. See
          // `VerifyResult.warnedChecks`.
          warnedChecks: named('warn'),
          ...(hostRefusals.length > 0 ? { hostRefusals: hostRefusals.splice(0) } : {}),
          endSeq: emit.seq(),
        };
      },

      // Terminal artefacts: the completion report (when the run landed edits and wasn't
      // cancelled), then the settled reasoning + status. NO combined diff here — every
      // applied turn already emitted its own `scope:'turn'` diff (ADR 0056); a combined
      // finalize diff would double-apply in hosts that consume per-turn diffs.
      finalize: async function* (
        effect: FinalizeEffect,
        state: ConductorState,
      ): AsyncGenerator<AiEvent, void> {
        const emit = createTurnEmitter(state.turnRef, state.seq);
        cacheRefresher?.cancel();
        // THE BACKSTOP ON EVERY TERMINAL PATH.
        //
        // `reconcileHostVerdicts` otherwise runs only at a turn boundary and in `runVerify`.
        // A cancelled run reaches neither: `kernel/conductor.ts`'s `cancelFinalize` goes
        // straight to `finalize`, bypassing `toVerify`. So a Stop pressed after a refused
        // patch left the last patches' verdicts uncollected, and the completion report
        // below then told the editor about work the project never received — the exact
        // failure the ledger exists to prevent, surviving on the one path that skipped it.
        //
        // Idempotent: `unsettledPatches` is spliced empty by each call, so the normal
        // post-verify path reaches this with nothing outstanding and it costs nothing.
        const refusalsBefore = hostRefusals.length;
        await reconcileHostVerdicts();
        const refusedAtTheEnd = hostRefusals.length > refusalsBefore;
        // `effect.ops` was snapshotted by the reducer BEFORE those verdicts existed, so it
        // still counts the refused patches. `cumulativeOps` is this closure's mirror and HAS
        // been rewound by the reconcile above, which makes it the only honest account of
        // what the project actually holds. Used only when a refusal landed here, so every
        // other run keeps the reducer's list byte-for-byte.
        const reportedOps = refusedAtTheEnd ? cumulativeOps : effect.ops;
        // C1: the run's real, combined cost (classifier + every turn + any repair pass) —
        // emitted once at the terminal boundary, mirroring `streamRecipe`/
        // the single terminal `emit.usage(...)` contract every route shares.
        yield emit.usage({
          tokens: usageTokens,
          usd: usageUsd,
          modelCalls,
          priced: !unpricedSpend,
          cacheReadTokens: usageCacheRead,
          cacheWriteTokens: usageCacheWrite,
        });
        // Say the refusal out loud. The per-turn path emits these as warnings through the
        // reducer (`onTurnResult`); a run that ends here has no turn left to carry them, and
        // silence is how "your edit was refused" becomes "your edit was applied".
        for (const refusal of hostRefusals.slice(refusalsBefore)) {
          yield emit.warning(`Couldn’t apply “${refusal.intent}” — ${refusal.reason}`);
        }
        // A cancelled run still gets a receipt when it applied something. Stopping a run
        // does not un-apply its edits — run e30c1fe9 left 38 operations in the project and
        // said nothing about any of them, because this gate treated "cancelled" as "there
        // is nothing to report". The last word the editor got was a perceptual warning
        // about frames, over a timeline they had no summary of.
        // A FAILED run that applied something gets the receipt too. The edits are on the
        // timeline whether or not verification passed; withholding the list left the
        // editor with a bare "failed" over a project that had changed under them.
        if (reportedOps.length > 0) {
          yield emit.assistant(
            emit.assistantId,
            agentCompletionReport({
              ops: reportedOps,
              names: projectNames(working),
              // Caption tracks fold: a restyle is one edit to a person and two hundred
              // operations to the engine (`operationLines`).
              captionTrackIds: new Set(
                working.timeline.tracks
                  .filter((track) => track.type === 'caption')
                  .map((track) => track.id),
              ),
              captionClipTracks: new Map(
                working.timeline.tracks
                  .filter((track) => track.type === 'caption')
                  .flatMap((track) => track.clips.map((clip) => [clip.id, track.id] as const)),
              ),
              steps: Math.max(effect.appliedTurns, 1),
              rejectedOpCount: effect.rejectedOpCount,
              rejectionReasons: effect.rejectionReasons,
              contentEvidence: sawContentEvidence,
              // What the run announced and never delivered, and what it never got working.
              // Both are free: the plan ledger and the settled tool cards already exist.
              planSteps: effect.planSteps,
              ...(effect.modelPlan ? { modelPlan: effect.modelPlan } : {}),
              neverSucceeded: neverSucceededTools(toolAttempts),
              ...(effect.cancelled ? { cancelled: true } : {}),
              ...(effect.failed && !effect.cancelled ? { failed: true } : {}),
            }),
          );
        }
        // No run-level reasoning settle here: each step settled its OWN reasoning node
        // (per-step ids), so there is no shared per-run node left spinning.
        yield emit.status(effect.cancelled ? 'cancelled' : effect.failed ? 'failed' : 'completed');
        deadline.dispose();
        finishEffects();
      },
    };

    /**
     * The deadline's landing pad.
     *
     * A model call or host tool that the deadline aborts does not RETURN a turn result — it
     * THROWS, out of `streamAssistant` and out of the handler, and the graph settles a
     * throw as an error card plus a terminal `failed`. That is how run `369e8c82` reported
     * `failed` with nine committed patches it never mentioned, and re-arming the clock
     * without catching here would have reproduced it 39 minutes earlier.
     *
     * So: catch, and only when the run's own clock is what stopped it (a real provider
     * failure, and the editor's Stop, both still settle exactly as before). The synthetic
     * result folds nothing — the interrupted turn applied nothing — and carries the flag
     * that routes it through the ordinary budget stop instead of the cancel path. Seeded at
     * `seqAtThrow()`, the seq the throwing handler had reached, so the run's event ids stay
     * continuous.
     */
    const handlers: ConductorHandlers = {
      ...stepHandlers,
      runTurn: async function* (effect, state) {
        try {
          return yield* stepHandlers.runTurn(effect, state);
        } catch (error) {
          if (!deadlineStopped()) throw error;
          return turnBase(effect.stepIndex, seqAtThrow(), { deadlineExpired: true });
        }
      },
    };

    // `agentOptions` is always an object here (streamAgent defaults it to `{}`), and
    // `onCommand` reads `command.agentOptions ?? {}`, so passing `{}` ≡ omitting it.
    const command: Command = {
      kind: 'submit_turn',
      mode: 'agent',
      input,
      stream: options,
      agentOptions,
    };

    // Reproduce the old loop's catch/finally: a provider call threw mid-run. An abort
    // that raced a non-streaming call (the up-front plan / repair `complete()`) is the
    // user's cancellation, not a failure — no error card, terminal `cancelled`. Any
    // other throw surfaces an error card and settles `failed`. Partial work is
    // already represented by the per-turn diffs emitted before the throw (ADR 0056) —
    // no trailing combined diff. Seeded at `seqAtThrow()` so ids continue the sequence.
    //
    // Whether the card offers a retry comes from the error itself when it knows.
    // `ProviderError.retryable` is derived once at classification time so that
    // "downstream code never re-guesses it" — and this was downstream code
    // re-guessing it, hardcoding `true` for everything. A captured run ended on
    // `openrouter API error 403: Key limit exceeded (total limit)` — a quota wall
    // classified `auth`, permanent by construction — and was still presented as
    // retryable, inviting the editor to re-run a request that could not succeed
    // until they changed something outside the app. An unrecognised throw keeps the
    // optimistic default: without a classification, offering the retry is kinder
    // than refusing one that might have worked.
    //
    // The headline itself comes from `plainRunFailure` (GOLDEN-F.5): the same
    // classification that decides retryability also decides which sentence the
    // editor reads, so the card never shows a raw wire message.
    // `function*` expressions do not inherit `this`, so the provider name is captured here.
    const providerName = this.stepProvider().name;
    const settle = async function* (error: unknown): AsyncGenerator<AiEvent> {
      const emit = createTurnEmitter(options, seqAtThrow());
      const aborted = options.signal?.aborted ?? false;
      if (!aborted) {
        // The card the editor reads is a sentence naming the next action; the raw
        // provider text moves into `detail` so nothing is lost for a bug report.
        const plain = plainRunFailure(error, providerName);
        yield emit.error(plain.message, { detail: plain.detail, retryable: plain.retryable });
      }
      // C1: a run that threw mid-flight can still have spent real tokens (the classifier,
      // completed turns, a repair call) — settle honestly with whatever cost accrued
      // before the throw, same as `finalize`'s normal-exit emission.
      yield emit.usage({
        tokens: usageTokens,
        usd: usageUsd,
        modelCalls,
        priced: !unpricedSpend,
        cacheReadTokens: usageCacheRead,
        cacheWriteTokens: usageCacheWrite,
      });
      // Per-step reasoning nodes each settled themselves (streamAssistant's abort-safe
      // settle) — no shared per-run node to close here.
      yield emit.status(aborted ? 'cancelled' : 'failed');
      deadline.dispose();
      finishEffects();
    };

    return {
      command,
      // Every event of the run is said in the editor's voice, whoever drives the handlers.
      handlers: { ...handlers, present: (event) => voice.event(event) },
      settle,
      dispose: () => {
        cacheRefresher?.cancel();
        deadline.dispose();
        releaseClock();
        if (ownsVoice) self.voices.delete(voiceKey);
      },
    };
  }

  /**
   * The Conductor execution handlers for one agent run — the parity harness's seam
   * onto {@link agentRun}. {@link streamAgent} itself uses `agentRun` directly so it
   * also gets the run's {@link Command} and the throw-settling generator.
   *
   * `dispose` comes with them because a run compiled here arms the same wall-clock
   * deadline `streamAgent`'s does (that is the point of a parity seam — it must exercise
   * what the real path runs), and this seam has no `finally` of its own to clear it. The
   * caller owns the run, so the caller owns the timer: drive the handlers, then dispose.
   */
  public agentConductorHandlers(
    input: ContextInput,
    options: StreamOptions,
    agentOptions: AgentOptions = {},
    controls: AgentRunControls = {},
  ): { handlers: ConductorHandlers; dispose: () => void } {
    const { handlers, dispose } = this.agentRun(input, options, agentOptions, controls);
    return { handlers, dispose };
  }
}

/** A call that proposed operations: its card may still have to settle again as `failed`. */
interface ProposalCard {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

/**
 * Re-settle the cards of the calls that proposed a rejected turn's operations as `failed`.
 *
 * A tool card is settled when its own call returns, which is necessarily BEFORE the turn
 * gate runs — the card is what makes a streaming run watchable, and deferring every card
 * until after the gate would leave the editor staring at nothing for the length of a turn.
 * The consequence is that a turn the gate rejects leaves behind a wall of green checkmarks
 * for work that never landed. In run `ea8e46ec` that was sixty-one "Added clip Video 1 ·
 * 0s–0.5s" rows, in the past tense, six times over, for a timeline that ended with no
 * picture on it at all.
 *
 * `reduceEvents` upserts tool cards by id, carrying the original start time and result
 * popup forward, so a second settle updates the card in place rather than adding a row.
 */
function* settleProposalCards(
  emit: ReturnType<typeof createTurnEmitter>,
  cards: readonly ProposalCard[],
): Generator<AiEvent> {
  for (const card of cards) {
    yield emit.toolCall(card.id, card.name, 'failed', {
      input: recordedToolInput('failed', card.arguments),
    });
  }
}

/**
 * The refusal for a call that names an asset this project does not hold.
 *
 * ONE function for two paths, because they used to disagree. A withheld call (stage rule,
 * recovery turn) is refused here in process; an ADMITTED call went to the host and came
 * back "Analysis failed (404): Asset 'X' not found" — a host failure, unkeyed by the rule
 * that host work is never keyed. Same invented id, keyed on one path and not the other, so
 * a run could be refused it forever on the admitted path. Asset existence is a pure
 * function of the project and the argument — the verdict the rule DOES allow to be keyed —
 * so it is decided before dispatch, identically, and remembered.
 *
 * Keyed on the ID, not the sentence: the sentence lists the bin, and the bin grows every
 * time the run downloads something, which is exactly what makes the same wrong id look like
 * a new wall (see `music-placement.ts#musicDuckRefusalKey` for the same trap, closed).
 */
function unknownAssetRefusal(
  callName: string,
  assetId: string,
  project: Project,
): AgentCallOutcome {
  const known = project.assets.map((asset) => asset.id);
  const shown = known.slice(0, 12).join(', ');
  const more = known.length > 12 ? `, and ${String(known.length - 12)} more` : '';
  const note =
    `No asset "${assetId}" is in this project. Known asset ids: ${shown}${more}. ` +
    'A search_stock / search_music result is a catalogue entry, not an asset, until ' +
    'add_stock / add_music downloads it — do that first, then use the asset id it returns.';
  return {
    ops: [],
    note,
    summary: `Refused "${callName}" — no asset "${assetId}" in this project`,
    status: 'failed',
    data: note,
    deterministicFailure: true,
    failureKeyText: `unknown_asset:${assetId}`,
  };
}

/**
 * The outcome for a call this turn does not offer.
 *
 * Nothing narrows an agent turn any more (ADR 0199), so a call lands here only when the tool
 * does not exist, the call names an asset the project does not hold, or the tool cannot run
 * in this host (no route for it here, or it needs a model that can see images). Each gets
 * the true reason, as a failure — never "not available on this turn", which used to send a
 * model back a turn later to call the same thing again.
 */
function withheldCallOutcome(
  call: ToolCall,
  /** The working copy, so a call naming a missing asset is refused for THAT reason. */
  project?: Project,
): AgentCallOutcome {
  // A name the registry has never heard of is not "withheld" — it is not a tool. Settled as
  // a failure with data, so `deterministicFailureKey` banks it and the run is told once.
  if (!getTool(call.name)) {
    const note = unknownToolNote(call.name);
    return {
      ops: [],
      note,
      summary: `Refused unknown tool "${call.name}"`,
      status: 'failed',
      data: note,
      deterministicFailure: true,
    };
  }
  // THE MOST SPECIFIC TRUE REASON WINS: run `137d8fd0` called `describe_footage` on five
  // asset ids it had constructed from catalogue results never downloaded, and a generic
  // refusal hid that its ids were invented.
  const namedAsset = (call.arguments as { assetId?: unknown } | undefined)?.assetId;
  if (
    project &&
    typeof namedAsset === 'string' &&
    namedAsset.trim() !== '' &&
    !project.assets.some((asset) => asset.id === namedAsset)
  ) {
    return unknownAssetRefusal(call.name, namedAsset, project);
  }
  const note =
    `"${call.name}" cannot run in this editor session — this host has no route for it, or ` +
    'it needs a model that can see images. Use another tool for the same result, or tell ' +
    'the editor what you could not do.';
  return {
    ops: [],
    note,
    summary: `${call.name} is not available in this session`,
    status: 'failed',
    data: note,
    deterministicFailure: true,
  };
}

/**
 * A host-measured masking call, settled: measurement → editor-core commands → validated patch.
 *
 * Everything that can throw here is a pure verdict over the working copy and the measurement
 * (the compiler's rejection codes, the geometry-provenance check, the validator), so a failure
 * is KEYED as deterministic for the reason `track_subject_automatically`'s is: without a key
 * the refusal could be re-earned every turn, and each repeat re-runs a pack worker over the
 * media. `rejectedOpCount: 1` because the throw comes out of the op builder — one refused call
 * is one thing the run could not do.
 *
 * The result's `data` is the deterministic review report (AM3.1): the pack's flagged ranges,
 * the track's residual and the validator verdict, plus the one visual spot check where those
 * numbers could not decide (AM3.2). It never says "verified" — the Inspector's review list is
 * the only place that word is earned (plan 11 rule 3).
 */
async function maskingOutcomeFromMeasurement(
  call: ToolCall,
  outcome: HostToolOutcome,
  ctx: ToolContext,
  spotCheck: MaskSpotCheckControls | undefined,
  signal: AbortSignal | undefined,
): Promise<AgentCallOutcome> {
  const reason = MASKING_PATCH_REASON[call.name] ?? call.name;
  try {
    const edit = maskingOpsFromMeasurement(call.name, call.arguments, outcome.data, ctx);
    assertMaskGeometrySourced(edit.operations);
    const probe = assembleEdit(ctx.project, edit.operations, reason, 'agent');
    if (!probe.validation.valid) {
      return hostBackedValidatorRejection(call.name, probe.validation.issues, edit.operations);
    }
    const masked = applyProjectPatch(ctx.project, probe.patch);
    const looked = await maskSpotCheckFor(edit, masked, spotCheck, signal);
    if (looked?.verdict === 'no') {
      // NOT deterministic: a judge's opinion, which a more specific target can change. The
      // mask never reaches the timeline — "remove the mask" by never applying it.
      const note =
        `Rejected "${call.name}" — a spot check of the result says the masked region is not the ` +
        `${edit.target?.label ?? 'target'} (${looked.reason}). Nothing was applied. Call ` +
        'find_mask_targets again with a more specific description, or ask the editor which ' +
        'one they mean; do not apply the same candidate again.';
      return { ops: [], note, summary: note, status: 'failed', data: note, rejectedOpCount: 1 };
    }
    // `unsure`: the mask stands, and the frames nobody could vouch for go on its review list.
    const unsureRanges =
      looked?.verdict === 'unsure' ? framesToSourceRanges(masked, edit.clipId, looked.frames) : [];
    const reviewOps = flagMaskForReviewOps(masked, edit.clipId, edit.maskId, unsureRanges);
    const operations = [...edit.operations, ...reviewOps];
    const final =
      reviewOps.length === 0 ? probe : assembleEdit(ctx.project, operations, reason, 'agent');
    if (!final.validation.valid) {
      return hostBackedValidatorRejection(call.name, final.validation.issues, operations);
    }
    const needsReview = [...edit.needsReview, ...unsureRanges];
    const report: MaskReviewReport = {
      maskId: edit.maskId,
      needsReview,
      flaggedCount: needsReview.length,
      ...(edit.trackConfidence === undefined ? {} : { trackConfidence: edit.trackConfidence }),
      ...(edit.frames === undefined ? {} : { frames: edit.frames }),
      validator: {
        valid: true,
        issues: final.validation.issues.map((issue) => issue.message),
      },
      // `no` returned above: a mask the look rejected was never applied.
      ...(looked === undefined
        ? {}
        : { spotCheck: { verdict: looked.verdict, reason: looked.reason, frames: looked.frames } }),
    };
    // An edit that made no mask (`reframe_to_subject`) says what it did instead of a review.
    const project = reviewOps.length === 0 ? masked : applyProjectPatch(ctx.project, final.patch);
    const note =
      (edit.result?.note ?? `${outcome.summary} ${maskReviewSentence(report)}`) +
      gradeNote(operations, ctx.project, project);
    return {
      ops: operations,
      note,
      summary: outcome.summary,
      status: 'completed',
      project,
      data: edit.result?.data ?? {
        kind: 'mask_review',
        tool: call.name,
        clipId: edit.clipId,
        ...report,
      },
    };
  } catch (cause) {
    if (cause instanceof UnusableMaskingPayloadError) {
      const note = unusableHostPayload(call.name);
      return { ops: [], note, summary: note, status: 'failed', data: outcome.data };
    }
    const why = cause instanceof Error ? cause.message : String(cause);
    const note = `Rejected "${call.name}" — ${why}`;
    return {
      ops: [],
      note,
      summary: note,
      status: 'failed',
      data: why,
      deterministicFailure: true,
      rejectedOpCount: 1,
    };
  }
}

/** The one look, only where the numbers left the question open (AM3.2). */
async function maskSpotCheckFor(
  edit: MaskingMeasuredEdit,
  masked: Project,
  controls: MaskSpotCheckControls | undefined,
  signal: AbortSignal | undefined,
): Promise<MaskSpotCheckResult | undefined> {
  if (edit.target === undefined) return undefined;
  const warranted = spotCheckIsWarranted({
    flaggedCount: edit.needsReview.length,
    editorChose: edit.target.editorChose,
    ...(edit.target.candidateScore === undefined
      ? {}
      : { candidateScore: edit.target.candidateScore }),
  });
  if (!warranted) return undefined;
  return await spotCheckMask({
    project: masked,
    clipId: edit.clipId,
    maskId: edit.maskId,
    label: edit.target.label,
    purpose: edit.target.purpose,
    flagged: edit.needsReview,
    ...(controls === undefined ? {} : { controls }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** Patch reasons for the host-measured masking tools, in the editor's words. */
const MASKING_PATCH_REASON: Readonly<Record<string, string>> = {
  create_mask: 'Create mask',
  remove_background: 'Remove background',
  track_mask: 'Track mask',
  create_shape_mask: 'Create shape mask',
  reframe_to_subject: 'Reframe to follow the subject',
};

/**
 * `load_tools` names every domain in its description. When this host cannot offer some tools
 * (a kill switch, a surface with no pack workers), the index is rebuilt so it never invites a
 * call that pins nothing. With nothing unroutable the descriptors are returned untouched.
 */
function withDomainIndexFor<T extends { readonly name: string; readonly description: string }>(
  unroutable: ReadonlySet<string>,
  descriptors: T[],
): T[] {
  if (unroutable.size === 0) return descriptors;
  const index = domainIndexFor(unroutable);
  if (index === DOMAIN_INDEX) return descriptors;
  return descriptors.map((descriptor) =>
    descriptor.name === 'load_tools'
      ? { ...descriptor, description: descriptor.description.replace(DOMAIN_INDEX, index) }
      : descriptor,
  );
}

/** Everything the editor has written in this conversation, the current request included. */
function editorWords(input: Pick<ContextInput, 'userPrompt' | 'history'>): string {
  const earlier = (input.history ?? [])
    .filter((message) => message.role === 'user')
    .map((message) => message.content);
  return [...earlier, input.userPrompt].join('\n');
}

/**
 * The outcome for a HOST-BACKED tool whose built operations the validator refused.
 *
 * Five branches ran this probe after a host returned a usable payload — `transcribe`,
 * `remove_silences`, `add_music`, `add_stock` and `track_subject_automatically` — and not
 * one of them set {@link AgentCallOutcome.deterministicFailure}, while the generic mutate
 * path's byte-identical branch always has. So the same rejection could be re-earned every
 * turn for the length of the run, which is run `369e8c82`'s loop with a host in front of
 * it. The probe itself is as deterministic as the generic one: `assembleEdit` reads only
 * the working copy and the operations, so the same operations against the same project are
 * refused the same way every time.
 *
 * THE COLLISION HAZARD, resolved rather than skipped. These operations are built from a
 * DOWNLOADED payload, so two different assets can produce one validator sentence and share
 * one key — and refusing a second asset because a first one failed is the mistake ADR 0166
 * is the standing lesson about. It cannot happen here. The key is computed only once a
 * call has SETTLED, and only a `failed` outcome ever yields one, so the second asset is
 * fetched and validated in full and a payload that VALIDATES lands with no key to match
 * against. The most a collision can do is replace the prose of a call that had already
 * failed — with the sentence of a call that failed for the identical stated reason, since
 * the validator names the clip ids, track ids and times it objected to and `failureCause`
 * strips only the operation locator. The remedy transfers because it is the same remedy.
 *
 * `rejectedOpCount` IS the trace, and without it the run lied about itself. These five
 * return `ops: []` with the operations they lost carried nowhere, so the turn reported zero
 * operations, `lostOpsPerCall` saw nothing, no `failed` ledger row was written, and a run
 * that lost everything to one of them closed with "this run reviewed the footage but never
 * made a change" — true of the timeline, false about the run, and the class of dishonest
 * report goal.md's release gate names outright. It is the same defect `b7f1fd3` closed for
 * the declared host refusal, and the same route out: the count reaches the conductor's
 * `lostOpsPerCall`, which files the turn as a `failed` operation whose `failureReason` is
 * this note — so the validator's sentence reaches the state briefing's "FAILED — fix the
 * cause" section and the closing empty-/partial-run notice, instead of ageing out of the
 * context window with the tool result the way run `369e8c82`'s remedy did.
 *
 * The count is the REAL one, not the refusal path's `1`. A refusal is reached before any
 * operation is built; these five have already built theirs and lose every one — three for a
 * music bed (`add_asset`, `add_layer`, `add_clip`, four with a duck), one `ripple_delete`
 * per silence cut, one per compiled tracking operation. `emptyRunMessage` and
 * `agentCompletionReport` both say "N proposed change(s)", so a hardcoded `1` in front of a
 * fifty-cut silence pass would be its own small dishonesty. The unit is the one the generic
 * mutate path's byte-identical branch already uses (`rejectedOpCount: ops.length`), so an
 * operation lost behind a host and one lost in process are counted the same way.
 *
 * The OPERATIONS are taken rather than a number so a call site cannot report a count that
 * does not belong to the list the probe actually refused.
 *
 * @param callName - The tool being refused — the note the model reads and the key's prefix.
 * @param issues - The probe's validation issues; only errors are quoted.
 * @param refusedOps - The operations the probe refused; their count is what the run lost.
 * @returns A failed outcome the run can remember for the rest of its life.
 */
function hostBackedValidatorRejection(
  callName: string,
  issues: readonly ValidationIssue[],
  refusedOps: readonly AnyOperation[],
): AgentCallOutcome {
  const problems = issues
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.message)
    .join('; ');
  const note = `Rejected "${callName}" — ${problems}`;
  return {
    ops: [],
    note,
    summary: note,
    status: 'failed',
    data: problems,
    deterministicFailure: true,
    rejectedOpCount: refusedOps.length,
  };
}

/**
 * The run-memory key for a refusal the run can PROVE will repeat, or `undefined`.
 *
 * `name:error`, because the error is the identity and the arguments are not. In run
 * `7d159862` `caption_the_edit` was refused four times with the byte-identical sentence
 * `add_caption_layer.end must be greater than start.`; three of those attempts shared one
 * set of arguments and the fourth varied both `preset` and `maxWordsPerCue`. An args-keyed
 * guard would have let that one through — and it was the third of the four, so the loop
 * would have run on regardless.
 *
 * Only a {@link AgentCallOutcome.deterministicFailure} yields a key: a host or transport
 * failure is transient by nature, and a permanent block on one would refuse work that the
 * next attempt would have completed. A host outcome earns the flag in exactly one way —
 * by DECLARING a {@link HostToolOutcome.refusalCause}, which asserts a policy verdict read
 * off the project rather than work that failed. Nothing else about a host outcome, however
 * byte-identical it repeats, is ever keyed.
 */
function deterministicFailureKey(
  callName: string,
  outcome: Pick<
    AgentCallOutcome,
    'status' | 'data' | 'deterministicFailure' | 'refusalCause' | 'failureKeyText'
  >,
): string | undefined {
  if (outcome.status !== 'failed' || outcome.deterministicFailure !== true) return undefined;
  // The error text is the key's whole discriminating power; without it every failure of a
  // tool would collapse to one key and the guard would block the tool outright. Tested
  // before the cause branch as well, because a key promises the caller a sentence to
  // hand back (`repeatedFailureOutcome`), and a refusal always has one.
  if (typeof outcome.data !== 'string' || outcome.data.trim() === '') return undefined;
  // A POLICY refusal that named its rule is keyed on the RULE. Its sentence is written to
  // be acted on, so it carries the asset, the times and the conflicting clip — and in run
  // `369e8c82` that made four refusals of one rule into four keys. Nothing matched, and
  // the model, nudging 4.48–6s to 4.2–6s to 4.2–6.2s, spent fifteen minutes discovering
  // the same "no" three more times. Prose-stripping cannot rescue that the way it rescues
  // a validator locator: here the varying parts are the whole body of the sentence.
  if (outcome.refusalCause !== undefined) return `${callName}:${outcome.refusalCause}`;
  // An explicit key beats the sentence, for refusals whose remedy names things that move
  // with the project (see `AgentCallOutcome.failureKeyText`).
  if (typeof outcome.failureKeyText === 'string' && outcome.failureKeyText.trim() !== '') {
    return `${callName}:${outcome.failureKeyText}`;
  }
  return `${callName}:${failureCause(outcome.data)}`;
}

/**
 * The operation LOCATOR `describeValidationIssue` prefixes onto a rejection: which
 * operation of how many, and what it was.
 *
 * Two shapes, because the locator drops the identity when the message already opens with
 * the operation type: `op 12 of 63: ` and `op 1 of 1 (trim_clip, 0s–8s): `.
 */
const OPERATION_LOCATOR = /(^|; )op \d+ of \d+(?: \([^)]*?\))?: /g;

/**
 * A rejection with its operation locator removed — WHY it was refused, without WHERE.
 *
 * The locator is the right thing to show the author and the wrong thing to key run memory
 * on. `caption_the_edit` proposes one operation per cue, so `maxWordsPerCue: 4` and
 * `maxWordsPerCue: 5` produce different cue counts and the identical defect is reported at
 * `op 12 of 63` and `op 9 of 48`. Keyed on the decorated string those read as two unrelated
 * failures — which is precisely the attempt this guard exists to catch, since in run
 * `7d159862` the third of four attempts was the one that varied its arguments.
 *
 * Nothing semantic is stripped. Every value the validator named — clip ids, track ids, the
 * offending times — lives in the message body and survives, so a different defect is still
 * a different key.
 */
function failureCause(error: string): string {
  return error.replace(OPERATION_LOCATOR, '$1');
}

/**
 * The outcome for a call the run has already been refused for the same CAUSE.
 *
 * It used to say "with exactly this error", and while the key was the error text that was
 * literally true. It no longer is: a policy refusal keys on its rule
 * ({@link deterministicFailureKey}), so run `369e8c82`'s second attempt — a different
 * asset at different times against a different clip — reaches here with a sentence the run
 * has never seen, matched to a rule it has.
 *
 * Settled as `failed`, NOT `warning` — the same trap `withheldCallOutcome`'s unknown-tool
 * branch documents. `callAnswered` treats a warning as an answer, so a warning here would
 * credit the turn with progress and bank the call's novelty key, which is to say the guard
 * against spinning would reset the guards against spinning.
 *
 * The REMEDY has to survive, and that is the whole reason `error` is quoted in full rather
 * than summarized. This note REPLACES the refusal the model would otherwise have read, and
 * the picture-over-picture sentence is where "split at the in/out and place it on the same
 * track" lives. Dropping it would turn a helpful refusal into a dead end — worse than the
 * loop it is closing.
 */
function repeatedFailureOutcome(call: ToolCall, error: string): AgentCallOutcome {
  const note =
    `"${call.name}" already failed this run for this same reason: ${error} ` +
    'The arguments changed and the answer did not, so nudging them again will not help. ' +
    'Do what that reason names instead, use a different tool, or move on to the next ' +
    'part of the request.';
  return {
    ops: [],
    note,
    summary: `Refused repeat of "${call.name}" — it already failed this run`,
    status: 'failed',
    // The ORIGINAL error, not the wrapper prose. This outcome carries no `refusalCause`,
    // so a policy repeat banks its own text key beside the rule key that caught it —
    // harmless bookkeeping, since the rule key is what every further attempt matches on.
    data: error,
    deterministicFailure: true,
  };
}

/** How many "Not done" lines the report prints before collapsing the rest into a count. */
const NOT_DONE_MAX_LINES = 6;

/** How many Skipped lines the report prints before collapsing the rest into a count. */
const SKIPPED_MAX_LINES = 6;

/**
 * The Skipped card: the changes the run proposed that were not applied, and why.
 *
 * It stays in every report that has one (maintainer, 2026-10-04: "skipped card could be
 * there, don't gate that, that is needed") — what changed is what it says. It used to
 * quote the refusals as the MODEL was given them, so the editor read a tool name, a clip
 * id, two parameter names and an instruction to restyle "only with a value different from
 * what it has" (desktop run `b1bfc5b9`). Each line is now what was attempted and why it
 * did not happen, in editing words (`editor-reason.ts`), said once with a count when the
 * same thing was refused repeatedly.
 */
function skippedBlock(rejectedOpCount: number, rejectionReasons: readonly string[]): string {
  if (rejectedOpCount <= 0) return '';
  const head = `**Skipped:** ${String(rejectedOpCount)} proposed change${rejectedOpCount === 1 ? '' : 's'} did not go through`;
  const lines = tallied(rejectionReasons.filter((reason) => reason.trim() !== ''));
  if (lines.length === 0) return `\n\n${head}.`;
  const shown = lines.slice(0, SKIPPED_MAX_LINES).map((line) => `- ${line}`);
  const more = lines.length - SKIPPED_MAX_LINES;
  if (more > 0) shown.push(`- …and ${String(more)} more`);
  return `\n\n${head}:\n${shown.join('\n')}`;
}

/**
 * What the run set out to do and did not do (GOLDEN-C.19).
 *
 * WHY: the report's other blocks only account for work that reached the validator. Run
 * `137d8fd0` applied 416 edits against a seven-part brief and closed without a word about
 * the two parts that never landed at all — captioning, refused eleven times, and
 * `professional_audio`, which failed all ten times it was called. "Applied 416 edits" is
 * true and, on its own, misleading.
 *
 * Empty when there is nothing to say, so an ordinary clean run is unchanged.
 */
function notDoneBlock(
  planSteps: readonly PlanStep[],
  neverSucceeded: readonly NeverSucceededTool[],
  modelPlan: readonly ModelPlanItem[] = [],
): string {
  const lines: string[] = [];
  // The model's own plan first, in its own words: it is the account of the request the
  // editor watched being worked through. An item left open is unfinished work, stated as
  // such; a blocked one carries the reason the model gave for why no tool could do it.
  for (const item of modelPlan) {
    if (item.status === 'done') continue;
    const label = planItemLabel(item);
    lines.push(
      item.status === 'blocked'
        ? `- ${label} — blocked${item.note ? `: ${item.note}` : ''}`
        : `- ${label} — not done`,
    );
  }
  for (const step of planSteps) {
    if (step.status === 'completed') continue;
    lines.push(`- ${step.label} — ${step.status}`);
  }
  for (const { tool, reason } of neverSucceeded) {
    const label = describeToolCall({ name: tool, arguments: {} });
    // The reason is a tool result written for the model. The editor gets its first
    // statement, with the wrapper and the remedy taken off (`editor-reason.ts`).
    const why = whyNotApplied(reason);
    lines.push(`- ${label} — never succeeded${why === '' ? '' : `: ${why}`}`);
  }
  if (lines.length === 0) return '';
  const shown = lines.slice(0, NOT_DONE_MAX_LINES);
  const more = lines.length - NOT_DONE_MAX_LINES;
  if (more > 0) shown.push(`- …and ${more} more`);
  return `\n\n**Not done:**\n${shown.join('\n')}`;
}

/**
 * The applied operations as lines an editor can read, and how many CHANGES they are.
 *
 * ## Why an operation is not an edit
 *
 * A caption restyle tears the cue range down and rebuilds it, so `set_track_caption_style`
 * on a 200-cue track is 200 operations to the engine and one edit to a person. Run
 * `29eee2df` restyled ONE track and reported:
 *
 *     **Applied 435 edits** in 4 steps
 *     - Deleted range Caption 1 · 47.8s–49.467s (×2)
 *     - Deleted range Caption 1 · 46.667s–47.367s (×3)
 *     …and 194 more
 *
 * Nothing in that tells the editor what happened. So every operation on a CAPTION track
 * folds into one line per track — the cue count kept, because "how many cues" is the part
 * a person might check — and the headline counts folded changes, with the operation total
 * beside it for anyone who wants it.
 *
 * Only caption tracks fold. A run that trims eleven clips did eleven things, and rolling
 * those up would hide work rather than summarise it.
 *
 * @param ops - The applied operations, in order.
 * @param names - Label resolver, so a track reads as "Caption 1".
 * @param captionTrackIds - The project's caption tracks; empty ⇒ nothing folds.
 * @returns Rendered lines (before truncation) and the change count for the headline.
 */
/** Caption operations that change only how cues look, never what they say or when. */
const CAPTION_STYLE_OPS: ReadonlySet<string> = new Set([
  'set_caption_style',
  'set_track_caption_style',
]);

function operationLines(
  ops: readonly AnyOperation[],
  names: ReturnType<typeof projectNames> | undefined,
  captionTrackIds: ReadonlySet<string>,
  captionClipTracks: ReadonlyMap<string, string> = new Map(),
): { readonly lines: readonly string[]; readonly changeCount: number } {
  const counts = new Map<string, number>();
  /** Operations per caption track, in first-seen order, and whether all only restyled. */
  const captionOps = new Map<string, { count: number; styleOnly: boolean }>();
  // A cue's own operations name its CLIP, not its track: `set_caption_cue` and a per-cue
  // `set_caption_style`. They fell through as one raw row each — "Set caption cue
  // caption_layer_captions_67 (×3)" nine times over in run fb90e58d's receipt, and
  // "Styled captions caption_layer_captions_6300" twenty-eight times in 0e12b96e. A cue
  // created in this same run is resolved through the `add_caption_layer` that made it.
  const cueTrack = new Map(captionClipTracks);
  for (const op of ops) {
    const { trackId, clipId } = op as { trackId?: unknown; clipId?: unknown };
    if (typeof trackId === 'string' && typeof clipId === 'string' && captionTrackIds.has(trackId)) {
      cueTrack.set(clipId, trackId);
    }
  }
  for (const op of ops) {
    const { trackId, clipId } = op as { trackId?: unknown; clipId?: unknown };
    const captionTrack =
      typeof trackId === 'string'
        ? captionTrackIds.has(trackId)
          ? trackId
          : undefined
        : typeof clipId === 'string'
          ? cueTrack.get(clipId)
          : undefined;
    if (captionTrack !== undefined) {
      const seen = captionOps.get(captionTrack) ?? { count: 0, styleOnly: true };
      captionOps.set(captionTrack, {
        count: seen.count + 1,
        styleOnly: seen.styleOnly && CAPTION_STYLE_OPS.has(op.type),
      });
      continue;
    }
    const line = operationLine(op, names);
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const lines: string[] = [];
  for (const [trackId, { count, styleOnly }] of captionOps) {
    const label = names?.track(trackId) ?? trackId;
    const edits = `${String(count)} caption edit${count === 1 ? '' : 's'}`;
    lines.push(
      styleOnly
        ? `- Restyled the captions on ${label} · ${edits}`
        : `- Rewrote the captions on ${label} · ${edits}`,
    );
  }
  for (const [line, count] of counts) {
    lines.push(`- ${line}${count > 1 ? ` (×${count})` : ''}`);
  }
  return { lines, changeCount: captionOps.size + counts.size };
}

/** Markdown completion report closing an agent run that applied edits (U3). Exported for tests. */
export function agentCompletionReport(args: {
  ops: readonly AnyOperation[];
  names?: ReturnType<typeof projectNames>;
  steps: number;
  rejectedOpCount: number;
  rejectionReasons: readonly string[];
  /**
   * Whether any call this run made returned real evidence about what is IN the footage
   * (see `CONTENT_EVIDENCE_TOOLS`). Absent ⇒ treated as evidence gathered, so callers that
   * do not track it are unchanged.
   */
  contentEvidence?: boolean;
  /**
   * True when the editor stopped the run. The edits still landed and still need
   * accounting for; only the claim that the work is finished changes.
   */
  cancelled?: boolean;
  /**
   * True when the run settled `failed` after applying these edits (verification did not
   * pass). The list is the same receipt; the head stops claiming the work is done.
   */
  failed?: boolean;
  /**
   * The run's drafted plan as it finished. Every step that is not `completed` is a thing
   * the run announced and did not deliver (GOLDEN-C.19). Empty/absent for a run that
   * drafted no plan — see `FinalizeEffect.planSteps` for why an unplanned run's derived
   * steps are NOT this.
   */
  planSteps?: readonly PlanStep[];
  /**
   * The plan the MODEL wrote with `update_plan`, as the run ended. Every item that is not
   * `done` is listed under "Not done" in the model's own words — an open item as unfinished,
   * a blocked one with the reason it gave. When present it replaces {@link planSteps}: the
   * model owns the plan, so a drafted ledger it superseded is not a second account.
   */
  modelPlan?: readonly ModelPlanItem[];
  /** Tools the run called, failed, and never got an answer out of. See `neverSucceededTools`. */
  neverSucceeded?: readonly NeverSucceededTool[];
  /**
   * The project's caption tracks, so a rebuilt cue range reads as one edit rather than
   * two hundred (see {@link operationLines}). Absent ⇒ nothing folds.
   */
  captionTrackIds?: ReadonlySet<string>;
  /**
   * Which caption track each existing cue sits on, so an operation that names only the cue
   * (`set_caption_cue`, a per-cue `set_caption_style`) folds into its track's line.
   */
  captionClipTracks?: ReadonlyMap<string, string>;
}): string {
  const maxLines = 10;
  // Collapse lines that render identically, and fold a caption track's rebuild into one
  // line (see `operationLines`). Only the RENDERED line is compared, so two edits that
  // differ in any way the editor can see still get their own row; this hides repetition
  // and internal churn, never distinct work.
  const summarised = operationLines(
    args.ops,
    args.names,
    args.captionTrackIds ?? new Set(),
    args.captionClipTracks,
  );
  const lines = [...summarised.lines.slice(0, maxLines)];
  const more = summarised.lines.length - maxLines;
  if (more > 0) lines.push(`- …and ${more} more`);
  // The COUNT the editor is told is the count of changes, with the operation total beside
  // it when the two differ — "435 edits" for one caption restyle is arithmetic, not a
  // summary.
  const changes = summarised.changeCount;
  const opsNote = changes === args.ops.length ? '' : ` (${String(args.ops.length)} operations)`;
  const applied = `**Applied ${String(changes)} edit${changes === 1 ? '' : 's'}**${opsNote} in ${args.steps} step${args.steps === 1 ? '' : 's'}`;
  const head = args.cancelled
    ? `${applied} before you stopped the run — they are on your timeline and can be undone.`
    : args.failed
      ? `${applied}, but the run did not finish cleanly — see the error above. They are on your timeline and can be undone.`
      : // Present tense, no "proposed": the edits are on the timeline by the time this
        // renders (edits apply as they land; the receipt card already says "Edited").
        `${applied} — on your timeline now; each one can be undone.`;
  const skipped = skippedBlock(args.rejectedOpCount, args.rejectionReasons);
  // After "Skipped" (work that was attempted and refused) and before the caveats: what was
  // never delivered at all. A cancelled run keeps it — that is the run that needs it most.
  const notDone = notDoneBlock(
    args.modelPlan ? [] : (args.planSteps ?? []),
    args.neverSucceeded ?? [],
    args.modelPlan ?? [],
  );
  // An honest receipt for a montage chosen blind. The captured run picked nine spans out of
  // 575 seconds having read nothing about the content, and told the editor the choices came
  // from a footage map it never asked for. The edit still stands — the editor may well have
  // wanted exactly this — but they should know what it was based on.
  const placedShots = args.ops.filter((op) => op.type === 'add_clip').length;
  const unevidenced =
    args.contentEvidence === false && placedShots >= UNEVIDENCED_SHOT_CAVEAT_THRESHOLD
      ? `\n\nHeads up: these ${String(placedShots)} shots were chosen from timings alone — nothing was read about what is actually in the footage. Ask for a footage map, or for specific moments, if you want the selection grounded in content.`
      : '';
  return `${head}\n\n${lines.join('\n')}${skipped}${notDone}${unevidenced}`;
}

/** Render a {@link CritiqueReport} as a compact human-readable block. */
function formatReport(report: CritiqueReport): string {
  const lines = report.checks.map((c) => `[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`);
  return [report.summary, ...lines].join('\n');
}
