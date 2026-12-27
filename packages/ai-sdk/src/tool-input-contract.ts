import {
  AUDIO_PARAMETER_CONTRACTS,
  CLIP_BLUR_EFFECT_TYPE,
  CLIP_STRETCH_PROPERTIES,
  CLIP_TRANSFORM_PROPERTIES,
  COLOR_GRADE_PARAMETER_CONTRACTS,
  MAX_CLIP_BLUR_AMOUNT,
  transitionEligibility,
} from '@framepilot/editor-core';
import { findEffect } from '@framepilot/timeline-schema/effect-catalog';
import { paramsForKind } from '@framepilot/timeline-schema/effect-params';
import type { ToolParameterSchema, ToolSpec } from './tool-registry.js';

const ORDERED_WINDOW_TOOLS = new Set(['get_transcript', 'get_mapped_transcript', 'get_clips']);
const ORDERED_START_END_TOOLS = new Set([
  'trim_clip',
  'delete_range',
  'ripple_delete',
  'add_clip',
  'add_text_layer',
  'add_caption_layer',
  'resize_effect',
]);

export class ToolInputContractError extends Error {
  public constructor(
    public readonly toolName: string,
    message: string,
  ) {
    super(message);
    this.name = 'ToolInputContractError';
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function assertOrdered(
  toolName: string,
  value: Record<string, unknown>,
  startField: string,
  endField: string,
): void {
  const start = value[startField];
  const end = value[endField];
  if (typeof start === 'number' && typeof end === 'number' && end <= start) {
    throw new ToolInputContractError(
      toolName,
      `${toolName} requires ${endField} > ${startField} when both are provided. ` +
        `You gave ${startField} ${String(start)} and ${endField} ${String(end)}.` +
        durationHint(startField, endField, start, end),
    );
  }
}

/**
 * The one mistake behind almost every ordered-range rejection: `end` read as a LENGTH.
 *
 * A positive `end` below `start` is not a typo, it is a different model of the field —
 * "a six second clip at 44s" sent as `start: 44, end: 6`. Run `137d8fd0` sent exactly
 * that three times to `add_clip` (`44/6`, `44/14.233`, `60/15`), each time reading back
 * a sentence that restated the rule it had not understood. Naming the value it should
 * have sent is what turns the refusal into a correction.
 *
 * Only offered when `end` is a plausible duration — positive and shorter than `start`.
 * A negative or zero `end` is a different mistake and gets no guess.
 */
function durationHint(startField: string, endField: string, start: number, end: number): string {
  if (!(end > 0) || !(start > 0)) return '';
  return (
    ` ${endField} is a position on the same timeline as ${startField}, not a length — ` +
    `for a ${String(end)}s span starting at ${String(start)}, pass ${endField}: ` +
    `${String(Number((start + end).toFixed(6)))}.`
  );
}

function assertMapTime(value: Record<string, unknown>): void {
  const hasSource = typeof value.sourceTime === 'number';
  const hasSequence = typeof value.sequenceTime === 'number';
  const hasAsset = typeof value.assetId === 'string' && value.assetId.trim() !== '';
  if (hasSource && hasSequence) {
    throw new ToolInputContractError(
      'map_time',
      'map_time accepts exactly one time domain: sourceTime or sequenceTime, never both.',
    );
  }
  if (hasAsset && !hasSource) {
    throw new ToolInputContractError('map_time', 'map_time assetId is only valid with sourceTime.');
  }
}

/** The stretch multipliers size a layer on one axis, so like `scale` they must stay > 0. */
const STRETCH_KEYFRAME_PROPERTIES = new Set<string>(CLIP_STRETCH_PROPERTIES);

function assertKeyframes(value: Record<string, unknown>): void {
  if (!Array.isArray(value.keyframes)) return;
  const supported = new Set<string>(CLIP_TRANSFORM_PROPERTIES);
  for (const [index, raw] of value.keyframes.entries()) {
    const keyframe = record(raw);
    if (!keyframe) continue;
    const property = keyframe.property;
    if (typeof property !== 'string' || !supported.has(property)) {
      throw new ToolInputContractError(
        'add_keyframes',
        `keyframes[${String(index)}].property must be one of ${CLIP_TRANSFORM_PROPERTIES.join(', ')}.`,
      );
    }
    const amount = keyframe.value;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) continue;
    if (property === 'scale' && amount <= 0) {
      throw new ToolInputContractError('add_keyframes', 'Scale keyframe values must be > 0.');
    }
    if (STRETCH_KEYFRAME_PROPERTIES.has(property) && amount <= 0) {
      throw new ToolInputContractError(
        'add_keyframes',
        `${property} is a stretch multiplier (1 = none); its keyframe values must be > 0.`,
      );
    }
    if (property === 'opacity' && (amount < 0 || amount > 1)) {
      throw new ToolInputContractError(
        'add_keyframes',
        'Opacity keyframe values must be within 0..1.',
      );
    }
  }
}

function assertColorGrade(value: Record<string, unknown>): void {
  const type = typeof value.type === 'string' ? value.type : 'color_grade';
  if (type !== 'color_grade' && type !== 'lut' && type !== CLIP_BLUR_EFFECT_TYPE) {
    throw new ToolInputContractError(
      'apply_color_grade',
      `Unsupported color effect type "${type}". Use color_grade, lut or blur. Position, ` +
        'scale and rotation are not grades — they come from keyframes (add_keyframes, punch_in).',
    );
  }
  const params = record(value.params) ?? {};
  if (type === CLIP_BLUR_EFFECT_TYPE) {
    assertClipBlur(params);
    return;
  }
  if (type === 'lut') {
    const path = params.path;
    if (typeof path !== 'string' || path.trim() === '') {
      throw new ToolInputContractError('apply_color_grade', 'A LUT grade requires params.path.');
    }
    return;
  }
  for (const [name, raw] of Object.entries(params)) {
    const contract = COLOR_GRADE_PARAMETER_CONTRACTS[name];
    if (!contract) {
      throw new ToolInputContractError(
        'apply_color_grade',
        `Unknown color-grade parameter "${name}".`,
      );
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new ToolInputContractError('apply_color_grade', `${name} must be a finite number.`);
    }
    if (raw < contract.min || raw > contract.max) {
      throw new ToolInputContractError(
        'apply_color_grade',
        `${name} must be within ${String(contract.min)}..${String(contract.max)}.`,
      );
    }
  }
}

/**
 * A whole-clip blur takes exactly one parameter, `amount`, inside the range both renderers
 * clamp to (`editor-core/clip-blur.ts`, `render/clip_blur.py`). Refused rather than clamped:
 * a model that sent 0.5 meant something the renderer would silently halve.
 */
function assertClipBlur(params: Record<string, unknown>): void {
  for (const name of Object.keys(params)) {
    if (name !== 'amount') {
      throw new ToolInputContractError(
        'apply_color_grade',
        `Unknown blur parameter "${name}". A blur takes params.amount only.`,
      );
    }
  }
  const amount = params.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new ToolInputContractError(
      'apply_color_grade',
      'A blur requires params.amount, a finite number.',
    );
  }
  if (amount < 0 || amount > MAX_CLIP_BLUR_AMOUNT) {
    throw new ToolInputContractError(
      'apply_color_grade',
      `params.amount must be within 0..${String(MAX_CLIP_BLUR_AMOUNT)}.`,
    );
  }
}

