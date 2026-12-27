# Professional-edit scoreboard

One row per real Agent-mode run on real footage. Scores come from a judge who sees the brief, the
rendered export and the reference edit, and who never sees the run log or our diagnosis. Method:
the **Professional-edit program** entry in [plan/PLAN.md](../../plan/PLAN.md).

Media, exports and frames stay on the machine that ran them. This file holds numbers and text only.

## Rubric

0 = unusable, 1 = an editor would redo it, 2 = deliverable with small notes, 3 = signed as is.

| Line | What earns a 3 |
| --- | --- |
| Hook | The first seconds give a reason to stay, for this audience and platform |
| Story | The right material, in an order that means something; nothing essential missing |
| Cuts | In and out points on speech, action or beat; no clipped words, flash frames or jumps |
| Pacing | Shot lengths serve the piece; no dead stretch, no rush |
| Audio | Speech clear and level, music under it, no clipping or holes, on the delivery loudness |
| Captions | Correct words, readable, chunked at phrases, clear of faces and graphics |
| Framing | Subjects framed for the delivery aspect; no baked bars or cut heads |
| Colour | Shots match; the look suits the piece |
| Type and motion | Type chosen for the piece, legible, timed, animated with restraint |
| B-roll | Pictures support what is said and cover the joins |
| Delivery | Length, aspect, resolution, frame rate and loudness as asked |
| Editability | Named, tidy tracks; the whole run undoes cleanly |

A line that the brief rules out (captions on a music video, for example) is marked `-` and left out
of the average.

## Runs

Scores in rubric order: Hook, Story, Cuts, Pacing, Audio, Captions, Framing, Colour, Type, B-roll,
Delivery, Editability. `-` is a line the brief leaves out; the average skips it. Every run uses
`claude-opus-5-6` at effort `low` with TwelveLabs on unless the row says otherwise.

| Set | Run | Commit | Wall | Tokens | Ops | Scores | Avg | Defects |
|---|---|---|---|---|---|---|---|---|
| travel-montage | 1 | `00396657` | 370 s | 1.14 M | 66 | 2 2 2 2 2 - 2 2 2 2 3 2 | 2.09 | D1, D4, D5, D6 |

## Defects

Classes: (a) missing fact, (b) wrong check, (c) missing or broken capability, (d) craft guidance,
(e) orchestration, (f) model judgement.

| Id | Class | Sets | Defect | State |
|---|---|---|---|---|
| D1 | b | travel | The export check read the edit's own fade to black as a broken ending and deleted the film at 97% | fixed (ADR 0211), re-validated on the same film; re-run unmeasured |
| D2 | a | product | A still in the bin leaves the visual index "stopped": the NVIDIA embeddings endpoint is gone (HTTP 410) | open |
| D3 | c | product | No keyframe can be extracted from a PNG logo: the JPEG encoder refuses its pixel format | open |
| D4 | c | travel | `set_text_style` cannot reach the second line of a two-line title and reports "Restyled" while that line stays thin and grey | open |
| D5 | a | travel | `detect_beats` reports 103.4 BPM for a track at about 100 and marks real beats as off the grid; it knows no sections. Cuts land up to 0.4 s off the music | open |
| D6 | d | travel | One saturation boost over every shot amplifies a lilac cast in steam and water; nothing neutralises it first | open, watch other sets |

## Maintainer decisions

None yet.
