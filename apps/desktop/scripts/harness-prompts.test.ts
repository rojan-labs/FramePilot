import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildRequestManifest,
  MockProvider,
  type AiCompletionRequest,
  type AiProvider,
  type ProviderChunk,
} from '@framepilot/ai-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatPrompt, PromptRecorder, promptFileName } from './harness-prompts.js';

const REQUEST: AiCompletionRequest = {
  messages: [
    { role: 'system', content: 'contract\n\n  kept as is', cacheBoundary: true },
    {
      role: 'user',
      content: 'looked',
      historyBoundary: true,
      images: [
        { mediaType: 'image/jpeg', base64: 'SECRETBYTES', width: 640, height: 360, label: 'at 2s' },
        { mediaType: 'image/jpeg', base64: 'SECRETBYTES' },
      ],
    },
  ],
  tools: [{ name: 'trim_clip', description: 'Trim.', parameters: { type: 'object' } }],
  reasoningEffort: 'medium',
};

const ask = (content: string): AiCompletionRequest => ({ messages: [{ role: 'user', content }] });

/** The manifest the orchestrator publishes for `request`. */
const manifestOf = (requestId: string, request: AiCompletionRequest) =>
  buildRequestManifest({
    requestId,
    contextWindow: 200_000,
    windowSource: 'provider_default',
    reservedOutputTokens: 8_192,
    request,
  });

let dir: string;
const readText = (name: string): string => readFileSync(path.join(dir, name), 'utf8');
const readIndex = () => JSON.parse(readText('index.json')) as Record<string, unknown>[];
const readSummary = () => JSON.parse(readText('summary.json')) as Record<string, unknown>;

/** A provider whose stream plays `chunks`. */
const streaming = (chunks: readonly ProviderChunk[]): AiProvider => ({
  name: 'mock',
  complete: async () => ({ text: '' }),
  async *stream() {
    yield* chunks;
  },
});

const drain = async (provider: AiProvider, request = REQUEST): Promise<ProviderChunk[]> => {
  const seen: ProviderChunk[] = [];
  for await (const chunk of provider.stream?.(request) ?? []) seen.push(chunk);
  return seen;
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'harness-prompts-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('formatPrompt', () => {
  it('lists tools by size and writes messages verbatim, without image bytes or schemas', () => {
    const tool = JSON.stringify(REQUEST.tools?.[0]).length;
    expect(formatPrompt(REQUEST)).toBe(
      [
        'Reasoning effort: medium',
        '',
        '## Tools (1)',
        '',
        `- trim_clip: ${String(tool)} chars`,
        '',
        '## Message 0: system | cacheBoundary | 22 chars | 0 images',
        '',
        'contract\n\n  kept as is',
        '',
        '## Message 1: user | historyBoundary | 6 chars | 2 images',
        '',
        'looked',
        '[image 640x360 at 2s]',
        '[image ?x?]',
        '',
      ].join('\n'),
    );
  });

  it('names the effort the provider config fixes over the one the request asked for', () => {
    expect(formatPrompt(REQUEST, 'high')).toMatch(/^Reasoning effort: high \(fixed/);
  });
});

it('keeps a request id from leaving the prompts folder', () => {
  expect(promptFileName(7, '../a:b/c')).toBe('007-.._a_b_c.md');
});

