import { ScrollReveal } from '@/components/ScrollReveal';
import { Receipt } from './Receipt';

export function HowSection() {
  return (
    <section id="how" className="relative scroll-mt-24 py-20 sm:py-28">
      <div className="container-x flex flex-col gap-14 lg:flex-row lg:items-center lg:gap-10">
        <div className="lg:w-[46%]">
          <ScrollReveal>
            <h2 className="display-lg">Every edit leaves a receipt.</h2>
          </ScrollReveal>
          <ScrollReveal step={1}>
            <p className="lede mt-5 max-w-[30ch]">See exactly what changed. One undo takes the whole run back.</p>
          </ScrollReveal>
        </div>
        <div className="flex-1">
          <Receipt />
        </div>
      </div>
    </section>
  );
}
