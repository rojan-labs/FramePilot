# ADR 0213 — One run history owns the words, the results and the pictures

- **Status:** Accepted
- **Date:** 2026-12-27
- **Amends:** ADR 0075 decision 3 ("the action log survives only as a short prose tail"), ADR 0096
  ("frames are shown once") for agent runs, and ADR 0151 (the findings budget).

## Context

Every turn of an edit run is a fresh request, so the assistant remembers only what is put back into
it. Two things were not. Its own words were never sent back, so a plan it stated on one turn was gone
on the next. A picture was sent once and dropped. In a recorded run of a product ad (34 turns, Opus
5.6) it looked at source moments 400 times, and 268 of those looks were at a moment it had already
seen. The text log was also rewritten in place as it aged, so no provider could cache it: cache reads
stayed at 59,693 tokens on every call while 11,000 to 68,000 were written again.

## Decision

1. **One history, `RunHistory`, owns what the run said, did and saw.** It replaces the string log and
   the one-turn picture buffer in both agent loops and the repair pass.
2. **The assistant's words stay**, marked as its own. They are the last thing dropped.
3. **A picture stays beside the step that asked for it.** A look at source footage stays true. A
   picture of the cut says which state of the cut it shows, and a superseded one is dropped before a
   source one. The newest step's pictures always go. A dropped picture leaves a line saying it was seen
   and is no longer shown. A model that cannot see gets none.
4. **It only grows between compactions.** It is sent as messages of its own, after the stable head and
   before anything that varies by turn. When it breaks its budget it is cut once to about half: old
   results first, then old steps, then words only if words alone are over.
5. **The end of the history carries a cache mark.** The Claude Agent SDK provider puts one 1-hour
   breakpoint there, and the LangChain Anthropic provider adds it as its third. Others ignore it.
6. **A resumed run keeps the words and the results.** Pictures are not saved, and their lines say so.
   The desktop's limits on a resumed log went from 500 lines of 2,000 characters to 5,000 of 20,000,
   because the old ones cut the oldest words first.
7. **It states facts only** (ADR 0199). Nothing counts looks, refuses one or advises against one.

## Budgets

Text gets 35% of the room the rest of the request leaves, up to 48,000 estimated tokens. Pictures get
25%, up to 100,000. Both ceilings come from replaying the recorded run through `RunHistory`.
"Still held" counts, of the 268 repeat looks, those whose moment was already in the request. Cost is
0.1 × read + 2 × written, for the history alone, in estimated billed tokens.

| Picture ceiling (text 48k) | Still held | Compactions |    Cost |
| -------------------------- | ---------: | ----------: | ------: |
| 0 (newest step only)       |         40 |          30 | 685,000 |
| 20,000                     |        175 |          11 | 858,000 |
| 40,000                     |        242 |           5 | 939,000 |
| 80,000                     |        262 |           2 | 987,000 |
| **100,000**                |    **266** |       **1** | 919,000 |
| 120,000                    |        267 |           1 | 963,000 |

| Text ceiling (pictures 100k) | Compactions |      Cost |
| ---------------------------- | ----------: | --------: |
| 1,000 (the old floor)        |          31 | 3,874,000 |
| 12,000                       |          16 | 1,349,000 |
| 24,000                       |           2 | 1,181,000 |
| **48,000**                   |       **0** |   919,000 |

By the last turn the history held 2,034 tokens of words, 39,254 of results and 95,410 of pictures (88
of them). The one compaction, at turn 22, took pictures from about 99,600 to 49,700. Above 100,000 one more look
is held, and the request grows towards the API's 32 MB limit: frames average 161 KB, so 100,000 tokens
of them is 17 to 26 MB once encoded.

Two small live calls through the Claude Agent SDK provider with `claude-haiku-5-5`, the second with
one more step of history: the first read 0 cached tokens and wrote 14,848, the second read 14,437 and
wrote 5,138.

## Limits

- The replay shows what would have been in the request. It does not show that the assistant looks
  less, or edits better. That needs the product-ad brief run again.
- A longer history is read on every turn. The replay reads about 3.0 million cached tokens over the
  run, and writes 309,000.
- Claude looks back 20 blocks for a cached prefix. A step that adds 20 or more, which takes about 18
  pictures, misses once and the history is written again. It costs money, not correctness.
- The text estimate runs about 1.6 times under what Claude bills, which is why the shares add up to
  well under the whole room.

## Amendment (2026-12-28) — playbooks are history entries

A playbook loaded with `load_skill` is appended to the history, not added to the stable head, so
loading one changes no byte before it (a recorded run wrote 116,000 tokens again when it went from
four playbooks to seven). A playbook entry is never cleared or dropped and does not count against the
text budget; its tokens are reserved from the request's room instead. It is written to a checkpoint
like any other line, so a resumed run keeps its playbooks, which it used to lose.

## Amendment (2026-12-28) — the cache mark lasts five minutes

Decision 5 put a 1-hour breakpoint at the end of the history on the Claude Agent SDK provider, to
match the marks the CLI places. A 1-hour write is billed at 2x input and a 5-minute one at 1.25x. In
17 recorded agent runs, 1 of 331 gaps between consecutive model calls was over 300 seconds (typical
gap 90 s), so the hour bought nothing and made each write 60% dearer. One recorded run wrote 355,000
tokens.

