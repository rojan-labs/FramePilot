---
name: keyframe-animation
description: Zooms, punch-ins, slow pushes, pans, Ken Burns on photos, rotation and opacity moves on a clip — which keyframe properties and easing names exist, clip-relative timing, how big and how long a move should be, and building the exact values an editor specifies.
tools: [get_clip, add_keyframes, remove_keyframes, punch_in, get_frame]
---

# Keyframe animation

Motion on a clip's own picture. Entrances and loops for text overlays, stickers and shapes are `motion-design`; moving a crop window across a wider source is `vertical-reframe`; changing speed is `speed-ramping`.

## Decide

- A move needs a target: a word, a face, a product, a detail. With nothing new said or shown a zoom is noise, and a static shot is a valid choice.
- A punch-in on a cut works at scale 1.15–1.3. A smaller change reads as a mistake instead of a new shot; go past 1.3 only when the source has resolution to spare. Return to the wide framing at a sentence break.
- An eased punch inside a shot takes about 0.3–0.5 s to read as quick and 0.8–1.5 s to read as deliberate.
- A slow push for tension or focus spans the whole line or shot with a small total change (around 1.0 to 1.1), so it is still moving when the cut comes.
- Stills: 4–8 s each with a scale change of about 5–6% spanning the whole hold, because a move that finishes early leaves a dead frame. Push in to make a person the subject; pan to travel between two subjects.
- Ease every move that starts or stops on screen: `ease-out` for a punch that settles, `ease-in-out` for a camera-like move, `hold` for a deliberate step. A drift that spans the whole shot can run `linear`.
- One property leads. Scale with a small position correction is one move; scale, rotation and position all travelling at once has no hierarchy.
- Values the request names are built as given: "106% → 100% over 14 frames, ease-in-out" is scale 1.06 → 1.0 across 14 ÷ fps seconds.

## Do

- `add_keyframes` animates `scale` (1 = as fitted or cropped to the frame), `x` and `y` (project pixels from the frame centre; positive is right and down), `rotation` (degrees), `opacity` (0–1), and `scaleX`/`scaleY` only when a stretch or squash is asked for.
- Times are seconds from the clip's start. Read the clip's length with `get_clip` and keep every keyframe inside it.
- A keyframe's `easing` shapes the move from it to the next keyframe and is `linear` when omitted. Before the first keyframe and after the last, the value holds.
- One keyframe sets a constant value for the whole clip; a move needs two. An instant punch inside a clip is two keyframes with `hold` on the first.
- `add_keyframes` only adds. To change or undo a move, clear the property first with `remove_keyframes`.
- `punch_in` is the standard zoom: 1.0 → 1.2, `ease-in-out`, over the whole clip unless told otherwise. On a clip reframed with `reframe_pan` keep both scales at 1 or above, or the call is refused.
- A clip reframed with `reframe_pan` or `reframe_to_subject` carries its window as `x`, `y` and `scale` keyframes, so do not write those with `add_keyframes`; `punch_in`, `opacity` and `rotation` are free.
- Scale grows from the frame centre, so an off-centre face slides outward. Hold it in place with `x` and `y` keyframes on the same times and easing, each minus the face's offset from the centre × (scale − 1).
- Caption clips refuse keyframes. Text overlays accept `punch_in`.

## Check

- `get_frame` at the start, middle and end of each move: the subject stays in frame, nothing that matters leaves the edges, and no black shows at a frame edge.
- `punch_in` states how far the source is magnified. Above 1 output pixel per source pixel the picture softens; choose a smaller scale unless the push matters more than sharpness.
- The move lands on the word or action it was built for: the clip's start plus the keyframe time is the timeline time to compare.
- Say the move was checked on frames, not in motion, unless a preview was watched.
- If a move distracts, reduce its size before changing its timing; if it still distracts, remove it.

## Avoid

- Motion on every shot.
- Timeline times where clip-relative times belong.
