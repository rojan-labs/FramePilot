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
| podcast | 1 | `ec988437` | 4721 s | 16.6 M | - | 2 1 1 2 2 2 2 2 1 1 3 2 | 1.75 | D9, D10, D16, D27, D28, D29, D30 |
| product-ad | 2 | `293cead8` | 735 s | 1.52 M | 96 | 2 2 2 2 2 - 2 2 1 2 2 2 | 1.91 | D9, D10, D31, D32, D33, D34 |
| travel-montage | 2 | `293cead8` | 227 s | 0.65 M | - | 2 2 3 2 2 - 2 2 2 3 3 3 | 2.36 | D10, D35, D36, D37 |
| trailer | 2 | `293cead8` | 639 s | 1.84 M | - | 2 2 1 2 2 - 3 3 2 2 2 2 | 2.09 | D21, D27, D38, D39 |
| travel-montage | 2, after client notes | `293cead8` | 441 s | 1.56 M | 33 | 3 2 2 2 2 - 2 2 2 2 3 2 | 2.18 | D36, D40 |
| podcast | 2, judge A | `effca7d4` | 1600 s | 2.13 M | 540 | 3 2 2 2 2 2 2 2 2 2 2 2 | 2.08 | D10, D25, D29, D41, D42, D43, D44 |
| podcast | 2, judge B | | | | | 2 2 2 2 2 2 2 1 2 2 2 2 | 1.92 | |
| trailer | 3, judge A | `00a02aaa` | 764 s | 1.89 M | 118 | 2 2 2 2 2 - 3 3 2 2 2 3 | 2.27 | D21, D39, D45, D46 |
| trailer | 3, judge B | | | | | 2 2 2 2 2 - 3 2 2 2 3 2 | 2.18 | |
| music-performance | 2, judge A | `00a02aaa` | 559 s | 1.75 M | 59 | 2 3 3 2 2 - 2 2 2 2 3 2 | 2.27 | D8, D10, D47, D48 |
| music-performance | 2, judge B | | | | | 2 3 3 2 3 - 1 2 2 2 3 3 | 2.36 | |

None of these would go to a client as delivered. The runs at `ec988437` and before are the baseline:
they ran before any fix below was in the build.

**One judge is good to about 0.2.** The client-notes run changed little of the picture, and a second
judge still moved Cuts and B-roll from 3 to 2. From build `effca7d4` every run is scored by two judges
who do not see each other, both scores are recorded, and a set passes only when both pass it.

**Client notes.** Travel montage 2 was sent back with three notes. One was met in full and two in part,
the run said which, and nothing the client had liked got worse.

## Defects

Classes: (a) missing fact, (b) wrong check, (c) missing or broken capability, (d) craft guidance,
(e) orchestration, (f) model judgement.

