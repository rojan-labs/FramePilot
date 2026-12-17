---
name: keyframe-animation
description: Zooms, punch-ins, slow pushes, pans, Ken Burns on photos, rotation and opacity moves on a clip — which keyframe properties and easing names exist, clip-relative timing, how big and how long a move should be, and building the exact values an editor specifies.
tools: [get_clip, add_keyframes, remove_keyframes, punch_in, get_frame]
---

# Keyframe animation

Motion on a clip's own picture: scale, position, rotation and opacity over time. Entrances and loops for text overlays, stickers and shapes are `motion-design`; moving a crop window across a wider source is `vertical-reframe`; changing speed is `speed-ramping`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- A move needs a target: a word, a face, a product, a detail. With nothing new said or shown a zoom is noise, and a static shot is a valid choice.
- A punch-in on a cut (the same framing either side, to hide a jump or stress a line) works in a range of scale 1.15–1.3. A smaller change tends to read as a mistake instead of a new shot; go past 1.3 only when the source has resolution to spare. Return to the wide framing at a sentence break.
- An eased punch inside a shot takes about 0.3–0.5 s to read as quick and 0.8–1.5 s to read as deliberate.
- A slow push for tension or focus spans the whole line or the whole shot with a small total change (around 1.0 to 1.1), so it is still moving when the cut comes.
- Stills: a common starting point is 4–8 s each with a scale change of about 5–6% (1.0 to 1.06) spanning the whole hold, because a move that finishes early leaves a dead frame. Push in to make a person the subject; pan to travel between two subjects.
- Ease every move that starts or stops on screen, because a constant-speed move with a hard start reads as mechanical: `ease-out` for a punch that settles, `ease-in-out` for a camera-like move, `hold` for a deliberate step. A drift that spans the whole shot can run `linear`, so the shot is already moving on its first frame and the cut is less visible.
- One property leads. Scale with a small position correction is one move; scale, rotation and position all travelling at once has no hierarchy.
- Values and timings the request names are built as given: "106% → 100% over 14 frames, ease-in-out" is scale 1.06 → 1.0 across 14 ÷ fps seconds.

## Do

- Properties: `scale` (1 = the clip as it is fitted or cropped to the frame), `x` and `y` (project pixels from the frame centre; positive `x` is right, positive `y` is down), `rotation` (degrees), `opacity` (0–1), and `scaleX`/`scaleY` (stretch one axis, 1 = none, only when a stretch or squash is asked for). Scale and stretch stay above 0. Nothing else animates.
- Times are seconds from the clip's start, not timeline time. Read the clip's length with `get_clip` and keep every keyframe inside it. A retime that changes a clip's length stretches its keyframes with it.
- `add_keyframes { clipId, keyframes: [{ time, property, value, easing }] }`. Easing names, with hyphens: `linear` (the default when omitted), `ease-in`, `ease-out`, `ease-in-out`, `hold`, `bezier` (a smooth S-curve). A keyframe's easing shapes the move from it to the next keyframe. Before the first keyframe and after the last, the value holds.
- One keyframe sets a constant value for the whole clip (a picture's size or position, a held punch). A move needs two. An instant punch inside a clip is two keyframes with `hold` on the first: the value steps at the second.
- `add_keyframes` only adds. To change or undo a move, clear the property first with `remove_keyframes { clipId, targets: [{ property }] }`; add `time` to a target to remove one keyframe.
- `punch_in { clipId, fromScale, toScale, easing, startTime, endTime }` is the standard zoom: 1.0 → 1.2, `ease-in-out`, over the whole clip unless told otherwise. Its scales multiply the zoom the clip already has, so on a clip reframed with `reframe_pan` it pushes in on top of the pan and the pan keeps moving; keep both scales at 1 or above there, because below it the picture stops filling the frame and the call is refused.
- A clip reframed with `reframe_pan` or `reframe_to_subject` carries its window as `x`, `y` and `scale` keyframes. Writing those with `add_keyframes` fights the reframe; `punch_in`, `opacity` and `rotation` are free.
- Scale grows from the frame centre, so an off-centre face slides outward as it grows. Hold it in place with `x` and `y` keyframes on the same times and easing, each minus the face's offset from the centre × (scale − 1).
- Caption clips refuse keyframes, since their motion is the caption style. Text overlays accept `punch_in`.

## Check

- `get_frame` at the start, middle and end of each move: the subject stays in frame, nothing that matters leaves the edges, and no black shows at a frame edge.
- The result of `punch_in` states how far the source is magnified. Above 1 output pixel per source pixel the picture is upscaled and softens; choose a smaller scale unless the push matters more than sharpness.
- The move lands on the word or action it was built for: the clip's start plus the keyframe time is the timeline time to compare.
- Not checkable from stills: whether the speed of a move feels right. Say it was checked on frames, not in motion, unless a preview was watched.
- If a move distracts, reduce its size before changing its timing; if it still distracts, remove it.

## Avoid

- Motion with no target, or on every shot.
- Timeline times where clip-relative times belong, and keyframes past the clip's end.
- A constant-speed move that starts or stops on screen.
- A punch too small to read, or large enough to soften the picture.
- Redoing a move with `add_keyframes` without clearing the old keyframes.
- Overwriting a reframe's `x`, `y` or `scale`.
- A move that ends before the shot does.
