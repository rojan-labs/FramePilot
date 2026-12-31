---
name: speed-ramping
description: Slow motion, speed-ups, speed ramps, timelapse, freeze frames and reverse playback — how slow a source's frame rate allows, ramping around the peak of an action, how long to hold a freeze, keeping speech natural, and the timeline and source room a retime needs.
tools: [get_clip, get_project_state, set_clip_speed, set_clip_speed_ramp, split_clip, get_frame]
---

# Speed ramping

One rate for a clip, a ramp inside it, a freeze, or reverse. Tightening speech is `silence-and-filler-cutting`; landing cuts on music is `beat-synced-editing`.

## Decide

- Slow what matters and speed what is process: the walk up to an action, the loading, the travel. A retime does not rescue a weak shot.
- The slow-motion floor is timeline rate ÷ source rate, because only real source frames play. 60 fps on a 30 fps timeline holds 0.5×, 60 on 24 holds 0.4×, 120 on 24 holds 0.2×. Below the floor motion stutters; footage shot at the timeline rate visibly steps below about 0.7–0.8×.
- 0.5–0.6× reads as a gentle drift and 0.2–0.3× as dramatic; 2–4× compresses process, and higher rates read as timelapse.
- Ramp around the peak: fast in, slow across the 0.5–1.5 s that holds the impact, landing or expression, back up after. Slowing the approach and playing the payoff at speed is the common error.
- Ease between speeds, because a hard step in rate reads as a glitch.
- A freeze holds about 0.5–1.5 s as punctuation and 2–4 s under a name or title. Freeze on the peak of an action or expression, not on a resting frame.
- Keep speech at normal speed unless asked. Its pitch moves with the rate, plainly audible past about ±10%.
- One or two ramps in a sequence read as emphasis; a ramp on every shot reads as a template.
- Speeds the request names are built as given (200% is rate 2, 60% is 0.6), on the moment it points at. A rate below the floor is built and flagged, not refused.

## Do

- No tool reports a source's frame rate; the timeline rate is `fps` in `get_project_state`. Unless the editor or the file name says a clip was shot faster, treat it as shot at the timeline rate and tell the editor that smooth slow motion depends on it.
- `set_clip_speed` makes the timeline length source length ÷ speed. A slow-down needs that much free time after the clip and is refused if it would run into the next clip; a speed-up leaves a gap to close. It clears any ramp, and the clip's keyframes stretch to the new length.
- `set_clip_speed_ramp { clipId, ramp: [{ sourceTime, rate, easing }], keepDuration }`: `sourceTime` is source seconds from the clip's in point, not timeline time; `easing` is `linear` when omitted, so pass `ease-in-out`. The rate holds before the first point and after the last. Example: `[{ sourceTime: 0, rate: 2 }, { sourceTime: 1.5, rate: 0.25 }, { sourceTime: 2.5, rate: 1 }]`.
- `keepDuration: true` (the default) keeps the clip's timeline length and reads more or less source. A ramp that is fast overall needs footage past the current out point and is refused when the file ends first. One that is slow overall stops earlier in the action, so check the peak still plays. Two points with the same rate give a constant speed that does not move the cut.
- `keepDuration: false` lets the clip's length follow the curve; later clips on the track need room.
- Put the slow point at the peak's source time: its time in the file minus the clip's `sourceStart` (`get_clip`).
- To freeze a moment for N seconds, `split_clip` there and again N seconds later, then `set_clip_speed { clipId, playback: "freeze" }` on the middle piece. The cut keeps its length and the action resumes N seconds further on. `playback: "reverse"` plays the clip backwards.

## Check

- Read the track after every retime: no overlap, no gap that was not meant, neighbours where they were.
- `get_frame` at the slow point and at the clip's last frame: the peak is inside the clip and the action completes.
- Anything timed to the clip (captions, a text overlay, a music hit) still lines up.
- Smoothness shows only in motion. Report the rate used and the frame rate you assumed.
- If a retime is refused or looks wrong, move the rate toward 1× first. If the peak still does not land, restore normal speed and fix the shot's timing instead.

## Avoid

- Slow motion below the source's floor without saying so.
- A retime used only to force a shot onto a beat.
