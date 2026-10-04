import { describe, expect, it } from 'vitest';
import type { ToolNode, ViewNode } from '@framepilot/ai-sdk';
import { askOutcome, pendingQuestions } from './askState.js';

const ask = (id: string, status: ToolNode['status'] = 'running', summary?: string): ToolNode => ({
  kind: 'tool',
  id,
  ts: 0,
  turnId: 't',
  toolName: 'ask_user',
  status,
  ask: {
    id: `e-${id}`,
    conversationId: 'c',
    ts: 0,
    turnId: 't',
    type: 'ask',
    toolCallId: id,
    question: `Question ${id}?`,
  },
  ...(summary !== undefined
    ? {
        result: {
          id: `r-${id}`,
          conversationId: 'c',
          ts: 0,
          turnId: 't',
          type: 'tool_result' as const,
          toolCallId: id,
          summary,
        },
      }
    : {}),
});

describe('askOutcome', () => {
  it('is pending while the call runs and nobody has replied', () => {
    expect(askOutcome(ask('a'), false)).toEqual({ state: 'pending' });
  });

  it('takes the answer from the settled result', () => {
    expect(askOutcome(ask('a', 'completed', 'Switch to 9:16'), false)).toEqual({
      state: 'answered',
      answer: 'Switch to 9:16',
    });
  });

  it('counts a local answer before the settling event arrives', () => {
    expect(
      askOutcome(ask('a'), false, { toolCallId: 'a', kind: 'answered', answer: ' Both ' }),
    ).toEqual({ state: 'answered', answer: 'Both' });
  });

  it('remembers a dismissal the stopped run never settled', () => {
    expect(askOutcome(ask('a'), true, { toolCallId: 'a', kind: 'cancelled' })).toEqual({
      state: 'dismissed',
    });
  });

  it('is unanswered when the run ended around it', () => {
    expect(askOutcome(ask('a'), true)).toEqual({ state: 'unanswered' });
  });
});

describe('pendingQuestions', () => {
  const nodes: ViewNode[] = [ask('a'), ask('b', 'completed', 'Yes'), ask('c')];

  it('lists every open question in the order asked', () => {
    expect(pendingQuestions(nodes, false, {}).map((n) => n.id)).toEqual(['a', 'c']);
  });

  it('drops a question the moment the editor answers it', () => {
    const replies = { a: { toolCallId: 'a', kind: 'answered' as const, answer: 'x' } };
    expect(pendingQuestions(nodes, false, replies).map((n) => n.id)).toEqual(['c']);
  });

  it('offers nothing once the run is over', () => {
    expect(pendingQuestions(nodes, true, {})).toEqual([]);
  });
});
