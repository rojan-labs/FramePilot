/**
 * Integration tests for the `get_frame` vision path THROUGH a real agent run.
 *
 * The unit tests in `get-frame.test.ts` cover the pieces; these cover the two properties
 * that only exist once the pieces are assembled, and that are the whole reason the plumbing
 * is shaped the way it is:
 *
 *  1. A frame the model asked for is attached as REAL image content on the NEXT request —
 *     not pasted into the text log, where it would be an unreadable, enormous blob.
 *  2. An edit run keeps it in later requests, beside the step that asked for it (ADR 0213),
 *     so the run does not have to look at the same footage twice.
 */
import { describe, expect, it } from 'vitest';
import { Orchestrator } from './orchestrator.js';
import type { AiCompletionRequest, AiProvider, AiResponse } from './providers/types.js';
import type { HostToolExecutor, HostToolOutcome } from './tool-executor.js';
import type { ContextInput } from './context-builder.js';
import { makeProject } from './__fixtures__/project.js';
import { frameBody, unwrapFrame } from './sidecar-executor.js';

const FRAME_BASE64 = 'ZmFrZS1qcGVn';

/** A provider that replays a queue of responses and records every request it received. */
class ScriptedProvider implements AiProvider {
  // NOT 'mock': the mock provider is treated as sighted by `supportsVision` so fixtures
  // can exercise the vision path, which would make the "text-only model" case untestable.
  public readonly name = 'anthropic' as const;
  public readonly requests: AiCompletionRequest[] = [];
  private turn = 0;
  public constructor(
    private readonly responses: readonly AiResponse[],
    public readonly modelId = 'claude-sonnet-5',
  ) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    // Snapshot the message list: the question route appends to ONE array across turns,
    // so storing the request by reference would show every turn the final transcript.
    this.requests.push({ ...request, messages: [...request.messages] });
    const response = this.responses[Math.min(this.turn, this.responses.length - 1)];
    this.turn += 1;
    return response!;
  }
}

/** A host executor that answers `get_frame` with a picture, like the sidecar would. */
const frameExecutor: HostToolExecutor = {
  async run(call): Promise<HostToolOutcome> {
    if (call.name !== 'get_frame') return { status: 'failed', summary: 'unexpected tool' };
    return {
      status: 'completed',
      summary: 'Looked at the timeline at 2.00s',
      data: { timeSeconds: 2, width: 288, height: 512 },
      images: [{ mediaType: 'image/jpeg', base64: FRAME_BASE64, label: 'the timeline at 2.00s' }],
    };
  },
};

/** The claim `unwrapFrame` puts in its payload — true only while an image really rides along. */
const ATTACHED_NOTE = 'The frame itself was shown as an image with this result.';

/** As {@link frameExecutor}, but carrying the real payload note the sidecar sends. */
const notedFrameExecutor: HostToolExecutor = {
  async run(call): Promise<HostToolOutcome> {
    if (call.name !== 'get_frame') return { status: 'failed', summary: 'unexpected tool' };
    return {
      status: 'completed',
      summary: 'Looked at the timeline at 2.00s',
      data: { timeSeconds: 2, width: 288, height: 512, note: ATTACHED_NOTE },
      images: [{ mediaType: 'image/jpeg', base64: FRAME_BASE64, label: 'the timeline at 2.00s' }],
    };
  },
};

const input: ContextInput = { project: makeProject(), userPrompt: 'check the captions' };

/** As {@link input}, but with a timeline revision — the identity the run memo keys on. */
const versioned: ContextInput = {
  ...input,
  project: {
    ...input.project,
    timeline: { ...input.project.timeline, revision: 7 },
  },
};

/** Run a question turn to completion, discarding its events. */
async function drainChat(orchestrator: Orchestrator, from: ContextInput = input): Promise<void> {
  for await (const _event of orchestrator.streamChat(from, {
    conversationId: 'c',
    turnId: 't',
  })) {
    // The events are the host's business; these tests read what the PROVIDER received.
  }
}

/** Every image attached across a request's messages. */
function imagesIn(request: AiCompletionRequest): readonly string[] {
  return request.messages.flatMap((message) => (message.images ?? []).map((i) => i.base64));
}

