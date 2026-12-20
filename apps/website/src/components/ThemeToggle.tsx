'use client';

import { useEffect, useState } from 'react';
import { nextTheme, THEME_KEY, type Theme } from '@/lib/theme';

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void> };
};

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* Storage unavailable: the choice lasts for this page only. */
  }
}

/**
 * The lamp switch. Where the browser supports view transitions, the new theme
 * spreads out from the switch itself, like a light coming on in the room.
 */
export function ThemeToggle({ className = '' }: { className?: string }) {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  }, []);

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    const target = nextTheme(theme ?? 'light');
    const doc = document as ViewTransitionDocument;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!doc.startViewTransition || reduce) {
      applyTheme(target);
      setTheme(target);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));

    const transition = doc.startViewTransition(() => {
      applyTheme(target);
      setTheme(target);
    });
    void transition.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 520, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', pseudoElement: '::view-transition-new(root)' },
      );
    });
  };

  const dark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={dark ? 'Lights on' : 'Lights off'}
      className={`press press-icon group grid size-9 place-items-center rounded-full text-fg-secondary hover:bg-panel hover:text-fg active:bg-panel ${className}`}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden className="overflow-visible">
        <mask id="fp-moon-mask">
          <rect width="24" height="24" fill="white" />
          <circle
            cx={dark ? 16.5 : 28}
            cy={dark ? 7.5 : 2}
            r="7"
            fill="black"
            style={{ transition: 'cx 420ms var(--ease-snap), cy 420ms var(--ease-snap)' }}
          />
        </mask>
        <circle
          cx="12"
          cy="12"
          r={dark ? 8 : 4.6}
          fill="currentColor"
          mask="url(#fp-moon-mask)"
          style={{ transition: 'r 420ms var(--ease-snap)' }}
        />
        <g
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          style={{
            transformOrigin: '12px 12px',
            transform: dark ? 'rotate(-50deg) scale(0.4)' : 'rotate(0deg) scale(1)',
            opacity: dark ? 0 : 1,
            transition: 'transform 420ms var(--ease-snap), opacity 240ms',
          }}
        >
          <path d="M12 2.2v2.1M12 19.7v2.1M2.2 12h2.1M19.7 12h2.1M5.1 5.1l1.5 1.5M17.4 17.4l1.5 1.5M5.1 18.9l1.5-1.5M17.4 6.6l1.5-1.5" />
        </g>
      </svg>
    </button>
  );
}
