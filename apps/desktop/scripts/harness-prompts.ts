/**
 * `--save-prompts`: the exact text of every model request a harness run sends, and of its reply.
 *
 * A debugging aid of the headless harness only. The desktop app has no counterpart, so the
 * rule that `agent-run.ts` mirrors `electron/main.ts` does not cover this file.
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildRequestManifest,
  type AiCompletionRequest,
  type AiImage,
  type AiProvider,
  type AiResponse,
  type ContextManifest,
  type ProviderChunk,
  type ToolCall,
  type ToolDescriptor,
} from '@framepilot/ai-sdk';

/** The sizes of one reply. The token counts are absent when the provider reported none. */
export interface ResponseSizes {
  readonly textChars: number;
  /** Thinking the provider streamed as text. 0 does not mean the model did not think. */
  readonly reasoningChars: number;
  readonly toolCalls: number;
  /** Compact JSON arguments plus the tool names. */
  readonly toolArgChars: number;
  readonly toolArgCharsByName: Readonly<Record<string, number>>;
  readonly toolCallsByName: Readonly<Record<string, number>>;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  /** Wall time of the attempt that succeeded. */
  readonly seconds: number;
}

/** One line of `index.json`. The reply's sizes are absent until the call succeeds. */
export interface SavedPrompt extends Partial<ResponseSizes> {
  readonly n: number;
  readonly requestId: string;
  readonly messages: number;
  readonly chars: number;
  readonly images: number;
  readonly tools: number;
  readonly toolChars: number;
}

/** The id of a call no context manifest has named (yet, or at all). */
export const UNLABELLED_REQUEST = 'unlabelled';

const CALL_NUMBER_DIGITS = 3;
/** An estimate for JSON, which splits into more tokens than prose does. Not a tokenizer. */
const CHARS_PER_JSON_TOKEN = 3.2;
/** The usual estimate for English prose. */
const CHARS_PER_TEXT_TOKEN = 4;
const TOP_TOOLS = 10;
const MS_PER_SECOND = 1000;

const toolChars = (tool: ToolDescriptor): number => JSON.stringify(tool).length;

const imageLine = (image: AiImage): string => {
  const size = `${String(image.width ?? '?')}x${String(image.height ?? '?')}`;
  return `[image ${size}${image.label === undefined ? '' : ` ${image.label}`}]`;
};

/** The sizes of one request, as `index.json` lists them. */
export function describePrompt(
  n: number,
  requestId: string,
  request: AiCompletionRequest,
): SavedPrompt {
  const tools = request.tools ?? [];
  return {
    n,
    requestId,
    messages: request.messages.length,
    chars: request.messages.reduce((sum, message) => sum + message.content.length, 0),
    images: request.messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0),
    tools: tools.length,
    toolChars: tools.reduce((sum, tool) => sum + toolChars(tool), 0),
  };
}

/**
 * One request as a readable file: the tools by size, then every message verbatim.
 *
 * @param request - The request as handed to the provider.
 * @param fixedEffort - The provider's configured effort, which overrides the request's own.
 */
export function formatPrompt(request: AiCompletionRequest, fixedEffort?: string): string {
  const tools = request.tools ?? [];
  const effort =
    fixedEffort === undefined
      ? (request.reasoningEffort ?? 'not set')
      : `${fixedEffort} (fixed by the provider's config)`;
  const head = [
    `Reasoning effort: ${effort}`,
    '',
    `## Tools (${String(tools.length)})`,
    '',
    ...tools.map((tool) => `- ${tool.name}: ${String(toolChars(tool))} chars`),
  ].join('\n');
  const messages = request.messages.map((message, index) => {
    const images = message.images ?? [];
    const heading = [
      `## Message ${String(index)}: ${message.role}`,
      ...(message.cacheBoundary === true ? ['cacheBoundary'] : []),
      ...(message.historyBoundary === true ? ['historyBoundary'] : []),
      `${String(message.content.length)} chars`,
      `${String(images.length)} images`,
    ].join(' | ');
    return [heading, '', message.content, ...images.map(imageLine)].join('\n');
  });
  return `${[head, ...messages].join('\n\n')}\n`;
}

/** One reply as the provider gave it, with the time it took. */
interface CapturedResponse extends AiResponse {
  readonly seconds: number;
}

