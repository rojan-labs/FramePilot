/**
 * @framepilot/ai-sdk/kernel/briefing — distillation, and the state briefing built from it
 * (plan/AGENT-TASK-MEMORY.md §3.3/§3.4, ADR 0075).
 *
 * ## Distillation
 *
 * A read produces a payload; the run needs a CONCLUSION. The old design kept the payload
 * in the prompt until compaction deleted it, which meant the one moment the data was
 * definitely available — right after the call settled — was the moment nothing was
 * extracted from it. {@link distil} runs there instead: it turns "here are 400 words" into
 * "the run has read 0:22–0:23 of the transcript, 8 words, filed at ev_3".
 *
 * That statement is a conclusion about WHAT IS KNOWN and where the evidence for it lives,
 * not a compressed copy of the payload — which is what keeps the briefing flat in project
 * duration. It is deterministic: no model call, no clock. Semantic distillation (the
 * strongest hook, the story beats) is a separate, later concern; inventing it here with a
 * heuristic would produce confident, wrong facts, which is worse than none.
 *
 * ## The briefing
 *
 * What the run established, beside the run history that says what it did. Ordered so the
 * run-stable head stays byte-identical across turns (E3.2 prompt-prefix caching) and only
 * the tail varies.
 */
import {
  type Fact,
  type FactKind,
  type FactScope,
  type RunWorkingState,
  type VerificationRecord,
  CARRIED_FACT_PREFIX,
  committedDecisions,
  isExecutionStage,
  isRequestEcho,
  requestEcho,
} from './working-state.js';
import type { CutCoverage } from '../cut-coverage.js';
import { type ToolRole } from './stage-policy.js';
import {
  type ModelPlanItem,
  modelPlanBriefingLines,
  nextOpenItem,
  planItemLabel,
} from './model-plan.js';

/**
 * The pacing line shown in every execution-stage briefing (apply / enhance / repair).
 * Exported so the tests and the golden manifests pin the exact text the model reads.
 */
export const EXECUTION_PACE =
  'Carry out every remaining edit whose arguments you already know in THIS step, as ' +
  'separate tool calls: they apply in order, and each result says where its clips landed, ' +
  'so nothing needs reading back between them. One edit per step is a round trip wasted.';

/**
 * Who settled a DECIDED line. Without it the run's own inference reads exactly like an
 * answer the editor gave, and the model tells the editor what "you chose" about a choice
 * nobody made (run `6cb12e30`: "you chose to keep the default font").
 */
const DECISION_SOURCE_LABEL: Readonly<Record<'user' | 'inferred' | 'reference', string>> = {
  user: "the editor's answer",
  inferred: "your inference, not the editor's choice",
  reference: 'from an attached reference',
};

/** Characters of a distilled statement — one line, never a payload. */
const STATEMENT_CHARS = 180;

/** How many distinct failed intents one FAILED row names before counting the rest. */
const FAILED_INTENTS_SHOWN = 3;

/** Characters of one FAILED row when the run history above holds the failure in full. */
export const FAILED_ENTRY_CHARS = 400;
/** The share of a capped row its call names may take, so a grouped row still says why. */
const FAILED_NAMES_CHARS = FAILED_ENTRY_CHARS / 2;

/** What a distilled conclusion carries back to the reducer. */
export interface Distillation {
  readonly statement: string;
  readonly kind: FactKind;
  readonly scope: FactScope;
  readonly evidenceId?: string;
  /**
   * The stored payload this conclusion was drawn from, ready for the working state's
   * evidence index.
   *
   * Facts cite handles (`[ev_3]`), and `recordEvidence` exists to index them — but nothing
   * ever called it, so `working.evidence` was `[]` in every snapshot of every run while
   * facts pointed at handles it did not contain. A resumed run restored citations that
   * resolved to nothing. Carrying the handle here is what lets the reducer record both in
   * one place, from the same moment the payload was fresh.
   */
  readonly evidence?: {
    readonly id: string;
    readonly source: string;
    readonly descriptor: string;
    readonly scope: FactScope;
  };
}

/** Map a tool's role onto the kind of knowledge it produces. */
function kindFor(role: ToolRole, toolName: string): FactKind {
  if (role === 'inspection') return toolName.includes('asset') ? 'asset' : 'project';
  if (toolName === 'get_transcript') return 'transcript';
  if (toolName === 'analyze_silence' || toolName === 'get_audio_levels') return 'audio';
  // Sourcing reads like analysis to the briefing: what a stock search found, and what a
  // download brought in, are both facts about the material the run can cut with.
  if (role === 'analysis' || role === 'sourcing') return 'footage';
  return 'derived';
}

