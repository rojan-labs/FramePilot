---
name: color-grading
description: Color correction and grading — fix exposure or white balance, match shots, give footage a look or mood (warmer, cinematic, cool morning to warm dusk), keep skin natural, add grain, bloom, light leaks or a vignette. Explains measure_color, match_color, normalize_exposure, apply_look.
tools: [measure_color, match_color, normalize_exposure, apply_look, apply_color_grade, professional_color, get_frame, get_clip, discover_effects, apply_effect]
---

# Color grading

The color pass on a cut that is already settled. A grade limited to part of the picture is `masking-and-compositing`.

## Decide

- Correct, then grade: balance the greys, match neighbours, then one look over all, because a look on tinted footage deepens the tint. Gravel, cloud and white cloth show the light; moss, brick and skin show themselves.
- One hero shot per scene (one place, one light): the best exposed, with a face where there is one. Match the rest to it. A new place or light is a new group.
- **Choose the look from the picture and the brief.** Ask what the viewer should feel, then read it from the brief (a brand, a mood, an era) and from the footage (its light, the colours already in it, the subject). Warm and soft for nostalgia, food and family; cool and contrasty for tech, night or tension; punchy and saturated for sport and social; flatter and muted for documentary or a film look; clean for product and interviews. When `apply_look`'s directions do not reach the register, browse the catalog looks (`discover_effects` for film, faded, teal and orange, vintage). `cinematic` is one of these choices, not the default, and an open brief is room to commit to a look and say why.
- A look reads best short of full strength and identical across a scene: `subtle` for a scene carried by faces, `medium` otherwise, `strong` only for a look the request calls bold.
- Protect skin: a face stays a natural hue, not orange, green or grey, so white-balance and saturation moves stay small on faces.
- Keep detail at both ends: contrast, `punchier` and `darker` are what crush shadows and clip highlights by accident.
- A time-of-day arc is a look per section (cooler early, warmer late), stepping at scene changes. "Cinematic" is several small moves, not one extreme one.
- Texture goes on last and faint: one grain over the whole piece; a leak or bloom on a moment.

## Do

**Even out a cut.** `measure_color {}` reads every shot in one call: brightness, how far the greys lean, and the biggest steps between neighbours. Then, in order:

1. Shots whose greys lean 3 or more for no reason in the story: `apply_look { look: "clean", amount: "strong" }` on those shots together. Evening or stage light is not a fault, and cool highlights alone may be hazy sky: look first.
2. Shots that still stand out from their scene: `match_color` toward a neighbour that sits right.
3. The look, then read it again.

A shot with "no greys" gives an average of mostly its subject: judge it by eye. A step can be the story (night after day).

**Solve the numbers** with `match_color`, `normalize_exposure` and `apply_look` rather than typing values. The `cinematic` look is slightly cool with lifted blacks, less saturation and a little more contrast.

**One base grade per clip.** The solved tools and `professional_color` all write it, and each solved call adds what is still missing, so a repeated match settles on its target while a repeated look goes further. Up to four masked corrections draw on top; balance the base first, then correct only what still pulls the eye. Pick one route per scene:

- Correction and a look: bring the hero to the look with one `apply_look` (or leave it), then `match_color` the rest to it. A requested "normalize, match, look" is delivered this way.
- Brightness only: `normalize_exposure` along the track.
- A look over clips that already carry a match: a catalog look laid over the scene with `apply_effect` at `intensity` 0.4–0.8. It leaves the grades under it alone.

**Numbers the editor names.** `apply_color_grade` takes signed offsets, 0 = no change (exposure in stops; positive `temperature` is warmer, positive `tint` greener, positive `shadows` and `highlights` lift; `saturation` −1 is black and white). A second call replaces the first, and most corrections sit within ±0.3. It writes its own whole-clip grade, so on a clip with a solved grade the two add up: use `professional_color { intent: "correct", clipIds, adjustments }` there. `type: "lut"` takes `params.path`, a `.cube` file inside the project, and replaces a `color_grade` from this tool.

To match all of one camera, `professional_color { intent: "match_reference", clipIds: [one], targetEvidenceId, referenceEvidenceId, groupShots: true }` takes two `measure_color { clipId }` handles; `preserveSkin: true` holds faces.

**Texture.** `apply_effect`, with ids and ranges from `discover_effects`, touches every visible clip under its time range.

## Check

- Look at every graded shot with `get_frame { shots: {} }`, then a single look at a face where there is one: skin is not orange, green or grey; the darkest and brightest areas keep detail; whites and greys carry no cast; neighbours inside one scene do not jump.
- Partial matches, held-back skin and skipped clips are stated in each result and belong in the report to the editor.
- A look that hurts skin or shadows: bring it back with the opposite look at `subtle` (`flatter` after `punchier`, `cooler` after `warmer`).
- Grain and banding in motion need a rendered preview. If a frame cannot be looked at, correct only from evidence a tool returned and report it as unreviewed.

## Avoid

- A look at full strength, or different looks or strengths inside one scene.
- Matching shots from different light or places to each other.
- The same look twice on a clip, or a hand grade beside a solved one.
- Heavy grain, or a leak on every shot.
- Judging a grade from its numbers instead of a frame.
