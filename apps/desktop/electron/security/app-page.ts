/** Which page is the app's own: the only one the window may show and the updater may obey. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the editor's page is loaded from. */
export type AppPage =
  | { readonly kind: 'file'; readonly indexPath: string }
  | { readonly kind: 'dev-server'; readonly url: string };

/**
 * Whether `url` is the app's own page. The query and fragment are free to differ.
 *
 * @param url - An address reported by Electron.
 */
export function isAppPage(url: string, page: AppPage): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  if (page.kind === 'dev-server') return parsed.origin === new URL(page.url).origin;
  if (parsed.protocol !== 'file:') return false;
  try {
    // Compared as paths: Chromium and Node escape some characters of a file URL differently, and
    // `relative` ignores letter case on Windows only.
    return path.relative(page.indexPath, fileURLToPath(parsed)) === '';
  } catch {
    return false;
  }
}

interface FrameLike {
  readonly url: string;
}

/** The slice of an IPC event that says who sent it. */
export interface IpcSenderLike {
  readonly senderFrame: FrameLike | null;
  readonly sender: { readonly mainFrame: FrameLike };
}

/** Whether a request came from a window's main frame while it shows the app's own page. */
export function isSentByAppPage(event: IpcSenderLike, page: AppPage): boolean {
  const { senderFrame, sender } = event;
  return (
    senderFrame !== null && senderFrame === sender.mainFrame && isAppPage(senderFrame.url, page)
  );
}

/** The slice of `webContents` the navigation guard needs. */
export interface NavigatingContents {
  on(
    event: 'will-navigate' | 'will-redirect',
    listener: (event: { readonly url: string; preventDefault(): void }) => void,
  ): unknown;
}

/** Keep a window on the app's page, whatever a link, a script or a dropped file asks for. */
export function denyLeavingAppPage(contents: NavigatingContents, page: AppPage): void {
  const guard = (event: { readonly url: string; preventDefault(): void }): void => {
    if (!isAppPage(event.url, page)) event.preventDefault();
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
}