/**
 * Distil one settled read into a conclusion, or `undefined` when there is nothing to
 * conclude.
 *
 * Nothing is concluded from a failure (there is no finding), from a recall (the run
 * already knows it), or from a memo hit (already recorded the first time) — recording
 * those would inflate the briefing with restatements, which is the failure mode this
 * whole design exists to end.
 */
export function distil(args: {
  readonly toolName: string;
  readonly role: ToolRole;
  readonly descriptor: string;
  readonly summary: string;
  readonly scope: FactScope;
  readonly status: string;
  readonly fromCache: boolean;
  readonly evidenceId?: string;
}): Distillation | undefined {
  if (args.status !== 'completed' && args.status !== 'warning') return undefined;
  if (args.fromCache) return undefined;
  if (args.role === 'recall' || args.role === 'other' || args.role === 'mutation') {
    return undefined;
  }
  // The FIRST line of a read digest is its conclusion ("timeline map, 46 clips,
  // sequence duration 21.87s, revision 701"); the rest is the records themselves, which
  // belong in the evidence store and not in a briefing that has to stay flat in project
  // duration. Flattening the whole digest here and cutting it at 180 characters would
  // put four of forty-six clips into the fact and call it what the run knows.
  const headline = args.summary.split('\n', 1)[0] ?? '';
  const finding = headline.replace(/\s+/g, ' ').trim();
  // A read whose digest says nothing beyond its own label ("Reading the timeline →
  // Reading the timeline") is not a fact. Recording it taught a run that its memory was
  // noise; omitting it lets the caller see the gap instead of a restatement.
  if (finding === '' || finding === args.descriptor.trim()) return undefined;
  const statement = `${args.descriptor} → ${finding}`.slice(0, STATEMENT_CHARS);
  // What a GUIDANCE call establishes is a fact about this run's own context — a pinned
  // playbook, a loaded tool domain, a catalogue browsed — not about the footage. It must
  // survive every edit of this run and never reach the next one (`FactScopeSchema`).
  //
  // A WARNING is the same kind of thing: the tool answered with a caveat about its own
  // state, not a finding about the material. Filed under the tool's footage scope,
  // `describe_footage`'s "this clip has not been indexed" crossed into the next session as
  // nine ESTABLISHED lines ("do not gather again") while indexing carried on in the
  // background (run `6cb12e30`, turns 2-4). It still holds for this run — the tool will not
  // say anything different in the next minute — and goes no further.
  const qualified = args.role === 'guidance' || args.status === 'warning';
  const scope: FactScope = qualified ? 'run_local' : args.scope;
  return {
    statement,
    kind: kindFor(args.role, args.toolName),
    scope,
    ...(args.evidenceId ? { evidenceId: args.evidenceId } : {}),
    ...(args.evidenceId
      ? {
          evidence: {
            id: args.evidenceId,
            source: args.toolName,
            descriptor: args.descriptor,
            // The EVIDENCE handle keeps the tool's own scope — the store it points into is
            // per-run anyway, and its validity is the tool's business — except for a
            // qualified reading, which must not outlive the run through its handle either.
            scope: qualified && args.status === 'warning' ? 'run_local' : args.scope,
          },
        }
      : {}),
  };
}

/**
 * Collapse repeated intents into one line each, carrying how many times each happened.
 *
 * The ledger records one {@link OperationRecord} per *timeline operation*, and a caption
 * pass builds one operation per cue — so run `369e8c82` rendered `- Added captions`
 * thirty-four times and `- Set caption cue` thirty-four times: 1,819 characters, ~455
 * tokens, on every turn after the caption pass, carrying no information the first two
 * lines had not already carried.
 *
 * A count is the right compression for what this section is FOR. It exists so a run does
 * not redo work it has already done, and "captions were added" is what stops the redo;
 * thirty-four identical restatements of it do not stop it thirty-four times harder. The
 * count is kept rather than dropped because the magnitude is occasionally the point — a
 * run that reads `Set caption cue (×34)` can tell a finished caption pass from a single
 * stray cue, which a bare deduped line cannot.
 *
 * Distinct intents are NOT capped. Each one is the only record that a distinct piece of
 * work happened, so dropping one re-enables exactly the repeat this section prevents; the
 * redundancy was the cost, not the length. First-seen order is kept so the section still
 * reads as the order the run did things.
 *
 * A single occurrence renders exactly as it did before — no `(×1)` — so a run that did
 * each thing once pays nothing for this and its recordings do not move.
 */