function assertAudio(value: Record<string, unknown>): void {
  const { min, max } = AUDIO_PARAMETER_CONTRACTS.gainDb;
  const clips = Array.isArray(value.clips) ? value.clips : [];
  const gains = [value.gainDb, ...clips.map((clip) => record(clip)?.gainDb)];
  if (gains.some((gain) => typeof gain === 'number' && (gain < min || gain > max))) {
    throw new ToolInputContractError(
      'adjust_audio',
      `gainDb must be within ${String(min)}..${String(max)} dB.`,
    );
  }
}

function assertTrackerRegion(value: Record<string, unknown>): void {
  const region = record(value.region);
  if (!region) return;
  const x = region.x;
  const y = region.y;
  const width = region.width;
  const height = region.height;
  if (![x, y, width, height].every((item) => typeof item === 'number' && Number.isFinite(item))) {
    return;
  }
  const nx = x as number;
  const ny = y as number;
  const nw = width as number;
  const nh = height as number;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1 || nw <= 0 || nw > 1 || nh <= 0 || nh > 1) {
    throw new ToolInputContractError(
      'track_object',
      'region must use normalized 0..1 frame fractions with positive width/height.',
    );
  }
  if (nx + nw > 1 || ny + nh > 1) {
    throw new ToolInputContractError(
      'track_object',
      'region must stay inside the normalized frame.',
    );
  }
}

