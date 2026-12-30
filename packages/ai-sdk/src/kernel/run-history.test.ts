/** What an edit run remembers of itself, and what it lets go of first (ADR 0213). */
import { describe, expect, it } from 'vitest';
import {
  CLEARED_RESULT_MARKER,
  HISTORY_PICTURE_CEILING_TOKENS,
  HISTORY_TEXT_CEILING_TOKENS,
  HISTORY_TEXT_FLOOR_TOKENS,
  RunHistory,
  clearResult,
  clearedWithHandle,
  historyBudget,
  type HistoryStep,
  type TurnPicture,
} from './run-history.js';
import { estimateImageTokens } from '../references/images.js';
import { renderFull, type ProjectState } from './project-state-log.js';
import { estimateTokens } from '../context-builder.js';

const ROOMY = { textTokens: 1_000_000, pictureTokens: 1_000_000 };
const NO_EDITS = { count: 0, landed: false };
const ONE_EDIT = { count: 1, landed: true };

const picture = (name: string, timelineSeconds?: readonly number[]): TurnPicture => ({
  editsBefore: 0,
  image: {
    mediaType: 'image/jpeg',
    base64: name,
    label: name,
    width: 1280,
    height: 720,
    ...(timelineSeconds ? { timelineSeconds } : {}),
  },
});
const PICTURE_TOKENS = estimateImageTokens(picture('any').image);

const step = (n: number, over: Partial<HistoryStep> = {}): HistoryStep => ({
  step: n,
  notes: [`Did thing ${n}`],
  edits: NO_EDITS,
  ...over,
});

const imagesOf = (history: RunHistory): string[] =>
  history.messages().flatMap((m) => (m.images ?? []).map((image) => image.base64));
const textOf = (history: RunHistory): string =>
  history
    .messages()
    .map((m) => m.content)
    .join('\n');

describe('clearResult and a handle an edit retired', () => {
  const words = 'clip_a on main '.repeat(20);

  it('offers a recall only of a handle that still opens', () => {
    const opens = (handle: string) => handle === 'ev_1';
    expect(clearResult(`Read → ${words} [ev_1]`, opens)).toBe(
      `Read → ${clearedWithHandle('ev_1')}`,
    );
    expect(clearResult(`Read → ${words} [ev_2]`, opens)).toBe(`Read → ${CLEARED_RESULT_MARKER}`);
  });

  it('keeps the handle of a repeated read', () => {
    expect(clearResult(`Read → ${words} [ev_3, unchanged since you last read it]`)).toBe(
      `Read → ${clearedWithHandle('ev_3')}`,
    );
  });
});

describe('clearResult', () => {
  const candidates = '8474600 · Video · 0:08 · 1080×1920 · by RDNE; '.repeat(10);

  it('keeps the call and the handle that opens the result again', () => {
    expect(clearResult(`Search stock → ${candidates} [ev_4]`)).toBe(
      `Search stock → ${clearedWithHandle('ev_4')}`,
    );
  });

  it('says to read again when there is no handle', () => {
    expect(clearResult(`Read the timeline → ${candidates}`)).toBe(
      `Read the timeline → ${CLEARED_RESULT_MARKER}`,
    );
  });

  it('leaves an edit, a short result and the answer of the editor alone', () => {
    const notes = [
      'Trimmed Intro.mp4 · 0s–3.2s',
      'Read the selected range → {"start":1,"end":2}',
      `Asked "Which take?" → they answered: "${'the second one. '.repeat(20)}"`,
    ];
    expect(notes.map((note) => clearResult(note))).toEqual(notes);
  });
});

describe('captions', () => {
  it('uses the short caption when the result already says what the label would', () => {
    const history = new RunHistory(true);
    const seen = picture('12 moments of the edit, tile by tile');
    history.record(
      step(1, {
        pictures: [{ ...seen, image: { ...seen.image, historyCaption: 'sheet 1 of 2' } }],
      }),
    );
    expect(textOf(history)).toContain('1. sheet 1 of 2');
    expect(textOf(history)).not.toContain('tile by tile');
  });
});

