/**
 * @framepilot/ai-sdk/providers/claude-agent-sdk — Claude via the user's existing
 * Claude Code login, with no API key.
 *
 * ## Why this provider exists
 *
 * Every other provider here authenticates with a key the user pastes into Settings. A
 * creator who already pays for a Claude subscription had no way to spend it on FramePilot
 * except `trial/auth2api`, a third-party OAuth→OpenAI proxy that had to be git-cloned,
 * built and kept running on port 8317. This provider replaces that proxy with the
 * first-party path: `@anthropic-ai/claude-agent-sdk` resolves the same credential the
 * `claude` CLI stores (macOS Keychain, `Claude Code-credentials`), so a logged-in user
 * selects "Claude (existing login)" and nothing else.
 *
 * Measured on 2026-09-03 against the installed SDK (0.3.259): a call with no
 * `ANTHROPIC_API_KEY` in the environment reports `apiKeySource: 'none'` and succeeds.
 *
 * ## Why it is NOT an agent, despite the package name
 *
 * The Agent SDK is a full agent runtime — its own loop, its own Read/Write/Bash tools,
 * its own prompt assembled from the user's `~/.claude`. Letting any of that through would
 * break AGENTS.md invariant 5 (the AI edits only through registered, schema-validated
 * FramePilot tools) and would hand the model filesystem access that bypasses
 * `electron/ipc/sandbox.ts` entirely.
 *
 * So this adapter runs it in a deliberately degenerate mode, and {@link SANDBOX_OPTIONS}
 * is that contract in one object — asserted by `claude-agent-sdk.test.ts` because these
 * fields are a security boundary, not a preference:
 *
 * - `tools: []` — no built-in tools. Verified: the init frame reports `tools: []`.
 * - `settingSources: []` — SDK isolation mode: no user, project or local settings files.
 * - `verbatimPrompts: true` — no turn-start attachments. `settingSources: []` alone did NOT
 *   keep the user's `~/.claude/CLAUDE.md` out: CLI 2.1.280 still attached it (and the
 *   rules files) to the prompt as a `<system-reminder>`, making FramePilot's prompt a
 *   function of the developer's machine — non-deterministic input to a system whose
 *   golden manifests track prompt text byte for byte — and spending ~4.5k tokens a call.
 * - `persistSession: false` and a fixed `title` — no session files, no title request.
 * - `systemPrompt: {type:'custom'}` — never the `claude_code` preset.
 * - `permissionMode: 'default'` — never `bypassPermissions`.
 *
 * ## How a tool call gets back out without being executed
 *
 * FramePilot's tools are declared to the model as an in-process MCP server built from the
 * registry's JSON Schema (see {@link buildToolServer}) — raw schema, no zod, which is why
 * the Agent SDK's zod-4 `tool()` helper is deliberately unused: this package is on zod 3.
 *
 * The model then emits `tool_use` blocks, and a `PreToolUse` hook returns
 * `permissionDecision: 'defer'`. Deferral makes the SDK stop the turn *before* executing
 * anything and finish with `terminal_reason: 'tool_deferred'`. The tool never runs — the
 * MCP server's call handler is unreachable by construction and throws if it is ever hit.
 *
 * Tool calls are read from the assistant messages' `tool_use` content blocks, NOT from
 * the result's `deferred_tool_use`. That field is singular and therefore lossy: a turn
 * that asks for three cuts in parallel reports only the last one. The content blocks
 * carry all of them, in order. (Measured: two parallel `Bash` calls → two blocks, one
 * `deferred_tool_use`.)
 *
 * ## What this provider cannot do, and why it is honest about it
 *
 * - **No `temperature`.** The SDK exposes none. Callers that pass `temperature: 0` for
 *   determinism (the tier proposers, the vision judge) get the model's default sampling.
 * - **No `maxTokens`.** The SDK owns the output budget. Harmless in practice — the models
 *   it serves default to a far larger ceiling than the 2,048 clamp that once truncated
 *   structured proposals — but it is not a promise this provider can keep.
 * - **`cacheBoundary` decides what is system prompt.** The SDK places its own cache
 *   breakpoints on the system prompt and the tool block, and nothing before the end of the
 *   one user message this adapter sends, so a run-stable block rendered into the transcript was
 *   re-billed on every call. Measured on `s9-live-reorder-fix2` (claude-sonnet-5): 5.4–5.7k
 *   uncached input tokens per call against ~22k cached, and ~4k of the uncached were the
 *   skills manifest, the request and the agent contract — byte-identical from the first
 *   call of a run to the last. Everything up to and including the last `cacheBoundary`
 *   message is therefore rendered into the system prompt (see {@link renderMessages}),
 *   where the SDK caches it; only what follows is the transcript.
 * - **The prompt cache lasts five minutes, not the CLI's hour.** Left alone the CLI marks its
 *   breakpoints `ttl: '1h'`, and a one-hour write is billed at 2x input against 1.25x for a
 *   five-minute one. Measured over 17 recorded agent runs on 2026-12-28: 1 of 331 gaps between
 *   consecutive model calls was over 300 s (typical gap 90 s), so the hour bought nothing and
 *   made every write 60% dearer; one run wrote 355k tokens. {@link claudeProcessEnv} asks the
 *   CLI for five minutes and {@link HISTORY_CACHE_CONTROL} matches it. A gap longer than five
 *   minutes writes the prefix again, once, so the run keeps it alive through a long step with
 *   {@link ConcreteClaudeAgentSdkProvider.refreshPromptCache}.
 * - **The CLI's advisor is switched off.** `tools: []` does not remove it: CLI 0.3.353 added an
 *   `advisor` server tool (a second model, `claude-opus-5-5`) to every request.
 *   {@link claudeProcessEnv} turns it off with {@link CLI_NO_ADVISOR_ENV}, which has the numbers.
 * - **Images ride as content blocks, not in the string.** A string prompt cannot carry an
 *   image, so a call whose transcript has pictures (a `get_frame` look, a vision review)
 *   is sent as one `SDKUserMessage` whose `MessageParam` content interleaves text and
 *   image blocks (see {@link renderMessages}). This provider was declared blind until
 *   2026-09-24 on the belief that only a string could be sent; the prompt has accepted an
 *   `AsyncIterable<SDKUserMessage>` all along (the warm path below already used it), and
 *   the blindness is what left Opus editing a talking head it had never seen.
 *
 * ## Why the next process is spawned before its prompt exists
 *
 * Every call spawns a fresh `claude` process, and that spawn is ~0.9 s of the ~3.9 s a
 * call costs before its first thinking token (TRACKING.md §W1; measured directly against
 * SDK 0.3.268: first stream event 2.2 s cold, 1.3 s when the process was already up). The
 * orchestrator makes twelve calls in a median turn, so the spawns alone are ~11 s of it.
 *
 * The SDK accepts the prompt as an `AsyncIterable`, and spawns on `query()` whether or not
 * the iterable has produced anything yet. So when a call finishes, this adapter starts the
 * NEXT query at once, with the same system prompt and tool set and a prompt that is a
 * promise, while the orchestrator runs the step's tools and builds the next transcript.
 * The next `run()` with a matching system prompt and tools resolves that promise instead
 * of spawning; a mismatch (a stage that withheld tools, a domain that loaded) aborts the
 * warm process and spawns cold, which is what happened on every call before. The warm
 * process is abandoned after {@link PREWARM_IDLE_MS} so a finished run leaves nothing
 * behind, and never spawned for a call with no tools (the classifier, a chat reply) whose
 * successor is never shaped like it. `FRAMEPILOT_AGENT_SDK_PREWARM=0` turns it off.
 *
 * @see docs/adr/0171-the-login-you-already-have.md
 */
