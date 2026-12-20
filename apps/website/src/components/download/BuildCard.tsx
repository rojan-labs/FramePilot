'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { Beam } from '@/components/Beam';
import { LogoMark } from '@/components/Logo';

/** How long the card says "Download started" before it settles back. */
const STARTED_NOTICE_MS = 4000;

/**
 * One installer. The link is the file itself, so the browser saves it and the visitor stays on
 * this page; the card then confirms that the download started, which is the only feedback a
 * cross-origin download gives.
 */
export function BuildCard({
  title,
  detail,
  href,
  fileName,
  recommended = false,
}: {
  title: string;
  /** File type, architecture and size, e.g. ".dmg · 426 MB". */
  detail: string;
  href: string;
  /** The installer's file name, when the link is to a file rather than the releases page. */
  fileName?: string;
  /** The build for the visitor's own machine: it gets a slow outward glow. */
  recommended?: boolean;
}) {
  const [started, setStarted] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const onClick = () => {
    if (!fileName) return;
    setStarted(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setStarted(false), STARTED_NOTICE_MS);
  };

  const swap = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, y: 6, filter: 'blur(2px)' },
        animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
        exit: { opacity: 0, y: -6, filter: 'blur(2px)' },
      };

  const card = (
    <a
      href={href}
      download={fileName}
      onClick={onClick}
      {...(fileName ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
      className="group flex min-w-0 items-center gap-3 rounded-[var(--radius-lg)] border border-line bg-elevated px-4 py-4 shadow-[0_1px_0_var(--color-line-subtle)] transition-[border-color,box-shadow,transform] duration-200 ease-[var(--ease-snap)] hover:-translate-y-px hover:border-line-strong hover:shadow-[var(--shadow-object)] active:translate-y-0 sm:gap-4 sm:px-5"
    >
      <LogoMark size={36} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium text-fg">{title}</span>
        <span className="relative mt-0.5 block h-5 overflow-hidden text-[13px]" aria-live="polite">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={started ? 'started' : 'idle'}
              {...swap}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className={`flex min-w-0 items-center gap-1.5 ${started ? 'text-success' : 'text-fg-tertiary'}`}
            >
              {started ? (
                <>
                  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m3.5 8.5 3 3 6-7" />
                  </svg>
                  Download started
                </>
              ) : (
                <span className="truncate font-mono text-[12.5px]">{detail}</span>
              )}
            </motion.span>
          </AnimatePresence>
        </span>
      </span>
      <span
        aria-hidden
        className="hidden size-9 shrink-0 place-items-center rounded-full min-[360px]:grid border border-line text-fg-secondary transition-colors duration-200 group-hover:border-fg group-hover:bg-fg group-hover:text-canvas"
      >
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200 ease-[var(--ease-snap)] group-hover:translate-y-px">
          <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" />
        </svg>
      </span>
    </a>
  );

  if (!recommended) return card;
  return (
    <Beam size="pulse-outside" strength={0.6} className="min-w-0">
      {card}
    </Beam>
  );
}
