/**
 * The shared spec builders every domain tool module is written against.
 *
 * These moved out of `tool-registry.ts` ahead of the domain split (P1.2) for one
 * reason: a family cannot own its tools while the only way to declare one lives
 * in the file it is moving out of. Extracting them first is what makes each
 * subsequent family a self-contained move rather than a circular import.
 *
 * The layering is one-directional and must stay that way — `tool-registry.ts`
 * imports from here and composes the public manifest; nothing here imports the
 * registry except as a *type*, which erases at runtime. `ToolSpec` and friends
 * still live in `tool-registry.ts` because that is the public surface consumers
 * already import.
 *
 * Each factory captures a tool's typed Zod schema and erases the generic behind
 * closures, so the registry stays a homogeneous list while every tool keeps
 * validating its own arguments.
 */
import { z } from 'zod/v4';
import type { Operation, ProjectOperation } from '@framepilot/editor-core';
import type { ToolContext } from '../tool-context.js';
import type { ToolParameterSchema, ToolSpec } from '../tool-registry.js';
import type { ToolCost, ToolLatency, ToolPermission } from '../tool-scope.js';

/**
 * Deliberately builders only, no argument primitives.
 *
 * `seconds`, `boolean`, and friends stay in `tool-registry.ts` beside the
 * string-coercion helpers they wrap: several models emit numbers as strings, and
 * a primitive separated from its `coerceNumericString` preprocessing looks
 * identical and silently stops accepting `"1.5"`. They move as their own step,
 * with their coercion, when the first family needs them.
 */
/** The empty argument object, shared by every tool that takes none. */
export const noArgs = z.object({}).strict();

export const jsonSchema = (schema: z.ZodType): ToolParameterSchema => {
  // `z.toJSONSchema` stamps a top-level `$schema` dialect URI (~14 tokens). The
  // parameters JSON is only ever advertised to a provider's tool interface (OpenAI/
  // Anthropic), which ignores `$schema`; arg VALIDATION runs off the Zod schema
  // directly, never this JSON. Since these descriptors are re-sent on EVERY agent turn,
  // that URI is pure per-turn token waste (~14 tok × 26 tools ≈ 360 tok/turn) with no
  // effect on behaviour — strip it.
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, {
    override: advertiseExclusiveUnionAsAnyOf,
  }) as ToolParameterSchema;
  return withZod325Shapes(withoutSafeIntegerBounds(rest)) as ToolParameterSchema;
};

/**
 * Write the two shapes zod 4.6 changed back the way zod 3.25 wrote them, so the schemas the
 * model reads did not move with the upgrade (PR #224):
 *
 * - a nullable scalar, `type: ["string", "null"]`, as `anyOf: [{type: "string"}, {type: "null"}]`;
 * - a tuple's `items: false` plus `minItems`/`maxItems` equal to its `prefixItems` length,
 *   which 3.25 left out (`prefixItems` alone).
 *
 * Both are the same constraint in either spelling, but every provider re-reads these on every
 * turn, and Gemini's function-declaration schema takes a single `type` and no boolean `items`.
 * Validation is untouched: it runs off the Zod schema, where the tuple length still applies.
 * Key order is left as 4.6 writes it: it carries no meaning and costs no tokens.
 */
function withZod325Shapes(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withZod325Shapes);
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' && Array.isArray(value)) {
      out.anyOf = value.map((member: unknown) => ({ type: member }));
    } else {
      out[key] = withZod325Shapes(value);
    }
  }
  return Array.isArray(out.prefixItems) ? withoutTupleLength(out, out.prefixItems.length) : out;
}

/** Drop the closed-tuple keys zod 4.6 adds when they only restate the `prefixItems` length. */
function withoutTupleLength(
  node: Record<string, unknown>,
  length: number,
): Record<string, unknown> {
  const { items, minItems, maxItems, ...rest } = node;
  if (items !== false || minItems !== length || maxItems !== length) return node;
  return rest;
}

/**
 * Advertise a `z.xor` as `anyOf`, the way a `z.union` has always been advertised.
 *
 * Tool args use `z.xor` only over disjoint shapes, for its refusal text (see the text tools'
 * `shadow`), so "exactly one" and "at least one" admit the same values. `oneOf` would change
 * what every provider reads for no gain, and Gemini's function-declaration schema has no
 * `oneOf`. Validation is untouched: it runs off the Zod schema, which stays exclusive.
 */
function advertiseExclusiveUnionAsAnyOf(context: {
  readonly zodSchema: z.core.$ZodTypes;
  readonly jsonSchema: z.core.JSONSchema.BaseSchema;
}): void {
  const def = context.zodSchema._zod.def;
  if (def.type !== 'union' || def.inclusive !== false) return;
  const { oneOf } = context.jsonSchema;
  if (oneOf === undefined) return;
  delete context.jsonSchema.oneOf;
  context.jsonSchema.anyOf = oneOf;
}

