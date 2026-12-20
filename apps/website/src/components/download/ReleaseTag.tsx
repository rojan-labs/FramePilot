'use client';

import Link from 'next/link';
import { useLatestRelease } from '@/lib/useLatestRelease';

const RELEASE_DATE = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** "v0.0.2 · Dec 17, 2026", linked to the changelog rather than to GitHub. */
export function ReleaseTag() {
  const release = useLatestRelease();
  if (!release) return null;
  const date = release.publishedAt ? RELEASE_DATE.format(new Date(release.publishedAt)) : null;
  return (
    <Link
      href="/changelog"
      className="group inline-flex items-center gap-2 rounded-full border border-line px-3 py-1 font-mono text-[12px] text-fg-secondary transition-colors duration-150 hover:border-line-strong hover:text-fg"
    >
      <span className="text-fg">{release.tag}</span>
      {date && <span className="font-sans text-fg-tertiary">{date}</span>}
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-150 group-hover:translate-x-0.5">
        <path d="M6 3.5 10.5 8 6 12.5" />
      </svg>
    </Link>
  );
}
