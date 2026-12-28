/**
 * OpenAI Codex-family models through the desktop Sign in with ChatGPT flow.
 *
 * This adapter only speaks the Responses API. Function calls are returned as
 * {@link ToolCall}s for FramePilot's orchestrator to validate and run; this provider never
 * owns an agent loop or executes a tool. The main process supplies its protected token
 * callback and its network transport at construction time.
 */
import { createLogger } from '@framepilot/shared-types';
import { ProviderError } from '../reliability/types.js';
import { OPENAI_CODEX_DEFAULT_MODEL, resolveOpenAiCodexEffort } from './provider-defaults.js';
import { classifyResponse, classifyStreamError, classifyThrown } from './errors.js';
import type {
  AiCompletionRequest,
  AiMessage,
  AiProvider,
  AiResponse,
  FetchLike,
  ProviderChunk,
  ProviderConfig,
  ReasoningEffort,
  ToolCall,
  ToolDescriptor,
} from './types.js';

const log = createLogger('ai-sdk:providers:openai-codex');
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const PROVIDER_NAME = 'openai-codex';

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function mapInputMessage(message: AiMessage): { role: 'user' | 'assistant'; content: string } {
  if (message.role === 'tool') {
    // Responses API function_call_output needs an upstream call id, which AiMessage does
    // not carry. Preserve the host tool result as plain input text for the next turn.
    return { role: 'user', content: `FramePilot tool result:\n${message.content}` };
  }
  return {
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: message.content,
  };
}

function toolDefinitions(tools: readonly ToolDescriptor[] | undefined): JsonObject[] | undefined {
  if (tools === undefined || tools.length === 0) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    strict: false,
  }));
}

function completionBody(
  request: AiCompletionRequest,
  model: string,
  effort: ReasoningEffort | undefined,
): JsonObject {
  const instructions = request.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n');
  const input = request.messages
    .filter((message) => message.role !== 'system')
    .map(mapInputMessage);
  const tools = toolDefinitions(request.tools);
  return {
    model,
    input,
    ...(instructions ? { instructions } : {}),
    ...(tools ? { tools } : {}),
    ...(effort ? { reasoning: { effort } } : {}),
    // The ChatGPT plan-usage contract requires both values. Responses are not stored by
    // the API, and stream events keep long agent turns cancellable and responsive.
    store: false,
    stream: true,
  };
}

async function* readSseData(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const cancelReader = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancelReader, { once: true });

  const extractData = (frame: string): string | undefined => {
    const lines = frame.split(/\r?\n/);
    const data = lines
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    return data || undefined;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? '\n\n';
        buffer = buffer.slice(boundary + separator.length);
        const data = extractData(frame);
        if (data !== undefined) yield data;
        boundary = buffer.search(/\r?\n\r?\n/);
      }
      if (done) break;
    }
    const finalData = extractData(buffer);
    if (finalData !== undefined) yield finalData;
  } finally {
    signal?.removeEventListener('abort', cancelReader);
    reader.releaseLock();
  }
}

function asObject(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined;
}

function responseText(response: unknown): string {
  const record = asObject(response);
  const output = record?.['output'];
  if (!Array.isArray(output)) return '';
  const text: string[] = [];
  for (const rawItem of output) {
    const item = asObject(rawItem);
    if (item?.['type'] !== 'message' || !Array.isArray(item['content'])) continue;
    for (const rawContent of item['content']) {
      const content = asObject(rawContent);
      if (content?.['type'] === 'output_text' && typeof content['text'] === 'string') {
        text.push(content['text']);
      }
    }
  }
  return text.join('');
}

