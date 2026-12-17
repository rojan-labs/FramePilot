import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { DownloadButton } from '@/components/DownloadButton';
import { PageHeader } from '@/components/PageHeader';
import { Note } from '@/components/hand/Marks';

export const metadata: Metadata = {
  ...pageMetadata({
    title: 'Thank you',
    path: '/thank-you',
    description: 'Your FramePilot license is ready.',
  }),
  robots: { index: false, follow: false },
};

const STEPS = [
  ['Check your inbox', 'Your license key is on its way from Dodo Payments. It is on the receipt page too.'],
  ['Download FramePilot', 'macOS, Windows or Linux.'],
  ['Paste the key', 'Open the app, paste the key when asked, start editing.'],
] as const;

export default function ThankYouPage() {
  return (
    <section className="container-x max-w-[820px] py-14 sm:py-20">
      <PageHeader eyebrow="Thank you" title="You're in." description="Three steps and you are editing." />

      <ol className="mt-12 border-b border-line">
        {STEPS.map(([title, body], index) => (
          <li key={title} className="flex items-start gap-6 border-t border-line py-6">
            <Note className="w-8 shrink-0 text-[40px]" rotate={-6}>
              {index + 1}
            </Note>
            <div>
              <h2 className="font-sans text-[17px] font-medium tracking-[-0.01em] text-fg">{title}</h2>
              <p className="mt-1 text-[14.5px] leading-6 text-fg-secondary">{body}</p>
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-10">
        <DownloadButton size="lg" />
      </div>
    </section>
  );
}
