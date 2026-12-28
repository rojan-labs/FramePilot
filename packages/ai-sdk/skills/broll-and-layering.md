---
name: broll-and-layering
description: B-roll, cutaways and stock footage — covering a talking head or a jump cut with shots that match the words, sourcing clips and photos the editor never filmed (search_stock/add_stock, explained only here), and layered picture: picture-in-picture, split screen, blend modes.
tools: [list_assets, get_timeline, get_mapped_transcript, search_visual, get_frame, search_stock, add_stock, add_clip, add_clips, replace_clip, trim_clip, add_keyframes, set_clip_blend_mode, set_track_flags]
---

# B-roll and layering

Putting a second picture over the main one: a cutaway that shows what is being said or covers a join, stock for a shot nobody filmed, and layered looks where both pictures stay visible. Stickers, arrows and highlights are `stickers-and-callouts`; shaped or wiped splits and cut-outs are `masking-and-compositing`; finding the moment inside the editor's own footage is `footage-intelligence`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Each cutaway needs a job:** show the exact thing being named, cover a join, or add context the face cannot. A shot that only fills time, or contradicts the line, costs more trust than no b-roll. When the request says which cutaway goes where, place those and judge only the source moment and the timing.
- **On the word.** Start a cutaway within 1 s of the word it illustrates, a few frames ahead of it where the cut allows, so recognition and the word land together.
- **Length** 0.5–8 s, commonly 3–5 s; as starting points, details 1.5–3 s, establishing shots 2–4 s, reactions 1–2 s. Long enough to read, short enough that the speaker is not forgotten.
- **How much.** On a talking head, leave about 9 s of the speaker between inserts and cover around 13% of the runtime unless more is asked for; a documentary style runs to about 40%.
- **Stay on the face** for the emotional peak, the key claim and the punchline, and cover the setup and the aftermath instead, because the face is what makes those lines believed.
- **Covering a join** hides a removed pause or stumble: span the cut so the join sits inside the insert, not at its edge.
- **Sequence** a run of b-roll wide, then medium, then close, about half of it close-ups, neighbours differing in size or angle. Similar shots back to back read as one shot with a glitch in it.
- **Own footage first.** A moment from the editor's own material, a punch-in or a reframe beats stock, which looks generic beside it; on a screen recording or a product demo stock rarely belongs. Use stock when the script names something never filmed: a city exterior, an establishing shot, a texture. With nothing that fits, leave the cutaway out and say what is missing.
- **Cutaway or layered.** Fill the frame when the new picture carries the point. Use picture-in-picture when both must be watched at once (presenter and screen, reaction and event) and a split screen for a comparison. More than two pictures at once needs a reason.
- **Blend modes** are for textures and light (leaks, grain, glows), not for footage.

## Do

**Timing and source.** Read the words in timeline time with `get_mapped_transcript`. Choose the source moment before placing: `sourceStart` defaults to 0, where a camera is usually still settling, so look (`get_frame` with `assetId`) or search (`search_visual`) for the steady, in-focus part.

**Placing a cutaway.** `add_clip` or `add_clips` over existing picture puts the shot on a track in front of what it covers, opening one if needed, and fills the frame. No gap is needed, so do not append past the end of the edit to find room. It lands under stickers and text overlays, so graphics stay on top. Two placements are refused and not worth retrying nearby: the same source frames over the same moment twice (unless the copy goes behind a clip that is cut out), and a full-frame shot that would bury another cutaway end to end. `add_clips` takes up to 50 entries, all or nothing, with no `crop`. A cutaway's own sound plays over the narration: mute its track with `set_track_flags` when that track holds only cutaways (levels are `audio-polish`).

**Swapping a shot** (a better take, a logo that must go): `replace_clip { clipId, assetId, sourceStart }`, never delete and add. The new footage takes the old shot's place, length, grade, crop, movement and transitions. The result lists what was kept and what is heard now: look at the shot, because a crop was aimed at the old picture (`set_clip_crop` re-aims it).

**Stock.**
- `search_stock` takes `query` (the subject, "city skyline at dusk", not a mood), `kind` (`photo` or `video`) and an optional `orientation`, which follows the project's frame when left off. A result is a catalogue entry: a `remoteId`, title, length and size, with no path or URL to use.
- `add_stock` with `remoteId` and `kind` downloads one. With `atSeconds` it also lands there as a full-frame cutaway at its whole length (a photo at about 5 s), so `trim_clip` it. Without `atSeconds` it goes to the media bin only.
- It is refused when the clip could not hide what it covers (an unmeasured or odd-shaped source) or would bury another cutaway. That is a constraint, not a reason to try the next second: download it to the bin and place it with `add_clip`, which crops a measured clip to cover or takes your own `crop`.
- The provider is metered and a search says how many requests are left when it knows; with few left, commit to a candidate.
- Download while a search's results are in front of you: only the last couple of tool results keep their full text, and a `remoteId` lives nowhere else. Work in passes: search, take three or four, search again.
- For a sequence built from stock, download each clip to the bin first, then lay them out with one `add_clips` call once the order is known.
- Name the stock shots in your summary, so the editor is not surprised by footage they do not recognise.

**Layered picture** is `add_clip` with its own geometry; the preview shows the stack as it will export.
- `crop` is a rect of the source in 0–1 fractions `{ x, y, width, height }`, or `null` for the whole picture fitted inside the frame, its bars transparent.
- Picture-in-picture: `add_clip` with `crop: null` or a rect, then `add_keyframes` at time 0 (seconds from the clip's start): `scale` 0.3–0.45, and `x`/`y` in project pixels from the frame centre.
- Split screen: one clip per panel, each cropped to its panel's aspect and moved with an `x` or `y` keyframe. A 9:16 three-up of 16:9 shots: crop `{ x: 0.025391, y: 0, width: 0.949219, height: 1 }` gives 1080×640 panels at `y` −640, 0 and +640.
- `set_clip_blend_mode`: `normal` for footage; `screen`, `multiply`, `overlay` or `soft-light` for textures; `null` resets. Fade a designed overlay in and out with `opacity` keyframes; a hard pop-on should be a choice.
- In a portrait project a measured landscape source gets a fill crop on the way in, on its measured subject or centred when the result says so; look, and re-aim a centred one (`vertical-reframe`).

## Check

- Look through the cut with `get_frame { shots: {} }`, which shows the middle of every cutaway beside the shots around it: each one shows what the line says, steady and in focus, the subject inside the frame, close to the surrounding footage in colour and sharpness.
- `get_timeline`: every insert starts within 1 s of its word, none covers the key line, and none is left at a stock clip's full length.
- `get_frame` on each layered look: both pictures readable, nothing important hidden behind the window, captions clear of it.
- A still cannot show whether a cutaway's own sound is audible or whether its movement distracts. Say which inserts the editor should play back.

## Avoid

- B-roll as wallpaper: movement with no link to the words.
- Generic stock (skyline, handshake, typing hands) that could belong to any video.
- Stock that differs from the main footage in colour, sharpness or frame rate, or moves so much it pulls the eye.
- Every insert cut from the first second of its source, or all the same length.
- Guessing what an asset shows from its file name.
- Retrying a refused stock placement one second along.
- Twenty searches before the first download.
