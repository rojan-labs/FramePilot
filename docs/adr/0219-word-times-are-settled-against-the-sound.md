# ADR 0219: Word times are settled against the sound

- **Status:** Accepted
- **Date:** 2026-12-27
- **Replaces:** item 5 of ADR 0217 (word times are not moved at transcription).
- **Builds on:** ADR 0092 (local and TwelveLabs transcription), ADR 0217 (pauses are measured).

## Context

Cuts, captions, chapters and silence removal all read the transcript. Two things were wrong with it.

**Its times.** ADR 0217 compared each pause with the nearest word, found errors both ways, and left the
times alone. That comparison hides a constant offset: when every word is 0.8 s early, the nearest word is
often a different one. Comparing the same words as two transcribers timed them shows it. On the
documentary they differ by 0.94 s in the median, and by 0.78 to 1.12 s for 80% of words. Against the pauses, whisper runs 0.16 to 0.3 s late and TwelveLabs
0.6 to 0.8 s early.

**Its sentences.** Local whisper wrote a 24-minute podcast that starts mid-sentence without one full stop.
Over credits it went on writing the last line it had heard.

## Decision

1. **A transcript is settled as it enters the project, whoever made it**, in `/transcribe` and `/analyze`
   (`audio/word_times.py`). Words are sorted by time. None is added, dropped or changed.
2. **The whole transcript moves by the offset that leaves the least of it in the pauses.** The offset is
   measured on each recording. It needs 10 pauses, and the two halves of them must agree within 0.1 s.
3. **Then each word is kept to one stretch of sound.** The first and last word of a stretch reach its ends
   from up to 0.3 s away. A word more than 1 s from any sound stays where it is: it is quiet speech or a
   word nobody said, and nothing tells which.
4. **English, and only English, is prompted into sentences.** whisper detects the language first (1.3 s)
   and must be 90% sure. The English prompt turned Spanish and Hindi that start mid-sentence into an English
   translation, a prompt of punctuation alone left Hindi with no words, and a Spanish one invented words.
   On plain noise, detected as English at 65%, the prompt's own words were written down.
5. **Repeats whisper did not hear are dropped.** Alignment piles such words on one instant. Ten words within
   0.5 s that were all said just before are dropped. Both are needed: real speech is sometimes piled up,
   and people do repeat themselves. What a loop leaves behind goes with the loop.
6. **The provider setting alone decides who transcribes.** The code already did this. The API text said a
   TwelveLabs key took over, which was wrong, and a test now covers it.

## Evidence

Words / sentence ends / longest run without one:

| Recording          | TwelveLabs      | whisper before  | whisper now     |
| ------------------ | --------------- | --------------- | --------------- |
| Podcast, 24 min    | 4073 / 46 / 716 | 4185 / 0 / 4185 | 4142 / 356 / 71 |
| News, 7.8 min      | 226 / 9 / 111   | 312 / 106 / 16  | 339 / 101 / 16  |
| Trailer, 12 min    | 290 / 22 / 81   | 348 / 73 / 13   | 407 / 109 / 13  |
| Documentary, 3 min | 529 / 16 / 101  | 517 / 21 / 68   | 513 / 20 / 68   |

In the trailer 7 words are left after 9:35, where the credits start, of the 470 the prompt alone gave. Before them there are
400 words, up from 327, and 238 of TwelveLabs' 290 words are heard, up from 186.

Error of the word's end before a pause and start after it, median (90th percentile), and how many measured
silences of 0.5 s or more `remove_silences` could cut:

| Recording, transcriber  | Offset | End before  | End after   | Start before | Start after | Silences cut     |
| ----------------------- | ------ | ----------- | ----------- | ------------ | ----------- | ---------------- |
| Podcast, TwelveLabs     | +0.82  | 0.21 (0.83) | 0.01 (0.60) | 0.21 (0.66)  | 0.01 (0.59) | 236 → 255 of 255 |
| Podcast, whisper        | -0.20  | 0.22 (0.47) | 0.01 (0.31) | 0.17 (0.43)  | 0.01 (0.02) | 201 → 255 of 255 |
| News, TwelveLabs        | none   | 0.77 (1.53) | 0.48 (1.46) | 0.34 (1.31)  | 0.02 (1.28) | 56 → 63 of 65    |
| News, whisper           | -0.22  | 0.28 (1.09) | 0.02 (0.74) | 0.29 (1.20)  | 0.02 (1.28) | 57 → 65 of 65    |
| Trailer, TwelveLabs     | none   | 1.03 (1.35) | 1.03 (1.35) | 0.34 (0.80)  | 0.12 (1.16) | 5 → 5 of 5       |
| Trailer, whisper        | none   | 0.24 (0.25) | 0.01 (0.02) | 1.06 (1.28)  | 1.06 (1.28) | 5 → 5 of 5       |
| Documentary, TwelveLabs | +0.82  | 0.19 (0.39) | 0.01 (0.02) | 0.19 (0.42)  | 0.01 (0.02) | 19 → 20 of 20    |
| Documentary, whisper    | -0.16  | 0.24 (0.45) | 0.01 (0.02) | 0.12 (0.32)  | 0.01 (0.02) | 18 → 20 of 20    |

"Before" for whisper is the new transcript without settling. With whisper as it shipped, the podcast had
154 of 255. The table is judged by the pauses the settling used, so it shows that the rule holds, not that
the words are right. The independent check is the two transcribers' starts for the same word: 0.94 s apart
before and 0.08 s after on the documentary, 0.90 s and 0.12 s on the podcast.

## Consequences

- Cached transcripts are made again when somebody next asks for one. Saved projects keep their times until then.
- Transcribing takes as long again as measuring the pauses: 0.3 to 0.6 s a minute of footage, also on a cache hit.
- Music under speech leaves few pauses. The trailer has seven, so its transcript is not moved and TwelveLabs'
  words there stay about 0.8 s early.
- "Thank you." over a long silence is still kept (news, a few words), as is a line repeated two to four times.
- Words between pauses move only with the whole transcript, so an edge in sound is still off by about 0.1 s.
  ADR 0218's listening still judges those.
