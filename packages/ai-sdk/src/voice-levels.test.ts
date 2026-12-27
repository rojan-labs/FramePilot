import { describe, expect, it } from 'vitest';
import type { Project } from '@framepilot/timeline-schema';
import { makeProject } from './__fixtures__/project.js';
import { describeVoices, voicesQuery } from './voice-levels.js';

const clip = (id: string, trackId: string, start: number, end: number, gainDb?: number) => ({
  id,
  assetId: 'talk',
  trackId,
  start,
  end,
  sourceStart: start,
  sourceEnd: end,
  effects: gainDb === undefined ? [] : [gain(gainDb)],
  keyframes: [],
});

const gain = (gainDb: number) => ({
  id: 'g',
  type: 'audio_gain',
  params: { gainDb },
  keyframes: [] as unknown[],
});

const word = (text: string, start: number, end: number) => ({
  word: text,
  start,
  end,
  assetId: 'talk',
});

/** Three speaking clips of one recording, over a music bed that sings along. */
function conversation(clips = [clip('a', 'v', 0, 4), clip('b', 'v', 4, 8), clip('c', 'v', 8, 12)]) {
  const base = makeProject();
  return {
    ...base,
    assets: [{ ...base.assets[0]!, id: 'talk', kind: 'video', durationSeconds: 60 }],
    timeline: {
      ...base.timeline,
      tracks: [
        { id: 'v', type: 'video', role: 'dialogue', clips },
        { id: 'm', type: 'audio', role: 'music', clips: [clip('bed', 'm', 0, 12)] },
      ],
    },
    transcript: [
      word('Hello', 0.5, 0.9),
      word('there.', 1, 1.4),
      word('Again.', 3, 3.5),
      word('Yes.', 5, 5.5),
      word('No.', 9, 9.5),
    ],
  } as unknown as Project;
}

const whole = { start: 0, end: 12 };

describe('the voices a loudness call asks about', () => {
  it('is each speaking clip with its phrases, and never the music', () => {
    expect(voicesQuery(conversation(), whole)).toEqual({
      trackIds: ['v'],
      passages: [
        {
          clipId: 'a',
          start: 0,
          end: 4,
          speech: [
            [0.5, 1.4],
            [3, 3.5],
          ],
        },
        { clipId: 'b', start: 4, end: 8, speech: [[5, 5.5]] },
        { clipId: 'c', start: 8, end: 12, speech: [[9, 9.5]] },
      ],
    });
  });

  it('is limited to the window, and to the stem when one is measured', () => {
    const inWindow = voicesQuery(conversation(), { start: 4, end: 12 });
    expect(inWindow?.passages.map(({ clipId }) => clipId)).toEqual(['b', 'c']);
    const unlabelled = conversation();
    delete (unlabelled.timeline.tracks[0] as { role?: string }).role;
    expect(voicesQuery(unlabelled, { ...whole, role: 'dialogue' })).toBeUndefined();
    expect(voicesQuery(unlabelled, whole)?.passages).toHaveLength(3);
  });

  it('is nothing when one clip speaks', () => {
    expect(voicesQuery(conversation([clip('a', 'v', 0, 4)]), whole)).toBeUndefined();
  });
});

describe('the voices as the model reads them', () => {
  const levels = (a: number, b: number | null, c: number) => [
    { clipId: 'a', lufs: a },
    { clipId: 'b', lufs: b },
    { clipId: 'c', lufs: c },
  ];

  it('names the clip that stands off and the absolute gain that brings it to the middle', () => {
    const project = conversation([
      clip('a', 'v', 0, 4),
      clip('b', 'v', 4, 8, 1.5),
      clip('c', 'v', 8, 12),
    ]);
    const lines = describeVoices(project, levels(-15, -19, -14.5));
    expect(lines[0]).toContain('3 speaking clips, middle -15 LUFS, -19 to -14.5. 1 stand');
    expect(lines.slice(1)).toEqual(['b at 4s -4 dB, gainDb 5.5']);
  });

  it('says so when they match, and leaves a silent clip out', () => {
    const [only, ...rest] = describeVoices(conversation(), levels(-15, null, -14.5));
    expect(only).toContain('2 speaking clips');
    expect(only).toContain('All within 2 dB');
    expect(rest).toEqual([]);
    expect(describeVoices(conversation(), [{ clipId: 'a', lufs: -15 }])).toEqual([]);
  });

  it('offers no flat gain for a clip whose gain is ridden', () => {
    const ridden = clip('b', 'v', 4, 8, 0);
    ridden.effects[0]!.keyframes = [{ id: 'k', property: 'gainDb', time: 0, value: -3 }];
    const project = conversation([clip('a', 'v', 0, 4), ridden, clip('c', 'v', 8, 12)]);
    expect(describeVoices(project, levels(-15, -19, -14.5)).at(-1)).toBe(
      'b at 4s -4 dB, has a gain ride',
    );
  });
});
