'use client';

import { checkoutUrl } from '@/lib/dodo';
import type { BillingCycle } from '@/lib/pricing-types';
import { Button } from './Button';

/**
 * Subscription CTA: a real link to Dodo Payments' hosted checkout for the given
 * cadence.
 *
 * WHY a link and not a scripted overlay: the site is a static export, so the
 * checkout URL is fully known at build time. A link works with middle-click and
 * "open in new tab", needs no third-party script (nothing for a blocker to
 * break), and cannot dead-end. A misconfigured build (no product id for this
 * cadence) is the one failure left, and it is shown here rather than swallowed.
 */
export function BuyButton({
  productId,
  billingCycle = 'annual',
  label = 'Start editing',
  size = 'lg',
  variant = 'primary',
  className = '',
}: {
  productId?: string;
  billingCycle?: BillingCycle;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary';
  className?: string;
}) {
  let href: string | null = null;
  try {
    href = checkoutUrl({ productId, billingCycle });
  } catch (error) {
    console.error('[framepilot] checkout is not configured:', error);
  }

  if (!href) {
    return (
      <div className={className}>
        <Button size={size} variant={variant} className="w-full" disabled>
          {label}
        </Button>
        <p className="mt-2 text-[12.5px] leading-5 text-danger" role="alert">
          Checkout is down. Email{' '}
          <a className="underline" href="mailto:hello@framepilot.app?subject=FramePilot%20checkout">
            hello@framepilot.app
          </a>
          .
        </p>
      </div>
    );
  }

  return (
    <div className={className}>
      <Button size={size} variant={variant} className="w-full" href={href} external={false}>
        {label}
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200 ease-[var(--ease-snap)] group-hover/btn:translate-x-0.5">
          <path d="M3 8h10M9 4l4 4-4 4" />
        </svg>
      </Button>
    </div>
  );
}
