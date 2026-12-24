/**
 * The editor-facing text gate: nothing an editor reads carries a tool name, an internal id
 * or a parameter name.
 *
 * `editor-voice.test.ts` and `editor-reason.test.ts` prove the two helpers. This file proves
 * the WIRING, end to end through `streamAgent`, with a model that does everything the
 * captured runs did wrong at once: it writes a clip id, a tool name, a parameter name and an
 * evidence handle into its own prose, restyles a title to the look it already has (desktop
 * run `b1bfc5b9`), restyles a clip that is not text, and proposes a trim the timeline refuses.
 *
 * Every surface the sidebar shows without being asked is checked — streamed prose, settled
 * messages, the end-of-run receipt and its Skipped card, notices, warnings, plan items, row
 * titles, action chips and the reason stored on the edit. The one surface that is NOT
 * projected, a tool result's own payload, is checked the other way: it must still name the
 * id, because an exported run is debugged from it.
 */
import { describe, expect, it } from 'vitest';
import { Orchestrator, type StreamOptions } from './orchestrator.js';
import type { AiEvent } from './events.js';
import type { ContextInput } from './context-builder.js';
import type {
  AiCompletionRequest,
  AiProvider,
  AiResponse,
  ProviderChunk,
} from './providers/types.js';
import { makeProject } from './__fixtures__/project.js';
import { registryVocabulary } from './editor-voice-registry.js';

const opts: StreamOptions = { conversationId: 'conv_gate', turnId: 'turn_gate', now: () => 1000 };

/** The id the engine mints for a text overlay on `layer_overlay_5` starting at 0s. */
const TITLE_ID = 'text__layer_overlay_5_0';

type Turn = { text: string; calls?: AiResponse['toolCalls'] };

/** Streams each turn's text in small deltas, the way a real provider does. */
class ScriptedProvider implements AiProvider {
  public readonly name = 'mock' as const;
  private index = 0;
  public constructor(private readonly turns: readonly Turn[]) {}

  private next(): Turn {
    const turn = this.turns[Math.min(this.index, this.turns.length - 1)]!;
    this.index += 1;
    return turn;
  }

  public async complete(_request: AiCompletionRequest): Promise<AiResponse> {
    const turn = this.next();
    return { text: turn.text, toolCalls: turn.calls ?? [] };
  }

  public async *stream(_request: AiCompletionRequest): AsyncGenerator<ProviderChunk> {
    const turn = this.next();
    for (let i = 0; i < turn.text.length; i += 5) {
      yield { type: 'text-delta', text: turn.text.slice(i, i + 5) };
    }
    for (const call of turn.calls ?? []) yield { type: 'tool-call', call };
    yield { type: 'done', text: turn.text };
  }
}

const SCRIPT: readonly Turn[] = [
  {
    text: 'Adding the title over the opening shot.',
    calls: [
      { id: 'c1', name: 'add_track', arguments: { type: 'overlay', id: 'layer_overlay_5' } },
      {
        id: 'c2',
        name: 'add_text_layer',
        arguments: { trackId: 'layer_overlay_5', text: 'NEPAL', start: 0, end: 3 },
      },
    ],
  },
  {
    // Everything a captured run leaked, in one reply.
    text:
      `Now set_text_style on ${TITLE_ID} with xPercent 30, ` +
      'then trim_clip so clip_a runs longer on layer_overlay_5.',
    calls: [
      { id: 'c3', name: 'set_text_style', arguments: { clipId: TITLE_ID, xPercent: 30 } },
      // The look it now has. Run b1bfc5b9 put this on the Skipped card; it is done instead.
      { id: 'c4', name: 'set_text_style', arguments: { clipId: TITLE_ID, xPercent: 30 } },
      // Extending the first clip over its neighbour: the timeline refuses the overlap.
      { id: 'c5', name: 'trim_clip', arguments: { clipId: 'clip_a', end: 8 } },
      // A clip that is not text: a real refusal, so it stays on the Skipped card.
      { id: 'c6', name: 'set_text_style', arguments: { clipId: 'clip_a', color: '#ffffff' } },
    ],
  },
  {
    text:
      `Done. ${TITLE_ID} sits where add_text_layer put it, sizePercent unchanged. ` +
      'The timeline read [ev_2] confirms it.',
  },
];

async function run(): Promise<AiEvent[]> {
  const input: ContextInput = { project: makeProject(), userPrompt: 'add a NEPAL title' };
  const events: AiEvent[] = [];
  const orchestrator = new Orchestrator(new ScriptedProvider(SCRIPT));
  for await (const event of orchestrator.streamAgent(input, opts)) events.push(event);
  return events;
}