import { createLogger, knownReasoningEfforts } from '@framepilot/shared-types';
import type { AiModelOption } from '@framepilot/shared-types';
import { ProviderError } from '../reliability/types.js';
import { cacheRefreshRequest } from './cache-refresh.js';
import type { Usage } from '../reliability/types.js';
import {
  CLAUDE_AGENT_SDK_DEFAULT_MODEL,
  resolveClaudeAgentSdkEffort,
} from './provider-defaults.js';
import type {
  AiCompletionRequest,
  AiMessage,
  AiProvider,
  AiResponse,
  ProviderChunk,
  ProviderConfig,
  ReasoningEffort,
  ToolCall,
  ToolDescriptor,
} from './types.js';

const log = createLogger('ai-sdk:providers:claude-agent-sdk');

/**
 * The MCP server name FramePilot's tools are published under.
 *
 * The Agent SDK namespaces every MCP tool as `mcp__<server>__<tool>`, so this string is
 * half of the round trip: {@link buildToolServer} publishes under it and
 * {@link stripToolPrefix} removes it before the orchestrator sees the name. Changing it
 * changes the names the model is shown, so it is a constant, not a parameter.
 */
const MCP_SERVER_NAME = 'framepilot';
const TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

/**
 * The non-agentic sandbox, as one frozen object.
 *
 * This is a **security contract**, not configuration: each field closes a specific hole
 * described in the module header. `claude-agent-sdk.test.ts` asserts every field, so
 * loosening one here fails a test rather than quietly granting the model disk access.
 */
export const SANDBOX_OPTIONS = Object.freeze({
  /** No built-in tools — no Read, Write, Edit, Bash, Glob, Grep, WebSearch, WebFetch. */
  tools: Object.freeze([]) as readonly never[],
  /** No `~/.claude/settings.json`, no project settings, no CLAUDE.md. */
  settingSources: Object.freeze([]) as readonly never[],
  /** Never `bypassPermissions`; the deferral hook is what actually gates execution. */
  permissionMode: 'default' as const,
  /**
   * One assistant turn per call. FramePilot's orchestrator owns the loop: it executes the
   * tool, appends the result and calls again. A second SDK-side turn would be the SDK
   * continuing a conversation the orchestrator has not seen.
   */
  maxTurns: 1,
  /** Only FramePilot's own MCP server; never one discovered from the user's machine. */
  strictMcpConfig: true,
  /**
   * The prompt goes out as written. Without this the CLI runs its turn-start attachment
   * pass over FramePilot's prompt: it injected the user's `~/.claude/CLAUDE.md` and rules
   * files (an 18k-character `<system-reminder>`, measured through a logging proxy on
   * 2026-10-03, with `settingSources: []` set) and an environment block, and it would
   * expand `@path` mentions and dispatch slash commands found in text the model and the
   * project supplied — a transcript line reading `@~/.ssh/config` would become a file read.
   */
  verbatimPrompts: true,
  /**
   * Nothing written to `~/.claude/projects/`. Every call is a one-turn process the
   * orchestrator discards; persisted, each one became a session in the user's Claude Code
   * history (~25 per agent run).
   */
  persistSession: false,
  /**
   * A fixed session title, so the CLI does not generate one. Generating it is a second
   * model request per call that carries the WHOLE prompt (measured: a ~40k-character
   * "naming a coding session" request beside every FramePilot call), and its tokens are
   * folded into the call's usage.
   */
  title: 'FramePilot',
  /**
   * Inline settings (the SDK's flag-settings tier), the one place the CLI's MEMORY files
   * are switched off. `settingSources: []` stops settings files, and `verbatimPrompts`
   * stops per-turn attachments, but neither stops the session's instruction memory:
   * measured through a logging proxy on 2026-10-03, the user's `~/.claude/CLAUDE.md` and
   * rules files still reached the model as an 18k-character `<system-reminder>` until
   * every CLAUDE.md was excluded here. Auto-memory reads
   * `~/.claude/projects/<cwd>/memory/`, which for a FramePilot run started from a checkout
   * is that checkout's coding-agent memory.
   */
  settings: Object.freeze({
    claudeMdExcludes: Object.freeze(['**']) as readonly string[],
    autoMemoryEnabled: false,
  }),
});

/** The CLI's own switch that makes every cache breakpoint it places last five minutes. */
const CLI_FIVE_MINUTE_CACHE_ENV = 'FORCE_PROMPT_CACHING_5M';

/**
 * The CLI's own switch that keeps its `advisor` server tool out of the request.
 *
 * When the model consults the advisor, a second model reads the whole context. In a recorded
 * run on 2026-12-28, 3 of 27 calls did: they reported 275k to 335k input tokens where their
 * neighbours reported 126k to 171k, and took 186 to 279 s. It is also a second model acting in
 * a run where only FramePilot's registered tools may take part (see {@link SANDBOX_OPTIONS}).
 */
const CLI_NO_ADVISOR_ENV = 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL';

/**
 * The environment every `claude` process is spawned with.
 *
 * The parent environment is spread in because the SDK's `Options.env` REPLACES the child's
 * environment rather than adding to it: without `HOME` and `PATH` the CLI finds no login.
 *
 * @param parent - The environment to inherit.
 * @returns The parent environment with the CLI's prompt cache set to five minutes and its
 *   advisor tool off.
 */
