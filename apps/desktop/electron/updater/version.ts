/** Release version checks for the updater. */

const RELEASE_VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/u;

/**
 * True for a plain release version. A version from the feed ends up in a file name and an
 * address, so nothing else is let through.
 */
export function isReleaseVersion(version: string): boolean {
  return RELEASE_VERSION.test(version);
}

/** SemVer order of two pre-release tags; an absent tag (a final release) sorts last. */
function comparePrerelease(left: string | undefined, right: string | undefined): number {
  if (left === right) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  const leftParts = left.split('.');
  const rightParts = right.split('.');
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    if (a === b) continue;
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aIsNumber = /^\d+$/u.test(a);
    const bIsNumber = /^\d+$/u.test(b);
    if (aIsNumber && bIsNumber) return Number(a) - Number(b);
    if (aIsNumber !== bIsNumber) return aIsNumber ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * Whether `candidate` is a newer release than `current`.
 *
 * @returns False for an older or equal version, and for anything that is not a version.
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const left = RELEASE_VERSION.exec(candidate);
  const right = RELEASE_VERSION.exec(current);
  if (left === null || right === null) return false;
  for (const part of [1, 2, 3]) {
    const difference = Number(left[part]) - Number(right[part]);
    if (difference !== 0) return difference > 0;
  }
  return comparePrerelease(left[4], right[4]) > 0;
}
