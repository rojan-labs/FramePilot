---
name: vertical-reframe
description: Making 16:9 footage vertical or square (9:16, 1:1, 4:5 for Shorts, Reels, TikTok) shot by shot — see each source as shot, then a fixed crop, a pan or a window that follows the subject; eye line and headroom, two people, blurred fill when a crop loses content, platform-safe framing.
tools: [get_frame, list_assets, set_clip_crop, reframe_pan, punch_in, add_clip, add_keyframes, apply_color_grade]
---

# Vertical reframe

Recomposing each shot when the frame's shape differs from the source's: 16:9 into 9:16, 1:1 or 4:5, or repairing a framing. Caption placement is `caption-design`; the pace of a short is `short-form-pacing`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- Reframing is composition, done per shot: every shot is looked at and aimed, because the crop a clip arrives with is a starting point: it holds a subject that was measured, and is only the centre where none was.
- Per shot, choose one of three: a fixed window for a subject that stays put; a slow constant-speed pan for a wide shot, an aerial or a subject seen crossing the frame; a window that follows a subject who moves unpredictably. Do not keyframe a window from frame-by-frame positions, because a window that chases raw detections jitters.
- When what the shot is about cannot fit the window (a group, a wide action, screen content, text across the width), keep the whole picture over a blurred copy of itself instead of cropping it out. Do the same when a crop would zoom past about 115%.
- A person: a common starting point is eyes about a third of the way down the frame (15–40% works), a little headroom, and room in the direction they look or travel. This leaves the lower frame for captions.
- Two people: the speaker full-frame during an answer, and a stacked split only for quick back-and-forth, since a split held for most of a minute is tiring.
- Keep faces and anything that must be read out of the top 15%, bottom 35%, left 6% and right 13% of a vertical frame. That box clears the interface of every short-form platform.
- Keep subject size and position consistent across cuts so the eye does not hunt.
- Resolution is the budget. A 9:16 window from a 1920×1080 source is 607 px wide shown at 1080, a 1.8× upscale before any punch-in; a 4K source has room to move in.
- A framing the request gives ("horizon at 40%", "pan along the coastline") is found in each source and held.

## Do

- See the source first. `get_frame { assetId, sourceSeconds }` shows a file as shot, whole and uncropped. The timeline shows a placed clip only through its crop, and the part the crop hides is where a missed subject is. `get_frame { sources: [{ assetId, sourceSeconds }] }` puts up to 12 sources on one numbered sheet. Look at a moving subject at the start and end of the shot.
- `add_clip` in a portrait project gives a measured landscape source a fill crop, because the renderer fits and would otherwise show bars. The result says what each crop was aimed at: the subject's place in the source (`subject at x 0.54–0.70`, fractions of its width), or the centre when no subject was found or measured. `list_assets` and `get_clip` give the same place. A measured subject is the biggest thing standing out from its background, which may not be what the shot is about; look, and re-aim a centred one. A source that `list_assets` shows as `shape: "unmeasured"` gets no crop, so crop it yourself.
- Fixed window: `set_clip_crop { clipId, crop: { x, y, width, height } }` in fractions (0..1) of the source from its top-left corner. The rect needs the frame's shape or it is refused (the refusal gives the size that fills); `allowLetterbox: true` only when bars are wanted; `crop: null` restores the whole frame. For 9:16 from 16:9 at full height: width 0.316, height 1, x from 0 to 0.684. Move x and y to reframe; a smaller rect zooms in.
- Pan: `reframe_pan { clipId, from: { x, y }, to: { x, y } }` gives the window's centre as fractions of the source (x 0 left to 1 right; y 0 top to 1 bottom, 0.5 when omitted), moving from one to the other over the clip. It eases unless `easing: "linear"` is passed; `startTime` and `endTime` (clip-relative seconds) narrow it; without `to` it holds one spot. It fills the frame at the smallest zoom that covers it and replaces the clip's crop and its `x`, `y` and `scale` keyframes, so pan first. A `punch_in` afterwards multiplies the pan's zoom while the window keeps moving, so a pan with a push is two calls. A drift of 0.05–0.10 of the source width per 2 s gives a static wide shot life.
- Follow: `reframe_to_subject { clipId, maskId }` reads the track of a tracked shape mask on the clip (a cut-out has no track) and writes smoothed keyframes at the fill zoom, replacing crop and keyframes as a pan does. Making that mask is in `masking-and-compositing`; one made only as a marker changes the picture, so remove it with `delete_mask` afterwards (the keyframes stay). Without those tools or a track, pan between the positions you saw and tell the editor it is a pan, not a track.
- Blurred fill, two copies of the shot in this order. First, the clip already in the cut is the background and fills the frame; blur it with `apply_color_grade { clipId, type: "blur", params: { amount: 0.06 } }` (0.05–0.08; `amount: 0` removes it). Second, `add_clip` the same asset with the same start, end and sourceStart and `crop: null`: it lands on a new track in front, the whole picture fitted (1920×1080 becomes 1080×607), its bars showing the blur. Do not blur the front copy or add it without `crop: null`, because it would fill the frame and hide the background. The shot is now two clips; trim or move both.
- Stacked split: each half is an `add_clip` of the shot with a `crop` shaped like its half of the frame, then one `y` keyframe (`add_keyframes`, in project pixels) of a quarter of the frame height, negative for the top half.

## Check

- `get_frame { times: […] }`, up to 12 moments on one sheet, at the start, middle and end of every reframed shot: the subject is inside the window throughout, eyes are not riding the top edge, the window has not settled low, no head is cut.
- Captions and text overlays do not sit over a face and stay inside the safe box.
- The result of `reframe_pan` and `punch_in` states the magnification. Above 1 output pixel per source pixel the picture is upscaled and soft: skip the punch-in, or use the blurred fill.
- Not checkable from stills: how smooth a pan or a follow feels. A follow result that says steps were slowed means the subject may lead the frame there; look at those moments and tell the editor.
- If a shot goes wrong, set its crop to `null`, find the widest framing that works, then adjust one axis at a time.

## Avoid

- Leaving a crop the result calls centred without looking at its source.
- Judging a framing from the timeline's cropped view.
- A fixed window on a subject who walks out of it, or a pan on one who is settled.
- A hand-keyframed window that follows every twitch.
- Cropping out a second speaker, a product or text the shot is about.
- A head cut at the top edge, or a face under the captions or the platform's buttons.
- A punch-in stacked on a window that is already an upscale.
- A split screen held through a long answer.
