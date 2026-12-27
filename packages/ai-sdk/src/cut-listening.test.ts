/**
 * A run hears its own cuts (ADR 0218).
 *
 * The transcript is timed early, as the podcast baseline's was: it puts "human" inside a clip
 * that stops before the word is spoken. The engine is faked as someone who heard the recording.
 */
import { describe, expect, it, vi } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { critique, standingFindings, type CriticCheck } from './critic.js';
import { CutListener, cutQuestions } from './cut-listening.js';
import { planListening } from './edit-listening.js';
import { edgeQuestionKey, type HeardEdges } from './heard-speech.js';
import type { AiEvent } from './events.js';
import { Orchestrator } from './orchestrator.js';
import type { AiCompletionRequest, AiProvider, AiResponse } from './providers/types.js';
import { createSidecarExecutor } from './sidecar-executor.js';
import type { TemporalEvidenceAcquirer } from './temporal-evidence-client.js';
import type { SpeechEdgeAnswer, SpeechEdgeQuestion } from './temporal-review.js';

const WORDS: readonly (readonly [string, number, number])[] = [
  ['good', 9.0, 9.3],
  ['to', 9.3, 9.4],
  ['know', 9.4, 9.7],
  ["you're", 9.7, 9.9],
  ['human.', 9.9, 10.2],
  ['Thanks,', 11.0, 11.4],
  ['I', 11.4, 11.5],
  ['think', 11.5, 11.9],
  ['so.', 11.9, 12.2],
];

const clip = (id: string, start: number, sourceStart: number, sourceEnd: number, speed = 1) => ({
  id,
  trackId: 'v1',
  assetId: 'talk',
  start,
  end: start + (sourceEnd - sourceStart) / speed,
  sourceStart,
  sourceEnd,
  speed,
  effects: [],
  keyframes: [],
});

const edit = (...clips: readonly ReturnType<typeof clip>[]): Project =>
  parseProject({
    id: 'p',
    name: 'Talk',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [{ id: 'talk', path: 'media/talk.mp4', kind: 'video', durationSeconds: 60 }],
    timeline: { tracks: [{ id: 'v1', type: 'video', clips }], revision: 3 },
    transcript: WORDS.map(([word, start, end]) => ({ word, start, end, assetId: 'talk' })),
    aiMemory: {},
    history: [],
  });

/** Opens in silence, stops at 10.3 s: after "human." in the transcript, before it in the sound. */
const EARLY_STOP = edit(clip('answer', 0, 8, 10.3));
const PAUSES = { talk: [[7, 9]] as const };

const WHOLE: SpeechEdgeAnswer = { heard: ['whole'], missing: [], wholeAt: undefined };
const HUMAN_LOST: SpeechEdgeAnswer = {
  heard: ['to', 'know', "you're"],
  missing: ['human.'],
  wholeAt: 11.0,
};

/** Answers every question as `ear` says, and remembers what it was asked. */
function engine(ear: (question: SpeechEdgeQuestion) => SpeechEdgeAnswer) {
  const asked: SpeechEdgeQuestion[] = [];
  const batches: number[] = [];
  const acquire: TemporalEvidenceAcquirer = async (_project, requests) => {
    const edges = requests.flatMap((r) => (r.kind === 'speech_edges' ? [...r.edges] : []));
    asked.push(...edges);
    batches.push(edges.length);
    return {
      renderSettings: SETTINGS,
      results: requests.flatMap((r) =>
        r.kind === 'speech_edges'
          ? [
              {
                schemaVersion: 1 as const,
                requestId: r.requestId,
                projectRevision: r.projectRevision,
                kind: 'speech_edges' as const,
                renderSettings: null,
                samples: r.edges.map(ear),
              },
            ]
          : [],
      ),
    };
  };
  return { acquire, asked, batches };
}

const SETTINGS = {
  identity: 'temporal-evidence:1920x1080@30:captions=true',
  presetId: 'temporal-evidence',
  width: 1920,
  height: 1080,
  fps: 30,
  burnCaptions: true,
};

const losesHuman = (question: SpeechEdgeQuestion): SpeechEdgeAnswer =>
  question.side === 'end' && question.sourceSeconds === 10.3 ? HUMAN_LOST : WHOLE;

const answersFor = (
  project: Project,
  ear: (question: SpeechEdgeQuestion) => SpeechEdgeAnswer,
): HeardEdges =>
  Object.fromEntries([...cutQuestions(project)].map(([key, question]) => [key, ear(question)]));

