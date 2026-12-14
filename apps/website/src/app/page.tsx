import type { Metadata } from 'next';
import { pageMetadata, faqJsonLd } from '@/lib/seo';
import { JsonLd } from '@/components/JsonLd';
import { FAQ } from '@/content/faq';
import { Faq } from '@/components/Faq';
import { Hero } from '@/components/home/Hero';
import { BinSection } from '@/components/home/BinSection';
import { HowSection } from '@/components/home/HowSection';
import { ProofSection } from '@/components/home/ProofSection';
import { PricingSection } from '@/components/home/PricingSection';
import { FinalCta } from '@/components/home/FinalCta';
import { formatUsd, getPlans } from '@/lib/pricing';

export const metadata: Metadata = pageMetadata({
  title: 'Home',
  path: '/',
  keywords: [
    'AI video editor',
    'AI video editing app',
    'turn recording into reel',
    'auto captions for video',
    'remove silence from video',
    'AI video editor for creators',
    'edit video with AI',
  ],
});

export default function HomePage() {
  const pro = getPlans().find((plan) => plan.id === 'pro') ?? null;
  return (
    <>
      <JsonLd data={faqJsonLd(FAQ)} />
      <Hero monthly={pro?.price ? formatUsd(pro.price.monthly) : null} />
      <HowSection />
      <BinSection />
      <ProofSection />
      <PricingSection plan={pro} />
      <Faq />
      <FinalCta />
    </>
  );
}
