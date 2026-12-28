# Runbook: Render Debugging

Operational checklist for when a render fails or produces bad output. A render that
"succeeded" but is truncated or the wrong length is a **failure**, and one that is black or
silent completes with a **warning** (ADR 0211) — render
validation (PRD §9.4) should catch these, but use this runbook to diagnose root cause.

Companion: the `render-debugging` skill (`.agents/skills/render-debugging/`). Engine
internals: [../architecture/render-engine.md](../architecture/render-engine.md). API/CLI:
[../api/python-engine-api.md](../api/python-engine-api.md).

---

## First, reproduce deterministically

```bash
uv run framepilot render <project.fp.json>
uv run framepilot validate-render <output.mp4>
uv run framepilot inspect-media <input-or-output.mp4>
```

The CLI uses the same deterministic compiler as the app, so a failure should reproduce
outside Electron. Capture the failing project and assets.

---

## Checklist (work top to bottom)

1. **Project JSON** — does `project.fp.json` load and validate against the schema
   ([../api/timeline-schema.md](../api/timeline-schema.md))? Look for invalid clip ranges
   (negative/zero duration), dangling `assetId`/`trackId`, bad layer order. The patch
   validator should have rejected these — if it didn't, that's a validator bug.
2. **Asset paths** — do all referenced assets exist under the project `assets/` folder?
   Are paths within the sandbox (`FRAMEPILOT_PROJECTS_ROOT`)? A missing asset is the most
   common cause.
3. **Codecs / FFmpeg** — is FFmpeg on `PATH` and recent enough? Is the source codec
   decodable and the target codec encodable? Run `ffmpeg -version` and
   `framepilot inspect-media` on the source.
4. **Duration mismatch** — does the output duration match the expected timeline duration
   (within tolerance)? A mismatch points at trim/ripple/keyframe math or a transition that
   shortened/lengthened the composition.
5. **Missing audio stream** — if audio was expected but the output has none, check the
   audio track clips, `adjust_audio` ops, and that the source actually has audio
   (`inspect-media`).
6. **Black frames** — black-frame detection tripped? Check clip `start`/`end` vs.
   `sourceStart`/`sourceEnd`, gaps left by `delete_range`, and mask/compositing layer
   order (text-behind-object). "Black" means every channel is at or under 10% of full scale:
   `analysis/black.py` feeds `blackdetect` max(R, G, B) (via `format=gbrp`, two `lighten`
   blends and `setparams=range=pc`), not luma, so a saturated blue or red card is never black
   (#154). If a coloured frame is flagged, check the graph in `blackdetect_argv` first.
7. **Audio clipping** — clipping detected? Check `adjust_audio` volumes, music ducking,
   and overlapping audio clips summing too hot.
8. **Render logs** — read `logs/` in the project folder for the failing job. Failures must
   emit useful logs (PRD §18.3); note the lifecycle stage it failed at (preparing_assets /
   rendering_frames / encoding / validating_output).
9. **Timeout / cancellation** — did it hit `FRAMEPILOT_RENDER_TIMEOUT_SECONDS`? Large
   renders may need the ceiling raised or the job split.

---

## After you fix it

- **Add a regression test** — capture the failing project as a fixture and add a
  golden-media or unit test so it can't regress (PRD §16; the
  `render-debugging` skill requires this).
- **Update the golden fixture** if intended output changed (and only then).
- Note recurring failure modes here so the next person is faster.

## Recurring failure mode: a migrated (v21) mask is a pixel off on some frames

Symptom: a project upgraded from schema v21 exports with a mask edge one pixel off on a few
frames compared with the v21 reference (E2E.5 saw 1 frame in 30 on a clip starting at 4 s). The
cause is the float round trip, not the rasteriser. v21 drew `x * width` from frame fractions, and
the v22 mask stores a centre and a size in pixels, which is not one-to-one with those fractions
(x = 0.2 and 0.19999999999999996 store the same centre). Check that the mask has `legacySpec`
(written by the migration since MK2.5) and that `_stored_v21_spec` in `render/mask_stack.py`
returned it for that frame. `None` means the stored geometry no longer maps from it (edited mask,
or a different media size at render than at upgrade) and the frame used the best-effort recovery.
Reproduce with `test_mask_legacy_render.py` (add the clip's start/fps to `timings` in
`tests/fixtures/mask-render/legacy-v21.json`, then regenerate with
`vitest -u src/mask-legacy-render-fixture.test.ts` in `packages/timeline-schema`).

