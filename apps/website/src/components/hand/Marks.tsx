'use client';

import { motion } from 'framer-motion';
import type { CSSProperties, ReactNode } from 'react';
import { usePrefersReducedMotion } from '@/lib/usePrefersReducedMotion';

/*
 * Grease-pencil marks. Every path here was drawn by hand as a few loose cubic
 * curves, then roughened by the shared `#wax` filter (defined once in the root
 * layout) so the stroke breaks up the way wax does on film.
 *
 * Marks draw themselves the first time they scroll into view.
 */

const STROKE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

interface MarkProps {
  className?: string;
  style?: CSSProperties;
  delay?: number;
  /** Stroke width in viewBox units. */
  weight?: number;
  /** Draw immediately instead of waiting to be scrolled into view. */
  eager?: boolean;
}

function Draw({
  d,
  delay = 0,
  duration = 0.55,
  weight = 3,
  eager = false,
}: {
  d: string;
  delay?: number;
  duration?: number;
  weight?: number;
  eager?: boolean;
}) {
  const reduce = usePrefersReducedMotion();
  if (reduce) return <path d={d} {...STROKE} strokeWidth={weight} />;

  const drawn = { pathLength: 1, opacity: 1 };
  return (
    <motion.path
      d={d}
      {...STROKE}
      strokeWidth={weight}
      initial={{ pathLength: 0, opacity: 0 }}
      {...(eager ? { animate: drawn } : { whileInView: drawn, viewport: { once: true, margin: '-12% 0px' } })}
      transition={{
        pathLength: { delay, duration, ease: [0.4, 0, 0.2, 1] },
        opacity: { delay, duration: 0.01 },
      }}
    />
  );
}

function Svg({
  viewBox,
  className = '',
  style,
  stretch = false,
  children,
}: {
  viewBox: string;
  className?: string;
  style?: CSSProperties;
  stretch?: boolean;
  children: ReactNode;
}) {
  return (
    <svg
      viewBox={viewBox}
      aria-hidden
      focusable="false"
      preserveAspectRatio={stretch ? 'none' : 'xMidYMid meet'}
      className={`pointer-events-none overflow-visible text-accent ${className}`}
      style={{ filter: 'url(#wax)', ...style }}
    >
      {children}
    </svg>
  );
}

/** Two passes under a word, the second shorter. */
export function Underline({ className, style, delay = 0, weight = 3.2, eager }: MarkProps) {
  return (
    <Svg viewBox="0 0 300 18" stretch className={className} style={style}>
      <Draw d="M3 8 C 48 3, 96 12, 150 7 S 250 3, 297 9" delay={delay} weight={weight} eager={eager} />
      <Draw
        d="M34 14 C 90 10, 150 16, 262 12"
        delay={delay + 0.42}
        duration={0.36}
        weight={weight * 0.8}
        eager={eager}
      />
    </Svg>
  );
}

/** A loop around something, overshooting where it closes. */
export function Circle({ className, style, delay = 0, weight = 3, eager }: MarkProps) {
  return (
    <Svg viewBox="0 0 300 100" stretch className={className} style={style}>
      <Draw
        d="M168 9 C 84 1, 9 19, 8 49 C 7 80, 88 95, 172 91 C 250 87, 295 68, 292 42 C 289 17, 214 3, 118 12"
        delay={delay}
        duration={0.8}
        weight={weight}
        eager={eager}
      />
    </Svg>
  );
}

/** A curved arrow. Rotate or flip it with CSS to aim it. Points down-right. */
export function Arrow({ className, style, delay = 0, weight = 3, eager }: MarkProps) {
  return (
    <Svg viewBox="0 0 120 90" className={className} style={style}>
      <Draw d="M8 10 C 40 6, 82 26, 100 74" delay={delay} duration={0.5} weight={weight} eager={eager} />
      <Draw d="M79 62 L 101 77 L 108 50" delay={delay + 0.45} duration={0.25} weight={weight} eager={eager} />
    </Svg>
  );
}

/** A cross, for things we do not do. */
export function Cross({ className, style, delay = 0, weight = 4, eager }: MarkProps) {
  return (
    <Svg viewBox="0 0 100 100" stretch className={className} style={style}>
      <Draw d="M8 12 C 34 36, 62 62, 93 90" delay={delay} duration={0.3} weight={weight} eager={eager} />
      <Draw d="M90 9 C 66 34, 36 64, 10 92" delay={delay + 0.28} duration={0.3} weight={weight} eager={eager} />
    </Svg>
  );
}

/** One line through a row of text. */
export function Strike({ className, style, delay = 0, weight = 3, eager }: MarkProps) {
  return (
    <Svg viewBox="0 0 300 12" stretch className={className} style={style}>
      <Draw d="M2 7 C 60 3, 130 10, 190 5 S 270 8, 298 5" delay={delay} duration={0.4} weight={weight} eager={eager} />
    </Svg>
  );
}

/** A tick. */
export function Tick({ className, style, delay = 0, weight = 4, eager }: MarkProps) {
  return (
    <Svg viewBox="0 0 40 40" className={className} style={style}>
      <Draw d="M6 22 C 10 25, 13 29, 16 33 C 21 22, 27 13, 35 6" delay={delay} duration={0.35} weight={weight} eager={eager} />
    </Svg>
  );
}

/** Handwritten margin note. Always decorative: the set type carries the meaning. */
export function Note({
  children,
  className = '',
  rotate = -3,
  style,
}: {
  children: ReactNode;
  className?: string;
  rotate?: number;
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden
      className={`hand inline-block whitespace-nowrap ${className}`}
      style={{ transform: `rotate(${rotate}deg)`, ...style }}
    >
      {children}
    </span>
  );
}

/** The wax texture every mark shares. Render once, in the root layout. */
export function WaxFilter() {
  return (
    <svg aria-hidden focusable="false" width="0" height="0" className="absolute">
      <defs>
        <filter id="wax" x="-10%" y="-40%" width="120%" height="180%">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="4" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.4" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
  );
}
