# ADR 0218: A run can hear its own edit

- **Status:** Accepted
- **Date:** 2026-12-27
- **Builds on:** ADR 0217 (a cut is judged by the sound at its edge), ADR 0199 (facts, not gates).

## Context

A podcast run cut an interview on the transcript's word times and lost the last word of sentence after
sentence. Every check it had read the same transcript, so every check passed. ADR 0217 settled the cuts
that fall in a pause. A cut in sound was still judged by times that are up to half a second off, and
nothing listened to the result.

## Decision

1. **Listen to the recording at the edge, not to the mix.** The engine transcribes the last 5 s a clip
   keeps. If the transcript's edge word is not at the end of what it hears, it transcribes the same
   stretch again with 2.5 s more. A word is lost only if it is heard there and not before. Reading the
   source keeps music and the next clip out of the answer.
2. **Say nothing unless both hearings agree with the transcript.** At least half the words beside the
   edge must match, words the next clip plays are not lost, and less than 0.05 s is not a loss. A false
   claim costs a good cut, a miss costs one the run would have left anyway.
3. **The place to move to comes from the sound.** It is the quietest 50 ms near the end of the word.
4. **The run hears its cuts beside its work.** After each edit the cuts nobody has heard go off eight at
   a time. The answers are on the next reading of the cut, and they replace the word-time check at that
   edge, so a run is never given two places to move one cut to. The end of a run waits up to 60 s for
   them, and goes on for one more turn only when a word is lost that the run has not been told about.
5. **`listen_to_edit` is the same listening on request**, with the words of the whole mix around it.
6. **Local whisper, one process at a time.** Many short clips go through one process, and each answer is
   kept by its samples, so a cut that did not move is not heard twice.

## Evidence

Over the final edits of four recorded runs. The judge had listed six bad cuts, all in the podcast.

| Edit        | Speech edges | In sound, listened to | Lose words | Known bad cuts found | Missed | False |
| ----------- | ------------ | --------------------- | ---------- | -------------------- | ------ | ----- |
| Podcast     | 90           | 51                    | 21         | 6 of 6               | 1      | 0     |
| Documentary | 16           | 0                     | 0          | none known           | 0      | 0     |
| News        | 38           | 7                     | 1          | none known           | 0      | 0     |
| Trailer     | 58           | 17                    | 2          | none known           | 0      | 0     |

The miss was not on the judge's list: the next clip plays part of the lost word. "False" was judged by
transcribing the uncut recording, not by a person listening. Hearing each edit again with the clip moved
to the suggested place brought the word back in all 24 cases. In 3 of them the first sound of the next
word came with it.

## Consequences

- Listening takes 2 to 3 s an edge on a busy M1 Pro: 18 to 27 s per minute of a podcast cut in speech,
  nothing for a documentary cut in pauses, nothing the second time.
- A visual review of the same edit can wait up to about 25 s behind a batch.
- The tool list grows by 10 tokens a request. The tool's own description loads with the audio domain.
- Without the whisper model the check is skipped and says so.
- Text on screen that quotes the speech is not compared with it. That needs to know which text is a
  quote, which nothing records.
