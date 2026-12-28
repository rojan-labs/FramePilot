# Performance Budgets

> Phase 8 deliverable (plan/PLAN.md — "Performance budgets (preview latency, render
> throughput)"). These are the targets FramePilot holds itself to, how each is
> measured, and how regressions are caught. Budgets are **per the reference machine**
> (Apple M-series / equivalent x86, SSD, ffmpeg present) unless noted; CI runners are
> slower, so CI thresholds are the listed ceilings ×2.

## Why budgets

The product promise is a _responsive_ editor and a _deterministic, validated_ render.
A budget turns "feels fast" into a number we can defend and regress-test. We separate
two domains that fail differently:

- **Preview / interaction latency** — UI responsiveness. Owned by `apps/web-editor`.
- **Render throughput** — batch work in the Python engine. Owned by `engine/python`.

The render-vs-preview rule (AGENTS.md) means these never share a code path: preview is
HTML/canvas, render is MoviePy/FFmpeg.

## Interaction latency budgets (web-editor)

| Action                                              | Budget (p95) | Why                                          |
| --------------------------------------------------- | ------------ | -------------------------------------------- |
| Keystroke / pointer → patch applied → store updated | **< 16 ms**  | one frame at 60 fps; edits must feel instant |
| Timeline re-render after a committed patch          | **< 16 ms**  | dragging/trimming must track the cursor      |
| Playhead scrub → program-monitor frame update       | **< 33 ms**  | ≤ 2 frames; scrubbing stays legible          |
| AI proposal diff render (mock provider)             | **< 100 ms** | review UX feels immediate                    |
| Project open → editable (cold, demo project)        | **< 1 s**    | startup snappiness                           |

Mask editing on the program monitor has its own instrument for the first row, because the gesture
runs beside a live re-composite of the frame: the monitor records `commit` (pointer event →
paintable overlay), `pointerToPaint` and `composite` separately
(`components/preview/mask-tool-telemetry.ts`). The 16 ms budget is asserted on `commit`, in
`MaskCanvasTools.perf.test.tsx` and in `tests/e2e/specs/mask-tools.spec.ts`, for a 200-vertex path
on 4K media. Measured numbers, and why the live raster had to stop running synchronously with the
move, are in `plan/background-removal-ai/MK4-BUDGETS.md`.

Every edit is a pure, synchronous `validate → apply → record` over an immutable
timeline (`@framepilot/editor-core`), so interaction cost is dominated by React render,
not by the patch engine. The patch engine itself is O(clips) per operation (no nested
scans) — the structural guarantee behind the 16 ms budget.

### Layout reads

A canvas painter never asks the page for its own size. It takes it from `observeCanvasBox`
(`editor/canvasBox.ts`). Setting one canvas's backing size invalidates layout, so a painter that
reads `offsetWidth` afterwards costs a full layout per clip. Measured 2026-12-24 over 20 zoom
steps on a 3,150 clip project: 2,486 layouts and 3,673 style recalculations before, 80 and 106
after. Guard: `ClipWaveform.range.test.tsx`.

### Re-render scoping budgets (the 60 fps invariant)

Playback advances the playhead ~60×/s and ruler-scrub moves it per pointer sample, so
the amount of React work **per seek** is the real driver of playback/scrub smoothness.
The rule (plan Phase 12.1):

| Invariant                                                                                | Enforced by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A pure seek re-renders only the tiny nodes that show the live playhead                   | Playhead lives in a dedicated clock store (`editor/playhead-clock.ts`); only `PlayheadMarker`/`PlayheadScrubber`/`RulerBar` and the WebCodecs transport/caption live layer subscribe (`usePlayhead`). The imperative canvas owner never re-renders per frame. `Editor.tsx` memoises **every** non-live component on a key excluding `playhead` — panels, **Toolbar, and TimelineView**. **Guard: `components/Editor.perf.test.tsx`** asserts MediaBin/Toasts/Toolbar/TimelineView don't re-render on a seek while the timecode does |
| The heavy timeline lane tree is not rebuilt on a seek                                    | TimelineView itself doesn't re-render on a seek (above); its `trackLanes` memo also excludes `playhead`; `ticks`/`duration` memoised                                                                                                                                                                                                                                                                                                                                                                                                |
| The overview minimap is not rebuilt on a seek                                            | `React.memo(TimelineMinimap)` + memoised geometry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A zoom/pinch burst commits at most one store update per frame                            | rAF-batched wheel handler in `TimelineView`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A clip drag rebuilds lanes at most ~once per frame, and re-renders only the dragged clip | leading-edge rAF throttle on the drag ghost + `React.memo(TimelineClip)` (non-dragged clips bail)                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Components that MUST update on a seek (program monitor, toolbar timecode, timeline
playhead/ruler, inspector, transcript, caption highlight) are intentionally left in the
per-seek render path — their individual cost is small; the win is keeping the expensive,
playhead-independent subtrees out of it. When adding a panel, prefer keeping it
playhead-free and memoising it; if it needs the live position in a handler only, read it
via `useEditor().getPlayhead()` (stable) rather than `state.playhead` (a render dep).

### Elements per clip (the big-project invariant)