describe('historyBudget', () => {
  it('takes a share of the room, inside a ceiling', () => {
    const middling = historyBudget(80_000);
    expect(middling.textTokens + middling.pictureTokens).toBeLessThan(80_000);
    expect(middling.pictureTokens).toBeGreaterThan(PICTURE_TOKENS * 10);
    expect(historyBudget(800_000)).toEqual({
      textTokens: HISTORY_TEXT_CEILING_TOKENS,
      pictureTokens: HISTORY_PICTURE_CEILING_TOKENS,
    });
  });

  it('keeps a floor of words and no older picture when there is no room', () => {
    expect(historyBudget(-5_000)).toEqual({
      textTokens: HISTORY_TEXT_FLOOR_TOKENS,
      pictureTokens: 0,
    });
  });
});

describe('RunHistory', () => {
  it('is empty before the first step', () => {
    expect(new RunHistory(true).messages()).toEqual([]);
  });

  it('keeps the words of the model, marked as its own, in every later request', () => {
    const history = new RunHistory(true);
    history.say(1, 'The yellow spikes at 0:10 show another brand.');
    for (let n = 1; n <= 30; n += 1) {
      history.record(step(n, { notes: [`Read → ${'x'.repeat(4_000)} [ev_${n}]`] }));
    }
    history.fit({ textTokens: 5_000, pictureTokens: 0 });
    expect(textOf(history)).toContain(
      'Step 1, in your words: The yellow spikes at 0:10 show another brand.',
    );
    expect(history.textTokens()).toBeLessThanOrEqual(2_500);
  });

  it('changes no byte of what came before when a step is added', () => {
    const history = new RunHistory(true);
    history.record(step(1, { pictures: [picture('src')] }));
    history.record(step(2, { edits: ONE_EDIT, pictures: [picture('cut', [2])] }));
    history.fit(ROOMY);
    const before = history.messages();
    history.say(3, 'Next.');
    history.record(step(3, { edits: ONE_EDIT }));
    history.fit(ROOMY);
    const after = history.messages();
    const bytes = (messages: typeof before) =>
      messages.map(({ content, images }) => ({ content, images }));
    expect(bytes(after.slice(0, before.length))).toEqual(bytes(before));
    expect(before.filter((m) => m.historyBoundary)).toEqual([before.at(-1)]);
    expect(after.filter((m) => m.historyBoundary)).toEqual([after.at(-1)]);
  });

  it('never lets a playbook go, moves it, or charges it to the budget', () => {
    const body = 'Cut on the breath. '.repeat(400);
    const history = new RunHistory(true);
    history.say(1, 'Reading up.');
    history.pinPlaybook('pacing', body);
    history.record(step(1, { notes: [`Read → ${'x'.repeat(2_000)}`] }));
    const unpinned = history.textTokens();
    expect(history.textTokens('playbook')).toBeGreaterThan(1_500);
    expect(unpinned).toBeLessThan(history.textTokens('playbook'));
    const before = history.messages();
    history.say(2, 'Next.');
    history.pinPlaybook('pacing', body);
    const grown = history.messages();
    expect(grown).toHaveLength(before.length + 1);
    expect(grown.slice(0, 3).map((m) => m.content)).toEqual(before.map((m) => m.content));

    for (let n = 2; n <= 20; n += 1) {
      history.record(step(n, { notes: [`Read → ${'y'.repeat(2_000)}`] }));
    }
    history.fit({ textTokens: 10, pictureTokens: 0 });
    const contents = history.messages().map((m) => m.content);
    expect(contents.filter((content) => content.includes(body))).toHaveLength(1);
    // Step 1's words and result are both gone; the playbook now leads what is left, in order.
    expect(contents[0]).toContain('Playbook you loaded, "pacing"');
    expect(textOf(history)).not.toContain('Reading up.');
    expect(history.playbookCount).toBe(1);
  });

  it('keeps its playbooks across a resume, once each', () => {
    const history = new RunHistory(true);
    history.pinPlaybook('pacing', 'pacing — how to pace\n\nCut on the breath.');
    history.record(step(1));
    const resumed = new RunHistory(true);
    resumed.restore(history.lines());
    expect(resumed.messages()).toEqual(history.messages());
    expect(resumed.hasPlaybook('pacing')).toBe(true);
    resumed.pinPlaybook('pacing', 'pacing — how to pace\n\nCut on the breath.');
    expect(resumed.playbookCount).toBe(1);
    expect(textOf(resumed).split('Cut on the breath.')).toHaveLength(2);
    resumed.fit({ textTokens: 0, pictureTokens: 0 });
    expect(textOf(resumed)).toContain('Cut on the breath.');
  });

  it('lets a superseded picture of the cut go before a picture of the source', () => {
    const history = new RunHistory(true);
    history.record(step(1, { pictures: [picture('source')] }));
    history.record(step(2, { pictures: [picture('old cut', [4])] }));
    history.record(step(3, { edits: ONE_EDIT }));
    history.record(step(4, { pictures: [picture('cut now', [4])] }));
    history.fit({ ...ROOMY, pictureTokens: PICTURE_TOKENS * 2.9 });
    // Down to the budget's half would take the source too, were it not older than the newest.
    expect(imagesOf(history)).toEqual(['cut now']);
    expect(textOf(history)).toContain('Seen then, no longer shown: old cut (the cut as this run');

    const roomier = new RunHistory(true);
    for (let n = 1; n <= 4; n += 1) roomier.record(step(n, { pictures: [picture(`s${n}`)] }));
    for (let n = 5; n <= 8; n += 1) roomier.record(step(n, { pictures: [picture(`c${n}`, [1])] }));
    roomier.record(step(9, { edits: ONE_EDIT }));
    roomier.fit({ ...ROOMY, pictureTokens: PICTURE_TOKENS * 7.9 });
    // Four superseded looks at the cut go, one source look follows to reach half.
    expect(imagesOf(roomier)).toEqual(['s2', 's3', 's4']);
  });

  it('says which state of the cut a picture shows, and which one is current', () => {
    const history = new RunHistory(true);
    history.record(step(1, { pictures: [picture('first', [1])] }));
    expect(history.currentCutLine()).toBe('');
    history.record(
      step(2, {
        edits: { count: 2, landed: true },
        pictures: [
          { ...picture('midway', [1]), editsBefore: 1 },
          { ...picture('done', [1]), editsBefore: 2 },
        ],
      }),
    );
    history.record(
      step(3, {
        edits: { count: 1, landed: false },
        pictures: [{ ...picture('refused', [1]), editsBefore: 1 }],
      }),
    );
    const text = textOf(history);
    expect(text).toContain('first (the cut as this run found it)');
    expect(text).toContain('midway (the cut partway through the edits of step 2)');
    expect(text).toContain('done (the cut after the edits of step 2)');
    expect(text).toContain('refused (the cut with the edits step 3 proposed, which were not');
    expect(history.currentCutLine()).toContain('The cut now is the cut after the edits of step 2.');
  });

  it('always shows the newest step, even past the budget', () => {
    const history = new RunHistory(true);
    history.record(step(1, { pictures: [picture('a')] }));
    history.record(step(2, { pictures: [picture('b'), picture('c')] }));
    history.fit({ ...ROOMY, pictureTokens: 0 });
    expect(imagesOf(history)).toEqual(['b', 'c']);
  });

  it('compacts once and then holds still for many steps', () => {
    const history = new RunHistory(true);
    const budget = { textTokens: 10_000, pictureTokens: PICTURE_TOKENS * 20 };
    let compactions = 0;
    for (let n = 1; n <= 60; n += 1) {
      history.record(
        step(n, { notes: [`Read → ${'x'.repeat(1_600)} [ev_${n}]`], pictures: [picture(`p${n}`)] }),
      );
      const before = history.messages().map((m) => m.content);
      history.fit(budget);
      const after = history.messages().map((m) => m.content);
      if (after.some((content, i) => content !== before[i])) compactions += 1;
      expect(history.textTokens()).toBeLessThanOrEqual(budget.textTokens);
      expect(history.shownPictureTokens()).toBeLessThanOrEqual(budget.pictureTokens);
    }
    expect(compactions).toBeGreaterThan(1);
    expect(compactions).toBeLessThanOrEqual(10);
  });

  it('holds the whole run until an entry is dropped, not when a result is only cleared', () => {
    const history = new RunHistory(true);
    expect(history.holdsWholeRun).toBe(false);
    for (let n = 1; n <= 12; n += 1) {
      history.record(step(n, { notes: [`Read ${n} → ${'data '.repeat(100)}[ev_${n}]`] }));
    }
    const cleared = history.textTokens() - 1;
    history.fit({ ...ROOMY, textTokens: cleared });
    expect(textOf(history)).toContain(clearedWithHandle('ev_1'));
    expect(history.holdsWholeRun).toBe(true);
    history.fit({ ...ROOMY, textTokens: 10 });
    expect(textOf(history)).toContain('left out for room');
    expect(history.holdsWholeRun).toBe(false);
  });

  it('reports what a fit removed, by part, and nothing when it removed nothing', () => {
    const history = new RunHistory(true);
    for (let n = 1; n <= 12; n += 1) {
      history.record(
        step(n, { notes: [`Read ${n} → ${'data '.repeat(100)}`], pictures: [picture(`p${n}`)] }),
      );
    }
    const nothing = { removedTokenEstimate: 0, removedSections: [] };
    expect(history.fit(ROOMY)).toEqual(nothing);

    const pictureTokens = history.shownPictureTokens();
    const pictures = history.fit({ ...ROOMY, pictureTokens: pictureTokens - 1 });
    expect(pictures).toEqual({
      removedTokenEstimate: pictureTokens - history.shownPictureTokens(),
      removedSections: ['run history pictures'],
    });

    const textTokens = history.textTokens();
    const text = history.fit({ ...ROOMY, textTokens: textTokens - 1 });
    expect(text).toEqual({
      removedTokenEstimate: textTokens - history.textTokens(),
      removedSections: ['run history'],
    });

    // Over budget with only the newest step left to give: nothing goes, so nothing is reported.
    const newest = new RunHistory(true);
    newest.record(step(1, { pictures: [picture('a')] }));
    expect(newest.fit({ textTokens: 0, pictureTokens: 0 })).toEqual(nothing);
  });

  it('does not claim to hold the whole of a resumed run', () => {
    const resumed = new RunHistory(true);
    resumed.restore(['Step 9: Did thing 9']);
    expect(resumed.holdsWholeRun).toBe(false);
  });

  it('gives a model that cannot see no picture and no claim of one', () => {
    const history = new RunHistory(false);
    history.record(step(1, { pictures: [picture('source')] }));
    expect(imagesOf(history)).toEqual([]);
    expect(textOf(history)).not.toContain('source');
  });

  it('comes back from a checkpoint with its words and results, and says the pictures are gone', () => {
    const history = new RunHistory(true);
    history.say(1, 'The swoosh at 0:17.8 has to go.');
    history.steer('keep the intro');
    history.record(
      step(1, { notes: ['Read the bin → two clips [ev_1]'], pictures: [picture('source')] }),
    );
    const resumed = new RunHistory(true);
    resumed.restore(history.lines());
    resumed.record(step(8, { notes: ['Trimmed Intro.mp4'] }));
    const text = textOf(resumed);
    expect(text).toContain('Step 1, in your words: The swoosh at 0:17.8 has to go.');
    expect(text).toContain('Steering: "keep the intro"');
    // The resumed run's evidence store is new, so the old handle would open something else.
    expect(text).toContain('Step 1: Read the bin → two clips\n'.trimEnd());
    expect(text).not.toContain('ev_1');
    expect(text).toContain('Step 1: seen then, no longer shown: source');
    expect(imagesOf(resumed)).toEqual([]);
    // Restored words are still the last to go.
    resumed.record(step(20, { notes: [`Read → ${'x'.repeat(2_000)}`] }));
    resumed.fit({ textTokens: 200, pictureTokens: 0 });
    expect(textOf(resumed)).toContain('The swoosh at 0:17.8');
  });
});

