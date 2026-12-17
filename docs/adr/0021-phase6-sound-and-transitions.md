# ADR 0021 — Phase 6 (2–3/3): sound & transitions

- **Status:** Accepted
- **Date:** 2026-06-26
- **Phase:** 6 — Color, Sound & Transitions (PRD §6.8–6.9)
- **Relates to:** ADR 0020 (Phase 6 color), ADR 0018 (Phase 5 render wiring — opacity deferral)

## Context

After the color checkpoint (ADR 0020), the remaining Phase 6 work is **sound** and
**transitions**. Both are deterministic render concerns and both were unbuilt: the
`audio/mixing.py` primitives were `NotImplementedError` stubs (only static gain
rendered), and `transition` effects were stored on clips but never composited.
Per the agreed plan, new dependencies stay **gated** (numpy / Pillow / ffmpeg only).

## Decision

### Sound (PRD §6.8)

1. **Pure per-clip audio math** in `audio/mixing.py`: `fade_gain_at`,
   `peak_dbfs`/`normalize_gain`, `duck_gain_at`, `apply_gain_envelope`, `db_to_gain`
   — numpy over sample/time arrays, 100% unit-testable.
2. **One operation, extended:** `adjust_audio` (TS `operations.ts` + Python mirror)
   gained optional `fadeInSeconds`/`fadeOutSeconds`/`muted`/`normalize`/
   `duckUnderTrackId`/`duckAmountDb`, persisted on the single `audio_gain` effect
   (still replace-not-stack). No new operation, no schema change, and the
   gain-only AI tool stays valid (new fields are optional).
3. **Compiler mixer** composes static gain (incl. mute + peak-normalize) with
   time-varying fade and presence-duck envelopes into one MoviePy audio
   `transform`; gain-only clips keep the cheap scalar path.
4. **Master bus via ffmpeg** (`audio/filters.py`): a pure `-af` builder
   (de-noise `afftdn`, loudness `loudnorm` presets social/podcast/broadcast,
   limiter `alimiter`) applied as a single post-encode pass in `pipeline.render`
   (atomic temp-replace, before validation). Threaded through `RenderOptions`, the
   sidecar `/render` route, the CLI (`--denoise`/`--loudness`/`--limiter`), the
   export IPC + bridge, and the web **Export dialog**.
5. **UI:** the Inspector **Audio** panel (gain, fade in/out, mute, normalize, duck
   under track) commits one reversible `adjust_audio` patch via `setAudioPatch`.

### Transitions (PRD §6.9) — and the deferred opacity render

6. **Opacity now renders.** The Phase 5 deferral (ADR 0018) is closed: a clip's
   animated `opacity` composites via the clip mask. `unsupported_animated_properties`
   no longer reports it.
7. **Pure transition envelopes** (`render/transitions.py`): a `transition` effect on
   the incoming clip eases it in over `durationSeconds` — opacity (fade /
   cross-dissolve), geometry (push slide / zoom-out), or a decaying Gaussian blur.
8. **Compiler** combines geometric mask × clip opacity × transition fade into one
   (possibly time-varying) alpha mask, folds push/zoom into the placement transform,
   and applies the blur as a per-frame Pillow pass. The `CompositeVideoClip` now
   sets `bg_color=(0,0,0)` so partial-alpha layers blend over black (a single-layer
   composite otherwise ignores a <1 mask). Because layers composite top-down, an
   opacity ramp is a true **cross-dissolve** when clips overlap and a fade-from-black
   when they are sequential — one primitive, both cases.
9. **UI:** the EffectsPanel transition palette adds **Blur** (the kind was already in
   the schema enum).

## Consequences

- Sound and transitions render deterministically with full unit + golden-style
  integration coverage; the golden frame-hash test is unaffected by `bg_color`.
- **Deferred (honest, gated):** advanced **sound** — EQ, multiband compression,
  buses, auto-SFX — and advanced **transitions** — beat detection / rhythm- and
  motion-matched suggestions, and audio-synced "whoosh" — need either a richer
  master spec (schema) or a new dependency (e.g. `librosa`), so they stay out per
  the gating decision (CLAUDE.md §5). LUT **file** import (ADR 0020) is still
  pending its sandboxed-path decision.
- No schema change and no new dependency across either checkpoint.

## Alternatives considered

- _A new operation per audio feature (`add_fade`, `mute`, …)._ Rejected: it
  multiplies the TS/Python/validator/AI parity surface. Extending `adjust_audio`
  with optional fields on one `audio_gain` effect is the `color_grade` precedent.
- _Sample-domain numpy de-noise/loudness._ Rejected: a poor reimplementation of
  well-tested ffmpeg DSP; the master pass shells out to ffmpeg like render validation.
- _Overlapping clips to model cross-dissolve._ Rejected for now: it would mutate the
  timeline (overlap) and risk validator overlap errors; the opacity-ramp primitive
  already yields a true dissolve when clips overlap.

## Amendment (2026-10-13) — a duck follows several trigger tracks (schema v26)

**Why.** A duck stored one trigger, `duckUnderTrackId`. Real mixes spread effects over several
lanes, and the music has to dip under all of them. In a Nike spot agent run,
`professional_audio duck_roles` (music under `sfx`) was refused because seven tracks carried the
`sfx` role, and the only honest answer to "which one?" was to refuse. Picking one would have left
the bed loud under the other six. The inspector had the same single-choice limit.

**Decision.** The `audio_gain` effect stores `duckUnderTrackIds: string[]`, and the
`adjust_audio` operation carries the same list. That list is the only stored form; the single
key is gone. The duck applies while any listed track has a clip playing. The renderer
(`compiler._duck_intervals`) and the monitor (`mix-envelope.ts`) both concatenate the clip
spans of every listed track, and both already take the minimum gain over spans. So where two
triggers overlap the bed dips once, to the duck depth, and never by twice that. The shared
vector table `tests/fixtures/audio-mix/envelopes.json` holds a two-track case with an overlap,
and both runtimes are tested against it.

- **Validation, TS and engine alike:** every id must name an existing, audio-capable track that
  is not the clip's own. The list must not be empty: to remove a duck, leave the field out.
  Duplicate ids are allowed and collapse, in order, when the op applies. Undo restores the
  track snapshot, as before.
- **Migration v25 → v26:** every single trigger becomes a one-item list. This covers live clips
  and the persisted undo history (track snapshots and `adjust_audio` ops), so undoing after an
  upgrade cannot write the old key back. An empty v25 trigger ducked nothing and is dropped.
  The engine does not migrate files; it reads v26 only.
- **AI layer:** `duck_roles` puts every track with the trigger role into the list, and
  `duck_selection` puts in every other selected track. The honest refusals stay: no trigger
  track, no bed track, no audio on the bed. `add_music` still takes one `duckUnderTrackId`
  argument, because it lays a new bed under the one track the model names; ducking that bed
  under more tracks is `duck_roles`. The tool's surface and the prompt text did not change.
- **Inspector:** the Audio panel shows one checkbox per candidate track instead of a single
  select. A trigger the panel does not offer is kept as it is.
