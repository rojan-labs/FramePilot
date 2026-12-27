import { describe, expect, it } from 'vitest';
import {
  TemporalEvidenceRequestSchema,
  authoredBlackFrames,
  describePartialTemporalReview,
  planTemporalEvidence,
  planTemporalEvidenceForEdit,
  reviewTemporalEvidence,
  type TemporalEvidenceRequest,
  type TemporalEvidenceResult,
} from './temporal-review.js';
import { applyProjectPatch } from '@framepilot/editor-core';
import { makeProject } from './__fixtures__/project.js';
import type { EditResult } from './assemble.js';

const requestBase = {
  schemaVersion: 1 as const,
  requestId: 'evidence_1',
  projectRevision: 7,
  reason: 'Check the edit',
};

const renderSettings = {
  identity: 'test:1920x1080@30:captions=true',
  presetId: 'test',
  width: 1920,
  height: 1080,
  fps: 30,
  burnCaptions: true,
} as const;

const resultBase = {
  schemaVersion: 1 as const,
  requestId: 'evidence_1',
  projectRevision: 7,
  renderSettings,
};

const rangeRequest: TemporalEvidenceRequest = {
  ...requestBase,
  kind: 'range',
  startFrame: 10,
  endFrame: 14,
  sampleEveryFrames: 1,
  checks: ['black_frames', 'flash_frames'],
};

describe('temporal evidence contracts', () => {
  it('parses every evidence request family and rejects invalid ranges', () => {
    const requests: unknown[] = [
      { ...requestBase, kind: 'frame', atFrame: 1, metrics: ['luma'] },
      rangeRequest,
      {
        ...requestBase,
        requestId: 'compare',
        kind: 'comparison',
        leftFrame: 1,
        rightFrame: 2,
        check: 'transition_continuity',
        maxDifference: 0.5,
      },
      {
        ...requestBase,
        requestId: 'scope',
        kind: 'scope',
        startFrame: 0,
        endFrame: 2,
        channels: ['luma'],
        legalMin: 0,
        legalMax: 1,
      },
      {
        ...requestBase,
        requestId: 'motion',
        kind: 'motion',
        startFrame: 0,
        endFrame: 3,
        targetId: 'clip',
        targetKind: 'clip_transform',
        property: 'scale',
      },
      {
        ...requestBase,
        requestId: 'audio',
        kind: 'audio',
        startFrame: 0,
        endFrame: 3,
        channels: 'dialogue',
      },
    ];
    expect(requests.map((request) => TemporalEvidenceRequestSchema.parse(request).kind)).toEqual([
      'frame',
      'range',
      'comparison',
      'scope',
      'motion',
      'audio',
    ]);
    expect(() => TemporalEvidenceRequestSchema.parse({ ...rangeRequest, endFrame: 10 })).toThrow(
      /endFrame/i,
    );
  });
});

describe('planTemporalEvidence', () => {
  it('chooses beginning/middle/end plus command-fact windows and J-cut audio', () => {
    const requests = planTemporalEvidence({
      projectRevision: 7,
      command: {
        type: 'j_cut_edit',
        timelineRevision: 7,
        videoOutgoingClipId: 'vo',
        videoIncomingClipId: 'vi',
        audioOutgoingClipId: 'ao',
        audioIncomingClipId: 'ai',
        delta: { domain: 'sequence', frames: 4, rate: { numerator: 30, denominator: 1 } },
      },
      facts: [
        { name: 'pictureCutSeconds', value: 2 },
        { name: 'soundCutSeconds', value: 1.8 },
      ],
      sequenceFps: 30,
      durationFrames: 300,
    });
    expect(
      requests.filter((request) => request.kind === 'frame').map((request) => request.atFrame),
    ).toEqual([0, 149, 299]);
    expect(requests.some((request) => request.kind === 'range' && request.startFrame === 58)).toBe(
      true,
    );
    expect(requests.some((request) => request.kind === 'comparison')).toBe(false);
    expect(requests.find((request) => request.kind === 'audio')).toMatchObject({ channels: 'mix' });
  });
});

