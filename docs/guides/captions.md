# Captions

How FramePilot turns speech into captions, and how to shape the result.

Captions are a first-class part of the editor rather than a one-shot generator: a
generated caption set is a starting point you edit, not an artefact you accept or
throw away. This guide covers the workflow, then the architecture behind it.

---

## The workflow

### 1. Get a transcript

Captions read the **project transcript** — one word-level list, shared with
transcript search and the Transcription panel. Transcribe a clip from the
Transcription panel (header → **Transcription**) or the Transcript rail, or turn
on Settings → AI → Speech-to-text → _Automatically on import_.

Accuracy depends on the source and provider. Local `whisper-cli` needs no key and
no network; TwelveLabs can reuse the Media intelligence key and its indexed
word-level transcript. See [transcription.md](./transcription.md).

### 2. Choose a look and a cue length

Open the **Captions** tab in the left rail.

- **Style** is a searchable gallery of caption templates across eight categories.
  **All** shows the complete catalog; category chips carry counts, and search
  understands both names and behavior such as “word by word”. The first 12
  results render immediately; **Load 8 more** expands the current filter without
  turning the rail into one long list. Every tile holds a representative visible
  frame at rest and animates while hovered or keyboard-focused, using the real
  caption overlay without continuously rendering every card.
  Choosing one applies it to **every caption on the track** — one action, one undo.
- Press `/` from the panel to focus style search. `Cmd`/`Ctrl`+`Enter` generates
  captions when focus is not inside a text field.
- **Timing and emphasis** keeps less-used controls behind one compact disclosure.
  **Cue length** decides how the speech is cut up:

  | Choice             | What it produces                                                         |
  | ------------------ | ------------------------------------------------------------------------ |
  | Match the template | Follows whatever the chosen template implies. Right almost always.       |
  | Short & punchy     | Up to 6 words / 24 characters a line — the Reels/TikTok register.        |
  | Full subtitles     | Up to 42 characters a line at 17 characters/second — the broadcast norm. |
  | One word at a time | Every word its own caption.                                              |

- **Auto emphasis** asks the AI provider selected under Settings → AI to analyze meaning and spoken
  delivery—pauses, stretched words, sentence position, contrast, numbers, confidence, and emotional
  weight—then picks a deliberately sparse set of anchor words. The response is validated and cannot
  invent or rewrite transcript words. If the provider is unavailable, the panel says so and applies
  its deterministic local delivery analysis instead. Those anchors also influence segmentation: the
  segmenter budgets for their larger visual width and balances cue pages around them instead of
  isolating a large word at an arbitrary boundary.
- **Emphasise words** remains editable. Replace the suggested comma-separated list, then press Enter
  or leave the field to apply one reversible track-style change. Matching words keep the template's
  accent personality in the cue list, live preview, and final export.

The template wall and Program monitor are the visual previews. Per-cue size, color, width, line
height, rotation, alignment, safe-area behavior, and anchor position are available under
**Selected cue style** after selecting a caption. In the Program monitor, select the active caption
and drag it directly; the side handle changes its wrap width, the top handle rotates it, and a
double-click edits its text in place.

The **Typography** section applies a font to the whole caption track. **Font for selected cue** can
override one caption when the composition needs a deliberate exception. Both pickers contain the
same 92 bundled families, grouped by purpose, and each name in the list is drawn in its own face:

