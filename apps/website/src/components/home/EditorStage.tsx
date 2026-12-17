'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import {
  ArrowLeftRight,
  AudioLines,
  Bookmark,
  Captions,
  Check,
  ChevronDown,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Contrast,
  Copy,
  Diamond,
  Download,
  Ellipsis,
  Eye,
  Film,
  Folder,
  FolderPlus,
  Grid3x3,
  Headphones,
  History,
  Keyboard,
  ListX,
  LockOpen,
  Magnet,
  Map as MapIcon,
  Maximize2,
  MousePointer2,
  Paperclip,
  Play,
  Plus,
  Redo2,
  Repeat,
  Scan,
  Scissors,
  Search,
  Send,
  Settings,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Volume2,
  WandSparkles,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import { Arrow, Note } from '@/components/hand/Marks';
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
 * The hero is the product doing its job, drawn as the real FramePilot editor:
 * the same panels, icons, sizes and colours as apps/web-editor, measured from
 * the running app at 1440 x 900. A sentence is typed into the agent composer,
 * the plan runs, and the clips on the timeline actually move.
 *
 * The window is laid out at the app's own pixel size and scaled to the column.
 */

const APP_W = 1440;
const APP_H = 900;
/** Room under the window for the margin note. */
const DESIGN_H = 968;

/* App geometry, in app pixels (from the running editor). */
const TOPBAR_H = 44;
const LEFT_RAIL_W = 288;
const RIGHT_RAIL_X = 1080;
const MAIN_W = 1078;
const BODY_H = 594;
const DOCK_Y = TOPBAR_H + BODY_H + 2;
const TOOLBAR_H = 42;
const HEADS_W = 200;
const RULER_H = 28;
const TRACK_H = 42;
const LANE_X = HEADS_W;

/** Timeline zoom: the 24 s recording fills most of the lane. */
const PX_PER_SECOND = 34;
const WAVE_STEP = 3;

/*
 * The footage is real: Pexels clips 6878209 (camera A) and 6878208 (camera B)
 * by cottonbro studio, free to use under the Pexels license
 * (https://www.pexels.com/license/). Re-encoded for the web into public/hero:
 * a 12 s muted loop for the monitor, posters for the bin, and a one-frame-per-
 * second sprite of the first 24 s that the timeline filmstrip tiles from.
 */
const FOOTAGE = {
  loop: '/hero/interview.mp4',
  poster: '/hero/interview.jpg',
  cameraB: '/hero/interview-b.jpg',
  strip: '/hero/interview-strip.jpg',
  /** Frames in the strip, one per source second. */
  stripFrames: 24,
} as const;

type Phase = 'typing' | 'working' | 'done';

interface Run {
  prompt: StagePrompt;
  phase: Phase;
  typed: number;
  /** Plan steps finished so far. */
  steps: number;
}

const SPRING = { type: 'spring', stiffness: 210, damping: 26, mass: 0.9 } as const;

/**
 * Measures the column and reports the scale that fits the design box into it.
 * No floor: on a phone the whole window shrinks to the column rather than
 * overflowing it and getting clipped at the screen edge.
 */
function useFitScale(designWidth: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<number | null>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setScale(node.clientWidth / designWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [designWidth]);

  return { ref, scale };
}

export function EditorStage() {
  const reduce = useReducedMotion();
  const { ref: fitRef, scale } = useFitScale(APP_W);
  const inView = useInView(fitRef, { amount: 0.25 });

  const [state, setState] = useState<StageState>(EMPTY_STAGE);
  const [run, setRun] = useState<Run | null>(null);
  const [auto, setAuto] = useState(true);
  const [history, setHistory] = useState<PromptId[]>([]);

  const begin = useCallback((prompt: StagePrompt) => {
    setRun({ prompt, phase: 'typing', typed: 0, steps: 0 });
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
      setRun({ prompt, phase: 'done', typed: prompt.text.length, steps: prompt.plan.length });
      return;
    }
    begin(prompt);
  };

  // Reduced motion: no tour. Show a finished edit and let the chips swap it.
  useEffect(() => {
    if (!reduce) return;
    setAuto(false);
    setState({ cut: true, captions: true, short: false });
    setHistory(['cut']);
    setRun({ prompt: PROMPTS[1], phase: 'done', typed: PROMPTS[1].text.length, steps: PROMPTS[1].plan.length });
  }, [reduce]);

  // The tour starts the first time the stage is on screen.
  useEffect(() => {
    if (reduce || !auto || !inView || run) return;
    const timer = window.setTimeout(() => begin(PROMPTS[0]), 1100);
    return () => window.clearTimeout(timer);
  }, [reduce, auto, inView, run, begin]);

  // One clock for the whole run: type, work through the plan, land.
  useEffect(() => {
    if (!run || reduce) return;
    let timer = 0;
    const later = (ms: number, fn: () => void) => {
      timer = window.setTimeout(fn, ms);
    };

    if (run.phase === 'typing') {
      if (run.typed < run.prompt.text.length) {
        // Uneven gaps, so it reads as typing and not as a progress bar.
        later(run.typed === 0 ? 300 : 40 + ((run.typed * 7) % 4) * 18, () =>
          setRun((current) => current && { ...current, typed: current.typed + 1 }),
        );
      } else {
        later(480, () => setRun((current) => current && { ...current, phase: 'working' }));
      }
    } else if (run.phase === 'working') {
      if (run.steps < run.prompt.plan.length) {
        later(620, () => setRun((current) => current && { ...current, steps: current.steps + 1 }));
      } else {
        later(300, () => {
          const id = run.prompt.id;
          setState((current) => applyPrompt(current, id));
          setHistory((current) => (id === 'undo' ? [] : [...current, id]));
          setRun((current) => current && { ...current, phase: 'done' });
        });
      }
    } else if (auto && inView) {
      later(3200, () => {
        const index = PROMPTS.findIndex((prompt) => prompt.id === run.prompt.id);
        begin(PROMPTS[(index + 1) % PROMPTS.length]);
      });
    }

    return () => window.clearTimeout(timer);
  }, [run, auto, inView, reduce, begin]);

  /* Pointer tilt. The window leans a few degrees toward wherever you are. */
  const tiltX = useSpring(0, { stiffness: 90, damping: 18 });
  const tiltY = useSpring(0, { stiffness: 90, damping: 18 });
  useEffect(() => {
    if (reduce) return;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      tiltY.set((event.clientX / window.innerWidth - 0.5) * 7);
      tiltX.set((event.clientY / window.innerHeight - 0.5) * -5);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [reduce, tiltX, tiltY]);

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
              width: APP_W,
              height: DESIGN_H,
              marginLeft: -APP_W / 2,
              scale,
              transformOrigin: '50% 0%',
              perspective: 3200,
            }}
          >
            <motion.div
              className="absolute inset-0"
              style={{ transformStyle: 'preserve-3d', rotateX: tiltX, rotateY: tiltY, transformOrigin: '50% 50%' }}
            >
              <div
                className="absolute inset-0"
                style={{ transformStyle: 'preserve-3d', transform: 'rotateX(9deg) rotateY(-6deg) rotateZ(0.8deg)' }}
              >
                <AppWindow state={state} run={run} history={history} live={inView && !reduce} />

                {/* Margin notes live in the window's space, so they tilt with it. */}
                <div
                  aria-hidden
                  className="absolute max-sm:hidden"
                  style={{ left: 1000, top: APP_H + 14, transform: 'translateZ(40px)' }}
                >
                  <Arrow
                    eager
                    delay={1.2}
                    className="absolute left-[318px] top-[-34px] h-[44px] w-[52px]"
                    style={{ transform: 'rotate(-70deg)' }}
                  />
                  <Note className="text-[40px]" rotate={-3}>
                    ask in plain words
                  </Note>
                </div>

                <AnimatePresence mode="wait">
                  {run?.phase === 'done' && (
                    <motion.div
                      key={run.prompt.id}
                      aria-hidden
                      className="absolute"
                      style={{ left: 380, top: DOCK_Y + 202, transform: 'translateZ(40px)' }}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, transition: { duration: 0.15 } }}
                      transition={{ duration: 0.25, delay: 0.35 }}
                    >
                      <Note className="text-[44px]" rotate={-2}>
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
/* The window                                                          */
/* ------------------------------------------------------------------ */