Anything that draws the WHOLE sequence (the overview strip, the monitor's cut ticks) draws it as
one shape, never one element per clip. An element with its own `transform` or `opacity` is a
separate entry in Chromium's paint layer list, and the browser works through that list on every
frame, wherever on screen the change was. The clip lanes may use an element per clip because they
are windowed to what is visible.

Measured 2026-12-24 in Chrome with GPU on an M1 Pro, 3,150 clips (an hour with captions), when the
overview stopped using a `<span>` per clip:

| Interaction                 | Before   | After    |
| --------------------------- | -------- | -------- |
| Browser layering per frame  | 130 ms   | 2-3 ms   |
| Select a clip (long tasks)  | 303 ms   | 58 ms    |
| Drag a clip, 30 moves       | 3,501 ms | 588 ms   |
| Scroll, 30 wheel events     | 7,727 ms | 1,733 ms |
| Zoom, 20 wheel events       | 11.5 s   | 1.9 s    |
| Frames drawn in 3 s of play | 27       | 193      |

Guard: `TimelineMinimap.perf.test.tsx` asserts the element count does not depend on the clip count.

## Render throughput budgets (engine)

| Metric                                 | Budget              | Why                                        |
| -------------------------------------- | ------------------- | ------------------------------------------ |
| Preview render (540p, ≤ 60 s timeline) | **≥ 1× realtime**   | preview must not feel slower than watching |
| Final export (1080p 9:16, ≤ 60 s)      | **≥ 0.3× realtime** | a 60 s Reel exports in ≲ 3.5 min           |
| Render validation pass (per output)    | **< 5 s**           | the auto-validation tax stays small        |
| Timeline compile (Timeline → MoviePy)  | **< 250 ms**        | compile is pure math, not IO               |
| Shape raster, 1080p / 4K (per shape)   | **≤ 15 / 50 ms**    | the monitor fetches it on every restyle    |

The shape raster (`render/shape_raster.py`, ADR 0190) is budgeted on its slowest shape, not its
typical one: see [Elements budgets](#elements-budgets) for the measurements
and the guard.

Renders run in a resumable background queue with timeout + cancellation
(`render/queue.py`), so a slow render never blocks the UI and a runaway render is
killed at the timeout rather than counting against throughput forever.

## WebCodecs preview compositor (default)

WebCodecs is the default for **bounded proxy-backed** picture media. Unproxied
video—including feature-length originals that exceed the synchronous proxy
limit—uses Chromium's streaming media-element preview instead of materializing
the whole source in renderer memory (ADR 0094).

The WebCodecs engine (ADR 0052) decodes proxy media itself and
composites on one `<canvas>`, so its budgets are decode/present latencies rather
than element-swap timings:

| Metric                                | Budget / evidence                            | Why                                                                |
| ------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| In-flight decoded `VideoFrame`s       | **≤ 24** (`RING_CAPACITY`)                   | frames are GPU-backed; frame-count is the cap                      |
| A/V sync drift                        | **≤ 1 frame** (33.3 ms); P0 measured 33.3 ms | audio-master clock; video slaved to it                             |
| Cold seek-to-frame (dev evidence)     | p95 1.8–2.5 ms                               | min-spec gate (≤ 100 ms p95) still needs the target device         |
| Leaked frames                         | **0** (`framesCreated === framesClosed`)     | an unclosed frame deadlocks the decoder silently                   |
| Wrong-segment / blank playback frames | **0** (P5–P7 + canvas-pixel sampler)         | never flash a stale clip or black frame at a cut                   |
| Live playhead direction               | **monotonic while playing** (P7)             | mixed silent/audible clips must not jump or reverse                |
| Playhead physical-pixel alignment     | **0 fractional physical positions** (P7)     | a 1px line must not shimmer between device pixels                  |
| Per-frame React canvas-owner renders  | **0**                                        | compositor painting stays imperative and isolated                  |
| Redundant source-frame draws          | **< 50% of display ticks** for 30 fps P7     | reuse resident pixels on 60/120 Hz displays; repaint for animation |
| Production canvas backing             | **`willReadFrequently: false`** (P7)         | retain Chromium's GPU-backed presentation path                     |
| Segment lookup                        | **O(log clips)**                             | playback cost must not grow linearly with movie cut count          |
| Caption/effect lookup per frame       | **current 5 s bucket only**                  | thousands of later cues/layers must add no per-frame scan          |
| Paused timeline/effect rAF loops      | **0 continuous loops**                       | an idle editor must not consume display-rate CPU                   |

The structural guards live in `selectors.test.ts` (unproxied two-hour media
chooses streaming), `temporal-index.test.ts` (7,200 cues remain locally bounded),
and `PreviewEffectOverlay.test.tsx` (paused effects schedule one frame only).

These are gated by the dedicated `preview-spike` Playwright project (real Chrome),
not the default suite. The P7 guard uses a portable mixed-audio fixture and
samples what Chrome actually paints; decode bookkeeping alone is insufficient.

## Caption and live-agent interaction budgets

Caption editing and the agent activity stream must keep work proportional to the visible
interaction, not to the length of the movie or conversation (ADR 0095):

| Invariant                               | Budget / evidence                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Mounted caption cue rows                | **< 50 for 7,200 cues**; the cue list is virtualized with a small overscan window                                              |
| Same-project host/agent commits         | **0 full Editor remounts**; validated project slices reconcile into the existing editor store                                  |
| Streaming conversation commits          | **≤ 20 Hz**; events remain lossless and are delivered in one store update per batch                                            |
| Markdown parses for partial stream text | **0**; growing assistant/reasoning text stays plain until the event settles                                                    |
| Historical event-row renders            | Memoized rows bail out when their event and callbacks are unchanged                                                            |
| Durable WAL reads during one live run   | **1 initial read**; validated events append against the in-memory run index in O(1)                                            |
| Undo-history bytes in an AI request     | **0**; Electron retains the host-owned recovery history while live editable slices cross IPC                                   |
| Durable WAL size                        | **≤ 64 MiB**; oversized legacy state is quarantined before JSON parsing                                                        |
| Continuous caption-style edits          | **1 durable patch per gesture**; pointer-frequency values remain local until release/blur                                      |
| Active-caption preview lookup           | **O(cues near the frame)** through the temporal index, never a full cue-lane scan per frame                                    |
| Restart-surviving undo payload          | **≤ 100 newest contiguous steps and ≈4 MiB**; the live session keeps its complete undo stack                                   |
| Event logs resident in the sidebar      | **≤ `MAX_LOADED_CONVERSATIONS` (3)**; hydrate reads metadata only, logs load on open and idle ones are evicted (flushed first) |
| Payload serialization per row render    | **0**; a row's copy text — `JSON.stringify` of the tool result included — is built on click, not on render                     |

The two entries above are the sidebar's **heap** budget rather than a latency one, and
they exist because the failure mode is different in kind: a slow frame is felt and
recovered from, while retained bytes accumulate silently across a session until the tab
is out of memory. Both holders were unbounded in the length of the _session_ rather than
of what is on screen — every past conversation's full transcript read at editor open, and
a fresh multi-megabyte string per row per streamed frame batch. Anything added to this
panel should be checked against the same question: does it retain in proportion to what
is displayed, or to everything that has ever happened?

The structural guards live in `CaptionEditor.test.tsx` (7,200-cue mount bound),
`useConversations.test.tsx` (metadata-only hydrate, resident-log cap, and the
never-write-a-stub-over-a-real-record safety property), `EventNode.test.tsx` (payload
serialized only when the clipboard asks),
`App.test.tsx` (same-project sync preserves the active workspace), `frameBatcher.test.ts`
(50 ms batching), `EventNode.test.tsx` (deferred Markdown formatting), and the desktop
run-coordinator suite (one disk read across a 120-event stream plus pre-parse quarantine),
`history.test.ts` (contiguous count/byte bounds), and the caption styling regression
(many slider changes produce one patch on release).

## Scale budgets (end-to-end audit, 2026-08-08)

The budgets above bound work against what is _on screen_. These bound it against what
crosses a _boundary_ — process, disk, or the JS heap — because that is where the
remaining costs scaled with the project rather than the interaction. The failure shape is
always one of four: bytes crossing a boundary where a path would do, a whole-project scan
after a one-track change, durability work at token frequency, or display/pointer-frequency
work that still reads project size.

| Invariant                                  | Budget / evidence                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Renderer/main heap per media import        | **O(`MEDIA_IMPORT_CHUNK_BYTES`)**, not O(file); a multi-GB source is copied in bounded, offset-validated slices                       |
| Timeline scanned per validated operation   | **Only the operation's footprint** — `postValidationScope` names the touched tracks and which of overlap/transition/speed still apply |
| Snap-target work per pointer sample        | **0 rebuilds**; edges are cached on timeline identity and searched, not re-sorted and linearly scanned                                |
| Roll-gesture junction sorts                | **1 per track identity** for the whole gesture                                                                                        |
| DOM preview React commits during playback  | **≤ project fps**, independent of display refresh (120/144 Hz cannot multiply a 30 fps project)                                       |
| Bytes per routine authoritative commit     | **O(patch)**, not O(project); the renderer reconstructs the snapshot from its own cache, falling back to a full fetch                 |
| Full-file decodes per audio source         | **≤ 1**; concurrent consumers share one in-flight promise, and oversized browser fallbacks are refused rather than decoded            |
| fsyncs per streamed AI event               | **0**; the WAL descriptor stays open and checkpoints at recovery boundaries (plan/gate, patch decision, terminal, quit)               |
| Operation-array copies per grouped AI step | **0**; a run keeps compact per-commit entries and collapses **once**, at serialization                                                |
| Temporal-index references per long span    | **O(1)**, not one per 5s bucket; long spans are tiered into a separate structure                                                      |
| Change-detection cost per preview update   | **O(entries)** via semantic identity tokens; no `JSON.stringify` over EDL/effect/overlay payloads on the hot path                     |
| Durable replay lookup                      | **O(log n)/O(1)** by sequence offset, not a filter over the whole event array                                                         |
| Canonical serializations per project write | **1**; the bytes written to disk are the bytes fingerprinted                                                                          |
| Provider SDKs loaded when one is selected  | **1** (OpenRouter/NVIDIA deliberately share the OpenAI-compatible client)                                                             |

Structural guards: `import.test.ts` (bounded ordered chunks), `validation-scope.test.ts` +
`validator.test.ts` (footprint scoping with unchanged strictness), `snap-performance.test.ts`
(cached edges, junction reuse), `PreviewPlayer.frame-cadence.test.tsx` (one snapshot per
project frame while the raw clock ticks at display rate), `authoritative-patch.test.ts` +
`project-command-service.transport.test.ts` (delta transport and its full-snapshot fallback),
`useWaveformPeaks.test.ts` (in-flight dedupe and the size ceiling),
`run-store.performance.test.ts` (no fsync per append; checkpoint before snapshot; sequence
paging), `history.group-performance.test.ts` (compact live entries, collapse-once semantics),
`temporal-index.test.ts` (long-span tiering), `semantic-signature.test.ts` (signature size
independent of keyframe/text payload), and `langchain-providers.lazy.test.ts` (one chunk per
provider).

> **Note on the live/persisted history split.** Live history deliberately keeps one entry
> per commit and collapses groups only when producing restart history. Undo/redo still
> treats a contiguous run as one user action, and the persisted schema is unchanged — so
> the user-visible contract is identical, and only the allocation profile moved.

## Agent-run heap budgets (2026-08-15)

The budgets above bound work against what is on screen or what crosses a boundary.
These bound it against **the length of a run**, because that is the axis a long AI
session grows along, and every entry below was unbounded on it. The failure shape is
one of three: work started per turn with nothing limiting how much runs at once, a
ceiling expressed as a _count_ where the cost is _bytes_, or a value rebuilt at
display rate because its cache key changes at display rate.

| Invariant                                       | Budget / evidence                                                                                                                                                                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Perceptual reviews in flight                    | **≤ 1** (`FRAMEPILOT_MAX_REVIEW_CONCURRENCY`); a review whose region a later turn rewrote is never started, and one running is aborted                                                                                            |
| Frame size review measures at                   | **≤ `REVIEW_MAX_DIMENSION`** (960 long edge), never the project's resolution: 273ms → 38ms per frame and 781 MB → 176 MB peak on an 8-clip 2160x3840 sequence                                                                     |
| Source decode resolution, review and frame grab | **≤ the frame it is composited into** (`compile_timeline(max_decode_dimension=)` → ffmpeg `-s`); export alone still decodes camera masters                                                                                        |
| Compositions compiling or decoding at once      | **2** process-wide (`HEAVY_BUILD_GATE`); a build and a frame read (`composition_cache.read_frame`) each take a slot, so N concurrent agent calls never run N decoders (AL33)                                                      |
| Readers a grab or scope opens                   | **the clips that can be on screen** in its window (`picture_window`), track mattes (AL33) and blend modes (AL38) included; a blend falls back only at an instant where the export holds a frame (`compiler.window_answers`)       |
| Opens, probes and decoder starts per source     | **1 open, 1 probe per file version per process, 0 decoder starts until a frame is read**, capped from its first frame (`render/video_reader.py`, AL38: two opens and two uncapped first-frame decodes per reader before)          |
| Frames rendered while compiling a composite     | **0** source decodes, transition, grade or effect-layer passes, export and windows alike; a size is learned when read (`render/lazy_frames.py`, AL38: a scope's compile 5.9 → 1.1 s, the 60 s reel's export compile 33.3 → 5.4 s) |
| Timeout of a call to an engine-serialised route | **its own work** plus at most one foreign batch: the executor sends its `/review/temporal-evidence` calls one at a time and starts each clock when sent (`ENGINE_SERIAL_ROUTES`)                                                  |
| Frames a review batch holds resident            | **comparison frames only**, capped by `MAX_RESIDENT_FRAME_BYTES` (512 MiB) — a byte budget, because 400 frames is 2.5 GB at 540p and ~80 GB at UHD                                                                                |
| Decoder output width in review                  | **`uint8`**, never promoted; consumers divide by 255.0 into float64 transiently                                                                                                                                                   |
| Concurrent `/review/temporal-evidence` batches  | **1** process-wide, for every caller including the MCP server                                                                                                                                                                     |
| Sound readings of one project                   | **1** sound-only compile for mix, roles, voices and splices (`sound_of_tracks`). 48 s edit, 45 sounding clips: mix 41 → 7.5 s, each role after it 0.5 s (`test_sound_only_compile.py`)                                            |
| ffmpeg readers after a compile that raises      | **0**; `compile_timeline` closes what it opened before re-raising (measured: 12 live children → 0)                                                                                                                                |
| Undo-stack folds per committed edit             | **0**; the history panel folds to the one cursor position it is asked about, never to all of them                                                                                                                                 |
| Review-card builds per edit                     | **1**; a card is a pure function of an immutable `EditResult` identity, so it is `WeakMap`-cached rather than rebuilt per frame batch                                                                                             |
| Decoded `VideoFrame`s leaked per run            | **0** on every path — range rejection, superseded seek, and client dispose all close what they collected                                                                                                                          |

Structural guards: `review-findings.test.ts` (concurrency ceiling, supersession skip,
queued-review drain, cancellation is not a reviewer failure), `test_temporal_evidence.py`
(`_FramePlan` retention, `uint8` cache, comparison byte budget, review frame size, the
largest legal batch fitting the resident budget), `test_render_compiler.py`
(`TestDecodeBudget`: the budget reaches the decoder, never upscales, and opens the source once
without decoding), `test_render_video_reader.py` (MoviePy's pixels for every first-read order;
one probe, one reader and one capped decoder start per grab; the export uncapped),
`test_render_lazy_frames.py` (MoviePy's sizes; the export and window compiles decode nothing and
run no transition, grade or effect-layer pass), `test_render_frame_grab.py` (composite sized to the request, named presets
composited as authored), `test_composition_cache.py` (one build at a time across distinct
keys; a queued caller reuses what it waited for), `test_render_picture_window.py` (a matted
shot's frame equals the whole timeline's; a grab or scope of it opens only its shot; a blended
frame equals the whole timeline's at every instant the window answers, and the grab falls back
where the export holds a frame; every decode holds a slot its own thread took, never more than
two at once), `sidecar-executor.test.ts`
(serialised-route calls complete inside a budget their siblings' queue would have blown), `test_render_resources.py` (live-child
count after failed compiles), `HistoryPanel.perf.test.tsx` (commit cost against a no-panel
baseline, flat as the stack grows), `ai.review-card.test.ts` (card identity reuse), and
`worker-client.test.ts` (frames closed on reject/dispose, not closed when handed on). Each
of the leak guards fails against the code it replaced.

**Counts that are legitimately counts.** `RING_CAPACITY = 24` (decode-ahead
`VideoFrame`s) and `MAX_DECODED_BITMAPS = 256` (thumbnail bitmaps) are item ceilings, and
the rule above says an item ceiling is not a memory bound. They are sound anyway, for a
reason worth writing down rather than re-deriving: the resolution feeding them is bounded
upstream. `WebCodecsPreviewPlayer` mounts only when every video source has a proxy, and
proxies are 540p (`media/derive.py`), so 24 frames is tens of megabytes and cannot become
gigabytes the way 400 review frames could. If preview ever decodes masters, both become
byte budgets on the same day.

> **The question to ask of anything added to an agent run.** The panel budget above asks
> whether a holder retains in proportion to what is displayed. These ask two more: does
> this start work per turn without a limit on how much runs at once, and is its ceiling
> expressed in the unit that actually costs — bytes, not items? A frame count is not a
> memory bound, and "it is detached so it does not block" is not a statement about cost.

## Visual retrieval budgets (engine — Media Intelligence, MI7.1)

The visual index/search path (`brain/vector_store.py`, `brain/visual_search.py`) has
its own budgets, guarded by `engine/python/tests/test_visual_perf.py`:

| Metric                                                    | Budget                 | Status                                  |
| --------------------------------------------------------- | ---------------------- | --------------------------------------- |
| `VisualVectorStore.search` p95 @ 50k vectors (sqlite-vec) | **< 100 ms**           | **met** (~64 ms, 2026-07-18) — see note |
| Index-write throughput (`upsert`: durable + `vec0` index) | **≥ 500 rows/s** floor | met (~2–4k rows/s reference)            |

**How measured.** A seeded synthetic corpus (deterministic; `EMBEDDING_DIM = 1024`, a
representative CLIP-class width — the production dim is captured at runtime from the
`nvidia/llama-nemotron-embed-vl-1b-v2` response and is never hardcoded) is built on the
real sqlite-vec backend; search p95 is taken over many warmed iterations. Throughput
times only `VisualVectorStore.upsert` (durable BLOB write + `vec0` index maintenance) so
the number reflects our engine code — **it deliberately excludes ffmpeg keyframe
extraction and the NVIDIA embedding-API latency** (third-party costs we do not
regress-gate).

**Gate / non-flakiness.** The tight `< 100 ms @ 50k` assertion is opt-in behind the
`FRAMEPILOT_PERF=1` env gate; the default `pnpm engine:test` run builds a small corpus,
**measures + logs** the numbers, and asserts only a generous regression ceiling (catches
an algorithmic blow-up without failing on runner jitter). Run the real budget on the
reference desktop:
`FRAMEPILOT_PERF=1 uv run pytest engine/python/tests/test_visual_perf.py -s`. When the
`vec0` extension will not load, the KNN budget is _skipped_, never failed.

> **Met (reference M-series, 2026-07-18): search p95 @ 50k is ~64 ms (was ~1–3 s).**
> The prior cost was two _per-search_ O(n) materializations, not the vec0 KNN itself
> (isolated: raw KNN p95 ~52 ms, `_MAP_TABLE` full scan ~64 ms, `_span_meta()` 50k-row
> Pydantic rebuild ~259 ms). The fix resolves span metadata and rowid→key for **only the
> top-k hit rowids** via indexed point lookups (`_rowid_keys` over `_MAP_TABLE`'s integer
> PK; `_span_meta_for` over `visual_spans`' composite PK via a row-value `IN`), turning
> two O(n) passes into O(k) (k ≤ 50) on the unfiltered hot path. What remains is the raw
> KNN (~52 ms), so the strict gate now passes with no schema/index change. The filtered
> (`assetIds`/`timeRange`) path still fetches all ranked candidates before filtering to
> avoid starving the result below k — that path is O(n) by construction and unchanged.
> Regression guard: `test_vec_path_resolves_metadata_only_for_top_k` pins that the
> lookups see at most k keys/rowids, so a revert to full materialization fails a test.

**Indexing on real media (desktop, still open).** The throughput floor above bounds only
the deterministic write path. The plan MI7.1 promise of throughput _on minutes-long
camera files_ (ffmpeg decode + NVIDIA embed end-to-end) can only be verified on the
desktop and is **not** covered by the hermetic unit guard.

## Layer compositor on the Scale row (PX5, 2026-09-18)

The N-layer compositor (`preview/engine/layer-compositor.ts`) is budgeted on one worst-case
timeline, the **Scale row**: 3 minutes, 4K, 4 picture layers + text + a 4K matte, generated by
`pnpm px5:fixture` (never committed). Full numbers, method and the honest limits:
[`plan/background-removal-ai/PX5-BUDGETS.md`](../../plan/background-removal-ai/PX5-BUDGETS.md).

| Budget                                                               | Covers                                                                                                                         | Measured (M1 Pro, Chrome, Metal)                                                                                                                                             | Status                      |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Playback **≤ 1% dropped frames** at the monitor's default resolution | 4 layers + text on 540p proxies (the desktop path); also with an animated 200-vertex path, and with a key + full finesse chain | 0–0.17% (0–1 of ~600 frames)                                                                                                                                                 | holds                       |
| same, **with a 4K matte**                                            | the whole row, the matte's monitor tier present (PX5.3)                                                                        | 99.8% dropped before PX5.3; **0.17%** (1 of 601) after, in each of 5 runs                                                                                                    | holds (PX5.3)               |
| **Seek-to-present ≤ 100 ms p95**                                     | 24 fixed seeks across the timeline                                                                                             | 36–56 ms without the matte; with it 617 ms before PX5.3, **50–53 ms** after                                                                                                  | holds                       |
| **Memory bounded by the decoder pool**                               | live decoders, picture cache, GL pools                                                                                         | decoders ≤ 6; cache 401–407 MB (676 → 434–440 MB with the matte); GL pools 51–199 MB, flat                                                                                   | bounded                     |
| **Export with masks + 4K matte ≤ 1.5× without** (P13)                | `export_video` at 4K, 120–180-frame window                                                                                     | 1.98× → 1.49× / 1.56× CI (PX5.2) → **1.32–1.45×** on CI after PX5.4's exact cuts (CPU 1.20–1.26×); **full 3-minute row 1.32× wall / 1.31× CPU** (PX5.11, CI run 35369857493) | holds on the whole row (CI) |

**How it is measured.** The engine records its own numbers (`preview-telemetry.ts`, read through
`LayerPreviewEngine.debugTelemetry()`): frame interval, composite, seek-to-present, mask raster,
key stack and decode rings; a dropped-frame ledger that _counts_ the project frame index due on
each tick against the last one presented; and peaks for the picture cache, the GL pools and the
live decoders. `tests/e2e/specs/preview-scale-perf.spec.ts` plays and seeks the row through the
real transport and reads only that.

**How it is enforced.**

- Every run: the dropped-frame ledger and the decoder pool's cap are unit-tested
  (`preview-telemetry.test.ts`, `decoder-pool.test.ts`); the export optimisations are pinned to the
  dense definitions' bytes and to allocation bounds (`test_matte_decontaminate_exact.py`,
  `test_matte_clean_levels_exact.py`, `test_mask_stack_tail_exact.py`).
- CI `preview-perf` job (`FRAMEPILOT_RUN_PERF=1`): the spec gates on **invariants** — decoders
  within the pool, cache within its budget plus what decode-ahead pins, GL pools flat on a steady
  timeline, no layer removed under load. The runner has no GPU, so its timings are logged to the
  job summary and never gated.
- Real hardware: `python3 tests/e2e/scripts/px5-local-run.py scale-plain/proxy --budgets` asserts
  the 1% and 100 ms budgets, one variant at a time under a memory watchdog.

**PX5.3: a 4K matte plays.** It did not: its alpha and decontamination were float64 CPU work on
the main thread (452 ms per composite) and its FFV1 frames decoded single-threaded in TypeScript
in the picture decoders' own worker (101 ms per frame). No budget was lowered and no gate
widened; what changed, each step measured on the row:

- the matte chain runs as GPU passes into the stack's float accumulator, quantised once (composite
  452 → 11 ms for one full-resolution frame; 0.7 ms p50 submission during playback);
- mattes decode on their own worker pool, frame-parallel, one frame per worker at a time, nearest
  wanted first, frames the playhead passed dropped while waiting (picture decode stops waiting
  behind mattes);
- FFV1 runs and rows are copied in blocks (4K matte 32 → 17 ms, 4K foreground 72 → 37 ms, byte-exact);
- a Cues-indexed file is opened from its Cues alone (5 ms and 0.6 MB instead of the whole file);
- the matte's **monitor tier** (`render/matte_tier.py`: the export's decontamination planes at the
  decoded size, 16-bit, lossless container) replaces the 4K foreground wherever it fits.

