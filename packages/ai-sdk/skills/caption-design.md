---
name: caption-design
description: Captions and subtitles for speech — adding, restyling or repairing them: words per cue, line length, reading rate, size, contrast, placement off faces and clear of app buttons, emphasis, templates, and checking sync and legibility. Lines written for silent footage are text overlays.
tools: [get_mapped_transcript, get_timeline, discover_caption_styles, caption_the_edit, add_caption_layer, auto_emphasize_captions, set_track_caption_style, set_caption_style, verify_captions, check_caption_legibility, get_frame, measure_subject]
---

# Caption design

Captions are speech: every cue comes from transcribed words, and no caption tool takes text. Lines written for footage with no speech are `text-overlays`. A caption spec in the request (font, size, colours, placement, pill, word animation, highlight colour) maps onto `set_track_caption_style` fields and replaces the template's. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Legibility floor.** At most 2 lines; about 42 characters per line in landscape, about 25 in 9:16. Reading rate at most about 20 characters per second (roughly 3 words per second, at least 0.3 s per word), because past that the viewer reads and misses the picture. A cue starts with its first word and stays up roughly 0.8–7 s.
- **Register.** Short vertical video: 2–5 words per cue, bold sans-serif, white with a dark outline or shadow. Long-form, or anything read with care: full subtitle lines. Word-by-word looks show a 3–5 word phrase and highlight the spoken word inside it; one word per cue is shorter than any subtitle standard allows and stops the eye looking back, so keep it for a punchy line or an explicit request.
- **Size.** The base size is 1/22 of the frame height (about 4.5%), the floor for 9:16; `fontScale` multiplies it. Short-form practice is 6–10% of frame height, `fontScale` about 1.3–2.2; landscape long-form sits near 1.
- **Placement.** Low in the frame, off the eyes and mouth, and off any text already on screen. For TikTok, Reels and Shorts keep the whole block out of the top 15%, bottom 35%, left 6% and right 13%, where the apps draw their own text and buttons; a block centre near `yPercent` 55–62 usually clears both the face and the app. Landscape: inside the central 90%.
- **Contrast.** Aim for 4.5:1 against the worst frame behind the cue; 3:1 is the floor. Footage is uncontrolled, so give the letters an outline, shadow or box: a light, un-outlined caption over a light shirt, wall or sky does not read however well it is timed.
- **Emphasis.** One emphasised word or phrase per cue, chosen for meaning (the number, the contrast, the payoff); emphasis everywhere is none.
- **One system.** One caption style and one motion idea per video. The maximal look (per-word animation, entrance, loop, thick outline, box, several accent colours) is built only on request.

## Do

- `caption_the_edit` captions the whole edit in one call, replacing the cues on the track; cues inherit word timings, so run it after cuts and retimes settle and again after any later one. It reads the mapped transcript, breaks cues and lines at phrase boundaries (after punctuation, never stranding an article, preposition or auxiliary) and never lets a cue cross a break in the speech. Presets: `short-form` (default; up to 6 words on 2 lines of 24 characters, 0.5–3.5 s), `subtitle` (up to 14 words on 2 lines of 42 characters, 17 characters per second, 0.8–6 s), `one-word`. `maxWordsPerCue` (1–14) tightens a preset; 4 or 5 gives the 3–5 word phrase. `short-form` permits 24 characters per second, so use `subtitle` when reading comfort matters more than punch.
- `keepTogether` (up to 30 phrases of at most 6 words) keeps a phrase on one cue. Pass the phrases you will emphasise, before `auto_emphasize_captions`, because the accent matches a phrase only inside one cue.
- `add_caption_layer` makes one cue from the transcript over a range and only patches a gap by hand: 0.25–10 s, at most 14 words, not across a cut. Never build a track from it or lay one full-duration block.
- `discover_caption_styles` lists templates and the bundled fonts with the scripts each can draw; anything else is refused. Start from a template (karaoke and phrase families for readable emphasis, one-word and build for punchy shorts, editorial and cinematic for long-form) and override only what the format or brand needs.
- The shared look goes on the track with `set_track_caption_style`: template, font, `fontScale`, colours, outline, placement, `maxWidthPercent`, spacing, background, shadow, animation, accent. `xPercent`/`yPercent` are the block centre in percent of the frame, held to 10–90 unless `safeArea` is false; without them the block sits near the bottom edge, under the app's text on vertical platforms. `set_caption_style` overrides one cue, for deliberate exceptions.
- Units: `background.paddingX`, `paddingY`, `radius` and `blur`, `shadow.blur`, `offsetX` and `offsetY`, and `letterSpacing` are fractions of the font size (em), never pixels. A chip that hugs the text is `paddingX` 0.4–0.5, `paddingY` 0.25–0.35, `radius` 0.2–0.4; shadow offsets stay within 0.5 and `letterSpacing` within -0.2–0.6. `outlineWidth` and `borderWidth` are sixteenths of the font size (1–2.5 typical, 3 heavy).
- Translucent looks are style fields. See-through letters: `textOpacity` (0–1; 0 is hollow), never a translucent `textColor`, with something solid to read by: an outline rim (`outlineColor` + `outlineWidth` 1.5–2) or a shadow, and both once it drops under about 0.4 over busy footage. Frosted glass: `background.blur` 0.3–0.4 over a low-alpha tint (`#ffffff29` on dark or busy footage, `#0b0b0f4d` on bright), optionally a rim (`borderColor` `#ffffff73`, `borderWidth` 1). `glass`, `frosted-bar`, `glass-pill`, `ghost`, `hollow` and `veil` are ready-made.
- `auto_emphasize_captions` takes 1–12 exact spoken words or phrases from `get_mapped_transcript` (invented text is refused), with optional `color` and `fontScale` (1–3), and keeps the track's styling.
- For the face line, `measure_subject` gives the head top and shoulder line when the speaker's clip has its background removed; otherwise read it from `get_frame` on the tightest shot.
- Captions take no keyframes; their motion is the style's `animation`.

## Check

- Every caption result carries its timing check as "verified: …"; run `verify_captions` only after later edits move the speech, and repair what it reports by re-running `caption_the_edit`, not by nudging cues. A cue over a picture-only cut (b-roll under one sentence) is accepted.
- `check_caption_legibility` measures contrast on sampled cues (or the `times` you give) and lays out every cue as the export draws it. Fix anything under 3:1 once on the track (outline, box, or a text colour far from the picture) and any cue over 2 rows or wider than the frame (lower `fontScale` or `maxWordsPerCue`), then run it again.
- Look with `get_frame` at two or more cues over different backgrounds, the busiest shot and a typical one: the whole cue is inside the safe box, reads at a glance, covers no face, graphic or app button, and is neither overbearing nor too small for a phone.
- Not possible from here: measuring reading rate after the fact (the preset sets it), judging motion at speed, or correcting a word the transcript misheard. Say so, and report a look you did not view as unreviewed.
- Speech with no transcript goes to `edit-prep` first.

## Avoid

- Captioning before the cut settles, or leaving stale cues after a later cut.
- Captions too fast, too small, over a face, or hidden under the app's buttons.
- One word per cue by default; three-line cues; a break that splits a name or an article from its noun.
- Emphasis on every cue, several accent colours, or a second template mid-video.
- Calling captions done on a clean timing check without looking at one.
