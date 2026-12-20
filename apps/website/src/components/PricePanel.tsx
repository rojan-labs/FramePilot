'use client';

import { useId, useState } from 'react';
import type { BillingCycle, PricingPlan } from '@/lib/pricing-types';
import { annualSavingsPercent, effectiveMonthly, formatUsd } from '@/lib/pricing';
import { PopNumber } from './PopNumber';
import { BuyButton } from './BuyButton';
import { Tick, Underline } from './hand/Marks';

interface BillingOption {
  cycle: BillingCycle;
  name: string;
  /** What is charged each time, e.g. "$199". */
  charge: string;
  /** The period the charge covers, said after the amount. */
  period: string;
  detail: string;
  /** Whole-percent saving against the other cadence, when there is one. */
  savings: number;
}

/**
 * Pricing set flat in type: the price, two billing rows to choose between, and
 * the full list of what the subscription holds. Nothing here is a prop; the
 * number is the loudest thing and the choice is one tap.
 */
export function PricePanel({ plan }: { plan: PricingPlan }) {
  const [cycle, setCycle] = useState<BillingCycle>('annual');
  const groupName = useId();

  if (!plan.price) return null;

  const { price } = plan;
  const perMonth = cycle === 'annual' ? effectiveMonthly(price) : price.monthly;
  const [dollars, cents] = formatUsd(perMonth).replace('$', '').split('.');

  const options: BillingOption[] = [
    {
      cycle: 'annual',
      name: 'Yearly',
      charge: formatUsd(price.annual),
      period: 'a year',
      detail: `Works out to ${formatUsd(effectiveMonthly(price))} a month`,
      savings: annualSavingsPercent(price),
    },
    {
      cycle: 'monthly',
      name: 'Monthly',
      charge: formatUsd(price.monthly),
      period: 'a month',
      detail: 'Cancel anytime',
      savings: 0,
    },
  ];

  return (
    <div className="grid gap-x-16 gap-y-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] xl:gap-x-24">
      <div>
        <div className="flex items-start gap-1">
          <span className="mt-2 font-display text-[28px] font-semibold tracking-[-0.03em] text-fg-tertiary">$</span>
          <span className="relative font-display text-[104px] font-bold leading-[0.8] tracking-[-0.07em] tabular sm:text-[136px]">
            <PopNumber value={dollars} />
            <Underline className="absolute -bottom-5 left-0 h-[14px] w-full" delay={0.2} />
          </span>
          <span className="ml-2 mt-2 flex flex-col">
            {cents && (
              <span className="font-display text-[28px] font-semibold leading-none tracking-[-0.03em]">
                <PopNumber value={`.${cents}`} />
              </span>
            )}
            <span className="mt-1.5 text-[13px] text-fg-tertiary">a month</span>
          </span>
        </div>

        <fieldset className="mt-12">
          <legend className="label">Billing</legend>
          <div className="mt-3 grid gap-2.5">
            {options.map((option) => (
              <label
                key={option.cycle}
                className="press press-card flex cursor-pointer items-center gap-3.5 rounded-[14px] border border-line px-4 py-3.5 hover:border-line-strong has-[:checked]:border-fg has-[:checked]:bg-elevated has-[:checked]:shadow-[var(--shadow-object)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-3 has-[:focus-visible]:outline-[var(--focus-ring)]"
              >
                <input
                  type="radio"
                  name={groupName}
                  value={option.cycle}
                  checked={cycle === option.cycle}
                  onChange={() => setCycle(option.cycle)}
                  className="peer sr-only"
                />
                <span
                  aria-hidden
                  className="grid size-[18px] shrink-0 place-items-center rounded-full border-[1.5px] border-line-strong transition-colors duration-150 peer-checked:border-fg peer-checked:[&>span]:scale-100"
                >
                  <span className="size-2 scale-0 rounded-full bg-accent transition-transform duration-200 ease-[var(--ease-press)]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-medium text-fg">
                    {option.name}
                    {option.savings > 0 && (
                      <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11.5px] font-medium leading-4 text-fg">
                        Save {option.savings}%
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[13px] text-fg-tertiary">{option.detail}</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="font-mono text-[15px] font-medium tabular text-fg">{option.charge}</span>
                  <span className="block text-[12px] text-fg-tertiary">{option.period}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <BuyButton className="mt-6" productId={plan.dodoProductIds?.[cycle]} billingCycle={cycle} />
        <p className="mt-3 text-center text-[12.5px] text-fg-tertiary">14-day refund</p>
      </div>

      <div>
        <p className="label">What you get</p>
        <ul className="mt-3 border-b border-line">
          {plan.features.map((feature, index) => (
            <li key={feature} className="flex items-start gap-3 border-t border-line py-3.5 text-[15px] leading-6 text-fg">
              <Tick delay={0.08 * index} className="mt-[3px] size-[18px] shrink-0" />
              {feature}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
