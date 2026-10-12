---
name: text-overlays
description: On-screen text that is not speech — titles, typography and type choice, brand fonts, headings, lower thirds, labels, quotes, end cards, kinetic type, text over silent footage: choosing typefaces and styles that fit the brief, pairing, hold time, safe placement, lockups, restyling placed text.
tools: [get_timeline, get_mapped_transcript, get_frame, discover_text_overlay_styles, add_text_layer, set_text_style, set_element_animation, add_keyframes, trim_clip, move_clip, detect_beats, map_time]
---

# Text overlays

Authored text on the picture: titles, headings, lower thirds, labels, statistics, quotes, end cards, and story lines over footage with no speech. Spoken words on screen are `caption-design`; boxes and arrows that point at something are `stickers-and-callouts`; text behind a person is `masking-and-compositing`. A typography system in the request (families, colours, sizes, hierarchy, placement, motion) is the design: pass it explicitly on top of the closest designed style, keep every overlay of one role identical, and use its copy unless you have a better line and say so. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Choose the type for this piece.** Read the register from the brief and the footage first: tone, brand, era, energy, audience. Then browse: `discover_text_overlay_styles` says what each style is for, and with `fonts` describes every bundled face. Pick one or two faces whose character fits that register, not the face that comes to mind first or the one used last time; a sports film, a wedding, a product launch and a quiet documentary should not share a typeface. An open brief is an invitation to make a distinctive choice: make it, and say what you chose and why. A brand's own type in the request wins; when its face is not bundled, take the closest in character and say so.
- **Pair with intent.** One face carries the headlines and a second (or another weight of the first) the supporting lines, and they differ clearly in one way: a display or serif headline over a quiet sans, a condensed headline over a wide tracked kicker, a script accent over caps. Each face's listing names faces that set well beside it. A third face is only ever a script or hand accent.
- **Earn it.** One overlay, one idea, and only information the voice and picture do not already give; text that repeats the narration fights the captions for the same eyes.
- **Hold time.** Fully on screen for at least max(1.3 s, 0.3 s × words), on top of the entrance and exit, because text cannot be read while it is arriving. Add time for a name, a number or an unfamiliar word, and when the viewer is also watching action. Shorten the copy before extending the hold: 3–7 words, about 30 characters per line, 3 lines at most.
- **Lower thirds.** The name comes up a beat after the person starts speaking, once face and voice are established, and stays 4–7 s (3–5 s for a short name and role). Left up for the whole answer it stops being information. Name large and bold, role smaller.
- **Hierarchy.** A title is clearly larger than body text, about 1.5× or more. One style per role: every name in the same lower third, every section card in the same headline, because mixed looks read as inconsistency, not variety.
- **Placement.** Landscape: inside the central 90%. Vertical for TikTok, Reels and Shorts: out of the top 15%, bottom 35%, left 6% and right 13%, where the apps draw their own text and buttons. Off faces, off the captions, off whatever the shot is about.
- **Contrast.** 4.5:1 for small text and 3:1 for large text against the worst frame behind it, so over footage the style's outline, shadow or chip stays on.
- **Together in, together out.** Text and graphics that appear together leave together; staggered exits look like a mistake.

## Do

- Start from a designed style, not bare text. `discover_text_overlay_styles` lists each style with what it is for and one line on what it puts on screen (typeface, colour, size, where it sits, how it stands off the picture), and `query` searches both ("documentary", "playful", "luxury"); `category` narrows it: `lower-thirds` for names and roles, `headlines` for hooks and section cards, `callouts` for a word or number to notice, `social` for calls to action, `quotes` for a line someone said, `script` for a handwritten aside, `combos` for multi-font lockups, `basic` and `retro` for the rest.
- `add_text_layer` with `style` brings the whole look: outline, shadow or chip, and placement. Any styling argument beside it overrides only that field, so a style whose layout fits but whose face does not takes the face you chose as `fontFamily`, with a `fontWeight` inside the range its listing gives. A style is a starting point, not the design.
- A lockup style sets each line of `text` in its own face (a kicker over a headline, a name over a role). Its listing ends with the lines it expects: write one line per part, joined by a line break, in that order, or the parts land in the wrong faces.
- `sizePercent` is the glyph height in percent of the frame height (8 is caption-sized, 18 or more dominates the frame). A pixel size in a brief converts as px ÷ frame height × 100: 140 px on a 1920-high frame is about 7.3.
- `xPercent`/`yPercent` are the centre of the text box in percent of the frame, and `boxWidthPercent` is the wrap width. A style's box is wide, so an overlay asked for near an edge is moved until its box is in frame. Lower-third styles sit about three quarters of the way down, inside the bottom zone of the vertical apps: raise them with `yPercent` there.
- Words are fitted, not refused: a word too wide for its box widens the box (up to 92% of the frame), then comes down in size, so the size drawn may be smaller than the size asked for. `fontFamily` takes only a bundled family, and `fontWeight` is held to the weights it ships.
- Typography arguments, each overriding one field of the style: `letterSpacing` in em, -0.2 to 0.6 (a brief's "+250 tracking" is 0.25; styles described as wide tracking carry about 0.22); `lineHeight` 0.7–3 ("leading 0.9" is 0.9); `fontStyle: "italic"` only in a family that ships one (refused otherwise, with the list); `textTransform`; `textOpacity` 0–1; `outlineWidth` in sixteenths of the size (1–2.5 typical, 8 the limit) with `outlineColor`; `shadow` {color, blur, offsetX, offsetY} in em, offsets within 0.5, or `"none"` to drop a style's. A brief's "shadow, no outline" is `outlineWidth: 0` plus a `shadow`. Never fake tracking with spaces between letters: each letter then wraps and fits as its own word.
- Change a placed overlay with `set_text_style` and only what changes: its words, a new `style` (which keeps the overlay where it sits), size, font, colour, position, typography. Never delete and re-add it. Timing is `trim_clip` and `move_clip`.
- Two overlays at once are fine: a busy track sends the new one to another overlay track and the result says where. The same words over an overlapping time are refused, because the copies would draw on top of each other.
- Motion is whole-element: `set_element_animation` gives an overlay an in, an out (`fade`, `pop`, a slide, `wipe`, `blur`) and one loop, and `add_keyframes` moves, scales, rotates or fades it with easing. There is no per-letter or per-word reveal, typewriter, tracking animation or stroke-on: build the nearest honest version (one overlay per line, each entering on its beat, or one clean entrance) and say what was simplified. `motion-design` sets the language.
- Timed to music: `detect_beats`, then `map_time`, and start each overlay on its onset so the entrance begins on the beat.

## Check

- `get_frame` mid-span over the real footage, once per style and placement: every word is inside the frame and the safe area, reads at a glance, and covers no face, caption or graphic.
- Each overlay's span against the hold floor for its word count, and against the words it answers in the mapped transcript.
- Spelling of every name, title and number against the request.
- Nothing measures reading time or contrast for text overlays, so a look you did not view is reported as unviewed.

## Avoid

- Text that repeats what the captions already say.
- Gone before it can be read, or a name left up for the whole interview.
- Type picked by habit: the same face on every piece whatever its register, or the first style in the list because it was first.
- A third face without a reason, or a different look for each title of one role.
- Text over a face, over the captions, or under an app's buttons.
- Quietly replacing the editor's fonts and colours with a preset.
- A crowded frame: when it will not clear, remove the least important text.
- Deleting and re-adding an overlay to restyle it.
