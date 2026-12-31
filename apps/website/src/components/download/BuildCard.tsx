import Link from 'next/link';
import { Beam } from '@/components/Beam';
import { LogoMark } from '@/components/Logo';

/**
 * One installer. The card leads to the started page, which saves the file and says what to do with
 * it; with no file in the release it leads to the releases page instead.
 */
export function BuildCard({
  title,
  detail,
  href,
  recommended = false,
}: {
  title: string;
  /** File type, architecture and size, e.g. ".dmg · 426 MB". */
  detail: string;
  href: string;
  /** The build for the visitor's own machine: it gets a slow outward glow. */
  recommended?: boolean;
}) {
  const external = !href.startsWith('/');

  const card = (
    <Link
      href={href}
      {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      className="group flex min-w-0 items-center gap-3 rounded-[var(--radius-lg)] border border-line bg-elevated px-4 py-4 shadow-[0_1px_0_var(--color-line-subtle)] press press-card hover:-translate-y-px hover:border-line-strong hover:shadow-[var(--shadow-object)] active:translate-y-0 active:shadow-[0_1px_0_var(--color-line-subtle)] sm:gap-4 sm:px-5"
    >
      <LogoMark size={36} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium text-fg">{title}</span>
        <span className="mt-0.5 block h-5 truncate font-mono text-[12.5px] leading-5 text-fg-tertiary">{detail}</span>
      </span>
      <span
        aria-hidden
        className="hidden size-9 shrink-0 place-items-center rounded-full min-[360px]:grid border border-line text-fg-secondary transition-colors duration-200 group-hover:border-fg group-hover:bg-fg group-hover:text-canvas"
      >
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200 ease-[var(--ease-snap)] group-hover:translate-y-px">
          <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" />
        </svg>
      </span>
    </Link>
  );

  if (!recommended) return card;
  return (
    <Beam size="pulse-outside" strength={0.6} className="min-w-0">
      {card}
    </Beam>
  );
}
