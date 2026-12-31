---
name: long-to-short
description: Cutting a 30–90 second short, Reel, TikTok or clip out of a long recording — a talking head, interview, podcast, webinar or narrated screen recording. Choosing the moment, the order of work from selection to captions and sound, and which skill covers each part.
tools: [transcribe, get_project_state, get_transcript, get_mapped_transcript, search_media, map_footage, get_timeline_summary, get_clips, list_edit_boundaries, add_clips, ripple_delete, reorder_clips, remove_silences, punch_in, caption_the_edit, get_frame, render_preview]
---

# Long to short

One finished short from a long recording: the choice of moment and the order of work. An edit that is already short is `short-form-pacing`; restructuring a long piece is `story-structure`.

## Decide

- **One idea that stands alone,** with no "as I said", "this", "he" or "that project" the viewer never met. One bridging sentence from elsewhere is fine; more than that, pick another moment.
- **A first sentence that works cold, and one payoff.** The clip ends right after the payoff. Take a stronger first sentence over a better middle.
- **Five shapes hold on their own**: a sharp opinion, a correction of a common belief, a short story with a punchline, a surprising number, a genuine reaction. Background, housekeeping and lists rarely do.
- **Where to look.** After the warm-up and before the drift, roughly minutes 8–25 of an hour. Around signal phrases ("honestly", "look", "the thing nobody tells you"). Where a laugh or a pause follows a line. Expect about one strong moment per 6–10 minutes.
- **Choose one and say why**, naming the runner-up. When the choice is the editor's, offer two or three with the reason for each.
- **Open on the strongest line.** If it sits mid-moment, move it to the front, provided it stands alone and nothing plays twice (`hook-crafting`).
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

## Do

- **Find the moment without reading every word.** Run `transcribe` once if `get_project_state` shows no transcript. Use `map_footage` (read its `timeBase`) and `search_media`, then read only the candidate stretches: `get_mapped_transcript { start, end }` in timeline seconds, cutting on `startSeconds`/`endSeconds`, or `get_transcript { start, end }` in source seconds when the recording is only in the bin. If `map_footage` has nothing, read windows of 2–3 minutes.
- **Cut it out.** Recording on the timeline: remove everything not chosen with `ripple_delete`, latest range first, on every track that carries the recording's sound. Recording only in the bin: `add_clips`, one entry per kept run of sentences, with `sourceStart` from the transcript. Start each kept span 1–3 frames before its first word and end it at least 0.15 s after its last.
- **Reorder** with `reorder_clips`: every clip id on the track, in play order. Cuts rename the pieces they make, so read ids from `get_clips` first.
- **Reframing.** No tool changes the project's frame: when the short should be vertical and `resolution` is landscape, say that setting is the editor's to change. Set a crop on the recording before it is cut up and every piece inherits it. `reframe_pan` replaces scale keyframes, so `punch_in` goes on after it.
- **Tighten, then look at the joins.** `remove_silences` once, then false starts by hand. `list_edit_boundaries` flags each `jump_cut`; `silence-and-filler-cutting` says which to hide and how.

## Check

- Read the short from 0 in `get_mapped_transcript` as someone who has seen nothing else: the first word starts inside the first second, the key message inside 3 s, nothing refers to something missing or is said twice, every join lands between words, and under about 1 s follows the last word.
- `get_frame { shots: {} }`: the first frame is not black, the speaker is framed in every shot with no head cut by a punch-in, and the text is readable, inside the safe area and off the face.
- `render_preview` once the edit is settled.
- Ask the editor to watch it once with sound (delivery, rhythm, clicks at joins, music balance) and once muted.

## Avoid

- Keeping the whole answer when two sentences are the short.
- Captions, music or colour before the spoken cut is settled.
- Padding to a round length; a sign-off after the payoff.
- Punch-ins, b-roll and sound effects on everything; a transition inside what is one thought.
