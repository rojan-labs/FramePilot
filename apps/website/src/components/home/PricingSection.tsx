import Link from 'next/link';
import type { PricingPlan } from '@/lib/pricing-types';
import { Ticket } from '@/components/Ticket';
import { ScrollReveal } from '@/components/ScrollReveal';

export function PricingSection({ plan }: { plan: PricingPlan | null }) {
  if (!plan?.price) return null;
  return (
    <section id="pricing" className="relative scroll-mt-24 py-20 sm:py-28">
      <div className="container-x">
        <div className="flex items-end justify-between gap-6">
          <ScrollReveal>
            <h2 className="display-lg">One price.</h2>
          </ScrollReveal>
          <Link href="/pricing" className="link-mark mb-2 shrink-0 text-[14px]">
            Teams and details
          </Link>
        </div>
        <div className="mt-14 sm:mt-16">
          <Ticket plan={plan} />
        </div>
      </div>
    </section>
  );
}
