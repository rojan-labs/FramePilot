/**
 * @framepilot/ai-sdk/tool-dispatch — the tool boundary: ToolCall → operations
 * (plan/AGENT-NATIVE-COMPLETION-PLAN.md P3.2).
 *
 * Extracted from `orchestrator.ts` so every model-authored mutation shares the
 * exact same registered and contracted operation boundary.
 */
import { createLogger } from '@framepilot/shared-types';
import type { AnyOperation } from '@framepilot/editor-core';
import type { ToolCall } from './providers/types.js';
import { withToolInputContract } from './tool-input-contract.js';
import { NothingToChangeError, ToolRefusalError, type RefusalCause } from './tool-refusal.js';
import { TOOL_REGISTRY, type ToolSpec, getTool } from './tool-registry.js';
import { UNSOURCED_MASK_GEOMETRY, unsourcedMaskGeometry } from './masking/geometry-provenance.js';
import type { ToolContext } from './tool-context.js';

const log = createLogger('ai-sdk:tool-dispatch');

interface ArgIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
  /** Zod issue code — `invalid_type` is the one we can phrase plainly. */
  readonly code?: string;
  /** For `invalid_type`: the type the schema wanted (`"string"`, `"number"`, …). */
  readonly expected?: string;
  /**
   * For `invalid_type`: what arrived. Zod 3 sets `"undefined"` when the field was simply
   * absent; Zod 4 drops the field and says it in `message` instead — {@link isMissingField}
   * reads both, because the two shapes coexist across the schemas this dispatcher parses.
   */
  readonly received?: string;
  /** For `unrecognized_keys`: the keys the strict object did not declare. */
  readonly keys?: readonly string[];
  /**
   * For Zod 4's `invalid_value` (an enum or literal): the values the schema accepts.
   *
   * Zod 4 does NOT put the rejected input on the finalized issue — `values` is all it
   * carries — which is why {@link receivedValueHint} reads the value back out of the
   * arguments instead of off the issue.
   */
  readonly values?: readonly unknown[];
  /**
   * For Zod 4's `invalid_union`: each branch's own issues, paths relative to the union's
   * value. The union's message alone is `Invalid input` for every wrong shape; these are
   * what {@link unionHint} reads to say which one arrived.
   */
  readonly errors?: readonly (readonly ArgIssue[])[];
}

/**
 * Argument names that are always a time on the timeline, so the editor summary can
 * say "in seconds" instead of leaving a bare "number" for a human to guess at.
 * Deliberately an exact-name allowlist: `speed` and `count` are numbers too, and
 * calling them seconds would be a lie.
 */
const SECONDS_FIELDS = new Set(['start', 'end', 'startTime', 'endTime', 'duration', 'at']);

/** Words that mean the raw schema text is machine-speak, not something an editor can act on. */
const MACHINE_SPEAK = /\breceived\b|\bundefined\b/;

/**
 * True when the argument was absent rather than wrong. Zod 3 reports
 * `received: "undefined"` with the message `"Required"`; Zod 4 reports no `received`
 * and the message `"Invalid input: expected string, received undefined"`.
 */
function isMissingField(issue: ArgIssue): boolean {
  if (issue.received === 'undefined') return true;
  return issue.received === undefined && / received undefined\b/.test(issue.message);
}

function issueField(issue: ArgIssue): string {
  return issue.path.join('.');
}

/** "a" · "a and b" · "a, b and c" — a list a human reads, not a JSON array. */
function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "numbers (in seconds)" when every field named is a timeline time, else "numbers". */
function typePhrase(expected: string, fields: readonly string[]): string {
  const plural = `${expected}s`;
  const allSeconds = fields.length > 0 && fields.every((f) => SECONDS_FIELDS.has(f));
  return expected === 'number' && allSeconds ? `${plural} (in seconds)` : plural;
}

