'use client';

import { useEffect, useState } from 'react';
import type { Theme } from './theme';

function readTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/**
 * The theme the site is showing, from `data-theme` on <html>, kept live as the toggle flips it.
 * Effects that take a theme prop need this rather than `prefers-color-scheme`, because a stored
 * choice overrides the OS (see THEME_BOOT_SCRIPT).
 */
export function useSiteTheme(): Theme {
  const [theme, setTheme] = useState<Theme>('light');
  useEffect(() => {
    setTheme(readTheme());
    const observer = new MutationObserver(() => setTheme(readTheme()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}
