---
name: screen-recording-demos
description: Screen recordings, product demos, SaaS walkthroughs and software tutorials — zooming to where the action is and back out, cutting loading and dead time, speeding through waits, highlighting what is not obvious, opening on the result, and keeping narration and picture in step.
tools: [get_frame, get_mapped_transcript, get_timeline, split_clip, ripple_delete, remove_silences, set_clip_speed, set_clip_speed_ramp, punch_in, add_keyframes, set_clip_crop, reframe_pan, add_shape, search_elements, set_element_animation]
---

# Screen recording demos

Editing a recording of a screen: a product demo, a SaaS walkthrough, a software tutorial. The picture is an interface with small text and a cursor, so the work is directing the eye and removing waiting. Each craft's detail is in `stickers-and-callouts` (boxes, arrows, badges), `keyframe-animation` (move values), `speed-ramping` (retimes), `silence-and-filler-cutting` (pauses) and `caption-design`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Open on the problem or the result.** Within about 10 s the viewer knows what this solves or has seen the finished state. Logins, setup and "today I'm going to" go.
- **Length.** A product demo runs about 60–90 s and a tutorial 3–6 min: as short as possible, as long as the steps need. When it runs over, drop steps before rushing the ones that stay.
- **Cut dead time.** Loading, hunting for a menu, typing, retyping and mistakes come out. A wait whose length matters (an upload, a build) is sped through, commonly at 2–4×; any other wait is cut straight to the result.
- **Zoom to the action, then back out.** Zoom when the viewer has to read something or see a click. A common starting point: 1.5–2×, eased over 0.35–0.5 s, held at least about 1 s for a click and 1.5–2 s for text (never under 0.6 s), then eased back out so the layout returns. At most about one zoom every 3–4 s, or the viewer loses where they are. No zoom on full-screen video, on a dashboard whose whole layout is the point, or across horizontal scrolling.
- **Stay within the source.** 1.5–2× suits a recording larger than the frame (1440p or 4K in a 1080p edit) and 3× needs 4K. When the recording is the frame's size every zoom is an upscale: keep near 1.5× and expect softer text.
- **Callouts only for what is not obvious**, one at a time: a highlight box on the control being named, numbered badges for steps. A zoom already points, so a box inside a zoom is usually one too many.
- **Narration and picture in step.** The click or result the voice names is on screen while it is named; a cut takes the same stretch out of both.
- **Show the product.** A punch-in or reframe of the recording itself beats stock footage, which pulls a demo away from the thing being demonstrated.

## Do

- **Order.** Cut and retime first, then zoom, then callouts and captions: zoom keyframes count from their clip's start and callouts sit at timeline times, so a later cut slides both off their target.
- **Look large.** `get_frame` returns a small image in which interface text cannot be read; pass `maxDimension` up to 1280 to find a button or read a label. Positions come from looking: nothing detects clicks, cursors or controls.
- **Dead time.** `remove_silences` cuts stretches with no sound, which in a narrated recording means nobody is talking, not that nothing is happening: a silent second where the result appears is content, so check what the long silences show. A wait under continuing narration is found by looking and cut with `ripple_delete` (one track, a range in timeline time). Both tools cut one recording or track: when voice and screen are separate files, take the same range out of both or they slide apart. `tighten_clips` is the wrong tool: it keeps each clip's opening and cuts its tail, where the result appears.
- **Speeding a wait.** `split_clip` at both ends and `set_clip_speed` on the middle piece. Its sound speeds up and rises in pitch with it, so only where nobody speaks. The piece shortens and leaves a gap after it: close it with `ripple_delete` over the gap. An eased version is `set_clip_speed_ramp` (see `speed-ramping`).
- **Instant zoom on a cut.** `split_clip` at the in and out moments, then `set_clip_crop` on the middle piece: `{x, y, width, height}` as fractions of the source from its top-left. For a recording with the frame's shape `width` and `height` are both 1 ÷ zoom (0.5 for 2×); a rectangle of another shape is refused.
- **Eased zoom.** `add_keyframes` on `scale`, `x` and `y` together, four keyframes each (rest, zoomed, zoomed, rest), times in seconds from the clip's start, with `ease-in-out` on each keyframe that starts a move, since easing is linear unless given. `x` and `y` are project pixels from the frame centre and move the picture. On a recording that fills the frame, a point at fractions (fx, fy) of the frame is centred at scale s by x = (0.5 − fx) × s × frame width and y = (0.5 − fy) × s × frame height. Keep x within ±(s − 1) × width ÷ 2 and y within ±(s − 1) × height ÷ 2, or the recording's edge enters the frame: a target near a corner is brought in only as far as that limit.
- `punch_in` zooms on the frame centre only (1.0 to 1.2 across the whole clip unless `toScale`, `startTime` and `endTime` say otherwise) and multiplies any zoom already there. `reframe_pan` is for a recording whose shape differs from the frame and is refused when they match; in a vertical cut it holds a window about a third of a 16:9 recording's width on the active panel (see `vertical-reframe`).
- **Sharpness.** Output pixels per source pixel is zoom × frame width ÷ recording width (the source media list gives each file's size); at 1 or less nothing is upscaled. `punch_in` states this in its result; a crop or keyframes do not, so work it out.
- **Callouts** go on during a zoom's hold, not during the move: a shape is placed in percent of the output frame and does not travel with the picture. Place it from a `get_frame` of the timeline at that moment, once the zoom exists (`add_shape`, `search_elements`, `set_element_animation`).

## Check

- `get_frame` mid-hold on each zoom, large enough to read: the control or text being named is in frame and legible, and no recording edge or black shows.
- Each zoom moves in 0.35–0.5 s, holds at least 1 s (1.5–2 s for text) and returns to rest.
- Sync after cutting: at three or four named actions, the frame at the moment the word is spoken shows that action.
- No stretch of more than a few seconds where nothing changes on screen and nobody speaks; total length against the default; what is on screen at 10 s.
- Not checkable from here: how smooth a zoom feels in motion, and whether small text survives a platform's compression. Say so.

## Avoid

- Opening on a login, a desktop or an introduction.
- Loading, hunting and retyping left in.
- Zooms on everything, a second apart, or never returning to the full view.
- Zooming past what the recording resolves: soft, pixelated text.
- Chasing the cursor with the zoom, which magnifies every twitch.
- Several callouts at once, or one on what is already obvious.
- The voice describing a step the picture has already left.
- Stock footage in place of the product.
