import { describe, expect, it } from 'vitest';
import type { AppUpdateProgress } from '@framepilot/shared-types';
import {
  formatDownloaded,
  formatLastChecked,
  restartConsequences,
  wholePercent,
} from './appUpdate.js';

const progress = (
  transferredBytes: number,
  totalBytes: number,
  percent = 0,
): AppUpdateProgress => ({
  percent,
  transferredBytes,
  totalBytes,
  bytesPerSecond: 0,
});

describe('update copy', () => {
  it('writes both sizes in one unit, with a decimal only where it says something', () => {
    expect(formatDownloaded(progress(180_200_000, 425_000_000))).toBe('180 of 425 MB');
    expect(formatDownloaded(progress(4_230_000, 9_000_000))).toBe('4.2 of 9 MB');
    expect(formatDownloaded(progress(300_000_000, 1_240_000_000))).toBe('0.3 of 1.2 GB');
    expect(formatDownloaded(progress(12_000_000, 0))).toBe('12 MB');
  });

  it('keeps the percent whole and inside 0 to 100', () => {
    expect(wholePercent(progress(0, 0, 42.6))).toBe(43);
    expect(wholePercent(progress(0, 0, 100.4))).toBe(100);
    // 100 switches every surface to "Checking the download…", so it must mean all of it.
    expect(wholePercent(progress(0, 0, 99.7))).toBe(99);
    expect(wholePercent(progress(0, 0, Number.NaN))).toBe(0);
    expect(wholePercent(null)).toBe(0);
  });

  it('says how long ago the feed answered', () => {
    const minute = 60_000;
    expect(formatLastChecked(0, 20_000)).toBe('Checked just now');
    expect(formatLastChecked(0, minute)).toBe('Checked 1 minute ago');
    expect(formatLastChecked(0, 125 * minute)).toBe('Checked 2 hours ago');
    expect(formatLastChecked(0, 72 * 60 * minute)).toBe('Checked 3 days ago');
    // A clock set back must not read as a check in the future.
    expect(formatLastChecked(minute, 0)).toBe('Checked just now');
  });

  it('names only the work a restart would really stop', () => {
    const base = { projectOpen: true, exportRunning: false, agentRunning: false };
    expect(restartConsequences(base)).toBe('Your project is saved first.');
    expect(restartConsequences({ ...base, exportRunning: true })).toContain(
      'The running export will be stopped.',
    );
    expect(restartConsequences({ ...base, agentRunning: true })).toContain(
      'The running AI edit will be stopped.',
    );
    expect(restartConsequences({ ...base, exportRunning: true, agentRunning: true })).toContain(
      'The running export and AI edit will be stopped.',
    );
    expect(restartConsequences({ ...base, projectOpen: false })).not.toContain('project');
  });
});
