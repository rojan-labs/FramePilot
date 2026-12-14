'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useInView, useReducedMotion } from 'framer-motion';
import type Matter from 'matter-js';
import { Arrow, Note, Tick } from '@/components/hand/Marks';
import { LogoMark } from '@/components/Logo';
import { binGeometry, throwVelocity, type BinGeometry } from './bin-geometry';
import { COMPETITOR_TOOLS, RETIRED_NAMES, ToolGlyph } from './ToolTiles';

/*
 * The other editors, and where they go.
 *
 * This is a real rigid-body simulation, not a keyframed animation: each tile is
 * thrown from the shelf on a ballistic arc, tumbles, hits the wire and settles
 * on the ones before it. Because it is real, a visitor can reach in, pull one
 * out and throw it themselves. A miss stays on the bench until someone bins it.
 */

const TILE_COUNT = COMPETITOR_TOOLS.length;
const STEP_MS = 1000 / 60;
/** Simulation steps a throw takes from the shelf to the mouth of the bin. */
const FLIGHT_STEPS = 56;
const THROW_GAP_MS = 360;

interface World {
  M: typeof Matter;
  engine: Matter.Engine;
  tiles: Matter.Body[];
}

export function BinScene() {
  const reduce = useReducedMotion();
  const stageRef = useRef<HTMLDivElement>(null);
  const tileRefs = useRef<(HTMLDivElement | null)[]>([]);
  const worldRef = useRef<World | null>(null);
  const playedRef = useRef(false);
  const inView = useInView(stageRef, { amount: 0.5 });
  const near = useInView(stageRef, { margin: '200px 0px' });

  const [width, setWidth] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const [thrown, setThrown] = useState<boolean[]>(() => Array(TILE_COUNT).fill(false));
  const [binned, setBinned] = useState(0);
  /** True once the last throw has had time to land, so the tally is not read mid-flight. */
  const [landed, setLanded] = useState(false);

  useLayoutEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const geo = useMemo(() => (width ? binGeometry(width, TILE_COUNT) : null), [width]);

  const paint = useCallback(() => {
    const world = worldRef.current;
    if (!world || !geo) return;
    world.tiles.forEach((body, index) => {
      const node = tileRefs.current[index];
      if (!node) return;
      node.style.transform = `translate3d(${body.position.x - geo.tile / 2}px, ${body.position.y - geo.tile / 2}px, 0) rotate(${body.angle}rad)`;
    });
  }, [geo]);

  const countBinned = useCallback(() => {
    const world = worldRef.current;
    if (!world || !geo) return;
    const inside = world.tiles.filter(
      (body) =>
        !body.isStatic &&
        Math.abs(body.position.x - geo.binX) < geo.mouthW / 2 &&
        body.position.y > geo.mouthY + geo.tile * 0.2,
    ).length;
    setBinned((current) => (current === inside ? current : inside));
  }, [geo]);

  /* Build the world for this width. A resize rebuilds it. */
  useEffect(() => {
    if (!geo) return;
    let disposed = false;

    void import('matter-js').then(({ default: M }) => {
      if (disposed) return;
      const engine = M.Engine.create({ enableSleeping: true });
      const fixed = { isStatic: true, friction: 0.7, restitution: 0.2 };
      const wall = (x1: number, y1: number, x2: number, y2: number, thickness = 14) =>
        M.Bodies.rectangle((x1 + x2) / 2, (y1 + y2) / 2, Math.hypot(x2 - x1, y2 - y1), thickness, {
          ...fixed,
          angle: Math.atan2(y2 - y1, x2 - x1),
        });

      const halfMouth = geo.mouthW / 2;
      const halfBase = geo.baseW / 2;
      M.Composite.add(engine.world, [
        // Bench, and the edges of the scene.
        M.Bodies.rectangle(geo.width / 2, geo.floorY + 40, geo.width * 3, 80, fixed),
        M.Bodies.rectangle(-40, geo.height / 2 - 400, 80, geo.height + 1600, fixed),
        M.Bodies.rectangle(geo.width + 40, geo.height / 2 - 400, 80, geo.height + 1600, fixed),
        // The bin's two tapered sides. Its floor is the bench.
        wall(geo.binX - halfMouth - 6, geo.mouthY, geo.binX - halfBase - 6, geo.floorY),
        wall(geo.binX + halfMouth + 6, geo.mouthY, geo.binX + halfBase + 6, geo.floorY),
        // The one that stays.
        M.Bodies.rectangle(geo.keepX, geo.floorY - geo.keep / 2, geo.keep, geo.keep, {
          ...fixed,
          chamfer: { radius: geo.keep * 0.2 },
        }),
      ]);

      const settled = playedRef.current || Boolean(reduce);
      const tiles = geo.slots.map((slot, index) => {
        const body = M.Bodies.rectangle(slot.x, slot.y, geo.tile, geo.tile, {
          chamfer: { radius: geo.tile * 0.2 },
          restitution: 0.3,
          friction: 0.55,
          frictionAir: 0.003,
          density: 0.0016,
        });
        if (settled) {
          // Already thrown once (or motion is off): start them above the bin.
          M.Body.setPosition(body, {
            x: geo.binX + ((index % 3) - 1) * geo.tile * 0.5,
            y: geo.mouthY - geo.tile - index * geo.tile * 1.15,
          });
          M.Body.setAngle(body, (index - 2.5) * 0.4);
        } else {
          M.Body.setStatic(body, true);
        }
        return body;
      });
      M.Composite.add(engine.world, tiles);

      worldRef.current = { M, engine, tiles };

      if (settled) {
        setThrown(Array(TILE_COUNT).fill(true));
        setLanded(true);
        // With motion off there is no fall to watch: settle it before the first paint.
        if (reduce) for (let step = 0; step < 600; step += 1) M.Engine.update(engine, STEP_MS);
      }
      paint();
      countBinned();
      setReady(true);
    });

    return () => {
      disposed = true;
      const world = worldRef.current;
      if (world) {
        world.M.Composite.clear(world.engine.world, false);
        world.M.Engine.clear(world.engine);
      }
      worldRef.current = null;
      setReady(false);
    };
  }, [geo, reduce, paint, countBinned]);

  /* Run the simulation only while the scene is near the viewport. */
  useEffect(() => {
    if (!ready || !near || reduce) return;
    let frame = 0;
    let last = performance.now();
    let carried = 0;
    let ticks = 0;

    const loop = (now: number) => {
      const world = worldRef.current;
      if (!world) return;
      carried = Math.min(carried + (now - last), STEP_MS * 3);
      last = now;
      while (carried >= STEP_MS) {
        world.M.Engine.update(world.engine, STEP_MS);
        carried -= STEP_MS;
      }
      paint();
      ticks += 1;
      if (ticks % 12 === 0) countBinned();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [ready, near, reduce, paint, countBinned]);

  const release = useCallback((index: number) => {
    const world = worldRef.current;
    if (!world) return null;
    const body = world.tiles[index];
    if (body.isStatic) world.M.Body.setStatic(body, false);
    world.M.Sleeping.set(body, false);
    setThrown((current) => (current[index] ? current : current.map((value, i) => (i === index ? true : value))));
    return body;
  }, []);

  /* The throw: one tile at a time, each on its own arc into the bin. */
  useEffect(() => {
    if (!ready || !inView || reduce || playedRef.current || !geo) return;
    playedRef.current = true;

    const timers = geo.slots.map((slot, index) =>
      window.setTimeout(
        () => {
          const world = worldRef.current;
          if (!world || !world.tiles[index].isStatic) return;
          const body = release(index);
          if (!body) return;
          // Aim a little off-centre each time so they do not stack like coins.
          const aimX = geo.binX + ((index % 3) - 1) * geo.mouthW * 0.14;
          const velocity = throwVelocity(slot, { x: aimX, y: geo.mouthY - geo.tile * 0.4 }, FLIGHT_STEPS, {
            gravity: world.engine.gravity.y * world.engine.gravity.scale * STEP_MS * STEP_MS,
            drag: body.frictionAir,
          });
          world.M.Body.setVelocity(body, velocity);
          world.M.Body.setAngularVelocity(body, (index % 2 === 0 ? 1 : -1) * (0.09 + index * 0.012));
        },
        // Nearest the bin goes first, so nothing is thrown through a neighbour.
        500 + (TILE_COUNT - 1 - index) * THROW_GAP_MS,
      ),
    );
    timers.push(window.setTimeout(() => setLanded(true), 500 + TILE_COUNT * THROW_GAP_MS + 2400));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [ready, inView, reduce, geo, release]);

  /* Reach in. A spring ties the tile to the pointer; letting go is the throw. */
  const drag = useRef<{ id: number; index: number; constraint: Matter.Constraint } | null>(null);

  const pointerAt = (event: React.PointerEvent) => {
    const rect = stageRef.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const onPointerDown = (index: number) => (event: React.PointerEvent<HTMLDivElement>) => {
    const world = worldRef.current;
    if (!world || reduce || drag.current) return;
    const body = release(index);
    if (!body) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointerAt(event);
    const constraint = world.M.Constraint.create({
      pointA: point,
      bodyB: body,
      pointB: { x: point.x - body.position.x, y: point.y - body.position.y },
      length: 0,
      stiffness: 0.16,
      damping: 0.12,
    });
    world.M.Composite.add(world.engine.world, constraint);
    drag.current = { id: event.pointerId, index, constraint };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const world = worldRef.current;
    const active = drag.current;
    if (!world || !active || active.id !== event.pointerId) return;
    active.constraint.pointA = pointerAt(event);
    world.M.Sleeping.set(world.tiles[active.index], false);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const world = worldRef.current;
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    if (world) world.M.Composite.remove(world.engine.world, active.constraint);
    drag.current = null;
  };

  const allThrown = thrown.every(Boolean);
  const done = binned === TILE_COUNT;

  return (
    <div
      ref={stageRef}
      role="img"
      aria-label={`${RETIRED_NAMES.join(', ')}: thrown in the bin. FramePilot stays.`}
      className="relative select-none"
      style={{ height: geo?.height ?? 480 }}
    >
      {geo && (
        <>
          <Bench geo={geo} />
          <BinBack geo={geo} />

          {/* The shelf they start on, and the gaps they leave. */}
          {geo.slots.map((slot, index) => (
            <span
              key={COMPETITOR_TOOLS[index].id}
              aria-hidden
              className="absolute rounded-[22%] border-[1.5px] border-dashed border-line-strong transition-opacity duration-500"
              style={{
                left: slot.x - geo.tile / 2,
                top: slot.y - geo.tile / 2,
                width: geo.tile,
                height: geo.tile,
                opacity: thrown[index] ? 1 : 0,
              }}
            />
          ))}
          <Shelf geo={geo} />

          {/* The one that stays. */}
          <div
            aria-hidden
            className="absolute"
            style={{ left: geo.keepX - geo.keep / 2, top: geo.floorY - geo.keep, width: geo.keep, height: geo.keep }}
          >
            <LogoMark size={geo.keep} className="shadow-[var(--shadow-object)]" />
            <div className="absolute bottom-full left-1/2 mb-3 -translate-x-1/2 sm:left-full sm:ml-1 sm:translate-x-0" style={{ opacity: allThrown ? 1 : 0, transition: 'opacity 500ms 600ms' }}>
              <Note className={geo.compact ? 'text-[22px]' : 'text-[28px]'} rotate={-5}>
                keep this one
              </Note>
            </div>
          </div>

          {COMPETITOR_TOOLS.map((tool, index) => (
            <div
              key={tool.id}
              ref={(node) => {
                tileRefs.current[index] = node;
              }}
              aria-hidden
              onPointerDown={onPointerDown(index)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              className="absolute left-0 top-0 cursor-grab touch-none will-change-transform active:cursor-grabbing"
              style={{
                width: geo.tile,
                height: geo.tile,
                transform: `translate3d(${geo.slots[index].x - geo.tile / 2}px, ${geo.slots[index].y - geo.tile / 2}px, 0)`,
                filter: 'drop-shadow(0 6px 8px rgba(0,0,0,0.28))',
              }}
            >
              <ToolGlyph tile={tool} size="100%" />
            </div>
          ))}

          <BinFront geo={geo} />

          {/* The tally. */}
          <div
            aria-hidden
            className="absolute text-right"
            style={{ right: geo.width - geo.binX + geo.mouthW / 2 + 22, top: geo.mouthY + 4 }}
          >
            {done ? (
              <span className="relative inline-block">
                <Note className={geo.compact ? 'text-[24px]' : 'text-[32px]'} rotate={-4}>
                  all six. bye.
                </Note>
                <Tick eager className="absolute -right-9 -top-2 size-8" />
              </span>
            ) : (
              landed && (
                <>
                  <Note className={geo.compact ? 'text-[24px]' : 'text-[32px]'} rotate={-4}>
                    {binned} of {TILE_COUNT} in
                  </Note>
                  {!reduce && (
                    <span className="mt-1 block">
                      <Note className={geo.compact ? 'text-[17px]' : 'text-[21px]'} rotate={-2} style={{ opacity: 0.8 }}>
                        throw the rest yourself
                      </Note>
                    </span>
                  )}
                </>
              )
            )}
          </div>

          {!reduce && !geo.compact && (
            <div
              aria-hidden
              className="absolute transition-opacity duration-700"
              style={{ left: geo.binX - geo.mouthW / 2 - 236, top: geo.floorY - 58, opacity: done ? 1 : 0 }}
            >
              <Note className="text-[21px]" rotate={-3}>
                (you can pull them out)
              </Note>
            </div>
          )}

          {!allThrown && !reduce && (
            <div aria-hidden className="absolute" style={{ left: geo.slots[TILE_COUNT - 1].x + geo.tile * 0.7, top: geo.slots[0].y - 12 }}>
              <Arrow className="h-[58px] w-[78px]" style={{ transform: 'rotate(8deg)' }} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Drawings                                                             */
/* ------------------------------------------------------------------ */

const WIRE = {
  fill: 'none',
  stroke: 'var(--bin-wire)',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function Bench({ geo }: { geo: BinGeometry }) {
  const y = geo.floorY + 1;
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible" style={{ filter: 'url(#wax)' }}>
      <path
        d={`M -20 ${y} C ${geo.width * 0.25} ${y - 2.5}, ${geo.width * 0.6} ${y + 2.5}, ${geo.width + 20} ${y - 1}`}
        {...WIRE}
        strokeWidth="2.4"
        opacity="0.85"
      />
    </svg>
  );
}

function Shelf({ geo }: { geo: BinGeometry }) {
  const first = geo.slots[0];
  const last = geo.slots[geo.slots.length - 1];
  const y = first.y + geo.tile / 2 + 3;
  const x1 = first.x - geo.tile / 2 - 14;
  const x2 = last.x + geo.tile / 2 + 14;
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible" style={{ filter: 'url(#wax)' }}>
      <path d={`M ${x1} ${y} C ${x1 + (x2 - x1) * 0.3} ${y + 2}, ${x1 + (x2 - x1) * 0.7} ${y - 2}, ${x2} ${y + 1}`} {...WIRE} strokeWidth="2.4" />
      {/* Brackets */}
      <path d={`M ${x1 + 18} ${y + 2} l 0 16 l 14 -15`} {...WIRE} strokeWidth="2" opacity="0.7" />
      <path d={`M ${x2 - 18} ${y + 2} l 0 16 l -14 -15`} {...WIRE} strokeWidth="2" opacity="0.7" />
    </svg>
  );
}

/** Outline of the bin's body, shared by the back and the front drawing. */
function binPath(geo: BinGeometry): string {
  const hm = geo.mouthW / 2;
  const hb = geo.baseW / 2;
  const base = geo.floorY - 3;
  return `M ${geo.binX - hm} ${geo.mouthY} L ${geo.binX - hb} ${base - 6} Q ${geo.binX} ${base + 8} ${geo.binX + hb} ${base - 6} L ${geo.binX + hm} ${geo.mouthY}`;
}

/** Behind the tiles: the inside of the bin and the far half of the rim. */
function BinBack({ geo }: { geo: BinGeometry }) {
  const hm = geo.mouthW / 2;
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <ellipse cx={geo.binX} cy={geo.floorY + 2} rx={geo.baseW * 0.62} ry="7" fill="rgba(0,0,0,0.16)" />
      <path d={`${binPath(geo)} A ${hm} ${geo.rimRy} 0 0 0 ${geo.binX - hm} ${geo.mouthY} Z`} fill="var(--color-fg)" opacity="0.07" />
      <path
        d={`M ${geo.binX - hm} ${geo.mouthY} A ${hm} ${geo.rimRy} 0 0 1 ${geo.binX + hm} ${geo.mouthY}`}
        {...WIRE}
        strokeWidth="2.6"
        opacity="0.55"
        style={{ filter: 'url(#wax)' }}
      />
    </svg>
  );
}

/** In front of the tiles: the wire mesh you see them through, and the near rim. */
function BinFront({ geo }: { geo: BinGeometry }) {
  const hm = geo.mouthW / 2;
  const clip = `bin-clip-${Math.round(geo.width)}`;
  const top = geo.mouthY;
  const span = geo.floorY - top + geo.mouthW;
  const lines = [];
  for (let x = geo.binX - hm - span; x < geo.binX + hm + span; x += geo.compact ? 13 : 16) {
    lines.push(
      <path key={`a${x}`} d={`M ${x} ${top} l ${span} ${span}`} />,
      <path key={`b${x}`} d={`M ${x} ${top} l ${-span} ${span}`} />,
    );
  }

  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <defs>
        <clipPath id={clip}>
          <path d={`${binPath(geo)} A ${hm} ${geo.rimRy} 0 0 1 ${geo.binX - hm} ${geo.mouthY} Z`} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`} {...WIRE} strokeWidth="1.1" opacity="0.36">
        {lines}
      </g>
      <g style={{ filter: 'url(#wax)' }}>
        <path d={binPath(geo)} {...WIRE} strokeWidth="2.8" />
        <path
          d={`M ${geo.binX - hm} ${geo.mouthY} A ${hm} ${geo.rimRy} 0 0 0 ${geo.binX + hm} ${geo.mouthY}`}
          {...WIRE}
          strokeWidth="4.4"
        />
        <path
          d={`M ${geo.binX - geo.baseW / 2 - 3} ${geo.floorY - 34} Q ${geo.binX} ${geo.floorY - 20} ${geo.binX + geo.baseW / 2 + 3} ${geo.floorY - 34}`}
          {...WIRE}
          strokeWidth="2"
          opacity="0.7"
        />
      </g>
    </svg>
  );
}
