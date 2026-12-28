---
name: motion-design
description: Motion across a whole piece — animated or kinetic titles, graphics and zooms that should feel like one design: choosing a motion language for the brief, presets or keyframes, what earns a move, durations and easing, loops, restraint, a brief's motion rules. A single move is keyframe-animation.
tools: [get_timeline, get_frame, set_element_animation, add_keyframes, remove_keyframes, punch_in, detect_beats]
---

# Motion design

The motion language of a piece (which elements move, how they enter, hold and leave, and how that stays the same from the first graphic to the last), for a graphics package, repeated titles and callouts, "make the motion consistent" or "make it feel animated". The values of one move are `keyframe-animation`; what a title or callout says and where it sits is `text-overlays` and `stickers-and-callouts`; retimes are `speed-ramping`. A brief's motion rules (entry and exit lengths, easing, "every in and out on a beat", "no bounce", the most elements on screen at once) are the vocabulary: apply them uniformly. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Choose a motion language for this piece.** The register sets it, read from the brief and the footage: hard cuts and short slides landing on the beat for energetic sport and action, pops for social and chat, slow fades and drifts for documentary, luxury and anything contemplative, abrupt cuts and flicker for brutalist or glitch work, a bounce for kids and comedy. Decide it before the first element, say it in your plan, and give it to every element. A brief that asks for something animated, dynamic or kinetic is asking you to commit to a language and carry it through; leaving everything still does not answer it.
- **Presets or keyframes.** `set_element_animation` presets are a fast, consistent language and suit most pieces. Hand keyframes (`add_keyframes`) are for what the presets do not have: a specific easing or travel, a scale-and-settle on a hero title, a move timed across several beats. One hero moment built by hand inside a preset language is a choice, not an inconsistency.
- **Every move points at something.** A move lands the eye on a word, a product, a face or a new piece of information. When nothing new is being said or shown the move is noise, and leaving the frame still is a design decision.
- **One language per video.** One or two entrances for the whole film, one exit, one emphasis, the same for every element of a role, because consistency is what makes simple animation look designed. A different entrance on each title reads as templates stacked together.
- **Durations.** Quick moves take about 0.3–0.5 s: entrances, exits, a punch on a word. Deliberate moves take about 0.8–1.5 s: a push that settles. A slow push, or a drift on a still, spans the whole shot instead of moving and then sitting. An exit is no longer than its entrance, and a move never eats the reading time: the hold in `text-overlays` starts when the entrance ends.
- **Ease every move.** Start slow, move fast, settle; constant-speed motion reads as mechanical. Ease-out for something arriving, ease-in for something leaving, ease-in-out for camera-like pushes and drifts.
- **Hierarchy.** The hero element may travel further and take longer; supporting elements travel less and settle sooner. Related elements enter in sequence with small offsets, not all at once.
- **Together in, together out.** Elements that enter as a group leave as a group; staggered exits look like a mistake.
- **Restraint.** Motion that runs while the viewer is reading competes with the reading, so one thing moves at a time and at most one loop is on screen. Prefer opacity, position and scale to rotation, and keep graphics still across a busy transition.
- **On the beat.** A beat-landed entrance starts on the beat, not near it.

## Do

- `set_element_animation` gives a sticker, shape, text overlay or picture on an overlay track an in and an out (`fade`, `pop`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe`, `blur`) and one loop (`pulse`, `float`, `wiggle`, `bounce`, `spin`, `blink`). Each kind runs its own 0.4–0.6 s, capped at half the clip, unless `seconds` says otherwise. Its curves are already eased and there is no easing argument. A null removes an in, out or loop; what is left out stays as it is.
- `add_keyframes` animates `scale`, `x`, `y`, `rotation` and `opacity`, in seconds from the clip's start. Easing belongs to the keyframe a move starts from and is linear unless given (`ease-in`, `ease-out`, `ease-in-out`, `hold`), so pass one on every keyframe that starts a move. It is the route when a specified easing or travel matters; `remove_keyframes` takes a move off again.
- `punch_in` runs 1.0 to 1.2, ease-in-out, across the whole clip unless told otherwise (`fromScale`, `toScale`, `easing`, `startTime`, `endTime`), and multiplies any zoom the clip already has.
- A loop is keyframes on one property (pulse: scale; float and bounce: y; wiggle and spin: rotation; blink: opacity). It is refused when that property is already keyframed, and it covers the clip as it is now: set it again after lengthening the clip.
- Captions take none of this; their motion is the caption style's animation (`caption-design`).
- There is no path or stroke drawing, no word-by-word or per-letter movement on text overlays (letter by letter there is only the `typewriter` in, covered by `text-overlays`), and no motion blur on moving graphics. Build the nearest honest version and name the simplification.
- Beat-landed entrances: `detect_beats` on the placed music, then start the element on a time it gives.
- Order of work: list the element roles, give each its in, out and emphasis, animate one representative, look at it, then give the rest the same values.

## Check

- Count the entrances across the film (two at most). Repeated roles carry identical values: stickers and shapes show their in, out and loop on their timeline rows.
- `get_frame` just after an entrance ends and again mid-hold: the element has settled inside the frame, is readable, and collides with nothing. Text stays readable for its whole hold.
- No element is still animating in when its words are spoken or its target is named.
- A still shows one instant. Smoothness, and how a move feels at speed, cannot be judged from frames: say so and leave that judgment to the editor's preview.

## Avoid

- Motion as filler: zooms, shakes and bounces on everything.
- The same `fade` or `pop` on every piece by habit, or a still frame when the brief asked for motion.
- A different entrance, easing or duration for each element of one role.
- Constant-speed moves.
- Entrances longer than the text can afford, or text read while it is still moving.
- Everything arriving at once, or leaving one piece at a time.
- Several loops on screen, or a loop on something the viewer has to read.
- Promising path animation, letters that move one by one, or motion blur.
- Animating to rescue an unclear layout; fix the layout first, then remove the lowest-priority motion.
