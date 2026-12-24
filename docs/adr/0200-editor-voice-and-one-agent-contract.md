# ADR 0200 — The editor reads editing; the model reads one contract

- **Status:** Accepted
- **Date:** 2026-10-04
- **Amends:** ADR 0077 (craft stays out of the contract — a short judgment section is now in
  it), ADR 0057 (skill format).
- **Relates to:** ADR 0130 (narration boundary), ADR 0167 (progressive tool disclosure),
  ADR 0199 (the model decides).
- **Decided by:** the maintainer, 2026-10-04: revisit every prompt, tool and skill end to end;
  tool names and ids must never reach the editor; keep the Skipped card, ungated.

## Context

Desktop run `b1bfc5b9` ended on a card that read:

> Skipped: 5 proposed changes did not validate (Refused "set_text_style": text\_\_T1_600 already
> has the xPercent, yPercent you gave, so nothing changed — it is done. …)

One string was serving two readers. A refusal is written for the model — it names the tool, the
id and the argument, then says what to call instead — and the end-of-run card, three run notices
and the self-check findings printed it to the editor unchanged. 454 recorded runs showed the
same leak from four more sources: clips made in the same step were named by id, 48 tools had no
editor-facing verb so their rows showed the tool name, findings were prefixed with request ids,
and nothing told the model not to write tool names in its own prose.

Separately, the model-facing surface had grown by incident: a 2.6k-token contract in capitals,
tool descriptions repeating contract rules, schemas repeating a 92-font list in four tools, and
skills in a twelve-heading template with little numeric craft.

## What the reference prompts and the editing research showed

The published system prompts of about thirty agent products (IDE agents, CLI agents,
autonomous agents, creator tools, Anthropic's own) were read against FramePilot's, together
with vendor prompt guidance and editing sources (Murch, Dmytryk, caption and loudness
standards, platform safe areas, the 2026 Timeline-Bench study of editing agents).

- A bare "never name tools" sentence, as Cursor writes it, holds only where the product also
  gives the model something else to say and catches what slips through. Hence authored copy
  and a boundary, with the sentence as the third layer.
- Current models over-apply shouted rules. A rule with its reason, stated once, covers cases
  nobody listed.
- Each rule has one home: a tool fact in the tool description, a cross-tool rule in the
  contract, craft in a skill, a remedy in the tool result that needs it.
- Editing agents fail on judgment before technique: they claim success on runs that failed,
  cut less often than professionals, and look at the result late. Hence the short judgment
  section, "look at a rough assembly before polishing", and the honest-finish rule.
- Programming prompts' habits that do not transfer: narrating steps, citing code, asking
  permission. An editor wants the reason a change makes the video better, and the time.

## Decision

1. **Authored editor copy.** A skipped change is reported as _what was attempted: why_, built
   from the call's own description (`describe.ts`) and the first statement of the failure
   (`editor-reason.ts`). A tool may supply its own `editorReason`. The Skipped card and the
   "did not land" notices stay exactly where they were.
2. **A boundary, not a ban.** Every event crosses `editor-voice.ts` on its way out: known ids
   become the clip's name as the timeline shows it, registry tool and parameter names become
   plain words, evidence handles are dropped. Model prose is projected as it streams. Tool
   result payloads are left raw so an exported run can still be debugged.
3. **A gate.** `editor-facing-text.gate.test.ts` runs a scripted agent that leaks everything
   the recorded runs leaked and asserts no visible surface carries a tool name, id, parameter
   or handle.
4. **One contract, in named sections, each rule once with its reason** (`prompts.ts`): talking
   to the editor, how you work, plan, tools and skills, the timeline, editing judgment, seeing
   and checking, asking, finishing. No shouted emphasis. Rules that belong to one tool moved to
   that tool's description.
5. **Tool surface.** Descriptions use one vocabulary (timeline seconds, source seconds, track)
   and say what the tool does, when to use it, its units and what comes back. Long closed lists
   are advertised once and referenced by siblings (`tool-input-contract.ts`); validation and the
   cross-language parity fixture are untouched. The skills manifest lists name and description
   only.
6. **Skills** are a lead plus `Decide / Do / Check / Avoid`, with numeric defaults from the
   craft research and every tool fact checked against the registry. Two new playbooks:
   `long-to-short` and `screen-recording-demos`.

## Measured

Estimated tokens for the same request (`dump-prompt.mjs`, characters ÷ 4):

|                                              | Before | After                 |
| -------------------------------------------- | ------ | --------------------- |
| First turn, total                            | 15,277 | 13,158                |
| Always-loaded tools (44)                     | 9,483  | 7,912                 |
| Skills manifest                              | 2,374  | 1,415 (now 25 skills) |
| Agent contract                               | 2,609  | 2,519                 |
| Captions + audio + effects loaded (81 tools) | 22,366 | 19,024                |

## Corrections found on the way

- `remove_silences` told the model to lower the noise floor when room tone hides pauses; the
  detector needs it raised.
- `professional_audio`'s example had the ducked and triggering roles the wrong way round.
- `remove_track` still described a refusal that ADR 0166 removed.
- The `professional` domain summary was implementation vocabulary and never mentioned J/L cuts.

## Considered and not done

- **A `label` argument on every tool** (the model writes its own row title): more output tokens
  on every call, and the leak in model prose remains.
- **Moving the contract into the system message:** it already sits before the cache boundary.
- **Deferred tool loading** instead of `load_tools`: worth measuring; see follow-ups.

## Follow-ups (plan PA-F1 … PA-F5, PA5)

The question, repair and critic prompts were brought in line with the editor-language rule; the router prompt was reviewed and left as it is. Not yet verified by a live agent run.
Skill writers reported two possible engine defects that are not fixed here: solved colour
tools replace rather than compose on one grade node, and `measure_loudness` suggests a move
that drops existing fades and ducks.

## Addendum, same day

Three of the follow-ups are closed: track names come from one shared lane-name rule
(`editor-core/lane-names.ts`), a level change keeps a clip's fades and duck, and a solved
colour grade measured from the rendered shot is added to the existing grade, not written over
it.

## Amendment, 2026-12-24: a restyle to the look already there is done

The run that opened this ADR put "it already looks that way, so nothing changed" on the Skipped
card, and this decision kept it there. The editor asked for a look and has it, so listing it as
work that did not go through was wrong. It is now a satisfied no-op (`NothingToChangeError`), for
text overlays and captions alike, and shows only on its own row. The Skipped card keeps real
refusals, such as restyling a clip that is not text.