function assertEffectParams(value: Record<string, unknown>): void {
  const effectId = value.effectId;
  if (typeof effectId !== 'string') return;
  const entry = findEffect(effectId);
  if (!entry) return;
  const params = record(value.params);
  if (!params) return;
  const declared = new Map(
    paramsForKind(entry.kind).map((descriptor) => [descriptor.name, descriptor]),
  );
  for (const [name, raw] of Object.entries(params)) {
    const descriptor = declared.get(name);
    if (!descriptor) {
      throw new ToolInputContractError(
        'apply_effect',
        `Effect "${effectId}" has no parameter "${name}". Call discover_effects and use only returned parameter names.`,
      );
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new ToolInputContractError('apply_effect', `${name} must be a finite number.`);
    }
    if (raw < descriptor.min || raw > descriptor.max) {
      throw new ToolInputContractError(
        'apply_effect',
        `${name} must be within ${String(descriptor.min)}..${String(descriptor.max)} for effect "${effectId}" (got ${String(raw)}).`,
      );
    }
  }
}

/**
 * Per-ENTRY ordering for a batch placement.
 *
 * `assertOrdered` reads top-level fields only, so listing `add_clips` beside `add_clip`
 * would check nothing. The failure has to name the entry: `contractRejectionMessage`
 * deliberately strips the operation index from a contract rejection (on the singular tools
 * the index is always 0), so without this a sixty-entry batch is refused with no way to
 * tell which entry was wrong — and the tool description promises the opposite. Mirrors
 * `contract_overrides.py#_AddClipEntry._ordered`.
 */
function assertAddClipsEntries(value: Record<string, unknown>): void {
  const clips = value.clips;
  if (!Array.isArray(clips)) return;
  clips.forEach((raw, index) => {
    const clip = record(raw);
    if (!clip) return;
    const { start, end } = clip;
    if (typeof start === 'number' && typeof end === 'number' && end <= start) {
      throw new ToolInputContractError(
        'add_clips',
        `add_clips entry ${String(index)}: end must be greater than start ` +
          `(got start ${String(start)}, end ${String(end)}).`,
      );
    }
  });
}

export function assertToolInputSemantics(toolName: string, parsed: unknown): void {
  const value = record(parsed);
  if (!value) return;
  if (ORDERED_WINDOW_TOOLS.has(toolName)) assertOrdered(toolName, value, 'start', 'end');
  if (ORDERED_START_END_TOOLS.has(toolName)) assertOrdered(toolName, value, 'start', 'end');
  if (toolName === 'add_clips') assertAddClipsEntries(value);
  if (toolName === 'apply_effect' || toolName === 'punch_in') {
    assertOrdered(toolName, value, 'startTime', 'endTime');
  }
  if (toolName === 'map_time') assertMapTime(value);
  if (toolName === 'add_keyframes') assertKeyframes(value);
  if (toolName === 'apply_color_grade') assertColorGrade(value);
  if (toolName === 'adjust_audio') assertAudio(value);
  if (toolName === 'track_object') assertTrackerRegion(value);
  if (toolName === 'apply_effect') assertEffectParams(value);
}

function parseWithContract(tool: ToolSpec, rawArgs: unknown): unknown {
  const parsed = tool.parse(rawArgs);
  assertToolInputSemantics(tool.name, parsed);
  return parsed;
}

export function parseToolArguments(tool: ToolSpec, rawArgs: unknown): unknown {
  return parseWithContract(tool, rawArgs);
}

function mapTimeParameters(): ToolParameterSchema {
  const time = { type: 'number', minimum: 0 };
  // A flat object, not a top-level oneOf: Anthropic's Messages API rejects
  // oneOf/anyOf/allOf directly under `input_schema`. The real mutual-exclusivity
  // rule (sourceTime+assetId XOR sequenceTime XOR neither) is enforced at runtime
  // by `assertMapTime`, not by the advertised schema, so it is safe to describe
  // the constraint in prose here.
  return {
    type: 'object',
    description:
      'Give sourceTime (with assetId) or sequenceTime, never both; neither returns the whole map.',
    properties: {
      sourceTime: { ...time, description: 'Seconds into the source file.' },
      assetId: { type: 'string', description: 'The source file; only with sourceTime.' },
      sequenceTime: { ...time, description: 'Seconds on the timeline.' },
    },
    additionalProperties: false,
  };
}

function withDescription(
  parameters: ToolParameterSchema,
  description: string,
): ToolParameterSchema {
  return { ...parameters, description };
}

function objectProperties(parameters: ToolParameterSchema): Record<string, unknown> {
  const properties = parameters.properties;
  return typeof properties === 'object' && properties !== null && !Array.isArray(properties)
    ? { ...(properties as Record<string, unknown>) }
    : {};
}