| Group                | Families                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sans serif           | Inter, Montserrat, Roboto, Open Sans, Lato, Raleway, Figtree, Manrope, Poppins, Nunito, Plus Jakarta Sans, Outfit, Lexend, Sora, Urbanist, DM Sans, Space Grotesk, Rubik, Kanit, Barlow, League Spartan, Geist, Bricolage Grotesque, Fredoka, Quicksand, Josefin Sans                                                        |
| Display              | Archivo Black, Oswald, Bebas Neue, Anton, Bangers, Unbounded, Syne, Exo 2, Barlow Condensed, Luckiest Guy, Lilita One, Titan One, Bungee, Rubik Mono One, Righteous, Staatliches, Teko, Big Shoulders, League Gothic, Alfa Slab One, Russo One, Orbitron, Passion One, Paytone One, Chewy, Knewave, Shrikhand, Abril Fatface |
| Serif                | DM Serif Display, Playfair Display, Merriweather, Fraunces, Instrument Serif, Lora, Libre Baskerville, Bodoni Moda, Cinzel, Prata, Roboto Slab, Young Serif, Gloock                                                                                                                                                          |
| Monospace            | Space Mono, JetBrains Mono, IBM Plex Mono, Courier Prime, VT323, Press Start 2P, Silkscreen                                                                                                                                                                                                                                  |
| Handwritten & script | Caveat, Pacifico, Shadows Into Light, Permanent Marker, Dancing Script, Satisfy, Great Vibes, Sacramento, Yellowtail, Lobster, Patrick Hand, Rock Salt, Gloria Hallelujah, Homemade Apple, Kaushan Script, Mr Dafoe, Caveat Brush, Amatic SC                                                                                 |

Captions in Hindi, Arabic, Hebrew, Thai and other scripts whose letters join or stack export as the
preview shows them, right-to-left lines included. Pick a font that has the script (see
[Export](./export.md)). Letter spacing is not applied between joined Arabic letters.

The fonts are bundled for both live preview and final export, so a project keeps the same typography
on another machine. Every face is SIL Open Font License or Apache 2.0, so it can ship inside the app
and appear in anything you export; the licence text sits next to each font file. Commercial creator
faces (Gilroy, Proxima Nova, The Bold Font) are not bundled: their licences do not allow handing the
file to every user. Faces are drawn exactly as they ship. A family with no bold or italic file is
not faked bold or slanted, in the preview or the export.

Every template also carries something that separates it from the picture: an outline, a soft
shadow or a background chip. That keeps captions readable on a bright sky or a white wall as well
as on dark footage. See [ADR 0184](../adr/0184-caption-templates-read-on-any-footage.md).

**Transparency and glass** (schema v24, [ADR 0185](../adr/0185-see-through-captions-and-frosted-glass.md)):

| Control        | What it does                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| Letter opacity | Below 100% the picture shows through the letters. Their outline and shadow stay solid and stay outside them.          |
| Box            | No box, Solid, or Frosted glass. Frosted glass blurs the picture behind the box, in the preview and in the export.    |
| Tint / opacity | The box's colour and how much of it shows. Glass usually wants a faint tint: white for dark footage, dark for bright. |
| Frost          | How strongly the picture behind a frosted box is blurred.                                                             |
| Corners, Rim   | Corner rounding, and a thin edge drawn inside the box (the glass rim).                                                |

At 0% letter opacity only the outline is drawn (hollow letters), so give the caption an outline to
read by. The **Glass**, **Frosted Bar**, **Glass Pill**, **Ghost**, **Hollow** and **Veil**
templates are ready-made versions of these looks.

### 3. Generate

**Generate captions** first runs AI emphasis when Auto emphasis is enabled, then lays the cues onto
the caption track as one reversible patch. This lets model-selected anchors influence the first
segmentation pass rather than being painted on afterward. A single undo removes the whole set.

Generating again **replaces** the existing captions rather than adding to them,
so it is safe to re-run after re-transcribing or changing the cue length. The
panel says so before you do it.

### 4. Edit

This is where a generated set becomes a finished one.

| Action              | How                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------- |
| Edit the text       | Click the caption and type. Blur or `Ctrl`/`Cmd`+`Enter` commits; `Esc` reverts.    |
| Add a line break    | Press `Enter` while editing. It renders exactly where you put it.                   |
| Split               | The scissors icon cuts at the playhead; each half keeps the words spoken during it. |
| Merge               | The combine icon joins a caption with the one after it.                             |
| Delete              | The bin icon.                                                                       |
| Seek                | Click the timecode.                                                                 |
| Restyle one caption | Select it, then use Size / colour / position under "This cue only".                 |
| Place in preview    | Drag the selected caption; side handle resizes, top handle rotates.                 |
| Edit in preview     | Double-click the caption, edit, then blur or `Cmd`/`Ctrl`+`Enter`.                  |