Without the tier (masters only) the row holds the seek budget (90.6 ms p95) but drops 8.4% of
frames, so the dropped-frame verdict depends on the tier. Since PX5.9 the desktop app makes it:
`POST /mattes/monitor-tier` (maintainer-approved, ADR 0181) runs in the background after each
committed artifact; on the Scale row it took 638 s for 5,400 4K frames (118 ms a frame) and wrote
pixels identical to the fixture's tier (`PX5-BUDGETS.md`, "PX5.9").
Numbers, per-step attribution and limits: `PX5-BUDGETS.md`, "PX5.3".

An animated 200-vertex path costs 16 ms p95 of main-thread time per frame on the desktop path and
drops no frames; on an unproxied 1280×720 raster it would cost 38 ms and would.

**PX5.3 guards.** The Scale-row spec fails on any WebGL error the driver reports (a pass that sets
uniforms on the wrong program still "presents"; the key's alpha stack drew that way from MK6.1
until PX5.3); the PX4 oracle's matte rows judge the GPU pass and, since the generator writes
tiers at the export's decode size, the tier path (`sample.mattes` records which one each sample
drew); unit tests pin the pass order and tap tables (`matte-pass.test.ts`), the pool's scheduling
(`matte-decode-pool.test.ts`), the tier's validation and fall-back (`matte-source.test.ts`), the
CPU twin of the tier path against the masters (`matte-edges.test.ts`), texture recycling
(`gl-resources.test.ts`), and the tier's resample value-for-value against the engine's
(`test_matte_tier.py`).

