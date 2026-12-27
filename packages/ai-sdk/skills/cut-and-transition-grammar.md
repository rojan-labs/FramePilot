---
name: cut-and-transition-grammar
description: Cuts and transitions — where a cut goes and why, hiding a jump cut, J and L cuts, moving a cut by frames, the edges of a cutaway, which transition a change of time, place or topic earns and for how long, putting a named transition on the cut the editor named, and checking what landed.
tools: [get_timeline, list_edit_boundaries, get_mapped_transcript, map_time, get_frame, split_clip, trim_clip, punch_in, professional_edit, discover_transitions, add_transition, add_transitions, verify_transitions]
---

# Cut and transition grammar

Where a cut goes, what hides it, and when a join earns a transition instead of a straight cut. Removing pauses and filler is `silence-and-filler-cutting`; cutting to music is `beat-synced-editing`; choosing the shot that covers a join is `broll-and-layering`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **A named transition goes where it was named.** When the request gives a cut its transition ("a whip pan out of the opener"), that cut gets it and the rest stay as the request says, usually hard.
- **Cut on movement.** Cut in the first third of an action, with the incoming shot already moving on its first frame: motion after the cut is what hides it. Repeating about 125 ms of the action (3 frames at 24 fps, 4 at 30) reads smoother than a frame-exact match. Unsure of the frame, leave the shot a few frames long; an early cut clips the moment.
- **Sound and words.** Keep audio continuous across a picture cut: unbroken sound is a large part of why a cut goes unnoticed. Cut speech between words, at the end of a clause or sentence; a cut inside a word severs a consonant no audio work puts back.
- **Two shots of one subject back to back** need about 30° of angle or 20% of size between them, or the join reads as a jump. On one camera, punch the incoming clip in (115–130% is a common working range: less reads as a mistake, more softens the picture) or cover the join with a cutaway. A bare jump passes in a casual talking head; hide it in interviews, brand work and emotional lines, or when several fall within a few seconds.
- **Minimum hold.** In dialogue, a shot on screen under about 1.25 s reads as a flash; do not cut to one.
- **Match what the eye is on.** Keep the point of interest in the same part of the frame across a cut, avoid opposite camera movement, and keep brightness and colour close, so the viewer re-finds the subject at once.
- **Split edits** make conversation flow. Common ranges: the next voice leads its picture by 4–12 frames (J); the outgoing voice runs 0.5–1 s over the listener (L); 1–2 s bridges a scene. Past 2–3 s the mismatch shows.
- **A transition marks a change of time, place or topic.** Inside one topic the straight cut is right: a dissolve between two sentences of one thought announces a change that did not happen. Starting points: dissolve 1–2 s for time or place, between shots held long enough to read and similar in brightness; 6–12 frames to soften a jump; a fade or dip to black to close a chapter; a whip pan about 24 frames, the way the camera already moves. Zooms, glitches and spins suit short-form and travel styles. A brief that asks for transitions has given them their reason: where the choice is yours, browse `discover_transitions` for the family that fits the piece's energy, use it at the cuts that mark a change, and keep to it.

## Do

- **Edit points are frames.** `list_edit_boundaries` gives every real cut its `frame`, clip ids and `maxTransitionFrames`. `get_mapped_transcript` gives each word `startFrame`/`endFrame` and the same instants as `startSeconds`/`endSeconds`: pass those to the cut tools, not the raw `start`/`end`, which snap to the nearest frame and can round across the word edge.
- **A turn inside one continuous clip is not a cut.** `split_clip` there first, or a transition has nothing to sit on.
- **Measured cuts** carry `delta` (signed to minus from; `null` is not measured, never "no difference") and `flags`: `"jump_cut"`, `"exposure_jump"`, `"wb_jump"`, `"size_jump"`, `"black_in"`, `"soft_in"`.
- **Move a cut** with `professional_edit`, `command: "roll"` and signed `frames` (positive is later): the cut moves and nothing after it does. It acts on the cut at the editor's playhead or selection in the desktop app and is refused without one, on retimed clips, or when the growing clip has no spare source. Otherwise make two `trim_clip` calls to the same frame, the shrinking clip first. `slip` and `slide` take `frames` too, on the editor's selected clip.
- **J and L cuts** are `command: "j_cut"` / `"l_cut"` with `clipIds` (the shot whose sound leads, or runs on) and a positive `frames`. Sound still on its picture is separated first, and only the sound cut moves. `separate_sound` does that part alone; `trim_clip` then moves either sound edge. Do it once the picture cuts are settled. A cutaway over continuous A-roll does the same job, the voice running on under new picture.
- **Hide a jump:** `punch_in` with `fromScale` equal to `toScale` holds the incoming clip at that size.
- **Transitions left to you:** `add_transitions` with `reason: "auto"` softens measured jump cuts, treats a change of setting, and names every cut it left hard; those are decisions, so do not fill them in. Or give each cut a `reason`: `"continuity"` (a hard cut, so `add_transition` refuses it), `"time_jump"`, `"location_change"`, `"energy"`, `"montage"`, `"soften"`, `"reveal"` (first cut only). The tool picks kind and length from the two shots and the track's pace: scene changes 0.4–1.2 s, energy 0.15–0.4 s, soften 0.3–0.5 s.
- **Transitions the editor named:** `add_transitions` with `cuts: [{ fromClipId, toClipId, kind, durationSeconds? }]`, in one call. `kind` is a catalog id from `discover_transitions` (search by feel or direction); an unknown id is refused. An editor's words map to `whip-pan-left`/`-right`/`-up`/`-down`, `punch-zoom`, `flash`, `light-leak`, `film-burn`, `luma-fade`; `glitch` and `kaleidoscope` are statements, once per piece at most.
- **Length.** A cut carries at most half its shorter clip. A longer request is shortened to fit, except `add_transition` given both `kind` and `durationSeconds`, which is refused with the maximum. Re-adding replaces what is there; `kind: "cut"` with a small `durationSeconds` puts the straight cut back.
- **What renders.** The ramp plays over the incoming clip's first frames (no alignment argument; straddling the cut is set in the Inspector) while the outgoing video runs on underneath from its spare source. With `outgoingHandle` shorter than the transition its last frame freezes there: shorten the transition or end that clip earlier. A photo on either side has nothing running underneath, so the ramp comes up from black.
- **Cutaway edges.** A talking head under b-roll may have no cut on its own track. `list_edit_boundaries` also lists each insert's `cutaway: "in"`/`"out"`, the clip beneath, and a ceiling of half the insert per end. They stay hard, on the word, unless you pass `includeCutaways: true` with `reason: "soften"` (quick dissolves) or `"energy"`, which treats every insert alike. A cutaway leaves on a dissolve or wipe, because a full-frame shot sliding off the speaker reads as a rewind.

## Check

- Every transition result carries `verified: …`; read it. Call `verify_transitions` once later edits have moved cuts: it reports a transition with no cut under it, on the wrong clips, or too long for its cut.
- Re-read `list_edit_boundaries`: each moved cut is on the frame you named, and the committed duration, often shorter on short shots, is the one you report.
- No cut sits strictly inside a word's `startFrame`–`endFrame`.
- `get_frame` on a punched-in clip (no cropped head) and midway through a dissolve (no frozen or black picture underneath).
- A still shows neither motion nor sound: name the joins the editor should play back.

## Avoid

- A transition on every cut, or several families nobody asked for.
- A dissolve inside one continuous thought.
- An effect covering a weak shot choice: fix the cut point or the shot first.
