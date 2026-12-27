---
name: cinematic-storytelling
description: Sequencing shots into a scene with no narration to follow — a product ad or brand film, a narrative scene, documentary passage, wedding or mood piece: what leads the shots, geography before detail, action and reaction, shot-size progression, screen direction, a pace that builds and releases.
tools: [map_footage, describe_footage, search_visual, get_frame, get_timeline, get_clips, list_edit_boundaries, add_clip, add_clips, split_clip, trim_clip, set_clip_crop, reorder_clips, add_transitions]
---

# Cinematic storytelling

Ordering and timing shots so pictures alone carry a scene: what to show first, what to hold back, when to go closer, where the peak is. Trip recaps and destination reels cut to music are `travel-montage`; ordering the sections of a spoken piece is `story-structure`; the frame a cut lands on is `cut-and-transition-grammar`. When the editor has already ordered the shots, use this only to judge the moment inside each shot and the cuts between them. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Name what the scene changes.** One line before ordering anything: who is here, what happens, what is different at the end. A shot that does not move that forward comes out, however good it looks, because attachment to a shot is what makes a sequence slow.
- **Orient, then fragment.** Open on a shot that shows where we are and who is there, unless confusion is the point. Go closer as intensity rises and keep the tightest close-ups for the peak. Change size a step or two at a time; wide straight to close-up is a jolt, so spend it on purpose.
- **Anticipation, action, consequence.** Show the look or the wind-up before the event and the reaction after it. The reaction is often the stronger half, because it tells the viewer what the event meant. A payoff that was set up has to be shown.
- **Complete the movement.** Enter a shot as its action begins and leave once it resolves; start and end a scene on something in motion, not on a subject waiting.
- **Keep screen direction.** Stay on one side of the line between two people, so one looks left and the other right, and keep travel moving the same way across cuts. A reversal reads as the subject turning back.
- **Continuous action bridges a cut,** even across a change of place; a break in the action reads as a new chapter. Break it (a held wide, a moment of stillness, a dissolve) only where a chapter really starts.
- **Hold a shot while it gives something new.** Near 3.5 s is typical, within 1–10 s: a wide with a lot to read runs longer than a close-up, and an exchange between faces needs at least about 1.25 s a shot.
- **Pace in runs.** Longer shots in the setup, the shortest at the climax, longer again in the release, with neighbouring shots close in length so the pace moves in waves. One constant length reads as a slideshow.
- **Peak and release are two moments.** After the strongest image comes a quieter held shot. Contrast of scale, length, movement and sound is what makes a peak; restraint before it makes it land.
- **In an ad the product leads.** It is the subject of most shots, several of them crop-ins on it (`set_clip_crop`), with people and places around it. Actions run in the order they happen: ready, start, run.
- **A motif** (an object, gesture or framing that returns) earns its repeat only when its meaning has changed.
- **If it feels flat, count before decorating.** A flat passage is more often under-cut or holding stale frames than short of effects. Energy picks up past about 16 cuts a minute, a shot every 3–4 s; far past that viewers lose the thread.

## Do

- **Know the shots first.** `map_footage`, `describe_footage` and `search_visual` say what each shot shows; `search_visual` `facts` finds a size (`shotSize`: `EWS` to `ECU`) or a `motion` class. `get_frame { sources: [{ assetId }, …] }` puts up to 12 candidates side by side. `footage-intelligence` has the detail.
- **Assemble** with `add_clips`: one call, up to 50 entries, `sourceStart` choosing the moment, each entry's timeline span setting its length. `split_clip` cuts inside a take; `trim_clip` moves an edge.
- **Re-order** with `reorder_clips`: every clip id on the track, in the new order. The clips are re-laid end to end, so gaps close and nothing is lost; one call is final, so do not re-apply an instruction to its own result.
- **Read the sequence back.** `get_clips` rows carry `picture` (shot size, motion, exposure) for measured clips, which shows the size progression in one call. `list_edit_boundaries` flags each cut: `"size_jump"` (three or more size steps), `"jump_cut"`, `"exposure_jump"`, `"wb_jump"`, `"soft_in"`, `"black_in"`, with `delta.sameSetting` and `delta.motionChange`.
- **Transitions** only where a chapter turns: `add_transitions` with `reason: "auto"` leaves continuous cuts hard and treats a change of setting (see `cut-and-transition-grammar`).

## Check

- `get_frame { shots: {} }`, or `shots: { start, end }` for one passage, shows the middle of each shot in order: could someone who never saw the footage tell where we are, who is there and what happened? Where it breaks, restore one orienting shot or the missing cause before adding anything else.
- `list_edit_boundaries`: every `"size_jump"`, `"jump_cut"` or `"exposure_jump"` left in is one you chose.
- `get_timeline`: lengths vary, the shortest shots sit at the peak, the first and last shots hold longest, and nothing is under about 1 s by accident.
- Each cut changes what the viewer knows or feels. If it does neither, the two shots are one too many.
- Performance, the feel of the rhythm and the sound cannot be judged from stills; tell the editor which passage to play.

## Avoid

- Chronological order with no cause and effect.
- A beautiful shot with no job in the scene.
- An action cut before it completes, or a payoff set up and never shown.
- An accidental reversal of screen direction.
- Drama the footage does not support, or an order that falsifies what happened or what was said.
- A transition or effect doing work the shots should do.