const wordsHeard = (project: Project, answers?: HeardEdges): CriticCheck =>
  critique(project, answers === undefined ? {} : { cutsHeard: { answers } }).checks.find(
    ({ id }) => id === 'words_heard',
  )!;

const never = new AbortController().signal;
const listenerOn = (acquire: TemporalEvidenceAcquirer, before: Project = edit()): CutListener =>
  new CutListener(acquire, before, undefined, never);

describe('which cuts there is something to listen for at', () => {
  it('asks about the edges that are not in a measured pause', () => {
    expect([...cutQuestions(EARLY_STOP, PAUSES).values()]).toEqual([
      {
        assetId: 'talk',
        side: 'end',
        sourceSeconds: 10.3,
        words: ['to', 'know', "you're", 'human.'],
      },
    ]);
  });

  it('asks about a cut through a word the transcript drew out over seconds', () => {
    const drawn = parseProject({
      ...EARLY_STOP,
      transcript: [{ word: 'human.', start: 8.2, end: 14, assetId: 'talk' }],
    });
    expect([...cutQuestions(drawn, PAUSES).values()]).toMatchObject([{ words: ['human.'] }]);
  });

  it('asks nothing where the recording plays straight on across two clips', () => {
    const split = edit(clip('a', 0, 8, 10), clip('b', 2, 10, 12.5));
    expect(
      [...cutQuestions(split, PAUSES).values()].map(({ sourceSeconds }) => sourceSeconds),
    ).toEqual([12.5]);
  });

  it('says what the clip against the cut goes on to play', () => {
    const jumped = edit(clip('a', 0, 8, 10.3), clip('b', 2.3, 10.9, 12.5));
    const [end, start] = [...cutQuestions(jumped, PAUSES).values()];
    expect(end).toMatchObject({ side: 'end', beside: [10.9, 12.5] });
    expect(start).toMatchObject({
      side: 'start',
      beside: [8, 10.3],
      words: ['Thanks,', 'I', 'think', 'so.'],
    });
  });
});

describe('what the critic says about a cut somebody listened to', () => {
  it('names the lost word and the one trim that keeps it', () => {
    expect(wordsHeard(EARLY_STOP, answersFor(EARLY_STOP, losesHuman))).toMatchObject({
      status: 'fail',
      detail:
        'Listened to, 1 edge(s) cut off words: at 2.3s "human." (stop 0.7s later to keep it).',
    });
  });

  it('counts the trim in timeline seconds on a sped-up clip', () => {
    const fast = edit(clip('answer', 0, 8, 10.3, 2));
    expect(wordsHeard(fast, answersFor(fast, losesHuman)).detail).toContain('stop 0.35s later');
  });

  it('believes the sound over the word times, whichever way they disagree', () => {
    // 10.05 s is inside "human." by the transcript.
    const inside = edit(clip('a', 0, 8, 10.05), clip('b', 2.05, 11.45, 12.5));
    const severed = (answers: HeardEdges): string | undefined =>
      critique(inside, { cutsHeard: { answers } }).checks.find(({ id }) => id === 'word_severed')
        ?.status;
    expect(severed({})).toBe('fail');
    expect(severed(answersFor(inside, () => WHOLE))).toBe('pass');
  });

  it('leaves alone a word of the next sentence that is not heard', () => {
    // The transcript puts "Thanks," at the end of the clip; nobody hears it start.
    const early = edit(clip('answer', 0, 8, 11.35));
    const answers = answersFor(early, ({ side }) =>
      side === 'end' ? { heard: ['human.'], missing: ['Thanks,'], wholeAt: 11.8 } : WHOLE,
    );
    expect(wordsHeard(early, answers).status).toBe('pass');
    expect(standingFindings(early, { cutsHeard: { answers } }).join(' ')).not.toContain('Thanks');
  });

  it('says nothing was listened to, and why, rather than passing the cuts', () => {
    expect(wordsHeard(EARLY_STOP).status).toBe('skipped');
    const report = critique(EARLY_STOP, {
      cutsHeard: { answers: {}, unavailable: 'The speech model is not set up.' },
    });
    expect(report.checks.find(({ id }) => id === 'words_heard')).toMatchObject({
      status: 'skipped',
      detail: 'The speech model is not set up.',
    });
  });

  it('is quiet in front of the model when every word is whole', () => {
    const answers = answersFor(EARLY_STOP, () => WHOLE);
    expect(standingFindings(EARLY_STOP, { cutsHeard: { answers } }).join(' ')).not.toMatch(
      /listen/i,
    );
  });
});

