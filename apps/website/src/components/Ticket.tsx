'use client';

import { useState } from 'react';
import type { BillingCycle, PricingPlan } from '@/lib/pricing-types';
import { annualSavingsPercent, effectiveMonthly, formatUsd } from '@/lib/pricing';
import { BillingToggle } from './BillingToggle';
import { PopNumber } from './PopNumber';
import { BuyButton } from './BuyButton';
import { Note, Strike, Tick } from './hand/Marks';

/** What the subscription is, in six lines. Kept in step with the plan's feature list. */
const INCLUDED = [
  'The whole editor',
  'No export limits',
  'Every AI tool, your own key',
  'Every update',
  'Mac, Windows and Linux',
  'Your footage stays local',
];

/** What takes the risk out of paying. Each line is a promise the FAQ and terms back. */
const REASSURANCES = ['Full refund within 14 days', 'Cancel anytime', 'License key by email'];

/**
 * Pricing as a ticket: one thing to buy, with a stub. It is drawn as flat UI in
 * the site's own theme, not as a photographed prop.
 *
 * The left side makes the case (price against its anchor, what you get); the
 * stub is the checkout summary (what is charged today, the button, the promises
 * that take the risk out). Yearly is the default because it is the better deal.
 */
export function Ticket({ plan }: { plan: PricingPlan }) {
  const [cycle, setCycle] = useState<BillingCycle>('annual');

  if (!plan.price) return null;

  const { price } = plan;
  const isAnnual = cycle === 'annual';
  const savings = annualSavingsPercent(price);
  const savedPerYear = formatUsd(price.monthly * 12 - price.annual);
  const perMonth = isAnnual ? effectiveMonthly(price) : price.monthly;
  const [dollars, cents] = formatUsd(perMonth).replace('$', '').split('.');
  const dueToday = formatUsd(isAnnual ? price.annual : price.monthly);

  return (
    <div className="relative mx-auto w-full max-w-[860px]">
      <div className="ticket-shadow">
        <div className="ticket relative grid overflow-hidden rounded-[18px] border border-line bg-elevated md:grid-cols-[66%_34%]">
          {/* The case: price and what it buys. */}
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
              {isAnnual && savings > 0 && (
                <span className="relative ml-4 mt-3 font-display text-[28px] font-semibold leading-none tracking-[-0.03em] text-fg-muted">
                  <span className="sr-only">Instead of </span>
                  {formatUsd(price.monthly)}
                  <Strike
                    className="absolute -left-1.5 top-1/2 h-3 w-[calc(100%+12px)] -translate-y-1/2"
                    delay={0.25}
                  />
                </span>
              )}
            </div>

            <p className="mt-5 text-[13.5px] text-fg-secondary">
              {isAnnual ? `${formatUsd(price.annual)} billed once a year.` : 'Billed monthly.'}
            </p>

            <ul className="mt-7 grid gap-x-6 gap-y-2.5 border-t border-dashed border-line-strong pt-6 sm:grid-cols-2">
              {INCLUDED.map((item, index) => (
                <li key={item} className="flex items-center gap-2 text-[13.5px] text-fg">
                  <Tick delay={0.1 * index} className="size-[18px] shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          {/* The stub: the checkout summary. */}
          <div className="relative flex flex-col justify-between gap-8 border-t-2 border-dashed border-line-strong bg-[color-mix(in_srgb,var(--color-fg)_3%,transparent)] p-7 md:border-l-2 md:border-t-0 md:p-7">
            <div>
              <p className="label">Due today</p>
              <p className="mt-3 font-display text-[52px] font-bold leading-[0.9] tracking-[-0.05em] tabular text-fg">
                <PopNumber value={dueToday} />
              </p>
              <p className="mt-2.5 text-[13px] text-fg-secondary">
                {isAnnual ? 'Covers 12 months. Renews yearly.' : 'Covers 1 month. Renews monthly.'}
              </p>
              {savings > 0 && (
                <p className="mt-4 text-[13px]">
                  {isAnnual ? (
                    <span className="inline-block rounded-full bg-accent-soft px-2.5 py-1 font-medium text-fg">
                      You keep {savedPerYear} a year
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCycle('annual')}
                      className="link-mark py-1 font-medium"
                    >
                      Go yearly, keep {savedPerYear}
                    </button>
                  )}
                </p>
              )}
            </div>
            <div>
              <BuyButton productId={plan.dodoProductIds?.[cycle]} billingCycle={cycle} />
              <ul className="mt-4 space-y-1.5">
                {REASSURANCES.map((line) => (
                  <li
                    key={line}
                    className="flex items-center gap-2 text-[12.5px] text-fg-secondary"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      aria-hidden
                      className="size-3.5 shrink-0 text-fg-tertiary"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M3.5 8.5l3 3 6-7" />
                    </svg>
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>

      {isAnnual && savings > 0 && (
        <div className="pointer-events-none absolute -top-9 right-[38%] hidden sm:block">
          <Note className="text-[26px]" rotate={5}>
            {savings}% off
          </Note>
        </div>
      )}
    </div>
  );
}
