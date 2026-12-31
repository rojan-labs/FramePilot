---
name: motion-design
description: Motion across a whole piece — animated or kinetic titles, graphics and zooms that should feel like one design: choosing a motion language for the brief, presets or keyframes, what earns a move, durations and easing, loops, restraint, a brief's motion rules. A single move is keyframe-animation.
tools: [get_timeline, get_frame, set_element_animation, add_keyframes, remove_keyframes, punch_in, detect_beats]
---

# Motion design

How elements enter, hold and leave, the same from the first graphic to the last. The values of one move are `keyframe-animation`; what a title or callout says and where it sits is `text-overlays` and `stickers-and-callouts`. A brief's motion rules (entry and exit lengths, easing, "every in and out on a beat", "no bounce") are the vocabulary: apply them uniformly.

## Decide

- **Choose a motion language for this piece.** Read the register from the brief and the footage: hard cuts and short slides landing on the beat for energetic sport and action, pops for social and chat, slow fades and drifts for documentary, luxury and anything contemplative, abrupt cuts and flicker for brutalist or glitch work, a bounce for kids and comedy. Decide it before the first element, say it in your plan, and give it to every element. A brief that asks for something animated, dynamic or kinetic is asking you to commit to a language and carry it through; leaving everything still does not answer it.
- **Presets or keyframes.** `set_element_animation` presets are a fast, consistent language and suit most pieces. `add_keyframes` is for a specific easing or travel, a scale-and-settle on a hero title, or a move timed across several beats. One hero moment built by hand inside a preset language is a choice, not an inconsistency.
- **Every move points at something:** a word, a product, a face or a new piece of information. When nothing new is being said or shown the move is noise, and leaving the frame still is a design decision.
- **One language per video.** One or two entrances for the whole film, one exit, one emphasis, the same for every element of a role. A different entrance on each title reads as templates stacked together.
- **Durations.** Entrances, exits and a punch on a word take about 0.3–0.5 s; a push that settles takes 0.8–1.5 s; a slow push or a drift on a still spans the whole shot. An exit is no longer than its entrance, and the hold in `text-overlays` starts when the entrance ends.
- **Ease every move.** Ease-out for something arriving, ease-in for something leaving, ease-in-out for camera-like pushes and drifts. Constant-speed motion reads as mechanical.
- **Hierarchy.** The hero element may travel further and take longer; supporting elements travel less and settle sooner. Related elements enter in sequence with small offsets, and a group that enters together leaves together.
- **Restraint.** One thing moves at a time and at most one loop is on screen, never on something the viewer has to read. Prefer opacity, position and scale to rotation, and keep graphics still across a busy transition.

## Do

- Order of work: list the element roles, give each its in, out and emphasis, animate one representative, look at it, then give the rest the same values.
- `set_element_animation` runs each in and out for 0.4–0.6 s, capped at half the clip, unless `seconds` says otherwise. Its curves are already eased, with no easing argument.
- `add_keyframes` easing belongs to the keyframe a move starts from and is linear unless given, so pass one on every keyframe that starts a move.
- A loop uses keyframes on one property (pulse: scale; float and bounce: y; wiggle and spin: rotation; blink: opacity) and is refused when that property is already keyframed. Set it again after lengthening the clip.
- Captions take none of this; their motion is the caption style's animation (`caption-design`).
- There is no path or stroke drawing, no word-by-word or per-letter movement on text overlays (only the `typewriter` in), and no motion blur on moving graphics. Build the nearest honest version and name the simplification.
- A beat-landed entrance starts on a time `detect_beats` gives for the placed music, not near it.

## Check

- Count the entrances across the film (two at most). Repeated roles carry identical values.
- `get_frame` just after an entrance ends and again mid-hold: the element has settled inside the frame, is readable, and collides with nothing.
- No element is still animating in when its words are spoken or its target is named.
- Smoothness and how a move feels at speed are for the editor's preview; say so.

## Avoid

- Motion as filler: zooms, shakes and bounces on everything.
- The same `fade` or `pop` on every piece by habit, or a still frame when the brief asked for motion.
- Everything arriving at once, or leaving one piece at a time.
- Animating to rescue an unclear layout; fix the layout first, then remove the lowest-priority motion.
