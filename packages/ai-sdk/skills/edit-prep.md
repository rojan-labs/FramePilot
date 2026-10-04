---
name: edit-prep
description: Getting a new or unfamiliar project ready to cut — taking stock of the bin, registering media, transcribing speech, mapping long footage, measuring scenes and silence, marking selects and organising a messy bin — doing only the preparation the request needs and none that is already done.
tools: [session_context, get_project_state, list_assets, add_asset, manage_assets, transcribe, map_footage, detect_scenes, analyze_silence, get_frame, add_marker]
---

# Edit prep

What to establish before the first structural cut on raw or unfamiliar material: what is in the bin, what was said, and enough about the pictures to choose from. What each footage tool returns and how to pick a shot is `footage-intelligence`; the structure itself is `story-structure`. Skip all of this on a project that is already prepared. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Prep serves the request.** When the request names what matters (the clips in its shot list, a best-moment review of every clip, beat detection before cutting), gather exactly that first. Evidence the edit never uses costs time and context for nothing.
- **Each step once.** Read what the project already holds before running anything: a transcript that exists is not transcribed again, and a result from earlier in the run is recalled, not re-run.
- **Words before pictures.** For anything spoken, get the transcript before hook, clean-up, caption or structure work, because the story is built from what was said and the pictures follow it.
- **Silent footage is looked at, not guessed.** With no speech to read, see every source before cutting; a name and a duration say nothing about what a clip shows.
- **Long footage is mapped, then sampled.** Map for the overall shape, then read closely only the stretches the edit is likely to use.
- **Mark selects sparingly.** Mark the moments that stand out and the problems, with labels someone can act on ("hook: the question", "soft focus"). In spoken material the useful selects are mostly strong openings, strong closings and the plainest statements of the main idea. A marker on every moment marks nothing.
- **Organise only a bin that needs it.** A handful of files needs no folders. A large mixed bin is grouped by editorial role (A-roll, B-roll, music, sound effects, graphics), not by file type.

## Do

- **Take stock.** `session_context` says what earlier sessions settled. `get_project_state` gives fps, resolution, timeline, markers and memory, with the bin and the transcript as tallies. `list_assets` gives the ids: each asset's `path`, `kind`, `durationSeconds` and `folderId`, plus `orientation` and `aspect` when measured or `shape: "unmeasured"` when not, and a `letterbox` note for landscape or unmeasured picture in a portrait project. Leave a filter out when you do not need it; a filter that matches nothing is not an empty bin, and the result says so.
- **Transcribe** with `transcribe` and an `assetId`, once per file that carries speech. Named, the words are filed under that file; unnamed, it reads the first file with audio and its words can replace every other file's transcript. It takes minutes on a long recording, is billed per audio-minute on hosted providers, and is cached per file. The words are in source time; read them as they play with `get_mapped_transcript`.
- **Read the pictures.** `map_footage` for chapters and highlights; `get_frame { sources: [{ assetId }, …] }` to see up to 12 files on one sheet; `detect_scenes` to tell an already-edited file from a single take. `analyze_silence` lists stretches under `noiseFloorDb` (default −30) lasting `minSilenceSeconds` (default 0.5); with no speech, quiet ambience counts, so judge "is there silence" from the level, not the count. Pass `assetId` to both, or they read the first suitable file.
- **Register media** with `add_asset` only for a file that already exists on disk at a path you were given: `path` with its extension, `kind` (default `video`). It downloads nothing and refuses a URL or an invented path; stock arrives through `add_stock` and music through `add_music`. It does not place the file on the timeline.
- **Organise** with `manage_assets`: `strategy: "by-kind"` groups into Video, Audio and Images, or pass your own `folders` (`{ id, name, parentId? }`) and `assignments` (`{ assetId, folderId }`), up to 200 of each. Do it in the same step as a real edit; tidying alone is not what was asked.
- **Mark** with `add_marker`: `time` in timeline seconds, a `label` (which makes it a chapter point), an optional `color`. A marker sits on the timeline, so a select inside a file that is not placed yet cannot be marked; keep its asset and source time in your plan instead.

## Check

- You can say what the bin holds, which files carry speech and are transcribed, and which footage you have looked at or mapped and which you have not.
- After transcribing, `get_project_state` shows a word count above zero. Zero means no speech or a failed pass; say which, and do not loop the call.
- Every marker has a label that says what the moment is for.
- Nothing here checks the transcript's accuracy. Names, numbers and jargon are the usual errors, so tell the editor to read anything that will be quoted on screen.

## Avoid

- Repeating preparation every turn.
- Describing what a file shows from its name.
- Folders for four files.
- Treating scene detection as understanding of the story.
- Running an analysis again in the hope of a different answer.
- Passing `add_asset` a path you made up.