function usageChunk(value: unknown): ProviderChunk | undefined {
  const usage = asObject(value);
  if (!usage) return undefined;
  const inputTokens = usage['input_tokens'];
  const outputTokens = usage['output_tokens'];
  if (typeof inputTokens !== 'number' || typeof outputTokens !== 'number') return undefined;
  const details = asObject(usage['input_tokens_details']);
  const cached = details?.['cached_tokens'];
  // OpenAI's `input_tokens` INCLUDES the cached tokens; FramePilot's `Usage` counts them
  // apart (Anthropic's shape). Left whole, the cost meter billed every cached token twice.
  const cachedTokens = typeof cached === 'number' ? cached : undefined;
  return {
    type: 'usage',
    usage: {
      inputTokens: Math.max(0, inputTokens - (cachedTokens ?? 0)),
      outputTokens,
      ...(cachedTokens !== undefined ? { cacheReadInputTokens: cachedTokens } : {}),
    },
  };
}

function jsonError(value: unknown): JsonObject | undefined {
  const body = asObject(value);
  return asObject(body?.['error']);
}

function classifyPlanUseError(args: {
  readonly code?: string;
  readonly message?: string;
  readonly parameter?: string;
  readonly status?: number;
  readonly requestId?: string;
  readonly responseId?: string;
}): ProviderError | undefined {
  const code = args.code;
  if (!code) return undefined;
  const details = [
    args.message,
    args.parameter ? `parameter ${args.parameter}` : undefined,
    args.requestId ? `request id ${args.requestId}` : undefined,
    args.responseId ? `response id ${args.responseId}` : undefined,
  ].filter((part): part is string => Boolean(part));
  const suffix = details.length > 0 ? ` (${details.join('; ')})` : '';
  const options = args.status === undefined ? {} : { status: args.status };
  const makeError = (
    message: string,
    kind: 'auth' | 'bad_request' | 'rate_limit' | 'server',
    editorMessage: string,
    retryable?: boolean,
  ): ProviderError =>
    new ProviderError(`${message}${suffix}`, kind, {
      ...options,
      editorMessage,
      ...(retryable === undefined ? {} : { retryable }),
    });

  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return makeError(
        'ChatGPT plan usage limit reached',
        'rate_limit',
        'Your ChatGPT plan usage limit has been reached. Wait for usage to become available before starting another Codex run.',
        false,
      );
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return makeError(
        'ChatGPT plan usage availability could not be checked',
        'server',
        'ChatGPT could not check plan usage right now. Your login is still saved; try again later.',
      );
    case 'subscription_sharing_user_not_eligible':
      return makeError(
        'This ChatGPT account or workspace is not eligible for plan usage',
        'auth',
        'This ChatGPT account or workspace cannot use Codex through plan access. Check the account, or choose a model from another provider under the message box.',
      );
    case 'subscription_sharing_invalid_user':
      return makeError(
        'ChatGPT could not validate the account plan context',
        'auth',
        'ChatGPT could not validate this account’s plan access. Check the account, then reconnect in Settings → AI if access was revoked.',
      );
    case 'subscription_sharing_unsupported_capability':
      return makeError(
        'ChatGPT plan use rejected an unsupported capability',
        'bad_request',
        'The selected Codex model rejected a capability in this request. Choose another model or provider, then try again.',
      );
    case 'subscription_sharing_route_not_supported':
      return makeError(
        'ChatGPT plan use rejected the Responses API route',
        'auth',
        'ChatGPT rejected the plan-use request route. Choose another provider or contact FramePilot support.',
      );
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
      return makeError(
        'ChatGPT plan-use permission was not accepted',
        'auth',
        'ChatGPT did not authorize plan use for this app. Reconnect in Settings → AI and approve the requested access.',
      );
    default:
      return undefined;
  }
}

/** Make one OpenAI Responses API item safe to return to FramePilot's tool dispatcher. */
function parseFunctionCall(
  item: JsonObject,
  fallbackId: string,
): { call?: ToolCall; droppedName?: string } {
  const name = stringValue(item['name']);
  const argumentsText = stringValue(item['arguments']);
  if (!name || argumentsText === undefined) return {};
  try {
    const args: unknown = JSON.parse(argumentsText);
    if (!isObject(args)) return { droppedName: name };
    return {
      call: {
        id: stringValue(item['call_id']) ?? fallbackId,
        name,
        arguments: args,
      },
    };
  } catch {
    return { droppedName: name };
  }
}