Editing a caption's text does **not** change the transcript, and re-running
transcription does **not** change captions you have edited — they are
independent once written.

### 5. Export

Captions are **soft** by default: they preview in the editor but are not part of
the video file. Tick **Burn captions** in the Export dialog to render them into
the picture.

What exports is exactly what the panel shows — same text, same line breaks, same
emphasis. The exception is a script whose letters join, stack or reorder (Hindi, Arabic,
Thai and others): the Export dialog warns when a caption uses one. See
[export.md](./export.md#the-dialog).

---

## How it works

### Where a caption's text lives

A caption clip carries its own `captionCue` — the text it displays plus the word
timings that drive karaoke/build animation (schema v11,
[ADR 0071](../adr/0071-caption-cue-and-track-style-schema-v11.md)).

The cue's `words` are a **copy**, not a pointer into the transcript, which is why
a caption survives a transcript re-run. And `text` is authoritative for what is
drawn: it may legitimately differ from the words (an edit, a `\n`, a redaction),
so renderers draw `text` and use `words` only to _time_ emphasis, matching by
position.

A clip with no cue falls back to deriving its words from the transcript by
**overlap** — the pre-v11 behavior, which is what keeps older projects rendering
unchanged. `resolveCaptionCue` in `@framepilot/editor-core` is the only place
either path is implemented; the Python engine mirrors it exactly.

### Where a caption's look lives

Three layers, highest priority first:

```
clip.captionStyle      →  this caption only (size, colour, position…)
track.captionStyle     →  the whole set (what choosing a template writes)
template catalog       →  the named look's own definition
```

`resolveCaptionStyle(clipStyle, trackStyle)` folds them, and
`resolve_caption_style` in the engine mirrors it. Renderers interpret only the
closed enum vocabulary — never a template id — so adding a template is pure
catalog data ([ADR 0069](../adr/0069-caption-template-schema-v10.md)).

### Which timeline the cues land on

Captions are derived from **the edit, not the recording**. A transcript's
timestamps belong to the source asset — word 42 sounds at 19.2s of the camera
file. A clip's belong to the sequence. The two coincide only until something is
cut.

So generation runs in this order (`captions/derive.ts`, ADR 0076):

1. **Map** every transcript word through `buildTimelineMap`, the one place in the
   product that converts between the two timebases.
2. **Drop** the words in footage the edit removed. A word cut in half belongs to
   whichever side kept most of it, and is dropped if neither kept half — deleted
   speech never reaches the screen.
3. **Group** the survivors into runs of continuous sequence time. A run never
   crosses a cut, _including_ where a ripple delete left two unrelated source
   ranges visually adjacent: those words were never spoken together.
4. **Segment** each run independently and clamp each cue to it, so a cue cannot
   begin before its footage or outlive it.

A run is a stretch of **continuous audio**, so a run boundary is a break in the
speech. That is deliberately not the same thing as a picture cut. A cue may sit
over as many shots as the edit contains — captioning across B-roll is normal and
correct — and may never bridge two pieces of audio the speaker did not say in one
breath, because those words were never heard together.

This is why **generating captions before the cuts are settled is the wrong
order**: cues describe where speech plays, and re-cutting the audio invalidates
them. Each cue records the timeline revision it was built against as provenance —
but staleness is _measured_, by comparing the cue's words against the words that
currently play across it, not inferred from the revision number. Grading a clip
bumps the revision and moves no word, and a caption track that is still correct
must not be reported as broken.

Captioning a timeline with no media correctly produces nothing: there is no
footage for the words to sit on.

### How speech is cut into cues

`segmentCaptions` in `@framepilot/editor-core` is the single segmenter, shared by
the Captions panel and the AI `add_captions` recipe so the two cannot disagree.
It runs these pure stages:

1. **Split into utterances** at hard boundaries: a real silence, or a sentence
   end. One sentence per cue is a rule, not a preference — as a preference, two
   sentences that both fit tie on quality and cue fullness silently decides. A function
   word said just before a pause of up to a second ("from the ICPS and … used the hand
   controllers") moves to the cue it opens, so it is never a cue by itself.
2. **Pack** each utterance by scoring every legal way to cut it and taking the best
   total, so a break is judged by what it leaves for the next cue too. Sentence end
   beats clause punctuation beats a pause beats a conjunction beats a preposition or
   article. Ending a cue on a word that needs the next one (an article, preposition,
   auxiliary, subject pronoun, "just", "a lot | of") and leaving a one-word cue cost
   more than any of those earn. A preposition before a conjunction is complete, so
   "flipped the vehicle over | and then" is a good break. Auto-emphasized anchors contribute their expected visual width and
   prefer a balanced phrase ending, but never overrule a genuine sentence seam. Each extra cue
   has a cost, so a weak seam alone does not cut one.
   Breaking inside a proper name ("Shamra | Dotto") or between a number and its noun
   ("1,50,000 | subscribers") is heavily penalised. Two rules outrank the score: a break
   inside a `keepTogether` phrase is never taken while another legal break exists, and a
   break that leaves the cue unholdable (the next word starts less than the minimum hold
   after its first word) is never taken while a holdable one exists — that is what
   produced a 0.13 s "Hi,".
3. **Enforce reading speed** — split anything arriving faster than the
   characters-per-second ceiling, but only where both halves can be held for the minimum
   and have at least two words, and never inside a `keepTogether` phrase, name or
   number-and-noun or after a word that needs the next one; otherwise the dense cue
   stays whole.
4. **Absorb unreadable cues** — any cue whose window (up to the next cue's first word)
   is below `MIN_CAPTION_CUE_SECONDS` (0.25 s, the same floor `verify_captions` enforces)
   merges into the next cue when the sentence carries on, otherwise into the previous one.
   Two sentences are joined only when no boundary can move far enough to hold the cue; a
   stray word opening a sentence at the end of its footage starts early instead.
   The merged cue may run a word over the limits; no cue is left below the floor unless it
   is the only one. With a frame rate the window is measured on the frame grid.
5. **Lay out lines** — place the `\n` by the same preferences, then balance, then a
   shorter first line. A short word alone on a line is avoided.
6. **Enforce timing** — hold short cues for a minimum (on the frame grid, when one is
   given, so snapping cannot shave a hold under the floor), and absorb gaps too small
   to be worth blinking for.

Everything is deterministic: the same words and config always give the same cues.

### Operations

Every change is a reversible timeline operation:

| Operation                 | Effect                                           |
| ------------------------- | ------------------------------------------------ |
| `add_caption_layer`       | Creates one short mapped, revision-stamped cue.  |
| `set_caption_cue`         | Sets (or clears) the clip's text + word timings. |
| `set_caption_style`       | Sets (or clears) the per-cue style override.     |
| `set_track_caption_style` | Sets (or clears) the track's style default.      |

Split composes `split_clip` with two `set_caption_cue`s; merge composes
`delete_range`, `trim_clip`, and one `set_caption_cue`. Both are one patch, so
both are one undo.

### Agent-driven emphasis and composition

The agent has the same design surface as the Captions panel; it does not mutate project data or
use a second styling representation:

1. `get_mapped_transcript` supplies edit-aware speech evidence.
   A whole recording is always divided into separate readable phrase cues; one full-duration
   `add_caption_layer` is rejected. Each accepted cue persists its mapped words and current
   timeline revision so verification can prove what it represents.
2. `discover_caption_styles` supplies real bundled fonts and template ids. It returns the whole
   matching catalog by default — `set_track_caption_style` rejects an id that never appeared in
   a result, so a partial list is a list the agent cannot act on (see
   [ADR 0128](../adr/0128-retrieval-the-run-can-actually-use.md)). `get_timeline` reports the
   style a caption track already carries, so "use a different style" is answerable without
   guessing at what the current one is.
3. The AI selects a sparse set of exact spoken anchors and calls `auto_emphasize_captions`. An
   anchor phrase only accents if it sits on one cue, so the AI first passes its multi-word
   anchors to `caption_the_edit` as `keepTogether`; if a phrase still lands on no cue, the
   emphasis result names that re-run. The
   tool rejects invented words and may set the track's template, font, x/y position, size,
   rotation, width, alignment, spacing, background, animation and safe-area behavior in the same
   reversible operation.
4. `set_track_caption_style` refines the shared composition; `set_caption_style` is reserved for
   intentional per-cue exceptions.
5. `verify_captions` checks the committed result — the TIMING half.
6. `get_frame` renders cues over the real footage and shows the image to the model — the
   LEGIBILITY half. The caption playbook requires at least two frames over different
   backgrounds (the busiest shot and a typical one) before captions may be called finished.
   Only offered to vision-capable models (see [ADR 0096](../adr/0096-model-vision-get-frame.md));
   on a text-only model the AI keeps saying plainly that the look is visually unreviewed.

The manual Auto Emphasis button still uses the configured provider with a clearly reported local
fallback. Agent invocation is AI-backed by the calling model's transcript reasoning; the tool
itself remains deterministic and schema-validated, so retries are inspectable and it never hides a
nested provider call.

---

## Notes and limits

- **Segmentation is tuned for English.** Break scoring reads English punctuation
  and lists of English function words. The transcript records no language, so the lists
  are matched word by word: a non-Latin script never matches. Other languages segment on
  punctuation, pauses, and reading speed — the parts that are language-neutral —
  but will not get the "don't strand an article" treatment.
- **Caption text is not spell-checked** and is never rewritten automatically.
  What you type is what renders.
- **The preview is an approximation.** The engine's pixels are authoritative
  (the render-vs-preview rule); the DOM overlay is the live approximation built
  from the same resolved style.
- **Editing the SPEECH after captioning makes the captions stale.** They are not
  silently repaired: they keep the timing they were generated with, and
  verification reports the ones whose words no longer match what plays across
  them — by count, by text, or by drift. Regenerate to bring them back in sync.
  Re-cutting the picture underneath continuous audio does not make a caption
  stale, and is not reported as such.
- **Captions generated before schema v12** carry no record of what they were
  built from, so they report unknown provenance — they are shown, but never
  claimed to be verified. Regenerating establishes it.
- **Timing and legibility are checked separately, because they fail separately.**
  `verify_captions` reads timeline state: it catches cues that are out of sync, over
  deleted speech, bridging a break in the speech, or stale, and refuses paragraph-sized transcript
  fallback blocks, empty caption sets over retained speech, and title/lower-third
  overlays masquerading in the cue count. What it cannot see is a cue that is
  perfectly synchronized and still unreadable. Two tools look at the picture:
  `check_caption_legibility` measures, for cues spread over the edit, how far the
  letters stand off whatever immediately surrounds them in the delivered frame —
  outline, box, shadow or bare footage — as a contrast ratio; under 3:1 does not read
  at a glance, and the answer names the cues and the fix (an outline or a background
  on the track). `get_frame` renders a frame with captions burned in, for what a
  number cannot say: clipped at the frame edge, or sitting on a face. A cue that
  verifies clean and reads badly is still a broken caption.
- **Looks never touch the captions.** Effect layers (a vignette, a blur, a flash)
  restyle the picture; burned captions are composited above them, as the monitor
  draws them. Titles are part of the picture and do sit beneath an effect lane
  above them.
- **Exports burn captions in when the timeline has them.** The Export dialog's
  "Burn captions" starts ticked whenever a visible caption track has cues, and
  remembers your choice per project; MCP `export_video` follows the same rule.
- **Splitting a dense caption does not create reading time.** It makes each half
  shorter and lets each be held for the minimum, which is the honest best a
  segmenter can do when speech is genuinely too fast.

## See also

- [transcription.md](./transcription.md) — getting a transcript, providers, keys
- [ADR 0076](../adr/0076-canonical-timeline-mapping.md) — source↔sequence mapping,
  caption derivation, staleness (schema v12)
- [ADR 0071](../adr/0071-caption-cue-and-track-style-schema-v11.md) — cue + track style
- [ADR 0069](../adr/0069-caption-template-schema-v10.md) — the template catalog
- [ADR 0011](../adr/0011-caption-burn-in-render-wiring.md) — burn-in wiring
- [ADR 0093](../adr/0093-intelligent-caption-emphasis-and-layout-schema-v16.md) — automatic
  emphasis and direct caption layout
