# ADR 0220: A cast is read on what should be grey

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** ADR 0214. The whole-cut reading and the solved tools stay. What they call a cast changes.

## Context

ADR 0214 gave a run the colour of the whole cut, as the average of each frame. A travel film read that
table, put one look on every shot, and delivered lilac gravel beside clean moss. The average holds two
things at once: what the subject is, and what the light or the camera did. A green hillside cancels a
magenta cast in the sand beside it. The look then added 25% saturation, and the cast grew with the colour.

## Decision

1. **The engine reads the greys.** The `shot_color` evidence finds, in the shadows, mids and highlights
   of the frames it already renders, the crowd of pixels nearest grey, and says how far that crowd leans
   and how much of the frame it is. The lean is a share of the light, stated as a mid grey would show it,
   because that is what white balance changes and it reads alike in every zone.
2. **No crowd near grey is no reading.** Past a small lean, a cast grey and a pale colour cannot be told
   apart. Soil and dry grass sit just on the warm side, so the limit there is tighter.
3. **The whole-cut table says what the greys do**, and ranks neighbours on them when both have some. The
   frame average is printed only for a shot with none, and is called that.
4. **`match_color` aims greys at greys.** When either shot has none it uses the averages and says so.
5. **`clean` takes the cast out of the greys.** It leaves a shot without greys alone: taking the average
   out of a green wood turned it purple.
6. **A look that deepens a cast says so.** Nothing is refused or undone (ADR 0199).

## Consequences

- The reading adds about 6 ms a shot and no render.
- A strong cast, such as a tungsten stage, reads as "no greys". `cooler` and `warmer` still move it.
- A hazy sky can read as a cool grey in the highlights. The skill says to look first.
- Water that mirrors a blue sky is not grey, so a lilac river is not found this way.
- A cast in one zone only is reported but not corrected on its own: `shadows` and `highlights` lift all
  three channels alike. The schema, preview and export can limit a grade to a brightness range with a
  `key` mask, but no assistant tool makes one. In the recorded cuts the zones disagreed mainly where warm
  ground met a cool sky, which is not a fault, so that tool waits for a case that needs it.
