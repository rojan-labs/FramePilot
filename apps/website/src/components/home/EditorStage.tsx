'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  animate,
  AnimatePresence,
  motion,
  useInView,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useSpring,
} from 'framer-motion';
import { Arrow, Note } from '@/components/hand/Marks';
import { Footage } from './Footage';
import {
  applyPrompt,
  cueAt,
  EMPTY_STAGE,
  placeCues,
  placePieces,
  PROMPTS,
  SOURCE_SECONDS,
  timecode,
  totalSeconds,
  waveform,
  type PromptId,
  type StagePrompt,
  type StageState,
} from './stage-model';

/*
 * The hero is the product doing its job. A recording sits on the timeline, a
 * sentence is typed into the bar, and the clips move. The whole editor is a
 * stack of real layers in 3D space (the monitor, the clips and the ask bar each
 * float above the window), so tilting it with the pointer shows the depth.
 *
 * Everything is laid out in a fixed design box and scaled to the column.
 */

const DESIGN_W = 1120;
const DESIGN_H = 572;
const WINDOW_Y = 66;
const WINDOW_H = 490;
/** Where the timeline starts inside the window. */
const TIMELINE_Y = 252;

/** Timeline scale and origin, in design pixels. */
const PX_PER_SECOND = 31;
const TRACK_X = 56;

const WAVE_STEP = 4;

type Phase = 'typing' | 'working' | 'done';

interface Run {
  prompt: StagePrompt;
  phase: Phase;
  typed: number;
  ops: number;
}

const SPRING = { type: 'spring', stiffness: 210, damping: 26, mass: 0.9 } as const;

