/**
 * The words inside a text overlay's box: its text as one block, or a LOCKUP's lines, each in its
 * own face, size, colour and chip (`typography.lines`, `textOverlayLineBlocks`).
 *
 * Every surface that draws a text overlay's words in the DOM renders them through this, so a
 * lockup looks the same on the browser monitor, in the on-canvas editor, on the Text panel's
 * tiles and as the desktop monitor's hit target (which paints nothing over the engine's raster).
 *
 * An overlay that types itself in (`reveal`, #152) is drawn as far as it has got when the surface
 * says where in its clip it is (`at`): every letter is laid out, and the ones to come are hidden
 * in place, so the export's fixed layout holds here too.
 */
import type { CSSProperties, JSX } from 'react';
import { revealedCharacters, revealedPrefix } from '@framepilot/timeline-schema';
import type { TextOverlayParams } from '../editor/patch-builders.js';
import { TEXT_HIT_TARGET_STYLE, textOverlayLineBlocks } from '../editor/textOverlay.js';

export interface TextOverlayContentProps {
  readonly params: TextOverlayParams;
  /** The words to draw, when they are not `params.text` (a stored clip with no text param). */
  readonly text?: string;
  /** Paint nothing: the box only covers the letters the engine's raster drew beneath it. */
  readonly hitTarget?: boolean;
  /** Where in its clip the overlay is, in seconds. Absent: the finished text (a tile, an edit). */
  readonly at?: { readonly timeInClip: number; readonly duration: number };
}

/** Takes its space in the line without being seen. */
const NOT_TYPED_YET: CSSProperties = { visibility: 'hidden' };

/** `text` with its first `count` visible characters shown and the rest holding their place. */
function typedText(text: string, count: number): JSX.Element {
  const { prefix } = revealedPrefix(text, count);
  return (
    <>
      {prefix}
      {prefix.length < text.length && (
        <span style={NOT_TYPED_YET}>{text.slice(prefix.length)}</span>
      )}
    </>
  );
}

/** How many of `count` characters, typed in reading order, land on each of `lines`. */
function charactersPerLine(lines: readonly string[], count: number): number[] {
  let left = count;
  return lines.map((line) => {
    const { used } = revealedPrefix(line, left);
    left -= used;
    return used;
  });
}

export function TextOverlayContent({
  params,
  text = params.text,
  hitTarget = false,
  at,
}: TextOverlayContentProps): JSX.Element {
  const revealed =
    at === undefined || params.reveal === undefined
      ? null
      : revealedCharacters(text, { reveal: params.reveal }, at.timeInClip, at.duration);
  const blocks = textOverlayLineBlocks(text === params.text ? params : { ...params, text });
  if (blocks === null) return <>{revealed === null ? text : typedText(text, revealed)}</>;
  const shown =
    revealed === null
      ? null
      : charactersPerLine(
          blocks.map((block) => block.text),
          revealed,
        );
  return (
    <>
      {blocks.map((block, position) => (
        <span
          key={block.index}
          className="text-overlay-line"
          style={hitTarget ? { ...block.css, ...TEXT_HIT_TARGET_STYLE } : block.css}
        >
          {shown === null ? block.text : typedText(block.text, shown[position]!)}
        </span>
      ))}
    </>
  );
}
