'use client';

import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import type { TocEntry } from '@/lib/markdown';

/**
 * On-page table of contents with scroll-spy. A single IntersectionObserver tracks
 * every heading and highlights the one currently in view.
 */
export function TocRail({ items }: { items: TocEntry[] }) {
  const [activeId, setActiveId] = useState<string | null>(items[0]?.id ?? null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (items.length === 0) return;
    const headings = items
      .map((i) => document.getElementById(i.id))
      .filter((el): el is HTMLElement => el !== null);

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActiveId(visible[0].target.id);
      },
      // Bias the "active" band toward the top third of the viewport.
      { rootMargin: '-80px 0px -66% 0px', threshold: 0 },
    );
    headings.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [items]);

  if (items.length === 0) return null;

  return (
    <nav aria-label="On this page" className="text-[12.5px]">
      <p className="label mb-3">On this page</p>
      <ul className="space-y-1.5 border-l border-line">
        {items.map((item) => (
          <li
            key={item.id}
            className="relative"
            style={{ paddingLeft: item.depth === 3 ? 20 : 12 }}
          >
            {activeId === item.id && (
              <motion.span
                layoutId="toc-active"
                aria-hidden
                className="absolute inset-y-0 -left-px w-0.5 rounded-full bg-accent"
                transition={
                  reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 38 }
                }
              />
            )}
            <a
              href={`#${item.id}`}
              aria-current={activeId === item.id ? 'location' : undefined}
              className={`block py-0.5 pl-3 transition-colors ${
                activeId === item.id ? 'text-accent' : 'text-fg-tertiary hover:text-fg-secondary'
              }`}
            >
              {item.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
