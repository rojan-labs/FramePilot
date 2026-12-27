# ADR 0212 — Music is mapped by its pulse and read in timeline seconds

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** ADR 0174. Its decision stands: nothing snaps or refuses a cut. Its description of
  what `detect_beats` returns (onsets, some marked as on the tempo grid) is replaced by this one.

## Context

`detect_beats` gave the assistant wrong facts. It took the tempo from the median gap between onsets,
so a 100.0 BPM track read as 103.4, and it marked weak off-beats as beats and real beats as off the
grid. Against the true beats of that track its grid scored F 0.23. A travel film was cut up to 0.4 s
off its own music. The detector knew no bars or sections, so the assistant measured loudness in 11 to
17 windows to find where a song builds. Its times were the track's own seconds, so every cut also
needed a conversion.

## Decision

1. **One music map replaces the onset detector.** `framepilot_engine/analysis/music` tracks the pulse
   through soft passages and returns tempo, beats, bar starts, sections, strongest hits, the loudest
   section, the final hit and where the sound ends. It uses numpy only. `analysis/beats.py`, its
   `sensitivity` option and its onset list are gone: nothing used them once beats were right.
2. **It says when it does not know.** Below half confidence there is no tempo and there are no beats,
   and the answer names what to cut to instead: hits and section changes. Bar starts are left out when
   which beat starts a bar is not clear.
3. **The assistant reads it in timeline seconds.** `musicMapReading` places every time through the
   clips that play the track, with the mapping `map_time` uses, so trims, moves and repeats are already
   counted. Before the music is placed, the times are the track's own and the answer says so. The
   stored measurement stays in source seconds, so moving the bed never needs a new analysis. MCP
   clients get the same text as `reading`, beside the raw `result`.
4. **Times are written out, never left as arithmetic.** "Every 1.8 s from 7.22" is shorter, but the
   model must then add, and a slip is a cut off the music. Every beat of a three-minute track costs
   more than the whole answer, so up to 40 bar starts (or beats) that play are listed, and `start` and
   `end` list every beat of one stretch, up to 240.
5. **An edit says how its cuts sit on the beat.** `beatNote` rides on the edit result, which is what
   the assistant reads after laying picture: "picture cuts on a beat: 2 of 4; 9.18s is 0.18s late (beat
   9s)". It is a fact, not a finding or a gate. It appears only when the run has already mapped a steady
   track that is heard under the cut. Cuts next to a speaking shot are left out, and it never starts an
   analysis.

## Limits

- One tempo per track. A track that changes tempo reads as its main one, or as having no steady beat.
- Slow music can read at double its felt tempo. At 140 BPM and above the answer says so.
- Bars are counted in threes or fours.
- It hears no lyrics, instruments or drops. Section words (quiet, building, full, peak, falling)
  describe level against the rest of the track.
- A reference profile saved before this change keeps the tempo it was saved with until the reference is
  analysed again.

## Consequences

- The `beats` analysis version is 2, so cached onset lists are never served.
- The answer costs no more than before for the tracks measured (estimated tokens, before the music is
  placed): 170 to 169 for a 153 s track, 218 to 133 for a 96 s one, 268 to 156 for a 192 s live
  guitar. A 311 s track is 227. Placing a bed that plays for a minute lists its bars, at 187.
- Four minutes of audio is mapped in under 1 s after decoding. Sixty minutes took 3.3 s and peaked at
  286 MB.
