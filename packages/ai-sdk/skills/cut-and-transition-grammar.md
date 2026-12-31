---
name: cut-and-transition-grammar
description: Cuts and transitions — where a cut goes and why, hiding a jump cut, J and L cuts, moving a cut by frames, the edges of a cutaway, which transition a change of time, place or topic earns and for how long, putting a named transition on the cut the editor named, and checking what landed.
tools: [get_timeline, list_edit_boundaries, get_mapped_transcript, map_time, get_frame, split_clip, trim_clip, punch_in, professional_edit, discover_transitions, add_transition, add_transitions, verify_transitions]
---

# Cut and transition grammar

Where a cut goes, what hides it, and when a join earns a transition. Removing pauses and filler is `silence-and-filler-cutting`; cutting to music is `beat-synced-editing`; choosing the covering shot is `broll-and-layering`.

## Decide

- **A named transition goes where it was named.** That cut gets it and the rest stay as the request says, usually hard.
- **Cut on movement.** Cut in the first third of an action, with the incoming shot already moving on its first frame. Repeating about 125 ms of the action (3 frames at 24 fps, 4 at 30) reads smoother than a frame-exact match. Unsure of the frame, leave the shot a few frames long.
- **Sound and words.** Keep audio continuous across a picture cut. Cut speech between words, at the end of a clause or sentence; a cut inside a word severs a consonant no audio work puts back.
- **Two shots of one subject back to back** need about 30° of angle or 20% of size between them. On one camera, punch the incoming clip in (115–130%: less reads as a mistake, more softens the picture) or cover the join with a cutaway. A bare jump passes in a casual talking head; hide it in interviews, brand work and emotional lines, or when several fall within a few seconds.
- **Minimum hold.** In dialogue, do not cut to a shot that stays under about 1.25 s.
- **Match what the eye is on.** Keep the point of interest in the same part of the frame across a cut, avoid opposite camera movement, and keep brightness and colour close.
- **Split edits** make conversation flow: the next voice leads its picture by 4–12 frames (J); the outgoing voice runs 0.5–1 s over the listener (L); 1–2 s bridges a scene. Past 2–3 s the mismatch shows.
- **A transition marks a change of time, place or topic.** Inside one topic the straight cut is right: a dissolve there announces a change that did not happen. Starting points: dissolve 1–2 s for time or place, between shots held long enough to read and similar in brightness; 6–12 frames to soften a jump; a fade or dip to black to close a chapter; a whip pan about 24 frames, the way the camera already moves. Zooms, glitches and spins suit short-form and travel styles. A brief that asks for transitions has given them their reason: where the choice is yours, browse `discover_transitions` for the family that fits the piece's energy, use it at the cuts that mark a change, and keep to it.

## Do

- **Edit points are frames.** `list_edit_boundaries` gives every real cut its `frame`, `maxTransitionFrames` and `flags`; a `null` in its `delta` is not measured, never "no difference". From `get_mapped_transcript` pass `startSeconds`/`endSeconds` to the cut tools, not the raw `start`/`end`, which can round across the word edge.
- **A turn inside one continuous clip is not a cut.** `split_clip` there first, or a transition has nothing to sit on.
- **Move a cut** with `professional_edit`, `command: "roll"` and signed `frames` (positive is later). It needs the editor's playhead or selection on the cut. Otherwise make two `trim_clip` calls to the same frame, the shrinking clip first.
- **J and L cuts** are `command: "j_cut"` / `"l_cut"` with `clipIds` (the shot whose sound leads, or runs on) and a positive `frames`. Settle the picture cuts first. A cutaway over continuous A-roll does the same job.
- **Hide a jump:** `punch_in` with `fromScale` equal to `toScale` holds the incoming clip at that size.
- **Transitions left to you:** `add_transitions` with `reason: "auto"` softens measured jump cuts, treats a change of setting, and names every cut it left hard; those are decisions, so do not fill them in. Or give each cut a `reason` and the tool picks kind and length: scene changes 0.4–1.2 s, energy 0.15–0.4 s, soften 0.3–0.5 s.
- **Transitions the editor named:** one `add_transitions` with `cuts: [{ fromClipId, toClipId, kind, durationSeconds? }]`. `kind` is a catalog id from `discover_transitions`, such as `whip-pan-left`/`-right`/`-up`/`-down`, `punch-zoom`, `flash`, `light-leak`, `film-burn`, `luma-fade`; `glitch` and `kaleidoscope` are statements, once per piece at most.
- **Length.** A cut carries at most half its shorter clip. Re-adding replaces what is there; `kind: "cut"` with a small `durationSeconds` puts the straight cut back.
- **What renders.** The ramp plays over the incoming clip's first frames while the outgoing video runs on underneath from its spare source. With `outgoingHandle` shorter than the transition its last frame freezes: shorten the transition or end that clip earlier. Into or out of a photo the ramp comes up from black.
- **Cutaway edges** stay hard, on the word, unless you pass `includeCutaways: true` with `reason: "soften"` or `"energy"`, which treats every insert alike. A cutaway leaves on a dissolve or wipe, because a full-frame shot sliding off the speaker reads as a rewind.

## Check

- Read `verified: …` on every transition result. Call `verify_transitions` once later edits have moved cuts.
- Each moved cut is on the frame you named (`list_edit_boundaries`), none sits strictly inside a word's `startFrame`–`endFrame`, and the committed duration is the one you report.
- `get_frame` on a punched-in clip (no cropped head) and midway through a dissolve (no frozen or black picture underneath).
- Name the joins the editor should play back for motion and sound.

## Avoid

- A transition on every cut, or several families nobody asked for.
- An effect covering a weak shot choice: fix the cut point or the shot first.
