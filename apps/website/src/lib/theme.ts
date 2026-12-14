/**
 * Theme selection. The pure part lives here so the rules can be unit-tested;
 * the toggle component owns the DOM.
 */

export type Theme = 'light' | 'dark';

export const THEME_KEY = 'fp:theme';

/** A stored choice wins. With none, the system preference decides. */
export function resolveTheme(stored: string | null | undefined, prefersDark: boolean): Theme {
  if (stored === 'light' || stored === 'dark') return stored;
  return prefersDark ? 'dark' : 'light';
}

export function nextTheme(current: Theme): Theme {
  return current === 'dark' ? 'light' : 'dark';
}

/**
 * Inline <head> script. Runs before first paint so the page never flashes the
 * wrong theme. Storage can throw in private modes, so every read is guarded.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{
var s=null;try{s=localStorage.getItem('${THEME_KEY}');}catch(e){}
var d=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.dataset.theme=(s==='light'||s==='dark')?s:(d?'dark':'light');
}catch(e){document.documentElement.dataset.theme='light';}})();`;
