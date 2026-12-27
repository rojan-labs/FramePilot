# ADR 0214: Colour is measured on screen before it is solved

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** ADR 0175. The shot ledger still feeds the clip rows. It no longer decides whether two
  shots match when either one can be rendered.

## Context

A product ad had one cold shot. Its neighbour, cut from the same file, carried a grade: exposure
-0.08, saturation -0.15, temperature +0.2. `match_color` answered that there was nothing to change,
because the shot "already measures the same as the reference". Both numbers came from the shot ledger,
which measures the imported file. Two clips of one file always measure the same there.

Where no reading existed, the tools refused and sent the model to call `measure_color` once per clip.
A travel film spent 20 calls on that, and every grade it then applied retired the readings.

## Decision

1. **The solved tools measure for themselves.** `match_color`, `normalize_exposure` and `apply_look`
   render every shot they work on, as graded now, before they solve. They use the route that already
   checked where a grade landed, so the aim, the first solve and the correction are on one scale.
2. **The ledger stands in only for an ungraded shot nothing could render**, and the result says so. A
   graded shot nothing could render is left alone and named. "Already measures the same" is said only
   of two rendered pictures.
3. **A solve is always added to the clip's base grade.** It is what is still missing on screen. The
   path that solved from the source and subtracted the clip's other grades is gone.
4. **`measure_color` without a clip reads the whole cut in one call.** The table is a fact, not a
   finding or a gate (ADR 0199). While it still describes the picture, the solved tools use it instead
   of rendering the same shots again.
5. **Skin comes from the same frames.** The `shot_color` reading carries the mean colour and coverage of
   skin-coloured pixels, so the skin cap no longer depends on a separate `measure_color` call.

## Consequences

- `apply_look` is relative to the picture on screen. A second "warmer" goes further; it used to replace
  the first when nothing had been measured in between. The way back is the opposite look, or undo.
  `match_color` and `normalize_exposure` have a target, so repeating them settles.
- A solved call is three renders at most: read, first solve, correction. On the recorded case, with
  real 1080p footage, the whole call took 4.1 s. Brightness landed 0.011 stops off (0.066 before),
  saturation 1.2% off (7.4% before), and the colour cast matched. 4K sources cost two to three times as much a shot.
- Reading 20 shots took 31 to 37 s on a busy M1 Pro, half of them 4K. The same shots one by one took
  42 s and 20 calls.
- Hosts without a render route (the MCP server, the single-shot edit routes) can no longer solve a shot
  that already carries a grade. They used to solve it from footage that did not show the grade.
- Any grade retires the whole-cut reading, because its middle moves with the shot.