/**
 * Say what was wrong with a tool call in the editor's words.
 *
 * WHY: the raw Zod text — `trackId: Required; start: Expected number, received string`
 * — reached the AI panel's failure card verbatim, where "received undefined" is both
 * meaningless to a video editor and a leak the golden harness grades as unexplained
 * (see `eval/golden-metrics.ts` INTERNAL_LEAK). The model still gets the raw text,
 * which it can act on; the human gets this.
 *
 * Pure: same issues in, same sentence out.
 *
 * @param toolName - The tool the model called, quoted back so the editor knows which.
 * @param cause - The thrown validation error (a ZodError, or anything else).
 * @returns One sentence naming the tool and the arguments that were wrong.
 */
export function describeArgValidationForEditor(toolName: string, cause: unknown): string {
  const issues = argIssues(cause);
  if (issues.length === 0) {
    return `"${toolName}" was called with arguments FramePilot could not read.`;
  }

  const missing: string[] = [];
  const wrongType = new Map<string, string[]>();
  const other: string[] = [];

  for (const issue of issues) {
    const field = issueField(issue);
    if (issue.code === 'invalid_type' && field !== '') {
      if (isMissingField(issue)) {
        missing.push(field);
        continue;
      }
      if (issue.expected) {
        const bucket = wrongType.get(issue.expected) ?? [];
        bucket.push(field);
        wrongType.set(issue.expected, bucket);
        continue;
      }
    }
    // Anything else keeps its own wording — unless that wording is machine-speak,
    // in which case naming the field is more use than quoting the schema.
    const readable = !MACHINE_SPEAK.test(issue.message);
    if (readable) other.push(field ? `${field}: ${issue.message}` : issue.message);
    else other.push(field ? `${field} is not valid for this tool` : 'the arguments are not valid');
  }

  const clauses: string[] = [];
  if (missing.length > 0) {
    clauses.push(`was called without the required ${joinList(missing)}`);
  }
  for (const [expected, fields] of wrongType) {
    clauses.push(`needs ${joinList(fields)} as ${typePhrase(expected, fields)}`);
  }
  if (other.length > 0) clauses.push(other.join('; '));
  return `"${toolName}" ${clauses.join('; ')}`;
}

/** The issue list of a ZodError, or empty for anything that is not one. */
function argIssues(cause: unknown): readonly ArgIssue[] {
  if (!cause || typeof cause !== 'object') return [];
  const issues = (cause as { issues?: unknown }).issues;
  return Array.isArray(issues) ? (issues as ArgIssue[]) : [];
}

/**
 * The tools that DO declare every one of these argument names.
 *
 * WHY: a strict object's `Unrecognized keys: "subject", "intent"` says which words were
 * wrong and nothing about where they belong, and the mistake behind it is almost always
 * one tool's arguments sent to its neighbour. Run `137d8fd0` sent `track_object` the
 * `subject` and `intent` that belong to `track_subject_automatically`, read the bare key
 * list, and moved on without ever finding the tool it wanted.
 *
 * Only an exact match counts — every rejected key declared by the candidate — so a tool
 * that happens to share one common name (`trackId`, `clipId`) is not offered as a guess.
 * At most two are named; more than that is not a pointer, it is a search result.
 */
function toolsDeclaring(keys: readonly string[], calledTool: string): string[] {
  if (keys.length === 0) return [];
  const owners: string[] = [];
  for (const spec of TOOL_REGISTRY) {
    if (spec.name === calledTool) continue;
    const properties = (spec.parameters as { properties?: Record<string, unknown> }).properties;
    if (!properties) continue;
    if (keys.every((key) => Object.hasOwn(properties, key))) owners.push(spec.name);
    if (owners.length === 2) break;
  }
  return owners;
}

/**
 * The value the model actually sent at `path`, or `undefined` when there is none there.
 *
 * Walks the argument object rather than the issue, because Zod 4 drops the input from a
 * finalized `invalid_value` issue: `{ code, values, path, message }` and nothing else.
 */
function valueAtPath(args: unknown, path: readonly PropertyKey[]): unknown {
  let cursor: unknown = args;
  for (const step of path) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<PropertyKey, unknown>)[step];
  }
  return cursor;
}

