---
name: caption-design
description: Captions and subtitles for speech — adding, restyling or repairing them: words per cue, line length, reading rate, size, contrast, placement off faces and clear of app buttons, emphasis, templates, and checking sync and legibility. Lines written for silent footage are text overlays.
tools: [get_mapped_transcript, get_timeline, discover_caption_styles, caption_the_edit, add_caption_layer, auto_emphasize_captions, set_track_caption_style, set_caption_style, verify_captions, check_caption_legibility, get_frame, measure_subject]
---

# Caption design

Captions are speech: every cue comes from transcribed words, and no caption tool takes text. Lines for footage with no speech are `text-overlays`. A caption spec in the request maps onto `set_track_caption_style` fields and replaces the template's.

## Decide

- **Legibility floor.** At most 2 lines, of about 42 characters in landscape and 25 in 9:16; at most about 20 characters per second. A cue starts with its first word and stays up roughly 0.8–7 s.
- **Register.** Short vertical video takes 2–5 words per cue in a bold sans-serif, white with a dark outline or shadow. Long-form takes full subtitle lines. Word-by-word looks show a 3–5 word phrase and highlight the spoken word inside it; one word per cue is for a punchy line or an explicit request.
- **Size.** The base is about 4.5% of the frame height, the floor for 9:16. `fontScale` multiplies it: about 1.3–2.2 in short-form, near 1 in landscape long-form.
- **Placement.** Low in the frame, off the eyes and mouth, and off any text already on screen. For TikTok, Reels and Shorts keep the whole block out of the top 15%, bottom 35%, left 6% and right 13%, where the apps draw their own text and buttons; a block centre near `yPercent` 55–62 usually clears both the face and the app. Landscape stays inside the central 90%.
- **Contrast.** Aim for 4.5:1 against the worst frame behind the cue; 3:1 is the floor. Footage is uncontrolled, so give the letters an outline, shadow or box.
- **Emphasis.** One word or phrase per cue, chosen for meaning (the number, the contrast, the payoff); emphasis everywhere is none.
- **One system.** One caption style and one motion idea per video. The maximal look (per-word animation, entrance, loop, thick outline, box, several accent colours) is built only on request.

## Do

- Run `caption_the_edit` after cuts and retimes settle and again after any later one. `short-form` (default) gives up to 6 words on 2 lines of 24 characters at up to 24 characters per second; `subtitle` gives up to 14 words on 2 lines of 42 at 17, so use it when reading comfort matters more than punch. `maxWordsPerCue` 4 or 5 gives the 3–5 word phrase.
- Pass the phrases you will emphasise to `keepTogether` (at most 6 words each), because the accent matches a phrase only inside one cue. Then call `auto_emphasize_captions` with the exact spoken words.
- `add_caption_layer` only patches a gap by hand: 0.25–10 s, at most 14 words, not across a cut.
- Start from a template in `discover_caption_styles` (karaoke and phrase families for readable emphasis, one-word and build for punchy shorts, editorial and cinematic for long-form) and override only what the format or brand needs.
- The shared look goes on the track with `set_track_caption_style`; `set_caption_style` is for a deliberate exception on one cue. Without `xPercent`/`yPercent` the block sits near the bottom edge, under the app's text on vertical platforms.
- Spacing values are fractions of the font size (em), never pixels. A chip that hugs the text is `background.paddingX` 0.4–0.5, `paddingY` 0.25–0.35, `radius` 0.2–0.4; shadow offsets stay within 0.5 and `letterSpacing` within -0.2–0.6. `outlineWidth` and `borderWidth` are sixteenths of the font size (1–2.5 typical, 3 heavy).
- See-through letters use `textOpacity`, never a translucent `textColor`, with an outline (`outlineWidth` 1.5–2) or a shadow to read by, and both under about 0.4 over busy footage. Frosted glass is `background.blur` 0.3–0.4 over a low-alpha tint (`#ffffff29` on dark or busy footage, `#0b0b0f4d` on bright). `glass`, `frosted-bar`, `glass-pill`, `ghost`, `hollow` and `veil` are ready-made.
- For the face line, `measure_subject` works when the speaker's background is removed; otherwise read it from `get_frame` on the tightest shot.
- Captions take no keyframes; their motion is the style's `animation`.
- Speech with no transcript goes to `edit-prep` first.

## Check

- Read the "verified: …" on every caption result. Repair timing by re-running `caption_the_edit`, not by nudging cues.
- `check_caption_legibility`: fix anything under 3:1 once on the track (outline, box, or a text colour far from the picture) and any cue over 2 rows or wider than the frame (lower `fontScale` or `maxWordsPerCue`), then run it again.
- `get_frame` at two or more cues, the busiest shot and a typical one: the whole cue is inside the safe box, reads at a glance, covers no face, graphic or app button, and is neither overbearing nor too small for a phone.
- You cannot judge motion at speed or correct a misheard word. Say so.

## Avoid

- Three-line cues, or a break that splits a name or an article from its noun.
- Several accent colours, or a second template mid-video.
- Calling captions done on a clean timing check without looking at one.