export function claudeProcessEnv(
  parent: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string | undefined> {
  return { ...parent, [CLI_FIVE_MINUTE_CACHE_ENV]: '1', [CLI_NO_ADVISOR_ENV]: '1' };
}

/** How long a pre-spawned process may wait for a prompt before it is abandoned. */
export const PREWARM_IDLE_MS = 60_000;

/** Whether the adapter pre-spawns the next process (see the module header). */
export function prewarmEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env['FRAMEPILOT_AGENT_SDK_PREWARM'] !== '0';
}

/**
 * The identity a warm process must share with the call that uses it: everything fixed at
 * spawn. The prompt is fed later; the model is part of the options too.
 */
export function warmProcessKey(
  model: string,
  systemPrompt: string,
  tools: readonly ToolDescriptor[],
  effort: string,
): string {
  // Effort is an option fixed at spawn too: a process warmed at `low` must not answer a
  // `medium` call.
  return JSON.stringify([
    model,
    effort,
    systemPrompt,
    tools.map((t) => [t.name, t.description, t.parameters]),
  ]);
}

/** A `claude` process started ahead of the prompt it will answer. */
interface WarmProcess {
  readonly key: string;
  readonly controller: AbortController;
  readonly messages: AsyncIterable<AgentSdkMessage>;
  /** Resolve the prompt the process is waiting for. */
  readonly feed: (content: AgentSdkPromptContent) => void;
  readonly idleTimer: ReturnType<typeof setTimeout>;
  /** Wall clock, because the process ages while the computer sleeps too. */
  readonly spawnedAtMs: number;
}

/** Strip the `mcp__framepilot__` namespace the Agent SDK adds to every MCP tool name. */
export function stripToolPrefix(name: string): string {
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name;
}

/** A Messages-API user content block: the text or image parts of the one prompt message. */
export type AgentSdkContentBlock = (
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly source: {
        readonly type: 'base64';
        readonly media_type: string;
        readonly data: string;
      };
    }
) & { readonly cache_control?: typeof HISTORY_CACHE_CONTROL };

/**
 * The one breakpoint this adapter may send. The CLI already uses three of the four a request
 * is allowed. No `ttl` means five minutes, the lifetime {@link claudeProcessEnv} gives the
 * CLI's own marks. The two must agree: the API answers 400 to a one-hour mark that comes after
 * a five-minute one.
 */
export const HISTORY_CACHE_CONTROL = { type: 'ephemeral' } as const;

/**
 * Closes a history message that has pictures, so the breakpoint has a text block to sit on.
 * It is part of the cached prefix: changing it, or emitting it only sometimes, misses the cache.
 */
export const HISTORY_PICTURES_END = '(end of the pictures for this entry)';

/** What the one user message carries: plain text, or text and images in transcript order. */
export type AgentSdkPromptContent = string | readonly AgentSdkContentBlock[];

/**
 * Render FramePilot's message array into the one prompt the SDK accepts.
 *
 * The Agent SDK is session-shaped: it owns conversation state and its `prompt` carries
 * only `user`-role content. FramePilot is the opposite — the orchestrator rebuilds the
 * whole context every turn (project snapshot, run history, state briefing) and resends it,
 * which is why `AiMessage[]` arrives complete on every call.
 *
 * Those two models cannot both own the history, so this adapter keeps FramePilot's:
 * system messages become the SDK's system prompt, and the remaining turns are rendered
 * into a single labelled transcript. The model sees the same content in the same order;
 * what is lost is native role separation, which the SDK gives no way to supply.
 *
 * IMAGES. The one user message is a Messages-API `MessageParam`, so it can carry image
 * blocks (`SDKUserMessage.message.content`). When a transcript turn has images — a
 * `get_frame` look, a vision review — `content` interleaves them right after that turn's
 * text, so each picture sits where the model asked for it. Without images `content` is the
 * same string as `prompt`, which keeps every text-only call byte-identical to before.
 *
 * HISTORY. The CLI's own breakpoints sit on the system prompt, the tools and the end of the one
 * user message, and the end changes every turn, so nothing in the message was ever read back.
 * The last message of the run history (`historyBoundary`) carries a breakpoint of ours.
 * It must sit on a text block: the CLI drops `cache_control` from an image block, and the whole
 * history is then billed again on every call. So a history message with pictures is closed by
 * {@link HISTORY_PICTURES_END}. Every such message gets one, not only the last, because the
 * blocks already cached must stay the same once a later step takes the breakpoint.
 *
 * Images on a message rendered into the SYSTEM prompt (at or before the cache boundary)
 * cannot travel: a system prompt is text. The orchestrator never puts them there.
 *
 * @returns The system prompt (joined system messages), the text transcript, and the
 *   content to send (the transcript, or blocks when images ride along).
 */
export function renderMessages(messages: readonly AiMessage[]): {
  systemPrompt: string;
  prompt: string;
  content: AgentSdkPromptContent;
} {
  const system: string[] = [];
  const turns: string[] = [];
  const blocks: AgentSdkContentBlock[] = [];
  /** Turns rendered since the last image, not yet flushed into a text block. */
  let pending: string[] = [];
  const historyEnd = messages.map((message) => message.historyBoundary === true).lastIndexOf(true);
  /** Text after text needs its own gap: the API joins neighbouring blocks with none. */
  const flush = (): void => {
    if (pending.length === 0) return;
    const gap = blocks.at(-1)?.type === 'text' ? '\n\n' : '';
    blocks.push({ type: 'text', text: gap + pending.join('\n\n') });
    pending = [];
  };
  // The LAST boundary wins, as it does for the LangChain adapters: everything at or
  // before it is the run-stable prefix the orchestrator promises will not change between
  // calls, which is exactly what a system prompt is to the SDK's cache. A request with no
  // boundary (chat, plan, the classifier) renders as before.
  const boundary = messages.reduce(
    (last, message, index) => (message.cacheBoundary === true ? index : last),
    -1,
  );
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system' || index <= boundary) {
      system.push(message.content);
      continue;
    }
    // A label per turn, so the model can tell its own prior replies and tool results
    // apart from what the user said. Without them the transcript reads as one long user
    // message and the model re-answers turns it already answered.
    const label =
      message.role === 'assistant' ? 'assistant' : message.role === 'tool' ? 'tool result' : 'user';
    const turn = `[${label}]\n${message.content}`;
    turns.push(turn);
    pending.push(turn);
    const images = message.images ?? [];
    // A history message is a block of its own even without a picture: the cache matches whole
    // blocks, so joining it to the next one would change it when the history grows.
    if (images.length > 0 || index <= historyEnd) flush();
    for (const image of images) {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: image.mediaType, data: image.base64 },
      });
    }
    if (images.length > 0 && index <= historyEnd) {
      blocks.push({ type: 'text', text: HISTORY_PICTURES_END });
    }
    if (index === historyEnd) {
      blocks.push({ ...blocks.pop()!, cache_control: HISTORY_CACHE_CONTROL });
    }
  }
  const prompt = turns.join('\n\n');
  if (blocks.length === 0) return { systemPrompt: system.join('\n\n'), prompt, content: prompt };
  flush();
  return { systemPrompt: system.join('\n\n'), prompt, content: blocks };
}