function responseError(value: unknown): ProviderError | undefined {
  const record = asObject(value);
  if (record?.['type'] !== 'response.failed') return classifyStreamError(PROVIDER_NAME, value);
  const response = asObject(record['response']);
  const error = asObject(response?.['error']);
  const message = stringValue(error?.['message']) ?? 'The response failed before it completed.';
  const code = stringValue(error?.['code']);
  const parameter = stringValue(error?.['param']);
  const responseId = stringValue(response?.['id']);
  const planError = classifyPlanUseError({
    ...(code ? { code } : {}),
    message,
    ...(parameter ? { parameter } : {}),
    ...(responseId ? { responseId } : {}),
  });
  if (planError) {
    log.warn('Responses stream returned a ChatGPT plan-use error', {
      code,
      parameter,
      responseId,
    });
    return planError;
  }
  const type = stringValue(error?.['type']) ?? code ?? '';
  const diagnostic = [code, parameter ? `parameter ${parameter}` : undefined, message]
    .filter((part): part is string => Boolean(part))
    .join(': ');
  return classifyStreamError(PROVIDER_NAME, { error: { type, message: diagnostic } });
}

/** A Responses API adapter with no independent agent loop. */
export class OpenAiCodexProvider implements AiProvider {
  public readonly name = PROVIDER_NAME;
  public readonly modelId: string;
  private readonly fetchFn: FetchLike;

  public constructor(private readonly config: ProviderConfig) {
    this.modelId = config.model ?? OPENAI_CODEX_DEFAULT_MODEL;
    this.fetchFn = config.fetchFn ?? (globalThis.fetch as FetchLike);
  }

  /** The effort {@link stream} sends; see {@link AiProvider.effortFor}. */
  public effortFor(requested: ReasoningEffort | undefined): ReasoningEffort | undefined {
    return resolveOpenAiCodexEffort(this.config, requested);
  }

  public async complete(request: AiCompletionRequest, signal?: AbortSignal): Promise<AiResponse> {
    let text = '';
    const toolCalls: ToolCall[] = [];
    let usage: AiResponse['usage'];
    for await (const chunk of this.stream(request, signal)) {
      if (chunk.type === 'text-delta') text += chunk.text;
      else if (chunk.type === 'tool-call') toolCalls.push(chunk.call);
      else if (chunk.type === 'usage') {
        usage = chunk.usage;
      }
    }
    return {
      text,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(usage === undefined ? {} : { usage }),
    };
  }