/** One string per thing the sidebar shows without the editor opening anything. */
function visibleText(events: readonly AiEvent[]): string[] {
  const shown: string[] = [];
  /** Streamed prose, joined per message — a leak can straddle two deltas. */
  const streamed = new Map<string, string>();
  for (const event of events) {
    switch (event.type) {
      case 'assistant_delta':
        streamed.set(event.parentId, (streamed.get(event.parentId) ?? '') + event.chunk);
        break;
      case 'assistant_message':
      case 'notification':
      case 'warning':
        shown.push(event.text);
        break;
      case 'error':
        shown.push(event.message);
        break;
      case 'review_finding':
        shown.push(event.detail);
        break;
      case 'plan':
        for (const step of event.steps) shown.push(step.label, step.detail ?? '');
        break;
      case 'tool_call':
        shown.push(event.title ?? '');
        break;
      case 'ask':
        shown.push(event.question, ...(event.options ?? []).map((option) => option.label));
        break;
      case 'timeline_action':
        shown.push(event.action, event.detail, ...(event.refs ?? []).map((ref) => ref.label));
        break;
      case 'diff':
        shown.push(event.edit.patch.reason);
        break;
      default:
        break;
    }
  }
  return [...shown, ...streamed.values()].filter((text) => text !== '');
}

describe('editor-facing text gate — streamAgent', () => {
  const { toolNames, parameterNames } = registryVocabulary();
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** Any registered tool name with an underscore in it, as a whole token. */
  const TOOL_NAME = new RegExp(
    `(?<![A-Za-z0-9_])(?:${toolNames
      .filter((name) => name.includes('_'))
      .map(escape)
      .join('|')})(?![A-Za-z0-9_])`,
  );
  /** Any camelCase parameter name of any tool, as a whole token. */
  const PARAMETER_NAME = new RegExp(
    `(?<![A-Za-z0-9_])(?:${parameterNames
      .filter((name) => /[a-z][A-Z]/.test(name))
      .map(escape)
      .join('|')})(?![A-Za-z0-9_])`,
  );
  const MINTED_ID = /[A-Za-z0-9]+__[A-Za-z0-9_]+/;
  const EVIDENCE_HANDLE = /\bev_\d+\b/;

  it('shows the editor no tool name, id, parameter or handle, on any visible surface', async () => {
    const shown = visibleText(await run());
    // The run really did produce the surfaces being checked.
    expect(shown.some((text) => text.includes('**Applied'))).toBe(true);
    expect(shown.some((text) => text.includes('NEPAL'))).toBe(true);
    for (const text of shown) {
      expect(text, text).not.toMatch(MINTED_ID);
      expect(text, text).not.toMatch(TOOL_NAME);
      expect(text, text).not.toMatch(PARAMETER_NAME);
      expect(text, text).not.toMatch(EVIDENCE_HANDLE);
      // A machine-shaped track id is named as the track; the title by its words.
      expect(text, text).not.toContain('layer_overlay_5');
    }
  });

  it('keeps the Skipped card, and says what was attempted and why in editing words', async () => {
    const report = visibleText(await run()).find((text) => text.includes('**Skipped:**')) ?? '';
    expect(report).toContain('proposed change');
    expect(report).toContain('did not go through:');
    expect(report).toContain('is not a text overlay');
    expect(report).not.toMatch(/Refused|Rejected|you gave/);
  });

  it('settles a restyle to the look already there on its own card, not as skipped', async () => {
    const events = await run();
    const card = events.find((event) => event.type === 'tool_result' && event.toolCallId === 'c4');
    expect(card).toMatchObject({
      summary: 'Restyling the text on “NEPAL”: it already looks that way, so nothing changed',
    });
    const report = visibleText(events).find((text) => text.includes('**Skipped:**')) ?? '';
    expect(report).not.toContain('it already looks that way');
  });

  it('says the model’s own prose in editing words as it streams', async () => {
    const events = await run();
    const streamed = events
      .filter((event) => event.type === 'assistant_delta')
      .map((event) => (event.type === 'assistant_delta' ? event.chunk : ''))
      .join('');
    expect(streamed).toContain('“NEPAL”');
    expect(streamed).toContain('set text style');
    // The settled message and the stream are the same text: one copy, the clean one.
    const settled = events
      .filter((event) => event.type === 'assistant_message')
      .map((event) => (event.type === 'assistant_message' ? event.text : ''));
    expect(settled.some((text) => text.includes('“NEPAL” sits where'))).toBe(true);
  });

  it('leaves a tool result naming the id, so an exported run can still be debugged', async () => {
    const results = (await run()).filter((event) => event.type === 'tool_result');
    const raw = JSON.stringify(results);
    expect(raw).toContain(TITLE_ID);
    expect(raw).toContain('set_text_style');
  });
});
