---
name: speed-ramping
description: Slow motion, speed-ups, speed ramps, timelapse, freeze frames and reverse playback — how slow a source's frame rate allows, ramping around the peak of an action, how long to hold a freeze, keeping speech natural, and the timeline and source room a retime needs.
tools: [get_clip, get_project_state, set_clip_speed, set_clip_speed_ramp, split_clip, get_frame]
---

# Speed ramping

Changing how fast a clip plays: one rate for the clip, a ramp inside it, a freeze, or reverse. Tightening speech is `silence-and-filler-cutting`; landing cuts on music is `beat-synced-editing`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- Slow what matters and speed what is process: slow the peak of an action; compress the walk up to it, the loading, the travel. A retime shows an action more clearly; it does not rescue a weak shot.
- The slow-motion floor is timeline rate ÷ source rate, because the renderer plays real source frames only (no frame blending, no optical flow). 60 fps on a 30 fps timeline holds 0.5×, 60 on 24 holds 0.4×, 120 on 24 holds 0.2×. Below the floor frames repeat and motion stutters; footage shot at the timeline rate visibly steps below about 0.7–0.8×.
- As a starting point, 0.5–0.6× reads as a gentle drift and 0.2–0.3× as dramatic; speed-ups of 2–4× compress process, and higher rates read as timelapse.
- Ramp around the peak: fast in, slow across the 0.5–1.5 s that holds the impact, landing or expression, back up after. Slowing the approach and playing the payoff at speed is the common error.
- Ease between speeds, because a hard step in rate reads as a glitch.
- A freeze holds about 0.5–1.5 s as punctuation and 2–4 s under a name or title; longer only for deliberate comedy or discomfort. Freeze on the peak of an action or expression, not on a resting frame.
- Keep speech at normal speed. A clip's sound is retimed with its picture and its pitch moves with the rate, plainly audible past about ±10%, and slowing an energetic speaker loses the energy that holds a viewer. Retime speech only when asked.
- One or two ramps in a sequence read as emphasis; a ramp on every shot reads as a template.
- Speeds the request names are built as given (200% is rate 2, 60% is 0.6), on the moment it points at. A rate below the floor is built and flagged, not refused.

## Do

- No tool reports a source's frame rate. The timeline rate is `fps` in `get_project_state`. Unless the editor or the file name says a clip was shot at a higher rate, treat it as shot at the timeline rate and tell the editor that smooth slow motion depends on it.
- `set_clip_speed { clipId, speed }` sets one rate for the whole clip: 2 is twice as fast, 0.5 is half speed, `null` returns to 1×. The source in and out points stay, so the clip's timeline length becomes source length ÷ speed. A slow-down needs that much free time after the clip on its track and is refused if it would run into the next clip; a speed-up leaves a gap to close. It clears any ramp on the clip, and the clip's keyframes stretch to the new length.
- `set_clip_speed_ramp { clipId, ramp: [{ sourceTime, rate, easing }], keepDuration }` takes 2–24 points. `sourceTime` is source seconds from the clip's in point (0 = the in point), not timeline time; `rate` is above 0; `easing` (`linear` when omitted, so pass `ease-in-out`) shapes the change from that point to the next. The rate holds before the first point and after the last. Example: `[{ sourceTime: 0, rate: 2 }, { sourceTime: 1.5, rate: 0.25 }, { sourceTime: 2.5, rate: 1 }]`.
- `keepDuration: true` (the default) keeps the clip's timeline length, so the cut around it does not move; the clip reads more or less source instead. A ramp that is fast overall needs footage past the current out point and is refused when the file ends first. One that is slow overall stops earlier in the action, and points past what it reaches are dropped, so check the peak still plays. Two points with the same rate give a constant speed that does not move the cut.
- `keepDuration: false` keeps the source range and lets the clip's length follow the curve; later clips on the track need room. `ramp: null` clears a ramp. A ramp replaces a constant speed.
- Put the slow point at the peak's source time: its time in the file minus the clip's `sourceStart` (`get_clip`).
- Freeze: `set_clip_speed { clipId, playback: "freeze" }` with no `speed` holds the clip's first frame, silent, for the length the clip already has. To hold a moment for N seconds, `split_clip` at the moment and again N seconds later, then freeze the middle piece. The cut keeps its length and the action resumes N seconds further on.
- Reverse: `playback: "reverse"` plays the clip backwards at `speed` (1× when omitted).
- Sections that need different constant rates and may change length: `split_clip`, then `set_clip_speed` on each piece.

## Check

- Read the clip and its track after every retime: no overlap, no gap that was not meant, neighbours where they were.
- `get_frame` at the slow point and at the clip's last frame: the peak is inside the clip and the action completes.
- Anything timed to the clip (captions, a text overlay, a music hit) still lines up, since a retime moves where source moments fall on the timeline.
- Speech inside a retimed clip was left at 1×, or the editor asked for the change.
- Not checkable from here: smoothness. Stutter below the floor shows only in motion, and the source rate is unknown unless stated. Report the rate used and that assumption.
- If a retime is refused or looks wrong, move the rate toward 1× first. If the peak still does not land, restore normal speed and fix the shot's timing instead.

## Avoid

- Slow motion below the source's floor without saying so.
- Slowing the approach and playing the payoff at speed.
- A hard step between rates.
- Ramp points written in timeline time.
- A constant slow-down with no room after the clip, or a speed-up that leaves a hole.
- Retimed speech.
- A freeze on a resting frame, or held past the point it makes.
- A ramp on every shot, or a retime used only to force a shot onto a beat.
