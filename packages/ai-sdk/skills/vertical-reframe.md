---
name: vertical-reframe
description: Making 16:9 footage vertical or square (9:16, 1:1, 4:5 for Shorts, Reels, TikTok) shot by shot — see each source as shot, then a fixed crop, a pan or a window that follows the subject; eye line and headroom, two people, blurred fill when a crop loses content, platform-safe framing.
tools: [get_frame, list_assets, set_clip_crop, reframe_pan, punch_in, add_clip, add_keyframes, apply_color_grade]
---

# Vertical reframe

Recomposing each shot when the frame's shape differs from the source's, or repairing a framing. Caption placement is `caption-design`; the pace of a short is `short-form-pacing`.

## Decide

- Reframing is composition, done per shot: every shot is looked at and aimed, because the crop a clip arrives with is only a starting point.
- Per shot, choose one of three: a fixed window for a subject that stays put; a slow constant-speed pan for a wide shot, an aerial or a subject seen crossing the frame; a window that follows a subject who moves unpredictably. Do not keyframe a window from frame-by-frame positions, because it jitters.
- When what the shot is about cannot fit the window (a group, a wide action, screen content, text across the width), or a crop would zoom past about 115%, keep the whole picture over a blurred copy of itself.
- A person: eyes about a third of the way down the frame (15–40% works), a little headroom, and room in the direction they look or travel. This leaves the lower frame for captions.
- Two people: the speaker full-frame during an answer, and a stacked split only for quick back-and-forth.
- Keep faces and anything that must be read out of the top 15%, bottom 35%, left 6% and right 13% of a vertical frame, which clears every short-form platform's interface.
- Keep subject size and position consistent across cuts so the eye does not hunt.
- Resolution is the budget. A 9:16 window from a 1920×1080 source is already a 1.8× upscale before any punch-in; a 4K source has room to move in.
- A framing the request gives ("horizon at 40%", "pan along the coastline") is found in each source and held.

## Do

- See the source first with `get_frame { assetId, sourceSeconds }`, or up to 12 as `sources`, because the timeline shows a placed clip only through its crop and hides a missed subject. Look at the start and end of a moving shot.
- `add_clip` in a portrait project gives a measured landscape source a fill crop, and the result says whether it was aimed at a subject (`subject at x 0.54–0.70`) or the centre. The measured subject is the biggest thing standing out from its background, which may not be what the shot is about; look, and re-aim. A source marked `shape: "unmeasured"` gets no crop, so crop it yourself.
- Fixed window: `set_clip_crop` with a rect of the frame's shape, or it is refused. For 9:16 from 16:9 at full height: width 0.316, height 1, x from 0 to 0.684. A smaller rect zooms in. `crop: null` restores the whole frame.
- Pan: `reframe_pan { clipId, from: { x, y }, to: { x, y } }` moves the window's centre across the clip. It eases unless `easing: "linear"` is passed, and without `to` it holds one spot. It replaces the crop and the `x`, `y` and `scale` keyframes, so a pan with a push is `reframe_pan`, then `punch_in`. A drift of 0.05–0.10 of the source width per 2 s gives a static wide shot life.
- Follow: `reframe_to_subject { clipId, maskId }` needs a tracked shape mask on the clip (a cut-out has no track), made as in `masking-and-compositing`. A mask made only as a marker changes the picture, so remove it with `delete_mask` afterwards (the keyframes stay). Without those tools or a track, pan between the positions you saw and tell the editor it is a pan, not a track.
- Blurred fill, two copies of the shot in this order. First, the clip already in the cut fills the frame as the background; blur it with `apply_color_grade { clipId, type: "blur", params: { amount: 0.06 } }` (0.05–0.08). Second, `add_clip` the same asset with the same start, end and `sourceStart` and `crop: null`, which lands in front, whole. Do not blur the front copy or add it without `crop: null`, because it would hide the background.
- Stacked split: each half is an `add_clip` of the shot with a `crop` shaped like its half of the frame, then one `y` keyframe (`add_keyframes`) of a quarter of the frame height, negative for the top half.

## Check

- `get_frame { times: […] }` at the start, middle and end of every reframed shot: the subject is inside the window throughout, eyes are not riding the top edge, the window has not settled low, no head is cut, and no caption or text sits over a face.
- `reframe_pan` and `punch_in` state the magnification. Above 1 output pixel per source pixel the picture is soft: skip the punch-in, or use the blurred fill.
- Stills cannot show how smooth a pan or a follow feels. A follow result that says steps were slowed means the subject may lead the frame there; look at those moments and tell the editor.
- If a shot goes wrong, set its crop to `null`, find the widest framing that works, then adjust one axis at a time.

## Avoid

- A fixed window on a subject who walks out of it, or a pan on one who is settled.
- Cropping out a second speaker, a product or text the shot is about.
- A split screen held through a long answer.
