import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { DownloadOptions } from '@/components/DownloadOptions';
import { LogoMark } from '@/components/Logo';
import { ReleaseTag } from '@/components/download/ReleaseTag';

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
        <header className="flex flex-col items-center text-center">
          <div className="flex flex-col items-center gap-4 sm:flex-row sm:gap-5">
            <LogoMark size={52} className="shadow-[var(--shadow-object)]" />
            <h1 className="display-md">Download FramePilot</h1>
          </div>
          <p className="lede mt-5 max-w-[46ch]">Runs on your machine. Pick your system and the installer downloads straight away.</p>
          <div className="mt-5">
            <ReleaseTag />
          </div>
        </header>

        <div className="mx-auto mt-14 max-w-[880px] sm:mt-16">
          <DownloadOptions />

          <div className="mt-14 border-t border-line pt-8">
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