const argumentsText = (call: ToolCall): string => JSON.stringify(call.arguments);

const secondsSince = (startedAt: number): number =>
  Math.round(performance.now() - startedAt) / MS_PER_SECOND;

/** The sizes of one reply, as `index.json` lists them. */
export function describeResponse(response: CapturedResponse): ResponseSizes {
  const { text, reasoning = '', toolCalls = [], usage = {}, seconds } = response;
  const charsByName: Record<string, number> = {};
  const callsByName: Record<string, number> = {};
  for (const call of toolCalls) {
    const chars = call.name.length + argumentsText(call).length;
    charsByName[call.name] = (charsByName[call.name] ?? 0) + chars;
    callsByName[call.name] = (callsByName[call.name] ?? 0) + 1;
  }
  const { inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens } = usage;
  return {
    textChars: text.length,
    reasoningChars: reasoning.length,
    toolCalls: toolCalls.length,
    toolArgChars: Object.values(charsByName).reduce((sum, chars) => sum + chars, 0),
    toolArgCharsByName: charsByName,
    toolCallsByName: callsByName,
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadInputTokens === undefined ? {} : { cacheReadTokens: cacheReadInputTokens }),
    ...(cacheCreationInputTokens === undefined
      ? {}
      : { cacheWriteTokens: cacheCreationInputTokens }),
    seconds,
  };
}

/** One reply as a readable file: the visible text verbatim, then every tool call in order. */
export function formatResponse(response: Pick<AiResponse, 'text' | 'toolCalls'>): string {
  const calls = (response.toolCalls ?? []).map(
    (call, index) => `## Tool call ${String(index + 1)}: ${call.name}\n\n${argumentsText(call)}`,
  );
  return `${[response.text, ...calls].join('\n\n')}\n`;
}

/** What a run's output tokens were spent on, as far as the replies can say. */
export interface ResponseSummary {
  readonly requests: number;
  /** Requests whose reply was saved. The rest failed, were stopped, or were still running. */
  readonly responses: number;
  /** Replies with no usage. Any of these make `unexplainedOutputTokens` too low. */
  readonly responsesWithoutUsage: number;
  readonly textChars: number;
  readonly reasoningChars: number;
  readonly toolCalls: number;
  readonly toolArgChars: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly seconds: number;
  readonly argTokensEstimate: number;
  readonly textTokensEstimate: number;
  /** Output that is neither text nor arguments: thinking and wire overhead. */
  readonly unexplainedOutputTokens: number;
  readonly topTools: readonly {
    readonly name: string;
    readonly calls: number;
    readonly argChars: number;
  }[];
}

/** The totals over `index.json`, as `summary.json` lists them. */
export function summarizeResponses(rows: readonly SavedPrompt[]): ResponseSummary {
  const responses = rows.filter((row) => row.seconds !== undefined);
  const total = (sizeOf: (row: SavedPrompt) => number | undefined): number =>
    responses.reduce((sum, row) => sum + (sizeOf(row) ?? 0), 0);
  const textChars = total((row) => row.textChars);
  const toolArgChars = total((row) => row.toolArgChars);
  const outputTokens = total((row) => row.outputTokens);
  const argTokensEstimate = Math.round(toolArgChars / CHARS_PER_JSON_TOKEN);
  const textTokensEstimate = Math.round(textChars / CHARS_PER_TEXT_TOKEN);
  const names = new Set(responses.flatMap((row) => Object.keys(row.toolArgCharsByName ?? {})));
  return {
    requests: rows.length,
    responses: responses.length,
    responsesWithoutUsage: responses.filter((row) => row.outputTokens === undefined).length,
    textChars,
    reasoningChars: total((row) => row.reasoningChars),
    toolCalls: total((row) => row.toolCalls),
    toolArgChars,
    inputTokens: total((row) => row.inputTokens),
    outputTokens,
    cacheReadTokens: total((row) => row.cacheReadTokens),
    cacheWriteTokens: total((row) => row.cacheWriteTokens),
    seconds: Math.round(total((row) => row.seconds) * MS_PER_SECOND) / MS_PER_SECOND,
    argTokensEstimate,
    textTokensEstimate,
    unexplainedOutputTokens: outputTokens - argTokensEstimate - textTokensEstimate,
    topTools: [...names]
      .map((name) => ({
        name,
        calls: total((row) => row.toolCallsByName?.[name]),
        argChars: total((row) => row.toolArgCharsByName?.[name]),
      }))
      .sort((a, b) => b.argChars - a.argChars)
      .slice(0, TOP_TOOLS),
  };
}

