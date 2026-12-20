'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

/** Delay per character position, so a multi-digit change ripples left to right. */
const STAGGER_S = 0.035;

/**
 * A number whose changed characters swap with a short rise: the old one leaves upward, the new
 * one comes up from below and settles with a slight overshoot (transitions.dev "Number pop-in").
 * Unchanged characters keep their key, so they never move. Each slot is a one-cell grid, so old
 * and new share the cell during the swap and the width never jumps.
 */
export function PopNumber({ value, className = '' }: { value: string; className?: string }) {
  const reduceMotion = useReducedMotion();

  return (
    <span className={`inline-flex ${className}`}>
      <span className="sr-only">{value}</span>
      {Array.from(value).map((char, index) => {
        const delay = STAGGER_S * index;
        return (
          <span key={index} aria-hidden className="inline-grid">
            <AnimatePresence initial={false}>
              <motion.span
                key={char}
                style={{ gridArea: '1 / 1' }}
                initial={
                  reduceMotion ? { opacity: 0 } : { opacity: 0, y: '0.32em', filter: 'blur(2px)' }
                }
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                exit={
                  reduceMotion ? { opacity: 0 } : { opacity: 0, y: '-0.32em', filter: 'blur(2px)' }
                }
                transition={
                  reduceMotion
                    ? { duration: 0.15 }
                    : {
                        y: { type: 'spring', stiffness: 520, damping: 26, delay },
                        default: { duration: 0.18, delay },
                      }
                }
              >
                {char}
              </motion.span>
            </AnimatePresence>
          </span>
        );
      })}
    </span>
  );
}