function keyframeParameters(parameters: ToolParameterSchema): ToolParameterSchema {
  const properties = objectProperties(parameters);
  const keyframes = record(properties.keyframes);
  const items = record(keyframes?.items);
  const itemProperties = objectProperties(items ?? {});
  itemProperties.property = { type: 'string', enum: [...CLIP_TRANSFORM_PROPERTIES] };
  return {
    ...parameters,
    properties: {
      ...properties,
      keyframes: { ...(keyframes ?? {}), items: { ...(items ?? {}), properties: itemProperties } },
    },
  };
}

function colorGradeParameters(parameters: ToolParameterSchema): ToolParameterSchema {
  const properties = objectProperties(parameters);
  properties.type = { type: 'string', enum: ['color_grade', 'lut', CLIP_BLUR_EFFECT_TYPE] };
  return { ...parameters, properties };
}

function audioParameters(parameters: ToolParameterSchema): ToolParameterSchema {
  const properties = objectProperties(parameters);
  properties.gainDb = {
    type: 'number',
    minimum: AUDIO_PARAMETER_CONTRACTS.gainDb.min,
    maximum: AUDIO_PARAMETER_CONTRACTS.gainDb.max,
  };
  return { ...parameters, properties };
}

function trackerParameters(parameters: ToolParameterSchema): ToolParameterSchema {
  const properties = objectProperties(parameters);
  const region = record(properties.region);
  const regionProperties = objectProperties(region ?? {});
  regionProperties.x = { type: 'number', minimum: 0, maximum: 1 };
  regionProperties.y = { type: 'number', minimum: 0, maximum: 1 };
  regionProperties.width = { type: 'number', exclusiveMinimum: 0, maximum: 1 };
  regionProperties.height = { type: 'number', exclusiveMinimum: 0, maximum: 1 };
  properties.region = { ...(region ?? {}), properties: regionProperties };
  return { ...parameters, properties };
}

/**
 * `set_caption_style` takes the same style object as `set_track_caption_style`, and the two
 * are always loaded together (the captions domain). The object is about 820 tokens; listing
 * it in both was 820 tokens of every captions turn spent saying the same thing twice. The
 * track tool is the one a caption pass actually styles with, so it keeps the fields and the
 * per-cue override points at it. Validation is unchanged — it runs off the Zod schema.
 */
function captionCueStyleParameters(parameters: ToolParameterSchema): ToolParameterSchema {
  const properties = objectProperties(parameters);
  properties.captionStyle = {
    anyOf: [
      {
        type: 'object',
        description:
          "The same fields as set_track_caption_style's captionStyle; send only what this " +
          'cue overrides.',
      },
      { type: 'null' },
    ],
  };
  return { ...parameters, properties };
}

/** One long closed list of names that a tool takes but another tool lists. */
interface NamesListedElsewhere {
  /** Property path from the tool's arguments to the enum (`['style', 'fontFamily']`). */
  readonly path: readonly string[];
  /** What a name is, in the words the description uses. */
  readonly what: string;
  /** The tool whose schema lists the names. */
  readonly listedBy: string;
}

/**
 * Long closed lists that are ADVERTISED once, by the tool that draws with them.
 *
 * The 92 bundled font families are about 300 tokens and the 74 designed text styles about
 * 220. Four tools carried the fonts and two the styles — `measure_subject` among them,
 * which is in the always-on set, so every turn of every run paid for a font list it almost
 * never used. Each tool here is only ever used beside the one it points at
 * (`set_text_style` restyles what `add_text_layer` made, in the same domain;
 * `measure_subject` takes a font only to plan `put_text_behind_subject`), so the names are
 * on the model's screen exactly when it needs them, once.
 *
 * Only the advertisement changes. The Zod schema still holds the enum, so a name outside
 * the list is refused and the refusal lists the valid names — and the cross-language
 * parity fixture, which reads the Zod-derived schema, is untouched.
 */
const NAMES_LISTED_ELSEWHERE: Readonly<Record<string, readonly NamesListedElsewhere[]>> = {
  set_text_style: [
    { path: ['style'], what: 'designed text overlay style id', listedBy: 'add_text_layer' },
    { path: ['fontFamily'], what: 'bundled font family', listedBy: 'add_text_layer' },
  ],
  // The top-level `fontFamily` beside it carries the list.
  add_text_layer: [
    { path: ['lines', 'fontFamily'], what: 'bundled font family', listedBy: '`fontFamily`' },
  ],
  measure_subject: [
    {
      path: ['style', 'fontFamily'],
      what: 'bundled font family',
      listedBy: 'put_text_behind_subject',
    },
  ],
};

