/**
 * The background of a cut-out, asked for on a track in front, through a run: it lands behind, the
 * grade sent in the same step finds it by the id its name predicts, and the next request says where
 * it is. Run skate-hype-10 was refused here and then lost every call that named the clip.
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { makeProject } from '../__fixtures__/project.js';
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

const COPY_ID = 'clip__front_asset_1_0';

describe('a run puts the background of a cut-out on a track in front', () => {
  it('lands it behind, lets the same step grade it, and says so', async () => {
    const project = makeProject({
      timeline: {
        tracks: [
          { id: 'front', type: 'video', clips: [] },
          {
            id: 'main',
            type: 'video',
            clips: [
              {
                id: 'subject',
                assetId: 'asset_1',
                trackId: 'main',
                start: 0,
                end: 2,
                sourceStart: 0,
                sourceEnd: 2,
                effects: [],
                keyframes: [],
                masks: [{ kind: 'ellipse', id: 'cut', cx: 320, cy: 180, rx: 60, ry: 90, angle: 0 }],
              },
            ],
          },
        ],
        markers: [],
      },
    } as unknown as Partial<Project>);
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [
          {
            id: 'c1',
            name: 'add_clip',
            arguments: { trackId: 'front', assetId: 'asset_1', start: 0, end: 2 },
          },
          {
            id: 'c2',
            name: 'apply_color_grade',
            arguments: { clipId: COPY_ID, type: 'color_grade', params: { saturation: -1 } },
          },
        ],
      },
      { text: 'Done.', toolCalls: [] },
    ]);
    const stream = new Orchestrator(provider).streamAgent(
      { project, userPrompt: 'put a grey copy of the shot behind the subject' },
      { conversationId: 'c', turnId: 't', now: () => 1000 },
      {},
    );
    for await (const event of stream) void event;
    const lastPrompt = provider.requests
      .at(-1)!
      .messages.map((message) => String(message.content))
      .join('\n');
    expect(lastPrompt).toContain(
      `placed as background: ${COPY_ID} is on background_1, behind the cut-out subject`,
    );
    expect(lastPrompt).not.toContain('not found');
  });
});
