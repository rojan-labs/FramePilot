/**
 * What the run tells the editor about calls that changed nothing, and about calls that failed
 * and were then made good. Driven through the streamed agent run, because the wording under
 * test is assembled from the tool boundary, the reducer and the receipt together.
 */
import { describe, expect, it } from 'vitest';
import { applyProjectPatch } from '@framepilot/editor-core';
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

describe('a restyle to the look something already has', () => {
  const LOOK = { color: '#ffffff', yPercent: 20 };
  const CAPTION_LOOK = { fontScale: 1.2, xPercent: 50, yPercent: 80 };
  /** A white title at 12 s, a styled caption track, and one cue with a look of its own. */
  const styled = async (): Promise<Project> => {
    const base = makeProject();
    const edit = await new Orchestrator(
      new ScriptedProvider([
        turn(
          call('add_text_layer', {
            trackId: 'video_1',
            text: 'WANDER',
            start: 12,
            end: 15,
            ...LOOK,
          }),
        ),
      ]),
    ).edit({ project: base, userPrompt: 'add a title' });
    const project = applyProjectPatch(base, edit.patch);
    return {
      ...project,
      timeline: {
        ...project.timeline,
        tracks: [
          ...project.timeline.tracks,
          {
            id: 'captions',
            type: 'caption' as const,
            captionStyle: CAPTION_LOOK,
            clips: [
              {
                id: 'cue_1',
                assetId: null,
                trackId: 'captions',
                start: 0,
                end: 1,
                sourceStart: 0,
                sourceEnd: 1,
                effects: [],
                keyframes: [],
                captionStyle: { fontScale: 1.5 },
                captionCue: { text: 'hello world', words: [] },
              },
              {
                id: 'cue_2',
                assetId: null,
                trackId: 'captions',
                start: 1,
                end: 2,
                sourceStart: 1,
                sourceEnd: 2,
                effects: [],
                keyframes: [],
                captionCue: { text: 'again', words: [] },
              },
            ],
          },
        ],
      },
    } as unknown as Project;
  };
  const titleId = (project: Project): string =>
    project.timeline.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.effects.some((effect) => effect.type === 'text'))!.id;

  it.each([
    ['a text overlay', (id: string) => call('set_text_style', { clipId: id, ...LOOK })],
    [
      'a caption track, its fields in another order',
      () =>
        call('set_track_caption_style', {
          trackId: 'captions',
          captionStyle: { yPercent: 80, xPercent: 50, fontScale: 1.2 },
        }),
    ],
    [
      'one caption',
      () => call('set_caption_style', { clipId: 'cue_1', captionStyle: { fontScale: 1.5 } }),
    ],
    [
      'one caption with no look of its own, cleared',
      () => call('set_caption_style', { clipId: 'cue_2', captionStyle: null }),
    ],
  ])('is done, not skipped and not a change: %s', async (_what, restyle) => {
    const project = await styled();
    const request = restyle(titleId(project));
    const { events, provider } = await run([turn(trim()), turn(request)], project);

    expect(lastStatusOf(events, request.id)).toBe('warning');
    expect(cards(events).join('\n')).toContain('it already looks that way');
    expect(receipt(events)).toContain('**Applied 1 edit**');
    expect(receipt(events)).not.toMatch(/Not done|Skipped/);
    expect(warnings(events)).not.toContain('did not land');
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    // The assistant hears that it is finished, so it does not send the look again.
    const heard = JSON.stringify(provider.requests[2]!.messages);
    expect(heard).toContain('so nothing changed — it is done');
    expect(heard).not.toMatch(/Refused|Invalid arguments/);
  });

  it('tells the assistant which captions a track look cannot reach', async () => {
    const { provider } = await run(
      [turn(call('set_track_caption_style', { trackId: 'captions', captionStyle: CAPTION_LOOK }))],
      await styled(),
    );
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain(
      '1 of 2 cues keep their own fontScale',
    );
  });

  it.each([
    [
      'a font that does not exist',
      (id: string) => call('set_text_style', { clipId: id, fontFamily: 'Nope Sans' }),
    ],
    [
      'a clip that is not text',
      () => call('set_text_style', { clipId: 'clip_a', color: '#ffffff' }),
    ],
    ['nothing to restyle', (id: string) => call('set_text_style', { clipId: id })],
    [
      'a caption that is not there',
      () => call('set_caption_style', { clipId: 'cue_9', captionStyle: null }),
    ],
  ])('still reports a real refusal: %s', async (_what, restyle) => {
    const project = await styled();
    const request = restyle(titleId(project));
    const { events } = await run([turn(trim()), turn(request)], project);
    expect(lastStatusOf(events, request.id)).toBe('failed');
    expect(receipt(events)).toMatch(/Not done|Skipped/);
    expect(receipt(events)).not.toContain('it already looks that way');
  });

  it('completes a quick edit that asked for the look already there', async () => {
    const project = await styled();
    const provider = new ScriptedProvider([
      turn(call('set_text_style', { clipId: titleId(project), ...LOOK })),
    ]);
    const events: AiEvent[] = [];
    for await (const event of new Orchestrator(provider).streamEdit(
      { project, userPrompt: 'make the title white' },
      { conversationId: 'c', turnId: 't', now: () => 1000 },
    )) {
      events.push(event);
    }
    expect(events.at(-1)).toMatchObject({ status: 'completed' });
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    expect(warnings(events)).toContain('it already looks that way');
  });

  it('keeps the rest of a quick edit when one call asks for the look already there', async () => {
    const project = await styled();
    const provider = new ScriptedProvider([
      turn(call('set_text_style', { clipId: titleId(project), ...LOOK }), trim()),
    ]);
    const edit = await new Orchestrator(provider).edit({ project, userPrompt: 'tidy' });
    expect(edit.patch.operations.map((op) => op.type)).toEqual(['trim_clip']);
  });
});

describe('a title restyle a line did not follow', () => {
  it('tells the model which line kept what, and keeps the argument name off the card', async () => {
    const title = call('add_text_layer', {
      trackId: 'video_1',
      text: 'ICELAND\nThe Highlands on Foot',
      start: 12,
      end: 15,
      style: 'cinematic',
      sizePercent: 12,
    });
    const { events, provider } = await run([turn(title)]);
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain(
      'line 2 keeps its own size, 4.4% high',
    );
    expect(cards(events).join('\n')).not.toMatch(/keeps its own|restyles one/);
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