  public async *stream(
    request: AiCompletionRequest,
    signal?: AbortSignal,
  ): AsyncIterable<ProviderChunk> {
    if (!this.config.getAccessToken) {
      throw new ProviderError(
        'Sign in to ChatGPT in Settings → AI before using Codex models.',
        'auth',
      );
    }
    const accessToken = await this.config.getAccessToken();
    const body = completionBody(request, this.modelId, this.effortFor(request.reasoningEffort));
    log.action('Responses request started', {
      model: this.modelId,
      toolCount: request.tools?.length ?? 0,
    });

    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await this.fetchFn(RESPONSES_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw classifyThrown(PROVIDER_NAME, error);
    }
    if (!response.ok) {
      const bodyText = await response.text();
      let payload: unknown;
      try {
        payload = JSON.parse(bodyText) as unknown;
      } catch {
        payload = undefined;
      }
      const error = jsonError(payload);
      const code = stringValue(error?.['code']);
      const message = stringValue(error?.['message']);
      const parameter = stringValue(error?.['param']);
      const requestId = response.headers?.get('x-request-id') ?? undefined;
      const planError = classifyPlanUseError({
        ...(code ? { code } : {}),
        ...(message ? { message } : {}),
        ...(parameter ? { parameter } : {}),
        status: response.status,
        ...(requestId ? { requestId } : {}),
      });
      if (planError) {
        log.warn('Responses request returned a ChatGPT plan-use error', {
          code,
          status: response.status,
          parameter,
          requestId,
        });
        throw planError;
      }
      throw classifyResponse(PROVIDER_NAME, response.status, bodyText, response.headers);
    }
    if (!response.body) {
      throw new ProviderError('OpenAI Codex returned no streaming response body.', 'network');
    }

    let text = '';
    let terminal = false;
    let truncated = false;
    let nextCallId = 1;
    const yieldedCallIds = new Set<string>();
    const processedItemIds = new Set<string>();
    const droppedToolCalls: string[] = [];
    const emitItem = (rawItem: unknown): ProviderChunk | undefined => {
      const item = asObject(rawItem);
      if (item?.['type'] !== 'function_call') return undefined;
      const itemId = stringValue(item['id']);
      if (itemId && processedItemIds.has(itemId)) return undefined;
      if (itemId) processedItemIds.add(itemId);
      const parsed = parseFunctionCall(item, `${PROVIDER_NAME}-${String(nextCallId++)}`);
      if (parsed.droppedName) droppedToolCalls.push(parsed.droppedName);
      if (!parsed.call || yieldedCallIds.has(parsed.call.id)) return undefined;
      yieldedCallIds.add(parsed.call.id);
      return { type: 'tool-call', call: parsed.call };
    };

    for await (const data of readSseData(response.body, signal)) {
      if (data === '[DONE]') continue;
      let payload: unknown;
      try {
        payload = JSON.parse(data) as unknown;
      } catch {
        throw new ProviderError('OpenAI Codex sent a malformed streaming event.', 'bad_request');
      }
      const record = asObject(payload);
      if (!record) continue;
      const error = responseError(record);
      if (error) throw error;

      switch (record['type']) {
        case 'response.output_text.delta': {
          const delta = stringValue(record['delta']);
          if (delta) {
            text += delta;
            yield { type: 'text-delta', text: delta };
          }
          break;
        }
        case 'response.output_item.done': {
          const call = emitItem(record['item']);
          if (call) yield call;
          break;
        }
        case 'response.incomplete': {
          terminal = true;
          truncated = true;
          const responseRecord = asObject(record['response']);
          const reason = asObject(responseRecord?.['incomplete_details'])?.['reason'];
          if (reason === 'max_output_tokens') truncated = true;
          const finalText = responseText(responseRecord);
          if (!text && finalText) {
            text = finalText;
            yield { type: 'text-delta', text: finalText };
          }
          if (responseRecord?.['output'] && Array.isArray(responseRecord['output'])) {
            for (const item of responseRecord['output']) {
              const call = emitItem(item);
              if (call) yield call;
            }
          }
          break;
        }
        case 'response.completed': {
          terminal = true;
          const responseRecord = asObject(record['response']);
          const finalText = responseText(responseRecord);
          if (!text && finalText) {
            text = finalText;
            yield { type: 'text-delta', text: finalText };
          }
          if (responseRecord?.['output'] && Array.isArray(responseRecord['output'])) {
            for (const item of responseRecord['output']) {
              const call = emitItem(item);
              if (call) yield call;
            }
          }
          const usage = usageChunk(responseRecord?.['usage']);
          if (usage) yield usage;
          break;
        }
        default:
          break;
      }
    }

    if (!terminal) {
      throw new ProviderError(
        'OpenAI Codex ended the stream before the response completed.',
        'network',
      );
    }
    yield {
      type: 'done',
      text,
      ...(truncated ? { truncated: true } : {}),
      ...(droppedToolCalls.length > 0 ? { droppedToolCalls } : {}),
    };
  }
}

export const OPENAI_CODEX_RESPONSES_URL = RESPONSES_URL;
