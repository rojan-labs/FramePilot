/**
 * The model reads what a clip plays in the result of the edit that placed it (ADR 0199:
 * information, in front of the model while it can still act). Driven through the real agent
 * loop, asserting on the next request the provider receives.
 */
import { describe, expect, it } from 'vitest';
import { parseProject } from '@framepilot/timeline-schema';
import { Orchestrator } from './orchestrator.js';
import type { AiCompletionRequest, AiProvider, AiResponse } from './providers/types.js';
import type { AiEvent } from './events.js';

const CLOSING = 'it was our Super Bowl yesterday. And then we went home.';

class ScriptedProvider implements AiProvider {
  public readonly name = 'mock' as const;
  public readonly requests: AiCompletionRequest[] = [];
  public constructor(private readonly responses: readonly AiResponse[]) {}
  public async complete(request: AiCompletionRequest): Promise<AiResponse> {
    this.requests.push(request);
    return this.responses[Math.min(this.requests.length, this.responses.length) - 1]!;
  }
}

describe('a placed speech clip', () => {
  it('tells the model the words it plays, and the editor nothing about clip ids', async () => {
    const project = parseProject({
      id: 'p',
      name: 'Interview',
      version: 1,
      fps: 30,
      resolution: { width: 1920, height: 1080 },
      assets: [
        { id: 'interview', path: 'media/interview.mp4', kind: 'video', durationSeconds: 60 },
      ],
      timeline: { tracks: [{ id: 'v1', type: 'video', clips: [] }], revision: 1 },
      transcript: CLOSING.split(' ').map((word, i) => ({
        word,
        start: Math.round(i * 40) / 100,
        end: Math.round(i * 40 + 30) / 100,
        assetId: 'interview',
      })),
      aiMemory: {},
      history: [],
    });
    // Seven words: "it … yesterday." and the "And" that opens the next sentence.
    const provider = new ScriptedProvider([
      {
        text: 'Placing the closing line.',
        toolCalls: [
          {
            id: 'c1',
            name: 'add_clip',
            arguments: { trackId: 'v1', assetId: 'interview', start: 0, end: 2.8, sourceStart: 0 },
          },
        ],
      },
      { text: 'Done.', toolCalls: [] },
    ]);
    const events: AiEvent[] = [];
    const run = new Orchestrator(provider).streamAgent(
      { project, userPrompt: 'close on the Super Bowl line' },
      { conversationId: 'conv_1', turnId: 'turn_1', now: () => 1000 },
    );
    for await (const event of run) events.push(event);

    const seen = provider.requests
      .slice(1)
      .map((request) => JSON.stringify(request.messages))
      .join('\n')
      .replaceAll('\\"', '"');
    expect(seen).toContain(
      '"it was our Super Bowl yesterday. And" (ends 1 word into the next sentence)',
    );
    // The standing finding says the same thing as a measurement to act on.
    expect(seen).toContain(
      '[note] No stray words where speech starts or stops: The speech ending at 2.8s runs 1 ' +
        'word into the next sentence: stopping at 2.3s ends it on "yesterday."',
    );
    // And the self-check reports it to the editor.
    const notices = events.flatMap((event) => (event.type === 'notification' ? [event.text] : []));
    expect(notices.join('\n')).toContain('runs 1 word into the next sentence');
    // The quote is the model's copy: the editor's card keeps its one-line summary.
    expect(notices.join('\n')).not.toContain('plays:');
  });
});