describe('listening while the run edits', () => {
  it('hears a new cut without being waited for, and knows the model has not seen it', async () => {
    const { acquire } = engine(losesHuman);
    const listener = listenerOn(acquire);
    listener.follow(EARLY_STOP, undefined);
    expect(listener.busy).toBe(true);

    expect(await listener.settle(never)).toBe(true);
    expect(wordsHeard(EARLY_STOP, listener.heard().answers).status).toBe('fail');

    listener.markShown();
    expect(await listener.settle(never)).toBe(false);
  });

  it('never asks about a cut twice, wherever the clip has moved to', async () => {
    const { acquire, asked } = engine(losesHuman);
    const listener = listenerOn(acquire);
    listener.follow(EARLY_STOP, undefined);
    await listener.settle(never);
    const first = asked.length;

    listener.follow(edit(clip('answer', 30, 8, 10.3)), undefined);
    await listener.settle(never);
    expect(asked).toHaveLength(first);

    // Trimmed, the edge is a new sound.
    listener.follow(edit(clip('answer', 30, 8, 11)), undefined);
    expect(await listener.settle(never)).toBe(false);
    expect(asked).toHaveLength(first + 1);
  });

  it('leaves the cuts the editor had already made alone', async () => {
    const { acquire, asked } = engine(losesHuman);
    const listener = listenerOn(acquire, EARLY_STOP);
    listener.follow(EARLY_STOP, undefined);
    expect(await listener.settle(never)).toBe(false);
    expect(asked).toEqual([]);
  });

  it('sends a long cut off a few edges at a time', async () => {
    const many = edit(
      ...Array.from({ length: 6 }, (_, i) =>
        clip(`c${String(i)}`, i * 5, 8.5 + i / 100, 10.3 + i / 100),
      ),
    );
    const { acquire, batches } = engine(() => WHOLE);
    const listener = listenerOn(acquire);
    listener.follow(many, undefined);
    await listener.settle(never);
    expect(batches).toEqual([8, 4]);
  });

  it('costs the run nothing but the fact when the engine cannot listen', async () => {
    const acquire = vi.fn<TemporalEvidenceAcquirer>(() =>
      Promise.reject(
        new Error(
          'Temporal evidence engine rejected the batch (422): Nothing was listened to: no model.',
        ),
      ),
    );
    const listener = listenerOn(acquire);
    listener.follow(EARLY_STOP, undefined);
    expect(await listener.settle(never)).toBe(false);
    expect(listener.heard().unavailable).toBe('Nothing was listened to: no model.');
    // Not asked again on the next edit.
    listener.follow(EARLY_STOP, undefined);
    await listener.settle(never);
    expect(acquire).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when the wait is over', async () => {
    const listener = listenerOn(() => new Promise(() => undefined));
    listener.follow(EARLY_STOP, undefined);
    expect(await listener.settle(AbortSignal.timeout(5))).toBe(false);
  });
});

class ScriptedProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public readonly modelId = 'mock';
  private index = 0;
  public callCount = 0;
  public readonly requests: AiCompletionRequest[] = [];

  public constructor(private readonly responses: readonly AiResponse[]) {}

  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.callCount += 1;
    this.requests.push(request);
    const response = this.responses[Math.min(this.index, this.responses.length - 1)]!;
    this.index += 1;
    return response;
  }
}

