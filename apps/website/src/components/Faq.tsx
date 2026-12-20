import { FAQ, type FaqItem } from '@/content/faq';
import { ScrollReveal } from '@/components/ScrollReveal';

export function Faq({ items = FAQ }: { items?: FaqItem[] }) {
  return (
    <section id="faq" className="scroll-mt-24 py-20 sm:py-28">
      <div className="container-x">
        <div className="flex flex-col gap-10 lg:flex-row lg:gap-20">
          <ScrollReveal className="shrink-0 lg:sticky lg:top-28 lg:w-[300px] lg:self-start">
            <h2 className="display-lg">Asked.</h2>
          </ScrollReveal>

          <div className="min-w-0 flex-1 border-b border-line">
            {items.map((item) => (
              <details key={item.q} className="faq-item group border-t border-line">
                <summary className="flex cursor-pointer list-none items-center gap-4 py-5 text-left [&::-webkit-details-marker]:hidden">
                  <span className="flex-1 text-[16px] font-medium tracking-[-0.01em] text-fg sm:text-[17px]">
                    {item.q}
                  </span>
                  <svg
                    viewBox="0 0 16 16"
                    width="16"
                    height="16"
                    aria-hidden
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    className="shrink-0 text-fg-tertiary transition-transform duration-300 ease-[var(--ease-snap)] group-open:rotate-45 group-open:text-accent"
                  >
                    <path d="M8 2.5v11M2.5 8h11" />
                  </svg>
                </summary>
                <p className="faq-answer max-w-[58ch] pb-6 pr-8 text-[15px] leading-7 text-fg-secondary">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