/**
 * Build the in-process MCP server that advertises FramePilot's tools to the model.
 *
 * Raw JSON Schema, straight from the tool registry's {@link ToolDescriptor}s. The Agent
 * SDK ships a `tool()` helper that would do this from zod schemas, but it declares a
 * `zod@^4` peer and this package is on zod 3 — and the registry's schemas are JSON
 * Schema already, so converting to zod and back would only add a lossy hop.
 *
 * The call handler is unreachable: the `PreToolUse` deferral stops the turn before any
 * tool executes. It throws rather than returning an error result so that a regression
 * which re-enables execution fails loudly here instead of silently running a tool the
 * orchestrator never validated.
 *
 * @param tools - Tool descriptors from the registry, or none for a plain chat turn.
 * @param loadMcp - Injected module loader (the MCP SDK), so tests need no subprocess.
 * @returns An MCP server instance ready to hand to the Agent SDK as an `sdk` server.
 */
export async function buildToolServer(
  tools: readonly ToolDescriptor[],
  loadMcp: () => Promise<McpModule>,
): Promise<unknown> {
  const { Server, ListToolsRequestSchema, CallToolRequestSchema } = await loadMcp();
  const server = new Server(
    { name: MCP_SERVER_NAME, version: '0.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () =>
    Promise.resolve({
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.parameters,
      })),
    }),
  );
  server.setRequestHandler(CallToolRequestSchema, (request: McpCallRequest) => {
    // Unreachable by construction — see the docblock. Loud on purpose.
    throw new Error(
      `FramePilot tool "${request.params.name}" was executed by the Claude Agent SDK. ` +
        'The PreToolUse deferral is the only thing that keeps tool execution with the ' +
        'orchestrator; this means it is no longer in force.',
    );
  });
  return server;
}

/** The slice of `@modelcontextprotocol/sdk` this adapter uses, loaded dynamically. */
export interface McpModule {
  Server: new (
    info: { name: string; version: string },
    options: { capabilities: { tools: Record<string, never> } },
  ) => {
    setRequestHandler(schema: unknown, handler: (request: never) => unknown): void;
  };
  ListToolsRequestSchema: unknown;
  CallToolRequestSchema: unknown;
}

interface McpCallRequest {
  params: { name: string };
}

/**
 * Turn an Agent SDK failure into a {@link ProviderError} the run can act on.
 *
 * `classifyLangChainError` is deliberately NOT reused. It reads an HTTP status off the
 * thrown error and, finding none, calls everything `network` — which is retryable. A
 * subprocess provider has no status on anything, so every permanent failure (no `claude`
 * binary, not logged in) would be retried three times with backoff before the user saw a
 * word. The classification below is by message shape because that is the only signal the
 * SDK gives.
 *
 * `editorMessage` matters more here than for any other provider: the generic `auth` copy
 * is "check the API key in Settings → AI", and this provider has no API key. The sentence
 * has to name `claude login` or it sends the user somewhere that cannot help them.
 */
export function classifyAgentSdkError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string } | null)?.code;

  if (code === 'ENOENT' || /not found|no such file|spawn .* enoent/i.test(message)) {
    return new ProviderError(`Claude Agent SDK could not start: ${message}`, 'auth', {
      editorMessage:
        'FramePilot could not start Claude Code. Install the Claude CLI, then start the run again.',
    });
  }
  if (
    /not logged in|please run .*login|no active session|unauthor|invalid api key/i.test(message)
  ) {
    return new ProviderError(`Claude Agent SDK is not authenticated: ${message}`, 'auth', {
      editorMessage:
        'FramePilot is not signed in to Claude. Run `claude login` in a terminal, then ' +
        'start the run again — this provider uses your Claude subscription, not an API key.',
    });
  }
  if (/usage limit|rate limit|too many requests|quota/i.test(message)) {
    return new ProviderError(`Claude Agent SDK hit a usage limit: ${message}`, 'rate_limit', {
      editorMessage:
        'Your Claude plan has hit its usage limit. Wait for it to reset, or choose a model ' +
        'from another provider under the message box.',
    });
  }
  if (/overloaded|capacity/i.test(message)) {
    return new ProviderError(`Claude Agent SDK reported overload: ${message}`, 'overloaded');
  }
  return new ProviderError(`Claude Agent SDK request failed: ${message}`, 'network');
}

/**
 * Fold the SDK's per-model usage record into one {@link Usage}.
 *
 * Two traps, both of which produce plausible-looking wrong numbers rather than errors:
 *
 * 1. **Do not subtract cache tokens.** `usageFromMetadata` in `langchain-chat.ts` does,
 *    because LangChain reports a *total* input count. The Agent SDK reports Anthropic's
 *    native shape, where `inputTokens` already excludes cache. Subtracting again clamps
 *    every cached turn's input to zero and the cost meter reads that fabricated zero as
 *    measured.
 * 2. **Do not sum across results.** The SDK's own type docs say each result carries the
 *    running total, so summing double-counts. This folds one `modelUsage` record — the
 *    field the SDK names as the accounting one — across its model keys.
 *
 * Cache fields stay *absent* rather than zero when nothing was cached, matching the rest
 * of the SDK: absent means "not reported", zero means "measured as none".
 */
export function usageFromModelUsage(modelUsage: Record<string, ModelUsageEntry>): Usage {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let cacheCreation = 0;
  for (const entry of Object.values(modelUsage)) {
    inputTokens += entry.inputTokens ?? 0;
    outputTokens += entry.outputTokens ?? 0;
    cacheRead += entry.cacheReadInputTokens ?? 0;
    cacheCreation += entry.cacheCreationInputTokens ?? 0;
  }
  const usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens?: number;
    cacheCreationInputTokens?: number;
  } = { inputTokens, outputTokens };
  if (cacheRead > 0) usage.cacheReadInputTokens = cacheRead;
  if (cacheCreation > 0) usage.cacheCreationInputTokens = cacheCreation;
  return usage;
}

