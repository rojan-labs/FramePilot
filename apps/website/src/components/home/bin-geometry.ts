/**
 * Where everything in the bin scene sits for a given stage width, and the
 * launch velocity that lands a tile in the bin. Pure, so both are unit-tested.
 */

export interface Point {
  x: number;
  y: number;
}

export interface BinGeometry {
  width: number;
  height: number;
  compact: boolean;
  /** Edge length of a thrown tile. */
  tile: number;
  /** Edge length of the FramePilot tile that stays on the bench. */
  keep: number;
  keepX: number;
  floorY: number;
  binX: number;
  mouthY: number;
  mouthW: number;
  baseW: number;
  rimRy: number;
  /** Centre of each tile's place on the shelf. */
  slots: Point[];
}

const COMPACT_BELOW = 720;

export function binGeometry(width: number, count: number): BinGeometry {
  const compact = width < COMPACT_BELOW;
  const height = compact ? 440 : 470;
  const floorY = height - 26;
  const gap = compact ? 7 : 16;
  // On a phone the shelf has to fit the whole row, so the tile is derived from the width.
  const tile = compact ? Math.min(46, Math.floor((width - gap * (count - 1)) / count)) : 64;
  const keep = compact ? 64 : 92;
  const mouthW = compact ? Math.max(138, tile * 3.3) : 240;
  const baseW = mouthW * 0.76;
  const binH = compact ? 176 : 226;
  const binX = compact ? width - mouthW / 2 - 12 : width - mouthW / 2 - 70;
  const shelfY = compact ? 66 : 84;

  return {
    width,
    height,
    compact,
    tile,
    keep,
    keepX: keep / 2 + (compact ? 6 : 24),
    floorY,
    binX,
    mouthY: floorY - binH,
    mouthW,
    baseW,
    rimRy: compact ? 9 : 13,
    slots: Array.from({ length: count }, (_, index) => ({
      x: tile / 2 + index * (tile + gap),
      y: shelfY - tile / 2,
    })),
  };
}

/**
 * The per-step velocity that carries a body from `from` to `to` in `steps`
 * simulation steps.
 *
 * Matter integrates `v = v * (1 - drag) + gravity` each step, so the distance
 * covered is a geometric series rather than the textbook parabola. Solving that
 * series for the launch velocity is what makes a throw from the far end of the
 * shelf land in the same place as one from beside the bin.
 */
export function throwVelocity(
  from: Point,
  to: Point,
  steps: number,
  { gravity, drag }: { gravity: number; drag: number },
): Point {
  const keepRatio = 1 - drag;
  if (drag <= 0) {
    return {
      x: (to.x - from.x) / steps,
      y: (to.y - from.y) / steps - (gravity * (steps + 1)) / 2,
    };
  }
  // Sum of keepRatio^1 .. keepRatio^steps: how far one unit of launch velocity travels.
  const reach = (keepRatio * (1 - keepRatio ** steps)) / drag;
  // How far gravity alone drags the body down over the same steps.
  const fall = (gravity / drag) * (steps - reach);
  return {
    x: (to.x - from.x) / reach,
    y: (to.y - from.y - fall) / reach,
  };
}

/** Steps the same integration forward. Used by the test, and to reason about arcs. */
export function simulateThrow(
  from: Point,
  velocity: Point,
  steps: number,
  { gravity, drag }: { gravity: number; drag: number },
): Point {
  let { x, y } = from;
  let vx = velocity.x;
  let vy = velocity.y;
  for (let step = 0; step < steps; step += 1) {
    vx *= 1 - drag;
    vy = vy * (1 - drag) + gravity;
    x += vx;
    y += vy;
  }
  return { x, y };
}
