---
name: masking-and-compositing
description: Masks and cut-outs on request — remove a background, blur a face, hide or isolate a subject, grade part of the picture, split screen, gradients, heart/star shapes, video in text, text behind someone, tracking. The editor picks unclear targets; report flagged moments, never call a mask verified.
tools: [find_mask_targets, create_mask, remove_background, track_mask, refine_mask, create_shape_mask, mask_with_layer, style_cutout_edge, measure_subject, put_text_behind_subject, follow_subject, reframe_to_subject, get_masks, delete_mask]
---

# Masking and compositing

Limiting what a clip shows, or what an effect touches, to part of the picture. A whole-clip look is `color-grading`; ordinary text is `text-overlays`.

## Decide

- You choose which thing and what for; FramePilot measures where. You never give coordinates: every mask comes from a detection, a measurement, or numbers the editor typed.
- When the target is unclear, the editor chooses. `ambiguous_target`, `needs_click` and `needs_face_selection` mean FramePilot has shown them a picker: stop, say what to choose, wait. Do not pick for them or ask again more vaguely, because a mask on the wrong thing is worse than none. On `no_candidates`, tell the editor; do not mask something else.
- An exact edge (hair, hands, a composite) needs `precision: "cutout"`. A soft-edged treatment (a spotlight, a face blur, a grade) is a `shape` with `edge: "soft"`, which is immediate.
- Track anything that moves more than a little. A locked-off shot with a still subject needs no track, and a cut-out never does.
- One mask per thing: refine the one you made instead of stacking a second.
- Only the editor's review makes a mask verified; never say it is.
- Not available, so say so and do not approximate: text or an overlay that follows a subject; filling a removed object with generated picture (a hidden region shows the track below, or black).

## Do

- `find_mask_targets { clipId, description, range }` takes the editor's own words ("everyone's faces"). `resolved` names the candidateId(s) to use, valid for the whole run.
- `create_mask`. `purpose`: `cutout` keeps the subject, `hide` takes it out, `effect` limits an `effect` to it (`brighten`, `darken`, `desaturate`, `blur_to_hide`). `track: true` makes a shape follow its subject; `track_mask` does that for an existing shape.
- `remove_background` offers a long clip to the editor to start instead; say it is waiting.
- `refine_mask` adjusts by intent, one step per call: `edge`, `grow`, `mode`, `invert`, `space` (`frame` holds a shape still while the picture moves under it). On a masked grade or blur, `strength` changes how much it does and `order` which draws first. `get_masks` lists a clip's masks with ids.
- `create_shape_mask`: a `split` goes on the clip in front, so the clip behind shows in the other half; `rounded_frame` keeps only a border band. Place a shape on a `candidateId` (a heart around someone) or on the frame (neither).
- `mask_with_layer` makes another clip or track this clip's mask, and the source stops being drawn. Video inside text: `add_text_layer` above the clip, then this with the text as `sourceClipId`. A shape opener: `add_shape` a `rounded-rect/filled`, `add_keyframes` its `scale` 0.4 → 1.15 (past the frame, so the corners leave it), then the same.
- `style_cutout_edge`: the default is none, a clean edge. An outline is one collage beat the brief asks for: thin by default (`width`), `color` the film's accent; `sticker-outline` is thick. `remove: true` takes it off.
- **Text behind a subject:** cut-out first, then `measure_subject { clipId, start, end, text, style }` with the exact text, style and moment, then `put_text_behind_subject` with the `xPercent`, `yPercent` and `sizePercent` it returns. `start`–`end` is the moment, not the shot. If no height works, follow the note (another word or size; zoom out when the head fills the width) and do not place it anyway. Use the film's own face at its heaviest weight (`text-overlays`).

**By request**

- Subject cut out over a treated copy of its shot (black and white, blur, colour): the copy is refused until the front clip is cut out, so `remove_background` first. Then `add_track` type `video`, `atIndex` one past the cut-out's track (behind it); `add_clip` the same shot there, same times and `sourceStart`, taking the cut-out's crop; `apply_color_grade` on the copy; `set_track_flags` to mute that track if it has sound.
- Spotlight ("darken everything but the presenter"): `create_mask` with `purpose: "effect"`, `effect: "darken"`, then `refine_mask` with `invert: true`.
- Sky and face on one shot: the base grade first (`color-grading`), then one masked correction for each, `create_shape_mask` `gradient` with `side: "top"`, `purpose: "effect"`, `effect: "darken"` for the sky and `brighten` on the face. A clip takes four.
- Grade only a sign or a wall: the detector cannot name it, so expect `needs_click`.
- Blur a face or a plate: `purpose: "effect"`, `effect: "blur_to_hide"`, `track: true` if it moves; one mask per face.
- Hide a person or an object: `purpose: "hide"`, `track: true` if it moves. With nothing on a track below, say it exports as black.
- Everyone except the host: the editor picks the faces (`needs_face_selection`).

## Check

- Every result's flagged count goes in the reply in the editor's words ("3 moments need a look in the review list"). Nothing flagged does not mean reviewed, and an untracked shape has no review list.
- When a spot check found the mask on the wrong thing, nothing was applied: call `find_mask_targets` more specifically or ask which they mean.
- Text behind a subject, on `get_frame`: the word reads, both ends show beside the subject, the edge is clean.
- `pack_missing` means a Capability Pack only the editor can install: carry on with the rest and say it is needed.

## Avoid

- Calling the same tool again after `pack_missing` or a cut-out waiting for the editor.
- Guessing a text overlay's height or size, or holding it for the whole clip.
