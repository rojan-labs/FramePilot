# Professional-edit program: where it stands

Paused on 2026-12-27 at the maintainer's request, after round three. Goal: the assistant delivers
edits a professional editor would sign. Scores and every defect: [scoreboard.md](scoreboard.md).

**Where we are:** no set passes yet. A set passes at 2 or more on every line and 2.5 on average, on two
runs in a row. The best so far is 2.36. No judge would send a cut to a client yet; the latest say "close".

## Scores (out of 3)

| Set                 | Round 1 | Round 2                 | Round 3                    |
| ------------------- | ------- | ----------------------- | -------------------------- |
| Podcast             | 1.75    |                         | 2.08 and 1.92 (two judges) |
| Trailer             | 2.00    | 2.09                    | 2.18, second judge pending |
| Music performance   | 2.18    |                         | run in progress            |
| Travel montage      | 2.09    | 2.36, 2.18 after notes  | not run                    |
| Product ad          | 1.82    | 1.91                    | not run                    |
| Event news          | 2.08    |                         | not run                    |
| Documentary segment | 1.92    |                         | not run                    |
| Product demo, vertical short, interview |  |     | never run                  |

One judge is good to about 0.2, so rounds one and two (one judge each) are rough.

## What changed for an editor

- Runs are much faster: the podcast took 27 minutes instead of 79, with an eighth of the tokens.
- Sentences are no longer cut off (podcast and trailer, confirmed by the judges).
- Music edits cut on the beat and end with the music (confirmed).
- No stray frames of another shot at a cut (confirmed on the trailer).
- An export that ends on black or silence is no longer thrown away.
- Built, not yet seen in a real run: quotes placed on their words, what is left of a used shot, one line
  of a title set by itself, animated titles that move as one piece, side-by-side pictures without a black
  line. Matching colour on the greys has run once, in trailer 3.

## Finishing now

- [ ] Music performance run 2 and its two judges
- [ ] Trailer run 3, second judge
- [ ] The level of each voice, and craft guidance for remote calls, cards and montage (PE26, PE27)
- [ ] Pull requests, in this order: #332 transcripts, #333 title line, #334 colour, #335 leftover
      footage, #336 quotes, #337 side-by-side pictures, then PE26 and PE27

## When it continues

1. Make a build from `main`, then run product ad 3 and travel montage 3. Neither has run with the colour fix.
2. Run documentary, event news, product demo, vertical short and interview. They search for music, and the
   library's daily allowance was used up until about 13:00 on 2026-12-28.
3. Try one idea before building it: a reviewer who sees only the brief and the finished film writes notes,
   the assistant revises, and new judges score it. What is left in the trailer (slow opening, a text card
   in the wrong place, a soft ending) is judgement that one more look would catch.
4. Known gaps with no fix yet: which player leads in a music performance (D8), a cast in the shadows alone,
   water that stays lilac, one long recording's colour per person.

The runs waiting, the build scripts, the judges' instructions and the full log of decisions are in the local
test folder, under `_work` (`queue/held`, `tools`, `briefs`, `decision-log.md`).

## Decisions for the maintainer

1. **Speech to text:** move the Settings choice from TwelveLabs to the local model? Recommended: it finds
   356 sentence ends on the podcast against 46, and is faster.
2. **Music library:** register FramePilot with Openverse? It is free and needs a name and an email. Without
   it, one internet connection gets 200 searches a day. Recommended.
3. **Contact address:** what replaces `hello@framepilot.app` in the desktop package and on the website?
   That domain belongs to another company.
