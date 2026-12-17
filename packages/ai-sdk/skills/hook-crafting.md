---
name: hook-crafting
description: The first seconds of a video — a stronger opening, a hook, a cold open, a trailer start. Choosing the opening line or shot, cutting the run-up, hook text, and making a hook the editor named land on the right frame.
tools: [get_mapped_transcript, search_media, map_footage, search_visual, get_frame, get_clips, split_clip, reorder_clips, ripple_delete, add_text_layer, discover_text_overlay_styles, punch_in]
---

# Hook crafting

The opening seconds: which line or shot comes first, the exact frame it starts on, and what sits over it. Which moment of a long recording becomes a short is `long-to-short`; the order of everything after the opening is `story-structure`; designing the text is `text-overlays`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **A hook the editor names is the hook.** A shot, a line, a text, a treatment: build that, then judge how it lands (the first frame, the trim, whether text and motion compete) and say so if it will not hold. Choosing one yourself is for requests that leave the opening open.
- **What the opening owes.** In short-form the key message or strongest moment is inside the first 3 s, and the first frame already shows the subject, not black and not a logo. In long-form the viewer knows what the video is about within about 10 s (a common starting point) and the opening delivers what they were promised when they clicked. Contemplative work keeps its own tempo; do not push short-form urgency onto it.
- **Start on the line, not the run-up.** Greetings, name cards, logos, "so today I want to talk about" and throat-clearing go. Open on the first meaningful syllable, or on action already under way: a shot that is moving on its first frame holds better than one that starts at rest.
- **Choosing among candidates**, in this order: true to the video (the body pays it off); understandable cold, with no "this", "he" or "as I said" pointing at something unseen; specific (a number, a claim, a result, a question the viewer wants answered); short, one sentence. Shapes that work: the result first, a bold or contrarian claim, a sharp question, an open mid-action, an unexpected first image, an open loop the body closes.
- **A hook borrowed from later.** Move the line to the front only if it stands alone and the body then earns it. Move it, do not copy it: the same footage twice reads as a mistake. It should tease the payoff without spending it, the place it was lifted from has to still make sense, and after it only the setup the next line needs stays.
- **Hook text.** Under about 7 words, in the upper third and clear of the top edge, on from the first frame for at least 1.3 s, or 0.3 s per word when that is longer. It adds stakes or context; it does not repeat the spoken line, which is the captions' job.
- **One device per beat.** Text, a punch-in and a sound effect landing together compete. A slow push through the hook line or a punch on its key word, not both.

## Do

- Candidates in speech: `get_mapped_transcript` with `start`/`end` reads a stretch of the edit; `search_media` finds a phrase and answers in timeline seconds; `map_footage` highlights point at strong moments (read its `timeBase` before using a time). For a visual opening, `search_visual`, then look at the source with `get_frame { assetId, sourceSeconds }`.
- A named hook shot still needs its best seconds: look at the source and start it where the motion or the reveal is already under way.
- To bring a line or shot to the front, make it its own clip with `split_clip` at its first word's `startSeconds` and after its last word's `endSeconds` (from `get_mapped_transcript`). The left piece keeps the clip id and the right gets a new one, so re-read ids with `get_clips`. Then `reorder_clips` with every clip id on that track in the new order: it re-lays the track end to end and deletes nothing. `move_clip` cannot reorder, and one reorder is final.
- Cut the run-up with `ripple_delete` from 0 to the first word's `startSeconds`, less 1–3 frames so the word is whole. Use the returned seconds, not the raw `start`: cut times round to the nearest frame. `ripple_delete` shortens one track, so text, music or b-roll timed to the old opening on other tracks has to move too.
- Hook text is `add_text_layer` from `start` 0: `yPercent` places the box centre (about 20–28 sits in the upper third, below the top 15% that platform interfaces cover), `sizePercent` is the glyph height as a share of frame height, and `style` takes an id from `discover_text_overlay_styles`.
- `punch_in` with no scales animates 1.0 → 1.2 across the whole clip, which is the slow push. For a hard punch on one word, split at the word and pass the same value as `fromScale` and `toScale` on that piece.

## Check

- `get_frame { timeSeconds: 0 }`: not black, not a logo, the subject framed, the text readable and off the face.
- `get_mapped_transcript { start: 0, end: 6 }`: the first word starts within a few frames of 0 and is whole; in a short the promise is spoken inside 3 s. More than about 1 s with no word and no sound at the head is flagged as dead air.
- The line after the hook follows without a dangling reference, and nothing plays twice: a `get_clips` row carries `replaysSourceOf` when its clip repeats over 0.5 s of an earlier clip's source.
- The body pays the promise off: find the line that does it.
- Not checkable from here: how the opening plays, the energy of the delivery and whether the cut into the second line sounds natural. Ask the editor to watch the first five seconds.

## Avoid

- Opening on a greeting, a logo, a name card or a slow intro.
- Shock over relevance; a promise the body does not keep.
- Clipping the first word.
- Spending the whole payoff in the hook, or showing it twice.
- Every emphasis device stacked on the first beat.
- Hook text that repeats the line word for word.
- Replacing the hook the editor chose with your own.
- Restoring the whole warm-up when a moved hook feels contextless: add the smallest bridge after it, or take the next-best self-contained line.