/**
 * Drop the bounds Zod stamps on every integer: `"maximum": 9007199254740991`.
 *
 * `z.number().int()` means "a safe integer", and the JSON form says so with the largest one
 * JavaScript has. No model was ever going to send a larger frame count, so the bound tells
 * it nothing and costs about six tokens per integer argument, on every turn, in every tool
 * that takes an index, a count or an offset. A bound the tool actually set (`max(200)`)
 * is not a safe-integer limit and is left alone. Validation is untouched: it runs off the
 * Zod schema, where the integer check still applies.
 */
function withoutSafeIntegerBounds(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutSafeIntegerBounds);
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'maximum' && value === Number.MAX_SAFE_INTEGER) continue;
    if (key === 'minimum' && value === Number.MIN_SAFE_INTEGER) continue;
    out[key] = withoutSafeIntegerBounds(value);
  }
  return out;
}

export interface ToolBase {
  readonly name: string;
  readonly description: string;
  /**
   * Optional scope-metadata refinements (K6.2), forwarded verbatim onto the
   * {@link ToolSpec} by every factory below (they spread `...base`). Declaring a
   * tool's `capabilities` lets scoped prompts target it by category (e.g.
   * `captions`, `reframe`) instead of the derived-by-kind default; the remaining
   * fields refine cost/latency/permission hints. Omit them to keep the kind
   * defaults.
   */
  readonly capabilities?: readonly string[];
  readonly version?: string;
  readonly permissions?: readonly ToolPermission[];
  readonly cost?: ToolCost;
  readonly latency?: ToolLatency;
  /** See {@link ToolSpec.serialOnly} — forwarded verbatim by the factories below. */
  readonly serialOnly?: boolean;
  readonly hostUiOnly?: boolean;
  /** See {@link ToolSpec.derivedFanOut} — forwarded verbatim by the factories below. */
  readonly derivedFanOut?: boolean;
  /** See {@link ToolSpec.derivedOpTypes} — forwarded verbatim by the factories below. */
  readonly derivedOpTypes?: readonly string[];
}

/** Deep copy of plain JSON-shaped arguments, so a repair never touches what the model sent. */
function cloneArgs(value: unknown): unknown {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as unknown);
}

/** The value at `path` in `root`, or `undefined`. */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let node: unknown = root;
  for (const key of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<PropertyKey, unknown>)[key];
  }
  return node;
}

/** Replace the value at a non-empty `path` inside `root` (mutates `root`, a clone). */
function setAt(root: unknown, path: readonly PropertyKey[], value: unknown): void {
  const parent = valueAt(root, path.slice(0, -1));
  if (parent !== null && typeof parent === 'object') {
    (parent as Record<PropertyKey, unknown>)[path[path.length - 1]!] = value;
  }
}

/**
 * Arguments with every JSON-encoded string decoded where the schema wanted the object or array
 * that string spells, or `undefined` when there is no such string.
 *
 * WHY: a model sometimes sends a structured argument as its JSON text — harness run 18's
 * `reframe_pan { from: "{\"x\":0.56,\"y\":0.5}" }` was refused "from: expected object,
 * received string" and a turn was spent re-sending it. A string whose JSON is exactly the shape
 * the schema asks for means one thing. Decided from the schema's own type errors and the value's
 * type alone; the repaired arguments are validated again from scratch, so nothing the schema
 * would refuse gets through.
 *
 * Other issues do not stop the decode. Zod also applies an array's length rules to the string
 * itself, so desktop run `001be135`'s `load_tools { domains: "[\"footage\"]" }` was refused
 * twice over — "expected array, received string" AND "Load at most 4 domains per call", the
 * second measuring the length of the JSON text — and `update_plan` the same way with "Too big:
 * expected string to have <=40 characters". Bailing on any non-type issue meant the decoder
 * never ran for exactly the arguments it exists for; those issues are about the string, and
 * the decoded value is judged afresh.
 */
function decodeJsonStringArgs(rawArgs: unknown, error: z.ZodError): unknown {
  const repaired = cloneArgs(rawArgs);
  let decodedAny = false;
  for (const issue of error.issues) {
    if (issue.code !== 'invalid_type' || issue.path.length === 0) continue;
    const expected = (issue as { expected?: unknown }).expected;
    if (expected !== 'object' && expected !== 'array') continue;
    const raw = valueAt(repaired, issue.path);
    if (typeof raw !== 'string') continue;
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw) as unknown;
    } catch {
      continue;
    }
    const isArray = Array.isArray(decoded);
    const isObject = decoded !== null && typeof decoded === 'object' && !isArray;
    if ((expected === 'array' && !isArray) || (expected === 'object' && !isObject)) continue;
    setAt(repaired, issue.path, decoded);
    decodedAny = true;
  }
  return decodedAny ? repaired : undefined;
}

