---
name: beat-synced-editing
description: Cut to the beat or sync an edit to music, for a montage, reel or trailer driven by a track. Reading the tempo, bars, sections and hits detect_beats returns, choosing which to cut on, placing cuts there, shortening shots toward the peak, and working with music that has no steady beat.
tools: [detect_beats, map_footage, describe_footage, search_visual, read_edit_signals, get_timeline, get_clips, list_assets, add_clip, add_clips, replace_clip, split_clip, trim_clip, set_clip_speed, set_clip_speed_ramp, add_marker, add_transitions, get_frame, verify_transitions]
---

# Beat-synced editing

Cutting picture to music. Shot choice for a trip recap is `travel-montage`, ramp design is `speed-ramping`, finding or mixing the track is `audio-polish`.

## Decide

- **What the request fixes stays fixed.** With a given shot order and durations, the music only decides where, within a few frames, each planned boundary lands. A named rhythm ("every beat") is the rhythm.
- **A relationship with the music, not a lock.** Cut on phrase starts and the hits that matter, about once a bar while the track builds and every beat or two at the payoff, and let other beats pass. Cutting every beat throughout is exhausting and flattens the peak. Hold a shot through a rest.
- **Shot length is a whole number of beats** that leaves the shot readable: about 2 to 4 s for montage, 1 to 2 s at high energy, under 1 s only as a burst at the peak.
- **Shorten toward the peak.** Use longer shots in the opening, the shortest in the loudest section, and longer again to resolve. Pace in runs with contrast (hold, burst, hold; wide, detail, reaction), change pace where the music changes section, and keep the hero shot for the peak.
- **Land the action, not only the cut.** Put a hit, landing, turn or reveal on the beat and let the cut fall where the shot needs it, because a cut on every strong beat calls attention to the edit. Otherwise cut on the beat or one frame ahead, never after it.
- **Block first, then refine.** Rough the sequence for story and arc, opening on the best image, then move boundaries to the music. Dialogue, a completing action or an emotional hold outranks the grid.
- **Music with no steady beat** is cut to its hits, its section changes and the playing on screen. Do not make up a grid.
- **Across each cut**, keep the point of interest in the same part of the frame and the movement going the same way, with the incoming shot already moving on its first frame.
- **Straight cuts carry a beat edit.** A transition or ramp marks a real change; it does not repair a weak pairing.

## Do

- Place the bed first, then call `detect_beats`, so every time is a timeline second, and call it again after moving or trimming the bed. It hears no lyrics or drops: a drop is usually where a quiet or building section meets a loud one. Slow music can read at double its felt tempo; then every second beat is the pulse.
- Nothing snaps a cut for you. When the editor asked for cuts on the beat, move each planned boundary to the nearest beat time as given, unless that cuts an action short or leaves a shot too brief to read. When the picture leads, a cut a few frames off is an ordinary choice. Say which you did.
- Take candidates from inside the footage, not the asset heads: action starts, peaks, reveals, reactions (`map_footage`, `describe_footage`, `search_visual`, then `get_frame`). Choose the sequence as a whole, not one beat at a time.
- Build with `add_clips`, each `end` equal to the next `start`. An action at source time A lands at `start` + (A - `sourceStart`), which is how to put a hit on a beat.
- Retime with `set_clip_speed_ramp`, which keeps the clip's timeline length and so leaves the cuts on the music. `set_clip_speed` changes the length.
- `add_marker` names what was measured: "bar", "loudest section", "final hit".

## Check

- An edit that moves cuts reports how many sit on a beat. A cut off the beat is wrong only if you meant it to be on one.
- `get_clips`: shot lengths vary with the arc, nothing is too brief to read, and there is no gap and no picture or music tail past the end.
- `get_frame` at the peak and a few cuts: the action completes, screen direction holds, the eye does not hunt.
- The ending resolves on or just after the music's final hit.
- Say the cuts are placed on the measured beat and not auditioned, and name the peak and one quiet passage to play.
- Fix the smallest weak region (`replace_clip` for a forced pairing, or a restored hold). Do not re-quantize the whole timeline to repair one seam.

## Avoid

- Repeating one interval when nobody asked for it.
- Claiming bars or a steady beat the result did not give.
- Re-deriving a shot list the editor already gave.
- Reversing screen direction by accident.
- Stacking zooms, transitions and ramps.