**PX5.8: a soft matte no longer decodes its 4K alpha.** For a matte whose source-resolution chain
is the identity (the default soft edge: no edge shift, feather, expansion, finesse or `sharp`),
the tier also carries `alpha.mkv`, the export's resample of the alpha to the decoded size, and
the monitor reads it instead of the 4K samples: 3.6 ms per frame to decode against 19.6-20.1 ms
(`matte-decode.perf.test.ts`). On `scale-soft/proxy` (the row with that matte), seven interleaved
pairs on a loaded machine (load 10-22), medians: full-resolution composite 11.7 -> 8.6 ms p50,
picture decode window 94 -> 60 ms p50, matte decode latency 24.2 -> 20.4 ms p50, seek p50 42 ->
33 ms, cache peak 420 -> 407 MB, GL pools 182 -> 169 MB; dropped frames median 2 of ~602 on both
sides (both had load outliers), seek p95 unchanged within noise. A `sharp` matte, or any edge control, keeps
the 4K samples: its controls act before the resample. `PX5_TIER_ALPHA=0` withholds only the
plane, which is how the "before" was run on the same fixture.

**PX5.7: the "one run in ten" hang was the dev server, not the engine.** Playwright's `webServer`
is Vite's dev server, which watches the worktree. An edit anywhere in the editor's import graph
during a run (another agent working in the same worktree, an editor autosave) hot-replaced
`WebCodecsPreviewPlayer` or reloaded the page, rebuilding the engine under a running step: the
run then measured a playback that never started (`expectedFrames: 0`) or waited on a replaced
decode worker until the test timed out. Reproduced on demand by touching one source file
mid-run. So:

