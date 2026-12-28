import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildRequestManifest,
  MockProvider,
  type AiCompletionRequest,
  type AiProvider,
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
const readIndex = () =>
  JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as Record<string, unknown>[];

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
      '002-unlabelled.md',
      '003-t_seg-1.md',
      'index.json',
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
    expect(onError).toHaveBeenCalledOnce();
  });
});
