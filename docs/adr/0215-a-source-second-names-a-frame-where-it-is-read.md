# ADR 0215: A source second names a frame where it is read

- **Status:** Accepted
- **Date:** 2026-12-27
- **Extends:** ADR 0146. The project's frame grid is unchanged, and source seconds are still not
  snapped to it.

## Context

A trailer cut from a 24 fps film showed one frame of the wrong shot at a cut. The shot starts on
source frame 9335, which is 388.958333 s. The assistant wrote 388.958, as `detect_scenes` results and
people do, and the export opened on frame 9334. Ten of the film's 31 picture clips had an in-point
0.008 of a frame early. It only shows when the in-point sits on a cut in the footage, which is where
an editor puts it.

The export forgave float noise and nothing more: MoviePy's `int(fps * t + 0.00001)`, a
hundred-thousandth of a frame. The preview copied that rule.

## Decision

1. **The tolerance is on the read.** A source time up to one millisecond before a frame starts means
   that frame. When a frame lasts under two milliseconds, the nearer start wins, so no frame can be
   skipped.
2. **One function decides, in each language.** `source_frame_index` (`render/frame_grid.py`) and
   `sourceFrameIndex` (`frame-grid.ts`), held together by the frame-grid fixture. The export's two
   readers, a cut-out's matte, the stills the assistant looks at and the frame plan the preview draws
   all ask it. Variable-rate footage is matched against its real frame times.
3. **Nothing is rewritten on the way in.** Snapping at the patch boundary would need every source's
   exact rate there, would be wrong for variable-rate footage, and would leave saved projects showing
   the wrong frame.

## Consequences

- Saved projects are corrected when they are next previewed or exported, with no migration.
- A clip whose in-point was a fraction early now starts and ends one frame later. If its out-point
  already ran past a cut in the footage, it shows one more frame of the next shot than before.
- A held frame at the end of a file is taken two milliseconds before the end, not one, so it is still
  the last frame.
- The previous monitor (`VITE_FRAMEPILOT_PREVIEW_COMPOSITOR=legacy`) keeps its own rule, which already
  took the nearest frame for an in-point.