/** `007-turn_1_assistant_seg-2.md`: call order first, then the id made safe for a file name. */
export function promptFileName(n: number, requestId: string): string {
  const safeId = requestId.replace(/[^A-Za-z0-9._-]+/g, '_');
  return `${String(n).padStart(CALL_NUMBER_DIGITS, '0')}-${safeId}.md`;
}

/** The reply's file, beside its request's: `007-turn_1_assistant_seg-2.response.md`. */
export function responseFileName(n: number, requestId: string): string {
  return promptFileName(n, requestId).replace(/\.md$/, '.response.md');
}

/** The part of a `context_usage` manifest that says which request it describes. */
export type RequestIdentity = Pick<ContextManifest, 'requestId'> & {
  readonly usage: Pick<ContextManifest['usage'], 'estimatedInputTokensBeforeSend'>;
};

/** The input estimate the run's own manifest carries for `request`. */
function estimatedInputOf(request: AiCompletionRequest): number {
  return buildRequestManifest({
    requestId: UNLABELLED_REQUEST,
    // The capacity fields do not reach the input estimate.
    contextWindow: 0,
    windowSource: 'provider_default',
    reservedOutputTokens: 0,
    request,
  }).usage.estimatedInputTokensBeforeSend;
}

/**
 * `source`, every chunk passed on as it arrives. The reply is handed to `save` once the consumer
 * has taken the last chunk, so writing it holds nothing up. A stream with no `done` has no reply.
 */
async function* observeStream(
  source: AsyncIterable<ProviderChunk>,
  startedAt: number,
  save: (response: CapturedResponse) => void,
): AsyncIterable<ProviderChunk> {
  let text = '';
  let reasoning = '';
  const toolCalls: ToolCall[] = [];
  let usage: AiResponse['usage'];
  let response: CapturedResponse | undefined;
  try {
    for await (const chunk of source) {
      if (chunk.type === 'text-delta') text += chunk.text;
      else if (chunk.type === 'reasoning-delta') reasoning += chunk.text;
      else if (chunk.type === 'tool-call') toolCalls.push(chunk.call);
      else if (chunk.type === 'usage') usage = { ...usage, ...chunk.usage };
      else {
        response = {
          // A provider may stream no deltas and carry the whole text here.
          text: chunk.text || text,
          reasoning,
          toolCalls,
          ...(usage === undefined ? {} : { usage }),
          seconds: secondsSince(startedAt),
        };
      }
      yield chunk;
    }
  } finally {
    if (response !== undefined) save(response);
  }
}

/** Where a request's row is, and how many times it has been sent. */
interface SentRequest {
  readonly index: number;
  attempts: number;
}

/**
 * Writes each request as it is sent and each reply as it ends, with the totals so far, so a run
 * the watchdog kills still leaves them.
 *
 * A provider is not told the request id; only the run's `context_usage` manifests carry it, and
 * they reach the host before, during or after the call. Order therefore cannot pair them. The
 * input estimate can: the manifest computes it from the same request, so it is recomputed here
 * and the oldest unnamed call with that figure takes the id.
 */
export class PromptRecorder {
  private readonly saved: SavedPrompt[] = [];
  private readonly estimates: number[] = [];
  private readonly sent = new WeakMap<AiCompletionRequest, SentRequest>();
  private readonly seenIds = new Set<string>();
  /** Manifests that arrived before their call, in order. */
  private readonly early: RequestIdentity[] = [];

  public constructor(
    private readonly dir: string,
    private readonly onError: (error: unknown) => void,
  ) {
    mkdirSync(dir, { recursive: true });
  }

