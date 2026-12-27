---
name: story-structure
description: Structure and running order for long-form and multi-section edits — vlogs, essays, tutorials, documentaries, a middle that drags. What opens, what each section is for, what to cut, reordering whole ideas, chapter markers; an outline the request gives is the structure.
tools: [get_mapped_transcript, map_footage, search_media, get_clips, get_timeline_summary, get_project_state, split_clip, reorder_clips, move_clip, delete_clips, ripple_delete, add_marker, remove_marker]
---

# Story structure

What is said and in what order, for pieces with more than one section. The opening seconds are `hook-crafting`; choosing one moment for a short is `long-to-short`; conversations are `podcast-editing`; building a scene from pictures is `cinematic-storytelling`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **The request's outline is the structure.** An act list, a running order or a chapter plan stands. Use this skill to test it (does each section change what the viewer knows or feels?), to order what it leaves open, and to flag a section with no material or no payoff, not to replace it.
- **Words before pictures.** In anything driven by speech, settle the spoken story first as if it were radio: it should make sense with the picture ignored. B-roll, music and text are timed to it, so they come after.
- **One promise.** Say in one sentence what the viewer gets. The opening makes that promise and the ending pays it off. Every section raises the stakes, adds understanding or delivers the payoff; if removing one does not weaken the payoff, cut it, however good or hard-won the footage.
- **Pull the selects first.** Three kinds of statement carry most spoken pieces: a strong opening statement, a strong closing statement, and concise statements of the central idea.
- **Opening.** A truthful cold open when the material has one, then only the setup the next section needs. What the video is about is clear within about 10 s, and the first minute delivers what the viewer clicked for (common starting points).
- **Order by cause, not by recording order.** Each section should need the one before it ("but", "so"), not merely follow it ("and then"). Keep the strongest moment for the payoff and the second strongest for the opening; front-loading every good moment leaves the middle empty.
- **Move whole ideas.** Reordering single sentences or words breaks cadence, pronouns and cause, and a sentence assembled from parts is something the speaker did not say.
- **Said twice, kept once.** Keep the clearer, shorter, better-delivered take.
- **Re-hook at real turns** (a new question, a reversal), not on a timer. In a long piece a fresh reason to keep watching near the 3 and 6 minute marks is a common starting point. A change of topic, place or time is where a transition, a text overlay or a held beat belongs; inside a topic, straight cuts.
- **Pace follows the structure**: looser in setup, tightest at the peak, looser again at the end.
- **Ending.** Stop after the resolution. No recap of what was just said and no signalled goodbye unless the editor's format has one.
- **Length.** As long as the promise needs. For instructional pieces, viewers rarely stay with one video past about 6 minutes whatever its length, so split or cut before stretching.

## Do

- Read the shape before cutting. `map_footage` returns chapters, highlights and a summary; read its `timeBase`, because "timeline" times can be used directly and "asset" times are source time. `get_mapped_transcript` with `start`/`end` reads the words a section at a time, and `search_media` finds where something was said.
- An idea is movable once it is its own clip: `split_clip` at its first word's `startSeconds` and after its last word's `endSeconds`. The left piece keeps the clip id and the right gets a new one, so re-read ids with `get_clips` before naming pieces.
- Reorder with `reorder_clips`: the track and every clip id on it, in the new order. It re-lays the track end to end from its earliest clip, keeps each clip's length and media, and deletes nothing, so nothing is lost if the run stops. `move_clip` puts one clip in a free place and cannot reorder. One call is final; a call that asks for the order already there is refused.
- Remove a section with `delete_clips { clipIds, ripple: true }` when it is whole clips, or `ripple_delete` between word edges when it is part of one.
- All of these act on one track. B-roll, text, music, a second camera or separate sound timed to a section on other tracks stays where it was, so move or remove it with the section. This is why the order is settled before anything is laid over it.
- Chapters are `add_marker { time, label }` in timeline seconds; a label makes the marker a chapter. A marker holds its time and does not follow clips, so add markers after the order settles, at the section's first words, and label them with words spoken there: a label with no word spoken within about 2 s of its marker is flagged. `remove_marker { id }` takes one off.
- If a reorder leaves a section without its context, restore the smallest bridge line or move the section back. Do not clear the track and rebuild it.

## Check

- Read the result top to bottom in `get_mapped_transcript` with the picture ignored: each section follows from the last, every question still comes before its answer, and no "this", "he" or "as I said" points at something cut or now later.
- The opening's promise is paid off: find the line.
- New joins land between words, and each break in `runs` is one you meant.
- `get_clips`: no row carries `replaysSourceOf` (its clip repeats over 0.5 s of an earlier clip's source) unless the repeat is meant. Markers (listed in `get_project_state`) sit at their sections' first words.
- `get_timeline_summary`: the duration against any target.
- A speech-led piece for the web is watched muted by many. Add captions (`caption-design`) once the order settles, or say in the summary that there are none and why.
- Not checkable from here: whether the order feels earned. Name the joins between moved sections as the ones to watch.

## Avoid

- Captions, music or colour before the order is settled.
- Every strong moment at the front.
- Reordering sentences inside one thought.
- Keeping footage because it was expensive or beautiful.
- A structure formula applied against the brief.
- A signalled ending, a recap, a sign-off.
- Clearing the track to rebuild it.
