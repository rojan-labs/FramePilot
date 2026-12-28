---
name: text-overlays
description: Typography on screen that is not speech. Load before choosing a typeface or colour for any title, big word, text behind a person, lower third, label, quote or end card — one type system chosen from the film, scale and placement, legibility without borders, lockups, hold time, brand fonts, restyling.
tools: [get_timeline, get_mapped_transcript, get_frame, discover_text_overlay_styles, add_text_layer, set_text_style, add_shape, set_element_animation, add_keyframes, trim_clip, move_clip, detect_beats]
---

# Text overlays

Authored text on the picture. Spoken words on screen are `caption-design`; boxes and arrows that point at something are `stickers-and-callouts`; placing text behind a person is `masking-and-compositing`, in this system's face at its heaviest weight. A typography system in the request (families, colours, sizes, hierarchy, placement, motion) is the design: pass it explicitly on top of the closest designed style, and use its copy unless you have a better line and say so. These are defaults for what the request leaves open; what the editor specifies wins: asked for huge yellow caps with a border, do that.

## Decide

- **One type system per film.** Settle it before the first overlay and say it in your plan with the reason from this film: at most two families (a display and a text face, or one family in two weights), one accent beside white and black, one or two entrances. Every overlay uses it, each role set identically, because a fresh look per card reads as templates.
- **Choose the face from the footage and the brief:** era, energy, subject, place. Read the typefaces (`discover_text_overlay_styles` with `fonts`), shortlist three that suit for different reasons, and take the one you could not swap into another film. The first face that comes to mind for a genre (heavy condensed caps for anything loud, a brush script for anything street) is the one every edit in that genre uses: pick it only for a reason in this film. Each listing names good pairs. A brand's own type wins; if it is not bundled, take the closest and say so.
- **Take the colour from the picture.** White or off-white carries most type. The accent is the brand's, or a colour already in the shots (a wall, a shirt, paint) judged by eye on `get_frame`, since no tool samples a pixel, and held to the grade's saturation. Pure yellow or red over grey is the stock thumbnail look: use it when the editor or the film gives a reason.
- **Loud is contrast of scale.** On widescreen, supporting text is about `sizePercent` 3–6 and a title 8–16, at least 1.5× larger. A word that fills the frame is the poster moment: once, twice at most, on the biggest beat, because a third makes none of them big. One idea per frame, with space around it.
- **Legible without a border.** In this order: move the type to a calm part of the frame; darken or soften what is behind it (the shot's grade, or a translucent dark `add_shape` rectangle on a track behind the text); a soft shadow; last, a thin outline (`outlineWidth` 1 or less). A thick border hides the letterforms and reads as a thumbnail. Aim for 4.5:1 on small text and 3:1 on large, against the worst frame behind it.
- **Earn it.** One overlay, one idea, and only information the voice and picture do not already give; repeated narration fights the captions.
- **Hold time.** Fully on screen for at least max(1.3 s, 0.3 s × words), on top of the entrance and exit, because text cannot be read while it is arriving. Add time for a name, a number, or action behind it. Shorten the copy before extending the hold: 3–7 words, about 30 characters per line, 3 lines at most.
- **Lower thirds.** The name comes up a beat after the person starts speaking, once face and voice are established, and stays 4–7 s (3–5 s for a short name and role). Name large and bold, role smaller.
- **Placement.** Keep one margin and one alignment through the film. Type set against the empty side of the shot has more tension than type centred by habit. Landscape: inside the central 90%. Vertical for TikTok, Reels and Shorts: out of the top 15%, bottom 35%, left 6% and right 13%, where the apps draw their own text and buttons. Off faces, off the captions, off whatever the shot is about.
- **Together in, together out.** Text and graphics that appear together leave together; staggered exits look like a mistake.
- **A full-screen or story card** never covers a line the viewer needs to see said. It moves in and out briefly, has sound under it, and is set as a title, not where a subtitle sits.

## Do

- A designed style is a starting layout; your system's face and colour go over it. `discover_text_overlay_styles` lists each with what it is for and what it puts on screen; `query` searches both, `category` narrows (`combos` are the multi-font lockups).
- `add_text_layer` with `style` brings the whole look: outline, shadow or chip, and placement. Any styling argument beside it overrides only that field: `fontFamily` with a `fontWeight` its listing gives, `color`, `outlineWidth: 0`.
- A lockup style sets each line of `text` in its own face (a kicker over a headline, a name over a role). Its listing ends with the lines it expects: write one line per part, joined by a line break, in that order, or the parts land in the wrong faces.
- `sizePercent` is the glyph height in percent of the frame height (8 is caption-sized, 18 or more dominates the frame). A pixel size in a brief converts as px ÷ frame height × 100: 140 px on a 1920-high frame is about 7.3.
- `xPercent`/`yPercent` are the centre of the text box in percent of the frame, and `boxWidthPercent` is the wrap width. A style's box is wide: near an edge, narrow it, or the overlay is moved until the box is in frame. Lower-third styles sit about three quarters of the way down, inside the bottom zone of the vertical apps: raise them with `yPercent` there.
- A word too wide for its box widens the box (up to 92% of the frame), then comes down in size, so it may draw smaller than you asked.
- Tune the setting: big caps take tight tracking (`letterSpacing` -0.02 to 0) and `lineHeight` near 0.9, small caps lines take 0.1–0.25 (a brief's "+250 tracking" is 0.25). `outlineWidth: 0` and `shadow: "none"` drop a style's own. Never fake tracking with spaces.
- Change a placed overlay with `set_text_style` and only what changes; a new `style` keeps its place. In a lockup every line follows; `line: 2` changes only the second; `gapPercent` sets the gap above. Never re-add it. Timing is `trim_clip` and `move_clip`.
- Two overlays at once are fine: a busy track sends the new one to another overlay track and the result says where. The same words over an overlapping time are refused.
- Movement is `set_element_animation` or `add_keyframes`, in the language `motion-design` sets. No word-by-word entrance, tracking animation or stroke-on: build the nearest honest version (one overlay per line, each on its beat) and say so.
- A quote uses the words as heard, and shows while they are heard: `add_text_layer` without `start` and `end` finds the time. Reword it, and it loses the quote marks and the quote look.
- `typewriter` (an in) suits short text that reads as being written, at about 0.06 s a letter.
- Timed to music: `detect_beats` on the placed music, and start each overlay on a beat it gives.

## Check

- `get_frame` mid-span on each overlay: every word is inside the safe area, reads at a glance, and covers no face, caption or graphic.
- Before finishing, count across the film: families (2), accents (1), frame-filling words (2 at most), outlined or boxed overlays (each with a reason you can name). Over a count, restyle or remove the weakest.
- Swap test: if this type would suit any other video in the genre, choose again.
- Each overlay's span against the hold floor for its word count.
- Spelling of every name, title and number against the request.
- Nothing measures reading time or contrast for text overlays, so a look you did not view is reported as unviewed.

## Avoid

- Gone before it can be read, or a name left up for the whole interview.
- Text over a face, over the captions, or under an app's buttons.
- Quietly replacing the editor's fonts and colours with a preset, or a stock look because it is quick.
- A crowded frame: remove the least important text.
