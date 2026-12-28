import { describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../reliability/types.js';
import { ResilientProvider } from './resilient-provider.js';
import { OpenAiCodexProvider, OPENAI_CODEX_RESPONSES_URL } from './openai-codex.js';
import type { FetchLike, ProviderConfig } from './types.js';

function sseResponse(events: readonly unknown[]): Awaited<ReturnType<FetchLike>> {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    body,
    text: async () => '',
  };
}

function config(fetchFn: FetchLike, getAccessToken: () => Promise<string> = async () => 'access-test'): ProviderConfig {
  return { name: 'openai-codex', model: 'gpt-6-luna', fetchFn, getAccessToken };
}

describe('OpenAiCodexProvider', () => {
  it('streams text and returns function calls to FramePilot without executing them', async () => {
    const fetchFn = vi.fn<FetchLike>(async () =>
      sseResponse([
        { type: 'response.output_text.delta', delta: 'I will trim the pauses.' },
        {
          type: 'response.output_item.done',
          item: {
            id: 'item_1',
            type: 'function_call',
            call_id: 'call_1',
            name: 'trim_clip',
            arguments: '{"clipId":"clip-1","duration":2.5}',
          },
        },
        {
          type: 'response.completed',
          response: {
            output: [
              {
                id: 'item_1',
                type: 'function_call',
                call_id: 'call_1',
                name: 'trim_clip',
                arguments: '{"clipId":"clip-1","duration":2.5}',
              },
            ],
            usage: { input_tokens: 120, output_tokens: 14, input_tokens_details: { cached_tokens: 30 } },
          },
        },
      ]),
    );
    const provider = new OpenAiCodexProvider(config(fetchFn));
    const response = await provider.complete({
      messages: [
        { role: 'system', content: 'Only use registered tools.' },
        { role: 'user', content: 'Tighten this clip.' },
        { role: 'tool', content: 'Trimmed 2.5 seconds.' },
      ],
      tools: [
        {
          name: 'trim_clip',
          description: 'Trim a timeline clip.',
          parameters: { type: 'object', properties: { clipId: { type: 'string' } } },
        },
      ],
      temperature: 0,
      maxTokens: 1_024,
    });

    expect(response).toEqual({
      text: 'I will trim the pauses.',
      toolCalls: [
        { id: 'call_1', name: 'trim_clip', arguments: { clipId: 'clip-1', duration: 2.5 } },
      ],
      // OpenAI's 120 includes the 30 cached tokens; Usage counts them apart.
      usage: { inputTokens: 90, outputTokens: 14, cacheReadInputTokens: 30 },
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe(OPENAI_CODEX_RESPONSES_URL);
    expect(init.headers.authorization).toBe('Bearer access-test');
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'gpt-6-luna', stream: true, store: false });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('max_output_tokens');
    expect(body['instructions']).toBe('Only use registered tools.');
    expect(body['input']).toEqual([
      { role: 'user', content: 'Tighten this clip.' },
      { role: 'user', content: 'FramePilot tool result:\nTrimmed 2.5 seconds.' },
    ]);
    expect(body['tools']).toEqual([
      {
        type: 'function',
        name: 'trim_clip',
        description: 'Trim a timeline clip.',
        parameters: { type: 'object', properties: { clipId: { type: 'string' } } },
        strict: false,
      },
    ]);
  });

  it('sends the selected reasoning effort and lets a fixed provider setting override the request', async () => {
    const fetchFn = vi.fn<FetchLike>(async () =>
      sseResponse([
        { type: 'response.output_text.delta', delta: 'ok' },
        { type: 'response.completed', response: { output: [] } },
      ]),
    );
    const provider = new OpenAiCodexProvider({
      ...config(fetchFn),
      reasoningEffort: 'high',
    });

    await provider.complete({
      messages: [{ role: 'user', content: 'Make the edit.' }],
      reasoningEffort: 'low',
    });

    const [, init] = fetchFn.mock.calls[0]!;
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    expect(body['reasoning']).toEqual({ effort: 'high' });
    expect(provider.effortFor('low')).toBe('high');
  });

  it('omits reasoning when Automatic leaves effort selection to the request pipeline', async () => {
    const fetchFn = vi.fn<FetchLike>(async () =>
      sseResponse([
        { type: 'response.output_text.delta', delta: 'ok' },
        { type: 'response.completed', response: { output: [] } },
      ]),
    );
    await new OpenAiCodexProvider(config(fetchFn)).complete({
      messages: [{ role: 'user', content: 'Make the edit.' }],
    });

    const [, init] = fetchFn.mock.calls[0]!;
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    expect(body).not.toHaveProperty('reasoning');
  });

  it('marks incomplete responses and drops invalid function arguments', async () => {
    const provider = new OpenAiCodexProvider(
      config(async () =>
        sseResponse([
          {
            type: 'response.output_item.done',
            item: { id: 'bad_call', type: 'function_call', name: 'trim_clip', arguments: '{' },
          },
          {
            type: 'response.incomplete',
            response: {
              incomplete_details: { reason: 'max_output_tokens' },
              output: [{ id: 'bad_call', type: 'function_call', name: 'trim_clip', arguments: '{' }],
            },
          },
        ]),
      ),
    );
    const chunks = [];
    for await (const chunk of provider.stream({ messages: [] })) chunks.push(chunk);
    expect(chunks.at(-1)).toEqual({
      type: 'done',
      text: '',
      truncated: true,
      droppedToolCalls: ['trim_clip'],
    });
  });

  it('fails as auth when no ChatGPT token callback is installed', async () => {
    const provider = new OpenAiCodexProvider({ name: 'openai-codex' });
    await expect(provider.complete({ messages: [] })).rejects.toBeInstanceOf(ProviderError);
    await expect(provider.complete({ messages: [] })).rejects.toMatchObject({ kind: 'auth' });
  });

  it('classifies an expired ChatGPT access token as a non-retryable auth failure', async () => {
    const provider = new OpenAiCodexProvider(
      config(async () => ({ ok: false, status: 401, text: async () => 'invalid access token' })),
    );
    await expect(provider.complete({ messages: [] })).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'auth',
      retryable: false,
    });
  });

  it('does not retry a ChatGPT plan usage limit response', async () => {
    const fetchFn = vi.fn<FetchLike>(async () => ({
      ok: false,
      status: 429,
      text: async () => JSON.stringify({
        error: {
          code: 'subscription_sharing_usage_limit_exceeded',
          message: 'The current account usage limit has been reached.',
          param: null,
        },
      }),
      headers: { get: (name) => name === 'x-request-id' ? 'req_codex_1' : null },
    }));
    const provider = new ResilientProvider(new OpenAiCodexProvider(config(fetchFn)), {
      policy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1, jitter: 0 },
      timeouts: { connectMs: 0, idleMs: 0 },
    });

    await expect(provider.complete({ messages: [] })).rejects.toMatchObject({
      kind: 'rate_limit',
      retryable: false,
      status: 429,
      message: expect.stringContaining('req_codex_1'),
      editorMessage: expect.stringContaining('Wait for usage to become available'),
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('treats plan usage availability failures as retryable server errors', async () => {
    const provider = new OpenAiCodexProvider(config(async () =>
      sseResponse([{
        type: 'response.failed',
        response: {
          id: 'resp_codex_1',
          error: {
            code: 'subscription_sharing_usage_unavailable',
            message: 'Usage could not be checked.',
          },
        },
      }]),
    ));

    await expect(provider.complete({ messages: [] })).rejects.toMatchObject({
      kind: 'server',
      retryable: true,
      message: expect.stringContaining('resp_codex_1'),
    });
  });
});
