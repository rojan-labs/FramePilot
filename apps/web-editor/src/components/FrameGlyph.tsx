import type { JSX } from 'react';
import type { Resolution } from '../editor/orientation.js';
import './FrameGlyph.css';

/** The long side every glyph is measured against: a 1080p frame's. */
const REFERENCE_SIDE = 1920;

/**
 * A frame's outline, drawn to scale against the others: vertical and horizontal 1080p share
 * their short side, exactly as the real frames do. `--frame-unit` (set by the container) is
 * how long 1920 pixels are drawn. Decoration only: the control around it carries the name.
 */
export function FrameGlyph({ frame }: { readonly frame: Resolution }): JSX.Element {
  return (
    <span
      className="frame-glyph"
      aria-hidden="true"
      style={{
        ['--glyph-w' as string]: frame.width / REFERENCE_SIDE,
        ['--glyph-h' as string]: frame.height / REFERENCE_SIDE,
      }}
    />
  );
}
