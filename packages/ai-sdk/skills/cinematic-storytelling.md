---
name: cinematic-storytelling
description: Sequencing shots into a scene with no narration to follow — a product ad or brand film, a narrative scene, documentary passage, wedding or mood piece: what leads the shots, geography before detail, action and reaction, shot-size progression, screen direction, a pace that builds and releases.
tools: [map_footage, describe_footage, search_visual, get_frame, get_timeline, get_clips, list_edit_boundaries, add_clip, add_clips, split_clip, trim_clip, set_clip_crop, reorder_clips, add_transitions]
---

# Cinematic storytelling

Ordering and timing shots so pictures alone carry a scene. Recaps cut to music are `travel-montage`; ordering a spoken piece is `story-structure`; the frame a cut lands on is `cut-and-transition-grammar`. When the editor has already ordered the shots, judge only the moment inside each shot and the cuts between them.

## Decide

- **Name what the scene changes** in one line before ordering anything: who is here, what happens, what is different at the end. A shot that does not move that forward comes out, however good it looks.
- **Orient, then fragment.** Open on a shot that shows where we are and who is there, unless confusion is the point. Go closer as intensity rises, a size step or two at a time, and keep the tightest close-ups for the peak. Spend a jolt from wide straight to close-up on purpose.
- **Anticipation, action, consequence.** Show the wind-up before the event and the reaction after it, which is often the stronger half. A payoff that was set up has to be shown.
- **Complete the movement.** Enter a shot as its action begins and leave once it resolves; start and end a scene on something in motion.
- **Keep screen direction.** Stay on one side of the line between two people, and keep travel moving the same way across cuts.
- **Continuous action bridges a cut,** even across a change of place. Break it (a held wide, a stillness, a dissolve) only where a chapter really starts.
- **Hold a shot while it gives something new.** Near 3.5 s is typical, within 1–10 s; a wide runs longer than a close-up, and an exchange between faces needs at least about 1.25 s a shot.
- **Pace in runs.** Use longer shots in the setup, the shortest at the climax and longer again in the release, with neighbours close in length. One constant length reads as a slideshow.
- **Peak and release are two moments.** After the strongest image comes a quieter held shot. Restraint before a peak makes it land.
- **In an ad the product leads.** It is the subject of most shots, several of them crop-ins on it (`set_clip_crop`), with people and places around it. Actions run in the order they happen: ready, start, run.
- **A motif** earns its repeat only when its meaning has changed.
- **If it feels flat, count before decorating.** It is more often under-cut or holding stale frames than short of effects. Energy picks up past about 16 cuts a minute; far past that viewers lose the thread.

## Do

- **Know the shots first** with `map_footage`, `describe_footage` and `search_visual`, whose `facts` find a `shotSize` or a `motion` class. `get_frame { sources: [{ assetId }, …] }` puts up to 12 candidates side by side.
- **Assemble** with one `add_clips` call, `sourceStart` choosing each moment. `reorder_clips` takes every clip id on the track in the new order.
- **Read the sequence back:** the `picture` on `get_clips` rows shows the shot-size progression in one call.
- **Transitions** go only where a chapter turns: `add_transitions` with `reason: "auto"` leaves continuous cuts hard and treats a change of setting.

## Check

- `get_frame { shots: {} }`: could someone who never saw the footage tell where we are, who is there and what happened? Where it breaks, restore one orienting shot or the missing cause before adding anything else.
- `list_edit_boundaries`: every `"size_jump"`, `"jump_cut"` or `"exposure_jump"` left in is one you chose.
- `get_timeline`: the shortest shots sit at the peak, the first and last shots hold longest, and nothing is under about 1 s by accident.
- Each cut changes what the viewer knows or feels. If it does neither, the two shots are one too many.

## Avoid

- Chronological order with no cause and effect.
- Drama the footage does not support, or an order that falsifies what happened or what was said.
- A transition or effect doing work the shots should do.
