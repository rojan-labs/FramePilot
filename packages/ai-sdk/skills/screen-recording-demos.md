---
name: screen-recording-demos
description: Screen recordings, product demos, SaaS walkthroughs and software tutorials — zooming to where the action is and back out, cutting loading and dead time, speeding through waits, highlighting what is not obvious, opening on the result, and keeping narration and picture in step.
tools: [get_frame, get_mapped_transcript, get_timeline, split_clip, ripple_delete, remove_silences, set_clip_speed, set_clip_speed_ramp, punch_in, add_keyframes, set_clip_crop, reframe_pan, add_shape, search_elements, set_element_animation]
---

# Screen recording demos

Editing a recording of a screen: directing the eye and removing waiting. Craft detail is in `stickers-and-callouts`, `keyframe-animation`, `speed-ramping`, `silence-and-filler-cutting` and `caption-design`.

## Decide

- **Open on the problem or the result.** Within about 10 s the viewer knows what this solves or has seen the finished state. Logins, setup and "today I'm going to" go.
- **Length.** A product demo runs about 60–90 s and a tutorial 3–6 min. When it runs over, drop steps before rushing the ones that stay.
- **Cut dead time.** Loading, hunting for a menu, typing, retyping and mistakes come out. A wait whose length matters (an upload, a build) is sped through, commonly at 2–4×; any other wait is cut straight to the result.
- **Zoom to the action, then back out,** when the viewer has to read something or see a click: 1.5–2×, eased over 0.35–0.5 s, held at least about 1 s for a click and 1.5–2 s for text, then eased back out. At most about one zoom every 3–4 s, or the viewer loses where they are. No zoom on full-screen video, on a dashboard whose whole layout is the point, or across horizontal scrolling.
- **Stay within the source.** 1.5–2× suits a recording larger than the frame and 3× needs 4K. When the recording is the frame's size, keep near 1.5× and expect softer text.
- **Callouts only for what is not obvious**, one at a time: a highlight box on the control being named, numbered badges for steps. A zoom already points, so a box inside a zoom is usually one too many.
- **Narration and picture in step.** The click or result the voice names is on screen while it is named.
- **Show the product.** A punch-in or reframe of the recording itself beats stock footage.

## Do

- **Order.** Cut and retime first, then zoom, then callouts and captions, because a later cut slides them off their target.
- **Look large.** Pass `maxDimension` up to 1280 to `get_frame` to find a button or read a label. Nothing detects clicks, cursors or controls.
- **Dead time.** `remove_silences` cuts where nobody is talking, and a silent second where the result appears is content, so check what the long silences show. A wait under continuing narration is found by looking and cut with `ripple_delete`. When voice and screen are separate files, take the same range out of both. Do not use `tighten_clips`: it cuts each clip's tail, where the result appears.
- **Speeding a wait.** `split_clip` at both ends and `set_clip_speed` on the middle piece, only where nobody speaks, then close the gap it leaves with `ripple_delete`.
- **Instant zoom on a cut.** `split_clip` at the in and out moments, then `set_clip_crop` on the middle piece; for a recording with the frame's shape `width` and `height` are both 1 ÷ zoom (0.5 for 2×).
- **Eased zoom.** `add_keyframes` on `scale`, `x` and `y` together, four keyframes each (rest, zoomed, zoomed, rest), with `ease-in-out` on each keyframe that starts a move. On a recording that fills the frame, a point at fractions (fx, fy) of the frame is centred at scale s by x = (0.5 − fx) × s × frame width and y = (0.5 − fy) × s × frame height. Keep x within ±(s − 1) × width ÷ 2 and y within ±(s − 1) × height ÷ 2, or the recording's edge enters the frame.
- `punch_in` zooms on the frame centre only. `reframe_pan` is for a recording whose shape differs from the frame; in a vertical cut it holds a window on the active panel (`vertical-reframe`).
- **Sharpness.** Output pixels per source pixel is zoom × frame width ÷ recording width; at 1 or less nothing is upscaled. `punch_in` states this; for a crop or keyframes, work it out.
- **Callouts** go on during a zoom's hold, not during the move, because a shape does not travel with the picture. Place it from a `get_frame` of the timeline once the zoom exists.

## Check

- `get_frame` mid-hold on each zoom, large enough to read: the control or text being named is in frame and legible, and no recording edge or black shows.
- At three or four named actions, the frame at the moment the word is spoken shows that action.
- No stretch of more than a few seconds where nothing changes on screen and nobody speaks; total length against the default; what is on screen at 10 s.
- Say that zoom smoothness, and whether small text survives a platform's compression, were not checked.

## Avoid

- Zooms on everything, or never returning to the full view.
- Chasing the cursor with the zoom, which magnifies every twitch.