function AppWindow({
  state,
  run,
  history,
  live,
}: {
  state: StageState;
  run: Run | null;
  history: PromptId[];
  live: boolean;
}) {
  const working = run?.phase === 'working' ? run.prompt.id : null;
  const total = totalSeconds(state);

  /* The playhead runs the length of the edit, on a loop. One clock drives the
     timeline playhead, the monitor scrubber, the timecode and the live caption. */
  const seconds = useMotionValue(0);
  const [cueId, setCueId] = useState<string | null>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!live) {
      seconds.set(0);
      return;
    }
    const controls = animate(seconds, [0, total], {
      duration: total * 0.55,
      ease: 'linear',
      repeat: Infinity,
      repeatDelay: 0.5,
    });
    return () => controls.stop();
  }, [live, total, seconds]);

  useMotionValueEvent(seconds, 'change', (value) => {
    if (timecodeRef.current) timecodeRef.current.textContent = timecode(value);
    const cue = cueAt(state, value);
    setCueId((current) => (current === (cue?.id ?? null) ? current : (cue?.id ?? null)));
  });

  return (
    <div className="absolute left-0 top-0" style={{ width: APP_W, height: APP_H, transformStyle: 'preserve-3d' }}>
      {/* What the window casts onto the page. */}
      <div
        aria-hidden
        className="absolute rounded-[40px]"
        style={{ inset: '40px 20px -36px 20px', transform: 'translateZ(-80px)', background: 'rgba(0,0,0,0.45)', filter: 'blur(50px)' }}
      />
      <div
        className="fp-app absolute inset-0 overflow-hidden rounded-[12px] bg-[var(--a-canvas)] text-left"
        style={{ boxShadow: 'var(--a-window-shadow)' }}
      >
        <TopBar short={state.short} />
        <LeftRail />
        <Monitor live={live} state={state} working={working} cueId={cueId} seconds={seconds} total={total} timecodeRef={timecodeRef} />
        <TimelineDock state={state} working={working} seconds={seconds} hint={run?.phase !== 'done'} />
        <RightRail run={run} history={history} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Small parts shared by every panel                                    */
/* ------------------------------------------------------------------ */

function Icon({ icon: Glyph, size = 16, color, className = '' }: { icon: LucideIcon; size?: number; color?: string; className?: string }) {
  return <Glyph aria-hidden size={size} strokeWidth={2} className={`shrink-0 ${className}`} style={{ color }} />;
}

/** A 28 px square icon button, like `.icon-btn`. */
function IconButton({ icon, size = 18, color = 'var(--a-t2)', box = 28 }: { icon: LucideIcon; size?: number; color?: string; box?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-[6px]" style={{ width: box, height: box }}>
      <Icon icon={icon} size={size} color={color} />
    </span>
  );
}

function Segmented({
  items,
  active,
  height,
  itemWidth,
  fontSize,
  radius = 4,
}: {
  items: string[];
  active: number;
  height: number;
  itemWidth?: number;
  fontSize: number;
  radius?: number;
}) {
  return (
    <span
      className="flex items-center border border-[var(--a-line)] bg-[var(--a-surface)] p-[2px]"
      style={{ height, borderRadius: radius }}
    >
      {items.map((item, index) => (
        <span
          key={item}
          className="grid h-full place-items-center px-2"
          style={{
            width: itemWidth,
            fontSize,
            borderRadius: radius - 1,
            color: index === active ? 'var(--a-t1)' : 'var(--a-t2)',
            background: index === active ? 'var(--a-seg-active)' : undefined,
            boxShadow: index === active ? 'var(--a-seg-shadow)' : undefined,
          }}
        >
          {item}
        </span>
      ))}
    </span>
  );
}

function SelectBox({ label, width, height = 24, fontSize = 11 }: { label: string; width: number; height?: number; fontSize?: number }) {
  return (
    <span
      className="flex items-center justify-between rounded-[6px] border border-[var(--a-line)] bg-[var(--a-surface)] pl-[9px] pr-[7px]"
      style={{ width, height }}
    >
      <span style={{ fontSize }} className="text-[var(--a-t1)]">
        {label}
      </span>
      <Icon icon={ChevronDown} color="var(--a-t3)" />
    </span>
  );
}

function Divider({ height = 22 }: { height?: number }) {
  return <span className="mx-[5px] w-px shrink-0 bg-[var(--a-line)]" style={{ height }} />;
}

/* ------------------------------------------------------------------ */
/* Top bar                                                              */
/* ------------------------------------------------------------------ */

function TopBar({ short }: { short: boolean }) {
  return (
    <div
      className="absolute inset-x-0 top-0 flex items-center border-b border-[var(--a-line)] bg-[var(--a-top)]"
      style={{ height: TOPBAR_H }}
    >
      <span className="flex items-center pl-[14px]" style={{ width: 269 }}>
        <span className="grid size-[30px] place-items-center rounded-[6px]">
          <img src="/logo.png" alt="" width={23} height={23} className="rounded-[4px]" />
        </span>
        <span className="ml-[8px] text-[13px] font-semibold tracking-[-0.01em]">FramePilot</span>
        <span className="ml-[12px] text-[12.6px] font-medium">Launch update</span>
        <span className="ml-[12px] size-[6px] rounded-full bg-[var(--a-saved)]" />
      </span>

      <span className="flex h-full items-center border-l border-[var(--a-line)] pl-[9px]" style={{ width: 750 }}>
        <Segmented items={['Source', 'Program']} active={1} height={28} fontSize={11.5} />
        <span className="ml-auto flex items-center gap-[4px] pr-[10px]">
          <SelectBox label={short ? '9:16' : '16:9'} width={65} />
          <IconButton icon={Grid3x3} size={16} box={24} />
          <IconButton icon={Scan} size={16} box={24} />
          <SelectBox label="Fit" width={58} />
          <IconButton icon={Maximize2} size={16} box={24} />
        </span>
      </span>

      <span className="ml-[11px] flex items-center gap-[3px]">
        <IconButton icon={MapIcon} />
        <IconButton icon={Captions} />
        <IconButton icon={History} />
        <IconButton icon={Keyboard} />
        <IconButton icon={Settings} />
        <span className="ml-[14px] flex h-[28px] items-center rounded-[6px] border border-[var(--a-line)] bg-[var(--a-surface)] px-[12px] text-[11.9px] font-medium">
          Send feedback
        </span>
        <span className="ml-[2px] flex h-[28px] items-center gap-[4px] rounded-[6px] bg-[var(--a-accent)] px-[12px] text-[11.2px] font-medium text-[var(--a-accent-ink)] shadow-[0_1px_1px_rgba(0,0,0,0.08)]">
          <Icon icon={Download} color="var(--a-accent-ink)" />
          Export
        </span>
        <IconButton icon={Contrast} />
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Left rail: activity bar + Assets                                     */
/* ------------------------------------------------------------------ */

function LeftRail() {
  const tabs: LucideIcon[] = [Folder, Sparkles, ArrowLeftRight, Type, Captions];
  return (
    <div
      className="absolute left-0 flex border-r border-[var(--a-line-soft)] bg-[var(--a-rail)]"
      style={{ top: TOPBAR_H, width: LEFT_RAIL_W, height: BODY_H }}
    >
      <div className="flex w-[40px] shrink-0 flex-col items-center gap-[2px] border-r border-[var(--a-line-soft)] bg-[var(--a-activity)] pt-[4px]">
        {tabs.map((glyph, index) => (
          <span
            key={index}
            className="grid size-[32px] place-items-center rounded-[6px]"
            style={
              index === 0
                ? { background: 'var(--a-hover)', boxShadow: 'inset 0 0 0 1px var(--a-line-soft)' }
                : undefined
            }
          >
            <Icon icon={glyph} color={index === 0 ? 'var(--a-t1)' : 'var(--a-t3)'} />
          </span>
        ))}
        <span className="mt-auto mb-[4px] grid size-[32px] place-items-center">
          <Icon icon={ChevronLeft} color="var(--a-t3)" />
        </span>
      </div>

      <div className="flex-1 px-[12px] pt-[12px]">
        <p className="text-[14px] font-semibold leading-[17px]">
          Assets <span className="font-normal text-[var(--a-t3)]">· 2</span>
        </p>
        <div className="mt-[8px] flex items-center gap-[4px]">
          <Segmented items={['S', 'M', 'L']} active={2} height={22} itemWidth={47} fontSize={10} radius={3} />
          <IconButton icon={FolderPlus} />
          <span className="grid h-[28px] w-[42px] place-items-center rounded-[4px] border border-[var(--a-line)] bg-[var(--a-surface)]">
            <Icon icon={CloudUpload} color="var(--a-t1)" />
          </span>
        </div>
        <div className="mt-[8px] flex h-[26px] items-center gap-[8px] rounded-[4px] border border-[var(--a-line)] bg-[var(--a-surface)] px-[8px]">
          <Icon icon={Search} color="var(--a-t3)" />
          <span className="text-[12.5px] text-[var(--a-t3)]">Search media &amp; transcript…</span>
        </div>
        <div className="mt-[8px]">
          <Segmented items={['All', 'Vid…', 'Au…', 'Ima…']} active={0} height={22} itemWidth={42} fontSize={10} radius={3} />
        </div>
        <div className="mt-[8px]">
          <SelectBox label="Recent" width={223} height={26} fontSize={11.5} />
        </div>

        <BinCard name="interview.mov" length="0:24" className="mt-[8px]">
          <img src={FOOTAGE.poster} alt="" className="absolute inset-0 size-full object-cover" />
        </BinCard>
        <BinCard name="interview-b.mov" length="0:30" className="mt-[6px]">
          <img src={FOOTAGE.cameraB} alt="" className="absolute inset-0 size-full object-cover" />
        </BinCard>
      </div>
    </div>
  );
}

function BinCard({ name, length, className = '', children }: { name: string; length: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <div className="relative h-[124px] overflow-hidden rounded-[6px] border border-[var(--a-line)] bg-[var(--a-frame)]">
        {children}
        <span className="absolute left-[6px] top-[6px] size-[6px] rounded-full bg-[var(--a-tool)]" />
        <span className="absolute bottom-[6px] right-[6px] rounded-[3px] bg-black/70 px-[5px] py-[1px] text-[10.5px] text-white/90">
          {length}
        </span>
      </div>
      <p className="mt-[6px] text-[11.5px] text-[var(--a-t1)]">{name}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Monitor + transport                                                  */
/* ------------------------------------------------------------------ */

/** The program monitor's picture. It plays only while the stage is on screen. */
function FootageVideo({ live }: { live: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (live) void video.play().catch(() => {});
    else video.pause();
  }, [live]);
  return (
    <video
      ref={ref}
      src={FOOTAGE.loop}
      poster={FOOTAGE.poster}
      muted
      loop
      playsInline
      preload="metadata"
      aria-hidden
      className="absolute inset-0 size-full object-cover"
      style={{ objectPosition: '47% 50%' }}
    />
  );
}

/** The program frame: landscape at first, 9:16 once it becomes a short. */
const FRAME_WIDE = { width: 776, height: 437 };
const FRAME_TALL = { width: 304, height: 540 };

function Monitor({
  live,
  state,
  working,
  cueId,
  seconds,
  total,
  timecodeRef,
}: {
  live: boolean;
  state: StageState;
  working: PromptId | null;
  cueId: string | null;
  seconds: ReturnType<typeof useMotionValue<number>>;
  total: number;
  timecodeRef: React.RefObject<HTMLSpanElement>;
}) {
  const cues = useMemo(() => placeCues(state), [state]);
  const liveCue = cues.find((cue) => cue.id === cueId && cue.visible) ?? null;
  const shownCue = liveCue ?? (state.captions ? (cues.find((cue) => cue.visible) ?? null) : null);
  const frame = state.short ? FRAME_TALL : FRAME_WIDE;
  const scrubX = useMotionValue(0);
  useMotionValueEvent(seconds, 'change', (value) => scrubX.set(total ? (value / total) * 772 : 0));

  return (
    <div
      className="absolute bg-[var(--a-canvas)]"
      style={{ left: LEFT_RAIL_W + 2, top: TOPBAR_H, width: MAIN_W - LEFT_RAIL_W - 2, height: BODY_H }}
    >
      <div className="absolute inset-x-0 top-0 grid place-items-center rounded-[8px] bg-[var(--a-work)]" style={{ height: 548 }}>
        <motion.div
          className="relative overflow-hidden rounded-[7px] bg-[var(--a-frame)]"
          style={{ boxShadow: '0 0 0 1px var(--a-line)' }}
          initial={false}
          animate={frame}
          transition={SPRING}
        >
          <FootageVideo live={live} />
          <AnimatePresence>
            {shownCue && (
              <motion.span
                key={shownCue.id}
                className="absolute inset-x-0 text-center font-bold tracking-[-0.01em] text-white"
                style={{
                  bottom: state.short ? 120 : 34,
                  fontSize: state.short ? 24 : 30,
                  textShadow: '0 1px 0 #000, 0 2px 12px rgba(0,0,0,0.85)',
                }}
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
              className="absolute inset-y-0 left-1/2 -translate-x-1/2 border-x-2 border-[var(--a-tool)]"
              style={{ width: (FRAME_WIDE.height * 9) / 16 }}
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 1, 0.5, 1] }}
              transition={{ duration: 0.9 }}
            />
          )}
        </motion.div>
      </div>

      {/* Transport */}
      <div
        className="absolute inset-x-0 border-t border-[var(--a-line-soft)] bg-[var(--a-surface)]"
        style={{ top: 548, height: 46 }}
      >
        <div className="absolute left-[8px] right-[8px] top-[9px] h-[3px] rounded-full bg-[var(--a-line)]">
          <motion.span
            className="absolute -top-[3px] size-[9px] -translate-x-1/2 rounded-full bg-[#ef6427]"
            style={{ x: scrubX }}
          />
        </div>
        <span className="absolute left-[8px] top-[22px] flex gap-[8px] font-[family-name:var(--a-mono)] text-[12px] tabular-nums">
          <span ref={timecodeRef} className="text-[var(--a-time)]">
            {timecode(0)}
          </span>
          <span className="text-[var(--a-t3)]">/</span>
          <span className="text-[var(--a-t3)]">{timecode(total)}</span>
        </span>
        <span className="absolute left-[295px] top-[20px] flex gap-[5px]">
          {[SkipBack, ChevronFirst, ChevronLeft, Play, ChevronRight, ChevronLast, SkipForward].map((glyph, index) => (
            <IconButton key={index} icon={glyph} size={glyph === Play ? 18 : 16} box={24} />
          ))}
        </span>
        <span className="absolute right-[10px] top-[20px] flex items-center gap-[4px]">
          <IconButton icon={Repeat} size={16} box={24} />
          <IconButton icon={Volume2} size={16} box={24} />
          <span className="relative ml-[4px] h-[4px] w-[56px] rounded-full bg-[var(--a-accent)]">
            <span className="absolute -right-[2px] -top-[4px] size-[12px] rounded-full bg-[var(--a-accent)]" />
          </span>
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Timeline                                                             */
/* ------------------------------------------------------------------ */

const TRACKS = [
  { id: 'V1', glyph: Film, lane: 'var(--a-lane)' },
  { id: 'A1', glyph: AudioLines, lane: 'var(--a-lane-alt)' },
  { id: 'C1', glyph: Captions, lane: 'var(--a-lane)' },
] as const;

/** `7` → `0:07`, as the app's ruler writes it. */
function rulerLabel(second: number): string {
  return `${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}`;
}

function clipTime(seconds: number): string {
  return rulerLabel(Math.round(seconds));
}

function TimelineDock({
  state,
  working,
  seconds,
  hint,
}: {
  state: StageState;
  working: PromptId | null;
  seconds: ReturnType<typeof useMotionValue<number>>;
  hint: boolean;
}) {
  const pieces = useMemo(() => placePieces(state), [state]);
  const cues = useMemo(() => placeCues(state), [state]);
  const playheadX = useMotionValue(0);
  useMotionValueEvent(seconds, 'change', (value) => playheadX.set(value * PX_PER_SECOND));
  const cutLook = state.cut || state.short;

  return (
    <div
      className="absolute left-0 border-t border-[var(--a-line)] bg-[var(--a-dock)]"
      style={{ top: DOCK_Y, width: MAIN_W, height: APP_H - DOCK_Y }}
    >
      {/* Toolbar */}
      <div
        className="flex items-center border-b border-[var(--a-line-tl)] bg-[var(--a-toolbar)] pl-[12px] pr-[12px]"
        style={{ height: TOOLBAR_H }}
      >
        <IconButton icon={MousePointer2} size={15} color="var(--a-tool)" />
        <IconButton icon={Scissors} size={15} color="var(--a-tl-icon)" />
        <Divider />
        {[Scissors, Diamond, Trash2, ListX, Copy].map((glyph, index) => (
          <IconButton key={index} icon={glyph} size={15} color="var(--a-tl-icon-dim)" />
        ))}
        <Divider />
        <IconButton icon={Bookmark} size={15} color="var(--a-tl-icon)" />
        <Divider />
        <span className="flex h-[28px] items-center rounded-[6px] border border-[var(--a-line)] p-[2px] text-[10.4px]">
          <span className="grid h-full place-items-center rounded-[4px] bg-[var(--a-hover)] px-[8px] text-[var(--a-t1)]">Overwrite</span>
          <span className="grid h-full place-items-center px-[8px] text-[var(--a-tl-text)]">Insert</span>
        </span>
        <IconButton icon={Repeat} size={15} color="var(--a-tl-icon)" />

        <span className="ml-auto flex items-center">
          <Divider />
          <IconButton icon={Undo2} size={15} color="var(--a-tl-icon-dim)" />
          <IconButton icon={Redo2} size={15} color="var(--a-tl-icon-dim)" />
          <Divider />
          <IconButton icon={Magnet} size={15} color="var(--a-tool)" />
          <IconButton icon={Maximize2} size={15} color="var(--a-tl-icon)" />
          <IconButton icon={ZoomOut} size={15} color="var(--a-tl-icon)" />
          <span className="relative mx-[6px] h-[3px] w-[120px] rounded-full bg-[var(--a-line)]">
            <span className="absolute -top-[5px] left-[16px] size-[13px] rounded-full border border-[var(--a-line)] bg-[var(--a-surface)] shadow-[0_1px_2px_rgba(0,0,0,0.25)]" />
          </span>
          <IconButton icon={ZoomIn} size={15} color="var(--a-tl-icon)" />
        </span>
      </div>

      {/* Track heads */}
      <div className="absolute left-0 border-r border-[var(--a-line-tl)] bg-[var(--a-heads)]" style={{ top: TOOLBAR_H, width: HEADS_W, height: RULER_H + TRACK_H * 3 }}>
        <div className="flex items-center border-b border-[var(--a-line-tl)] pl-[12px] text-[11px] text-[var(--a-tl-text)]" style={{ height: RULER_H }}>
          <Icon icon={Plus} color="var(--a-tl-text)" />
          <span className="ml-[6px]">Add track</span>
          <Icon icon={ChevronDown} color="var(--a-t3)" className="ml-[4px]" />
        </div>
        {TRACKS.map((track) => (
          <div
            key={track.id}
            className="flex items-center border-b border-[var(--a-line-tl)] pl-[6px]"
            style={{ height: TRACK_H }}
          >
            <span className="grid size-[24px] place-items-center">
              <Icon icon={ChevronDown} size={12} color="var(--a-tl-icon-dim)" />
            </span>
            <span className="ml-[3px] grid size-[18px] place-items-center">
              <Icon icon={track.glyph} size={15} color="var(--a-tl-icon)" />
            </span>
            <span className="ml-[2px] w-[18px] text-[11px] font-medium tabular-nums text-[var(--a-tl-text)]">{track.id}</span>
            <span className="ml-auto flex pr-[6px]">
              {[Eye, Volume2, LockOpen, Headphones, Ellipsis].map((glyph, index) => (
                <span key={index} className="grid size-[24px] place-items-center">
                  <Icon icon={glyph} size={15} color="var(--a-tl-icon-dim)" />
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>

      {/* Ruler + lanes */}
      <div className="absolute overflow-hidden" style={{ left: LANE_X, top: TOOLBAR_H, right: 0, height: RULER_H + TRACK_H * 3 }}>
        <div className="relative border-b border-[var(--a-line-tl)]" style={{ height: RULER_H }}>
          {Array.from({ length: SOURCE_SECONDS / 2 + 2 }, (_, index) => index * 2).map((second) => (
            <span key={second} className="absolute top-0 h-full" style={{ left: second * PX_PER_SECOND }}>
              <span className="absolute bottom-0 left-0 h-[10px] w-px bg-[var(--a-tl-text)] opacity-60" />
              <span className="absolute left-[4px] top-[4px] text-[10.5px] tabular-nums text-[var(--a-tl-text)]">
                {rulerLabel(second)}
              </span>
              {[1, 2, 3, 4].map((minor) => (
                <span
                  key={minor}
                  className="absolute bottom-0 h-[5px] w-px bg-[var(--a-tl-text)] opacity-40"
                  style={{ left: (minor * 2 * PX_PER_SECOND) / 5 }}
                />
              ))}
            </span>
          ))}
        </div>

        {TRACKS.map((track) => (
          <div
            key={track.id}
            className="border-b border-[var(--a-line-tl)]"
            style={{
              height: TRACK_H,
              background: `repeating-linear-gradient(to right, var(--a-lane-grid) 0 1px, transparent 1px ${PX_PER_SECOND * 2}px), ${track.lane}`,
            }}
          />
        ))}

        {/* Clips: picture and its sound move as one, the way linked clips do. */}
        {pieces.map((piece, index) => {
          const fullWidth = (piece.end - piece.start) * PX_PER_SECOND;
          const flagged =
            (working === 'cut' && !piece.speech) || (working === 'short' && !piece.inShort && piece.visible);
          const isFirst = index === 0;
          const isLast = index === pieces.length - 1;
          const showName = cutLook || isFirst;
          const showTime = cutLook || isLast;
          const radius = cutLook ? '5px' : `${isFirst ? 5 : 0}px ${isLast ? 5 : 0}px ${isLast ? 5 : 0}px ${isFirst ? 5 : 0}px`;
          const seam = cutLook || isFirst;

          return (
            <motion.div
              key={piece.id}
              className="absolute"
              style={{ top: RULER_H + 1, height: TRACK_H * 2 - 4 }}
              initial={false}
              animate={{
                left: piece.at * PX_PER_SECOND,
                width: Math.max(0, piece.length * PX_PER_SECOND - (cutLook && piece.visible ? 1 : 0)),
                opacity: piece.visible ? 1 : 0,
              }}
              transition={{ ...SPRING, opacity: { duration: 0.22 } }}
            >
              <ClipBody
                top={0}
                fill="var(--a-video)"
                edge="var(--a-video-edge)"
                bar="var(--a-video-bar)"
                radius={radius}
                seam={seam}
                flagged={flagged}
                name={showName ? 'interview.mov' : ''}
                time={showTime ? clipTime(cutLook ? piece.length : SOURCE_SECONDS) : ''}
              >
                <Filmstrip width={fullWidth} sourceStart={piece.start} />
              </ClipBody>
              <ClipBody
                top={TRACK_H}
                fill="var(--a-audio)"
                edge="var(--a-audio-edge)"
                bar="var(--a-audio-bar)"
                radius={radius}
                seam={seam}
                flagged={flagged}
                name={showName ? 'interview.mov' : ''}
                time={showTime ? clipTime(cutLook ? piece.length : SOURCE_SECONDS) : ''}
              >
                <Wave seed={index + 1} width={fullWidth} speech={piece.speech} />
              </ClipBody>
            </motion.div>
          );
        })}

        {/* Captions */}
        {cues.map((cue, index) => (
          <motion.div
            key={cue.id}
            className="absolute overflow-hidden rounded-[5px] border"
            style={{
              top: RULER_H + TRACK_H * 2 + 1,
              height: TRACK_H - 5,
              background: 'var(--a-caption)',
              borderColor: 'var(--a-caption-edge)',
            }}
            initial={false}
            animate={{
              left: cue.at * PX_PER_SECOND,
              width: cue.length * PX_PER_SECOND - 2,
              opacity: cue.visible ? 1 : 0,
              y: cue.visible ? 0 : -6,
            }}
            transition={{ ...SPRING, opacity: { duration: 0.2, delay: cue.visible ? index * 0.05 : 0 } }}
          >
            <div className="h-[16px] truncate bg-[var(--a-caption-bar)] px-[6px] text-[10px] font-medium leading-[16px] text-[var(--a-clip-ink)]">
              {cue.text}
            </div>
          </motion.div>
        ))}
        {working === 'captions' && <Sweep />}

        {/* Playhead */}
        <motion.div aria-hidden className="absolute top-0 w-px bg-[var(--a-playhead)]" style={{ x: playheadX, height: RULER_H + TRACK_H * 3 }}>
          <svg viewBox="0 0 12 14" className="absolute -left-[5.5px] top-[4px] h-[14px] w-[12px]" style={{ color: 'var(--a-playhead)' }}>
            <path d="M1 1h10v8l-5 4-5-4z" fill="currentColor" />
          </svg>
        </motion.div>
      </div>

      {/* The app's drop hint; the margin note takes its place once a run lands. */}
      <span
        className="absolute inset-x-0 text-center text-[11px] text-[var(--a-tl-text)] transition-opacity duration-200"
        style={{ top: TOOLBAR_H + RULER_H + TRACK_H * 3 + 24, opacity: hint ? 1 : 0 }}
      >
        Drop media here to place it
      </span>
    </div>
  );
}

function ClipBody({
  top,
  fill,
  edge,
  bar,
  radius,
  seam,
  flagged,
  name,
  time,
  children,
}: {
  top: number;
  fill: string;
  edge: string;
  bar: string;
  radius: string;
  seam: boolean;
  flagged: boolean;
  name: string;
  time: string;
  children: ReactNode;
}) {
  return (
    <div
      className="absolute inset-x-0 overflow-hidden"
      style={{
        top,
        height: TRACK_H - 5,
        background: fill,
        borderRadius: radius,
        border: `1px solid ${edge}`,
        borderLeftWidth: seam ? 1 : 0,
      }}
    >
      <div className="absolute inset-x-0 top-[16px] bottom-0 overflow-hidden">{children}</div>
      <div className="absolute inset-x-0 top-0 flex h-[16px] items-center gap-[4px] pl-[6px] pr-[3px]" style={{ background: bar }}>
        <span className="truncate text-[10px] font-medium leading-[16px] text-[var(--a-clip-ink)]">{name}</span>
        {time && (
          <span className="ml-auto flex shrink-0 items-center gap-[4px] font-[family-name:var(--a-mono)] text-[9.5px] text-[var(--a-clip-ink-dim)]">
            {time}
            <Icon icon={Ellipsis} size={13} color="var(--a-clip-ink-dim)" />
          </span>
        )}
      </div>
      {flagged && (
        <motion.span
          aria-hidden
          className="absolute inset-0"
          style={{ borderRadius: 'inherit', boxShadow: 'inset 0 0 0 1.5px var(--a-select)', background: 'rgba(239,100,39,0.28)' }}
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 0.6, 1] }}
          transition={{ duration: 0.7 }}
        />
      )}
    </div>
  );
}

/** Thumbnails of the shot, one per second of source, the way the app's filmstrip tiles a clip. */
function Filmstrip({ width, sourceStart }: { width: number; sourceStart: number }) {
  return (
    <div
      className="h-full"
      style={{
        width,
        backgroundImage: `url(${FOOTAGE.strip})`,
        backgroundSize: `${FOOTAGE.stripFrames * PX_PER_SECOND}px 100%`,
        backgroundPosition: `${-sourceStart * PX_PER_SECOND}px 0`,
        backgroundRepeat: 'no-repeat',
      }}
    />
  );
}

/** A light passing over the caption track while the agent transcribes. */
function Sweep() {
  return (
    <motion.span
      aria-hidden
      className="absolute w-[140px]"
      style={{
        top: RULER_H + TRACK_H * 2,
        height: TRACK_H,
        background: 'linear-gradient(90deg, transparent, rgba(239,100,39,0.45), transparent)',
      }}
      initial={{ left: -140 }}
      animate={{ left: SOURCE_SECONDS * PX_PER_SECOND }}
      transition={{ duration: 1.1, ease: 'easeInOut' }}
    />
  );
}

function Wave({ seed, width, speech }: { seed: number; width: number; speech: boolean }) {
  const bars = useMemo(() => waveform(seed, Math.max(1, Math.floor(width / WAVE_STEP)), speech), [seed, width, speech]);
  const height = TRACK_H - 5 - 16 - 2;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="block">
      {bars.map((value, index) => {
        const tall = Math.max(1, value * (height - 3));
        return (
          <rect key={index} x={index * WAVE_STEP + 0.5} y={(height - tall) / 2} width="1.6" height={tall} rx="0.8" fill="var(--a-wave)" />
        );
      })}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Right rail: the agent                                                */
/* ------------------------------------------------------------------ */

const EMPTY_PROMPTS = [
  'Remove the silent gaps',
  'Add captions from the transcript',
  'Punch in on the intro',
  'Find the strongest moment for a hook',
];

function RightRail({ run, history }: { run: Run | null; history: PromptId[] }) {
  const active = run && run.phase !== 'typing' ? run : null;
  const past = history
    .filter((id) => !(active && active.phase === 'done' && active.prompt.id === id))
    .map((id) => PROMPTS.find((prompt) => prompt.id === id))
    .filter((prompt): prompt is StagePrompt => Boolean(prompt));
  const empty = !active && past.length === 0;
  const typing = run?.phase === 'typing' ? run.prompt.text.slice(0, run.typed) : '';
  const busy = run?.phase === 'working';

  return (
    <div
      className="absolute flex flex-col border-l border-[var(--a-line-soft)] bg-[var(--a-rail)]"
      style={{ left: RIGHT_RAIL_X, top: TOPBAR_H, width: APP_W - RIGHT_RAIL_X, height: APP_H - TOPBAR_H }}
    >
      {/* Tabs */}
      <div className="flex h-[49px] shrink-0 items-stretch border-b border-[var(--a-line)] pl-[11px]">
        <span className="flex w-[156px] items-center justify-center gap-[6px] border-b-2 border-[var(--a-ai-tab)] text-[12px] font-medium text-[var(--a-ai-tab)]">
          <Icon icon={WandSparkles} color="var(--a-ai-tab)" />
          AI
        </span>
        <span className="flex w-[156px] items-center justify-center gap-[6px] text-[12px] font-medium text-[var(--a-t3)]">
          <Icon icon={SlidersHorizontal} color="var(--a-t3)" />
          Inspector
        </span>
        <span className="ml-auto grid w-[28px] place-items-center">
          <Icon icon={ChevronRight} color="var(--a-t2)" />
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col bg-[var(--a-ai)]">
        {/* Agent header */}
        <div className="flex h-[39px] shrink-0 items-center border-b border-[var(--a-line-soft)] px-[10px]">
          <span className="flex h-[30px] items-center gap-[6px] rounded-[8px] bg-[var(--a-surface)] pl-[8px] pr-[6px] shadow-[0_0_0_1px_var(--a-line-soft)]">
            <Icon icon={Sparkles} color="var(--a-t2)" />
            <span className="text-[12.5px] font-semibold">Agent</span>
            <Icon icon={ChevronDown} color="var(--a-t3)" />
          </span>
          <span className="ml-[12px] text-[12px] text-[var(--a-t2)]">Plan first</span>
          <span className="relative ml-[6px] h-[18px] w-[32px] rounded-full bg-[var(--a-accent)]">
            <span className="absolute right-[2px] top-[2px] size-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.3)]" />
          </span>
          <span className="ml-auto grid size-[28px] place-items-center">
            <ContextRing busy={busy} />
          </span>
          <span className="grid w-[24px] place-items-center">
            <Icon icon={Ellipsis} color="var(--a-t3)" />
          </span>
        </div>

        {/* Plan dock, while a run works */}
        <AnimatePresence>
          {active && active.phase === 'working' && <PlanDock run={active} />}
        </AnimatePresence>

        {/* The thread, anchored to the composer the way chat is */}
        <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-[10px] pb-[6px]">
          {empty ? (
            <EmptyState />
          ) : (
            <div className="flex flex-col gap-[10px]">
              {past.map((prompt) => (
                <div key={prompt.id} className="flex flex-col gap-[8px] opacity-80">
                  <UserBubble text={prompt.text} />
                  <p className="px-[2px] text-[13px] leading-[1.6]">
                    <strong className="font-semibold">Applied {plural(prompt.ops.length, 'edit')}</strong>. {prompt.ops[0]}
                    {prompt.ops.length > 1 ? `, and ${prompt.ops.length - 1} more.` : '.'}
                  </p>
                </div>
              ))}
              {active && <ActiveRun run={active} />}
            </div>
          )}
        </div>

        {/* Composer */}
        <div className="mx-[10px] mb-[10px] shrink-0 rounded-[14px] border border-[var(--a-line-soft)] bg-[var(--a-surface)] p-[6px] shadow-[0_0_0_1px_var(--a-line-soft),0_8px_24px_-12px_rgba(0,0,0,0.12)]">
          <div className="flex flex-wrap gap-[5px] px-[1px] pb-[5px]">
            {['Current Timeline', 'Project: Launch update', 'Transcript', 'Open Assets (2)', 'Playhead 0:00'].map((chip) => (
              <span
                key={chip}
                className="h-[25px] rounded-[7px] bg-[var(--a-seg-active)] px-[7px] font-[family-name:var(--a-mono)] text-[10.5px] leading-[25px] text-[var(--a-t2)] shadow-[0_0_0_1px_var(--a-line-soft)]"
              >
                {chip}
              </span>
            ))}
          </div>
          <div
            className="flex h-[47px] items-center gap-[4px] rounded-[9px] border bg-[var(--a-surface)] px-[8px] transition-[border-color,box-shadow] duration-200"
            style={{
              borderColor: typing ? '#ef6427' : 'var(--a-line)',
              boxShadow: typing ? '0 0 0 3px rgba(239,100,39,0.18)' : '0 1px 2px rgba(17,17,15,0.035)',
            }}
          >
            <span className="grid size-[28px] place-items-center">
              <Icon icon={Paperclip} color="var(--a-t3)" />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px]">
              {typing ? (
                <>
                  <span className="text-[var(--a-t1)]">{typing}</span>
                  <span className="caret ml-px inline-block h-[15px] w-[1.5px] translate-y-[3px] bg-[var(--a-t1)]" />
                </>
              ) : (
                <span className="text-[var(--a-t3)]">Message FramePilot…</span>
              )}
            </span>
            <span
              className="grid size-[28px] place-items-center rounded-[8px] transition-colors duration-200"
              style={{ background: typing ? 'var(--a-accent)' : 'var(--a-line)' }}
            >
              <Icon icon={Send} color={typing ? 'var(--a-accent-ink)' : 'var(--a-t3)'} />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function EmptyState() {
  return (
    <div className="mb-[150px] flex flex-col items-center px-[20px] text-center">
      <span className="grid size-[40px] place-items-center rounded-[8px] bg-[var(--a-badge)]">
        <Icon icon={Sparkles} size={18} color="var(--a-badge-ink)" />
      </span>
      <p className="mt-[11px] text-[11.5px] font-semibold text-[var(--a-t3)]">Edit your video with AI</p>
      <p className="mt-[7px] max-w-[250px] text-[11.5px] leading-[1.55] text-[var(--a-t3)]">
        Describe a change. FramePilot makes it on your timeline, and one undo takes it back.
      </p>
      <div className="mt-[18px] flex w-[288px] flex-col gap-[7px]">
        {EMPTY_PROMPTS.map((prompt) => (
          <span
            key={prompt}
            className="flex h-[38px] items-center rounded-[6px] border border-[var(--a-line)] bg-[var(--a-ai)] px-[11px] text-[13px] text-[var(--a-t2)]"
          >
            {prompt}
          </span>
        ))}
      </div>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  const sentence = text.charAt(0).toUpperCase() + text.slice(1);
  return (
    <div className="rounded-[8px] border border-[var(--a-line-soft)] bg-[var(--a-surface)] px-[12px] py-[8px] text-[13px] leading-[1.5]">
      {sentence}
    </div>
  );
}

function ContextRing({ busy }: { busy: boolean }) {
  return (
    <motion.svg
      viewBox="0 0 20 20"
      className="size-[20px]"
      animate={busy ? { rotate: 360 } : { rotate: 0 }}
      transition={busy ? { duration: 0.9, ease: 'linear', repeat: Infinity } : { duration: 0 }}
    >
      <circle cx="10" cy="10" r="8" fill="none" stroke="var(--a-line)" strokeWidth="2" />
      <circle
        cx="10"
        cy="10"
        r="8"
        fill="none"
        stroke={busy ? 'var(--a-tool)' : 'var(--a-t3)'}
        strokeWidth="2"
        strokeDasharray={busy ? '14 50' : '6 50'}
        strokeLinecap="round"
        transform="rotate(-90 10 10)"
      />
    </motion.svg>
  );
}

function PlanDock({ run }: { run: Run }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6, transition: { duration: 0.15 } }}
      transition={{ duration: 0.22 }}
      className="mx-[10px] mt-[8px] shrink-0 rounded-[14px] bg-[var(--a-surface)] px-[12px] pb-[8px] pt-[8px] shadow-[0_0_0_1px_var(--a-line-soft),0_8px_20px_-12px_rgba(0,0,0,0.3)]"
    >
      <div className="flex h-[24px] items-center">
        <span className="text-[12.5px] font-semibold">Plan</span>
        <span className="ml-auto mr-[8px] font-[family-name:var(--a-mono)] text-[10.5px] tabular-nums text-[var(--a-t3)]">
          {run.steps} / {run.prompt.plan.length}
        </span>
        <Icon icon={ChevronDown} color="var(--a-t3)" />
      </div>
      <ul className="mt-[2px]">
        {run.prompt.plan.map((step, index) => {
          const done = index < run.steps;
          const current = index === run.steps;
          return (
            <li key={step} className="flex h-[30px] items-center gap-[8px] rounded-[7px] px-[6px]">
              <span className="grid w-[16px] place-items-center">
                {done ? (
                  <Icon icon={Check} size={14} color="var(--a-ok)" />
                ) : current ? (
                  <motion.span
                    className="block size-[11px] rounded-full border-[1.5px] border-[var(--a-line)] border-t-[var(--a-tool)]"
                    animate={{ rotate: 360 }}
                    transition={{ duration: 0.7, ease: 'linear', repeat: Infinity }}
                  />
                ) : (
                  <span className="h-[1.5px] w-[10px] bg-[var(--a-t3)]" />
                )}
              </span>
              <span className={`text-[12px] ${current ? 'text-[var(--a-t1)]' : 'text-[var(--a-t3)]'}`}>{step}</span>
            </li>
          );
        })}
      </ul>
    </motion.div>
  );
}

function ActiveRun({ run }: { run: Run }) {
  const done = run.phase === 'done';
  return (
    <motion.div
      key={run.prompt.id}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-[10px]"
    >
      <UserBubble text={run.prompt.text} />
      {!done && (
        <p className="flex items-center gap-[8px] px-[2px] text-[13px] text-[var(--a-t3)]">
          <motion.span
            className="block size-[11px] rounded-full border-[1.5px] border-[var(--a-line)] border-t-[var(--a-tool)]"
            animate={{ rotate: 360 }}
            transition={{ duration: 0.7, ease: 'linear', repeat: Infinity }}
          />
          Working on it…
        </p>
      )}
      {done && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.25 }}>
          <p className="px-[2px] text-[13px] leading-[1.6]">
            <strong className="font-semibold">Applied {plural(run.prompt.ops.length, 'edit')}</strong> in 1 step. On your
            timeline now; each one can be undone.
          </p>
          <ul className="mt-[8px] list-disc space-y-[4px] pl-[22px] text-[13px] leading-[1.5]">
            {run.prompt.ops.map((op) => (
              <li key={op}>{op}</li>
            ))}
          </ul>
          <div className="mt-[12px] border-t border-[var(--a-line-soft)] pt-[8px]">
            <div className="flex items-center justify-between px-[2px]">
              <span className="font-[family-name:var(--a-mono)] text-[10.5px] text-[var(--a-t3)]">
                Made {plural(run.prompt.ops.length, 'edit')}
              </span>
              <span className="text-[12px] text-[var(--a-t3)]">Brewed for 2s</span>
              <span className="font-[family-name:var(--a-mono)] text-[10.5px] text-[var(--a-t3)]">{run.prompt.change}</span>
            </div>
            <div className="mt-[6px] flex justify-end gap-[8px]">
              <span className="rounded-[8px] px-[10px] py-[5px] text-[13px] text-[var(--a-t2)]">Show on timeline</span>
              <span className="rounded-[8px] px-[10px] py-[5px] text-[13px] text-[var(--a-t2)]">Undo run</span>
            </div>
          </div>
        </motion.div>
      )}
    </motion.div>
  );
}
