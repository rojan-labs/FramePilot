import { describe, expect, it } from 'vitest';
import {
  aspectLabel,
  fpsLabel,
  groupByDay,
  frameBox,
  matchesQuery,
  relativeDay,
  relativeMoment,
} from './homeProjectFormat.js';

describe('aspectLabel', () => {
  it('names the ratios editors say out loud', () => {
    expect(aspectLabel(1920, 1080)).toBe('16:9');
    expect(aspectLabel(1080, 1920)).toBe('9:16');
    expect(aspectLabel(1080, 1080)).toBe('1:1');
    expect(aspectLabel(1080, 1350)).toBe('4:5');
    expect(aspectLabel(4096, 2160)).toBe('1.9:1');
    expect(aspectLabel(1998, 1080)).toBe('1.85:1');
    expect(aspectLabel(1920, 804)).toBe('2.39:1');
  });

  it('reduces small exact ratios and falls back to a decimal for odd ones', () => {
    expect(aspectLabel(1500, 1000)).toBe('3:2');
    expect(aspectLabel(1366, 768)).toBe('16:9');
    expect(aspectLabel(1000, 777)).toBe('1.29:1');
    expect(aspectLabel(777, 1000)).toBe('1:1.29');
  });

  it('is null for a degenerate frame', () => {
    expect(aspectLabel(0, 1080)).toBeNull();
    expect(aspectLabel(1920, Number.NaN)).toBeNull();
  });
});

describe('fpsLabel', () => {
  it('keeps broadcast rates exact and whole rates clean', () => {
    expect(fpsLabel(30)).toBe('30 fps');
    expect(fpsLabel(29.97)).toBe('29.97 fps');
    expect(fpsLabel(23.976)).toBe('23.976 fps');
  });
});

describe('relativeDay / relativeMoment', () => {
  const now = new Date(2026, 9, 4, 0, 10).getTime();

  it('counts calendar days, not 24-hour windows', () => {
    expect(relativeDay(new Date(2026, 9, 4, 0, 1).getTime(), now)).toBe('Today');
    expect(relativeDay(new Date(2026, 9, 3, 23, 50).getTime(), now)).toBe('Yesterday');
    expect(relativeDay(new Date(2026, 9, 1, 12).getTime(), now)).toBe('3 days ago');
  });

  it('shows a date past a week, with the year only when it differs', () => {
    expect(relativeDay(new Date(2026, 2, 5).getTime(), now)).toMatch(/Mar\w* 5|5 Mar/);
    expect(relativeDay(new Date(2025, 2, 5).getTime(), now)).toMatch(/2025/);
  });

  it('gives the featured tile a time of day for recent work', () => {
    expect(relativeMoment(new Date(2026, 9, 4, 0, 5).getTime(), now)).toMatch(/^today at /);
    expect(relativeMoment(new Date(2026, 9, 3, 9, 5).getTime(), now)).toMatch(/^yesterday at /);
    expect(relativeMoment(new Date(2026, 8, 1).getTime(), now)).toMatch(/^on /);
  });
});

describe('frameBox', () => {
  it('fills a 16:9 monitor with a 16:9 frame', () => {
    expect(frameBox({ width: 1920, height: 1080 })).toEqual({ widthPct: 100, heightPct: 100 });
  });

  it('pillarboxes a vertical frame and letterboxes a scope frame', () => {
    const vertical = frameBox({ width: 1080, height: 1920 });
    expect(vertical.heightPct).toBe(100);
    expect(vertical.widthPct).toBeCloseTo(31.64, 1);
    const scope = frameBox({ width: 2390, height: 1000 });
    expect(scope.widthPct).toBe(100);
    expect(scope.heightPct).toBeCloseTo(74.4, 1);
  });
});

describe('matchesQuery', () => {
  it('matches every word in any order, ignoring case and accents', () => {
    expect(matchesQuery('Moon Watch Jeb Stefan', 'jeb moon')).toBe(true);
    expect(matchesQuery('Jatrā', 'jatra')).toBe(true);
    expect(matchesQuery('X-59 first flight', 'flight 60')).toBe(false);
    expect(matchesQuery('Anything', '   ')).toBe(true);
  });
});

describe('groupByDay', () => {
  const now = new Date(2026, 9, 4, 21, 0).getTime();
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).getTime();

  it('orders groups newest first and items newest first, leaving empty groups out', () => {
    const groups = groupByDay(
      [
        { name: 'old', date: at(2026, 6, 1) },
        { name: 'morning', date: at(2026, 9, 4, 8) },
        { name: 'evening', date: at(2026, 9, 4, 20) },
        { name: 'friday', date: at(2026, 9, 1) },
        { name: 'undated', date: 0 },
      ],
      now,
    );
    expect(groups.map((group) => group.label)).toEqual(['This week', 'Earlier']);
    expect(groups[0]!.items.map((item) => item.name)).toEqual(['evening', 'morning', 'friday']);
    expect(groups[1]!.items.map((item) => item.name)).toEqual(['old', 'undated']);
  });

  it('keeps the past month apart from older work', () => {
    const groups = groupByDay([{ date: at(2026, 8, 20) }, { date: at(2026, 7, 1) }], now);
    expect(groups.map((group) => group.label)).toEqual(['This month', 'Earlier']);
  });
});
