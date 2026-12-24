---
name: long-to-short
description: Cutting a 30–90 second short, Reel, TikTok or clip out of a long recording — a talking head, interview, podcast, webinar or narrated screen recording. Choosing the moment, the order of work from selection to captions and sound, and which skill covers each part.
tools: [transcribe, get_project_state, get_transcript, get_mapped_transcript, search_media, map_footage, get_timeline_summary, get_clips, list_edit_boundaries, add_clips, ripple_delete, reorder_clips, remove_silences, punch_in, caption_the_edit, get_frame, render_preview]
---

# Long to short

One finished short from a long recording. This carries the choice of moment and the order of work; the craft of each part is in the skill named beside it. An edit that is already short is `short-form-pacing`; restructuring a long piece is `story-structure`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **One idea that stands alone.** Nothing in it leans on the rest of the recording: no "as I said", no "this", "he" or "that project" the viewer never met. One bridging sentence from elsewhere is fine; more than that, pick another moment.
- **A first sentence that works cold, and one payoff.** The clip ends right after the payoff. Between two candidates take the stronger first sentence over the better middle, because a short is decided in its first 3 s.
- **Five shapes hold on their own**: a sharp opinion, a correction of a common belief, a short story with a punchline, a surprising number, a genuine reaction. Background, housekeeping and lists rarely do.
- **Where to look** (common starting points). After the warm-up and before the drift, in an hour-long conversation roughly minutes 8–25. Around signal phrases ("honestly", "look", "the thing nobody tells you"). Where a laugh or a pause follows a line. Expect about one strong moment per 6–10 minutes, so a 10-minute recording holds one or two.
- **Choose one and say why**, naming the runner-up so the editor can redirect. When the choice is theirs, offer two or three with the reason for each.
- **Open on the strongest line.** If it sits mid-moment, move it to the front and let the setup follow, provided it stands alone and nothing plays twice (`hook-crafting`).
- **The spoken story first, picture ignored**: hook, only the setup the payoff needs, payoff. Asides, restarts and second examples go. Keep, drop or reorder whole sentences; a sentence built from pieces is something the speaker did not say. In an interview start on the answer and keep only as much of the question as it needs.
- **Length.** As short as the idea allows: 30–60 s by default, 15–30 s for a single tip, 75–90 s only when the payoff needs its setup. A requested length is hit within about 2 s by choosing what stays, not by speeding speech.
- **Order of work**, each step built on the timing of the one before:
  1. Choose the moment.
  2. Build the spoken story in its final order.
  3. Tighten pauses and fillers (`silence-and-filler-cutting`, its fast-short settings).
  4. Reframe when the project frame is vertical, before any punch-in (`vertical-reframe`).
  5. Hide the joins that need it; punch-ins and b-roll where a line earns them; the ending (`short-form-pacing`, `broll-and-layering`).
  6. Captions (`caption-design`) and hook text (`hook-crafting`).
  7. Sound: voice level, fades at joins, loudness, music only if asked (`audio-polish`).
  8. Check.

## Do

- **A transcript first.** `get_project_state` shows whether one exists; `transcribe` makes one; it takes minutes on a long file, may be billed per minute and is cached, so call it once.
- **Find the moment without reading every word.** `map_footage` returns chapters, highlights and a summary; read its `timeBase` before using a time. `search_media` finds a phrase and answers in timeline seconds. Then read only the candidate stretches: `get_mapped_transcript { start, end }` in timeline seconds, where each word carries `startSeconds`/`endSeconds`, the frame-true edges to cut on; or `get_transcript { start, end }` in source seconds when the recording is only in the bin. If `map_footage` has nothing to report, read the transcript in windows of 2–3 minutes.
- **Cut it out.** Recording on the timeline: remove everything not chosen with `ripple_delete`, latest range first so earlier times stay valid (to keep 312–361 s of a 600 s clip, delete 361–600, then 0–312). Recording only in the bin: `add_clips` on a video track, one entry per kept run of sentences, with `sourceStart` from the transcript and a timeline span of the same length. Start each kept span 1–3 frames before its first word and end it at least 0.15 s after its last.
- `ripple_delete` shortens one track. If the recording's sound sits on its own track, take the same ranges out there.
- **Reorder** with `reorder_clips`: every clip id on the track, in play order. Cuts rename the pieces they make, so read ids from `get_clips` first.
- **Reframing.** No tool changes the project's frame: when the short should be vertical and `get_project_state` shows a landscape `resolution`, that setting is the editor's to change, so say so. A crop set on the recording before it is cut up is inherited by every piece a later cut makes, which for a seated speaker saves a crop per piece. `reframe_pan` replaces a clip's scale keyframes, so `punch_in` goes on after it.
- **Tighten, then look at the joins.** `remove_silences` once, then false starts by hand. `list_edit_boundaries` flags a `jump_cut` where measured footage is joined to itself; `silence-and-filler-cutting` says which to hide and how.
- **Captions after the last timing change.** `caption_the_edit` re-derives every cue from the current timeline, so re-run it if a cut moves afterwards.

## Check

- Read the short from 0 in `get_mapped_transcript` as someone who has seen nothing else: the first sentence works cold, nothing refers to something missing, nothing is said twice, and it ends on the payoff.
- In the same reading: the first word starts inside the first second and the key message inside 3 s, every join lands between words, and under about 1 s follows the last word.
- `get_timeline_summary`: the duration, within about 2 s of a requested length.
- Look through the short with `get_frame { shots: {} }`: the first frame is not black, the speaker is framed in every shot with no head cut by a punch-in, and the text is readable, inside the safe area and off the face.
- `render_preview` once the edit is settled.
- Not checkable from here: how it sounds and plays (the delivery, the rhythm of the tightened speech, clicks at joins, the music balance). Say so, and ask the editor to watch it once with sound and once muted.

## Avoid

- A clip that needs context the viewer never got.
- Opening on a greeting or the run-up to the question.
- Keeping the whole answer when two sentences are the short.
- Two ideas in one short.
- Captions, music or colour before the spoken cut is settled.
- Padding to a round length; a sign-off after the payoff.
- Punch-ins, b-roll and sound effects on everything; a transition inside what is one thought.
