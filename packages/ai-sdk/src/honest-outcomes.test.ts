/**
 * What the run tells the editor about calls that changed nothing, and about calls that failed
 * and were then made good. Driven through the streamed agent run, because the wording under
 * test is assembled from the tool boundary, the reducer and the receipt together.
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { makeProject } from './__fixtures__/project.js';
import type { AiEvent } from './events.js';
import { Orchestrator } from './orchestrator.js';
import type { AiCompletionRequest, AiProvider, AiResponse } from './providers/types.js';

class ScriptedProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public readonly requests: AiCompletionRequest[] = [];
  public constructor(private readonly turns: readonly AiResponse[]) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    return this.turns[Math.min(this.requests.length, this.turns.length) - 1]!;
  }
}

let callId = 0;
const call = (name: string, args: Record<string, unknown>) => ({
  id: `call_${String((callId += 1))}`,
  name,
  arguments: args,
});
/** A turn that makes `calls`; the run ends on the closing reply {@link run} adds. */
const turn = (...calls: ReturnType<typeof call>[]): AiResponse => ({
  text: 'Working on it.',
  toolCalls: calls,
});

const spoken = (): Project =>
  ({
    ...makeProject(),
    transcript: [
      { word: 'We', start: 0.2, end: 0.4 },
      { word: 'launched', start: 0.5, end: 1 },
    ],
  }) as Project;

const run = async (
  turns: readonly AiResponse[],
  project: Project = makeProject(),
): Promise<{ events: AiEvent[]; provider: ScriptedProvider }> => {
  const provider = new ScriptedProvider([...turns, { text: 'That is done.', toolCalls: [] }]);
  const events: AiEvent[] = [];
  for await (const event of new Orchestrator(provider).streamAgent(
    { project, userPrompt: 'tidy this up' },
    { conversationId: 'c', turnId: 't', now: () => 1000 },
  )) {
    events.push(event);
  }
  return { events, provider };
};
const cards = (events: readonly AiEvent[]) =>
  events.flatMap((e) => (e.type === 'tool_result' ? [e.summary] : []));
const lastStatusOf = (events: readonly AiEvent[], id: string) =>
  events.flatMap((e) => (e.type === 'tool_call' && e.id === id ? [e.status] : [])).at(-1);
const warnings = (events: readonly AiEvent[]) =>
  events.flatMap((e) => (e.type === 'warning' ? [e.text] : [])).join('\n');
const receipt = (events: readonly AiEvent[]) =>
  events.flatMap((e) => (e.type === 'assistant_message' ? [e.text] : [])).join('\n');
const trim = () => call('trim_clip', { clipId: 'clip_a', start: 0, end: 3 });

