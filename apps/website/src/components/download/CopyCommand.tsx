'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';

const COPIED_NOTICE_MS = 1800;

/** A shell command, selectable as text, with a copy key beside it. */
export function CopyCommand({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      // Clipboard blocked (insecure context, denied permission): the command stays selectable.
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_NOTICE_MS);
  };

  const icon = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, scale: 0.6, filter: 'blur(3px)' },
        animate: { opacity: 1, scale: 1, filter: 'blur(0px)' },
        exit: { opacity: 0, scale: 0.6, filter: 'blur(3px)' },
      };

  return (
    <div>
      <p className="text-[13px] text-fg-tertiary">{label}</p>
      <div className="mt-2 flex items-stretch overflow-hidden rounded-[var(--radius-md)] border border-line bg-panel/60 transition-colors duration-200 hover:border-line-strong">
        <code className="min-w-0 flex-1 px-4 py-3 font-mono text-[13px] leading-5 break-all text-fg">
          <span aria-hidden className="mr-2 select-none text-fg-muted">
            $
          </span>
          {command}
        </code>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy the ${label} command`}
          className="relative grid w-12 shrink-0 place-items-center border-l border-line text-fg-secondary transition-colors duration-150 hover:bg-panel hover:text-fg"
        >
          <AnimatePresence initial={false} mode="popLayout">
            <motion.svg
              key={copied ? 'check' : 'copy'}
              {...icon}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              viewBox="0 0 16 16"
              width="15"
              height="15"
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={copied ? 'text-success' : ''}
            >
              {copied ? (
                <path d="m3.5 8.5 3 3 6-7" />
              ) : (
                <>
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
                  <path d="M10.5 3.5v-.4A1.1 1.1 0 0 0 9.4 2H3.6A1.1 1.1 0 0 0 2.5 3.1v5.8a1.1 1.1 0 0 0 1.1 1.1h.4" />
                </>
              )}
            </motion.svg>
          </AnimatePresence>
          <span className="sr-only" aria-live="polite">
            {copied ? 'Copied to clipboard' : ''}
          </span>
        </button>
      </div>
    </div>
  );
}
