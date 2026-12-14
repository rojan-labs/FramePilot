'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'framer-motion';
import { Arrow, Note, Strike } from '@/components/hand/Marks';
import { detectCurrentPlatform } from '@/lib/platform';
import { EMPTY_STAGE, placePieces, SOURCE_SECONDS, totalSeconds, type StageState } from './stage-model';

/*
 * Trust, as two objects. The receipt is what an agent run leaves behind: every
 * operation it made, itemised. The keys are the way back. Press them (on screen
 * or on your own keyboard) and the run is struck off.
 */

const CUT: StageState = { ...EMPTY_STAGE, cut: true };

const LINES = [
  ['ripple delete', '0:04.2', '0:06.0'],
  ['ripple delete', '0:11.0', '0:13.4'],
  ['ripple delete', '0:18.5', '0:20.4'],
] as const;

function Bars({ state }: { state: StageState }) {
  return (
    <span className="relative block h-[10px] flex-1">
      {placePieces(state).map((piece) => (
        <motion.span
          key={piece.id}
          className="absolute inset-y-0 rounded-[1.5px]"
          initial={false}
          animate={{
            left: `${(piece.at / SOURCE_SECONDS) * 100}%`,
            width: `${(piece.length / SOURCE_SECONDS) * 100}%`,
            opacity: piece.visible ? 1 : 0,
          }}
          transition={{ type: 'spring', stiffness: 220, damping: 26 }}
          style={{
            background: piece.speech
              ? '#17140f'
              : 'repeating-linear-gradient(-45deg, #17140f 0 1.5px, transparent 1.5px 4px)',
            boxShadow: '0 0 0 1px #fffdf8',
          }}
        />
      ))}
    </span>
  );
}

function Rule() {
  return <span aria-hidden className="my-3 block border-t border-dashed border-[#17140f]/35" />;
}

export function Receipt() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.4 });
  const [undone, setUndone] = useState(false);
  const [down, setDown] = useState(false);
  const [modifier, setModifier] = useState('⌘');

  useEffect(() => {
    setModifier(detectCurrentPlatform() === 'mac' ? '⌘' : 'Ctrl');
  }, []);

  const press = useCallback(() => {
    setUndone((value) => !value);
    setDown(true);
    window.setTimeout(() => setDown(false), 140);
  }, []);

  // The real shortcut works too, but only while the receipt is on screen.
  useEffect(() => {
    if (!inView) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      press();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inView, press]);

  const after = undone ? EMPTY_STAGE : CUT;

  return (
    <div ref={ref} className="relative mx-auto flex w-full max-w-[520px] flex-col items-center">
      {/* The receipt */}
      <motion.div
        initial={reduce ? false : { opacity: 0, y: -30, rotate: 0 }}
        whileInView={{ opacity: 1, y: 0, rotate: 2.2 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
        data-reveal
        className="ticket-shadow relative w-full max-w-[380px]"
      >
        <div
          className="on-paper px-6 pb-10 pt-7 font-mono text-[12px] leading-[1.9] sm:px-7 sm:text-[12.5px]"
          style={{
            WebkitMaskImage:
              'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg)',
            maskImage: 'conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg)',
            WebkitMaskSize: '14px 100%',
            maskSize: '14px 100%',
            WebkitMaskPosition: '50% 0',
            maskPosition: '50% 0',
          }}
        >
          <p className="flex justify-between font-semibold tracking-[0.08em]">
            <span>FRAMEPILOT</span>
            <span>RUN 0042</span>
          </p>
          <p className="text-[#17140f]/60">&ldquo;cut the dead air&rdquo;</p>
          <Rule />

          <ul>
            {LINES.map(([op, from, to], index) => (
              <li key={from} className="relative flex justify-between gap-3 tabular">
                <span>{op}</span>
                <span>
                  {from} <span className="text-[#17140f]/40">to</span> {to}
                </span>
                <AnimatePresence>
                  {undone && (
                    <motion.span key="strike" exit={{ opacity: 0 }} className="absolute -inset-x-2 top-[38%] block h-[10px]">
                      <Strike eager delay={index * 0.09} className="size-full" />
                    </motion.span>
                  )}
                </AnimatePresence>
              </li>
            ))}
          </ul>
          <Rule />

          <p className="flex items-center gap-3 tabular">
            <span className="w-[50px]">before</span>
            <Bars state={EMPTY_STAGE} />
            <span>0:24.0</span>
          </p>
          <p className="flex items-center gap-3 tabular">
            <span className="w-[50px]">after</span>
            <Bars state={after} />
            <span>0:{totalSeconds(after).toFixed(1)}</span>
          </p>
          <Rule />

          <p className="flex justify-between font-semibold tabular">
            <span>3 EDITS, CHECKED</span>
            <span>{undone ? '0.0 s' : '-6.1 s'}</span>
          </p>

          <AnimatePresence>
            {undone && (
              <motion.span
                key="stamp"
                className="stamp absolute right-5 top-[86px] text-[26px] text-[#c4390f]"
                initial={reduce ? false : { opacity: 0, scale: 2.2, rotate: -4 }}
                animate={{ opacity: 0.92, scale: 1, rotate: -13 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={{ type: 'spring', stiffness: 520, damping: 24 }}
              >
                Undone
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </motion.div>

      {/* The keys */}
      <div className="relative mt-7 flex items-end gap-4 self-end pr-2 sm:mt-8 sm:pr-6">
        <div className="absolute -left-[196px] bottom-[44px] hidden sm:block">
          <Note className="text-[28px]" rotate={-6}>
            {undone ? 'again to redo' : 'go on, press it'}
          </Note>
          <Arrow className="absolute -right-[46px] top-[14px] h-[42px] w-[52px]" style={{ transform: 'rotate(-28deg)' }} />
        </div>
        <button
          type="button"
          onClick={press}
          aria-pressed={undone}
          aria-label={undone ? 'Redo the run' : 'Undo the run'}
          className="flex items-end gap-3 rounded-[18px] pb-3"
        >
          <span
            data-down={down}
            className={`keycap h-[78px] font-sans text-[26px] font-medium ${modifier === '⌘' ? 'w-[78px]' : 'w-[104px] text-[19px]'}`}
          >
            {modifier}
          </span>
          <span data-down={down} className="keycap h-[78px] w-[78px] font-sans text-[26px] font-medium">
            Z
          </span>
        </button>
      </div>
    </div>
  );
}