describe('get_frame through an agent run', () => {
  it('attaches the frame as image content on the next request, never as log text', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'Let me look.',
        toolCalls: [{ id: 'c1', name: 'get_frame', arguments: { timeSeconds: 2 } }],
      },
      { text: 'The captions sit inside the safe area. Done.' },
    ]);
    const orchestrator = new Orchestrator(provider, { executor: frameExecutor });
    await orchestrator.agent(input, { maxSteps: 3 });

    // Turn 1 asked for the frame, so it cannot have carried it.
    expect(imagesIn(provider.requests[0]!)).toEqual([]);
    // Turn 2 is where the model actually sees it.
    expect(imagesIn(provider.requests[1]!)).toEqual([FRAME_BASE64]);

    // And the blob is nowhere in the prompt TEXT — that is the run history's words, where a
    // base64 image is unreadable to the model and ruinous to the budget.
    const promptText = provider.requests[1]!.messages.map((m) => m.content).join('\n');
    expect(promptText).not.toContain(FRAME_BASE64);
    // The model is still told what it is looking at, in words.
    expect(promptText).toContain('the timeline at 2.00s');
  });

  it('is reading the footage, so the closing report never says the shots were picked blind', async () => {
    const place = (at: number) => ({
      id: `add_${String(at)}`,
      name: 'add_clip',
      arguments: { trackId: 'video_1', assetId: 'asset_1', start: at, end: at + 1, sourceStart: 1 },
    });
    const closingReport = async (first: AiResponse): Promise<string> => {
      const provider = new ScriptedProvider([
        first,
        { text: 'Cutting.', toolCalls: [place(20), place(30), place(40)] },
        { text: 'Done.' },
      ]);
      const said: string[] = [];
      const orchestrator = new Orchestrator(provider, { executor: frameExecutor });
      for await (const event of orchestrator.streamAgent(versioned, {
        conversationId: 'c',
        turnId: 't',
      })) {
        if (event.type === 'assistant_message') said.push(event.text);
      }
      return said.join('\n');
    };
    const looked = await closingReport({
      text: 'Looking.',
      toolCalls: [{ id: 'c1', name: 'get_frame', arguments: { timeSeconds: 2 } }],
    });
    expect(looked).toMatch(/Applied 3 edits/);
    expect(looked).not.toContain('chosen from timings alone');

    const blind = await closingReport({
      text: 'Reading.',
      toolCalls: [{ id: 'c1', name: 'get_timeline', arguments: {} }],
    });
    expect(blind).toContain('chosen from timings alone');
  });

  it('keeps a source look from turn 2 in the request of turn 5, beside its step', async () => {
    const read = (id: string, text: string) => ({
      text,
      toolCalls: [{ id, name: 'get_timeline', arguments: {} }],
    });
    const provider = new ScriptedProvider([
      read('c1', 'Reading.'),
      {
        text: 'Looking at the shoes.',
        toolCalls: [{ id: 'c2', name: 'get_frame', arguments: { assetId: 'asset_1' } }],
      },
      {
        text: 'The spikes show another brand.',
        toolCalls: [
          { id: 'c3', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 5 } },
        ],
      },
      {
        text: 'Trimming on.',
        toolCalls: [
          { id: 'c4', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 4 } },
        ],
      },
      { text: 'Done.' },
    ]);
    const orchestrator = new Orchestrator(provider, { executor: frameExecutor });
    for await (const _event of orchestrator.streamAgent(
      input,
      { conversationId: 'c', turnId: 't' },
      { maxSteps: 6 },
    )) {
      // This test reads what the provider received.
    }
    const messages = provider.requests[4]!.messages;
    const look = messages.find((message) => (message.images ?? []).length > 0)!;
    expect(look.images!.map((image) => image.base64)).toEqual([FRAME_BASE64]);
    expect(look.content).toContain('Step 2:');
    const said = messages.map((message) => message.content).join('\n');
    expect(said).toContain('Step 3, in your words: The spikes show another brand.');

    // Nothing of the third request's history moved in the fifth, through two applied edits.
    const upTo = (request: AiCompletionRequest) =>
      request.messages.slice(0, request.messages.findIndex((m) => m.historyBoundary) + 1);
    const bytes = (list: AiCompletionRequest['messages']) =>
      list.map(({ content, images }) => ({ content, images }));
    const third = upTo(provider.requests[2]!);
    expect(third.length).toBeGreaterThan(0);
    expect(bytes(messages.slice(0, third.length))).toEqual(bytes(third));
  });

  it('never offers the tool to a model that cannot see', () => {
    const blind = new Orchestrator(new ScriptedProvider([{ text: '' }], 'claude-instant-1.2'));
    expect(blind.agentTools().map((t) => t.name)).not.toContain('get_frame');

    const sighted = new Orchestrator(new ScriptedProvider([{ text: '' }], 'claude-sonnet-5'));
    expect(sighted.agentTools().map((t) => t.name)).toContain('get_frame');
  });
});

/**
 * The same guarantee on the QUESTION route, which is where a creator actually asks
 * "what's on screen at 13.3s?".
 *
 * This route offers `get_frame` (it is a read, so the question scope includes it) and
 * renders the frame for real — but it used to drop the picture on the floor: `streamChat`
 * threaded only the tool NOTES into the next turn and never the images. So the model was
 * handed a payload saying "the frame is attached as an image", with no image, on every
 * Q&A turn. It answered by refusing ("I don't have usable visual access to the attached
 * frame") on questions it had the evidence to answer, and the run burned a full frame
 * render — sometimes several — for nothing.
 */
