/**
 * Tests for the streaming orchestrator modes (Phase 11 M1): `streamChat`,
 * `streamPlan`, `streamEdit`, `streamAgent`. Asserts golden event sequences with
 * the deterministic mock, the `complete()`-drain fallback for providers without
 * `stream()`, the edit tool-boundary error path, and abort → `cancelled` + a valid
 * partial. 100% coverage of the streaming logic.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Orchestrator,
  agentCompletionReport,
  changedProjectFrame,
  describeProjectFrame,
  type StreamOptions,
} from './orchestrator.js';
import { INHERITED_PREFIX, critique } from './critic.js';
import { unusableHostPayload } from './reliability/refusal-notes.js';
import { applyProjectPatch, invertProjectPatch, type AnyOperation } from '@framepilot/editor-core';
import { MockProvider } from './providers/mock.js';
import { ResilientProvider } from './providers/resilient-provider.js';
import { reduceEvents, type AiEvent } from './events.js';
import { InMemoryPatchCommitLedger } from './kernel/commit-ledger.js';
import { parseLedgerSnapshot, type LedgerSnapshot } from './ledger.js';
import { EvidenceStore } from './kernel/evidence-store.js';
import { summarizeRunContext } from './kernel/context/run-ledger.js';
import { ProviderError } from './reliability/types.js';
import type { TimerApi } from './reliability/timeout.js';
import { AwakeClock, awakeClock } from './reliability/awake-clock.js';
import { SleepyMachine } from './reliability/__fixtures__/sleepy-machine.js';
import { MODEL_WAIT_HEARTBEAT_MS } from './reliability/wait-heartbeat.js';
import { createAskUserGate, createPlanApprovalGate, createSteeringQueue } from './run-controls.js';
import {
  DIMINISHING_RETURNS_TURNS,
  PLAN_APPROVAL_STEP_THRESHOLD,
  STALL_CONFIRM_TURNS,
} from './kernel/conductor.js';

/** A drafted-plan text with one more line than the approval gate's threshold. */
const overThresholdPlanText = Array.from(
  { length: PLAN_APPROVAL_STEP_THRESHOLD + 1 },
  (_, i) => `Step ${i + 1}`,
).join('\n');
import type {
  AiCompletionRequest,
  AiMessage,
  AiProvider,
  AiResponse,
  ProviderChunk,
  ToolCall,
} from './providers/types.js';
import type { HostToolExecutor, HostToolOutcome } from './tool-executor.js';
import { estimateTokens, type ContextInput } from './context-builder.js';
import { makeProject } from './__fixtures__/project.js';
import { assembleEdit } from './assemble.js';
import { getTool } from './tool-registry.js';
import type { Project } from '@framepilot/timeline-schema';

const input: ContextInput = { project: makeProject(), userPrompt: 'tighten the intro' };
/**
 * The same project holding the extra assets a test dispatches analyses on. Asset existence
 * is now decided BEFORE a host call (`unknownAssetRefusal`), so a stub executor is never
 * reached for an id the project does not hold — which is the product behaviour, and not
 * what these concurrency/compaction tests are about.
 */
const withAssets = (base: ContextInput, ...ids: string[]): ContextInput => ({
  ...base,
  project: {
    ...base.project,
    assets: [
      ...base.project.assets,
      ...ids.map((id) => ({
        id,
        path: `media/${id}.mp4`,
        kind: 'video' as const,
        durationSeconds: 30,
      })),
    ],
  },
});
const opts = (signal?: AbortSignal): StreamOptions => ({
  conversationId: 'conv_1',
  turnId: 'turn_1',
  now: () => 1000,
  ...(signal ? { signal } : {}),
});

/** A non-streaming provider: exercises the `complete()`-drain fallback. */
class FakeProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public constructor(private readonly response: AiResponse) {}
  public async complete(_request: AiCompletionRequest): Promise<AiResponse> {
    return this.response;
  }
}

/** Answers each request with the next scripted response and keeps every request it saw. */
class SequencedProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public readonly requests: AiCompletionRequest[] = [];
  public constructor(private readonly responses: readonly AiResponse[]) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    return this.responses[Math.min(this.requests.length, this.responses.length) - 1]!;
  }
}

/** Aborts mid-`complete()` so the abort trips inside a step, not at the loop top. */
class AbortingProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public constructor(
    private readonly controller: AbortController,
    private readonly response: AiResponse,
  ) {}
  public async complete(_request: AiCompletionRequest): Promise<AiResponse> {
    this.controller.abort();
    return this.response;
  }
}

/** Streams a scripted chunk sequence (reasoning + text) to exercise reasoning routing. */
class StreamingChunkProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public constructor(private readonly chunks: readonly ProviderChunk[]) {}
  public async complete(): Promise<AiResponse> {
    return { text: '' };
  }
  public async *stream(): AsyncIterable<ProviderChunk> {
    for (const chunk of this.chunks) yield chunk;
  }
}

/** Opens a reasoning line, then aborts mid-stream so the next iteration cancels. */
class AbortAfterReasoningProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public constructor(private readonly controller: AbortController) {}
  public async complete(): Promise<AiResponse> {
    return { text: '' };
  }
  public async *stream(): AsyncIterable<ProviderChunk> {
    yield { type: 'reasoning-delta', text: 'partial thought' };
    this.controller.abort();
    yield { type: 'text-delta', text: 'never reached' };
  }
}

const editCall = {
  id: 'c',
  name: 'delete_range',
  arguments: { trackId: 'video_1', start: 0, end: 3 },
};

/**
 * A hand-fired timer, so "the run stopped on time" is a deterministic assertion.
 *
 * A never-returning step cannot be expressed with a `Date.now`-based `setTimeout`, and
 * vitest's fake timers have raced under this repo's coverage instrumentation. This is the
 * pattern `reliability/timeout.ts` already uses for the idle watchdog: inject the timer,
 * fire it by hand, and the deadline lands exactly where the test says it does.
 */
function handFiredTimers(): {
  api: TimerApi;
  fire: () => void;
  pending: () => number;
  /**
   * Fire only the timers armed for exactly `ms`.
   *
   * Two independent clocks now run inside one agent run — the run deadline
   * (`maxMinutes` × 60_000) and the wait heartbeat (`MODEL_WAIT_HEARTBEAT_MS`) — and a
   * test that could only fire both at once could never show one working without the
   * other. The delay is what tells them apart.
   */
  fireDelay: (ms: number) => number;
  /** How many timers armed for exactly `ms` are pending right now. */
  armed: (ms: number) => number;
  /** How many timers with exactly `ms` were EVER armed — a live, re-arming heartbeat. */
  arms: (ms: number) => number;
} {
  const scheduled = new Map<number, { ms: number; handler: () => void }>();
  const armedEver: number[] = [];
  let next = 1;
  const fireMatching = (match: (ms: number) => boolean): number => {
    let fired = 0;
    for (const [id, entry] of [...scheduled]) {
      if (!match(entry.ms)) continue;
      scheduled.delete(id);
      fired += 1;
      entry.handler();
    }
    return fired;
  };
  return {
    api: {
      setTimeout: (handler: () => void, ms: number) => {
        const id = next++;
        scheduled.set(id, { ms, handler });
        armedEver.push(ms);
        return id;
      },
      clearTimeout: (handle: unknown) => {
        scheduled.delete(handle as number);
      },
    },
    fire: () => {
      fireMatching(() => true);
    },
    fireDelay: (ms) => fireMatching((armedMs) => armedMs === ms),
    armed: (ms) => [...scheduled.values()].filter((entry) => entry.ms === ms).length,
    arms: (ms) => armedEver.filter((armedMs) => armedMs === ms).length,
    pending: () => scheduled.size,
  };
}

/**
 * A provider whose Nth call never returns — run `369e8c82`'s `seg-20`, which was logged
 * and then heard from no more.
 *
 * It respects the signal it is handed (as every real transport does), so the run's own
 * deadline is the only thing that can end the call — which is exactly the property under
 * test. `onStall` fires the injected deadline timer, so the stall and the clock running
 * out are one deterministic sequence with no wall time in it.
 */
class StallingProvider implements AiProvider {
  public readonly name = 'mock' as const;
  private index = 0;
  private stalledOnce = false;
  public constructor(
    private readonly responses: readonly AiResponse[],
    private readonly stallAtCall: number,
    private readonly onStall: () => void,
  ) {}
  public async complete(_request: AiCompletionRequest, signal?: AbortSignal): Promise<AiResponse> {
    const call = this.index;
    this.index += 1;
    if (call === this.stallAtCall && !this.stalledOnce) {
      this.stalledOnce = true;
      return new Promise<AiResponse>((_resolve, reject) => {
        const stop = (): void => reject(new ProviderError('The operation was aborted', 'network'));
        if (signal?.aborted) stop();
        else signal?.addEventListener('abort', stop, { once: true });
        this.onStall();
      });
    }
    return this.responses[Math.min(call, this.responses.length - 1)] as AiResponse;
  }
}

/**
 * A provider that returns a queued sequence of responses across successive
 * `complete()` calls (repeating the last once exhausted). Lets a test script a
 * multi-turn agent run deterministically: turn 1, turn 2, then the repair pass.
 * No `stream()` → exercises the `complete()`-drain path.
 */
class ScriptedProvider implements AiProvider {
  private index = 0;
  /** Every request the loop sent, in order — lets a test assert what the model saw. */
  public readonly requests: AiCompletionRequest[] = [];
  /**
   * Identity defaults to the unpriced `mock`. A COST test overrides it, because only a
   * provider this SDK can actually price meters a non-zero `usd` (see `runPricingFor`):
   * an unpriced run reports 0 on purpose, so asserting `usd > 0` against `mock` would be
   * asserting the invented figure that killed run `33f7e787`.
   */
  public readonly name: AiProvider['name'];
  public readonly modelId: string | undefined;
  public constructor(
    private readonly responses: readonly AiResponse[],
    identity: { name: AiProvider['name']; modelId: string } = {
      name: 'mock',
      modelId: undefined as unknown as string,
    },
  ) {
    this.name = identity.name;
    this.modelId = identity.modelId;
  }
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    const response = this.responses[Math.min(this.index, this.responses.length - 1)];
    this.index += 1;
    return response as AiResponse;
  }
}

/** Streams a DIFFERENT scripted chunk list per call, so a retried step can differ. */
class ScriptedStreamProvider implements AiProvider {
  public readonly name = 'mock' as const;
  private index = 0;
  /** How many times the loop opened a stream — the retry count under test. */
  public calls = 0;
  public constructor(private readonly scripts: readonly (readonly ProviderChunk[])[]) {}
  public async complete(): Promise<AiResponse> {
    return { text: '' };
  }
  public async *stream(): AsyncIterable<ProviderChunk> {
    this.calls += 1;
    const script = this.scripts[Math.min(this.index, this.scripts.length - 1)]!;
    this.index += 1;
    for (const chunk of script) yield chunk;
  }
}

/**
 * A provider whose Nth streamed call PARKS: the request was accepted, and nothing comes
 * back until the test releases it. Run `369e8c82`'s `seg-20`, with a way out.
 *
 * `onPark` is invoked from inside the parked promise's executor, so it starts running
 * before the call suspends but does its work afterwards — which is where the wait
 * heartbeat arms its first timer. It respects the signal, so Stop and the run deadline
 * still end the call exactly as a real transport would.
 */
class ParkedStreamProvider implements AiProvider {
  public readonly name = 'mock' as const;
  private index = 0;
  public constructor(
    private readonly scripts: readonly (readonly ProviderChunk[])[],
    private readonly parkAtCall: number,
    private readonly onPark: (release: () => void) => Promise<void>,
  ) {}
  public async complete(): Promise<AiResponse> {
    return { text: '' };
  }
  public async *stream(
    _request: AiCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ProviderChunk> {
    const call = this.index;
    this.index += 1;
    if (call === this.parkAtCall) {
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => {
          reject(new ProviderError('The operation was aborted', 'network'));
        };
        if (signal?.aborted === true) stop();
        else signal?.addEventListener('abort', stop, { once: true });
        void this.onPark(resolve);
      });
    }
    for (const chunk of this.scripts[Math.min(call, this.scripts.length - 1)]!) yield chunk;
  }
}

/**
 * Spin the event loop until `predicate` holds. Bounded and zero-delay — the wait is for
 * the run's own microtasks to reach the point under test, never for wall time.
 */
async function until(predicate: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** An in-scope read-only call for the question route's tool loop. */
const getTimeline = (id: string) => ({ id, name: 'get_timeline', arguments: {} });

const deleteRange = (id: string, start: number, end: number) => ({
  id,
  name: 'delete_range',
  arguments: { trackId: 'video_1', start, end },
});

async function drain(stream: AsyncGenerator<AiEvent>): Promise<AiEvent[]> {
  const out: AiEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

const types = (events: AiEvent[]): string[] => events.map((e) => e.type);

const aborted = (): AbortSignal => {
  const c = new AbortController();
  c.abort();
  return c.signal;
};

describe('streamChat', () => {
  it('streams thinking → deltas → message → completed', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamChat(input, opts()));
    expect(events[0]).toMatchObject({ type: 'status', status: 'thinking' });
    expect(types(events)).toContain('assistant_delta');
    expect(events.at(-2)).toMatchObject({ type: 'assistant_message' });
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'completed' });
  });

  it('routes reasoning-delta chunks into a settled reasoning node, keeping text clean', async () => {
    const provider = new StreamingChunkProvider([
      { type: 'reasoning-delta', text: 'let me ' },
      { type: 'reasoning-delta', text: 'think' },
      { type: 'text-delta', text: 'Here is the answer.' },
      { type: 'done', text: 'Here is the answer.' },
    ]);
    const events = await drain(new Orchestrator(provider).streamChat(input, opts()));
    const view = reduceEvents(events);
    const reasoning = view.nodes.find((n) => n.kind === 'reasoning');
    expect(reasoning).toMatchObject({ kind: 'reasoning', summaries: ['let me think'], done: true });
    const assistant = view.nodes.find((n) => n.kind === 'assistant');
    // The rationale never leaks into the visible answer.
    expect(assistant).toMatchObject({ kind: 'assistant', text: 'Here is the answer.' });
  });

  it('ASKS the provider for reasoning on a call whose thinking it will display', async () => {
    // The root cause of a whole run of unopenable "Thought for Ns" rows: reasoning is
    // opt-in on every wire format, and we never opted in — so the model reasoned
    // internally and returned nothing to show. The request must carry the ask.
    const provider = new ScriptedProvider([{ text: 'done' }]);
    await drain(new Orchestrator(provider).streamChat(input, opts()));
    expect(provider.requests[0]?.reasoningEffort).toBe('medium');
  });

  it('records the effort a fixed provider sends, not the one the agent step asked for', async () => {
    class FixedEffortProvider extends ScriptedProvider {
      private readonly fixed = 'low' as const;
      public effortFor() {
        return this.fixed;
      }
    }
    const provider = new FixedEffortProvider([{ text: 'done' }]);
    const events = await drain(
      new Orchestrator(new ResilientProvider(provider)).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    expect(provider.requests[0]?.reasoningEffort).toBe('medium');
    const efforts = events.flatMap((e) =>
      e.type === 'context_usage' ? [e.manifest.reasoningEffort] : [],
    );
    expect(efforts.length).toBeGreaterThan(0);
    expect(new Set(efforts)).toEqual(new Set(['low']));
  });

  it('does NOT ask for reasoning on a call with nowhere to show it', async () => {
    // A plan turn streams into an assistant sink with `captureReasoning` off; paying a
    // reasoning surcharge for thinking no surface renders would be pure waste.
    const provider = new ScriptedProvider([{ text: '1. Trim the intro' }]);
    await drain(new Orchestrator(provider).streamPlan(input, opts()));
    expect(provider.requests[0]?.reasoningEffort).toBeUndefined();
  });

  it('shows no reasoning node when the model streams none', async () => {
    const provider = new StreamingChunkProvider([
      { type: 'text-delta', text: 'plain reply' },
      { type: 'done', text: 'plain reply' },
    ]);
    const events = await drain(new Orchestrator(provider).streamChat(input, opts()));
    expect(events.some((e) => e.type === 'reasoning')).toBe(false);
  });

  it("a non-streaming provider's `reasoning` field is still routed to the reasoning node", async () => {
    // Exercises providerChunks()'s complete()-drain fallback: a provider with no
    // `stream()` method whose single response carries `reasoning` alongside `text`.
    const provider = new FakeProvider({ text: 'the answer', reasoning: 'thinking it through' });
    const events = await drain(new Orchestrator(provider).streamChat(input, opts()));
    const reasoning = reduceEvents(events).nodes.find((n) => n.kind === 'reasoning');
    expect(reasoning).toMatchObject({ kind: 'reasoning', summaries: ['thinking it through'] });
  });

  it('settles an open reasoning node when the run is aborted mid-thought', async () => {
    const controller = new AbortController();
    const provider = new AbortAfterReasoningProvider(controller);
    const events = await drain(
      new Orchestrator(provider).streamChat(input, opts(controller.signal)),
    );
    // The reasoning row opened, then settled `done` on cancel (no stuck "Thinking…").
    const settled = events.filter((e) => e.type === 'reasoning');
    expect(settled.at(-1)).toMatchObject({ type: 'reasoning', done: true });
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'cancelled' });
  });

  it('emits an honest notification when context is trimmed to fit the budget (B2)', async () => {
    const tight: ContextInput = {
      project: makeProject({
        transcript: Array.from({ length: 400 }, (_, i) => ({
          word: `w${i}`,
          start: i,
          end: i + 1,
        })),
      }),
      userPrompt: 'summarize',
      budget: { contextWindow: 120, maxOutputTokens: 0, headroom: 0 },
    };
    const events = await drain(new Orchestrator(new MockProvider()).streamChat(tight, opts()));
    const notices = events.filter((e) => e.type === 'notification');
    expect(notices.length).toBeGreaterThan(0);
    expect(notices[0]).toMatchObject({ text: expect.stringContaining('trimmed') });
  });

  it('emits no trim notification for a small project', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamChat(input, opts()));
    expect(events.some((e) => e.type === 'notification')).toBe(false);
  });

  it('emits no text-delta for empty completion text (drain fallback)', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: '' })).streamChat(input, opts()),
    );
    expect(types(events)).not.toContain('assistant_delta');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('drains a complete()-only provider’s real usage without erroring (drain fallback)', async () => {
    // The input count updates the call's initial estimated context event with an exact one.
    const events = await drain(
      new Orchestrator(
        new FakeProvider({ text: 'hi', usage: { inputTokens: 12, outputTokens: 8 } }),
      ).streamChat(input, opts()),
    );
    expect(events.filter((event) => event.type === 'context_usage').at(-1)).toMatchObject({
      usedTokens: 12,
      estimated: false,
    });
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('defaults a missing input/output token count to 0 in the drain fallback', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'hi', usage: {} })).streamChat(input, opts()),
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('aborts to cancelled when the signal trips mid-stream', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'hi' })).streamChat(input, opts(aborted())),
    );
    expect(types(events)).toEqual(['status', 'context_usage', 'status']);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('completes normally with a present-but-untripped signal', async () => {
    const live = new AbortController().signal;
    const events = await drain(new Orchestrator(new MockProvider()).streamChat(input, opts(live)));
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });
});

describe('streamChat tool use (E5.5) — the question route can look up and ask', () => {
  const question = {
    question: 'What would you like to do next?',
    options: [
      { label: 'Review recent changes', description: 'Look at the latest edits.' },
      { label: 'Start a new task' },
    ],
  };
  const askResponse = (id = 'ask1'): AiResponse => ({
    text: 'Let me check with you first.',
    toolCalls: [{ id, name: 'ask_user', arguments: question }],
  });

  /** Answer the pending question as soon as the chat run blocks on it. */
  async function drainAnswering(
    stream: AsyncGenerator<AiEvent>,
    gate: ReturnType<typeof createAskUserGate>,
    answer: Parameters<typeof gate.resolve>[1],
  ): Promise<AiEvent[]> {
    let running = true;
    const resolver = (async () => {
      while (running) {
        gate.resolve('ask1', answer);
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    })();
    const out: AiEvent[] = [];
    for await (const event of stream) out.push(event);
    running = false;
    await resolver;
    return out;
  }

  it('advertises the E5 question scope — read/analysis/ask, never a mutating tool', async () => {
    const provider = new ScriptedProvider([{ text: 'answer' }]);
    await drain(new Orchestrator(provider).streamChat(input, opts()));
    const advertised = (provider.requests[0]?.tools ?? []).map((t) => t.name);
    expect(advertised).toContain('ask_user');
    expect(advertised).toContain('get_timeline');
    expect(advertised).not.toContain('delete_range');
    expect(advertised).not.toContain('render_preview');
  });

  it('sends the route contract that makes ask_user the only question channel', async () => {
    // The regression this pins: with tools but no instruction, the model's chat prior
    // wins and it writes the question — options and all — as unclickable markdown.
    const provider = new ScriptedProvider([{ text: 'answer' }]);
    await drain(new Orchestrator(provider).streamChat(input, opts()));
    const instruction = provider.requests[0]?.messages.at(-1);
    expect(instruction?.role).toBe('user');
    expect(instruction?.content).toContain('ask_user');
    expect(instruction?.content).toContain('only ask_user can collect the decision');
    expect(instruction?.content).toContain('Never write selectable choices as reply text');
  });

  it('records what the editor answered as a durable note, not only in this run', async () => {
    // The captured session: the model asked how the picture should sit in the vertical
    // frame, the editor chose "Full-bleed vertical crop", and the very next run rebuilt the
    // montage with no crop at all — the answer had lived only in the action log of the run
    // that asked. The note goes to the project's decisions tier, which every later run reads
    // back through its session-context digest.
    const gate = createAskUserGate();
    const remembered: { title: string; body: string }[] = [];
    const provider = new ScriptedProvider([askResponse(), { text: 'Understood.' }]);
    await drainAnswering(
      new Orchestrator(provider).streamChat(input, opts(), {
        controls: { askUser: gate, rememberDecision: (note) => remembered.push(note) },
      }),
      gate,
      { kind: 'answered', answer: 'Full-bleed vertical crop' },
    );
    expect(remembered).toHaveLength(1);
    // The question is the assistant's words; only the answer is the editor's, and it settles
    // that question — not the next request (desktop run 88c8b27d kept an old font answer over
    // a brief that named the fonts, because the stored note said "follow this on later turns").
    expect(remembered[0]!.title).toBe(`The assistant asked: ${question.question}`);
    expect(remembered[0]!.body).toContain('The editor answered: Full-bleed vertical crop');
    expect(remembered[0]!.body).toContain('a later request that asks for something else');
    expect(remembered[0]!.body).not.toContain('Follow this on later turns');
  });

  it('records nothing when the editor dismisses the question', async () => {
    // A dismissal is not a preference, and writing one down would teach later runs something
    // the editor never said.
    const gate = createAskUserGate();
    const remembered: unknown[] = [];
    const provider = new ScriptedProvider([askResponse(), { text: 'Stopped.' }]);
    await drainAnswering(
      new Orchestrator(provider).streamChat(input, opts(), {
        controls: { askUser: gate, rememberDecision: (note) => remembered.push(note) },
      }),
      gate,
      { kind: 'cancelled' },
    );
    expect(remembered).toEqual([]);
  });

  it('surfaces ask_user to the editor, pauses, and answers from what they picked', async () => {
    const gate = createAskUserGate();
    const provider = new ScriptedProvider([
      askResponse(),
      { text: 'Great — reviewing the recent changes.' },
    ]);
    const events = await drainAnswering(
      new Orchestrator(provider).streamChat(input, opts(), { controls: { askUser: gate } }),
      gate,
      { kind: 'answered', answer: 'Review recent changes' },
    );
    // The question reaches the host verbatim, options included — that is what the UI renders.
    const ask = events.find((e) => e.type === 'ask');
    expect(ask).toMatchObject({ toolCallId: 'ask1', question: question.question });
    expect(ask?.type === 'ask' && ask.options?.[0]?.label).toBe('Review recent changes');
    // The run honestly says it is stopped on a person.
    expect(events.some((e) => e.type === 'status' && e.status === 'awaiting_answer')).toBe(true);
    // The answer reaches the model's next turn, and the run ends in a real reply.
    const secondTurn = (provider.requests[1]?.messages ?? []).map((m) => m.content).join('\n');
    expect(secondTurn).toContain('Review recent changes');
    const final = events.filter((e) => e.type === 'assistant_message').at(-1);
    expect(final).toMatchObject({ text: 'Great — reviewing the recent changes.' });
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('surfaces a question with no options (free-text answer)', async () => {
    const gate = createAskUserGate();
    const provider = new ScriptedProvider([
      {
        text: 'Let me check with you first.',
        toolCalls: [{ id: 'ask1', name: 'ask_user', arguments: { question: 'What next?' } }],
      },
      { text: 'Got it.' },
    ]);
    const events = await drainAnswering(
      new Orchestrator(provider).streamChat(input, opts(), { controls: { askUser: gate } }),
      gate,
      { kind: 'answered', answer: 'do the thing' },
    );
    const ask = events.find((e) => e.type === 'ask');
    expect(ask).toMatchObject({ toolCallId: 'ask1', question: 'What next?' });
    expect(ask?.type === 'ask' && ask.options).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('a dismissed question stops the chat run as cancelled, never as an answer', async () => {
    const gate = createAskUserGate();
    const provider = new ScriptedProvider([askResponse(), { text: 'never sent' }]);
    const events = await drainAnswering(
      new Orchestrator(provider).streamChat(input, opts(), { controls: { askUser: gate } }),
      gate,
      { kind: 'cancelled' },
    );
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
    expect(provider.requests).toHaveLength(1);
  });

  it('degrades honestly when no ask gate is wired — never inventing an answer', async () => {
    const provider = new ScriptedProvider([askResponse(), { text: 'done' }]);
    const events = await drain(new Orchestrator(provider).streamChat(input, opts()));
    const secondTurn = (provider.requests[1]?.messages ?? []).map((m) => m.content).join('\n');
    expect(secondTurn).toContain('no way to reach them');
    expect(secondTurn).not.toContain('they answered');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('gives every tool-loop turn its OWN reasoning node, in transcript order', async () => {
    // The regression: every turn of the question route's tool loop streamed into ONE
    // reasoning node id, so the second block of thinking OVERWROTE the first in place —
    // the transcript lost the earlier rationale and showed the later one above the tool
    // cards it came after. Each model call owns its own node.
    const provider = new ScriptedProvider([
      { text: '', reasoning: 'first I check the timeline', toolCalls: [getTimeline('c1')] },
      { text: 'Here is what I found.', reasoning: 'now I can answer' },
    ]);
    const events = await drain(new Orchestrator(provider).streamChat(input, opts()));
    const view = reduceEvents(events);
    const reasoning = view.nodes.filter((n) => n.kind === 'reasoning');
    expect(reasoning).toHaveLength(2);
    expect(reasoning[0]).toMatchObject({ summaries: ['first I check the timeline'], done: true });
    expect(reasoning[1]).toMatchObject({ summaries: ['now I can answer'], done: true });
    expect(new Set(reasoning.map((n) => n.id)).size).toBe(2);
    // Order: think → tool card → think again.
    const kinds = view.nodes.map((n) => n.kind);
    expect(kinds.indexOf('reasoning')).toBeLessThan(kinds.indexOf('tool'));
    expect(kinds.lastIndexOf('reasoning')).toBeGreaterThan(kinds.indexOf('tool'));
  });

  it('refuses an out-of-scope mutating call with an honest failed card', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [deleteRange('c1', 0, 3)] },
      { text: 'I cannot edit from here, but here is what I found.' },
    ]);
    const events = await drain(new Orchestrator(provider).streamChat(input, opts()));
    // The card fails — never a checkmark for an edit this route cannot apply…
    expect(
      events.some(
        (e) => e.type === 'tool_call' && e.toolName === 'delete_range' && e.status === 'failed',
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    // …and the refusal reaches the model so it answers instead of retrying forever.
    const secondTurn = (provider.requests[1]?.messages ?? []).map((m) => m.content).join('\n');
    expect(secondTurn).toContain('Refused "delete_range"');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('aborts to cancelled even on the forced final (no-tools) turn', async () => {
    const gate = createAskUserGate();
    const controller = new AbortController();
    // Asks on every tool-bearing turn; the forced final turn (no tools) trips the abort.
    class AskThenAbortProvider implements AiProvider {
      public readonly name = 'mock' as const;
      public async complete(request: AiCompletionRequest): Promise<AiResponse> {
        if (request.tools) return askResponse();
        controller.abort();
        return { text: 'too late' };
      }
    }
    const events = await drainAnswering(
      new Orchestrator(new AskThenAbortProvider()).streamChat(input, opts(controller.signal), {
        controls: { askUser: gate },
      }),
      gate,
      { kind: 'answered', answer: 'Start a new task' },
    );
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('always terminates in a real answer — the final turn is issued without tools', async () => {
    const gate = createAskUserGate();
    // A model that would ask forever: the loop's last turn withholds tools, forcing text.
    const provider = new ScriptedProvider([askResponse()]);
    const events = await drainAnswering(
      new Orchestrator(provider).streamChat(input, opts(), { controls: { askUser: gate } }),
      gate,
      { kind: 'answered', answer: 'Start a new task' },
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    const last = provider.requests.at(-1);
    expect(last?.tools).toBeUndefined();
    expect(provider.requests.length).toBeGreaterThan(1);
  });
});

describe('streamPlan', () => {
  it('brackets the plan with reasoning and finishes completed', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamPlan(input, opts()));
    expect(events[0]).toMatchObject({ type: 'status', status: 'planning' });
    expect(types(events).filter((t) => t === 'reasoning')).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('aborts to cancelled', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'plan' })).streamPlan(input, opts(aborted())),
    );
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it("forwards a complete()-only provider's inline reasoning as a delta", async () => {
    const events = await drain(
      new Orchestrator(
        new FakeProvider({ text: 'plan', reasoning: 'thinking it through' }),
      ).streamPlan(input, opts()),
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it("forwards a complete()-only provider's real usage (no effectRuntime wired for this mode)", async () => {
    // streamPlan calls streamAssistant with NO effectRuntime, so a complete()-only
    // provider's response is drained through the `providerChunks` fallback — this is the
    // one path that turns `response.usage` into a `usage` chunk (and defaults an absent
    // token count to 0) rather than silently dropping real cost data (C1).
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'plan', usage: {} })).streamPlan(input, opts()),
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('does not route model reasoning-deltas (plan owns its own reasoning node)', async () => {
    // A reasoning model streaming inline thought must not spawn a second reasoning
    // stream on a plan turn — plan mode brackets its own "Drafting an edit plan".
    const provider = new StreamingChunkProvider([
      { type: 'reasoning-delta', text: 'model thinking' },
      { type: 'text-delta', text: '1. Do a thing' },
      { type: 'done', text: '1. Do a thing' },
    ]);
    const events = await drain(new Orchestrator(provider).streamPlan(input, opts()));
    expect(events.some((e) => e.type === 'reasoning_delta')).toBe(false);
    expect(types(events).filter((t) => t === 'reasoning')).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });
});

describe('streamEdit', () => {
  it('streams deltas → timeline action → diff → completed', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamEdit(input, opts()));
    expect(types(events)).toContain('timeline_action');
    const diff = events.find((e) => e.type === 'diff');
    expect(diff).toBeDefined();
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('falls back to "AI edit" reason for empty text and drains complete()', async () => {
    const provider = new FakeProvider({
      text: '',
      toolCalls: [
        { id: 'c', name: 'delete_range', arguments: { trackId: 'video_1', start: 0, end: 3 } },
      ],
    });
    const events = await drain(new Orchestrator(provider).streamEdit(input, opts()));
    const message = events.find((e) => e.type === 'assistant_message');
    expect(message).toMatchObject({ text: 'AI edit' });
    expect(types(events)).toContain('diff');
  });

  it('emits an error + failed when a tool call is invalid', async () => {
    const provider = new FakeProvider({
      text: 'x',
      toolCalls: [{ id: 'c', name: 'no_such_tool', arguments: {} }],
    });
    const events = await drain(new Orchestrator(provider).streamEdit(input, opts()));
    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'failed' });
  });

  it('aborts to cancelled before assembling', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'e' })).streamEdit(input, opts(aborted())),
    );
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('recovers per call: one bad call becomes a warning, the valid edit survives', async () => {
    const provider = new FakeProvider({
      text: 'mixed',
      toolCalls: [
        { id: 'bad', name: 'no_such_tool', arguments: {} },
        { id: 'ok', name: 'delete_range', arguments: { trackId: 'video_1', start: 0, end: 3 } },
      ],
    });
    const events = await drain(new Orchestrator(provider).streamEdit(input, opts()));
    // The bad call is surfaced honestly…
    expect(events.some((e) => e.type === 'warning')).toBe(true);
    // …but it no longer discards the valid call: the diff carries its operation
    // and the run completes instead of failing wholesale.
    const diff = events.find((e) => e.type === 'diff');
    expect(diff).toBeDefined();
    expect(
      (diff as { edit: { patch: { operations: unknown[] } } }).edit.patch.operations,
    ).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'completed' });
  });
});

describe('streamEdit variations (H1.5/P13.1 — opt-in "A/B compare")', () => {
  it('is unaffected when variations is omitted (default single-proposal behavior)', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamEdit(input, opts()));
    const diff = events.find((e) => e.type === 'diff') as { variants?: unknown } | undefined;
    expect(diff).toBeDefined();
    expect(diff?.variants).toBeUndefined();
    expect(events.some((e) => e.type === 'usage')).toBe(false);
  });

  it('proposes EDIT_VARIATION_COUNT real candidates and carries all of them on the diff', async () => {
    const provider = new ScriptedProvider([
      { text: 'Take A: trim the intro', toolCalls: [deleteRange('a', 0, 3)] },
      { text: 'Take B: trim more aggressively', toolCalls: [deleteRange('b', 0, 5)] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamEdit(input, opts(), { variations: true }),
    );
    const diff = events.find((e) => e.type === 'diff') as {
      edit: { text: string; patch: { operations: AnyOperation[] } };
      variants?: { text: string; patch: { operations: AnyOperation[] } }[];
    };
    expect(diff.variants).toHaveLength(2);
    expect(diff.edit.text).toBe('Take A: trim the intro');
    expect(diff.variants?.[0]?.text).toBe('Take A: trim the intro');
    expect(diff.variants?.[1]?.text).toBe('Take B: trim more aggressively');
    // Distinct candidates, not the same proposal twice.
    expect(diff.variants?.[0]?.patch.operations).not.toEqual(diff.variants?.[1]?.patch.operations);
    // The primary preview (rationale + timeline-action cards) reflects Take A only.
    expect(events.find((e) => e.type === 'assistant_message')).toMatchObject({
      text: 'Take A: trim the intro',
    });
    expect(types(events)).toContain('timeline_action');
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'completed' });
  });

  it('surfaces the REAL combined cost of every candidate call via a usage event', async () => {
    class UsageProvider implements AiProvider {
      // Priced identity: an unpriced provider reports usd 0 by design (`runPricingFor`).
      public readonly name = 'anthropic' as const;
      public readonly modelId = 'claude-opus-5';
      private index = 0;
      public async complete(): Promise<AiResponse> {
        this.index += 1;
        return {
          text: `take ${this.index}`,
          toolCalls: [deleteRange(`c${this.index}`, 0, this.index)],
          usage: { inputTokens: 100, outputTokens: 50 },
        };
      }
    }
    const events = await drain(
      new Orchestrator(new UsageProvider()).streamEdit(input, opts(), { variations: true }),
    );
    const usage = events.find((e) => e.type === 'usage') as
      { tokens: number; usd: number } | undefined;
    expect(usage).toBeDefined();
    // Two candidates × (100 + 50) tokens = 300 — the SUM, not just one candidate's usage.
    expect(usage?.tokens).toBe(300);
    expect(usage?.usd).toBeGreaterThan(0);
  });

  it('defaults a candidate’s missing token count to 0 (partial usage on either side)', async () => {
    class PartialUsageProvider implements AiProvider {
      public readonly name = 'mock' as const;
      private index = 0;
      public async complete(): Promise<AiResponse> {
        this.index += 1;
        // Candidate 1 reports only input tokens, candidate 2 only output — each exercises
        // one side of the `?? 0` fallback in the per-candidate cost accounting.
        const usage = this.index === 1 ? { inputTokens: 40 } : { outputTokens: 12 };
        return {
          text: `take ${this.index}`,
          toolCalls: [deleteRange(`c${this.index}`, 0, this.index)],
          usage,
        };
      }
    }
    const events = await drain(
      new Orchestrator(new PartialUsageProvider()).streamEdit(input, opts(), { variations: true }),
    );
    const usage = events.find((e) => e.type === 'usage') as { tokens: number } | undefined;
    expect(usage?.tokens).toBe(52); // (40 + 0) + (0 + 12) — both `?? 0` fallbacks applied
  });

  it('falls back to an "AI edit" label when a candidate returns empty model text', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [deleteRange('a', 0, 1)] },
      { text: '', toolCalls: [deleteRange('b', 0, 2)] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamEdit(input, opts(), { variations: true }),
    );
    const diff = events.find((e) => e.type === 'diff') as { edit: { text: string } };
    expect(diff.edit.text).toBe('AI edit');
  });

  it('never fabricates cost when no candidate reports real usage (mock/Ollama-style)', async () => {
    const events = await drain(
      new Orchestrator(new MockProvider()).streamEdit(input, opts(), { variations: true }),
    );
    const usage = events.find((e) => e.type === 'usage') as
      { tokens: number; usd: number } | undefined;
    expect(usage).toEqual(expect.objectContaining({ type: 'usage', tokens: 0, usd: 0 }));
  });

  it('drops a candidate that calls no tool, keeping the other real candidate', async () => {
    const provider = new ScriptedProvider([
      { text: 'no edit here', toolCalls: [] },
      { text: 'a real take', toolCalls: [deleteRange('x', 0, 2)] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamEdit(input, opts(), { variations: true }),
    );
    const diff = events.find((e) => e.type === 'diff') as {
      edit: { text: string };
      variants?: unknown[];
    };
    expect(diff.edit.text).toBe('a real take');
    // Only one real candidate survived — no multi-variant switcher for a single take.
    expect(diff.variants).toBeUndefined();
  });

  it('fails honestly when EVERY candidate produces nothing reviewable', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'no tools called' })).streamEdit(input, opts(), {
        variations: true,
      }),
    );
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'failed' });
  });

  it('aborts to cancelled without assembling a diff', async () => {
    const events = await drain(
      new Orchestrator(
        new FakeProvider({ text: 'e', toolCalls: [deleteRange('a', 0, 1)] }),
      ).streamEdit(input, opts(aborted()), { variations: true }),
    );
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });
});

