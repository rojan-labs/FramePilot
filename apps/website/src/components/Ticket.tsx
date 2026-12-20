'use client';

import { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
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

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/**
 * The billing year drawn as an editor track: yearly is one long clip, monthly is
 * twelve short ones. It shows what the toggle changes instead of describing it.
 */
function YearTrack({
  cycle,
  clipLabel,
  caption,
}: {
  cycle: BillingCycle;
  /** Printed on each clip: what that clip costs. */
  clipLabel: string;
  caption: string;
}) {
  const reduce = useReducedMotion();
  const clips = cycle === 'annual' ? [12] : MONTHS.map(() => 1);

  return (
    <div className="mt-7">
      <div aria-hidden>
        <div className="grid grid-cols-12 font-mono text-[9.5px] tabular text-fg-muted">
          {MONTHS.map((month) => (
            <span key={month} className="border-l border-line-strong pb-1.5 pl-2.5 leading-none">
              {month}
            </span>
          ))}
        </div>
        <div className="relative rounded-[7px] bg-[color-mix(in_srgb,var(--color-fg)_8%,transparent)] p-[3px]">
          <div className="grid h-9 grid-cols-12 gap-[3px]">
            {clips.map((span, index) => (
              <motion.span
                key={`${cycle}-${index}`}
                className="flex items-center overflow-hidden rounded-[5px] border border-line-strong bg-elevated pl-2.5 font-mono text-[11px] tabular text-fg shadow-[inset_3px_0_0_var(--color-fg)]"
                style={{ gridColumn: `span ${span}`, transformOrigin: 'left' }}
                initial={reduce ? false : { opacity: 0, scaleX: 0.6 }}
                animate={{ opacity: 1, scaleX: 1 }}
                transition={{
                  duration: 0.28,
                  delay: reduce ? 0 : index * 0.022,
                  ease: [0.23, 1, 0.32, 1],
                }}
              >
                <span className={span === 1 ? 'hidden md:inline' : undefined}>{clipLabel}</span>
              </motion.span>
            ))}
          </div>
          {/* The playhead: you start at month one. */}
          <span className="absolute -top-1.5 bottom-0 left-[3px] w-[2px] rounded-full bg-accent">
            <span className="absolute -left-[4px] top-0 size-[10px] rounded-[3px] bg-accent" />
          </span>
        </div>
      </div>
      <p className="mt-3 text-[13px] text-fg-secondary">{caption}</p>
    </div>
  );
}

/**
 * Pricing as a ticket: one thing to buy, with a stub. It is drawn as flat UI in
 * the site's own theme, not as a photographed prop, and the year runs across it
 * as a timeline.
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
            <YearTrack
              cycle={cycle}
              clipLabel={
                cycle === 'annual'
                  ? `12 months, ${formatUsd(plan.price.annual)}`
                  : formatUsd(plan.price.monthly)
              }
              caption={
                cycle === 'annual'
                  ? `One clip, ${formatUsd(plan.price.annual)} for the year.`
                  : `Twelve clips, ${formatUsd(plan.price.monthly)} each. Cancel anytime.`
              }
            />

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