  /** Name the call this published manifest describes. A later manifest with the same id is its update. */
  public noteManifest(manifest: RequestIdentity): void {
    const { requestId, usage } = manifest;
    if (this.seenIds.has(requestId)) return;
    this.seenIds.add(requestId);
    const index = this.saved.findIndex(
      (entry, at) =>
        entry.requestId === UNLABELLED_REQUEST &&
        this.estimates[at] === usage.estimatedInputTokensBeforeSend,
    );
    const call = this.saved[index];
    if (call === undefined) {
      this.early.push(manifest);
      return;
    }
    this.guard(() => {
      renameSync(
        path.join(this.dir, promptFileName(call.n, UNLABELLED_REQUEST)),
        path.join(this.dir, promptFileName(call.n, requestId)),
      );
      const response = path.join(this.dir, responseFileName(call.n, UNLABELLED_REQUEST));
      if (existsSync(response)) {
        renameSync(response, path.join(this.dir, responseFileName(call.n, requestId)));
      }
      this.saved[index] = { ...call, requestId };
      this.writeIndex();
    });
  }

  /**
   * `provider` with every request saved before it is sent and every reply after it. A proxy, so its name, model and any
   * other member still read as the provider's own, and a missing `stream` stays missing.
   */
  public wrap(provider: AiProvider, fixedEffort?: string): AiProvider {
    return new Proxy(provider, {
      get: (target, property) => {
        const member: unknown = Reflect.get(target, property, target);
        if (typeof member !== 'function') return member;
        if (property !== 'complete' && property !== 'stream') return member.bind(target) as unknown;
        return (request: AiCompletionRequest, signal?: AbortSignal): unknown => {
          const save = this.record(request, fixedEffort);
          const startedAt = performance.now();
          const reply = member.call(target, request, signal) as unknown;
          if (property === 'stream') {
            return observeStream(reply as AsyncIterable<ProviderChunk>, startedAt, save);
          }
          // Watched on the side: the caller gets the provider's own promise, and its failure.
          (reply as Promise<AiResponse>).then(
            (response) => save({ ...response, seconds: secondsSince(startedAt) }),
            () => undefined,
          );
          return reply;
        };
      },
    });
  }

  /** Save the request, and return what saves the reply of this attempt at it. */
  private record(
    request: AiCompletionRequest,
    fixedEffort: string | undefined,
  ): (response: CapturedResponse) => void {
    // The resilience wrapper retries with the same request object: one request, one file.
    const sent = this.sent.get(request) ?? this.recordFirst(request, fixedEffort);
    sent.attempts += 1;
    const attempt = sent.attempts;
    return (response) => {
      // An attempt that timed out can still answer later, after its retry took over.
      if (attempt === sent.attempts) this.recordResponse(sent.index, response);
    };
  }

  private recordFirst(request: AiCompletionRequest, fixedEffort: string | undefined): SentRequest {
    const index = this.saved.length;
    const n = index + 1;
    const estimate = estimatedInputOf(request);
    const requestId = this.takeEarlyId(estimate) ?? UNLABELLED_REQUEST;
    const sent: SentRequest = { index, attempts: 0 };
    this.sent.set(request, sent);
    this.estimates.push(estimate);
    this.saved.push(describePrompt(n, requestId, request));
    this.guard(() => {
      writeFileSync(
        path.join(this.dir, promptFileName(n, requestId)),
        formatPrompt(request, fixedEffort),
      );
      this.writeIndex();
    });
    return sent;
  }

  private recordResponse(index: number, response: CapturedResponse): void {
    this.guard(() => {
      const row = this.saved[index];
      if (row === undefined) return;
      this.saved[index] = { ...row, ...describeResponse(response) };
      writeFileSync(
        path.join(this.dir, responseFileName(row.n, row.requestId)),
        formatResponse(response),
      );
      this.writeIndex();
    });
  }

  private takeEarlyId(estimate: number): string | undefined {
    const at = this.early.findIndex(
      (manifest) => manifest.usage.estimatedInputTokensBeforeSend === estimate,
    );
    return at === -1 ? undefined : this.early.splice(at, 1)[0]?.requestId;
  }

  private writeIndex(): void {
    this.writeJson('index.json', this.saved);
    this.writeJson('summary.json', summarizeResponses(this.saved));
  }

  private writeJson(name: string, value: unknown): void {
    writeFileSync(path.join(this.dir, name), `${JSON.stringify(value, null, 2)}\n`);
  }

  /** Losing a debugging file must not fail the model call being recorded. */
  private guard(write: () => void): void {
    try {
      write();
    } catch (error) {
      this.onError(error);
    }
  }
}
