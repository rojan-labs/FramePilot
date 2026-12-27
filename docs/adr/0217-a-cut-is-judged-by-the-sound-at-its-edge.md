# ADR 0217: A cut is judged by the sound at its edge

- **Status:** Accepted. Item 5 is replaced by ADR 0219: the errors do share a direction.
- **Date:** 2026-12-27
- **Builds on:** ADR 0175 (the shot ledger carries what was measured), ADR 0199 (facts, not gates).

## Context

A documentary run cut its narration in the narrator's pauses. The self-check then said four edges cut
words and two ran into the next sentence. All six were in silence: the check compared the edge with the
transcript's word times, and those are wrong. Measured against the pauses in the sound, on every
recording we have a transcript for:

| Transcriber | Recording                   | Error of the word end before a pause, median (90th percentile) | Of the word start after it |
| ----------- | --------------------------- | -------------------------------------------------------------- | -------------------------- |
| TwelveLabs  | documentary                 | 0.19 s (0.39)                                                  | 0.19 s (0.41)              |
| TwelveLabs  | podcast                     | 0.20 s (0.64)                                                  | 0.20 s (0.58)              |
| TwelveLabs  | news                        | 0.39 s (0.77)                                                  | 0.30 s (0.73)              |
| TwelveLabs  | trailer, music under speech | 0.48 s (0.89)                                                  | 0.35 s (0.82)              |
| whisper     | news                        | 0.30 s (0.59)                                                  | 0.26 s (0.68)              |
| whisper     | interview                   | 0.19 s (0.40)                                                  | 0.23 s (0.58)              |

The errors do not share a direction. After a pause TwelveLabs starts the word too early, whisper too
late; before one, words end late on some recordings and early on others.

## Decision

1. **The sound decides where it was measured.** An edge in a pause goes through no word. A sentence the
   transcript puts in the silence at an edge is not counted as heard there. The transcript still decides
   an edge in sound, and every edge of a recording nobody has measured.
2. **One source for the checks and the edit notes.** The pauses travel on the shot ledger, which a run
   already loads as it opens. The end-of-run check and the words quoted in an edit's result read them
   from there.
3. **A pause is a gap nobody speaks in.** It is found by the pass `analyze_silence` runs, with a floor
   lowered by as much as the recording is under -23 LUFS, because on quiet radio the words sit under
   -30 dB. It lasts 0.2 s or more: a mouth closed for a "t" is silent too.
4. **The margin is what a listener hears, 0.05 s, not the transcript's error.** A cut 0.2 s before a
   pause takes the end of a word off. The error belongs to the words, and the sound does not share it.
5. **Word times are not moved at transcription.** That would fix the root if they drifted the same way
   everywhere. They do not, and a wrong move would be written into saved projects.

## Consequences

- Over the recorded final edits, warnings about words at an edge fell from 13 to 6. All 65 cuts planted
  in loud speech inside a word are judged as they were: 62 are caught, 3 the check already missed.
- Music under speech leaves nothing to measure. The trailer has seven pauses in 12 minutes and keeps its
  four warnings.
- Pauses are measured at import, in 0.3 to 0.6 s per minute of footage, and on the first read for a source
  imported earlier.
- `remove_silences` still goes by word times, so it can refuse a pause the transcript puts a word in.
