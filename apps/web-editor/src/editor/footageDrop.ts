/**
 * Footage handed to FramePilot before a project exists: dropped on the home screen or picked
 * in the New project dialog. Sorts what can be imported from what cannot, and reads the first
 * picture's size so the dialog can match the project's frame to it.
 */

/** File picker filter, the same kinds the media bin imports. */
export const FOOTAGE_ACCEPT = 'video/*,audio/*,image/*';

const PROJECT_FILE_SUFFIX = '.fp.json';

export interface FootageSelection {
  readonly files: readonly File[];
  /** Why something was left out, in words for the editor. `null` when nothing was. */
  readonly problem: string | null;
}

/** Video containers Chromium gives no MIME type for; the bin and the engine both take them. */
const UNTYPED_VIDEO = /\.(mts|m2ts|mxf|mkv|avi|mov|mp4|m4v|webm)$/i;

const isFootage = (file: File): boolean =>
  /^(video|audio|image)\//.test(file.type) || UNTYPED_VIDEO.test(file.name);

/** True while the pointer carries files from the desktop (not a tile or text). */
export const dragHasFiles = (transfer: DataTransfer | null): boolean =>
  transfer !== null && Array.from(transfer.types).includes('Files');

/** Split picked or dropped files into footage and a sentence about the rest. */
export function selectFootage(all: readonly File[]): FootageSelection {
  const files = all.filter(isFootage);
  const rest = all.filter((file) => !isFootage(file));
  if (rest.length === 0) return { files, problem: null };
  const [first] = rest;
  if (first!.name.endsWith(PROJECT_FILE_SUFFIX)) {
    return { files, problem: `${first!.name} is a project. Use Open to continue it.` };
  }
  const what =
    rest.length === 1 ? `${first!.name} isn't` : `${String(rest.length)} of those files aren't`;
  return { files, problem: `${what} video, audio or a picture. Folders need to be opened first.` };
}

/** Same file picked twice: same name, size and time. */
export const footageKey = (file: File): string =>
  `${file.name}:${String(file.size)}:${String(file.lastModified)}`;

/** `current` plus the files of `added` it does not already hold. */
export function addFootage(current: readonly File[], added: readonly File[]): readonly File[] {
  const seen = new Set(current.map(footageKey));
  return [...current, ...added.filter((file) => !seen.has(footageKey(file)))];
}

/** The first file with a picture: what the dialog shows inside the frame. */
export const firstPicture = (files: readonly File[]): File | undefined =>
  files.find((file) => !file.type.startsWith('audio/'));

/** A project name suggested by the footage: "interview_final.mov" → "interview final". */
export function nameFromFootage(file: File): string {
  return file.name
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[_\s]+/g, ' ')
    .trim();
}