describe('editVariations (H1.5/P13.1 — non-streaming batch entry point)', () => {
  it('reuses assembleEdit per candidate: two distinct, independently-validated patches', async () => {
    const provider = new ScriptedProvider([
      { text: 'Take A', toolCalls: [deleteRange('a', 0, 3)] },
      { text: 'Take B', toolCalls: [deleteRange('b', 2, 6)] },
    ]);
    const { variants, cost } = await new Orchestrator(provider).editVariations(input);
    expect(variants).toHaveLength(2);
    expect(variants[0]?.validation.valid).toBe(true);
    expect(variants[1]?.validation.valid).toBe(true);
    expect(cost).toEqual({ tokens: 0, usd: 0 });
  });

  it('a malformed call drops only its own candidate, not the whole run', async () => {
    const provider = new ScriptedProvider([
      { text: 'bad', toolCalls: [{ id: 'bad', name: 'no_such_tool', arguments: {} }] },
      { text: 'good', toolCalls: [deleteRange('ok', 0, 2)] },
    ]);
    const { variants } = await new Orchestrator(provider).editVariations(input);
    expect(variants).toHaveLength(1);
    expect(variants[0]?.text).toBe('good');
  });
});

describe('streamAgent — an identical edit re-sent (run 001be135)', () => {
  const deletedRanges = (events: AiEvent[]): string[] =>
    events.flatMap((e) =>
      e.type === 'timeline_action' && e.action === 'Deleted range' ? [e.detail ?? ''] : [],
    );

  it('does not run the same edit again while nothing has landed since', async () => {
    const provider = new ScriptedProvider([
      { text: 'Trimming the first second.', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'Trimming the first second.', toolCalls: [deleteRange('b', 0, 1)] },
      { text: 'Done.' },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(deletedRanges(events)).toHaveLength(1);
    expect(events.some((e) => e.type === 'tool_call' && e.id === 'b')).toBe(false);
    // The editor hears what happened, without a promise about what comes next.
    const notices = events.flatMap((e) => (e.type === 'notification' ? [e.text] : []));
    expect(notices).toContain(
      'Not run again: the same edits already landed earlier in this run, and nothing has changed since.',
    );
    expect(notices.join(' ')).not.toContain('moving on');
    // The model is told why the call did not run.
    const told = JSON.stringify(provider.requests.at(-1)?.messages ?? []);
    expect(told).toContain('these exact calls already landed earlier in this run');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('runs the same call again once another edit has landed: it is a different edit now', async () => {
    // Re-captioning after a recut is the real case: `caption_the_edit` with the same
    // arguments must rebuild the cues for the new cut, not be skipped as "already landed".
    const provider = new ScriptedProvider([
      { text: 'Trimming the first second.', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'Trimming the tail.', toolCalls: [deleteRange('b', 7, 8)] },
      { text: 'Trimming the first second again.', toolCalls: [deleteRange('c', 0, 1)] },
      { text: 'Done.' },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // The third call RAN against the timeline as it is now. (A lifted range leaves a gap,
    // so this one really moves nothing, and the per-call outcome, measured off the project,
    // says so; a recut under a caption track is where the same call rebuilds new cues.)
    const ran = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'c');
    expect(ran).toMatchObject({ summary: expect.stringContaining('doing it again moved nothing') });
    expect(
      events.some((e) => e.type === 'notification' && e.text.startsWith('Not run again')),
    ).toBe(false);
  });
});

describe('streamAgent — an edit that returns to an earlier value', () => {
  const gain = (id: string, gainDb: number) => ({
    id,
    name: 'adjust_audio',
    arguments: { clipId: 'clip_a', gainDb },
  });
  /** The gain each published patch sets, in order: what a host would commit. */
  const gainsOf = (events: readonly AiEvent[]): unknown[] =>
    events.flatMap((e) =>
      e.type === 'diff'
        ? e.edit.patch.operations.map((op) => (op as { gainDb?: number }).gainDb)
        : [],
    );
  const thereAndBack = () =>
    new ScriptedProvider([
      { text: 'Setting the music back.', toolCalls: [gain('g1', -18)] },
      { text: 'A little louder.', toolCalls: [gain('g2', -6)] },
      { text: 'No, back down.', toolCalls: [gain('g3', -18)] },
      { text: 'Done.', toolCalls: [] },
    ]);

  it('applies all three edits, so the timeline ends on the value asked for last', async () => {
    const events = await drain(new Orchestrator(thereAndBack()).streamAgent(input, opts()));
    expect(gainsOf(events)).toEqual([-18, -6, -18]);
    const final = events
      .flatMap((e) => (e.type === 'diff' ? [e.edit.patch] : []))
      .reduce((project, patch) => applyProjectPatch(project, patch), input.project);
    const clip = final.timeline.tracks.flatMap((t) => t.clips).find((c) => c.id === 'clip_a');
    expect(clip?.effects.map((effect) => effect.params['gainDb'])).toEqual([-18]);
    const told = events.filter((e) => e.type === 'tool_result' && e.toolCallId === 'g3');
    expect(JSON.stringify(told)).not.toMatch(/already/);
  });

  it('waits for the host to rule on the repeat, not on the first time the edit was made', async () => {
    // Same operations, same patch id: a verdict recorded for the first commit is not a
    // verdict on the third edit, and reading it as one hides a refusal.
    const ledger = new InMemoryPatchCommitLedger();
    const events: AiEvent[] = [];
    let proposals = 0;
    for await (const event of new Orchestrator(thereAndBack()).streamAgent(input, opts(), {
      commitLedger: ledger,
      maxSteps: 5,
    })) {
      if (event.type === 'diff') {
        proposals += 1;
        const refused = proposals === 3;
        // The desktop rules after the event leaves the run's queue, so the run may ask first.
        setTimeout(() => {
          ledger.record(
            event.edit.patch.patchId,
            refused
              ? { state: 'stale', reason: 'this project is not open in FramePilot' }
              : { state: 'committed', revision: 1 },
          );
        }, 0);
      }
      events.push(event);
    }
    expect(proposals).toBe(3);
    expect(JSON.stringify(events)).toContain('this project is not open in FramePilot');
    const state = events.filter((e) => e.type === 'run_state').at(-1);
    const working = state?.type === 'run_state' ? state.working : undefined;
    // Two edits landed and the third did not: the project stands where the second left it.
    expect(working?.currentProjectRevision).toBe(2);
  });
});

describe('streamAgent', () => {
  it('streams per-step reasoning/tool/action events and a terminal diff + completed', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamAgent(input, opts()));
    const kinds = types(events);
    expect(events[0]).toMatchObject({ status: 'thinking' });
    expect(kinds).toContain('tool_call');
    expect(kinds).toContain('reasoning');
    expect(kinds).toContain('timeline_action');
    // An unplanned agent run emits NO pinned plan checklist — the per-step reasoning +
    // tool cards ARE the visible activity (a plan node appears only when one is drafted).
    expect(kinds).not.toContain('plan');
    // No progress events: an agent run has no measurable percentage (#5), so the
    // sidebar shows activity (reasoning/tools), never a fake bar.
    expect(kinds).not.toContain('progress');
    const view = reduceEvents(events);
    expect(view.status).toBe('completed');
    expect(view.nodes.some((n) => n.kind === 'diff')).toBe(true);
  });

  it('wires an injected effectObserver into the run’s model-effect lifecycle', async () => {
    const seen: string[] = [];
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'all done' }), {
        effectObserver: {
          onRequested: () => {
            seen.push('requested');
          },
          onSettled: () => {
            seen.push('settled');
          },
          onFailed: () => {
            seen.push('failed');
          },
        },
      }).streamAgent(input, opts()),
    );
    // The model called no tools and finished on its own, so the run completes (ADR 0199);
    // the observer wiring under test here fires regardless of the terminal verdict.
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(seen).toContain('requested');
    expect(seen).toContain('settled');
  });

  it('hands the run’s recorded effects to onRecording when recordEffects is on (P7.3)', async () => {
    let recording: unknown;
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'all done' }), {
        recordEffects: true,
        onRecording: (r) => {
          recording = r;
        },
      }).streamAgent(input, opts()),
    );
    // The model finished on its own, so the run completes (ADR 0199); the recording under
    // test here still captures every effect regardless of the terminal verdict.
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(recording).toMatchObject({ effects: expect.any(Array) });
    expect((recording as { effects: unknown[] }).effects.length).toBeGreaterThan(0);
  });

  it('finishes with an assistant summary when the model stops calling tools', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'all done' })).streamAgent(input, opts()),
    );
    expect(events.find((e) => e.type === 'assistant_message')).toMatchObject({ text: 'all done' });
    // No edit landed, but the model finished on its own and nothing was refused — its
    // summary is the answer, so the run completes (ADR 0199, superseding ADR 0081 here).
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('fails honestly when the model returns nothing at all (no text, no tool call)', async () => {
    // The regression this pins: a provider that drops the request after 200 headers used to
    // reach the creator as "Done — no further edits." on an untouched timeline.
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: '' })).streamAgent(input, opts()),
    );
    expect(events.some((e) => e.type === 'assistant_message')).toBe(false);
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      message: expect.stringContaining('empty response'),
      retryable: true,
    });
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it("retries a dropped step in place, and uses the retry's answer", async () => {
    // The provider dropping ONE request must not end the run: `ResilientProvider` cannot
    // replay it (the failure lands after a 200), so the step retries here.
    const provider = new ScriptedStreamProvider([
      [{ type: 'done', text: '' }],
      [
        { type: 'tool-call', call: deleteRange('c1', 0, 3) },
        { type: 'done', text: 'trimmed the head' },
      ],
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(provider.calls).toBeGreaterThan(1);
    expect(events.some((e) => e.type === 'diff')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });

  it('gives up after the bounded retry when every attempt is empty', async () => {
    const provider = new ScriptedStreamProvider([[{ type: 'done', text: '' }]]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // One attempt plus one retry, then an honest failure — never an unbounded loop.
    expect(provider.calls).toBe(2);
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      message: expect.stringContaining('empty response'),
      retryable: true,
    });
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('never ends a run on a reply the provider says it cut off', async () => {
    // The captured run ended on the words "Rebuilding the 30 seconds as a 23-shot" with
    // nothing applied, and published that fragment as its final message.
    const provider = new ScriptedStreamProvider([
      [
        { type: 'text-delta', text: 'Rebuilding the 30 seconds as a 23-shot' },
        { type: 'done', text: 'Rebuilding the 30 seconds as a 23-shot', truncated: true },
      ],
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(provider.calls).toBe(2);
    expect(events.some((e) => e.type === 'warning' && /ran out of output room/.test(e.text))).toBe(
      true,
    );
    // The fragment is not the run's last word.
    expect(
      events.some(
        (e) => e.type === 'assistant_message' && /23-shot/.test((e as { text: string }).text),
      ),
    ).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('lets a truncated reply stand once work has landed', async () => {
    // A cut-off summary AFTER an edit is survivable: the edits are the deliverable, and
    // retrying would re-bill a turn that already did its job.
    const provider = new ScriptedStreamProvider([
      [
        { type: 'tool-call', call: deleteRange('c1', 0, 3) },
        { type: 'done', text: 'trimmed' },
      ],
      [
        { type: 'text-delta', text: 'and then I' },
        { type: 'done', text: 'and then I', truncated: true },
      ],
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // Two calls: the edit, then the cut-off summary that ends the run. (The advisory fix turn
    // that used to follow is gone — ADR 0199; the self-check only reports.)
    expect(provider.calls).toBe(2);
    expect(events.some((e) => e.type === 'warning' && /ran out of output room/.test(e.text))).toBe(
      false,
    );
    expect(events.some((e) => e.type === 'diff')).toBe(true);
  });

  it('keeps applied edits when a LATER turn comes back empty', async () => {
    // The empty-response guard must not throw away work: an edit that already landed is
    // reviewable output, so the run warns and settles instead of failing wholesale.
    const events = await drain(
      new Orchestrator(
        new ScriptedProvider([
          { text: '', toolCalls: [deleteRange('c1', 0, 3)] },
          { text: '', toolCalls: [] },
        ]),
      ).streamAgent(input, opts()),
    );
    expect(events.some((e) => e.type === 'diff')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.some((e) => e.type === 'warning' && /empty response/.test(e.text))).toBe(true);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('aborts to cancelled with no trailing diff — turns that never ran offer nothing', async () => {
    // ADR 0056: applyable output is the per-turn diffs, emitted as turns land. A run
    // aborted before any turn applied has emitted none — and the terminal path must
    // NOT add a combined diff (it would double-offer ops in runs that DID land turns).
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(aborted())),
    );
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('emits one turn-scoped diff per applied turn, and no finalize diff (ADR 0056)', async () => {
    // Two editing turns → two live diffs (scope 'turn', 1-based turnIndex), each carrying
    // exactly that turn's ops so hosts can apply/review mid-run. The terminal boundary
    // adds NO combined diff — the per-turn diffs are the run's only applyable output.
    const provider = new ScriptedProvider([
      { text: 'first', toolCalls: [deleteRange('a', 0, 3)] },
      { text: 'second', toolCalls: [deleteRange('b', 8, 9)] },
      { text: 'done' },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 3 }),
    );
    const diffs = events.filter((e) => e.type === 'diff');
    expect(diffs).toHaveLength(2);
    expect(diffs[0]).toMatchObject({ scope: 'turn', turnIndex: 1 });
    expect(diffs[1]).toMatchObject({ scope: 'turn', turnIndex: 2 });
    expect(diffs[0]?.type === 'diff' && diffs[0].edit.patch.operations).toHaveLength(1);
    expect(diffs[1]?.type === 'diff' && diffs[1].edit.patch.operations).toHaveLength(1);
    // Each turn's diff is valid against the working project its turn saw, so applying
    // them in order reproduces the full run.
    for (const d of diffs) expect(d.type === 'diff' && d.edit.validation.valid).toBe(true);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('advertises the bundled skills manifest in agent context and serves load_skill bodies (ADR 0057)', async () => {
    // A capturing provider proves the manifest tier reached the model, and the
    // scripted load_skill call proves the body round-trips as a read-tool result.
    const requests: AiCompletionRequest[] = [];
    const responses: AiResponse[] = [
      {
        text: 'reading the playbook',
        toolCalls: [{ id: 's1', name: 'load_skill', arguments: { name: 'keyframe-animation' } }],
      },
      { text: 'done' },
    ];
    let index = 0;
    const provider: AiProvider = {
      name: 'mock',
      complete: async (request: AiCompletionRequest) => {
        requests.push(request);
        const response = responses[Math.min(index, responses.length - 1)];
        index += 1;
        return response as AiResponse;
      },
    };
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // The manifest (name + description + load_skill instruction) is in the agent context.
    const contextText = (requests[0]?.messages ?? []).map((m) => m.content).join('\n');
    expect(contextText).toContain('call load_skill');
    expect(contextText).toContain('keyframe-animation');
    // The tool call ran as a read and returned the full body to the model.
    const toolResult = events.find((e) => e.type === 'tool_result');
    expect(
      toolResult?.type === 'tool_result' ? JSON.stringify(toolResult.result ?? '') : '',
    ).toContain('Keyframe animation');
    expect(
      events.some(
        (e) => e.type === 'tool_call' && e.toolName === 'load_skill' && e.status === 'completed',
      ),
    ).toBe(true);
    // `load_skill` is a read tool; the model then finished on its own (ADR 0199).
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  describe('ask_user — the model asks, the run waits (P12)', () => {
    const askCall = (args: Record<string, unknown>): AiResponse => ({
      text: 'I need to know something first',
      toolCalls: [{ id: 'ask1', name: 'ask_user', arguments: args }],
    });
    const question = {
      question: 'This footage has no faces to track. What would you like instead?',
      options: [
        { label: 'Punch in on the centre', description: 'A slow 110% push on each still.' },
        { label: 'Leave the framing alone' },
      ],
    };

    /** Answer the pending question as soon as the run blocks on it. */
    async function drainAnswering(
      stream: AsyncGenerator<AiEvent>,
      gate: ReturnType<typeof createAskUserGate>,
      answer: Parameters<typeof gate.resolve>[1],
    ): Promise<AiEvent[]> {
      let running = true;
      const resolver = (async () => {
        while (running) {
          gate.resolve('ask1', answer);
          await new Promise<void>((r) => setTimeout(r, 0));
        }
      })();
      const out: AiEvent[] = [];
      for await (const event of stream) out.push(event);
      running = false;
      await resolver;
      return out;
    }

    it('surfaces the model’s own question and feeds the answer back into the run', async () => {
      const gate = createAskUserGate();
      const provider = new ScriptedProvider([askCall(question), { text: 'done' }]);
      const events = await drainAnswering(
        new Orchestrator(provider).streamAgent(input, opts(), {}, { askUser: gate }),
        gate,
        { kind: 'answered', answer: 'Punch in on the centre' },
      );

      // The question reaches the host verbatim — nothing about it is ours, which is what
      // lets a situation we never enumerated be asked about at all.
      const ask = events.find((e) => e.type === 'ask');
      expect(ask).toMatchObject({ toolCallId: 'ask1', question: question.question });
      expect(ask?.type === 'ask' && ask.options?.[0]?.label).toBe('Punch in on the centre');
      // The run honestly says it is stopped on a person, not "Reading…".
      expect(events.some((e) => e.type === 'status' && e.status === 'awaiting_answer')).toBe(true);
      // …and the ANSWER reaches the model's next turn.
      const secondTurn = (provider.requests[1]?.messages ?? []).map((m) => m.content).join('\n');
      expect(secondTurn).toContain('Punch in on the centre');
      // Neither turn made an edit (`ask_user` then a plain "done"); the model finished on
      // its own, so the run completes (ADR 0199).
      expect(events.at(-1)).toMatchObject({ status: 'completed' });
    });

    it('treats a dismissed question as a stop, never as an answer', async () => {
      const gate = createAskUserGate();
      const provider = new ScriptedProvider([askCall(question), { text: 'done' }]);
      const events = await drainAnswering(
        new Orchestrator(provider).streamAgent(input, opts(), {}, { askUser: gate }),
        gate,
        { kind: 'cancelled' },
      );
      expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
      // The model must not be told anything about what the editor "wanted".
      const secondTurn = JSON.stringify(provider.requests[1] ?? {});
      expect(secondTurn).not.toContain('answered');
    });

    it('degrades honestly — never inventing an answer — when nobody can be asked', async () => {
      // No askUser wired (a headless/parity run): the model is told plainly that it
      // cannot reach anyone and must disclose its assumption. Fabricating "the editor
      // said yes" is the worst possible outcome of asking.
      const provider = new ScriptedProvider([askCall(question), { text: 'done' }]);
      await drain(new Orchestrator(provider).streamAgent(input, opts()));
      const secondTurn = (provider.requests[1]?.messages ?? []).map((m) => m.content).join('\n');
      expect(secondTurn).toContain('no way to reach them');
      expect(secondTurn).not.toContain('they answered');
    });

    it('fails the call — not the run — when the model malforms its question', async () => {
      const gate = createAskUserGate();
      const provider = new ScriptedProvider([
        askCall({ question: 'ok?', options: [{ label: 'only one' }] }), // min 2 options
        { text: 'done' },
      ]);
      const events = await drain(
        new Orchestrator(provider).streamAgent(input, opts(), {}, { askUser: gate }),
      );
      // No prompt is rendered from junk…
      expect(events.some((e) => e.type === 'ask')).toBe(false);
      // …the call fails its own card, and the run continues so the model can correct it.
      expect(
        events.some(
          (e) => e.type === 'tool_call' && e.toolName === 'ask_user' && e.status === 'failed',
        ),
      ).toBe(true);
      // The malformed `ask_user` call fails its own card and the run continues (that is
      // the point of this test). The model then ends without retrying: nothing changed and
      // its last attempt failed, so the run reads failed, not answered (ADR 0199 §5).
      expect(provider.requests).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ status: 'failed' });
    });

    it('ignores an answer to a question that is no longer pending', async () => {
      // A stale answer must never satisfy the current question — the model would be
      // handed a reply to something it never asked.
      const gate = createAskUserGate();
      const seen: string[] = [];
      const pending = gate.requestAnswer('ask1', 'first?');
      void pending.then((a) => seen.push(a.kind === 'answered' ? a.answer : 'cancelled'));
      gate.resolve('some-other-call', { kind: 'answered', answer: 'wrong' });
      await new Promise<void>((r) => setTimeout(r, 0));
      expect(seen).toEqual([]);
      gate.resolve('ask1', { kind: 'answered', answer: 'right' });
      await new Promise<void>((r) => setTimeout(r, 0));
      expect(seen).toEqual(['right']);
    });
  });

  describe('visual grounding round-trip (MI6.3)', () => {
    // One evidence packet the mock engine returns for search_visual — the shape the
    // sidecar's unwrapVisualSearch settles ({ packets, backend }). The caption is what
    // the model must cite instead of guessing from the transcript.
    const productPacket = {
      assetId: 'asset_1',
      t0: 4,
      t1: 6,
      sceneId: 'scene_2',
      score: 0.91,
      caption: 'a hand holds up the product box to camera',
      transcriptOverlap: 'here is the product',
      sources: ['vector', 'caption'],
    };

    /** A host executor that answers ONLY search_visual, with one evidence packet. */
    class VisualSearchExecutor implements HostToolExecutor {
      public readonly calls: ToolCall[] = [];
      public async run(call: ToolCall): Promise<HostToolOutcome> {
        this.calls.push(call);
        if (call.name === 'search_visual') {
          return {
            status: 'completed',
            summary: 'Found 1 visual evidence packet',
            data: { packets: [productPacket], backend: 'clip' },
          };
        }
        throw new Error(`unexpected host tool ${call.name}`);
      }
    }

    it('search_visual → cite the evidence → edit → summary, with no re-search spin', async () => {
      // The whole retrieve-before-assume loop MI6.3 asks the contract to drive: the model
      // grounds a content-dependent request ("cut to the product shot") in search_visual,
      // the evidence is fed back into its next turn, it commits ONE edit citing it, and the
      // run ends — it never re-runs the search waiting for a better answer.
      const executor = new VisualSearchExecutor();
      const provider = new ScriptedProvider([
        {
          text: 'Finding the product shot',
          toolCalls: [{ id: 'v1', name: 'search_visual', arguments: { query: 'the product' } }],
        },
        {
          text: 'Cutting to the product box at 4–6s',
          toolCalls: [
            { id: 't1', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 4 } },
          ],
        },
        { text: 'Done — cut to the product shot.' },
      ]);
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(input, opts(), { maxSteps: 3 }),
      );

      // 1) the visual search ran, and exactly once — no infinite re-search loop. (The
      // card streams running→completed, so the completed event is the settled one, and
      // the executor's own tally is the ground truth for how many searches actually ran.)
      const searchDone = events.filter(
        (e) => e.type === 'tool_call' && e.toolName === 'search_visual' && e.status === 'completed',
      );
      expect(searchDone).toHaveLength(1);
      expect(executor.calls.filter((c) => c.name === 'search_visual')).toHaveLength(1);

      // 2) the evidence packet reached the UI result card (full data, for the popup)…
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'v1');
      expect(JSON.stringify(result?.type === 'tool_result' ? (result.result ?? '') : '')).toContain(
        'the product box',
      );

      // 3) …and was fed back into the model's NEXT turn — the digest note carries the
      // caption, so the model cites real footage rather than inventing what is on screen.
      const secondTurn = (provider.requests[1]?.messages ?? []).map((m) => m.content).join('\n');
      expect(secondTurn).toContain('a hand holds up the product box');

      // 4) the run committed a real edit (the trim citing the packet's 4–6s window)…
      const diff = events.find((e) => e.type === 'diff');
      expect(diff?.type === 'diff' && diff.edit.patch.operations.length).toBeGreaterThan(0);
      // …the model's own terminal rationale was reached (it stopped calling tools)…
      const messages = events.filter((e) => e.type === 'assistant_message');
      expect(
        messages.some(
          (e) => e.type === 'assistant_message' && e.text === 'Done — cut to the product shot.',
        ),
      ).toBe(true);
      // …and the run terminated with a completion summary, not another search.
      const summary = messages.at(-1);
      expect(summary?.type === 'assistant_message' && summary.text).toMatch(/Applied 1 edit/);
      expect(events.at(-1)).toMatchObject({ status: 'completed' });
    });
  });

  it('pins a loaded playbook into every later turn, whole and exactly once (ADR 0057)', async () => {
    // Regression (the "agent loads skills forever, edits nothing" bug): load_skill's
    // result was fed to the model through the generic read-preview path, which
    // JSON-escaped a ~3 KB playbook and sliced it at 1200 chars — about a third,
    // mid-sentence. The model never received the craft instructions it asked for,
    // re-called load_skill every turn to try again, and the Conductor's no-progress
    // guard ended the run with zero edits. The pre-existing test above asserts only that
    // the body reached the UI popup (`tool_result.result`) — never the MODEL's messages —
    // which is exactly how this shipped. So assert on what the model actually reads.
    const { BUNDLED_SKILLS } = await import('./skills.js');
    const skill = BUNDLED_SKILLS.find((s) => s.name === 'keyframe-animation');
    const other = BUNDLED_SKILLS.find((s) => s.name === 'color-grading');
    if (!skill || !other) throw new Error('fixture skills missing');

    const requests: AiCompletionRequest[] = [];
    // Mirrors the real transcript: load a skill, then next turn load another one AND
    // re-load the first. (An exact whole-turn repeat is already stopped by the
    // Conductor's signature guard, so the realistic spin varies which skills each turn.)
    const responses: AiResponse[] = [
      {
        text: 'reading the playbook',
        toolCalls: [{ id: 's1', name: 'load_skill', arguments: { name: 'keyframe-animation' } }],
      },
      {
        text: 'reading more',
        toolCalls: [
          { id: 's2', name: 'load_skill', arguments: { name: 'color-grading' } },
          { id: 's3', name: 'load_skill', arguments: { name: 'keyframe-animation' } },
        ],
      },
      { text: 'done' },
    ];
    let index = 0;
    const provider: AiProvider = {
      name: 'mock',
      complete: async (request: AiCompletionRequest) => {
        requests.push(request);
        const response = responses[Math.min(index, responses.length - 1)];
        index += 1;
        return response as AiResponse;
      },
    };
    await drain(new Orchestrator(provider).streamAgent(input, opts()));

    const textOf = (i: number): string =>
      (requests[i]?.messages ?? []).map((m) => m.content).join('\n');
    // Turn 1 asked for the skill; turn 2 must actually HAVE it — the whole body, not a
    // truncated fragment. This is the assertion the old preview path could never pass.
    expect(textOf(0)).not.toContain(skill.body);
    expect(textOf(1)).toContain(skill.body);
    // Both playbooks are pinned by turn 3, each exactly once: a body is never re-pasted
    // per load, so a run that loads several skills does not multiply KB of duplicated
    // prompt every turn.
    expect(textOf(2).split(skill.body).length - 1).toBe(1);
    expect(textOf(2).split(other.body).length - 1).toBe(1);
    // ...and the re-load is answered by pointing at the pinned copy, not re-fetching it.
    expect(textOf(2)).toContain('already loaded earlier this run');
  });

  it('bounds how many playbooks one run pins, refusing honestly (ADR 0057)', async () => {
    // A pinned body rides in every later turn, so the pin is bounded (MAX_PINNED_SKILLS)
    // like every other budget here — by whole records with an explicit refusal, never a
    // silent mid-body cut. Load 9 distinct skills across two turns; the 9th is refused.
    const { BUNDLED_SKILLS } = await import('./skills.js');
    const names = BUNDLED_SKILLS.slice(0, 9).map((s) => s.name);
    expect(names).toHaveLength(9);

    const requests: AiCompletionRequest[] = [];
    let index = 0;
    const provider: AiProvider = {
      name: 'mock',
      complete: async (request: AiCompletionRequest) => {
        requests.push(request);
        index += 1;
        if (index > 2) return { text: 'done' } as AiResponse;
        // Turn 1 loads 8 (the cap); turn 2 asks for a 9th.
        const batch = index === 1 ? names.slice(0, 8) : names.slice(8);
        return {
          text: 'loading',
          toolCalls: batch.map((name, i) => ({
            id: `s${index}_${i}`,
            name: 'load_skill',
            arguments: { name },
          })),
        } as AiResponse;
      },
    };
    await drain(new Orchestrator(provider).streamAgent(input, opts(), { autoRepair: false }));

    const third = (requests[2]?.messages ?? []).map((m) => m.content).join('\n');
    // The 9th was refused with an honest, actionable reason...
    expect(third).toContain('which is the limit');
    // ...the first 8 are all still pinned, whole...
    for (const name of names.slice(0, 8)) {
      const body = BUNDLED_SKILLS.find((s) => s.name === name)?.body ?? '';
      expect(third).toContain(body);
    }
    // ...and the refused 9th's body never entered the context.
    const ninth = BUNDLED_SKILLS.find((s) => s.name === names[8])?.body ?? '';
    expect(third).not.toContain(ninth);
  });

  it('hands a playbook loaded on a question turn to the model, once (ADR 0057)', async () => {
    // The question route sends no run history, so the note said "its full playbook is above"
    // about text the model never got.
    const { BUNDLED_SKILLS } = await import('./skills.js');
    const skill = BUNDLED_SKILLS.find((s) => s.name === 'keyframe-animation')!;
    const load = {
      text: 'Reading up.',
      toolCalls: [{ id: 's1', name: 'load_skill', arguments: { name: skill.name } }],
    };
    const provider = new ScriptedProvider([load, load, { text: 'Ease out into the hold.' }]);
    await drain(new Orchestrator(provider).streamChat(input, opts()));
    const sent = provider.requests.map(({ messages }) => messages.map((m) => m.content).join('\n'));
    expect(sent).toHaveLength(3);
    expect(sent[1]).toContain(skill.body);
    expect(sent[1]!.indexOf(skill.body)).toBeLessThan(
      sent[1]!.indexOf('its full playbook is above'),
    );
    expect(sent[2]!.split(skill.body)).toHaveLength(2);
    expect(sent[2]).toContain('already loaded earlier this run');
  });

  it('keeps a loaded playbook, once, to the end of a long run (ADR 0057)', async () => {
    // A playbook that could be cleared for room mid-run would cost a long run the craft it
    // paid a turn for. It is a history entry of its own, which nothing clears.
    const { BUNDLED_SKILLS } = await import('./skills.js');
    const skill = BUNDLED_SKILLS.find((s) => s.name === 'keyframe-animation');
    if (!skill) throw new Error('fixture skill missing');

    const requests: AiCompletionRequest[] = [];
    let index = 0;
    const provider: AiProvider = {
      name: 'mock',
      complete: async (request: AiCompletionRequest) => {
        requests.push(request);
        index += 1;
        // Turn 1 loads the skill; every later turn lands a REAL edit (which resets the
        // no-progress streak, so the run keeps going) until the log window overflows.
        if (index === 1) {
          return {
            text: 'load',
            toolCalls: [
              { id: 's1', name: 'load_skill', arguments: { name: 'keyframe-animation' } },
            ],
          } as AiResponse;
        }
        return {
          text: 'trimming',
          toolCalls: [
            {
              id: `t${index}`,
              // A distinct, valid trim each turn: real ops, never a repeated signature.
              name: 'trim_clip',
              arguments: { clipId: 'clip_a', start: 0, end: 6 - index * 0.1 },
            },
          ],
        } as AiResponse;
      },
    };
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 9, autoRepair: false }),
    );

    const last = (requests.at(-1)?.messages ?? []).map((m) => m.content).join('\n');
    // The run really is long — many turns past the one that loaded the playbook.
    expect(requests.length).toBeGreaterThan(7);
    // The turn-1 playbook is still there, whole, on the LAST turn of the run.
    expect(last).toContain(skill.body);
    // Once, not once per turn: a body duplicated into the rolling log would be re-billed
    // every turn and would age out with it.
    expect(last.split(skill.body)).toHaveLength(2);
    // And the step's own note points at the pinned copy rather than repeating it.
    expect(last).toContain('its full playbook is above, in the run history');
    // The account names it, apart from the history it sits in.
    const usage = events.filter((e) => e.type === 'context_usage').at(-1);
    const rows = usage?.type === 'context_usage' ? usage.manifest.sections : [];
    const pinned = rows.filter((row) => row.label.startsWith('pinned playbook'));
    expect(pinned.map((row) => row.label)).toEqual(['pinned playbook (1)']);
    expect(pinned[0]!.tokenEstimate).toBeGreaterThan(estimateTokens(skill.body));
    expect(rows.find((row) => row.label === 'run history')!.tokenEstimate).toBeLessThan(
      pinned[0]!.tokenEstimate,
    );
  });

  it('honours a caller-supplied skills manifest instead of defaulting to the bundle', async () => {
    // ADR 0057: ContextInput.skills overrides the zero-wiring BUNDLED_SKILLS default —
    // a caller-supplied manifest reaches context as-is, never silently replaced.
    const requests: AiCompletionRequest[] = [];
    const provider: AiProvider = {
      name: 'mock',
      complete: async (request: AiCompletionRequest) => {
        requests.push(request);
        return { text: 'done' };
      },
    };
    const customSkills = [
      {
        name: 'custom-skill',
        description: 'A caller-supplied playbook.',
        tools: [],
        body: 'do it',
      },
    ];
    await drain(new Orchestrator(provider).streamAgent({ ...input, skills: customSkills }, opts()));
    const contextText = (requests[0]?.messages ?? []).map((m) => m.content).join('\n');
    expect(contextText).toContain('custom-skill');
    expect(contextText).not.toContain('keyframe-animation');
  });

  it('scopes reasoning per step (distinct ids, interleaved) and never duplicates tool intents into it', async () => {
    // Two steps: an edit turn, then a done turn. Each step gets its OWN reasoning node so
    // thinking blocks stay ordered and never overwrite one another (the reported bug).
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [editCall] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const reasonings = events.filter((e) => e.type === 'reasoning');
    // Per-step ids, keyed by step index — NOT a single per-run node the later step clobbers.
    const ids = new Set(reasonings.map((e) => e.id));
    expect(ids.size).toBeGreaterThan(1);
    for (const id of ids) expect(id).toMatch(/:reasoning:\d+$/);
    // Reasoning is the model's thinking, never the tool intent — the intent lives on the
    // tool card, so the two never duplicate.
    expect(
      reasonings.every(
        (e) => e.type === 'reasoning' && !e.summaries.includes('Deleting a range on Video 1'),
      ),
    ).toBe(true);
    // An unplanned run emits no pinned checklist.
    expect(events.some((e) => e.type === 'plan')).toBe(false);
  });

  it('never fabricates an edit for a read-only step (no diff, no timeline_action)', async () => {
    // Inspection can gather useful context, but it is not evidence that a timeline edit
    // landed. A read-only turn must not emit a diff or an action card. (The plan-step
    // "stays running until a validated patch applies" rule is covered by the reducer
    // unit tests — an unplanned run emits no checklist at all.)
    const provider = new FakeProvider({
      text: '',
      toolCalls: [{ id: 'r', name: 'get_timeline', arguments: {} }],
    });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.some((e) => e.type === 'timeline_action')).toBe(false);
    expect(events.some((e) => e.type === 'plan')).toBe(false);
  });

  it('explains an empty run (no card) and emits no timeline_action for a rejected op', async () => {
    // A trim that overlaps its neighbour is rejected by the validator: the turn never
    // applies, so NO diff is emitted at all (ADR 0056). The run must then (a) NOT
    // claim "Trimmed clip" for an edit that did not land, and (b) explain why nothing
    // applied — the failure the user reported (activity everywhere, no card, no reason).
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [
          { id: '1', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 8 } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(events.some((e) => e.type === 'timeline_action')).toBe(false);
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.some((e) => e.type === 'warning' && /No edits were applied/.test(e.text))).toBe(
      true,
    );
  });

  it('pluralizes the empty-run explanation when a turn rejects more than one op', async () => {
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [
          { id: '1', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 8 } },
          { id: '2', name: 'trim_clip', arguments: { clipId: 'clip_b', start: 0, end: 8 } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(
      events.some(
        (e) => e.type === 'warning' && /2 proposed changes couldn't be applied/.test(e.text),
      ),
    ).toBe(true);
  });

  it('marks a step failed with an error detail when its tool call is rejected', async () => {
    // A genuinely rejected mutating call (missing required arg) → cross + hover detail (#4).
    const provider = new FakeProvider({
      text: '',
      toolCalls: [{ id: 'x', name: 'add_transition', arguments: { trackId: 'video_1' } }],
    });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // Unplanned run: the rejection is visible on the tool card itself (failed + detail),
    // not a pinned plan row. Nothing is fabricated — no diff, no checklist.
    const toolCalls = events.filter((e) => e.type === 'tool_call' && e.id === 'x');
    expect(toolCalls.some((e) => e.type === 'tool_call' && e.status === 'failed')).toBe(true);
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.some((e) => e.type === 'plan')).toBe(false);
  });

  it('names a hallucinated extra arg key on a mutating call instead of stripping it', async () => {
    // Junk keys used to be stripped so the edit would still apply. That also silently
    // discarded meaning-bearing arguments, so the model was told a call it never made
    // had succeeded. The run now reports the offending key and applies no edit, which
    // is the only feedback a model can actually correct from. See ADR 0107.
    const provider = new FakeProvider({
      text: '',
      toolCalls: [
        {
          id: 'e',
          name: 'delete_range',
          arguments: { trackId: 'video_1', start: 0, end: 3, action: 'delete', projectId: 'p1' },
        },
      ],
    });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const diff = events.find((e) => e.type === 'diff');
    expect(diff?.type === 'diff' && diff.edit.patch.operations.length).toBeFalsy();
    expect(JSON.stringify(events)).toMatch(/Unrecognized keys?: /);
  });

  it('ends in a terminal failed status (not stuck) when a provider throws mid-run', async () => {
    // A thrown provider/network error must settle the run: an error notice, reasoning
    // marked done (shimmer stops), and a terminal `failed` status (header spinner clears).
    class ThrowingProvider implements AiProvider {
      public readonly name = 'mock' as const;
      public async complete(): Promise<AiResponse> {
        throw new Error('network exploded');
      }
    }
    const events = await drain(new Orchestrator(new ThrowingProvider()).streamAgent(input, opts()));
    // GOLDEN-F.5: the card is a sentence the editor can act on; the raw throw text
    // survives untouched in `detail` (behind "details"), never in the headline.
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      message:
        'The AI run stopped unexpectedly. Try again; if it keeps happening, copy the details below when you report it.',
      detail: 'network exploded',
    });
    expect(events.some((e) => e.type === 'reasoning' && e.done)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'failed' });
  });

  it('offers a retry only when the failure is actually transient', async () => {
    // The captured run ended on `openrouter API error 403: Key limit exceeded (total
    // limit)` — a quota wall, classified `auth`, permanent by construction — and the
    // card still said "Retryable: true", inviting the editor to re-run a request that
    // could not succeed until they changed something outside the app. `settle` was
    // hardcoding `retryable: true` for every throw, re-guessing a classification
    // ProviderError derives exactly once so downstream code does not have to.
    const throwing = (error: unknown): AiProvider =>
      new (class implements AiProvider {
        public readonly name = 'mock' as const;
        public async complete(): Promise<AiResponse> {
          throw error;
        }
      })();

    const permanent = await drain(
      new Orchestrator(
        throwing(new ProviderError('openrouter API error 403: Key limit exceeded', 'auth')),
      ).streamAgent(input, opts()),
    );
    expect(permanent.find((e) => e.type === 'error')).toMatchObject({
      message:
        "FramePilot can't sign in to mock. Check the API key in Settings → AI, then try again.",
      detail: expect.stringContaining('Key limit exceeded'),
      retryable: false,
    });
    expect(permanent.at(-1)).toMatchObject({ status: 'failed' });

    // A transient one still offers the retry it always did.
    const transient = await drain(
      new Orchestrator(
        throwing(new ProviderError('openrouter API error 529: overloaded', 'overloaded')),
      ).streamAgent(input, opts()),
    );
    expect(transient.find((e) => e.type === 'error')).toMatchObject({ retryable: true });

    // And an unclassified throw keeps the optimistic default: with nothing to go on,
    // offering a retry beats refusing one that might have worked.
    const unknown = await drain(
      new Orchestrator(throwing(new Error('network exploded'))).streamAgent(input, opts()),
    );
    expect(unknown.find((e) => e.type === 'error')).toMatchObject({ retryable: true });
  });

  it('settles with a generic message when a non-Error value is thrown mid-run', async () => {
    class ThrowNonError implements AiProvider {
      public readonly name = 'mock' as const;
      public async complete(): Promise<AiResponse> {
        throw 'not-an-error-object';
      }
    }
    const events = await drain(new Orchestrator(new ThrowNonError()).streamAgent(input, opts()));
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      message: expect.stringContaining('The AI run stopped unexpectedly.'),
      detail: 'not-an-error-object',
    });
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'failed' });
  });

  it('streams mid-run text into its OWN assistant segment, not reasoning (U1)', async () => {
    // Between-tools narration interleaves with tool cards as a NEW assistant node
    // per turn (Cursor-style); the reasoning node never absorbs chat text.
    const provider = new FakeProvider({
      text: 'Splitting the intro to tighten the pacing',
      toolCalls: [editCall],
    });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const segment = events.find(
      (e) =>
        e.type === 'assistant_message' &&
        e.id.includes(':seg-') &&
        e.text === 'Splitting the intro to tighten the pacing',
    );
    expect(segment).toBeDefined();
    // The live deltas streamed into that same segment node id.
    expect(events.some((e) => e.type === 'assistant_delta' && e.parentId === segment?.id)).toBe(
      true,
    );
    // Reasoning keeps only actual thinking — the narration is NOT folded into it.
    const reasonings = events.filter((e) => e.type === 'reasoning');
    expect(
      reasonings.every(
        (e) => e.type === 'reasoning' && !e.summaries.some((s) => s.includes('Splitting')),
      ),
    ).toBe(true);
  });

  it('settles the "Thinking…" shimmer at first model output (Thought for Ns, U3)', async () => {
    const provider = new FakeProvider({ text: 'hello', toolCalls: [] });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // The reasoning node settles (done) BEFORE the closing assistant message —
    // the shimmer never spins alongside settled output.
    const doneIdx = events.findIndex((e) => e.type === 'reasoning' && e.done);
    const messageIdx = events.findIndex((e) => e.type === 'assistant_message');
    expect(doneIdx).toBeGreaterThan(-1);
    expect(doneIdx).toBeLessThan(messageIdx);
  });

  it('carries a compact argsSummary on tool cards (U4)', async () => {
    const provider = new FakeProvider({ text: 'edit', toolCalls: [editCall] });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const running = events.find((e) => e.type === 'tool_call' && e.status === 'running');
    expect(running?.type === 'tool_call' && running.argsSummary).toBe(
      'trackId: "video_1", start: 0, end: 3',
    );
  });

  it('truncates a long argsSummary so the card line stays bounded (U4)', async () => {
    const longCall = {
      id: 'c',
      name: 'add_text_layer',
      arguments: {
        text: 'x'.repeat(200),
        style: 'bold-white-caption-extra-large',
        trackId: 'video_1',
        start: 0,
        end: 2,
      },
    };
    const provider = new FakeProvider({ text: 'edit', toolCalls: [longCall] });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const running = events.find((e) => e.type === 'tool_call' && e.status === 'running');
    const summary = running?.type === 'tool_call' ? (running.argsSummary ?? '') : '';
    expect(summary.endsWith('…')).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(81);
  });

  it('records the full arguments of a call that failed, and only of that one (#157)', async () => {
    const badArguments = {
      trackId: 'video_1',
      start: 0,
      end: 'not a number '.repeat(20),
      apiKey: 'sk-private',
    };
    const provider = new FakeProvider({
      text: 'edit',
      toolCalls: [editCall, { ...editCall, id: 'bad', arguments: badArguments }],
    });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const settled = events.flatMap((e) =>
      e.type === 'tool_call' && e.status !== 'running' ? [e] : [],
    );
    expect(settled.find((e) => e.status === 'failed')?.input).toEqual({
      ...badArguments,
      apiKey: '[REDACTED]',
    });
    expect(settled.find((e) => e.status === 'completed')).not.toHaveProperty('input');
    const card = reduceEvents(events).nodes.find(
      (node) => node.kind === 'tool' && node.id === 'bad',
    );
    expect(card).toHaveProperty('input.apiKey', '[REDACTED]');
  });

  it('caps the completion report at 10 lines and reports skipped work (U3)', () => {
    // Twelve DISTINCT edits — the cap is about how many different things a report will list.
    // (Identical edits collapse instead; that is the next test.)
    const ops = Array.from({ length: 12 }, (_, i) => ({
      type: 'delete_range',
      trackId: 'video_1',
      start: i,
      end: i + 0.5,
    })) as unknown as AnyOperation[];
    const report = agentCompletionReport({
      ops,
      steps: 3,
      rejectedOpCount: 2,
      rejectionReasons: ['overlaps a neighbour'],
    });
    expect(report).toMatch(/\*\*Applied 12 edits\*\* in 3 steps/);
    expect(report).toMatch(/…and 2 more/);
    expect(report).toContain(
      '**Skipped:** 2 proposed changes did not go through:\n- overlaps a neighbour',
    );
  });

  // Desktop run `b1bfc5b9` (2026-10-04): the Skipped card quoted three refusals as the model
  // was given them — a tool name, clip ids, two parameter names and an instruction to
  // restyle "only with a value different from what it has". The card stays; what it says is
  // what was attempted and why it did not happen, once, with how often.
  it('says each skipped change once, in editing words, with how often (run b1bfc5b9)', () => {
    const skipped = 'Restyling the text on “N”: it already looks that way, so nothing changed';
    const report = agentCompletionReport({
      ops: [{ type: 'delete_range', trackId: 'video_1' } as unknown as AnyOperation],
      steps: 1,
      rejectedOpCount: 5,
      rejectionReasons: [skipped, skipped, 'Adding a transition: no cut at 4s', skipped],
    });
    expect(report).toContain(
      '**Skipped:** 5 proposed changes did not go through:\n' +
        `- ${skipped} (×3)\n` +
        '- Adding a transition: no cut at 4s',
    );
    expect(report).not.toMatch(/Refused|set_text_style|text__|xPercent/);
  });

  it('keeps the Skipped card when a rejection carried no reason', () => {
    const report = agentCompletionReport({
      ops: [{ type: 'delete_range', trackId: 'video_1' } as unknown as AnyOperation],
      steps: 1,
      rejectedOpCount: 2,
      rejectionReasons: [],
    });
    expect(report).toContain('**Skipped:** 2 proposed changes did not go through.');
  });

  // GAP-010. Stopping a run does not un-apply its edits. Run e30c1fe9 left 38 operations
  // in the project and said nothing about any of them: the report was gated on the run
  // not being cancelled, so the last word the editor got was a perceptual warning about
  // frame numbers over a timeline they had no summary of.
  it('still accounts for the edits a cancelled run applied', () => {
    const ops = [
      { type: 'add_text_overlay', trackId: 'txt_main', text: 'GONE.', start: 0, end: 2 },
    ] as unknown as AnyOperation[];
    const report = agentCompletionReport({
      ops,
      steps: 2,
      rejectedOpCount: 0,
      rejectionReasons: [],
      cancelled: true,
    });
    expect(report).toMatch(/before you stopped the run/);
    expect(report).toMatch(/can be undone/);
    // It must not claim the work is finished…
    expect(report).not.toMatch(/on your timeline now; each one can be undone/);
  });

  it('collapses edits that read identically instead of repeating the line', () => {
    // The captured caption run closed with eight rows of "Set track caption style:" — the
    // same sentence eight times, over a dangling colon. Eight restyles of one track are ONE
    // outcome to the editor reviewing it: the last one is what they see.
    const ops = Array.from({ length: 8 }, () => ({
      type: 'set_track_caption_style',
      trackId: 'caption_1',
    })) as unknown as AnyOperation[];
    const report = agentCompletionReport({
      ops,
      steps: 8,
      rejectedOpCount: 0,
      rejectionReasons: [],
    });
    // One outcome, so one edit — with the operation total kept beside it for anyone who
    // wants to know what the engine actually did.
    expect(report).toMatch(/\*\*Applied 1 edit\*\* \(8 operations\) in 8 steps/);
    expect(report).toContain('(×8)');
    // One row, not eight — and no line ends in a colon over nothing.
    expect(report.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1);
    expect(report).not.toMatch(/:\s*$/m);
  });

  /**
   * Run `29eee2df` restyled ONE caption track and closed with "**Applied 435 edits** in 4
   * steps" over ten rows of "Deleted range Caption 1 · 47.8s–49.467s (×2)" and "…and 194
   * more". A restyle tears the cue range down and rebuilds it, so the report was an
   * operation dump of internal churn with the outcome nowhere in it.
   */
  it('folds a caption track’s rebuild into one line the editor can read', () => {
    const ops = [
      ...Array.from({ length: 200 }, (_, i) => ({
        type: 'delete_range',
        trackId: 'caption_1',
        start: i,
        end: i + 0.5,
      })),
      { type: 'set_track_caption_style', trackId: 'caption_1' },
      { type: 'trim_clip', clipId: 'clip_a', start: 0, end: 2 },
    ] as unknown as AnyOperation[];
    const report = agentCompletionReport({
      ops,
      steps: 4,
      rejectedOpCount: 0,
      rejectionReasons: [],
      captionTrackIds: new Set(['caption_1']),
    });
    // Two changes: the caption track, and the trim. 202 operations.
    expect(report).toMatch(/\*\*Applied 2 edits\*\* \(202 operations\) in 4 steps/);
    expect(report).toMatch(/Rewrote the captions on caption_1 · 201 caption edits/);
    expect(report).not.toContain('…and 194 more');
    expect(report.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(2);
  });

  it('folds the cue-level caption operations too, so no raw cue id reaches the editor', () => {
    // Run fb90e58d's receipt: "Set caption cue caption_layer_captions_67 (×3)" and eight
    // rows like it under the caption line, then "…and 46 more". A cue's own operations
    // name its clip, and a cue made in the same run is resolved through its add.
    const ops = [
      { type: 'delete_range', trackId: 'caption_1', start: 0, end: 5 },
      ...Array.from({ length: 12 }, (_, i) => [
        {
          type: 'add_caption_layer',
          trackId: 'caption_1',
          start: i,
          end: i + 1,
          clipId: `cue_${String(i)}`,
        },
        {
          type: 'set_caption_cue',
          clipId: `cue_${String(i)}`,
          captionCue: { text: 'x', words: [] },
        },
      ]).flat(),
      { type: 'set_caption_cue', clipId: 'cue_existing', captionCue: { text: 'y', words: [] } },
    ] as unknown as AnyOperation[];
    const report = agentCompletionReport({
      ops,
      steps: 3,
      rejectedOpCount: 0,
      rejectionReasons: [],
      captionTrackIds: new Set(['caption_1']),
      captionClipTracks: new Map([['cue_existing', 'caption_1']]),
    });
    expect(report).toMatch(/\*\*Applied 1 edit\*\* \(26 operations\) in 3 steps/);
    expect(report).toMatch(/Rewrote the captions on caption_1 · 26 caption edits/);
    expect(report).not.toMatch(/cue_\d|cue_existing|Set caption cue/);
  });

  it('says a per-cue restyle restyled, not rewrote, the captions', () => {
    // Run 0e12b96e: twenty-eight "Styled captions caption_layer_captions_…" rows.
    const ops = Array.from({ length: 28 }, (_, i) => ({
      type: 'set_caption_style',
      clipId: `cue_${String(i)}`,
      captionStyle: { yPercent: 20 },
    })) as unknown as AnyOperation[];
    const report = agentCompletionReport({
      ops,
      steps: 1,
      rejectedOpCount: 0,
      rejectionReasons: [],
      captionTrackIds: new Set(['caption_1']),
      captionClipTracks: new Map(ops.map((_, i) => [`cue_${String(i)}`, 'caption_1'])),
    });
    expect(report).toMatch(/Restyled the captions on caption_1 · 28 caption edits/);
    expect(report.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1);
    const one = agentCompletionReport({
      ops: [{ type: 'set_track_caption_style', trackId: 'caption_1' } as unknown as AnyOperation],
      steps: 1,
      rejectedOpCount: 0,
      rejectionReasons: [],
      captionTrackIds: new Set(['caption_1']),
    });
    expect(one).toMatch(/Restyled the captions on caption_1 · 1 caption edit$/m);
  });

  it('says so when a montage was chosen with nothing read about the footage', () => {
    // The captured run picked nine source spans out of 575 seconds having read nothing about
    // the content, and told the editor the choices came from "the footage map" — which it had
    // never asked for. The edit still stands; the editor is told what it was based on.
    const addClips = Array.from({ length: 4 }, (_, i) => ({
      type: 'add_clip',
      trackId: 'video_1',
      assetId: 'a1',
      start: i * 3,
      end: i * 3 + 3,
      sourceStart: i * 30,
      sourceEnd: i * 30 + 3,
    })) as unknown as AnyOperation[];
    const blind = agentCompletionReport({
      ops: addClips,
      steps: 1,
      rejectedOpCount: 0,
      rejectionReasons: [],
      contentEvidence: false,
    });
    expect(blind).toContain('chosen from timings alone');
    expect(blind).toContain('footage map');

    // Evidence gathered ⇒ no caveat.
    expect(
      agentCompletionReport({
        ops: addClips,
        steps: 1,
        rejectedOpCount: 0,
        rejectionReasons: [],
        contentEvidence: true,
      }),
    ).not.toContain('chosen from timings alone');

    // A small trim is not a montage — no caveat for one or two clips.
    expect(
      agentCompletionReport({
        ops: addClips.slice(0, 2),
        steps: 1,
        rejectedOpCount: 0,
        rejectionReasons: [],
        contentEvidence: false,
      }),
    ).not.toContain('chosen from timings alone');

    // A caller that does not track evidence at all is unchanged.
    expect(
      agentCompletionReport({ ops: addClips, steps: 1, rejectedOpCount: 0, rejectionReasons: [] }),
    ).not.toContain('chosen from timings alone');
  });

  // GOLDEN-C.19. Run `137d8fd0` closed a seven-part brief with "Applied 416 edits … but the
  // run did not finish cleanly" and never said that captioning had been refused eleven times
  // and never once succeeded. The receipt could account for work that landed and work the
  // validator refused — never for work that was never delivered at all.
  describe('the "Not done" block', () => {
    const oneEdit = [{ type: 'delete_range', trackId: 'video_1' } as unknown as AnyOperation];
    const base = { ops: oneEdit, steps: 1, rejectedOpCount: 0, rejectionReasons: [] };

    it('names the plan steps the run never completed, with their real status', () => {
      const report = agentCompletionReport({
        ...base,
        planSteps: [
          { id: 's1', label: 'Cut the silences', status: 'completed' },
          { id: 's2', label: 'Caption the edit', status: 'failed' },
          { id: 's3', label: 'Lift the sharpness', status: 'pending' },
          { id: 's4', label: 'Balance the audio', status: 'running' },
        ],
      });
      expect(report).toContain('**Not done:**');
      expect(report).toContain('- Caption the edit — failed');
      expect(report).toContain('- Lift the sharpness — pending');
      expect(report).toContain('- Balance the audio — running');
      // The step that WAS delivered is accounted for by the edit list, not here.
      expect(report).not.toContain('Cut the silences');
    });

    it('names the tools that never succeeded, with the last reason', () => {
      const report = agentCompletionReport({
        ...base,
        neverSucceeded: [
          { tool: 'caption_the_edit', reason: 'add_caption_layer.end must be greater than start.' },
          { tool: 'professional_audio', reason: 'no audio track on the timeline' },
        ],
      });
      // Named by what the editor asked for, never by the tool's own name.
      expect(report).toContain(
        '- Captioning the edit — never succeeded: add_caption_layer.end must be greater than start.',
      );
      expect(report).toContain('- Mixing the audio — never succeeded: no audio track');
    });

    it('trims a reason written for the model down to one line', () => {
      const report = agentCompletionReport({
        ...base,
        neverSucceeded: [{ tool: 'professional_audio', reason: `${'x'.repeat(400)}\n\nmore` }],
      });
      const line = report.split('\n').find((l) => l.includes('never succeeded')) ?? '';
      expect(line.endsWith('…')).toBe(true);
      expect(line.length).toBeLessThan(220);
    });

    it('caps at six lines and counts the rest', () => {
      const report = agentCompletionReport({
        ...base,
        planSteps: Array.from({ length: 8 }, (_, i) => ({
          id: `s${String(i)}`,
          label: `Step ${String(i)}`,
          status: 'pending' as const,
        })),
      });
      const lines = report.split('\n').filter((l) => l.startsWith('- Step '));
      expect(lines).toHaveLength(6);
      expect(report).toContain('- …and 2 more');
    });

    it('is silent when the plan finished and every tool eventually worked', () => {
      const report = agentCompletionReport({
        ...base,
        planSteps: [{ id: 's1', label: 'Cut the silences', status: 'completed' }],
        neverSucceeded: [],
      });
      expect(report).not.toContain('Not done');
      // …and a caller that tracks neither is unchanged.
      expect(agentCompletionReport(base)).not.toContain('Not done');
    });

    it('sits after Skipped and before the caveats', () => {
      const report = agentCompletionReport({
        ...base,
        rejectedOpCount: 1,
        rejectionReasons: ['overlaps a neighbour'],
        neverSucceeded: [{ tool: 'professional_audio', reason: 'no audio track' }],
        contentEvidence: false,
        ops: Array.from({ length: 4 }, () => ({ type: 'add_clip' }) as unknown as AnyOperation),
      });
      expect(report.indexOf('**Skipped:**')).toBeLessThan(report.indexOf('**Not done:**'));
      expect(report.indexOf('**Not done:**')).toBeLessThan(report.indexOf('Heads up'));
    });

    it('reaches the report from a real run: a tool that only ever failed is named', async () => {
      // The wiring end to end — settled tool cards → run ledger → report. `add_transition`
      // with a missing required argument fails deterministically on every attempt, which is
      // the shape of the eleven refused captioning calls in run `137d8fd0`.
      const provider = new ScriptedProvider([
        {
          text: 'cutting',
          toolCalls: [
            deleteRange('c1', 0, 3),
            { id: 'x', name: 'add_transition', arguments: { trackId: 'video_1' } },
          ],
        },
        { text: 'done', toolCalls: [] },
      ]);
      const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
      const report = events.filter((e) => e.type === 'assistant_message').at(-1);
      const text = report?.type === 'assistant_message' ? report.text : '';
      expect(text).toContain('**Applied 1 edit**');
      expect(text).toContain('**Not done:**');
      expect(text).toMatch(/- Adding a transition — never succeeded: \S/);
      // The tool that worked is not in there.
      expect(text).not.toContain('Deleting a range — never succeeded');
    });

    it('survives cancellation — the stopped run is the one that needs it most', () => {
      const report = agentCompletionReport({
        ...base,
        cancelled: true,
        planSteps: [{ id: 's1', label: 'Caption the edit', status: 'pending' }],
      });
      expect(report).toContain('before you stopped the run');
      expect(report).toContain('- Caption the edit — pending');
    });
  });

  it('uses singular wording for exactly one skipped change', () => {
    const report = agentCompletionReport({
      ops: [{ type: 'delete_range', trackId: 'video_1' } as unknown as AnyOperation],
      steps: 1,
      rejectedOpCount: 1,
      rejectionReasons: ['overlaps a neighbour'],
    });
    expect(report).toContain('**Skipped:** 1 proposed change did not go through:');
  });

  it('closes an applying run with a markdown completion report (U3)', async () => {
    const provider = new ScriptedProvider([
      { text: 'cutting', toolCalls: [deleteRange('c1', 0, 3)] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const report = events.filter((e) => e.type === 'assistant_message').at(-1);
    expect(report?.type === 'assistant_message' && report.text).toMatch(/\*\*Applied 1 edit\*\*/);
    expect(report?.type === 'assistant_message' && report.text).toMatch(/^- Deleted/m);
    // The report follows the reviewable diff so the two read as one closing unit.
    const diffIdx = events.findIndex((e) => e.type === 'diff');
    expect(events.indexOf(report as AiEvent)).toBeGreaterThan(diffIdx);
  });

  it('continues past a pure-inspection turn (read tools make no edit)', async () => {
    const provider = new FakeProvider({
      text: 'look',
      toolCalls: [{ id: 'r', name: 'get_timeline', arguments: {} }],
    });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 2 }),
    );
    // Two inspection steps run (no break), then the loop hits the step cap.
    expect(events.filter((e) => e.type === 'tool_call' && e.status === 'running')).toHaveLength(2);
    // Read-only inspection never lands an edit — ADR 0081 ends the run `failed`.
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('does not halt on a single no-op turn, but stops when it spins (repeats it)', async () => {
    // A non-read turn that yields no ops (here an unknown tool) no longer aborts the
    // run after step 1 — that was the bug where a no-op "organize" killed the whole
    // edit. The model gets another turn; only when it repeats the same no-progress
    // call (spinning) does the loop stop.
    //
    // Each repeat learns nothing, so the stall streak climbs and STALL_CONFIRM_TURNS of them
    // end the run (ADR 0199 removed the exact-repeat stop that used to end it on turn two).
    const provider = new FakeProvider({
      text: 'try',
      toolCalls: [{ id: 'u', name: 'no_such_tool', arguments: {} }],
    });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 8 }),
    );
    expect(events.filter((e) => e.type === 'tool_call' && e.status === 'running')).toHaveLength(
      STALL_CONFIRM_TURNS,
    );
    // Stopped by the stall streak with nothing landed: failed.
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
    // …and an invented name is not a step of the brief left undone: the receipt does not
    // list "No such tool — never succeeded" (run `cc907070` invented `get_track_flags`).
    const messages = events
      .filter((e) => e.type === 'assistant_message')
      .map((e) => (e as { text: string }).text)
      .join('\n');
    expect(messages).not.toMatch(/never succeeded: There is no tool called/);
  });

  // GAP-002 (run `fc10301a`). A montage places clips in batches and MUST re-read the
  // arrangement between them — applying a patch invalidates the run's timeline evidence,
  // so the ids and free space it writes the next batch against have to be re-fetched. The
  // signature was tool names + arguments only, so `get_timeline` with no arguments hashed
  // identically at revision 1 and revision 2, and the second batch's read was killed as an
  // exact repeat. The captured run stopped there with 34 of 61 photos placed and eleven of
  // thirty steps unspent.
  it('lets a batching run re-read the timeline between edits without tripping the spin guard', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'first batch',
        toolCalls: [
          {
            id: 'a1',
            name: 'add_clip',
            arguments: {
              trackId: 'video_1',
              assetId: 'asset_1',
              start: 10,
              end: 11,
              sourceStart: 0,
              sourceEnd: 1,
            },
          },
        ],
      },
      { text: 'checking', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      {
        text: 'second batch',
        toolCalls: [
          {
            id: 'a2',
            name: 'add_clip',
            arguments: {
              trackId: 'video_1',
              assetId: 'asset_1',
              start: 11,
              end: 12,
              sourceStart: 0,
              sourceEnd: 1,
            },
          },
        ],
      },
      // The SAME read, same arguments, against a timeline that has moved. Under the old
      // signature this was an exact repeat and ended the run here.
      { text: 'checking again', toolCalls: [{ id: 'r2', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 8 }),
    );
    // The turn AFTER the repeated read is what discriminates: the read itself always runs
    // (the guard folds the result, it does not withhold the call), so the question is
    // whether the run got a fifth turn. Under the old signature it did not — the fold
    // terminated it and the model was never asked again.
    expect(provider.requests).toHaveLength(5);
    expect(
      events.some(
        (e) => e.type === 'notification' && e.text.includes('already made against this same'),
      ),
    ).toBe(false);
    // Both batches landed, and the run settled on its own terms.
    const applied = events
      .filter((e) => e.type === 'diff')
      .flatMap((e) => (e.type === 'diff' ? e.ops : []));
    expect(applied).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  // The other half of the signature rule (GAP-002). A mutation is an INTENT, not a
  // question: re-proposing the same edit turn after turn is repeating yourself whether or
  // not earlier ones landed. Stamping the revision on it would make an applying-but-runaway
  // agent look novel every turn and remove the only thing that stops it.
  it('still stops an agent that re-proposes the identical edit forever', async () => {
    // MockProvider is exactly this agent: it proposes the same `delete_range` every turn,
    // forever, and each one applies. Without the mutation carve-out the revision moved
    // under it every turn, every signature looked novel, and the run ran to `maxSteps`.
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(), { maxSteps: 8 }),
    );
    const turns = events.filter((e) => e.type === 'tool_call' && e.status === 'running');
    expect(turns.length).toBeLessThanOrEqual(2);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  // GAP-020 (run `fc10301a`). The agent folds every context tier into one turn-varying
  // message, and the manifest fell back to a per-MESSAGE account — so all 41 manifests in
  // that run read `system contract`, `user turn 1`, `user turn 2`, `user request`,
  // `tool definitions` and nothing else. Whether the footage map or the media bin were in
  // the prompt was unanswerable from the run's own record, and the run claimed to have
  // "absorbed all the photo descriptions from the footage map" on a turn where no footage
  // map existed. Nothing could falsify it.
  it('reports what the project view held, tier by tier, not one row per message', async () => {
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    const usage = events.find((e) => e.type === 'context_usage');
    const labels =
      usage?.type === 'context_usage' ? usage.manifest.sections.map((s) => s.label) : [];
    expect(labels).toContain('project state (timeline summary, media bin, source media)');
    expect(labels).toContain('project header');
    expect(labels).toContain('tool definitions');
    // The briefing and steering ride in the same message as the tiers, so the
    // account names the remainder rather than silently under-reporting the prompt.
    expect(labels).toContain('additional request content');
  });

  /**
   * The remainder row exists for the briefing and the steering. It was
   * also swallowing the run-stable head — the agent contract, the committed plan and every
   * pinned playbook — because `assembleContext` does not build that block and nothing else
   * accounted for it. In run `137d8fd0` the row was **32,338 tokens, 57% of every
   * request**, reported as a `system` section, and ADR 0080's promise that "a change in
   * the number always arrives with its cause attached" failed for the largest number in
   * the run. The actual system contract is 135 tokens.
   */
  it('attributes the run-stable head instead of bucketing it as the remainder', async () => {
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    const usage = events.find((e) => e.type === 'context_usage');
    const sections = usage?.type === 'context_usage' ? usage.manifest.sections : [];
    const labels = sections.map((s) => s.label);
    expect(labels).toContain('agent contract');
    const contract = sections.find((s) => s.label === 'agent contract');
    expect(contract?.tokenEstimate).toBeGreaterThan(0);
    // No playbook is pinned on this turn, so no playbook row is drawn — a zero-token row
    // would be a line item for nothing.
    expect(labels).not.toContain('pinned playbooks (0)');
  });

  it('defaults the clock when absent; a run that never edits emits no diff', async () => {
    const bare: ContextInput = { project: makeProject(), userPrompt: '' };
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'done' })).streamAgent(bare, {
        conversationId: 'conv_2',
        turnId: 'turn_2',
      }),
    );
    // Never edits — ADR 0081 ends the run `failed`, not `completed`.
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
    expect(events.some((e) => e.type === 'diff')).toBe(false);
  });

  it('breaks when the signal trips during a step (not just at the loop top)', async () => {
    const controller = new AbortController();
    const provider = new AbortingProvider(controller, { text: 'x' });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, { ...opts(), signal: controller.signal }),
    );
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });
});

