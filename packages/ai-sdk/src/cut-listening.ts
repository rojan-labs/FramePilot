/**
 * @framepilot/ai-sdk/cut-listening: a run hears its own cuts.
 *
 * WHY: a run cut a podcast on the transcript's word times, which are up to half a second off, and
 * lost the last word of sentence after sentence. Every check it had read the same transcript, so
 * every check passed (ADR 0218). The recording knows better, and listening to one edge costs the
 * engine two or three seconds (`audio/listening.py`).
 *
 * The listening happens beside the run, not in its way. After each edit the cuts nobody has heard
 * are sent off a few at a time, and what comes back is on the critic's next reading of the cut.
 * Cuts the editor made before the run are left alone: they are the editor's.
 */
import { createLogger } from '@framepilot/shared-types';
import type { Project } from '@framepilot/timeline-schema';
import { edgeQuestionKey, heardClips, type HeardEdges, type SpeechEdge } from './heard-speech.js';
import type { SourcePauses } from './pauses.js';
import type { TemporalEvidenceAcquirer } from './temporal-evidence-client.js';
import {
  MAX_SPEECH_EDGES,
  TEMPORAL_EVIDENCE_VERSION,
  type SpeechEdgeAnswer,
  type SpeechEdgeQuestion,
  type TemporalEvidenceBatch,
  type TemporalEvidenceRequest,
} from './temporal-review.js';

const log = createLogger('ai-sdk:cut-listening');

/**
 * Cuts sent off together. The engine measures one batch at a time, so a review of the same edit
 * waits behind this many, up to about 25 seconds.
 */
const EDGES_AT_ONCE = 8;

/** What a run has heard at its cuts. */
export interface CutsHeard {
  readonly answers: HeardEdges;
  /** Why some cuts could not be listened to, in the editor's words. */
  readonly unavailable?: string;
}

/**
 * The questions a project's speech cuts raise, one per edge, each asked once.
 *
 * @param project - The project whose clips are read.
 * @param pauses - Where each recording's speech stops, when it was measured.
 * @param wanted - Limits which edges are asked about.
 */
export function cutQuestions(
  project: Project,
  pauses?: SourcePauses,
  wanted: (edge: SpeechEdge) => boolean = () => true,
): ReadonlyMap<string, SpeechEdgeQuestion> {
  const questions = heardClips(project, pauses)
    .flatMap(({ start, end }) => [start, end])
    .flatMap((edge) => (edge.question !== undefined && wanted(edge) ? [edge.question] : []));
  return new Map(questions.map((question) => [edgeQuestionKey(question), question]));
}

/** The engine requests for a list of questions, in order. */
export function cutRequests(
  questions: readonly SpeechEdgeQuestion[],
  projectRevision: number,
): readonly Extract<TemporalEvidenceRequest, { kind: 'speech_edges' }>[] {
  const requests = [];
  for (let from = 0; from < questions.length; from += MAX_SPEECH_EDGES) {
    requests.push({
      schemaVersion: TEMPORAL_EVIDENCE_VERSION,
      requestId: `cuts-${String(from)}`,
      projectRevision,
      reason: 'Hear whether the words at these cuts are whole',
      kind: 'speech_edges' as const,
      edges: questions.slice(from, from + MAX_SPEECH_EDGES),
    });
  }
  return requests;
}

/** The answers in a batch, by the question each one is to. */
export function cutAnswers(
  requests: ReturnType<typeof cutRequests>,
  batch: Pick<TemporalEvidenceBatch, 'results'>,
): HeardEdges {
  const answers: Record<string, SpeechEdgeAnswer> = {};
  for (const request of requests) {
    const result = batch.results.find(({ requestId }) => requestId === request.requestId);
    if (result?.kind !== 'speech_edges') continue;
    request.edges.forEach((question, index) => {
      const answer = result.samples[index];
      if (answer !== undefined) answers[edgeQuestionKey(question)] = answer;
    });
  }
  return answers;
}