/**
 * Validate a tool's arguments against its schema, accepting a structured argument sent as its
 * JSON text (see {@link decodeJsonStringArgs}).
 *
 * When a decoded value still fails, the error thrown is the DECODED value's: that is the one
 * that names what is actually wrong (`items.0.note: A done item needs a note…`), where the
 * first parse could only say "expected array, received string" about an argument the model had
 * in fact sent as an array.
 *
 * @param schema - The tool's argument schema.
 * @param rawArgs - The arguments as the model sent them.
 * @returns The parsed arguments.
 */
export function parseToolArgs<S extends z.ZodType>(schema: S, rawArgs: unknown): z.infer<S> {
  const first = schema.safeParse(rawArgs);
  if (first.success) return first.data;
  const repaired = decodeJsonStringArgs(rawArgs, first.error);
  if (repaired === undefined) throw first.error;
  const second = schema.safeParse(repaired);
  if (second.success) return second.data;
  throw second.error;
}

export function readTool<S extends z.ZodType>(
  base: ToolBase,
  schema: S,
  read: (args: z.infer<S>, ctx: ToolContext) => unknown,
): ToolSpec {
  return {
    ...base,
    mutates: false,
    available: true,
    kind: 'read',
    parameters: jsonSchema(schema),
    parse: (rawArgs) => parseToolArgs(schema, rawArgs),
    read: (rawArgs, ctx) => read(parseToolArgs(schema, rawArgs), ctx),
  };
}

export function mutateTool<S extends z.ZodType>(
  base: ToolBase,
  schema: S,
  buildOps: (args: z.infer<S>, ctx: ToolContext) => Operation[],
): ToolSpec {
  return {
    ...base,
    mutates: true,
    available: true,
    kind: 'mutate',
    parameters: jsonSchema(schema),
    parse: (rawArgs) => parseToolArgs(schema, rawArgs),
    buildOps: (rawArgs, ctx) => buildOps(parseToolArgs(schema, rawArgs), ctx),
  };
}

/**
 * A mutating tool that edits the **project bin** (assets/folders) rather than the
 * timeline. Identical in shape to {@link mutateTool} — it returns reversible
 * {@link ProjectOperation}s the orchestrator assembles into the same validated
 * patch pipeline — so it flows over MCP and through agent mode unchanged.
 */
export function projectMutateTool<S extends z.ZodType>(
  base: ToolBase,
  schema: S,
  buildOps: (args: z.infer<S>, ctx: ToolContext) => ProjectOperation[],
): ToolSpec {
  return {
    ...base,
    mutates: true,
    available: true,
    kind: 'mutate',
    parameters: jsonSchema(schema),
    parse: (rawArgs) => parseToolArgs(schema, rawArgs),
    buildOps: (rawArgs, ctx) => buildOps(parseToolArgs(schema, rawArgs), ctx),
  };
}

/** A side-effecting request the host performs (render/export). No patch. */
export function actionTool<S extends z.ZodType>(base: ToolBase, schema: S): ToolSpec {
  return {
    ...base,
    mutates: false,
    available: true,
    kind: 'action',
    parameters: jsonSchema(schema),
    parse: (rawArgs) => parseToolArgs(schema, rawArgs),
  };
}

/**
 * A question put to the human driving the run, which blocks the turn until they answer
 * (P12). Non-mutating and available — but unlike every other kind it is `hostUiOnly`:
 * only a surface with a real editor in front of it can resolve one.
 */
export function askTool<S extends z.ZodType>(base: ToolBase, schema: S): ToolSpec {
  return {
    ...base,
    mutates: false,
    available: true,
    kind: 'ask',
    hostUiOnly: true,
    parameters: jsonSchema(schema),
    parse: (rawArgs) => parseToolArgs(schema, rawArgs),
  };
}

/**
 * An ffmpeg-backed analysis the host executes against the media (silence/scene
 * detection). Non-mutating and available — the engine capability exists — but,
 * like an {@link actionTool}, it carries no in-process `read`/`buildOps`: the
 * render engine is Python-only (render-vs-preview rule), so the host/sidecar runs
 * it and returns the data. Args are still schema-validated here.
 */
export function analysisTool<S extends z.ZodType>(base: ToolBase, schema: S): ToolSpec {
  return {
    ...base,
    mutates: false,
    available: true,
    kind: 'analysis',
    parameters: jsonSchema(schema),
    parse: (rawArgs) => parseToolArgs(schema, rawArgs),
  };
}

/** A tool whose engine does not exist yet — registered but not invokable. */
export function unavailableTool(base: ToolBase, mutates: boolean): ToolSpec {
  return {
    ...base,
    mutates,
    available: false,
    kind: 'unavailable',
    parameters: jsonSchema(noArgs),
    parse: (rawArgs) => noArgs.parse(rawArgs),
  };
}
