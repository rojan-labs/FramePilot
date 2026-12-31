---
name: broll-and-layering
description: B-roll, cutaways and stock footage — covering a talking head or a jump cut with shots that match the words, sourcing clips and photos the editor never filmed (search_stock/add_stock, explained only here), and layered picture: picture-in-picture, split screen, blend modes.
tools: [list_assets, get_timeline, get_mapped_transcript, search_visual, get_frame, search_stock, add_stock, add_clip, add_clips, replace_clip, trim_clip, add_keyframes, set_clip_blend_mode, set_track_flags]
---

# B-roll and layering

A second picture over the main one: a cutaway, stock, or a layered look. Stickers and arrows are `stickers-and-callouts`; shaped splits and cut-outs are `masking-and-compositing`; finding a moment in the footage is `footage-intelligence`.

## Decide

- **Each cutaway needs a job:** show the exact thing being named, cover a join, or add context the face cannot. A shot that only fills time, or contradicts the line, is worse than none. When the request says which cutaway goes where, judge only the source moment and the timing.
- **On the word.** Start within 1 s of the word it illustrates, a few frames ahead of it where the cut allows.
- **Length** is 0.5–8 s, commonly 3–5 s: details 1.5–3 s, establishing shots 2–4 s, reactions 1–2 s.
- **How much.** On a talking head, leave about 9 s of the speaker between inserts and cover around 13% of the runtime unless more is asked for; a documentary style runs to about 40%.
- **Stay on the face** for the emotional peak, the key claim and the punchline, and cover the setup and the aftermath instead.
- **Covering a join:** the join sits inside the insert, not at its edge.
- **Sequence** a run of b-roll wide, then medium, then close, about half of it close-ups, neighbours differing in size or angle.
- **Own footage first.** The editor's own material, a punch-in or a reframe beats stock, and on a screen recording or product demo stock rarely belongs. Use stock when the script names something never filmed. With nothing that fits, leave the cutaway out and say what is missing.
- **Cutaway or layered.** Fill the frame when the new picture carries the point. Use picture-in-picture when both must be watched at once and a split screen for a comparison. More than two pictures at once needs a reason.
- **Blend modes** are for textures and light (leaks, grain, glows), not for footage.

## Do

- **Source moment.** Read the words with `get_mapped_transcript`, then find the steady, in-focus part (`search_visual`, or `get_frame` with `assetId`), because at `sourceStart` 0 a camera is usually still settling.
- **Placing.** `add_clip` or `add_clips` over existing picture opens a track in front, under stickers and text, so do not append past the end of the edit to find room. Two placements are refused and not worth retrying nearby: the same source frames over the same moment twice (unless the copy goes behind a cut-out clip), and a full-frame shot that would bury another cutaway. A cutaway's sound plays over the narration: mute its track with `set_track_flags` when that track holds only cutaways.
- **Swapping a shot** is `replace_clip`, never delete and add. Look at the result, because the crop was aimed at the old picture (`set_clip_crop` re-aims it).
- **Stock.** `search_stock` takes the subject, not a mood, and is metered. `add_stock` with `atSeconds` lands a full-frame cutaway at its whole length, so `trim_clip` it. If that is refused because the clip could not hide what it covers, download it to the bin and place it with `add_clip` and your own `crop`. Download while a search's results are in front of you, because older results lose their text and a `remoteId` lives nowhere else: search, take three or four, search again. A sequence built from stock goes to the bin first, then down in one `add_clips`. Name the stock shots in your summary.
- **Picture-in-picture:** `add_clip` with `crop: null` (the whole picture, bars transparent) or a rect, then `add_keyframes` at time 0: `scale` 0.3–0.45, and `x`/`y` in project pixels from the frame centre.
- **Split screen:** one clip per panel, each cropped to its panel's aspect and moved with an `x` or `y` keyframe. A 9:16 three-up of 16:9 shots: crop `{ x: 0.025391, y: 0, width: 0.949219, height: 1 }` gives 1080×640 panels at `y` −640, 0 and +640.
- `set_clip_blend_mode`: `screen`, `multiply`, `overlay` or `soft-light` for textures. Fade a designed overlay in and out with `opacity` keyframes.
- In a portrait project a landscape source gets a fill crop on the way in. Look, and re-aim one the result calls centred (`vertical-reframe`).

## Check

- `get_frame { shots: {} }`: each cutaway shows what the line says, steady and in focus, the subject inside the frame, close to the surrounding footage in colour and sharpness.
- `get_timeline`: no insert covers the key line or is left at a stock clip's full length.
- `get_frame` on each layered look: both pictures readable, nothing important behind the window, captions clear of it.
- Say which inserts the editor should play back for sound and distracting movement.

## Avoid

- B-roll as wallpaper: movement with no link to the words.
- Generic stock (skyline, handshake, typing hands) that could belong to any video, or that moves so much it pulls the eye.
- Every insert cut from the first second of its source, or all the same length.
- Twenty searches before the first download.
