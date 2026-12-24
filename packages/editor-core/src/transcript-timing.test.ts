/**
 * Recognising a transcript whose word times were estimated, not measured (issue #179).
 *
 * The real transcript is `mission-podcast`'s: 1464 words the local engine wrote before the fix.
 * The fixture was built by hand and dropped the two empty fields the engine sends, so the tests
 * put them back.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProject, type TranscriptWord } from '@framepilot/timeline-schema';
import { applyProjectOperation } from './project-operations.js';
import { assetsWithEstimatedWordTimes } from './transcript-timing.js';

/** A word as `/transcribe` returns it for the local provider. */
const local = (
  word: string,
  start: number,
  end: number,
  assetId = 'interview',
): TranscriptWord => ({
  word,
  start,
  end,
  assetId,
  confidence: null,
  speaker: null,
});

/** The same word as a hosted provider returns it: no empty fields. */
const hosted = (word: string, start: number, end: number): TranscriptWord => ({
  word,
  start,
  end,
  assetId: 'interview',
});

/** Old times: any hundredth of a second. */
const OLD = [
  local('We', 0.13, 0.31),
  local('trained', 0.31, 0.77),
  local('for', 0.77, 0.94),
  local('months.', 0.94, 1.55),
];

/** Current times: even hundredths. */
const CURRENT = [
  local('We', 0.18, 0.34),
  local('trained', 0.34, 0.8),
  local('for', 0.8, 0.96),
  local('months.', 0.96, 1.5),
];

describe('assetsWithEstimatedWordTimes', () => {
  it('recognises a real transcript saved before the fix', () => {
    const saved = JSON.parse(
      readFileSync(
        new URL(
          '../../../tests/fixtures/mission/projects/mission-podcast.fp.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { transcript: { word: string; start: number; end: number }[] };
    const words = saved.transcript.map(({ word, start, end }) => local(word, start, end));
    expect(words).toHaveLength(1464);
    expect(assetsWithEstimatedWordTimes(words)).toEqual(['interview']);
  });

  it('leaves a current transcript alone', () => {
    expect(assetsWithEstimatedWordTimes(CURRENT)).toEqual([]);
  });

  it('allows the few odd starts the current engine writes when it separates two words', () => {
    // 21 of 312 starts on the noisiest current transcript measured.
    const words = Array.from({ length: 312 }, (_, i) =>
      local(`w${String(i)}`, i * 0.4 + (i % 15 === 7 ? 0.01 : 0), i * 0.4 + 0.3),
    );
    expect(assetsWithEstimatedWordTimes(words)).toEqual([]);
  });

  it('accepts a word that lasts exactly as long as the current engine allows', () => {
    // 1.56 - 0.16 is a hair over 1.4 in floating point.
    expect(assetsWithEstimatedWordTimes([local('I', 0.16, 1.56)])).toEqual([]);
  });

  it('recognises a transcript too short to judge by its starts from an impossible word', () => {
    // Real: two words over 30 s of near silence, both on even hundredths.
    expect(
      assetsWithEstimatedWordTimes([local('Thank', 0, 13.62), local('you.', 13.62, 29.98)]),
    ).toEqual(['interview']);
    // The 25-second full stop from the NASA recording.
    expect(assetsWithEstimatedWordTimes([local('.', 0.02, 24.96)])).toEqual(['interview']);
  });

  it('never judges a hosted transcript, whatever its times look like', () => {
    expect(
      assetsWithEstimatedWordTimes(OLD.map((word) => hosted(word.word, word.start, word.end))),
    ).toEqual([]);
  });

  it('names only the footage affected when a project mixes old and new', () => {
    const second = CURRENT.map((word) => ({ ...word, assetId: 'broll' }));
    expect(assetsWithEstimatedWordTimes([...second, ...OLD])).toEqual(['interview']);
  });

  it('survives a save, and clears when the footage is transcribed again', () => {
    const project = parseProject(
      JSON.parse(
        JSON.stringify({
          id: 'p',
          name: 'Interview',
          version: 1,
          fps: 30,
          resolution: { width: 1920, height: 1080 },
          assets: [{ id: 'interview', path: 'media/interview.mp4', kind: 'video' }],
          timeline: { tracks: [] },
          transcript: OLD,
        }),
      ),
    );
    expect(assetsWithEstimatedWordTimes(project.transcript)).toEqual(['interview']);

    const after = applyProjectOperation(project, { type: 'set_transcript', words: CURRENT });
    expect(after.transcript.map((word) => word.start)).toEqual([0.18, 0.34, 0.8, 0.96]);
    expect(assetsWithEstimatedWordTimes(after.transcript)).toEqual([]);
  });
});
