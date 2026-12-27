/**
 * A cut in the narrator's pause, through a run: the edit's own result does not call it a cut word.
 *
 * The documentary run cut in the pause after "liar." and read that its clip ran into the next
 * sentence, because the transcript starts "Warren" 0.7 s early (ADR 0217).
 */
import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { makeProject } from '../__fixtures__/project.js';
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

const WORDS = [
  ['a', 10.8, 10.88],
  ['liar.', 10.96, 11.84],
  ['Warren', 11.84, 12.24],
  ['Angus', 12.4, 12.56],
  ['spoke.', 12.72, 13.2],
] as const;

const ledgerWith = (ranges: readonly (readonly [number, number])[] | null): LedgerSnapshot => ({
  shots: [],
  digests: [],
  coverage: { measured: 0, labelled: 0, described: 0, total: 0 },
  pauses: [{ assetId: 'asset_1', ranges: ranges as [number, number][] | null }],
});

/** What the model reads after moving the clip to end at 12.2 s, inside "Warren" on paper. */
async function toldAfterTheCut(ledger: LedgerSnapshot): Promise<string> {
  const project = makeProject({
    assets: [{ id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 30 }],
    transcript: WORDS.map(([word, start, end]) => ({ word, start, end, assetId: 'asset_1' })),
  } as Partial<Project>);
  const cut = { clipId: 'clip_a', assetId: 'asset_1', sourceStart: 6.2 };
  const provider = new ScriptedProvider([
    { text: '', toolCalls: [{ id: 'c1', name: 'replace_clip', arguments: cut }] },
    { text: 'Done.', toolCalls: [] },
  ]);
  const stream = new Orchestrator(provider).streamAgent(
    { project, userPrompt: 'use the opening line', ledger },
    { conversationId: 'c', turnId: 't', now: () => 1000 },
    {},
  );
  for await (const event of stream) void event;
  return provider.requests
    .at(-1)!
    .messages.map((message) => String(message.content))
    .join('\n');
}

describe('a run ends a clip in a pause the transcript puts a word in', () => {
  const strays = '1 word into the next sentence';

  it('reads the sentence it plays, and no stray word', async () => {
    const told = await toldAfterTheCut(ledgerWith([[11.883, 12.531]]));
    expect(told).toContain('plays: clip_a "a liar."');
    expect(told).not.toContain(strays);
  });

  it('goes by the transcript while the pauses are still being measured', async () => {
    expect(await toldAfterTheCut(ledgerWith(null))).toContain(strays);
  });
});