/** `node` with the property at `path` (a list steps into its items) replaced; untouched when absent. */
function withProperty(
  node: ToolParameterSchema,
  path: readonly string[],
  replacement: Record<string, unknown>,
): ToolParameterSchema {
  const [head, ...rest] = path;
  if (head === undefined) return node;
  const items = record((node as Record<string, unknown>).items);
  if (items) {
    return { ...node, items: withProperty(items as ToolParameterSchema, path, replacement) };
  }
  const properties = objectProperties(node);
  const child = record(properties[head]);
  if (!child) return node;
  properties[head] =
    rest.length === 0 ? replacement : withProperty(child as ToolParameterSchema, rest, replacement);
  return { ...node, properties };
}

function withNamesListedElsewhere(tool: ToolSpec): ToolParameterSchema {
  const references = NAMES_LISTED_ELSEWHERE[tool.name] ?? [];
  return references.reduce<ToolParameterSchema>(
    (parameters, { path, what, listedBy }) =>
      withProperty(parameters, path, {
        type: 'string',
        description: `A ${what}; ${listedBy} lists them.`,
      }),
    tool.parameters,
  );
}

export function contractedToolParameters(tool: ToolSpec): ToolParameterSchema {
  const parameters = withNamesListedElsewhere(tool);
  if (tool.name === 'map_time') return mapTimeParameters();
  if (tool.name === 'set_caption_style') return captionCueStyleParameters(parameters);
  if (tool.name === 'add_keyframes') return keyframeParameters(parameters);
  if (tool.name === 'apply_color_grade') return colorGradeParameters(parameters);
  if (tool.name === 'adjust_audio') return audioParameters(parameters);
  if (tool.name === 'track_object') return trackerParameters(parameters);
  if (ORDERED_WINDOW_TOOLS.has(tool.name) || ORDERED_START_END_TOOLS.has(tool.name)) {
    // Short on purpose: it rides in the schema of a dozen tools, most of them always loaded.
    return withDescription(parameters, 'end must be greater than start.');
  }
  if (tool.name === 'apply_effect' || tool.name === 'punch_in') {
    return withDescription(parameters, 'endTime must be greater than startTime.');
  }
  return parameters;
}

function assertNoTransitionClamp(
  parsed: unknown,
  ctx: Parameters<NonNullable<ToolSpec['buildOps']>>[1],
): void {
  const value = record(parsed);
  if (!value) return;
  const fromClipId = value.fromClipId;
  const toClipId = value.toClipId;
  const durationSeconds = value.durationSeconds;
  const kind = value.kind;
  if (
    typeof fromClipId !== 'string' ||
    typeof toClipId !== 'string' ||
    typeof durationSeconds !== 'number' ||
    typeof kind !== 'string'
  ) {
    return;
  }
  const eligibility = transitionEligibility(ctx.project.timeline, {
    fromClipId,
    toClipId,
    durationSeconds,
    kind,
  });
  if (!eligibility.ok) throw new ToolInputContractError('add_transition', eligibility.detail);
  if (eligibility.clampedFrom !== undefined) {
    throw new ToolInputContractError(
      'add_transition',
      `Requested ${String(eligibility.clampedFrom)}s, but this cut can carry at most ${String(eligibility.durationSeconds)}s. Retry with durationSeconds <= ${String(eligibility.durationSeconds)} so the applied value is explicit.`,
    );
  }
}

const wrapped = new WeakMap<object, ToolSpec>();

/**
 * Return a complete immutable tool contract. The original registry object is never
 * mutated, so behavior cannot depend on which module happened to import first.
 */
export function withToolInputContract(tool: ToolSpec): ToolSpec {
  const cached = wrapped.get(tool);
  if (cached) return cached;

  const parse = (rawArgs: unknown): unknown => parseWithContract(tool, rawArgs);
  const originalRead = tool.read;
  const originalBuildOps = tool.buildOps;
  const contracted: ToolSpec = Object.freeze({
    ...tool,
    parameters: contractedToolParameters(tool),
    parse,
    ...(originalRead
      ? {
          read: (rawArgs: unknown, ctx: Parameters<NonNullable<ToolSpec['read']>>[1]) =>
            originalRead(parse(rawArgs), ctx),
        }
      : {}),
    ...(originalBuildOps
      ? {
          buildOps: (rawArgs: unknown, ctx: Parameters<NonNullable<ToolSpec['buildOps']>>[1]) => {
            const parsed = parse(rawArgs);
            if (tool.name === 'add_transition') assertNoTransitionClamp(parsed, ctx);
            return originalBuildOps(parsed, ctx);
          },
        }
      : {}),
  });
  wrapped.set(tool, contracted);
  return contracted;
}