describe('the project in the history', () => {
  /** A layer of `count` clips, the ones in `moved` starting a tenth of a second later. */
  const project = (count: number, ...moved: readonly number[]): ProjectState => [
    {
      kind: 'layers',
      label: 'timeline summary',
      heading: 'Timeline:',
      layers: [
        {
          trackId: 'v1',
          facts: 'video',
          head: 'Layer 1/1 (front, video) "v1"',
          tail: [],
          rows: Array.from({ length: count }, (_, i) => {
            const text = `clip_${i}[${i}${moved.includes(i) ? '.1' : ''}s]`;
            return { key: `clip_${i}`, text, listed: text };
          }),
        },
      ],
    },
  ];
  const CLIPS = 60;
  const copies = (history: RunHistory): string[] =>
    history
      .messages()
      .map((m) => m.content)
      .filter((content) => content.includes('This replaces every earlier copy'));

  it('is sent whole, then as what changed, then not at all', () => {
    const history = new RunHistory(true);
    history.showProject(project(CLIPS));
    history.record(step(1, { edits: ONE_EDIT }));
    const before = history.messages().map((m) => m.content);
    expect(before[0]).toContain(
      `The project as this run begins. This replaces every earlier copy:\n\n${renderFull(project(CLIPS))}`,
    );
    history.showProject(project(CLIPS, 3));
    const after = history.messages();
    expect(after.map((m) => m.content).slice(0, before.length)).toEqual(before);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ historyBoundary: true });
    expect(after.at(-1)!.content).toMatch(/^What changed in the project after step 1\./);
    expect(after.at(-1)!.content).toContain('- "v1" (video): clip_3[3.1s]');
    history.showProject(project(CLIPS, 3));
    expect(history.messages()).toEqual(after);
  });

  it('is sent whole again when the changes are half of it, or have added up to all of it', () => {
    const large = new RunHistory(true);
    large.showProject(project(CLIPS));
    large.showProject(project(CLIPS, ...Array.from({ length: CLIPS / 2 }, (_, i) => i)));
    expect(copies(large)).toHaveLength(2);

    const small = new RunHistory(true);
    small.showProject(project(CLIPS));
    let steps = 0;
    for (; copies(small).length === 1; steps += 1) small.showProject(project(CLIPS, steps));
    expect(steps).toBeGreaterThan(5);
    const changes = small.messages().filter((m) => m.content.startsWith('What changed'));
    expect(changes.length).toBe(steps - 1);
    // Every copy stays until a compaction: taking one out would bill what follows it again.
    expect(small.messages()).toHaveLength(steps + 1);
  });

  it('leaves one full copy after a compaction, at the end', () => {
    const history = new RunHistory(true);
    history.showProject(project(CLIPS));
    for (let n = 1; n <= 12; n += 1) {
      history.record(step(n, { notes: [`Read → ${'x'.repeat(2_000)}`] }));
      history.showProject(project(CLIPS, n));
    }
    history.fit({ ...ROOMY, textTokens: 2_000 });
    expect(history.textTokens('state')).toBe(0);
    history.showProject(project(CLIPS, 12));
    expect(history.messages().filter((m) => /project (after|as)/.test(m.content))).toHaveLength(1);
    expect(copies(history)).toEqual([history.messages().at(-1)!.content]);
  });

  it('is charged beside the text budget and is not something the run did', () => {
    const history = new RunHistory(true);
    history.showProject(project(CLIPS));
    expect(history.textTokens()).toBe(0);
    expect(history.textTokens('state')).toBeGreaterThan(estimateTokens(renderFull(project(CLIPS))));
    expect(history.hasEntries).toBe(false);
    expect(history.holdsWholeRun).toBe(false);
    expect(history.fit({ textTokens: 0, pictureTokens: 0 }).removedSections).toEqual([]);
    expect(copies(history)).toHaveLength(1);
    history.record(step(1));
    expect(history.holdsWholeRun).toBe(true);
  });

  it('is not saved, so a resumed run gets a full copy', () => {
    const history = new RunHistory(true);
    history.showProject(project(CLIPS));
    history.record(step(1));
    history.showProject(project(CLIPS, 1));
    expect(history.lines()).toEqual(['Step 1: Did thing 1']);
    const resumed = new RunHistory(true);
    resumed.restore(history.lines());
    resumed.showProject(project(CLIPS, 1));
    expect(copies(resumed)).toHaveLength(1);
    expect(resumed.messages().at(-1)!.content).toContain(renderFull(project(CLIPS, 1)));
  });
});
