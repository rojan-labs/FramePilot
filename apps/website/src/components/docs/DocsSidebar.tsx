'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { motion, useReducedMotion } from 'framer-motion';
import type { DocNavGroup } from '@/lib/docs';

/**
 * The docs sidebar. The page you are on carries the grease-pencil colour, and that mark slides to
 * the next page when you move (the docs layout persists across pages, so it can).
 */
export function DocsSidebar({ nav }: { nav: DocNavGroup[] }) {
  // The site exports with trailing slashes, so /docs/x/ is the page /docs/x.
  const pathname = usePathname().replace(/\/$/, '');
  const reduceMotion = useReducedMotion();

  return (
    <nav aria-label="Documentation" className="flex flex-col gap-6 text-[13.5px]">
      {nav.map((group) => (
        <div key={group.category}>
          <p className="label mb-2.5">{group.category}</p>
          <ul className="border-l border-line">
            {group.items.map((item) => {
              const href = `/docs/${item.slug}`;
              const active = pathname === href;
              return (
                <li key={item.slug} className="relative">
                  {active && (
                    <motion.span
                      layoutId="docs-active"
                      aria-hidden
                      className="absolute inset-y-0 -left-px w-0.5 rounded-full bg-accent"
                      transition={
                        reduceMotion
                          ? { duration: 0 }
                          : { type: 'spring', stiffness: 420, damping: 38 }
                      }
                    />
                  )}
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className={`-ml-px block border-l-2 py-1.5 pl-3 transition-colors ${
                      active
                        ? 'border-transparent font-medium text-fg'
                        : 'border-transparent text-fg-secondary hover:border-line-strong hover:text-fg'
                    }`}
                  >
                    {item.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
