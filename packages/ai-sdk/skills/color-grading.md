---
name: color-grading
description: Color correction and grading — fix exposure or white balance, match shots, give footage a look or mood (warmer, cinematic, cool morning to warm dusk), keep skin natural, add grain, bloom, light leaks or a vignette. Explains measure_color, match_color, normalize_exposure, apply_look.
tools: [measure_color, match_color, normalize_exposure, apply_look, apply_color_grade, professional_color, get_frame, get_clip, discover_effects, apply_effect]
---

# Color grading

The color pass on a cut that is already settled: correcting exposure and balance, matching the shots of a scene, shaping a look, finishing texture. A grade limited to part of the picture is `masking-and-compositing`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- Correct, then grade: exposure and contrast, white balance, saturation, match the scene to one hero shot, then the look. A look sits on balanced footage, because on a dark or tinted shot it exaggerates the fault and no two shots take it alike.
- One hero shot per scene (one place, one light): the best exposed, with a face where there is one. The rest is matched to it, because a viewer notices a jump between shots before one shot looking its best. A new place or light is a new group.
- **Choose the look from the picture and the brief.** Ask what the viewer should feel, then read it from the brief (a brand, a mood, an era) and from the footage (its light, the colours already in it, the subject). Warm and soft for nostalgia, food and family; cool and contrasty for tech, night or tension; punchy and saturated for sport and social; flatter and muted for documentary or a film look; clean for product and interviews. When `apply_look`'s directions do not reach the register, browse the catalog looks (`discover_effects` for film, faded, teal and orange, vintage). `cinematic` is one of these choices, not the default, and an open brief is room to commit to a look and say why.
- A look reads best short of full strength and identical across a scene: `subtle` for a scene carried by faces, `medium` otherwise, `strong` only for a look the request calls bold.
- Protect skin: a face stays a natural hue, not orange, green or grey, so white-balance and saturation moves stay small on faces.
- Keep detail at both ends: more contrast, `punchier` and `darker` are what crush shadows and clip highlights by accident.
- Measure before judging, because the eye adapts to a drifting image within a few shots.
- A time-of-day arc is a look per section (cooler early, warmer late), stepping at scene changes. "Cinematic" is several small moves, not one extreme one. A palette or arc the request describes is the target.
- Texture goes on last and faint: one grain over the whole piece; a leak or bloom on a moment.

## Do

**Measure.** `measure_color { clipId }` renders the shot as it will export and keeps the reading (brightness, balance, saturation, skin) as evidence. It returns a handle and no numbers, so there is no scope to read and nothing to retype; it also says when another visible track covered the shot. Measure a group in one step (the calls run together). An applied grade retires every earlier reading: measure, one grading call, measure again. When a tool names clips it could not read, measure those and call it again instead of typing numbers.

**Solve the numbers** (prefer these to typed values):

- `match_color { targetClipIds, referenceClipId }` grades up to 40 targets toward the reference.
- `normalize_exposure { trackId, anchor }` evens brightness along one track: only shots more than a third of a stop from the anchor are graded. `anchor` is `median` (default) or a clip id.
- `apply_look { clipIds or trackId, look, amount }`. `look`: `warmer`, `cooler`, `punchier`, `flatter`, `brighter`, `darker`, `cinematic` (slightly cool, blacks lifted, less saturation, a little more contrast), `clean` (removes most of a cast). `amount`: `subtle`, `medium` (default), `strong`, about 0.5, 1 and 1.75 steps. A step is fixed in measured units (a third of a stop for `brighter`), so dark and bright shots move by the same amount.
- Given a `measure_color` reading with skin in it, a match or look scales back its white-balance move to hold skin hue. The result says so, and says when an axis ran out of range (a partial match).

**One base grade, then masked corrections.** A clip draws its base grade over the whole picture, then up to four corrections, each limited to its own mask and drawn on top (a darkened sky, a brightened face), then one LUT, then one blur. Balance the base first, because it often fixes what a correction was meant for; then correct only what still pulls the eye. The solved tools write the base alone and leave the corrections on top. Making and changing corrections is `masking-and-compositing`.

The solved tools and `professional_color` all write that one base grade, and a solve is a move from the picture as measured, so a second solved call on a clip replaces the first instead of adding to it. Give each clip one:

- Correction and a look: bring the hero to the look with one `apply_look` (or leave it), measure the scene again, `match_color` the rest to it. The match carries exposure, balance and look in one grade; a requested "normalize, match, look" is delivered this way.
- Shots that already match: one `apply_look` on the group.
- Brightness only: `normalize_exposure`.
- A look over clips that already carry a match: a catalog look (`discover_effects` for "film", "cinematic", "faded") laid over the scene with `apply_effect` at `intensity` 0.4–0.8. It sits over every clip under it and leaves their grades alone.

**Numbers the editor names.** `apply_color_grade { clipId, type, params }`. `color_grade` (default) takes signed offsets, 0 = no change: `exposure` −5..5 (stops), `contrast` −1..1, `saturation` −1..3 (−1 is black and white), `temperature` −1..1 (positive warmer), `tint` −1..1 (positive greener), `shadows` and `highlights` −1..1 (positive lifts). Omitted parameters are 0, a second call replaces the first, and most corrections sit within ±0.3. It writes its own whole-clip grade, so on a clip with a solved grade the two add up; use `professional_color { intent: "correct", clipIds, adjustments }` instead, which sets those axes on the solved grade and keeps the rest. `type: "lut"` takes `params.path` (a `.cube` file inside the project) and replaces a `color_grade` from this tool. `type: "blur"` softens the whole clip (`params.amount` 0..0.25; see `vertical-reframe`).

`professional_color { intent: "match_reference", clipIds: [one], targetEvidenceId, referenceEvidenceId }` matches one shot from two `measure_color` handles; `preserveSkin: true` holds faces, `groupShots: true` grades every clip cut from the same source file ("match all of camera B"). It refuses an outdated or covered reading.

**Texture.** `discover_effects` gives ids and parameter ranges; `apply_effect { effectId, startTime, endTime, params, intensity }` lays the effect over a time range on its own track, touching every visible clip under it.

## Check

- Look at every graded shot, `get_frame { shots: {} }` for all of them in order, then a single look at a face where there is one: skin is not orange, green or grey; the darkest and brightest areas keep detail; whites and greys carry no cast.
- Neighbouring tiles, inside one scene: brightness and color do not jump.
- Every result's note: partial matches, held-back skin and skipped clips are stated there and belong in the report to the editor.
- A look that hurts skin or shadows: measure again and repeat `apply_look` one `amount` lower, which replaces the stronger one.
- Not checkable from here: exact levels (no reading comes back as numbers), and grain or banding in motion, which need a rendered preview. If a frame cannot be looked at, do not invent a correction; apply one only from evidence a tool returned and report it as unreviewed.

## Avoid

- A look on uncorrected footage, or at full strength.
- The same look on every piece whatever its mood.
- Different looks or strengths inside one scene.
- Matching shots from different light or places to each other.
- Typed numbers where a solved tool can run.
- A second solved call on a clip, or a hand grade beside a solved one.
- Heavy grain, or a leak on every shot.
- Judging a grade from its parameter values, a file name or the timeline instead of a frame.