- `px5-local-run.py` starts the dev server itself with `FRAMEPILOT_VITE_NO_WATCH=1` (no watcher,
  no hot reload) and refuses to run while anything else serves port 5173;
- the spec fails the moment the editor's code is replaced (`[vite] hot updated`, a reload),
  naming it, instead of timing out;
- every step is guarded: 25 s before the test's timeout it writes `results/<variant>.hang.json`
  with the engine's open stages (`StageTracker`: each decode window, a seek's mattes and texts,
  `play.audio`, the pool-stats read), the decode worker's own report of every source's call
  (`queued` / `fetch` / `feed` / `await-output` / `flush` / `copy-planes`, decoder state, queue
  size, copies in flight) and the last messages each way, and fails naming the stuck step. The
  engine also logs any stage open for 10 s (`preview stage stuck`) in a real session.

**PX5.4: the export's matte pass, exact and cheaper.** At source size `decontaminate` is a
selection (where the band weight is 1 the formula is the `uint8` foreground exactly, where it is 0
the picture), so the band's pixels are copied by index instead of mixed in float; clean levels,
edge shift, the stack's `combine` and its one quantisation write into one working array instead of
allocating two to four 4K float planes each. Every change is compared bit for bit with the
definition it replaces. Interleaved on a real 4K frame: the matte pass 249 → 120 ms p50. The
export ratio on CI's 4 s window: 1.56× → 1.32–1.45× (three runs; the runner's plain arm moves
~7%). The full 3-minute row did not fit the local memory watchdog while other jobs ran; PX5.11
measured it on a CI runner instead, in the dispatch-only `preview-perf-full.yml` workflow (330-minute
timeout, fixture generated in the job): 3,386 s plain, 4,476 s with the matte, **1.32× wall and
1.31× CPU** over 5,400 4K frames (`PX5-BUDGETS.md`, "PX5.11"). Dispatch it with
`gh workflow run preview-perf-full.yml --ref <branch>`; it takes about 2 h 15 min.

