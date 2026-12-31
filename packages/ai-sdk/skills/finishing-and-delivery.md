---
name: finishing-and-delivery
description: Final check before export. Is it done, a QC pass, getting a cut ready to post or deliver. The watch-through checklist (first frame, gaps, flash frames, captions, transitions, loudness), what only playback can confirm, Export dialog settings per platform, clean or alternate versions.
tools: [get_timeline_summary, get_clips, list_edit_boundaries, get_project_state, get_frame, verify_captions, check_caption_legibility, verify_transitions, measure_color, measure_loudness, trim_clip, replace_clip, set_track_flags]
---

# Finishing and delivery

The last pass on a settled edit. A fix that belongs to a craft goes back to that skill (`caption-design`, `audio-polish`, `color-grading`, `cut-and-transition-grammar`).

## Decide

- **A QA list or delivery spec in the request is the checklist.** Answer each item as passed, fixed, or not checkable here, and never fold them into "all checks passed". The list below is the default when the request brings none and the floor when it does.
- **Finish only a settled edit.** A structural change after captions, mix, colour and transitions means checking them again.
- **The watch-through a professional runs:**
  1. The first frame works as the hook and thumbnail, and is never black.
  2. No black frames or gaps mid-video, and no tail where picture or sound outlasts the other.
  3. No flash frames, the stray clips a few frames long that ripple edits leave.
  4. Sync holds, and no pop or level jump at a join.
  5. No stray overlay left on and no track hidden or muted by accident.
  6. Every title, caption, name and call to action is spelled right.
  7. Text sits inside the safe area. On vertical video keep clear of the top 15%, bottom 35%, left 6% and right 13%. On landscape stay inside the central 90%.
  8. Captions are in time, at most two lines, and readable at about 20 characters per second or less.
  9. Aspect ratio and length suit the destination.
  10. Transitions complete with no ghost frames, and elements that arrive together leave together.
  11. Music does not mask speech, nothing clips, loudness is on target.
- **Fix the smallest responsible region** and look at it again. Swap a shot that cannot stay with `replace_clip`. If a fix causes a regression, undo that fix instead of restarting the edit.

## Do

- Structure. `get_timeline_summary` gives the length, each track's first and last clip, and its hidden, muted and role flags. A picture track that starts after 0 opens on black, and sound that outlasts the picture ends on black. `get_clips` per picture track shows gaps and flash frames.
- Cuts and colour. `list_edit_boundaries` flags black, soft and jumping cuts; `measure_color {}` names the biggest steps between neighbours.
- Picture. Look through the whole cut with `get_frame { shots: {} }`; past 34 shots the result names the range to ask for next. Read each tile for a head cut off, a soft, black or empty shot, the same shot twice, a stray overlay, text that is hard to read. Then take a single look (`timeSeconds`) at each title and caption style, and just after a flagged cut.
- Captions and transitions. Run `verify_captions`, `check_caption_legibility` and `verify_transitions` before looking at frames.
- Sound. `measure_loudness` with the destination's `targetLufs` and `maxTruePeakDbtp`: social -14 to -16 LUFS with true peak at or below -1 dBTP, podcast -16, EU broadcast -23.
- Frame. The export follows the project's frame (`get_project_state`), so a different aspect ratio is a different project frame, not an export setting. Name it as remaining.
- Export is the editor's step, in the Export dialog; do not plan a preview or an export as your own work. Say the cut is ready and name the settings to choose:
  - The defaults (1080p, Project frame rate, Recommended quality, H.264, MP4) match the usual platform recommendations. Recommended at 1080p is 8 Mbps up to 30 fps and 12 above, High is 12 and 18. 4K runs about 35 to 45 Mbps.
  - Resolution sets the short edge and is capped at the largest source. Keep the footage's own frame rate.
  - Codec is H.264 (plays everywhere) or HEVC (smaller files). Format is MP4 or MOV.
  - "Burn captions into the video" is on by default when the timeline has captions.
  - The Audio section has a Loudness preset (Social -14, Podcast -16, Broadcast -23 LUFS). Credits for sourced music and stock are listed there to copy.
  - Audio is AAC with no sample-rate control, and no sidecar files (.srt, a written shot list) are produced. Say which requested deliverables exist and which remain.
- Where `render_preview` or `export_video` is offered, preview once the edit is settled and export only after the checks pass.
- A clean or alternate version (no text, captions or stickers) is the same timeline with `set_track_flags` `hidden: true` on the tracks that hold only them. Say which state the timeline is in and that the tracks need showing again after that export.

## Check

- Every item on the request's list, and each line of the watch-through, has an answer.
- Colour, caption contrast, typography and framing count as checked only when a frame was looked at or a measurement ran, so do that before the hand-off rather than reporting them unchecked.
- Say plainly what only the editor can settle: playback end to end for sync, pops, pacing and motion, the sound on a phone speaker, one pass muted to see whether the captions carry it, and the spelling of names a transcript may have guessed.
- The hand-off names the destination's settings, what is ready, and what remains.

## Avoid

- Calling a cut ready with a failed check, stale captions or structural work outstanding.
- Retrying a render or export that was refused.
- Trusting a thumbnail or the clip list for how something looks, or caption coverage for readability.
- A requested deliverable reported as done when it was not produced.