interface ModelUsageEntry {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

/** Anthropic's native per-message usage, as an `assistant` frame carries it. */
interface AssistantUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/**
 * The usage of the API calls a turn made, read from its `assistant` frames and stream events.
 *
 * Only for a turn that never reaches its `result` (the turn-budget throw, a cancel, a failure;
 * see `run`): that is where `modelUsage` is missing. The SDK sends one `assistant` frame per
 * content block, each repeating its message's usage, so frames are keyed by message id
 * and the last one per id wins. Returns `undefined` when no frame carried usage: a turn
 * whose usage was not reported must not read as a measured zero.
 */
export function usageFromAssistantFrames(
  byMessage: ReadonlyMap<string, AssistantUsage>,
): Usage | undefined {
  if (byMessage.size === 0) return undefined;
  const entries: Record<string, ModelUsageEntry> = {};
  for (const [id, usage] of byMessage) {
    entries[id] = {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
      cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    };
  }
  return usageFromModelUsage(entries);
}

/**
 * Collects what the API calls of one turn were billed, for a turn that ends without a `result`.
 *
 * `message_start` arrives before the first token and already says what the prompt cost, so a call
 * cancelled while the model is still thinking, before any `assistant` frame, is counted too.
 */
class TurnUsageMeter {
  private readonly byMessage = new Map<string, AssistantUsage>();
  private streamingId: string | undefined;

  /** Fold in what a stream event reports: the prompt's cost, then the output so far. */
  public observeEvent(event: AgentSdkMessage['event']): void {
    if (event?.type === 'message_start' && event.message?.id !== undefined) {
      this.streamingId = event.message.id;
      this.observe(this.streamingId, event.message.usage);
    } else if (event?.type === 'message_delta' && this.streamingId !== undefined) {
      this.observe(this.streamingId, event.usage);
    }
  }

  /** Fold in one report about message `id`. A count it does not give keeps its last value. */
  public observe(id: string | undefined, usage: AssistantUsage | undefined): void {
    if (id === undefined || usage === undefined) return;
    const given = Object.entries(usage).filter(([, count]) => typeof count === 'number');
    this.byMessage.set(id, { ...this.byMessage.get(id), ...Object.fromEntries(given) });
  }

  /** What was billed so far, or `undefined` when nothing was reported. */
  public total(): Usage | undefined {
    return usageFromAssistantFrames(this.byMessage);
  }
}

/**
 * Claude through the user's Claude Code login.
 *
 * Node-only: the Agent SDK spawns the bundled `claude` binary. The module is reached
 * exclusively through a dynamic import so the renderer never pulls it into the Vite
 * graph, and the SDK specifiers below are loaded through injectable loaders that default
 * to a non-analyzable specifier for the same reason.
 */
export class ConcreteClaudeAgentSdkProvider implements AiProvider {
  public readonly name = 'claude-agent-sdk' as const;

  private warm: WarmProcess | undefined;

  public constructor(
    private readonly config: ProviderConfig,
    private readonly loadAgentSdk: () => Promise<AgentSdkModule> = defaultAgentSdkLoader,
    private readonly loadMcp: () => Promise<McpModule> = defaultMcpLoader,
    private readonly prewarm: boolean = prewarmEnabled(),
  ) {}

  /** Abandon a pre-spawned process, if one is waiting. Safe to call at any time. */
  public dispose(): void {
    const warm = this.warm;
    if (!warm) return;
    this.warm = undefined;
    clearTimeout(warm.idleTimer);
    warm.controller.abort();
    log.debug('claude agent sdk warm process abandoned');
  }

