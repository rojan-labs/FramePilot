import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPost, getPostSlugs, formatDate } from '@/lib/blog';
import { renderMarkdown } from '@/lib/markdown';
import { pageMetadata, articleJsonLd } from '@/lib/seo';
import { JsonLd } from '@/components/JsonLd';
import { DownloadButton } from '@/components/DownloadButton';
import { PageHeader } from '@/components/PageHeader';
import { LearnArrow } from '@/components/LearnArrow';
import { Prose } from '@/components/Prose';
import { ReadingProgress } from '@/components/ReadingProgress';

export function generateStaticParams() {
  return getPostSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) return {};
  return pageMetadata({
    title: post.title,
    description: post.description,
    path: `/blog/${post.slug}`,
    type: 'article',
    keywords: post.keywords,
    image: post.cover,
    publishedTime: post.date,
    authors: [post.author],
  });
}

export default async function BlogPostPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();
  const html = await renderMarkdown(post.content);

  return (
    <article className="pb-24 pt-10 sm:pb-28 sm:pt-14">
      <ReadingProgress />
      <JsonLd
        data={articleJsonLd({
          title: post.title,
          description: post.description,
          path: `/blog/${post.slug}`,
          date: post.date,
          author: post.author,
          image: post.cover,
        })}
      />

      <div className="container-x">
        <div className="mx-auto max-w-[720px]">
          <Link
            href="/blog"
            className="t-learn t-learn-back inline-flex items-center gap-1 text-[13px] text-fg-tertiary transition-colors hover:text-fg"
          >
            <LearnArrow />
            All notes
          </Link>

          <div className="mt-8">
            <PageHeader
              eyebrow={formatDate(post.date)}
              size="md"
              title={post.title}
              description={post.description}
              meta={`${post.readingMinutes} min · ${post.author}`}
            />
          </div>

          <Prose html={html} className="mt-12 border-t border-line pt-10" />

          <div className="mt-20 border-t border-line pt-10">
            <p className="display-md">Try it on your own footage.</p>
            <div className="mt-6">
              <DownloadButton size="lg" />
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
