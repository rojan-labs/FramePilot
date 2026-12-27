import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Clip, Project, TranscriptWord } from '@framepilot/timeline-schema';
import { applyProjectPatch } from '@framepilot/editor-core';
import { spokenFillerNote } from './filler-words.js';
import { ToolInvocationError, operationsForCall } from './tool-dispatch.js';

const WORD_SECONDS = 0.3;
const PAUSE_SECONDS = 0.5;

/** `said` as a transcript: words back to back, with `(pause)` leaving a gap. */
function transcriptOf(said: string, start = 0): TranscriptWord[] {
  let at = start;
  return said.split(' ').flatMap((word) => {
    if (word === '(pause)') {
      at += PAUSE_SECONDS;
      return [];
    }
    const from = at;
    at += WORD_SECONDS;
    return [{ word, start: from, end: at, assetId: 'interview' }] as TranscriptWord[];
  });
}

const clip = (id: string, start: number, sourceStart: number, length: number): Clip =>
  ({
    id,
    assetId: 'interview',
    trackId: 'v1',
    start,
    end: start + length,
    sourceStart,
    sourceEnd: sourceStart + length,
    effects: [],
    keyframes: [],
  }) as unknown as Clip;

function projectSaying(transcript: TranscriptWord[], clips = [clip('a', 0, 0, 20)]): Project {
  return {
    id: 'p',
    name: 'Interview',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [{ id: 'interview', path: 'interview.mp4', kind: 'video', durationSeconds: 60 }],
    folders: [],
    timeline: { revision: 0, tracks: [{ id: 'v1', type: 'video', clips }] },
    transcript,
    markers: [],
    aiMemory: {},
    history: [],
  } as unknown as Project;
}

const cut = (project: Project, args: Record<string, unknown> = {}) =>
  operationsForCall({ id: 'c', name: 'remove_filler_words', arguments: args }, { project });

const nothing = (project: Project, args: Record<string, unknown> = {}): ToolInvocationError => {
  try {
    cut(project, args);
  } catch (error) {
    if (error instanceof ToolInvocationError) return error;
  }
  throw new Error('expected the call to change nothing');
};

const FIXTURE = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../tests/fixtures/spoken-fillers.json', import.meta.url)),
    'utf8',
  ),
) as { cases: { said: string; filler: string[] }[] };

describe('which spoken phrases are filler', () => {
  it.each(FIXTURE.cases)('"$said" → $filler', ({ said, filler }) => {
    const message = nothing(projectSaying(transcriptOf(said))).message;
    const named = [...message.matchAll(/\d+(?:\.\d+)?s "([^"]+)" \(/g)].map((match) => match[1]);
    expect(named).toEqual(filler);
  });
});

// The interview of the 2026-12-24 runs: no hesitation sounds, and "you know" and "kind of" left in
// five of six cuts whose brief said to remove the filler, because the tool only said "none found".
const HEARD: TranscriptWord[] = [
  ["it's", 160.68, 160.86],
  ['kind', 160.86, 160.98],
  ['of', 160.98, 161.08],
  ['like', 161.08, 161.26],
  ['it', 161.26, 161.4],
  ['was', 161.4, 161.56],
  ['our,', 161.56, 161.76],
  ['you', 162.0, 162.1],
  ['know,', 162.1, 162.28],
  ['our', 162.42, 162.6],
  ['Super', 162.6, 162.9],
  ['Bowl', 162.9, 163.2],
].map(([word, start, end]) => ({ word, start, end, assetId: 'interview' })) as TranscriptWord[];
const interview = (): Project => projectSaying(HEARD, [clip('a', 10, 160, 5)]);

