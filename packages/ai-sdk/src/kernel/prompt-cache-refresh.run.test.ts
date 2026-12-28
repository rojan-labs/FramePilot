/**
 * A run that waits on the editor keeps its cached prompt alive, and stops when it calls again.
 */
import { describe, expect, it } from 'vitest';
import type { AiEvent } from '../events.js';
import { makeProject } from '../__fixtures__/project.js';
import { Orchestrator } from '../orchestrator.js';
import type {
  AiCompletionRequest,
  AiProvider,
  AiResponse,
  ProviderChunk,
  ProviderName,
} from '../providers/types.js';
import { ResilientProvider } from '../providers/resilient-provider.js';
import type { TimerApi } from '../reliability/timeout.js';
import type { Usage } from '../reliability/types.js';
import { PROMPT_CACHE_REFRESH_MS } from './prompt-cache-refresh.js';

/** The real clock runs between the call and the timer, so the delay is a little under the full. */
const ARM_SLACK_MS = 10_000;

const isRefreshDelay = (ms: number): boolean =>
  ms > PROMPT_CACHE_REFRESH_MS - ARM_SLACK_MS && ms <= PROMPT_CACHE_REFRESH_MS;

function refreshTimers() {
  const pending = new Map<number, { readonly ms: number; readonly handler: () => void }>();
  let nextId = 1;
  // The wait heartbeat is armed for the same 240 s, but only while a call streams.
  const api: TimerApi = {
    setTimeout: (handler, ms) => {
      pending.set(nextId, { ms, handler });
      return nextId++;
    },
    clearTimeout: (handle) => void pending.delete(handle as number),
  };
  return {
    api,
    size: () => pending.size,
    async fireRefresh(): Promise<number> {
      const due = [...pending].filter(([, timer]) => isRefreshDelay(timer.ms));
      for (const [id, timer] of due) {
        pending.delete(id);
        timer.handler();
      }
      await new Promise((resolve) => setImmediate(resolve));
      return due.length;
    },
  };
}

const REFRESH_USAGE: Usage = { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 5_000 };

class CachingProvider implements AiProvider {
  public readonly modelId = 'claude-sonnet-5';
  public readonly requests: AiCompletionRequest[] = [];
  public readonly refreshed: AiCompletionRequest[] = [];
  public constructor(
    public readonly name: ProviderName,
    private readonly answers: readonly AiResponse[],
  ) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    return this.answers[Math.min(this.requests.length, this.answers.length) - 1]!;
  }
  public async *stream(request: AiCompletionRequest): AsyncIterable<ProviderChunk> {
    const answer = await this.complete(request);
    if (answer.text !== '') yield { type: 'text-delta', text: answer.text };
    for (const call of answer.toolCalls ?? []) yield { type: 'tool-call', call };
    yield { type: 'done', text: answer.text };
  }
  public readonly refreshPromptCache = async (request: AiCompletionRequest): Promise<Usage> => {
    this.refreshed.push(request);
    return REFRESH_USAGE;
  };
}

const ASK: AiResponse = {
  text: '',
  toolCalls: [{ id: 'q1', name: 'ask_user', arguments: { question: 'Warm or cool?' } }],
};

async function runWithAQuestion(name: ProviderName) {
  const inner = new CachingProvider(name, [ASK, { text: 'Done.', toolCalls: [] }]);
  const timers = refreshTimers();
  let firedWhileWaiting = 0;
  const events: AiEvent[] = [];
  const stream = new Orchestrator(new ResilientProvider(inner)).streamAgent(
    { project: makeProject(), userPrompt: 'grade it' },
    { conversationId: 'c', turnId: 't', now: () => 1000 },
    {},
    {
      timers: timers.api,
      askUser: {
        requestAnswer: async () => {
          firedWhileWaiting = await timers.fireRefresh();
          return { kind: 'answered', answer: 'Warm' };
        },
      },
    },
  );
  for await (const event of stream) events.push(event);
  return { inner, timers, events, firedWhileWaiting };
}

describe('a run that waits on the editor between two model calls', () => {
  it('refreshes the prompt of its last call, once per timer', async () => {
    const { inner, timers, firedWhileWaiting } = await runWithAQuestion('claude-agent-sdk');
    expect(firedWhileWaiting).toBe(1);
    expect(inner.requests).toHaveLength(2);
    expect(inner.refreshed).toHaveLength(1);
    expect(inner.refreshed[0]?.messages).toEqual(inner.requests[0]?.messages);
    expect(inner.refreshed[0]?.tools).toEqual(inner.requests[0]?.tools);
    // Re-armed after the refresh, then cancelled by the next call; the run leaves no timer.
    expect(timers.size()).toBe(0);
  });

  it('counts what the refresh was billed', async () => {
    const { events } = await runWithAQuestion('claude-agent-sdk');
    const manifests = events.flatMap((event) =>
      event.type === 'context_usage' && event.manifest ? [event.manifest] : [],
    );
    const refresh = manifests.find((m) => m.requestId?.startsWith('cache-refresh:'));
    expect(refresh?.requestId).toBe('cache-refresh:1:1');
    expect(refresh?.usage.cachedInputTokens).toBe(5_000);
    const spent = events.find((event) => event.type === 'usage');
    expect(spent).toMatchObject({ modelCalls: 3, cacheReadTokens: 5_000 });
  });

  it('leaves a provider with no cached prefix alone', async () => {
    const { inner, firedWhileWaiting } = await runWithAQuestion('mock');
    expect(firedWhileWaiting).toBe(0);
    expect(inner.refreshed).toHaveLength(0);
  });
});