/** Case, spacing, punctuation and a trailing plural removed — the shape of a near-miss. */
function normalizedOption(value: string): string {
  const bare = value.toLowerCase().replace(/[\s_-]+/g, '');
  return bare.endsWith('s') ? bare.slice(0, -1) : bare;
}

/**
 * `received "clip"` — and, when the value is a near-miss, the option it plainly meant.
 *
 * WHY: Zod 4 phrases an enum rejection as `kind: Invalid option: expected one of
 * "photo"|"video"`. That names every legal value and never the illegal one, so a model
 * reading it cannot tell WHICH of the arguments it just sent was the problem — and with
 * several enums on one call, it has to guess. Run `137d8fd0` burned two `search_stock`
 * calls and one `track_subject_automatically` call on exactly this: rejected, told the
 * options, no mention of what it had written, no correction made.
 *
 * The near-miss clause is deliberately narrow — case, spacing, punctuation, a trailing
 * plural. "videos" for "video" is a typo worth naming. Anything further apart is a
 * different intention, and guessing at it would send the run somewhere it never asked
 * to go.
 */
function receivedValueHint(issue: ArgIssue, args: unknown): string {
  if (issue.code !== 'invalid_value' || args === undefined) return '';
  const received = valueAtPath(args, issue.path);
  if (received === undefined || typeof received === 'object') return '';
  const shown = typeof received === 'string' ? `"${received}"` : String(received);
  const options = (issue.values ?? []).filter(
    (value): value is string => typeof value === 'string',
  );
  if (typeof received === 'string') {
    const target = normalizedOption(received);
    const near = options.find((option) => normalizedOption(option) === target);
    if (near !== undefined && near !== received) {
      return ` — received ${shown}; use "${near}".`;
    }
  }
  return ` — received ${shown}.`;
}

/** The longest received string a union refusal quotes back; past it, the start and an ellipsis. */
const UNION_QUOTE_MAX_CHARS = 40;

