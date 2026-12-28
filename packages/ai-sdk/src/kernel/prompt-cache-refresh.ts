/**
 * @framepilot/ai-sdk/kernel/prompt-cache-refresh — keeps a run's cached prompt alive while the
 * run waits between two model calls.
 *
 * The provider drops a cached prompt five minutes after it was last read, and writing it again
 * costs 12.5 times what reading it does. In a recorded run one step removed a background for
 * 359 s and the next call wrote 106,630 tokens again. A small request that reads the same
 * prompt restarts the five minutes, so a wait that gets close to the limit sends one.
 *
 * The clock counts from when a call STARTED, not from when it answered: the prompt is read when
 * the call starts, and a step that thinks for two minutes has used up two of the five.
 */
import { createLogger } from '@framepilot/shared-types';
import { realTimers, type TimerApi } from '../reliability/timeout.js';

const log = createLogger('ai-sdk:kernel:prompt-cache-refresh');

/** How long after the prompt was last read it is read again. A minute short of the lifetime. */
export const PROMPT_CACHE_REFRESH_MS = 240_000;

/** How long the provider keeps a cached prompt that nobody reads. */
export const PROMPT_CACHE_LIFETIME_MS = 300_000;

/**
 * How many refreshes one wait may spend while the run's own tools work. A refresh costs a tenth
 * of the prompt's input price and writing the prompt again costs 1.25 times it, so past about
 * twelve the refreshes have cost more than the write they avoid. The last goes out at 48 minutes.
 */
export const PROMPT_CACHE_REFRESH_LIMIT = 12;

/**
 * How many of those one question may spend while the editor has not answered it. The last goes
 * out about 12 minutes in. Past that the editor has probably walked away, and must not be billed
 * for it.
 */
export const PROMPT_CACHE_EDITOR_REFRESH_LIMIT = 3;

export interface PromptCacheRefresherOptions<Request> {
  /** Reads the cached prompt of `request`. A rejection is logged and ends this wait's refreshes. */
  readonly refresh: (request: Request, signal: AbortSignal) => Promise<void>;
  /** The run's own signal: once aborted, nothing is sent and nothing is scheduled. */
  readonly signal?: AbortSignal | undefined;
  readonly timers?: TimerApi | undefined;
  readonly now?: (() => number) | undefined;
}

/** Reads a run's cached prompt again while the run waits between two model calls. */
export class PromptCacheRefresher<Request> {
  private readonly timers: TimerApi;
  private readonly now: () => number;
  private timer: { readonly handle: unknown } | undefined;
  private inFlight: AbortController | undefined;
  /** When the cached prompt was last read, as far as this run knows. */
  private lastReadAt = 0;
  /** The request whose prompt this wait keeps alive; unset once the wait has given up. */
  private watched: { readonly request: Request } | undefined;
  /** Refreshes sent in this wait. */
  private refreshes = 0;
  /** Refreshes sent since the open question was asked; unset while none is open. */
  private refreshesForEditor: number | undefined;

  public constructor(private readonly options: PromptCacheRefresherOptions<Request>) {
    this.timers = options.timers ?? realTimers;
    this.now = options.now ?? Date.now;
    options.signal?.addEventListener('abort', this.cancel, { once: true });
  }

  /** A real model call is starting: it reads the prompt itself, so any refresh gives way to it. */
  public callStarted(): void {
    this.cancel();
    this.lastReadAt = this.now();
  }

  /** The call answered and the run now waits on something else: watch the prompt it sent. */
  public callEnded(request: Request): void {
    this.cancel();
    this.refreshes = 0;
    this.watched = { request };
    this.schedule();
  }

  /**
   * Run `answer` as a wait on the editor, which has the lower limit. Tools the step runs before
   * and after the question count as the run's own work.
   */
  public async whileEditorAnswers<Answer>(answer: () => Promise<Answer>): Promise<Answer> {
    this.refreshesForEditor = 0;
    try {
      return await answer();
    } finally {
      this.refreshesForEditor = undefined;
      // The question may have used up its refreshes while the prompt is still cached.
      if (this.timer === undefined && this.inFlight === undefined) this.schedule();
    }
  }

  /** Stop watching and abort a refresh in flight. Safe to call at any time. */
  public readonly cancel = (): void => {
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer.handle);
    this.timer = undefined;
    this.inFlight?.abort();
    this.inFlight = undefined;
    this.watched = undefined;
  };

  private schedule(): void {
    if (this.watched === undefined || this.options.signal?.aborted === true) return;
    if (this.refreshes >= PROMPT_CACHE_REFRESH_LIMIT) return;
    if ((this.refreshesForEditor ?? 0) >= PROMPT_CACHE_EDITOR_REFRESH_LIMIT) return;
    const { request } = this.watched;
    const delay = this.lastReadAt + PROMPT_CACHE_REFRESH_MS - this.now();
    // A call that ran this long leaves no room: most steps finish in seconds, and a refresh
    // sent now would only be aborted by the next call.
    if (delay <= 0) return;
    this.timer = {
      handle: this.timers.setTimeout(() => {
        this.timer = undefined;
        void this.refreshNow(request);
      }, delay),
    };
  }

  private async refreshNow(request: Request): Promise<void> {
    const startedAt = this.now();
    // The machine slept through the lifetime. The cache is gone, and a refresh would pay for
    // writing it on a run that may not call again.
    if (startedAt - this.lastReadAt >= PROMPT_CACHE_LIFETIME_MS) {
      log.debug('prompt cache already lapsed; not refreshed');
      this.watched = undefined;
      return;
    }
    const controller = new AbortController();
    this.inFlight = controller;
    this.refreshes += 1;
    if (this.refreshesForEditor !== undefined) this.refreshesForEditor += 1;
    log.action('prompt cache refresh', { refresh: this.refreshes });
    try {
      await this.options.refresh(request, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        log.warn('prompt cache refresh failed; the next step may write the prompt again', {
          error: error instanceof Error ? error.message : String(error),
        });
        this.inFlight = undefined;
        this.watched = undefined;
      }
      return;
    }
    if (controller.signal.aborted) return;
    this.inFlight = undefined;
    this.lastReadAt = startedAt;
    this.schedule();
  }
}
