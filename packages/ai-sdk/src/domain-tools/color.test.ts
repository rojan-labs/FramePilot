import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import type { Operation } from '@framepilot/editor-core';
import { COLOR_TOOLS } from './color.js';

const gradeTool = COLOR_TOOLS.find((tool) => tool.name === 'apply_color_grade')!;

describe('apply_color_grade', () => {
  it('grades the whole clip beside a grade a mask limits, never inside the mask (#159)', () => {
    const projectWith = (masks: unknown[]): Project =>
      ({
        timeline: {
          tracks: [
            {
              id: 'v1',
              clips: [
                {
                  id: 'shot',
                  effects: [{ id: 'grade_shot', type: 'color_grade', params: { exposure: -0.6 } }],
                  masks,
                },
              ],
            },
          ],
        },
      }) as unknown as Project;
    const idFor = (project: Project): string => {
      const [op] = gradeTool.buildOps!(
        { clipId: 'shot', params: { exposure: 0.2 } },
        { project },
      ) as Operation[];
      return op?.type === 'apply_color_grade' ? op.effect.id : '';
    };
    expect(idFor(projectWith([]))).toBe('grade_shot');
    expect(
      idFor(projectWith([{ id: 'm', target: { kind: 'effect', effectId: 'grade_shot' } }])),
    ).toBe('grade_shot_2');
  });
});