/** Whether `text` is a JSON object or array — an argument sent as a string of its own JSON. */
function isJsonStructure(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

/** A branch rejected the value's KIND (wrong type or literal), not what was inside it. */
function rejectedTheKind(branch: readonly ArgIssue[]): boolean {
  return branch.some(
    (inner) =>
      inner.path.length === 0 && (inner.code === 'invalid_type' || inner.code === 'invalid_value'),
  );
}

/**
 * ` — received …` for a union that took none of its branches.
 *
 * WHY: Zod 4 reports a union miss as `Invalid input` whatever arrived, so an extra key, a
 * missing key, an out-of-range number, `null`, `"soft"` and an object sent as a string of its
 * own JSON all read the same. Run `v2-run-15` was refused `set_text_style` sixteen times on
 * `shadow: Invalid input` and could not tell which. This says which: the value when it is a
 * scalar, "a string holding JSON" when an object was stringified, and — when an object
 * reached the object branch — that branch's own issues, so the field and its bound are named.
 *
 * Deterministic in the arguments: the same wrong value yields the same clause, so the
 * repeated-failure guard keys on it as before.
 */
function unionHint(issue: ArgIssue, args: unknown): string {
  if (issue.code !== 'invalid_union' || args === undefined) return '';
  const received = valueAtPath(args, issue.path);
  if (received === undefined) return '';
  if (received === null) return ' — received null.';
  if (typeof received === 'string') {
    if (isJsonStructure(received)) {
      return ' — received a string holding JSON; send the object itself, not a string.';
    }
    const quoted =
      received.length > UNION_QUOTE_MAX_CHARS
        ? `${received.slice(0, UNION_QUOTE_MAX_CHARS)}…`
        : received;
    return ` — received "${quoted}".`;
  }
  if (typeof received !== 'object') return ` — received ${String(received)}.`;
  const reached = (issue.errors ?? []).find((branch) => !rejectedTheKind(branch));
  if (!reached || reached.length === 0) return '';
  const inner = reached.map((each) => {
    const where = each.path.join('.');
    return where ? `${where}: ${each.message}` : each.message;
  });
  return ` — in what was sent, ${inner.join('; ')}.`;
}

/** The "…which belong to X" clause for an unrecognized-keys issue, or ''. */
function ownerHint(issue: ArgIssue, calledTool: string): string {
  if (issue.code !== 'unrecognized_keys' || !issue.keys) return '';
  const owners = toolsDeclaring(issue.keys, calledTool);
  if (owners.length === 0) return '';
  return ` — ${issue.keys.length === 1 ? 'that argument belongs' : 'those arguments belong'} to ${joinList(owners.map((name) => `"${name}"`))}.`;
}

/**
 * @param cause - The thrown validation error (a ZodError, or anything else).
 * @param calledTool - The tool that was called, for the "belongs to X" routing clause.
 * @param args - The arguments as sent, so an enum refusal can quote the value it refused.
 */
export function describeArgValidationError(
  cause: unknown,
  calledTool = '',
  args?: unknown,
): string {
  /* v8 ignore start */
  if (
    !cause ||
    typeof cause !== 'object' ||
    !Array.isArray((cause as { issues?: unknown }).issues)
  ) {
    return cause instanceof Error ? cause.message : String(cause);
  }
  /* v8 ignore stop */
  return (cause as { issues: ArgIssue[] }).issues
    .map((issue) => {
      const path = issue.path.join('.');
      const hint =
        ownerHint(issue, calledTool) || receivedValueHint(issue, args) || unionHint(issue, args);
      return path ? `${path}: ${issue.message}${hint}` : `${issue.message}${hint}`;
    })
    .join('; ');
}

/** Preserve model arguments byte-for-byte until the registered schema parses them. */
export function sanitizeToolArgs(_tool: ToolSpec, rawArgs: unknown): unknown {
  return rawArgs;
}

export function validateSemanticToolArgs(call: ToolCall): void {
  if (!call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments))
    return;
  const args = call.arguments as Readonly<Record<string, unknown>>;

  if (call.name === 'punch_in') {
    const start = args.startTime;
    const end = args.endTime;
    if (typeof start === 'number' && typeof end === 'number' && end <= start) {
      throw new Error(`endTime (${end}) must be greater than startTime (${start}).`);
    }
  }

  if (call.name === 'manage_assets' && args.strategy === 'plan') {
    const folders = Array.isArray(args.folders) ? args.folders : [];
    const assignments = Array.isArray(args.assignments) ? args.assignments : [];
    if (folders.length === 0 && assignments.length === 0) {
      throw new Error('strategy="plan" requires at least one folder or assignment.');
    }
  }
}

export class ToolInvocationError extends Error {
  /**
   * The same failure in the editor's words. `message` stays the technical text — the
   * model reads it and can correct the call from it — while this is what the AI panel
   * shows. Two audiences, two strings; never blur them.
   */
  public readonly editorSummary: string;

  /**
   * For a `refusal`, which RULE said no — the stable identity the run remembers it by
   * (`ToolRefusalError.refusalCause`). Carried on this error rather than fished back out
   * of `cause` so the orchestrator, which already narrows to this type, needs no second
   * import to read it. Absent on every other code, and on a refusal whose rule has no name.
   */
  public readonly refusalCause?: RefusalCause;

  public constructor(
    /**
     * `refusal` is NOT a mistake the model made — see `tool-refusal.ts`. It is kept
     * on this error rather than escaping as its own type so every caller that
     * already handles the tool boundary (the orchestrator's mutating path, the
     * streaming path's `editorSummary` read) keeps working unchanged, and only the
     * callers that care about the distinction test the code. `nothing_to_change` is not a
     * failure at all: the request was valid and the timeline already meets it.
     */
    public readonly code:
      'unknown_tool' | 'unavailable_tool' | 'invalid_args' | 'refusal' | 'nothing_to_change',
    public readonly toolName: string,
    message: string,
    options?: { cause?: unknown; editorSummary?: string; refusalCause?: RefusalCause },
  ) {
    super(message, options);
    this.name = 'ToolInvocationError';
    this.editorSummary = options?.editorSummary ?? message;
    if (options?.refusalCause) this.refusalCause = options.refusalCause;
  }
}