describe('remove_filler_words on spoken filler', () => {
  it('cuts none of it by default, and says what is there and how to take it out', () => {
    const error = nothing(interview());
    expect(error.code).toBe('nothing_to_change');
    expect(error.message).toBe(
      'No hesitation sounds on the timeline (um, umm, uh, uhh, uhm, er, erm, ah, ahh, hmm, hm, ' +
        'mm, mhm), so nothing was cut. 2 spoken-filler phrases found: 10.86s "kind of" ' +
        '(it\'s [kind of] like it was); 12s "you know" (it was our, [you know,] our Super Bowl). ' +
        'To cut them, pass spokenFillers with the seconds of the ones that are only filler here, ' +
        'or "all".',
    );
    expect(error.editorSummary).toBe('no "um"s or "uh"s were found');
  });

  it('cuts only the ones named, on the edges of the words either side', () => {
    expect(cut(interview(), { spokenFillers: [12] })).toEqual([
      // "our," ends at 11.76 and "our" starts at 12.42; the phrase is 12.00-12.28 plus 0.04 s.
      { type: 'ripple_delete', trackId: 'v1', start: 359 / 30, end: 370 / 30 },
    ]);
    // "kind of" touches both neighbours, so the cut is exactly its own words.
    expect(cut(interview(), { spokenFillers: ['10.9'] })).toEqual([
      { type: 'ripple_delete', trackId: 'v1', start: 326 / 30, end: 332 / 30 },
    ]);
  });

  it('cuts them all, last to first, when asked to', () => {
    const starts = cut(interview(), { spokenFillers: 'all' }).map((op) =>
      Math.round((op as { start: number }).start * 30),
    );
    expect(starts).toEqual([359, 326]);
  });

  it('refuses a time with no filler at it, naming the ones there are', () => {
    const error = nothing(interview(), { spokenFillers: [12, 14] });
    expect(error.code).toBe('invalid_args');
    expect(error.message).toContain('no spoken filler at 14s');
    expect(error.message).toContain('10.86s "kind of"');
  });

  it('finds nothing left once they are cut, and does not offer them again', () => {
    const project = interview();
    const after = applyProjectPatch(project, {
      patchId: 'p1' as never,
      createdBy: 'agent',
      reason: 'fillers',
      operations: cut(project, { spokenFillers: 'all' }),
    });
    const error = nothing(after, { spokenFillers: 'all' });
    expect(error.code).toBe('nothing_to_change');
    expect(error.message).not.toContain('found:');
    expect(error.editorSummary).toBe('no filler words were found');
  });

  it('tells a call that cut the sounds what spoken filler is still in', () => {
    const project = projectSaying(transcriptOf('Um, it was our, you know, our Super Bowl'));
    expect(cut(project)).toHaveLength(1);
    expect(spokenFillerNote('remove_filler_words', project, {})).toBe(
      ' · 1 spoken-filler phrase is still in: 1.2s "you know" (it was our, [you know,] our Super ' +
        'Bowl). To cut them, pass spokenFillers with the seconds of the ones that are only ' +
        'filler here, or "all".',
    );
    // The call already chose, or was about something else.
    expect(spokenFillerNote('remove_filler_words', project, { spokenFillers: [3] })).toBe('');
    expect(spokenFillerNote('remove_silences', project, {})).toBe('');
  });

  it('cuts the same moment from every track that plays the recording', () => {
    const project = interview();
    const [video] = project.timeline.tracks;
    const linked = {
      ...project,
      timeline: {
        ...project.timeline,
        tracks: [
          video!,
          {
            ...video!,
            id: 'a1',
            type: 'audio' as const,
            clips: [{ ...video!.clips[0]!, id: 'b', trackId: 'a1' }],
          },
        ],
      },
    } as Project;
    expect(
      cut(linked, { spokenFillers: [12] }).map((op) => (op as { trackId: string }).trackId),
    ).toEqual(['v1', 'a1']);
    expect(nothing(linked).message).toContain('2 spoken-filler phrases found');
  });

  it('reads the sound that is heard, and cuts the picture with it', () => {
    const fixture = JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL('../../../tests/fixtures/sound-alone/filler-in-overhang.json', import.meta.url),
        ),
        'utf8',
      ),
    ) as { project: Project; cuts: unknown };
    expect(cut(fixture.project)).toEqual(fixture.cuts);
  });
});

describe('the words list', () => {
  it('takes a phrase', () => {
    expect(cut(interview(), { words: ['you know'] })).toHaveLength(1);
  });

  it('matches words written in another script instead of every one of them', () => {
    const project = projectSaying(transcriptOf('तो यह मतलब अच्छा है'));
    expect(cut(project, { words: ['मतलब'] })).toEqual([
      { type: 'ripple_delete', trackId: 'v1', start: 18 / 30, end: 27 / 30 },
    ]);
  });

  it('never cuts past two fillers into the word after them when their breaths overlap', () => {
    const close = [
      { word: 'um', start: 1, end: 1.2 },
      { word: 'uh', start: 1.25, end: 1.5 },
      { word: 'we', start: 1.5, end: 1.8 },
    ].map((word) => ({ ...word, assetId: 'interview' })) as TranscriptWord[];
    expect(cut(projectSaying(close))).toEqual([
      { type: 'ripple_delete', trackId: 'v1', start: 29 / 30, end: 45 / 30 },
    ]);
  });
});