  /**
   * Start the next process now, with the spawn-time shape of the call that just finished,
   * and a prompt that arrives later. Replaces any warm process already waiting.
   */
  private spawnWarm(
    key: string,
    query: AgentSdkModule['query'],
    buildOptions: (controller: AbortController) => Promise<Record<string, unknown>>,
  ): void {
    this.dispose();
    const controller = new AbortController();
    let feed: (content: AgentSdkPromptContent) => void = () => {};
    const pending = new Promise<AgentSdkPromptContent>((resolve) => {
      feed = resolve;
    });
    async function* input(): AsyncGenerator<AgentSdkUserMessage> {
      yield userMessage(await pending);
    }
    void buildOptions(controller).then(
      (options) => {
        // `query()` spawns the process on the call itself; nothing is read until `run()`
        // takes it over. A warm process that is never taken is aborted by the idle timer.
        const messages = query({ prompt: input(), options });
        const idleTimer = setTimeout(() => {
          if (this.warm?.controller === controller) this.dispose();
        }, PREWARM_IDLE_MS);
        idleTimer.unref?.();
        this.warm = { key, controller, messages, feed, idleTimer, spawnedAtMs: Date.now() };
        log.debug('claude agent sdk warm process spawned');
      },
      (error: unknown) => {
        log.warn('claude agent sdk could not pre-spawn; the next call spawns cold', {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }

  /**
   * Pre-spawn for the step after this one, when this one was a tool-bearing call that ended
   * normally. A call with tools is an agent step, and the next step is usually shaped like
   * it (78 of 119 successive calls on the recorded runs kept the same tool block).
   */
  private prewarmAfter(
    key: string,
    query: AgentSdkModule['query'],
    buildOptions: (controller: AbortController) => Promise<Record<string, unknown>>,
    tools: readonly ToolDescriptor[],
    signal: AbortSignal | undefined,
  ): void {
    if (!this.prewarm || tools.length === 0 || signal?.aborted === true) return;
    this.spawnWarm(key, query, buildOptions);
  }

  /**
   * Hand over the waiting process when it matches; abandon it when it does not, or when it is
   * older than {@link PREWARM_IDLE_MS}. The age is checked here as well as by the timer because
   * a computer that wakes can start the next call before it runs its overdue timers.
   */
  private takeWarm(key: string): WarmProcess | undefined {
    const warm = this.warm;
    if (!warm) return undefined;
    if (warm.key !== key || Date.now() - warm.spawnedAtMs >= PREWARM_IDLE_MS) {
      this.dispose();
      return undefined;
    }
    this.warm = undefined;
    clearTimeout(warm.idleTimer);
    return warm;
  }

  /**
   * Answered synchronously from config, never by asking the CLI.
   *
   * Context occupancy is sized from this before the first call, and the SDK's short
   * aliases (`sonnet`, `opus`) are not catalog keys — an alias would leave the context
   * meter permanently in "assumed" mode. The default is a full catalog id for that
   * reason.
   */
  public get modelId(): string {
    return this.config.model ?? CLAUDE_AGENT_SDK_DEFAULT_MODEL;
  }

  /** The effort {@link run} sends; see {@link AiProvider.effortFor}. */
  public effortFor(requested: ReasoningEffort | undefined): ReasoningEffort {
    return resolveClaudeAgentSdkEffort(this.config, requested);
  }

  public async complete(request: AiCompletionRequest, signal?: AbortSignal): Promise<AiResponse> {
    const text: string[] = [];
    const reasoning: string[] = [];
    const toolCalls: ToolCall[] = [];
    let usage: Usage | undefined;

    for await (const chunk of this.run(request, signal)) {
      if (chunk.type === 'text-delta') text.push(chunk.text);
      else if (chunk.type === 'reasoning-delta') reasoning.push(chunk.text);
      else if (chunk.type === 'tool-call') toolCalls.push(chunk.call);
      else if (chunk.type === 'usage') usage = chunk.usage;
    }

    const response: {
      text: string;
      toolCalls?: readonly ToolCall[];
      reasoning?: string;
      usage?: Usage;
    } = { text: text.join('') };
    if (toolCalls.length > 0) response.toolCalls = toolCalls;
    if (reasoning.length > 0) response.reasoning = reasoning.join('');
    // The whole record, cache fields included: dropping them made a cached call's cost
    // read as its uncached remainder only.
    if (usage !== undefined) response.usage = usage;
    return response;
  }

  public stream(request: AiCompletionRequest, signal?: AbortSignal): AsyncIterable<ProviderChunk> {
    return this.run(request, signal);
  }

  /**
   * Read the cached prompt of `request` once more, so its five minutes start again.
   *
   * It goes through {@link run} like any call, so the system prompt, tool block, options and
   * content blocks up to the history mark come out the same as the original's, effort included:
   * changing the effort changes how the API renders the messages and would miss the cache.
   * The process is its own; the one pre-spawned for the next step is left alone. A tool the
   * model asks for is deferred like any other and dropped here with the reply.
   *
   * @returns What the call was billed, or `undefined` when nothing was sent or reported. A
   *   refresh that was cancelled or failed after the API reported its cost answers with that
   *   cost instead of rejecting: the next step usually cancels one, and it was still billed.
   */
  public async refreshPromptCache(
    request: AiCompletionRequest,
    signal?: AbortSignal,
  ): Promise<Usage | undefined> {
    const refresh = cacheRefreshRequest(request);
    if (refresh === undefined) return undefined;
    let usage: Usage | undefined;
    try {
      for await (const chunk of this.run(refresh, signal, { standalone: true })) {
        if (chunk.type === 'usage') usage = chunk.usage;
      }
    } catch (error) {
      if (usage === undefined) throw error;
      log.warn('claude agent sdk prompt cache refresh ended early', {
        usage,
        cancelled: signal?.aborted === true,
        error: String(error),
      });
      return usage;
    }
    log.action('claude agent sdk prompt cache refreshed', { usage });
    return usage;
  }

  /**
   * One turn: build the sandboxed query, translate its frames into {@link ProviderChunk}s.
   *
   * The caller's `AbortSignal` is bridged to an `AbortController` the SDK owns. That
   * indirection is required, not stylistic: the SDK's own transport signal fires only
   * after a stdin-EOF plus a grace window, so cancelling through it leaves a `claude`
   * process alive for seconds after the user pressed Stop. Aborting the controller we
   * passed in is the immediate path. The `finally` aborts unconditionally so a consumer
   * that stops iterating early — which `ResilientProvider` does on its idle timeout —
   * still takes the subprocess down with it.
   *
   * `standalone` keeps the call away from the warm process: it neither takes, replaces nor
   * abandons the one waiting for the run's next step.
   */
  private async *run(
    request: AiCompletionRequest,
    signal?: AbortSignal,
    { standalone = false }: { readonly standalone?: boolean } = {},
  ): AsyncIterable<ProviderChunk> {
    const { systemPrompt, content } = renderMessages(request.messages);
    const tools = request.tools ?? [];
    const effort = this.effortFor(request.reasoningEffort);
    const key = warmProcessKey(this.modelId, systemPrompt, tools, effort);
    // Everything fixed at spawn, built afresh per process: the MCP server instance is bound
    // to the process it is handed to, so a warm spawn gets its own.
    const buildOptions = async (
      abortController: AbortController,
    ): Promise<Record<string, unknown>> => {
      const options: Record<string, unknown> = {
        ...SANDBOX_OPTIONS,
        tools: [],
        settingSources: [],
        env: claudeProcessEnv(),
        model: this.modelId,
        abortController,
        includePartialMessages: true,
        systemPrompt: { type: 'custom', prompt: systemPrompt },
        hooks: { PreToolUse: [{ hooks: [deferToolExecution] }] },
      };
      options['effort'] = effort;
      if (tools.length > 0) {
        options['mcpServers'] = {
          [MCP_SERVER_NAME]: {
            type: 'sdk',
            name: MCP_SERVER_NAME,
            instance: await buildToolServer(tools, this.loadMcp),
          },
        };
      }
      return options;
    };

    const warm = standalone ? undefined : this.takeWarm(key);
    const controller = warm?.controller ?? new AbortController();
    const forwardAbort = (): void => {
      controller.abort();
    };
    if (signal?.aborted === true) forwardAbort();
    signal?.addEventListener('abort', forwardAbort, { once: true });

    const text: string[] = [];
    let truncated = false;
    let yieldedToolCall = false;
    let finished = false;
    const meter = new TurnUsageMeter();
    let usageReported = false;
    /** What a turn that never reached its `result` was billed. Nothing when nobody said. */
    const unreportedUsage = (): ProviderChunk[] => {
      const measured = usageReported ? undefined : meter.total();
      return measured === undefined ? [] : [{ type: 'usage', usage: measured }];
    };

    try {
      const { query } = await this.loadAgentSdk();
      let messages: AsyncIterable<AgentSdkMessage>;
      if (warm) {
        warm.feed(content);
        messages = warm.messages;
        log.debug('claude agent sdk call taken by a warm process');
      } else {
        // A text-only call keeps the plain string prompt it has always sent. A call with
        // pictures goes as ONE `SDKUserMessage` whose content carries the image blocks —
        // the only shape of `prompt` that can (see `renderMessages`).
        messages = query({
          prompt: typeof content === 'string' ? content : singleMessage(content),
          options: await buildOptions(controller),
        });
      }

      for await (const message of messages) {
        // Incremental deltas, so the editor renders as the model writes rather than in
        // one lump at the end.
        if (message.type === 'stream_event') {
          meter.observeEvent(message.event);
          const delta = message.event?.delta;
          if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
            text.push(delta.text);
            yield { type: 'text-delta', text: delta.text };
          } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            // Reasoning is routed to the reasoning panel and must never reach `text`.
            yield { type: 'reasoning-delta', text: delta.thinking };
          }
          continue;
        }
        if (message.type === 'assistant') {
          meter.observe(message.message.id, message.message.usage);
          // Tool calls come from the content blocks, not the result's singular
          // `deferred_tool_use` — see the module header on parallel calls.
          for (const block of message.message.content) {
            if (block.type === 'tool_use') {
              yieldedToolCall = true;
              yield {
                type: 'tool-call',
                call: {
                  id: block.id,
                  name: stripToolPrefix(block.name),
                  arguments: block.input,
                },
              };
            }
          }
          continue;
        }
        if (message.type === 'result') {
          // `error_max_turns` is not a failure here when it comes through as a `result`
          // message (rather than the stream-error path below): every `tool_use` block from
          // every `assistant` message this call streamed was already yielded above,
          // deferred — never executed, see the module header — by the time this result
          // arrives. See the `catch` block for why the SDK usually does not take this path.
          if (message.subtype !== 'success' && message.subtype !== 'error_max_turns') {
            if (Object.keys(message.modelUsage ?? {}).length > 0) {
              usageReported = true;
              yield { type: 'usage', usage: usageFromModelUsage(message.modelUsage ?? {}) };
            }
            throw classifyAgentSdkError(
              new Error(message.errors?.join('; ') ?? `Claude Code ended: ${message.subtype}`),
            );
          }
          truncated = message.stop_reason === 'max_tokens';
          usageReported = true;
          yield { type: 'usage', usage: usageFromModelUsage(message.modelUsage ?? {}) };
          log.debug('claude agent sdk turn finished', {
            terminalReason: message.terminal_reason,
            turns: message.num_turns,
            subtype: message.subtype,
          });
        }
      }
      finished = true;
      if (!standalone) this.prewarmAfter(key, query, buildOptions, tools, signal);
      yield* unreportedUsage();
      yield { type: 'done', text: text.join(''), ...(truncated ? { truncated } : {}) };
    } catch (error) {
      // A genuine user cancel must stay an AbortError so the retry loop and the
      // orchestrator report "cancelled" rather than retrying a stopped run.
      if (signal?.aborted === true) {
        yield* unreportedUsage();
        throw error;
      }
      // Measured against the real SDK (0.3.259): a turn-budget exhaustion does NOT reach
      // the `message.type === 'result'` handling above — the SDK's own query reader
      // catches its process-exit error internally and re-throws a wrapped "Claude Code
      // returned an error result" error out of the `for await`, before this generator ever
      // sees a `result` message for it. `maxTurns: 1` is deliberately tight (see
      // SANDBOX_OPTIONS), so a message proposing more than one parallel tool call routinely
      // costs the SDK more of its own internal turns to finish deferring all of them than
      // that budget allows — and every one of those tool calls was already yielded above,
      // deferred, never executed, before the throw. Discarding them as a hard failure threw
      // away an edit that had already landed correctly; only turn-exhaustion with nothing
      // usable produced (no tool call got out) is still a real failure worth retrying.
      if (yieldedToolCall && /reached maximum number of turns/i.test(String(error))) {
        log.debug(
          'claude agent sdk exhausted its turn budget after deferring tool calls; treating as done',
          { error: String(error) },
        );
        // This is the ordinary end of a multi-tool step, not a failure (see above), so the
        // next step is as predictable as after any other — and multi-tool steps are the
        // ones the pacing briefing asks for.
        finished = true;
        if (!standalone) {
          const { query } = await this.loadAgentSdk();
          this.prewarmAfter(key, query, buildOptions, tools, signal);
        }
        // No `result` arrived, so no `modelUsage`: report what the assistant frames
        // measured. A fabricated zero here read as a free call in the cost meter and an
        // empty context in the meter.
        yield* unreportedUsage();
        yield { type: 'done', text: text.join('') };
        return;
      }
      yield* unreportedUsage();
      throw classifyAgentSdkError(error);
    } finally {
      signal?.removeEventListener('abort', forwardAbort);
      controller.abort();
      // A cancelled or failed call is not a step whose successor is predictable.
      if (!finished && !standalone) this.dispose();
    }
  }
}

/**
 * The `PreToolUse` hook that keeps tool execution with FramePilot's orchestrator.
 *
 * `defer` is the SDK's own mechanism for handing a tool call back to the host: it stops
 * the turn before execution and finishes with `terminal_reason: 'tool_deferred'`. Denying
 * instead would let the model see a refusal and try something else, which is a different
 * conversation from the one the orchestrator is running.
 */
async function deferToolExecution(): Promise<HookOutput> {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'defer',
      permissionDecisionReason: 'FramePilot executes its own tools.',
    },
  };
}

interface HookOutput {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    permissionDecision: 'defer';
    permissionDecisionReason: string;
  };
}

