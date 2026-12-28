# ADR 0194 — Text overlays take the caption typography

- **Status:** Accepted.
- **Date:** 2026-09-28
- **Decided by:** maintainer request (2026-09-28): "whatever fonts are available on the captions
  they should be available on the overlay as well … there should be multiple styles of overlays
  as templates", and a Text panel redesigned after the competitors'.
- **Relates to:** ADR 0069 (caption templates are catalog data), ADR 0185 (see-through letters and
  frosted chips), ADR 0180 (the program monitor composites every timeline), plan/PLAN.md "Text
  panel — text overlay templates in caption typography" (TX1–TX8).

## Context

FramePilot had two typographies. A caption carried the whole caption vocabulary (92 bundled
families, outline, shadow, chip shape, case, tracking, line height, see-through letters) and two
renderers held to one another. A text overlay had a colour, a family, a weight and a
fixed black stroke. Its Inspector offered six font names, five of them not bundled, which the
export looked up on whatever machine it ran on. The Text panel's "style templates" and 9-point
position were preview-only and never saved. A text overlay could not match the captions beside it, and
several text overlay paths stored only their text, so the export drew those in Pillow's default face while
the preview showed Inter.

## Decision

1. **A text overlay's `text` effect may carry `typography`**: the caption style's line-level fields
   (`TextOverlayTypographySchema`, a pick of `CaptionStyleSchema` plus the chip's shape). The text overlay's own
   params stay authoritative for family, weight, colour, size, alignment, wrap width and whether
   there is a chip. `typography` adds the rest. This is no schema migration: effect params are an
   open record, and the type lives in `timeline-schema/text-overlay-styles.ts`.
2. **A text overlay with typography is drawn by the caption rasterizer itself.**
   `render/text_overlay.py#text_overlay_caption_style` maps the params to a `CaptionStyle`, and
   `rasterize_text_overlay`, the one call the export and the desktop monitor share, draws it with
   `render_caption_raster`. Placement stays the text overlay's own (x/y, transform, masks, transitions).
   A text overlay without typography is unchanged byte for byte. An invalid typography falls back to it,
   never failing the render.
3. **The preview uses the caption CSS.** `textOverlayCaptionStyle` (the TS twin of the mapping) feeds
   `captionLineCss` and `captionBoxCss`. The box hugs the text up to the wrap width and reserves the
   caption renderer's padding with or without a chip, so it wraps where the export does. A
   wrapped text overlay's box is narrowed to its longest line after layout (`useHugLines`), as the
   engine's chip is, since CSS alone cannot shrink a wrapped box.
4. **Overlay styles are pure data** (`TEXT_OVERLAY_STYLE_CATALOG`): 60 styles of their own in eight
   categories (Basic, Headlines, Lower thirds, Callouts, Social, Quotes, Script, Retro & fun).
   Applying a style writes the whole look into the params, and nothing resolves a template id at
   render time. The caption templates are NOT offered as overlay styles: what captions and
   overlays share is the fonts and the typography vocabulary, not each other's looks (an early
   revision of this branch mapped all 68 caption templates across; the maintainer did not want
   that, and it was reverted).
5. **Every caption font is an overlay font.** The Text panel's Fonts tab and the Inspector list
   the bundled caption families (one `FontFamilySelect`, one `textOverlayFonts.ts` rule: a font change
   keeps the nearest weight the family ships and drops an italic it lacks).
6. **The engine refuses what the preview's schema refuses** (`_typography_problem`), so an
   out-of-range value draws the plain text overlay in both, and a typed text overlay with no stored family or
   size takes the editor's defaults (Inter, 8%).
7. **Excluded from text overlays:** the frosted chip blur (a text overlay has no backdrop pass), and everything
   word-timed or animated (highlight, accent, entrances, loops). A text overlay animates through its layer
   transitions (EL7).

## Consequences

- The Inspector and the Text panel offer only bundled families (one shared `FontFamilySelect`). A
  stored non-bundled family is shown as "(not bundled)".
- A plain text overlay reads as `PLAIN_TEXT_OVERLAY_TYPOGRAPHY` (its fixed stroke in caption units), and its
  first typography edit starts from it, so converting keeps the look.
