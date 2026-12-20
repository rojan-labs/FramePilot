'use client';

import type { BillingCycle } from '@/lib/pricing-types';

const CYCLES: { id: BillingCycle; label: string }[] = [
  { id: 'monthly', label: 'Monthly' },
  { id: 'annual', label: 'Yearly' },
];

export function BillingToggle({
  cycle,
  onChange,
}: {
  cycle: BillingCycle;
  onChange: (cycle: BillingCycle) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Billing"
      className="relative inline-grid grid-cols-2 rounded-full border border-line-strong p-[3px] text-[12.5px]"
    >
      <span
        aria-hidden
        className="absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-full bg-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_rgba(23,20,15,0.3)] transition-transform duration-250 ease-[var(--ease-press)]"
        style={{ transform: cycle === 'annual' ? 'translateX(100%)' : 'none' }}
      />
      {CYCLES.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={cycle === id}
          onClick={() => onChange(id)}
          className={`press relative z-10 rounded-full px-4 py-1.5 font-medium ${
            cycle === id ? 'text-canvas' : 'text-fg-secondary hover:text-fg'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
