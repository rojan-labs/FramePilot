---
name: masking-and-compositing
description: Masks and cut-outs on request — remove a background, blur a face, hide or isolate a subject, grade part of the picture, split screen, gradients, heart/star shapes, video in text, text behind someone, tracking. The editor picks unclear targets; report flagged moments, never call a mask verified.
tools: [find_mask_targets, create_mask, remove_background, track_mask, refine_mask, create_shape_mask, mask_with_layer, style_cutout_edge, measure_subject, put_text_behind_subject, follow_subject, reframe_to_subject, get_masks, delete_mask]
---

# Masking and compositing

Limiting what a clip shows, or what an effect touches, to part of the picture. A whole-clip look is `color-grading`; ordinary text is `text-overlays`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- You choose which thing and what for; FramePilot measures where. You never give coordinates: every mask comes from a detection, a measurement, or numbers the editor typed.
- When the target is unclear, the editor chooses. `ambiguous_target`, `needs_click` and `needs_face_selection` mean FramePilot has shown them a picker: stop, say what to choose, wait. Do not pick for them or ask again more vaguely for another answer, because a mask on the wrong thing is worse than none. On `no_candidates`, tell the editor; do not mask something else.
- An exact edge (hair, hands, a composite) needs `precision: "cutout"`. A soft-edged treatment (a spotlight, a face blur, a grade) is a `shape` with `edge: "soft"`, which is immediate.
- Track anything that moves more than a little. A locked-off shot with a still subject needs no track, and a cut-out never does: it is measured on every frame.
- One mask per thing: refine the one you made instead of stacking a second.
- Only the editor's review makes a mask verified; never say it is.
- Not available, so say so and do not approximate: text or an overlay that follows a subject; filling a removed object with generated picture (a hidden region shows the track below, or black).

## Do

A clip's row says `masks: …` when it has any; `get_masks { clipId }` lists them with ids, what each limits and the moments flagged.

- `find_mask_targets { clipId, description, range }` takes the editor's own words ("everyone's faces"); `range` is optional timeline seconds. `resolved` names the candidateId(s) to use, valid for the whole run.
- `create_mask { clipId, candidateId, precision, purpose, effect, edge, shape, track }`. `purpose`: `cutout` keeps the subject, `hide` takes it out, `effect` limits an effect to it (`brighten`, `darken`, `desaturate`, `blur_to_hide`). `precision`: `cutout` (an exact edge) or `shape` (an `ellipse`, the default for a face, a `rectangle` or a `path`). `edge`: `exact`, `soft` (default), `very_soft`. `track: true` makes a shape follow its subject; `track_mask { clipId, maskId }` does that for an existing shape. `userShape` is only for numbers the editor typed; anything else is refused.
- `remove_background { clipId, candidateId }` cuts out the main subject, or the candidate you pass. A long clip is offered to the editor to start instead; say it is waiting.
- `refine_mask { clipId, maskId, … }` adjusts by intent and FramePilot picks the numbers: `edge`; `grow` (`tighter` or `looser`, one step per call); `mode` (`add`, `subtract`, `intersect`); `invert`; `space` (`frame` holds a shape still while the picture moves under it, `source` moves it with the picture again). On a mask that limits a grade or a blur, `strength` (`weaker` or `stronger`, one step per call) changes how much it does; `order` (`first` or `last`) moves a masked grade among the clip's others, which shows where they overlap.
- `create_shape_mask { clipId, preset, … }`: `split` (`side` it keeps; on the clip in front, so the clip behind shows in the other half), `mirror` (`direction`), `gradient` (`side` that stays opaque), `radial_gradient`, `heart`, `star` and `polygon` (`count` points or sides), `speech_bubble`, `arrow`, `rounded_frame` (keeps only a border band). Place it on a `candidateId` (a heart around someone), on the frame (neither), or in a `userBox` only from numbers the editor typed. `purpose`, `effect` and `edge` work as in `create_mask`: a graduated sky is `gradient`, `side: "top"`, `purpose: "effect"`, `effect: "darken"`.
- `mask_with_layer { clipId, sourceClipId or sourceTrackId, channel }`: another clip or a whole track becomes this clip's mask. `alpha` uses its shape, `luma` its brightness, `inverted-alpha` and `inverted-luma` the reverse. The source stops being drawn on its own, and its animation moves the mask. Video inside text: `add_text_layer` above the clip, then this with the text as `sourceClipId`. A shape opener: `add_shape` a `rounded-rect/filled`, `add_keyframes` its `scale` 0.4 → 1.15 (past the frame, so the corners leave it), then the same.
- `style_cutout_edge { clipId, style, preset, color }`: `outline`, `glow` or `shadow` on a cut-out (cut footage out first), sticker, photo or text. Default: none, a clean edge. An outline is one collage beat the brief asks for: once, thin (`white-outline`), `color` the film's accent; `sticker-outline` is thick. `remove: true` takes it off.
- Text behind a subject: cut-out first, then `measure_subject { clipId, start, end, text, style }` with the exact text, style and moment. It reads where the subject sits (top of the head, shoulder line, width per band), returns the `xPercent`, `yPercent` and `sizePercent` where the text reads as behind them, and never edits. Then `put_text_behind_subject { clipId, text, start, end, style }` with those values; `start`–`end` is the moment, not the shot. If no height works, follow the note (another word or size; zoom out when the head fills the width) and do not place it anyway. Unless the editor chose a font, a heavy condensed `fontFamily` (Anton, Bebas Neue) reads best. A second text overlay on the shot shares its track.
- `follow_subject` lets a mask reuse another mask's track; `reframe_to_subject` makes a wide clip's window follow a tracked shape (see `vertical-reframe`); `delete_mask` removes one mask and the grade or blur only it limited.

