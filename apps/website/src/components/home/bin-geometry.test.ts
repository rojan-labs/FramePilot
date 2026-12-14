import { describe, expect, it } from 'vitest';
import { binGeometry, simulateThrow, throwVelocity } from './bin-geometry';

const PHYSICS = { gravity: 0.2778, drag: 0.003 };

describe('throwVelocity', () => {
  it('lands on the target under gravity and drag', () => {
    const from = { x: 32, y: 52 };
    const to = { x: 900, y: 190 };
    const velocity = throwVelocity(from, to, 56, PHYSICS);
    const landed = simulateThrow(from, velocity, 56, PHYSICS);
    expect(landed.x).toBeCloseTo(to.x, 3);
    expect(landed.y).toBeCloseTo(to.y, 3);
  });

  it('throws upward first, so the tile arcs instead of sliding', () => {
    const velocity = throwVelocity({ x: 0, y: 50 }, { x: 600, y: 200 }, 56, PHYSICS);
    expect(velocity.y).toBeLessThan(0);
  });

  it('handles a drag-free world', () => {
    const physics = { gravity: 0.2778, drag: 0 };
    const velocity = throwVelocity({ x: 0, y: 0 }, { x: 300, y: 100 }, 40, physics);
    const landed = simulateThrow({ x: 0, y: 0 }, velocity, 40, physics);
    expect(landed.x).toBeCloseTo(300, 3);
    expect(landed.y).toBeCloseTo(100, 3);
  });
});

describe('binGeometry', () => {
  it.each([320, 390, 719, 720, 1100, 1180])('keeps the shelf and the bin inside a %ipx stage', (width) => {
    const geo = binGeometry(width, 6);
    const lastSlot = geo.slots[geo.slots.length - 1];
    expect(geo.slots[0].x - geo.tile / 2).toBeGreaterThanOrEqual(0);
    expect(lastSlot.x + geo.tile / 2).toBeLessThanOrEqual(width);
    expect(geo.binX + geo.mouthW / 2).toBeLessThanOrEqual(width);
    expect(geo.binX - geo.mouthW / 2).toBeGreaterThan(geo.keepX + geo.keep / 2);
  });

  it('makes a bin wide enough to take a tile with room to spare', () => {
    for (const width of [320, 1100]) {
      const geo = binGeometry(width, 6);
      expect(geo.baseW).toBeGreaterThan(geo.tile * 1.8);
    }
  });
});
