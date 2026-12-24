# ADR 0208 — A clip's colour is one base grade and up to four masked corrections

- **Status:** Accepted
- **Date:** 2026-12-25
- **Amends:** [ADR 0020](./0020-phase6-color-grading.md) (one grade per clip, from the Inspector)
  and [ADR 0178](./0178-mask-stack-replaces-mask-effects.md) (a mask can limit an effect)
- **Issue:** #159

## Context

Balancing a shot and then darkening its sky and lifting a face is ordinary colour work. The issue
says a clip draws one grade, so a masked darken on a graded clip is refused. That was true once. It
has not been since October 2026: both renderers draw every `color_grade` on a clip, a mask limits
the grade it names, and the assistant stacks a masked darken beside the clip's own look.

What was missing was the meaning of that stack. Five things followed from its absence:

1. Grades drew in the order they were written. Writing a grade puts it last on the clip, so solving
   the base again drew it **on top of** the corrections, in the preview and in the export.
2. Deleting the mask of a "darken the sky" left the darkening, now over the whole shot.
3. The Inspector showed the clip's first grade, masked or not, and always wrote its own id. On a
   shot the assistant had balanced, moving a slider added a second whole-shot grade.
4. If an editor masked the solved grade itself, the next solve wrote inside the mask.
5. Nothing told the assistant which grade was which, and its masking playbook said the tool refuses.

## Decision

**A clip's colour is one unmasked base grade, then an ordered list of at most four masked
corrections.** No node graph, and no schema change.

- **Storage.** A correction is a `color_grade` effect that some mask on the clip targets. The two
  existing lists already say everything, and undo, split, trim, clip copies and transition
  under-layers already carry both. A new field would be a second place to say it.
- **Order.** The base first, then the corrections from the bottom of the mask list up. New masks go
  on top, so corrections draw in the order they were made, and dragging masks reorders them. A mask
  that is switched off keeps its place. The rule is `gradesInDrawOrder` (`clip-grades.ts`) and
  `picture_effects` (`render/frame_plan.py`), held together by the frame-plan vectors.
- **Older projects** with several unmasked grades keep them: together they are the base, in the
  order they always drew.
- **Cap.** Four, enforced where masks are made (`compileMaskCommand`, so the hand tools and the
  assistant meet one rule, and the assistant is told before a pack job is spent). The renderers
  draw whatever a project holds.
- **Solvers read and write the base only.** A solved grade never takes the id of a masked one.
  `measure_color` still reads the shot as it exports, corrections included, because that is what an
  editor sees. The check that lands a grade (#153) renders the shot and its reference **without**
  corrections, so a sky that is still dark is not read as a miss and brightened away, and the result
  says they were left out.
- **Removing.** `remove_clip_effect` takes a picture effect and the masks that limit it, in one
  step. Deleting a correction's last mask compiles to it when the shot has another grade. When it
  is the shot's only grade, the Mask tab gives it back to the whole shot, because "Add mask" on
  your own grade and then deleting that mask should return to where you started. The assistant's
  `delete_mask` always removes both: it made the mask and its effect in one step.

## Cost

Export, one correction on one frame, M1 Pro under load, median of five:

|                                      | 1080p | 4K     |
| ------------------------------------ | ----- | ------ |
| Base grade (lookup table, #288)      | 6 ms  | 24 ms  |
| Correction over the top half, before | 51 ms | 178 ms |
| Correction over the top half, now    | 23 ms | 96 ms  |
| Correction on a face, before         | 44 ms | 171 ms |
| Correction on a face, now            | 4 ms  | 20 ms  |

"Now" is `masked_pixels`: a grade reads one pixel at a time, so it runs only on the box the mask
covers, to the same bytes. A blur reads its neighbours and still runs on the whole frame. An
inverted mask (a spotlight) covers nearly the whole frame and costs the "before" figure. Four of
those are about 0.2 s a frame at 1080p, which is where the cap comes from: a sky, a face or two and
one more, not a general stack. A clip without corrections costs what it did.

On the monitor a correction is two more passes over the picture (grade, mix) and one coverage
texture, which is kept while the mask does not move. **The GPU time of those passes has not been
measured**: it needs a real browser.

## Why not a node graph

Nothing asked for needs branches, layer mixers or keyed serial nodes. A graph would need its own
editor, its own evaluation in two renderers and a language for the assistant to describe it in. A
short list is enough for the finished edit, and it is the list the Mask tab already shows. If a real
request needs a correction to read another's output through a different mask, the order already
gives it that.

## Consequences

- A project whose base grade was written after a masked one looks different: the base now draws
  under it. That is the fix.
- LUT and blur still draw after every grade, one of each per clip.
- Presets of masks do not carry the grade a mask limits; copying masks between clips does.
- Not included: a correction that is a LUT, matching a masked region to another shot
  (`grade_match_to` stays refused), and saving corrections as a preset.
