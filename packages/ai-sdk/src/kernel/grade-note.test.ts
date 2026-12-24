/** What the result of an edit to a shot's colour says is now on it (`grade-note.ts`, #159). */
import { describe, expect, it } from 'vitest';
import type { AnyOperation } from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { gradeNote } from './grade-note.js';

type Grades = Record<string, Record<string, number>>;

/** One clip per entry: its grades by id, and its masks (top first) as `[id, name, gradeId]`. */
function project(
  clips: Record<string, { grades: Grades; masks?: readonly [string, string, string][] }>,
): Project {
  return {
    timeline: {
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: Object.entries(clips).map(([id, { grades, masks = [] }]) => ({
            id,
            keyframes: [],
            effects: Object.entries(grades).map(([effectId, params]) => ({
              id: effectId,
              type: 'color_grade',
              params,
              keyframes: [],
            })),
            masks: masks.map(([maskId, name, effectId]) => ({
              id: maskId,
              name,
              kind: 'ellipse',
              enabled: true,
              target: { kind: 'effect', effectId },
            })),
          })),
        },
      ],
    },
  } as unknown as Project;
}

const touching = (...clipIds: string[]): AnyOperation[] =>
  clipIds.map((clipId) => ({ type: 'add_mask', clipId }) as unknown as AnyOperation);

const BASE = { base: { temperature: 0.2 } };

describe('gradeNote', () => {
  it('states the base grade and each correction in drawing order, with the mask to name', () => {
    const before = project({ a: { grades: BASE } });
    const after = project({
      a: {
        grades: { ...BASE, sky: { exposure: -0.6 }, face: { exposure: 0.5, shadows: 0.1 } },
        masks: [
          ['m2', 'Face', 'face'],
          ['m1', 'Gradient 1', 'sky'],
        ],
      },
    });
    expect(gradeNote(touching('a'), before, after)).toBe(
      ' · colour now: a base grade (temperature +0.2), then 2 masked corrections in order: ' +
        '"Gradient 1" m1 (exposure -0.6), "Face" m2 (exposure +0.5, shadows +0.1)',
    );
  });

  it('says a shot has no base grade, and that the last correction is gone', () => {
    const one = project({ a: { grades: { sky: { exposure: -0.6 } }, masks: [['m1', '', 'sky']] } });
    const none = project({ a: { grades: {} } });
    expect(gradeNote(touching('a'), none, one)).toBe(
      ' · colour now: a no base grade, then 1 masked correction: m1 (exposure -0.6)',
    );
    expect(gradeNote(touching('a'), one, none)).toBe(
      ' · colour now: a no base grade, no masked corrections left',
    );
  });

  it('is silent on a shot without corrections, and on one the edit left as it was', () => {
    const plain = project({ a: { grades: BASE } });
    const warmer = project({ a: { grades: { base: { temperature: 0.4 } } } });
    expect(gradeNote(touching('a'), plain, warmer)).toBe('');
    const corrected = project({
      a: { grades: { sky: { exposure: -0.6 } }, masks: [['m', '', 'sky']] },
    });
    expect(gradeNote(touching('a'), corrected, corrected)).toBe('');
  });
});