describe('a valid request that has nothing to change', () => {
  it('settles "no filler words" as an answer, not as a rejected call', async () => {
    const fillers = call('remove_filler_words', {});
    const { events, provider } = await run([turn(fillers), turn(trim())], spoken());

    expect(lastStatusOf(events, fillers.id)).toBe('warning');
    expect(cards(events)[0]).toBe('Cutting filler words: no filler words were found');
    // The model hears what was looked for, and is not told its arguments were wrong.
    const heard = JSON.stringify(provider.requests[1]!.messages);
    expect(heard).toContain('No filler words on the timeline');
    expect(heard).not.toContain('Invalid arguments');
    // Nothing was left undone.
    expect(receipt(events)).toContain('**Applied 1 edit**');
    expect(receipt(events)).not.toMatch(/Not done|Skipped/);
    expect(warnings(events)).not.toContain('did not land');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('tells the assistant, not the card, which spoken filler a pass left in', async () => {
    const project = {
      ...spoken(),
      transcript: [
        { word: 'We', start: 0.2, end: 0.4 },
        { word: 'um', start: 0.5, end: 0.8 },
        { word: 'launched,', start: 1, end: 1.4 },
        { word: 'you', start: 1.7, end: 1.8 },
        { word: 'know,', start: 1.8, end: 2 },
        { word: 'twice', start: 2.3, end: 2.8 },
      ],
    } as Project;
    const { events, provider } = await run([turn(call('remove_filler_words', {}))], project);

    const heard = JSON.stringify(provider.requests[1]!.messages);
    expect(heard).toContain('1 spoken-filler phrase is still in:');
    expect(heard).toContain('(We launched, [you know,] twice)');
    expect(cards(events).join('\n')).not.toMatch(/you know|spokenFillers/);
    expect(receipt(events)).not.toMatch(/you know|spokenFillers/);
  });

  it.each([
    [
      'the clips are already in that order',
      call('reorder_clips', { trackId: 'video_1', clipIds: ['clip_a', 'clip_b'] }),
    ],
    [
      'every shot is already that short',
      call('tighten_clips', { trackId: 'video_1', shotSeconds: 50 }),
    ],
    [
      'there is no outline to remove',
      call('style_cutout_edge', { clipId: 'clip_a', style: 'outline', remove: true }),
    ],
  ])('says "%s" and leaves nothing under Not done or Skipped', async (reason, request) => {
    const { events } = await run([turn(trim()), turn(request)]);
    expect(lastStatusOf(events, request.id)).toBe('warning');
    expect(cards(events).join('\n')).toContain(reason);
    expect(receipt(events)).not.toMatch(/Not done|Skipped/);
    expect(warnings(events)).not.toContain('did not land');
  });

  it('completes a run whose only call found nothing to do', async () => {
    const { events } = await run([turn(call('remove_filler_words', {}))], spoken());
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(warnings(events)).toBe('');
  });

  it('still refuses filler removal with no transcript to read', async () => {
    const fillers = call('remove_filler_words', {});
    const { events } = await run([turn(fillers)], { ...makeProject(), transcript: [] });
    expect(lastStatusOf(events, fillers.id)).toBe('failed');
  });
});

describe('a refusal the run then made good', () => {
  const title = (over: Record<string, unknown>) =>
    call('add_text_layer', { trackId: 'text', text: 'WANDER', start: 0.3, end: 3.4, ...over });

  it('is not reported once the same words are on screen', async () => {
    const refused = title({});
    const { events } = await run([
      turn(trim()),
      turn(refused),
      turn(call('add_track', { type: 'video', id: 'text' })),
      turn(title({})),
    ]);
    expect(lastStatusOf(events, refused.id)).toBe('failed');
    expect(warnings(events)).not.toContain('did not land');
    expect(receipt(events)).not.toContain('Skipped');
  });

  it('counts a reworked version of the same title, with another line under it', async () => {
    const { events } = await run([
      turn(trim()),
      turn(title({})),
      turn(title({ trackId: 'video_1', text: 'WANDER\nfar & wide' })),
    ]);
    expect(warnings(events)).not.toContain('did not land');
  });

  it('is still reported when what landed was a different title', async () => {
    const { events } = await run([
      turn(trim()),
      turn(title({})),
      turn(title({ trackId: 'video_1', text: 'THE END' })),
    ]);
    expect(warnings(events)).toContain('Some of this edit did not land');
    expect(warnings(events)).toContain('WANDER');
    expect(receipt(events)).toContain('Skipped');
  });

  it('is still reported when it was never tried again', async () => {
    const { events } = await run([turn(trim()), turn(title({}))]);
    expect(warnings(events)).toContain('Some of this edit did not land');
  });
});

describe('a run that changed nothing and says why in its reply', () => {
  it('points at the reply instead of giving advice that contradicts it', async () => {
    const { events } = await run([turn(call('adjust_audio', { trackId: 'nope', gainDb: -3 }))]);
    // The status rule stands: the last thing the run tried failed.
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
    expect(warnings(events)).toBe(
      'Nothing was changed on your timeline. The reply explains what got in the way.',
    );
  });
});
