---
name: short-form-pacing
description: Pacing a short, Reel, TikTok or a punchier, faster edit — how often the picture should change by genre, information density, where to hold, speeding footage, hitting a target length and ending on the payoff. Explains tighten_clips.
tools: [get_mapped_transcript, get_timeline_summary, get_clips, list_edit_boundaries, tighten_clips, ripple_delete, trim_clip, set_clip_speed, punch_in, get_frame, render_preview]
---

# Short-form pacing

How often something new arrives, where to hold, how to reach a length. Pauses and fillers are `silence-and-filler-cutting`; the opening seconds are `hook-crafting`; cutting to music is `beat-synced-editing`. Not for long-form explanation, emotional passages, or footage whose brief asks for restraint.

## Decide

- **What the request sets is the pacing.** A length, a structure, a cut rhythm or a hold it names stands. Say when a spec will read as dead air or as a blur.
- **Density before cuts.** Every second delivers something, builds toward something, or is a deliberate rest. Take out run-ups, repeats, asides and a second example before adding a cut or a zoom, because fast cutting does not fix thin content.
- **How often the picture changes** (a cut, a punch-in, b-roll or text arriving). Calm talking head or tutorial: every 4–8 s. Short-form: every 2–4 s. High energy: every 1–2 s. Narrated montage: about 3.5 s a shot, within 1–10 s. An uncovered talking head rarely holds past 20–40 s. Viewers feel a step up in energy at about 16 changes a minute; well past the genre range they cannot follow.
- **Each change carries something**: a new idea, an emphasis, a new shot. Put punch-ins and b-roll on meaning (the key word, the number, the turn), not on a timer.
- **Vary it.** Pace moves in waves: looser in the setup, tightest at the peak, then a hold of a second or two after the strongest line so it lands. Shot lengths all within about 15% of their average read as machine-cut; vary where the content asks, not to move a number.
- **Shortest shot.** In a spoken piece do not cut to a shot that stays under about 1.25 s.
- **Flat? Count before decorating.** Compare picture changes per minute with the genre range before adding effects. An automated edit errs toward too few changes more often than too many.
- **Speed.** Get length from what is cut, not from speed. A retime shifts the pitch of the voice, so dialogue stays within about 1.0–1.3×, a punchline stays at 1×, and an energetic speaker is not slowed.
- **Length.** As short as the idea allows, not padded to a round number. A requested length is hit within about 2 s by choosing what stays.
- **Ending.** End on the payoff: the last strong word and a beat of about half a second. No sign-off, no trailing tail. A call to action is one line at most.

## Do

- Measure first. Changes per minute is cuts (`list_edit_boundaries`) plus punch-ins plus overlays arriving, over the duration.
- `tighten_clips { trackId, shotSeconds }` trims every longer clip to that length, keeping its opening, and closes the gaps. Use it for b-roll or montage already in order; `keepClipIds` leaves the first, the last and hero shots as they are, and `trim_clip` varies a few afterwards. It is not for a track that carries speech, because cutting tails severs sentences. It slides b-roll off its words: tighten first, place to the words after.
- Speech is tightened with the passes in `silence-and-filler-cutting`, before any speed change, because those passes skip clips whose speed is not 1×.
- Lift a repeat or an aside with `ripple_delete` between word edges (`startSeconds`/`endSeconds` in `get_mapped_transcript`), latest range first.
- `set_clip_speed` moves nothing else: a speed-up leaves a gap after the clip, a slow-down needs free room after it.
- For emphasis, `punch_in` with no scales animates 1.0 → 1.2 across the clip; the same value for `fromScale` and `toScale` holds it.

## Check

- `get_timeline_summary`: the duration against the target.
- `get_mapped_transcript`: the hook and the payoff are intact, and under about 1 s follows the last word.
- `get_clips`: no accidental shot under about 1.25 s in a spoken section, varied shot lengths, and no stretch where every change is a punch-in.
- `get_frame { shots: {} }`: each change of picture shows something new, no shot is soft or caught mid-blur, and no head is cut by a punch-in.
- The tightest stretch is the peak, not the setup.
- `render_preview`, once the edit is settled, gives the editor a pass to watch. Say the rhythm still needs playing back.

## Avoid

- Identical shot lengths; a punch-in on every other cut.
- Captioning before the structure settles.
- Slowing everything when it feels exhausting: lengthen the most important reaction or the payoff instead.