## Recurring failure mode: one clip's colours a level or three off the rest

Symptom: on one machine, a variable-frame-rate clip (or a cut-out's matte) is a few levels off in
colour against the monitor while constant-rate clips match; on CI it matches. The cause is two
ffmpeg builds inside one export: MoviePy decodes with `moviepy.config.FFMPEG_BINARY`
(imageio-ffmpeg's bundled build), and anything that called `find_ffmpeg()` got
`FRAMEPILOT_FFMPEG`, then whatever `ffmpeg` is on `PATH` (Homebrew's, on a Mac). Builds convert
YUV to RGB differently (the bundled macOS arm64 7.1 uses libswscale's C tables). Every decode the
export does outside MoviePy - `PtsVideoReader` (VFR), the matte cursor, the matte tier's master
decode, the encoder probe - must call `find_export_ffmpeg()` in `media/ffmpeg.py` (BR2.8).
`FRAMEPILOT_FFMPEG` does not move the export; set MoviePy's `FFMPEG_BINARY` (or imageio's
`IMAGEIO_FFMPEG_EXE`) to change it, which moves every export decode together. Check which binary
ran with `ps -o args` during a render, or `test_media_ffmpeg.py` /
`test_render_pts_reader.py::test_variable_rate_decode_runs_moviepys_ffmpeg_not_path_or_override`.

## Recurring failure mode: a solved colour grade lands short (or long) by a steady fraction

Symptom: `match_color` / `apply_look` produce the right direction but the export measures a
fixed fraction off what the solver promised (#107: "warmer" delivered 70-83% of its +0.10).
Do not fit a constant from float-RGB previews: the ledger's facts are `signalstats` codes of a
LIMITED-range BT.709 file, and a reconstruction through an assumed matrix cannot tell a wrong
matrix from a wrong renderer. Measure the export with the ledger's own graph:

    cd engine/python
    uv run python -m tests.color_response_measure --work <scratch dir> \
        --media <short real clips, 2-3 s each> --json fit.json --raw raw.json
    uv run python -m tests.color_response_measure --refit raw.json   # re-fit, no renders

It exports 25 grade cells per clip at 480p through `export_video` (one at a time, well under
1 GB), measures each with `shot_stats.measure_asset`, and first exports a pure-red probe to name
the encode chain from evidence. Read `temperature_curve_efficiency` first: near 1.0 means the
renderer does what `render/color.py` says and any miss is the solver's model; below 1.0 is
clipping. Media goes into the scratch sandbox; never point `--work` at a real project folder.

Exports (final and preview renders alike) encode **BT.709 limited range, tagged**
(`encoders.BT709_OUTPUT_ARGS`, #154): the probe reads 61.9/103.0/238.8 against BT.709's
63/102/240 (distance 1.5 codes; BT.601 is 23 away). Before 2026-09-29 they were BT.601
limited and untagged (probe 81/90/239), so a raw file from that era is in another chain than
its sources; re-express it as the script does. The leftover ~1-code drift is the DECODE, not
the encode: the bundled imageio ffmpeg 7.1 (the one MoviePy reads with) turns red 63/102/240
into R 253, where Homebrew's 8.1 gives 255. An exact-RGB input (a PNG) encodes to 63/102/240
exactly (`tests/test_render_colour_encoding.py`). If an export's colours look shifted, run
`ffprobe -show_entries stream=color_space,color_range,color_primaries,color_transfer` first:
anything `unknown` means the tags were lost (a `-c:v copy` remux keeps them; a re-encode
without these arguments does not). ffmpeg 7.1 copies the encoder's colour fields from the
frames, so the `-color_*` flags alone leave primaries/transfer unknown; the `setparams`
filter is what sets them.
Black QC and black analysis judge the brightest channel, not luma. BT.709 luma of pure blue
(0,0,255) is 7% (Y=32), under `pix_th=0.10`, so plain `blackdetect` failed an export ending on a
pure-blue card with "ends on black" (navy 0,0,128 too, at Y=24). `blackdetect_argv` now converts
to RGB through the file's own tags (`format=gbrp`; untagged files take BT.601, which is what
pre-#154 exports used), takes max(R, G, B) with two `lighten` blends, and tags that plane
`range=pc` so `pix_th=0.10` cuts at code 25 of 255. Tagged `tv`, blackdetect would cut at
16 + 0.1 * 219 = code 37 instead. Real black, near-black 20/20/20, fades to black and thin
white text on black keep their verdict (`tests/test_black_brightest_channel.py`). The pass
costs about 2x plain `blackdetect` (63 s 1080p export: 1.2-2.1 s before, 2.9-3.3 s after, the
two blends being the difference). Do not downscale to win that back: it changes the verdict
on thin text.

## Recurring failure mode: "applies but doesn't render"

A distinct class of bug from the checklist above — the op **validates and applies** (it
lands in the timeline, survives save/undo), but `compile_timeline`'s clip-kind dispatch loop
(`framepilot_engine/render/compiler.py`) has no branch for that clip kind, or an effect type
is parsed/accepted but never actually applied to the frames. This is silent: the render
"succeeds" and passes validation (duration/streams/black-frame/clipping all look fine), it
just doesn't show the edit. `unsupported_track_types` is the compiler's own audit for the
first half (undispatched clip kinds) — a clip kind should never be missing from both the
render loop *and* that function's `rendered` set.

Two examples fixed 2026-07-10 (see `CHANGELOG.md`): text/title overlays (`add_text_overlay`,
clip kind `text`) were skipped entirely in the dispatch loop; a `lut` color-grade effect
(`apply_color_grade` with `type: "lut"`) was schema-valid and applied to the timeline, but
`_apply_color_grade` only ever read the `color_grade` effect — the LUT parser/applier already
existed in `render/color.py`, nothing called it. Both needed a golden test that renders the
timeline and samples pixels (not just "compile didn't raise") to actually prove the edit
reaches the frame — see `test_compile_burns_in_text_overlay` and
`test_compile_applies_lut_from_sandboxed_cube_file` in
`engine/python/tests/test_render_compiler.py` for the pattern. The LUT fix also sandboxes the
effect's `path` param the same way asset paths are sandboxed (`safety.resolve_within` against
the asset index's `base_dir`) — a LUT file is disk I/O like any other, so it gets the same
traversal guard.

See [writing-tests.md](../guides/writing-tests.md) and
[ci-cd.md](ci-cd.md) (CI renders + validates the fixture project on every PR).

## Recurring failure mode: text spacing differs between the editor and the export

Symptom: tracked text (a `letterSpacing` title or caption) wraps, centres or spaces its words
differently in the export than in the editor, e.g. "THE CLIMB" exported as "THECLIMB" (AL32).

Why: the preview draws CSS `letter-spacing`, which adds the spacing after EVERY character: the
space between words and the last letter of a line included. The export's caption rasterizer
(`render/captions.py`) builds the same box: `_token_width` gives every glyph its spacing, the
last one included, and `_tracked_space_width` is the space plus its spacing, so two words sit
`space + 2 x spacing` apart and a chip ends one spacing past its last letter, as the CSS box
does. The AI layer's title fit (`overlay-fit.ts` `typedTitleWidthsPx`) reads the same box.

Check: `uv run pytest tests/test_text_overlay_typography.py tests/test_title_metrics.py
tests/test_title_fit.py`. Basic layout is asked for explicitly, so a FriBiDi on the machine changes
nothing here (ADR 0210). If the rule changes on either side, change both renderers and the
fit together, then regenerate the fit's reference widths with
`uv run python -m framepilot_engine.render.title_metrics`.

## Hindi, Arabic or Thai letters are separated or out of order in the export

The engine that rendered had no FriBiDi, so Pillow could not shape the text (ADR 0210). Ask it:
`GET /health` answers `"shapesText": false`, and `uv run framepilot check-text-shaping` in
`engine/python` (or the frozen `framepilot-engine check-text-shaping`) fails and says why.

- **Checkout:** `pnpm engine:fribidi`, then restart the engine. It needs a C compiler.
- **Installed app:** `framepilot_engine/native/` should hold the library. If it is missing, the bundle
  was built without `build_fribidi.py`, and the "Frozen engine shapes text" step should have failed.
- **It is there and still not found:** Pillow looks FriBiDi up once, when its font module is first
  imported. Something imported that before `framepilot_engine`.

Boxes instead of letters are another problem: the font does not have the script.

## Recurring failure mode: black bars only while a transition plays

Symptom: a reel of reframed shots (a wide shot zoomed or panned to fill a vertical frame) shows
letterbox bars for the length of a dissolve, luma fade, whip pan or light leak, and nowhere else.
Measure it: rows whose mean luma is under 8 in a small `grab_frame`, sampled every frame across
the ramp (AL40: 219 of 320 rows at the first frame of a 0.6 s luma fade, 0 once it had resolved).

Why: a transition is stamped on butt-joined clips, so the shot on the other side of the cut is
borrowed as an under-layer (`frame_plan.transition_underlays`, built by `compiler._underlay_layer`
and drawn on the monitor from the frame plan's `underlay` layer). An under-layer must be drawn
exactly as its clip draws itself. Anything it drops (keyframes, until AL40) shows only during the
ramp, and only when the incoming picture is not yet opaque, which is why a punch-zoom hid it and a
luma fade did not.

Check: `uv run pytest tests/test_render_transition_underlay_reframe.py tests/test_frame_plan.py`
and `vitest run src/frame-plan.test.ts` (editor-core) plus `src/preview/engine/layer-raster.test.ts`
(web-editor, after rebuilding editor-core). The export, the Python plan, the TS plan and the
monitor's raster step change together: `underlay_clock_offset` / `underlayClipTime` put the
neighbour's keyframes on its own clip clock across the cut.

Speed, opacity keyframes and masks are carried too (#161;
`tests/test_render_transition_underlay_retimed.py`, `tests/test_render_transition_underlay_masked.py`).
A masked shot that shows its whole frame during a ramp is therefore a regression, with these
exceptions to rule out first:

- **A cut-out whose edge sits still while the subject moves.** The transition plays past the matte's
  handle, so the plan holds its nearest frame (`outsideArtifact: 'hold-nearest'`). Expected for a
  matte made before the shot was sped up or the transition lengthened, and the Inspector says so
  under **Remove background**. Running it again covers the transition. Compare the artifact's
  `coverage` with `sourceRangeWithHandles` (editor-core); ADR 0135.
- **A shot cut out by another clip (a track matte) that disappears.** The matte clip ends at the
  same cut, so there is nothing to show the shot through. Expected: the matte is read at the
  project's time, as it is outside a transition.
- **An outline, glow or shadow that drops out for the ramp.** Edge styles are not carried to an
  under-layer.

## Recurring failure mode: "Accessing time t=… seconds, with clip duration=…"

Symptom: an engine 500 from the loudness or audio evidence route (or, on sounds under ~90 ms, the
export) with `OSError: Error in file X.mp3, Accessing time t=1.00-1.00 seconds, with clip
duration=0.500000 seconds`. The file is a short sound effect. The clip may or may not read a
little past it; that is not the cause (AL42, harness run 17).

Why: MoviePy 2.1.2's `FFMPEG_AudioReader.get_frame` splits a request whose in-file samples span
more than half its buffer, and recurses on the in-range MASK instead of the times
(`moviepy/audio/io/readers.py:222-230`), so `True` is read as t = 1.0 s. `AudioFileClip` caps the
buffer at a short file's own length, so a 0.45 s whoosh has a 22051-sample buffer and every
32768-sample loudness block splits. Under 1 s it raises; up to ~1.37 s it silently returns the
samples at 0 s and 1 s. Separately, the reader raises when a composite asks it for a block lying
entirely past the file, which `CompositeAudioClip.is_playing` (inclusive end) does.

Check: every `AudioFileClip` the engine opens must go through
`render/audio_reads.bound_audio_reads` (the compiler's audio assets and processed stems, and
`video_reader.ProbedVideoFileClip`'s sound). A new call site that skips it brings the bug back.
`uv run pytest tests/test_source_past_end.py` covers the reader contract, a loudness window and an
export over a clip that reads a frame past a 0.45 s file, and a video clip one frame past its file
holding its last frame. To reproduce against a real project, call `acquire_temporal_evidence`
with a `loudness` request over the whole programme. Instrumenting the reader's `get_frame` to
print `tt.dtype` shows `bool` on the failing call.

Related, and not a crash any more: a clip whose `sourceEnd` is past its asset plays silence and
holds its last frame for the overrun (`compiler._hold_past_end`). The frame grid keeps new
placements inside the media, and the validator refuses more than a frame past it
(`source_past_media_end`), so an overrun in a project is legacy or hand-edited.

## Recurring failure mode: a cut-out sits a frame off its own background

A dark second edge beside a cut-out, in a still (`get_frame`, a sheet) or at a cut or freeze of the
export, means the picture and the matte came from different source frames. Both are chosen by
`reader.get_frame_number`, so the number is right and the decoder started somewhere else: compare
what `ProbedVideoReader` returns for frame `n` with frame `n` read from the start of the file.

It happened on 59.94 fps footage from ten seconds in. ffmpeg's banner prints the rate at two
decimals, MoviePy restores the exact NTSC rate for 23.98 and 29.97 only, and its seek allows ten
microseconds, so every newly started decoder gave the next frame. Reads that followed on were right
again, which is why the export looked fine except on the first frame of each cut and through a
freeze. `video_reader.exact_rate` restores the rate and the seek now starts a quarter of a frame
early. `uv run pytest tests/test_render_seek_frames.py` numbers every source and matte frame and
compares stills, export and frame plan.

## Recurring failure mode: every export with a loudness preset is ~0.1 s long

`render --loudness …` fails validation with "The export is not the length of the timeline
(actual=37.600s expected=37.500s)" and the output is discarded, and the audio probes at 96 kHz.
`loudnorm` upsamples to 192 kHz internally, emits at that rate, and its output carries a
timestamp gap; the AAC encode caps the rate at 96 kHz and the container keeps the gap. The decoded
samples are the same length, so it is the timestamps, not padding. `build_master_filter` therefore
follows `loudnorm` with `aresample=<export rate>:async=1` (rate probed from the rendered file in
`_apply_master_audio_pass`; `aresample=async=1` alone when the probe cannot say, never a guessed
rate), before the limiter. Reproduce with any source of 3 s or more (`loudnorm` only shows the gap
once its 3 s window fills): `ffmpeg -i in.mp4 -af loudnorm=I=-14 -c:v copy -c:a aac out.mp4`.

Same pass, related: `alimiter` auto-levels by default (`level=true`), which re-gained the output
after `loudnorm` (a -14 LUFS export measured -13.6 with its true-peak headroom spent), and without
`latency=true` its 5 ms lookahead delays the audio against the picture. The limiter is
`alimiter=limit=<ceiling>:level=false:latency=true`; with a loudness preset the ceiling is the
preset's true-peak target (-1.5 dBFS = 0.841395), otherwise 0.95. It is a sample-peak limiter:
the AAC encode can still overshoot the ceiling in true peak (about 0.3 dB on programme material,
0.7 dB on pink noise, the same with no limiter at all).

Same pass, related: the re-encode must carry the preset's audio bitrate (`-b:a 256k` for the
1080p preset). `apply_master_audio` used to pass only `-c:a aac`, so every mastered export shipped
ffmpeg's 128 kbps default (the un-mastered render had 277 kbps), and at 128 kbps the encoder
overshot the ceiling by 1.1 dB on a brick-walled spot (-1.50 dBFS out of the chain, -0.43 dBFS
in the file; -1.54 dBFS at 256 kbps, -0.54 at 192 kbps). Reproduce: render with
`--loudness social --limiter`, then `ffprobe -select_streams a:0 -show_entries stream=bit_rate`
and `ffmpeg -i out.mp4 -af astats=measure_overall=Peak_level -f null -`.
