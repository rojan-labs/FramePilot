/** What is new in the version on offer: the same block in the update popover and in Settings. */
import { type JSX, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { ReleaseNotesMarkdown } from './ReleaseNotesMarkdown.js';

/** Scroll positions can rest on a fraction of a pixel. */
const EDGE_TOLERANCE_PX = 1;

const SCROLL_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

/** The editor's own shortcuts use the same keys to move the playhead and to play. */
function keepScrollKeys(event: KeyboardEvent): void {
  if (SCROLL_KEYS.has(event.key)) event.stopPropagation();
}

interface ScrollRoom {
  readonly overflows: boolean;
  /** There is more below what is showing. */
  readonly hasMore: boolean;
}

function NotesScroller({
  text,
  labelAs,
  titleId,
}: {
  readonly text: string;
  readonly labelAs: 'h4' | 'h6';
  readonly titleId: string;
}): JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [{ overflows, hasMore }, setRoom] = useState<ScrollRoom>({
    overflows: false,
    hasMore: false,
  });

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const measure = (): void => {
      const hidden = scroller.scrollHeight - scroller.clientHeight;
      const next: ScrollRoom = {
        overflows: hidden > EDGE_TOLERANCE_PX,
        hasMore: hidden - scroller.scrollTop > EDGE_TOLERANCE_PX,
      };
      setRoom((current) =>
        current.overflows === next.overflows && current.hasMore === next.hasMore ? current : next,
      );
    };
    measure();
    scroller.addEventListener('scroll', measure, { passive: true });
    // jsdom has none; the first measurement is enough there.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [text]);

  return (
    <div
      ref={scrollerRef}
      className="update-notes-scroll"
      data-more={hasMore || undefined}
      // A stop on the way to the buttons only when there is something to scroll.
      {...(overflows ? { tabIndex: 0, role: 'region', 'aria-labelledby': titleId } : {})}
      onKeyDown={keepScrollKeys}
    >
      <ReleaseNotesMarkdown text={text} labelAs={labelAs} />
    </div>
  );
}

export interface ReleaseNotesProps {
  readonly notes: string | null;
  /** The notes may still arrive. */
  readonly pending: boolean;
  /** The heading level of "What's new" on this surface; the notes' own headings go below it. */
  readonly titleAs: 'h3' | 'h5';
}

/** The notes, a placeholder while they may still arrive, or nothing at all. */
export function ReleaseNotes({
  notes,
  pending,
  titleAs: Title,
}: ReleaseNotesProps): JSX.Element | null {
  const titleId = useId();
  if (!notes && !pending) return null;
  return (
    <div className="update-notes">
      <Title id={titleId} className="update-notes-title">
        What&rsquo;s new
      </Title>
      {notes ? (
        <NotesScroller text={notes} labelAs={Title === 'h3' ? 'h4' : 'h6'} titleId={titleId} />
      ) : (
        <div className="update-notes-skeleton" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      )}
    </div>
  );
}
