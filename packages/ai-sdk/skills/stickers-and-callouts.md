---
name: stickers-and-callouts
description: Stickers, emoji and callouts — highlight boxes, arrows, hand-drawn circles, stars, underlines, numbered badges: whether one earns its place, one drawn style, on the word or action; animate, restyle, remove. The guide to search_elements, add_sticker, add_shape, set_shape_style.
tools: [get_mapped_transcript, get_frame, get_timeline, get_clips, measure_subject, search_elements, add_sticker, add_shape, set_shape_style, set_element_animation, move_clip, trim_clip, delete_clip]
---

# Stickers and callouts

A callout points at the right thing on the right word, then gets out of the way; a sticker punctuates one moment. Text the viewer should read, and the film's accent colour, is `text-overlays`: load it before choosing either. What the request sets replaces the defaults here, but the limits on where an element may sit still hold.

## Decide

- **Only what is not obvious.** Mark what the viewer would not find alone, not every sentence, because decoration pulls the eye off the content. In a film, a mark answers something the subject does: an arrow along the path they will take, a ring where they land, a line under a name. A shape that would mean the same on any other shot is filler; three or four that react beat ten that decorate.
- **Land on the word.** Start when the thing is named, hold to the next beat, end before the next callout; 1.5–3 s is typical.
- **One at a time.** Two that belong to one beat (a name and its button) may share the screen, staggered; never more than three elements at once.
- **Pad the target.** A box is 10–20% bigger than what it frames; a marker covers the line's height, not more.
- **Point, don't cover.** An arrow starts in empty space and its tip stops at the target's near edge, not on the middle.
- **One hand per video.** One family of shapes, one `strokeWidth` and one colour throughout, so they look drawn by the same person. Pass `stroke` yourself: the film's accent or white, since the yellow and red the presets come in are for marking up a screen (yellow on dark interfaces, red on light ones). A tutorial's steps are numbered badges in order.
- **Stickers are emoji art.** They belong where people talk in emoji: a reaction, a chat, a vlog joke. On filmed action a glossy flame or burst looks pasted on, so there use drawn shapes (`hand-drawn-arrow`, `hand-drawn-circle`, `underline-swoosh`, `zigzag-line`). If the brief asks for stickers too, place one or two that name the subject, on the beat they answer, held 1–2 s in empty space, never two at once.
- **Animate the one that should catch the eye.** A 0.3–0.5 s entrance and at most one loop on screen, on a sticker, slow (a pulse of a second or more). A looping box or arrow pulls the eye off what it points at. Leave the way you came in, or fade.
- **Where it may sit.** These limits are for stickers and badges; a callout stays on its target, even at an edge or as a ring around a face. The whole element sits 10% in from every edge, off faces, and above the caption band (its bottom edge above 78% of the frame height while captions show). On vertical for TikTok, Reels and Shorts, stay left of 86% and above 82%; above 65% clears every app's own caption block too.

## Do

- No tool finds a button or a headline. Take the word's time from `get_mapped_transcript`, look there with `get_frame`, and place by what you see.
- `add_shape` staples: `rounded-rect/highlight` (yellow outline box), `rounded-rect/filled`, `ellipse/outline` (red ring), `marker-highlight/yellow`, `line-arrow/red`, `underline-marker/yellow`. `search_elements` finds the rest and every sticker. `numbered-circle/red-1` with `label: "2"` is step two.
- `box` takes its centre in percent of the frame and its size in percent of the frame height. A 16:9 frame is 177.8 of those units wide (9:16 is 56.25), so on 16:9 a button a tenth of the frame wide is `width: 18`. `ends {x1, y1, x2, y2}` are in percent of each axis; the head is at `x2, y2`.
- `add_sticker` places the centre, so a 30%-high sticker at `yPercent` 95 hangs off the picture, and one wholly outside the frame is refused. The art is 256 px and exports soft past about 1.5× that: keep `sizePercent` to about 35 on a 1080-high frame, 20 on a 1080×1920 vertical, 17 at 4K.
- `set_shape_style` changes only what you pass, on one shape, and `box` or `ends` moves one that is in the wrong place; the staples draw `strokeWidth` 0.8. A sticker has no restyle tool.
- `set_element_animation`: in and out are `fade`, `pop`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe`, `blur`; the loop is `pulse`, `float`, `wiggle`, `bounce`, `spin` or `blink`, one per clip. After lengthening the clip, set the loop again.
- **Reading what is there.** The timeline shown each turn gives every sticker and shape a row in the units its tool takes: `sticker "Fire" at 75%, 25%, 30% high` (`xPercent`, `yPercent`, `sizePercent`), `box 50, 50, 48×27` (x, y, width, height), `ends 38, 38 → 50, 50` (x1, y1, x2, y2). Finding or changing one needs no `get_clips`, unless a long track ends "…(+N more clip(s)…)".
- **A product still**: look, then `underline-marker/yellow` with `ends` just under the name's baseline (`y1` equals `y2`), and half a second later `line-arrow/red` from empty space to the button's near edge, both until the still ends.
- **"Make all the highlight boxes red and thicker"**: one `set_shape_style` per box row (`rounded-rect`, `rectangle`, `hand-drawn-box` with an outline), with only `stroke: "red"` and `strokeWidth` (thicker is 1.2–1.6). Never delete and re-add.
- **"Remove the stickers"**: `delete_clip` on each clip whose row reads `sticker "…"`, without `ripple`; footage, shapes and text overlays stay.
- **Move or resize a sticker**: `delete_clip` it, `add_sticker` the same one with the new numbers, and animate it again. Timing only: `move_clip` or `trim_clip`.
- When the request asked for a sticker or a callout, the job is not done until one is on the timeline.

## Check

- `get_frame` at each element's midpoint shows it whole, on the named thing, and not covering a face, a caption or the app's buttons. On a clip with its background removed, `measure_subject` gives the head top and shoulder line.
- It starts within a fraction of a second of the word.
- Across the film, one stroke colour and width, and each mark has something it reacts to; delete those that do not.

## Avoid

- A box drawn from a guess instead of a look.
- Callouts that outlast the sentence.
- Stock flames, bursts and stars standing in for energy the cut should have.
