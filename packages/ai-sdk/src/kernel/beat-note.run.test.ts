/**
 * The beat note where it matters: in the text a run's next request carries after it lays picture.
 */
import { expect, it } from 'vitest';
import { musicProject, steadyTrack } from '../__fixtures__/music.js';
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

const shot = (start: number, end: number, sourceStart: number) => ({
  id: `shot_${String(start)}`,
  name: 'add_clip',
  arguments: { trackId: 'video_1', assetId: 'asset_1', start, end, sourceStart },
});

it('tells the model the music in timeline seconds, then how its cuts landed on it', async () => {
  const provider = new ScriptedProvider([
    { text: '', toolCalls: [{ id: 'b', name: 'detect_beats', arguments: { assetId: 'music' } }] },
    { text: '', toolCalls: [shot(0, 5, 0), shot(5, 8.5, 60)] },
    { text: 'Done.', toolCalls: [] },
  ]);
  const executor = {
    run: async () => ({
      status: 'completed' as const,
      summary: 'Steady beat · 100 BPM · 8 sections',
      data: steadyTrack(),
    }),
  };
  const stream = new Orchestrator(provider, { executor }).streamAgent(
    { project: musicProject([], [[2, 12, 43.2]]), userPrompt: 'cut it to the music' },
    { conversationId: 'c', turnId: 't', now: () => 1000 },
    {},
  );
  for await (const _event of stream);
  const prompt = provider.requests
    .at(-1)!
    .messages.map((message) => String(message.content))
    .join('\n');
  expect(prompt).toContain('Bars start at: 2 3.8 5.6');
  expect(prompt).toContain('picture cuts on a beat: 1 of 1');
});
