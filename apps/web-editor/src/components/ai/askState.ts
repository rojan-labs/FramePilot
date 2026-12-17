/**
 * Where one `ask_user` exchange stands, from the node plus what the editor did locally.
 *
 * Shared by the stream row (which shows the settled exchange) and the question dock (which
 * owns the live prompt), so the two can never disagree about whether a question is still
 * being asked.
 */
import type { ToolNode, ViewNode } from '@framepilot/ai-sdk';
import type { AiStreamAnswerMessage } from '@framepilot/shared-types';

export type AskState = 'pending' | 'answered' | 'dismissed' | 'unanswered';

/** What the editor has replied, keyed by the asking call's id. */
export type AskReplies = Readonly<Record<string, AiStreamAnswerMessage>>;

export interface AskOutcome {
  readonly state: AskState;
  /** The answer in the editor's words, when there is one. */
  readonly answer?: string;
}

/**
 * Settle one question.
 *
 * `reply` matters because a settling event is not guaranteed: dismissing STOPS the run, so
 * the call is usually never settled, and an answer is sent well before the call's
 * `completed` event comes back. Without it the row would say "never answered" about a
 * question the editor answered a moment ago, and the dock would keep offering it.
 */
export function askOutcome(
  node: ToolNode,
  runEnded: boolean,
  reply?: AiStreamAnswerMessage,
): AskOutcome {
  const answer =
    node.result?.summary?.trim() ||
    (reply?.kind === 'answered' ? reply.answer.trim() : undefined) ||
    undefined;
  const withAnswer = (state: AskState): AskOutcome =>
    answer !== undefined ? { state, answer } : { state };
  if (node.status === 'completed') return withAnswer('answered');
  if (node.status === 'cancelled' || reply?.kind === 'cancelled') return { state: 'dismissed' };
  if (node.status === 'running') {
    if (reply?.kind === 'answered') return withAnswer('answered');
    return runEnded ? withAnswer('unanswered') : { state: 'pending' };
  }
  return withAnswer('unanswered');
}

/**
 * The questions still waiting on the editor, oldest first.
 *
 * Several can be open at once: the model may ask in parallel tool calls within one turn,
 * and the run is blocked until every one of them is answered.
 */
export function pendingQuestions(
  nodes: readonly ViewNode[],
  runEnded: boolean,
  replies: AskReplies,
): ToolNode[] {
  if (runEnded) return [];
  const pending: ToolNode[] = [];
  for (const node of nodes) {
    if (node.kind !== 'tool' || !node.ask) continue;
    if (askOutcome(node, runEnded, replies[node.ask.toolCallId]).state === 'pending') {
      pending.push(node);
    }
  }
  return pending;
}
