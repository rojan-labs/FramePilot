---
name: silence-and-filler-cutting
description: Remove silences, dead air, ums and false starts from speech — which pauses go and how much breath stays by genre, where a cut may land between words, when a filler stays in, and hiding the jump cuts left behind. Explains remove_silences and remove_filler_words.
tools: [remove_silences, remove_filler_words, analyze_silence, transcribe, get_mapped_transcript, get_transcript, map_time, ripple_delete, get_clips, list_edit_boundaries, add_clip, reorder_clips, punch_in]
---

# Silence and filler cutting

Tightening speech: dead air, filler words, false starts and repeats come out while the speaker still sounds like themselves. Which ideas stay is `story-structure` or `long-to-short`; cadence is `short-form-pacing`; conversations add `podcast-editing`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Which pauses go.** Leave anything under 0.2 s alone: that is articulation, not a pause. Keep 0.2–0.6 s at clause and sentence ends, where a listener expects a breath. Tighten 0.6–1.0 s toward 0.3–0.5 s. Over 1 s is dead air unless it is a deliberate beat.
- **Not to zero.** Keep the breath and about 0.25 s between sentences, and at least 0.15 s after a word, because a transcribed word ends before its last consonant has decayed.
- **By genre** (common starting points). Conversation, interview, long-form: cut pauses over 0.8–1.0 s, leave 0.4–0.5 s. Talking head, tutorial: over 0.5–0.6 s, leave about 0.3 s. Fast short: over 0.3–0.4 s, leave 0.2–0.3 s. A reflective speaker takes the looser end, an energetic one the tighter.
- **Beats that stay.** The pause before a punchline, after a heavy line or a question, an emotional breath, a silence while something happens on screen. Find them before any automatic pass, because the pass treats them as dead air.
- **Fillers.** Take out clusters ("um, uh, so, um"), false starts, repeated words and restarts. A lone "um" inside a flowing phrase can stay: fillers do not hurt comprehension, and a cut with no gap around it buys a visible jump for nothing. A clean result outranks a complete removal.
- **Spoken filler** ("you know", "I mean", "kind of", an opening "so" or "well") is a choice, phrase by phrase. It goes when the sentence reads the same without it. It stays when it carries sense ("what kind of", "as you know"), softens a claim the speaker meant to soften, or is how this speaker talks. A polished promo or an ad loses most of it; a conversation keeps most of it.
- **Where a cut lands.** Only in a gap between words, and preferably where the speaker is also still: a cut that is right in the transcript can be wrong in the picture.
- **The jump it leaves.** On one camera every removal is a jump cut: accepted in a talking head for an online audience, hidden in interviews, client work, emotional moments, or where several land within a few seconds. Nearly identical frames read as a stutter and a clear change as a cut, so hold a punch-in on the incoming clip (commonly 115–130%; smaller looks like an error) or cover the join with b-roll (`broll-and-layering`).

## Do

- **Dead air is one `remove_silences` call.** It measures the recording and ripple-deletes every silence of at least `minSilenceSeconds` (default 0.5, range 0.2–10) wherever that asset plays. `keepSeconds` (default 0.15, range 0–2) stays on each side, so set it to half the pause you want left; a silence shorter than twice `keepSeconds` plus 0.05 s yields no cut. `assetId` names the recording (default: the asset under the first picture clip), `trackId` limits it to one track, `noiseFloorDb` (default −30) is the level under which audio counts as silent.
- Run `transcribe` first: with a transcript the cuts are pulled back out of any word they would open in. Clips whose speed is not 1× are skipped, so tighten before any retime.
- When nothing qualified, the result reports how many silences it measured and the longest: lower `minSilenceSeconds` toward that. An empty result does not mean the recording is tight.
- There is no keep-list. To hold a beat, set `minSilenceSeconds` above it and take longer dead air out by hand. To give one back, `add_clip` the missing stretch on the same track past the end of the timeline (`sourceStart` at the earlier clip's source out, same crop) and `reorder_clips` it into place; a clip cannot extend into its neighbour.
- `analyze_silence` only measures, in source time: use it to learn how long a pause is, not to replay its ranges as a list of deletes.
- **Filler is one `remove_filler_words` call.** It needs a transcript and ripple-deletes every hesitation word (um, uh, er, ah, hmm, mhm and the like). `words` replaces that list with up to 50 words or phrases of your own, matched wherever they are said. Leave `padSeconds` at its default (0.04); the cut stops at the neighbouring words. Pass `assetId` or `trackId` when the timeline holds anything besides the recording, so cuts land only on the speech. It removes every match, so where each removal shows, cut only the clusters, by hand.
- **Spoken filler is the same tool's second level, English only.** A plain call leaves it in and lists each one with its timeline second and the words around it. Read each in its sentence, then call again with `spokenFillers` set to the listed seconds of the ones to cut; `"all"` takes every one listed. The list leaves out uses it can tell carry meaning, but it reads words, not intent, so "all" is for a request to strip all of it. Seconds move after a cut: use the newest list.
- A removed filler joins the pauses on either side into one. `remove_silences` measures the source recording and cannot see that gap: find it in `get_mapped_transcript` and close it with `ripple_delete`.
- **By hand: false starts, repeats, single fillers.** In `get_mapped_transcript` each word has `startFrame`/`endFrame` and the same edges as `startSeconds`/`endSeconds`. Pass those seconds to `ripple_delete`, not the raw `start`/`end`: cut times round to the nearest frame, and a raw time can round across the word edge. A cut strictly inside a word's frame span severs it, and no audio work puts the consonant back; landing on its first or last frame is clean. Inside a running phrase keep 1–2 frames clear of each word (about 0.03–0.07 s at 30 fps).
- With several ranges from one reading, ripple the latest first. A cut inside a clip renames its pieces, so re-read ids with `get_clips`. Source-time readings (`analyze_silence`, `get_transcript`) go through `map_time`. `ripple_delete` shortens one track: if the sound or a second camera sits on another, take the same range out there too.
- **Hiding a jump.** `list_edit_boundaries` flags `jump_cut` where one shot is joined to itself with under about 2 s removed (measured footage only). `punch_in` with no scales animates 1.0 → 1.2 across the whole clip; for a held punch pass the same value as `fromScale` and `toScale`.

## Check

- `get_mapped_transcript` over the tightened stretch: no cut frame strictly inside a word's `startFrame`–`endFrame`; no gap between words over your threshold except the beats you kept; none under about 0.15 s at a sentence end; no more than about 1 s before the first word or after the last. Where a spoken filler came out, the sentence still says the same thing.
- `get_clips`: no clip a few frames long left between cuts, which plays as a flash.
- `list_edit_boundaries`: every `jump_cut` is accepted for the genre, punched or covered.
- Not checkable from here: how the joins sound (clicks, clipped breaths, a change in room tone). Name the most heavily cut stretch as the place to listen. Short fades at speech joins are in `audio-polish`.

## Avoid

- Removing every pause and breath, so the speaker sounds clipped and synthetic.
- Trimming to the transcript's word time and clipping the word's ending.
- One setting for every genre; no gap left before a punchline.
- Stripping every "um" from a conversation, or every "you know" from someone whose voice it is.
- Raising the threshold, or repeating the same call, after a pass that cut nothing.
- A dissolve on a jump cut inside one thought.
