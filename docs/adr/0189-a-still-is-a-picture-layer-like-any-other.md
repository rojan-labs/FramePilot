# ADR 0189 — A still is a picture layer like any other

- **Status:** Accepted.
- **Date:** 2026-09-26
- **Relates to:** ADR 0180 (the layer compositor is the monitor), ADR 0178 (mask stacks), the
  frame-plan parity contract (`frame-plan.ts` ↔ `render/frame_plan.py`, PX1), plan
  [`plan/elements/`](../../plan/elements/README.md) (EL2a).

## Context

A photo, a sticker or a title is a picture on the timeline, but the export treated it as a
second-class one. `_compile_image_clip` took a still's colour grade and its placement and nothing
else; `_compile_text_clip` took a title's placement. The frame plan copied those rules as
documented "quirks", so the monitor agreed with the export — on the wrong picture:

- The Inspector's opacity control and opacity keyframes did nothing to a photo or a title.
- A fade, dissolve, wipe or catalog transition on a photo or a title never drew.
- A still's crop was ignored, so an auto-reframed landscape photo in a portrait project showed
  bars and the footage behind it.
- A title's In/Out animation (fade, slide up, slide down, pop) played in the browser's DOM
  overlay only. On the desktop monitor and in the export the title just appeared.

Elements puts stickers and shapes on the timeline as stills. Every one of those gaps would have
shipped as a sticker that cannot fade, pop in or be cropped.

## Decision

A still and a title go through the same picture pipeline as a video clip, in the export, the
frame plan and the monitor:

- **Export** (`render/compiler.py`): a still is cropped, graded, blurred by a legacy blur
  transition, given its alpha by `_attach_mask`, transitioned by the catalog and placed by
  `_place_video_clip`. A title takes the same chain from its blur step on.
- **Own alpha multiplies.** `_attach_mask` multiplies the alpha it computes (opacity × fade ×
  wipe × mask stack) into the layer's existing mask — a PNG's transparency, a title's glyph
  coverage — instead of replacing it. Replacing it would turn a fading sticker into an opaque
  square. The monitor's alpha pass does the same (`alpha = u_opacity * texel.a`).
- **The title envelope is one computation per runtime.** `title_envelope_at` (Python) and
  `titleEnvelopeAt` / `titleEnvelopeFromParams` (TypeScript) give opacity, vertical travel and
  scale for the four presets. The frame plan folds it into the layer's opacity, anchor and scale.
  The DOM overlay and the canvas overlay painter read the same function, so no path keeps its
  own copy.
- **A slide travels 5% of the frame height** (`TITLE_SLIDE_TRAVEL`). The DOM overlay used to move
  by 12% of the text box, which the export cannot express without the box's size. A pop starts
  at 0.7 (`TITLE_POP_FROM`), as before. An absent duration means the editor's 0.4 s default.
- **Mask stacks stay video-only** for now (`with_stack=False`). Masks, edge styles and geometry
  transitions on stills are EL2b, with their own oracle rows.

Parity is pinned the usual way. The new fixture cases (`alpha/still-opacity`,
`geometry/still-crop-cover`, `transitions/still-transitions`, `text/title-opacity`,
`text/title-in-out`) are frame-plan vectors both runtimes must equal, and each is a PX4 oracle
row comparing the monitor's pixels to the export's.

## Consequences

- Projects that already had an opacity keyframe, a transition or a crop on a photo or a title
  now export with it. That is the fix, and it changes those exports. Nothing in the project file
  changes: no schema change, no migration.
- A title with an In/Out preset now slides by a share of the frame, not of its box. A one-line
  title moves further than before; a paragraph moves less. The DOM overlay, the canvas painter,
  the monitor and the export all agree.
- The frame plan's "quirks" list is shorter by three entries. The remaining still-only
  differences (masks, edge styles) are named in the docstring and owned by EL2b.

## Amendment — masks, edge styles and turning titles (EL2b, 2026-09-26)

- **A still draws its mask stack** in its own pixels, as footage does in its frame's, in the
  export (`_compile_image_clip`), both frame plans and the monitor. Background removal and tracked
  masks are measured on video, so a still refuses them, at edit time (the mask validator) and at
  render, with the same sentence.
- **Edge styles trace the stack times the layer's own alpha.** Footage has no alpha of its own, so
  its styles still need a mask; a sticker with none is outlined around its art, and an opaque
  photo's outline is a border. The monitor builds that cut-out from the picture as it stood before
  its alpha was attached, the picture the export captures before `_attach_mask`.
- **A title takes the masks that need no source picture**: a track matte, a key, a shape in Frame
  space, each placed by the title's own placement (unfitted, around its layout centre:
  `picture_placement_at` takes `_place_video_clip`'s `fit_to_frame` and `centre`). A shape drawn on
  a title's own picture is refused: the raster follows the text and the frame, so the shape would
  have nothing fixed to be measured against. A title's edge styles trace its glyphs, their lengths
  in frame pixels at the project's size.
- **A turning title is drawn in a square as wide as its diagonal**, centred, as a turning shape is
  (ADR 0190): the export turns a layer inside its own box, and a raster tight to its glyphs lost
  most of a word at a right angle. The padding is one function per runtime (`rotation_safe`,
  `rotationSafe`), the odd pixel to the right and the bottom in both.

## Amendment — background removal on a still (EL13, 2026-10-04)

The EL2b amendment refused a background removal on a still because the matte pipeline was
measured on video. That was a gap, not a property of the matte: a photo's background removal is
the existing artifact with **one frame** in it, made from the photo itself, held for every moment
of the clip.

- **The host** makes a still's artifact at frame 0 whatever source range was asked for, so a split
  photo's second half, a review fix or a click at any instant all resolve to that frame.
- **Coverage does not apply to a still.** Every moment of a photo is the same frame, so the
  validator and the export skip the coverage rule for an image clip; a trim or a split never
  makes the matte stale.
- **The monitor** reads the matte at source frame 0 with no picture-time alignment check (a still
  has no presentation clock); the image and video branches share one lookup.
- **The export** binds frame 0 to every output time and checks that the photo is still the file
  the matte was made from, as it does for footage.
- **Tracked masks stay refused** on a still, with the same sentence at edit time and at render: a
  track follows motion a photo does not have. A title still refuses a background removal.

No schema change and no migration: the artifact format, the mask and its review are unchanged.