/**
 * A full-track clear is an ordinary typed timeline operation, not a special case.
 * The agent-continuity wipe guard that used to refuse it was removed because it
 * blocked legitimate, user-intended edits; this pins that such a call now flows
 * through the normal patch → validate → apply path AND stays reversible — undo is
 * the patch engine's job, not a guard's.
 */
describe('streamAgent full-track clear (no wipe guard)', () => {
  it('applies a ripple_delete spanning every clip on a track, and the patch inverts back', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'clearing the track',
        toolCalls: [
          { id: 'w1', name: 'ripple_delete', arguments: { trackId: 'video_1', start: 0, end: 10 } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 'w1').at(-1);
    expect(terminal).toMatchObject({ status: 'completed' });

    // The clear reached the applied diff rather than being refused.
    const diffs = events.filter((e): e is Extract<AiEvent, { type: 'diff' }> => e.type === 'diff');
    const ops = diffs.flatMap((diff) => diff.edit.patch.operations as AnyOperation[]);
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.some((op) => op.type === 'ripple_delete')).toBe(true);

    // Reversibility comes from the patch engine: applying the assembled patch empties
    // the track, and its inverse restores the exact prior timeline.
    const before = input.project;
    const assembled = assembleEdit(before, ops, 'full-track clear', 'agent');
    expect(assembled.validation.valid).toBe(true);
    const after = applyProjectPatch(before, assembled.patch);
    expect(after.timeline.tracks.find((t) => t.id === 'video_1')?.clips).toHaveLength(0);
    const restored = applyProjectPatch(after, invertProjectPatch(before, assembled.patch));
    // `revision` is the patch engine's monotonic counter — every apply bumps it, so the
    // round trip restores the tracks, not the counter.
    expect(restored.timeline.tracks).toEqual(before.timeline.tracks);
  });

  it('clears an already-empty track and a single-track project without erroring', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'clearing',
        toolCalls: [
          { id: 'e1', name: 'ripple_delete', arguments: { trackId: 'audio_1', start: 0, end: 10 } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(events.at(-1)).toMatchObject({ status: 'completed' });

    // The only track in the project, cleared: still a valid project, still invertible.
    const soleTrack = makeProject({
      timeline: { tracks: [makeProject().timeline.tracks[0]!] },
    });
    const clear: AnyOperation[] = [
      { type: 'ripple_delete', trackId: 'video_1', start: 0, end: 10 },
    ];
    const assembled = assembleEdit(soleTrack, clear, 'clear the only track', 'agent');
    expect(assembled.validation.valid).toBe(true);
    const after = applyProjectPatch(soleTrack, assembled.patch);
    expect(after.timeline.tracks[0]?.clips).toHaveLength(0);
    const restored = applyProjectPatch(after, invertProjectPatch(soleTrack, assembled.patch));
    expect(restored.timeline.tracks).toEqual(soleTrack.timeline.tracks);
  });
});

