# AI Tool Registry

The **Tool Registry** is the _only_ surface through which the AI may act (PRD §8.3). Two
hard rules:

1. **The AI may only edit via registered, schema-validated tools.** No arbitrary code, no
   shell, no direct filesystem writes (PRD §18.2).
2. **Write tools return a patch, never a mutation.** A tool that changes the timeline emits
   a [patch](patch-format.md); that patch then flows through validate → diff → preview →
   apply. Tools never touch `project.fp.json` directly (PRD §8.3).

This is what makes AI edits as safe, reviewable, and reversible as manual ones. See
[../architecture/ai-engine.md](../architecture/ai-engine.md).

---

## Tool contract

Every tool declares:

- a **name** (stable identifier the model calls),
- an **input schema** — a Zod schema in TS / a Pydantic model in Python. It validates the
  arguments (invalid input is rejected, not coerced) **and** is the source the advertised
  JSON Schema is derived from, so validation and the model-facing contract cannot drift.
  Schemas are strict: unknown arguments are rejected.
- a **kind**: `read` (returns state), `mutate`/`write` (returns operations), `action`
  (runs the render engine), or `analysis` (runs an ffmpeg analysis on the engine and
  returns data),
- an **availability** flag — a tool whose engine does not exist yet is registered but
  `available: false`, and the orchestrator refuses to invoke it (build-order invariant).

Read tools gather context; write tools propose edits by returning typed **operations** that
the orchestrator assembles into a single reviewable `Patch` (the provider never returns a
patch — see [ADR 0012](../adr/0012-ai-tool-boundary-and-orchestrator.md)). The orchestrator
decides which tools a given mode may use (e.g. `plan` mode may call read tools but applies
nothing; `edit` offers only write tools).

### Execution contract: caching, cancellation, and the analysis budget

Beyond the schema, every tool resolves a typed **execution contract**
(`packages/ai-sdk/src/tool-contract.ts`) that the runtime — not the caller — obeys.

- **Caching.** A host tool's result is memoized for the run only when its answer is
  `revision_independent`: source material and provider catalogues, which no edit can
  change (invariant 1: originals are never mutated). Anything that reads the timeline, the
  asset bin or the transcript runs fresh every time, because a run changes all three
  underneath its own questions. There is deliberately no revision-keyed tier — see the
  2026-08-30 amendment in
  [ADR 0107](../adr/0107-ai-tool-and-edit-contract-authority.md).
- **Cancellation.** `AbortSignal` is the only channel. The run's signal reaches the model
  provider, the host executor and the sidecar's HTTP request; Stop aborts the in-flight
  call and the outcome settles as `cancelled`, never as a checkmark.
- **Analysis budget.** Each run carries a per-run ceiling on the expensive host work
  (`kernel/cost/analysis-caps.ts`): `maxTranscriptionMinutes` (default 60) over minutes of
  audio actually transcribed, and `maxFfmpegSeconds` (default 900) over wall-clock seconds
  of ffmpeg-backed analysis — the silence/scene/beat analyzers, `get_frame`,
  `measure_color`, `measure_loudness`. Those seconds are counted once: while several such
  calls are in flight together, the run is charged for the time that passed, not for each
  call's own wait. The host seam checks the budget before dispatch and records the real
  consumption after, so a call over the ceiling **fails honestly and never runs**; its
  summary names the resource and the totals. Callers that thread no budget (a one-off MCP
  call) are uncapped, as before.

### Optional arguments at the untrusted boundary

Strict validation is about _rejecting_ input the tool cannot honor. It is not about taking
a model's filler literally. Three tolerances are applied before validation, in both the TS
and Python registries, because models emit these shapes constantly and each one otherwise
turns a correct call into a wrong answer:

- a **string-encoded number** (`"start": "5.0"`) is read as a number,
- the **string booleans** `"true"` / `"false"` are read as booleans,
- a **blank optional string selector** (`"folderId": ""`) is read as _not provided_,
  and a padded one is trimmed. No id, query, or category in this schema is ever the empty
  string, so `""` can only be filler — but taken literally it is an _active_ filter that
  nothing matches. That is how `list_assets {"kind":"video","folderId":""}` reported an
  empty media bin for a full one, and the agent asked the user to import footage that was
  already imported.

Genuinely bad input is still rejected: an unknown key, an out-of-enum `kind`, or a
non-numeric string all fail validation as before.

A read whose **filters** excluded everything must also not read as "this does not exist":
`list_assets` returns a `note` naming what the bin actually holds whenever a filter matched
nothing in a non-empty bin.

