---
name: beat-synced-editing
description: Cut to the beat or sync an edit to music, for a montage, reel or trailer driven by a track. Reading detect_beats onsets and BPM, choosing which beats to cut on, placing boundaries on the music, shortening shots toward the peak. The detector knows no bars, downbeats or drops.
tools: [detect_beats, map_footage, describe_footage, search_visual, read_edit_signals, get_timeline, get_clips, map_time, list_assets, add_clip, add_clips, split_clip, trim_clip, set_clip_speed, set_clip_speed_ramp, add_marker, add_transitions, get_frame, verify_transitions]
---

# Beat-synced editing

Cutting picture to music: a montage, reel, trailer, or any request to cut on the beat. Shot choice and arc for a trip recap are `travel-montage`, ramp design is `speed-ramping`, finding or mixing the track is `audio-polish`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **What the request fixes stays fixed.** A given shot order and durations stand. The music decides where, within a few frames, each planned boundary lands, not how many shots there are. A named rhythm ("every beat", "four-beat holds in the quiet part") is the rhythm.
- **A relationship with the music, not a lock.** Cut on phrase starts and the hits that matter, about once a bar while the track builds and every beat or two at the payoff, and let other beats pass. Cutting every beat throughout is exhausting and flattens the peak. Hold a shot through a rest.
- **Shot length is a multiple of the beat**, 60 ÷ BPM seconds. At 120 BPM a beat is 0.5 s and a four-beat bar 2 s. Pick the multiple that leaves the shot readable: about 2 to 4 s for montage, 1 to 2 s at high energy, under about 1 s only as a burst at the peak. Slow tracks suit longer holds, fast ones quick cuts.
- **Shorten toward the peak.** Longer shots in the opening, the shortest at the climax, longer again to resolve. Pace in runs with contrast (hold, burst, hold; wide, detail, reaction), and keep the hero shot for the peak.
- **Land the action, not only the cut.** Where a shot has a hit, landing, turn or reveal, put that frame on the beat and let the cut fall where the shot needs it, because a cut on every strong beat calls attention to the edit. Otherwise cut on the onset, or one frame ahead when it should feel tight. Do not cut after it: sound that leads its picture is noticed sooner than sound that trails.
- **Block first, then refine.** Rough the sequence for story and arc (open on the best image, build, peak, ease out), then move boundaries to the music. A strong onset cannot rescue a weak shot, and dialogue, a completing action or an emotional hold outrank the grid.
- **Across each cut**, keep the point of interest in the same part of the frame and the movement going the same way. The incoming shot should already be moving on its first frame.
- **Straight cuts carry a beat edit.** A transition or ramp follows a locked rhythm and marks a real change. It does not repair a weak pairing.

## Do

- `detect_beats` on the music asset's id (silent footage has none) returns onset times and an estimated BPM. It returns no bars, downbeats, sections, drops, lyrics or instruments. Those are inferred from spacing or heard by the editor. The onsets listed are the ones on the estimated tempo grid, or every onset when no tempo was found. BPM is the median spacing folded into 60 to 200, so it can be half or double the felt tempo, and a bar from it (4 × 60 ÷ BPM s) is an estimate with unknown starting phase. A run of close onsets is a busy passage and a long gap is a rest. Call it once (free, cached at default settings). Change `sensitivity` (0.5 to 4, default 1.5, higher keeps only the hard hits) only when the result is implausible.
- Onsets are in the music's own source seconds. Once the bed is on the timeline, `map_time` (`sourceTime`, `assetId`) converts one to timeline time. A bed laid from its first second at timeline 0 reads the same on both clocks until it is moved or trimmed. Confirm that with one call and convert only the onsets you cut on.
- Nothing snaps or refuses a cut for you. When the editor asked for cuts on the beat, put each boundary on an onset time exactly as returned, in timeline time. It lands on the nearest project frame. When the picture leads, a cut a few frames off an onset is an ordinary choice. Say which you did.
- To snap a planned list, move each planned boundary to the nearest onset. Keep the planned frame where that would cut an action short or leave a shot too brief to read, and say so.
- Take candidates from inside the footage, not the asset heads: action starts, peaks, completions, reveals, reactions, strong compositions (`map_footage`, `describe_footage`, `search_visual`, then `get_frame`). Weigh payoff, action quality, eye flow and novelty, and choose the sequence as a whole, not one beat at a time.
- Build with `add_clips`. One call lays up to 50 shots on a track (`assetId`, `start`, `end`, `sourceStart`), each end equal to the next start, validated together, so one bad entry rejects the batch and names it. One `add_clip` per shot spends the run on bookkeeping. At normal speed an action at source time A lands at `start` + (A - `sourceStart`), which is how to put a hit on a beat.
- Retime inside the slot. `set_clip_speed_ramp` keeps the clip's timeline length by default, so a ramp into a hit leaves the cuts on the music. `set_clip_speed` changes the clip's length and moves what follows.
- `add_marker` (timeline seconds, optional label) names what was measured, such as "dense onsets", "gap" or "on-grid onset", never a detected downbeat or drop. Asked for downbeats, phrases, builds or drops, say they are inferred from spacing, or ask the editor to mark them.
- A track the project lacks is sourced first, see `audio-polish`. A library result carries no tempo, so place it, then detect.

## Check

- `get_clips` on the picture track: boundaries sit on the onsets you chose, shot lengths vary with the arc, nothing is too brief to read, no gap, and no picture or music tail past the end.
- `get_frame` at the peak and a few cuts: the action completes, screen direction holds, the eye does not hunt.
- Every `add_transitions` result carries its own check. Run `verify_transitions` again only after later edits moved the cuts.
- The ending resolves with the music instead of cutting on past the emotional end.
- Whether the cuts feel in time needs playback, which is the editor's. Say the rhythm is placed on the detected onsets and not auditioned, and name the peak and one quiet passage to play.
- Fix the smallest weak region: swap a forced pairing for the next-best shot, relax exact sync where motion reads better, restore a hold. Do not re-quantize the whole timeline to repair one seam.

## Avoid

- Cutting on every beat, or repeating one interval, when nobody asked for it.
- Cutting after the beat.
- Claiming a downbeat, bar, drop or section the detector never returned.
- Converting onset times by arithmetic after the bed was moved or trimmed.
- Re-deriving a shot list the editor already gave.
- Spending the hero shot before the peak.
- Cutting before an action completes, or reversing screen direction by accident.
- Letting the grid cut through dialogue or an emotional hold.
- Stacking zooms, transitions and ramps.
