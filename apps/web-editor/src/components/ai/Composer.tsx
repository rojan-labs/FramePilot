/**
 * The AI composer (Phase 11 M8, ADR 0033): a workspace input, not a chat box.
 *
 * Adds a **slash-command palette** (FramePilot task commands), an
 * **included-context panel** (removable chips derived
 * from the project + selection + pinned entities), an **"@" pin-context picker**
 * (H1.5, P8.7 narrow slice — search timeline clips/`project.assets` and pin one as
 * extra context), and **reference tiles** (`ReferenceTile`) fed by a paste handler, a
 * file picker and a drag-and-drop target over the whole composer. Voice/mic is
 * intentionally absent (Approval A5). Pure presentational state lives here; the
 * parent owns the conversation + run.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import type { ReferenceRole, RunStatus } from '@framepilot/ai-sdk';
import type { Attachment, ContextItem } from '../../ai/conversation.js';
import {
  type PinnedEntity,
  filterAtEntities,
  filterSlashCommands,
  isAtQuery,
  isSlashQuery,
  removeAtQuery,
} from '../../ai/composerActions.js';
import { ICON_SIZE, Paperclip, Send, Square, X } from '../icons.js';
import { ReferenceTile } from './ReferenceTile.js';
import {
  ContextWindowIndicator,
  type ContextPhase,
  type ContextWindowState,
} from './ContextWindowIndicator.js';
import type { ContextDebugInfo } from './ContextDebugger.js';
import { runStatusLabel } from './statusTone.js';
import { BorderBeam } from 'border-beam';
import { ThinkingOrb, type OrbState } from 'thinking-orbs';
import { useEffectiveTheme } from '../../editor/theme-change.js';
import { usePrefersReducedMotion } from '../usePrefersReducedMotion.js';

/** Max composer height (px) before it scrolls internally — keep in sync with CSS. */
const MAX_COMPOSER_HEIGHT = 200;

/**
 * Which thinking-orb animation names each run phase. Each orb state is its own design
 * (a scan for search, a plait for planning), so the indicator says what kind of wait
 * this is instead of one generic spinner for all of them.
 */
const ORB_STATE_FOR_RUN: Partial<Record<RunStatus, OrbState>> = {
  accepted: 'connecting',
  thinking: 'breathing',
  searching: 'searching',
  reading: 'searching',
  planning: 'weaving',
  editing: 'shaping',
  executing: 'solving',
  generating: 'composing',
  running_tool: 'working',
  rendering: 'working',
};

/** Orb for a phase; waits on the editor (approval, answer) hold still at `breathing`. */
function orbStateFor(status: RunStatus): OrbState {
  return ORB_STATE_FOR_RUN[status] ?? 'breathing';
}

/** A run is waiting on the editor, not working: the orb pauses so nothing pretends to be busy. */
function isAwaitingEditor(status: RunStatus): boolean {
  return status === 'awaiting_approval' || status === 'awaiting_answer' || status === 'awaiting_input';
}

/**
 * Live run duration beside the activity label. The timer is presentation-only: the
 * durable run/event timestamps remain authoritative everywhere else in the app.
 */