describe('planTemporalEvidenceForEdit', () => {
  const editWith = (after: ReturnType<typeof makeProject>['timeline']): EditResult => ({
    patch: { patchId: 'patch', createdBy: 'agent', reason: 'test', operations: [] },
    validation: { valid: true, issues: [] },
    diff: { before: makeProject().timeline, after, summary: ['changed'] },
    text: 'test',
  });

  it('asks for evidence when a whole effect lane is added, not just when one changes', () => {
    // Regression: the added track's layers were compared against themselves (the
    // absent side fell back to the present one), so a lane full of effects arrived
    // with no critical frames requested and reviewed clean by default.
    const before = makeProject();
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        ...before.timeline.tracks,
        {
          id: 'fx',
          type: 'effect' as const,
          clips: [],
          effectLayers: [
            {
              id: 'fx1',
              effectId: 'gaussian-blur',
              kind: 'blur-gaussian' as const,
              start: 1,
              end: 3,
              params: { radius: 8 },
              enabled: true,
            },
          ],
        },
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    });
    // The lane runs 1–3s, so windows around both of its own boundaries are asked for.
    const windows = requests
      .filter((request) => request.kind === 'range')
      .map((request) => request.requestId);
    expect(windows).toContain('edit_range_30');
    expect(windows).toContain('edit_range_90');
    // …and the edit counts as visual, so the representative frames come too.
    expect(requests.some((request) => request.kind === 'frame')).toBe(true);
  });

  it('plans representative frames and exact visual edit-boundary windows', () => {
    const before = makeProject();
    const video = before.timeline.tracks[0]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        { ...video, clips: [{ ...video.clips[0]!, end: 5.5 }, video.clips[1]!] },
        before.timeline.tracks[1]!,
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    });
    expect(requests.filter((candidate) => candidate.kind === 'frame')).toHaveLength(3);
    expect(
      requests.some(
        (candidate) => candidate.kind === 'range' && candidate.requestId === 'edit_range_165',
      ),
    ).toBe(true);
  });

  it('claims continuity at interior splices only, never at the programme edges', () => {
    // Regression: laying a music bed across the whole programme planned continuity
    // checks at frame 0 and at the last frame. Neither is a cut — there is nothing
    // on the far side — but the engine still split each window down the middle and
    // measured the music's own attack, so a clean 30s montage failed review and the
    // entire run was discarded.
    const before = makeProject();
    const audioTrack = before.timeline.tracks[1]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        before.timeline.tracks[0]!,
        {
          ...audioTrack,
          clips: [
            {
              ...before.timeline.tracks[0]!.clips[0]!,
              id: 'music_bed',
              trackId: audioTrack.id,
              start: 0,
              end: 10,
            },
          ],
        },
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    });
    const audio = requests.filter((request) => request.kind === 'audio');
    expect(audio).not.toHaveLength(0);
    // The bed spans the whole programme: both edges are metered for level only.
    expect(audio.every((request) => request.boundaryFrame === undefined)).toBe(true);
    // Every window is still asked for, so peak/level regressions are still caught.
    expect(audio.map((request) => request.requestId)).toContain('edit_audio_0');
  });

  it('names the splice when a clip edge falls inside the programme', () => {
    const before = makeProject();
    const audioTrack = before.timeline.tracks[1]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        before.timeline.tracks[0]!,
        {
          ...audioTrack,
          clips: [
            {
              ...before.timeline.tracks[0]!.clips[0]!,
              id: 'music_bed',
              trackId: audioTrack.id,
              start: 2,
              end: 6,
            },
          ],
        },
      ],
    };
    const audio = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    }).filter((request) => request.kind === 'audio');
    expect(audio.map((request) => request.boundaryFrame)).toEqual(
      expect.arrayContaining([60, 180]),
    );
  });

  it('names the spliced track and the clip entering or leaving, so only that source is measured', () => {
    // Run x59-1: the mix was measured at the music bed's first frame, and a radio call starting
    // inside the picture track's continuous clip read as the bed's 21.7 dB discontinuity.
    const before = makeProject();
    const audioTrack = before.timeline.tracks[1]!;
    const bed = {
      ...before.timeline.tracks[0]!.clips[0]!,
      id: 'music_bed',
      trackId: audioTrack.id,
      start: 2,
      end: 6,
    };
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [before.timeline.tracks[0]!, { ...audioTrack, clips: [bed] }],
    };
    const audio = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    }).filter((request) => request.kind === 'audio');
    const byId = new Map(audio.map((request) => [request.requestId, request]));
    expect(byId.get('edit_audio_60')).toMatchObject({
      boundaryFrame: 60,
      channels: 'mix',
      splice: { trackIds: ['audio_1'], fromClipIds: [], toClipIds: ['music_bed'] },
    });
    expect(byId.get('edit_audio_180')).toMatchObject({
      boundaryFrame: 180,
      splice: { trackIds: ['audio_1'], fromClipIds: ['music_bed'], toClipIds: [] },
    });
    // Every planned request is one the engine contract accepts.
    for (const request of audio)
      expect(() => TemporalEvidenceRequestSchema.parse(request)).not.toThrow();
  });

  it('names both clips of a cut made on one audio track, and no splice at a level-only window', () => {
    const before = makeProject();
    const audioTrack = before.timeline.tracks[1]!;
    const source = before.timeline.tracks[0]!.clips[0]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        before.timeline.tracks[0]!,
        {
          ...audioTrack,
          clips: [
            { ...source, id: 'vo_1', trackId: audioTrack.id, start: 1, end: 4 },
            { ...source, id: 'vo_2', trackId: audioTrack.id, start: 4, end: 8 },
          ],
        },
      ],
    };
    const audio = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    }).filter((request) => request.kind === 'audio');
    expect(audio.find((request) => request.requestId === 'edit_audio_120')).toMatchObject({
      splice: { trackIds: ['audio_1'], fromClipIds: ['vo_1'], toClipIds: ['vo_2'] },
    });
    expect(
      audio.every(
        (request) => (request.splice === undefined) === (request.boundaryFrame === undefined),
      ),
    ).toBe(true);
  });

  it('plans mix windows without visual frames for an audio-only change', () => {
    const before = makeProject();
    const audioTrack = before.timeline.tracks[1]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        before.timeline.tracks[0]!,
        {
          ...audioTrack,
          clips: [
            {
              ...before.timeline.tracks[0]!.clips[0]!,
              id: 'audio_clip',
              trackId: audioTrack.id,
            },
          ],
        },
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    });
    expect(requests.every((candidate) => candidate.kind === 'audio')).toBe(true);
    expect(requests).not.toHaveLength(0);
  });

  it('reviews embedded audio across a video clip after its mix changes', () => {
    const before = makeProject();
    const video = before.timeline.tracks[0]!;
    const clip = video.clips[0]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        {
          ...video,
          clips: [
            {
              ...clip,
              effects: [
                ...clip.effects,
                {
                  id: `${clip.id}__gain`,
                  type: 'audio_gain',
                  params: { gainDb: -6, normalize: true },
                  keyframes: [],
                },
              ],
            },
            ...video.clips.slice(1),
          ],
        },
        before.timeline.tracks[1]!,
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
    });
    const audio = requests.filter((candidate) => candidate.kind === 'audio');
    expect(audio.length).toBeGreaterThanOrEqual(3);
    expect(audio.some((request) => request.requestId === 'edit_audio_89')).toBe(true);
    expect(audio.every((request) => request.channels === 'mix')).toBe(true);
  });

  it('plans bounded inside-frame jitter evidence for a changed tracker', () => {
    const before = makeProject();
    const video = before.timeline.tracks[0]!;
    const clip = video.clips[0]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        {
          ...video,
          clips: [
            {
              ...clip,
              effects: [
                ...clip.effects,
                {
                  id: `${clip.id}__track`,
                  type: 'object_track',
                  params: {
                    target: 'object',
                    engine: 'manual',
                    region: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
                  },
                  keyframes: [
                    { id: 'x', time: 0, property: 'x', value: 0.1, easing: 'linear' as const },
                    { id: 'y', time: 0, property: 'y', value: 0.1, easing: 'linear' as const },
                    { id: 'w', time: 0, property: 'width', value: 0.2, easing: 'linear' as const },
                    { id: 'h', time: 0, property: 'height', value: 0.2, easing: 'linear' as const },
                  ],
                },
              ],
            },
            ...video.clips.slice(1),
          ],
        },
        before.timeline.tracks[1]!,
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 900,
    });
    const motion = requests.filter((candidate) => candidate.kind === 'motion');
    expect(motion.length).toBeGreaterThan(0);
    expect(motion.every((request) => request.endFrame - request.startFrame <= 300)).toBe(true);
    expect(motion[0]).toMatchObject({
      targetId: `${clip.id}__track`,
      targetKind: 'tracker',
      property: 'x',
      requireInsideFrame: true,
    });
  });

  it('returns no plan without a validated diff and enforces the request cap', () => {
    const noDiff: EditResult = {
      patch: { patchId: 'patch', createdBy: 'agent', reason: 'test', operations: [] },
      validation: { valid: true, issues: [] },
      text: 'test',
    };
    expect(
      planTemporalEvidenceForEdit({
        projectRevision: 0,
        edit: noDiff,
        sequenceFps: 30,
        durationFrames: 300,
      }),
    ).toEqual([]);
    const before = makeProject();
    const after = {
      ...before.timeline,
      tracks: before.timeline.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => ({ ...clip, end: clip.end - 0.1 })),
      })),
    };
    expect(
      planTemporalEvidenceForEdit({
        projectRevision: 1,
        edit: editWith(after),
        sequenceFps: 30,
        durationFrames: 300,
        maxRequests: 2,
      }),
    ).toHaveLength(2);
  });

  it('preserves audio evidence inside a capped mixed visual and audio plan', () => {
    const before = makeProject();
    const videoTrack = before.timeline.tracks[0]!;
    const audioTrack = before.timeline.tracks[1]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        {
          ...videoTrack,
          clips: videoTrack.clips.map((clip, index) => ({
            ...clip,
            end: clip.end - (index + 1) * 0.1,
          })),
        },
        {
          ...audioTrack,
          clips: [
            {
              ...videoTrack.clips[0]!,
              id: 'audio_clip',
              trackId: audioTrack.id,
            },
          ],
        },
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 1,
      edit: editWith(after),
      sequenceFps: 30,
      durationFrames: 300,
      maxRequests: 5,
    });
    expect(requests).toHaveLength(5);
    expect(requests.some((candidate) => candidate.kind === 'range')).toBe(true);
    expect(requests.some((candidate) => candidate.kind === 'audio')).toBe(true);
  });
});

