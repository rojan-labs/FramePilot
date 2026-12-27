# ADR 0221: Text is a quote when its words are heard

- **Status:** Accepted
- **Date:** 2026-12-27
- **Closes:** the last consequence of ADR 0218 (text that quotes the speech is not compared with it).
- **Builds on:** ADR 0219 (word times are settled), ADR 0199 (facts, not gates).

## Context

A news run typed seven cards of radio talk, words and times by hand. Five came up 0.9 to 1.5 s before the
voice, and one read "You're going to" where the pilot asks "Are you going to". Nothing compared them,
because a project does not record which text is a quote.

## Decision

1. **Nothing records it. The words decide.** A text is a quote when its words agree with a run of heard
   words: 60% of three words or more in quote marks, 70% of four or more without them. A spoken title or
   name in capitals ("Dear Hank and John") is not one.
2. **Quote marks are looked for in the whole edit, other text within 5 s.** Quote marks claim that somebody
   says it. A title may be spoken anywhere.
3. **The result of an edit and the self-check state what is off**: when the text shows against when its
   words are heard, if they start more than 0.5 s apart or the text goes 0.3 s before the last word, and
   the words that differ. Contractions, joined words, hesitations and numbers in figures do not count. An
   edit that moves speech under a card states it again, or says the words are gone.
4. **The run need not type the time.** `add_text_layer` without `start` and `end` shows the text while its
   words are heard, long enough to read. Words that are not heard, or are heard in several places, are
   answered with that fact. This is an omission, not a new argument.
5. **The finding says "the transcript has", not "is heard".** The transcript can be the one that is wrong.

## Evidence

30 texts of six recorded edits, each read against the speech around it, with the transcript the run had
and with today's settled one.

| Texts                | Agreement with speech near them                  | Reported as quotes |
| -------------------- | ------------------------------------------------ | ------------------ |
| 7 radio quotes       | 0.67 to 1.00                                     | 7                  |
| 23 titles and labels | 0.25 at most (a spoken title, 0.75, is far away) | 0                  |

With the settled transcript, six of the seven have something to say: five are 0.92 to 1.48 s early, and
"You're" is set against "Are you". Placed without times, all seven land on their words. With the transcript
the run had, three of the seven are reported and the misquote is not: the run had copied its transcript,
which said "you're going to" and ran early.

## Consequences

- The check is as good as the transcript. A project transcribed before ADR 0219 keeps its old times and words.
- A placed card does not follow its words when the speech moves. The result gives the new times.
- The Python tool needs both times. A second matcher there would place the same words somewhere else.
- Scripts written without spaces between words are not matched.
