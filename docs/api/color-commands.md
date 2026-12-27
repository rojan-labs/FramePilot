# Professional color commands

FramePilot separates an editor's color objective from stored effects:

```text
ColorObjective
  → resolveColorObjective
  → correct_shot ColorCommand(s)
  → compileColorCommand
  → validated apply_color_grade patch + inverse patch
```

The controller never selects a shot from prose. The shots are the ids named in `clipIds`, or else
`this`, `these`, or `playhead`, resolved through the revision-bound `EditorInteractionContext`;
stale, missing, ambiguous, audio, and caption targets are rejected before an operation is emitted.

`clipIds` takes ids from `get_clips` and resolves through the target resolver's `explicit`
referent, which ranks above the selection and refuses an id the project does not hold
(`missing_explicit_target`). `match_reference` and `groupShots` take exactly one, the same rule
`these` already obeyed; a matched shot's target evidence must measure the named clip. The tool
used to accept no clip ids — selection state supplied the shots — which holds for a person at the
editor and left an agent run, having no selection, unable to reach reference matching at all
(issue #138; `professional_audio` made the same change for run `6cb12e30`). An ambiguous playhead's
refusal now names `clipIds` as the way to settle it, and an id written into `target` is answered
with the same pointer.

## Primary correction node

Each visual clip has at most one controller-owned primary correction effect with the stable id
`color__<clip-id>__primary`. A correction supplies absolute values for one or more supported axes:

| Axis        | Range |
| ----------- | ----: |
| exposure    | -5..5 |
| contrast    | -1..1 |
| saturation  | -1..3 |
| temperature | -1..1 |
| tint        | -1..1 |
| shadows     | -1..1 |
| highlights  | -1..1 |

Omitted axes retain their current primary-correction values. Reapplying a correction replaces the
same stable effect rather than stacking another correction. Distinct creative LUT or look effects
remain untouched.

`target: these` compiles one command per selected clip. All commands are revision-bound and each
compiler checks clip existence, visual track type, track lock state, effect parameter contracts,
patch validation, application, and exact inversion.

## Evidence-bound reference matching

`professional_color` only applies explicit numeric corrections supported by the editor's direction
or host-acquired evidence. It does not infer exposure, white balance, skin tone, or a “cinematic”
look from filenames or prose.

`measure_color` renders a bounded representative window of one clip and stores its complete
RGB/luma/saturation distribution in the run evidence store. Its returned handle is opaque to the
model. `match_reference` accepts a target and reference handle, then verifies:

- both entries came from `measure_color`;
- both handles are still live in the run evidence store. An applied edit that can change the
  picture (any grade included) retires every `measure_color` entry, because a grade does not bump
  `timeline.revision`. A retired handle is refused `evidence_stale`, naming the tool whose edit
  retired it and the clip to measure again. Only an id the run never issued is `evidence_missing`;
- their `timeline.revision` is still current. This is the timeline's own clock, the one
  `measure_color` stamps, and not the host authority revision `projectRevision` in the tool
  context;
- target evidence names the clip resolved from live editor state;
- all five channels contain means, tonal percentiles, and near-black/near-white ratios;
- no other visible clip/caption overlapped the sampled window.

The controller derives conservative exposure, contrast, saturation, temperature, and tint deltas
from those measurements using the renderer's documented parametric color math. Each axis is capped
to a restrained correction range, then added to the target shot's current primary correction and
clamped to the public parameter contract before the ordinary `correct_shot` compiler validates and
applies it. This is required because the measured timeline composite already includes the current
grade; replacing the grade with a measured delta would regress repeated matching. The model never
supplies the measurements or computed grade values.

The solved tools (`match_color`, `normalize_exposure`, `apply_look`) write the same primary layer by
the same rule: a solve is what the shot is still missing as it is drawn now, so it is added to the
primary and every other grade on the clip stays as it is.

The primary is the clip's **unmasked** grade. When an editor has masked the grade a solve would
write, that grade is a correction and the solve writes `<id>_2` beside it (`primaryGradeId`). It
always draws under the clip's masked corrections, however late it is written
([ADR 0208](../adr/0208-a-base-grade-and-capped-masked-corrections.md)).

### Measured on screen, before and after

The solved tools measure every shot they work on themselves, as it is drawn now, before anything is
solved ([ADR 0214](../adr/0214-colour-is-measured-on-screen-before-it-is-solved.md)). The model is
never sent to call `measure_color` first. The reading is `shot_color` evidence
([temporal evidence](temporal-evidence.md)) in the shot ledger's own units, and carries the shot's
skin-coloured pixels for the skin cap. A `measure_color` reading of the whole cut that the run still
holds is used instead of rendering those shots again.

The shot ledger measures the imported file. It stands in only when nothing could render a shot and
nothing has graded it, and the result says so. A graded shot nothing could render is left alone:
"could not be rendered, so nothing could be measured".

A solve works from a shot's averages, and two things it leaves out depend on the pixels: how much
contrast clipping eats, and what white balance does to saturation. So each grade is rendered before
it is written (`domain-tools/color-check.ts`, #153):

1. Each graded shot is rendered on its own and compared with what it is aimed at: the reference as
   it was read, or the shot before the grade. Crops, masks, captions, overlays and letterbox bars are
   left out of both readings, because they would be measured as if the grade had put them there.
   Masked corrections are left out as well, so the check judges the base grade and does not lift a
   sky somebody darkened. The result says so.
2. A shot that missed is solved once more from the same start, aimed past the target by what the
   render fell short (`correctColorMatch`, `correctExposure`). Every range and the skin cap still
   apply. When a full saturation cut would push the colour cast out of reach, saturation comes down
   only as far as the cast allows.
3. The corrections are rendered, and whichever grade measured nearer is written.

With the reading that is three renders at most, never a loop. `match_color` is corrected on every
axis, `normalize_exposure` on brightness alone, and `apply_look` only on what the look names, so a
"brighter" is not traded for contrast nobody asked for.

The result says where the grades landed, as the furthest shot on each axis: "measured on a render of
6 graded shots: brightness within 3% of the target, contrast within 5%, saturation within 4%, colour
cast matched". Shots well off the target are named with what they missed.

Without a render (no engine, a failed or slow measurement, media whose size nobody measured) the
first solve of an ungraded shot is written and the result says it is not verified. The check never
refuses an edit. The MCP server and the single-shot edit routes have no evidence route, so they
always take this path, and a shot that already carries a grade is left alone there.

Cost on an Apple Silicon laptop: about 0.2 s per rendered shot from 720p sources and 0.7 s from
1080p camera files, at under 100 MB in the engine process. A shot is rendered two or three times,
plus the reference once.

The model-facing schema remains one strict top-level object for provider compatibility. Conditional
validation still enforces the two legal forms: explicit correction requires `adjustments` and no
evidence handles, while reference matching requires two evidence handles, one target shot, and no
model-authored adjustments.

The measurement is explicitly a `timeline_composite`, not a claim about an isolated source frame.
An obstructed composite fails instead of contaminating the match.

## Shot grouping

`groupShots: true` expands the one resolved shot into **every shot cut from the same source
recording** and grades them identically. "Match all of camera B to this" becomes one instruction
instead of forty selections.

The group is derived from the footage, never from how the shots look. A similarity threshold would
regroup the moment a grade lands — the shots it clustered by appearance stop resembling each other
as soon as one is corrected — whereas "same source file" is a fact that stays true and stays
explainable to the person reviewing the edit. Multicam needs no special case: an angle (schema v18)
_is_ one recording, so "camera B's shots" and "clips of B's asset" are the same set, and an
ungrouped project groups exactly as well as a grouped one. A one-off shot groups to itself, which is
the honest answer rather than a refusal.

## Reading the whole cut

`measure_color {}` reads every shot the viewer sees, in order, in one call. The answer is a table:
each shot's brightness (stops), warmth and tint against the middle of the cut, then the biggest
steps between neighbours. Warmth and tint are in hundredths of the ledger's scale, where the subtle
step of "warmer" is 5. A step is printed from a third of a stop, or 5 points, up; the eight biggest
are listed. It is a fact. Nothing fails on it and no finding comes from it (ADR 0199).

A cutaway is its own shot, a buried clip is not in the table, and a blurred fill counts once with
the footage in front of it. The step is taken from the rear picture where layers share the screen.

Cost for 20 two-second shots, half of them 4K HEVC and half 1080p, with no preview copies, on an M1
Pro that was already running another render: 31 to 37 s, about 1 s a 1080p shot and 2.5 s a 4K one.
The same shots measured one by one took 42 s and 20 calls. The time is decoding the source.

## Skin preservation

`preserveSkin: true` on a match holds faces where they are while the rest of the frame moves.

Two things make this real rather than a promise in a prompt. First, presence is **measured**:
`measure_color` now also reports the pixels a documented colour qualifier selects — the classic RGB
skin-tone region, not a CV model — as `skin_red`/`skin_green`/`skin_blue` channels with a coverage
ratio. Below 2% coverage the controller refuses (`skin_absent`) rather than reporting no drift, and
a measurement taken before those channels existed refuses as `skin_unmeasured`. A qualifier selects
skin-_coloured_ pixels, which is not the same as skin; that is why coverage is reported and why low
coverage is a refusal.

Second, the restraint is arithmetic on the renderer's own math. Only temperature and tint are scaled
back — exposure and contrast move a face along the same axis as everything else, which is what
matching a shot _means_ — and they are scaled until skin **warmth**, its red:blue ratio, stays within
8% of where it started. The controller reports the scale it applied as a fact, including when it
applied none.

Warmth rather than hue, because the render-backed fixture said so: a large temperature push rotates
a skin tone's RGB hue by about a degree while moving its red:blue ratio by more than half. Warming a
red-dominant tone mostly changes how far it sits from grey, not which way. A hue tolerance would
have guarded nothing. Because a multiplicative white balance scales both channels by fixed factors,
the admissible push depends only on the tolerance and not on the particular tone — the measurement's
job is to establish that skin is present and how much of the frame it occupies.