describe('reviewTemporalEvidence', () => {
  it('passes stable range evidence and fails black/flash frames', () => {
    const stable: TemporalEvidenceResult = {
      ...resultBase,
      kind: 'range',
      samples: [
        { frame: 10, luma: 0.4, blackRatio: 0 },
        { frame: 11, luma: 0.45, blackRatio: 0 },
        { frame: 12, luma: 0.5, blackRatio: 0 },
        { frame: 13, luma: 0.55, blackRatio: 0 },
      ],
    };
    expect(reviewTemporalEvidence([rangeRequest], [stable]).ok).toBe(true);
    const broken = {
      ...stable,
      samples: [
        { frame: 10, luma: 0.05, blackRatio: 0.99 },
        { frame: 11, luma: 0.95, blackRatio: 0 },
        { frame: 12, luma: 0.05, blackRatio: 0 },
        { frame: 13, luma: 0.05, blackRatio: 0 },
      ],
    };
    const report = reviewTemporalEvidence([rangeRequest], [broken]);
    expect(report.ok).toBe(false);
    expect(report.checks[0]?.issues.join(' ')).toMatch(/black.*flash/i);
  });

  // GAP-005. A timeline with no picture under its overlays makes every sampled frame
  // black, so every range fails and the run reports the same fact once per edit boundary.
  // Run e30c1fe9 ended on fifteen such lines; the model read them as fifteen broken cuts
  // and spent its last turn adding transitions to fix them.
  it('names the cause once when every sampled range is black, not per boundary', () => {
    const black = (requestId: string, at: number): TemporalEvidenceResult => ({
      ...resultBase,
      requestId,
      kind: 'range',
      samples: [
        { frame: at, luma: 0, blackRatio: 1 },
        { frame: at + 1, luma: 0, blackRatio: 1 },
      ],
    });
    const range = (requestId: string, at: number): TemporalEvidenceRequest => ({
      ...rangeRequest,
      requestId,
      startFrame: at,
      endFrame: at + 2,
    });
    const report = reviewTemporalEvidence(
      [range('edit_range_0', 0), range('edit_range_90', 90), range('edit_range_240', 240)],
      [black('edit_range_0', 0), black('edit_range_90', 90), black('edit_range_240', 240)],
    );
    expect(report.ok).toBe(false);
    for (const check of report.checks) {
      expect(check.issues[0]).toMatch(/no picture under its overlays|Every sampled moment/);
      expect(check.issues.join(' ')).not.toMatch(/Unexpected black/);
    }
  });

  it('keeps precise frame numbers when only one range is black', () => {
    const clean: TemporalEvidenceResult = {
      ...resultBase,
      requestId: 'edit_range_90',
      kind: 'range',
      samples: [
        { frame: 90, luma: 0.4, blackRatio: 0 },
        { frame: 91, luma: 0.42, blackRatio: 0 },
      ],
    };
    const dark: TemporalEvidenceResult = {
      ...resultBase,
      requestId: 'edit_range_0',
      kind: 'range',
      samples: [
        { frame: 0, luma: 0, blackRatio: 1 },
        { frame: 1, luma: 0.4, blackRatio: 0 },
      ],
    };
    const report = reviewTemporalEvidence(
      [
        { ...rangeRequest, requestId: 'edit_range_0', startFrame: 0, endFrame: 2 },
        { ...rangeRequest, requestId: 'edit_range_90', startFrame: 90, endFrame: 92 },
      ],
      [dark, clean],
    );
    // A real flash at a real cut keeps its own numbers — that is a defect an edit can fix.
    expect(report.checks[0]?.issues.join(' ')).toMatch(/Unexpected black frame\(s\): 0/);
    // And the finding sits on that frame, not on its window's start.
    expect(report.checks[0]?.atFrame).toBe(0);
  });

  it('checks comparison continuity and legal scopes', () => {
    const requests = [
      {
        ...requestBase,
        requestId: 'compare',
        kind: 'comparison',
        leftFrame: 9,
        rightFrame: 10,
        check: 'transition_continuity',
        maxDifference: 0.4,
      },
      {
        ...requestBase,
        requestId: 'scope',
        kind: 'scope',
        startFrame: 9,
        endFrame: 11,
        channels: ['luma'],
        legalMin: 0,
        legalMax: 1,
      },
    ];
    const results = [
      {
        ...resultBase,
        requestId: 'compare',
        kind: 'comparison',
        leftFrame: 9,
        rightFrame: 10,
        difference: 0.8,
      },
      {
        ...resultBase,
        requestId: 'scope',
        kind: 'scope',
        samples: [
          {
            frame: 10,
            channel: 'luma',
            min: -0.1,
            max: 1,
            mean: 0.45,
            p10: 0.1,
            p50: 0.4,
            p90: 0.8,
            nearBlackRatio: 0.01,
            nearWhiteRatio: 0.02,
          },
        ],
      },
    ];
    const report = reviewTemporalEvidence(requests, results);
    expect(report.checks.every((check) => check.status === 'fail')).toBe(true);
  });

  it('detects transform acceleration, out-of-frame bounds, and tracker jitter', () => {
    const motionRequest = {
      ...requestBase,
      kind: 'motion',
      startFrame: 0,
      endFrame: 3,
      targetId: 'subject',
      targetKind: 'tracker',
      property: 'position',
      maxAccelerationPerFrame: 0.2,
      maxJitterPerFrame: 0.1,
      requireInsideFrame: true,
    };
    const result = {
      ...resultBase,
      renderSettings: null,
      kind: 'motion',
      samples: [
        {
          frame: 0,
          value: 0,
          point: { x: 0, y: 0 },
          bounds: { x: 0, y: 0, width: 0.2, height: 0.2 },
        },
        {
          frame: 1,
          value: 1,
          point: { x: 1, y: 1 },
          bounds: { x: 0.9, y: 0.9, width: 0.2, height: 0.2 },
        },
        {
          frame: 2,
          value: 1,
          point: { x: 0, y: 0 },
          bounds: { x: 0, y: 0, width: 0.2, height: 0.2 },
        },
      ],
    };
    const issues = reviewTemporalEvidence([motionRequest], [result]).checks[0]?.issues.join(' ');
    expect(issues).toMatch(/bounds.*acceleration.*jitter/i);
  });

  it('rejects motion evidence that omits metrics required by the request', () => {
    const request = {
      ...requestBase,
      kind: 'motion',
      startFrame: 0,
      endFrame: 2,
      targetId: 'subject',
      targetKind: 'tracker',
      property: 'position',
      maxAccelerationPerFrame: 0.2,
      maxJitterPerFrame: 0.1,
      requireInsideFrame: true,
    };
    const result = {
      ...resultBase,
      renderSettings: null,
      kind: 'motion',
      samples: [{ frame: 0 }, { frame: 1 }],
    };
    expect(reviewTemporalEvidence([request], [result]).checks[0]?.issues.join(' ')).toMatch(
      /numeric values.*tracked points.*normalized bounds/i,
    );
  });

  it('detects audio peaks and discontinuities', () => {
    const request = {
      ...requestBase,
      kind: 'audio',
      startFrame: 0,
      endFrame: 3,
      boundaryFrame: 1,
      channels: 'dialogue',
      maxPeakDbfs: -0.1,
      maxBoundaryJumpDb: 12,
    };
    const result = {
      ...resultBase,
      kind: 'audio',
      samples: [{ startFrame: 0, endFrame: 3, peakDbfs: 0, rmsDbfs: -10, boundaryJumpDb: 18 }],
    };
    expect(reviewTemporalEvidence([request], [result]).checks[0]?.issues.join(' ')).toMatch(
      /peak.*steps 18\.0 dB across the cut at frame 1/i,
    );
  });

  describe('a boundary jump names its source, the kind of boundary, and the fix', () => {
    const spliced = (splice: Record<string, unknown> = {}) => ({
      ...requestBase,
      kind: 'audio',
      startFrame: 538,
      endFrame: 543,
      boundaryFrame: 540,
      channels: 'mix',
      maxPeakDbfs: -0.1,
      maxBoundaryJumpDb: 12,
      splice: { trackIds: ['music_1'], fromClipIds: [], toClipIds: ['bed'], ...splice },
    });
    const measured = (before: number | null, after: number | null, jump: number) => ({
      ...resultBase,
      kind: 'audio',
      samples: [
        {
          startFrame: 538,
          endFrame: 543,
          peakDbfs: -12,
          rmsDbfs: -30,
          boundaryJumpDb: jump,
          boundaryBeforeDbfs: before,
          boundaryAfterDbfs: after,
        },
      ],
    });
    const issue = (request: unknown, result: unknown): string =>
      reviewTemporalEvidence([request], [result]).checks[0]?.issues.join(' ') ?? '';

    it('an entry: the track, the clip, its first 10 ms as heard, and fade it in', () => {
      const text = issue(spliced(), measured(-60, -12, 48));
      expect(text).toContain('Audio enters abruptly at frame 540 on track music_1 (bed)');
      expect(text).toContain('48.0 dB up in its first 10 ms, -60.0 → -12.0 dBFS as heard');
      expect(text).toContain('(limit 12 dB)');
      expect(text).toContain('fadeInFrames');
    });

    it('an exit: the clip that stops and fade it out, also over a quiet background', () => {
      const exit = spliced({ fromClipIds: ['bed'], toClipIds: [] });
      const text = issue(exit, measured(-15, -60, 45));
      expect(text).toContain('Audio stops abruptly at frame 540 on track music_1 (bed)');
      expect(text).toContain('fadeOutFrames');
      // Heard over a -45 dBFS bed the stop lands above the floor, and is still a stop.
      expect(issue(exit, measured(-24, -45, 21))).toContain('Audio stops abruptly');
    });

    it('without clip names, a side at the floor still reads as an entry or exit', () => {
      const unnamed = spliced({ fromClipIds: [], toClipIds: [] });
      expect(issue(unnamed, measured(-60, -12, 48))).toContain('Audio enters abruptly');
      expect(issue(unnamed, measured(-12, -60, 48))).toContain('Audio stops abruptly');
    });

    it('a cut between two sounds: both clips, both levels, crossfade or match gain', () => {
      const text = issue(
        spliced({ fromClipIds: ['vo_1'], toClipIds: ['vo_2'] }),
        measured(-40, -20, 20),
      );
      expect(text).toContain(
        'steps 20.0 dB across the cut at frame 540 on track music_1 (vo_1, vo_2)',
      );
      expect(text).toContain('-40.0 → -20.0 dBFS');
      expect(text).toContain('adjust_audio');
    });

    it('a fade-in measured at the floor on both sides passes', () => {
      // The engine's answer on x59-1 frame 540 with the music track alone.
      expect(reviewTemporalEvidence([spliced()], [measured(-60, -60, 0)]).checks[0]).toMatchObject({
        status: 'pass',
      });
    });

    it('an old request without a splice, and an engine without levels, still read', () => {
      const { splice: _splice, ...old } = spliced();
      expect(TemporalEvidenceRequestSchema.parse(old)).not.toHaveProperty('splice');
      const text = issue(old, measured(null, null, 21.7));
      expect(text).toContain('steps 21.7 dB across the cut at frame 540 in the mix (limit 12 dB)');
    });

    it('refuses a splice with no boundary, or on a role', () => {
      const { boundaryFrame: _boundary, ...noBoundary } = spliced();
      expect(() => TemporalEvidenceRequestSchema.parse(noBoundary)).toThrow(/needs boundaryFrame/);
      expect(() =>
        TemporalEvidenceRequestSchema.parse({ ...spliced(), channels: 'music' }),
      ).toThrow(/channels must be 'mix'/);
      expect(() => TemporalEvidenceRequestSchema.parse(spliced({ trackIds: [] }))).toThrow();
    });
  });

  it('judges continuity only where the request named a splice', () => {
    // A window with no boundary is a level check. Failing it on a "jump" is how a
    // valid montage got discarded: the music simply starting is not a bad cut.
    const request = {
      ...requestBase,
      kind: 'audio',
      startFrame: 0,
      endFrame: 3,
      channels: 'mix',
      maxPeakDbfs: -0.1,
      maxBoundaryJumpDb: 12,
    };
    const result = {
      ...resultBase,
      kind: 'audio',
      samples: [{ startFrame: 0, endFrame: 3, peakDbfs: -3, rmsDbfs: -10, boundaryJumpDb: 18 }],
    };
    expect(reviewTemporalEvidence([request], [result]).checks[0]).toMatchObject({ status: 'pass' });
  });

  it('refuses a boundary that has no audio on one side of it', () => {
    expect(() =>
      reviewTemporalEvidence(
        [
          {
            ...requestBase,
            kind: 'audio',
            startFrame: 0,
            endFrame: 3,
            boundaryFrame: 0,
            channels: 'mix',
            maxPeakDbfs: -0.1,
            maxBoundaryJumpDb: 12,
          },
        ],
        [],
      ),
    ).toThrow(/boundaryFrame must sit strictly inside the window/);
  });

  it('fails stale lineage and treats missing evidence as skipped, never pass', () => {
    const stale = {
      ...resultBase,
      projectRevision: 8,
      kind: 'range',
      samples: [{ frame: 10, luma: 0.4, blackRatio: 0 }],
    };
    expect(reviewTemporalEvidence([rangeRequest], [stale]).checks[0]).toMatchObject({
      status: 'fail',
    });
    expect(reviewTemporalEvidence([rangeRequest], []).checks[0]).toMatchObject({
      status: 'skipped',
    });
  });

  it('rejects evidence contamination and mismatched sample windows', () => {
    expect(() =>
      reviewTemporalEvidence(
        [rangeRequest],
        [
          {
            ...resultBase,
            requestId: 'not_requested',
            kind: 'range',
            samples: [{ frame: 10, luma: 0.4, blackRatio: 0 }],
          },
        ],
      ),
    ).toThrow(/Unexpected temporal result/);
    const report = reviewTemporalEvidence(
      [rangeRequest],
      [
        {
          ...resultBase,
          kind: 'range',
          samples: [{ frame: 99, luma: 0.4, blackRatio: 0 }],
        },
      ],
    );
    expect(report.checks[0]).toMatchObject({ status: 'fail' });
    expect(report.checks[0]?.issues.join(' ')).toMatch(/missing.*outside|outside.*missing/i);
  });
});

