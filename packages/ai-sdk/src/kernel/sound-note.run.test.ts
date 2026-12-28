/**
 * The sound note where it matters: in the text a run's next request carries.
 *
 * Reel runs t1–t3 (2026-12-24) authored a fade-out and told the editor there was none; the only
 * answer their call got was "Adjusted audio music_perspective.ogg".
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { makeProject } from '../__fixtures__/project.js';
import type { AiEvent } from '../events.js';
import { Orchestrator } from '../orchestrator.js';
import type { AiCompletionRequest, AiProvider, AiResponse } from '../providers/types.js';

class ScriptedProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public readonly requests: AiCompletionRequest[] = [];
  public constructor(private readonly responses: readonly AiResponse[]) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    return this.responses[Math.min(this.requests.length, this.responses.length) - 1]!;
  }
}

const call = (name: string, args: Record<string, unknown>, id = name): AiResponse => ({
  text: '',
  toolCalls: [{ id, name, arguments: args }],
});
const done: AiResponse = { text: 'Done.', toolCalls: [] };

/** The fixture with a faded, quiet bed on `video_1`'s first clip. */
const faded = (): Project => {
  const project = makeProject();
  project.timeline.tracks[0]!.clips[0]!.effects = [
    {
      id: 'clip_a__gain',
      type: 'audio_gain',
      params: { gainDb: -12, fadeOutSeconds: 1.5 },
      keyframes: [],
    },
  ];
  return project;
};

async function run(
  responses: readonly AiResponse[],
): Promise<{ lastPrompt: string; cards: string[] }> {
  const provider = new ScriptedProvider([...responses, done]);
  const events: AiEvent[] = [];
  const stream = new Orchestrator(provider).streamAgent(
    { project: faded(), userPrompt: 'lower the bed' },
    { conversationId: 'c', turnId: 't', now: () => 1000 },
    {},
  );
  for await (const event of stream) events.push(event);
  return {
    lastPrompt: provider.requests
      .at(-1)!
      .messages.map((message) => String(message.content))
      .join('\n'),
    cards: events.flatMap((event) => (event.type === 'tool_result' ? [event.summary] : [])),
  };
}

describe('a run reads back what its edit to the sound left set', () => {
  it('states the new level, the one it replaced and the fade that was kept', async () => {
    const { lastPrompt, cards } = await run([
      call('adjust_audio', { clipId: 'clip_a', gainDb: -18 }),
    ]);
    expect(lastPrompt).toContain(
      'Adjusted audio a.mp4 · sound now: clip_a on video_1: gain -18 dB (was -12 dB), fade out 1.5s',
    );
    // …and it stays in the timeline the run plans from after the result has aged out.
    expect(lastPrompt).toContain('clip_a[0–6s] · gain -18 dB · fade out 1.5s');
    // The editor's card keeps its sentence: no ids, no settings dump (ADR 0200).
    expect(cards.join('\n')).not.toContain('sound now');
  });

  it('states what the clip holds when the call moved nothing', async () => {
    const { lastPrompt } = await run([call('adjust_audio', { clipId: 'clip_a', gainDb: -12 })]);
    expect(lastPrompt).toContain('sound now: clip_a on video_1: gain -12 dB, fade out 1.5s');
  });

  it('states the track flags a mute left, in the result and in the standing view', async () => {
    const { lastPrompt } = await run([
      call('set_track_flags', { trackId: 'video_1', muted: true }),
    ]);
    expect(lastPrompt).toContain('track now: video_1 muted (was no flags)');
    // The timeline beside the briefing is the standing view; the briefing no longer repeats
    // the arrangement while the run history holds the run.
    expect(lastPrompt).toContain('(front, video, muted) "video_1"');
  });
});
