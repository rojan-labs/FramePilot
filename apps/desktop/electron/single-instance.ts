/**
 * One packaged FramePilot at a time. A second one would sweep up the first one's engine as an
 * orphan and could replace the app under it during an update.
 */

/** The slice of Electron's `app` the lock needs. */
export interface SingleInstanceApp {
  readonly isPackaged: boolean;
  requestSingleInstanceLock(): boolean;
  quit(): void;
}

/**
 * Take the lock, or quit because another instance holds it. Development builds take none: they run
 * beside each other and beside headless runs.
 *
 * @returns Whether this process may go on starting.
 */
export function claimSingleInstance(app: SingleInstanceApp): boolean {
  if (!app.isPackaged || app.requestSingleInstanceLock()) return true;
  app.quit();
  return false;
}

/** The slice of a window needed to bring it forward. */
export interface FocusableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/** Bring the editor window to the front. */
export function focusWindow(window: FocusableWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
