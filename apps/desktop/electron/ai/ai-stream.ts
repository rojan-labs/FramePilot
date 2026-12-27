/**
 * Main-process streaming AI run (Phase 11 M3, ADR 0033).
 *
 * `runAiStream` is the pure core: given an {@link Orchestrator}, a validated
 * request, an `onEvent` sink, and an `AbortSignal`, it drives the right
 * `Orchestrator.stream*` and forwards each {@link AiEvent}. {@link AiStreamHub}
 * owns the per-run lifecycle (unguessable ids, **sender-scoped** abort,
 * destroy-cleanup, a max-run timeout). Both are free of `electron` so they are
 * unit-testable with the offline mock provider; `main.ts` only adapts `WebContents`.
 *
 * SECURITY (M3 gate, hardened after review):
 * - The `AbortSignal` threads to the provider's `stream()` (→ the upstream `fetch`
 *   reader), so an abort cancels the network call. No event is forwarded after abort.
 * - Run ids are `randomUUID()` (unguessable) and abort is **scoped to the sender that
 *   started the run**, so one renderer/window cannot cancel another's stream.
 * - The renderer-supplied request is validated (mode + string fields; `project` is
 *   re-parsed against the Zod schema) before it reaches the orchestrator.
 * - Runs are bounded by a timeout and aborted when their `webContents` is destroyed,
 *   so a closed window never leaks a running fetch.
 * - Only `AiEvent`s cross the bridge; the API key stays in main.
 */
import type {
  AiStreamPinnedEntity,
  AiStreamReferenceFile,
  AiStreamReferenceProfile,
} from '@framepilot/shared-types';
import { randomUUID } from 'node:crypto';
import {
  assertEditorInteractionReferences,
  type AgentOptions,
  type AgentRunControls,
  type EffectRuntimeObserver,
  type EditorRunControls,
  type EditorRunStageEvent,
  type AiEvent,
  type AiMessage,
  type AskUserAnswer,
  type AskUserGate,
  type ContextInput,
  type LedgerSnapshot,
  type StreamOptions,
  type TargetPlatform,
  type TemporalEvidenceAcquirer,
  type VisionRunReviewControls,
  Orchestrator,
  PROVIDER_NAMES,
  createAskUserGate,
  parseModelPlan,
  parseModelPlanRecords,
  parseWorkingState,
  ReferenceProfileSchema,
} from '@framepilot/ai-sdk';
import { type Project, parseProject } from '@framepilot/timeline-schema';
import type { PatchCommitLedger, ProjectFrame, ReferenceProfile } from '@framepilot/ai-sdk';
import { MAX_REFERENCES_PER_TURN, createLogger } from '@framepilot/shared-types';
import type {
  AiProviderName,
  AiStreamAgentOptions,
  AiStreamResumeCheckpoint,
  AiStreamEventMessage,
  AiStreamHistoryMessage,
  AiStreamInteractionContext,
  AiStreamMode,
  AiStreamRequest,
  AiStreamSelection,
  AiStreamUserMemory,
} from '../ipc/contract.js';
import { prepareAiEventForTransport } from './ai-event-transport.js';
import {
  loadReferenceImages,
  storeToolImages,
  type ReferenceStillLoader,
  type ToolImageSaver,
} from './run-media.js';

export {
  MAX_TOOL_RESULT_TRANSPORT_CHARS,
  prepareAiEventForTransport,
} from './ai-event-transport.js';

const log = createLogger('desktop:ai-stream');

const STREAM_MODES: readonly AiStreamMode[] = ['auto', 'chat', 'plan', 'edit', 'agent'];
// Sourced from the ai-sdk's own PROVIDER_NAMES rather than hand-duplicated here — a
// renamed/added/removed provider now fails typecheck on this assignment instead of
// silently drifting between the two independently-maintained lists.
const PROVIDERS: readonly AiProviderName[] = PROVIDER_NAMES;
const HISTORY_ROLES: ReadonlySet<string> = new Set(['user', 'assistant', 'system', 'tool']);
const TARGET_PLATFORMS: ReadonlySet<string> = new Set([
  'reels',
  'tiktok',
  'shorts',
  'linkedin',
  'x',
]);
/** Hard cap on history turns accepted over the bridge (the SDK bounds again to 8). */
const MAX_HISTORY = 50;
const MAX_INTERACTION_IDS = 100;
const MAX_INTERACTION_ID_LENGTH = 256;
/** A finite, non-negative number (rejects NaN/Infinity/negative from untrusted input). */
function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Validate the optional conversation history from an untrusted renderer request.
 * Drops anything malformed rather than throwing, so one bad entry can't fail a run;
 * caps the count (the SDK bounds the window again). Returns `undefined` when absent.
 */
export function parseHistory(value: unknown): AiStreamHistoryMessage[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('Invalid AI stream "history".');
  const out: AiStreamHistoryMessage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const role = record['role'];
    const content = record['content'];
    if (typeof role === 'string' && HISTORY_ROLES.has(role) && typeof content === 'string') {
      out.push({ role: role as AiStreamHistoryMessage['role'], content });
    }
    if (out.length >= MAX_HISTORY) break;
  }
  return out;
}

/** Validate the optional selection range (finite, non-negative, start ≤ end). */
export function parseSelection(value: unknown): AiStreamSelection | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('Invalid AI stream "selection".');
  const record = value as Record<string, unknown>;
  const { start, end } = record;
  if (!isFiniteNonNegative(start) || !isFiniteNonNegative(end) || start > end) {
    throw new Error('Invalid AI stream "selection".');
  }
  return { start, end };
}

function parseInteractionIds(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_INTERACTION_IDS) {
    throw new Error(`Invalid AI stream interaction ${label}.`);
  }
  const ids = value.map((id) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_INTERACTION_ID_LENGTH) {
      throw new Error(`Invalid AI stream interaction ${label}.`);
    }
    return id;
  });
  return [...new Set(ids)];
}