/**
 * The streaming agent must match the non-streaming `agent()`: an up-front plan
 * (planFirst), blast-radius caps, a bounded Critic-driven repair pass, and a
 * surfaced self-check. These close the gap where the app (which uses streamAgent
 * exclusively) ran a weaker agent than `agent()`.
 */
describe('streamAgent robustness (parity with agent())', () => {
  it('planFirst drafts + surfaces an up-front plan and keeps running', async () => {
    // MockProvider's non-editing completion returns one line → a single plan step.
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(), { planFirst: true }),
    );
    expect(events.some((e) => e.type === 'status' && e.status === 'planning')).toBe(true);
    // U2: the drafted plan is the live todo ledger — emitted as a plan node with
    // every step `pending` BEFORE any work starts, not a reasoning one-liner.
    const firstPlan = events.find((e) => e.type === 'plan');
    expect(firstPlan?.type === 'plan' && firstPlan.steps).toHaveLength(1);
    expect(firstPlan?.type === 'plan' && firstPlan.steps[0]?.status).toBe('pending');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('planFirst seeds a pending ledger and flips steps to running with the turn intent (U2)', async () => {
    const provider = new ScriptedProvider([
      { text: 'Trim the intro\nAdd captions\nBalance the audio' }, // plan turn → 3 steps
      { text: 'working', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done' }, // loop ends
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { planFirst: true }),
    );
    const plans = events.filter((e) => e.type === 'plan');
    // Ledger appears first with all three steps pending, keeping the plan's own labels.
    expect(plans[0]?.type === 'plan' && plans[0].steps.map((s) => s.status)).toEqual([
      'pending',
      'pending',
      'pending',
    ]);
    expect(plans[0]?.type === 'plan' && plans[0].steps[0]?.label).toBe('Trim the intro');
    // Turn 1 maps onto ledger step 1: running, with the derived intent as detail —
    // the label stays the planned text (the intent supplements, never replaces).
    const running = plans.find((e) => e.type === 'plan' && e.steps[0]?.status === 'running');
    expect(running?.type === 'plan' && running.steps[0]).toMatchObject({
      label: 'Trim the intro',
      detail: 'Reading the timeline',
    });
    // Read-only work cannot check off a drafted edit; later steps stay pending while the
    // run is live — and the terminal plan event settles them as not reached, with the
    // reason on the mark, so the pinned card never shows a spinner under a finished run.
    const live = plans.at(-2);
    expect(live?.type === 'plan' && live.steps[0]?.status).toBe('running');
    expect(live?.type === 'plan' && live.steps[2]?.status).toBe('pending');
    const lastPlan = plans.at(-1);
    expect(lastPlan?.type === 'plan' && lastPlan.steps.map((s) => s.status)).toEqual([
      'stopped',
      'stopped',
      'stopped',
    ]);
    expect(lastPlan?.type === 'plan' && lastPlan.steps[2]?.detail).toBe(
      'The run ended before this step',
    );
  });

  it('continues an unfinished drafted plan when the model declares done too early', async () => {
    const provider = new ScriptedProvider([
      { text: 'Build the first half\nFinish the full montage' },
      { text: 'first batch', toolCalls: [deleteRange('first', 0, 1)] },
      { text: 'done' },
      { text: 'finishing the remaining deliverable', toolCalls: [deleteRange('second', 8, 9)] },
      { text: 'done' },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {
        planFirst: true,
        autoRepair: false,
      }),
    );

    expect(provider.requests).toHaveLength(5);
    expect(
      events.some(
        (event) => event.type === 'notification' && event.text.includes('unfinished work'),
      ),
    ).toBe(true);
    // The continuation names the next step and withholds nothing (ADR 0199).
    const continuation = provider.requests[3]!;
    expect(continuation.tools?.map((tool) => tool.name)).toContain('delete_range');
    expect(continuation.tools?.map((tool) => tool.name)).toContain('get_timeline');
    const lastPlan = events.filter((event) => event.type === 'plan').at(-1);
    expect(
      lastPlan?.type === 'plan' && lastPlan.steps.every((step) => step.status === 'completed'),
    ).toBe(true);
    expect(events.filter((event) => event.type === 'diff')).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('routes plan-draft prose (intro + question) to chat, keeping the todo clean (U2)', async () => {
    const provider = new ScriptedProvider([
      {
        text: "Sure! Here's my plan:\n1. Trim the intro\n2. Add captions\nWould you like me to proceed?",
      },
      { text: 'done' }, // loop ends
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { planFirst: true }),
    );
    // The todo ledger holds ONLY the two actionable steps — no intro, no question row.
    const firstPlan = events.find((e) => e.type === 'plan');
    expect(firstPlan?.type === 'plan' && firstPlan.steps.map((s) => s.label)).toEqual([
      'Trim the intro',
      'Add captions',
    ]);
    expect(
      firstPlan?.type === 'plan' && firstPlan.steps.some((s) => s.label.includes('proceed')),
    ).toBe(false);
    // The intro + question are surfaced as a chat message, not a checklist row.
    const proseMsg = events.find(
      (e) => e.type === 'assistant_message' && e.text.includes('Would you like me to proceed?'),
    );
    expect(proseMsg?.type === 'assistant_message' && proseMsg.text).toContain(
      "Sure! Here's my plan",
    );
  });

  it('planFirst is skipped when the run is already aborted', async () => {
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(aborted()), { planFirst: true }),
    );
    // Aborted before planning → no planning status, terminal cancelled.
    expect(events.some((e) => e.type === 'status' && e.status === 'planning')).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('planFirst with an empty plan pauses for integrity review, never runs unplanned (RSI1)', async () => {
    // An empty drafted plan used to fall through to unplanned single-turn execution.
    // RSI1 treats it as a genuine integrity failure instead: `commitExecutionPlan`
    // refuses to commit zero decisions, so nothing is authorized to run — a plan the
    // run cannot execute is a promise the UI would otherwise break.
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: '' })).streamAgent(input, opts(), {
        planFirst: true,
      }),
    );
    expect(events.some((e) => e.type === 'status' && e.status === 'planning')).toBe(true);
    // No steps drafted → no pending-ledger plan node is emitted.
    expect(
      events.some((e) => e.type === 'plan' && e.steps.some((s) => s.status === 'pending')),
    ).toBe(false);
    expect(
      events.some((e) => e.type === 'warning' && e.text.includes('no executable decisions')),
    ).toBe(true);
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('rejects a turn that exceeds the per-turn op cap (blast-radius, R3 C1)', async () => {
    const provider = new FakeProvider({ text: 'big', toolCalls: [editCall] });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxOpsPerTurn: 0 }),
    );
    // The editor's wording of the cap: how many, and how many a step takes.
    expect(
      events.some((e) => e.type === 'warning' && /Too many changes were proposed/.test(e.text)),
    ).toBe(true);
    // The rejected turn is not applied → it emits no diff (ADR 0056).
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    // The turn DID attempt an edit and lost it wholesale — ADR 0081: completion requires
    // a successful traceable operation, so a run that only ever produced a rejected,
    // wholesale-capped turn ends `failed`, not `completed`.
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('stops once the per-run op cap is reached (blast-radius, R3 C1)', async () => {
    const provider = new FakeProvider({ text: 'edit', toolCalls: [editCall] });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxOpsPerRun: 1 }),
    );
    expect(events.some((e) => e.type === 'notification' && e.text.includes('per-run cap'))).toBe(
      true,
    );
  });

  it('surfaces the Critic self-check as a notice + per-failure warnings', async () => {
    // Apply a real edit first: a Critic verdict is intentionally not shown for an
    // empty run. A 1s duration target the edited fixture cannot meet then fails.
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'done' },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {
        durationTargetSeconds: 1,
        autoRepair: false,
      }),
    );
    expect(
      events.some(
        (e) => e.type === 'notification' && e.text.startsWith('Deterministic self-check:'),
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === 'warning' && e.text.includes('Duration'))).toBe(true);
    // autoRepair:false → no repair pass runs.
    expect(events.some((e) => e.type === 'notification' && e.text.startsWith('Repair pass'))).toBe(
      false,
    );
  });

  // goal.md Workstream A/D: verification judges the delta, not the absolute state. The
  // mission-montage fixture is five landscape camera files in a 9:16 frame; every correct
  // trim on it used to fail "Reframing is consistent", buy a repair turn that could not fix
  // it, and settle `failed` — with the edit applied and no error card.
  it('a defect the footage already had does not fail a correct edit (inherited advisory)', async () => {
    const portrait = makeProject({
      resolution: { width: 1080, height: 1920 },
      assets: [
        {
          id: 'asset_1',
          path: 'media/a.mp4',
          kind: 'video',
          durationSeconds: 30,
          media: { width: 1920, height: 1080 },
        },
      ],
    });
    // Sanity: the starting project already fails the reframing check on its own.
    expect(critique(portrait).checks.find((c) => c.id === 'reframe_coverage')?.status).toBe('fail');
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'done' },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        { project: portrait, userPrompt: 'trim the first second' },
        opts(),
        { autoRepair: false },
      ),
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    // Said, once, as an advisory — not withheld, not blocking.
    expect(events.some((e) => e.type === 'notification' && e.text.includes(INHERITED_PREFIX))).toBe(
      true,
    );
    expect(events.some((e) => e.type === 'warning' && e.text.startsWith('Reframing'))).toBe(false);
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });

  it('a run that applied edits but misses a stated target completes, and says so (ADR 0199)', async () => {
    // A 1s duration target the edited fixture cannot meet: request-derived, never inherited.
    // It used to fail the run under "Applied 1 change, but the run could not finish". The
    // finding was in front of the model under WHERE YOU STAND; the end of the run reports it.
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'done' },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { durationTargetSeconds: 1 }),
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(events.filter((e) => e.type === 'error')).toHaveLength(0);
    // The duration finding is reported as a self-check warning…
    expect(
      events.some((e) => e.type === 'warning' && /target/i.test(e.text) && /1s|1 s/.test(e.text)),
    ).toBe(true);
    // …and the second request had already shown it to the model.
    expect(provider.requests[1]!.messages.at(-1)!.content).toContain('WHERE YOU STAND');
  });

  // goal.md Workstream D: a run is bounded by a wall-clock budget. It is NOT announced —
  // the bound lives in Settings → AI → Run budget, where the user set it (GOLDEN-D.4). What
  // the run owes them is the REASON it stopped, at the moment it stops.
  it('stops at the time limit, says why, and still reports what it applied', async () => {
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'edit', toolCalls: [deleteRange('b', 6, 7)] },
      { text: 'done' },
    ]);
    // A clock that jumps eleven minutes per read: the first turn boundary already sees
    // more than the two-minute limit below.
    let t = 1_000;
    const now = () => (t += 11 * 60_000);
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        input,
        { ...opts(), now },
        {
          maxMinutes: 2,
          autoRepair: false,
        },
      ),
    );
    // Nothing recites the budget before the work: the only notification about it is the
    // one that names the limit actually reached.
    expect(
      events.some((e) => e.type === 'notification' && e.text.includes('This run may use up to')),
    ).toBe(false);
    expect(events.some((e) => e.type === 'notification' && e.text.includes('2-minute limit'))).toBe(
      true,
    );
    // One turn landed; the second scripted edit never ran.
    expect(events.filter((e) => e.type === 'diff')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(events.filter((e) => e.type === 'assistant_message').at(-1)).toMatchObject({
      text: expect.stringContaining('Applied 1 edit'),
    });
  });

  describe('a refusal the run made good', () => {
    // Run `skate-hype-7`: a shot asked for on the empty track "plate", behind the picture, was
    // placed on a new track in front. The next calls named it by the id it would have had on
    // "plate", were refused, and were made again with the real id.
    const base = makeProject();
    const footage = withAssets(
      {
        ...input,
        project: {
          ...base,
          timeline: {
            ...base.timeline,
            tracks: [...base.timeline.tracks, { id: 'plate', type: 'video' as const, clips: [] }],
          },
        },
      },
      'asset_2',
    );
    const place = {
      id: 'place',
      name: 'add_clip',
      arguments: { trackId: 'plate', assetId: 'asset_2', start: 2, end: 5, sourceStart: 1 },
    };
    const freeze = (id: string, clipId: string): ToolCall => ({
      id,
      name: 'set_clip_speed',
      arguments: { clipId, playback: 'freeze' },
    });
    const receiptOf = async (...retries: ToolCall[]) => {
      const events = await drain(
        new Orchestrator(
          new ScriptedProvider([
            { text: '', toolCalls: [place, freeze('guess', 'clip__plate_asset_2_2000')] },
            ...retries.map((call) => ({ text: '', toolCalls: [call] })),
            { text: 'done' },
          ]),
        ).streamAgent(footage, opts()),
      );
      const cards = events.filter((e) => e.type === 'tool_call' && e.status !== 'running');
      return {
        cards: cards.map((e) => (e as { status: string }).status),
        text: (events.filter((e) => e.type === 'assistant_message').at(-1) as { text: string })
          .text,
      };
    };

    it('is not listed as skipped when the clip was named by the track it was asked for on', async () => {
      const { cards, text } = await receiptOf(freeze('real', 'clip__cutaway_1_asset_2_2000'));
      expect(cards).toEqual(['completed', 'failed', 'completed']);
      expect(text).not.toContain('Skipped');
    });

    it('stays listed when another clip got the change', async () => {
      const { cards, text } = await receiptOf(freeze('other', 'clip_b'));
      expect(cards).toEqual(['completed', 'failed', 'completed']);
      expect(text).toContain('**Skipped:** 1 proposed change did not go through');
    });
  });

  describe('the time limit counts time awake', () => {
    const MINUTE = 60_000;
    /** A run limited to 30 minutes whose first model call takes what `during` does. */
    const runOn = async (during: (machine: SleepyMachine) => void) => {
      const machine = new SleepyMachine();
      const clock = new AwakeClock(machine);
      let calls = 0;
      const provider: AiProvider = {
        name: 'mock',
        complete: () => {
          calls += 1;
          if (calls > 1) return Promise.resolve({ text: 'done' });
          during(machine);
          return Promise.resolve({ text: 'edit', toolCalls: [deleteRange('a', 0, 1)] });
        },
      };
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          { ...opts(), now: clock.now },
          { maxMinutes: 30, autoRepair: false },
          { timers: clock },
        ),
      );
      expect(machine.pending).toBe(0);
      return {
        stoppedAtTheLimit: events.some(
          (e) => e.type === 'notification' && e.text.includes('30-minute limit'),
        ),
        diffs: events.filter((e) => e.type === 'diff').length,
        calls,
      };
    };

    it('does not stop a run whose computer slept for 50 minutes', async () => {
      const slept = await runOn((machine) => machine.sleep(50 * MINUTE));
      expect(slept).toEqual({ stoppedAtTheLimit: false, diffs: 1, calls: 2 });
    });

    it('stops a run after 31 minutes awake', async () => {
      const worked = await runOn((machine) => machine.run(31 * MINUTE));
      expect(worked.stoppedAtTheLimit).toBe(true);
      expect(worked.calls).toBe(1);
    });

    it('leaves the sleep out of the runtime a tool card shows', async () => {
      const analyzeSilence = {
        id: 'silence',
        name: 'analyze_silence',
        arguments: { assetId: 'asset_1' },
      };
      const machine = new SleepyMachine();
      const clock = new AwakeClock(machine);
      const executor: HostToolExecutor = {
        run: () => {
          machine.run(2_000);
          machine.sleep(50 * MINUTE);
          return Promise.resolve({ status: 'completed', summary: 'ok', data: {} });
        },
      };
      const provider = new ScriptedProvider([
        { text: '', toolCalls: [analyzeSilence] },
        { text: 'done' },
      ]);
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(
          input,
          { ...opts(), now: clock.now },
          {},
          { timers: clock },
        ),
      );
      const card = events.find((e) => e.type === 'tool_call' && e.status === 'completed');
      const { runtimeMs } = card as { runtimeMs: number };
      expect(runtimeMs).toBeGreaterThanOrEqual(2_000);
      expect(runtimeMs).toBeLessThan(MINUTE);
    });

    it('reads the shared awake clock when no clock is given, and lets go of it', async () => {
      let t = 0;
      const now = vi.spyOn(awakeClock, 'now').mockImplementation(() => (t += 11 * MINUTE));
      const release = vi.fn();
      const hold = vi.spyOn(awakeClock, 'hold').mockReturnValue(release);
      try {
        const events = await drain(
          new Orchestrator(
            new ScriptedProvider([{ text: 'edit', toolCalls: [editCall] }]),
          ).streamAgent(
            input,
            { conversationId: 'c', turnId: 't' },
            { maxMinutes: 2 },
            { timers: handFiredTimers().api },
          ),
        );
        expect(
          events.some((e) => e.type === 'notification' && e.text.includes('2-minute limit')),
        ).toBe(true);
        expect(release).toHaveBeenCalledTimes(hold.mock.calls.length);
        expect(hold).toHaveBeenCalled();
      } finally {
        now.mockRestore();
        hold.mockRestore();
      }
    });
  });

  // Run `369e8c82`: the 37-minute limit expired at 15:24:11 inside a model call that had
  // been in flight since 15:16:45 and never returned. The between-steps check above is read
  // on a TURN RESULT, so it never got a turn to be read on. These four cover the deadline
  // that is now armed on the step itself.
  describe('the run deadline (a step that never returns)', () => {
    it('stops a hung model call on time and reports the edits applied before it', async () => {
      const timers = handFiredTimers();
      // Turn 1 lands an edit; turn 2's call never comes back.
      const provider = new StallingProvider(
        [{ text: 'edit', toolCalls: [deleteRange('a', 0, 1)] }],
        1,
        () => timers.fire(),
      );
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          { maxMinutes: 37, autoRepair: false },
          { timers: timers.api },
        ),
      );
      // Said once, naming the limit the editor actually set.
      const stops = events.filter(
        (e) => e.type === 'notification' && e.text.includes('37-minute limit'),
      );
      expect(stops).toHaveLength(1);
      // NOT a cancellation, NOT a failure: the run ran out of time and reported.
      expect(events.at(-1)).toMatchObject({ status: 'completed' });
      expect(events.some((e) => e.type === 'error')).toBe(false);
      // The whole point — the captured run had nine committed patches and named none.
      expect(events.filter((e) => e.type === 'diff')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'assistant_message').at(-1)).toMatchObject({
        text: expect.stringContaining('Applied 1 edit'),
      });
      // Every exit path clears the timer; a leaked one holds the process open.
      expect(timers.pending()).toBe(0);
    });

    it('stops a run whose FIRST call hangs, with nothing applied, and still says why', async () => {
      const timers = handFiredTimers();
      const provider = new StallingProvider([{ text: 'done' }], 0, () => timers.fire());
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          { maxMinutes: 5, autoRepair: false },
          { timers: timers.api },
        ),
      );
      expect(
        events.some((e) => e.type === 'notification' && e.text.includes('5-minute limit')),
      ).toBe(true);
      expect(events.filter((e) => e.type === 'diff')).toHaveLength(0);
      // `failed`, and correctly so: ADR 0081 forbids `completed` without a traceable
      // mutation, and this run has none. The point of the assertion is what it is NOT — a
      // dead-end `failed` with no account of itself. It stopped on ITS OWN clock, said so,
      // and raised no error card, exactly as a zero-edit between-steps budget stop does.
      expect(events.at(-1)).toMatchObject({ status: 'failed' });
      expect(events.some((e) => e.type === 'error')).toBe(false);
      expect(timers.pending()).toBe(0);
    });

    it('still verifies after the deadline — the stop must not kill the report', async () => {
      // The trap: `toVerify` does not finish a run, it ISSUES a verify effect. A deadline
      // that aborted the run-wide signal would abort the verification it just triggered, and
      // the run would report nothing — the captured failure, reproduced by its own fix.
      const timers = handFiredTimers();
      const provider = new StallingProvider(
        [{ text: 'edit', toolCalls: [deleteRange('a', 0, 3)] }], // turn 1 applies
        1,
        () => timers.fire(),
      );
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          // An unmeetable duration target, so the self-check has a finding to report.
          { maxMinutes: 37, durationTargetSeconds: 1 },
          { timers: timers.api },
        ),
      );
      expect(events.filter((e) => e.type === 'diff')).toHaveLength(1);
      expect(
        events.filter((e) => e.type === 'notification' && e.text.includes('37-minute limit')),
      ).toHaveLength(1);
      // Verification ran and reported — it was not aborted by the clock that sent the run to it.
      expect(
        events.some(
          (e) => e.type === 'notification' && e.text.startsWith('Deterministic self-check'),
        ),
      ).toBe(true);
      expect(events.filter((e) => e.type === 'assistant_message').at(-1)).toMatchObject({
        text: expect.stringContaining('Applied'),
      });
      expect(timers.pending()).toBe(0);
    });

    it('hands the handler seam its own disposer — nothing else there clears the timer', () => {
      // `agentConductorHandlers` (the parity harness's seam) compiles the same run
      // `streamAgent` does, deadline included, but has no `finally` of its own around it.
      const timers = handFiredTimers();
      const { dispose } = new Orchestrator(new MockProvider()).agentConductorHandlers(
        input,
        opts(),
        { maxMinutes: 12 },
        { timers: timers.api },
      );
      expect(timers.pending()).toBe(1);
      dispose();
      expect(timers.pending()).toBe(0);
    });

    it('a user Stop still cancels — distinguishable from running out of time', async () => {
      const timers = handFiredTimers();
      const controller = new AbortController();
      // Same hung-call shape; the editor presses Stop instead of the clock running out.
      const provider = new StallingProvider(
        [{ text: 'edit', toolCalls: [deleteRange('a', 0, 1)] }],
        1,
        () => controller.abort(),
      );
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(controller.signal),
          { maxMinutes: 37, autoRepair: false },
          { timers: timers.api },
        ),
      );
      expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
      // The two stops are told apart by what they say: Stop is silent about budgets, and
      // it does not route through verification the way running out of time does.
      expect(events.some((e) => e.type === 'notification' && e.text.includes('minute limit'))).toBe(
        false,
      );
      expect(
        events.some((e) => e.type === 'notification' && e.text.startsWith('Deterministic')),
      ).toBe(false);
      expect(events.some((e) => e.type === 'error')).toBe(false);
      // The deadline it never reached is cleared all the same.
      expect(timers.pending()).toBe(0);
    });
  });

  // Run `369e8c82`'s last event was a context manifest at 15:16:45; the next thing that
  // happened was the user force-quitting at 15:55:33. The deadline above bounds that
  // silence — these cover SAYING it, which is the part the user actually needed.
  describe('the waiting heartbeat (a run that is waiting says so)', () => {
    const HEARTBEAT = MODEL_WAIT_HEARTBEAT_MS;
    const editScript: readonly ProviderChunk[] = [
      { type: 'text-delta', text: 'Trimming the intro.' },
      { type: 'tool-call', call: deleteRange('a', 0, 1) },
      { type: 'done' },
    ];
    const doneScript: readonly ProviderChunk[] = [
      { type: 'text-delta', text: 'Done.' },
      { type: 'done' },
    ];

    it('announces the wait, keeps announcing it, and clears it when the call lands', async () => {
      const timers = handFiredTimers();
      let pumpError: unknown;
      // The first call parks. Two heartbeat intervals pass, then the model answers.
      const provider = new ParkedStreamProvider([editScript, doneScript], 0, async (release) => {
        try {
          for (let beat = 1; beat <= 2; beat += 1) {
            await until(() => timers.armed(HEARTBEAT) === 1, `heartbeat ${String(beat)}`);
            timers.fireDelay(HEARTBEAT);
          }
          // Released with a beat still armed — the "call returned" path has to clear it.
          await until(() => timers.armed(HEARTBEAT) === 1, 'the heartbeat to re-arm');
          release();
        } catch (error) {
          pumpError = error;
          release();
        }
      });
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          { maxMinutes: 37, autoRepair: false },
          { timers: timers.api },
        ),
      );
      expect(pumpError).toBeUndefined();
      const waits = events.filter((e) => e.type === 'progress');
      // Two beats and the settle — one row, updated in place, not three transcript lines.
      expect(waits.map((e) => `${e.label} @${String(e.value)}`)).toEqual([
        'Waiting on the AI — no reply for 4 minutes @0',
        'Waiting on the AI — no reply for 8 minutes @0',
        'Waiting on the AI — no reply for 8 minutes @1',
      ]);
      expect(new Set(waits.map((e) => e.id)).size).toBe(1);
      // It is not an error card, and it says nothing about what the run will do next.
      expect(events.some((e) => e.type === 'error' || e.type === 'warning')).toBe(false);
      // The heartbeat ended with the call: nothing waiting-shaped after the settle, and the
      // run's own events carried on untouched.
      const settleAt = events.indexOf(waits[2]!);
      expect(events.slice(settleAt + 1).some((e) => e.type === 'progress')).toBe(false);
      expect(events.filter((e) => e.type === 'diff')).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ status: 'completed' });
      expect(timers.pending()).toBe(0);
    });

    it('says nothing at all when every call answers promptly', async () => {
      // The test that stops this becoming noise on every turn.
      const timers = handFiredTimers();
      const provider = new ScriptedStreamProvider([editScript, doneScript]);
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          { maxMinutes: 37, autoRepair: false },
          { timers: timers.api },
        ),
      );
      expect(events.filter((e) => e.type === 'progress')).toHaveLength(0);
      expect(events.filter((e) => e.type === 'diff')).toHaveLength(1);
      // Armed on every call all the same — silent because no interval ever elapsed, not
      // because the heartbeat was switched off.
      expect(timers.arms(HEARTBEAT)).toBeGreaterThan(0);
      expect(timers.pending()).toBe(0);
    });

    it('says nothing while a call streams, however many deltas it takes', async () => {
      // Deltas ARE progress. Each one clears the armed beat and starts a fresh one, so a
      // call that keeps producing can never reach an interval — see the re-arm count.
      const timers = handFiredTimers();
      const longStream: readonly ProviderChunk[] = [
        ...Array.from({ length: 200 }, (_, i): ProviderChunk => ({
          type: 'text-delta',
          text: `word${String(i)} `,
        })),
        { type: 'tool-call', call: deleteRange('a', 0, 1) },
        { type: 'done' },
      ];
      const provider = new ScriptedStreamProvider([longStream, doneScript]);
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          { maxMinutes: 37, autoRepair: false },
          { timers: timers.api },
        ),
      );
      expect(events.filter((e) => e.type === 'progress')).toHaveLength(0);
      // One arm per chunk pulled: the watchdog was restarted 200-plus times and never
      // survived long enough to fire.
      expect(timers.arms(HEARTBEAT)).toBeGreaterThan(200);
      expect(timers.armed(HEARTBEAT)).toBe(0);
      expect(timers.pending()).toBe(0);
    });

    it('the deadline fires with a heartbeat armed — the run still stops and still reports', async () => {
      // The adversarial one: two clocks alive at once inside the same call. The run must
      // stop on ITS budget, still name what it applied, and leave no beat behind it.
      const timers = handFiredTimers();
      let pumpError: unknown;
      const provider = new ParkedStreamProvider([editScript, []], 1, async () => {
        try {
          await until(() => timers.armed(HEARTBEAT) === 1, 'the heartbeat to arm');
          timers.fireDelay(HEARTBEAT);
          await until(() => timers.armed(HEARTBEAT) === 1, 'the heartbeat to re-arm');
          // …and now the run runs out of time, mid-beat.
          timers.fireDelay(37 * 60_000);
        } catch (error) {
          pumpError = error;
        }
      });
      const events = await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          { maxMinutes: 37, autoRepair: false },
          { timers: timers.api },
        ),
      );
      expect(pumpError).toBeUndefined();
      // The user was told it was waiting, once, and the row was settled on the way out.
      const waits = events.filter((e) => e.type === 'progress');
      expect(waits.map((e) => e.value)).toEqual([0, 1]);
      expect(waits[0]?.label).toBe('Waiting on the AI — no reply for 4 minutes');
      // The deadline still did its job: stopped, said why, and reported the edit.
      expect(
        events.filter((e) => e.type === 'notification' && e.text.includes('37-minute limit')),
      ).toHaveLength(1);
      expect(events.filter((e) => e.type === 'diff')).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ status: 'completed' });
      expect(events.some((e) => e.type === 'error')).toBe(false);
      // No heartbeat outlives the run that armed it.
      expect(timers.armed(HEARTBEAT)).toBe(0);
      expect(timers.pending()).toBe(0);
    });
  });

  it('never runs a hidden repair pass — the self-check reports (ADR 0199)', async () => {
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 3)] }, // turn 1 applies
      { text: 'done' }, // turn 2 ends the run, the 1s target unmet
      { text: 'fix', toolCalls: [deleteRange('b', 8, 9)] }, // never asked for
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {
        durationTargetSeconds: 1,
        maxSteps: 4,
      }),
    );
    // Two model calls: the edit and the finished reply. No re-opened turn, no repair model
    // call, no fix turn.
    expect(provider.requests).toHaveLength(2);
    expect(events.some((e) => e.type === 'notification' && e.text.startsWith('Repair pass'))).toBe(
      false,
    );
    const diffs = events.filter((e) => e.type === 'diff');
    expect(diffs).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('settles as cancelled (not failed) when Stop aborts the up-front plan call', async () => {
    const controller = new AbortController();
    // A plan `complete()` that only settles when its signal aborts — proving the
    // run's signal is threaded through (before the fix this call was uncancellable).
    const provider: AiProvider = {
      name: 'mock',
      complete: (_request: AiCompletionRequest, signal?: AbortSignal) =>
        new Promise<AiResponse>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
          // Stop is pressed while the plan call is in flight.
          controller.abort();
        }),
    };
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        input,
        { ...opts(), signal: controller.signal },
        { planFirst: true },
      ),
    );
    // The abort is a cancellation, not a failure: no error card, terminal cancelled.
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  // Two signals are in play now, and which one a stage gets is load-bearing.
  //
  // A turn's model call and tool calls run under the RUN signal — the editor's Stop combined
  // with the run's own wall-clock deadline (`reliability/deadline.ts`), so a step that never
  // returns is cut off. The verify/repair pass runs under the editor's signal ALONE, because
  // it is the stage that reports what the run applied: a deadline that aborted it would kill
  // the very report the deadline stop exists to produce.
  //
  // Asserted as behaviour, not identity. The turn loop's signal is derived, so it is no
  // longer `controller.signal` by reference — what must stay true is that Stop still reaches
  // every call.
  it('every turn’s complete() is handed the run signal — Stop or the deadline', async () => {
    const controller = new AbortController();
    const signals: (AbortSignal | undefined)[] = [];
    const responses: AiResponse[] = [
      { text: 'edit', toolCalls: [deleteRange('a', 0, 3)] }, // turn 1 applies
      { text: 'done' }, // turn 2 ends the run
    ];
    let index = 0;
    const provider: AiProvider = {
      name: 'mock',
      complete: async (_request: AiCompletionRequest, signal?: AbortSignal) => {
        signals.push(signal);
        const response = responses[Math.min(index, responses.length - 1)];
        index += 1;
        return response as AiResponse;
      },
    };
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        input,
        { ...opts(), signal: controller.signal },
        { durationTargetSeconds: 1, maxSteps: 3 },
      ),
    );
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(signals.length).toBeGreaterThanOrEqual(2);
    expect(signals.every((s) => s !== undefined)).toBe(true);
    // The turn loop's calls get the derived run signal — Stop OR the deadline. That Stop
    // still reaches them is proved live by the deadline suite's Stop case.
    expect(signals[0]).not.toBe(controller.signal);
  });

  it('emits no self-check when the run is cancelled (partial)', async () => {
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(input, opts(aborted()), {
        durationTargetSeconds: 1,
      }),
    );
    expect(
      events.some(
        (e) => e.type === 'notification' && e.text.startsWith('Deterministic self-check:'),
      ),
    ).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });
});

/**
 * P11.3 plan-approval gate + P11.4 mid-run steering
 * (plan/AGENT-NATIVE-COMPLETION-PLAN.md). Both are wired through the fourth,
 * execution-only `controls` parameter (`run-controls.ts`) — never through
 * `agentOptions`/`Command`, which stay plain serialisable data.
 */