/** The slice of `@anthropic-ai/claude-agent-sdk` this adapter uses. */
export interface AgentSdkModule {
  query(params: {
    prompt: string | AsyncIterable<AgentSdkUserMessage>;
    options: Record<string, unknown>;
  }): AgentSdkQuery;
}

/** The SDK query surface used to read its authenticated model catalog. */
export interface AgentSdkQuery extends AsyncIterable<AgentSdkMessage> {
  supportedModels?(): Promise<readonly AgentSdkModelInfo[]>;
  close?(): void;
}

/** Stable subset of the Agent SDK model record used by the model picker. */
export interface AgentSdkModelInfo {
  readonly value: string;
  readonly resolvedModel?: string;
  readonly displayName: string;
  readonly supportsEffort?: boolean;
  readonly supportedEffortLevels?: readonly string[];
}

/**
 * The SDK's row for "whatever the account defaults to". It resolves to a model that has a
 * row of its own, and its display name is "Default (recommended)" rather than the model's.
 */
const DEFAULT_MODEL_ALIAS = 'default';

const MODEL_CATALOG_TIMEOUT_MS = 15_000;

function waitForModelCatalogOnly(): AsyncIterable<AgentSdkUserMessage> {
  // Query initializes the signed-in CLI and reports supportedModels before it receives a
  // prompt. Keep the input pending so model discovery cannot run an inference request.
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<AgentSdkUserMessage>>(() => undefined),
    }),
  };
}