| Id | Class | Sets | Defect | State |
|---|---|---|---|---|
| D1 | b | travel, music, trailer | The export check read the edit's own fade to black, or a short silence at the end, as a broken file and deleted the film | PE3, ADR 0211: re-validated on the same films; re-run unmeasured |
| D2 | a | product | A still in the bin leaves the visual index "stopped": the NVIDIA embeddings endpoint is gone (HTTP 410) | open |
| D3 | c | product | No keyframe could be read from a PNG logo: it was sought 2.5 s into a file with one frame | PE4: built, re-run unmeasured |
| D4 | c | travel | `set_text_style` could not reach the second line of a two-line title and reported "Restyled" | PE5: built, re-run unmeasured |
| D5 | a | travel | The tempo was wrong (103.4 for 100 BPM), off-beats were called beats and there were no bars or sections. Cuts landed up to 0.4 s off the music | PE7, ADR 0212: confirmed. Product ad 2 cut 18 of 18 on the beat, travel 2 cut 18 of 20 |
| D6 | d | travel | One saturation boost over every shot amplified a lilac cast in steam and water | with D10 |
| D7 | a | travel, music | A 16 px minimum made text too large in the small frames the assistant checks, so it corrected titles that were right | PE6: built, re-run unmeasured |
| D8 | a | music | The assistant cannot tell which player leads at a given moment and holds on the accompanist | open |
| D9 | c | music, product, event-news, documentary | Tracks without names or roles; sound beds left on hidden picture layers | Names and roles of tracks FramePilot opens: PE23. Built, re-run unmeasured |
| D10 | a | travel, music, product, documentary, podcast | Colour jumps from shot to shot; only some shots are graded | PE10, ADR 0214: better, not fixed. PE21, ADR 0220 matches on the greys. It was in music 2, which still graded only some shots |
| D11 | f | product | Another brand's logo stayed legible for 0.7 s after being noticed twice | with D16 |
| D12 | e | product | Sources reused while others were never used; the same looks repeated | with D16 |
| D13 | d | product | Titles pop on and off with a hard black offset shadow | open |
| D14 | c | product | A cropped shot rendered one or two pixels short, leaving a black hairline | PE9: built, re-run unmeasured |
| D15 | c | product | Replacing a shot threw away its grade and crop, and the colour match compared ungraded files | PE10, PE11: built, re-run unmeasured |
| D16 | e | product, podcast | The run forgets its own words and the pictures it was shown after one turn: 268 of 400 looks were repeats | PE8, ADR 0213: confirmed. Looks fell from 128 to 42 on the product ad, tokens by about half |
| D17 | c | event-news, documentary | Production sound buried, cut to silence, or running on under an unrelated picture | behind D23 |
| D18 | a | event-news | Hand-made quote text appears 1.1 to 1.4 s before the words and misquotes them | PE24, ADR 0221: built, re-run unmeasured |
| D19 | f | event-news | Cause and payoff moments in the footage were missed; the speaker is not named until 1:24 | open |
| D20 | c, a | trailer | One or two frames of another shot at three cuts: a source time at three decimals opened a frame early, and nothing said a trim had crossed a cut in the film | PE12, PE13, ADR 0215: confirmed. None in trailer 2 |
| D21 | f | trailer | One wide shot held for 15 s at the opening | open |
| D22 | b | event-news, trailer | "Jump cut" was reported between different shots of footage that is already edited | PE12: 12 findings to 1 on the recorded projects |
| D23 | c | trailer, documentary | A clip's sound could not go on an audio track; its picture covered the film instead. J and L cuts could not be reached | PE14, ADR 0216: built, re-run unmeasured |
| D24 | b | documentary | Cuts made in pauses were reported as going through words, because transcript times are 0.2 to 0.5 s off | PE15, ADR 0217: 13 warnings to 6 on the recorded projects |
| D25 | d | documentary | A speech-led web piece delivered without captions, and without saying so | Craft guidance in PE27: built, re-run unmeasured |
| D26 | f | documentary | One fixed waterfall setup used three times, 19% of the film, with river footage unused | Craft guidance in PE27: built, re-run unmeasured |
| D27 | c | podcast, trailer | Lines cut mid-word or mid-sentence while the run believed them whole: transcript words sit up to 0.8 s off, sentence ends are missing, and nothing let the run hear its own cut | PE16, ADR 0219 and PE17, ADR 0218: confirmed. No cut words in podcast 2; one possible case left in trailer 3 |
| D28 | f | podcast | A listener held on a frozen frame | open |
| D29 | c | podcast | One-pixel dark lines at the frame edge | Each half of a split screen was 959 pixels wide. PE25: built, re-run unmeasured |
| D30 | d | podcast | Never both speakers in one frame; 33 of 55 cuts go from a person to the same person | Both in one frame 13 times in podcast 2. The rest is D41 and D43 |
| D31 | b | product, travel | The closing note told the client that nothing had been looked at, after 29 to 128 looks | fixed, re-run unmeasured |
| D32 | c | product | A title broke apart for five frames as it came in: its colour moved and its shape did not | PE18, PE19: built, re-run unmeasured |
| D33 | d | product | The shoes lead only 8.6 of 22 s | Craft guidance in PE27: built, re-run unmeasured |
| D34 | f | product | A starting position and a stopped watch come after people are already running | open |
| D35 | d | travel | No person on screen for 21.6 s of the build | Craft guidance in PE27: built, re-run unmeasured |
| D36 | c | travel | The second line of a title stands far below the first, and no control reached the gap | PE20: built, re-run unmeasured |
| D37 | d | travel | Music only; no natural sound used or offered | Craft guidance in PE27: built, re-run unmeasured |
| D38 | a | trailer | A sponsor credit from the source film readable for 0.5 s | open |
| D39 | d | trailer | Story cards read as subtitles over a busy picture | Craft guidance in PE27: built, re-run unmeasured |
| D40 | a | travel | The run said every hiker shot was in the film; it had used 2.4 to 3.6 s of clips that run 14 to 16 s | PE22: built, re-run unmeasured |
| D41 | d | podcast | Two people side by side are two bare crops, so the film looks like a tidied video call | PE27: a recipe for a framed two-up. Built, re-run unmeasured |
| D42 | a | podcast | One voice is about 3 dB quieter than the other, and no reading said so | PE26: built, re-run unmeasured |
| D43 | d | podcast | Ten shots of one face in a row, joined by small punch-ins | PE27: built, re-run unmeasured |
| D44 | d | podcast | Cards cover the end of a line, pop on and off, and are silent | PE27: built, re-run unmeasured |
| D45 | a | trailer | The line that explains the plan sits at the level of the music and cannot be understood | PE26 reads each voice; the music under it is not compared yet |
| D46 | f | trailer | A card says "It started with a break-up" after the film has said "40 years later" | open |
| D47 | a | music | The camera cuts off a player's head for 6.5 s inside a chosen shot; nothing says which part of a shot is usable | open |
| D48 | f | music | The music comes back 3.5 LU louder after a join | open |

## Maintainer decisions

1. **Which transcriber the app uses.** The maintainer's setting is TwelveLabs. On the 60-minute podcast
   the local model finds 356 sentence ends and TwelveLabs finds 46, and it takes 207 s against 300 s.
   After ADR 0219 both place words within 0.12 s of each other. Recommended: the local model, which is
   also the product default. The speech sets of this program run with it.
