import type { Metadata } from 'next';
import { pageMetadata, faqJsonLd } from '@/lib/seo';
import { JsonLd } from '@/components/JsonLd';
import { getPlans } from '@/lib/pricing';
import { PageHeader } from '@/components/PageHeader';
import { Ticket } from '@/components/Ticket';
import { Faq } from '@/components/Faq';
import { FAQ } from '@/content/faq';
import { Tick } from '@/components/hand/Marks';

export const metadata: Metadata = pageMetadata({
  title: 'Pricing',
  path: '/pricing',
  description:
    'Simple pricing for FramePilot, the local-first AI-native desktop video editor. Choose monthly or annual billing and activate the desktop app with your license key.',
  keywords: ['FramePilot pricing', 'AI video editor pricing', 'desktop video editor subscription'],
});

const TERMS = [
  ['Runs on your machine', 'Editing and rendering stay local.'],
  ['Checkout by Dodo Payments', 'You get a license key by email.'],
  ['14-day refund', 'Ask and it is done.'],
] as const;

export default function PricingPage() {
  const plans = getPlans();
  const pro = plans.find((plan) => plan.id === 'pro');
  const studio = plans.find((plan) => plan.id === 'studio');

  return (
    <>
      <JsonLd data={faqJsonLd(FAQ)} />
      <section className="pb-16 pt-12 sm:pb-20 sm:pt-16">
        <div className="container-x">
          <PageHeader eyebrow="Pricing" title="One price." description="The whole editor. Nothing meters your exports." />

          {pro && (
            <div className="mt-14 sm:mt-16">
              <Ticket plan={pro} />
            </div>
          )}

          <dl className="mx-auto mt-16 flex max-w-[820px] flex-col gap-6 sm:flex-row sm:gap-10">
            {TERMS.map(([term, value], index) => (
              <div key={term} className="flex-1 border-t border-line pt-4">
                <dt className="flex items-center gap-2 text-[14px] font-medium text-fg">
                  <Tick delay={0.15 + index * 0.18} className="size-[18px] shrink-0" />
                  {term}
                </dt>
                <dd className="mt-1 pl-[26px] text-[13.5px] leading-6 text-fg-tertiary">{value}</dd>
              </div>
            ))}
          </dl>

          {studio?.cta.href && (
            <p className="mx-auto mt-10 max-w-[820px] text-[14.5px] text-fg-secondary">
              A team of editors?{' '}
              <a href={studio.cta.href} className="link-mark">
                Ask about volume licensing
              </a>
              .
            </p>
          )}
        </div>
      </section>
      <Faq />
    </>
  );
}