An asset whose footage has black bars baked in carries `blackBars` in words (`picture fills 75% of
the frame height (black bars top and bottom)`), the same words the source list in the prompt uses.
An asset whose subject was measured carries `subject` (`subject at x 0.54–0.70, right of centre,
steady`, in fractions of the source's width); `get_clip` carries it for the stretch that clip plays.
`add_clip` and `add_clips` aim their default fill crop at it, and the result says which crops were
aimed and which are only centred. A `crop` you pass is never moved.

---

## Core tools (PRD §8.3)

| Tool                                | Purpose                                                        | Kind             | Available? |
| ----------------------------------- | -------------------------------------------------------------- | ---------------- | ---------- |
| `get_project_state`                 | Current editable state (no undo history; media bin as a tally) | read             | yes        |
| `get_timeline`                      | Current tracks/clips                                           | read             | yes        |
| `get_transcript`                    | Word-level transcript (optional `start`/`end` window)          | read             | yes        |
| `get_timeline_summary`              | Compact per-track overview (counts + spans, no clip bodies)    | read             | yes        |
| `get_clips`                         | Windowed, paginated clip listing, with each clip's treatments  | read             | yes        |
| `get_clip`                          | One clip in full detail + its `trackId`                        | read             | yes        |
| `get_selected_range`                | The user's current selection                                   | read             | yes        |
| `list_assets`                       | Media-bin assets + folders (kind/folder filterable)            | read             | yes        |
| `discover_caption_styles`           | Bundled caption fonts, templates and composition fields        | read             | yes        |
| `replace_clip`                      | Swap a clip's footage in place, keeping its treatment          | write            | yes        |
| `trim_clip`                         | Trim a clip (non-destructive)                                  | write            | yes        |
| `split_clip`                        | Split a clip at a time                                         | write            | yes        |
| `delete_range`                      | Delete a time range on a track                                 | write            | yes        |
| `ripple_delete`                     | Delete a range and close the gap                               | write            | yes        |
| `delete_clip`                       | Delete one clip by id (optional ripple)                        | write            | yes        |
| `delete_clips`                      | Delete up to 50 clips by id in one call                        | write            | yes        |
| `move_clip`                         | Move a clip to a new track/start                               | write            | yes        |
| `add_track`                         | Create a new empty track/layer (`add_layer` op)                | write            | yes        |
| `remove_track`                      | Remove a track and its clips (`remove_layer` op)               | write            | yes        |
| `move_track`                        | Reorder a track's z-slot (`move_layer` op)                     | write            | yes        |
| `add_clip`                          | Add a clip from an existing asset                              | write            | yes        |
| `add_clips`                         | Place a whole sequence on one track in a single call           | write            | yes        |
| `add_text_layer`                    | Add a text overlay (`add_text_overlay` op)                     | write            | yes        |
| `discover_text_overlay_styles`      | Text overlay styles (purpose + look); typefaces with `fonts`   | read             | yes        |
| `set_text_style`                    | Restyle a placed text overlay (`set_effect_params`)            | write            | yes        |
| `search_elements`                   | Find shapes, icons or stickers by words (kind, collection)     | read             | yes        |
| `add_shape`                         | Draw a catalogue shape or icon on an overlay (`add_shape`)     | write            | yes        |
| `set_shape_style`                   | Restyle or move a shape (`set_effect_params`)                  | write            | yes        |
| `add_sticker`                       | Copy a library sticker in and place it (desktop host)          | host (desktop)   | yes        |
| `set_element_animation`             | In / Out (transitions, text typewriter) and Loop (keyframes)   | write            | yes        |
| `add_caption_layer`                 | Add one short mapped caption cue (never a full-song block)     | write            | yes        |
| `auto_emphasize_captions`           | Ground AI-selected anchors and compose a caption track         | write            | yes        |
| `set_track_caption_style`           | Set/clear the complete shared caption composition              | write            | yes        |
| `set_caption_style`                 | Set/clear one cue's composition override                       | write            | yes        |
| `add_keyframes`                     | Add animation keyframes (e.g. zoom)                            | write            | yes        |
| `apply_color_grade`                 | Apply a color grade                                            | write            | yes        |
| `adjust_audio`                      | Volume/gain (dB) of a clip, a track, or several clips          | write            | yes        |
| `add_transition`                    | Transition onto a clip                                         | write            | yes        |
| `track_object`                      | Attach a face/bbox tracker to a clip                           | write            | yes        |
| `transcribe`                        | Run host-owned ASR and propose a transcript patch              | analysis + write | yes        |
| `render_preview`                    | Produce a low-res preview render                               | action           | yes        |
| `export_video`                      | Final export (after approval)                                  | action           | yes        |
| `analyze_silence`                   | Detect silent gaps (ffmpeg silencedetect)                      | analysis         | yes        |
| `measure_loudness`                  | Meter the timeline mix or a role stem (LUFS, LRA, peaks)       | analysis         | yes        |
| `listen_to_edit`                    | Hear what the mix says, and words lost at its cuts             | analysis         | yes        |
| `detect_scenes`                     | Detect scene cuts (ffmpeg scene score)                         | analysis         | yes        |
| `detect_subjects`                   | Detect people/objects in frames (Subject Intelligence pack)    | analysis         | yes        |
| `find_mask_targets` … `delete_mask` | The masking domain — see [ai-masking.md](./ai-masking.md)      | analysis / write | yes        |

**Elements** (`plan/elements`, EL8). Each sticker and shape row in the timeline the model reads
names the element and where it sits in its own tool's units (`sticker "Fire" at 75%, 25%, 30% high
· in: pop`, `shape rounded-rect · outline #FFD400 · box 50, 50, 48×27`), about fifteen tokens an
element. `add_sticker` without `sizePercent` places the art at 30% of the frame height, or at the
largest whole percent that stays within 1.5× its pixels on a tall or 4K frame. An edit that
leaves an element off the frame for its whole span is refused (`element_off_frame`). The critic
adds `element_faces`, `element_safe_area`, `element_busy_frame` and `sticker_sharp`
(advisories). Whether the request asked for a sticker or a callout is the model's own plan to
carry, not a check read out of the request's words (ADR 0196 amendment, issue #136). Where the host cannot place stickers (`placesStickers: false`, the MCP server),
`search_elements` returns shapes only with a `note`. Every row names its `look` (hand-drawn, flat
vector, line icon, 3D emoji); a query that names one keeps to it, and a search over both kinds
lets the looks take turns.

Placement and loops (issue #150). `add_shape` and `set_shape_style` move a box shape just far
enough that what it draws (outline and stroke, by `shapeBounds`) is inside the frame; an axis the
shape is larger than, and a line's or arrow's ends, stay as asked. Shapes are not held to the 10%
safe margin: a callout sits on its target, which is why `element_safe_area` exempts them.
`add_sticker` moves a sticker that would be partly off the frame in the same way. When the
placed sticker is outside the Critic's `SAFE_AREA_INSET`, its result says so and gives the
`xPercent`/`yPercent` ranges that keep this sticker inside. The text `safe_area` check no longer
reads shape params, whose x/y are percentages. It had been reading them as 0–1 fractions, so it
flagged every positioned shape. `set_element_animation` refuses a loop its clip is too short to
move with numbers computed from the loop table: the clip's length, the least the requested loop
needs, the slowest period of that loop that fits, the other loops that fit and their periods, and
the longest In/Out. It never substitutes a different loop. A spin moves on a clip of any length,
because it is two keyframes across the clip.

Lane choice keeps neighbours valid (AL43). A lane has room for a new clip only when nothing
occupies the span AND the validator's own transition rule (`laneTransitionProblems`) reports no
new problem with a bare clip in place (`placementBreaksTransitions` in `lane-placement.ts`). So no
picker lands a clip against a neighbour's In or Out that names no clip (an element animation or a
cutaway entrance/exit), which would turn that edge into a cut the patch is refused for, or between
two clips joined by a cross. It moves to another lane of the same role where the clip is valid, or
opens one. Every picker that reads `trackHasRoomFor` gets this: `add_shape`, `add_text_layer`,
stickers, `add_clip`, caption cues, the web editor's drops, stock and picture-layer placement.
`add_shape` honours a named `trackId` or refuses it. An id that names no track, a picture or audio
lane, or a locked lane is refused with the remedy (leave `trackId` out, or name a graphics lane
from `get_timeline`). A named graphics lane that is busy over the span is still resolved by the
allocator.

`get_project_state` returns the media bin as a **tally**, not a listing:

```jsonc
// before
{ "assets": [ { "id": "a1", "kind": "video", ... }, ... ] }
// now
{ "assetSummary": { "total": 61, "byKind": { "image": 60, "audio": 1 },
                    "note": "Asset ids are not listed here — call list_assets for them." } }
```

The `assets` array is **absent**, not renamed — call `list_assets` for the ids. A run that
called both tools paid for the same ~5,000 tokens of asset ids twice and filed two evidence
handles for one fact. What `get_project_state` adds over `list_assets` is everything else:
fps, resolution, the timeline, the transcript, markers, project memory.

`add_clips` places many clips on one track in one call and is exactly equivalent to the
`add_clip` calls it replaces — same derived `sourceEnd`, same validation, one reversible
patch. Entries are rejected individually and the rejection names the offending index, so a
batch is fixed and re-sent rather than unrolled into single calls. The whole batch still
counts against the per-turn operation cap.

`add_clip` intentionally has only one authoritative duration. `start`/`end`
define the timeline span; `sourceStart` chooses the asset in-point (default 0),
and the host derives `sourceEnd = sourceStart + (end - start)` because this tool
places at 1× speed. A legacy `sourceEnd` argument is accepted for compatibility
but cannot override that invariant. Speed changes happen afterward through the
typed `set_clip_speed` operation.

No tool is registered `available: false` today. `generate_mask` was the last: it existed
because a segmentation produces a **bitmap** while a v21 timeline mask steered by **rectangle
bounds**. Schema v22 gave masks a raster `matte` kind and the Smart Mask pack a measured one, so
`create_mask` replaced it ([ai-masking.md](./ai-masking.md)). The model-facing `add_mask` (a
whole-frame shape) and the unadvertised `add_mask_advanced` (model-authored bounds and polygon
points) were deleted with it, because the AI never authors mask geometry. The `unavailable` kind
and the orchestrator's refusal of one remain — no AI feature pretends to use an engine that has
not been built (build-order invariant,
[ADR 0004](../adr/0004-timeline-patch-engine-before-ai.md)) — and the suites prove that refusal
with a test-only tool (`packages/ai-sdk/src/__fixtures__/unbuilt-tool.ts`).

`detect_faces` went the same way earlier. It is **gone**, not renamed to `available: false`:
the Subject Intelligence pack superseded it with `detect_subjects`, which returns
person/object labels rather than face boxes alone.

`render_preview` and `export_video` are **actions** (they run the render engine — see
[python-engine-api.md](python-engine-api.md)) rather than read or write tools; `export_video`
runs only after human approval (PRD §3.4).

`analyze_silence` and `detect_scenes` are **analysis** tools: their ffmpeg engine
(`framepilot_engine.analysis`, exposed by the sidecar `/analyze-silence` and `/detect-scenes`
routes) exists, so they are `available: true`. Like actions, the in-process orchestrator does
not run them (the render engine is Python-only — render-vs-preview rule); the host/sidecar
computes the result and returns it. Each takes an optional `assetId` (defaulting to the first
audio-bearing / video asset) plus tuning parameters (`noiseFloorDb`/`minSilenceSeconds` for
silence, `threshold` for scenes). They return data only and never mutate the timeline.

### Reading colour: `measure_color`

`measure_color {}` measures every shot on screen in order and answers with one table: brightness,
warmth and tint against the middle of the cut, and the biggest steps between neighbours.
`measure_color { clipId }` measures one shot in full and returns a handle for `professional_color`
`match_reference`. `match_color`, `normalize_exposure` and `apply_look` need neither: they measure
their shots as they look on screen, grades included, before they solve. `apply_look` moves a shot from
how it looks now, so a second call goes further. See [color commands](color-commands.md).

### Reading music: `detect_beats`

Maps a piece of music (`framepilot_engine.analysis.music`, ADR 0212). Arguments: `assetId`, and
optional `start` and `end` to list every beat of one stretch. The model reads:

- the tempo and whether the beat is steady. "No steady beat" is a normal answer for a free
  performance, and says to cut to the hits and section changes;
- bar starts when they are clear, sections with a level word and dB against the whole track, the
  strongest hits, the final hit and where the sound ends;
- **timeline seconds** once the music is placed, trims and moves included, and the track's own seconds
  before that. `start` and `end` are on the same clock.

It is measured once per file. Limits: one tempo per track, slow music can read at double its felt
tempo, and bars are withheld when which beat starts them is not clear. The old `sensitivity` and
`hardSync` arguments are accepted and ignored.

After an edit, when the run has mapped a steady track that is heard under the picture, the result also
says how the cuts sit on it: `picture cuts on a beat: 2 of 4; 9.18s is 0.18s late (beat 9s)`. A cut
within 0.045 s counts as on the beat, and cuts next to a speaking shot are left out. It is a
measurement: nothing snaps, refuses or reports it as a problem.

An edit that leaves a few frames of another source shot at the edge of a clip says so in its result:
`source shots: clip_a opens with 2 frames of another shot (its source cuts at 383.125s)`. The cuts
come from the shot ledger, so nothing is said about a source that was not measured. It is a fact: the
edit stands.

`transcribe` (plan H0.1/T0) accepts only an optional `assetId`; the model cannot supply
`TranscriptWord[]`. The trusted host resolves that asset, invokes the configured ASR provider
(local `whisper-cli`, TwelveLabs, Groq, or NVIDIA; see
[transcription.md](../guides/transcription.md)), validates the returned word timestamps, and
turns a non-empty result into a reversible `set_transcript` operation. Empty, unavailable, or
malformed provider output is a failed tool outcome and preserves the current transcript.

This is intentionally a host-backed mutation: audio and credentials never enter model arguments,
while the resulting edit still passes through validate → review/apply → undo. Desktop manual
transcription, the in-app agent, and MCP all converge on that operation boundary.

### Measuring loudness: `measure_loudness`

`measure_loudness` meters the working timeline's sound through the engine's EBU R128 meter
(ffmpeg `ebur128`, behind `/review/temporal-evidence` as a `loudness` request). It is a
host-run read (`hostUiOnly`, audio domain, `inspection` role so it stays offered after the
first patch), charged to the run's `ffmpegSeconds` budget.

| Argument          | Meaning                                                                   |
| ----------------- | ------------------------------------------------------------------------- |
| `role`            | `mix` (default), or `dialogue`/`music`/`sfx`: only the tracks labelled so |
| `startSeconds`    | Timeline seconds; default the start                                       |
| `endSeconds`      | Timeline seconds; default the end                                         |
| `targetLufs`      | The integrated loudness the request asks for (e.g. `-14`)                 |
| `maxTruePeakDbtp` | The true-peak ceiling the request asks for (e.g. `-1`)                    |

It returns `integratedLufs`, `loudnessRangeLu`, `truePeakDbtp`, `samplePeakDbfs`, the
`gapLu` to a stated target, and a `reading` naming the move that closes each gap. The two
peaks are different measurements:

- **True peak (dBTP)** is ebur128's 4× oversampled peak of the mix as an export writes it:
  16-bit PCM, clipped at full scale. An overloaded mix therefore reads about 0 dBTP however
  hot it is.
- **Sample peak (dBFS)** is the highest sample of the composed mix _before_ that clip. Above
  0 dBFS means the export will clip.

The levers the reading names: a flat `adjust_audio` gain on every track moves integrated
loudness by the same number of dB (the gain is absolute, so the reading says "current gain
+N dB"); `professional_audio` `compress` lowers the peaks relative to the average before a
raise would cross the ceiling. Peak `normalize` sets a peak, not loudness. The tool measures the
timeline, not the Export dialog's optional Loudness preset, which normalises the delivered
file instead.

**Voices.** When two or more clips speak in the window, a `mix` or `dialogue` reading also says
how loud each voice is against the others. The host sends the speaking clips with the seconds
their words are heard (`voice-levels.ts`); the engine meters those words only, gated as R128
gates a programme, on the speaking tracks alone. A pause, a laugh or music under the voice is
therefore not in the figure. The reading gives the middle, the spread and at most sixteen clips
that stand 2 dB or more off the middle, each with the absolute `gainDb` that brings it there.
`adjust_audio` takes them back in one call as `clips: [{ clipId, gainDb }]`. When nothing else
plays, the mix already rendered is read again; otherwise the voices' tracks are composed once
more. It is a fact, never a gate (ADR 0199): a radio call may be meant to differ. A clip two
people speak in has one level, the louder one's mostly.

A loudness window may span thirty minutes at 60 fps (picture evidence windows stay at 300
frames): integrated loudness is gated against the programme's own level, so it cannot be
assembled from short windows. An empty timeline or a range past its end is refused before
anything is sent; a role no track is labelled with is refused by the engine.

### Listening to the edit: `listen_to_edit`

`listen_to_edit` hears a stretch of the timeline as it plays and says whether its cuts lose words
([ADR 0218](../adr/0218-a-run-can-hear-its-own-edit.md)). It is a host-run read in the audio domain, on
the same route as `measure_loudness`, charged to the same `ffmpegSeconds` budget. It takes
`startSeconds` and `endSeconds` (default the whole timeline, at most ten minutes at 60 fps).

The `reading` holds three things:

- cuts that lose a word: the word, and how much later or earlier the clip has to stop or start;
- cuts with no pause that keep their words whole, which can still sound abrupt;
- the words heard in the mix, with their times.

A run also listens to its own cuts without being asked, after each edit, and the self-check reports what
it heard as `words_heard`. Cuts that were in the project before the run are left alone. Both need the
local whisper model. Without it nothing is claimed about the words, and the answer says how to install
one.

### Caption design tools

`discover_caption_styles` returns the canonical bundled font families, their weight ranges,
filterable production templates, and the fields the agent may compose. It is static catalog data,
so an AI can choose a font/template without guessing or depending on locally installed fonts.

`auto_emphasize_captions` requires `trackId` plus 1–12 exact spoken `keywords`. The calling AI is
the semantic analyzer: it first reads `get_mapped_transcript`, selects sparse anchors from meaning,
delivery, contrast and payoff, then invokes the tool. The tool normalizes case/punctuation, rejects
terms absent from caption/transcript text, and writes `captionStyle.accent.mode = "keywords"`
through one `set_track_caption_style` operation. It may also receive a partial `style`, `color`, and
`fontScale`, allowing one call to set emphasis, template, bundled font, x/y placement, rotation,
width, alignment, spacing, background, animation and safe-area behavior while preserving omitted
track fields.

`set_track_caption_style` is the AI/manual parity boundary for the shared look;
`set_caption_style` applies the same `CaptionStyle` contract to one cue and wins over the track.
Both accept `null` to clear their layer. Unknown template ids and unbundled font families are
rejected at the tool boundary so DOM preview and deterministic export cannot silently diverge.

### Text overlay tools

`add_text_layer` without `start` and `end` shows the text while its own words are heard in the edit, long
enough to read (ADR 0221). One time alone picks the nearest place when the words are heard more than once.
Words that are not heard are refused with that fact. The Python tool needs both times.

After any edit, a text whose words are the words heard near it is compared with them. The result and the
`quoted_speech` check give both times when they are apart, and the words that differ. Titles, names and
paraphrases are not reported.

`add_text_layer` takes an optional `style`: an id from the text overlay style catalog
(`@framepilot/timeline-schema/text-overlay-styles`), validated as an enum of catalog ids. The
style's whole look is written into the overlay's `text` effect params with the same
`textOverlayLookParams` the Text panel uses (family, weight, colour, size, alignment, box width,
position, chip colour, `typography`, `templateId`), so one style id is one patch whichever host
applied it. Every other styling arg (`sizePercent`, `color`, `background`, `align`,
`boxWidthPercent`, `xPercent`, `yPercent`, `fontFamily`, `fontWeight`) overrides only the field
it names. `fontFamily` is an enum of the bundled caption fonts; a family named over a style has
the style's weight held inside the weights that family ships.

Typography args, each written over its one field of `params.typography`
(`TextOverlayTypographySchema`, #135): `letterSpacing` (em, 0–0.6; both renderers draw a style's
negative tracking, down to -0.2, but the agent's own range still starts at 0), `fontStyle`
(`italic` only in a family that ships an italic file, else refused — neither renderer
synthesises a slant), `lineHeight` (0.7–3), `textTransform`, `textOpacity`
(0–1), `outlineColor`, `outlineWidth` (sixteenths of the size, 0–8; 0 is no outline) and
`shadow` (`{color, blur, offsetX, offsetY}` in em, or `"none"` to drop the style's). An overlay
with no typography yet starts from `PLAIN_TEXT_OVERLAY_TYPOGRAPHY`, as the Inspector's first
edit does: letters with no outline, so an outline is drawn only when one is asked for. Half of one is
completed where the look has no other half: `outlineColor` alone is drawn 1 wide, `outlineWidth`
alone is drawn black, and the tool result names both. The chip's shape comes with a style.

Words that would run out of the frame are fitted, not refused: the box is widened first (up to
92% of the width, recentred so it stays inside the frame), then the size comes down. The fit
measures what the renderer draws (`overlay-fit.ts`): the overlay's own face and weight, the case
a capitalising style draws and, for an overlay with typography (drawn by the caption
rasterizer), the tracking between glyphs, the italic file, the stroke and the chip padding the
wrap keeps. `tests/test_title_metrics.py` checks that arithmetic against the rasterizer. A
style's size and box are fitted the same way as explicit ones. `set_element_animation`
takes `typewriter` as the In of a text overlay (`params.reveal`, schema v28, #152); word-by-word
entrances do not exist for text overlays.

Two overlays that draw over each other are reported, not prevented (AL41). The critic's
`text_collision` advisory lays out every text overlay on a visible track with no position,
scale or rotation keyframes (`overlay-fit.ts` `drawnTextRects`) the way the export does: wrapped,
centred on `xPercent`/`yPercent`, and for a typed overlay stacked with the face's own ascent and
descent (`TITLE_FACE_LINES` in the generated title metrics). It then compares every pair that
shares the screen for a frame or more. A line counts as drawn from its baseline to the top of
an "x"; a filled chip counts edge to edge. A subtitle tucked into a title's empty descender
room therefore passes, and a date set across a word does not. Overlaps smaller than a tenth of
the smaller size are ignored. The warning names both clips, their words and the span they share,
and gives the fixes: `set_text_style` a new `yPercent`, `trim_clip` one span, or merge the words
into one overlay and `delete_clip` the other. Captions are not compared. A plain overlay (no
typography) is measured from its x-height only, so a collision can go unreported but a
reported one is real.

`set_text_style` (`clipId` plus any of `text`, `style` and the same styling and typography args) restyles an
overlay already on the timeline in one `set_effect_params`. A `style` is applied the way the
Text panel's Apply does (`applyTextOverlayStylePatch`): its whole look except `xPercent`,
`yPercent` and `boxWidthPercent`, so the overlay stays where it was placed. The result is
fitted like a new overlay, and a call that changes nothing is refused. `adjust_effect` given a
clip's own effect id (`<clipId>__text`) points here instead of failing as an unknown layer.

`discover_text_overlay_styles` (`query`, `category`, `fonts`) lists the styles grouped by
category, each with what it is for (`useFor`, authored in the catalog) and a look line derived
from the catalog data (typeface and weight, colour, size, where it sits,
chip/outline/glow/shadow), so the model can choose without the full looks in every request.
`fonts` (`all` or a font category) adds the bundled typefaces, each with its `character`,
`pairsWith` and weight range; `fonts` alone returns only the typefaces. `query` searches every
field shown, purpose and character included; a font search that matches nothing returns the
whole group with a `fontNote`. Without `fonts` the result carries `fontCount` and the digest
says the typefaces can be read (ADR 0202). It is static catalog data (`guidance`, revision-independent), in the `effects` domain.
The Python twin mirrors `add_text_layer` from the packaged catalog copy
(`framepilot_engine/ai_tools/text_overlay_styles.json`) and delegates discovery to the host.

### The agent's plan: `update_plan`

`update_plan` is a session tool (like `load_tools`): it changes no timeline and returns no patch.
The model writes its plan for the request as a list and keeps it current. Each call sends the
whole list, and an earlier item the call leaves out is **kept**, never dropped (AL44).

```ts
update_plan({
  items: [
    { task: 'Build the 24-shot montage from the shot list', status: 'done' },
    { task: 'Warm teal-orange grade', status: 'in_progress' },
    { task: 'Voice-over', status: 'blocked', note: 'There is no text-to-speech tool.' },
  ],
});
// → "Plan saved (1 in progress, 1 done, 1 blocked). Next: “Warm teal-orange grade”. …"
```

- **Schema:** 1–40 items; `task` 1–160 characters; `status` is `pending`, `in_progress`, `done`
  or `blocked`; `note` is at most 480 characters and is **required** when `done` (the edit that
  delivered it) and when `blocked` (why no available tool can do it). Strict: unknown keys are
  refused. An over-long note is refused with "A note is at most 480 characters — shorten it to
  the edit that delivered the item, or why no tool can do it." (240 until AL44: a review pass's
  done note outgrew it in harness runs 8, 10, 13 and 18.)
- **Merge, not replace (AL44, `mergeModelPlan`):** an item leaves the plan only as `done` or
  `blocked`. Every earlier item the call omits is carried with its last status and note, in its
  original place among the call's items (whose order is the call's). Items match by the label the
  briefing shows (`plainPlanLabel`: markdown stripped, otherwise exact, no fuzzy matching), so a
  rewritten task is a new item and the old one is carried until it is settled by its own words.
  Carried open items keep the run going; carried blocked items stay in the "Not done" report.
  Omitted `done` items are carried too, so the checklist and the continuation record keep the
  delivered work; they give way first (oldest first) when the plan would pass 40 items. A call
  whose omitted open/blocked items cannot fit beside it is refused ("Plan not saved: …") and
  the plan stays as it was. The echo names what it kept: `Kept N items your list left out, as
  they were: “…” (blocked), …, and M done items.` Harness run 18 sent two items over a 24-item
  plan; the list used to become those two, and four blocked masking items vanished unreported.
- **Surface:** core (always advertised in agent mode, on every turn — no turn narrows the
  surface, ADR 0199); not offered on the read-only question route. `hostUiOnly` and `serialOnly`: the plan lives in a TS
  orchestrator run, so neither the Python sidecar nor the MCP server mirrors it.
- **What the loop does with it** (`kernel/conductor.ts`, `kernel/model-plan.ts`): a reply with no
  tool call ends the run only when no item is `pending` or `in_progress`. While one is open, the
  run continues with the next item (the one in progress, else the first pending). This is bounded
  by progress: each continuation records a mark (applied turns, applied ops, and every item's task
  and status). A second reply with the same mark settles the run through verification. `blocked`
  is not open. `maxSteps` (widened to fit the plan, as a drafted plan widens it), wall time and
  cost still bound everything. Nothing reads the model's prose or the request.
- **A plan that ends on blocked items:** blocked is an answer, and a no-tool reply that leaves
  nothing open ends the run. The `update_plan` result names the tool domains the run has not
  loaded when an item is blocked (so the model can load one and retry); the AL39 turn that used
  to force one more attempt was removed by ADR 0199 — it also fired right after the model had
  asked the editor a question (desktop run `001be135`).
- **What the editor sees:** the existing `plan` event, one checklist node per run. `done` maps to
  `completed`, `in_progress` to `running`, `pending` to `pending`, and `blocked` to `failed`
  with the note. Once the model owns the plan, the positional drafted ledger (`planFirst`) never
  draws over it. When the run ends, open items settle as `stopped` ("Not done — the run ended
  first", drawn as "Not done", not a cross), a warning names them, and the completion report lists each unfinished item under
  **Not done** (`— not done` or `— blocked: <note>`).
- **What the end-of-run account counts.** A refused call is reported as skipped until a later call
  in the same run lands the same edit: same tool, same thing, read from the call arguments
  (`kernel/edit-targets.ts`). A tool whose request is already met throws `NothingToChangeError`,
  which is neither an edit nor a refusal and is not listed. Restyling a text overlay, a caption
  track or one caption to the look it already has is such a request. Over MCP it returns
  `{ applied: false, nothingToChange }`, not an error.
- **Across a run boundary (AL5, #149):** the plan used to live in conductor state only, so a
  resumed run and a follow-up on the same request re-planned from the brief and could redo
  finished work. Now:
  - **Resume.** A cancelled run's `checkpoint` event carries `modelPlan` (the items). The host
    hands it back as `AgentOptions.resume.modelPlan`, and the resumed run starts with it.
  - **Continuation.** Every plan event the model's list produces carries
    `modelPlan: { objectiveKey, items }`. `objectiveKey` is a fingerprint of the request the run
    works toward (`modelPlanObjectiveKey`), so a "continue" run files its plan under the brief it
    continues. Hosts pass `AgentOptions.priorPlans = modelPlanRecordsFromEvents(conversation.events)`.
    `streamAuto` reads them only when the router's grounded `continues` names an earlier
    request. It seeds `RequestReading.continuedPlan` with that request's newest plan, items as
    they were: open stays open, done and blocked stay as they are.
  - **New request.** A new request never inherits a plan.
  - **Validation.** A carried plan is drawn as the run's first `plan` event, briefed as YOUR
    PLAN, and held by the same continuation rule. `parseModelPlan` / `parseModelPlanRecords`
    validate whatever comes back off disk or over IPC (desktop `parseAgentOptions`). Anything
    malformed is dropped, and the run plans again.
- **What the model sees:** a `YOUR PLAN` section in the run briefing, with every item, and
  `DO THIS NOW` pointing at the next open item.

### Looking through the cut: `get_frame { shots }`

`get_frame` has five exclusive modes: `timeSeconds` (a moment of the edit), `shots` (the edit
shot by shot, on up to three sheets), `times` (moments of the edit you name, on one sheet), `assetId`
(+ `sourceSeconds`, one source file as shot), and `sources` (several source files on one sheet).

```ts
get_frame({ shots: {} }); // the whole edit
get_frame({ shots: { start: 11, end: 18 } }); // a stretch of it
get_frame({ times: [2.5, 6, 9.2] }); // moments side by side
// → one image, tiles labelled "3  5.50s", and in the result:
//   "Tile, time, clip: 1–2 0s, 3s clip_a; 3–4 8s, 9.97s clip_b"
```

- **Which moments:** the first frame, the middle of each shot, the last frame. A shot is a
  stretch in which the visible picture does not change: an overlay that covers the frame starts
  a new one, a hidden layer does not, and a gap (black) counts, because the viewer sees it. A
  split nobody re-cut counts as two.
- **At most 12 tiles to a sheet, 3 sheets to a call.** At the 1280 px ceiling 12 tiles are about
  220 px wide in portrait and 315 px in landscape, where a face and a burned-in caption can still
  be read, so a longer cut gets more sheets and never smaller tiles. Each sheet is its own image
  in the one result, and tile numbers run on across them. Three sheets hold 34 shots with the
  first and last frame; a 30 to 60 s social cut has 12 to 25. Past that the result says how
  many are missing, the seconds they cover and the call that shows them. `times` stays at 12.
- **Cost:** a full sheet is about 1,070 image tokens in landscape and 1,550 in portrait (4,650
  for three), against about 200 for a single 512 px look. On 4K HEVC and 1080p camera files, in
  portrait with captions, one sheet took 4.7 s and peaked at 612 MB including ffmpeg; three took
  10.1 s and 688 MB.
- **Engine:** `framepilot_engine/render/edit_sheet.py`. Each tile is the single look's own
  composite, shrunk, so a sheet and a close look cannot disagree. Sheets are rendered one after
  the other. Two tiles are built at a time through the process-wide heavy-build gate, at most two composites are kept, and all are closed
  before the call returns. Which moments to show is worked out in TypeScript
  (`edit-sheet.ts`); the engine is sent plain times.
- **Errors:** a tile that fails is drawn as a labelled error and named in the result.
- **The run knows how much of its cut it has seen.** `timeSeconds`, `shots` and `times` count as
  looks at the cut once a picture comes back; `assetId` and `sources` do not. Each picture
  carries the moments it shows, and a moment counts for the shot it lands in. A seen shot is kept
  in `RunWorkingState.cutLooks` as a digest of everything drawn in it (`cut-coverage.ts`), and
  every turn the cut is measured against those digests. So an edited shot is unseen again, a shot
  that only moved along the timeline is still seen, and an undo restores the match. A clip counts
  whole: trimming the end of a long take makes every shot that take appears in unseen. Sound does
  not count. The briefing says it in one line beside WHERE YOU STAND, "Looks at the cut this run:
  2, covering 11 of 14 shots as it now stands (not seen: 0:22-0:30)", and says nothing once every
  shot has been seen. Nothing gates on it.
- **MCP:** the pictures come back as image content, one block per sheet, after the JSON text.

### Looking at many sources: `get_frame { sources }`

```ts
get_frame({
  sources: [{ assetId: 'asset_passenger' }, { assetId: 'asset_car', sourceSeconds: 2 }],
});
// → one image: a numbered grid, each tile the whole uncropped source frame, labelled
//   "1  passenger.mp4  9.5s". data.tiles = [{ tile: 1, assetId, name, sourceSeconds,
//   durationSeconds, error? }, …] in the same order.
```

- **Schema:** 1-12 entries; `assetId` non-empty; `sourceSeconds` ≥ 0 and optional (omitted =
  the middle of the source; a still shows its one frame). Strict: unknown keys are refused. It
  cannot be combined with another mode. `maxDimension` bounds the
  **whole sheet** (default 1024 for a sheet, 512 for one frame).
- **Why:** run `d8d2e445` saw 3 of 20 sources, one picture per call. It is one call and one
  image for the whole bin, so the model can compare shots and see where each subject sits
  before it cuts or crops. It then uses single-source `get_frame` for a close look.
- **Errors:** an unknown or audio-only asset refuses the whole sheet and names every bad id. A
  tile that fails to render is drawn as a labelled error, the rest still answer, and the result
  summary names the failed tile.
- **Engine:** `framepilot_engine/render/source_sheet.py`. Each tile is
  `frame_grab.source_view_project` through the export's compiler, composited uncached four at a
  time. The grid is fixed arithmetic (`ceil(sqrt(n))` columns), so the same sources give the
  same pixels. The Python registry and its strict contract override mirror the schema. The MCP
  server forwards every mode.

### A punch-in on a panned clip: `punch_in` over `reframe_pan`

`reframe_pan` fills the frame with `scale` keyframes (the cover zoom, about 3.16 for a 16:9
source in a 9:16 frame) plus `x`/`y` offsets. `punch_in` used to write absolute `scale` values
(1.0 → 1.2), which replaced that zoom and letterboxed the shot (issue #139). Run 4 of the travel
brief removed 22 pans by hand before it could punch in.

- **Rule:** if the clip already has `scale` keyframes, the punch **multiplies** them:
  `result(t) = existing(t) × punch(t)`. The punch curve holds `fromScale` before its window and
  `toScale` after it, like any keyframe curve. On a clip with no scale animation this is the
  same as the plain punch, which still writes a single `add_keyframes`. `x`/`y` are not
  touched, so the pan keeps moving while the punch zooms in.
- **Ops:** `remove_keyframes { property: "scale" }`, then `add_keyframes` with the composed
  curve. Keyframes outside the window are rescaled by the held factor and keep their easing and
  handles. Inside the window, the result is sampled at both window edges and at every existing
  keyframe between them. The result is exact when the existing zoom is constant across the
  window, which is always true for `reframe_pan`. Both ops invert to a snapshot of the clip's
  track, so undo restores the old keyframes exactly.
- **Errors:** a factor below 1 that would take a clip that fills the frame below its cover
  zoom is refused with "keep fromScale and toScale at 1 or above". A zoom-out that stays at or
  above the cover is allowed.
- **Mirror:** `engine/python/framepilot_engine/ai_tools/handlers.py` `punch_in` builds the same
  operations.

### How far a zoom magnifies the source: `magnificationNote`

A zoom's `scale` is relative to the fit, not to the source's pixels. A `reframe_pan` of a
1920×1080 source into a 1080×1920 frame already draws each source pixel 1.78 output pixels
wide, and a 1.2 punch on top makes it 2.13. Harness run 8's road shot at 17 s was visibly soft
for that reason, and nothing in the result said so.

- **Rule:** after `punch_in` or `reframe_pan` lands, the result states the clip's peak
  magnification: output pixels per source pixel, on the more magnified axis. It uses
  `framePlanAt` geometry (fit, crop, keyframed scale and stretch) at the project resolution,
  against the asset's measured display size. The peak is sampled at the clip's edges and at
  every size keyframe. Between keyframes a named easing stays inside their values, so the
  peak is at one of them.
- **Above `SOFT_UPSCALE_THRESHOLD` (1)** the note says plainly that the picture is upscaled
  and will look soft. For a punch it also says what helps. If the clip was below 1 before the
  punch, a smaller `toScale` keeps it sharp. If the clip was already above 1 (a pan of a
  1080p source), no punch is sharp, and a smaller one softens it less. Nothing is refused: a
  soft push-in can be a deliberate choice.
- **Two wordings.** The model's result gives the figures in one clause, because it is read again on
  every later call of the run; the editor's card keeps the full sentence.
- **Silent** when the source was never measured, because there is no honest number to give.
- **Where:** `packages/ai-sdk/src/domain-tools/magnification-note.ts`, appended to the result
  note in `orchestrator.ts` beside `verificationNote`. The Python registry returns operations
  only and has no result notes, so it has nothing to mirror.

### A reframe that follows a tracked subject: `reframe_to_subject`

`reframe_to_subject { clipId, maskId }` (masking domain, issue #137) moves a wide clip's window
in a narrower frame so that it follows a subject. The subject is marked by a tracked mask
(`create_mask` with `track: true`, or `track_mask`). The tool **bakes** the track into keyframes;
it does not link to it. A live link from a clip transform to a track needs a schema field
(MO-14), and nobody has approved one. So this adds no schema change. The result is ordinary
`x`/`y`/`scale` keyframes that validate, undo in one step, and render like any keyframed clip.

- **Host-measured**, like `track_mask`. The track is a digest-pinned file
  (`<project>/.framepilot-derived/tracks/<key>/track.json`) that only the desktop host reads.
  The host (`masking-executor.ts` → `subjectSamplesFromTrack`) reads it back through
  `readTrackArtifact`, which checks the digest. It then returns the subject's centre (the mask's
  geometry moved by the track, `T(t) · G(t)`) on a six-per-second grid of clip frames. Each
  sample is the mean of the confidently tracked frames around it, stamped at their mean frame.
  Frames outside the tracked range, or below `DEFAULT_TRACK_POLICY.minimumConfidence`, count
  as unseen (confidence 0).
- **Orchestrator** (`reframeToSubjectEdit`). It re-checks the measurement: same mask, the same
  pinned track (a re-track since then is refused), and no sample past the clip's length (a trim
  since then is refused). It then runs editor-core `planAutomaticReframe`, which computes the
  cover zoom and the clamped pan from the render compiler's placement formula, damped to
  24 px per frame. Keyframes are linear. A property that never changes (the cover `scale`, and
  `y` for a 16:9 → 9:16 reframe) gets one keyframe.
- **Ops:** the same tail as `reframe_pan`. `set_clip_crop { crop: null }` if the clip had a
  crop, `remove_keyframes` for the x/y/scale it owns, then `add_keyframes`. A second run after
  re-tracking replaces the first.
- **Result:** the number of pan keyframes, the span followed, the cover zoom, and the range the
  window centre travels as a percentage of the source. It says when the frame holds outside the
  span the track saw, and when damping slowed some steps. Data is `kind: "subject_reframe"`.
- **Refusals (preflight, before the host reads anything):** a mask that is not tracked (the
  remedy is `track_mask`), a cut-out (use a tracked shape mask), and a clip that already has the
  frame's shape (use `punch_in`). An unknown clip or mask names `get_clips` / `get_masks`. A
  track that is missing or changed on disk refuses with `track_unreadable` (track again).
- **Masking kill switch:** the tool is in `MASKING_TOOLS`, so `FRAMEPILOT_AI_MASKING=off` (the
  packaged default) withholds it. In the browser build it is unroutable, like every other
  host-measured masking tool. The Python registry excludes `hostUiOnly` tools.

---

## When a patch is rejected

A rejected call reaches the model as a single sentence, so that sentence has to say WHICH
operation was refused:

```
op 49 of 126 (add_caption_layer, 18.067s–18.067s): add_caption_layer.end must be greater
than start: both are 18.0667s, so it would occupy no time.
```

Batch tools propose one operation per cue or per entry, so an unlocated reason is the same
sentence for every one of them. A captured run reissued the same `caption_the_edit` call
four times — about ten of its eighteen model calls — because 63 near-identical cues all
produced the identical rejection and nothing said which cue was bad.

The position is 1-based and phrased "of N". The operation type and time range are appended
only when the reason does not already name them. The location comes from
`ValidationIssue.operationIndex`, which both gates populate: the semantic operation
contract (replayed one operation at a time in `assembleEdit`) and the structural patch
validator.

---

## Layered picture: where a placement goes

Any picture `add_clip` / `add_clips` / `move_clip` places over existing picture lands on a
layer in FRONT of what it covers, opening one in the same patch when there is none. That
holds for a full-frame cutaway and for a scaled, positioned, cropped, faded, blended or
masked layer alike: the program monitor composites every stack exactly as the export does
(ADR 0180), so picture-in-picture, split-screen panels and a blurred-fill foreground are
ordinary layered edits (ADR 0180 amendment, 2026-09-29).

That includes the lane the call NAMES (AL45): picture already on it at that moment is picture
the placement covers, so the lane is passed over and the clip goes on a free lane in front of
it, or on one opened in the patch. On the named lane the overlap is judged on the frame grid the
patch is snapped to, so a placement that only butts its neighbour once snapped stays on the lane
as a sequence edit. Harness run 18 named `V1` for three split-screen panels over V1's own clips
and all three were refused as a same-track overlap.

`add_clip` takes an optional `crop`, the geometry of a layered look: a rect of the source
(0..1 fractions), or `null` for the whole picture fitted inside the frame with transparent
bars. Without it, a fresh placement fills the frame: a portrait project cover-crops a measured
landscape source, and a placement over picture whose shape leaves bars gets the cover crop
that closes them. Scale and position come from `add_keyframes` (`scale`, `x`/`y` in project
pixels from the frame centre). `apply_color_grade` with `type: "blur"` and `params.amount`
(0..0.25, a fraction of the picture's smaller side) blurs a whole clip, under the same effect
id the Inspector's Blur control edits; `amount: 0` turns it off (AL39: the op contract used to
refuse 0 while every other layer took it). No tool removes a clip effect.

Recipes, pinned end to end by `domain-tools/layered-picture-recipes.test.ts` and rendered by
`engine/python/tests/test_layered_picture_render.py`:

- **Blurred fill (9:16 from 16:9):** the shot's cover-cropped copy, blurred
  (`apply_color_grade` `blur`), and the same asset, span and `sourceStart` again with
  `crop: null`, which lands in front fitted whole (scale 0.5625 for a 1920×1080 source in a
  1080×1920 frame, never upscaled). The background may be a `reframe_pan` (keyframes, no crop),
  and the foreground may name the background's own track: it is placed on a layer in front
  rather than colliding with it.
- **3-up split (9:16):** three shots, each `crop` `{ x: 0.025391, y: 0, width: 0.949219,
  height: 1 }` (a 1080×640 panel), moved with a `y` keyframe of −640, 0 and +640.

## Sound on its own (ADR 0216)

A video placed on an audio track by `add_clip`, `add_clips` or `move_clip` is its sound: no crop, no
picture layer, and nothing of it is seen. Two things are refused there:

- **A file with no sound.**
- **The same sound at the same moment**, whether the other copy is on an audio track or is a picture
  clip playing its own sound: it would be twice as loud. The refusal names what to do instead
  (`separate_sound`, or `trim_clip` on the sound that is there). A muted picture does not count.

`professional_edit` works on shots named by `clipIds` for three commands, so a run with no selection
can call them:

- `separate_sound`: each shot's sound goes on an audio track in sync, with its level, fades and
  processing, and its picture is muted. `trim_clip` then moves either edge of the sound.
- `j_cut` (one shot, whose sound comes in early) and `l_cut` (one shot, whose sound runs on) with
  `frames`. A shot still playing its own sound is separated first, in the same patch.

`remove_filler_words` and `remove_silences` read each recording where it is heard and cut every track
that plays it in step, so picture and separated sound stay together. A recording heard nowhere is read
wherever it is placed.

## When a placement is refused

Two refusals guard `add_clip` / `add_clips` / `move_clip` beyond schema validation, both
from run `137d8fd0` (a 60s highlight that finished with 37 of its 48 picture clips never
visible):

- **`hides_a_cutaway`.** A placement that fills the frame and hides what it covers is lifted
  in front of it. That is right when what it covers is the base A-roll — a cutaway covers the
  A-roll by definition. It is wrong when the thing underneath is itself a cutaway whose whole
  span the new placement would swallow: nothing of it would ever be seen. The refusal names
  the buried clip, its lane and its span, and the three moves (`delete_clip`, place it
  elsewhere, `trim_clip`). A window (see-through, scaled, or cropped smaller than the frame)
  never triggers it: what it covers still shows round or through it, and a split-screen panel
  lands centred before it is moved. A clip that was ALREADY fully hidden before the call does
  not trigger it either — an inherited defect is an advisory, not a reason to refuse the next
  edit. The cause is arrangement-DEPENDENT, so a landed patch clears the run's memory of it.
- **The same frames at the same moment.** Two placements of one asset are the same
  placement when their PIN (`sourceStart - start`) matches within a frame and their spans
  overlap by more than a frame — the span itself need not match. A different pin is a
  different moment of the file and is allowed. So is the same moment through a different
  crop that is known before placement (`add_clip`'s own `crop`, or the portrait
  auto-reframe), or when the clip already there is framed by transform keyframes (a pan,
  punch-in or Ken Burns; every clip transform but opacity): that is a blurred-fill foreground,
  not an invisible duplicate. A picture refusal always ends with the blurred-fill route (keep
  the clip that is there as the background and add this one with `crop: null`; or, when the
  call already asked for `crop: null`, give the one there a fill crop first).

`add_stock` keeps a third, `picture_over_picture`: it places a full-frame cutaway at a moment
and takes no geometry, so a stock clip that cannot be shown to hide the footage under it (an
unmeasured shape) is refused, naming the hole it could cut instead and the route that layers
it on purpose (download to the bin, then `add_clip`).

The Critic's `hidden_picture` check reports the same condition on a finished project. It
`warn`s and never `fail`s, because buried picture can be inherited from the project the run
was handed. A covered clip whose sound is heard is not reported. Only picture that HIDES a clip counts as covering it (coverage is a relation,
ADR 0170): the A-roll under a picture-in-picture is not buried. Likewise `reframe_coverage`
does not call a fitted clip letterboxed when frame-filling picture sits behind it for its
whole span.

Both framing checks read the measured picture inside a source, not the source's own frame.
`reframe_coverage` warns while a clip shows bars that are part of the footage and names two crops:
one fills the frame, the other (with `allowLetterbox`) keeps the wide shape. Either settles it, so
a deliberate letterbox is not warned about again. `safe_area` warns about captions and text
overlays drawn half on the picture and half on a bar. A source nobody has measured is read as all
picture, as before.
**What a viewer notices.** Four Critic checks read the finished frame and the mix rather than one
lane (`screen-defects.ts`, `audible-sound.ts#choppedEndings`). All are `warn`, and a run sees them
after every edit with the rest of the standing findings.

- `jump_cut`: a cut the viewer sees between two pieces of one source, framed the same. A cut under
  a layer that hides it, a change of framing of 10% or more at the cut, and a transition over the
  cut all pass. Up to 60 source frames removed, any footage counts. Past that both sides must
  have speech, because a montage cut from one long camera file joins the same source at every cut
  and those are different shots. When the source itself has a measured cut between the two sides
  they are different shots and the check is silent (`source-shots.ts`). When the source was not
  measured, the finding says so instead of calling it one shot.
- `flash_frame`: a shot on screen under 0.06 s, or a leftover under a sixth of a second (a sliver
  of the shot beside it, or a lower layer showing between two cutaways). A deliberate two-frame
  flash of another shot passes. It also names a clip that begins or ends with a leftover of another
  shot of its own source, how many frames, and the source second to start or end on. A split that
  plays straight on passes.
- `short_black`: a hole under 30 frames at the head or between shots, which `picture_coverage`
  leaves alone. A fade to or from black there, and text or a shape written for the black, pass.
- `sound_end`: music or an effect cut off at full level at the end of the programme while its
  recording goes on. Judged on tracks labelled music or effects, and on audio files with no
  transcribed speech on unlabelled tracks.
- `subject_framing`: a measured subject cut by the frame edge, or outside it, for most of a clip.
  Judged on what the frame shows, so a pan counts by where it is and a clip hidden behind other
  footage does not count. Framing another subject of about the same size passes, and a subject
  wider than the frame only has to fill it. Skipped when nothing was measured.

---

## Tool authoring requirements

When adding or changing a tool (see also the `ai-safety` skill,
`.agents/skills/ai-safety/`):

- **Schema** — a strict input schema; reject invalid input, never silently coerce.
- **Validation** — a write tool's emitted operation must pass the patch validator
  ([patch-format.md](patch-format.md)).
- **Reversibility** — any operation a write tool emits must have an `invert` (undo).
- **Tests** — unit tests for the schema and behavior, covering the real branches and
  error paths (PRD §16.1). Use the `mock` provider for deterministic end-to-end tests
  ([../guides/ai-providers.md](../guides/ai-providers.md)).
- **Docs + plan** — update this table, [patch-format.md](patch-format.md), and
  [`../../plan/PLAN.md`](../../plan/PLAN.md).

For the full step-by-step of adding an operation and exposing it as a tool, see
[../guides/adding-a-timeline-operation.md](../guides/adding-a-timeline-operation.md).