describe('get_frame through a question run', () => {
  it('offers the tool on the question scope only to a model that can see', () => {
    const sighted = new Orchestrator(new ScriptedProvider([{ text: '' }], 'claude-sonnet-5'));
    expect(sighted.agentTools('question').map((t) => t.name)).toContain('get_frame');
    const blind = new Orchestrator(new ScriptedProvider([{ text: '' }], 'claude-instant-1.2'));
    expect(blind.agentTools('question').map((t) => t.name)).not.toContain('get_frame');
  });

  it('renders a fresh picture for a repeated look instead of replaying a memo', async () => {
    // This used to assert the opposite: that the memo answered the repeat, on the grounds
    // that `get_frame`'s key carried the timeline REVISION and so a hit proved the picture
    // was current. It did not. `applyOperation` bumps the revision only when clip TIMING
    // moves, so a grade, an effect, a keyframe or a punch-in left the key untouched and the
    // memo replayed a pre-edit frame at exactly the call made to verify the edit
    // (tool-contract.ts, `cacheScope: 'none'`).
    //
    // What the run actually needs is preserved, and is what this pins: a look always ends
    // with a REAL picture on the next request. Frames ride one request and are then
    // stripped, so a second look with no image is how the captured run ended up reasoning
    // confidently about framing it could not see.
    const rendered: number[] = [];
    const countingExecutor: HostToolExecutor = {
      async run(call): Promise<HostToolOutcome> {
        rendered.push(rendered.length);
        return notedFrameExecutor.run(call);
      },
    };
    const provider = new ScriptedProvider([
      {
        text: 'Looking.',
        toolCalls: [{ id: 'c1', name: 'get_frame', arguments: { timeSeconds: 2 } }],
      },
      {
        text: 'Looking again.',
        toolCalls: [{ id: 'c2', name: 'get_frame', arguments: { timeSeconds: 2 } }],
      },
      { text: 'All good. Done.' },
    ]);
    const orchestrator = new Orchestrator(provider, { executor: countingExecutor });
    // `versioned` names a revision, which is what the old memo key needed to hit at all.
    await drainChat(orchestrator, versioned);

    // Both looks carry a picture, and the second one was actually taken.
    expect(imagesIn(provider.requests[1]!)).toEqual([FRAME_BASE64]);
    expect(imagesIn(provider.requests[2]!)).toEqual([FRAME_BASE64]);
    expect(rendered).toHaveLength(2);
    const replayNote = provider.requests[2]!.messages.filter((m) => m.role === 'tool').at(
      -1,
    )!.content;
    // Never announced as a memo hit — nothing was replayed.
    expect(replayNote).not.toContain('(cached)');
    // P1.1 gave get_frame a digest, so the facts read as prose rather than as a JSON
    // preview — the claim that matters is still that the note describes the attached frame.
    expect(replayNote).toContain('frame at 2s');
    expect(replayNote).toContain('shown as an image');
    expect(replayNote).not.toContain('already rendered earlier in this run');
  });

  it('tells a sighted model that answering a visual question means looking', async () => {
    const provider = new ScriptedProvider([{ text: 'answer' }]);
    await drainChat(new Orchestrator(provider, { executor: notedFrameExecutor }));
    const contract = provider.requests[0]!.messages.at(-1)!.content;
    expect(contract).toContain('You can see this footage');
    expect(contract).toContain('get_frame');
  });

  it('attaches the rendered frame to the next request, as image content', async () => {
    const provider = new ScriptedProvider([
      {
        text: 'Let me look at that moment.',
        toolCalls: [{ id: 'c1', name: 'get_frame', arguments: { timeSeconds: 2 } }],
      },
      { text: 'There is one person in the centre of the frame.' },
    ]);
    const orchestrator = new Orchestrator(provider, { executor: notedFrameExecutor });
    await drainChat(orchestrator);

    // The turn that ASKED cannot have carried it; the turn that answers must.
    expect(imagesIn(provider.requests[0]!)).toEqual([]);
    expect(imagesIn(provider.requests[1]!)).toEqual([FRAME_BASE64]);

    const answerTurn = provider.requests[1]!.messages.map((m) => m.content).join('\n');
    // Labelled in words, so several frames stay distinguishable...
    expect(answerTurn).toContain('the timeline at 2.00s');
    // ...and never pasted into the prompt as a blob.
    expect(answerTurn).not.toContain(FRAME_BASE64);
  });
});

/**
 * The run is told whether it has looked at the cut it is making. Two real interview runs
 * (2026-12-24) made 27 model calls, never looked, and asked the editor to check that the
 * captions could be read.
 */
