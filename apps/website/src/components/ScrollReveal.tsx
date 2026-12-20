'use client';

import { motion, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';

/**
 * Section copy that rises in with a soft blur the first time it scrolls into view
 * (transitions.dev texts reveal). `step` holds a line back so a heading lands before its lede.
 */
export function ScrollReveal({
  children,
  step = 0,
  className,
}: {
  children: ReactNode;
  step?: number;
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      data-reveal
      className={className}
      initial={reduceMotion ? false : { opacity: 0, y: 12, filter: 'blur(3px)' }}
      whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      viewport={{ once: true, margin: '0px 0px -12% 0px' }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: step * 0.07 }}
    >
      {children}
    </motion.div>
  );
}
