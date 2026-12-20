import { ScrollReveal } from '@/components/ScrollReveal';
import { BinScene } from './BinScene';

export function BinSection() {
  return (
    <section id="bin" className="relative scroll-mt-24 py-20 sm:py-28">
      <div className="container-x">
        <ScrollReveal>
          <h2 className="display-lg max-w-[14ch]">Six apps you can close.</h2>
        </ScrollReveal>
        <ScrollReveal step={1}>
          <p className="lede mt-5 max-w-[30ch]">Cut, caption, reframe and export. One window.</p>
        </ScrollReveal>
        <div className="mt-10 sm:mt-12">
          <BinScene />
        </div>
      </div>
    </section>
  );
}