describe('looks at the cut, in the briefing of a real run', () => {
  const trim = (id: string, end: number) => ({
    text: 'Trimming.',
    toolCalls: [{ id, name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end } }],
  });
  const look = (id: string, args: Record<string, unknown>) => ({
    text: 'Looking.',
    toolCalls: [{ id, name: 'get_frame', arguments: args }],
  });

  /** The sidecar's side of a look: the real request and reading around a stand-in engine. */
  const lookingExecutor: HostToolExecutor = {
    async run(call, { project }): Promise<HostToolOutcome> {
      const body = frameBody(project, call.arguments);
      const times = body.times as readonly number[] | undefined;
      const picture = { media_type: 'image/jpeg', base64: FRAME_BASE64, width: 512, height: 288 };
      return unwrapFrame(
        call.arguments,
        {
          ...picture,
          time_seconds: (body.time_seconds as number | undefined) ?? 0,
          edit_tiles: times?.map((seconds, i) => ({
            index: i + 1,
            sheet: 1,
            time_seconds: seconds,
          })),
        },
        project,
      );
    },
  };

  /** The line each request carried, in order; `undefined` where there was none. */
  async function linesOf(
    responses: readonly AiResponse[],
    modelId?: string,
    executor: HostToolExecutor = lookingExecutor,
  ): Promise<readonly (string | undefined)[]> {
    const provider = new ScriptedProvider(responses, modelId);
    const orchestrator = new Orchestrator(provider, { executor });
    for await (const _event of orchestrator.streamAgent(
      input,
      { conversationId: 'c', turnId: 't' },
      { maxSteps: responses.length },
    )) {
      // These tests read what the provider received.
    }
    return provider.requests.map((request) =>
      request.messages
        .at(-1)!
        .content.split('\n')
        .find((text) => text.startsWith('Looks at the cut')),
    );
  }

  it('is there after an edit, a source look leaves it, and a look through the cut clears it', async () => {
    const lines = await linesOf([
      trim('c1', 5),
      look('c2', { assetId: 'asset_1' }),
      look('c3', { shots: {} }),
      trim('c4', 4),
      { text: 'Done.' },
    ]);
    // clip_b still stands as it was seen; the trimmed clip_a and the hole after it do not.
    expect(lines).toEqual([
      undefined,
      'Looks at the cut this run: none yet.',
      'Looks at the cut this run: none yet.',
      undefined,
      'Looks at the cut this run: 1, covering 1 of 3 shots as it now stands (not seen: 0:00-0:06).',
    ]);
  });

  it('still says what a look at one frame left unseen', async () => {
    const lines = await linesOf([
      trim('c1', 5),
      look('c2', { timeSeconds: 8 }),
      look('c3', { times: [1, 5.5] }),
      { text: 'Done.' },
    ]);
    expect(lines.slice(2)).toEqual([
      'Looks at the cut this run: 1, covering 1 of 3 shots as it now stands (not seen: 0:00-0:06).',
      undefined,
    ]);
  });

  it('measures a look against the cut it was taken of, not an edit later in the same turn', async () => {
    const lookThenTrim = {
      text: 'Looking, then trimming.',
      toolCalls: [
        { id: 'c2', name: 'get_frame', arguments: { shots: {} } },
        { id: 'c3', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 4 } },
      ],
    };
    const trimThenLook = {
      text: 'Trimming, then looking.',
      toolCalls: [
        { id: 'c4', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 0, end: 3 } },
        { id: 'c5', name: 'get_frame', arguments: { shots: {} } },
      ],
    };
    const lines = await linesOf([trim('c1', 5), lookThenTrim, trimThenLook, { text: 'Done.' }]);
    expect(lines.slice(2)).toEqual([
      'Looks at the cut this run: 1, covering 1 of 3 shots as it now stands (not seen: 0:00-0:06).',
      undefined,
    ]);
  });

  it('does not count a look that came back without a picture', async () => {
    const failing: HostToolExecutor = {
      run: async () => ({ status: 'failed', summary: 'no engine' }),
    };
    const lines = await linesOf(
      [trim('c1', 5), look('c2', { timeSeconds: 1 }), { text: 'Done.' }],
      undefined,
      failing,
    );
    expect(lines.at(-1)).toBe('Looks at the cut this run: none yet.');
  });

  it('is never there for a model that cannot see, or a host that cannot render', async () => {
    const run = [trim('c1', 5), { text: 'Done.' }];
    expect(await linesOf(run, 'claude-instant-1.2')).toEqual([undefined, undefined]);
    const noRoute: HostToolExecutor = {
      ...lookingExecutor,
      unroutableTools: () => new Set(['get_frame']),
    };
    expect(await linesOf(run, undefined, noRoute)).toEqual([undefined, undefined]);
  });
});
