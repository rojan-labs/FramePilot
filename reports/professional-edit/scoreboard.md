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
| music-performance | 1 | `ec988437` | 753 s | 1.96 M | 90 | 2 2 2 2 3 - 2 2 2 2 3 2 | 2.18 | D1, D7, D8, D9, D10 |
| product-ad | 1 | `ec988437` | 948 s | 3.30 M | 89 | 2 2 2 2 2 - 2 2 2 1 1 2 | 1.82 | D9, D10, D11, D12, D13, D14, D15, D16 |
| event-news | 1 | `ec988437` | 1101 s | 2.98 M | 127 | 2 2 2 2 2 2 2 2 2 2 3 2 | 2.08 | D9, D17, D18, D19, D22 |
| trailer | 1 | `ec988437` | 891 s | 2.79 M | 112 | 2 2 1 2 2 2 3 2 2 2 2 2 | 2.00 | D1, D20, D21, D22, D23 |
| documentary-segment | 1 | `ec988437` | 815 s | 2.32 M | 153 | 2 2 2 2 2 1 2 2 2 2 2 2 | 1.92 | D9, D10, D17, D23, D24, D25, D26 |

None of the six would go to a client as delivered. All ran before any fix below was in the build, so
they are the baseline.

## Defects

Classes: (a) missing fact, (b) wrong check, (c) missing or broken capability, (d) craft guidance,
(e) orchestration, (f) model judgement.

| Id | Class | Sets | Defect | State |
|---|---|---|---|---|
| D1 | b | travel, music, trailer | The export check read the edit's own fade to black, or a short silence at the end, as a broken file and deleted the film | PE3, ADR 0211: re-validated on the same films; re-run unmeasured |
| D2 | a | product | A still in the bin leaves the visual index "stopped": the NVIDIA embeddings endpoint is gone (HTTP 410) | open |
| D3 | c | product | No keyframe could be read from a PNG logo: it was sought 2.5 s into a file with one frame | PE4: built, re-run unmeasured |
| D4 | c | travel | `set_text_style` could not reach the second line of a two-line title and reported "Restyled" | PE5: built, re-run unmeasured |
| D5 | a | travel | The tempo was wrong (103.4 for 100 BPM), off-beats were called beats and there were no bars or sections. Cuts landed up to 0.4 s off the music | PE7, ADR 0212: built, re-run unmeasured |
| D6 | d | travel | One saturation boost over every shot amplified a lilac cast in steam and water | with D10 |
| D7 | a | travel, music | A 16 px minimum made text too large in the small frames the assistant checks, so it corrected titles that were right | PE6: built, re-run unmeasured |
| D8 | a | music | The assistant cannot tell which player leads at a given moment and holds on the accompanist | open |
| D9 | c | music, product, event-news, documentary | Tracks without names or roles; sound beds left on hidden picture layers | partly D23; rest open |
| D10 | a | travel, music, product, documentary | Colour jumps from shot to shot; only some shots are graded | PE10, ADR 0214: built, re-run unmeasured |
| D11 | f | product | Another brand's logo stayed legible for 0.7 s after being noticed twice | with D16 |
| D12 | e | product | Sources reused while others were never used; the same looks repeated | with D16 |
| D13 | d | product | Titles pop on and off with a hard black offset shadow | open |
| D14 | c | product | A cropped shot rendered one or two pixels short, leaving a black hairline | PE9: built, re-run unmeasured |
| D15 | c | product | Replacing a shot threw away its grade and crop, and the colour match compared ungraded files | PE10, PE11: built, re-run unmeasured |
| D16 | e | product, podcast | The run forgets its own words and the pictures it was shown after one turn: 268 of 400 looks were repeats | PE8, ADR 0213: built, re-run unmeasured |
| D17 | c | event-news, documentary | Production sound buried, cut to silence, or running on under an unrelated picture | behind D23 |
| D18 | a | event-news | Hand-made quote text appears 1.1 to 1.4 s before the words and misquotes them | open |
| D19 | f | event-news | Cause and payoff moments in the footage were missed; the speaker is not named until 1:24 | open |
| D20 | c, a | trailer | One or two frames of another shot at three cuts: a source time at three decimals opened a frame early, and nothing said a trim had crossed a cut in the film | PE12, PE13, ADR 0215: built, re-run unmeasured |
| D21 | f | trailer | One wide shot held for 15 s at the opening | open |
| D22 | b | event-news, trailer | "Jump cut" was reported between different shots of footage that is already edited | PE12: 12 findings to 1 on the recorded projects |
| D23 | c | trailer, documentary | A clip's sound could not go on an audio track; its picture covered the film instead. J and L cuts could not be reached | PE14, ADR 0216: built, re-run unmeasured |
| D24 | b | documentary | Cuts made in pauses were reported as going through words, because transcript times are 0.2 to 0.5 s off | PE15, ADR 0217: 13 warnings to 6 on the recorded projects |
| D25 | d | documentary | A speech-led web piece delivered without captions, and without saying so | open |
| D26 | f | documentary | One fixed waterfall setup used three times, 19% of the film, with river footage unused | open |

## Maintainer decisions

None yet.
