---
name: stickers-and-callouts
description: Stickers, emoji and callouts — highlight boxes, arrows, hand-drawn circles, stars, underlines, numbered badges: whether one earns its place, one drawn style, on the word or action; animate, restyle, remove. The guide to search_elements, add_sticker, add_shape, set_shape_style.
tools: [get_mapped_transcript, get_frame, get_timeline, get_clips, measure_subject, search_elements, add_sticker, add_shape, set_shape_style, set_element_animation, move_clip, trim_clip, delete_clip]
---

# Stickers and callouts

A callout is a finger pointing at the screen (a box, ring, arrow, underline or badge that lands on the right thing at the right word, then gets out of the way); a sticker punctuates one moment. Text the viewer should read, and the film's accent colour, is `text-overlays`: load it before choosing either; zooming and pacing a whole screen recording is `screen-recording-demos`. A style, count, size or timing the request sets for its elements replaces the defaults here; the limits on where an element may sit still hold. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Only what is not obvious.** Mark what the viewer would not find alone, not every sentence, because decoration pulls the eye off the content. In a film, a mark answers something the subject does: an arrow along the path they will take, a ring where they land, a line under a name. A shape that would mean the same on any other shot is filler; three or four that react beat ten that decorate.
- **Land on the word.** Start when the thing is named, hold to the next beat, end before the next callout; 1.5–3 s is typical.
- **One at a time.** Sequence callouts about different moments. Two that belong to one beat (a name and its button) may share the screen, staggered; never more than three elements at once.
- **Pad the target.** A box is 10–20% bigger than what it frames; a marker covers the line's height, not more.
- **Point, don't cover.** An arrow starts in empty space and its tip stops at the target's near edge, just short of the content; on the middle, the head hides it.
- **One hand per video.** One family of shapes, one `strokeWidth` and one colour throughout, so they look drawn by the same person. Pass `stroke` yourself: the film's accent or white, since the yellow and red the presets come in are for marking up a screen (yellow on dark interfaces, red on light ones). A tutorial's steps are numbered badges in order.
- **Stickers are emoji art.** They belong where people talk in emoji: a reaction, a chat, a vlog joke. On filmed action a glossy flame or burst looks pasted on, so there use drawn shapes (`hand-drawn-arrow`, `hand-drawn-circle`, `underline-swoosh`, `zigzag-line`). If the brief asks for stickers too, place one or two that name the subject, on the beat they answer, held 1–2 s in empty space, never two at once.
- **Animate the one that should catch the eye.** A 0.3–0.5 s entrance (a sticker pops, a box fades or pops in on the word) and at most one loop on screen, on a sticker, slow (a pulse of a second or more). A looping box or arrow pulls the eye off what it points at. Leave the way you came in, or fade.
- **Where it may sit.** These limits are for stickers and badges, which choose their own spot; a callout stays on its target, even at an edge or as a ring around a face.
  - Inside the frame, the whole element 10% in from every edge.
  - Off faces.
  - Above the caption band: while captions show, its bottom edge stays above 78% of the frame height.
  - Clear of the app's buttons: vertical for TikTok, Reels and Shorts, stay left of 86% and above 82%; above 65% clears every app's own caption block too.

## Do