describe('loudness review', () => {
  const request = {
    schemaVersion: 1,
    requestId: 'loud_1',
    projectRevision: 4,
    reason: 'delivery loudness',
    kind: 'loudness',
    startFrame: 0,
    endFrame: 150,
    channels: 'dialogue',
    targetLufs: -14,
    toleranceLu: 1,
  };
  const result = (integratedLufs: number) => ({
    schemaVersion: 1,
    requestId: 'loud_1',
    projectRevision: 4,
    kind: 'loudness',
    renderSettings,
    sample: { integratedLufs },
  });

  it('passes a reading inside the delivery tolerance', () => {
    expect(reviewTemporalEvidence([request], [result(-14.6)]).ok).toBe(true);
  });

  it.each([
    ['too quiet', -18],
    ['too loud', -9],
  ])('fails a reading that is %s', (_label, lufs) => {
    const report = reviewTemporalEvidence([request], [result(lufs)]);
    expect(report.ok).toBe(false);
    expect(report.checks[0]!.issues.join(' ')).toContain('LUFS target');
  });
});

describe('representative frames assert what they measure', () => {
  const frameAt = (frame: number, blackRatio: number) => ({
    schemaVersion: 1 as const,
    requestId: `representative_x_${String(frame)}`,
    projectRevision: 7,
    kind: 'frame' as const,
    renderSettings,
    sample: { frame, luma: blackRatio === 1 ? 0 : 0.5, blackRatio },
  });

  const requestAt = (frame: number, reason: string) => ({
    schemaVersion: 1 as const,
    requestId: `representative_x_${String(frame)}`,
    projectRevision: 7,
    kind: 'frame' as const,
    atFrame: frame,
    metrics: ['luma', 'black_ratio', 'perceptual_hash'] as const,
    checks: ['black_frames'] as const,
    reason,
  });

  it('regression: a black programme midpoint and ending are reported', () => {
    // Run 4c9b5f82. Picture ran out at 10.0s of a 36.1s programme. Both of these frames
    // came back with blackRatio 1 and both were checked only for carrying the right frame
    // number, so the run's whole account of 26 seconds of black was the two frames that
    // fell inside a ±2-frame window around the final cut.
    const report = reviewTemporalEvidence(
      [
        requestAt(0, 'Program opening'),
        requestAt(541, 'Program midpoint'),
        requestAt(1083, 'Program ending'),
      ],
      [frameAt(0, 0), frameAt(541, 1), frameAt(1083, 1)],
    );
    expect(report.ok).toBe(false);
    expect(report.checks[0]).toMatchObject({ status: 'pass' });
    expect(report.checks[1]).toMatchObject({ status: 'fail' });
    expect(report.checks[1]?.issues.join(' ')).toBe('Program midpoint is black (frame 541).');
    expect(report.checks[2]?.issues.join(' ')).toBe('Program ending is black (frame 1083).');
  });

  describe('a black frame the edit itself authored is not a defect', () => {
    // Run 6cb12e30: briefed "fade to black with the music", the model faded beach-sunset's
    // opacity 1 → 0 over the last 1.5 s; the review said "Program ending is black" and
    // "Fix only these", and the model ended the fade at 0.35 instead — undoing the brief.
    const fadingOut = (keyframes: unknown[], extra: Record<string, unknown> = {}) =>
      makeProject({
        fps: 30,
        timeline: {
          revision: 7,
          tracks: [
            {
              id: 'v1',
              type: 'video',
              clips: [
                {
                  id: 'sunset',
                  assetId: 'asset_1',
                  trackId: 'v1',
                  start: 0,
                  end: 10,
                  sourceStart: 0,
                  sourceEnd: 10,
                  effects: [],
                  keyframes,
                  ...extra,
                },
              ],
            },
          ],
        },
      } as never);
    const opacity = (time: number, value: number) => ({
      id: `kf_${String(time)}`,
      time,
      property: 'opacity',
      value,
      easing: 'linear',
    });

    it('excuses an ending the picture fades out to', () => {
      const authored = authoredBlackFrames(fadingOut([opacity(8.5, 1), opacity(9.9, 0)]));
      expect(authored(299)).toBe(true);
      const report = reviewTemporalEvidence(
        [requestAt(299, 'Program ending')],
        [frameAt(299, 1)],
        authored,
      );
      expect(report.ok).toBe(true);
    });

    it('still reports black where the picture is authored visible', () => {
      const authored = authoredBlackFrames(fadingOut([opacity(8.5, 1), opacity(9.9, 0)]));
      // Mid-programme the clip is at full opacity: black there is a rendering defect.
      expect(authored(150)).toBe(false);
      const report = reviewTemporalEvidence(
        [requestAt(150, 'Program midpoint')],
        [frameAt(150, 1)],
        authored,
      );
      expect(report.checks[0]?.issues.join(' ')).toBe('Program midpoint is black (frame 150).');
    });

    it('excuses the last rendered frames of a fade that reaches black on the final, unrendered frame', () => {
      // Run d8d2e445: beach-sunset's opacity ran 1 → 0 ending exactly at the sequence end, so
      // the frames the review rendered sat at 0.110 / 0.074 / 0.037 — black on screen by the
      // engine's own 0.10 luma level, but above the old 0.02 cut-off, and flagged as
      // "Program ending is black" + "Unexpected black frames 1797–1799".
      const authored = authoredBlackFrames(fadingOut([opacity(8.2, 1), opacity(10, 0)]));
      for (const frame of [297, 298, 299]) expect(authored(frame)).toBe(true);
      const report = reviewTemporalEvidence(
        [requestAt(299, 'Program ending')],
        [frameAt(299, 1)],
        authored,
      );
      expect(report.ok).toBe(true);
    });

    it('excuses the black start of a fade in from black', () => {
      const authored = authoredBlackFrames(fadingOut([opacity(0, 0), opacity(1, 1)]));
      expect(authored(0)).toBe(true);
      expect(authored(2)).toBe(true);
    });

    it('does not excuse black under a picture held at a visible opacity', () => {
      // A layer held at 0.5 with no ramp towards black is authored visible: black there is
      // the footage or the renderer, not the edit.
      const authored = authoredBlackFrames(fadingOut([opacity(0, 0.5), opacity(10, 0.5)]));
      expect(authored(150)).toBe(false);
    });

    it('never excuses a frame with no picture at all — that is a gap', () => {
      const authored = authoredBlackFrames(fadingOut([]));
      // 12 s is past the only clip's end: nothing is on the timeline there.
      expect(authored(360)).toBe(false);
    });

    it('excuses an ending the picture leaves by its own transition out', () => {
      const exit = (params: Record<string, unknown>) => ({
        effects: [
          {
            id: 'out',
            type: 'transition_out',
            params: { kind: 'cross-dissolve', durationSeconds: 1, alignment: 'end', ...params },
            keyframes: [],
          },
        ],
      });
      const authored = authoredBlackFrames(fadingOut([], exit({})));
      expect(authored(299)).toBe(true);
      expect(authored(260)).toBe(false);
      // Half of a cut: the next shot comes up over it, so black there is still a defect.
      expect(authoredBlackFrames(fadingOut([], exit({ toClipId: 'next' })))(299)).toBe(false);
    });

    it('excuses the black point of a Fade to Black transition', () => {
      const cut = makeProject({
        fps: 30,
        timeline: {
          revision: 7,
          tracks: [
            {
              id: 'v1',
              type: 'video',
              clips: [
                {
                  id: 'a',
                  assetId: 'asset_1',
                  trackId: 'v1',
                  start: 0,
                  end: 5,
                  sourceStart: 0,
                  sourceEnd: 5,
                  effects: [],
                  keyframes: [],
                },
                {
                  id: 'b',
                  assetId: 'asset_1',
                  trackId: 'v1',
                  start: 5,
                  end: 10,
                  sourceStart: 1,
                  sourceEnd: 6,
                  effects: [],
                  keyframes: [],
                },
              ],
            },
          ],
        },
      } as never);
      // Built by the real operation, so the fixture is the shape the timeline really holds.
      const project = applyProjectPatch(cut, {
        patchId: 'p' as never,
        createdBy: 'agent',
        reason: 'dip',
        operations: [
          {
            type: 'add_transition',
            trackId: 'v1',
            fromClipId: 'a',
            toClipId: 'b',
            kind: 'fade-to-black',
            durationSeconds: 0.8,
          },
        ],
      } as never);
      const authored = authoredBlackFrames(project);
      // The dip runs 5.0–5.8s on the incoming shot (start-aligned), through black.
      expect(authored(150)).toBe(true);
      expect(authored(160)).toBe(true);
      // Outside it both shots are plain picture.
      expect(authored(60)).toBe(false);
      expect(authored(200)).toBe(false);
    });
  });

  it('a frame request without checks still only measures', () => {
    const { checks: _checks, ...measureOnly } = requestAt(541, 'Program midpoint');
    const report = reviewTemporalEvidence([measureOnly], [frameAt(541, 1)]);
    expect(report.ok).toBe(true);
  });

  it('the edit planner asks its representative frames to assert', () => {
    const before = makeProject();
    const video = before.timeline.tracks[0]!;
    const after = {
      ...before.timeline,
      revision: 1,
      tracks: [
        { ...video, clips: [{ ...video.clips[0]!, end: 5.5 }, video.clips[1]!] },
        before.timeline.tracks[1]!,
      ],
    };
    const requests = planTemporalEvidenceForEdit({
      projectRevision: 7,
      edit: {
        patch: { patchId: 'patch', createdBy: 'agent', reason: 'test', operations: [] },
        validation: { valid: true, issues: [] },
        diff: { before: before.timeline, after, summary: ['changed'] },
        text: 'test',
      },
      sequenceFps: 30,
      durationFrames: 1084,
    });
    const representative = requests.filter((request) => request.requestId.startsWith('repres'));
    expect(representative.length).toBeGreaterThan(0);
    for (const request of representative) {
      expect(request).toMatchObject({ kind: 'frame', checks: ['black_frames'] });
    }
  });
});

