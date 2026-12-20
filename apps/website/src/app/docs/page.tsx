import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { getDocNav } from '@/lib/docs';
import { site } from '@/lib/site';
import { PageHeader } from '@/components/PageHeader';
import { LearnArrow } from '@/components/LearnArrow';

export const metadata: Metadata = pageMetadata({
  title: 'Docs',
  path: '/docs',
  description:
    'FramePilot documentation for installation, licensing, the editing workflow, AI agent tools, MCP, and deterministic rendering.',
});

export default function DocsHome() {
  const nav = getDocNav();
  const first = nav[0]?.items[0];

  return (
    <div className="pb-10">
      <PageHeader eyebrow="Docs" size="md" title="Learn FramePilot.">
        {first && (
          <Link href={`/docs/${first.slug}`} className="t-learn mt-6 inline-flex items-center gap-1 text-[14px] font-medium">
            <span className="link-mark">Start with {first.title}</span>
            <LearnArrow className="text-accent" />
          </Link>
        )}
      </PageHeader>

      <div className="mt-12 space-y-12">
        {nav.map((group) => (
          <section key={group.category}>
            <h2 className="label">{group.category}</h2>
            <ul className="mt-3 border-b border-line">
              {group.items.map((item) => (
                <li key={item.slug} className="border-t border-line">
                  <Link
                    href={`/docs/${item.slug}`}
                    className="group flex flex-col gap-1 py-4 sm:flex-row sm:items-baseline sm:gap-8"
                  >
                    <span className="shrink-0 text-[15px] font-medium text-fg transition-transform duration-300 ease-[var(--ease-snap)] group-hover:translate-x-1 sm:w-[230px]">
                      {item.title}
                    </span>
                    <span className="text-[13.5px] leading-6 text-fg-tertiary">{item.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <p className="mt-12 text-[13.5px] text-fg-tertiary">
        Stuck?{' '}
        <a href={`mailto:${site.email}`} className="link-mark">
          {site.email}
        </a>
      </p>
    </div>
  );
}
