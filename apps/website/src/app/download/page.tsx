import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { DownloadOptions } from '@/components/DownloadOptions';
import { PageHeader } from '@/components/PageHeader';

export const metadata: Metadata = pageMetadata({
  title: 'Download',
  path: '/download',
  description:
    'Download the latest FramePilot desktop build for macOS, Windows, or Linux. Install the local-first AI-native video editor and activate it with your license key.',
  keywords: ['download FramePilot', 'AI video editor download', 'video editor mac windows linux'],
});

export default function DownloadPage() {
  return (
    <section className="pb-24 pt-12 sm:pb-28 sm:pt-16">
      <div className="container-x">
        <PageHeader eyebrow="Download" title="Pick yours." description="Latest pre-release build. Runs locally." />

        <div className="mt-12 sm:mt-14">
          <DownloadOptions />
        </div>

        <div className="mt-12 flex flex-col gap-10 sm:flex-row sm:gap-16">
          <div className="max-w-[440px]">
            <h2 className="font-sans text-[14px] font-medium text-fg">First launch</h2>
            <p className="mt-2 text-[13.5px] leading-6 text-fg-tertiary">
              The app is not code-signed yet, so your system asks once. macOS: System Settings, Privacy
              &amp; Security, <span className="text-fg">Open Anyway</span>. Windows:{' '}
              <span className="text-fg">More info</span>, then <span className="text-fg">Run anyway</span>.
            </p>
          </div>
          <div>
            <h2 className="font-sans text-[14px] font-medium text-fg">You will need a license key</h2>
            <p className="mt-2 flex gap-5 text-[13.5px]">
              <Link href="/pricing" className="link-mark">
                Get one
              </Link>
              <Link href="/docs/getting-started" className="link-mark">
                Setup guide
              </Link>
              <Link href="/changelog" className="link-mark">
                What is new
              </Link>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
