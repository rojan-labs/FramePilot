/**
 * The model's open questions, pinned above the composer.
 *
 * A question used to render inline at the bottom of the activity stream, where it scrolled
 * away with everything else and competed with the run's own rows for attention. But while a
 * question is open the run is blocked on it: it is the one thing on screen the editor must
 * act on. So it lives here, docked to the composer where replies already go, and stays put
 * however far the stream scrolls. The stream keeps a quiet row for each question, and that
 * row expands into the question and the answer once the exchange settles.
 *
 * Several questions can be open at once (parallel tool calls in one turn). They are shown
 * one at a time, oldest first, with a pager: a stack of three full cards would push the
 * conversation off a 320px-wide sidebar.
 */
import { type JSX, useEffect, useId, useRef, useState } from 'react';
import type { ToolNode } from '@framepilot/ai-sdk';
import type { AiStreamAnswerMessage } from '@framepilot/shared-types';
import { Button } from '@framepilot/ui';
import { ChevronLeft, ChevronRight, ICON_SIZE, MessageCircleQuestion } from '../icons.js';

/**
 * May the dock move focus into its answer field?
 *
 * The run is blocked, so the field should be ready to type into, but not at the cost of
 * yanking focus out of the timeline or out of a message half-written in the composer.
 */
function canTakeFocus(dock: HTMLElement): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  if (dock.contains(active)) return true;
  if (!dock.closest('.ai-sidebar')?.contains(active)) return false;
  const isTextField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  return !isTextField || active.value === '';
}

export function QuestionDock({
  questions,
  onAnswer,
}: {
  /** The open questions, oldest first (see `pendingQuestions`). */
  questions: readonly ToolNode[];
  onAnswer: (reply: AiStreamAnswerMessage) => void;
}): JSX.Element | null {
  const [currentId, setCurrentId] = useState<string | null>(null);
  // Per question, so paging between two open questions never loses a half-typed answer.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const dockRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const questionId = useId();

  const index = Math.max(
    0,
    questions.findIndex((node) => node.id === currentId),
  );
  const current = questions[index];
  const ask = current?.ask;
  const askId = ask?.toolCallId;

  useEffect(() => {
    const dock = dockRef.current;
    if (askId && dock && canTakeFocus(dock)) inputRef.current?.focus();
  }, [askId]);

  if (!ask || !askId) return null;

  const draft = drafts[askId] ?? '';
  const total = questions.length;
  const options = ask.options ?? [];
  const answerWith = (value: string): void => {
    const answer = value.trim();
    if (!answer) return;
    onAnswer({ toolCallId: askId, kind: 'answered', answer });
  };
  const goTo = (next: number): void => {
    const target = questions[(next + total) % total];
    if (target) setCurrentId(target.id);
  };

  return (
    <div
      ref={dockRef}
      className="ai-ask ai-ask-dock"
      role="region"
      aria-label={total > 1 ? `${total} questions from FramePilot` : 'A question from FramePilot'}
      data-testid="ai-question-dock"
    >
      <div className="ai-ask-dock-bar">
        <span className="ai-ask-badge" aria-hidden="true">
          <MessageCircleQuestion size={13} />
        </span>
        <span className="ai-ask-dock-label">
          {total > 1 ? 'Questions for you' : 'A question for you'}
        </span>
        {total > 1 && (
          <span className="ai-ask-pager">
            <button
              type="button"
              className="ai-icon-action"
              aria-label="Previous question"
              onClick={() => goTo(index - 1)}
            >
              <ChevronLeft size={ICON_SIZE.sm} aria-hidden="true" />
            </button>
            <span className="ai-ask-pager-count tabular" aria-live="polite">
              {index + 1} of {total}
            </span>
            <button
              type="button"
              className="ai-icon-action"
              aria-label="Next question"
              onClick={() => goTo(index + 1)}
            >
              <ChevronRight size={ICON_SIZE.sm} aria-hidden="true" />
            </button>
          </span>
        )}
      </div>
      {/* Keyed by the question so a newly shown one replays the entrance and starts clean. */}
      <div key={askId} className="ai-ask-dock-body">
        <p id={questionId} className="ai-ask-question">
          {ask.question}
        </p>
        {options.length > 0 && (
          <div className="ai-ask-options">
            {options.map((option) => (
              <button
                key={option.label}
                type="button"
                className="ai-ask-option"
                onClick={() => answerWith(option.label)}
              >
                <span className="ai-ask-mark" aria-hidden="true" />
                <span className="ai-ask-option-text">
                  <span className="ai-ask-option-label">{option.label}</span>
                  {option.description && (
                    <span className="ai-ask-option-detail">{option.description}</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="ai-ask-free">
          <input
            ref={inputRef}
            type="text"
            className="ai-ask-input"
            value={draft}
            placeholder={options.length > 0 ? 'Or tell it something else…' : 'Type your answer…'}
            aria-label="Your answer"
            aria-describedby={questionId}
            onChange={(e) => setDrafts((all) => ({ ...all, [askId]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                answerWith(draft);
              }
            }}
          />
        </div>
      </div>
      <div className="ai-ask-footer">
        <button
          type="button"
          className="ai-ask-dismiss"
          onClick={() => onAnswer({ toolCallId: askId, kind: 'cancelled' })}
        >
          Dismiss and stop
        </button>
        <Button
          variant="primary"
          size="sm"
          onClick={() => answerWith(draft)}
          disabled={draft.trim() === ''}
        >
          Send
        </Button>
      </div>
    </div>
  );
}