/** Validate the live editor snapshot crossing the untrusted renderer boundary. */
export function parseInteraction(value: unknown): AiStreamInteractionContext | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('Invalid AI stream "interaction".');
  const record = value as Record<string, unknown>;
  if (record['schemaVersion'] !== 2) throw new Error('Unsupported AI interaction context version.');
  const projectRevision = record['projectRevision'];
  const timelineRevision = record['timelineRevision'];
  const sequenceId = record['sequenceId'];
  if (
    !Number.isSafeInteger(projectRevision) ||
    (projectRevision as number) < 0 ||
    !Number.isSafeInteger(timelineRevision) ||
    (timelineRevision as number) < 0 ||
    typeof sequenceId !== 'string' ||
    sequenceId.length === 0 ||
    sequenceId.length > MAX_INTERACTION_ID_LENGTH
  ) {
    throw new Error('Invalid AI stream "interaction" authority.');
  }
  const playhead = record['playhead'];
  if (!playhead || typeof playhead !== 'object') {
    throw new Error('Invalid AI stream interaction playhead.');
  }
  const playheadRecord = playhead as Record<string, unknown>;
  if (
    !isFiniteNonNegative(playheadRecord['seconds']) ||
    !Number.isSafeInteger(playheadRecord['frame']) ||
    (playheadRecord['frame'] as number) < 0
  ) {
    throw new Error('Invalid AI stream interaction playhead.');
  }
  const selection = record['selection'];
  if (!selection || typeof selection !== 'object') {
    throw new Error('Invalid AI stream interaction selection.');
  }
  const selectionRecord = selection as Record<string, unknown>;
  const clipIds = parseInteractionIds(selectionRecord['clipIds'], 'clipIds');
  const trackIds = parseInteractionIds(selectionRecord['trackIds'], 'trackIds');
  const effectLayerIds = parseInteractionIds(
    selectionRecord['effectLayerIds'] ?? [],
    'effectLayerIds',
  );
  const keyframeValue = selectionRecord['keyframes'] ?? [];
  if (!Array.isArray(keyframeValue) || keyframeValue.length > MAX_INTERACTION_IDS) {
    throw new Error('Invalid AI stream interaction keyframes.');
  }
  const keyframes = keyframeValue.map((value) => {
    if (!value || typeof value !== 'object') {
      throw new Error('Invalid AI stream interaction keyframes.');
    }
    const keyframe = value as Record<string, unknown>;
    if (
      typeof keyframe['clipId'] !== 'string' ||
      keyframe['clipId'].length === 0 ||
      keyframe['clipId'].length > MAX_INTERACTION_ID_LENGTH ||
      typeof keyframe['property'] !== 'string' ||
      keyframe['property'].length === 0 ||
      keyframe['property'].length > MAX_INTERACTION_ID_LENGTH ||
      !isFiniteNonNegative(keyframe['time'])
    ) {
      throw new Error('Invalid AI stream interaction keyframes.');
    }
    return {
      clipId: keyframe['clipId'],
      property: keyframe['property'],
      time: keyframe['time'],
    };
  });
  const primaryClipId = selectionRecord['primaryClipId'];
  if (
    primaryClipId !== undefined &&
    (typeof primaryClipId !== 'string' || !clipIds.includes(primaryClipId))
  ) {
    throw new Error('Invalid AI stream interaction primaryClipId.');
  }
  const timeRange = parseSelection(selectionRecord['timeRange']);
  const visibleTimelineRange = parseSelection(record['visibleTimelineRange']);
  const sourceMonitorValue = record['sourceMonitor'];
  let sourceMonitor: AiStreamInteractionContext['sourceMonitor'];
  if (sourceMonitorValue !== undefined) {
    if (!sourceMonitorValue || typeof sourceMonitorValue !== 'object') {
      throw new Error('Invalid AI stream interaction sourceMonitor.');
    }
    const monitor = sourceMonitorValue as Record<string, unknown>;
    const assetId = monitor['assetId'];
    const monitorRate = monitor['rate'];
    const monitorPlayhead = monitor['playhead'];
    if (
      typeof assetId !== 'string' ||
      assetId.length === 0 ||
      assetId.length > MAX_INTERACTION_ID_LENGTH ||
      !monitorRate ||
      typeof monitorRate !== 'object' ||
      !monitorPlayhead ||
      typeof monitorPlayhead !== 'object'
    ) {
      throw new Error('Invalid AI stream interaction sourceMonitor.');
    }
    const monitorRateRecord = monitorRate as Record<string, unknown>;
    if (
      !Number.isSafeInteger(monitorRateRecord['numerator']) ||
      (monitorRateRecord['numerator'] as number) <= 0 ||
      !Number.isSafeInteger(monitorRateRecord['denominator']) ||
      (monitorRateRecord['denominator'] as number) <= 0
    ) {
      throw new Error('Invalid AI stream interaction sourceMonitor.');
    }
    const monitorPlayheadRecord = monitorPlayhead as Record<string, unknown>;
    if (
      !isFiniteNonNegative(monitorPlayheadRecord['seconds']) ||
      !Number.isSafeInteger(monitorPlayheadRecord['frame']) ||
      (monitorPlayheadRecord['frame'] as number) < 0
    ) {
      throw new Error('Invalid AI stream interaction sourceMonitor.');
    }
    const markedRange = monitor['markedRange'];
    if (
      markedRange !== undefined &&
      (!markedRange ||
        typeof markedRange !== 'object' ||
        !Number.isSafeInteger((markedRange as Record<string, unknown>)['startFrame']) ||
        !Number.isSafeInteger((markedRange as Record<string, unknown>)['endFrame']) ||
        ((markedRange as Record<string, unknown>)['startFrame'] as number) < 0 ||
        ((markedRange as Record<string, unknown>)['endFrame'] as number) <=
          ((markedRange as Record<string, unknown>)['startFrame'] as number))
    ) {
      throw new Error('Invalid AI stream interaction sourceMonitor.');
    }
    sourceMonitor = {
      assetId,
      rate: {
        numerator: monitorRateRecord['numerator'] as number,
        denominator: monitorRateRecord['denominator'] as number,
      },
      playhead: {
        seconds: monitorPlayheadRecord['seconds'] as number,
        frame: monitorPlayheadRecord['frame'] as number,
      },
      ...(markedRange
        ? {
            markedRange: {
              startFrame: (markedRange as Record<string, unknown>)['startFrame'] as number,
              endFrame: (markedRange as Record<string, unknown>)['endFrame'] as number,
            },
          }
        : {}),
    };
  }
  return {
    schemaVersion: 2,
    projectRevision: projectRevision as number,
    timelineRevision: timelineRevision as number,
    sequenceId,
    playhead: {
      seconds: playheadRecord['seconds'] as number,
      frame: playheadRecord['frame'] as number,
    },
    selection: {
      ...(primaryClipId === undefined ? {} : { primaryClipId }),
      clipIds,
      trackIds,
      effectLayerIds,
      keyframes,
      ...(timeRange ? { timeRange } : {}),
    },
    ...(visibleTimelineRange ? { visibleTimelineRange } : {}),
    ...(sourceMonitor ? { sourceMonitor } : {}),
  };
}

/**
 * Bounds on a resumed run's history. Above what a run writes, because its first lines are what
 * the run said first; the prompt has its own budget (ADR 0213).
 */
const MAX_RESUME_LOG_LINES = 5_000;
const MAX_RESUME_LOG_LINE_LENGTH = 20_000;

/**
 * Validate an interrupted run's checkpoint. The task memory and plan go through the SDK's own
 * readers, so one that cannot be read is dropped and the run re-orients. Operations are never
 * accepted here: the project already holds the run's edits.
 */
function parseResumeCheckpoint(value: unknown): AiStreamResumeCheckpoint | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid AI stream agentOptions.resume.');
  }
  const { log: lines, stepsCompleted, working, modelPlan } = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(stepsCompleted) ||
    (stepsCompleted as number) < 0 ||
    !Array.isArray(lines) ||
    !lines.every((line) => typeof line === 'string')
  ) {
    throw new Error('Invalid AI stream agentOptions.resume.');
  }
  const parsedWorking = parseWorkingState(working);
  const parsedPlan = parseModelPlan(modelPlan);
  return {
    stepsCompleted: stepsCompleted as number,
    log: lines
      .slice(-MAX_RESUME_LOG_LINES)
      .map((line: string) => line.slice(0, MAX_RESUME_LOG_LINE_LENGTH)),
    ...(parsedWorking === null ? {} : { working: parsedWorking }),
    ...(parsedPlan === undefined ? {} : { modelPlan: parsedPlan }),
  };
}

/**
 * Validate the optional agent options. Numeric caps must be finite non-negative;
 * `targetPlatform` is allowlist-checked; `priorPlans` keeps only well-formed plan records;
 * unknown fields are ignored. Returns `undefined` when absent so the loop keeps its defaults.
 */
export function parseAgentOptions(value: unknown): AiStreamAgentOptions | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('Invalid AI stream "agentOptions".');
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of [
    'maxSteps',
    'maxOpsPerTurn',
    'maxOpsPerRun',
    'maxUsd',
    'maxMinutes',
    'durationTargetSeconds',
  ] as const) {
    const n = record[key];
    if (n !== undefined) {
      if (!isFiniteNonNegative(n)) throw new Error(`Invalid AI stream agentOptions.${key}.`);
      out[key] = n;
    }
  }
  for (const key of ['autoRepair', 'planFirst'] as const) {
    const b = record[key];
    if (b !== undefined) {
      if (typeof b !== 'boolean') throw new Error(`Invalid AI stream agentOptions.${key}.`);
      out[key] = b;
    }
  }
  const platform = record['targetPlatform'];
  if (platform !== undefined) {
    if (typeof platform !== 'string' || !TARGET_PLATFORMS.has(platform)) {
      throw new Error('Invalid AI stream agentOptions.targetPlatform.');
    }
    out['targetPlatform'] = platform;
  }
  // Earlier runs' plans (AL5): validated item by item with the SDK's own reader and bounded
  // in count, so a malformed entry costs a continuation its carried plan, never the run.
  const priorPlans = parseModelPlanRecords(record['priorPlans']);
  if (priorPlans.length > 0) out['priorPlans'] = priorPlans;
  const resume = parseResumeCheckpoint(record['resume']);
  if (resume !== undefined) out['resume'] = resume;
  return out as AiStreamAgentOptions;
}

