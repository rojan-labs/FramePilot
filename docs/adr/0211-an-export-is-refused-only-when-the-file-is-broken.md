# ADR 0211 — An export is refused only when the file is broken

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** PRD §9.4 and the export-gate reading in `perceptual-thresholds.ts`. PRD invariant 4
  (every render is checked automatically) stands.

## Context

A 62.5 s travel film ended on a 1.5 s fade to black. The export rendered to 97%, failed with "The
export ends on black (black_tail=0.267s)", and the finished 64 MB file was deleted. Fading to black
is the most common ending there is.

Render validation treated two questions as one:

- **Is this file broken?** Missing, empty, unreadable, cut short, or the wrong streams, duration,
  size or frame rate. Nobody wants that file.
- **Does the content look intended?** Black, silence, clipping, a shape off the frame. Only the
  editor knows, and they can tell by playing the file. Deleting it takes that choice away.

The allowance for an authored ending was also wrong: it began where opacity reached 0, while the
last frames of a fade are already below the black detector's level.

## Decision

1. **Integrity checks fail the render and discard the file.** `complete` joins them: an MP4/MOV must
   hold all the data its boxes declare. Exports put their index first, so a file cut in half still
   probed at full length and passed.
2. **Content checks can only warn** (`CheckStatus.WARN`). The job completes and the file stays. The
   check's `detail` is the sentence the editor reads, so the export dialog, the CLI and MCP clients
   all show the same words. If ffmpeg cannot finish a content measurement, that is a warning too.
3. **The edit's own ending is not reported.** `render/authored_tail.py` walks the frame plan back
   from the last picture and counts the whole fade or transition out, plus the black after it, or
   black under a text overlay or shape. Sound uses the gain the compiler applies. Both read the
   functions the export draws with, so there is no second evaluator.
4. **Picture that simply stops is reported**, including when the music runs on and the video stream
   ends early with no black frames to detect. Black after picture with nothing drawn on it used to
   be excused.

## Consequences

- An export that is black throughout, silent at the end or clipping now completes with a note.
  Automation that needs the old strictness reads `validation.checks` for `warn`.
- `framepilot validate-render` exits 0 on warnings and 1 on a broken file.
- The agent's own review already excused keyframed fades. It now excuses a layer's transition out
  as well.
