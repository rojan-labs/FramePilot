/**
 * An in-point moved across a cut of its own source, through a run: the next request says so.
 *
 * Trailer run 1 moved an in-point back two frames, opened the clip on the shot before it, and
 * read nothing about it in the result.
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { makeProject } from '../__fixtures__/project.js';
import type { AiEvent } from '../events.js';
import type { LedgerSnapshot } from '../ledger.js';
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

const measured = {
  tier0Version: 1,
  luma: { mean: 0.5, std: 0.1, p10: 0.3, p90: 0.7 },
  chroma: { uMean: 128, vMean: 128, satMean: 0.2 },
  warmth: 0,
  contrastIdx: 0.4,
  motion: { si: 10, ti: 1, class: 'low' },
  cutScore: 20,
  black: false,
  freeze: false,
  sharpness: 0.8,
};
const shot = (shotIndex: number, t0: number, t1: number) => ({
  assetId: 'asset_1',
  contentHash: 'h',
  shotIndex,
  t0,
  t1,
  keyframeT: t0,
  splitOf: false,
  measured,
});
/** The source cuts at 5 s. */
const ledger = {
  shots: [shot(0, 0, 5), shot(1, 5, 30)],
  digests: [],
  coverage: { measured: 2, labelled: 0, described: 0, total: 2 },
} as unknown as LedgerSnapshot;

describe('a run starts a clip a few frames before a cut in its source', () => {
  it('is told the frames and the cut, while the card stays a sentence', async () => {
    const project = makeProject({
      assets: [
        {
          id: 'asset_1',
          path: 'media/a.mp4',
          kind: 'video',
          durationSeconds: 30,
          media: { width: 1920, height: 1080, peaks: [0.5] },
        },
      ],
    } as Partial<Project>);
    const provider = new ScriptedProvider([
      {
        text: '',
        toolCalls: [
          {
            id: 'c1',
            name: 'replace_clip',
            arguments: { clipId: 'clip_a', assetId: 'asset_1', sourceStart: 5 - 2 / project.fps },
          },
        ],
      },
      { text: 'Done.', toolCalls: [] },
    ]);
    const events: AiEvent[] = [];
    const stream = new Orchestrator(provider).streamAgent(
      { project, userPrompt: 'start it earlier', ledger },
      { conversationId: 'c', turnId: 't', now: () => 1000 },
      {},
    );
    for await (const event of stream) events.push(event);
    const lastPrompt = provider.requests
      .at(-1)!
      .messages.map((message) => String(message.content))
      .join('\n');
    expect(lastPrompt).toContain(
      'source shots: clip_a opens with 2 frames of another shot (its source cuts at 5s)',
    );
    const cards = events.flatMap((event) => (event.type === 'tool_result' ? [event.summary] : []));
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.join('\n')).not.toContain('source shots');
  });
});
