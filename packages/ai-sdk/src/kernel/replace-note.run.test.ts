/**
 * Swapping a shot, through a run: it keeps its treatment, and the next request says what it kept.
 *
 * Product-ad run 1 had only `delete_clip` and `add_clip` for this. The new shot came back
 * ungraded and uncropped, and the film shipped with it.
 */
import { describe, expect, it } from 'vitest';
import { applyPatch, invertPatch } from '@framepilot/editor-core';
import { MaskLayerSchema, masksOf, type Clip, type Project } from '@framepilot/timeline-schema';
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

const DIGEST = 'b'.repeat(64);
const GRADE = {
  id: 'clip_a__grade',
  type: 'color_grade',
  params: { exposure: -0.08, temperature: 0.2 },
  keyframes: [],
};
const CROP = { x: 0.1, y: 0, width: 0.6, height: 0.6 };

/** A graded, cropped first shot with a tracked face mask, and a second file in the bin. */
function adProject(): Project {
  const media = { width: 1920, height: 1080, peaks: [0.5] };
  const project = makeProject({
    assets: [
      { id: 'asset_1', path: 'media/a.mp4', kind: 'video', durationSeconds: 30, media },
      { id: 'asset_2', path: 'media/b.mp4', kind: 'video', durationSeconds: 8, media },
    ],
  } as Partial<Project>);
  const shot = project.timeline.tracks[0]!.clips[0]!;
  shot.effects = [GRADE];
  shot.crop = CROP;
  shot.masks = [
    MaskLayerSchema.parse({
      id: 'face',
      kind: 'ellipse',
      cx: 900,
      cy: 500,
      rx: 80,
      ry: 80,
      tracking: {
        artifact: { key: DIGEST, sha256: DIGEST },
        method: 'position',
        referenceSourceTime: 1,
      },
    }),
  ];
  return project;
}

async function run(args: Record<string, unknown>) {
  const provider = new ScriptedProvider([
    { text: '', toolCalls: [{ id: 'c1', name: 'replace_clip', arguments: args }] },
    { text: 'Done.', toolCalls: [] },
  ]);
  const project = adProject();
  const events: AiEvent[] = [];
  const stream = new Orchestrator(provider).streamAgent(
    { project, userPrompt: 'swap the first shot' },
    { conversationId: 'c', turnId: 't', now: () => 1000 },
    {},
  );
  for await (const event of stream) events.push(event);
  const patches = events.flatMap((event) => (event.type === 'diff' ? [event.edit.patch] : []));
  return {
    project,
    patches,
    lastPrompt: provider.requests
      .at(-1)!
      .messages.map((message) => String(message.content))
      .join('\n'),
    cards: events.flatMap((event) => (event.type === 'tool_result' ? [event.summary] : [])),
  };
}

describe('a run swaps the footage of a shot', () => {
  it('keeps the grade and crop, says what went and what is heard, and undoes exactly', async () => {
    const { project, patches, lastPrompt, cards } = await run({
      clipId: 'clip_a',
      assetId: 'asset_2',
      sourceStart: 1.5,
    });
    const [patch] = patches;
    const after = applyPatch(project.timeline, patch as never);
    const shot = after.tracks[0]!.clips[0] as Clip;
    expect(shot).toMatchObject({
      id: 'clip_a',
      assetId: 'asset_2',
      start: 0,
      end: 6,
      sourceStart: 1.5,
      sourceEnd: 7.5,
      crop: CROP,
      effects: [GRADE],
    });
    expect(masksOf(shot)).toEqual([]);
    const undone = applyPatch(after, invertPatch(project.timeline, patch as never));
    expect(undone.tracks).toEqual(project.timeline.tracks);

    expect(lastPrompt).toContain(
      'replaced: clip_a shows asset_2 in place of asset_1. Kept: cropped · graded. ' +
        'Removed, because it traced the old picture: ellipse-cutout tracked. ' +
        'The crop was placed for the old picture: look at the shot. ' +
        "Sound: asset_1's own sound is no longer heard here; asset_2's own sound plays instead.",
    );
    // The editor's card stays a sentence (ADR 0200).
    expect(cards.join('\n')).not.toContain('Kept:');
  });

  it('refuses a file that runs out, with the latest second it could start from', async () => {
    const { patches, lastPrompt } = await run({
      clipId: 'clip_a',
      assetId: 'asset_2',
      sourceStart: 5,
    });
    expect(patches).toEqual([]);
    expect(lastPrompt).toContain('so it can start no later than 2.000s');
  });

  it('answers a swap that is already there as done, not as a failure', async () => {
    const { patches, lastPrompt } = await run({ clipId: 'clip_a', assetId: 'asset_1' });
    expect(patches).toEqual([]);
    expect(lastPrompt).toContain('already shows "asset_1" from 0s');
  });
});
