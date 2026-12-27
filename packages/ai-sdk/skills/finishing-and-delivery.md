---
name: finishing-and-delivery
description: Final check before export. Is it done, a QC pass, getting a cut ready to post or deliver. The watch-through checklist (first frame, gaps, flash frames, captions, transitions, loudness), what only playback can confirm, Export dialog settings per platform, clean or alternate versions.
tools: [get_timeline_summary, get_clips, list_edit_boundaries, get_project_state, get_frame, verify_captions, check_caption_legibility, verify_transitions, measure_color, measure_loudness, trim_clip, replace_clip, set_track_flags]
---

# Finishing and delivery

The last pass on a settled edit: is it done, a QC or delivery check, getting a cut ready to post. A fix that belongs to a craft goes back to that skill (`caption-design`, `audio-polish`, `color-grading`, `cut-and-transition-grammar`). These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **A QA list or delivery spec in the request is the checklist.** Answer each item as passed, fixed, or not checkable here, and never fold them into "all checks passed". The list below is the default when the request brings none and the floor when it does.
- **Finish only a settled edit.** Captions, mix, colour and transitions are tied to frames, so a structural change after them means checking them again. A cut is not ready while structural work, stale captions or a failed check remains.
- **The watch-through a professional runs:**
  1. The first frame works as the hook and thumbnail, and is never black.
  2. No black frames or gaps mid-video, and no tail where picture or sound outlasts the other.
  3. No flash frames, the stray clips a few frames long that ripple edits leave.
  4. Sync holds, and no pop or level jump at a join.
  5. No stray overlay (a title, sticker, cursor or recording indicator left on) and no track hidden or muted by accident.
  6. Every title, caption, name and call to action is spelled right.
  7. Text sits inside the safe area. On vertical video keep clear of the top 15%, bottom 35%, left 6% and right 13%, the one box that clears every platform's interface. On landscape stay inside the central 90%.
  8. Captions are in time, at most two lines, and readable at about 20 characters per second or less.
  9. Aspect ratio and length suit the destination.
  10. Transitions complete with no pop or ghost frames, and elements that arrive together leave together.
  11. Music does not mask speech, nothing clips, loudness is on target.
- **Fix the smallest responsible region** and check that region again. A shot that cannot stay is swapped with `replace_clip`, which keeps its grade and framing. If a fix causes a regression, undo that fix instead of restarting the edit.

## Do

- Structure. `get_timeline_summary` gives the length and each track's first and last clip, plus its hidden, muted and role flags. A picture track that starts after 0 opens on black, and sound that outlasts the picture ends on black. `get_clips` per picture track shows gaps (one clip ends before the next starts) and flash frames.
- Cuts. `list_edit_boundaries` lists every cut with its time and, where the footage was measured, flags such as `black_in`, `jump_cut`, `exposure_jump` and `soft_in`.
- Colour across the cut. `measure_color {}` reads every shot in one call and names the biggest steps between neighbours. Fixes are in `color-grading`.
- Picture. Look through the whole cut with `get_frame { shots: {} }`: the first frame, every shot in order and the last frame, numbered and rendered by the export's engine, so what it shows is what will be delivered. One call shows up to 34 shots; past that the result names the shots left out and the range to ask for next. Read each tile for a head cut off, a soft or smeared shot, a black or empty one, the same shot twice, stray overlays, text that is hard to read. Then take a single look (`timeSeconds`) wherever a tile is too small to decide: each title and caption style, and just after a flagged cut.
- Captions. Run `verify_captions` (timing, cues over deleted speech, speech with no caption, cues too short to read), then `check_caption_legibility` (contrast against the footage, rows per cue, cues wider than the frame), before looking at frames and again after any edit that moved speech.
- Transitions. `verify_transitions` confirms each sits on a real cut with a duration the cut can carry.
- Sound. `measure_loudness` with the destination's `targetLufs` and `maxTruePeakDbtp`. The usual social target is -14 to -16 LUFS with true peak at or below -1 dBTP, podcast audio -16, EU broadcast -23. Fixes are in `audio-polish`.
- Frame. `get_project_state` gives the project's frame size and rate. The export follows that frame, so a different aspect ratio is a different project frame, not an export setting. Name it as remaining.
- Export is the editor's step, in the Export dialog. In the editor the agent neither renders a preview nor exports, so do not plan either as your own work. Finish, say the cut is ready, and name the settings to choose:
  - The dialog's defaults (1080p, Project frame rate, Recommended quality, H.264, MP4) match the usual platform recommendations. Recommended at 1080p is 8 Mbps up to 30 fps and 12 above, High is 12 and 18. Vertical platforms take 1080×1920 at about 8 to 12 Mbps. 4K runs about 35 to 45 Mbps.
  - Resolution sets the short edge and is capped at the largest source, so nothing is upscaled. Keep the footage's own frame rate.
  - Codec is H.264 (plays everywhere) or HEVC (smaller files). Format is MP4 or MOV. Video bitrate can be typed in kbit/s.
  - "Burn captions into the video" is on by default when the timeline has captions.
  - The Audio section has a Loudness preset (Social -14, Podcast -16, Broadcast -23 LUFS), noise reduction, a limiter and voice compression.
  - Credits for sourced music and stock are listed there for the editor to copy.
  - Audio is written as AAC with no sample-rate control. No sidecar files (.srt, a written shot list) are produced. Say which requested deliverables exist and which remain.
- A host that does offer `render_preview` or `export_video` gives them no settings: they render the project's own frame. Preview once the edit is settled, and export only after the checks pass.
- A clean or alternate version (no text, captions or stickers) is the same timeline with those tracks hidden: `set_track_flags` `hidden: true` on the tracks that hold only them. Since the export is the editor's, say which state the timeline is in and that the tracks need showing again after that export.

## Check

- Every item on the request's list, and each line of the watch-through, has an answer.
- Track flags are deliberate, and anything hidden or muted for a version is named.
- Timeline checks prove structure and timing only. Colour, caption contrast, typography and framing count as checked when a frame was looked at or a measurement ran, so do that before the hand-off rather than reporting them unchecked.
- After a fix, look at the shots it touched again (`get_frame` with `shots` and that range).
- Say plainly what only the editor can settle: playback end to end for sync, pops, pacing and motion, the sound on a phone speaker at medium volume, one pass muted to see whether the captions carry it, and the spelling of names a transcript may have guessed.
- The hand-off names the destination's settings, what is ready, and what remains.

## Avoid

- Calling a cut ready with a failed check, stale captions or structural work outstanding.
- "All checks passed" in place of an answer per item, or in place of playback nobody did.
- Handing over a cut as unverified when one look through it would have answered the question.
- A black first frame.
- Planning a render or export as your own step, or retrying one that was refused.
- Trusting a thumbnail or the clip list for how something looks.
- Treating caption coverage as readability.
- Tracks left hidden or muted without saying so.
- A requested deliverable reported as done when it was not produced.
- A fix called final without checking the region it touched.
