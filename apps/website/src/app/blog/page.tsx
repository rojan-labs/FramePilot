import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { getAllPosts, formatDate } from '@/lib/blog';
import { PageHeader } from '@/components/PageHeader';
import { LearnArrow } from '@/components/LearnArrow';

export const metadata: Metadata = pageMetadata({
  title: 'Blog',
  path: '/blog',
  description:
    'Guides and deep dives on AI-assisted video editing, timeline automation, captions, and agent workflows from the FramePilot team.',
  keywords: ['AI video editing blog', 'video editing guides', 'FramePilot blog'],
});

export default function BlogIndexPage() {
  const posts = getAllPosts();

  return (
    <section className="pb-24 pt-12 sm:pb-28 sm:pt-16">
      <div className="container-x">
        <PageHeader eyebrow="Blog" title="Notes." description="Editing, agents, and how the thing is built." />

        {posts.length === 0 ? (
          <p className="mt-12 text-[14px] text-fg-tertiary">No posts yet.</p>
        ) : (
          <ol className="mt-12 border-b border-line sm:mt-14">
            {posts.map((post) => (
              <li key={post.slug} className="border-t border-line">
                <Link
                  href={`/blog/${post.slug}`}
                  className="t-learn group flex flex-col gap-3 py-8 sm:flex-row sm:items-baseline sm:gap-10 sm:py-10"
                >
                  <div className="label shrink-0 sm:w-[150px]">
                    <time dateTime={post.date}>{formatDate(post.date)}</time>
                    <span className="mt-1 block text-fg-muted">{post.readingMinutes} min</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="display-md transition-transform duration-300 ease-[var(--ease-snap)] group-hover:translate-x-2">
                      {post.title}
                    </h2>
                    <p className="mt-3 max-w-[60ch] text-[15px] leading-7 text-fg-secondary">{post.description}</p>
                    <span className="mt-4 inline-flex items-center gap-1 text-[13.5px] font-medium text-fg">
                      Read the note
                      <LearnArrow className="text-accent" />
                    </span>
                  </div>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