**PX5.5: one composite per project frame, at the export's instant.** The export composites
`t = k / fps` and reads each layer's source frame there, so a 60 fps source in a 30 fps project
contributes every other frame. Playback used the audio clock's continuous time: it showed the frames
in between, and on a 60 Hz display composited (and rastered an animated mask for) every project
frame twice, because the layers' local times differed between the two ticks. The playback tick now
plans, presents and decodes ahead at `projectFrameTime(t) = floor(t · fps + 1e-6) / fps`
(`preview/clock/project-frame.ts`, shared with the dropped-frame ledger); seeks keep their exact
time. On `scale-path/proxy`: composites per presented frame 1.50–1.70 → 1.00, and the display's tick
interval p50 20.6–21.6 → 17.1–18.8 ms, because the tick between two composites is now free. Guard:
the Scale spec's invariant `composites ≤ ⌈1.1 · presented⌉ + render-scale steps` (it fails the
reverted code). Evidence the monitor now shows the export's frames: `project-frame.test.ts` and
`test_export_frame_grid.py`.

## Elements budgets

The Elements tab and its layers (plan/elements [02 §9](../../plan/elements/02-UX-SPEC.md) and
[05 §7](../../plan/elements/05-RENDER-AND-PREVIEW.md)): the panel must stay instant with 1,595
stickers in it, a click must land its clip at once, and 20 element layers must not make the
monitor or the export noticeably slower. The guards below were added after the release-gate budget
review (2026-09-26), which found the export ratio unmeasured, click → clip unguarded, no 4K shape
raster case, and a 1080p raster ceiling of 60 ms for a 15 ms budget.