/** The cuts of `project` heard to lose words, by question. */
function losingWords(
  project: Project,
  pauses: SourcePauses | undefined,
  answers: HeardEdges,
): readonly string[] {
  return heardClips(project, pauses, undefined, answers)
    .flatMap(({ start, end }) => [start, end])
    .flatMap((edge) =>
      edge.lost === undefined || edge.question === undefined
        ? []
        : [edgeQuestionKey(edge.question)],
    );
}

/** Listens to one run's cuts as it makes them. */
export class CutListener {
  private readonly answers: Record<string, SpeechEdgeAnswer> = {};
  /** Every question sent, answered or not: one that failed is not asked again in the run. */
  private readonly asked: Set<string>;
  /** The lost words the model has been shown. */
  private shown: ReadonlySet<string> = new Set();
  private unavailable: string | undefined;
  private listening: Promise<void> | undefined;
  private latest: { readonly project: Project; readonly pauses: SourcePauses | undefined };

  /**
   * @param acquire - The host's evidence route.
   * @param before - The project the run started from, whose own cuts are not this run's.
   * @param pauses - Where each recording's speech stops, when it was measured.
   * @param signal - Ends the listening with the run.
   */
  public constructor(
    private readonly acquire: TemporalEvidenceAcquirer,
    before: Project,
    pauses: SourcePauses | undefined,
    private readonly signal: AbortSignal,
  ) {
    this.latest = { project: before, pauses };
    this.asked = new Set(cutQuestions(before, pauses).keys());
  }

  /** What has been heard so far. */
  public heard(): CutsHeard {
    return {
      answers: this.answers,
      ...(this.unavailable === undefined ? {} : { unavailable: this.unavailable }),
    };
  }

  /** Note that the model is about to read what {@link heard} says about the cut. */
  public markShown(): void {
    const { project, pauses } = this.latest;
    this.shown = new Set(losingWords(project, pauses, this.answers));
  }

  /** Listen to the cuts of `project` nobody has heard yet, without waiting for them. */
  public follow(project: Project, pauses: SourcePauses | undefined): void {
    this.latest = { project, pauses };
    this.listening ??= this.listen().finally(() => {
      this.listening = undefined;
    });
  }

  /** Whether cuts are still being listened to. */
  public get busy(): boolean {
    return this.listening !== undefined;
  }

  /**
   * Wait for the cuts still being listened to, or until `signal` aborts.
   *
   * @returns True when words were heard to be lost that the model has not been shown.
   */
  public async settle(signal: AbortSignal): Promise<boolean> {
    if (this.listening !== undefined && !signal.aborted) {
      let stopWaiting = (): void => undefined;
      const gaveUp = new Promise<void>((resolve) => {
        stopWaiting = resolve;
        signal.addEventListener('abort', stopWaiting, { once: true });
      });
      await Promise.race([this.listening, gaveUp]);
      signal.removeEventListener('abort', stopWaiting);
    }
    const { project, pauses } = this.latest;
    return losingWords(project, pauses, this.answers).some((key) => !this.shown.has(key));
  }

  private async listen(): Promise<void> {
    while (!this.signal.aborted) {
      // Read again each time round: the cuts may have moved while the last few were heard.
      const { project, pauses } = this.latest;
      const next = [...cutQuestions(project, pauses)]
        .filter(([key]) => !this.asked.has(key))
        .slice(0, EDGES_AT_ONCE);
      if (next.length === 0) return;
      for (const [key] of next) this.asked.add(key);
      const requests = cutRequests(
        next.map(([, question]) => question),
        project.timeline.revision ?? 0,
      );
      try {
        const answers = cutAnswers(requests, await this.acquire(project, requests, this.signal));
        Object.assign(this.answers, answers);
        log.action('cuts listened to', {
          cuts: next.length,
          losingWords: Object.values(answers).filter(({ missing }) => missing.length > 0).length,
        });
      } catch (error) {
        if (this.signal.aborted) return;
        // Not hearing a cut costs the run a fact, never the edit.
        this.unavailable = withoutTransport(error);
        log.warn('cuts not listened to', { cuts: next.length, error: String(error) });
      }
    }
  }
}

/** The engine's own sentence, without the client's "rejected the batch (422):" in front. */
function withoutTransport(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^.*? \(\d{3}\): /, '');
}
