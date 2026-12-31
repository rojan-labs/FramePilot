/**
 * Minimal, non-blocking toast notifications (plan 3.4 Part 4, PROMPT §7). Toasts
 * replace the old inline red validation-issue list: a rejected edit surfaces here
 * as a calm, auto-dismissing message instead of shifting the toolbar layout.
 *
 * `useToasts` is a small local queue (push / dismiss, auto-expiry). `<Toasts>`
 * renders the stack and, given the editor, watches `state.issues` to raise an
 * error toast whenever a patch is rejected — read-only observation, never an edit.
 *
 * Successful edits are intentionally NOT announced here: the project history
 * panel (HistoryPanel) is the durable, scrubbable record of every change, so a
 * per-edit "Timeline updated" toast would be redundant noise. Only failures
 * (which the panel does not surface) still toast.
 */
import {
  type JSX,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { UseEditor } from '../editor/useEditor.js';
import { AlertTriangle, Check, ICON_SIZE, X } from './icons.js';

/** Visual tone of a toast. */
export type ToastTone = 'info' | 'success' | 'error';

export interface Toast {
  readonly id: number;
  /** A short first line, for news that needs a sentence of explanation under it. */
  readonly title?: string;
  readonly message: string;
  readonly tone: ToastTone;
  /** How long it stays, when its tone's usual time is too short to read and act on. */
  readonly durationMs?: number;
  /** Optional inline action (e.g. "Undo"). */
  readonly action?: { readonly label: string; readonly run: () => void };
}

/** Fits the message's cap height; `ICON_SIZE.sm` is drawn for icon-only buttons. */
const MARK_ICON_SIZE = 14;

/** What tells a failure from a success before a word is read; plain news has no mark. */
function ToastMark({ tone }: { readonly tone: ToastTone }): JSX.Element | null {
  if (tone === 'info') return null;
  const Icon = tone === 'error' ? AlertTriangle : Check;
  return <Icon className="toast-mark" size={MARK_ICON_SIZE} aria-hidden="true" />;
}

/** How long a toast stays before auto-dismissing, by tone (ms). */
const AUTO_DISMISS_MS: Record<ToastTone, number> = {
  info: 4000,
  success: 4000,
  error: 6000,
};

export interface ToastQueue {
  readonly toasts: readonly Toast[];
  readonly push: (toast: Omit<Toast, 'id'>) => void;
  readonly dismiss: (id: number) => void;
}

/** A self-expiring toast queue. */
export function useToasts(): ToastQueue {
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number): void => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (toast: Omit<Toast, 'id'>): void => {
      const id = nextId.current++;
      setToasts((current) => [...current, { ...toast, id }]);
      setTimeout(() => dismiss(id), toast.durationMs ?? AUTO_DISMISS_MS[toast.tone]);
    },
    [dismiss],
  );

  return useMemo(() => ({ toasts, push, dismiss }), [toasts, push, dismiss]);
}

const SharedToastQueue = createContext<ToastQueue | null>(null);

/**
 * One queue for the whole app, so news that is not about an edit (an update is ready) shows in
 * the same stack as the editor's own, and survives moving between the home screen and a project.
 */
export function ToastQueueProvider({ children }: { readonly children: ReactNode }): JSX.Element {
  const queue = useToasts();
  return <SharedToastQueue.Provider value={queue}>{children}</SharedToastQueue.Provider>;
}

/** The app-wide queue, or null outside {@link ToastQueueProvider}. */
export function useToastQueue(): ToastQueue | null {
  return useContext(SharedToastQueue);
}

/** A failure the host reports itself (one that never reached the validator). */
export interface ToastNotice {
  /** A new id raises a new toast; the same id again does not. */
  readonly id: number;
  readonly message: string;
}

export interface ToastsProps {
  /** When provided, rejected-patch issues are surfaced as error toasts. */
  readonly editor?: UseEditor;
  /**
   * A failure outside the patch path — a sticker dropped on the timeline that main could not
   * copy into the project (plan/elements EL6b) — raised as an error toast.
   */
  readonly notice?: ToastNotice | null;
}

/**
 * The toast stack. Pass `editor` to auto-surface validation failures. It draws the app-wide
 * queue where there is one, and a {@link useToasts} queue of its own otherwise.
 */
export function Toasts({ editor, notice = null }: ToastsProps): JSX.Element {
  const ownQueue = useToasts();
  const { toasts, push, dismiss } = useToastQueue() ?? ownQueue;
  const lastNoticeId = useRef<number | null>(null);

  useEffect(() => {
    if (notice === null || notice.id === lastNoticeId.current) return;
    lastNoticeId.current = notice.id;
    push({ tone: 'error', message: notice.message });
  }, [notice, push]);
  // Track the last issue signature so we raise one toast per rejection, not per render.
  const lastIssueKey = useRef<string>('');

  useEffect(() => {
    const issues = editor?.state.issues ?? [];
    if (issues.length === 0) {
      lastIssueKey.current = '';
      return;
    }
    const key = issues.map((issue) => `${issue.code}:${issue.message}`).join('|');
    if (key === lastIssueKey.current) return;
    lastIssueKey.current = key;
    push({ tone: 'error', message: issues[0]!.message });
  }, [editor?.state.issues, push]);

  return (
    <div className="toast-host" role="status" aria-live="polite" aria-label="notifications">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast is-${toast.tone}`}>
          <ToastMark tone={toast.tone} />
          <span className="toast-message">
            {toast.title !== undefined && <strong className="toast-title">{toast.title}</strong>}
            {toast.message}
          </span>
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                toast.action!.run();
                dismiss(toast.id);
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss notification"
            onClick={() => dismiss(toast.id)}
          >
            <X size={ICON_SIZE.sm} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