function tallyIntents(records: readonly { readonly intent: string }[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.intent, (counts.get(record.intent) ?? 0) + 1);
  return [...counts].map(([intent, count]) =>
    count > 1 ? `- ${intent} (×${count})` : `- ${intent}`,
  );
}

/** Render one fact with its evidence handles, so any claim can be checked. */
function renderFact(fact: Fact): string {
  const cites = fact.evidenceIds.length > 0 ? ` [${fact.evidenceIds.join(', ')}]` : '';
  return `- ${fact.statement}${cites}`;
}

/**
 * Is this fact one the run history never showed?
 *
 * Two kinds are: what an earlier run established, and what the picture check measured on a
 * cut after it landed, which reaches the model through the ledger alone. Every other fact is
 * the first line of a tool result the history holds, or the arrangement, which the timeline
 * beside the briefing states in full.
 */
const isOutsideHistory = (fact: Fact): boolean =>
  fact.kind === 'verification' || fact.statement.startsWith(CARRIED_FACT_PREFIX);

/**
 * The state briefing: what this run knows, decided, did, and must do next.
 *
 * Returns '' for a run that has established nothing yet, so a first turn is not handed an
 * empty scaffold of headings — the contract and the request are enough there, and an
 * empty briefing would only teach the model that the section is noise.
 */
/**
 * The FAILED section's rows: one per distinct reason, naming the intents it refused.
 *
 * The ledger records one failed operation per refused call, and a run being refused by
 * one rule refuses many calls for the same sentence. Run `cc907070` had eleven rows that
 * differed only in a number inside a 600-character rejection, and the briefing printed all
 * eleven on every turn — 7,800 characters telling the model one thing. Grouped, the run
 * reads "this reason, these calls" once, and a NEW reason still stands out as a new row.
 *
 * Intents are the ledger's own strings (a tool name and its arguments), because the model
 * needs them to tell which of its calls a reason applies to.
 *
 * @param capped - Hold each row to {@link FAILED_ENTRY_CHARS}: the history has the full text.
 */
function groupFailures(
  failed: readonly RunWorkingState['operations'][number][],
  capped: boolean,
): string[] {
  const upTo = (text: string, limit: number): string =>
    capped && text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
  const byReason = new Map<string, string[]>();
  for (const operation of failed) {
    const reason = operation.failureReason ?? 'no reason recorded';
    const intents = byReason.get(reason);
    if (intents) intents.push(operation.intent);
    else byReason.set(reason, [operation.intent]);
  }
  return [...byReason.entries()].map(([reason, intents]) => {
    if (intents.length === 1) return upTo(`- ${intents[0]}: ${reason}`, FAILED_ENTRY_CHARS);
    const shown = intents.slice(0, FAILED_INTENTS_SHOWN).join('; ');
    const rest = intents.length - FAILED_INTENTS_SHOWN;
    const names = rest > 0 ? `${shown}; and ${String(rest)} more` : shown;
    const calls = `${String(intents.length)} calls (${upTo(names, FAILED_NAMES_CHARS)})`;
    return upTo(`- ${calls}: ${reason}`, FAILED_ENTRY_CHARS);
  });
}

/** Most stretches of unseen shots the line names before it counts the rest. */
const MAX_UNSEEN_STRETCHES = 3;