/** Max length of a free-text preference (defends against an oversized untrusted string). */
const MAX_PREFERENCE_LEN = 200;
/** Max favourite export platforms accepted over the bridge. */
const MAX_EXPORT_PLATFORMS = 20;

/** A trimmed, length-bounded string, or undefined when absent/empty/non-string. */
function boundedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed.slice(0, MAX_PREFERENCE_LEN);
}

/**
 * Validate the optional user-memory scope from an untrusted renderer request (K6.1).
 * Every free-text field is trimmed + length-capped; `favoriteExportPlatforms` keeps only
 * non-empty strings, bounded in count. Drops malformed input rather than throwing (one bad
 * field must not fail a run). Returns `undefined` when nothing usable is present.
 */
/**
 * Reference profiles are produced by this host (`framepilot:references:analyze`), but a
 * renderer could send anything; validate with the SDK schema so the context builder only
 * ever sees a profile the analyzer could have made. Invalid → the request is refused.
 */
function parseReferences(value: unknown): readonly AiStreamReferenceProfile[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('Invalid AI stream "references".');
  if (value.length > MAX_REFERENCES_PER_TURN) {
    throw new Error(`Too many references: at most ${String(MAX_REFERENCES_PER_TURN)} per turn.`);
  }
  const parsed = ReferenceProfileSchema.array().safeParse(value);
  if (!parsed.success) throw new Error('Invalid AI stream "references".');
  return parsed.data as readonly AiStreamReferenceProfile[];
}

/** Bounds on a reference file entry — an id is a short token, a path a relative path. */
const MAX_REFERENCE_ID_LENGTH = 128;
const MAX_REFERENCE_PATH_LENGTH = 1024;

/**
 * Where each reference's file is (EQ18). Malformed ⇒ the request is refused, like a
 * malformed profile. An entry for a reference the request does not list is dropped: the
 * picture of a reference the editor removed must not reach the model. The path itself is
 * NOT trusted here — the loader resolves it inside the projects root, and the engine
 * sandboxes it again.
 */
function parseReferenceFiles(
  value: unknown,
  references: readonly AiStreamReferenceProfile[] | undefined,
): readonly AiStreamReferenceFile[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_REFERENCES_PER_TURN) {
    throw new Error('Invalid AI stream "referenceFiles".');
  }
  const listed = new Set((references ?? []).map((reference) => reference.id));
  const files: AiStreamReferenceFile[] = [];
  for (const entry of value) {
    const record = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<
      string,
      unknown
    >;
    const { id, path } = record;
    if (
      typeof id !== 'string' ||
      id === '' ||
      id.length > MAX_REFERENCE_ID_LENGTH ||
      typeof path !== 'string' ||
      path === '' ||
      path.length > MAX_REFERENCE_PATH_LENGTH
    ) {
      throw new Error('Invalid AI stream "referenceFiles".');
    }
    if (listed.has(id)) files.push({ id, path });
  }
  return files;
}

/** The wire profiles, re-validated into the SDK type at the context boundary. */
function toReferenceProfiles(
  value: readonly AiStreamReferenceProfile[],
): readonly ReferenceProfile[] {
  return ReferenceProfileSchema.array().parse(value);
}

const MAX_PINNED_PER_TURN = 32;
const PINNED_KINDS: ReadonlySet<string> = new Set(['clip', 'asset']);

/**
 * Pinned entities come from the composer's "@" picker; the renderer names ids and
 * labels, and the context builder only ever prints them, so structural validation is
 * the whole contract (P2.4 host parity — the browser session sends the same shape).
 */
function parsePinned(value: unknown): readonly AiStreamPinnedEntity[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('Invalid AI stream "pinned".');
  if (value.length > MAX_PINNED_PER_TURN) {
    throw new Error(`Too many pinned entities: at most ${String(MAX_PINNED_PER_TURN)} per turn.`);
  }
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid AI stream "pinned".');
    const { kind, id, label } = entry as Record<string, unknown>;
    if (typeof kind !== 'string' || !PINNED_KINDS.has(kind)) {
      throw new Error('Invalid AI stream "pinned".');
    }
    if (typeof id !== 'string' || id === '' || typeof label !== 'string') {
      throw new Error('Invalid AI stream "pinned".');
    }
    return { kind: kind as AiStreamPinnedEntity['kind'], id, label };
  });
}

function parseVariations(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error('Invalid AI stream "variations".');
  return value;
}

export function parseUserMemory(value: unknown): AiStreamUserMemory | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('Invalid AI stream "userMemory".');
  const record = value as Record<string, unknown>;
  const out: {
    targetAudience?: string;
    brandStyle?: string;
    captionStyle?: string;
    preferredPacing?: string;
    favoriteExportPlatforms?: string[];
  } = {};
  for (const key of ['targetAudience', 'brandStyle', 'captionStyle', 'preferredPacing'] as const) {
    const parsed = boundedString(record[key]);
    if (parsed !== undefined) out[key] = parsed;
  }
  const platforms = record['favoriteExportPlatforms'];
  if (Array.isArray(platforms)) {
    const cleaned = platforms
      .map((p) => boundedString(p))
      .filter((p): p is string => p !== undefined)
      .slice(0, MAX_EXPORT_PLATFORMS);
    if (cleaned.length > 0) out.favoriteExportPlatforms = cleaned;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** How long an answer the editor may send back (P12) — bounds the prompt it becomes. */
const MAX_ANSWER_CHARS = 2_000;

/** One editor answer to the model's question, addressed to the call that asked it. */
export interface AiStreamAnswer {
  readonly toolCallId: string;
  readonly answer: AskUserAnswer;
}

/**
 * Validate a renderer-supplied answer (defense in depth — input is untrusted, and this
 * one becomes an instruction the model acts on). Returns `undefined` rather than throwing
 * so a malformed message is dropped without killing a healthy run: the question simply
 * stays pending, exactly as if nobody had clicked yet.
 */
export function parseAiStreamAnswer(value: unknown): AiStreamAnswer | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const toolCallId = record['toolCallId'];
  if (typeof toolCallId !== 'string' || toolCallId === '') return undefined;
  const kind = record['kind'];
  if (kind === 'cancelled') return { toolCallId, answer: { kind: 'cancelled' } };
  if (kind !== 'answered') return undefined;
  const answer = record['answer'];
  // An empty answer is not an answer — treat it as malformed rather than telling the
  // model the editor said nothing at all.
  if (typeof answer !== 'string' || answer.trim() === '') return undefined;
  return {
    toolCallId,
    answer: { kind: 'answered', answer: answer.slice(0, MAX_ANSWER_CHARS) },
  };
}

