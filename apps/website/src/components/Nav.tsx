'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { motion, useReducedMotion } from 'framer-motion';
import { NAV_LINKS, site } from '@/lib/site';
import { LogoMark } from './Logo';
import { Button } from './Button';
import { ThemeToggle } from './ThemeToggle';
import { Underline } from './hand/Marks';

const FOCUSABLE =
  'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';

function isActive(pathname: string, href: string): boolean {
  if (href.includes('#')) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Nav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const reduceMotion = useReducedMotion();
  const panelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const close = useCallback(() => setOpen(false), []);

  // The menu is a route-level overlay: leaving the route must close it.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        toggleRef.current?.focus();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <header
        className={`sticky top-0 z-50 transition-[background,box-shadow,backdrop-filter] duration-300 ${
          scrolled || open
            ? 'bg-canvas/80 shadow-[0_1px_0_var(--color-line)] backdrop-blur-xl backdrop-saturate-150'
            : 'bg-transparent'
        }`}
      >
        <div className="container-x flex h-[var(--nav-h)] items-center justify-between gap-6">
          <Link
            href="/"
            aria-label={`${site.name} home`}
            className="group flex items-center gap-2.5 text-fg"
          >
            <LogoMark className="transition-transform duration-300 ease-[var(--ease-snap)] group-hover:-rotate-6" />
            <span className="font-display text-[18px] font-semibold tracking-[-0.035em]">
              {site.name}
            </span>
          </Link>

          {/* One highlight slides between the links you point at (transitions.dev sliding tabs). */}
          <nav
            aria-label="Primary"
            className="hidden items-center gap-1 md:flex"
            onMouseLeave={() => setHovered(null)}
          >
            {NAV_LINKS.map((link) => {
              const active = isActive(pathname, link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={active ? 'page' : undefined}
                  onMouseEnter={() => setHovered(link.href)}
                  onFocus={() => setHovered(link.href)}
                  onBlur={() => setHovered(null)}
                  className={`press relative isolate rounded-md px-3 py-2 text-[13.5px] ${
                    active ? 'text-fg' : 'text-fg-secondary hover:text-fg'
                  }`}
                >
                  {hovered === link.href && (
                    <motion.span
                      layoutId="nav-hover"
                      aria-hidden
                      className="absolute inset-0 -z-10 rounded-md bg-panel"
                      transition={
                        reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 40, mass: 0.8 }
                      }
                    />
                  )}
                  {link.label}
                  {active && (
                    <Underline eager className="absolute inset-x-2.5 -bottom-0.5 h-[7px] w-[calc(100%-20px)]" />
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5">
            <ThemeToggle />
            {/* Breakpoint on a wrapper: Button's own inline-flex would beat `hidden`. */}
            <span className="hidden sm:contents">
              <Button href="/download" size="sm">
                Download
              </Button>
            </span>
            <button
              ref={toggleRef}
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              aria-label={open ? 'Close menu' : 'Open menu'}
              onClick={() => setOpen((value) => !value)}
              className="press press-icon grid size-11 place-items-center rounded-full text-fg hover:bg-panel active:bg-panel md:hidden"
            >
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path
                  d="M3 6.5h14"
                  style={{
                    transformOrigin: '10px 6.5px',
                    transform: open ? 'translateY(3.5px) rotate(45deg)' : 'none',
                    transition: 'transform 260ms var(--ease-snap)',
                  }}
                />
                <path
                  d="M3 13.5h14"
                  style={{
                    transformOrigin: '10px 13.5px',
                    transform: open ? 'translateY(-3.5px) rotate(-45deg)' : 'none',
                    transition: 'transform 260ms var(--ease-snap)',
                  }}
                />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {/*
       * The panel is a sibling of the header, not a child: the open header
       * gets backdrop-filter, which makes it the containing block for fixed
       * descendants and would pin the panel inside the 64px bar.
       */}
      {open && (
        <div
          id={panelId}
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
          className="fixed inset-x-0 bottom-0 top-[var(--nav-h)] z-40 overflow-y-auto overscroll-contain bg-canvas md:hidden"
        >
          <nav aria-label="Mobile" className="container-x flex flex-col pb-10 pt-6">
            {[...NAV_LINKS, { label: 'Changelog', href: '/changelog' }].map((link, index) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={close}
                className="rise press origin-left border-b border-line py-4 font-display text-[34px] font-semibold tracking-[-0.045em] text-fg active:text-fg-secondary"
                style={{ animationDelay: `${index * 45}ms` }}
              >
                {link.label}
              </Link>
            ))}
            <Button href="/download" size="lg" className="mt-8 w-full" onClick={close}>
              Download
            </Button>
          </nav>
        </div>
      )}
    </>
  );
}
