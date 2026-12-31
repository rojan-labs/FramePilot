---
name: story-structure
description: Structure and running order for long-form and multi-section edits — vlogs, essays, tutorials, documentaries, a middle that drags. What opens, what each section is for, what to cut, reordering whole ideas, chapter markers; an outline the request gives is the structure.
tools: [get_mapped_transcript, map_footage, search_media, get_clips, get_timeline_summary, get_project_state, split_clip, reorder_clips, move_clip, delete_clips, ripple_delete, add_marker, remove_marker]
---

# Story structure

What is said and in what order, for pieces with more than one section. The opening seconds are `hook-crafting`; one moment for a short is `long-to-short`; conversations are `podcast-editing`; a scene built from pictures is `cinematic-storytelling`.

## Decide

- **The request's outline is the structure.** Test it (does each section change what the viewer knows or feels?), order what it leaves open, and flag a section with no material or no payoff; do not replace it.
- **Words before pictures.** In anything driven by speech, settle the spoken story first as if it were radio. B-roll, music and text come after.
- **One promise.** Say in one sentence what the viewer gets. The opening makes that promise and the ending pays it off. If removing a section does not weaken the payoff, cut it, however good or hard-won the footage.
- **Pull the selects first:** a strong opening statement, a strong closing statement, and concise statements of the central idea.
- **Opening.** A truthful cold open when the material has one, then only the setup the next section needs. What the video is about is clear within about 10 s, and the first minute delivers what the viewer clicked for.
- **Order by cause, not by recording order.** Each section should need the one before it ("but", "so"), not merely follow it ("and then"). Keep the strongest moment for the payoff and the second strongest for the opening; front-loading every good moment leaves the middle empty.
- **Move whole ideas.** Reordering single sentences breaks cadence, pronouns and cause, and a sentence assembled from parts is something the speaker did not say.
- **Said twice, kept once.** Keep the clearer, shorter, better-delivered take.
- **Re-hook at real turns** (a new question, a reversal), not on a timer; near the 3 and 6 minute marks is a common starting point in a long piece. A change of topic, place or time is where a transition, a text overlay or a held beat belongs; inside a topic, straight cuts.
- **Pace** is looser in setup, tightest at the peak, looser again at the end.
- **Ending.** Stop after the resolution. No recap and no signalled goodbye unless the editor's format has one.
- **Length.** As long as the promise needs. Viewers rarely stay with an instructional video past about 6 minutes, so split or cut before stretching.

## Do

- Read the shape before cutting: `map_footage` (read its `timeBase`), then `get_mapped_transcript` with `start`/`end` a section at a time, and `search_media` for where something was said.
- An idea is movable once it is its own clip: `split_clip` at its first word's `startSeconds` and after its last word's `endSeconds`. The right piece gets a new id, so re-read ids with `get_clips`, then pass every id on the track, in the new order, to `reorder_clips`. One call is final.
- Remove a section with `delete_clips { clipIds, ripple: true }` when it is whole clips, or `ripple_delete` between word edges when it is part of one.
- All of these act on one track. B-roll, text, music, a second camera or separate sound timed to a section stays where it was, so move or remove it with the section.
- Chapters are `add_marker` with a label. A marker does not follow clips, so add them after the order settles, at the section's first words, and label them with words spoken there: a label with no word spoken within about 2 s of its marker is flagged.
- If a reorder leaves a section without its context, restore the smallest bridge line or move the section back. Do not clear the track and rebuild it.

## Check

- Read the result top to bottom in `get_mapped_transcript` with the picture ignored: each section follows from the last, every question still comes before its answer, and no "this", "he" or "as I said" points at something cut or now later.
- Find the line that pays off the opening's promise.
- New joins land between words, and no `get_clips` row carries `replaysSourceOf` unless the repeat is meant.
- A speech-led piece for the web is watched muted by many. Add captions (`caption-design`) once the order settles, or say in the summary that there are none and why.
- Name the joins between moved sections as the ones to watch.

## Avoid

- Captions, music or colour before the order is settled.
- A structure formula applied against the brief.