- No tool finds a button or a headline. Take the word's time from `get_mapped_transcript`, look with `get_frame` there, and place by what you see, in percent of the frame.
- `add_shape` places a preset. The staples: `rounded-rect/highlight` (yellow outline box), `rounded-rect/filled` (solid box), `ellipse/outline` (red ring), `marker-highlight/yellow` (translucent marker), `line-arrow/red` (arrow), `underline-marker/yellow` (underline).
- `search_elements` finds the rest (curved arrows, speech bubbles, stars, badges, icons) and every sticker. A badge takes a `label`: `numbered-circle/red-1` with `label: "2"` is step two.
- Boxes take `box {x, y, width, height}`: the centre in percent of the frame, the size in percent of the frame height. A 16:9 frame is 177.8 of those units wide (9:16 is 56.25), so on 16:9 a button a tenth of the frame wide is `width: 18`. Lines and arrows take `ends {x1, y1, x2, y2}` in percent of each axis; the head is at `x2, y2`.
- `add_sticker` takes `xPercent` and `yPercent` for its centre and `sizePercent` for its height in percent of the frame height (30 unless given; it ends 3 s after `start` unless given). The position is its centre: a 30%-high sticker at `yPercent` 95 hangs off the picture, and one wholly outside the frame for its span is refused. Sticker art is 256 px and exports soft past about 1.5× that: keep `sizePercent` to about 35 on a 1080-high frame, 20 on a 1080×1920 vertical, 17 at 4K.
- `set_shape_style` changes only what you pass, on one shape: colours, `strokeWidth` (the staples draw 0.8), `box` or `ends`. A sticker has no restyle tool.
- `set_element_animation`: in and out are `fade`, `pop`, `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe`, `blur`, each 0.4–0.6 s long unless `seconds` is given; the loop is `pulse`, `float`, `wiggle`, `bounce`, `spin` or `blink`, one per clip. A loop covers the clip as it is now: after lengthening it, set it again.
- **Reading what is there.** The timeline shown each turn gives every sticker and shape a row: clip id, span, what it is and where it sits, in the units its tool takes. No `get_clips` needed to find or change one (a long track can end "…(+N more clip(s)…)", and `get_clips` lists those):
  - `sticker "Fire" at 75%, 25%, 30% high · in: pop · loop: pulse` → `xPercent` 75, `yPercent` 25, `sizePercent` 30.
  - `shape rounded-rect · outline #FFD400 · box 50, 50, 48×27` → `box {x: 50, y: 50, width: 48, height: 27}`.
  - `shape line-arrow · outline #FF3B30 · ends 38, 38 → 50, 50` → `ends {x1: 38, y1: 38, x2: 50, y2: 50}`.
- **A product still** ("underline the product name and point an arrow at the button"): `get_frame` on the still → `underline-marker/yellow`, `ends` across the name just under its baseline (`y1` equals `y2`) → `line-arrow/red` from empty space to the button's near edge, half a second later → both until the still ends.
- **"Make all the highlight boxes red and thicker"**: one `set_shape_style` per box row (`shape rounded-rect`, `rectangle`, `hand-drawn-box` with an outline), each with the same `stroke: "red"` and `strokeWidth` (thicker is 1.2–1.6) and nothing else. Never delete and re-add.
- **"Remove the stickers"**: `delete_clip` on each clip whose row reads `sticker "…"`, without `ripple`; footage, shapes and text overlays stay.
- **Move or resize a sticker**: `delete_clip` it, `add_sticker` the same one (`search_elements` for its `elementId`) with the new numbers, and animate it again. Timing only: `move_clip` or `trim_clip`.
- A shape in the wrong place is corrected with `set_shape_style` (`box` or `ends`), not a second shape. A refused call names its remedy; follow it. When the request asked for a sticker or a callout, the job is not done until one is on the timeline.

## Check

- `get_frame` at each element's midpoint shows it whole and on (or pointing at) the named thing.
- It starts within a fraction of a second of the word and is gone before the next callout.
- Nothing covers a face, a caption or the app's buttons. Judge faces on `get_frame`; on a clip with a cut-out (background removed), `measure_subject` over the element's span gives the head top and shoulder line, and the face is between.
- No frame holds more than three elements. Across the film, one stroke colour and width, and each mark has something it reacts to; delete those that do not.

## Avoid

- A box drawn from a guess instead of a look.
- An arrow head on the target's centre.
- Callouts that outlast the sentence, or one on every sentence.
- A sticker blown past its sharp size.
- Stock flames, bursts and stars standing in for energy the cut should have.
- Looping boxes and arrows.
- Re-adding a shape to restyle it.
