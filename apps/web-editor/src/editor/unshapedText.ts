/**
 * What the Export dialog says about text the export cannot shape (issue #172).
 */
import { describeUnshapedText, type UnshapedExportText } from '@framepilot/editor-core';
import { formatClock } from './captions.js';

/**
 * @param items - A non-empty `unshapedExportText` list, earliest first.
 * @returns The warning, with the time of the first one so the editor can check it.
 */
export function unshapedTextMessage(items: readonly UnshapedExportText[]): string {
  const one = items.length === 1;
  const at = formatClock(items[0]!.start);
  return (
    `${describeUnshapedText(items)}. ${one ? 'It looks' : 'They look'} right in the preview, but ` +
    `the exported video will draw some of ${one ? 'its' : 'their'} letters separated, misplaced ` +
    `or out of order. ${one ? 'It is' : 'The first one is'} at ${at}. You can still export.`
  );
}
