import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  denyLeavingAppPage,
  isAppPage,
  isSentByAppPage,
  type AppPage,
  type NavigatingContents,
} from './app-page.js';

const indexPath = path.resolve('/Apps/Frame Pilot é.app/app.asar/renderer/index.html');
const packaged: AppPage = { kind: 'file', indexPath };
const development: AppPage = { kind: 'dev-server', url: 'http://localhost:5173' };
const home = pathToFileURL(indexPath).href;

describe('isAppPage', () => {
  it('accepts the packaged page, with or without a query and fragment', () => {
    expect(isAppPage(home, packaged)).toBe(true);
    expect(isAppPage(`${home}?a=1#b`, packaged)).toBe(true);
  });

  it.each([
    pathToFileURL(path.resolve('/tmp/index.html')).href,
    `${home}/../other.html`,
    'file://server/share/index.html',
    'https://example.com/renderer/index.html',
    'http://localhost:5173/',
    'about:blank',
    '',
  ])('refuses %s when packaged', (url) => {
    expect(isAppPage(url, packaged)).toBe(false);
  });

  it('accepts only the dev server in development', () => {
    expect(isAppPage('http://localhost:5173/#x', development)).toBe(true);
    expect(isAppPage('http://localhost:5173.evil.test/', development)).toBe(false);
    expect(isAppPage(home, development)).toBe(false);
  });
});

describe('isSentByAppPage', () => {
  it('takes requests only from the main frame on the app page', () => {
    const mainFrame = { url: home };
    expect(isSentByAppPage({ senderFrame: mainFrame, sender: { mainFrame } }, packaged)).toBe(true);
    expect(isSentByAppPage({ senderFrame: null, sender: { mainFrame } }, packaged)).toBe(false);
    const child = { url: home };
    expect(isSentByAppPage({ senderFrame: child, sender: { mainFrame } }, packaged)).toBe(false);
    const away = { url: 'https://example.com/' };
    expect(isSentByAppPage({ senderFrame: away, sender: { mainFrame: away } }, packaged)).toBe(
      false,
    );
  });
});

describe('denyLeavingAppPage', () => {
  it.each(['will-navigate', 'will-redirect'] as const)('guards %s', (name) => {
    const listeners = new Map<string, Parameters<NavigatingContents['on']>[1]>();
    denyLeavingAppPage({ on: (event, listener) => listeners.set(event, listener) }, packaged);
    const isDenied = (url: string): boolean => {
      const preventDefault = vi.fn();
      listeners.get(name)?.({ url, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    expect(isDenied('https://example.com/')).toBe(true);
    expect(isDenied(home)).toBe(false);
  });
});
