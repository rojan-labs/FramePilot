---
name: silence-and-filler-cutting
description: Remove silences, dead air, ums and false starts from speech — which pauses go and how much breath stays by genre, where a cut may land between words, when a filler stays in, and hiding the jump cuts left behind. Explains remove_silences and remove_filler_words.
tools: [remove_silences, remove_filler_words, analyze_silence, transcribe, get_mapped_transcript, get_transcript, map_time, ripple_delete, get_clips, list_edit_boundaries, add_clip, reorder_clips, punch_in]
---

# Silence and filler cutting

Dead air, fillers, false starts and repeats come out while the speaker still sounds like themselves. Which ideas stay is `story-structure` or `long-to-short`; cadence is `short-form-pacing`; conversations add `podcast-editing`.

## Decide

- **Which pauses go.** Leave anything under 0.2 s alone. Keep 0.2–0.6 s at clause and sentence ends. Tighten 0.6–1.0 s toward 0.3–0.5 s. Over 1 s is dead air unless it is a deliberate beat.
- **Not to zero.** Keep the breath and about 0.25 s between sentences, and at least 0.15 s after a word, because a transcribed word ends before its last consonant has decayed.
- **By genre.** Conversation, interview, long-form: cut pauses over 0.8–1.0 s, leave 0.4–0.5 s. Talking head, tutorial: over 0.5–0.6 s, leave about 0.3 s. Fast short: over 0.3–0.4 s, leave 0.2–0.3 s. A reflective speaker takes the looser end, an energetic one the tighter.
- **Beats that stay.** The pause before a punchline, after a heavy line or a question, an emotional breath, a silence while something happens on screen. Find them before any automatic pass, because the pass treats them as dead air.
- **Fillers.** Take out clusters ("um, uh, so, um"), false starts, repeated words and restarts. A lone "um" inside a flowing phrase can stay: a cut with no gap around it buys a visible jump for nothing.
- **Spoken filler** ("you know", "I mean", "kind of", an opening "so") is a choice, phrase by phrase. It goes when the sentence reads the same without it. It stays when it carries sense ("what kind of"), softens a claim the speaker meant to soften, or is how this speaker talks. A polished promo loses most of it; a conversation keeps most of it.
- **Where a cut lands.** Only in a gap between words, and preferably where the speaker is also still.
- **The jump it leaves.** On one camera every removal is a jump cut: accepted in a talking head for an online audience, hidden in interviews, client work, emotional moments, or where several land within a few seconds. Hold a punch-in on the incoming clip (commonly 115–130%; smaller looks like an error) or cover the join with b-roll (`broll-and-layering`).

## Do

- **Dead air is one `remove_silences` call,** after `transcribe`, because with a transcript the cuts stay out of words. `keepSeconds` stays on each side, so set it to half the pause you want left; a silence shorter than twice `keepSeconds` plus 0.05 s yields no cut. Clips whose speed is not 1× are skipped, so tighten before any retime.
- When nothing qualified, the result reports the longest silence: lower `minSilenceSeconds` toward it. An empty result does not mean the recording is tight.
- There is no keep-list. To hold a beat, set `minSilenceSeconds` above it and take longer dead air out by hand. To give one back, `add_clip` the missing stretch on the same track past the end of the timeline (`sourceStart` at the earlier clip's source out, same crop) and `reorder_clips` it into place.
- **Filler is one `remove_filler_words` call.** Leave `padSeconds` at its default, and pass `assetId` or `trackId` when the timeline holds anything besides the recording. It removes every match, so where each removal shows, cut only the clusters, by hand.
- **Spoken filler is the same tool's second level, English only.** A plain call lists each one with its second and the words around it. Read each in its sentence, then call again with `spokenFillers` set to the seconds of the ones to cut; `"all"` is for a request to strip all of it. Seconds move after a cut: use the newest list.
- A removed filler joins the pauses on either side into one, which `remove_silences` cannot see: find it in `get_mapped_transcript` and close it with `ripple_delete`.
- **By hand: false starts, repeats, single fillers.** Pass `startSeconds`/`endSeconds` from `get_mapped_transcript` to `ripple_delete`, not the raw `start`/`end`, which can round across the word edge. A cut strictly inside a word's frame span severs it; landing on its first or last frame is clean. Inside a running phrase keep 1–2 frames clear of each word.
- Ripple the latest range first, and re-read ids with `get_clips`. Source-time readings (`analyze_silence`, `get_transcript`) go through `map_time`. If the sound or a second camera sits on another track, take the same range out there too.
- `list_edit_boundaries` flags each `jump_cut` (measured footage only). For a held `punch_in` pass the same value as `fromScale` and `toScale`.

## Check

- `get_mapped_transcript` over the tightened stretch: no cut inside a word; no gap over your threshold except the beats you kept; none under about 0.15 s at a sentence end; no more than about 1 s before the first word or after the last. Where a spoken filler came out, the sentence still says the same thing.
- `get_clips`: no clip a few frames long left between cuts, which plays as a flash.
- Every `jump_cut` is accepted for the genre, punched or covered.
- Name the most heavily cut stretch as the place to listen for clicks, clipped breaths and changes in room tone. Fades at speech joins are in `audio-polish`.

## Avoid

- Removing every pause and breath, so the speaker sounds clipped and synthetic.
- Raising the threshold, or repeating the same call, after a pass that cut nothing.
- A dissolve on a jump cut inside one thought.
