import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { renderMarkdown } from '@/lib/markdown';
import { getChangelogEntries, formatChangelogDate } from '@/lib/changelog';
import { PageHeader } from '@/components/PageHeader';
import { Prose } from '@/components/Prose';

export const metadata: Metadata = pageMetadata({
  title: 'Changelog',
  path: '/changelog',
  description: 'Every FramePilot release, with what changed and why it matters.',
  keywords: [
    'FramePilot changelog',
    "what's new FramePilot",
    'FramePilot updates',
    'FramePilot releases',
  ],
});

export default async function ChangelogPage() {
  const entries = getChangelogEntries();
  const rendered = await Promise.all(
    entries.map(async (entry) => ({ entry, html: await renderMarkdown(entry.content) })),
  );

  return (
    <section className="pb-24 pt-12 sm:pb-28 sm:pt-16">
      <div className="container-x">
        <PageHeader eyebrow="Changelog" title="What shipped." meta={`${rendered.length} ${rendered.length === 1 ? 'release' : 'releases'}`} />

        {rendered.length === 0 ? (
          <p className="mt-12 text-[14px] text-fg-tertiary">No updates yet.</p>
        ) : (
          <ol className="mt-12 sm:mt-14">
            {rendered.map(({ entry, html }, index) => (
              <li
                key={entry.slug}
                id={entry.version ?? entry.slug}
                className="flex scroll-mt-24 flex-col gap-4 border-t border-line py-10 md:flex-row md:gap-12 md:py-14"
              >
                <div className="label shrink-0 md:sticky md:top-24 md:w-[170px] md:self-start">
                  <time dateTime={entry.date} className="block text-fg">
                    {formatChangelogDate(entry.date)}
                  </time>
                  {entry.version && <p className="mt-1.5">v{entry.version}</p>}
                  {index === 0 && (
                    <p className="mt-3 inline-flex items-center gap-2 rounded-full border border-line px-2.5 py-1 text-accent">
                      <span aria-hidden className="live-dot" />
                      Latest
                    </p>
                  )}
                  {(entry.tags ?? []).length > 0 && (
                    <p className="mt-3 leading-4 text-fg-muted">{entry.tags?.join(' · ')}</p>
                  )}
                </div>
                <article className="min-w-0 max-w-[680px]">
                  <h2 className="display-md">{entry.title}</h2>
                  <p className="lede mt-4">{entry.summary}</p>
                  <Prose html={html} className="mt-6" />
                </article>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
