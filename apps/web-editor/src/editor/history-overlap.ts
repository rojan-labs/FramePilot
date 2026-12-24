/**
 * How two edit histories line up.
 *
 * Durable history is a bounded suffix: past its entry or byte cap, a new edit drops one or
 * more of the oldest entries. Neither the length nor the cursor says anything then, so a
 * transition has to be read from which entries the two sides share.
 */

/** How many leading items `previous` and `next` share. */
export function commonPrefixLength<T>(
  previous: readonly T[],
  next: readonly T[],
  same: (left: T, right: T) => boolean,
): number {
  const limit = Math.min(previous.length, next.length);
  let index = 0;
  while (index < limit && same(previous[index]!, next[index]!)) index += 1;
  return index;
}

/**
 * The longest run that both ends `previous` and starts `next`, however many old items the
 * bounded history dropped, so a dropped entry is never mistaken for an undo.
 */
export function suffixPrefixOverlap<T>(
  previous: readonly T[],
  next: readonly T[],
  same: (left: T, right: T) => boolean,
): number {
  for (let length = Math.min(previous.length, next.length); length > 0; length -= 1) {
    const previousStart = previous.length - length;
    let index = 0;
    while (index < length && same(previous[previousStart + index]!, next[index]!)) index += 1;
    if (index === length) return length;
  }
  return 0;
}