/**
 * Issue #99: a review over the moments that came back before the deadline is strictly better
 * than none — but only if it says which moments it did NOT look at, and never reads as whole.
 */
describe('a review over partial evidence', () => {
  const frame = (requestId: string, atFrame: number): TemporalEvidenceRequest => ({
    ...requestBase,
    requestId,
    kind: 'frame',
    atFrame,
    metrics: ['luma', 'black_ratio'],
    checks: ['black_frames'],
  });
  const opening = frame('opening', 0);
  const ending = frame('ending', 3299);
  const cut = { ...rangeRequest, requestId: 'edit_range_1491', startFrame: 1489, endFrame: 1494 };
  const clean = (request: TemporalEvidenceRequest): TemporalEvidenceResult => ({
    ...resultBase,
    requestId: request.requestId,
    kind: 'frame',
    sample: { frame: request.kind === 'frame' ? request.atFrame : 0, luma: 0.4, blackRatio: 0 },
  });

  it('marks what did not come back as not checked, naming where it is', () => {
    const report = reviewTemporalEvidence([opening, cut, ending], [clean(opening)]);
    expect(report.ok).toBe(false);
    expect(report.checks.map((check) => check.status)).toEqual(['pass', 'skipped', 'skipped']);
    expect(report.checks[1]?.issues).toEqual(['Evidence was not returned for frames 1489–1494.']);
    expect(report.checks[2]?.issues).toEqual(['Evidence was not returned for frame 3299.']);
  });

  it('names every unchecked moment and does not claim a full review', () => {
    const requests = [opening, cut, ending];
    const report = reviewTemporalEvidence(requests, [clean(opening)]);
    const account = describePartialTemporalReview(requests, report, 'The deadline passed.');
    expect(account).toBe(
      'Partial review: checked 1 of 3 requested moments and found nothing wrong there; ' +
        'not checked: frames 1489–1494, frame 3299. The deadline passed.',
    );
  });

  it('does not say the checked moments were clean when one of them failed', () => {
    const requests = [opening, ending];
    const black = { ...clean(opening), sample: { frame: 0, luma: 0, blackRatio: 1 } };
    const report = reviewTemporalEvidence(requests, [black]);
    const account = describePartialTemporalReview(requests, report, 'x');
    expect(account).toMatch(
      /^Partial review: checked 1 of 2 requested moments; not checked: frame 3299/,
    );
  });

  it('has nothing to say when every moment was checked', () => {
    const report = reviewTemporalEvidence([opening], [clean(opening)]);
    expect(describePartialTemporalReview([opening], report, 'x')).toBeUndefined();
  });
});
