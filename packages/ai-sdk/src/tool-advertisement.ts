/**
 * @framepilot/ai-sdk/tool-advertisement — the last step between a tool's contract and the
 * bytes a provider sends.
 *
 * The advertised tool block is on every model call, and on a small correction it is most of
 * what the run sends. A JSON Schema derived from Zod carries keywords that exist for a
 * validator: they do not help a model choose or fill in an argument, and the Zod schema
 * still enforces every one of them when the call arrives (`ToolSpec.parse`).
 *
 * This is deliberately separate from `withToolInputContract`. The MCP server builds its own
 * descriptors from that contract, and an external client may validate against the schema it
 * is given, so what it sees stays complete.
 */
import type { ToolParameterSchema } from './tool-registry.js';

/** One tool as a provider receives it. */
export interface AdvertisedTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: ToolParameterSchema;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Is this keyword only there for a validator?
 *
 * - `additionalProperties: false`: the listed properties already say what a call may hold.
 *   No provider runs in strict tool mode, the one consumer that would need it.
 * - `minLength`, `minimum: 0`, `minItems: 1`: "not empty" and "not negative", which every
 *   id, time and list already implies. A floor that is a real choice (0.1, 100, two items)
 *   stays.
 * - Zod writes the largest safe integer as the bounds of an unbounded one; it limits nothing.
 */
function isValidatorOnly(keyword: string, value: unknown): boolean {
  switch (keyword) {
    case 'additionalProperties':
      return value === false;
    case 'minLength':
      return true;
    case 'minimum':
      return value === 0 || value === Number.MIN_SAFE_INTEGER;
    case 'maximum':
      return value === Number.MAX_SAFE_INTEGER;
    case 'minItems':
      return value === 1;
    default:
      return false;
  }
}

/** Keywords whose value maps NAMES to schemas, so a name must never be read as a keyword. */
const SCHEMA_MAPS = new Set(['properties', '$defs', 'definitions', 'patternProperties']);

/** Keywords whose value is data, not schema. */
const LITERALS = new Set(['enum', 'const', 'default', 'examples', 'required']);

function slimSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(slimSchema);
  if (!isObject(schema)) return schema;
  const slim: JsonObject = {};
  for (const [keyword, value] of Object.entries(schema)) {
    if (isValidatorOnly(keyword, value)) continue;
    if (LITERALS.has(keyword)) slim[keyword] = value;
    else if (SCHEMA_MAPS.has(keyword) && isObject(value)) {
      slim[keyword] = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, slimSchema(child)]),
      );
    } else slim[keyword] = slimSchema(value);
  }
  return slim;
}

const slimmed = new WeakMap<object, ToolParameterSchema>();

/**
 * A tool's parameters without the keywords only a validator reads.
 *
 * @param parameters - The contracted JSON Schema; never mutated.
 * @returns The schema to advertise, memoized per input object (the block is built each turn).
 */
export function advertisedParameters(parameters: ToolParameterSchema): ToolParameterSchema {
  const cached = slimmed.get(parameters);
  if (cached) return cached;
  const slim = slimSchema(parameters) as ToolParameterSchema;
  slimmed.set(parameters, slim);
  return slim;
}

/** The tool whose own schema lists the bundled font families for every other tool. */
const FONT_LIST_OWNER = 'add_text_layer';

/** Tools that take the same font names one level down, under `style`. */
const FONT_LIST_BORROWERS: ReadonlySet<string> = new Set([
  'put_text_behind_subject',
  'measure_subject',
]);

/**
 * Advertise the 92 bundled font families once when the tool that owns them is in the list.
 *
 * Unlike `NAMES_LISTED_ELSEWHERE`, whose pairs always load together, `add_text_layer` and
 * these tools live in different domains, so whether the list is on screen depends on what
 * THIS turn advertises. A run that loaded masking without the text tools keeps the full
 * list on `put_text_behind_subject`.
 */
export function shareFontList<T extends AdvertisedTool>(tools: readonly T[]): T[] {
  if (!tools.some((tool) => tool.name === FONT_LIST_OWNER)) return [...tools];
  return tools.map((tool) =>
    FONT_LIST_BORROWERS.has(tool.name)
      ? { ...tool, parameters: withBorrowedFontList(tool.parameters) }
      : tool,
  );
}

const borrowed = new WeakMap<object, ToolParameterSchema>();

function withBorrowedFontList(parameters: ToolParameterSchema): ToolParameterSchema {
  const cached = borrowed.get(parameters);
  if (cached) return cached;
  const properties = parameters.properties as JsonObject;
  const style = properties.style as JsonObject;
  const shared: ToolParameterSchema = {
    ...parameters,
    properties: {
      ...properties,
      style: {
        ...style,
        properties: {
          ...(style.properties as JsonObject),
          fontFamily: {
            type: 'string',
            description: `A bundled font family; ${FONT_LIST_OWNER} lists them.`,
          },
        },
      },
    },
  };
  borrowed.set(parameters, shared);
  return shared;
}