The budgets hold on the reference machine (an M-series Mac). CI measures what a shared runner can
measure: a timing whose headroom there is not yet known is **logged and gated at the budget ×2**,
and its gate moves to the budget once the logged numbers show at least 2× headroom. What a runner
cannot judge (a real display, a GPU, real camera footage) is a human release step, listed last.

| Budget (reference machine)                                                       | Covers                                                                                                                                | Guard, and what it gates                                                                                                                                                                                                                      | Evidence                                                                                                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open Stickers (warm) → first tiles painted **≤ 100 ms**                          | switching back to the Stickers sub-tab, to two frames after the first tile's image has decoded                                        | `elements-e2e-budgets.spec.ts` (`elements-e2e` job): median of 5 warm opens ≤ 100 ms; fewer than 200 tiles drawn                                                                                                                              | CI 28.3 ms median when it stopped at the tile element (before the decode counted)                                                                 |
| Search keystroke → grid updated **≤ 16 ms** (1,595 stickers)                     | the search itself, `searchStickers` over the whole catalogue                                                                          | `StickersBrowser.perf.test.tsx` (`node-quality`, uninstrumented): p95 ≤ 16 ms                                                                                                                                                                 | holds                                                                                                                                             |
| same, in the browser                                                             | one `input` event → the frame after the grid shows the result, over the whole library (a packaged set of all 1,344 packaged stickers) | `elements-e2e-budgets.spec.ts`: median over ~20 keystrokes (four words typed a key at a time, each cleared) ≤ 32 ms (×2); p95 and max logged                                                                                                  | new: logged first                                                                                                                                 |
| Scroll the full sticker grid: **no dropped frames at 60 Hz** on an M-series Mac  | the virtualised grid and the packaged tiles it asks main for                                                                          | `elements-e2e-budgets.spec.ts`: half a view per frame, top to bottom: fewer than 200 tiles and never none at every frame; the last sticker drawn; every thumbnail request ≤ 96 ids (main refuses more). Frame intervals and long tasks logged | 60 Hz: human release step                                                                                                                         |
| Click a sticker → clip on the timeline **≤ 300 ms** (desktop: file copy + patch) | main copying the file into the project, then one patch; five different stickers, so every add copies                                  | `elements-e2e-budgets.spec.ts`: median of 5 ≤ 600 ms (×2); each timed click checked to have copied, not deduped                                                                                                                               | new: logged first; the harness's page binding is slower than Electron's IPC, so this reads high                                                   |
| Click a shape → clip on the timeline **≤ 50 ms**                                 | one patch and the redraw; five different shape tiles                                                                                  | `elements-e2e-budgets.spec.ts`: median of 5 ≤ 100 ms (×2)                                                                                                                                                                                     | new: logged first                                                                                                                                 |
| Monitor, 4K footage + 20 element layers: **≤ 1% dropped, seek ≤ 100 ms p95**     | the PX5 `scale-elements` row: 20 stickers over the 4K row, five outlined, five turning                                                | `preview-scale-perf.spec.ts` (`preview-perf` job): invariants only (every layer drawn, one composite per frame, caches bounded, GL pools flat); timings logged — the runner has no GPU                                                        | budget: run D                                                                                                                                     |
| Shape raster **≤ 15 ms at 1080p, ≤ 50 ms at 4K**                                 | `render/shape_raster.py` at the budget's size, a box 60% × 30% of the frame height                                                    | `test_shape_raster.py`: median CPU time of 20, coverage paused, ≤ 30 / 100 ms (×2) for the budgeted highlight box, the slowest shape in the catalogue (the “NEW” burst label) and the heaviest stroke (the grape icon)                        | M1 Pro: burst label 3.8 / 13.7 ms; grape 3.0 / 8.7 ms (was 14.2 / 36–41, and 44.8 / 100.4 on CI); the budgeted box 2.1 / 8.7 ms (was 4.4 / 19–20) |
| Export with 20 element layers **≤ 1.3×** the same timeline without               | `scale-elements` against `scale-plain`, 4K, the real `export_video` path                                                              | `px5_export_ratio.py` in the `preview-perf` job, 4-second window: **logged in the job summary, not gated**. Whole row on demand: `gh workflow run preview-perf-full.yml -f variant=scale-elements`. Per frame: `test_element_layer_export.py` | CI full row: **1.165×** (1.092× CPU, run 36259741558), within budget; it was 1.613× (run 36250136566) before the fixes below. Real footage: run D |
| Animated sticker decode **≤ 150 ms** first frame                                 | EL10                                                                                                                                  | none: EL10 has not shipped, and the budget is not claimed                                                                                                                                                                                     | —                                                                                                                                                 |

**How the raster's worst case was found.** Every preset and all 1,703 icons were timed at the
budget's size at 1080p and 4K (the minimum of three runs, then the slowest re-timed as a median of
20). The review had named the highlight box; the slowest was the grape icon, about 3× the box,
because its ~40 circles flatten to ~740 stroke joints and Pillow's `ImageDraw.line(joint="curve")`
drew each as a pieslice plus two patch lines, from Python: 14.2 / 36–41 ms here, 44.8 / 100.4 ms on
the CI runner, where the 4K ceiling failed. Three changes took it to 3.0 / 8.7 ms. Each round join
is now the whole disc the pieslice was cut from (one ellipse call), which also fills the hairline
cracks those pieslices left through wide curved strokes: no pixel moved outside a stroke, none lost
more than 2 of its 16 supersamples, and every larger change is a crack filled. The composite looks
each pixel up in a table of every coverage combination of one or two coloured parts instead of
blending it in floating point, and a many-piece fill or a dashed or dotted stroke draws its pieces
into one mask instead of one each; both are byte-identical. The slowest shape is now the “NEW”
burst label (3.8 / 13.7 ms), whose time is its label drawn as text at the supersampled size; the
grape icon stays in the guard as the heaviest stroke. The heaviest style a user can reach at that
size is a badge given a stroke as well (fill, stroke and label), which still blends its three parts
directly: about 8 / 30 ms, inside the budget, and the next lever if a heavier shape arrives. The
guard times CPU rather than wall time because the raster is single-threaded (the two agree within
0.2 ms on a quiet machine) while CI runs the suite on three workers, and pauses coverage because the
tracer alone added a quarter to the grape icon's time. Re-run the scan when the catalogue or the
rasteriser changes, and pin whatever is slowest.

