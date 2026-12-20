'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';

const COPIED_NOTICE_MS = 1800;
const EASE = [0.22, 1, 0.36, 1] as const;

/*
 * Both states share one grid cell, so the outgoing icon or word fades out exactly where the
 * incoming one fades in. (AnimatePresence's popLayout re-positions the leaving element absolutely,
 * which made the old icon jump to the corner of the key.)
 */
const SAME_CELL = { gridArea: '1 / 1' } as const;

/**
 * A copy key: puts `text` on the clipboard, then swaps its copy icon for a check that draws itself
 * (transitions.dev icon swap and success check) and, with `caption`, its word from Copy to Copied.
 * While it shows the check it carries `data-copied="true"`, so a parent can light up around it.
 */
export function CopyButton({
  text,
  label,
  caption = false,
  className = '',
}: {
  text: string;
  /** Accessible name, e.g. "Copy the macOS and Linux command". */
  label: string;
  /** Show the word Copy / Copied beside the icon. */
  caption?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotion = useReducedMotion();

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard blocked (insecure context, denied permission): the text stays selectable.
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_NOTICE_MS);
  };

  const swap = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, scale: 0.7, filter: 'blur(3px)' },
        animate: { opacity: 1, scale: 1, filter: 'blur(0px)' },
        exit: { opacity: 0, scale: 0.7, filter: 'blur(3px)' },
      };
  const wordSwap = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, y: 6, filter: 'blur(2px)' },
        animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
        exit: { opacity: 0, y: -6, filter: 'blur(2px)' },
      };
  const timing = { duration: 0.2, ease: EASE };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={label}
      data-copied={copied}
      className={`press inline-flex items-center justify-center gap-2 ${className}`}
    >
      <span className={`grid place-items-center ${copied ? 'text-success' : ''}`}>
        <AnimatePresence initial={false}>
          <motion.svg
            key={copied ? 'check' : 'copy'}
            {...swap}
            transition={timing}
            style={SAME_CELL}
            viewBox="0 0 16 16"
            width="15"
            height="15"
            aria-hidden
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {copied ? (
              <motion.path
                d="m3.5 8.5 3 3 6-7"
                initial={{ pathLength: reduceMotion ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.3, delay: 0.06, ease: EASE }}
              />
            ) : (
              <>
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
                <path d="M10.5 3.5v-.4A1.1 1.1 0 0 0 9.4 2H3.6A1.1 1.1 0 0 0 2.5 3.1v5.8a1.1 1.1 0 0 0 1.1 1.1h.4" />
              </>
            )}
          </motion.svg>
        </AnimatePresence>
      </span>
      {caption && (
        <span
          aria-hidden
          className={`hidden justify-items-start sm:grid ${copied ? 'text-success' : ''}`}
        >
          {/* An invisible "Copied" holds the width, so the key never resizes mid-swap. */}
          <span className="invisible" style={SAME_CELL}>
            Copied
          </span>
          <AnimatePresence initial={false}>
            <motion.span
              key={copied ? 'copied' : 'copy'}
              {...wordSwap}
              transition={timing}
              style={SAME_CELL}
            >
              {copied ? 'Copied' : 'Copy'}
            </motion.span>
          </AnimatePresence>
        </span>
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to clipboard' : ''}
      </span>
    </button>
  );
}
