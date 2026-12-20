'use client';

import { useState } from 'react';
import type { BillingCycle, PricingPlan } from '@/lib/pricing-types';
import { annualSavingsPercent, effectiveMonthly, formatUsd } from '@/lib/pricing';
import { BillingToggle } from './BillingToggle';
import { PopNumber } from './PopNumber';
import { BuyButton } from './BuyButton';
import { Note, Tick } from './hand/Marks';

/** What the subscription is, in four lines. Kept in step with the plan's feature list. */
const INCLUDED = [
  'The whole editor',
  'No export limits',
  'Every AI tool, your own key',
  'Every update',
];

/**
 * Pricing as a ticket: one thing to buy, with a stub. It is drawn as flat UI in
 * the site's own theme, not as a photographed prop.
 */
export function Ticket({ plan }: { plan: PricingPlan }) {
  const [cycle, setCycle] = useState<BillingCycle>('annual');

  if (!plan.price) return null;

  const savings = annualSavingsPercent(plan.price);
  const perMonth = cycle === 'annual' ? effectiveMonthly(plan.price) : plan.price.monthly;
  const [dollars, cents] = formatUsd(perMonth).replace('$', '').split('.');

  return (
    <div className="relative mx-auto w-full max-w-[820px]">
      <div className="ticket-shadow">
        <div className="ticket relative grid overflow-hidden rounded-[18px] border border-line bg-elevated md:grid-cols-[70%_30%]">
          {/* Printed side */}
          <div className="relative p-7 sm:p-9">
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="label !text-fg-secondary">FramePilot · admit one editor</p>
              <BillingToggle cycle={cycle} onChange={setCycle} />
            </div>

            <div className="mt-8 flex items-start gap-1">
              <span className="mt-3 font-display text-[28px] font-semibold tracking-[-0.03em] text-fg-tertiary">
                $
              </span>
              <span className="font-display text-[112px] font-bold leading-[0.8] tracking-[-0.07em] tabular sm:text-[136px]">
                <PopNumber value={dollars} />
              </span>
              <span className="ml-2 mt-3 flex flex-col">
                {cents && (
                  <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.03em]">
                    <PopNumber value={`.${cents}`} />
                  </span>
                )}
                <span className="mt-1.5 text-[13px] text-fg-tertiary">a month</span>
              </span>
            </div>
            <p className="mt-4 text-[13px] text-fg-secondary">
              {cycle === 'annual'
                ? `${formatUsd(plan.price.annual)} billed yearly.`
                : 'Billed monthly. Cancel anytime.'}
            </p>

            <ul className="mt-7 grid gap-x-6 gap-y-2.5 border-t border-dashed border-line-strong pt-6 sm:grid-cols-2">
              {INCLUDED.map((item, index) => (
                <li key={item} className="flex items-center gap-2 text-[13.5px] text-fg">
                  <Tick delay={0.15 * index} className="size-[18px] shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          {/* Stub */}
          <div className="relative flex flex-col justify-between gap-6 border-t-2 border-dashed border-line-strong p-7 md:border-l-2 md:border-t-0 md:p-6">
            <div>
              <p className="label">No.</p>
              <p className="font-mono text-[15px] tracking-[0.12em] text-fg">
                000{plan.price.annual}
              </p>
              <dl className="mt-6 hidden space-y-2 text-[12px] md:block">
                {[
                  ['Seat', 'Yours'],
                  ['Screen', 'Mac, Windows, Linux'],
                  ['Showing', 'Now'],
                ].map(([term, value]) => (
                  <div
                    key={term}
                    className="flex justify-between gap-3 border-b border-dashed border-line-strong pb-2"
                  >
                    <dt className="label">{term}</dt>
                    <dd className="text-right text-fg">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <div>
              <BuyButton productId={plan.dodoProductIds?.[cycle]} billingCycle={cycle} size="md" />
              <p className="mt-2.5 text-center text-[11.5px] text-fg-tertiary">14-day refund</p>
            </div>
          </div>
        </div>
      </div>

      {cycle === 'annual' && savings > 0 && (
        <div className="pointer-events-none absolute -top-9 right-[34%] hidden sm:block">
          <Note className="text-[26px]" rotate={5}>
            {savings}% off
          </Note>
        </div>
      )}
    </div>
  );
}