**Why the export ratio is logged, not gated.** Export is CPU-only, so the runner's ratio is real
evidence, but a 4-second window reads high: an export's fixed costs (opening every reader and every
sticker, starting the encoder) weigh more against 4 seconds of frames. The matte's ratio is
1.32–1.45× on CI's windows against 1.32× on the whole row (PX5.11). One plain export is the
baseline for both comparisons, each held to its own budget (the matte keeps P13's 1.5×).

**What 20 element layers cost an export, and what was removed.** The dispatch-only full row
(`preview-perf-full.yml`, run 36250136566, a 4-vCPU `ubuntu-latest`, 5,400 4K frames, libx264
medium) exported `scale-plain` in 2,717 s wall / 4,687 s CPU and `scale-elements` in 4,382 s /
6,339 s: **1.613× wall** (1.352× CPU) against the 1.3× budget. The elements added ≈ 308 ms wall and
≈ 306 ms CPU a frame, so their work ran serially on the frame path, not beside the encoder; 1.3× on
that runner needs ≈ 150 ms or less. Timed on the M1 Pro (the row's 20 lanes and its title over a 4K
still, median CPU of 15 frames), they cost 235–244 ms a frame, spent on three wastes. MoviePy's
`compose_on` blended each transparent layer over a frame-sized canvas: a 4K `Image.new` and an
`alpha_composite` over 8.3 M pixels to place a 400 px sticker (≈ 5 ms a layer). Each keyframed still
was LANCZOS-resized again every frame, picture and mask (≈ 3.5 ms a sticker). Each outline was
redrawn from unchanged inputs (≈ 4.4 ms). All three are gone and no pixel moved:
`render/bounded_composite.py` blends a layer over only the pixels it covers (Pillow's
`alpha_composite` copies the destination wherever the source alpha is 0, so the rest of the frame
never changed), and `render/still_resize.py` and `_apply_edge_styles` reuse their last result while
its inputs are equal element for element. Those entries share one process-wide budget of 256 MiB
(`render/reuse_budget.py`: least recently used dropped first, none over 64 MiB, a dropped one simply
recomputed), of which the row holds 30.5 MiB, so a Ken Burns slideshow of 24 animated 12 MP photos
peaks at 1.19 GB of heap instead of the 1.90 GB an entry per photo held (about 3.7 GB instead of
7.3 GB at 100 photos). `test_element_layer_export.py` compares each with the definition it replaces,
bit for bit, on the row and on the cases it lacks (off the frame's edges, a scale keyframe, a fade,
an opaque still), and holds the result with operation counts (no resize or outline after a still's
first frame, no frame-sized blend) and a timed ratio: the new path against the old one, frames
alternated on the same runner, 0.35 on an M1 Pro and gated at 0.5 (an absolute ceiling of twice the
Mac's time failed on CI with nothing changed; the runner is about three times slower here). The
element work is now **66–69 ms a frame** (−72%): a static or outlined sticker 1.3–1.4 ms, a turning
one 9.3 ms, 7.7 ms of it Pillow's bicubic rotation of its picture and alpha, which changes every
frame and is the next lever. Scaled to the runner that projected ≈ 1.17× on the full row; the
re-measured row (run 36259741558, same runner class, 5,400 4K frames) exported in 1,988 s plain and
2,316 s with the 20 layers: **1.165× wall, 1.092× CPU**, within the 1.3× budget. The elements now
add ≈ 61 ms a frame there, from ≈ 308 ms. (The plain arm's title is composited the bounded way too,
about 5 ms of its frame, which is why the plain arm is faster than in the first run.)

**Human release steps** (run D, plan/elements 09; what no CI runner can judge):

- the monitor budget on an M-series Mac: `pnpm px5:fixture`, then
  `python3 tests/e2e/scripts/px5-local-run.py scale-elements/proxy --budgets` (≤ 1% dropped,
  seek-to-present p95 ≤ 100 ms), recording peak GPU memory and composite p95;
- the 60 Hz scroll: scroll the whole sticker grid on a real display in the desktop app, watching
  for stutter, with the packaged set installed;
- the timings above on the M-series Mac itself, where the budgets are set;
- the export ratio on real footage: a 3-minute 4K camera timeline with 20 stickers, exported with
  them and with their layers hidden (with them ≤ 1.3×).

## How they're measured

- **Interaction:** `performance.now()` around the store's `commit` path and React
  Profiler in dev. A coarse regression guard lives with the editor-core benchmarks
  (apply N=10k sequential patches well under a generous ceiling) so a catastrophic
  O(n²) regression fails CI without making the suite flaky on timing.
- **Render:** the engine's render job records wall-clock per state
  (`preparing_assets → rendering_frames → encoding → validating_output`); divide the
  timeline duration by encode wall-clock for the realtime multiple. The golden-media
  fixture render (`tests/test_render_golden.py`) is the deterministic sample.

## Enforcement & monitoring

- **CI (hard):** the editor-core test suite + the structural complexity guard.
- **CI (hard):** every `*.perf.test.tsx` in the web editor, matched by name. They count renders,
  derivations and mounted elements on long projects. The default test run skips them, so run them
  with `FRAMEPILOT_RUN_PERF=1 pnpm --filter @framepilot/web-editor exec vitest run .perf.test.tsx`.
- **CI (informational):** render fixture timing is logged in the `python-engine` job;
  a large swing is reviewed, not auto-failed (runner variance is high).
- **Local:** `pnpm --filter @framepilot/editor-core test` for the interaction guard;
  `cd engine/python && uv run pytest tests/test_render_golden.py -q` for a render timing
  sample.
- **Release:** the [v1.0.0 release checklist](release-checklist-v1.md) includes a
  manual budget spot-check on the reference machine.

## Out of scope (tracked in Phase 9)

Continuous perf dashboards, real-device telemetry of interaction latency (would build on
the opt-in local telemetry), and GPU-accelerated preview are post-v1.
