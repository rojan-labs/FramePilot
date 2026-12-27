---
name: travel-montage
description: Travel, destination, trip-recap and event montages cut to music — the opening image, energy arc, shot length and variety, completed camera moves, motion matched across cuts, earning the hero shot — and realising a brief that brings its own shot list and treatments.
tools: [map_footage, describe_footage, search_visual, get_frame, detect_beats, map_time, get_timeline, get_clips, list_edit_boundaries, measure_color, match_color, add_clips, trim_clip, reorder_clips, tighten_clips, set_clip_speed, set_clip_speed_ramp, reframe_pan, punch_in, discover_transitions, add_transitions]
---

# Travel montage

Footage of places and moments cut to music with no narration leading: travel films, destination reels, trip and event recaps. Where each cut lands against the music is `beat-synced-editing`; retiming is `speed-ramping`; a scene told through action and reaction is `cinematic-storytelling`; cropping wide shots for a vertical frame is `vertical-reframe`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **A brief with its own structure is the edit.** When the request brings acts, a shot-by-shot list, per-shot durations, named treatments (masks, ramps, stamps, stickers, sound effects), a typography system or a grade, build that: row by row, in its order, at its durations. Use the rest of this skill only for what it leaves open (which take, which moment inside a clip, how a move completes) and to flag a row that will not work. Everything below is for a montage nobody specified.
- **Arc.** Open on a strong image, never on black, because the first frame is the hook. Start gently, build pace and intensity, peak, then ease out on a held last image. Keep the single strongest shot for the peak and open on the next best.
- **A journey, not a shuffle.** Order by a logic the viewer can follow: arrival, exploring, the high point, leaving; or morning to night; or place by place. At each new place show where we are before its details, unless a detail is the deliberate hook.
- **Shot length.** A common range is 2–4 s a shot, near 3.5 s at a moderate tempo, down to about 1 s in the fastest run and up to 10 s for a vista that earns it. Pace moves in runs: longer at the start, tightening toward the peak, longer again at the end. One length for every shot, or a fixed interval nobody asked for ("every two beats"), reads as a slideshow.
- **Vary neighbours** in scale and subject: place, activity, texture or detail, a person or reaction, a vista. That is a vocabulary to draw from, not a rotation to repeat. When the brief is about people, a person is on screen at least every 10–15 s; otherwise a face in each place keeps it from being a brochure. One fixed setup used three times reads as a loop: use it once or twice, from other moments.
- **Let moves complete.** Cut at the end of a pan, pass, arrival or gesture, or into a move that matches it. A move cut mid-travel feels snatched.
- **Carry the eye across the cut.** Keep the point of interest in the same part of the frame, keep movement going the same way, and avoid opposite camera moves back to back. When a moving shot cuts to a static one, give the static shot a slow push or pan so the energy does not drop.
- **Match cuts and gentle speed changes come before showy transitions.** A match of direction, shape or colour joins two places without an effect.

## Do

- **Realising a given shot list.** Resolve every row to a real asset and source moment first; where the map has not reached a clip, look with `get_frame { sources: [{ assetId }, …] }`, up to 12 clips as shot on one sheet. Then place the list with `add_clips` at its durations (50 entries a call), then work through each row's treatments. "Snap cuts to the beat" moves each planned cut to the nearest beat (`detect_beats`, see `beat-synced-editing`) and changes neither the shot count, the order nor the act proportions. A row you cannot do as written (asset missing, treatment unsupported) keeps its slot and gets the nearest honest version, named in your summary.
- **When the order is yours.** `map_footage` for places and highlights, then choose heroes and details from evidence (`footage-intelligence`). `add_clips` lays the run; `sourceStart` picks the moment, so set it where the move starts and give the shot long enough for the move to finish. `reorder_clips` takes every clip id on the track in the new order and re-lays them end to end, which closes any gaps.
- **Tightening.** `tighten_clips` trims every shot longer than `shotSeconds`, keeping each opening and closing the gaps. It makes lengths uniform and cuts late moves short, so protect heroes with `keepClipIds` and re-trim by hand afterwards.
- **Vertical frame.** A measured landscape source placed in a portrait project gets a fill crop, on its subject where one was measured and centred where not (the result says which). For aerials and wides, a slow `reframe_pan` along the strongest line (coastline, ridge, road curve) beats that static crop: `from` and `to` are the window centre as 0–1 fractions of the source. It replaces the clip's crop and its `x`, `y` and `scale` keyframes, so pan first and `punch_in` after.
- **Motion on a static shot or a photo.** `punch_in` runs across the whole clip by default. A slow push of about 5% (`toScale` 1.05) is a common starting point; the default 1.2 is a strong move.
- **Speed.** Aerials float at 0.7–0.8× (`set_clip_speed`, which lengthens the clip, so it needs room), and a `set_clip_speed_ramp` slow-down on an arrival keeps the clip's length. Source frame rate limits how slow a shot can go: see `speed-ramping`.
- **Transitions.** For ones the editor named, `add_transitions` with `cuts`, each carrying its `kind` (ids from `discover_transitions`). A whip pan goes the way the camera already moves. Into or out of a photo, a transition comes up from black unless picture sits on a track beneath it, so look before keeping it.

## Check

- With a list: every row is on the timeline, in order, near its duration, with its treatments, or is named as changed with the reason. If the build drifted from the list, rebuild that section against it, not the whole reel.
- Look through the reel with `get_frame { shots: {} }`: the first frame is a strong image and not black, every shot is sharp with its subject whole, neighbours differ in size or subject, no moment appears twice, and the last shot closes it. Replace or re-crop what fails (the unused seconds of a clip already in the film count as another shot), then look at that stretch again.
- `get_timeline`: lengths vary, the shortest shots sit at the peak, the opening and the ending have room to breathe.
- `measure_color {}`: one reading of the whole cut's brightness and greys. Balance the greys before any look, then fix the outliers or re-order them (`color-grading`), and read it again. Moss beside black sand is the place; lilac gravel is a cast.
- `get_frame` at the last frame of any camera move you trimmed: the move has landed. Each new place opens on a shot that shows where it is.
- The music is not all there is to hear: when the footage recorded the place (water, wind, steps), lay some of it low under the music, or offer it (`audio-polish`).
- Whether cuts feel on the music and whether a move plays smoothly cannot be judged from stills. Say so, and name the passage to play.

## Avoid

- Replacing the editor's plan with a generic montage.
- Every wide shot first, then every detail.
- Random order with no journey.
- Cutting a camera move before it lands.
- Identical shot lengths.
- A speed ramp or transition on every shot.
- More effects to explain a confusing passage: add one orienting shot where the geography breaks.
