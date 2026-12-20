import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDoc, getDocSlugs, getDocNeighbors } from '@/lib/docs';
import { renderMarkdown, extractToc } from '@/lib/markdown';
import { pageMetadata } from '@/lib/seo';
import { TocRail } from '@/components/docs/TocRail';
import { PageHeader } from '@/components/PageHeader';
import { LearnArrow } from '@/components/LearnArrow';
import { Prose } from '@/components/Prose';

export function generateStaticParams() {
  return getDocSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const doc = getDoc(slug);
  if (!doc) return {};
  return pageMetadata({ title: doc.title, description: doc.description, path: `/docs/${doc.slug}` });
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = getDoc(slug);
  if (!doc) notFound();

  const html = await renderMarkdown(doc.content);
  const toc = extractToc(doc.content);
  const { prev, next } = getDocNeighbors(slug);

  return (
    <div className="grid gap-10 xl:grid-cols-[minmax(0,700px)_180px] xl:justify-between">
      <article className="min-w-0">
        <PageHeader
          eyebrow={doc.category}
          size="md"
          title={doc.title}
          description={doc.description}
        />

        <Prose html={html} className="mt-10 border-t border-line pt-8" />

        <nav className="mt-16 flex flex-col justify-between gap-6 border-t border-line pt-6 sm:flex-row">
          {prev ? (
            <Link href={`/docs/${prev.slug}`} className="t-learn t-learn-back group text-left">
              <span className="label inline-flex items-center gap-1">
                <LearnArrow className="text-[12px]" />
                Previous
              </span>
              <p className="mt-1.5 text-[13px] font-medium text-fg group-hover:text-accent">
                {prev.title}
              </p>
            </Link>
          ) : (
            <span />
          )}
          {next && (
            <Link href={`/docs/${next.slug}`} className="t-learn group text-left sm:text-right">
              <span className="label inline-flex items-center gap-1">
                Next
                <LearnArrow className="text-[12px]" />
              </span>
              <p className="mt-1.5 text-[13px] font-medium text-fg group-hover:text-accent">
                {next.title}
              </p>
            </Link>
          )}
        </nav>
      </article>

      <aside className="hidden xl:block">
        <div className="sticky top-24">
          <TocRail items={toc} />
        </div>
      </aside>
    </div>
  );
}