/** Measures the column and reports the scale that fits the design box into it. */
function useFitScale(designWidth: number, minScale: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<number | null>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setScale(Math.max(minScale, node.clientWidth / designWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [designWidth, minScale]);

  return { ref, scale };
}

export function EditorStage() {
  const reduce = useReducedMotion();
  const { ref: fitRef, scale } = useFitScale(DESIGN_W, 0.56);
  const inView = useInView(fitRef, { amount: 0.25 });

  const [state, setState] = useState<StageState>(EMPTY_STAGE);
  const [run, setRun] = useState<Run | null>(null);
  const [auto, setAuto] = useState(true);
  const [history, setHistory] = useState<PromptId[]>([]);

  const begin = useCallback((prompt: StagePrompt) => {
    setRun({ prompt, phase: 'typing', typed: 0, ops: 0 });
  }, []);

  /** A visitor picked a prompt: stop the tour and run theirs from a clean take. */
  const ask = (prompt: StagePrompt) => {
    setAuto(false);
    if (prompt.id !== 'undo') {
      setState(EMPTY_STAGE);
      setHistory([]);
    }
    if (reduce) {
      setState((current) => applyPrompt(prompt.id === 'undo' ? current : EMPTY_STAGE, prompt.id));
      setHistory(prompt.id === 'undo' ? [] : [prompt.id]);
      setRun({ prompt, phase: 'done', typed: prompt.text.length, ops: prompt.ops.length });
      return;
    }
    begin(prompt);
  };

  // Reduced motion: no tour. Show a finished edit and let the chips swap it.
  useEffect(() => {
    if (!reduce) return;
    setAuto(false);
    setState({ cut: true, captions: true, short: false });
    setHistory(['cut', 'captions']);
  }, [reduce]);

  // The tour starts the first time the stage is on screen.
  useEffect(() => {
    if (reduce || !auto || !inView || run) return;
    const timer = window.setTimeout(() => begin(PROMPTS[0]), 900);
    return () => window.clearTimeout(timer);
  }, [reduce, auto, inView, run, begin]);

  // One clock for the whole run: type, work through the operations, land.
  useEffect(() => {
    if (!run || reduce) return;
    let timer = 0;
    const later = (ms: number, fn: () => void) => {
      timer = window.setTimeout(fn, ms);
    };

    if (run.phase === 'typing') {
      if (run.typed < run.prompt.text.length) {
        // Uneven gaps, so it reads as typing and not as a progress bar.
        later(run.typed === 0 ? 260 : 38 + ((run.typed * 7) % 4) * 16, () =>
          setRun((current) => current && { ...current, typed: current.typed + 1 }),
        );
      } else {
        later(460, () => setRun((current) => current && { ...current, phase: 'working' }));
      }
    } else if (run.phase === 'working') {
      if (run.ops < run.prompt.ops.length) {
        later(340, () => setRun((current) => current && { ...current, ops: current.ops + 1 }));
      } else {
        later(360, () => {
          const id = run.prompt.id;
          setState((current) => applyPrompt(current, id));
          setHistory((current) => (id === 'undo' ? [] : [...current, id]));
          setRun((current) => current && { ...current, phase: 'done' });
        });
      }
    } else if (auto && inView) {
      later(2900, () => {
        const index = PROMPTS.findIndex((prompt) => prompt.id === run.prompt.id);
        begin(PROMPTS[(index + 1) % PROMPTS.length]);
      });
    }

    return () => window.clearTimeout(timer);
  }, [run, auto, inView, reduce, begin]);

  /* Pointer tilt. The stage leans a few degrees toward wherever you are. */
  const tiltX = useSpring(0, { stiffness: 90, damping: 18 });
  const tiltY = useSpring(0, { stiffness: 90, damping: 18 });
  useEffect(() => {
    if (reduce) return;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      tiltY.set((event.clientX / window.innerWidth - 0.5) * 9);
      tiltX.set((event.clientY / window.innerHeight - 0.5) * -6);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [reduce, tiltX, tiltY]);

  const working = run?.phase === 'working' ? run.prompt.id : null;
  const typedText = run && run.phase !== 'done' ? run.prompt.text.slice(0, run.typed) : '';

  return (
    <div>
      <div ref={fitRef} className="relative" style={{ height: scale ? DESIGN_H * scale : undefined }}>
        {scale !== null && (
          <motion.div
            initial={reduce ? false : { opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
            className="absolute left-1/2 top-0"
            style={{
              width: DESIGN_W,
              height: DESIGN_H,
              marginLeft: -DESIGN_W / 2,
              scale,
              transformOrigin: '50% 0%',
              perspective: 2600,
            }}
          >
            <motion.div
              className="absolute inset-0"
              style={{
                transformStyle: 'preserve-3d',
                rotateX: tiltX,
                rotateY: tiltY,
                transformOrigin: '50% 55%',
              }}
            >
              <div
                className="absolute inset-0"
                style={{ transformStyle: 'preserve-3d', transform: 'rotateX(13deg) rotateY(-9deg) rotateZ(1.2deg)' }}
              >
                <Editor state={state} working={working} run={run} history={history} live={inView && !reduce} />
                <AskBar text={typedText} busy={run?.phase === 'working'} idle={!run || run.phase === 'done'} />

                {/* Margin notes live in the same space as the editor, so they tilt with it. */}
                <div
                  className="absolute max-sm:hidden"
                  style={{ left: 86, top: 6, transform: 'translateZ(120px)' }}
                >
                  <Note className="text-[30px]" rotate={-5}>
                    ask in plain words
                  </Note>
                  <Arrow eager delay={1.1} className="absolute left-[178px] top-[14px] h-[40px] w-[54px]" style={{ transform: 'rotate(-38deg)' }} />
                </div>

                <AnimatePresence mode="wait">
                  {run?.phase === 'done' && (
                    <motion.div
                      key={run.prompt.id}
                      className="absolute"
                      style={{ left: 846, top: WINDOW_Y + 258, width: 262, transformStyle: 'preserve-3d' }}
                      initial={{ opacity: 0, scale: 0.9, z: 90 }}
                      animate={{ opacity: 1, scale: 1, z: 90 }}
                      exit={{ opacity: 0, transition: { duration: 0.15 } }}
                      transition={{ duration: 0.25, delay: 0.35 }}
                    >
                      <Note className="text-[32px] !whitespace-normal leading-[1.05]" rotate={-4}>
                        {run.prompt.note}
                      </Note>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </motion.div>
          </motion.div>
        )}
      </div>

      <div className="container-x relative z-10 mt-2 flex flex-wrap items-center gap-x-2 gap-y-2.5 sm:mt-0">
        <Note className="mr-2 text-[24px]" rotate={-4}>
          you try:
        </Note>
        {PROMPTS.map((prompt) => {
          const active = run?.prompt.id === prompt.id;
          return (
            <button
              key={prompt.id}
              type="button"
              onClick={() => ask(prompt)}
              aria-pressed={active}
              className={`rounded-full border px-3.5 py-1.5 font-mono text-[12.5px] transition-[background,color,border-color,transform] duration-150 active:translate-y-px ${
                active
                  ? 'border-fg bg-fg text-canvas'
                  : 'border-line-strong text-fg-secondary hover:border-fg hover:text-fg'
              }`}
            >
              {prompt.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The ask bar: floats highest, because it is the point.               */
/* ------------------------------------------------------------------ */

function AskBar({ text, busy, idle }: { text: string; busy: boolean; idle: boolean }) {
  return (
    <div
      className="absolute flex items-center gap-3.5 rounded-[18px] border border-white/15 bg-[#1b1b1f]/95 pl-4 pr-3.5"
      style={{
        left: 286,
        top: 30,
        width: 548,
        height: 68,
        transform: 'translateZ(130px)',
        boxShadow:
          'inset 0 1px 0 rgba(255,255,255,0.1), 0 2px 4px rgba(0,0,0,0.3), 0 30px 50px -12px rgba(0,0,0,0.65), 0 0 0 1px rgba(0,0,0,0.4)',
      }}
    >
      <img src="/logo.png" alt="" aria-hidden width={32} height={32} className="rounded-[8px]" />
      <p className="min-w-0 flex-1 truncate text-[23px] tracking-[-0.02em] text-white">
        {text ? (
          <>
            {text}
            <span className={`ml-0.5 inline-block h-[24px] w-[2px] translate-y-[4px] bg-[#ff7d2b] ${busy ? '' : 'caret'}`} />
          </>
        ) : (
          <span className="text-white/35">
            {idle && <span className="caret mr-1 inline-block h-[24px] w-[2px] translate-y-[4px] bg-[#ff7d2b]" />}
            Ask for an edit
          </span>
        )}
      </p>
      <span className="grid h-[30px] min-w-[30px] place-items-center rounded-[8px] border border-white/12 bg-white/[0.06] px-2 font-mono text-[13px] text-white/60">
        {busy ? <Spinner size={13} /> : '↵'}
      </span>
    </div>
  );
}

function Spinner({ size = 11 }: { size?: number }) {
  return (
    <motion.span
      aria-hidden
      className="block rounded-full border-[1.5px] border-white/20 border-t-[#ff7d2b]"
      style={{ width: size, height: size }}
      animate={{ rotate: 360 }}
      transition={{ duration: 0.7, ease: 'linear', repeat: Infinity }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* The editor window                                                    */
/* ------------------------------------------------------------------ */

function Editor({
  state,
  working,
  run,
  history,
  live,
}: {
  state: StageState;
  working: PromptId | null;
  run: Run | null;
  history: PromptId[];
  live: boolean;
}) {
  const pieces = useMemo(() => placePieces(state), [state]);
  const cues = useMemo(() => placeCues(state), [state]);
  const total = totalSeconds(state);

  /* The playhead runs the length of the edit, on a loop. */
  const seconds = useMotionValue(0);
  const playheadX = useMotionValue(0);
  const timecodeRef = useRef<HTMLSpanElement>(null);
  const [cueId, setCueId] = useState<string | null>(null);

  useEffect(() => {
    if (!live) return;
    const controls = animate(seconds, [0, total], {
      duration: total * 0.55,
      ease: 'linear',
      repeat: Infinity,
      repeatDelay: 0.5,
    });
    return () => controls.stop();
  }, [live, total, seconds]);

  useMotionValueEvent(seconds, 'change', (value) => {
    playheadX.set(value * PX_PER_SECOND);
    if (timecodeRef.current) timecodeRef.current.textContent = timecode(value);
    const cue = cueAt(state, value);
    setCueId((current) => (current === (cue?.id ?? null) ? current : (cue?.id ?? null)));
  });

  const liveCue = cues.find((cue) => cue.id === cueId && cue.visible) ?? null;
  const shownCue = liveCue ?? (state.captions && !live ? cues.find((cue) => cue.visible) ?? null : null);

  return (
    <div
      className="absolute left-0 font-sans"
      style={{ top: WINDOW_Y, width: DESIGN_W, height: WINDOW_H, transformStyle: 'preserve-3d' }}
    >
      {/* What the window casts onto the bench. */}
      <div
        aria-hidden
        className="absolute rounded-[40px]"
        style={{
          inset: '30px 10px -30px 10px',
          transform: 'translateZ(-90px)',
          background: 'rgba(0,0,0,0.5)',
          filter: 'blur(44px)',
        }}
      />
      {/* The slab's thickness. */}
      <div
        aria-hidden
        className="absolute inset-0 rounded-[16px] bg-[#000]"
        style={{ transform: 'translateZ(-12px)' }}
      />

      <div
        className="absolute inset-0 overflow-hidden rounded-[16px] bg-[#0a0a0b]"
        style={{ boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.1), inset 0 1px 0 rgba(255,255,255,0.16)' }}
      >
        {/* Title bar */}
        <div className="absolute inset-x-0 top-0 flex h-[36px] items-center border-b border-white/[0.07] bg-[#131316] px-3.5">
          <span className="flex gap-[7px]">
            <i className="size-[11px] rounded-full bg-[#ff5f57]" />
            <i className="size-[11px] rounded-full bg-[#febc2e]" />
            <i className="size-[11px] rounded-full bg-[#28c840]" />
          </span>
          <span className="ml-4 text-[11.5px] text-white/45">launch-update.fp</span>
          <span className="ml-auto rounded-[6px] bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-white/80">
            Export
          </span>
        </div>

        {/* Media rail */}
        <div className="absolute left-0 top-[36px] h-[216px] w-[168px] border-r border-white/[0.07] bg-[#0f0f11] p-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-white/35">Media</p>
          {[
            ['interview.mov', '0:24', '#3a5170'],
            ['screen-rec.mp4', '1:12', '#2d585f'],
            ['room-tone.wav', '0:30', '#315740'],
          ].map(([name, length, tint], index) => (
            <div
              key={name}
              className={`mt-2 flex items-center gap-2 rounded-[7px] p-1.5 ${index === 0 ? 'bg-white/[0.07]' : ''}`}
            >
              <span className="h-[30px] w-[44px] shrink-0 rounded-[4px]" style={{ background: `linear-gradient(135deg, ${tint}, #16161a)` }} />
              <span className="min-w-0">
                <span className="block truncate text-[10.5px] text-white/80">{name}</span>
                <span className="block font-mono text-[9.5px] text-white/35">{length}</span>
              </span>
            </div>
          ))}
        </div>

        {/* Monitor well */}
        <div className="absolute left-[168px] top-[36px] h-[216px] w-[670px] bg-[#060607]" />

        {/* Agent panel */}
        <AgentPanel run={run} history={history} />

        {/* Timeline */}
        <div
          className="absolute left-0 h-[238px] w-[838px] border-t border-white/[0.09] bg-[#0f0f11]"
          style={{ top: TIMELINE_Y }}
        >
          <div className="flex h-[30px] items-center gap-3 border-b border-white/[0.06] px-3.5">
            <span ref={timecodeRef} className="font-mono text-[11.5px] tabular-nums text-white/85">
              {timecode(0)}
            </span>
            <span className="font-mono text-[10.5px] text-white/30">/ {timecode(total)}</span>
            <span className="ml-auto flex gap-1.5">
              {['Select', 'Razor', 'Snap'].map((tool, index) => (
                <span
                  key={tool}
                  className={`rounded-[5px] px-2 py-[3px] text-[10px] ${index === 0 ? 'bg-white/[0.1] text-white/85' : 'text-white/40'}`}
                >
                  {tool}
                </span>
              ))}
            </span>
          </div>

          {/* Ruler */}
          <div className="absolute left-0 top-[30px] h-[20px] w-full border-b border-white/[0.05]">
            {Array.from({ length: SOURCE_SECONDS / 2 + 1 }, (_, index) => index * 2).map((second) => (
              <span
                key={second}
                className="absolute top-0 h-full border-l border-white/[0.14] pl-1 font-mono text-[8.5px] leading-[20px] text-white/30"
                style={{ left: TRACK_X + second * PX_PER_SECOND }}
              >
                {second}s
              </span>
            ))}
          </div>

          {/* Track headers */}
          {[
            ['CC', 60, 26],
            ['V1', 94, 58],
            ['A1', 160, 50],
          ].map(([label, top, height]) => (
            <span
              key={label}
              className="absolute left-0 grid w-[48px] place-items-center font-mono text-[9.5px] text-white/35"
              style={{ top: top as number, height: height as number }}
            >
              {label}
            </span>
          ))}
          {[60, 94, 160].map((top, index) => (
            <span
              key={top}
              className="absolute right-0 rounded-l-[4px] bg-white/[0.022]"
              style={{ left: TRACK_X, top, height: [26, 58, 50][index] }}
            />
          ))}
        </div>
      </div>

      {/* ---- Layers that float above the glass ---- */}

      {/* Monitor */}
      <div
        className="absolute flex justify-center"
        style={{ left: 168, top: 54, width: 670, height: 180, transform: 'translateZ(46px)', transformStyle: 'preserve-3d' }}
      >
        <motion.div
          className="relative h-full overflow-hidden rounded-[8px] bg-black"
          animate={{ width: state.short ? 101 : 320 }}
          transition={SPRING}
          style={{ boxShadow: '0 0 0 1px rgba(255,255,255,0.14), 0 26px 40px -10px rgba(0,0,0,0.85)' }}
        >
          <Footage />
          <AnimatePresence>
            {shownCue && (
              <motion.span
                key={shownCue.id}
                className="absolute inset-x-0 bottom-[13px] text-center font-display font-bold tracking-[-0.02em] text-white"
                style={{ fontSize: state.short ? 12 : 17, textShadow: '0 1px 0 #000, 0 2px 10px rgba(0,0,0,0.8)' }}
                initial={{ opacity: 0, y: 6, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.08 } }}
                transition={{ duration: 0.14 }}
              >
                {shownCue.text}
              </motion.span>
            )}
          </AnimatePresence>
          {working === 'short' && (
            <motion.span
              aria-hidden
              className="absolute inset-y-0 left-1/2 w-[101px] -translate-x-1/2 border-x-2 border-dashed border-[#ff7d2b]"
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 1, 0.5, 1] }}
              transition={{ duration: 0.9 }}
            />
          )}
        </motion.div>
      </div>

      {/* Clips */}
      <div
        className="absolute"
        style={{ left: TRACK_X, top: TIMELINE_Y, width: 782, height: 238, transformStyle: 'preserve-3d' }}
      >
        {/* Captions */}
        <div className="absolute inset-x-0" style={{ top: 60, height: 26, transform: 'translateZ(30px)' }}>
          {cues.map((cue, index) => (
            <motion.span
              key={cue.id}
              className="absolute inset-y-[2px] overflow-hidden rounded-[4px] border border-[#b08f60]/70 bg-[#5d4d38] px-1.5 text-[9.5px] leading-[20px] text-white/90"
              initial={false}
              animate={{
                left: cue.at * PX_PER_SECOND,
                width: cue.length * PX_PER_SECOND - 2,
                opacity: cue.visible ? 1 : 0,
                scale: cue.visible ? 1 : 0.6,
                y: cue.visible ? 0 : -8,
              }}
              transition={{ ...SPRING, opacity: { duration: 0.2, delay: cue.visible ? index * 0.05 : 0 }, scale: { ...SPRING, delay: cue.visible ? index * 0.05 : 0 } }}
              style={{ boxShadow: '0 6px 10px -4px rgba(0,0,0,0.6)', whiteSpace: 'nowrap' }}
            >
              {cue.text}
            </motion.span>
          ))}
          {working === 'captions' && <Sweep />}
        </div>

        {/* Picture and its sound move as one, the way linked clips do. */}
        {pieces.map((piece, index) => {
          const fullWidth = (piece.end - piece.start) * PX_PER_SECOND;
          const flagged =
            (working === 'cut' && !piece.speech) || (working === 'short' && !piece.inShort && piece.visible);
          const isFirst = index === 0;
          const isLast = index === pieces.length - 1;
          const cutLook = state.cut || state.short;
          const radius = cutLook
            ? '5px'
            : `${isFirst ? 5 : 0}px ${isLast ? 5 : 0}px ${isLast ? 5 : 0}px ${isFirst ? 5 : 0}px`;

          return (
            <motion.div
              key={piece.id}
              className="absolute"
              style={{ top: 94, height: 116, transform: 'translateZ(18px)' }}
              initial={false}
              animate={{
                left: piece.at * PX_PER_SECOND,
                width: Math.max(0, piece.length * PX_PER_SECOND - (cutLook && piece.visible ? 2 : 0)),
                opacity: piece.visible ? 1 : 0,
              }}
              transition={{ ...SPRING, opacity: { duration: 0.22 } }}
            >
              {/* V1 */}
              <div
                className="absolute inset-x-0 top-0 h-[58px] overflow-hidden bg-[#2c3f55]"
                style={{
                  borderRadius: radius,
                  boxShadow: 'inset 0 0 0 1px #47617f, 0 10px 14px -6px rgba(0,0,0,0.7)',
                }}
              >
                <div className="h-full" style={{ width: fullWidth }}>
                  <div className="h-[15px] truncate bg-[#3a5170] px-1.5 text-[9px] leading-[15px] text-white/90">
                    {piece.speech ? 'interview.mov' : ''}
                  </div>
                  <div
                    className="h-[43px] opacity-80"
                    style={{
                      background:
                        'repeating-linear-gradient(90deg, rgba(10,14,20,0.55) 0 2px, transparent 2px 47px), radial-gradient(circle at 24px 22px, #ecba92 0 6px, transparent 7px), radial-gradient(ellipse at 24px 48px, #e5670a 0 15px, transparent 16px), linear-gradient(180deg, #3b4856, #1c232c)',
                      backgroundSize: 'auto, 47px 43px, 47px 43px, auto',
                    }}
                  />
                </div>
                {flagged && <Flag />}
              </div>

              {/* A1 */}
              <div
                className="absolute inset-x-0 top-[66px] h-[50px] overflow-hidden bg-[#26432f]"
                style={{
                  borderRadius: radius,
                  boxShadow: 'inset 0 0 0 1px #3f6650, 0 10px 14px -6px rgba(0,0,0,0.7)',
                }}
              >
                <Wave seed={index + 1} width={fullWidth} speech={piece.speech} />
                {flagged && <Flag />}
              </div>
            </motion.div>
          );
        })}

        {/* Playhead */}
        <motion.div
          aria-hidden
          className="absolute top-[34px] w-px bg-[#ff7d2b]"
          style={{ x: playheadX, height: 186, transform: 'translateZ(44px)', boxShadow: '0 0 10px rgba(255,125,43,0.7)' }}
        >
          <span className="absolute -left-[5.5px] -top-px h-[12px] w-[12px] rounded-[3px_3px_6px_6px] bg-[#ff7d2b]" />
        </motion.div>
      </div>
    </div>
  );
}

/** Orange hatching over whatever the agent is about to remove. */
function Flag() {
  return (
    <motion.span
      aria-hidden
      className="absolute inset-0"
      style={{
        background:
          'repeating-linear-gradient(-45deg, rgba(255,125,43,0.85) 0 5px, rgba(255,125,43,0.3) 5px 10px)',
        boxShadow: 'inset 0 0 0 1.5px #ff7d2b',
        borderRadius: 'inherit',
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: [0, 1, 0.7, 1] }}
      transition={{ duration: 0.7 }}
    />
  );
}

/** A light passing over the track while the agent listens to it. */
function Sweep() {
  return (
    <motion.span
      aria-hidden
      className="absolute inset-y-0 w-[120px]"
      style={{ background: 'linear-gradient(90deg, transparent, rgba(255,125,43,0.5), transparent)' }}
      initial={{ left: -120 }}
      animate={{ left: 760 }}
      transition={{ duration: 1.1, ease: 'easeInOut' }}
    />
  );
}

function Wave({ seed, width, speech }: { seed: number; width: number; speech: boolean }) {
  const bars = useMemo(() => waveform(seed, Math.max(1, Math.floor(width / WAVE_STEP)), speech), [seed, width, speech]);
  return (
    <svg width={width} height="50" viewBox={`0 0 ${width} 50`} aria-hidden className="block">
      {bars.map((height, index) => {
        const tall = height * 38;
        return (
          <rect
            key={index}
            x={index * WAVE_STEP + 1}
            y={25 - tall / 2}
            width="2"
            height={tall}
            rx="1"
            fill="rgba(150,209,173,0.7)"
          />
        );
      })}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Agent panel                                                          */
/* ------------------------------------------------------------------ */

function AgentPanel({ run, history }: { run: Run | null; history: PromptId[] }) {
  const past = history.filter((id) => !(run && run.phase === 'done' && run.prompt.id === id));
  const showRun = run && (run.phase !== 'typing' || run.typed === run.prompt.text.length);

  return (
    <div className="absolute left-[838px] top-[36px] flex h-[454px] w-[282px] flex-col border-l border-white/[0.09] bg-[#131316]">
      <div className="flex h-[38px] shrink-0 items-center gap-2 border-b border-white/[0.07] px-3.5">
        <span className="size-[7px] rounded-full bg-[#ff7d2b]" />
        <span className="text-[12px] font-medium text-white/85">Agent</span>
        <span className="ml-auto font-mono text-[9.5px] text-white/30">edits this timeline</span>
      </div>

      <div className="flex flex-1 flex-col gap-2.5 overflow-hidden p-3.5">
        {past.map((id) => {
          const prompt = PROMPTS.find((candidate) => candidate.id === id);
          if (!prompt) return null;
          return (
            <div key={id} className="flex items-center gap-2 text-[11px] text-white/40">
              <Check dim />
              <span className="truncate">{prompt.text}</span>
              <span className="ml-auto font-mono text-[9.5px]">{prompt.ops.length} ops</span>
            </div>
          );
        })}

        {showRun && run && (
          <motion.div
            key={run.prompt.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
            className="rounded-[10px] border border-white/[0.09] bg-[#1c1c20] p-3"
          >
            <p className="text-[12.5px] font-medium text-white/90">{run.prompt.text}</p>
            <ul className="mt-2.5 space-y-1.5">
              {run.prompt.ops.map((op, index) => {
                const reached = run.phase === 'done' || index < run.ops;
                const active = run.phase === 'working' && index === run.ops;
                if (!reached && !active) return null;
                return (
                  <motion.li
                    key={op}
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="flex items-center gap-2 font-mono text-[10px] text-white/60"
                  >
                    {reached ? <Check /> : <Spinner />}
                    <span className="truncate">{op}</span>
                  </motion.li>
                );
              })}
            </ul>
            {run.phase === 'done' && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.15 }}
                className="mt-3 flex items-center justify-between border-t border-white/[0.07] pt-2.5"
              >
                <span className="text-[10.5px] text-[#5cc98a]">Applied</span>
                <span className="rounded-[6px] border border-white/15 px-2 py-[3px] text-[10.5px] text-white/75">
                  Undo run
                </span>
              </motion.div>
            )}
          </motion.div>
        )}

        {!run && past.length === 0 && (
          <p className="pt-1 text-[11.5px] text-white/25">No edits yet.</p>
        )}
      </div>
    </div>
  );
}

function Check({ dim = false }: { dim?: boolean }) {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden className="shrink-0">
      <path
        d="M2.2 6.4 4.8 9 9.8 3.4"
        fill="none"
        stroke={dim ? 'rgba(255,255,255,0.35)' : '#5cc98a'}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