describe('PromptRecorder', () => {
  it('saves each request under the id announced for it, and delegates', async () => {
    const recorder = new PromptRecorder(dir, vi.fn());
    const inner = new MockProvider();
    const complete = vi.spyOn(inner, 'complete');
    const provider = recorder.wrap(inner);
    expect(provider.name).toBe(inner.name);

    recorder.noteManifest(manifestOf('t:seg-1', REQUEST));
    const answer = await provider.complete(REQUEST);
    recorder.noteManifest(manifestOf('t:seg-1', REQUEST));

    expect(complete).toHaveBeenCalledWith(REQUEST, undefined);
    expect(answer).toEqual(await complete.mock.results[0]?.value);
    expect(readIndex()).toEqual([
      expect.objectContaining({
        n: 1,
        requestId: 't:seg-1',
        messages: 2,
        chars: 28,
        images: 2,
        tools: 1,
      }),
    ]);
    expect(readFileSync(path.join(dir, '001-t_seg-1.md'), 'utf8')).toBe(formatPrompt(REQUEST));
  });

  it('names each call by its own manifest when they arrive late and one call has none', async () => {
    const recorder = new PromptRecorder(dir, vi.fn());
    const provider = recorder.wrap(new MockProvider());
    const route = ask('route');
    const judge = ask('is this frame sharp, and is the subject inside the title-safe area?');
    const step = ask('do the next step of the plan');
    await provider.complete(route);
    await provider.complete(judge);
    await provider.complete(step);
    recorder.noteManifest(manifestOf('classify', route));
    recorder.noteManifest(manifestOf('t:seg-1', step));
    recorder.noteManifest(manifestOf('classify', route));
    expect(readdirSync(dir).sort()).toEqual([
      '001-classify.md',
      '001-classify.response.md',
      '002-unlabelled.md',
      '002-unlabelled.response.md',
      '003-t_seg-1.md',
      '003-t_seg-1.response.md',
      'index.json',
      'summary.json',
    ]);
    expect(readIndex().map((entry) => entry['requestId'])).toEqual([
      'classify',
      'unlabelled',
      't:seg-1',
    ]);
  });

  it('saves a retried request once', async () => {
    const provider = new PromptRecorder(dir, vi.fn()).wrap(new MockProvider());
    await provider.complete(REQUEST);
    await provider.complete(REQUEST);
    expect(readIndex()).toHaveLength(1);
  });

  it('records a streamed call, and leaves a provider without stream without one', async () => {
    const recorder = new PromptRecorder(dir, vi.fn());
    const inner: AiProvider = {
      name: 'mock',
      complete: async () => ({ text: '' }),
      async *stream() {
        yield { type: 'done', text: 'ok' };
      },
    };
    const chunks = [];
    for await (const chunk of recorder.wrap(inner).stream?.(REQUEST) ?? []) chunks.push(chunk);
    expect(chunks).toEqual([{ type: 'done', text: 'ok' }]);
    expect(readIndex()).toHaveLength(1);
    const completeOnly: AiProvider = { name: 'mock', complete: inner.complete };
    expect(recorder.wrap(completeOnly).stream).toBeUndefined();
  });

  it('reports a failed write and still makes the call', async () => {
    const onError = vi.fn();
    const provider = new PromptRecorder(dir, onError).wrap(new MockProvider());
    rmSync(dir, { recursive: true, force: true });
    await expect(provider.complete(REQUEST)).resolves.toBeDefined();
    // Once for the request, once for the reply.
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('saves a streamed reply and what its output was, passing every chunk through', async () => {
    const chunks: ProviderChunk[] = [
      { type: 'reasoning-delta', text: 'hmm' },
      { type: 'text-delta', text: 'Cutting ' },
      { type: 'reasoning-delta', text: ' ok' },
      { type: 'text-delta', text: 'now.' },
      { type: 'tool-call', call: { id: 'a', name: 'trim_clip', arguments: { id: 'c1', end: 2 } } },
      { type: 'tool-call', call: { id: 'b', name: 'get_timeline', arguments: {} } },
      {
        type: 'usage',
        usage: {
          inputTokens: 10,
          outputTokens: 100,
          cacheReadInputTokens: 500,
          cacheCreationInputTokens: 40,
        },
      },
      { type: 'done', text: 'Cutting now.' },
    ];
    const recorder = new PromptRecorder(dir, vi.fn());
    const seen = await drain(recorder.wrap(streaming(chunks)));

    expect(seen).toHaveLength(chunks.length);
    seen.forEach((chunk, at) => expect(chunk).toBe(chunks[at]));
    expect(readText('001-unlabelled.response.md')).toBe(
      [
        'Cutting now.',
        '## Tool call 1: trim_clip',
        '{"id":"c1","end":2}',
        '## Tool call 2: get_timeline',
        '{}\n',
      ].join('\n\n'),
    );
    const totals = {
      textChars: 12,
      reasoningChars: 6,
      toolCalls: 2,
      toolArgChars: 42,
      inputTokens: 10,
      outputTokens: 100,
      cacheReadTokens: 500,
      cacheWriteTokens: 40,
      seconds: expect.any(Number) as number,
    };
    expect(readIndex()).toEqual([
      expect.objectContaining({
        ...totals,
        toolArgCharsByName: { trim_clip: 28, get_timeline: 14 },
        toolCallsByName: { trim_clip: 1, get_timeline: 1 },
      }),
    ]);
    expect(readSummary()).toEqual({
      ...totals,
      requests: 1,
      responses: 1,
      responsesWithoutUsage: 0,
      argTokensEstimate: 13,
      textTokensEstimate: 3,
      unexplainedOutputTokens: 84,
      topTools: [
        { name: 'trim_clip', calls: 1, argChars: 28 },
        { name: 'get_timeline', calls: 1, argChars: 14 },
      ],
    });
  });

  it('records a complete() reply, and totals the calls without inventing usage', async () => {
    const complete = vi
      .fn<AiProvider['complete']>()
      .mockResolvedValueOnce({
        text: 'yes',
        reasoning: 'well',
        toolCalls: [{ id: 'a', name: 'see', arguments: { at: 1 } }],
        usage: { inputTokens: 7, outputTokens: 20 },
      })
      .mockResolvedValueOnce({ text: 'no' });
    const provider = new PromptRecorder(dir, vi.fn()).wrap({ name: 'mock', complete });
    await provider.complete(ask('one'));
    await provider.complete(ask('two'));

    expect(readText('001-unlabelled.response.md')).toBe('yes\n\n## Tool call 1: see\n\n{"at":1}\n');
    const [first, second] = readIndex();
    expect(first).toMatchObject({ reasoningChars: 4, toolArgChars: 11, outputTokens: 20 });
    expect(second).not.toHaveProperty('outputTokens');
    expect(readSummary()).toMatchObject({
      responses: 2,
      responsesWithoutUsage: 1,
      textChars: 5,
      outputTokens: 20,
      cacheReadTokens: 0,
    });
  });

  it('saves the reply of the attempt that succeeded, and none for one that failed', async () => {
    let attempt = 0;
    const flaky: AiProvider = {
      name: 'mock',
      complete: () => Promise.reject(new Error('down')),
      async *stream() {
        attempt += 1;
        yield { type: 'text-delta', text: `try ${String(attempt)}` };
        if (attempt === 1) throw new Error('dropped');
        yield { type: 'done', text: `try ${String(attempt)}` };
      },
    };
    const provider = new PromptRecorder(dir, vi.fn()).wrap(flaky);
    await expect(drain(provider)).rejects.toThrow('dropped');
    expect(readdirSync(dir)).not.toContain('001-unlabelled.response.md');
    await drain(provider);
    await expect(provider.complete(ask('other'))).rejects.toThrow('down');

    expect(readText('001-unlabelled.response.md')).toBe('try 2\n');
    expect(readIndex()).toHaveLength(2);
    expect(readSummary()).toMatchObject({ requests: 2, responses: 1, textChars: 5 });
  });

  it('ignores the late answer of an attempt its retry replaced', async () => {
    let answerFirst = (_: { text: string }): void => undefined;
    const complete = vi
      .fn<AiProvider['complete']>()
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({ text: 'second' });
    const provider = new PromptRecorder(dir, vi.fn()).wrap({ name: 'mock', complete });
    const first = provider.complete(REQUEST);
    await provider.complete(REQUEST);
    answerFirst({ text: 'late' });
    await first;
    expect(readText('001-unlabelled.response.md')).toBe('second\n');
  });
});
