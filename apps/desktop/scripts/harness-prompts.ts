/**
 * `--save-prompts`: the exact text of every model request a harness run sends.
 *
 * A debugging aid of the headless harness only. The desktop app has no counterpart, so the
 * rule that `agent-run.ts` mirrors `electron/main.ts` does not cover this file.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildRequestManifest,
  type AiCompletionRequest,
  type AiImage,
  type AiProvider,
  type ContextManifest,
  type ToolDescriptor,
} from '@framepilot/ai-sdk';

/** One line of `index.json`. */
export interface SavedPrompt {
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

/** `007-turn_1_assistant_seg-2.md`: call order first, then the id made safe for a file name. */
export function promptFileName(n: number, requestId: string): string {
  const safeId = requestId.replace(/[^A-Za-z0-9._-]+/g, '_');
  return `${String(n).padStart(CALL_NUMBER_DIGITS, '0')}-${safeId}.md`;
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
 * Writes each request as it is sent, so a run the watchdog kills still leaves its prompts.
 *
 * A provider is not told the request id; only the run's `context_usage` manifests carry it, and
 * they reach the host before, during or after the call. Order therefore cannot pair them. The
 * input estimate can: the manifest computes it from the same request, so it is recomputed here
 * and the oldest unnamed call with that figure takes the id.
 */
export class PromptRecorder {
  private readonly saved: SavedPrompt[] = [];
  private readonly estimates: number[] = [];
  private readonly sent = new WeakSet<AiCompletionRequest>();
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
      this.saved[index] = { ...call, requestId };
      this.writeIndex();
    });
  }

  /**
   * `provider` with every request saved before it is sent. A proxy, so its name, model and any
   * other member still read as the provider's own, and a missing `stream` stays missing.
   */
  public wrap(provider: AiProvider, fixedEffort?: string): AiProvider {
    return new Proxy(provider, {
      get: (target, property) => {
        const member: unknown = Reflect.get(target, property, target);
        if (typeof member !== 'function') return member;
        if (property !== 'complete' && property !== 'stream') return member.bind(target) as unknown;
        return (request: AiCompletionRequest, signal?: AbortSignal): unknown => {
          this.record(request, fixedEffort);
          return member.call(target, request, signal) as unknown;
        };
      },
    });
  }

  private record(request: AiCompletionRequest, fixedEffort: string | undefined): void {
    // The resilience wrapper retries with the same request object: one request, one file.
    if (this.sent.has(request)) return;
    const n = this.saved.length + 1;
    const estimate = estimatedInputOf(request);
    const requestId = this.takeEarlyId(estimate) ?? UNLABELLED_REQUEST;
    this.sent.add(request);
    this.estimates.push(estimate);
    this.saved.push(describePrompt(n, requestId, request));
    this.guard(() => {
      writeFileSync(
        path.join(this.dir, promptFileName(n, requestId)),
        formatPrompt(request, fixedEffort),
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
    writeFileSync(path.join(this.dir, 'index.json'), `${JSON.stringify(this.saved, null, 2)}\n`);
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
