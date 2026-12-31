---
name: travel-montage
description: Travel, destination, trip-recap and event montages cut to music — the opening image, energy arc, shot length and variety, completed camera moves, motion matched across cuts, earning the hero shot — and realising a brief that brings its own shot list and treatments.
tools: [map_footage, describe_footage, search_visual, get_frame, detect_beats, map_time, get_timeline, get_clips, list_edit_boundaries, measure_color, match_color, add_clips, trim_clip, reorder_clips, tighten_clips, set_clip_speed, set_clip_speed_ramp, reframe_pan, punch_in, discover_transitions, add_transitions]
---

# Travel montage

Footage of places and moments cut to music with no narration leading. Where each cut lands against the music is `beat-synced-editing`; retiming is `speed-ramping`; a scene told through action and reaction is `cinematic-storytelling`; cropping for a vertical frame is `vertical-reframe`.

## Decide

- **A brief with its own structure is the edit.** When the request brings acts, a shot list, durations, named treatments, a typography system or a grade, build that row by row, in its order, at its durations. Use the rest only for what it leaves open (which take, which moment inside a clip) and to flag a row that will not work.
- **Arc.** Open on a strong image, never on black. Start gently, build pace and intensity, peak, then ease out on a held last image. Keep the single strongest shot for the peak and open on the next best.
- **A journey, not a shuffle.** Order by a logic the viewer can follow: arrival, exploring, the high point, leaving; or morning to night; or place by place. At each new place show where we are before its details, unless a detail is the deliberate hook.
- **Shot length.** Commonly 2–4 s a shot, near 3.5 s at a moderate tempo, down to about 1 s in the fastest run and up to 10 s for a vista that earns it. Pace is longer at the start, tightens toward the peak and is longer again at the end. One length for every shot, or a fixed interval nobody asked for, reads as a slideshow.
- **Vary neighbours** in scale and subject: place, activity, texture or detail, a person or reaction, a vista. Do not repeat them as a rotation. When the brief is about people, a person is on screen at least every 10–15 s; otherwise a face in each place keeps it from being a brochure. One fixed setup used three times reads as a loop.
- **Let moves complete.** Cut at the end of a pan, pass, arrival or gesture, or into a move that matches it.
- **Carry the eye across the cut.** Keep the point of interest in the same part of the frame, keep movement going the same way, and avoid opposite camera moves back to back. When a moving shot cuts to a static one, give the static shot a slow push or pan so the energy does not drop.
- **Match cuts and gentle speed changes come before showy transitions.** A match of direction, shape or colour joins two places without an effect.

## Do

- **Realising a given shot list.** Resolve every row to a real asset and source moment first (`get_frame` with `sources`), place the list with `add_clips`, then work through each row's treatments. "Snap cuts to the beat" moves each planned cut to the nearest `detect_beats` time and changes neither the shot count, the order nor the act proportions. A row you cannot do as written keeps its slot and gets the nearest honest version, named in your summary.
- **When the order is yours.** `map_footage` for places and highlights, then choose heroes and details from evidence (`footage-intelligence`). Set `sourceStart` where the move starts and give the shot long enough for the move to finish. `reorder_clips` takes every clip id on the track in the new order.
- **Tightening.** `tighten_clips` makes lengths uniform and cuts late moves short, so protect heroes with `keepClipIds` and re-trim by hand afterwards.
- **Vertical frame.** For aerials and wides, a slow `reframe_pan` along the strongest line (coastline, ridge, road curve) beats the static fill crop a landscape source arrives with. It replaces the crop and the `x`, `y` and `scale` keyframes, so pan first and `punch_in` after.
- **Motion on a static shot or a photo.** Use `punch_in` with `toScale` 1.05 for a slow push; the default 1.2 is a strong move.
- **Speed.** Aerials float at 0.7–0.8× (`set_clip_speed`, which lengthens the clip, so it needs room), and a `set_clip_speed_ramp` slow-down on an arrival keeps the clip's length.
- **Transitions** the editor named go in `add_transitions` with `cuts`, each with its `kind` from `discover_transitions`. A whip pan goes the way the camera already moves. Into or out of a photo, a transition comes up from black unless picture sits on a track beneath it, so look before keeping it.

## Check

- With a list: every row is on the timeline, in order, near its duration, with its treatments, or is named as changed with the reason. If the build drifted, rebuild that section, not the whole reel.
- `get_frame { shots: {} }`: every shot is sharp with its subject whole, neighbours differ in size or subject, no moment appears twice, each new place opens on a shot that shows where it is, and the last shot closes it. Replace or re-crop what fails, then look at that stretch again; the unused seconds of a clip already in the film count as another shot.
- `get_timeline`: the shortest shots sit at the peak, and the opening and the ending have room to breathe.
- `measure_color {}`: balance the greys before any look, then fix the outliers or re-order them (`color-grading`), and read it again. Moss beside black sand is the place; lilac gravel is a cast.
- `get_frame` at the last frame of any camera move you trimmed: the move has landed.
- When the footage recorded the place (water, wind, steps), lay some of it low under the music, or offer it (`audio-polish`).
- Name the passage to play for the feel of the cuts on the music and the smoothness of moves.

## Avoid

- Every wide shot first, then every detail.
- A speed ramp or transition on every shot.
- More effects to explain a confusing passage: add one orienting shot where the geography breaks.
