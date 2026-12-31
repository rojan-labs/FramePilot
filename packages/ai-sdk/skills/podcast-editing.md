---
name: podcast-editing
description: Editing a podcast, interview, roundtable or remote call with two or more speakers — what to cut and keep, crosstalk and reactions, when to switch camera, making one recording of a video call look like a show (each person cropped, a designed two-up), sync, matching the voices' levels.
tools: [get_mapped_transcript, get_project_state, get_timeline_summary, get_clips, get_frame, split_clip, ripple_delete, delete_range, remove_silences, remove_filler_words, professional_edit, punch_in, set_track_flags, set_clip_crop, add_track, add_clip, add_keyframes, add_shape, add_text_layer, apply_look, adjust_audio, professional_audio, measure_loudness]
---

# Podcast editing

Conversations between two or more people. Pause and filler settings are `silence-and-filler-cutting`; the running order and chapters are `story-structure`; a clip for social is `long-to-short`; the mix is `audio-polish`.

## Decide

- **Content, then sound, then picture.** Decide what stays and how tight it is; then match and clean the voices; then cameras, framing and captions. A keep list, a cut list or a target length from the editor settles its part.
- **Edit ideas, not words.** Cut redundant exchanges, tangents, abandoned starts, repeated questions, coughs and mic bumps, and "you know" or "I mean" where they pile up. Every answer keeps the question, or enough of it, that makes it make sense; when a cut leaves one unclear, put back the smallest line that repairs it.
- **A conversation breathes more than a monologue.** People answer within 0.2–0.3 s. A gap over about 0.6 s after a question reads as reluctance, which may be the point; over 1 s is dead air unless the thinking matters.
- **Overlap, laughter and reactions are content.** Cut at a sentence end or on a breath, where both people are still.
- **Camera, with more than one.** Start a section on the widest shot, then keep the picture on whoever is speaking. Do not switch for "yeah" or "mm-hm", and do not cut to a shot that stays under about 1.25 s. For quick back-and-forth or crosstalk go to the wide until one person takes the floor. When a line lands (a surprise, a joke, a hard question) cut to the listener's reaction while the speaker's sound carries on. Go closer on emotional lines, and switch at a sentence end or a breath, not on a fixed alternation.
- **Camera, with one.** Alternate a held punch-in (commonly 115–125%) with the wide at sentence or topic breaks. A punch-in on the same face hides one join, not ten in a row: cover the next with the listener.
- **One recording of a call is a camera on each person.** Crop one out for a long answer. Show both in a designed two-up for back-and-forth, laughter and the sincere passage, held 10–60 s. Never the raw call grid, its names, borders or logo.
- **A new listener question or topic** gets a small tag of a few words near the lower edge for about 4 s, not a card over the speaker.
- **Who is speaking.** Words carry a `speaker` label only when the transcription provider supplied one. Without it, look at a frame or cut on sound alone, and do not state who is on screen.

## Do

- **A ripple shortens one track,** and `remove_silences` and `remove_filler_words` cut only tracks that play the named recording. When a camera or a microphone per track has to stay in step, take the same timeline range out of every one of them, latest range first.
- The default filler list includes "mm", "mhm" and "hmm", which are often the listener answering. Pass your own `words` to `remove_filler_words` when those should stay.
- **A camera switch** is `professional_edit { command: "switch_angle", cameraAngleId }`, with ids from `angleGroups` in `get_project_state`. It lands at the editor's playhead, which you cannot move, so it serves "cut to the wide here", not a pass over a whole episode.
- **Cameras stacked in sync on separate tracks.** `delete_range`, not `ripple_delete`, on the front track shows the camera behind for that span. The span takes its own sound with it, so if that is the sound heard, `separate_sound` first. If the cameras are not laid in sync, say that switching needs them synced; do not work out an offset.
- **One camera.** `split_clip` at the sentence break, then `punch_in` on one piece with the same `fromScale` and `toScale` (1.15–1.25).
- **The two-up**, for a 1920×1080 frame. Two panels of 880×840, 32 px apart, on the show's colour, each name under its panel:
  - Each person's crop has `width` 0.589 × `height` in a 16:9 recording (0.257 × 0.436), its `x` and `y` set so the eyes of both sit at one height and the call's graphics fall outside.
  - The clip already there: `set_clip_crop` with `allowLetterbox: true`, then `add_keyframes` at time 0: `scale` 0.778, `x` -456, `y` -56.
  - The other person: `add_track` (video), muted with `set_track_flags`; `add_clip` with the same asset, span and `sourceStart` and their `crop`; the same keyframes with `x` 456.
  - Behind: `add_track` (overlay) with `atIndex` the number of tracks, which is the back, and on it `add_shape` `rounded-rect/filled`, `box` {50, 50, 178, 100}, `cornerRadius` 0.
  - The name: `add_text_layer` at `yPercent` 91, `sizePercent` 4.6, `outlineWidth` 0, `shadow` "none".
  - Colour: `apply_look` `clean` on both people, then look. `match_color` copies one room's cast onto the other's face.
- **Levels.** Compress first (`professional_audio`, `intent: "compress"`), because it moves the levels. Then `measure_loudness` names the clips that stand off the other voices with the gain for each, and one `adjust_audio` with `clips` sets them. Split a clip both speak in. A raise over about 8 dB lifts the room too, so give an aside less. An audio-only podcast is delivered at −16 LUFS.

## Check

- `get_mapped_transcript`: every answer still has its premise, no join lands inside a word, and no fragment is left hanging.
- After any ripple, `get_timeline_summary` shows the same last clip end on every synced track.
- `get_frame` at a few switches: the person on screen is the one speaking, or a listener whose reaction is the point. On each two-up: eyes level, gap even, no call graphics, faces of one colour.
- Name the most heavily cut exchanges as the ones to listen to, for rhythm, lip sync and reaction cuts.

## Avoid

- Removing every pause, laugh and overlap.
- Short-form density across a whole episode.
- A picture change that costs intelligibility.