describe('a run that cuts speech', () => {
  const trimThenDone = () =>
    new ScriptedProvider([
      {
        text: 'Ending on the answer',
        toolCalls: [{ id: 'cut', name: 'trim_clip', arguments: { clipId: 'answer', end: 2.3 } }],
      },
      { text: 'It ends on "you\'re human."' },
    ]);
  const runOn = async (ear: (question: SpeechEdgeQuestion) => SpeechEdgeAnswer) => {
    const { acquire } = engine(ear);
    const provider = trimThenDone();
    const events: AiEvent[] = [];
    const stream = new Orchestrator(provider).streamEditorRun(
      { project: edit(clip('answer', 0, 8, 12.3)), userPrompt: 'End on the answer' },
      { conversationId: 'cuts', turnId: 'cuts', runId: 'cuts' },
      { route: 'agent', agentOptions: { maxSteps: 4, autoRepair: false } },
      { temporalEvidence: acquire },
    );
    for await (const event of stream) events.push(event);
    return { provider, events };
  };

  it('is told before it finishes that the cut lost the word it says it ends on', async () => {
    const { provider, events } = await runOn(losesHuman);
    const last = JSON.stringify(provider.requests.at(-1)?.messages);
    expect(last).toContain('Words heard whole at the cuts');
    expect(last).toContain('stop 0.7s later to keep it');
    // One more turn, not a loop: the model said it was done again and the run ended.
    expect(provider.callCount).toBe(3);
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'completed' });
    // The report says it too, since the word is still lost.
    expect(JSON.stringify(events)).toContain('cut off words');
  });

  it('hears nothing about a cut that keeps its words', async () => {
    const { provider, events } = await runOn(() => WHOLE);
    expect(JSON.stringify(provider.requests)).not.toContain('Words heard whole');
    expect(JSON.stringify(events)).not.toContain('cut off words');
  });
});

describe('listen_to_edit', () => {
  const run = async (project: Project, args: Record<string, unknown> = {}) => {
    let requests: readonly Record<string, unknown>[] = [];
    const { acquire } = engine(losesHuman);
    const executor = createSidecarExecutor({
      baseUrl: 'http://x',
      fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { requests: Record<string, unknown>[] };
        requests = body.requests;
        const batch = await acquire(project, body.requests as never);
        const mix = {
          schemaVersion: 1,
          requestId: 'mix',
          projectRevision: 3,
          kind: 'speech',
          renderSettings: SETTINGS,
          words: [
            { word: 'good', start: 1.2, end: 1.5 },
            { word: 'to', start: 1.5, end: 1.6 },
            { word: "you're", start: 1.9, end: 2.2 },
            { word: 'Thanks,', start: 2.4, end: 2.8 },
          ],
        };
        const answer = { ...batch, results: [mix, ...batch.results] };
        return {
          ok: true,
          status: 200,
          json: async () => answer,
          text: async () => '',
        } as Response;
      }) as typeof fetch,
    });
    const outcome = await executor.run(
      { id: 'c1', name: 'listen_to_edit', arguments: args },
      { project },
    );
    return { outcome, requests };
  };

  it('reads back what is said, broken at the cut, with the words the cut loses first', async () => {
    const project = edit(clip('a', 0, 8, 10.3), clip('b', 2.3, 11, 12.5));
    const { outcome } = await run(project);
    expect(outcome).toMatchObject({
      status: 'completed',
      summary: 'Listened to the edit: 1 cut(s) lose words',
    });
    expect((outcome.data as { reading: string }).reading.split('\n')).toEqual([
      'Cuts that lose words:',
      '2.3s: the speech stops before "human." is heard (it ends on "to know you\'re"). 0.7s later keeps it.',
      'No pause at the cut, words whole: 0s, 2.3s, 3.8s.',
      'Heard, in timeline seconds:',
      "1.2 good to you're",
      '2.4 Thanks,',
    ]);
  });

  it('listens to the stretch it was asked for, and only the cuts in it', async () => {
    const project = edit(clip('a', 0, 8, 10.3), clip('b', 10, 11, 12.5));
    const { requests } = await run(project, { startSeconds: 9, endSeconds: 11 });
    expect(requests).toEqual([
      expect.objectContaining({ kind: 'speech', startFrame: 270, endFrame: 330 }),
      expect.objectContaining({
        kind: 'speech_edges',
        edges: [expect.objectContaining({ side: 'start', sourceSeconds: 11 })],
      }),
    ]);
  });

  it('answers a range past the end with the remedy', () => {
    expect(planListening(EARLY_STOP, { startSeconds: 50 })).toEqual({
      refusal: expect.stringContaining('ends at 2.3s'),
    });
  });
});

describe('the name of a question', () => {
  it('is the same for the same sound and different for a moved edge or neighbour', () => {
    const question = { assetId: 'a', side: 'end', sourceSeconds: 1, words: ['x'] } as const;
    const key = (over: Partial<SpeechEdgeQuestion> = {}): string =>
      edgeQuestionKey({ ...question, words: ['x'], ...over });
    expect(key()).toBe(key({ words: ['y'] }));
    expect(new Set([key(), key({ sourceSeconds: 1.1 }), key({ beside: [2, 3] })]).size).toBe(3);
  });
});