/** A stretch in whole seconds, widened to hold it: `0:22-0:30`. */
function stretchText({ start, end }: { readonly start: number; readonly end: number }): string {
  const clock = (seconds: number): string =>
    `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
  return `${clock(Math.floor(start))}-${clock(Math.ceil(end))}`;
}

/**
 * How much of the cut the run is making it has looked at, as a measurement.
 *
 * Measured in shots of the cut as it now stands. It used to be the number of edits since the
 * last look, which any look cleared: three real runs saw 12 of 14 shots, read nothing here,
 * and handed over an ending they had not seen (2026-12-24).
 *
 * No verb in it asks for anything: what the fact calls for depends on the request, and the
 * model holds the request (ADR 0199). Absent when every shot has been seen, and until the run
 * has applied an edit, because then the cut is the editor's and not the run's.
 */
function cutLooksLine(
  { operations, cutLooks }: RunWorkingState,
  { shots, seen, unseen }: CutCoverage,
): string {
  if (!operations.some((operation) => operation.status === 'succeeded')) return '';
  if (cutLooks.count === 0) return 'Looks at the cut this run: none yet.';
  if (unseen.length === 0) return '';
  const more = unseen.length - MAX_UNSEEN_STRETCHES;
  const where =
    unseen.slice(0, MAX_UNSEEN_STRETCHES).map(stretchText).join(', ') +
    (more > 0 ? ` and ${String(more)} more stretch${more === 1 ? '' : 'es'}` : '');
  return (
    `Looks at the cut this run: ${String(cutLooks.count)}, covering ${String(seen)} of ` +
    `${String(shots)} shots as it now stands (not seen: ${where}).`
  );
}

export function buildStateBriefing(
  state: RunWorkingState,
  /**
   * What the self-check finds in the cut RIGHT NOW that this run is answerable for — one
   * line per finding, from `critic.ts#standingFindings`.
   *
   * A parameter rather than something derived here, because the briefing is pure over the
   * ledger and the ledger holds no timeline. The caller has the working project.
   */
  standing: readonly string[] = [],
  /**
   * The plan the model wrote with `update_plan` (`kernel/model-plan.ts`), which the
   * conductor holds the run to. A parameter for the same reason as `standing`: it lives in
   * the conductor's state, not in the task ledger.
   */
  modelPlan?: readonly ModelPlanItem[],
  /**
   * How much of the cut the run's looks have shown. Absent when the run cannot look or there
   * is no picture to look at. A parameter for the same reason as `standing`: the ledger knows
   * neither the model nor the timeline.
   */
  coverage?: CutCoverage,
  /**
   * The request carries the run history and nothing was dropped from it
   * (`run-history.ts#holdsWholeRun`, ADR 0213). It then shows every read and edit already, so
   * ALREADY APPLIED is left out, ESTABLISHED keeps only facts the history never showed, and a
   * FAILED row is capped. A result cleared for room does not matter here: its call and recall
   * handle stay in the history. Once a whole entry is dropped this is false, and the sections
   * come back in full, because they are then the only record of it.
   */
  historyHoldsRun = false,
): string {
  const sections: string[] = [];
  // Is this text just the editor's request back again?
  //
  // The conductor seeds the objective, its single acceptance criterion, the committed
  // plan's single decision and the run's single objective ALL from `userPrompt`, before
  // any turn runs. So a briefing rendered naively printed the same sentence five times
  // under five headings — WHAT DONE LOOKS LIKE, DECIDED, OBJECTIVES, DO THIS NOW, and the
  // request itself. Repetition is the mild cost. The real one is that "DECIDED" listing
  // the request tells the model that nothing has been decided while claiming something
  // has, and "OBJECTIVES 0/1" restates the request as an unmet checkbox no tool can tick.
  // A heading with nothing behind it is worse than an absent heading: the run reads its
  // own memory as noise and re-derives what it should be carrying forward.
  //
  // Suppressing the echoes is not a substitute for a real interpretation — that needs a
  // seam for the model to write one, tracked separately. It is the honest rendering of
  // the state that exists: the request is known, nothing else is.
  const request = state.objective.request.trim();
  // `isRequestEcho`, not a bare equality: a seeded objective is stored as a bounded
  // excerpt of the request (see `working-state.ts#requestEcho`), and an excerpt says
  // exactly as little as the whole thing did.
  const echoesRequest = (text: string): boolean => isRequestEcho(text, request);
  /**
   * Looser than {@link echoesRequest}: true when the text is the request WRAPPED in
   * something, not only when it equals it.
   *
   * `recoveryAction` composes its instruction as `Do this now: ${objective}. Everything you
   * need is in the run state above.`, and an objective is seeded from `userPrompt` — so the
   * exact-match test above could never see it. Substring, because the wrapper's shape is
   * that module's business and this one should not have to know it.
   */
  const restatesRequest = (text: string): boolean =>
    request.length > 0 && (text.includes(request) || text.includes(requestEcho(request)));

  /**
   * The conditions the run will actually be GRADED on, and the run's own reading of the
   * request when it has one.
   *
   * The outcome and the criteria are two independent things and are gated independently.
   * They were not: the whole section hung on `outcome` being a real interpretation, and a
   * seeded run's outcome is the request echoed back — so a run whose acceptance said "runs
   * about 27.5s", "at least 61 distinct shots" and "sound effects cannot be sourced here"
   * was shown none of them, placed a 47.8-second bed on turn five, and was then failed by
   * the very checks derived from those criteria (run `fc10301a`).
   *
   * `acceptance.ts` derives these deterministically off the request BEFORE the first turn
   * (`orchestrator.ts#critiqueOptions`), and `critic.ts` settles the run against exactly
   * them. Withholding them does not keep the briefing terse — it makes the run
   * unwinnable. The per-criterion `echoesRequest` filter below is what keeps the seeded
   * request out; the outer gate was only ever duplicating it, and losing real criteria to
   * do so.
   */
  const criteria = state.objective.acceptance
    .filter((c) => !echoesRequest(c.description))
    .map((c) => `- ${c.description}`);
  const outcomeLine =
    state.objective.outcome && !echoesRequest(state.objective.outcome)
      ? state.objective.outcome
      : '';
  if (outcomeLine || criteria.length > 0) {
    sections.push(`WHAT DONE LOOKS LIKE\n${[outcomeLine, ...criteria].filter(Boolean).join('\n')}`);
  }

  // Directly under what "done" means, because it is the same question measured against
  // the timeline as it stands. A run that reads its target and its distance from it in
  // one place can correct on the next turn; run `fc10301a` learned both only after its
  // budget was gone, seventeen turns after the edit that decided them.
  //
  // Worded as measurements to weigh, not orders (ADR 0199): a check can be measuring the
  // wrong thing for this edit — run `001be135`'s "cuts land inside a word" was judging a
  // muted soundtrack — and the model is the one that knows the request. These same lines
  // are what the end of the run reports to the editor; nothing here re-opens a finished
  // reply.
  if (standing.length > 0) {
    sections.push(
      `WHERE YOU STAND — what the checks measure in the cut now. Fix what is wrong for this ` +
        `request; a finding that does not apply to it, leave and say why in your reply.\n` +
        standing.map((line) => `- ${line}`).join('\n'),
    );
  }
  // Beside the findings, and not one of them: there is nothing in it to fix.
  const looks = coverage ? cutLooksLine(state, coverage) : '';
  if (looks) sections.push(looks);

  const completed = state.completedStages.length
    ? ` (finished: ${state.completedStages.join(' → ')})`
    : '';
  // While a locked plan is being carried out, the step's size IS its latency. The
  // contract already says independent calls belong in one turn; this repeats it at the
  // point of action, because the median apply step on the recorded Claude runs carried
  // ONE tool call (TRACKING.md §W2 — 87 apply steps, 3.9 s fixed cost each before any
  // thinking). The results now carry where each clip landed (`placement-note.ts`), which
  // is what removes the reason to read between edits.
  const pace = isExecutionStage(state.stage) ? ` ${EXECUTION_PACE}` : '';
  sections.push(`STAGE\nYou are at "${state.stage}"${completed}. Continue from here.${pace}`);

  const facts = historyHoldsRun ? state.facts.filter(isOutsideHistory) : state.facts;
  if (facts.length > 0) {
    sections.push(`ESTABLISHED — do not gather again\n${facts.map(renderFact).join('\n')}`);
  }

  const decisions = committedDecisions(state).filter((d) => !echoesRequest(d.decision));
  if (decisions.length > 0) {
    sections.push(
      `DECIDED — keep unless the stated trigger fires\n${decisions
        .map(
          (d) =>
            `- ${d.decision} [${DECISION_SOURCE_LABEL[d.source]}] (revisit only if: ${d.reconsiderIf})`,
        )
        .join('\n')}`,
    );
  }

  const objectives = state.objectives.filter((o) => !echoesRequest(o.description));
  if (objectives.length > 0) {
    const done = objectives.filter((o) => o.status === 'satisfied').length;
    sections.push(
      `OBJECTIVES (${done}/${objectives.length} satisfied)\n${objectives
        .map((o) => `- [${o.status === 'satisfied' ? 'x' : ' '}] ${o.description}`)
        .join('\n')}`,
    );
  }

  // The model's own plan, whole: `update_plan` takes the whole list on every call, so a
  // model shown part of it would send part of it back (and hear the rest was kept, AL44).
  // Beside OBJECTIVES because it answers the same question — what is left — in the model's
  // words rather than the seed's.
  if (modelPlan && modelPlan.length > 0) {
    sections.push(
      `YOUR PLAN — keep it current with update_plan (send every item each call)\n${modelPlanBriefingLines(
        modelPlan,
      ).join('\n')}`,
    );
  }

  const succeeded = state.operations.filter((o) => o.status === 'succeeded');
  const failed = state.operations.filter((o) => o.status === 'failed');
  if (succeeded.length > 0 && !historyHoldsRun) {
    sections.push(`ALREADY APPLIED — do not repeat\n${tallyIntents(succeeded).join('\n')}`);
  }
  if (failed.length > 0) {
    sections.push(
      `FAILED — fix the cause, do not retry unchanged\n${groupFailures(
        failed,
        historyHoldsRun,
      ).join('\n')}`,
    );
  }

  if (state.verifications.length > 0) {
    // The same echo the sections above suppress, with a sharper edge.
    //
    // Objectives are seeded from `userPrompt`, and the verify fold records one verification
    // per objective with `criterion: objective.description`. So a run whose objective is
    // still the raw request rendered its deterministic Critic pass as:
    //
    //   - PASS hey can you enhance the experience of captions… and add prper effects — All
    //     checks passed.
    //
    // The observed run that produced that line had called no effect or transition tool at
    // all. The checks that passed are timeline-consistency checks; they cannot know whether
    // effects were added, and stating the request back as the thing that PASSED tells the
    // model its whole compound job is done. This is exactly the overclaim the contract's
    // CLAIMS OF COMPLETION rule forbids the model from making — arriving through the run's
    // own memory, where that rule cannot reach it.
    //
    // Naming the real scope keeps the signal (the checks did pass, and a FAIL here still
    // matters) without laundering it into a claim about the request.
    const renderVerification = (v: VerificationRecord): string => {
      const criterion = echoesRequest(v.criterion)
        ? 'the timeline consistency checks (NOT the request itself)'
        : v.criterion;
      return `- ${v.passed ? 'PASS' : 'FAIL'} ${criterion}${v.detail ? ` — ${v.detail}` : ''}`;
    };
    sections.push(`VERIFIED\n${state.verifications.map(renderVerification).join('\n')}`);
  }

  if (state.blockedOn) {
    sections.push(
      `BLOCKED\n${state.blockedOn.reason}${
        state.blockedOn.missing ? ` (missing: ${state.blockedOn.missing})` : ''
      }`,
    );
  }

  // While the model's plan has work open, the next step IS the next item: the model named
  // it, in the request's own terms, and the run will not end while it is open. Preferred
  // over a ledger-derived action, which can only name the seeded objective.
  const planItem = modelPlan ? nextOpenItem(modelPlan) : undefined;
  if (planItem) {
    sections.push(`DO THIS NOW\n${planItemLabel(planItem)}`);
  } else if (state.nextAction) {
    // The fifth echo, and the one this filter was missing.
    //
    // `recoveryAction` builds its instruction from the first outstanding objective, and an
    // objective is seeded from `userPrompt` — so a run whose objective was never re-read
    // rendered "DO THIS NOW" as the editor's entire request, verbatim, appended to the same
    // request the model is already holding. In a captured run that brief was ~7,000 tokens,
    // re-sent every turn, under a heading whose whole job is to name ONE concrete step
    // ("deliberately deterministic and prose-free", `kernel/loop-detector.ts`).
    //
    // Worse than the tokens: recovery fires precisely when the loop detector has decided the
    // run is not progressing, and telling a stalled run to "do this now: [everything]" is
    // the least useful thing that heading can say. Suppressed like the four sections above —
    // the request is already the last thing in the prompt.
    if (!restatesRequest(state.nextAction.action)) {
      sections.push(
        `DO THIS NOW\n${state.nextAction.action}${
          state.nextAction.toolHint ? ` (use ${state.nextAction.toolHint})` : ''
        }`,
      );
    }
  }

  // Nothing established yet — say nothing rather than print empty headings.
  if (sections.length <= 1 && state.facts.length === 0 && !state.objective.outcome) return '';

  return [
    '',
    '',
    'RUN STATE — this run is already in progress. Continue it; do not restart your',
    historyHoldsRun
      ? 'analysis, and do not repeat a read or an edit the run history above already shows.'
      : 'analysis, and do not repeat anything listed as established or applied.',
    // The briefing is written in the imperative second person, and a model told to
    // "continue from here" opens its reply by saying so ("I'll continue from the interpret
    // stage…"). That sentence is this machinery talking to itself in front of the editor,
    // and because the reply text is also the patch reason it gets persisted into the edit
    // history. The prohibition lives here, attached to the text that provokes it, rather
    // than only in the distant mode contract (kernel/narration.ts).
    'This section is PRIVATE working state, not something the editor can see. Never',
    'mention it, the stage, the turn, or the fact that you are resuming — no "continuing',
    'from…", no "picking up where the run left off". Write only about the video.',
    '',
    ...sections.join('\n\n').split('\n'),
  ].join('\n');
}
