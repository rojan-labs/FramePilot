/**
 * What the model is told when a transcript's word times are old estimates (issue #179).
 *
 * Local speech-to-text estimated word times until 2026-10-03 and has measured them since. A
 * project saved before then keeps the estimates, and the word-edge checks read them as facts.
 *
 * Word `i` of the interview runs `0.4·i → 0.4·i + 0.3` s. The old transcript carries the same
 * words with every third start 10 ms later, which is all the recogniser needs to see.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { buildContext } from './context-builder.js';
import { critique, type CheckId, type CriticCheck } from './critic.js';
import { heardWordsNote } from './heard-speech.js';
import { summarizeReadResult } from './orchestrator.js';
import { getTool } from './tool-registry.js';
import type { ToolContext } from './tool-context.js';

const TAKE =
  'We trained for months. And when the crew first flipped the switch it worked. ' +
  'The MER as a whole got us there and it was our Super Bowl yesterday. And then we went home.';

const words = (assetId: string, made: 'before the fix' | 'today') =>
  TAKE.split(' ').map((word, i) => ({
    word,
    start: Math.round(i * 40 + (made === 'today' || i % 3 !== 0 ? 0 : 1)) / 100,
    end: Math.round(i * 40 + 30) / 100,
    assetId,
    confidence: null,
    speaker: null,
  }));

const OLD = words('interview', 'before the fix');
const CURRENT = words('interview', 'today');

const clip = (
  id: string,
  start: number,
  sourceStart: number,
  sourceEnd: number,
  assetId = 'interview',
): Record<string, unknown> => ({
  id,
  trackId: 'v1',
  assetId,
  start,
  end: Math.round((start + sourceEnd - sourceStart) * 1000) / 1000,
  sourceStart,
  sourceEnd,
  effects: [],
  keyframes: [],
});

const project = (
  transcript: readonly Record<string, unknown>[],
  clips: readonly Record<string, unknown>[] = [],
): Project =>
  parseProject({
    id: 'p',
    name: 'Interview',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [
      { id: 'interview', path: 'media/interview.mp4', kind: 'video', durationSeconds: 60 },
      { id: 'second', path: 'media/second.mp4', kind: 'video', durationSeconds: 60 },
    ],
    timeline: { tracks: [{ id: 'v1', type: 'video', clips }], revision: 1 },
    transcript,
    aiMemory: {},
    history: [],
  });

const context = (on: Project): string =>
  buildContext({ project: on, userPrompt: 'cut the interview down' })[1]?.content ?? '';

const checkOf = (on: Project, id: CheckId): CriticCheck =>
  critique(on).checks.find((found) => found.id === id)!;

describe('the project view', () => {
  it('names the footage whose word times are estimates, and what measures them', () => {
    expect(context(project(OLD))).toContain(
      'Word times are old estimates for interview.mp4 (interview): it was transcribed before ' +
        'FramePilot measured when each word is spoken. A word can start a few tenths of a ' +
        'second away from the time given for it, and seconds away over noise. Transcribing it ' +
        'again measures them. Captions already on the timeline keep their own text and times ' +
        'until they are made again.',
    );
  });

  it('says nothing about a current transcript', () => {
    expect(context(project(CURRENT))).not.toContain('Word times are old estimates');
  });
});

describe('get_mapped_transcript', () => {
  const read = (on: Project): string =>
    summarizeReadResult(
      'get_mapped_transcript',
      getTool('get_mapped_transcript')!.read!({}, { project: on } as ToolContext),
    ).split('\n')[0]!;

  it('says on its first line that the times are estimates', () => {
    expect(read(project(OLD, [clip('a', 0, 0, 1.6)]))).toContain(
      'word times for interview are old estimates, transcribing it again measures them',
    );
  });

  it('says nothing when the words it returns were measured', () => {
    expect(read(project(CURRENT, [clip('a', 0, 0, 1.6)]))).not.toContain('estimates');
    const mixed = project([...OLD, ...words('second', 'today')], [clip('a', 0, 0, 1.6, 'second')]);
    expect(read(mixed)).not.toContain('estimates');
  });
});

describe('the edit result', () => {
  it('says the edges it describes are approximate', () => {
    const placed = [clip('close', 0, 5.6, 12)];
    expect(heardWordsNote(project(OLD), project(OLD, placed))).toBe(
      ' · plays: close "The MER as a whole … our Super Bowl yesterday. And" ' +
        '(ends 1 word into the next sentence)' +
        '; word times here are old estimates, so where words fall at these edges is approximate',
    );
    expect(heardWordsNote(project(CURRENT), project(CURRENT, placed))).not.toContain('estimates');
  });
});

describe('the checks on words at an edit', () => {
  const GUESS =
    'The word times here are estimates from an older transcription, so this is a guess, not a ' +
    'measurement. Transcribe the footage again to measure it.';
  // The first clip stops at 1.0 s, inside "for" (0.8 to 1.1 s); the next opens on "The".
  const cut = [clip('a', 0, 0, 1), clip('b', 1, 5.6, 7.1)];

  it('does not fail a cut on an estimated time', () => {
    const found = checkOf(project(OLD, cut), 'word_severed');
    expect(found.status).toBe('warn');
    expect(found.detail).toBe(`1 cut may land inside a word: frame 30 = 1s ("for"). ${GUESS}`);
  });

  it('still fails the same cut on a measured one', () => {
    const found = checkOf(project(CURRENT, cut), 'word_severed');
    expect(found.status).toBe('fail');
    expect(found.detail).toContain('1 cut(s) land inside a word: frame 30 = 1s ("for")');
    expect(found.detail).not.toContain('estimates');
  });

  it('fails only the measured cuts when a project mixes both', () => {
    const mixed = project(
      [...OLD, ...words('second', 'today')],
      [...cut, clip('c', 2.5, 0, 1, 'second'), clip('d', 3.5, 5.6, 7.1, 'second')],
    );
    const found = checkOf(mixed, 'word_severed');
    expect(found.status).toBe('fail');
    expect(found.detail).toContain('1 cut(s) land inside a word: frame 105 = 3.5s ("for")');
    expect(found.detail).toContain(
      '1 more cut may land inside a word: frame 30 = 1s ("for"). Some of this footage has word ' +
        'times estimated by an older transcription, so what is said about its words is a guess, ' +
        'not a measurement. Transcribe it again to measure them.',
    );
  });

  it('says a stray word and an open edge are guesses', () => {
    const stray = checkOf(project(OLD, [clip('close', 0, 5.6, 12)]), 'stray_words');
    expect(stray.status).toBe('warn');
    expect(stray.detail).toContain('runs 1 word into the next sentence');
    expect(stray.detail).toContain(GUESS);

    const open = checkOf(project(OLD, [clip('a', 0, 0, 1)]), 'word_severed');
    expect(open.status).toBe('warn');
    expect(open.detail).toContain('stops inside "for"');
    expect(open.detail).toContain(GUESS);
  });

  it('does not pass clean edges as measured either', () => {
    const clean = [clip('a', 0, 0, 1.5)];
    expect(checkOf(project(OLD, clean), 'word_severed')).toMatchObject({
      status: 'pass',
      detail: `Speech starts and stops between words. ${GUESS}`,
    });
    expect(checkOf(project(OLD, clean), 'stray_words').detail).toContain(GUESS);
    expect(checkOf(project(CURRENT, clean), 'word_severed').detail).not.toContain('estimates');
  });
});
