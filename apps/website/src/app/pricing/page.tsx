import type { Metadata } from 'next';
import { pageMetadata, faqJsonLd } from '@/lib/seo';
import { JsonLd } from '@/components/JsonLd';
import { getPlans } from '@/lib/pricing';
import { PageHeader } from '@/components/PageHeader';
import { Ticket } from '@/components/Ticket';
import { Faq } from '@/components/Faq';
import { FAQ } from '@/content/faq';

export const metadata: Metadata = pageMetadata({
  title: 'Pricing',
  path: '/pricing',
  description:
    'Simple pricing for FramePilot, the local-first AI-native desktop video editor. Choose monthly or annual billing and activate the desktop app with your license key.',
  keywords: ['FramePilot pricing', 'AI video editor pricing', 'desktop video editor subscription'],
});

export default function PricingPage() {
  const plans = getPlans();
  const pro = plans.find((plan) => plan.id === 'pro');
  const studio = plans.find((plan) => plan.id === 'studio');

  return (
    <>
      <JsonLd data={faqJsonLd(FAQ)} />
      <section className="pb-16 pt-12 sm:pb-20 sm:pt-16">
        <div className="container-x">
          <PageHeader
            eyebrow="Pricing"
            title="One price."
            description="The whole editor. Nothing meters your exports."
          />

          {pro && (
            <div className="mt-14 sm:mt-16">
              <Ticket plan={pro} />
            </div>
          )}

          {studio?.cta.href && (
            <p className="mx-auto mt-12 max-w-[860px] text-[14.5px] text-fg-secondary">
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
