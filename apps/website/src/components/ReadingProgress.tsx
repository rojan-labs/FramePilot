'use client';

import { motion, useReducedMotion, useScroll, useSpring } from 'framer-motion';

/** A grease-pencil line across the top of the window that fills as you read down the page. */
export function ReadingProgress() {
  const { scrollYProgress } = useScroll();
  const reduceMotion = useReducedMotion();
  const smooth = useSpring(scrollYProgress, { stiffness: 260, damping: 40, restDelta: 0.001 });

  return (
    <motion.div
      aria-hidden
      className="fixed inset-x-0 top-0 z-[60] h-[2px] origin-left bg-accent"
      style={{ scaleX: reduceMotion ? scrollYProgress : smooth }}
    />
  );
}
