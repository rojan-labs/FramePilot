---
name: footage-intelligence
description: Finding and choosing shots — which footage tool answers what (map_footage, describe_footage, search_visual, search_media, find_similar, detect_scenes, get_frame), source or timeline time, what to do when footage is not indexed, and picking moments from evidence, not file names.
tools: [map_footage, describe_footage, search_visual, search_media, find_similar, detect_scenes, analyze_silence, read_edit_signals, get_frame, get_clips, map_time, recall_evidence]
---

# Footage intelligence

How to learn what the footage holds and choose the moment an edit needs. Getting a new project ready is `edit-prep`; placing the chosen shot is `broll-and-layering`.

## Decide

- **Evidence before choice.** A file name says nothing reliable, and speech tells you what is talked about, not what is on screen. Choose a shot, or say what it shows, only from a returned description or a frame you looked at.
- **Ask the narrowest question.** Map once for the overall shape, describe only the assets that look promising, search for one specific thing, look at frames to judge quality. Skip the map when you already know the span, and re-open an earlier read with `recall_evidence`.
- **When the request names the clip for a slot,** find the best moment inside that clip (the peak of the action, clean focus, good light) instead of reopening which clip to use.
- **Compare at least two candidates.** Rank on: does it show the thing; is the action complete inside the span; steadiness and focus; exposure; where the subject sits, which decides whether a crop will work; whether it repeats a shot already used. The first search hit is the closest match to the words, not the best shot.
- **Usable length.** A pick needs about 2–3 s of steady material around the moment. The take is not the shot: the media bin lists the seconds of each source not in the film yet.
- **End in a decision.** Note the asset, the source span and why it won, then cut.

## Do

**Which tool, and its clock.**
- `map_footage`: chapters, highlights and a summary. Read `timeBase` first: `timeline` times can be acted on directly; `asset` times are source time, as are those of anything in `unplacedAssets`, which has to be placed before you can cut to it.
- `describe_footage` (one asset, scene by scene) and `search_visual` (spans ranked by the picture alone) answer in source time. `facts` filters on `shotSize` (`EWS`, `WS`, `MWS`, `MS`, `MCU`, `CU`, `ECU`), `motion` (`static`, `slow`, `handheld`, `fast`), `entities` and `setting`, and is ignored over unmeasured footage.
- `search_media` ("where did I say X") and `find_similar`, which takes words, not a clip, answer in timeline time.
- `detect_scenes` (a higher `threshold` finds fewer): hard cuts inside one file, in source time. None means one continuous take, and tells you nothing about where the good moments are.
- `analyze_silence`: quiet ranges in one file, in source time. Name the `assetId` for both in a bin with several files.
- `get_frame`: `sources` compares up to 12 files as shot, each at its middle by default; `assetId` with `sourceSeconds` shows one; `shots` or `times` show the edit. For fine detail raise `maxDimension` on a single look (default 512, up to 1280).
- `read_edit_signals` puts spans you already gathered, in timeline time, in order. It verifies nothing you pass in.

Convert source time with `map_time { sourceTime, assetId }`; the answer is empty when that moment was cut and longer when it is used twice.

**Not indexed.** Indexing runs by itself; no tool of yours starts it or speeds it up.
- "Not indexed" for a clip: do not call again for that clip in this run. Look with `get_frame { assetId, sourceSeconds }` at the start, middle and end, or a `sources` sheet across many clips.
- "Still being generated": call again in a minute; everything else works meanwhile.
- No key, or the understanding backend is unavailable: do not call again in this run. Work from frames and the transcript, and tell the editor visual search is not set up.
- No results and no reason: try plainer subject words once, then look at frames.

## Check

- Every statement about what a shot shows traces to a returned description, a frame you looked at, or the transcript.
- The chosen span holds the whole action: look at its first and last moment (`get_frame` with `assetId`) for focus, shake and where the subject sits.
- Each time is in the clock its tool takes: source time for `sourceStart`, timeline time for `start` and `end`.
- Say which picks rest on stills alone, which cannot show shake, how a move feels, or sound.

## Avoid

- Picturing a scene from the dialogue.
- Mapping again every turn, or repeating a call that answered "not indexed".
- Passing `read_edit_signals` chapters you invented and quoting them back as findings.
