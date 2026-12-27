---
name: footage-intelligence
description: Finding and choosing shots — which footage tool answers what (map_footage, describe_footage, search_visual, search_media, find_similar, detect_scenes, get_frame), source or timeline time, what to do when footage is not indexed, and picking moments from evidence, not file names.
tools: [map_footage, describe_footage, search_visual, search_media, find_similar, detect_scenes, analyze_silence, read_edit_signals, get_frame, get_clips, map_time, recall_evidence]
---

# Footage intelligence

How to learn what the footage holds and choose the moment an edit needs: what each tool returns, in which time base, and what to do when the footage has not been read yet. Getting a new project ready is `edit-prep`; placing the chosen shot is `broll-and-layering`. These are defaults for what the request leaves open; what the editor specifies wins.

## Decide

- **Evidence before choice.** A file name says nothing reliable, and speech tells you what is talked about, not what is on screen. Choose a shot, or say what it shows, only from a returned description or a frame you looked at; use the transcript only for what was said.
- **Ask the narrowest question.** Map once for the overall shape, describe only the assets that look promising, search for one specific thing, look at frames to judge quality. Skip the map when the span you need is already known, and re-open a read you already made with `recall_evidence` instead of running it again.
- **When the request names the clip for a slot,** find the best moment inside that clip (the peak of the action, clean focus, good light) instead of reopening which clip to use.
- **Compare at least two candidates.** Rank on: does it show the thing; is the action complete inside the span; steadiness and focus; exposure; where the subject sits, which decides whether a crop will work; whether it repeats a shot already used. The first search hit is the closest match to the words, not the best shot.
- **Usable length.** A pick needs about 2–3 s of steady material around the moment, or there is no room to trim it to the cut. In a long take, choose the moment inside it; the take is not the shot. Using part of a take leaves the rest of it available: the media bin lists the seconds of each source not in the film yet.
- **End in a decision.** Gathering is finished when the choice is made: note the asset, the source span and why it won, then cut.

## Do

**What each tool returns, and its clock.**
- `map_footage` (optional `assetId`, `refresh`): chapters `{ t0, t1, title, summary, assetId }`, highlights and a summary, for the project or one asset. Read `timeBase` first: `timeline` times can be acted on directly; `asset` times are that footage's own source time. Anything listed in `unplacedAssets` is still in the bin, so its times are source time whatever `timeBase` says, and it has to be placed before you can cut to it. The map is cached; `refresh` recomputes it.
- `describe_footage` (`assetId`, optional `timeRange`): one asset walked scene by scene in order. Source time, always.
- `search_visual` (`query`, optional `k` 1–50, `assetIds`, `timeRange`, `facts`): spans `{ assetId, t0, t1, caption, score, transcriptOverlap }` ranked by the picture alone, in source time. Speech never ranks a hit; `transcriptOverlap` only reports the words heard under a span. `facts` filters on what was measured: `shotSize` (`EWS`, `WS`, `MWS`, `MS`, `MCU`, `CU`, `ECU`), `motion` (`static`, `slow`, `handheld`, `fast`), `entities`, `setting`. Over unmeasured footage the filter is reported as ignored.
- `search_media` (`query`, `limit`): full-text over the transcript, markers and asset names, for "where did I say X". Timeline time.
- `find_similar` (`query`, `limit`): takes words, not a clip; hits like `search_media`'s. It matches by meaning when an embeddings model is set up, by keyword otherwise, and says which.
- `detect_scenes` (`assetId`, `threshold` 0–1, higher finds fewer): hard cuts inside one file, in source time. None means one continuous take, and tells you nothing about where the good moments are.
- `get_frame` takes exactly one of: `timeSeconds`, a frame of the edit as it will export; `shots: { start?, end? }`, the edit shot by shot on numbered sheets (`{}` is all of it), or `times: […]`, up to 12 moments of it that you name; `assetId` with `sourceSeconds` (default the start), a source file as shot, uncropped, placed or not; `sources: [{ assetId, sourceSeconds? }]`, up to 12 files on one numbered sheet, each at its middle by default. For fine detail raise `maxDimension` on a single look (default 512, up to 1280).
- `get_clips` rows carry `picture` for measured clips on the timeline (shot size, motion, exposure, warmth, a description) and `replaysSourceOf` for a repeated take.
- `read_edit_signals` takes spans you already gathered (chapters, highlights, silences, scene cuts) in timeline time and returns them in order, with emphasised transcript words added. `from` marks each as supplied or measured here; it verifies nothing you pass in and recommends no move.

`analyze_silence` lists quiet ranges in one file, also in source time. With `assetId` left off, it and `detect_scenes` read the first suitable asset, so name the asset in a bin with several files. Convert source time with `map_time { sourceTime, assetId }`; the answer is a list, empty when that moment was cut and longer when it is used twice.

**Not indexed.** Indexing runs by itself in the background; no tool of yours starts it or speeds it up.
- "Not indexed" for a clip: do not call again for that clip in this run. Look at it instead: `get_frame { assetId, sourceSeconds }` at the start, middle and end, or a `sources` sheet across many clips.
- "Still being generated": call again in a minute; everything else works meanwhile.
- No key, or the understanding backend is unavailable: do not call again in this run. Work from frames and the transcript, and tell the editor visual search is not set up.
- No results and no reason: nothing matched, or the footage is not indexed yet. Try plainer subject words once, then look at frames.

## Check

- Every statement about what a shot shows traces to a returned description, a frame you looked at, or the transcript.
- The chosen span holds the whole action: look at its first and last moment (`get_frame` with `assetId`) for focus, shake and where the subject sits.
- Each time is in the clock its tool takes: source time for `sourceStart`, timeline time for `start` and `end`.
- Stills cannot show shake between samples, how a move feels, or sound. Say which picks rest on stills alone.

## Avoid

- Choosing or describing a shot from its file name, or picturing a scene from the dialogue.
- Taking the first hit without a second candidate.
- Mapping again every turn, or repeating a call that answered "not indexed".
- Passing `read_edit_signals` chapters you invented and quoting them back as findings.