/** Validate a renderer-supplied stream request (defense in depth — input is untrusted). */
export function parseAiStreamRequest(value: unknown): AiStreamRequest {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Invalid AI stream request.');
  }
  const record = value as Record<string, unknown>;
  const mode = record['mode'];
  if (typeof mode !== 'string' || !STREAM_MODES.includes(mode as AiStreamMode)) {
    throw new Error(`Invalid AI stream mode: ${String(mode)}`);
  }
  for (const key of ['userPrompt', 'conversationId', 'turnId'] as const) {
    if (typeof record[key] !== 'string') throw new Error(`Invalid AI stream "${key}".`);
  }
  const provider = record['provider'];
  if (provider !== undefined && !PROVIDERS.includes(provider as AiProviderName)) {
    throw new Error(`Invalid AI provider: ${String(provider)}`);
  }
  const history = parseHistory(record['history']);
  const selection = parseSelection(record['selection']);
  const interaction = parseInteraction(record['interaction']);
  const userMemory = parseUserMemory(record['userMemory']);
  const references = parseReferences(record['references']);
  const referenceFiles = parseReferenceFiles(record['referenceFiles'], references);
  const pinned = parsePinned(record['pinned']);
  const variations = parseVariations(record['variations']);
  const agentOptions = parseAgentOptions(record['agentOptions']);
  // The deterministic recipe route is gone: a request still carrying its payload is a
  // stale renderer (or a probe), and silently ignoring an instruction we will not follow
  // is how a caller ends up believing work was requested that never was.
  if (record['recipeRequest'] !== undefined) {
    throw new Error('AI stream "recipeRequest" is no longer supported.');
  }
  const durableRunId = record['durableRunId'];
  if (durableRunId !== undefined && (typeof durableRunId !== 'string' || durableRunId === '')) {
    throw new Error('Invalid AI stream "durableRunId".');
  }
  const projectId = record['projectId'];
  if (projectId !== undefined && (typeof projectId !== 'string' || projectId === '')) {
    throw new Error('Invalid AI stream "projectId".');
  }
  const projectRevision = record['projectRevision'];
  if (
    projectRevision !== undefined &&
    (!Number.isSafeInteger(projectRevision) || (projectRevision as number) < 0)
  ) {
    throw new Error('Invalid AI stream "projectRevision".');
  }
  // `project` is re-validated against the Zod schema inside runAiStream.
  return {
    mode: mode as AiStreamMode,
    ...(record['project'] === undefined ? {} : { project: record['project'] }),
    ...(projectId === undefined ? {} : { projectId: projectId as string }),
    ...(projectRevision === undefined ? {} : { projectRevision: projectRevision as number }),
    userPrompt: record['userPrompt'] as string,
    conversationId: record['conversationId'] as string,
    turnId: record['turnId'] as string,
    ...(provider !== undefined ? { provider: provider as AiProviderName } : {}),
    ...(history !== undefined ? { history } : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(interaction !== undefined ? { interaction } : {}),
    ...(userMemory !== undefined ? { userMemory } : {}),
    ...(references !== undefined ? { references } : {}),
    ...(referenceFiles !== undefined && referenceFiles.length > 0 ? { referenceFiles } : {}),
    ...(pinned !== undefined ? { pinned } : {}),
    ...(variations !== undefined ? { variations } : {}),
    ...(agentOptions !== undefined ? { agentOptions } : {}),
    ...(durableRunId !== undefined ? { durableRunId } : {}),
  };
}

/**
 * One optional context block for this run, or `undefined` when there is no reader, no
 * project id, or the read fails. Never throws: these are enrichment, and a run must not
 * die because the sidecar was busy.
 */