/**
 * Turn one mutating tool call into operations. The immutable contract wrapper is
 * resolved here, at the actual invocation boundary, so correctness never depends on
 * a side-effecting module having been imported earlier in the process.
 */
export function operationsForCall(call: ToolCall, ctx: ToolContext): AnyOperation[] {
  const registered = getTool(call.name);
  if (!registered) {
    log.warn('operationsForCall → unknown tool', { tool: call.name });
    throw new ToolInvocationError('unknown_tool', call.name, `Unknown tool: ${call.name}`, {
      editorSummary: `The assistant asked for a tool FramePilot doesn't have ("${call.name}").`,
    });
  }
  const tool = withToolInputContract(registered);
  if (!tool.available) {
    log.warn('operationsForCall → tool unavailable', { tool: call.name });
    throw new ToolInvocationError(
      'unavailable_tool',
      call.name,
      `Tool "${call.name}" is registered but its engine is not available yet.`,
      {
        editorSummary: `"${call.name}" isn't available yet — the engine behind it isn't running.`,
      },
    );
  }
  if (!tool.mutates) return [];
  /* v8 ignore start -- a mutating tool always has buildOps */
  if (!tool.buildOps) return [];
  /* v8 ignore stop */
  try {
    validateSemanticToolArgs(call);
    const ops = tool.buildOps(sanitizeToolArgs(tool, call.arguments), ctx);
    // The AI never invents mask geometry (plan 11 rule 1, AM1.4). Every builder that derives
    // a shape from a candidate, a measurement, the frame or the editor's numbers attests its
    // operations; anything else that places or moves a mask is refused HERE, at the one
    // boundary every in-process mutation crosses — the agent loop, the autonomous proposal
    // compiler and the MCP session alike — so a new tool fails closed by default.
    if (unsourcedMaskGeometry(ops).length > 0) throw new ToolRefusalError(UNSOURCED_MASK_GEOMETRY);
    log.action('operationsForCall → dispatched', { tool: call.name, opCount: ops.length });
    return ops;
  } catch (cause) {
    // A REFUSAL is not bad arguments, and must never be dressed as them. The tool
    // read the call, understood it, and is declining — so the sentence travels
    // verbatim in both directions, with no "Invalid arguments for" in front of it
    // sending the model off to fix a `start` that was right all along.
    if (cause instanceof ToolRefusalError) {
      log.warn('operationsForCall → refused', { tool: call.name, reason: cause.message });
      throw new ToolInvocationError('refusal', call.name, cause.message, {
        cause,
        // The editor's reason when the tool gave one; else the sentence, which the
        // orchestrator reduces to its first statement before showing it
        // (`editor-reason.ts#whyNotApplied`).
        editorSummary: cause.editorReason ?? cause.message,
        // …and the rule's own name alongside it, because the sentence is too specific to
        // be an identity: run `369e8c82` was refused the same picture-over-picture rule
        // four times and banked four different keys off four different sentences.
        ...(cause.refusalCause ? { refusalCause: cause.refusalCause } : {}),
      });
    }
    if (cause instanceof NothingToChangeError) {
      log.action('operationsForCall → nothing to change', { tool: call.name });
      throw new ToolInvocationError('nothing_to_change', call.name, cause.message, {
        cause,
        editorSummary: cause.editorReason,
      });
    }
    const reason = describeArgValidationError(cause, call.name, call.arguments);
    log.warn('operationsForCall → invalid args', { tool: call.name, reason });
    throw new ToolInvocationError(
      'invalid_args',
      call.name,
      `Invalid arguments for "${call.name}": ${reason}`,
      { cause, editorSummary: describeArgValidationForEditor(call.name, cause) },
    );
  }
}