/** Read Claude Code's account-backed model list without running a model turn. */
export async function listClaudeAgentSdkModels(
  loadAgentSdk: () => Promise<AgentSdkModule> = defaultAgentSdkLoader,
): Promise<readonly AiModelOption[]> {
  log.action('Claude model catalog requested');
  let sdk: AgentSdkModule;
  try {
    sdk = await loadAgentSdk();
  } catch {
    log.warn('Claude Agent SDK could not be loaded for model discovery');
    throw new ProviderError(
      'Could not open Claude Code model discovery. Check that Claude Code is installed and signed in.',
      'network',
    );
  }
  const controller = new AbortController();
  const query = sdk.query({
    prompt: waitForModelCatalogOnly(),
    options: {
      ...SANDBOX_OPTIONS,
      env: claudeProcessEnv(),
      abortController: controller,
      systemPrompt: { type: 'custom', prompt: '' },
    },
  });
  if (typeof query.supportedModels !== 'function') {
    controller.abort();
    query.close?.();
    log.warn('Claude Agent SDK does not expose model discovery');
    throw new ProviderError(
      'The installed Claude Agent SDK cannot list available models. Update Claude Code and try again.',
      'bad_request',
    );
  }

  let rejectTimeout: (error: Error) => void = () => undefined;
  const timeoutResult = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject;
  });
  const timeout = setTimeout(() => {
    controller.abort();
    rejectTimeout(new Error('Claude model discovery timed out.'));
  }, MODEL_CATALOG_TIMEOUT_MS);
  timeout.unref?.();
  try {
    const catalog = await Promise.race([query.supportedModels(), timeoutResult]);
    const seen = new Set<string>();
    const options: AiModelOption[] = [];
    // The default alias goes last so the model keeps its own name when both rows are there.
    const named = catalog.filter((model) => model.value !== DEFAULT_MODEL_ALIAS);
    const aliased = catalog.filter((model) => model.value === DEFAULT_MODEL_ALIAS);
    // A CLI that reports effort at all leaves it off the models that take none (Haiku 4.5).
    const reportsEffort = catalog.some((model) => model.supportsEffort === true);
    for (const model of [...named, ...aliased]) {
      const id = model.resolvedModel?.trim() || model.value.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      options.push({
        id,
        label: model.displayName.trim() || id,
        ...(reportsEffort
          ? { reasoningEfforts: knownReasoningEfforts(model.supportedEffortLevels ?? []) }
          : {}),
      });
    }
    if (options.length === 0) {
      throw new ProviderError('Claude Code did not return any available models.', 'bad_request');
    }
    log.action('Claude model catalog loaded', { modelCount: options.length });
    return options;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (controller.signal.aborted) {
      log.warn('Claude model catalog request timed out');
      throw new ProviderError(
        'Claude model discovery timed out. Check your Claude Code login and try again.',
        'network',
      );
    }
    log.warn('Claude model catalog request failed');
    throw new ProviderError(
      'Could not load models from Claude Code. Run `claude login` and try again.',
      'network',
    );
  } finally {
    clearTimeout(timeout);
    controller.abort();
    query.close?.();
  }
}

/** The one user message a warm process is fed (the SDK's `SDKUserMessage`). */
export interface AgentSdkUserMessage {
  type: 'user';
  message: { role: 'user'; content: AgentSdkPromptContent };
  parent_tool_use_id: null;
  session_id: string;
}

/** The SDK's user message around one prompt's content. */
function userMessage(content: AgentSdkPromptContent): AgentSdkUserMessage {
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: '',
  };
}

/** A prompt of exactly one user message, for content a plain string cannot carry. */
async function* singleMessage(content: AgentSdkPromptContent): AsyncGenerator<AgentSdkUserMessage> {
  yield userMessage(content);
}

interface AgentSdkMessage {
  type: string;
  subtype?: string;
  event?: {
    type?: string;
    /** On `message_start`. */
    message?: { id?: string; usage?: AssistantUsage };
    /** On `message_delta`. */
    usage?: AssistantUsage;
    delta?: { type?: string; text?: string; thinking?: string };
  };
  message: {
    id?: string;
    content: { type: string; id: string; name: string; input: Record<string, unknown> }[];
    usage?: AssistantUsage;
  };
  errors?: string[];
  stop_reason?: string | null;
  terminal_reason?: string;
  num_turns?: number;
  modelUsage?: Record<string, ModelUsageEntry>;
}

/**
 * Module specifiers held as variables so the bundler cannot follow them.
 *
 * This is what keeps a Node-only package out of the web-editor's Rollup graph. Writing the
 * package name as a literal inside the dynamic import would be statically analyzable, and
 * Vite would pull a 1.5 MB module that spawns subprocesses into the browser build — the same
 * class of failure that already needed a bespoke `resolveId` plugin for
 * `@anthropic-ai/sdk`'s subpaths. `renderer-bundle-boundary.test.ts` asserts this file
 * carries no static import of either package.
 */
const AGENT_SDK_SPECIFIER = '@anthropic-ai/claude-agent-sdk';
const MCP_SDK_SPECIFIER = '@modelcontextprotocol/sdk/server/index.js';
const MCP_TYPES_SPECIFIER = '@modelcontextprotocol/sdk/types.js';

const defaultAgentSdkLoader = async (): Promise<AgentSdkModule> =>
  (await import(/* @vite-ignore */ AGENT_SDK_SPECIFIER)) as unknown as AgentSdkModule;

const defaultMcpLoader = async (): Promise<McpModule> => {
  const [server, types] = await Promise.all([
    import(/* @vite-ignore */ MCP_SDK_SPECIFIER),
    import(/* @vite-ignore */ MCP_TYPES_SPECIFIER),
  ]);
  return {
    Server: (server as { Server: McpModule['Server'] }).Server,
    ListToolsRequestSchema: (types as { ListToolsRequestSchema: unknown }).ListToolsRequestSchema,
    CallToolRequestSchema: (types as { CallToolRequestSchema: unknown }).CallToolRequestSchema,
  };
};
