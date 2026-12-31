---
name: edit-prep
description: Getting a new or unfamiliar project ready to cut — taking stock of the bin, registering media, transcribing speech, mapping long footage, measuring scenes and silence, marking selects and organising a messy bin — doing only the preparation the request needs and none that is already done.
tools: [session_context, get_project_state, list_assets, add_asset, manage_assets, transcribe, map_footage, detect_scenes, analyze_silence, get_frame, add_marker]
---

# Edit prep

What to establish before the first structural cut on raw material. How to pick a shot is `footage-intelligence`; the structure is `story-structure`. Skip all of this on a project that is already prepared.

## Decide

- **Prep serves the request.** When the request names what matters (its shot list, a best-moment review, beat detection), gather exactly that first. Evidence the edit never uses costs time and context for nothing.
- **Each step once.** A transcript that exists is not transcribed again, and an earlier result is recalled, not re-run.
- **Words before pictures.** For anything spoken, get the transcript before hook, clean-up, caption or structure work.
- **Silent footage is looked at, not guessed.** With no speech to read, see every source before cutting.
- **Long footage is mapped, then sampled.** Read closely only the stretches the edit is likely to use.
- **Mark selects sparingly:** the moments that stand out and the problems, with labels someone can act on ("hook: the question", "soft focus"). In spoken material the useful selects are mostly strong openings, strong closings and the plainest statements of the main idea.
- **Organise only a bin that needs it.** A large mixed bin is grouped by editorial role (A-roll, B-roll, music, sound effects, graphics), not by file type.

## Do

- **Take stock.** `session_context` says what earlier sessions settled, `get_project_state` gives fps, resolution, markers and memory, and `list_assets` gives the ids and shapes. A filter that matches nothing is not an empty bin.
- **Transcribe** with an `assetId`, once per file that carries speech; unnamed, its words can replace every other file's transcript. It takes minutes on a long recording and may be billed per minute. The words are in source time; read them as they play with `get_mapped_transcript`.
- **Read the pictures.** `map_footage` for chapters and highlights; `get_frame { sources: [{ assetId }, …] }` to see up to 12 files on one sheet; `detect_scenes` to tell an already-edited file from a single take. For `analyze_silence` with no speech, quiet ambience counts, so judge "is there silence" from the level, not the count. Pass `assetId` to both, or they read the first suitable file.
- **Register media** with `add_asset` only for a file that already exists at a path you were given. Stock arrives through `add_stock` and music through `add_music`.
- **Organise** with `manage_assets` in the same step as a real edit; tidying alone is not what was asked.
- **Mark** with `add_marker` in timeline seconds. A select inside a file that is not placed yet cannot be marked; keep its asset and source time in your plan.

## Check

- You can say what the bin holds, which files carry speech and are transcribed, and which footage you have looked at and which you have not.
- After transcribing, `get_project_state` shows a word count above zero. Zero means no speech or a failed pass; say which, and do not loop the call.
- Nothing checks the transcript's accuracy. Names, numbers and jargon are the usual errors, so tell the editor to read anything that will be quoted on screen.

## Avoid

- Describing what a file shows from its name.
- Folders for four files.
- Treating scene detection as understanding of the story.
- Running an analysis again in the hope of a different answer.