**By request**

- Subject cut out over a treated copy of its shot (black and white, blur, colour): the copy is refused until the front clip is cut out, so `remove_background` first. Then `add_track` type `video`, `atIndex` one past the cut-out's track (behind it); `add_clip` the same shot there, same times and `sourceStart`, taking the cut-out's crop; `apply_color_grade` on the copy; `set_track_flags` to mute that track if it has sound.
- Spotlight ("darken everything but the presenter"): `find_mask_targets`, `create_mask` with `purpose: "effect"`, `effect: "darken"`, then `refine_mask` with `invert: true`. It draws over the clip's own grade.
- Sky and face on one shot: the base grade first (`color-grading`), then one masked correction for each, `gradient` with `darken` for the sky and `brighten` on the face. A clip takes four.
- Grade only the sky, a sign, a wall: outside what the detector can name, so `needs_click`.
- Blur a face or a plate: `create_mask` with `purpose: "effect"`, `effect: "blur_to_hide"`, `track: true` if it moves; one mask per face.
- Hide a person or an object: `purpose: "hide"`, `track: true` if it moves. With nothing on a track below, say it exports as black.
- Everyone except the host: `needs_face_selection`; the editor picks the faces. Face recognition is their choice per project and off by default.

## Check

- Every result's flagged count goes in the reply in the editor's words ("3 moments need a look in the review list"). Nothing flagged means the automatic checks found nothing, not that it was reviewed.
- A spot check that agreed is a second opinion, not a review; one that could not tell put its frames on the review list; one that found the mask on the wrong thing applied nothing, so call `find_mask_targets` more specifically or ask which they mean.
- Text behind a subject, on `get_frame`: the word reads, both ends show beside the subject, the edge is clean.
- A refusal names its remedy; follow it instead of retrying. `pack_missing` means a Capability Pack only the editor can install: carry on with the rest and say it is needed.
- Not checkable by you: whether a mask holds on every frame. An untracked shape has no review list.

## Avoid

- Calling the same tool again after `pack_missing` or a cut-out waiting for the editor.
- Guessing a text overlay's height or size, or holding it for the whole clip.
