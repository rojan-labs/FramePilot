import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ToolNode } from '@framepilot/ai-sdk';
import { QuestionDock } from './QuestionDock.js';

const askNode = (
  id: string,
  question: string,
  options?: readonly { label: string; description?: string }[],
): ToolNode => ({
  kind: 'tool',
  id,
  ts: 0,
  turnId: 't',
  toolName: 'ask_user',
  status: 'running',
  ask: {
    id: `e-${id}`,
    conversationId: 'c',
    ts: 0,
    turnId: 't',
    type: 'ask',
    toolCallId: id,
    question,
    ...(options ? { options } : {}),
  },
});

const faces = askNode('ask1', 'This footage has no faces to track. What would you like instead?', [
  { label: 'Punch in on the centre', description: 'A slow 110% push on each still.' },
  { label: 'Leave the framing alone' },
]);

describe('QuestionDock', () => {
  it('renders nothing when no question is open', () => {
    const { container } = render(<QuestionDock questions={[]} onAnswer={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the model’s own question and options verbatim', () => {
    // The wording is the model's, not ours — that is what lets a question nobody
    // anticipated render as well as one we designed for.
    render(<QuestionDock questions={[faces]} onAnswer={() => {}} />);
    expect(screen.getByText(/no faces to track/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Punch in on the centre/ })).toBeTruthy();
    expect(screen.getByText('A slow 110% push on each still.')).toBeTruthy();
  });

  it('sends the chosen option back addressed to the call that asked', () => {
    const onAnswer = vi.fn();
    render(<QuestionDock questions={[faces]} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole('button', { name: /Leave the framing alone/ }));
    expect(onAnswer).toHaveBeenCalledWith({
      toolCallId: 'ask1',
      kind: 'answered',
      answer: 'Leave the framing alone',
    });
  });

  it('always allows a free-text answer — the model can only guess at the options', () => {
    const onAnswer = vi.fn();
    render(<QuestionDock questions={[faces]} onAnswer={onAnswer} />);
    const input = screen.getByLabelText('Your answer');
    fireEvent.change(input, { target: { value: 'Actually, cut it to 15s' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAnswer).toHaveBeenCalledWith({
      toolCallId: 'ask1',
      kind: 'answered',
      answer: 'Actually, cut it to 15s',
    });
  });

  it('never sends an empty answer', () => {
    const onAnswer = vi.fn();
    render(<QuestionDock questions={[askNode('q', 'What is it for?')]} onAnswer={onAnswer} />);
    const input = screen.getByLabelText('Your answer');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('dismissing is a stop, not an answer', () => {
    const onAnswer = vi.fn();
    render(<QuestionDock questions={[faces]} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole('button', { name: /Dismiss and stop/ }));
    expect(onAnswer).toHaveBeenCalledWith({ toolCallId: 'ask1', kind: 'cancelled' });
  });

  it('puts the answer field in focus, because the run is waiting on it', () => {
    render(<QuestionDock questions={[faces]} onAnswer={() => {}} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Your answer'));
  });

  it('pages through several open questions, keeping each half-typed answer', () => {
    const second = askNode('ask2', 'Keep the music under the interview?');
    render(<QuestionDock questions={[faces, second]} onAnswer={() => {}} />);
    expect(screen.getByRole('region', { name: '2 questions from FramePilot' })).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'push in' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(screen.getByText('2 of 2')).toBeTruthy();
    expect(screen.getByText(/Keep the music/)).toBeTruthy();
    expect((screen.getByLabelText('Your answer') as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Previous question' }));
    expect((screen.getByLabelText('Your answer') as HTMLInputElement).value).toBe('push in');
  });

  it('moves on to the next open question once one is answered', () => {
    const second = askNode('ask2', 'Keep the music under the interview?');
    const { rerender } = render(<QuestionDock questions={[faces, second]} onAnswer={() => {}} />);
    // The sidebar drops an answered question from the list it passes in.
    rerender(<QuestionDock questions={[second]} onAnswer={() => {}} />);
    expect(screen.getByText(/Keep the music/)).toBeTruthy();
    expect(screen.queryByText('1 of 1')).toBeNull();
  });
});