function useElapsedRunTime(active: boolean): string {
  const [deciseconds, setDeciseconds] = useState(0);

  useEffect(() => {
    if (!active) {
      setDeciseconds(0);
      return;
    }

    setDeciseconds(0);
    const timer = window.setInterval(() => setDeciseconds((value) => value + 1), 100);
    return () => window.clearInterval(timer);
  }, [active]);

  const seconds = deciseconds / 10;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${(seconds % 60).toFixed(1)}s`;
}

export interface ComposerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop: () => void;
  readonly running: boolean;
  /** Current durable run phase, rendered as compact activity above the writing row. */
  readonly runStatus?: RunStatus;
  /** Most recent model call's prompt occupancy (per call, not cumulative cost). */
  readonly contextWindow: ContextWindowState;
  /**
   * What the current request is doing — assembling context, generating, or idle. Named
   * states rather than one spinner: they are different waits and read differently.
   */
  readonly contextPhase: ContextPhase;
  /** Dev-only context inspector data; absent in production builds. */
  readonly contextDebug?: ContextDebugInfo;
  /**
   * The live playhead chip, rendered into the context strip (P8.2 "knows").
   *
   * Passed as an element rather than a number so it can subscribe to the playhead
   * clock by itself — see `PlayheadContextChip`. Omitted where there is no editor
   * (previews, tests that render the composer alone).
   */
  readonly playheadChip?: JSX.Element;
  /** Included-context chips (already filtered by the parent's removals). */
  readonly contextItems: readonly ContextItem[];
  readonly onRemoveContext: (id: string) => void;
  readonly attachments: readonly Attachment[];
  readonly onRemoveAttachment: (id: string) => void;
  /** Measure this reference again (P3.6) — e.g. after a failed analysis. */
  readonly onReanalyzeAttachment?: (id: string) => void;
  /** Correct the role the classifier guessed (P3.6). */
  readonly onChangeAttachmentRole?: (id: string, role: ReferenceRole) => void;
  /**
   * Attach reference videos/images from a file picker (plan/system-mission P3.1). The
   * sidebar imports and analyzes them; the composer only collects the files.
   */
  readonly onAttachFiles?: (files: readonly File[]) => void;
  /**
   * Every clip/asset the "@" picker can pin (P8.7 narrow slice) — the parent
   * derives this from the project via `pinnableEntities`. Typing `@query` filters
   * this list into a dropdown; picking one calls {@link onPinEntity} and removes
   * the `@query` token from the composer text.
   */
  readonly atEntities: readonly PinnedEntity[];
  readonly onPinEntity: (entity: PinnedEntity) => void;
  /**
   * The message waiting behind the live run, rendered above the writing row. An element
   * rather than data so the parent owns its edit/remove lifecycle outright.
   */
  readonly queued?: JSX.Element;
  /**
   * The one queue slot is taken, so a submit during the run is refused and the text
   * stays in the box. Surfaced here so the refusal is visible instead of a dead Enter.
   */
  readonly queueFull?: boolean;
}

export function Composer(props: ComposerProps): JSX.Element {
  const { value, onChange, onSubmit, onStop, running } = props;
  const hasText = value.trim().length > 0;
  const queueRefused = running && props.queueFull === true && hasText;
  /**
   * Has the message wrapped past its first line?
   *
   * Drives the shell's shape only — a full pill while it is one line, a rounded
   * rectangle once it is taller. Measured in the auto-grow effect below rather than
   * derived from the text, because wrapping is a layout fact: a long paragraph wraps
   * to three lines without the value ever containing a newline.
   *
   * It lands on `.ai-composer-shell`, not on the writing row: the shell is the box
   * with the border and the radius, and the row inside it has neither.
   */
  const [multiline, setMultiline] = useState(false);
  const slashMatches = useMemo(() => filterSlashCommands(value), [value]);
  const atMatches = useMemo(
    () => filterAtEntities(value, props.atEntities),
    [value, props.atEntities],
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const elapsed = useElapsedRunTime(running);
  const theme = useEffectiveTheme();
  const reducedMotion = usePrefersReducedMotion();
  // border-beam reads `matchMedia` on mount; a host without it (an old embedded webview)
  // gets the orb and label only rather than a crashed composer.
  const showBeam = running && !reducedMotion && typeof globalThis.matchMedia === 'function';

  // Auto-grow the textarea to fit its content (#6) so a multi-line message expands
  // the box instead of clipping/scrolling — capped at MAX_COMPOSER_HEIGHT, after which
  // it scrolls internally. Runs on every value change (typing, prefill, or clearing).
  //
  // Empty content skips the scrollHeight measurement entirely and just clears the
  // inline height: this component remounts fresh whenever the AI rail collapses
  // and re-expands (WorkspaceShell drops it from the tree while collapsed), and a
  // synchronous scrollHeight read on that first layout can race the rail's CSS
  // width transition — an empty textarea has no content to legitimately need
  // 200px for, so there is nothing to measure that a plain reset doesn't already
  // get right (CSS `min-height: 24px` takes back over).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (value.trim() === '') {
      el.style.height = '';
      setMultiline(false);
      return;
    }
    el.style.height = 'auto';
    const content = el.scrollHeight;
    el.style.height = `${Math.min(content, MAX_COMPOSER_HEIGHT)}px`;
    // WRAPPED, not "contains a newline": a long single paragraph wraps to three lines
    // without the value holding one, and the shape has to follow what is on screen. One
    // line's worth of box is the line-height plus the input's own vertical padding, both
    // read off the element so a token change cannot desynchronise this from the CSS.
    const styles = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(styles.lineHeight);
    const padding = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom);
    // A fractional line-height and sub-pixel layout make an exact compare unreliable, so
    // "taller than one line plus half of another" is the threshold.
    setMultiline(Number.isFinite(lineHeight) ? content > padding + lineHeight * 1.5 : content > 44);
  }, [value]);

  // During a run the parent queues instead of sending, and refuses when the slot is taken.
  const submit = (): void => {
    if (hasText && !queueRefused) onSubmit();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !isSlashQuery(value) && !isAtQuery(value)) {
      event.preventDefault();
      submit();
    }
  };

  const pickEntity = (entity: PinnedEntity): void => {
    onChange(removeAtQuery(value));
    props.onPinEntity(entity);
  };

  /** Whether this host can import and measure a file at all (desktop only). */
  const canAttach = props.onAttachFiles !== undefined;

  /**
   * Paste a file, and get exactly what dropping one gives you.
   *
   * It used to mint the attachment itself — `{ id, kind, name }` and nothing else — and
   * never call `onAttachFiles`. So the file was never copied into the project and never
   * analyzed, but the chip looked ordinary: no status pill, no disclosure, no
   * Re-analyze, and it persisted across reloads forever. On submit it became a message
   * attachment with no profile, so the bubble said the user had attached something the
   * model was never given. Three entry points, two behaviours, and the broken one was
   * the one that looked fine.
   *
   * Now it routes through the same handler as drop and the paperclip, which imports and
   * measures. All files, not `files[0]` — pasting several silently discarded the rest.
   */
  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!canAttach) return;
    // Same filter as `onDrop`, and for the same reason stated there: only what this host
    // can measure. Note the paperclip path is deliberately more talkative — it renders an
    // `unsupported` chip explaining why — so pasting a PDF is quieter than choosing one.
    const files = Array.from(event.clipboardData.files).filter(
      (file) => file.type.startsWith('video/') || file.type.startsWith('image/'),
    );
    if (files.length === 0) return;
    event.preventDefault();
    props.onAttachFiles?.(files);
  };

  /**
   * Drag-and-drop onto the composer (P3.1). Dropping a file where you would type
   * "make it feel like this" is the gesture editors already have in their hands from
   * every other tool; the paperclip stays as the keyboard-reachable path.
   *
   * `dragDepth` counts enter/leave pairs: dragging across the tiles, the textarea and
   * the send button fires `dragleave` on each child, and a plain boolean would flicker
   * the drop state off while the pointer is still over the composer.
   */
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);

  const dragCarriesFiles = (event: React.DragEvent<HTMLDivElement>): boolean =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const onDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!canAttach || !dragCarriesFiles(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };

  const onDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!canAttach || !dragCarriesFiles(event)) return;
    // Without this the browser opens the dropped file instead of handing it over.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };

  const onDragLeave = (): void => {
    if (!canAttach) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const onDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!canAttach) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    // Only what this host can measure. A dropped PDF is silently not a reference —
    // announcing an error for a file the user can see is not a video is noise.
    const files = Array.from(event.dataTransfer?.files ?? []).filter(
      (file) => file.type.startsWith('video/') || file.type.startsWith('image/'),
    );
    if (files.length > 0) props.onAttachFiles?.(files);
  };

  return (
    <div
      className="ai-composer-shell"
      data-dragging={dragging ? '' : undefined}
      data-multiline={multiline ? '' : undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {showBeam ? (
        // A run is a long wait (agent turns take many seconds), so the composer carries a
        // travelling beam for exactly as long as the run lasts. It is an overlay sibling,
        // not a wrapper: border-beam clips its wrapper, and the slash menu and the drop
        // target both paint outside this shell. Reduced motion drops it entirely; the
        // orb and the status label below still say the run is live.
        <BorderBeam
          className="ai-composer-beam"
          size="md"
          colorVariant="sunset"
          staticColors
          theme={theme}
          strength={theme === 'light' ? 0.55 : 0.7}
          aria-hidden="true"
        >
          <div className="ai-composer-beam-edge" />
        </BorderBeam>
      ) : null}
      {dragging && (
        <div className="ai-composer-drop" role="status">
          Drop a reference video or image
        </div>
      )}
      {running && props.runStatus ? (
        // One live indicator for the whole run: a thinking orb whose animation names the
        // REAL phase (searching scans, planning plaits), the shimmering label, elapsed time.
        <div className="ai-composer-activity">
          <ThinkingOrb
            className="ai-activity-orb"
            state={orbStateFor(props.runStatus)}
            size={20}
            theme={theme}
            paused={isAwaitingEditor(props.runStatus)}
            aria-hidden="true"
          />
          <span className="ai-activity-label ai-shimmer-text" role="status" aria-live="polite">
            {runStatusLabel(props.runStatus)}
          </span>
          <span className="ai-activity-elapsed tabular" aria-hidden="true">
            {elapsed}
          </span>
        </div>
      ) : null}
      {props.contextItems.length > 0 && (
        // Included-context chips (P8.2/P8.4/P8.7/P12.7): what the orchestrator's
        // `context-builder` actually receives for the next turn — the always-on
        // project/timeline/transcript/asset chips and the playhead, plus a
        // "Selected" chip when the editor has a live timeline selection.
        //
        // Only the withholdable chips carry a remove control (`item.removable`):
        // removing the selection, a pin or a remembered decision genuinely keeps it
        // out of the next request (`AiSidebar` filters `contextItems` by the
        // removed-id list before it builds the request, and a memory chip's remove
        // forgets it outright). The rest are facts of the project snapshot the
        // request is built from and go whether or not a chip is drawn — so they
        // show no button rather than one that quietly does nothing.
        <div className="ai-context-chips" aria-label="Included context">
          {props.contextItems.map((item) => (
            <span
              key={item.id}
              className="ai-context-chip"
              data-kind={item.kind}
              title={item.label}
            >
              <span className="ai-context-chip-label">{item.label}</span>
              {item.removable && (
                <button
                  type="button"
                  aria-label={`Remove ${item.label}`}
                  onClick={() => props.onRemoveContext(item.id)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
          {props.playheadChip}
        </div>
      )}

      {props.attachments.length > 0 && (
        <div className="ai-attachments" aria-label="Attachments">
          {props.attachments.map((attachment) => (
            <ReferenceTile
              key={attachment.id}
              attachment={attachment}
              onRemove={props.onRemoveAttachment}
              {...(props.onReanalyzeAttachment ? { onReanalyze: props.onReanalyzeAttachment } : {})}
              {...(props.onChangeAttachmentRole
                ? { onChangeRole: props.onChangeAttachmentRole }
                : {})}
            />
          ))}
        </div>
      )}

      {props.queued}

      {queueRefused && (
        <p className="ai-composer-note" role="status">
          One message is already queued. Edit or remove it to queue this one.
        </p>
      )}

      {slashMatches.length > 0 && (
        <ul className="ai-slash" role="listbox" aria-label="Slash commands">
          {slashMatches.map((command) => (
            <li key={command.name}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => onChange(`/${command.name} `)}
              >
                <span className="ai-slash-name">/{command.name}</span>
                <span className="ai-slash-desc">{command.description}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {atMatches.length > 0 && (
        // "@" pin-context picker (P8.7 narrow slice): search timeline clips + project
        // assets and pin one as an extra, independently-removable context chip — mirrors
        // the slash-command dropdown's interaction shape (reuses its `.ai-slash` styles).
        <ul className="ai-slash" role="listbox" aria-label="Pin context">
          {atMatches.map((entity) => (
            <li key={`${entity.kind}:${entity.id}`}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => pickEntity(entity)}
              >
                <span className="ai-slash-name">@{entity.kind}</span>
                <span className="ai-slash-desc">{entity.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Context belongs to workspace chrome, not to the writing row. This component keeps
          owning the value but portals its control into the AI header, so it renders
          nothing here and is deliberately not a child of the row's layout. */}
      <ContextWindowIndicator
        value={props.contextWindow}
        phase={props.contextPhase}
        placement="header"
        {...(props.contextDebug ? { debug: props.contextDebug } : {})}
      />

      {/* ONE ROW: lead controls, the message, send — with every control anchored to the
          BOTTOM edge so nothing drifts downward as the message grows.

          The middle column is `minmax(0, 1fr)`, which is the whole fix for what this
          looked like before: the winning stylesheet declared three columns against a DOM
          that had two children, so the textarea sat in an `auto` column and shrank to its
          own content — the truncated "Message FramePilot…" with the icons crammed against
          it. A track that cannot grow past its content is not a text field. */}
      <div className="ai-composer">
        {/* One control now, and the wrapper stays anyway: it is the grid's first
            column, and it is what keeps the message's left edge in the same place on a
            host that cannot attach files (where this renders empty) as on one that can.
            The "+" that used to sit here opened seven canned prompts — four of which
            restated a slash command, and all seven of which were plain English the
            model classifies exactly as if they had been typed. A second discovery
            surface for prompts, in the narrowest part of the UI. */}
        <div className="ai-composer-lead">
          {props.onAttachFiles ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="video/*,image/*"
                multiple
                hidden
                aria-label="Reference files"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  if (files.length > 0) props.onAttachFiles?.(files);
                }}
              />
              <button
                type="button"
                className="ai-icon-button"
                aria-label="Attach reference video or image"
                title="Attach a reference video or image"
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={ICON_SIZE.sm} aria-hidden="true" />
              </button>
            </>
          ) : null}
        </div>

        <textarea
          ref={inputRef}
          className="ai-composer-input"
          value={value}
          placeholder={running ? 'Queue a follow-up…' : 'Message FramePilot…'}
          aria-label="Message FramePilot"
          rows={1}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />

        {running ? (
          // Queue sits BESIDE Stop, never in its place: typing a follow-up must not take
          // the kill switch away from someone who then sees the run going wrong.
          <div className="ai-composer-actions">
            {hasText && (
              <button
                type="button"
                className="ai-composer-send"
                aria-label="Queue message"
                title={
                  queueRefused
                    ? 'One message is already queued'
                    : 'Queue — sends when the run finishes'
                }
                disabled={queueRefused}
                onClick={submit}
              >
                <Send size={ICON_SIZE.sm} aria-hidden="true" />
              </button>
            )}
            {/* Visually STABLE stop control (H2): no pulsing/blinking — a static ring
                with distinct hover/pressed states; activity is signalled elsewhere
                (activity row + streaming text), never by animating the kill switch. */}
            <button
              type="button"
              className="ai-composer-stop"
              aria-label="Stop agent"
              title="Stop agent"
              onClick={onStop}
            >
              <Square size={12} aria-hidden="true" className="ai-composer-stop-glyph" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="ai-composer-send"
            aria-label="Send"
            title="Send"
            disabled={value.trim().length === 0}
            onClick={submit}
          >
            <Send size={ICON_SIZE.sm} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
