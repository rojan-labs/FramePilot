import { describe, expect, it, vi } from 'vitest';
import { claimSingleInstance, focusWindow } from './single-instance.js';

const appWith = (isPackaged: boolean, isFirst: boolean) => ({
  isPackaged,
  requestSingleInstanceLock: vi.fn(() => isFirst),
  quit: vi.fn(),
});

describe('claimSingleInstance', () => {
  it('lets the first packaged instance start', () => {
    const app = appWith(true, true);
    expect(claimSingleInstance(app)).toBe(true);
    expect(app.quit).not.toHaveBeenCalled();
  });

  it('quits a second packaged instance', () => {
    const app = appWith(true, false);
    expect(claimSingleInstance(app)).toBe(false);
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it('takes no lock in development', () => {
    const app = appWith(false, false);
    expect(claimSingleInstance(app)).toBe(true);
    expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();
  });
});

describe('focusWindow', () => {
  it.each([true, false])('brings the window forward (minimized: %s)', (isMinimized) => {
    const window = {
      isMinimized: () => isMinimized,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    };
    focusWindow(window);
    expect(window.restore).toHaveBeenCalledTimes(isMinimized ? 1 : 0);
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
  });
});
