---
name: hook-crafting
description: The first seconds of a video — a stronger opening, a hook, a cold open, a trailer start. Choosing the opening line or shot, cutting the run-up, hook text, and making a hook the editor named land on the right frame.
tools: [get_mapped_transcript, search_media, map_footage, search_visual, get_frame, get_clips, split_clip, reorder_clips, ripple_delete, add_text_layer, discover_text_overlay_styles, punch_in]
---

# Hook crafting

The opening seconds: which line or shot comes first, the frame it starts on, and what sits over it. Choosing a short's moment is `long-to-short`; the order after the opening is `story-structure`; designing the text is `text-overlays`.

## Decide

- **A hook the editor names is the hook.** Build it, then judge how it lands and say so if it will not hold.
- **What the opening owes.** In short-form the key message or strongest moment is inside the first 3 s, and the first frame already shows the subject, not black and not a logo. In long-form the viewer knows what the video is about within about 10 s. Contemplative work keeps its own tempo.
- **Start on the line, not the run-up.** Greetings, name cards, logos and throat-clearing go. Open on the first meaningful syllable, or on action already under way.
- **Choosing among candidates**, in this order: true to the video (the body pays it off); understandable cold, with no "this", "he" or "as I said" pointing at something unseen; specific (a number, a claim, a result, a question); short, one sentence. Shapes that work: the result first, a contrarian claim, a sharp question, an open mid-action, an unexpected first image, an open loop the body closes.
- **A hook borrowed from later.** Move the line, do not copy it, and only if it stands alone and the body then earns it. It should tease the payoff without spending it, and the place it was lifted from has to still make sense.
- **Hook text.** Under about 7 words, in the upper third and clear of the top edge, on from the first frame for at least 1.3 s, or 0.3 s per word when that is longer. It adds stakes or context; it does not repeat the spoken line, which is the captions' job.
- **One device per beat.** Text, a punch-in and a sound effect landing together compete. Use a slow push through the hook line or a punch on its key word, not both.

## Do

- Candidates in speech come from `get_mapped_transcript`, `search_media` and `map_footage` highlights (read its `timeBase` first). For a visual opening use `search_visual`, then look with `get_frame { assetId, sourceSeconds }` and start the shot where the motion or the reveal is already under way.
- To bring a line to the front, make it its own clip with `split_clip` at its first word's `startSeconds` and after its last word's `endSeconds`. The right piece gets a new id, so re-read ids with `get_clips`. Then `reorder_clips` with every clip id on that track in the new order; one reorder is final.
- Cut the run-up with `ripple_delete` from 0 to the first word's `startSeconds`, less 1–3 frames so the word is whole. It shortens one track, so text, music or b-roll timed to the old opening has to move too.
- Hook text is `add_text_layer` from `start` 0; `yPercent` about 20–28 sits in the upper third, below the top 15% that platform interfaces cover.
- `punch_in` with no scales is the slow push (1.0 → 1.2 across the clip). For a hard punch on one word, split at the word and pass the same `fromScale` and `toScale` on that piece.

## Check

- `get_frame { timeSeconds: 0 }`: not black, not a logo, the subject framed, the text readable and off the face.
- `get_mapped_transcript { start: 0, end: 6 }`: the first word starts within a few frames of 0 and is whole, and in a short the promise is spoken inside 3 s.
- The line after the hook follows without a dangling reference, and nothing plays twice (`replaysSourceOf` on a `get_clips` row).
- Find the line in the body that pays the promise off.
- Ask the editor to watch the first five seconds for the energy of the delivery and the cut into the second line.

## Avoid

- Shock over relevance.
- Showing the payoff twice.
- Restoring the whole warm-up when a moved hook feels contextless: add the smallest bridge after it, or take the next-best self-contained line.