- `title_metrics` (the agent's text overlay fit) and `subject_layout` still measure the plain layout. A
  typed text overlay may wrap slightly differently from what they predict. The agent's `add_text_layer`
  sets no typography, so its text overlays are unaffected.
- The browser-only canvas fallback raster (`text-raster.ts`, used when there is no sidecar) does
  not draw typography. The desktop monitor draws the engine's raster and is exact.
- Follow-ups: a `template` argument on `add_text_layer`; frosted text overlays; saved user styles; the
  caption preview's own chipless wrap padding (the same gap point 3 closes for text overlays).

## Amendment (2026-09-28, same branch)

The maintainer asked for three of the deferred items in the same change: "let [the] AI assistant
know what styles are available on overlays", "frosted glass backgrounds also needs to be added",
and "make sure export and preview does same for the styling of overlays". Points 7 and the
follow-ups above change as follows:

- **Frosted chips are included.** A text overlay's chip may carry `blur`. The export places the
  backdrop coverage through the layer's own geometric steps (`_place_text_backdrop`: the coverage
  mask, the clip's fade and wipe, its catalog transition, and its placement). It blurs the picture
  under that coverage (3σ of margin) in a per-layer compositor, `_composite_frosted`: a MoviePy
  layer sees only its own pixels, and frost needs the picture composited beneath it. The desktop and browser compositors mirror it (`frostCoverageStep`,
  `pasteBlurred`). The overlay's masks and edge styles do not cut the frost yet (#141).
- **The agent applies styles.** `add_text_layer` takes `style` (a catalog id), applied through the
  shared `textOverlayLookParams`, and `discover_text_overlay_styles` lists the catalog. The
  catalog is exported to the engine as JSON (`schema:generate`) for the Python twin. The fit
  still measures the plain layout (#146, #135).
- **Everything the model reads says "text overlay".** It may be a title, a description or
  anything else, so the skill is `text-overlays`, not `titles-and-text`.
- The remaining follow-ups are tracked as issues: saved user styles (#145), the browser fallback
  raster (#142), and the caption preview's chipless wrap padding (#144).

## Amendment (2026-12-24): a text overlay can type itself in (#152, schema v28)

A text overlay gains one entrance of its own, a typewriter reveal. Until now everything about its
picture was fixed for the whole clip, which is why it could be one raster.

- **It is the text's param, not a transition.** `params.reveal = { kind, durationSeconds }` sits
  beside `typography`. The other entrances are layer transitions, which move or fade a finished
  picture; this changes what is in the picture. A transition is also cloned by a split and refused
  on a clip that butts against another, and both are wrong for typing. The Inspector and the
  assistant still set it as the overlay's In, through the same builder.
- **It does not reuse `CaptionStyle.animation`.** A caption types each word at the moment it is
  spoken; an overlay has no word times. It takes the captions' rules where they apply: the same
  `ceil` count, no caret, and letters that hold their place before they show.
- **One definition, two runtimes.** Grapheme clusters, whitespace uncounted, at most half the clip.
  The count and the vectors are shared, so preview and export agree on every frame.
- **Drawn per character, only while typing.** The frame plan carries a count until the last
  character is out, then nothing, and the layer is the ordinary finished raster, pixel for pixel.
  At 1080p a new character costs about 3 ms plain and 18 ms with outline and shadow (M1 Pro).
- The monitor uses the caption window route, with no new IPC field.

Left out: word-by-word stagger, blur-to-sharp, and typing out as an Out.

## Amendment (2026-12-29): a plain text overlay has no outline

A text overlay without `typography` was still drawn with the fixed black stroke of a twelfth of its
size, which nobody had asked for. On a 57 % word that is 51 px: a thick border, and condensed
capitals (the C, K and E of an Anton "MICKEY") had their counters filled black but for a slit. The
browser preview never drew it. Now a plain overlay is filled letters and nothing else, in the export
and both previews, and `PLAIN_TEXT_OVERLAY_TYPOGRAPHY` carries no outline, so the first typography
edit does not bring the border back. An outline is only ever `typography`'s `outlineColor` with
`outlineWidth`.

The room the stroke took round the ink stays as empty room (`_PLAIN_INK_ROOM`), so the place, line
pitch, chip and fitted size of every existing overlay are unchanged; the letters are the same pixels.
This is not a schema change: no stored project is rewritten, and an overlay that stores an outline
keeps it. A project whose plain overlay relied on the border now needs an outline set on it.
