'use client';

import { useRef } from 'react';
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import { Cross, Note, Tick } from '@/components/hand/Marks';
import { ScrollReveal } from '@/components/ScrollReveal';

/*
 * Two promises with a strip of film running between them. The strip is the
 * logo's own motif (orange film, square perforations), and each frame on it is
 * one of the checks every export goes through before you get the file.
 */

const CHECKS = ['length', 'picture', 'audio', 'no black frames', 'no clipping', 'length', 'picture', 'audio'];

function Cloud() {
  return (
    <span className="relative inline-block h-[92px] w-[150px]">
      <svg viewBox="0 0 150 92" aria-hidden className="size-full overflow-visible" style={{ filter: 'url(#wax)' }}>
        <path
          d="M38 78 C 14 78, 6 54, 26 44 C 22 24, 48 12, 62 26 C 72 6, 108 8, 110 36 C 136 34, 146 68, 120 78 Z"
          fill="none"
          stroke="var(--bin-wire)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <Cross delay={0.2} weight={5} className="absolute -inset-2 size-[calc(100%+16px)]" />
    </span>
  );
}

function Strip() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end start'] });
  const x = useTransform(scrollYProgress, [0, 1], reduce ? [0, 0] : [40, -220]);

  // Perforations are punched through the film, so the page shows behind them.
  const holes = <div aria-hidden className="film-holes h-[26px] bg-accent" />;

  return (
    <div ref={ref} className="relative -mx-[6vw] my-14 sm:my-20" style={{ transform: 'rotate(-2.4deg)' }}>
      <motion.div style={{ x }} className="ticket-shadow w-max">
        {holes}
        <div className="flex gap-[10px] bg-accent px-[10px]">
          {CHECKS.map((check, index) => (
            <div key={index} className="relative h-[124px] w-[220px] overflow-hidden rounded-[5px] bg-[#17140f] sm:h-[146px] sm:w-[260px]">
              <img src={`/hero/frame-${index}.jpg`} alt="" className="absolute inset-0 size-full object-cover" />
              <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 to-transparent px-3 pb-2 pt-7 font-mono text-[11px] text-white/90">
                {check}
                <Tick delay={0.25 + index * 0.12} className="size-[18px] !text-[#7be3a4]" />
              </span>
            </div>
          ))}
        </div>
        {holes}
      </motion.div>

      <motion.span
        className="stamp absolute right-[16%] top-[20%] z-10 text-[30px] !mix-blend-normal sm:text-[46px]"
        style={{ color: '#7be3a4', background: 'rgba(12,14,12,0.55)', backdropFilter: 'blur(2px)' }}
        data-reveal
        initial={reduce ? false : { opacity: 0, scale: 1.7, rotate: 2 }}
        whileInView={{ opacity: 1, scale: 1, rotate: -9 }}
        viewport={{ once: true, amount: 0.6 }}
        transition={{ type: 'spring', stiffness: 520, damping: 22, delay: 0.9 }}
      >
        Passed
      </motion.span>
    </div>
  );
}

export function ProofSection() {
  return (
    <section className="relative overflow-x-clip py-20 sm:py-28">
      <div className="container-x">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:gap-10">
          <Cloud />
          <div>
            <ScrollReveal>
              <h2 className="display-lg">Nothing uploads.</h2>
            </ScrollReveal>
            <ScrollReveal step={1}>
              <p className="lede mt-4 max-w-[34ch]">Footage, projects and renders stay on your machine.</p>
            </ScrollReveal>
          </div>
        </div>
      </div>

      <Strip />

      <div className="container-x">
        <div className="relative sm:ml-auto sm:w-fit sm:text-right">
          <ScrollReveal>
            <h2 className="display-lg">Exports check themselves.</h2>
          </ScrollReveal>
          <ScrollReveal step={1}>
            <p className="lede mt-4 max-w-[36ch] sm:ml-auto">
              Wrong length, missing audio, black frames. Caught before you see the file.
            </p>
          </ScrollReveal>
          <div className="absolute -top-12 left-0 hidden sm:block">
            <Note className="text-[26px]" rotate={-5}>
              every single one
            </Note>
          </div>
        </div>
      </div>
    </section>
  );
}
