---
name: short-form-pacing
description: Pacing a short, Reel, TikTok or a punchier, faster edit — how often the picture should change by genre, information density, where to hold, speeding footage, hitting a target length and ending on the payoff. Explains tighten_clips.
tools: [get_mapped_transcript, get_timeline_summary, get_clips, list_edit_boundaries, tighten_clips, ripple_delete, trim_clip, set_clip_speed, punch_in, get_frame, render_preview]
---

# Short-form pacing

Cadence and density in a short, or in any edit asked to be faster or punchier: how often something new arrives, where to hold, how to reach a length. Pauses and fillers are `silence-and-filler-cutting`; the opening seconds are `hook-crafting`; cutting to music is `beat-synced-editing`. Not for long-form explanation, emotional passages, or footage whose brief asks for restraint. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **What the request sets is the pacing.** A length, a structure, a cut rhythm or a hold it names ("let the reveal breathe for 3 s") stands. Use the rest for what it leaves open, and say when a spec will read as dead air or as a blur.
- **Density before cuts.** Every second delivers something, builds toward something, or is a deliberate rest. Take out what does none of these (run-ups, repeats, asides, a second example) before adding a cut or a zoom, because fast cutting does not fix thin content.
- **How often the picture changes** (a cut, a new shot, a punch-in, b-roll or text arriving; common starting points). Calm talking head or tutorial: every 4–8 s. Short-form: every 2–4 s. High energy: every 1–2 s. Narrated montage: about 3.5 s a shot, within 1–10 s. An uncovered talking head rarely holds past 20–40 s. Viewers feel a step up in energy at about 16 changes a minute (one every 3.75 s); well past the genre range they say they cannot follow.
- **Each change carries something**: a new idea, an emphasis, a new shot. Put punch-ins and b-roll on meaning (the key word, the number, the turn), not on a timer.
- **Vary it.** Pace moves in waves: looser in the setup, tightest at the peak, then a hold of a second or two after the strongest line so it lands and the next burst feels faster. Shot lengths all within about 15% of their average read as machine-cut; vary where the content asks, not to move a number.
- **Shortest shot.** In a spoken piece do not cut to a shot that will be on screen under about 1.25 s, because it does not register.
- **Flat? Count before decorating.** Compare picture changes per minute with the genre range before adding effects. An automated edit errs toward too few changes more often than too many.
- **Speed.** Get length from what is cut, not from speed. A retime here also shifts the pitch of the voice, so dialogue stays within about 1.0–1.3× and a punchline stays at 1×; do not slow an energetic speaker. Speed belongs to process and waiting (`speed-ramping`).
- **Length.** As short as the idea allows, and not padded to a round number, because finishing the video is what platforms reward. A requested length is hit within about 2 s by choosing what stays. Default lengths for a short cut from a recording are in `long-to-short`.
- **Ending.** End on the payoff: the last strong word and a beat of about half a second. No sign-off, no trailing tail. A call to action is one line at most; 3 s of it is 10–15% of a 20–30 s short.

## Do

- Measure first. `get_timeline_summary` gives the duration, `list_edit_boundaries` every cut, and `get_clips` each shot's length and whether it carries keyframes. Changes per minute is cuts plus punch-ins plus overlays arriving, over the duration.
- `tighten_clips { trackId, shotSeconds }` trims every clip on the track longer than `shotSeconds` (0.1–60) to that length, keeping the opening of each shot and cutting its tail, then closes the gaps so the track runs end to end, in one patch. `start`/`end` limit it to clips wholly inside a window; `keepClipIds` leaves named shots (the first, the last, a hero shot) as they are. Use it for b-roll or montage already in order, instead of deleting a section and re-adding it.
- It is not for a track that carries speech: cutting tails severs sentences. It gives every trimmed shot the same length, so vary a few afterwards with `trim_clip`. It re-lays the whole track, so b-roll placed against particular words slides off them: tighten first, place to the words after.
- Speech is tightened with the passes in `silence-and-filler-cutting`, before any speed change, because those passes skip clips whose speed is not 1×.
- Lift a repeat or an aside with `ripple_delete` between word edges (`startSeconds`/`endSeconds` in `get_mapped_transcript`), latest range first. It shortens one track only.
- `set_clip_speed { clipId, speed }` (2 is twice as fast) resizes that clip in place and moves nothing else: a speed-up leaves a gap after it, a slow-down needs free room after it.
- For emphasis, `punch_in` with no scales animates 1.0 → 1.2 across the clip; the same value for `fromScale` and `toScale` holds it. The scales multiply a reframe already on the clip.
- Captions come after the cut is settled (`caption-design`); a later cut means regenerating them.

## Check

- `get_timeline_summary`: the duration against the target, within about 2 s when one was named.
- `get_mapped_transcript`: the hook and the payoff are intact, and under about 1 s follows the last word.
- `get_clips`: no shot under about 1.25 s in a spoken section unless it is meant; shot lengths vary; no stretch where every change is a punch-in.
- `get_frame { shots: {} }`, every shot in order on one sheet: each change of picture shows something new, no shot is soft or caught mid-blur, and no head is cut by a punch-in.
- Changes per minute sits in the genre range, and the tightest stretch is the peak, not the setup.
- Not checkable from here: whether it feels rushed or slack. A still cannot show rhythm; `render_preview`, once the edit is settled, gives the editor a pass to watch. Say the rhythm still needs playing back.

## Avoid

- Speeding everything up instead of cutting what is not needed.
- Identical shot lengths; a punch-in on every other cut.
- Speeding a punchline or the payoff.
- A machine-gun stretch the viewer cannot follow.
- Captioning before the structure settles.
- Padding to reach a length; a sign-off after the payoff.
- Overriding the pacing the editor asked for.
- Slowing everything when it feels exhausting: lengthen the most important reaction or the payoff instead.