async function readOptionalContext(
  reader: ((projectId: string) => Promise<string | undefined>) | undefined,
  projectId: string | undefined,
  label: string,
): Promise<string | undefined> {
  if (!reader || projectId === undefined || projectId === '') return undefined;
  try {
    return await reader(projectId);
  } catch (error) {
    log.debug(`${label} unavailable for this run`, {
      projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * {@link readOptionalContext} for a reader that needs the whole project.
 *
 * Same contract — a reader that throws costs this run one context block and nothing
 * else — but it hands over the live project document rather than an id, which the
 * footage map needs in order to answer in timeline time at all.
 */
async function readContextFor<T>(
  reader: ((project: Project) => Promise<T | undefined>) | undefined,
  project: Project,
  label: string,
): Promise<T | undefined> {
  if (!reader || project.id === '') return undefined;
  try {
    return await reader(project);
  } catch (error) {
    log.debug(`${label} unavailable for this run`, {
      projectId: project.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * Read the previous run's ledger, never failing the run over it (P5.1).
 *
 * Same contract as {@link readOptionalContext} and for the same reason: this is context
 * enrichment. A store that is slow, missing or corrupt costs this run the facts it could
 * have inherited and nothing else — `parseWorkingState` on the other side returns `null`
 * for anything it cannot understand rather than throwing.
 */
async function readCarriedForward(
  reader: ((conversationId: string, projectId: string) => Promise<unknown>) | undefined,
  conversationId: string | undefined,
  projectId: string | undefined,
): Promise<unknown> {
  if (!reader || !conversationId || !projectId) return undefined;
  try {
    return await reader(conversationId, projectId);
  } catch (error) {
    log.debug('previous-run ledger unavailable for this run', {
      projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/** Dispatch to the orchestrator stream for `mode`. */
function streamFor(
  orchestrator: Orchestrator,
  mode: AiStreamMode,
  input: ContextInput,
  options: StreamOptions,
  agentOptions: AgentOptions,
  controls: EditorRunControls,
  variations: boolean,
): AsyncGenerator<AiEvent> {
  switch (mode) {
    case 'auto':
      // Model-routed entry point (ADR 0055): classify then delegate in-process. The
      // main-process orchestrator has the sidecar executor, so an `auto` run that
      // classifies to an edit runs it here exactly as the browser does locally.
      return orchestrator.streamAuto(input, options, {
        agentOptions,
        ...(controls.agent === undefined ? {} : { controls: controls.agent }),
        ...(controls.onLifecycleEvent === undefined
          ? {}
          : { onLifecycleEvent: controls.onLifecycleEvent }),
        ...(controls.temporalEvidence === undefined
          ? {}
          : { temporalEvidence: controls.temporalEvidence }),
        ...(controls.visionReview === undefined ? {} : { visionReview: controls.visionReview }),
      });
    case 'chat':
      // E5.5: chat/question turns can `ask_user` — thread the run's controls (the IPC
      // ask gate) so the renderer's answer reaches the paused run, as in agent mode.
      return orchestrator.streamChat(input, options, {
        ...(controls.agent === undefined ? {} : { controls: controls.agent }),
      });
    case 'plan':
      return orchestrator.streamPlan(input, options);
    case 'edit':
      // `variations` (P13.1) is opt-in and edit-mode only, exactly as the browser session
      // routes it — the desktop composer's toggle now reaches the run (P2.4).
      return orchestrator.streamEditorRun(
        input,
        options,
        { route: 'edit', ...(variations ? { variations: true } : {}) },
        controls,
      );
    case 'agent':
      return orchestrator.streamEditorRun(
        input,
        options,
        { route: 'agent', agentOptions },
        controls,
      );
  }
}

/**
 * Run a streaming AI request, forwarding each event to `onEvent`. Re-validates the
 * project against the Zod schema (no un-validated project enters the orchestrator) and
 * threads the validated history/selection into context + agent options into the loop, so
 * the desktop app runs the same coherent, scoped, robust agent as the browser path.
 */
export async function runAiStream(
  orchestrator: Orchestrator,
  request: AiStreamRequest,
  onEvent: (event: AiEvent) => void | Promise<void>,
  signal: AbortSignal,
  /**
   * Live execution hooks for this run (P12). The kernel's command boundary is plain
   * marshallable data and a Promise cannot cross the IPC bridge — so the GATE lives here
   * in main, beside the orchestrator it serves. The model's question crosses to the
   * renderer as an ordinary `ask` event on the existing push channel, and the answer
   * comes back as an ordinary IPC call that resolves the gate. Nothing live is
   * marshalled; only the run keeps a live object, which it always could.
   */
  controls: EditorRunControls = {},
  /**
   * Reads this project's visual-index status line (see `HubOptions.visualStatusFor`).
   * Awaited once per run, before the first model call, and never allowed to fail the run.
   */
  visualStatusFor?: (projectId: string, canSeeFrames: boolean) => Promise<string | undefined>,
  /**
   * Reads this project's cached footage-map digest (see `HubOptions.footageMapFor`).
   *
   * Takes the whole project, not just its id, because the map's chapter times can only
   * be projected onto timeline seconds THROUGH the current edit. Passing an id alone is
   * what silently handed every run source seconds under a timeline label.
   */
  footageMapFor?: (project: Project) => Promise<string | undefined>,
  /**
   * Reads this project's SHOT LEDGER — what one local ffmpeg pass measured about the
   * picture of every asset the timeline references (ADR 0175, VU2.1).
   *
   * This is the desktop half of the read the browser session has had since the ledger
   * landed (`apps/web-editor/src/editor/ai.ts#readShotLedger`). Without it every picture
   * surface the ledger feeds — the clip-row shot words, the PICTURE digest, the facts a
   * tool result carries, the colour solver's readings and the transition policy's measured
   * cuts — degrades to what the agent had before the ledger existed. The engine measured
   * the footage and nothing read it, which on the desktop app is every real run.
   *
   * Takes the whole project for the same reason `footageMapFor` does: the snapshot is
   * scoped to the assets THIS timeline references, not the whole bin, so a run's cost
   * grows with the edit rather than with the library.
   */
  shotLedgerFor?: (project: Project) => Promise<LedgerSnapshot | undefined>,
  /**
   * Re-reads the shot ledger mid-run for footage the RUN acquired, once the engine has
   * measured it (see `HubOptions.refreshShotLedgerFor` and
   * `AgentRunControls.refreshLedger`). Absent ⇒ the run's snapshot stays fixed, which is
   * the behaviour every run had before this existed.
   */
  refreshShotLedgerFor?: (
    project: Project,
    assetIds: readonly string[],
  ) => Promise<LedgerSnapshot | undefined>,
  /** Reads this project's session-memory digest (see `HubOptions.sessionContextFor`). */
  sessionContextFor?: (projectId: string) => Promise<string | undefined>,
  /**
   * Where the caller's commit decisions are recorded for the run to read back
   * (see {@link AiStreamRunHooks.commitLedger}). Live, so it is passed here rather than
   * marshalled through the request.
   */
  commitLedger?: PatchCommitLedger,
  /**
   * Reads the ledger the PREVIOUS run for this conversation and project finished with
   * (see `HubOptions.carriedForwardFor`, context-management P5.1). Best-effort: a miss
   * costs the run its inherited facts, never its correctness.
   */
  carriedForwardFor?: (conversationId: string, projectId: string) => Promise<unknown>,
  /** The run's pictures in and out (EQ18) — see {@link RunMediaHooks}. */
  media: RunMediaHooks = {},
  /**
   * Reads the project's current frame from the authoritative host copy (see
   * `HubOptions.projectFrameFor`). Absent ⇒ the run keeps the frame it started with.
   */
  projectFrameFor?: (projectId: string) => ProjectFrame | undefined,
  /**
   * The ids of this project's assets whose files are missing (see
   * `HubOptions.offlineMediaFor`, ADR 0201). Best-effort like every read above.
   */
  offlineMediaFor?: (project: Project) => Promise<readonly string[] | undefined>,
): Promise<void> {
  const project = parseProject(request.project);
  if (request.interaction) assertEditorInteractionReferences(project, request.interaction);
  // What the model can SEE is project state it must know BEFORE it answers, not after a
  // tool comes back empty. Without this the run started blind about its own capability:
  // asked what was on screen, the model reasoned from the timeline summary — which cannot
  // see — and reported the evidence insufficient while search_visual sat unused.
  // Strictly best-effort: a slow or unreachable sidecar degrades to no status block
  // rather than delaying or failing an otherwise good run.
  // Both reads are best-effort context enrichment and are independent, so they overlap
  // rather than queueing one behind the other at the head of every run.
  // The status line advises what to reach for when content search is unavailable, so it
  // has to know whether THIS run can look at a frame — the orchestrator owns that answer
  // and its tool list already acts on it (`Orchestrator#canSeeFrames`).
  const canSeeFrames = orchestrator.canSeeFrames();
  const readVisualStatus = visualStatusFor
    ? (projectId: string) => visualStatusFor(projectId, canSeeFrames)
    : undefined;
  // The third block is what the project has LEARNED: the bin digest, the last session
  // note, and the corrections/decisions tiers — including the questions this editor has
  // already answered. Without it every run starts amnesiac about its own project: in a
  // captured session the editor chose "full-bleed vertical crop" in answer to the model's
  // own question, and the very next run re-cut the montage with no crop at all, because
  // the answer died with the run that asked.
  // The fourth is what the last RUN found — the distilled facts about the footage and the
  // decisions the editor settled (P5.1). `sessionContext` above is the narrative tier and
  // covers human decisions recorded via Accept/Reject; this is the typed ledger, and it
  // covers what the run DISCOVERED, which nothing carried before.
  // The fifth is what the PICTURE is: the shot ledger (ADR 0175). It joins the other four
  // here rather than being fetched on demand because every surface that reads it — clip
  // rows, the digest, tool-result facts, the colour solver, the transition policy — is a
  // pure projection of one snapshot, so one read per run keeps the prompt prefix stable
  // and cacheable. Best-effort exactly like its neighbours: no sidecar, no brain or an
  // unmeasured project costs the run its picture facts and nothing else.
  // The sixth is what the editor ATTACHED, as pictures (EQ18) — only for a model that reads
  // them, and best-effort per reference like every read above.
  const references =
    request.references === undefined ? undefined : toReferenceProfiles(request.references);
  const [
    visualStatus,
    footageMap,
    shotLedger,
    sessionContext,
    carriedForward,
    referenceImages,
    offlineMedia,
  ] = await Promise.all([
    readOptionalContext(readVisualStatus, project.id, 'visual status'),
    readContextFor(footageMapFor, project, 'footage map'),
    readContextFor(shotLedgerFor, project, 'shot ledger'),
    readOptionalContext(sessionContextFor, project.id, 'session context'),
    readCarriedForward(carriedForwardFor, request.conversationId, project.id),
    loadReferenceImages(
      media.referenceStill,
      references,
      request.referenceFiles,
      canSeeFrames,
      signal,
    ),
    // The seventh is which footage is OFFLINE (ADR 0201): only the host can see a file is
    // gone, and a run that does not know plans an export the engine then refuses.
    readContextFor(offlineMediaFor, project, 'offline media'),
  ]);
  const input: ContextInput = {
    project,
    ...(offlineMedia === undefined || offlineMedia.length === 0 ? {} : { offlineMedia }),
    ...(visualStatus === undefined ? {} : { visualStatus }),
    ...(footageMap === undefined ? {} : { footageMap }),
    ...(shotLedger === undefined ? {} : { ledger: shotLedger }),
    ...(sessionContext === undefined ? {} : { sessionContext }),
    ...(references === undefined ? {} : { references }),
    ...(referenceImages.length > 0 ? { referenceImages } : {}),
    ...(request.pinned === undefined || request.pinned.length === 0
      ? {}
      : { pinned: request.pinned }),
    ...(request.projectRevision === undefined ? {} : { projectRevision: request.projectRevision }),
    userPrompt: request.userPrompt,
    // The structural history/selection/userMemory shapes are validated in
    // parseAiStreamRequest and match the SDK's types; the SDK bounds history again and
    // layers project memory over userMemory (project wins) in the context builder.
    ...(request.history ? { history: request.history as readonly AiMessage[] } : {}),
    ...(request.selection ? { selection: request.selection } : {}),
    ...(request.interaction ? { interaction: request.interaction } : {}),
    // Normalise to the SDK's UserMemory (favoriteExportPlatforms is required there — the
    // context builder spreads it — but optional on the wire type).
    ...(request.userMemory
      ? {
          userMemory: {
            ...request.userMemory,
            favoriteExportPlatforms: [...(request.userMemory.favoriteExportPlatforms ?? [])],
          },
        }
      : {}),
  };
  // The run's own footage, once the engine has measured it (VU8). Added here rather than
  // at the hub call site because the refresh has to re-read the whole run's asset set —
  // the orchestrator replaces its snapshot with what comes back — and the project is
  // parsed here.
  // And the project's frame as the editor has it NOW, keyed by the parsed project's id for
  // the same reason: a frame the editor switches mid-run reaches the run at its next turn.
  const runControls: EditorRunControls =
    refreshShotLedgerFor || projectFrameFor
      ? {
          ...controls,
          agent: {
            ...controls.agent,
            ...(refreshShotLedgerFor
              ? {
                  refreshLedger: async (assetIds: readonly string[]) => {
                    const wanted = [
                      ...new Set([...project.assets.map((asset) => asset.id), ...assetIds]),
                    ];
                    return (await refreshShotLedgerFor(project, wanted)) ?? null;
                  },
                }
              : {}),
            ...(projectFrameFor
              ? { readProjectFrame: async () => projectFrameFor(project.id) }
              : {}),
          },
        }
      : controls;
  const options: StreamOptions = {
    conversationId: request.conversationId,
    turnId: request.turnId,
    runId: request.durableRunId ?? request.turnId,
    signal,
  };
  const agentOptions: AgentOptions = {
    ...(request.agentOptions
      ? {
          ...request.agentOptions,
          ...(request.agentOptions.targetPlatform !== undefined
            ? { targetPlatform: request.agentOptions.targetPlatform as TargetPlatform }
            : {}),
        }
      : {}),
    // Not serialisable and never part of the parsed request: the ledger is a live channel
    // back from this process's commit decisions to the run that proposed them
    // (`kernel/commit-ledger.ts`), threaded by the caller that owns those decisions.
    ...(commitLedger ? { commitLedger } : {}),
    ...(carriedForward === undefined ? {} : { carriedForward }),
  };
  log.action('runAiStream start', {
    mode: request.mode,
    provider: request.provider ?? '(active)',
    conversationId: request.conversationId,
    prompt: request.userPrompt?.slice(0, 200),
  });
  let eventCount = 0;
  for await (const event of streamFor(
    orchestrator,
    request.mode,
    input,
    options,
    agentOptions,
    runControls,
    request.variations === true,
  )) {
    eventCount += 1;
    // Terminal/interesting events are logged individually; the rest are counted.
    if (event.type === 'status' || event.type === 'error' || event.type === 'timeline_action') {
      log.debug(`event: ${event.type}`, event);
    }
    // A tool's picture leaves main as a file path, never as bytes (EQ18).
    await onEvent(await storeToolImages(event, project.id, media.saveToolImage));
  }
  log.action('runAiStream finished', { mode: request.mode, events: eventCount });
}

/**
 * The run's pictures (EQ18): how an attached image is loaded for a model that reads images,
 * and where a tool's picture is stored so its card can show it. Both absent ⇒ attached
 * images reach the model as their measurements only, and tool pictures are stripped from
 * the events by the transport (the model still receives them either way).
 */
export interface RunMediaHooks {
  readonly referenceStill?: ReferenceStillLoader;
  readonly saveToolImage?: ToolImageSaver;
}

/** The minimal `WebContents` surface the hub needs (so it is testable without Electron). */
export interface StreamSender {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, message: AiStreamEventMessage): void;
  once(event: 'destroyed', listener: () => void): void;
  removeListener(event: 'destroyed', listener: () => void): void;
}

/**
 * Default hard cap on a single streaming run. **Disabled (`0`)** by product decision:
 * a big multi-tool agent run against a slow or remote backend (e.g. a self-hosted
 * Ollama over an ngrok tunnel) can legitimately run for over an hour, and a fixed
 * wall-clock cap cannot tell "still thinking" from "socket is dead" — it just aborts
 * healthy work at an arbitrary minute. `0` (or any non-positive value) means no cap here:
 * the backstop timer is simply not armed (see {@link AiStreamHub.start}). A caller that
 * wants a coarse bound can still pass an explicit `timeoutMs` to {@link AiStreamHub}.
 *
 * **This does NOT mean a run is unbounded.** The bounds live one layer down, where they can
 * actually distinguish the two cases:
 *
 * - `DEFAULT_TIMEOUTS` in `packages/ai-sdk/src/reliability/timeout.ts` arms a
 *   heartbeat-reset idle timeout (a healthy slow stream keeps beating and is never aborted;
 *   total silence is) plus a connect timeout around the heartbeat-less `complete()` calls.
 *   Disabling THOSE — setting either budget back to `0` — while this cap is also `0` leaves
 *   a run with no PER-CALL time bound at any layer, which is exactly the state this comment
 *   used to describe as safe. It was not: a dead socket hung the run forever behind a
 *   spinner. Change one of the two only after checking the other.
 * - `packages/ai-sdk/src/reliability/deadline.ts` bounds the WHOLE run at the number the
 *   editor set in Settings → AI → Run budget, armed on the step in flight. That deadline is
 *   not the blind cap this constant disables and the objection above does not apply to it:
 *   it guesses nothing about socket health, it just honours the minutes the user chose. It
 *   also stops GRACEFULLY — through the Conductor's `budgetExhausted` → `toVerify` route,
 *   so the run still verifies and still reports the edits it applied — which the abort
 *   below cannot do.
 *
 * **Leave this at `0`.** Arming it with the same `maxMinutes` would put two independent
 * aborts on one event, racing to publish two different terminal messages for it: this one's
 * coarse abort plus {@link timeoutMessage}, against the SDK's notification and completion
 * report. The SDK deadline is the single authority on when a run is out of time.
 */
export const AI_STREAM_TIMEOUT_MS = 0;

/** Human-readable reason pushed when {@link AI_STREAM_TIMEOUT_MS} aborts a run. */
export function timeoutMessage(timeoutMs: number): string {
  const minutes = Math.round(timeoutMs / 60_000);
  return `AI run exceeded the ${minutes}-minute limit and was stopped. Partial edits (if any) are shown for review.`;
}

interface HubOptions {
  /** The push channel name (`framepilot:ai:stream-event`). */
  readonly eventChannel: string;
  /** The run's pictures in and out (EQ18); see {@link RunMediaHooks}. */
  readonly media?: RunMediaHooks;
  /** Id generator (injectable for tests); defaults to `randomUUID`. */
  readonly newId?: () => string;
  /** Max run duration before the run is aborted. */
  readonly timeoutMs?: number;
  /** Engine-backed temporal review used by every editing route. */
  readonly temporalEvidence?: TemporalEvidenceAcquirer;
  /** Semantic reviewer runtime, normally supplied by the on-demand Subject Intelligence pack. */
  readonly visionReview?: VisionRunReviewControls;
  /**
   * Reads the one-line visual-index status for a project (`createVisualStatusDigester`),
   * injected into every run's context so the model knows whether it can search this
   * footage by content before it tries. Optional and fail-soft: without it the context
   * block is simply absent, exactly as before.
   */
  readonly visualStatusFor?: (
    projectId: string,
    canSeeFrames: boolean,
  ) => Promise<string | undefined>;
  /**
   * The ids of a project's assets whose files are missing — footage linked in place whose
   * original moved (ADR 0201). Read once per run; optional and fail-soft like the status line.
   */
  readonly offlineMediaFor?: (project: Project) => Promise<readonly string[] | undefined>;
  /**
   * Reads the compact footage-map digest — the time-ordered chapters of what is IN the
   * footage — for a project. Must be a CACHE-ONLY read (`cachedOnly`): this runs before
   * every AI run, and a cache miss that reached for Pegasus would stall the run on a slow
   * generative round-trip and bill for it. Optional and fail-soft, like the status line.
   *
   * Receives the whole project because the map answers in timeline seconds only when it
   * has the current edit to project through — a projection is pure arithmetic over clips
   * already in memory, so this stays a cache-only read and still costs nothing.
   */
  readonly footageMapFor?: (project: Project) => Promise<string | undefined>;
  /**
   * Reads the project's SHOT LEDGER (`LedgerClient.snapshot`, ADR 0175) — the tier-0
   * measurements one local ffmpeg pass wrote for every asset this timeline references.
   *
   * Optional and fail-soft like the readers above, and for the same reason: the ledger is
   * an optimization, and a run without one knows less and still finishes. What made its
   * absence a defect rather than a degradation is that the desktop app never supplied one
   * at all — the engine measured every imported asset and no run ever read a row, so the
   * clip-row words, the picture digest, the tool-result facts, the colour solver and the
   * transition policy were all inert on the app this product leads with.
   */
  readonly shotLedgerFor?: (project: Project) => Promise<LedgerSnapshot | undefined>;
  /**
   * Reads the project's session-memory digest (`createSessionContextDigester`) — the bin
   * summary, the latest session note, and the corrections/decisions tiers.
   *
   * This is how anything a run learns outlives it. `createSessionContextDigester` has
   * existed since the memory tiers landed and nothing called it, so every run began
   * amnesiac: an answer the editor gave the model in one turn was gone by the next, and the
   * run that followed re-derived (and undid) work the editor had already approved. Optional
   * and fail-soft, like the two readers above.
   */
  readonly sessionContextFor?: (projectId: string) => Promise<string | undefined>;
  /**
   * Reads the causal ledger the previous run for this conversation + project finished
   * with, so a new request does not re-learn the footage (P5.1). Returns the raw
   * persisted value; the SDK validates it.
   */
  readonly carriedForwardFor?: (conversationId: string, projectId: string) => Promise<unknown>;
  /**
   * Appends a durable note to a project's decisions tier — what the editor told a run, so
   * the next run does not have to ask again (and does not proceed on a guess instead).
   * Fire-and-forget: recording must never delay or fail the run it came from.
   */
  readonly rememberDecision?: (
    projectId: string,
    note: { readonly title: string; readonly body: string },
  ) => void;
  /**
   * Re-reads the shot ledger for a run that has acquired footage of its own.
   *
   * The snapshot `shotLedgerFor` returns is fixed for the run, which keeps the prompt
   * prefix stable — and leaves a clip the agent downloaded at minute six carrying no
   * picture facts for the rest of the run, though the engine measures it about ninety
   * seconds later. This is the narrow way back in: same reader, same cache, with the named
   * assets invalidated first.
   */
  readonly refreshShotLedgerFor?: (
    project: Project,
    assetIds: readonly string[],
  ) => Promise<LedgerSnapshot | undefined>;
  /**
   * The project's frame (resolution and frame rate) as the authoritative host holds it now.
   *
   * A run works on the copy it was handed at start, and the frame is the one project setting
   * the editor changes outside any patch — from the monitor's orientation menu, often because
   * the run asked. Read at every turn boundary, so it must answer from memory. Absent ⇒ the
   * run keeps the frame it started with.
   */
  readonly projectFrameFor?: (projectId: string) => ProjectFrame | undefined;
}

interface ActiveRun {
  readonly controller: AbortController;
  /** The id of the `WebContents` that started the run — abort is scoped to it. */
  readonly senderId: number;
  /**
   * Resolves the model's questions for this run (P12). One gate per run, held here
   * rather than passed over IPC: the renderer answers by `requestId` + `toolCallId`, so
   * only plain data crosses the bridge.
   */
  readonly askGate: AskUserGate;
  readonly durableRunId?: string;
  abortOrigin?: 'user_stop' | 'application_shutdown' | 'internal_abort';
}

/** What the editor reads when the host could not record or commit the run's output. */
export const PUBLISH_FAILURE_HEADLINE =
  'The run stopped because FramePilot could not record its progress. Edits already on the timeline are kept.';

/**
 * The host could not record or commit an event the run produced (`beforePublish` threw).
 *
 * The headline is the editor's sentence; the cause rides on the next line, which the
 * sidebar folds behind "Show details" (`runFailure.ts`). Without this the raw store
 * message — "Run "f8574746…" exceeded the 67108864-character durable log limit." — was
 * the loudest text in the panel.
 */
export class RunPublishError extends Error {
  public override readonly name = 'RunPublishError';
  public constructor(cause: unknown) {
    super(
      `${PUBLISH_FAILURE_HEADLINE}\n${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    );
  }
}

export interface AiStreamSettlement {
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly kind: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'timed_out';
  readonly source:
    | 'run_completed'
    | 'user_stop'
    | 'provider'
    | 'timeout'
    | 'application_shutdown'
    | 'internal_error';
  readonly reason?: string;
}

export interface AiStreamRunHooks {
  readonly controls?: AgentRunControls;
  readonly durableRunId?: string;
  /**
   * Where {@link beforePublish} records what it did with each proposed patch, and the run
   * reads it back (`@framepilot/ai-sdk` `kernel/commit-ledger.ts`).
   *
   * Passing one is a promise to rule on EVERY diff exactly once — the run waits on each
   * verdict, so a diff published without one stalls it. Omit it entirely on a surface that
   * does not arbitrate commits, and local validation stays the last word as before.
   */
  readonly commitLedger?: PatchCommitLedger;
  readonly effectObserver?: EffectRuntimeObserver;
  /** Canonical editor-run stages, kept separate from renderer presentation events. */
  readonly onLifecycleEvent?: (event: EditorRunStageEvent) => void;
  /** Awaited before the corresponding renderer push. */
  readonly beforePublish?: (
    event: AiEvent,
  ) =>
    | number
    | void
    | { readonly event?: AiEvent; readonly durableSequence?: number }
    | Promise<number | void | { readonly event?: AiEvent; readonly durableSequence?: number }>;
  readonly onSettled?: (settlement: AiStreamSettlement) => void | Promise<void>;
}

/**
 * Manages the lifecycle of streaming AI runs: starts them, scopes events + intentional
 * aborts by `requestId` AND owning sender, and guarantees classified settlement.
 * Destroying a renderer detaches it from a durable run; it does not cancel host-owned
 * execution.
 */
export class AiStreamHub {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly newId: () => string;
  private readonly timeoutMs: number;

  public constructor(
    private readonly orchestratorFor: (
      provider?: AiProviderName,
      effectObserver?: EffectRuntimeObserver,
    ) => Orchestrator,
    private readonly options: HubOptions,
  ) {
    this.newId = options.newId ?? randomUUID;
    this.timeoutMs = options.timeoutMs ?? AI_STREAM_TIMEOUT_MS;
  }

  /** Start a run for `sender`; returns the unguessable `requestId`. */
  public start(sender: StreamSender, rawRequest: unknown, hooks: AiStreamRunHooks = {}): string {
    const requestId = this.newId();
    const controller = new AbortController();
    const askGate = createAskUserGate();
    this.runs.set(requestId, {
      controller,
      senderId: sender.id,
      askGate,
      ...(hooks.durableRunId === undefined ? {} : { durableRunId: hooks.durableRunId }),
    });

    let rendererAttached = true;
    const detachRenderer = (reason: 'destroyed' | 'send_failed', error?: unknown): void => {
      if (!rendererAttached) return;
      rendererAttached = false;
      const run = this.runs.get(requestId);
      // Durable execution is host-owned. A renderer reload/remount only loses its
      // projection; the persisted handle can subscribe again without duplicating work.
      if (hooks.durableRunId !== undefined) {
        log.action('renderer detached from durable AI run', {
          requestId,
          runId: hooks.durableRunId,
          senderId: sender.id,
          reason,
          ...(error === undefined
            ? {}
            : { error: error instanceof Error ? error.message : String(error) }),
        });
        return;
      }
      if (run) run.abortOrigin = 'internal_abort';
      controller.abort();
    };
    const push = (message: Omit<AiStreamEventMessage, 'requestId'>): void => {
      if (!rendererAttached) return;
      if (sender.isDestroyed()) {
        detachRenderer('destroyed');
        return;
      }
      try {
        sender.send(this.options.eventChannel, { requestId, ...message });
      } catch (error) {
        // Electron can dispose a frame between `isDestroyed()` and `send()`.
        detachRenderer('send_failed', error);
      }
    };
    const onDestroyed = (): void => detachRenderer('destroyed');
    sender.once('destroyed', onDestroyed);
    // Distinguish the cap firing from a user Stop: both abort the same controller,
    // but a timed-out run must end with an explanatory error, not a silent cancel.
    // A non-positive `timeoutMs` disables the cap entirely — no backstop timer is armed,
    // so a long run is bounded only by the model/transport and the user's Stop button.
    let timedOut = false;
    const timer =
      this.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, this.timeoutMs)
        : undefined;

    log.action('hub.start — AI run requested', { requestId, senderId: sender.id });
    void (async () => {
      let streamTerminalStatus: 'completed' | 'failed' | 'cancelled' | undefined;
      let settlement: AiStreamSettlement = {
        status: 'completed',
        kind: 'completed',
        source: 'run_completed',
      };
      try {
        const request = parseAiStreamRequest(rawRequest);
        const orchestrator = this.orchestratorFor(request.provider, hooks.effectObserver);
        await runAiStream(
          orchestrator,
          request,
          async (event) => {
            if (
              event.type === 'status' &&
              (event.status === 'completed' ||
                event.status === 'failed' ||
                event.status === 'cancelled')
            ) {
              streamTerminalStatus = event.status;
            }
            let prepared: Awaited<ReturnType<NonNullable<AiStreamRunHooks['beforePublish']>>>;
            try {
              prepared = await hooks.beforePublish?.(event);
            } catch (error) {
              // Nothing the run produces from here can be recorded or committed either, so
              // stop it where it stands. Abort BEFORE rethrowing: the throw unwinds through
              // the orchestrator's stream, and that cleanup can wait on an agent graph that
              // only stops on this signal — run f8574746 kept calling the model after its
              // publish failed, with nothing left consuming its events and no run entry
              // left for a Stop to reach.
              if (!controller.signal.aborted) {
                const run = this.runs.get(requestId);
                if (run) run.abortOrigin = 'internal_abort';
                controller.abort();
              }
              log.error('hub.start — publishing a run event failed; run stopped', {
                requestId,
                eventType: event.type,
                error: error instanceof Error ? error.message : String(error),
              });
              throw new RunPublishError(error);
            }
            const hookEvent =
              typeof prepared === 'object' && prepared?.event !== undefined
                ? prepared.event
                : event;
            const publishedEvent = prepareAiEventForTransport(hookEvent);
            const durableSequence =
              typeof prepared === 'number'
                ? prepared
                : typeof prepared === 'object'
                  ? prepared?.durableSequence
                  : undefined;
            push({
              event: publishedEvent,
              ...(durableSequence === undefined ? {} : { durableSequence }),
            });
          },
          controller.signal,
          {
            agent: {
              askUser: askGate,
              // What the editor tells the run outlives it (see `rememberDecision`): the
              // note lands in the project's decisions tier, which every later run reads
              // back through `sessionContextFor`.
              ...(this.options.rememberDecision
                ? {
                    rememberDecision: (note: { readonly title: string; readonly body: string }) =>
                      this.options.rememberDecision?.(request.projectId ?? '', note),
                  }
                : {}),
              ...hooks.controls,
            },
            ...(hooks.onLifecycleEvent === undefined
              ? {}
              : { onLifecycleEvent: hooks.onLifecycleEvent }),
            ...(this.options.temporalEvidence === undefined
              ? {}
              : { temporalEvidence: this.options.temporalEvidence }),
            ...(this.options.visionReview === undefined
              ? {}
              : { visionReview: this.options.visionReview }),
          },
          this.options.visualStatusFor,
          this.options.footageMapFor,
          this.options.shotLedgerFor,
          this.options.refreshShotLedgerFor,
          this.options.sessionContextFor,
          hooks.commitLedger,
          this.options.carriedForwardFor,
          this.options.media,
          this.options.projectFrameFor,
          this.options.offlineMediaFor,
        );
        if (timedOut) {
          settlement = {
            status: 'failed',
            kind: 'timed_out',
            source: 'timeout',
            reason: timeoutMessage(this.timeoutMs),
          };
          log.warn('hub run hit the max-run cap', { requestId, timeoutMs: this.timeoutMs });
          push({ error: timeoutMessage(this.timeoutMs) });
          return;
        }
        // A stop that lands after the run reported `completed` ended only the perceptual
        // review the orchestrator holds the terminal status for (the reply is written, the
        // edits applied). The run finished; recording it `cancelled` would contradict the
        // conversation and leave a "stopped" run behind a finished turn.
        if (controller.signal.aborted && streamTerminalStatus !== 'completed') {
          const origin = this.runs.get(requestId)?.abortOrigin;
          settlement =
            origin === 'user_stop'
              ? {
                  status: 'cancelled',
                  kind: 'cancelled',
                  source: 'user_stop',
                  reason: 'Stopped by the editor.',
                }
              : {
                  status: 'failed',
                  kind: 'interrupted',
                  source:
                    origin === 'application_shutdown' ? 'application_shutdown' : 'internal_error',
                  reason:
                    origin === 'application_shutdown'
                      ? 'The application shut down before the run finished.'
                      : 'The run was interrupted before it finished.',
                };
        } else if (streamTerminalStatus === 'failed') {
          settlement = {
            status: 'failed',
            kind: 'failed',
            source: 'internal_error',
            reason: 'The run stopped because integrity or verification did not pass.',
          };
        } else if (streamTerminalStatus === 'cancelled') {
          settlement = {
            status: 'cancelled',
            kind: 'cancelled',
            source: 'user_stop',
            reason: 'The run was cancelled before completion.',
          };
        }
        log.action('hub.start — AI run done', { requestId });
        push({ done: true });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (timedOut) {
          settlement = {
            status: 'failed',
            kind: 'timed_out',
            source: 'timeout',
            reason: timeoutMessage(this.timeoutMs),
          };
        } else if (controller.signal.aborted) {
          const origin = this.runs.get(requestId)?.abortOrigin;
          settlement =
            origin === 'user_stop'
              ? { status: 'cancelled', kind: 'cancelled', source: 'user_stop', reason }
              : {
                  status: 'failed',
                  kind: 'interrupted',
                  source:
                    origin === 'application_shutdown' ? 'application_shutdown' : 'internal_error',
                  reason,
                };
        } else {
          settlement = {
            status: 'failed',
            kind: 'failed',
            source: 'provider',
            reason,
          };
        }
        log.error('hub.start — AI run errored', {
          requestId,
          error: reason,
        });
        push({ error: reason });
      } finally {
        if (timer) clearTimeout(timer);
        sender.removeListener('destroyed', onDestroyed);
        this.runs.delete(requestId);
        try {
          await hooks.onSettled?.(settlement);
        } catch (error) {
          log.error('hub.start — durable settlement failed', {
            requestId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();

    return requestId;
  }

  /** Abort a run — only if `sender` is the one that started it (cross-sender abort is ignored). */
  public abort(sender: StreamSender, requestId: unknown): void {
    const run = this.runs.get(String(requestId));
    if (run && run.senderId === sender.id) {
      if (run.durableRunId !== undefined) {
        log.warn('legacy request abort ignored for durable run', {
          requestId,
          runId: run.durableRunId,
        });
        return;
      }
      run.abortOrigin = 'user_stop';
      run.controller.abort();
    }
  }

  /** Cancel by durable identity after a renderer reload loses the legacy request id. */
  public abortDurable(runId: string): void {
    for (const run of this.runs.values()) {
      if (run.durableRunId === runId) {
        run.abortOrigin = 'user_stop';
        run.controller.abort();
      }
    }
  }

  /** Fail a durable run when host authority rejects its next mutation (never a user stop). */
  public failDurable(runId: string): void {
    for (const run of this.runs.values()) {
      if (run.durableRunId === runId) {
        run.abortOrigin = 'internal_abort';
        run.controller.abort();
      }
    }
  }

  /**
   * Answer the model's pending question for `requestId` (P12).
   *
   * Scoped to the owning sender exactly like {@link abort}: this crosses the renderer
   * trust boundary, and an answer is an instruction the model will act on — so another
   * window must not be able to answer this run's question. Unknown/foreign/stale ids are
   * ignored rather than throwing; the gate itself also drops an answer whose
   * `toolCallId` is not the pending one.
   */
  public answer(sender: StreamSender, rawRequestId: unknown, rawAnswer: unknown): void {
    const run = this.runs.get(String(rawRequestId));
    if (!run || run.senderId !== sender.id) {
      log.warn('hub.answer — no matching run for this sender', { requestId: rawRequestId });
      return;
    }
    const parsed = parseAiStreamAnswer(rawAnswer);
    if (!parsed) {
      log.warn('hub.answer — malformed answer ignored', { requestId: rawRequestId });
      return;
    }
    log.action('hub.answer — routing the editor’s answer', {
      requestId: rawRequestId,
      toolCallId: parsed.toolCallId,
      kind: parsed.answer.kind,
    });
    run.askGate.resolve(parsed.toolCallId, parsed.answer);
  }

  /** Abort every in-flight run (app shutdown). */
  public abortAll(): void {
    for (const run of this.runs.values()) {
      run.abortOrigin = 'application_shutdown';
      run.controller.abort();
    }
  }

  /** Number of in-flight runs (for diagnostics/tests). */
  public activeCount(): number {
    return this.runs.size;
  }
}
