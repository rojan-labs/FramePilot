/**
 * The URL of a file served from `public/`.
 *
 * The installed app loads `index.html` from disk, where a path that starts with `/` points at
 * the root of the drive and finds nothing. Vite rewrites such paths in HTML and CSS, but not
 * inside script strings, so every script-side reference goes through here.
 *
 * @param path - The file's path inside `public/`, without a leading slash.
 * @returns A URL that resolves both on the dev server and from disk.
 */
export function publicAsset(path: string): string {
  return `${import.meta.env.BASE_URL}${path}`;
}

/** The brand mark shown in the top bar, the home screen and the empty AI panel. */
export const LOGO_URL = publicAsset('logo.png');
