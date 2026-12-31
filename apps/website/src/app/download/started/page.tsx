import { Suspense } from 'react';
import type { Metadata } from 'next';
import { StartedLayout, StartedScreen } from '@/components/download/started/StartedScreen';
import { STARTED_PATH } from '@/lib/download-started';
import { pageMetadata } from '@/lib/seo';

/** A step in a visit, not a destination: kept out of search and out of the sitemap. */
export const metadata: Metadata = {
  ...pageMetadata({
    title: 'Your download has started',
    path: STARTED_PATH,
    description: 'Open FramePilot in 3 steps, while the installer saves.',
  }),
  robots: { index: false, follow: true },
};

/* The build is in the query, which a static page only knows in the browser: hence the boundary. */
export default function DownloadStartedPage() {
  return (
    <Suspense fallback={<StartedLayout />}>
      <StartedScreen />
    </Suspense>
  );
}