The provider now starts every `claude` process with `FORCE_PROMPT_CACHING_5M=1`, which gives the CLI's
marks a 5-minute life, and its own mark has no `ttl`, which means the same. They change together: the
API refuses a 1-hour mark after a 5-minute one with a 400. A gap over five minutes writes the prefix
again, once.

The cost tables above used 2 × written and were not recomputed. The rate is now 1.25 × written.

## Amendment (2026-12-28) — the briefing no longer repeats the history

The message that changes every turn sits after the cache mark, so it is written again on every call.
In one recorded request 7,400 of its 27,900 characters were the briefing's ESTABLISHED and ALREADY
APPLIED sections, which list the reads and edits the history above them already shows.

While the history holds the whole run, the briefing leaves ALREADY APPLIED out, keeps in ESTABLISHED
only the facts the history never showed (what an earlier run established, and what the picture check
measured), and holds a FAILED row to 400 characters. A cleared result does not change this, because its
call and its recall handle stay. Once an entry has been dropped whole, both sections come back in full:
they are then its only record. A resumed run gets them too, because its checkpoint does not say whether
anything had been dropped.

## Amendment (2026-12-28) — a long step keeps the cache alive

A five-minute cache does not survive a step that takes longer. In a recorded run one step's tools ran
for 359 s, and the next call wrote 106,630 tokens again: about 133,000 at the input price, against
about 16,000 to read the prompt. Each refresh costs one such read.

While an agent run waits between two model calls, on its tools or on the editor's answer to a question,
the prompt of the last call is read again 240 seconds after that call started. The clock counts from the
start because that is when the prompt was read. The refresh is a real, billed request: the same system
prompt, tools and history, cut after the history mark, plus one line asking for a one-word reply, which
is dropped. It keeps the run's reasoning effort, because a different effort is a different cached prompt.
Its cost counts towards the run.

- **Limit while tools work.** Twelve refreshes per wait, which covers about 53 minutes. A refresh costs a
  tenth of the prompt's input price and writing it again costs 1.25 times it, so about twelve is where
  refreshing stops paying. The limit was three for every wait at first. In a later run three background
  removals took 24 minutes, the cache lapsed after the third refresh, and the next call wrote 161,484
  tokens again. Six refreshes, at about 15,000 each, would have kept it.
- **Limit while a question is open.** Three refreshes, which covers about 17 minutes. After that the
  cache lapses: an editor who walked away is not billed for as long as they are gone. Only the time the
  question is open counts here, so tools the same step runs before or after it have the longer limit.
  Both limits start again at the next model call.
- **It gives way.** The next real call aborts a refresh in flight and never waits for it. Stop, the end
  of the run and a failed refresh all end it. Nothing is sent once the cache has lapsed, for example
  after the machine slept, because that would only pay for writing it.
- **Nothing outlives the run.** A resumed run starts without one, and a chat question does not get one.
- **Only the Claude login provider** has it. A direct API key does not, although its cache has the same
  lifetime.

## Amendment (2026-12-30) — the project is history too

The message that changes every step still carried the whole project: timeline, media bin, source media,
visual index status, footage map and picture digest. Of that message's text, 63% in a full edit and 82% in
a correction was the same as the step before, and all of it was billed in full each time.

The project now goes into the history: a full copy once, then an entry only when something changed.

- **What a change says.** Each changed or added row whole, what moved, what is gone, and the new layer order
  when layers changed. Numbering ("Layer 3/13") is not compared, because adding a layer renumbers the rest.
- **The listing is not the project.** A long layer lists only part of its clips. Changes are compared over
  everything in the project, so a clip that leaves the listing is never called gone, and an edit to a clip
  that is not listed is still told.
- **When a full copy goes again.** When the changes are at least half a full copy, when the changes since the
  last copy add up to more than one, and after a compaction. A compaction takes every older copy out.
- **Room.** Copies do not count against the text budget. Their tokens, and room for one more full copy, are
  taken from the request's room first. When the older copies no longer fit, they go. When the project does
  not fit at all, no copy is sent and the request says so, as before.
- **Resume.** Copies are not saved in a checkpoint. The project may have changed, so a resumed run starts with
  a full copy.

The message that changes every step keeps the STATE header without its track list, the note of what did not
fit, the briefing, steering and which cut is current. Routes that are not an edit run send the same bytes as
before.

Measured on one skate edit with `claude-opus-5-6` at low effort, one run each, at list prices:

| Run         | Cost before | Cost after | Tokens written before |   after | Total tokens before |     after |
| ----------- | ----------: | ---------: | --------------------: | ------: | ------------------: | --------: |
| One fix     |       $0.86 |      $0.56 |               143,964 |  86,152 |             595,693 |   538,724 |
| Three fixes |       $1.39 |      $0.99 |               174,679 |  83,366 |           1,241,328 | 1,351,169 |
| Full edit   |       $4.63 |      $3.36 |               367,806 | 210,814 |           3,871,021 | 3,420,989 |

Both corrections changed the same things as before. The price falls, not the token count: every copy stays
in the history and is read on each later call, at a twentieth of the input price. $0.43 of the full edit's
saving is shorter output, which varies from run to run.