describe('streamAgent plan-approval gate (P11.3)', () => {
  /**
   * Resolve the pending approval once the run actually reaches it. `gate.resolve` is a
   * no-op while no request is pending, so a background loop can safely retry every
   * macrotask tick — this avoids depending on exactly which microtask the generator's
   * internal `await controls.planApproval.requestApproval(...)` lands on.
   */
  async function drainWithApproval(
    stream: AsyncGenerator<AiEvent>,
    gate: ReturnType<typeof createPlanApprovalGate>,
    decision: 'approved' | 'cancelled',
  ): Promise<AiEvent[]> {
    let running = true;
    const resolver = (async () => {
      while (running) {
        gate.resolve(decision);
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    })();
    const out: AiEvent[] = [];
    for await (const event of stream) out.push(event);
    running = false;
    await resolver;
    return out;
  }

  it('does not gate a small (<= threshold) plan even with requirePlanApproval set', async () => {
    const gate = createPlanApprovalGate();
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(
        input,
        opts(),
        { planFirst: true, requirePlanApproval: true },
        { planApproval: gate },
      ),
    );
    // MockProvider's plan draft is a single line → 1 step, well under the threshold.
    expect(events.some((e) => e.type === 'status' && e.status === 'awaiting_approval')).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('pauses at awaiting_approval for a high-blast-radius plan, then runs once approved', async () => {
    const gate = createPlanApprovalGate();
    const provider = new ScriptedProvider([
      { text: overThresholdPlanText }, // over threshold → gated
      { text: 'done' },
    ]);
    const events = await drainWithApproval(
      new Orchestrator(provider).streamAgent(
        input,
        opts(),
        { planFirst: true, requirePlanApproval: true },
        { planApproval: gate },
      ),
      gate,
      'approved',
    );
    expect(events.some((e) => e.type === 'status' && e.status === 'awaiting_approval')).toBe(true);
    // The plan was surfaced before the pause; the turn ran only after approval.
    const awaitingIdx = events.findIndex(
      (e) => e.type === 'status' && e.status === 'awaiting_approval',
    );
    const assistantIdx = events.findIndex((e) => e.type === 'assistant_message');
    expect(assistantIdx).toBeGreaterThan(awaitingIdx);
    // The approved turn made no tool calls and landed no edit; the model finished on its
    // own, so the run completes (ADR 0199).
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('cancelling the gate ends the run immediately — no turn ran, no ops applied', async () => {
    const gate = createPlanApprovalGate();
    const provider = new ScriptedProvider([
      { text: overThresholdPlanText },
      { text: 'done', toolCalls: [editCall] }, // would apply an edit if the run ever reached it
    ]);
    const events = await drainWithApproval(
      new Orchestrator(provider).streamAgent(
        input,
        opts(),
        { planFirst: true, requirePlanApproval: true },
        { planApproval: gate },
      ),
      gate,
      'cancelled',
    );
    expect(events.some((e) => e.type === 'tool_call')).toBe(false);
    // No turn ran → no per-turn diff, and no terminal combined diff either (ADR 0056).
    expect(events.some((e) => e.type === 'diff')).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('tripping the run signal while an approval is pending cancels the run (never hangs)', async () => {
    const gate = createPlanApprovalGate();
    const controller = new AbortController();
    const provider = new ScriptedProvider([{ text: overThresholdPlanText }, { text: 'done' }]);
    const eventsPromise = drain(
      new Orchestrator(provider).streamAgent(
        input,
        opts(controller.signal),
        { planFirst: true, requirePlanApproval: true },
        { planApproval: gate },
      ),
    );
    // Give the run a tick to reach the pending approval wait, then abort without ever
    // resolving the gate — the wait must not hang forever.
    await new Promise<void>((r) => setTimeout(r, 0));
    controller.abort();
    const events = await eventsPromise;
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('tripping the run signal with a string reason cancels the pending approval honestly', async () => {
    const gate = createPlanApprovalGate();
    const controller = new AbortController();
    const provider = new ScriptedProvider([{ text: overThresholdPlanText }, { text: 'done' }]);
    const eventsPromise = drain(
      new Orchestrator(provider).streamAgent(
        input,
        opts(controller.signal),
        { planFirst: true, requirePlanApproval: true },
        { planApproval: gate },
      ),
    );
    await new Promise<void>((r) => setTimeout(r, 0));
    controller.abort('user stopped');
    const events = await eventsPromise;
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('an already-tripped run signal ends a plan-approval wait immediately', async () => {
    const gate = createPlanApprovalGate();
    const controller = new AbortController();
    controller.abort(42); // a non-Error, non-string reason exercises the generic fallback
    const provider = new ScriptedProvider([{ text: overThresholdPlanText }, { text: 'done' }]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        input,
        opts(controller.signal),
        { planFirst: true, requirePlanApproval: true },
        { planApproval: gate },
      ),
    );
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('with requirePlanApproval set but no resolver wired, defaults to approved (never hangs) and says so', async () => {
    const provider = new ScriptedProvider([{ text: overThresholdPlanText }, { text: 'done' }]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {
        planFirst: true,
        requirePlanApproval: true,
      }),
    );
    expect(events.some((e) => e.type === 'status' && e.status === 'awaiting_approval')).toBe(true);
    expect(
      events.some((e) => e.type === 'warning' && e.text.includes('no approval handler was wired')),
    ).toBe(true);
    // The defaulted-approved turn made no tool calls; the model finished (ADR 0199).
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });
});

describe('streamAgent mid-run steering (P11.4)', () => {
  it('folds a queued steering message into the NEXT turn boundary, not mid-step', async () => {
    const provider = new ScriptedProvider([
      { text: 'working', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done' },
    ]);
    const queue = createSteeringQueue();
    queue.push('focus on the outro instead');
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {}, { steering: queue }),
    );
    expect(
      events.some(
        (e) => e.type === 'notification' && e.text.includes('focus on the outro instead'),
      ),
    ).toBe(true);
    // Both turns were read-only (a `get_timeline` inspection, then a no-tool-calls
    // finish) — the model finished on its own (ADR 0199).
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('is silent when nothing was queued (no steering notice)', async () => {
    const events = await drain(
      new Orchestrator(new MockProvider()).streamAgent(
        input,
        opts(),
        {},
        { steering: createSteeringQueue() },
      ),
    );
    expect(events.some((e) => e.type === 'notification' && e.text.startsWith('Steering'))).toBe(
      false,
    );
  });

  it('a queued message applies once then the queue is empty for later turns', async () => {
    const provider = new ScriptedProvider([
      { text: 'turn 1', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'turn 2', toolCalls: [{ id: 'r2', name: 'get_timeline', arguments: {} }] },
      { text: 'done' },
    ]);
    const queue = createSteeringQueue();
    queue.push('one-time nudge');
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {}, { steering: queue }),
    );
    const steeringNotices = events.filter(
      (e) => e.type === 'notification' && e.text.includes('one-time nudge'),
    );
    expect(steeringNotices).toHaveLength(1);
  });
});

/**
 * Checkpoint + true Resume (R3 C2): an interrupted run emits a resumable checkpoint of
 * its progress; a Resume run continues from there on the project as it stands.
 */
describe('streamAgent checkpoint + resume (R3 C2)', () => {
  /** Abort the run right after its first turn applies, so a checkpoint is produced. */
  class AbortAfterFirstProvider implements AiProvider {
    public readonly name = 'mock' as const;
    private calls = 0;
    public constructor(private readonly controller: AbortController) {}
    public async complete(): Promise<AiResponse> {
      this.calls += 1;
      // First turn edits; then the caller aborts before the second turn is processed.
      if (this.calls === 1) return { text: 'edit', toolCalls: [deleteRange('a', 0, 3)] };
      this.controller.abort();
      return { text: '' };
    }
  }

  it('emits a checkpoint with the applied ops when interrupted mid-run', async () => {
    const controller = new AbortController();
    const provider = new AbortAfterFirstProvider(controller);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, { ...opts(), signal: controller.signal }),
    );
    const checkpoint = events.find((e) => e.type === 'checkpoint');
    expect(checkpoint).toBeDefined();
    expect(checkpoint && checkpoint.type === 'checkpoint' && checkpoint.ops.length).toBe(1);
    expect(checkpoint && checkpoint.type === 'checkpoint' && checkpoint.stepsCompleted).toBe(1);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('continues on the live project and never applies the interrupted run twice (#151)', async () => {
    // The host committed the first run's cut as it landed, so the project given to the
    // resumed run already holds it. A replay cut a second three seconds.
    const controller = new AbortController();
    const first = await drain(
      new Orchestrator(new AbortAfterFirstProvider(controller)).streamAgent(input, {
        ...opts(),
        signal: controller.signal,
      }),
    );
    const checkpoint = first.find(
      (e): e is Extract<AiEvent, { type: 'checkpoint' }> => e.type === 'checkpoint',
    )!;
    const cut = first.find((e): e is Extract<AiEvent, { type: 'diff' }> => e.type === 'diff')!;
    const live = applyProjectPatch(input.project, cut.edit.patch);

    const provider = new ScriptedProvider([
      { text: 'more', toolCalls: [deleteRange('b', 4, 5)] },
      { text: 'done' },
    ]);
    const { goal: _goal, log, stepsCompleted, working } = checkpoint;
    const events = await drain(
      new Orchestrator(provider).streamAgent({ ...input, project: live }, opts(), {
        resume: { log, stepsCompleted, working },
      }),
    );
    expect(
      events.some(
        (e) =>
          e.type === 'reasoning' && e.summaries.some((s) => s.startsWith('Resuming after step 1')),
      ),
    ).toBe(true);
    // Exactly the new cut, assembled against the project as it stands.
    const diffs = events.filter((e) => e.type === 'diff');
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.type === 'diff' && diffs[0].edit.patch.operations).toHaveLength(1);
    expect(diffs[0]?.type === 'diff' && diffs[0].edit.diff?.before).toEqual(live.timeline);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('keeps the playbooks the interrupted run loaded, once each (ADR 0057)', async () => {
    const body = 'Caption playbook body.';
    const withSkills: ContextInput = {
      ...input,
      skills: [{ name: 'captions', description: 'caption craft', tools: [], body }],
    };
    const load: AiResponse = {
      text: 'load',
      toolCalls: [{ id: 's1', name: 'load_skill', arguments: { name: 'captions' } }],
    };
    const first = new ScriptedProvider([
      load,
      { text: 'edit', toolCalls: [deleteRange('a', 0, 3)] },
      { text: 'done' },
    ]);
    const { log } = await new Orchestrator(first).agent(withSkills);
    const provider = new ScriptedProvider([load, { text: 'done' }]);
    await drain(
      new Orchestrator(provider).streamAgent(withSkills, opts(), {
        resume: { log, stepsCompleted: 2 },
      }),
    );
    for (const request of provider.requests) {
      const sent = request.messages.map((m) => m.content).join('\n');
      expect(sent.split(body)).toHaveLength(2);
    }
    expect(provider.requests[1]!.messages.map((m) => m.content).join('\n')).toContain(
      'already loaded earlier this run',
    );
  });

  it('carries the model plan through the checkpoint into the resumed run (AL5)', async () => {
    // #149: the plan lived in conductor state only, so Resume replayed the edits and then
    // re-planned from the brief. The checkpoint now carries it; the resumed run starts on it.
    const controller = new AbortController();
    const items = [
      { task: 'Tighten the intro', status: 'in_progress' },
      { task: 'Warm grade', status: 'pending' },
    ];
    let calls = 0;
    const interrupted: AiProvider = {
      name: 'mock',
      complete: async (): Promise<AiResponse> => {
        calls += 1;
        if (calls === 1) {
          return {
            text: 'edit',
            toolCalls: [
              { id: 'p1', name: 'update_plan', arguments: { items } },
              deleteRange('a', 0, 3),
            ],
          };
        }
        controller.abort();
        return { text: '' };
      },
    };
    const first = await drain(
      new Orchestrator(interrupted).streamAgent(input, { ...opts(), signal: controller.signal }),
    );
    const checkpoint = first.find(
      (e): e is Extract<AiEvent, { type: 'checkpoint' }> => e.type === 'checkpoint',
    );
    expect(checkpoint?.modelPlan).toEqual(items);

    // The host persists the checkpoint as JSON and hands its fields back on Resume.
    const saved = JSON.parse(JSON.stringify(checkpoint)) as NonNullable<typeof checkpoint>;
    const provider = new ScriptedProvider([{ text: 'Nothing more.' }]);
    const resumed = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {
        resume: {
          log: saved.log,
          stepsCompleted: saved.stepsCompleted,
          working: saved.working,
          modelPlan: saved.modelPlan,
        },
      }),
    );
    const briefing = provider.requests[0]?.messages.at(-1)?.content ?? '';
    expect(briefing).toContain('YOUR PLAN');
    expect(briefing).toContain('[>] Tighten the intro');
    // Both items are open, so a reply with no tool call did not end the resumed run.
    expect(provider.requests.length).toBeGreaterThan(1);
    expect(resumed.find((e) => e.type === 'plan')).toMatchObject({
      modelPlan: { items },
    });
  });

  it('pauses the very next turn, without calling the model, when the resumed task ledger cannot be recovered', async () => {
    // A checkpoint's task-memory ledger (ADR 0075) can itself be corrupt/unrecoverable
    // (executing with no committed plan).
    // ADR 0080's pre-request invariant check must catch this BEFORE the model is ever
    // consulted — never silently proceeding on an amnesiac ledger.
    const corruptWorking = {
      schemaVersion: 2,
      runId: 'run_resumed',
      identity: { conversationId: 'conv_1', projectId: 'proj_1', attemptId: 'run_resumed' },
      version: 0,
      objective: { request: 'tighten the intro', outcome: 'tighten the intro', acceptance: [] },
      stage: 'apply',
      completedStages: ['interpret', 'inspect', 'analyze', 'plan'],
      stageEnteredAtTurn: 1,
      facts: [],
      decisions: [],
      plan: {
        status: 'none',
        id: null,
        committedAtTurn: null,
        basedOnProjectRevision: null,
        decisionIds: [],
      },
      execution: { authorized: false },
      evidence: [],
      objectives: [],
      operations: [],
      verifications: [],
      nextAction: null,
      blockedOn: null,
      integrity: { status: 'valid', diagnostics: [] },
      baseProjectRevision: 0,
      currentProjectRevision: 0,
    };
    const provider = new ScriptedProvider([{ text: 'must never be requested' }]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), {
        resume: {
          log: ['Step 1: trimmed'],
          stepsCompleted: 1,
          working: corruptWorking,
        },
      }),
    );
    expect(provider.requests).toHaveLength(0);
    expect(
      events.some((e) => e.type === 'warning' && e.text.includes('RUN_STATE_INTEGRITY_FAILURE')),
    ).toBe(true);
  });
});

describe('streamAgent host tool execution (Phase T)', () => {
  const analyzeCall = { id: 'a1', name: 'analyze_silence', arguments: { assetId: 'asset_1' } };

  it('holds the tool card in `running` across the awaited executor, then completes with real data', async () => {
    const provider = new ScriptedProvider([
      { text: 'analyzing', toolCalls: [analyzeCall] },
      { text: 'done', toolCalls: [] },
    ]);
    const order: string[] = [];
    const executor = {
      run: async () => {
        order.push('executor');
        // Yield a macrotask so the awaited boundary is real, not synchronous.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          status: 'completed' as const,
          summary: 'Found 2 silent ranges',
          data: { silences: [{ start: 1.5, end: 2.25 }] },
        };
      },
    };
    const events = await drain(new Orchestrator(provider, { executor }).streamAgent(input, opts()));
    const toolEvents = events.filter((e) => e.type === 'tool_call' && e.id === 'a1');
    // Exactly one running → one terminal transition, in order, around the await.
    expect(toolEvents.map((e) => (e.type === 'tool_call' ? e.status : ''))).toEqual([
      'running',
      'completed',
    ]);
    expect(order).toEqual(['executor']);
    // The card detail carries the FULL result for the details popup.
    const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'a1');
    expect(result).toMatchObject({ summary: 'Found 2 silent ranges' });
    // `analyze_silence` is read-only and the model then finished on its own (ADR 0199).
    expect(reduceEvents(events).status).toBe('completed');
  });

  it('attaches a get_frame result as image content on the NEXT request, not the log text', async () => {
    const frameCall = { id: 'f1', name: 'get_frame', arguments: { timeSeconds: 2 } };
    const provider = new ScriptedProvider([
      { text: 'looking', toolCalls: [frameCall] },
      { text: 'looks fine', toolCalls: [] },
    ]);
    const executor = {
      run: async () => ({
        status: 'completed' as const,
        summary: 'Looked at the timeline at 2.00s',
        data: { timeSeconds: 2, width: 288, height: 512 },
        images: [
          {
            mediaType: 'image/jpeg' as const,
            base64: 'ZmFrZS1qcGVn',
            label: 'the timeline at 2.00s',
          },
        ],
      }),
    };
    await drain(new Orchestrator(provider, { executor }).streamAgent(input, opts()));
    // Turn 1 asked for the frame, so it cannot have carried it.
    expect(provider.requests[0]?.messages.flatMap((m) => m.images ?? [])).toEqual([]);
    // Turn 2 is where the model actually sees it.
    expect(provider.requests[1]?.messages.flatMap((m) => m.images ?? [])).toEqual([
      { mediaType: 'image/jpeg', base64: 'ZmFrZS1qcGVn', label: 'the timeline at 2.00s' },
    ]);
  });

  describe('transcribe (host-backed mutation)', () => {
    const transcribeCall = { id: 't1', name: 'transcribe', arguments: { assetId: 'asset_1' } };

    it('turns the trusted host’s words into a reversible set_transcript patch', async () => {
      const provider = new ScriptedProvider([
        { text: 'transcribing', toolCalls: [transcribeCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const executor = {
        run: async () => ({
          status: 'completed' as const,
          summary: 'Transcribed 2 words',
          data: { words: [{ word: 'hi', start: 0, end: 0.5 }] },
        }),
      };
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(input, opts()),
      );
      expect(events.some((e) => e.type === 'diff')).toBe(true);
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 't1');
      expect(result).toMatchObject({ summary: 'Transcribed 2 words' });
      expect(reduceEvents(events).status).toBe('completed');
    });

    it('scopes the transcript to the transcribed asset even when the host words carry no assetId', async () => {
      // The desktop's hosted ASR adapters return words with no `assetId`, and an unattributed
      // set_transcript replaces EVERY asset's transcript — the other clips' words were lost.
      const provider = new ScriptedProvider([
        { text: 'transcribing', toolCalls: [transcribeCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const executor = {
        run: async () => ({
          status: 'completed' as const,
          summary: 'Transcribed 1 word',
          data: { words: [{ word: 'hi', start: 0, end: 0.5 }] },
        }),
      };
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(input, opts()),
      );
      const diff = events.find((e) => e.type === 'diff');
      const operation = (
        diff as { edit?: { patch?: { operations?: Array<Record<string, unknown>> } } } | undefined
      )?.edit?.patch?.operations?.find((op) => op.type === 'set_transcript');
      expect(operation).toMatchObject({
        assetId: 'asset_1',
        words: [{ word: 'hi', start: 0, end: 0.5, assetId: 'asset_1' }],
      });
    });

    it('rejects a host outcome with no data at all, preserving the existing transcript', async () => {
      const provider = new ScriptedProvider([
        { text: 'transcribing', toolCalls: [transcribeCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const executor = {
        run: async () => ({ status: 'completed' as const, summary: 'no data' }),
      };
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(input, opts()),
      );
      const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 't1').at(-1);
      expect(terminal).toMatchObject({ status: 'failed' });
      expect(events.some((e) => e.type === 'diff')).toBe(false);
    });

    it('rejects an empty/malformed host payload, preserving the existing transcript', async () => {
      const provider = new ScriptedProvider([
        { text: 'transcribing', toolCalls: [transcribeCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const executor = {
        run: async () => ({
          status: 'completed' as const,
          summary: 'no words',
          data: { words: [] },
        }),
      };
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(input, opts()),
      );
      const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 't1').at(-1);
      expect(terminal).toMatchObject({ status: 'failed' });
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 't1');
      // The refusal is the shared producer's, word for word — the same sentence
      // `apps/desktop`'s `hostTranscribe` override now returns (goal.md C).
      expect(result?.type === 'tool_result' ? result.summary : '').toBe(
        unusableHostPayload('transcribe'),
      );
      expect(events.some((e) => e.type === 'diff')).toBe(false);
    });
  });

  describe('add_sticker (host-backed placement, plan/elements EL6a.7)', () => {
    const stickerCall = {
      id: 'st1',
      name: 'add_sticker',
      arguments: { elementId: 'fire', start: 2, end: 4, xPercent: 75, yPercent: 30 },
    };
    const stickerAsset = {
      id: 'element_fluent3d_fire',
      path: 'media/p/elements/fluent3d/fire.webp',
      kind: 'image' as const,
      media: { width: 318, height: 318 },
      sharpSize: 256,
      source: {
        provider: 'fluent-emoji',
        remoteId: 'fire',
        license: 'mit',
        licenseUrl: 'https://example.test/LICENSE',
        attributionRequired: false,
        attribution: 'Fluent Emoji by Microsoft (MIT)',
        creator: 'Microsoft',
        sourceUrl: 'https://example.test/fire.png',
        fetchedAt: '2026-09-26T00:00:00.000Z',
      },
      deduped: false,
    };
    const host = (data: unknown) => ({
      run: async (): Promise<HostToolOutcome> => ({
        status: 'completed' as const,
        summary: 'Added the fire sticker to the project.',
        data,
      }),
    });

    it('places the sticker the host copied as an overlay, with the call’s position', async () => {
      const provider = new ScriptedProvider([
        { text: 'a sticker on the punchline', toolCalls: [stickerCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const events = await drain(
        new Orchestrator(provider, { executor: host({ asset: stickerAsset }) }).streamAgent(
          input,
          opts(),
        ),
      );
      const diff = events.find((e) => e.type === 'diff');
      const ops = diff?.type === 'diff' ? diff.edit.patch.operations : [];
      expect(ops.map((op: AnyOperation) => op.type)).toEqual([
        'create_folder',
        'add_asset',
        'add_layer',
        'add_clip',
        'add_keyframes',
      ]);
      const layer = ops.find((op: AnyOperation) => op.type === 'add_layer') as {
        layerType: string;
      };
      expect(layer.layerType).toBe('overlay');
      const fedBack = JSON.stringify(provider.requests[1]?.messages ?? []);
      expect(fedBack).toMatch(/from 2\.0s to 4\.0s/);
    });

    it('tells the model when the sticker sits outside the safe area the review checks (#150)', async () => {
      const edgeCall = {
        ...stickerCall,
        arguments: { elementId: 'fire', start: 2, end: 4, xPercent: 97, yPercent: 5 },
      };
      const provider = new ScriptedProvider([
        { text: 'a sticker in the corner', toolCalls: [edgeCall] },
        { text: 'done', toolCalls: [] },
      ]);
      await drain(
        new Orchestrator(provider, { executor: host({ asset: stickerAsset }) }).streamAgent(
          input,
          opts(),
        ),
      );
      const fedBack = JSON.stringify(provider.requests[1]?.messages ?? []);
      expect(fedBack).toMatch(/outside the 10% safe area the review checks/);
      expect(fedBack).toMatch(/use xPercent \d+–\d+ and yPercent \d+–\d+/);
    });

    it('fails closed when the host hands back nothing placeable', async () => {
      const provider = new ScriptedProvider([
        { text: 'a sticker', toolCalls: [stickerCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const events = await drain(
        new Orchestrator(provider, { executor: host({ nope: true }) }).streamAgent(input, opts()),
      );
      expect(events.find((e) => e.type === 'diff')).toBeUndefined();
      const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 'st1').at(-1);
      expect(terminal).toMatchObject({ status: 'failed' });
    });
  });

  describe('add_stock (host-backed mutation)', () => {
    // The fixture's picture runs 0–10s, so 12s is empty and 2s is occupied.
    const stockCall = {
      id: 's1',
      name: 'add_stock',
      arguments: { remoteId: 'px_1', kind: 'video' as const, atSeconds: 12 },
    };
    const stockAsset = {
      id: 'stock_pexels_px_1',
      path: 'media/stock/px_1.mp4',
      kind: 'video' as const,
      durationSeconds: 4,
      source: {
        provider: 'pexels',
        remoteId: 'px_1',
        license: 'Pexels License',
        attributionRequired: true,
        creator: 'Ada Photographer',
        fetchedAt: '2026-08-24T00:00:00.000Z',
      },
    };
    const hostRun = (data: unknown) => ({
      run: async (): Promise<HostToolOutcome> => ({
        status: 'completed' as const,
        summary: 'Downloaded "media/stock/px_1.mp4".',
        ...(data === undefined ? {} : { data }),
      }),
    });
    const stockProvider = () =>
      new ScriptedProvider([
        { text: 'sourcing b-roll', toolCalls: [stockCall] },
        { text: 'done', toolCalls: [] },
      ]);

    /**
     * VU8. A run's understanding of the footage is fixed for the whole `runAiStream`
     * call, and in agent mode that is the whole multi-turn run: run `19e20922` sourced a
     * clip at minute six and reasoned about it with `picture: undefined` for the next
     * twenty-four, though the engine measured it about ninety seconds later.
     */
    it('re-reads the ledger for footage the run itself acquired', async () => {
      const calls: string[][] = [];
      const refreshed = {
        shots: [],
        digests: [],
        coverage: { measured: 0, labelled: 0, described: 0, total: 0 },
      } as unknown as LedgerSnapshot;
      await drain(
        new Orchestrator(stockProvider(), {
          executor: hostRun({ asset: stockAsset, atSeconds: 12 }),
        }).streamAgent(
          input,
          opts(),
          {},
          {
            refreshLedger: async (assetIds) => {
              calls.push([...assetIds]);
              return refreshed;
            },
          },
        ),
      );
      // Scoped to what this run put on the timeline — never the whole bin, because every
      // re-read spends the prompt cache the fixed snapshot exists to protect.
      expect(calls).toEqual([['stock_pexels_px_1']]);
    });

    it('does not re-read the ledger for a turn that acquired nothing', async () => {
      const calls: string[][] = [];
      const provider = new ScriptedProvider([
        {
          text: 'trimming',
          toolCalls: [
            { id: 't1', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 3 } },
          ],
        },
        { text: 'done', toolCalls: [] },
      ]);
      await drain(
        new Orchestrator(provider).streamAgent(
          input,
          opts(),
          {},
          {
            refreshLedger: async (assetIds) => {
              calls.push([...assetIds]);
              return null;
            },
          },
        ),
      );
      expect(calls).toEqual([]);
    });

    /**
     * Run d8d2e445 started on an EMPTY timeline. The host scopes its one ledger read to what
     * the timeline references, so the run began with no snapshot, placed its footage from
     * the bin, and every picture tool — `apply_look` first — found each clip unmeasured.
     * Those assets were not acquired by the run, so the acquired-only refresh never fired.
     */
    describe('a run that starts on an empty timeline', () => {
      const emptyStart = (base: ContextInput): ContextInput => ({
        ...base,
        project: {
          ...base.project,
          timeline: {
            ...base.project.timeline,
            tracks: base.project.timeline.tracks.map((track) => ({ ...track, clips: [] })),
          },
        },
      });
      const place = (id: string, assetId: string, start: number) => ({
        id,
        name: 'add_clip',
        arguments: {
          trackId: 'video_1',
          assetId,
          start,
          end: start + 2,
          sourceStart: 0,
          sourceEnd: 2,
        },
      });
      const noRows = {
        shots: [],
        digests: [],
        coverage: { measured: 0, labelled: 0, described: 0, total: 0 },
      } as unknown as LedgerSnapshot;

      it('reads the ledger for bin footage once it is placed, and asks once per asset', async () => {
        const calls: string[][] = [];
        const provider = new ScriptedProvider([
          { text: 'placing', toolCalls: [place('p1', 'asset_1', 0)] },
          { text: 'placing more', toolCalls: [place('p2', 'asset_1', 2)] },
          { text: 'done', toolCalls: [] },
        ]);
        await drain(
          new Orchestrator(provider).streamAgent(
            emptyStart(input),
            opts(),
            {},
            {
              refreshLedger: async (assetIds) => {
                calls.push([...assetIds]);
                return noRows;
              },
            },
          ),
        );
        // Asked on the turn it was placed. The second placement of the same asset does not
        // ask again: it was imported before the run, so its answer has not changed, and a
        // re-read would spend the prompt cache for nothing.
        expect(calls).toEqual([['asset_1']]);
      });

      it('tells the next turn, and the closing check, about bars in footage it just placed', async () => {
        const measured = parseLedgerSnapshot({
          digests: [
            {
              assetId: 'asset_1',
              contentHash: 'h1',
              durationS: 30,
              shotCount: 1,
              medianShotS: 30,
              pictureArea: { x: 0, y: 0.125, width: 1, height: 0.75 },
            },
          ],
        });
        const start = emptyStart(input);
        const provider = new ScriptedProvider([
          { text: 'placing', toolCalls: [place('p1', 'asset_1', 0)] },
          { text: 'done', toolCalls: [] },
        ]);
        const events = await drain(
          new Orchestrator(provider).streamAgent(
            {
              ...start,
              project: {
                ...start.project,
                assets: start.project.assets.map((asset) => ({
                  ...asset,
                  media: { width: 1080, height: 608 },
                })) as typeof start.project.assets,
              },
            },
            opts(),
            {},
            { refreshLedger: async () => measured },
          ),
        );
        const [first, second] = provider.requests.map((request) =>
          JSON.stringify(request.messages),
        );
        const words = 'picture fills 75% of the frame height (black bars top and bottom)';
        expect(first).not.toContain(words);
        // On its source, and as what the cut shows a viewer.
        expect(second).toContain(`matches the sequence · ${words}`);
        expect(second).toContain(
          '1 of 1 picture clips show black bars that are part of the footage',
        );
        expect(JSON.stringify(events)).toContain(
          '1 of 1 picture clips show black bars that are part of the footage',
        );
      });

      it('holds the refresh count to its bound however many assets get placed', async () => {
        const calls: string[][] = [];
        const provider = new ScriptedProvider([
          { text: 'one', toolCalls: [place('p1', 'asset_1', 0)] },
          { text: 'two', toolCalls: [place('p2', 'b2', 2)] },
          { text: 'three', toolCalls: [place('p3', 'b3', 4)] },
          { text: 'four', toolCalls: [place('p4', 'b4', 6)] },
          { text: 'done', toolCalls: [] },
        ]);
        await drain(
          new Orchestrator(provider).streamAgent(
            withAssets(emptyStart(input), 'b2', 'b3', 'b4'),
            opts(),
            { maxSteps: 8 },
            {
              refreshLedger: async (assetIds) => {
                calls.push([...assetIds]);
                return null;
              },
            },
          ),
        );
        // One request per refresh, three refreshes at most (`MAX_LEDGER_REFRESHES`).
        expect(calls).toEqual([['asset_1'], ['b2'], ['b3']]);
      });
    });

    // THE regression this suite exists for: before the `add_stock` arm existed,
    // the host spent quota and disk, the call fell through to the generic settle
    // with `ops: []`, and the model was told the clip had been added to a
    // timeline that had not moved.
    it('turns the downloaded asset into a real, reversible placement patch', async () => {
      const provider = stockProvider();
      const events = await drain(
        new Orchestrator(provider, {
          executor: hostRun({ asset: stockAsset, atSeconds: 12 }),
        }).streamAgent(input, opts()),
      );
      const diff = events.find((e) => e.type === 'diff');
      expect(diff).toBeDefined();
      const ops =
        diff?.type === 'diff' ? diff.edit.patch.operations.map((op: AnyOperation) => op.type) : [];
      expect(ops).toContain('add_asset');
      expect(ops).toContain('add_clip');
      const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 's1').at(-1);
      expect(terminal).toMatchObject({ status: 'completed' });
      // The credit is surfaced to the model on its next turn, not left as a
      // publish-time surprise for the user.
      const fedBack = JSON.stringify(provider.requests[1]?.messages ?? []);
      expect(fedBack).toMatch(/Ada Photographer/);
      expect(fedBack).toMatch(/Placed at 12\.0s/);
    });

    // GAP-005. Gathering candidates had no tool: `atSeconds ?? 0` made every download an
    // immediate placement at the head of the sequence, so the SECOND clip of a comparison
    // always hit the first one's occupancy refusal. A captured run said twice it was
    // "locking the media into the bin first", found nothing that did that, and reached for
    // `add_asset` with a path it invented.
    it('downloads into the bin alone when no position is given', async () => {
      const binCall = {
        id: 's2',
        name: 'add_stock',
        arguments: { remoteId: 'px_1', kind: 'video' },
      };
      const provider = new ScriptedProvider([
        { text: 'gathering', toolCalls: [binCall] },
        { text: 'done', toolCalls: [] },
      ]);
      const events = await drain(
        new Orchestrator(provider, {
          executor: hostRun({ asset: stockAsset }),
        }).streamAgent(input, opts()),
      );
      const diff = events.find((e) => e.type === 'diff');
      const ops =
        diff?.type === 'diff' ? diff.edit.patch.operations.map((op: AnyOperation) => op.type) : [];
      expect(ops).toEqual(['add_asset']);
      // The note must not name a timeline position the model cannot see — it narrates from
      // this text, and an invented "Placed at 0.0s" is exactly the claim ADR 0083 forbids.
      const fedBack = JSON.stringify(provider.requests[1]?.messages ?? []);
      expect(fedBack).toMatch(/media bin, not on the timeline yet/);
      expect(fedBack).not.toMatch(/Placed at/);
    });

    // GAP-001. The run that produced the empty reel: an empty project, eight stock
    // searches, a spine of empty tracks committed first — and from that patch onward the
    // stage gate withheld every sourcing descriptor, because `add_stock`'s registry kind
    // is `analysis`. The model could see 80 usable clips in its own evidence and had no
    // call left that could download one. The whole 30 seconds shipped as text on black.
    it('can still download after an edit has landed and the run is executing', async () => {
      const trackCall = {
        id: 't1',
        name: 'add_track',
        arguments: { type: 'video' as const, id: 'v_main' },
      };
      const laterStock = {
        id: 's9',
        name: 'add_stock',
        arguments: { remoteId: 'px_1', kind: 'video' as const },
      };
      const provider = new ScriptedProvider([
        { text: 'laying the spine', toolCalls: [trackCall] },
        { text: 'now the footage', toolCalls: [laterStock] },
        { text: 'done', toolCalls: [] },
      ]);
      const events = await drain(
        new Orchestrator(provider, {
          executor: hostRun({ asset: stockAsset }),
        }).streamAgent(input, opts()),
      );
      // The second turn is the one under test: it runs after a patch has been applied,
      // so the run is in an execution stage.
      const stockTerminal = events.filter((e) => e.type === 'tool_call' && e.id === 's9').at(-1);
      expect(stockTerminal).toMatchObject({ status: 'completed' });
      const diffs = events.filter((e) => e.type === 'diff');
      const laterOps =
        diffs.at(-1)?.type === 'diff'
          ? (
              diffs.at(-1) as { edit: { patch: { operations: AnyOperation[] } } }
            ).edit.patch.operations.map((op) => op.type)
          : [];
      expect(laterOps).toContain('add_asset');
      // The ADR 0143 hazard was `add_stock` being WITHHELD from an executing run, leaving
      // it no way to put picture on the timeline. Progressive disclosure
      // (`tool-domains.ts`) does not advertise the sourcing domain up front, so what has
      // to hold now is reachability, not advertisement — and the two assertions above
      // already prove it: the call ran and its patch landed, from a turn where the
      // descriptor was not on offer. Naming a real tool correctly pins its domain rather
      // than costing the run a turn.
      const secondTurnTools = (provider.requests[1]?.tools ?? []).map((t) => t.name);
      expect(secondTurnTools).not.toContain('add_stock');
      // And the pin PERSISTS: having been used once, it is advertised from then on.
      const thirdTurnTools = (provider.requests[2]?.tools ?? []).map((t) => t.name);
      expect(thirdTurnTools).toContain('add_stock');
      expect(thirdTurnTools).toContain('search_stock');
    });

    // The rule that made gathering impossible must not apply to gathering.
    it('accepts a bin download at a moment where a placement would be refused', async () => {
      const binCall = {
        id: 's3',
        name: 'add_stock',
        arguments: { remoteId: 'px_1', kind: 'video' },
      };
      const occupied = {
        ...stockCall,
        id: 's4',
        arguments: { ...stockCall.arguments, atSeconds: 2 },
      };
      const provider = new ScriptedProvider([
        { text: 'placing at an occupied moment', toolCalls: [occupied] },
        { text: 'gathering instead', toolCalls: [binCall] },
        { text: 'done', toolCalls: [] },
      ]);
      // The host echoes back the position it was asked for (see StockAssetPayloadSchema), so
      // the fixture must too — the two calls differ in exactly that field.
      const echoing = {
        run: async (toolCall: {
          arguments: Record<string, unknown>;
        }): Promise<HostToolOutcome> => ({
          status: 'completed' as const,
          summary: 'Downloaded "media/stock/px_1.mp4".',
          data: {
            asset: stockAsset,
            ...(toolCall.arguments.atSeconds === undefined
              ? {}
              : { atSeconds: toolCall.arguments.atSeconds }),
          },
        }),
      };
      const events = await drain(
        new Orchestrator(provider, { executor: echoing }).streamAgent(input, opts()),
      );
      const calls = events.filter((e) => e.type === 'tool_call');
      expect(calls.filter((e) => e.type === 'tool_call' && e.id === 's4').at(-1)).toMatchObject({
        status: 'failed',
      });
      expect(calls.filter((e) => e.type === 'tool_call' && e.id === 's3').at(-1)).toMatchObject({
        status: 'completed',
      });
    });

    // THE run.md sequence. One placement lands at the head, then four more clips
    // arrive with no position — the shape a reel actually gets built in. Every
    // one of those four failed instantly in the captured run, because the
    // desktop host read an absent position as `0` and refused them all against
    // the clip that had just landed (see `apps/desktop/electron/ai/stock-host.ts`).
    it('gathers four more clips after a placement has landed at the head', async () => {
      const place = {
        id: 'p1',
        name: 'add_stock',
        arguments: { remoteId: 'px_1', kind: 'video' as const, atSeconds: 12 },
      };
      const gathers = ['8475065', '854232', '7087631', '5377991'].map((remoteId, index) => ({
        id: `g${index}`,
        name: 'add_stock',
        arguments: { remoteId, kind: 'video' as const },
      }));
      const provider = new ScriptedProvider([
        { text: 'placing the opener', toolCalls: [place] },
        { text: 'gathering the rest of the bank', toolCalls: gathers },
        { text: 'done', toolCalls: [] },
      ]);
      // Each download is a distinct asset, and the host echoes a position only
      // when it was given one — the contract `stock-host.ts` now honours.
      const executor = {
        run: async (toolCall: { arguments: Record<string, unknown> }): Promise<HostToolOutcome> => {
          const remoteId = String(toolCall.arguments.remoteId);
          return {
            status: 'completed' as const,
            summary: `Downloaded "media/stock/${remoteId}.mp4".`,
            data: {
              asset: {
                ...stockAsset,
                id: `stock_pexels_${remoteId}`,
                path: `media/stock/${remoteId}.mp4`,
                source: { ...stockAsset.source, remoteId },
              },
              ...(toolCall.arguments.atSeconds === undefined
                ? {}
                : { atSeconds: toolCall.arguments.atSeconds }),
            },
          };
        },
      };
      const events = await drain(
        new Orchestrator(provider, { executor }).streamAgent(input, opts()),
      );

      // Not one instant refusal among them.
      for (const gather of gathers) {
        expect(
          events.filter((e) => e.type === 'tool_call' && e.id === gather.id).at(-1),
        ).toMatchObject({ status: 'completed' });
      }
      expect(events.filter((e) => e.type === 'tool_call' && e.id === 'p1').at(-1)).toMatchObject({
        status: 'completed',
      });

      // Each gather sees the state its predecessors produced: five distinct
      // assets in the bin, and only the placed one on the timeline.
      const added = events
        .filter((e) => e.type === 'diff')
        .flatMap((e) => (e.type === 'diff' ? (e.edit.patch.operations as AnyOperation[]) : []));
      const assetIds = added
        .filter((op) => op.type === 'add_asset')
        .map((op) => (op as { asset: { id: string } }).asset.id);
      expect(new Set(assetIds).size).toBe(5);
      expect(added.filter((op) => op.type === 'add_clip')).toHaveLength(1);
    });

    // A refusal the model cannot act on is how the captured run stalled: it was
    // told what was wrong and never where to go instead. Since ADR 0169 reached
    // `add_stock`, an occupied span is LIFTED where the clip can hide what it covers;
    // this fixture's stock asset is unmeasured, which is one of the cases that cannot be,
    // and the refusal has to name a move all the same.
    it('tells the model what to do instead when it refuses a placement', async () => {
      const events = await drain(
        new Orchestrator(stockProvider(), {
          executor: hostRun({ asset: stockAsset, atSeconds: 2 }),
        }).streamAgent(input, opts()),
      );
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 's1');
      const summary = result?.type === 'tool_result' ? result.summary : '';
      expect(summary).toMatch(/would sit on top of clip_a/);
      expect(summary).toMatch(/has not been measured/);
      // Two moves it can actually make, named.
      expect(summary).toMatch(/split at 2s and 6s/);
      expect(summary).toMatch(/once the engine has measured it/);
      expect(summary).not.toMatch(/pick an empty stretch/);
    });

    it('fails closed when the host returns no usable asset — never "added" on an unchanged timeline', async () => {
      const events = await drain(
        new Orchestrator(stockProvider(), { executor: hostRun(undefined) }).streamAgent(
          input,
          opts(),
        ),
      );
      const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 's1').at(-1);
      expect(terminal).toMatchObject({ status: 'failed' });
      expect(events.some((e) => e.type === 'diff')).toBe(false);
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 's1');
      expect(result?.type === 'tool_result' ? result.summary : '').toMatch(/nothing was placed/);
    });

    it('answers a re-add plainly instead of leaking a duplicate_asset validator message', async () => {
      // Stock asset ids are deterministic, so adding the same clip twice hits
      // `duplicate_asset` — whose text ("Asset id already exists: stock_pexels_px_1")
      // reads to the model as a bug rather than as an answer.
      const withStock = makeProject({
        assets: [
          { id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 30 },
          { ...stockAsset },
        ],
      });
      const events = await drain(
        new Orchestrator(stockProvider(), {
          executor: hostRun({ asset: stockAsset, atSeconds: 12 }),
        }).streamAgent({ project: withStock, userPrompt: 'add b-roll' }, opts()),
      );
      expect(events.some((e) => e.type === 'diff')).toBe(false);
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 's1');
      const summary = result?.type === 'tool_result' ? result.summary : '';
      expect(summary).toMatch(/already in your media bin/);
      expect(summary).not.toMatch(/Asset id already/);
      // "Place it from the bin" is a human's instruction; the caller here needs the tool
      // name and the asset id, exactly as this path's own success note gives them.
      expect(summary).not.toMatch(/Place it from the bin/);
      expect(summary).toContain('add_clip');
      expect(summary).toContain('stock_pexels_px_1');
    });

    it('fails closed when the span filled up between the host check and the placement', async () => {
      const events = await drain(
        new Orchestrator(stockProvider(), {
          // The host allowed 12s; the payload asks for 2s, which the fixture's
          // picture already occupies. The orchestrator is the second check.
          executor: hostRun({ asset: stockAsset, atSeconds: 2 }),
        }).streamAgent(input, opts()),
      );
      const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 's1').at(-1);
      expect(terminal).toMatchObject({ status: 'failed' });
      expect(events.some((e) => e.type === 'diff')).toBe(false);
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 's1');
      expect(result?.type === 'tool_result' ? result.summary : '').toMatch(
        /would sit on top of clip_a/,
      );
    });
  });

  describe('add_music (host-backed mutation)', () => {
    const musicCall = {
      id: 'm1',
      name: 'add_music',
      arguments: { remoteId: 'ov_1', atSeconds: 0 },
    };
    const musicAsset = {
      id: 'music_openverse_ov_1',
      path: 'media/music/ov_1.mp3',
      kind: 'audio' as const,
      durationSeconds: 90,
      source: {
        provider: 'openverse',
        remoteId: 'ov_1',
        license: 'CC0',
        attributionRequired: false,
        fetchedAt: '2026-09-02T00:00:00.000Z',
      },
    };
    const musicProvider = () =>
      new ScriptedProvider([
        { text: 'scoring it', toolCalls: [musicCall] },
        { text: 'done', toolCalls: [] },
      ]);
    const hostRun = (data: unknown) => ({
      run: async (): Promise<HostToolOutcome> => ({
        status: 'completed' as const,
        summary: 'Downloaded "media/music/ov_1.mp3".',
        ...(data === undefined ? {} : { data }),
      }),
    });

    it('answers a re-add by naming the tool that places it, not the media bin', async () => {
      // Captured run `369e8c82`: the refusal was the Sounds panel's sentence ("Place it
      // from the bin"), which names no tool and no id. The model has no bin to click, so
      // it gave up on the call. The result must be an instruction it can execute.
      const withMusic = makeProject({
        assets: [
          { id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 30 },
          { ...musicAsset },
        ],
      });
      const events = await drain(
        new Orchestrator(musicProvider(), {
          executor: hostRun({ asset: musicAsset, atSeconds: 0 }),
        }).streamAgent({ project: withMusic, userPrompt: 'add music' }, opts()),
      );
      expect(events.some((e) => e.type === 'diff')).toBe(false);
      const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'm1');
      const summary = result?.type === 'tool_result' ? result.summary : '';
      expect(summary).toMatch(/already in your media bin/);
      // The deterministic-id validator message stays out of the model's way...
      expect(summary).not.toMatch(/Asset id already/);
      // ...and the dead-end instruction is gone, replaced by a tool and the id it needs.
      expect(summary).not.toMatch(/Place it from the bin/);
      expect(summary).toContain('add_clip');
      expect(summary).toContain('music_openverse_ov_1');
    });
  });

  it('settles an in-flight tool as `cancelled` on Stop — never a checkmark', async () => {
    const controller = new AbortController();
    const provider = new ScriptedProvider([{ text: 'analyzing', toolCalls: [analyzeCall] }]);
    const executor = {
      run: async (_call: unknown, _ctx: unknown, signal?: AbortSignal) => {
        // Simulate the user hitting Stop while the analysis runs.
        controller.abort();
        if (signal?.aborted) {
          const error = new Error('aborted');
          error.name = 'AbortError';
          throw error;
        }
        return { status: 'completed' as const, summary: 'never' };
      },
    };
    const events = await drain(
      new Orchestrator(provider, { executor }).streamAgent(input, opts(controller.signal)),
    );
    const toolEvents = events.filter((e) => e.type === 'tool_call' && e.id === 'a1');
    expect(toolEvents.map((e) => (e.type === 'tool_call' ? e.status : ''))).toEqual([
      'running',
      'cancelled',
    ]);
    // The cancelled tool card + terminal status carry the interruption; an unplanned run
    // emits no pinned checklist (the "Stopped by user" step status is a reducer concern).
    expect(events.some((e) => e.type === 'plan')).toBe(false);
    expect(reduceEvents(events).status).toBe('cancelled');
  });

  it('fails an analysis call honestly when no executor is configured', async () => {
    const provider = new ScriptedProvider([
      { text: 'analyzing', toolCalls: [analyzeCall] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const terminal = events.filter((e) => e.type === 'tool_call' && e.id === 'a1').at(-1);
    expect(terminal).toMatchObject({ status: 'failed' });
    const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'a1');
    expect(result?.type === 'tool_result' ? result.summary : '').toMatch(
      /no analysis engine is connected/,
    );
  });
});

/**
 * C1 (plan/ORCHESTRATOR-GAP-CLOSURE.md) — the agent loop's terminal `usage` event.
 * Before this, `streamAgent` never emitted `usage` at all, so the sidebar's cost chip
 * and running session total were silently incomplete for the dominant run type.
 */
describe('streamAgent usage (C1)', () => {
  const usageOf = (events: AiEvent[]): { tokens: number; usd: number } | undefined =>
    events.find((e) => e.type === 'usage') as { tokens: number; usd: number } | undefined;

  it('emits exactly one terminal usage event with a zero cost when no call reports usage', async () => {
    const events = await drain(new Orchestrator(new MockProvider()).streamAgent(input, opts()));
    const usageEvents = events.filter((e) => e.type === 'usage');
    expect(usageEvents).toHaveLength(1);
    expect(usageEvents[0]).toMatchObject({ tokens: 0, usd: 0 });
    // Alongside the terminal diff: after it, and still before the terminal status.
    const diffIdx = events.findIndex((e) => e.type === 'diff');
    const usageIdx = events.findIndex((e) => e.type === 'usage');
    expect(usageIdx).toBeGreaterThan(diffIdx);
    expect(usageIdx).toBeLessThan(events.length - 1);
  });

  it("sums every turn's real reported usage into the terminal usage event", async () => {
    const provider = new ScriptedProvider(
      [
        {
          text: 'edit',
          toolCalls: [deleteRange('a', 0, 3)],
          usage: { inputTokens: 100, outputTokens: 20 },
        },
        { text: 'done', usage: { inputTokens: 30, outputTokens: 10 } },
      ],
      { name: 'anthropic', modelId: 'claude-opus-5' },
    );
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const usage = usageOf(events);
    // (100 + 20) + (30 + 10): the two turns the run made, and nothing else.
    expect(usage?.tokens).toBe(160);
    expect(usage?.usd).toBeGreaterThan(0);
  });

  it("defaults a missing side of a turn's partial usage to 0 (complete()-drain fallback)", async () => {
    // FakeProvider has no stream() → exercises providerChunks()'s complete()-drain
    // fallback, which must now forward `response.usage` as a chunk too (C1).
    const provider = new FakeProvider({ text: 'done', usage: { inputTokens: 40 } });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const usage = usageOf(events);
    expect(usage?.tokens).toBe(40);
  });

  it('defaults the OTHER missing side (outputTokens only) of a partial usage to 0', async () => {
    const provider = new FakeProvider({ text: 'done', usage: { outputTokens: 9 } });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const usage = usageOf(events);
    expect(usage?.tokens).toBe(9);
  });

  it('carries usage already reported before an abort mid-stream into the settled turn', async () => {
    const controller = new AbortController();
    class AbortAfterUsageProvider implements AiProvider {
      public readonly name = 'mock' as const;
      public async complete(): Promise<AiResponse> {
        return { text: '' };
      }
      public async *stream(): AsyncIterable<ProviderChunk> {
        yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 1 } };
        controller.abort();
        yield { type: 'text-delta', text: 'never reached' };
      }
    }
    const events = await drain(
      new Orchestrator(new AbortAfterUsageProvider()).streamAgent(input, {
        ...opts(),
        signal: controller.signal,
      }),
    );
    // The run settles (aborted) without throwing; the usage seen before the abort
    // still folds into the terminal usage event rather than vanishing.
    const usage = usageOf(events);
    expect(usage?.tokens).toBe(6);
  });

  /** A provider whose one call streams `chunks`, then throws `error` if there is one. */
  class ChunkProvider implements AiProvider {
    public readonly name = 'mock' as const;
    public constructor(
      private readonly chunks: readonly (ProviderChunk | (() => void))[],
      private readonly error?: Error,
    ) {}
    public async complete(): Promise<AiResponse> {
      return { text: '' };
    }
    public async *stream(): AsyncIterable<ProviderChunk> {
      for (const chunk of this.chunks) {
        if (typeof chunk === 'function') chunk();
        else yield chunk;
      }
      if (this.error) throw this.error;
    }
  }
  const failedAttempt = { inputTokens: 700, outputTokens: 0 };
  const answer = { inputTokens: 900, outputTokens: 11 };

  it('bills a failed attempt to the run but keeps it out of the context size of the call', async () => {
    const events = await drain(
      new Orchestrator(
        new ChunkProvider([
          { type: 'usage', usage: failedAttempt },
          { type: 'text-delta', text: 'done' },
          { type: 'usage', usage: answer },
          { type: 'done', text: 'done' },
        ]),
      ).streamAgent(input, opts()),
    );
    expect(usageOf(events)).toMatchObject({ tokens: 700 + 911, modelCalls: 1 });
    const settled = events.filter((e) => e.type === 'context_usage' && !e.estimated);
    expect(settled.map((e) => (e as { usedTokens: number }).usedTokens)).toEqual([900]);
  });

  it('bills a stopped call, whose usage is reported after the stop', async () => {
    const controller = new AbortController();
    const events = await drain(
      new Orchestrator(
        new ChunkProvider([
          { type: 'text-delta', text: 'Let me' },
          () => controller.abort(),
          { type: 'usage', usage: answer },
        ]),
      ).streamAgent(input, { ...opts(), signal: controller.signal }),
    );
    expect(usageOf(events)?.tokens).toBe(911);
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
  });

  it('bills a call no attempt of which answered, and counts it as a call', async () => {
    const events = await drain(
      new Orchestrator(
        new ChunkProvider(
          [
            { type: 'usage', usage: failedAttempt },
            { type: 'usage', usage: failedAttempt },
          ],
          new Error('network exploded'),
        ),
      ).streamAgent(input, opts()),
    );
    expect(usageOf(events)).toMatchObject({ tokens: 1_400, modelCalls: 1 });
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('settles with the usage accrued before a mid-run throw', async () => {
    class UsageThenThrowProvider implements AiProvider {
      public readonly name = 'mock' as const;
      private index = 0;
      public async complete(): Promise<AiResponse> {
        this.index += 1;
        if (this.index === 1) {
          return {
            text: 'edit',
            toolCalls: [deleteRange('a', 0, 3)],
            usage: { inputTokens: 50, outputTokens: 5 },
          };
        }
        throw new Error('network exploded');
      }
    }
    const events = await drain(
      new Orchestrator(new UsageThenThrowProvider()).streamAgent(input, opts()),
    );
    const usage = usageOf(events);
    expect(usage?.tokens).toBe(55);
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });
});

/**
 * C2 (plan/ORCHESTRATOR-GAP-CLOSURE.md) — the specific `RunStatus` values the sidebar
 * already renders labels for (`generating`/`running_tool`/`reading`/`searching`) but
 * the orchestrator never emitted.
 */
describe('streamAgent status richness (C2)', () => {
  const statusesOf = (events: AiEvent[]): string[] =>
    events.filter((e) => e.type === 'status').map((e) => (e as { status: string }).status);

  it('emits "generating" while a turn\'s assistant text streams, before its tool calls are known', async () => {
    const provider = new FakeProvider({ text: 'edit', toolCalls: [editCall] });
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(statusesOf(events)).toContain('generating');
    const generatingIdx = events.findIndex((e) => e.type === 'status' && e.status === 'generating');
    // `generating` precedes the turn's first tool_call — the assistant text streams before
    // its tool calls are known (an unplanned run has no plan event to order against).
    const toolIdx = events.findIndex((e) => e.type === 'tool_call');
    expect(generatingIdx).toBeGreaterThanOrEqual(0);
    expect(generatingIdx).toBeLessThan(toolIdx);
  });

  it('emits "running_tool" right before executing a turn with a mutating tool call', async () => {
    const provider = new FakeProvider({ text: 'edit', toolCalls: [editCall] });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    expect(statusesOf(events)).toContain('running_tool');
    const runningToolIdx = events.findIndex(
      (e) => e.type === 'status' && e.status === 'running_tool',
    );
    const toolCallIdx = events.findIndex((e) => e.type === 'tool_call');
    expect(runningToolIdx).toBeLessThan(toolCallIdx);
  });

  it('emits "reading" for a turn whose tool calls are all plain reads', async () => {
    const provider = new FakeProvider({
      text: '',
      toolCalls: [{ id: 'r', name: 'get_timeline', arguments: {} }],
    });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    const statuses = statusesOf(events);
    expect(statuses).toContain('reading');
    expect(statuses).not.toContain('searching');
    expect(statuses).not.toContain('running_tool');
  });

  it('emits "searching" for a turn whose tool calls are ffmpeg-backed analysis', async () => {
    const provider = new FakeProvider({
      text: '',
      toolCalls: [{ id: 'a1', name: 'analyze_silence', arguments: { assetId: 'asset_1' } }],
    });
    const executor = { run: async () => ({ status: 'completed' as const, summary: 'ok' }) };
    const events = await drain(
      new Orchestrator(provider, { executor }).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    const statuses = statusesOf(events);
    expect(statuses).toContain('searching');
    expect(statuses).not.toContain('reading');
    expect(statuses).not.toContain('running_tool');
  });

  it('falls back to "running_tool" for an unknown tool name (never guesses reading/searching)', async () => {
    const provider = new FakeProvider({
      text: '',
      toolCalls: [{ id: 'u', name: 'no_such_tool', arguments: {} }],
    });
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 1 }),
    );
    expect(statusesOf(events)).toContain('running_tool');
  });

  it('emits no run-status transitions for a turn the model ends with no tool calls', async () => {
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'all done' })).streamAgent(input, opts()),
    );
    // Still generating (the text streamed), but never a tool-execution status — there
    // was nothing to execute.
    const statuses = statusesOf(events);
    expect(statuses).toContain('generating');
    expect(statuses).not.toContain('running_tool');
    expect(statuses).not.toContain('reading');
    expect(statuses).not.toContain('searching');
  });
});

/**
 * E1 (plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md) — concurrent read/analysis batches.
 * The invariant under test: concurrency changes WALL CLOCK only. The observable event
 * stream, notes, and stop-on-cancel point of a concurrent batch are byte-identical to
 * serial execution of the same calls with the same outcomes.
 */
describe('streamAgent concurrent read batches (E1)', () => {
  const silence = (id: string, assetId: string) => ({
    id,
    name: 'analyze_silence',
    arguments: { assetId },
  });
  /** Compact per-call event trace: running/settled transitions + results, in order. */
  const trace = (events: AiEvent[]): string[] =>
    events
      .filter((e) => e.type === 'tool_call' || e.type === 'tool_result')
      .map((e) => (e.type === 'tool_call' ? `${e.id}:${e.status}` : `result:${e.toolCallId}`));

  it('a concurrent batch yields the same event sequence as serial execution (golden order)', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'reading',
        toolCalls: [
          { id: 'r1', name: 'get_timeline', arguments: {} },
          { id: 'r2', name: 'get_selected_range', arguments: {} },
          silence('a1', 'asset_1'),
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const executor = {
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { status: 'completed' as const, summary: 'Found 1 silent range', data: {} };
      },
    };
    const events = await drain(new Orchestrator(provider, { executor }).streamAgent(input, opts()));
    // Exactly today's serial order: each call's full lifecycle, in original call order.
    expect(trace(events)).toEqual([
      'r1:running',
      'r1:completed',
      'result:r1',
      'r2:running',
      'r2:completed',
      'result:r2',
      'a1:running',
      'a1:completed',
      'result:a1',
    ]);
    // Every call in the batch is read/analysis-only, then the model finishes (ADR 0199).
    expect(reduceEvents(events).status).toBe('completed');
  });

  it('actually overlaps sidecar round-trips inside a safe batch (bounded pool)', async () => {
    const provider = new ScriptedProvider([
      { text: 'analyzing', toolCalls: [silence('a1', 'asset_1'), silence('a2', 'asset_2')] },
      { text: 'done', toolCalls: [] },
    ]);
    let active = 0;
    let maxActive = 0;
    const executor = {
      run: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return { status: 'completed' as const, summary: 'ok', data: {} };
      },
    };
    const events = await drain(
      new Orchestrator(provider, { executor }).streamAgent(withAssets(input, 'asset_2'), opts()),
    );
    // Both engine round-trips were in flight at once — the latency win exists…
    expect(maxActive).toBe(2);
    // …while the observable order stayed serial.
    expect(trace(events)).toEqual([
      'a1:running',
      'a1:completed',
      'result:a1',
      'a2:running',
      'a2:completed',
      'result:a2',
    ]);
  });

  it('a mutation splits the batch: reads run together, the mutation stays strictly serial after them', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'read then edit',
        toolCalls: [
          { id: 'r1', name: 'get_timeline', arguments: {} },
          { id: 'r2', name: 'get_selected_range', arguments: {} },
          { id: 'm1', name: 'delete_range', arguments: { trackId: 'video_1', start: 0, end: 3 } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(trace(events)).toEqual([
      'r1:running',
      'r1:completed',
      'result:r1',
      'r2:running',
      'r2:completed',
      'result:r2',
      'm1:running',
      'm1:completed',
      'result:m1',
    ]);
    // The mutation still landed as a validated per-turn diff.
    expect(events.some((e) => e.type === 'diff')).toBe(true);
    expect(reduceEvents(events).status).toBe('completed');
  });

  it('duplicate reads split into successive batches so the repeat is memo-served, not re-run', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'double read',
        toolCalls: [
          { id: 'r1', name: 'get_timeline', arguments: {} },
          { id: 'r2', name: 'get_timeline', arguments: {} },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const second = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'r2');
    // The memo answered the repeat — same summary contract as the serial loop.
    expect(trace(events)).toEqual([
      'r1:running',
      'r1:completed',
      'result:r1',
      'r2:running',
      'r2:completed',
      'result:r2',
    ]);
    expect(second).toBeDefined();
  });

  it('a re-read at a NEW window returns that window’s real data, not the memo’s', async () => {
    // The memo/novelty split (R1): novelty keys drop window args so a window-hopping
    // re-read earns no progress credit, but the MEMO must stay keyed on exact arguments.
    // Sharing one coarse key would answer {start:0.5} with the words from {start:0} —
    // silently wrong data, which is never an acceptable price for loop protection.
    const provider = new ScriptedProvider([
      {
        text: 'read two windows',
        toolCalls: [
          { id: 'w1', name: 'get_transcript', arguments: { start: 0, end: 0.5 } },
          { id: 'w2', name: 'get_transcript', arguments: { start: 0.5, end: 1 } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const words = (id: string) => {
      const e = events.find((ev) => ev.type === 'tool_result' && ev.toolCallId === id);
      return JSON.stringify(e?.type === 'tool_result' ? e.result : undefined);
    };
    expect(words('w1')).toContain('hello');
    expect(words('w1')).not.toContain('world');
    // The second window is genuinely different data — proof it was not memo-served.
    expect(words('w2')).toContain('world');
    expect(words('w2')).not.toContain('hello');
  });

  it('mid-batch Stop settles the first cancelled call and skips the rest — never a checkmark', async () => {
    const controller = new AbortController();
    const provider = new ScriptedProvider([
      { text: 'analyzing', toolCalls: [silence('a1', 'asset_1'), silence('a2', 'asset_2')] },
    ]);
    const executor = {
      run: async (_call: unknown, _ctx: unknown, signal?: AbortSignal) => {
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (signal?.aborted) {
          const error = new Error('aborted');
          error.name = 'AbortError';
          throw error;
        }
        return { status: 'completed' as const, summary: 'never' };
      },
    };
    const events = await drain(
      new Orchestrator(provider, { executor }).streamAgent(input, opts(controller.signal)),
    );
    // First call folds as cancelled; every later call in the batch is skipped entirely
    // (exactly what serial execution does after a cancelled call).
    expect(trace(events)).toEqual(['a1:running', 'a1:cancelled', 'result:a1']);
    expect(reduceEvents(events).status).toBe('cancelled');
  });
});

/**
 * E3 (plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md) — prompt-prefix cache stability.
 * The invariant: within one run, everything before the turn-varying suffix (the briefing +
 * steering) only grows turn to turn, and the repair pass reproduces the same
 * prefix — so a provider's prompt cache keeps hitting instead of silently missing.
 */
describe('streamAgent prompt-prefix stability (E3)', () => {
  /**
   * The run-stable head is now its OWN message — the contract + committed plan — sitting between the system prefix and the run history, and
   * flagged `cacheBoundary` so the Anthropic provider can put a cache breakpoint at its
   * end. It used to be a string prefix of the trailing message, which placed it AFTER
   * `buildContext`'s project block; that block re-renders from the mutating working copy,
   * so every applied patch invalidated the prefix ahead of the head and re-billed all of
   * it, pinned playbooks included.
   *
   * Asserting on a whole message rather than a substring is also why this helper no
   * longer needs to guess where the head ends by scanning for the first varying block.
   */
  const headMessageOf = (messages: readonly AiMessage[]): AiMessage => {
    const head = messages.find((message) => message.cacheBoundary === true);
    expect(head, 'a message must carry the cache breakpoint').toBeDefined();
    return head!;
  };

  it('a second turn adds its history after a byte-identical prefix', async () => {
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const [turn1, turn2] = provider.requests;
    // What the run said and what its read returned, and nothing else.
    expect(turn2!.messages.length).toBe(turn1!.messages.length + 2);
    expect(turn2!.messages.at(-2)!.historyBoundary).toBe(true);
    // Every message before the trailing (turn-varying) one is byte-identical. Only the mark of
    // where the history ends moves.
    for (let i = 0; i < turn1!.messages.length - 1; i += 1) {
      const { historyBoundary: _then, ...before } = turn1!.messages[i]!;
      const { historyBoundary: _now, ...after } = turn2!.messages[i]!;
      expect(after).toEqual(before);
    }
    expect(headMessageOf(turn2!.messages)).toEqual(headMessageOf(turn1!.messages));
    // The serialized tool block is byte-identical across turns (E3.3).
    expect(JSON.stringify(turn2!.tools)).toBe(JSON.stringify(turn1!.tools));
  });

  it('a steered turn keeps the stable head intact — steering lands after it, never inside', async () => {
    const steering = createSteeringQueue();
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    const orchestrator = new Orchestrator(provider);
    const stream = orchestrator.streamAgent(input, opts(), {}, { steering });
    // Queued before draining → folded into the FIRST turn boundary (turn 1).
    steering.push('keep the intro');
    await drain(stream);
    const [turn1, turn2] = provider.requests;
    // Turn 2 is un-steered. The steered turn must carry the byte-identical head message —
    // the guidance rides in the varying tail, never inside the cached prefix.
    expect(headMessageOf(turn1!.messages)).toEqual(headMessageOf(turn2!.messages));
    expect(headMessageOf(turn1!.messages).content).not.toContain('keep the intro');
    expect(turn1!.messages.at(-1)!.content).toContain('keep the intro');
  });

  it.each(['streaming', 'legacy'] as const)(
    'loading a playbook changes no byte that came before it (%s loop)',
    async (loop) => {
      const body = 'Caption playbook body.';
      const withSkills: ContextInput = {
        ...input,
        skills: [{ name: 'captions', description: 'caption craft', tools: [], body }],
      };
      const provider = new ScriptedProvider([
        { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
        {
          text: 'load',
          toolCalls: [{ id: 's1', name: 'load_skill', arguments: { name: 'captions' } }],
        },
        { text: 'cut', toolCalls: [deleteRange('a', 0, 1)] },
        { text: 'done', toolCalls: [] },
      ]);
      const orchestrator = new Orchestrator(provider);
      if (loop === 'streaming') await drain(orchestrator.streamAgent(withSkills, opts()));
      else await orchestrator.agent(withSkills);
      const [, before, after, later] = provider.requests;
      expect(headMessageOf(after!.messages)).toEqual(headMessageOf(before!.messages));
      const contents = (request: AiCompletionRequest): string[] =>
        request.messages.slice(0, -1).map((m) => m.content);
      expect(contents(after!).slice(0, contents(before!).length)).toEqual(contents(before!));
      expect(contents(later!).slice(0, contents(after!).length)).toEqual(contents(after!));
      // In the history, once, ahead of the note that points up at it.
      const holding = contents(after!).findIndex((content) => content.includes(body));
      expect(holding).toBeGreaterThan(after!.messages.findIndex((m) => m.cacheBoundary === true));
      expect(contents(after!)[holding + 1]).toContain('its full playbook is above');
      expect(contents(later!).filter((content) => content.includes(body))).toHaveLength(1);
    },
  );

  it("regression: the editor's request is billed once per run, not once per turn", async () => {
    // `assembleContext`'s own comment said the request was cacheable prefix; the code put
    // it in the volatile half, below the boundary. A run carrying a long brief therefore
    // re-sent the whole thing uncached on every model call — run `f1d5285e` paid for a
    // 2,672-token spec on all four of its turns, which is the "why is my prompt on every
    // request" the context manifest kept showing and nothing explained.
    const brief = 'Build a 50-clip beat-synced nature montage in 9:16 at 30fps.';
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 3)] },
      { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent({ ...input, userPrompt: brief }, opts()));
    const [turn1, turn2] = provider.requests;
    // The request rides above the cache boundary…
    const cached = (m: readonly AiMessage[]): string =>
      m
        .slice(0, -1)
        .map((x) => x.content)
        .join('\n');
    expect(cached(turn1!.messages)).toContain(brief);
    // …and stays out of the tail that is re-billed every turn.
    expect(turn1!.messages.at(-1)!.content).not.toContain(brief);
    // An applied edit between the turns must not have moved it back down.
    expect(turn2!.messages.at(-1)!.content).not.toContain(brief);
    expect(cached(turn2!.messages)).toContain(brief);
  });

  it('keeps the WHOLE cacheable prefix byte-identical across applied edits', async () => {
    // The gap the head-only assertions left open. A provider caches a byte-identical
    // PREFIX, so what matters is every message up to and including the breakpoint — not the
    // breakpoint message alone. `renderStateBlock` (timeline duration, resolution, per-track
    // clip counts, revision) led that prefix at byte zero, so an applied edit changed
    // position 0 and voided all of it: the transcript slice, the memory tiers, the session
    // context, the references, the skills manifest and the editor's own brief were re-billed
    // at full price every turn. A captured run reported `cachedInputTokens: 0`.
    const provider = new ScriptedProvider([
      { text: 'cut', toolCalls: [deleteRange('a', 0, 1)] },
      { text: 'cut again', toolCalls: [deleteRange('b', 2, 3)] },
      { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 5 }));
    expect(provider.requests.length).toBeGreaterThan(2);
    /** Everything a provider would cache: through the message carrying the breakpoint. */
    const cacheablePrefix = (messages: readonly AiMessage[]): string => {
      const boundary = messages.findIndex((m) => m.cacheBoundary === true);
      expect(boundary, 'a turn must carry exactly one cache breakpoint').toBeGreaterThan(-1);
      return messages
        .slice(0, boundary + 1)
        .map((m) => m.content)
        .join('\n');
    };
    const first = cacheablePrefix(provider.requests[0]!.messages);
    for (const request of provider.requests.slice(1)) {
      expect(cacheablePrefix(request.messages)).toBe(first);
    }
    // …and the STATE block really is the thing that moved: it now rides the turn-varying
    // tail, where a rewrite costs its own ~40-60 tokens instead of the whole prefix.
    const STATE_BLOCK_HEAD = 'STATE\nproject';
    expect(first).not.toContain(STATE_BLOCK_HEAD);
    expect(provider.requests.at(-1)!.messages.at(-1)!.content).toContain(STATE_BLOCK_HEAD);
  });

  const PROJECT_COPY = /^(?:This run so far[^\n]*\n\n)?The project /;
  const historyOf = (messages: readonly AiMessage[]): readonly string[] =>
    messages
      .slice(messages.findIndex((m) => m.cacheBoundary === true) + 1, -1)
      .map((m) => m.content);

  it.each(['streaming', 'legacy'] as const)(
    'sends the project once, then nothing for a step that changed nothing (%s loop)',
    async (loop) => {
      const provider = new ScriptedProvider([
        { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
        { text: 'cut', toolCalls: [deleteRange('a', 0, 1)] },
        { text: 'done', toolCalls: [] },
      ]);
      const orchestrator = new Orchestrator(provider);
      if (loop === 'streaming') await drain(orchestrator.streamAgent(input, opts()));
      else await orchestrator.agent(input);
      const [first, unchanged, edited] = provider.requests.map((r) => r.messages);
      const before = first!.at(-1)!.content;
      expect(before).toContain('No actions taken yet.');
      expect(before).toContain('the last full copy of it above');
      expect(before).not.toMatch(/tracks: \[|Timeline \(layers|Media bin/);
      expect(historyOf(first!)).toHaveLength(1);
      expect(historyOf(first!)[0]).toMatch(PROJECT_COPY);
      expect(historyOf(first!)[0]).toContain('Media bin');
      expect(first!.at(-2)!.historyBoundary).toBe(true);

      expect(unchanged!.at(-1)!.content).not.toContain('No actions taken yet.');
      expect(historyOf(unchanged!).filter((text) => PROJECT_COPY.test(text))).toHaveLength(1);

      // The edit is told after the step that made it, and is the end of what is cached.
      expect(historyOf(edited!).slice(0, historyOf(unchanged!).length)).toEqual(
        historyOf(unchanged!),
      );
      expect(historyOf(edited!).at(-1)).toMatch(
        /^(?:The|What changed in the) project after step 2/,
      );
      expect(edited!.at(-2)!.historyBoundary).toBe(true);
    },
  );

  it('sends no copy of the project when it was dropped for room, and says it is missing', async () => {
    const roomFor = (contextWindow: number): ContextInput => ({
      ...input,
      budget: { contextWindow, maxOutputTokens: 10, headroom: 0 },
    });
    const provider = new ScriptedProvider([{ text: 'done', toolCalls: [] }]);
    const events = await drain(new Orchestrator(provider).streamAgent(roomFor(500), opts()));
    const { messages } = provider.requests[0]!;
    expect(messages.at(-1)!.content).toContain('- the timeline arrangement');
    expect(messages.at(-1)!.content).not.toContain('full copy');
    expect(historyOf(messages)).toEqual([]);
    const usage = events.find((e) => e.type === 'context_usage');
    const rows = usage?.type === 'context_usage' ? usage.manifest.sections : [];
    expect(rows.find((row) => row.label === 'timeline summary')?.included).toBe(false);
    expect(rows.some((row) => row.label.startsWith('project state'))).toBe(false);
  });

  it('keeps the mutating project snapshot out of the cached head', async () => {
    // The regression that made the head worthless: an applied patch re-renders the
    // timeline summary, and that block used to sit BEFORE the head in the prompt.
    const provider = new ScriptedProvider([
      { text: 'edit', toolCalls: [deleteRange('a', 0, 3)] },
      { text: 'read', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const [turn1, turn2] = provider.requests;
    // The timeline changed between the turns…
    expect(turn2!.messages.at(-1)!.content).not.toBe(turn1!.messages.at(-1)!.content);
    // …and the cached head did not.
    expect(headMessageOf(turn2!.messages)).toEqual(headMessageOf(turn1!.messages));
    expect(headMessageOf(turn1!.messages).content).not.toContain('Timeline (layers');
  });
});

/**
 * E2 (plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md) — micro-compaction integration.
 * A long, read-heavy run crosses the log-size threshold: old analysis payloads are
 * cleared in place in the run history (the call-history prefixes survive), a
 * repeat call is still served from the run memo, and the run converges normally.
 */
/**
 * GAP-002 — the host's verdict, told back to the run that proposed the patch.
 *
 * The orchestrator recorded an operation as `succeeded` on the strength of its own
 * validation against its own working copy. On desktop that is not the last word, and when
 * the host refused a patch it stamped the verdict onto the outgoing event for the UI and
 * told the run nothing. A captured run's ledger read `succeeded`, `projectRevisionAfter: 1`
 * against a project still at revision 0 with an empty media bin.
 */
describe('streamAgent host commit verdict', () => {
  const trim = {
    id: 'e1',
    name: 'trim_clip',
    arguments: { clipId: 'clip_a', start: 1, end: 4 },
  };
  const editProvider = () =>
    new ScriptedProvider([
      { text: 'trimming', toolCalls: [trim] },
      { text: 'done', toolCalls: [] },
    ]);

  it('records a refused edit as a failure carrying the host’s reason, not a success', async () => {
    const ledger = new InMemoryPatchCommitLedger();
    const provider = editProvider();
    // Stand in for the host: refuse whatever patch is proposed, at the moment `beforePublish`
    // would — while the run's generator is suspended on the diff it just yielded.
    const events: AiEvent[] = [];
    for await (const event of new Orchestrator(provider).streamAgent(input, opts(), {
      commitLedger: ledger,
      maxSteps: 3,
    })) {
      if (event.type === 'diff') {
        ledger.record(event.edit.patch.patchId, {
          state: 'stale',
          reason: 'this project is not open in FramePilot',
        });
      }
      events.push(event);
    }
    // The run must tell the EDITOR the work was lost, and name the host's cause. Before this
    // the same run reported an applied edit against a project that never received one.
    // The reason has to reach the editor AND the model, or neither can act on it.
    // The reason has to reach the editor AND the model, or neither can act on it.
    expect(JSON.stringify(events)).toMatch(/this project is not open in FramePilot/);
    // The run's own working state must agree: the operation is FAILED, carrying the reason,
    // and the project revision it thinks it produced never moved. In the captured run this
    // read `succeeded` / `projectRevisionAfter: 1` against a project still at revision 0.
    const finalState = events.filter((e) => e.type === 'run_state').at(-1);
    const working = finalState?.type === 'run_state' ? finalState.working : undefined;
    expect(working?.operations.every((op) => op.status !== 'succeeded')).toBe(true);
    expect(working?.currentProjectRevision).toBe(0);
    // The one thing the old behaviour got exactly backwards: an edit the project never
    // received must never be listed as work already done.
    const fedBack = JSON.stringify(provider.requests.at(-1)?.messages ?? []);
    expect(fedBack).not.toMatch(/ALREADY APPLIED[\s\S]*Trimmed/);
  });

  it('leaves a committed edit exactly as it was — approval is not a new code path', async () => {
    const ledger = new InMemoryPatchCommitLedger();
    const provider = editProvider();
    const events: AiEvent[] = [];
    for await (const event of new Orchestrator(provider).streamAgent(input, opts(), {
      commitLedger: ledger,
      maxSteps: 3,
    })) {
      if (event.type === 'diff') {
        ledger.record(event.edit.patch.patchId, { state: 'committed', revision: 2 });
      }
      events.push(event);
    }
    expect(events.some((e) => e.type === 'diff')).toBe(true);
    const fedBack = JSON.stringify(provider.requests.at(-1)?.messages ?? []);
    expect(fedBack).not.toMatch(/Rejected —/);
  });

  it('retries a host-refused edit instead of answering “already in place”', async () => {
    // `patchIdFor` is a pure content hash of the normalized ops, so the retry of a refused
    // edit — very often the byte-identical call, because the refusal was the HOST's ("wrong
    // project open", "revision moved") and not the model's — recomputes the same id.
    // `reconcileHostVerdicts` rewound `working` and `cumulativeOps` but left that id in
    // `appliedPatchIds`, so the retry hit the no-op branch and came back "already in place"
    // with `satisfied: true` — which is excluded from the rejection path, so the cards
    // stayed green and the run reported an edit the project never received.
    const ledger = new InMemoryPatchCommitLedger();
    const provider = new ScriptedProvider([
      { text: 'trimming', toolCalls: [trim] },
      { text: 'trying again', toolCalls: [{ ...trim, id: 'e2' }] },
      { text: 'done', toolCalls: [] },
    ]);
    const diffIds: string[] = [];
    for await (const event of new Orchestrator(provider).streamAgent(input, opts(), {
      commitLedger: ledger,
      maxSteps: 4,
    })) {
      if (event.type !== 'diff') continue;
      // Refuse the first proposal; accept the retry — the sequence the fix has to make
      // reachable at all.
      ledger.record(
        event.edit.patch.patchId,
        diffIds.length === 0
          ? { state: 'stale', reason: 'this project is not open in FramePilot' }
          : { state: 'committed', revision: 2 },
      );
      diffIds.push(event.edit.patch.patchId);
    }
    // Two proposals with the SAME id: the second was really re-offered to the host.
    expect(diffIds).toHaveLength(2);
    expect(diffIds[1]).toBe(diffIds[0]);
    const fedBack = JSON.stringify(provider.requests.map((r) => r.messages));
    expect(fedBack).not.toMatch(/already in place/);
  });

  /** Runs `turns`, with the host refusing the edits named by position and accepting the rest. */
  const runAgainstHost = async (
    turns: readonly AiResponse[],
    refused: readonly number[],
    maxSteps: number,
  ): Promise<AiEvent[]> => {
    const ledger = new InMemoryPatchCommitLedger();
    const events: AiEvent[] = [];
    let proposed = 0;
    for await (const event of new Orchestrator(new ScriptedProvider(turns)).streamAgent(
      input,
      opts(),
      { commitLedger: ledger, maxSteps },
    )) {
      if (event.type === 'diff') {
        proposed += 1;
        ledger.record(
          event.edit.patch.patchId,
          refused.includes(proposed)
            ? { state: 'stale', reason: 'that file is not on this computer' }
            : { state: 'committed', revision: proposed },
        );
      }
      events.push(event);
    }
    return events;
  };
  const messagesOf = (events: readonly AiEvent[]): string =>
    events.flatMap((e) => (e.type === 'assistant_message' ? [e.text] : [])).join('\n');
  const noticesOf = (events: readonly AiEvent[]): string =>
    events
      .flatMap((e) => (e.type === 'warning' || e.type === 'notification' ? [e.text] : []))
      .join('\n');
  const quieter = {
    id: 'q1',
    name: 'adjust_audio',
    arguments: { clipId: 'clip_b', gainDb: -9 },
  };

  it('keeps the edits that landed when the host refuses a later one', async () => {
    const events = await runAgainstHost(
      [
        { text: 'trimming', toolCalls: [trim] },
        { text: 'quieter', toolCalls: [quieter] },
        { text: 'done', toolCalls: [] },
      ],
      [2],
      5,
    );
    // The receipt lists the trim that is on the timeline, and only that.
    expect(messagesOf(events)).toContain('**Applied 1 edit**');
    expect(messagesOf(events)).toMatch(/- Trimmed/);
    expect(messagesOf(events)).not.toMatch(/- Adjusted audio/);
    // The self-check runs on the edited result, and nothing says the run changed nothing.
    expect(noticesOf(events)).toContain('Deterministic self-check');
    expect(noticesOf(events)).toContain('that file is not on this computer');
    expect(noticesOf(events)).not.toMatch(/No edits were applied|without applying anything/);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('does not say earlier edits are kept when the host refused the only one', async () => {
    const events = await runAgainstHost(
      [
        { text: 'trimming', toolCalls: [trim] },
        { text: '', toolCalls: [] },
      ],
      [1],
      5,
    );
    expect(noticesOf(events)).toContain('that file is not on this computer');
    expect(noticesOf(events)).not.toContain('are kept');
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('says so, and drops it from the receipt, when the refused edit was the run’s last', async () => {
    // The step budget ends the run right after the edit, so no later turn collects the
    // verdict: the self-check does.
    const events = await runAgainstHost(
      [
        { text: 'trimming', toolCalls: [trim] },
        { text: 'quieter', toolCalls: [quieter] },
      ],
      [2],
      2,
    );
    expect(noticesOf(events)).toContain('that file is not on this computer');
    expect(messagesOf(events)).toContain('**Applied 1 edit**');
    expect(messagesOf(events)).not.toMatch(/- Adjusted audio/);
  });

  it('collects the last patch’s verdict even when the editor stops the run', async () => {
    // `reconcileHostVerdicts` ran only at a turn boundary and inside `runVerify`.
    // `cancelFinalize` (kernel/conductor.ts) goes straight to `finalize`, bypassing
    // `toVerify`, so a Stop pressed after a refused patch left its verdict uncollected and
    // the completion report told the editor about work the project never received.
    const ledger = new InMemoryPatchCommitLedger();
    const controller = new AbortController();
    const provider = new ScriptedProvider([
      { text: 'trimming', toolCalls: [trim] },
      { text: 'done', toolCalls: [] },
    ]);
    const events: AiEvent[] = [];
    for await (const event of new Orchestrator(provider).streamAgent(
      input,
      { ...opts(), signal: controller.signal },
      { commitLedger: ledger, maxSteps: 4 },
    )) {
      if (event.type === 'diff') {
        ledger.record(event.edit.patch.patchId, {
          state: 'stale',
          reason: 'this project is not open in FramePilot',
        });
        // The editor stops the run in the same breath — the exact race the backstop is for.
        controller.abort();
      }
      events.push(event);
    }
    expect(events.at(-1)).toMatchObject({ status: 'cancelled' });
    // The refusal must be SAID, on the one path that had no turn left to say it on.
    expect(JSON.stringify(events)).toMatch(/this project is not open in FramePilot/);
    // …and the receipt must not claim the edit. Before this it read "**Applied 1 edit**".
    expect(JSON.stringify(events)).not.toMatch(/\*\*Applied \d+ edits?\*\*/);
  });

  // Every surface without a host arbiter (the browser build, MCP, these tests) passes no
  // ledger, and local validation stays the last word because it is the only word.
  it('is unchanged when no host is listening', async () => {
    const provider = editProvider();
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 3 }),
    );
    expect(events.some((e) => e.type === 'diff')).toBe(true);
    expect(JSON.stringify(provider.requests.at(-1)?.messages ?? [])).not.toMatch(/Rejected —/);
  });
});

/**
 * An INTERNAL failure must not be reported as the model's bad arguments, and must not be
 * banked as permanent (P1-5).
 *
 * `runAgentCall` wrapped the whole read branch and the whole mutate branch in one catch
 * each, and both answered every throw with `Invalid arguments for "X"` plus
 * `deterministicFailure: true`. But those blocks also contain orchestrator plumbing — the
 * evidence lookup/put/invalidate, `evidencePayload`, `summarizeReadResult`, `assembleEdit`,
 * `applyProjectPatch`. A defect in any of them was therefore reported to
 * the model as a mistake in arguments that were fine, AND banked into `seenFailureKeys`, so
 * `repeatedFailureOutcome` refused the tool for the rest of the run with "Retrying it
 * cannot succeed." A transient fault of ours became permanent capability loss.
 *
 * The evidence store is spied at the PROTOTYPE, so the throw lands inside the run's own
 * internally-constructed store without any new injection point in the orchestrator.
 */
describe('streamAgent internal failures are not blamed on the model', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Every note the run fed back to the model, across all its requests, as raw text.
   * Joined rather than JSON-stringified so the assertions can quote the tool names the
   * notes actually use.
   */
  const fedBack = (provider: ScriptedProvider): string =>
    provider.requests.flatMap((r) => r.messages.map((m) => m.content)).join('\n');

  it('reports a read-plumbing fault as retryable and never banks it', async () => {
    vi.spyOn(EvidenceStore.prototype, 'put').mockImplementation(() => {
      throw new TypeError('Cannot read properties of undefined (reading "words")');
    });
    const read = (id: string): ToolCall => ({ id, name: 'get_timeline', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'reading', toolCalls: [read('r1')] },
      { text: 'reading again', toolCalls: [read('r2')] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 4 }));
    const log = fedBack(provider);
    // Not the model's arguments — they were valid, and it can do nothing about a TypeError.
    expect(log).not.toMatch(/Invalid arguments for "get_timeline"/);
    expect(log).toMatch(/"get_timeline" failed unexpectedly/);
    // And NOT banked: the second attempt is allowed to run rather than being refused with
    // "Retrying it cannot succeed."
    expect(log).not.toMatch(/Retrying it cannot succeed/);
  });

  it('reports a mutate-plumbing fault as retryable and never banks it', async () => {
    // `invalidate` runs after the ops are built and validated — squarely the plumbing half
    // of the mutate branch.
    vi.spyOn(EvidenceStore.prototype, 'invalidate').mockImplementation(() => {
      throw new TypeError('evidence index is not a function');
    });
    const cut = (id: string): ToolCall => ({
      id,
      name: 'trim_clip',
      arguments: { clipId: 'clip_a', start: 1, end: 4 },
    });
    const provider = new ScriptedProvider([
      { text: 'trimming', toolCalls: [cut('e1')] },
      { text: 'trimming again', toolCalls: [cut('e2')] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 4 }));
    const log = fedBack(provider);
    expect(log).not.toMatch(/Rejected "trim_clip": Invalid arguments/);
    expect(log).toMatch(/"trim_clip" failed unexpectedly/);
    expect(log).not.toMatch(/Retrying it cannot succeed/);
  });

  it('still banks a genuine refusal from the tool boundary itself', async () => {
    // The half that must NOT change. `get_transcript` with end <= start is refused by the
    // input contract inside `tool.read` — the model's to fix, deterministic, and worth
    // refusing on sight the second time.
    const bad = (id: string): ToolCall => ({
      id,
      name: 'get_transcript',
      arguments: { start: 5, end: 2 },
    });
    const provider = new ScriptedProvider([
      { text: 'reading', toolCalls: [bad('r1')] },
      { text: 'reading again', toolCalls: [bad('r2')] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 4 }),
    );
    expect(fedBack(provider)).toMatch(/Invalid arguments for "get_transcript"/);
    // Read off the EVENTS, not the next prompt: the run settles as soon as the repeat is
    // refused, so there is no later request to inspect. This is `repeatedFailureOutcome`.
    expect(JSON.stringify(events)).toMatch(/Refused repeat of[^,]*already failed this run/);
  });

  /**
   * P2-9. A name the registry has never heard of is the most deterministic failure a run
   * can have, and it was the one failure the bank never saw: the refusal returned neither
   * `data` nor `deterministicFailure`, so `deterministicFailureKey` produced no key and the
   * model could invent the same non-existent tool on every turn — the exact loop the
   * unknown-tool branch was written to end.
   */
  it('banks a hallucinated tool name so it cannot be called every turn', async () => {
    const invented = (id: string): ToolCall => ({
      id,
      name: 'auto_edit_everything',
      arguments: { style: 'punchy' },
    });
    const provider = new ScriptedProvider([
      { text: 'inventing', toolCalls: [invented('x1')] },
      { text: 'inventing again', toolCalls: [invented('x2')] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 4 }),
    );
    const text = JSON.stringify(events);
    expect(text).toMatch(/Refused unknown tool/);
    // The bank saw it: the second attempt at the invented name is refused on sight
    // (`repeatedFailureOutcome`) rather than re-explained, which is what ends the loop.
    expect(text).toMatch(/Refused repeat of[^,]*already failed this run/);
  });
});

describe('streamAgent micro-compaction of old tool results (E2)', () => {
  it('clears old payloads from the fed-back log, keeps memo-served repeats, and converges', async () => {
    const silence = (id: string, assetId: string) => ({
      id,
      name: 'analyze_silence',
      arguments: { assetId },
    });
    // Big enough that each analysis note carries a ~1200-char preview (~300 tokens):
    // four of them push the log past the findings budget.
    const bulk = {
      silences: Array.from({ length: 60 }, (_, i) => ({ start: i * 2, end: i * 2 + 1.5 })),
    };
    // A model with no room to spare. The findings budget scales with measured remaining
    // capacity (05), so on a 128k window these four notes now ride whole — which is the
    // point of that change, and makes this the wrong place to prove clearing still works.
    // A 24k window with an 8k output reservation and the tool block on top leaves nothing,
    // so the budget falls to its floor and micro-compaction engages. That also makes this
    // an end-to-end test of the degradation path the budget promises for small models.
    const cramped: ContextInput = {
      ...withAssets(input, 'asset_2', 'asset_3', 'asset_4'),
      budget: { contextWindow: 24_000, maxOutputTokens: 8_192 },
    };
    const provider = new ScriptedProvider([
      { text: 't1', toolCalls: [silence('a1', 'asset_1')] },
      { text: 't2', toolCalls: [silence('a2', 'asset_2')] },
      { text: 't3', toolCalls: [silence('a3', 'asset_3')] },
      { text: 't4', toolCalls: [silence('a4', 'asset_4')] },
      { text: 't5-repeat', toolCalls: [silence('a5', 'asset_1')] }, // repeat of turn 1
      { text: 'done', toolCalls: [] },
    ]);
    const executor = {
      run: async () => ({ status: 'completed' as const, summary: 'Found silences', data: bulk }),
    };
    const events = await drain(
      new Orchestrator(provider, { executor }).streamAgent(cramped, opts(), { maxSteps: 8 }),
    );
    // The run converged normally under compaction — honestly `failed`, not `completed`:
    // every call in the run was read-only `analyze_silence`, then the model finished
    // (ADR 0199).
    expect(reduceEvents(events).status).toBe('completed');
    // By turn 5 the history outgrew its room: old results carry the cleared marker, what was
    // called stays, and the newest step keeps its result.
    const history = provider.requests[4]!.messages.slice(0, -1).map((m) => m.content);
    const turn5Log = history.join('\n');
    expect(history.at(-1)).toContain('Step 4: Found silences → ');
    expect(history.at(-1)).not.toContain('old result cleared');
    // The cleared entries name the handle their payload is still held under, rather than the
    // bare "re-read if needed" they used to carry. Every host-tool result is stored now (it
    // used to be `measure_color` alone), so the marker is an address the model can follow in
    // one call instead of an invitation to re-run engine or metered-provider work.
    expect(turn5Log).toMatch(/\[old result cleared — call recall_evidence\("ev_\d+"\)/);
    expect(turn5Log).toContain('Found silences');
    // The repeat call was answered from the run memo — no fresh engine work claimed
    // (its cleared predecessor did not break memoization), and the reducer then
    // recognizes the confirmed stall and ends the run on its own.
    const repeat = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'a5');
    expect(repeat?.type === 'tool_result' ? repeat.summary : '').toContain('(cached)');
    // The manifest of the request that compacted the history says so, and the run counts it.
    const manifests = events.flatMap((event) =>
      event.type === 'context_usage' && event.manifest ? [event.manifest] : [],
    );
    const ofStep = (n: number) => manifests.findLast((m) => m.requestId.endsWith(`:seg-${n}`));
    const compacted = [1, 2, 3, 4, 5, 6].filter((n) =>
      ofStep(n)?.compaction.removedSections.includes('run history'),
    );
    expect(compacted).toContain(5);
    expect(compacted).not.toContain(1);
    expect(ofStep(5)?.compaction.removedTokenEstimate).toBeGreaterThan(0);
    expect(summarizeRunContext(manifests).compactedRequests).toBeGreaterThanOrEqual(
      compacted.length,
    );
  });
});

// GAP-007. `recordEvidence` existed, was exported, and had no caller: every run's durable
// state carried `evidence: []` while its facts cited `[ev_1]`, so a resumed run restored
// citations that resolved to nothing and the UI's handle count was structurally zero.
describe('streamAgent evidence index', () => {
  it('indexes the handle a fact cites, so the citation resolves in durable state', async () => {
    const provider = new ScriptedProvider([
      { text: 'reading', toolCalls: [{ id: 'r1', name: 'get_timeline', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const states = events.filter((event) => event.type === 'run_state');
    const working = states.at(-1)?.type === 'run_state' ? states.at(-1)!.working : undefined;
    const handles = (working?.evidence ?? []).map((entry) => entry.id);
    expect(handles.length).toBeGreaterThan(0);
    for (const fact of working?.facts ?? []) {
      for (const cited of fact.evidenceIds) expect(handles).toContain(cited);
    }
  });
});

describe('streamAgent repeated reads keep the full surface (ADR 0199)', () => {
  it('a run that re-reads keeps every tool and lands its edit', async () => {
    // The re-read used to arm a one-turn "action recovery" that withheld every read. ADR
    // 0199 removed it: the repeat is served from the memo, the stall streak climbs, and the
    // model decides what to do next with its whole surface.
    const reads = (suffix: string) => [
      { id: `timeline-${suffix}`, name: 'get_timeline', arguments: {} },
      { id: `assets-${suffix}`, name: 'list_assets', arguments: {} },
    ];
    const provider = new ScriptedProvider([
      { text: 'gathering context', toolCalls: reads('1') },
      { text: 'fresh reads', toolCalls: reads('2') },
      {
        text: 'placing the shot now',
        toolCalls: [
          {
            id: 'place-1',
            name: 'add_clip',
            arguments: {
              trackId: 'video_1',
              assetId: 'asset_1',
              start: 10,
              end: 11,
              sourceStart: 0,
            },
          },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        { ...input, userPrompt: 'build the montage on the timeline' },
        opts(),
        { maxSteps: 6 },
      ),
    );

    const third = provider.requests[2]!;
    const names = third.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain('add_clip');
    expect(names).toContain('get_timeline');
    expect(names).toContain('list_assets');
    expect(third.messages.at(-1)!.content).not.toContain('ACTION RECOVERY');
    expect(events.some((event) => event.type === 'diff')).toBe(true);
    expect(
      events.some(
        (event) => event.type === 'notification' && event.text.includes('stopped making progress'),
      ),
    ).toBe(false);
  });

  // GAP-003. `recall_evidence` returns stored data, so it is `fromCache` by construction.
  // That made a turn spent recalling — the exact behaviour the contract asks for, and the
  // one tool a recovery turn deliberately preserves — the trigger for entering recovery.
  // Run e30c1fe9 recalled the stock ids it needed and the next turn withheld the tool
  // that could use them.
  it('does not treat a turn spent recalling as a turn that learned nothing', async () => {
    const read = (id: string) => ({ id, name: 'get_timeline', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'reading', toolCalls: [read('r1')] },
      // Recall only. Nothing here is a fresh read, and nothing here should punish the run.
      {
        text: 'recalling what I have',
        toolCalls: [{ id: 'rc1', name: 'recall_evidence', arguments: { evidenceId: 'ev_1' } }],
      },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 6 }));
    // The turn AFTER the recall still carries the full surface — no recovery lockout.
    const afterRecall = provider.requests[2]!;
    const names = afterRecall.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain('get_timeline');
    expect(afterRecall.messages.at(-1)!.content).not.toContain('ACTION RECOVERY');
  });

  // GAP-003. The cache trigger had no sentence: the surface changed, a card went red for
  // a reason the harness had chosen, and nothing said so.
  // GAP-002. The same branch served both cases with one sentence, and for a call the run
  // had never made the sentence was false. Run e30c1fe9 was told its `add_stock` was
  // "redundant — its result is already in this run"; nothing had been downloaded, and the
  // model believed it and moved on without footage.
  /**
   * Run `137d8fd0`, turn 7: fresh from `search_stock`, the model asked to `describe_footage`
   * five `stock_pexels_<id>` asset ids it had built from catalogue rows not yet downloaded.
   * The stage refusal came first and said "unavailable this turn"; the true answer — no such
   * asset, add it first — was never given, and the run described no stock footage at all.
   */
  it('refuses a withheld call for a missing asset by the asset, not by the stage', async () => {
    const read = (id: string) => ({ id, name: 'get_timeline', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [read('r1')] },
      { text: 'read again', toolCalls: [read('r2')] },
      {
        text: 'describe',
        toolCalls: [
          { id: 'd1', name: 'describe_footage', arguments: { assetId: 'stock_pexels_30597982' } },
        ],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 6 }),
    );
    const refused = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'd1');
    const summary = refused?.type === 'tool_result' ? refused.summary : '';
    expect(summary).toContain('no asset "stock_pexels_30597982"');
    expect(summary).not.toContain('held back');
    const note = JSON.stringify(provider.requests[3]?.messages ?? []);
    expect(note).toMatch(/Known asset ids: asset_1/);
    expect(note).toMatch(/add_stock/);
  });

  it('never holds a call back after a repeated read', async () => {
    const read = (id: string) => ({ id, name: 'get_timeline', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [read('r1')] },
      { text: 'read again', toolCalls: [read('r2')] },
      {
        text: 'describe',
        toolCalls: [{ id: 'd1', name: 'describe_footage', arguments: { assetId: 'asset_1' } }],
      },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 6 }),
    );
    const result = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'd1');
    const summary = result?.type === 'tool_result' ? result.summary : '';
    expect(summary).not.toContain('held back');
    expect(summary).not.toContain('acting on what has been gathered');
  });

  it('refuses the same invented asset a second time as a repeat, not a fresh refusal', async () => {
    const read = (id: string) => ({ id, name: 'get_timeline', arguments: {} });
    const bad = (id: string) => ({
      id,
      name: 'describe_footage',
      arguments: { assetId: 'stock_pexels_nope' },
    });
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [read('r1')] },
      { text: 'read again', toolCalls: [read('r2')] },
      { text: 'describe', toolCalls: [bad('d1')] },
      { text: 'describe again', toolCalls: [bad('d2')] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 8 }),
    );
    const second = events.find((e) => e.type === 'tool_result' && e.toolCallId === 'd2');
    const summary = second?.type === 'tool_result' ? second.summary : '';
    expect(summary).toMatch(/Refused repeat|already failed/i);
  });

  it('a measurement asked for after a repeated read is run, not withheld', async () => {
    const read = (id: string) => ({ id, name: 'get_timeline', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [read('r1')] },
      { text: 'read again', toolCalls: [read('r2')] },
      { text: 'analyse instead', toolCalls: [{ id: 'b1', name: 'detect_beats', arguments: {} }] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 6 }),
    );
    expect(
      events.some(
        (event) => event.type === 'tool_call' && event.id === 'b1' && event.status === 'withheld',
      ),
    ).toBe(false);
    const result = events.find(
      (event) => event.type === 'tool_result' && event.toolCallId === 'b1',
    );
    expect(result?.type === 'tool_result' ? result.summary : '').not.toContain('held back');
  });

  it('a third identical read runs like the first — the stall streak, not a refusal, bounds it', async () => {
    const read = (id: string) => ({ id, name: 'get_timeline', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'read', toolCalls: [read('r1')] },
      { text: 'read again', toolCalls: [read('r2')] },
      { text: 'and again', toolCalls: [read('r3')] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(input, opts(), { maxSteps: 6 }),
    );
    expect(provider.requests).toHaveLength(4);
    expect(provider.requests[2]!.tools?.some((tool) => tool.name === 'get_timeline')).toBe(true);
    expect(
      events.some(
        (event) => event.type === 'tool_call' && event.id === 'r3' && event.status === 'completed',
      ),
    ).toBe(true);
  });
});

describe('streamAgent — looking the cut over again after an edit', () => {
  // The reads of a finishing pass, one per turn as a careful run makes them.
  const REVIEW_READS = [
    'get_timeline',
    'get_timeline_summary',
    'list_edit_boundaries',
    'verify_captions',
  ];
  const pass = (label: string): AiResponse[] =>
    REVIEW_READS.map((name, i) => ({
      text: `${label} ${name}`,
      toolCalls: [{ id: `${label}${String(i)}`, name, arguments: {} }],
    }));
  const summary = { text: 'Checked it through; it holds up.', toolCalls: [] };
  const stalled = (events: readonly AiEvent[]): boolean =>
    events.some(
      (e) => e.type === 'notification' && e.text.startsWith('The run stopped making progress'),
    );

  it('credits the same reads asked again of a timeline the run has since edited', async () => {
    const provider = new ScriptedProvider([
      ...pass('before'),
      { text: 'Trimming the first second.', toolCalls: [deleteRange('cut', 0, 1)] },
      ...pass('after'),
      summary,
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    // The model got to finish its review and say so.
    expect(provider.requests).toHaveLength(10);
    expect(stalled(events)).toBe(false);
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('still stops a run that asks the same questions of an unchanged timeline', async () => {
    const provider = new ScriptedProvider([...pass('first'), ...pass('second'), summary]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(provider.requests).toHaveLength(8);
    expect(stalled(events)).toBe(true);
  });
});

/**
 * E4 (plan/ORCHESTRATION-EFFICIENCY-CC-PATTERNS.md) — diminishing-returns stop.
 * Turns that stay novel (fresh reads each time, so the stall guard never fires) but
 * produce almost no output and no edits must end the run with the honest "converged"
 * notice, tagged for the sidebar.
 */
describe('streamAgent diminishing-returns stop (E4)', () => {
  const read = (id: string, name: string) => ({ id, name, arguments: {} });
  const tinyTurn = (call: ReturnType<typeof read>): AiResponse => ({
    text: '',
    toolCalls: [call],
    usage: { inputTokens: 500, outputTokens: 20 },
  });

  // Distinct zero-arg read tools, one per turn, so each turn is novel (dodges the stall
  // guard) while contributing nothing new (zero edits) — exercises the token-delta streak.
  const READ_TOOL_NAMES = [
    'get_timeline',
    'get_selected_range',
    'get_project_state',
    'list_assets',
    'get_timeline_summary',
    'get_transcript',
  ];

  it('stops a novel-but-tiny run with the tagged converged notice', async () => {
    const provider = new ScriptedProvider([
      ...Array.from({ length: DIMINISHING_RETURNS_TURNS }, (_, i) =>
        tinyTurn(read(`r${i + 1}`, READ_TOOL_NAMES[i % READ_TOOL_NAMES.length]!)),
      ),
      // Never reached: the reducer stops after the last low-delta turn.
      { text: 'should not run', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const notice = events.find(
      (e) => e.type === 'notification' && e.reason === 'diminishing_returns',
    );
    expect(notice).toBeDefined();
    expect(notice?.type === 'notification' ? notice.text : '').toContain('converged');
    const expectedDeltas = Array.from({ length: DIMINISHING_RETURNS_TURNS }, () => '20').join(', ');
    expect(notice?.type === 'notification' ? (notice.detail ?? '') : '').toContain(expectedDeltas);
    // N turns ran, the trailing response was never requested.
    expect(provider.requests).toHaveLength(DIMINISHING_RETURNS_TURNS);
    // Every turn was a distinct read-only call — no edit ever landed, so ADR 0081's
    // causal completion gate ends this run `failed`, not `completed`, even though it
    // converged honestly rather than hitting a resource rail.
    expect(reduceEvents(events).status).toBe('failed');
  });

  it('does not fire when the provider reports no usage (no delta, no proof)', async () => {
    const provider = new ScriptedProvider([
      { text: '', toolCalls: [read('r1', 'get_timeline')] },
      { text: '', toolCalls: [read('r2', 'get_selected_range')] },
      { text: '', toolCalls: [read('r3', 'get_project_state')] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));
    expect(
      events.some((e) => e.type === 'notification' && e.reason === 'diminishing_returns'),
    ).toBe(false);
    expect(provider.requests).toHaveLength(4);
  });
});

/**
 * The captured failure of run `35746d4c` (`run.md`), end to end through the path the
 * desktop app actually runs.
 *
 * The editor asked for different captions on a 50-second talking head. `caption_the_edit`
 * built the whole re-caption — every operation valid, every one passing the per-call
 * probe — and the run reported `No edits were applied — 313 proposed changes couldn't be
 * applied to the timeline (; ; )`. Eleven model calls, 230k tokens, $1.20, nothing on the
 * timeline, and three empty strings where the reasons belonged.
 *
 * Two defects, both pinned here:
 *  1. A re-caption costs ~3 operations per cue, so it cleared the streaming path's
 *     per-turn cap of 100 while the reducer that REPORTS that cap held its own copy
 *     saying 200 — enforced by one half of the path, invisible to the other.
 *  2. The enforcing branch stated no reason, so the count reached the editor with nothing
 *     to explain it and the model with nothing to fix.
 */
describe('a long caption pass survives the blast-radius bound (run 35746d4c)', () => {
  /** ~150 words over 50 seconds — enough that a re-caption passes 100 operations. */
  const transcript = Array.from({ length: 150 }, (_, i) => ({
    word: `word${i}`,
    start: i * 0.33,
    end: i * 0.33 + 0.3,
    assetId: 'asset_1',
  }));

  const captionProject = () =>
    makeProject({
      assets: [{ id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 60 }],
      transcript,
      timeline: {
        tracks: [
          {
            id: 'video_1',
            type: 'video',
            clips: [
              {
                id: 'clip_a',
                assetId: 'asset_1',
                trackId: 'video_1',
                start: 0,
                end: 50,
                sourceStart: 0,
                sourceEnd: 50,
                effects: [],
                keyframes: [],
              },
            ],
          },
          { id: 'captions_main', type: 'caption', clips: [] },
        ],
        markers: [],
      },
    } as never);

  const captionOps = (project: Project) => {
    const tool = getTool('caption_the_edit');
    if (!tool?.buildOps) throw new Error('caption_the_edit is not a mutate tool');
    const ops = tool.buildOps(
      { trackId: 'captions_main', preset: 'one-word' },
      { project },
    ) as AnyOperation[];
    return assembleEdit(project, ops, 're-caption', 'agent');
  };

  const captionCall = {
    id: 'c',
    name: 'caption_the_edit',
    arguments: { trackId: 'captions_main', preset: 'one-word' },
  };

  it('applies a re-caption whose op count is set by the transcript, not the model', async () => {
    // Caption once, so the second pass must also clear the existing cues — the shape that
    // tipped the captured run over the cap (~3 operations per cue instead of 2).
    const project = applyProjectPatch(captionProject(), captionOps(captionProject()).patch);
    expect(
      project.timeline.tracks.find((t) => t.id === 'captions_main')?.clips.length ?? 0,
    ).toBeGreaterThan(40);

    const again = captionOps(project);
    // The exact condition that broke the captured run: more operations than the old cap
    // allowed, every one of them valid.
    expect(again.patch.operations.length).toBeGreaterThan(100);
    expect(again.validation.issues.filter((i) => i.severity === 'error')).toEqual([]);

    const events = await drain(
      new Orchestrator(
        new FakeProvider({ text: 're-caption', toolCalls: [captionCall] }),
      ).streamAgent(
        { project, userPrompt: 'i dont like the current captioning, use a different template' },
        opts(),
      ),
    );
    // What the editor used to be shown instead of an edit.
    expect(
      events
        .filter((e) => e.type === 'warning')
        .map((e) => (e as { text: string }).text)
        .join('\n'),
    ).not.toMatch(/couldn't be applied/);
    // What must happen: the captions reach the timeline.
    expect(events.some((e) => e.type === 'diff')).toBe(true);
  });

  it('never reports a rejection with the reason missing', async () => {
    // A genuinely over-cap turn of MODEL-composed operations. The bound still bites here;
    // what changed is that it now says why.
    const events = await drain(
      new Orchestrator(new FakeProvider({ text: 'big', toolCalls: [editCall] })).streamAgent(
        input,
        opts(),
        { maxOpsPerTurn: 0 },
      ),
    );
    const warnings = events
      .filter((e) => e.type === 'warning')
      .map((e) => (e as { text: string }).text)
      .join('\n');
    // The `(; ; )` regression: bare punctuation where the reasons should be.
    expect(warnings).not.toMatch(/\(\s*;[\s;]*\)/);
    expect(warnings).toMatch(/Too many changes were proposed in one step/);
  });
});

/**
 * Progressive tool disclosure end to end (`tool-domains.ts`).
 *
 * The economics are asserted in `tool-domains.test.ts`; what matters here is that the run
 * can still reach everything. A cheaper prompt that strands a run is not an improvement.
 */
describe('load_tools changes what the next turn is offered', () => {
  const loadCall = {
    id: 'lt',
    name: 'load_tools',
    arguments: { domains: ['captions'] },
  };

  it('withholds a domain up front and advertises it from the turn after it is loaded', async () => {
    const provider = new ScriptedProvider([
      { text: 'getting the caption tools', toolCalls: [loadCall] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts()));

    const offered = (i: number) => (provider.requests[i]?.tools ?? []).map((t) => t.name);
    // Turn 1: the core set. `load_tools` itself is core — a run that could not ask for a
    // domain would be stranded in the core set forever.
    expect(offered(0)).toContain('load_tools');
    expect(offered(0)).not.toContain('caption_the_edit');
    expect(offered(0)).not.toContain('set_track_caption_style');
    // Turn 2: the domain it asked for, and only that one.
    expect(offered(1)).toContain('caption_the_edit');
    expect(offered(1)).toContain('discover_caption_styles');
    expect(offered(1)).not.toContain('apply_color_grade');
    // And the core set is not traded away for it.
    expect(offered(1)).toContain('get_mapped_transcript');
    expect(offered(1)).toContain('trim_clip');
  });

  it('costs the run a smaller prompt, not a lost capability', async () => {
    const provider = new ScriptedProvider([
      { text: 'getting the caption tools', toolCalls: [loadCall] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(input, opts()));
    const first = provider.requests[0]?.tools ?? [];
    const second = provider.requests[1]?.tools ?? [];
    // Loading a domain grows the block; the point is that turn one never paid for it.
    expect(second.length).toBeGreaterThan(first.length);
  });

  // A cached prompt prefix starts with the tool block, so one changed tool re-bills the whole
  // run: there every domain is offered from the first call and the block never moves.
  describe.each(['anthropic', 'claude-agent-sdk'] as const)('on %s, which caches', (name) => {
    const cachingProvider = () =>
      new ScriptedProvider(
        [
          { text: 'getting the caption tools', toolCalls: [loadCall] },
          { text: 'done', toolCalls: [] },
        ],
        { name, modelId: 'claude-sonnet-5' },
      );
    const expectStableTools = (provider: ScriptedProvider) => {
      const [first, second] = provider.requests;
      expect(first?.tools?.map((t) => t.name)).toContain('apply_color_grade');
      expect(JSON.stringify(second?.tools)).toBe(JSON.stringify(first?.tools));
      expect(first?.tools?.map((t) => t.name)).not.toContain('load_tools');
      const prompt = JSON.stringify(first?.messages);
      expect(prompt).not.toContain('load_tools');
      expect(prompt).not.toContain('you can load');
      expect(prompt).toContain('Your tool list holds every tool there is');
      // A call to it anyway is answered, not refused.
      expect(toolNote(provider, 1)).toContain('these tools are already available to you');
    };

    it('sends the streaming run an identical tool block after load_tools', async () => {
      const provider = cachingProvider();
      await drain(new Orchestrator(provider).streamAgent(input, opts()));
      expectStableTools(provider);
    });

    it('sends the non-streaming run an identical tool block after load_tools', async () => {
      const provider = cachingProvider();
      await new Orchestrator(provider).agent(input);
      expectStableTools(provider);
    });
  });

  // Run 001be135: one skill loaded in 31 calls. load_tools is the call every run makes
  // before specialised work, so its answer names the playbooks for that work.
  const captionSkills = [
    { name: 'caption-craft', description: 'Captions.', tools: ['caption_the_edit'], body: 'b' },
    { name: 'grade-craft', description: 'Colour.', tools: ['apply_color_grade'], body: 'b' },
  ];
  // The run log (each call's note) rides in the request's STATE message.
  const toolNote = (provider: ScriptedProvider, i: number) =>
    (provider.requests[i]?.messages ?? []).map((m) => String(m.content)).join('\n');

  it('names the skills whose work touches the loaded domains', async () => {
    const provider = new ScriptedProvider([
      { text: 'getting the caption tools', toolCalls: [loadCall] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(
      new Orchestrator(provider).streamAgent({ ...input, skills: captionSkills }, opts()),
    );
    const note = toolNote(provider, 1);
    expect(note).toContain(
      'Skills for this work — load_skill the ones that fit before you start: caption-craft.',
    );
  });

  it('says nothing about skills when the only matching one is already loaded', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'reading the playbook',
        toolCalls: [{ id: 'ls', name: 'load_skill', arguments: { name: 'caption-craft' } }],
      },
      { text: 'getting the caption tools', toolCalls: [loadCall] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(
      new Orchestrator(provider).streamAgent({ ...input, skills: captionSkills }, opts()),
    );
    const note = toolNote(provider, 2);
    expect(note).toContain('caption_the_edit');
    expect(note).not.toContain('Skills for this work');
  });
});

/**
 * The model owns the plan; the loop honours it (run `d8d2e445`).
 *
 * That run made one montage in four steps, replied "Not done yet: colour, speed,
 * transitions, fade, masking & graphics, SFX & levels, deliverables" — and COMPLETED,
 * because a reply without a tool call ended the run whatever it said. `update_plan` is how
 * the model states what is left as data; these drive it through the real loop.
 */
describe('update_plan keeps a run going while its plan has open items (run d8d2e445)', () => {
  const planCall = (
    id: string,
    items: readonly { task: string; status: string; note?: string }[],
  ) => ({ id, name: 'update_plan', arguments: { items } });
  const opening = planCall('p1', [
    { task: 'Tighten the intro', status: 'in_progress' },
    { task: 'Warm grade across every shot', status: 'pending' },
  ]);

  it('draws the checklist, continues past an early reply, and briefs the next turn with the open item', async () => {
    const provider = new ScriptedProvider([
      { text: 'Tightening the intro.', toolCalls: [opening, deleteRange('d1', 0, 1)] },
      // The d8d2e445 reply: an honest list of what is left, and no tool call.
      { text: 'Intro tightened. Not done yet: the grade.', toolCalls: [] },
      {
        text: 'The grade cannot be done here.',
        toolCalls: [
          planCall('p2', [
            { task: 'Tighten the intro', status: 'done', note: 'delete_range 0–1s' },
            {
              task: 'Warm grade across every shot',
              status: 'blocked',
              note: 'The colour tools are not available on this surface.',
            },
          ]),
        ],
      },
      { text: 'The intro is tighter; the grade needs the colour tools.', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));

    // Four model calls: the early reply did not end the run (its own plan had open items),
    // and the reply on a plan whose remaining item is blocked ended it — no extra turn is
    // bought to second-guess "blocked" (ADR 0199 removed AL39 and the advisory turn).
    expect(provider.requests).toHaveLength(4);
    expect(
      events.some(
        (event) => event.type === 'notification' && event.text.includes('Blocked plan items'),
      ),
    ).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'notification',
        text: '2 plan items still open — continuing with “Tighten the intro”.',
      }),
    );
    // The continuation turn is briefed with the plan and pointed at the open item.
    const briefed = provider.requests[2]!.messages.at(-1)!.content;
    expect(briefed).toContain('YOUR PLAN');
    expect(briefed).toContain('[>] Tighten the intro');
    expect(briefed).toContain('DO THIS NOW\nTighten the intro');
    // The tool's answer is the counts and the next item, never the list back.
    expect(provider.requests[1]!.messages.map((m) => m.content).join('\n')).toContain(
      'Plan saved (1 pending, 1 in progress). Next: “Tighten the intro”.',
    );
    // Blocking an item is answered with what the run has not tried: harness run 8 blocked
    // SFX as "no SFX assets" without ever loading `sourcing`, which names sound effects.
    const blockedAnswer = provider.requests[3]!.messages.at(-2)!.content;
    expect(blockedAnswer).toContain('Before leaving an item blocked: you have not loaded');
    expect(blockedAnswer).toContain('color (grade the picture');
    // One checklist, drawn by the tool and updated in place: its last state is the plan's.
    const view = reduceEvents(events);
    const plans = view.nodes.filter((node) => node.kind === 'plan');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      steps: [
        { label: 'Tighten the intro', status: 'completed' },
        {
          label: 'Warm grade across every shot',
          status: 'failed',
          detail: 'The colour tools are not available on this surface.',
        },
      ],
    });
    // A blocked item is an answer: the run may end on it, and it is reported with its why.
    const report = events
      .filter(
        (event): event is Extract<AiEvent, { type: 'assistant_message' }> =>
          event.type === 'assistant_message',
      )
      .map((event) => event.text)
      .join('\n');
    expect(report).toContain(
      '- Warm grade across every shot — blocked: The colour tools are not available on this surface.',
    );
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'completed' });
  });

  it('settles and reports the open items when a continuation changes nothing', async () => {
    const provider = new ScriptedProvider([
      { text: 'Tightening the intro.', toolCalls: [opening, deleteRange('d1', 0, 1)] },
      { text: 'Not done yet: the grade.', toolCalls: [] },
      { text: 'Still not done: the grade.', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));

    // One continuation, then the second identical reply settles it — progress, not a latch.
    expect(provider.requests).toHaveLength(3);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'notification',
        text: expect.stringContaining('Stopping with 2 plan items still open'),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'warning',
        text:
          'Not everything in the plan was done — still open: “Tighten the intro”, ' +
          '“Warm grade across every shot”.',
      }),
    );
    const report = events
      .filter(
        (event): event is Extract<AiEvent, { type: 'assistant_message' }> =>
          event.type === 'assistant_message',
      )
      .map((event) => event.text)
      .join('\n');
    expect(report).toContain('**Not done:**');
    expect(report).toContain('- Warm grade across every shot — not done');
  });

  // AL44 — harness run 18's last update_plan sent two items over a 24-item plan. The call
  // replaced the list, so the blocked masking items and the open ones it left out vanished:
  // the run ended, and "Not done" named only what the last call happened to list.
  it('keeps the items a later call leaves out: the run continues on them and reports them (run 18)', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'Planning and tightening the intro.',
        toolCalls: [
          planCall('p1', [
            { task: 'Tighten the intro', status: 'in_progress' },
            {
              task: 'Masking: text behind the hero word',
              status: 'blocked',
              note: 'Cut-out job the editor must start',
            },
            { task: 'Sound design', status: 'pending' },
            { task: 'QA', status: 'pending' },
          ]),
          deleteRange('d1', 0, 1),
        ],
      },
      // The run-18 shape: only the items this turn touched.
      {
        text: 'Intro and QA done.',
        toolCalls: [
          planCall('p2', [
            { task: 'Tighten the intro', status: 'done', note: 'delete_range 0–1s' },
            { task: 'QA', status: 'done', note: 'scrubbed every cut' },
          ]),
        ],
      },
      { text: 'All done.', toolCalls: [] },
      { text: 'All done.', toolCalls: [] },
      { text: '', toolCalls: [] },
      { text: '', toolCalls: [] },
    ]);
    const events = await drain(new Orchestrator(provider).streamAgent(input, opts()));

    // The second call's answer says what the plan kept, in the words that settle it.
    expect(provider.requests[2]!.messages.at(-2)!.content).toContain(
      'Plan saved (1 pending, 2 done, 1 blocked). Kept 2 items your list left out, as they ' +
        'were: “Masking: text behind the hero word” (blocked), “Sound design” (pending). An ' +
        'item leaves the plan only as done or blocked — list every item each call. Next: ' +
        '“Sound design”.',
    );
    // The carried open item keeps the run going past the first reply.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'notification',
        text: '1 plan item still open — continuing with “Sound design”.',
      }),
    );
    // The checklist is the whole plan, in its original order.
    const plans = reduceEvents(events).nodes.filter((node) => node.kind === 'plan');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      steps: [
        { label: 'Tighten the intro', status: 'completed' },
        { label: 'Masking: text behind the hero word', status: 'failed' },
        { label: 'Sound design', status: 'stopped' },
        { label: 'QA', status: 'completed' },
      ],
    });
    // And the report names both the carried blocked item and the carried open one.
    const report = events
      .filter(
        (event): event is Extract<AiEvent, { type: 'assistant_message' }> =>
          event.type === 'assistant_message',
      )
      .map((event) => event.text)
      .join('\n');
    expect(report).toContain('- Sound design — not done');
    expect(report).toContain(
      '- Masking: text behind the hero word — blocked: Cut-out job the editor must start',
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'warning',
        text: 'Not everything in the plan was done — still open: “Sound design”.',
      }),
    );
  });

  it('is not offered on the read-only question route', () => {
    const orchestrator = new Orchestrator(new ScriptedProvider([{ text: '' }]));
    expect(orchestrator.agentTools('question').map((tool) => tool.name)).not.toContain(
      'update_plan',
    );
    expect(orchestrator.agentTools('agent').map((tool) => tool.name)).toContain('update_plan');
    expect(orchestrator.agentTools('action-recovery').map((tool) => tool.name)).toContain(
      'update_plan',
    );
  });
});

/**
 * The picture-over-picture refusal, given once instead of four times — and, since
 * ADR 0169, given only where it is still true.
 *
 * Run `369e8c82` (2026-09-02) had `v_main` carrying one narration clip across the whole
 * 0–49.77s sequence and an empty `b_roll`. Four times — 14:56:38, ~15:03, ~15:07,
 * 15:11:56 — it called `add_clips`/`add_clip` to put stock footage on `b_roll`, and four
 * times ADR 0140's guard refused it. Roughly fifteen of the run's sixty-eight
 * minutes went into that loop, and the reason it could is that
 * `deterministicFailureKey` keyed on the refusal's PROSE. The sentence names the asset,
 * both times and the conflicting clip, so four refusals of one rule banked four keys and
 * nothing ever matched. The model was not repeating itself blindly: it nudged 4.48–6s to
 * 4.2–6s to 4.2–6.2s, believing each was a new attempt.
 *
 * That run's own request — plain full-frame b-roll over the narration — is now legal and
 * lands on a layer opened in front (first test below), and since ADR 0180's 2026-09-29
 * amendment so does a see-through or scaled layer. What is still refused is a full-frame
 * placement that would swallow another cutaway whole (`hides_a_cutaway`): a clip nobody would
 * ever see. The banking mechanism is unchanged and is pinned here against that.
 */
describe('a picture refusal is given once, not once per placement (run 369e8c82)', () => {
  const asset = (id: string, path: string) => ({
    id,
    path,
    kind: 'video' as const,
    durationSeconds: 30,
    // Measured, to the fixture's own 1920x1080 frame. Coverage is a relation (ADR 0170):
    // a stack of two different assets nobody probed is refused for want of a shape, which
    // is a different refusal from the one this block is about. The captured run's media was
    // real footage and downloaded stock, both of which the desktop path measures.
    media: { width: 1920, height: 1080 },
  });
  const mainClip = (id: string, start: number, end: number) => ({
    id,
    assetId: 'asset_main',
    trackId: 'v_main',
    start,
    end,
    sourceStart: start,
    sourceEnd: end,
    effects: [],
    keyframes: [],
  });

  /**
   * The captured run's shape: two picture tracks, one carrying picture across every
   * instant of the sequence, the other empty and therefore unusable.
   *
   * `v_main` holds TWO clips so the two refusals under test can name two different
   * conflicting clip ids — the whole point being that they still key the same.
   */
  const overlayProject = (tailStart: number): Project =>
    makeProject({
      assets: [
        asset('asset_main', 'media/narration.mp4'),
        asset('asset_stock_a', 'media/Video_10374888-10374888.mp4'),
        asset('asset_stock_b', 'media/Video_5495901-5495901.mp4'),
      ],
      timeline: {
        tracks: [
          {
            id: 'v_main',
            type: 'video',
            clips: [mainClip('clip_main', 0, 5), mainClip('clip_tail', tailStart, 10)],
          },
          { id: 'b_roll', type: 'video', clips: [] },
          { id: 'audio_1', type: 'audio', clips: [] },
        ],
      },
    } as unknown as Partial<Project>);

  /**
   * The same shape with a full-frame CUTAWAY at 1–3s on a lane in front of the narration.
   *
   * Kept out of `overlayProject` deliberately: the "hidden behind picture" digest below is
   * measured against that one. This is the project for the refusal itself, which needs a
   * cutaway a full-frame placement over 0–4s would swallow whole.
   */
  const cutawayProject = (tailStart: number): Project =>
    makeProject({
      assets: [
        asset('asset_main', 'media/narration.mp4'),
        asset('asset_stock_a', 'media/Video_10374888-10374888.mp4'),
        asset('asset_stock_b', 'media/Video_5495901-5495901.mp4'),
      ],
      timeline: {
        tracks: [
          {
            id: 'cut_lane',
            type: 'video',
            clips: [
              {
                id: 'clip_cut',
                assetId: 'asset_stock_a',
                trackId: 'cut_lane',
                start: 1,
                end: 3,
                sourceStart: 0,
                sourceEnd: 2,
                effects: [],
                keyframes: [],
              },
            ],
          },
          {
            id: 'v_main',
            type: 'video',
            clips: [mainClip('clip_main', 0, 5), mainClip('clip_tail', tailStart, 10)],
          },
          { id: 'b_roll', type: 'video', clips: [] },
          { id: 'audio_1', type: 'audio', clips: [] },
        ],
      },
    } as unknown as Partial<Project>);

  /** Picture on `v_main` covers 0–10s with no gap. */
  const covered = (): ContextInput => ({
    project: overlayProject(5),
    userPrompt: 'add some b-roll over the intro',
  });
  /** The same, holding the cutaway the refusal is about. */
  const coveredCut = (): ContextInput => ({
    project: cutawayProject(5),
    userPrompt: 'add some b-roll over the intro',
  });
  /** …with a real 5–7s hole in the narration for the b-roll to land in. */
  const gappedCut = (): ContextInput => ({
    project: cutawayProject(7),
    userPrompt: 'add some b-roll over the intro',
  });
  /** The same, with a real 5–7s hole in the narration for a cutaway to land in. */
  const gapped = (): ContextInput => ({
    project: overlayProject(7),
    userPrompt: 'add some b-roll over the intro',
  });

  const place = (id: string, assetId: string, start: number, end: number): ToolCall => ({
    id,
    name: 'add_clip',
    arguments: { trackId: 'b_roll', assetId, start, end },
  });

  const fedBack = (provider: ScriptedProvider): string =>
    provider.requests.flatMap((r) => r.messages.map((m) => m.content)).join('\n');

  /** Full-frame b-roll over `start`–`end`: refused while that span swallows `clip_cut`. */
  const bury = (id: string, start: number, end: number): ToolCall =>
    place(id, 'asset_stock_b', start, end);

  it('lands the run’s own request — plain b-roll over the narration — on a front layer', async () => {
    // The captured run asked for exactly this and was refused four times. It is now a
    // legal edit: the monitor composites the stack exactly as the export does.
    const provider = new ScriptedProvider([
      { text: 'placing b-roll', toolCalls: [place('p1', 'asset_stock_a', 1, 3)] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(covered(), opts(), { maxSteps: 3 }),
    );
    expect(JSON.stringify(events)).not.toMatch(/would sit on top of/);
    const diff = events.filter((e) => e.type === 'diff').at(-1);
    const ops = diff?.type === 'diff' ? diff.edit.patch.operations : [];
    expect(ops.map((o: AnyOperation) => o.type)).toEqual(['add_layer', 'add_clip']);
    // The layer went in at the visual front, and the clip went on it.
    expect(ops[0]).toMatchObject({ type: 'add_layer', atIndex: 0 });
    expect(ops[1]).toMatchObject({
      type: 'add_clip',
      trackId: (ops[0] as { layerId: string }).layerId,
    });
  });

  it('answers a second placement that hits the same rule as a repeat, remedy and all', async () => {
    // Different times, different conflicting clip — what the refusal sentence varies on.
    // Under the prose key these were two unrelated failures and the run was told the
    // whole story twice.
    const provider = new ScriptedProvider([
      { text: 'placing b-roll', toolCalls: [bury('p1', 0, 4)] },
      { text: 'trying again', toolCalls: [bury('p2', 0.5, 3.5)] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(coveredCut(), opts(), { maxSteps: 4 }),
    );
    // The first attempt gets the full refusal…
    expect(JSON.stringify(events)).toMatch(/it covers the whole of [^,]*on cut_lane \(1–3s\)/);
    // …and the second is answered as a repeat rather than run through the loop again.
    expect(JSON.stringify(events)).toMatch(/Refused repeat of[^,]*already failed this run/);
    const log = fedBack(provider);
    expect(log).toMatch(/"add_clip" already failed this run for this same reason/);
    // The repeat answer REPLACES the refusal the model would otherwise have read, so it
    // has to carry the way out with it. A repeat notice that drops the remedies turns a
    // helpful refusal into a dead end — worse than the loop it closes.
    expect(log).toMatch(/delete_clip clip_cut/);
  });

  it('does not block a corrected placement that lands in a genuinely free span', async () => {
    // The regression the guard's own comment is afraid of ("blocking on the tool's name
    // would refuse an add_clip at 30s because an earlier one overlapped a clip at 3s").
    // Keying on the CAUSE is not that mistake, because the key is computed AFTER the call
    // settles: a placement into the 5–7s hole never refuses, so it never has a key to
    // match, and the block never widens from the rule to the tool.
    const provider = new ScriptedProvider([
      { text: 'placing b-roll', toolCalls: [bury('p1', 0, 4)] },
      { text: 'taking the gap', toolCalls: [bury('p2', 5, 7)] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(gappedCut(), opts(), { maxSteps: 4 }),
    );
    expect(JSON.stringify(events)).toMatch(/it covers the whole of/);
    expect(JSON.stringify(events)).not.toMatch(/Refused repeat of/);
    // It LANDED — the corrected clip is on the timeline, not merely un-refused.
    const diff = events.filter((e) => e.type === 'diff').at(-1);
    const ops =
      diff?.type === 'diff' ? diff.edit.patch.operations.map((o: AnyOperation) => o.type) : [];
    expect(ops).toContain('add_clip');
  });

  it('keys a refusal with no named cause on its text, exactly as before', async () => {
    // The fallback pin, in the same scenario so the contrast is visible. An unknown clip
    // id is the VALIDATOR's rejection, not ADR 0140's refusal: it names no rule, so it
    // still keys on `failureCause(text)` — and two different missing ids are two
    // different failures, both of which are allowed to run.
    const trimMissing = (id: string, clipId: string): ToolCall => ({
      id,
      name: 'trim_clip',
      arguments: { clipId, start: 1, end: 3 },
    });
    const provider = new ScriptedProvider([
      { text: 'trimming', toolCalls: [trimMissing('m1', 'clip_zz')] },
      { text: 'trimming again', toolCalls: [trimMissing('m2', 'clip_yy')] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(covered(), opts(), { maxSteps: 4 }),
    );
    const text = JSON.stringify(events);
    expect(text).toMatch(/clip_zz/);
    expect(text).toMatch(/clip_yy/);
    expect(text).not.toMatch(/Refused repeat of/);
  });

  it('records the refused call in the run working state, with the remedy as its reason', async () => {
    // Only a landed patch's `describedActions` used to reach `recordOperation`, so the
    // refusal survived exactly as long as its tool result did — and run `369e8c82`'s
    // briefing never carried the rule once. A `failed` row puts it under the briefing's
    // "FAILED — fix the cause, do not retry unchanged", where it survives compaction.
    const provider = new ScriptedProvider([
      { text: 'placing b-roll', toolCalls: [bury('p1', 0, 4)] },
      { text: 'done', toolCalls: [] },
    ]);
    const events = await drain(
      new Orchestrator(provider).streamAgent(coveredCut(), opts(), { maxSteps: 3 }),
    );
    const last = events.filter((e) => e.type === 'run_state').at(-1);
    const working = last?.type === 'run_state' ? last.working : undefined;
    const failed = working?.operations.filter((op) => op.status === 'failed') ?? [];
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.map((op) => op.failureReason ?? '').join('\n')).toMatch(
      /Refused "add_clip"[\s\S]*delete_clip clip_cut/,
    );
    // …and the row is not just stored, it is READ: the briefing puts it in front of the
    // model under the one heading that tells it what to do with a refusal.
    expect(fedBack(provider)).toMatch(
      /FAILED — fix the cause, do not retry unchanged[\s\S]*delete_clip clip_cut/,
    );
  });

  it('tells get_timeline_summary the same thing the arrangement line says', async () => {
    // `arrangementLine`'s doc comment requires the two digests to describe the timeline in
    // the same terms; a run that oriented with the tool would otherwise plan against a
    // constraint the arrangement fact mentions and the tool does not.
    const summary = (id: string): ToolCall => ({ id, name: 'get_timeline_summary', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'orienting', toolCalls: [summary('s1')] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(covered(), opts(), { maxSteps: 3 }));
    expect(fedBack(provider)).toMatch(
      /b_roll \[video\] 0 clips — hidden behind picture 0–10s \(a clip added here lands on a new front layer\)/,
    );
  });

  it('leaves get_timeline_summary silent about a track that still has a free span', async () => {
    const summary = (id: string): ToolCall => ({ id, name: 'get_timeline_summary', arguments: {} });
    const provider = new ScriptedProvider([
      { text: 'orienting', toolCalls: [summary('s1')] },
      { text: 'done', toolCalls: [] },
    ]);
    await drain(new Orchestrator(provider).streamAgent(gapped(), opts(), { maxSteps: 3 }));
    const log = fedBack(provider);
    expect(log).toMatch(/b_roll \[video\] 0 clips/);
    expect(log).not.toMatch(/hidden behind picture/);
  });
});

describe('the whole sticker library reaches the agent only where the host ships it (EL6b)', () => {
  const run = async (packagedStickers: boolean): Promise<string> => {
    const provider = new SequencedProvider([
      {
        text: 'Looking for a dragon.',
        toolCalls: [
          { id: 's1', name: 'search_elements', arguments: { query: 'dragon', kind: 'sticker' } },
        ],
      },
      { text: 'Done.' },
    ]);
    const orchestrator = new Orchestrator(provider, packagedStickers ? { packagedStickers } : {});
    await drain(orchestrator.streamAgent(input, opts()));
    return JSON.stringify(provider.requests.slice(1));
  };

  it('offers a packaged sticker on a desktop with the set, and not elsewhere', async () => {
    expect(await run(true)).toContain('- dragon ');
    expect(await run(false)).not.toContain('- dragon ');
  });
});

/**
 * The editor changes the project's frame while a run is in flight — usually because the run
 * asked them to. The run edits a private working copy and the frame is not a patch, so a run
 * asked for 16:9, was told "Done — it's 16:9 / 23.976 now", and kept reading 1080×1920 at
 * 30 fps: the copy never took the change, and the repeat read was answered from the run's
 * evidence store as "unchanged since you last read it".
 */
describe('streamAgent — a project frame changed mid-run', () => {
  const portrait: ContextInput = {
    ...input,
    project: makeProject({ resolution: { width: 1080, height: 1920 }, fps: 30 }),
  };
  const landscape = { resolution: { width: 1920, height: 1080 }, fps: 23.976 };
  const readTwice = () =>
    new ScriptedProvider([
      { text: 'reading', toolCalls: [{ id: 'r1', name: 'get_project_state', arguments: {} }] },
      {
        text: 'reading again',
        toolCalls: [{ id: 'r2', name: 'get_project_state', arguments: {} }],
      },
      { text: 'done', toolCalls: [] },
    ]);
  const turnText = (provider: ScriptedProvider, index: number): string =>
    (provider.requests[index]?.messages ?? []).map((m) => m.content).join('\n');

  it('reads the new frame on the next turn instead of the run-start copy', async () => {
    const provider = readTwice();
    let reads = 0;
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        portrait,
        opts(),
        {},
        {
          // The editor switches the frame after the run's first read.
          readProjectFrame: async () => {
            reads += 1;
            return reads === 1 ? portrait.project : landscape;
          },
        },
      ),
    );
    expect(turnText(provider, 0)).toContain('resolution: 1080x1920');
    const second = turnText(provider, 1);
    expect(second).toContain('aspect: 16:9, fps: 23.976');
    expect(second).toContain('resolution: 1920x1080');
    expect(second).toContain(
      'The editor changed the project from 9:16 (1080×1920, 30 fps) to 16:9 (1920×1080, 23.976 fps).',
    );
    // The repeat read is a fresh reading of the new frame, not the stored one.
    expect(turnText(provider, 2)).not.toContain('unchanged since you last read it');
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'notification',
        text: 'Now editing in 16:9 (1920×1080, 23.976 fps).',
      }),
    );
    // Said once: the frame did not move again.
    expect(
      events.filter((e) => e.type === 'notification' && e.text.startsWith('Now editing in')),
    ).toHaveLength(1);
  });

  /**
   * The repeat guard skips a turn whose exact calls already landed with nothing applied since.
   * A frame switch is not an applied edit, so without its own mark the same reframe re-sent for
   * the new shape was skipped as "the timeline already holds their result".
   */
  describe('an identical edit re-sent after the switch', () => {
    const trimTwice = () =>
      new ScriptedProvider([
        {
          text: 'trimming',
          toolCalls: [
            { id: 't1', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 3 } },
          ],
        },
        {
          text: 'trimming again',
          toolCalls: [
            { id: 't2', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 3 } },
          ],
        },
        { text: 'done', toolCalls: [] },
      ]);
    const skipped = (events: readonly AiEvent[]): boolean =>
      events.some((e) => e.type === 'notification' && e.text.startsWith('Not run again'));
    const runWith = async (frames: () => Promise<typeof landscape | Project>) =>
      drain(
        new Orchestrator(trimTwice()).streamAgent(
          portrait,
          opts(),
          {},
          { readProjectFrame: frames },
        ),
      );

    it('is skipped while the frame stands still', async () => {
      expect(skipped(await runWith(async () => portrait.project))).toBe(true);
    });

    it('runs again once the editor has switched the frame', async () => {
      let reads = 0;
      const events = await runWith(async () => {
        reads += 1;
        return reads === 1 ? portrait.project : landscape;
      });
      expect(skipped(events)).toBe(false);
    });
  });

  it('changes nothing when the frame has not moved', async () => {
    const provider = readTwice();
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        portrait,
        opts(),
        {},
        { readProjectFrame: async () => portrait.project },
      ),
    );
    expect(turnText(provider, 2)).toContain('unchanged since you last read it');
    expect(
      events.some((e) => e.type === 'notification' && e.text.startsWith('Now editing in')),
    ).toBe(false);
  });

  it('keeps the run going on its own frame when the host cannot answer', async () => {
    const provider = readTwice();
    const events = await drain(
      new Orchestrator(provider).streamAgent(
        portrait,
        opts(),
        {},
        {
          readProjectFrame: async () => {
            throw new Error('host gone');
          },
        },
      ),
    );
    expect(turnText(provider, 1)).toContain('resolution: 1080x1920');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });
});

describe('changedProjectFrame', () => {
  const current = { resolution: { width: 1080, height: 1920 }, fps: 30 };

  it('returns the host frame when it differs', () => {
    expect(
      changedProjectFrame(current, { resolution: { width: 1920, height: 1080 }, fps: 30 }),
    ).toEqual({ resolution: { width: 1920, height: 1080 }, fps: 30 });
    expect(changedProjectFrame(current, { ...current, fps: 23.976 })).toEqual({
      ...current,
      fps: 23.976,
    });
  });

  it('returns nothing for the same frame or no reading', () => {
    expect(changedProjectFrame(current, { ...current })).toBeUndefined();
    expect(changedProjectFrame(current, undefined)).toBeUndefined();
  });

  it('ignores a reading no render could use', () => {
    for (const bad of [
      { resolution: { width: 0, height: 1080 }, fps: 30 },
      { resolution: { width: 1920.5, height: 1080 }, fps: 30 },
      { resolution: { width: 1920, height: 1080 }, fps: 0 },
      { resolution: { width: 1920, height: 1080 }, fps: Number.NaN },
    ]) {
      expect(changedProjectFrame(current, bad)).toBeUndefined();
    }
  });

  it('describes a frame the way an editor says it', () => {
    expect(
      describeProjectFrame({ resolution: { width: 1920, height: 1080 }, fps: 24000 / 1001 }),
    ).toBe('16:9 (1920×1080, 23.976 fps)');
  });
});
