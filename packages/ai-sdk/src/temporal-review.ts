/** Typed temporal evidence protocol and deterministic professional edit reviewer. */
import { z } from 'zod/v4';
import { fromEngine } from './engine-optional.js';
import {
  framePlanAt,
  TRANSITION_OUT_EFFECT_TYPE,
  type EditorCommand,
  type EditorCommandFact,
} from '@framepilot/editor-core';
import {
  effectLayersOf,
  masksOf,
  type Clip,
  type Keyframe,
  type Project,
  type Timeline,
} from '@framepilot/timeline-schema';
import { getTransition } from '@framepilot/timeline-schema/transition-catalog';
import type { EditResult } from './assemble.js';
import {
  AUDIBLE_RMS_FLOOR_DBFS,
  AUDIO_ONSET_SECONDS,
  AUDIO_PEAK_DBFS,
  BLACK_FRAME,
  MAX_AUDIO_BOUNDARY_JUMP_DB,
} from './perceptual-thresholds.js';

export const TEMPORAL_EVIDENCE_VERSION = 1 as const;

const id = z.string().trim().min(1).max(256);
const frame = z.number().int().nonnegative();
const finite = z.number().finite();
const unitInterval = finite.min(0).max(1);
const frameRangeFields = { startFrame: frame, endFrame: frame };

const RequestBaseSchema = z.object({
  schemaVersion: z.literal(TEMPORAL_EVIDENCE_VERSION),
  requestId: id,
  projectRevision: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(512),
});

const FrameEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('frame'),
  atFrame: frame,
  metrics: z.array(z.enum(['luma', 'black_ratio', 'perceptual_hash'])).min(1),
  /**
   * What this frame's measurements must SATISFY, as opposed to merely report.
   *
   * A frame request without it gathers numbers and asserts nothing — which is what the
   * representative opening/midpoint/ending probes did. Optional so an existing recorded
   * request stays valid and so a caller that genuinely only wants a measurement can say so.
   */
  checks: z
    .array(z.enum(['black_frames']))
    .min(1)
    .optional(),
}).strict();

const RangeEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('range'),
  ...frameRangeFields,
  sampleEveryFrames: z.number().int().positive(),
  checks: z.array(z.enum(['black_frames', 'flash_frames'])).min(1),
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame, {
    path: ['endFrame'],
    message: 'Range evidence requires endFrame > startFrame.',
  });

const ComparisonEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('comparison'),
  leftFrame: frame,
  rightFrame: frame,
  check: z.enum(['transition_continuity', 'shot_match']),
  maxDifference: unitInterval,
})
  .strict()
  .refine((value) => value.leftFrame !== value.rightFrame, {
    path: ['rightFrame'],
    message: 'Comparison frames must differ.',
  });

const ScopeEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('scope'),
  ...frameRangeFields,
  channels: z
    .array(
      z.enum(['luma', 'red', 'green', 'blue', 'saturation', 'skin_red', 'skin_green', 'skin_blue']),
    )
    .min(1),
  legalMin: finite,
  legalMax: finite,
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame && value.legalMax > value.legalMin, {
    message: 'Scope evidence requires increasing frame and legal ranges.',
  });

/**
 * The shot ledger's own colour facts for the picture in a window, graded as it renders (#153).
 * Mirrors `temporal_evidence.py#ShotColorEvidenceRequest`. A measurement, never a judgement:
 * the review plans none of these; the solved colour tools ask where their grade landed.
 */
const ShotColorEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('shot_color'),
  ...frameRangeFields,
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame, {
    path: ['endFrame'],
    message: 'Shot colour evidence requires endFrame > startFrame.',
  });

const MotionEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('motion'),
  ...frameRangeFields,
  targetId: id,
  targetKind: z.enum(['clip_transform', 'tracker', 'mask']),
  property: z.string().trim().min(1).max(128),
  maxAccelerationPerFrame: finite.nonnegative().optional(),
  maxJitterPerFrame: finite.nonnegative().optional(),
  requireInsideFrame: z.boolean().default(false),
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame, {
    path: ['endFrame'],
    message: 'Motion evidence requires endFrame > startFrame.',
  });

/** How many tracks or clips one splice may name; a boundary is a handful of clip edges. */
const MAX_SPLICE_IDS = 16;

/**
 * What a boundary is made of: the tracks whose clip edges meet on `boundaryFrame`, and the
 * clips that end (`from`) and start (`to`) there.
 *
 * The engine judges `trackIds` as a source heard over everything else, with that background
 * held at its quieter side of the cut (`temporal_evidence.py#_boundary_levels`). It used to
 * measure the mix, so on run x59-1 a radio call starting inside a continuous clip on the picture
 * track (-55 → -20 dBFS) read as the music bed's entry: "Audio discontinuity 21.7 dB" at a bed
 * that faded in from -86.6 dBFS, three turns of re-fading that never moved it. Measured on the
 * track alone instead, a lifted clip's stop under a cover shot's continuing sound read 36 dB,
 * a step no one hears. The clip ids are for the finding, so it can say which clip to fade.
 * Mirrors `temporal_evidence.py#AudioSplice`.
 */
const AudioSpliceSchema = z
  .object({
    trackIds: z.array(id).min(1).max(MAX_SPLICE_IDS),
    fromClipIds: z.array(id).max(MAX_SPLICE_IDS).default([]),
    toClipIds: z.array(id).max(MAX_SPLICE_IDS).default([]),
  })
  .strict();

const AudioEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('audio'),
  ...frameRangeFields,
  channels: z.enum(['mix', 'dialogue', 'music', 'sfx']),
  maxPeakDbfs: finite.max(0).default(AUDIO_PEAK_DBFS.review.value),
  maxBoundaryJumpDb: finite.nonnegative().default(MAX_AUDIO_BOUNDARY_JUMP_DB),
  boundaryFrame: frame.optional(),
  /** Absent on a request from before the splice was named: its jump is measured on the mix. */
  splice: AudioSpliceSchema.optional(),
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame, {
    path: ['endFrame'],
    message: 'Audio evidence requires endFrame > startFrame.',
  })
  .refine(
    (value) =>
      value.boundaryFrame === undefined ||
      (value.boundaryFrame > value.startFrame && value.boundaryFrame < value.endFrame),
    {
      path: ['boundaryFrame'],
      message: 'boundaryFrame must sit strictly inside the window, with frames on both sides.',
    },
  )
  .refine((value) => value.splice === undefined || value.boundaryFrame !== undefined, {
    path: ['splice'],
    message: 'splice names the source of a boundary, so it needs boundaryFrame.',
  })
  .refine((value) => value.splice === undefined || value.channels === 'mix', {
    path: ['splice'],
    message: "splice isolates its own tracks, so channels must be 'mix'.",
  });

/** The speaking clips to level against each other (`VoicesQuery`, `validation/temporal_evidence.py`). */
const VoicesQuerySchema = z
  .object({
    trackIds: z.array(z.string().min(1)).min(1),
    passages: z
      .array(
        z
          .object({
            clipId: z.string().min(1),
            /** Timeline seconds, like the speech inside it. */
            start: finite.nonnegative(),
            end: finite.nonnegative(),
            speech: z.array(z.tuple([finite, finite])).min(1),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const LoudnessEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('loudness'),
  ...frameRangeFields,
  channels: z.enum(['mix', 'dialogue', 'music', 'sfx']),
  targetLufs: finite.max(0).default(-14),
  toleranceLu: finite.nonnegative().default(1),
  voices: VoicesQuerySchema.optional(),
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame, {
    path: ['endFrame'],
    message: 'Loudness evidence requires endFrame > startFrame.',
  });

/** The words the mix is heard to say in a window (`audio/asr.py`). */
const SpeechEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('speech'),
  ...frameRangeFields,
})
  .strict()
  .refine((value) => value.endFrame > value.startFrame, {
    path: ['endFrame'],
    message: 'Speech evidence requires endFrame > startFrame.',
  });

/** Edges in one request (`MAX_SPEECH_EDGES` in `validation/temporal_evidence.py`). */
export const MAX_SPEECH_EDGES = 16;
/** Words in one question about an edge (`MAX_SPEECH_EDGE_WORDS`, same file). */
export const MAX_SPEECH_EDGE_WORDS = 4;

/** One clip edge, in the recording it plays, and the words the transcript puts there. */
const SpeechEdgeQuestionSchema = z
  .object({
    assetId: id,
    side: z.enum(['start', 'end']),
    sourceSeconds: finite.nonnegative(),
    /** The last few words the clip plays (the first few at a start), in the order spoken. */
    words: z.array(z.string().min(1).max(128)).min(1).max(MAX_SPEECH_EDGE_WORDS),
    /** The part of the same recording the clip against this edge plays. */
    beside: z.tuple([finite, finite]).optional(),
  })
  .strict();
export type SpeechEdgeQuestion = z.infer<typeof SpeechEdgeQuestionSchema>;

/** Whether the words at clip edges are heard whole. Read off the source, never rendered. */
const SpeechEdgesEvidenceRequestSchema = RequestBaseSchema.extend({
  kind: z.literal('speech_edges'),
  edges: z.array(SpeechEdgeQuestionSchema).min(1).max(MAX_SPEECH_EDGES),
}).strict();

export const TemporalEvidenceRequestSchema = z.discriminatedUnion('kind', [
  FrameEvidenceRequestSchema,
  RangeEvidenceRequestSchema,
  ComparisonEvidenceRequestSchema,
  ScopeEvidenceRequestSchema,
  ShotColorEvidenceRequestSchema,
  MotionEvidenceRequestSchema,
  AudioEvidenceRequestSchema,
  LoudnessEvidenceRequestSchema,
  SpeechEvidenceRequestSchema,
  SpeechEdgesEvidenceRequestSchema,
]);
export type TemporalEvidenceRequest = z.infer<typeof TemporalEvidenceRequestSchema>;

export const TemporalRenderSettingsSchema = z
  .object({
    identity: z.string().trim().min(1).max(512),
    presetId: id,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: finite.positive(),
    burnCaptions: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    const expected = `${value.presetId}:${value.width}x${value.height}@${value.fps}:captions=${value.burnCaptions}`;
    if (value.identity !== expected) {
      context.addIssue({
        code: 'custom',
        path: ['identity'],
        message: `Render-settings identity must be ${expected}.`,
      });
    }
  });
export type TemporalRenderSettings = z.infer<typeof TemporalRenderSettingsSchema>;

const ResultBaseSchema = z.object({
  schemaVersion: z.literal(TEMPORAL_EVIDENCE_VERSION),
  requestId: id,
  projectRevision: z.number().int().nonnegative(),
});

/** Rendered/video/audio evidence must carry exact composition lineage. */
const RenderedResultBaseSchema = ResultBaseSchema.extend({
  renderSettings: TemporalRenderSettingsSchema,
});

/** What an edge sounds like in its recording: no composition, so no rendered lineage. */
const SpeechEdgeAnswerSchema = z
  .object({
    /** The words nearest the edge on the side the clip keeps. */
    heard: z.array(z.string()),
    /** The words the transcript puts in the clip and the cut leaves out. */
    missing: z.array(z.string()),
    /** Where in the recording an edge would keep them. */
    wholeAt: fromEngine(finite),
  })
  .strict();
export type SpeechEdgeAnswer = z.infer<typeof SpeechEdgeAnswerSchema>;

/** Motion is derived from authored keyframes/tracking state and has no rendered lineage. */
const MotionResultBaseSchema = ResultBaseSchema.extend({
  renderSettings: z.null(),
});

/**
 * `fromEngine` — an engine-optional field, where **`null` means absent**.
 *
 * Lifted to `engine-optional.ts` when `/references/analyze` was found to have the same
 * defect: an image has no `video`, FastAPI sent `video: null`, and `.optional()` rejected
 * the whole profile. The rule is not specific to this route, and neither is the reason it
 * survives a test suite — every fixture written in TypeScript says `undefined` where the
 * engine says `null`, which is what `temporal-review.engine-shape.test.ts` exists to
 * catch. The full account is on the helper.
 */

const FrameSampleSchema = z
  .object({
    frame,
    luma: unitInterval,
    blackRatio: unitInterval,
    perceptualHash: fromEngine(z.string().trim().min(1).max(256)),
  })
  .strict();

/** The colour half of a ledger row (`ledger.ts#MeasuredFacts`), in the ledger's units. */
const ShotColorSampleSchema = z
  .object({
    lumaMean: unitInterval,
    lumaP10: unitInterval,
    lumaP90: unitInterval,
    uMean: finite,
    vMean: finite,
    satMean: unitInterval,
    warmth: finite,
    contrastIdx: unitInterval,
    /** The shot's skin-coloured pixels, for the solver's skin cap. Absent where there are none. */
    skin: fromEngine(
      z
        .object({
          red: unitInterval,
          green: unitInterval,
          blue: unitInterval,
          coverage: unitInterval,
        })
        .strict(),
    ),
    /** The tonal zones that show greys, and how far those lean. Empty where nothing is neutral. */
    neutrals: z
      .array(
        z
          .object({
            zone: z.enum(['shadows', 'mids', 'highlights']),
            warmth: finite,
            greenMagenta: finite,
            coverage: unitInterval,
          })
          .strict(),
      )
      .default([]),
  })
  .strict();
export type ShotColorSample = z.infer<typeof ShotColorSampleSchema>;

const PointSchema = z.object({ x: finite, y: finite }).strict();
const BoundsSchema = z.object({ x: finite, y: finite, width: finite, height: finite }).strict();

export const TemporalEvidenceResultSchema = z.discriminatedUnion('kind', [
  RenderedResultBaseSchema.extend({ kind: z.literal('frame'), sample: FrameSampleSchema }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('range'),
    samples: z.array(FrameSampleSchema).min(1),
  }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('comparison'),
    leftFrame: frame,
    rightFrame: frame,
    difference: unitInterval,
  }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('scope'),
    samples: z
      .array(
        z
          .object({
            frame,
            channel: z.string().trim().min(1),
            min: finite,
            max: finite,
            mean: fromEngine(finite),
            p10: fromEngine(finite),
            p50: fromEngine(finite),
            p90: fromEngine(finite),
            nearBlackRatio: fromEngine(unitInterval),
            nearWhiteRatio: fromEngine(unitInterval),
            coverageRatio: fromEngine(unitInterval),
          })
          .strict(),
      )
      .min(1),
  }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('shot_color'),
    sample: ShotColorSampleSchema,
  }).strict(),
  MotionResultBaseSchema.extend({
    kind: z.literal('motion'),
    samples: z
      .array(
        z
          .object({
            frame,
            value: fromEngine(finite),
            point: fromEngine(PointSchema),
            bounds: fromEngine(BoundsSchema),
          })
          .strict(),
      )
      .min(2),
  }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('speech'),
    /** Timeline seconds. */
    words: z.array(z.object({ word: z.string(), start: finite, end: finite }).strict()),
  }).strict(),
  ResultBaseSchema.extend({
    kind: z.literal('speech_edges'),
    renderSettings: z.null(),
    samples: z.array(SpeechEdgeAnswerSchema),
  }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('loudness'),
    sample: z
      .object({
        integratedLufs: finite,
        loudnessRangeLu: fromEngine(finite),
        truePeakDbfs: fromEngine(finite),
        /** The mix's highest sample before the full-scale clip (the true peak is after it). */
        samplePeakDbfs: fromEngine(finite),
        /** Each asked-about clip's speech level (LUFS), empty where nothing was audible. */
        voices: fromEngine(
          z.array(z.object({ clipId: z.string(), lufs: fromEngine(finite) }).strict()),
        ),
      })
      .strict(),
  }).strict(),
  RenderedResultBaseSchema.extend({
    kind: z.literal('audio'),
    samples: z
      .array(
        z
          .object({
            startFrame: frame,
            endFrame: frame,
            /** The MIX's peak and RMS over the window, whatever the boundary was measured on. */
            peakDbfs: finite,
            rmsDbfs: finite,
            boundaryJumpDb: fromEngine(finite.nonnegative()),
            /**
             * The level heard each side of the boundary, dBFS RMS: the spliced source over
             * the held background, raised to {@link AUDIBLE_RMS_FLOOR_DBFS}. A side AT the
             * floor had nothing audible on it.
             */
            boundaryBeforeDbfs: fromEngine(finite),
            boundaryAfterDbfs: fromEngine(finite),
          })
          .strict(),
      )
      .min(1),
  }).strict(),
]);
export type TemporalEvidenceResult = z.infer<typeof TemporalEvidenceResultSchema>;

export const TemporalEvidenceBatchSchema = z
  .object({
    /** Backward-compatible default. Per-result renderSettings is authoritative for lineage. */
    renderSettings: TemporalRenderSettingsSchema,
    results: z.array(TemporalEvidenceResultSchema),
  })
  .strict();
export type TemporalEvidenceBatch = z.infer<typeof TemporalEvidenceBatchSchema>;

export type TemporalReviewStatus = 'pass' | 'fail' | 'skipped';

export interface TemporalReviewCheck {
  readonly requestId: string;
  readonly kind: TemporalEvidenceRequest['kind'];
  readonly status: TemporalReviewStatus;
  readonly issues: readonly string[];
  /**
   * The first frame the evidence itself shows at fault, when a range found one. A range
   * window starts two frames before the boundary it watches, so its start is not where the
   * defect is: `edit_range_184` reported black frame 184 and the finding jumped to 182.
   */
  readonly atFrame?: number;
}

export interface TemporalReviewReport {
  readonly ok: boolean;
  readonly projectRevision: number;
  readonly checks: readonly TemporalReviewCheck[];
  readonly evidenceRequestIds: readonly string[];
}

function sortedByFrame<T extends { readonly frame: number }>(samples: readonly T[]): T[] {
  return [...samples].sort((left, right) => left.frame - right.frame);
}

function rangeIssues(
  request: Extract<TemporalEvidenceRequest, { kind: 'range' }>,
  result: Extract<TemporalEvidenceResult, { kind: 'range' }>,
  authoredBlack: AuthoredBlack,
): string[] {
  const issues: string[] = [];
  const samples = sortedByFrame(result.samples);
  if (request.checks.includes('black_frames')) {
    const black = samples.filter(
      (sample) =>
        sample.blackRatio >= BLACK_FRAME.reviewFrameRatio.value && !authoredBlack(sample.frame),
    );
    if (black.length > 0)
      issues.push(`Unexpected black frame(s): ${black.map((s) => s.frame).join(', ')}.`);
  }
  if (request.checks.includes('flash_frames')) {
    for (let index = 1; index < samples.length - 1; index += 1) {
      const left = samples[index - 1]!;
      const center = samples[index]!;
      const right = samples[index + 1]!;
      if (
        Math.abs(center.luma - left.luma) >= 0.8 &&
        Math.abs(center.luma - right.luma) >= 0.8 &&
        Math.abs(left.luma - right.luma) <= 0.2
      ) {
        issues.push(`Isolated luma flash at frame ${center.frame}.`);
      }
    }
  }
  return issues;
}

function motionIssues(
  request: Extract<TemporalEvidenceRequest, { kind: 'motion' }>,
  result: Extract<TemporalEvidenceResult, { kind: 'motion' }>,
): string[] {
  const issues: string[] = [];
  const samples = sortedByFrame(result.samples);
  if (request.requireInsideFrame) {
    for (const sample of samples) {
      const bounds = sample.bounds;
      if (
        bounds &&
        (bounds.x < 0 ||
          bounds.y < 0 ||
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          bounds.x + bounds.width > 1 ||
          bounds.y + bounds.height > 1)
      ) {
        issues.push(`Target leaves frame bounds at frame ${sample.frame}.`);
      }
    }
  }
  if (request.maxAccelerationPerFrame !== undefined) {
    const numeric = samples.filter(
      (sample): sample is typeof sample & { readonly value: number } => sample.value !== undefined,
    );
    for (let index = 2; index < numeric.length; index += 1) {
      const a = numeric[index - 2]!;
      const b = numeric[index - 1]!;
      const c = numeric[index]!;
      const velocityA = (b.value - a.value) / (b.frame - a.frame);
      const velocityB = (c.value - b.value) / (c.frame - b.frame);
      if (Math.abs(velocityB - velocityA) > request.maxAccelerationPerFrame) {
        issues.push(`Motion acceleration exceeds its limit at frame ${b.frame}.`);
      }
    }
  }
  if (request.maxJitterPerFrame !== undefined) {
    const points = samples.filter(
      (
        sample,
      ): sample is typeof sample & { readonly point: { readonly x: number; readonly y: number } } =>
        sample.point !== undefined,
    );
    for (let index = 2; index < points.length; index += 1) {
      const a = points[index - 2]!;
      const b = points[index - 1]!;
      const c = points[index]!;
      const predictedX = (a.point.x + c.point.x) / 2;
      const predictedY = (a.point.y + c.point.y) / 2;
      const jitter = Math.hypot(b.point.x - predictedX, b.point.y - predictedY);
      if (jitter > request.maxJitterPerFrame) {
        issues.push(`Tracker/mask jitter exceeds its limit at frame ${b.frame}.`);
      }
    }
  }
  return issues;
}

type AudioRequest = Extract<TemporalEvidenceRequest, { kind: 'audio' }>;
type AudioSample = Extract<TemporalEvidenceResult, { kind: 'audio' }>['samples'][number];

const dbText = (value: number): string => (Math.round(value * 10) / 10).toFixed(1);

/** ` (a, b)` naming the clips, or nothing when the planner named none. */
const clipsText = (ids: readonly string[]): string =>
  ids.length === 0 ? '' : ` (${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', …' : ''})`;

/** Whether a boundary is a sound entering, a sound stopping, or a cut between two. */
type BoundaryKind = 'entry' | 'exit' | 'cut';

/**
 * What kind of boundary this is: from the splice's clips when the planner named them (only
 * clips starting there is an entry, only clips ending there an exit), else from the levels.
 *
 * The clips come first because the levels now carry the background (each side is the source
 * heard over what else plays), so a hard stop under a quiet bed no longer lands on the floor.
 * A mix-measured request has no clips, and there a side at {@link AUDIBLE_RMS_FLOOR_DBFS} was
 * silent.
 */
function boundaryKind(request: AudioRequest, before?: number, after?: number): BoundaryKind {
  const entering = request.splice?.toClipIds.length ?? 0;
  const leaving = request.splice?.fromClipIds.length ?? 0;
  if (entering > 0 && leaving === 0) return 'entry';
  if (leaving > 0 && entering === 0) return 'exit';
  if (entering > 0 || before === undefined || after === undefined) return 'cut';
  if (before <= AUDIBLE_RMS_FLOOR_DBFS && after > AUDIBLE_RMS_FLOOR_DBFS) return 'entry';
  if (after <= AUDIBLE_RMS_FLOOR_DBFS && before > AUDIBLE_RMS_FLOOR_DBFS) return 'exit';
  return 'cut';
}

/**
 * A boundary jump as a finding the model can act on: which track and clip, what kind of
 * boundary, the heard levels, and the fix.
 *
 * "Audio discontinuity 21.7 dB exceeds 12 dB" named no source and no remedy, so the model
 * re-faded the only clip it could see starting there, three times, and the number never moved:
 * it came from a radio call on another track. The engine now judges the spliced source over
 * what the other tracks play there, so a step that is masked is never reported. An entry is
 * read over its first {@link AUDIO_ONSET_SECONDS} s, an exit over its last.
 */
function describeBoundaryJump(
  request: AudioRequest,
  boundary: number,
  sample: AudioSample,
): string {
  const jump = dbText(sample.boundaryJumpDb ?? 0);
  const limit = `limit ${String(request.maxBoundaryJumpDb)} dB`;
  const splice = request.splice;
  const where =
    splice === undefined
      ? `at frame ${String(boundary)} in the mix`
      : `at frame ${String(boundary)} on track ${splice.trackIds.join(', ')}`;
  const before = sample.boundaryBeforeDbfs;
  const after = sample.boundaryAfterDbfs;
  const levels =
    before !== undefined && after !== undefined
      ? `, ${dbText(before)} → ${dbText(after)} dBFS as heard`
      : '';
  const onsetMs = String(Math.round(AUDIO_ONSET_SECONDS * 1000));
  switch (boundaryKind(request, before, after)) {
    case 'entry':
      return (
        `Audio enters abruptly ${where}${clipsText(splice?.toClipIds ?? [])}: ${jump} dB up ` +
        `in its first ${onsetMs} ms${levels} (${limit}). Fade it in (professional_audio ` +
        'level fadeInFrames) unless a hard entry is meant.'
      );
    case 'exit':
      return (
        `Audio stops abruptly ${where}${clipsText(splice?.fromClipIds ?? [])}: ${jump} dB ` +
        `down from its last ${onsetMs} ms${levels} (${limit}). Fade it out (professional_audio ` +
        'level fadeOutFrames) unless a hard stop is meant.'
      );
    case 'cut':
      return (
        `Audio level steps ${jump} dB across the cut ${where}` +
        `${clipsText([...(splice?.fromClipIds ?? []), ...(splice?.toClipIds ?? [])])}${levels} ` +
        `(${limit}). Fade the clips into each other (fadeOutFrames / fadeInFrames) or match ` +
        'their gain (adjust_audio).'
      );
  }
}

function issuesFor(
  request: TemporalEvidenceRequest,
  result: TemporalEvidenceResult,
  authoredBlack: AuthoredBlack,
): string[] {
  if (request.kind !== result.kind)
    return [`Expected ${request.kind} evidence, received ${result.kind}.`];
  const contractIssues: string[] = [];
  if (request.kind === 'frame' && result.kind === 'frame') {
    if (result.sample.frame !== request.atFrame) {
      contractIssues.push(
        `Frame result ${result.sample.frame} does not match requested frame ${request.atFrame}.`,
      );
    }
    // The probe aimed at "is there a film here" used to be the only probe that asserted
    // nothing. Run 4c9b5f82's programme was black from 10.0s to its end at 36.1s; the
    // midpoint frame (541) and the ending frame (1083) were both sampled, both came back
    // with `blackRatio: 1`, and both were checked only for having the right frame number on
    // them. The one finding the run reported was the two black frames that happened to fall
    // inside a +-2-frame range window around the final cut — which reads as a defect in
    // that cut rather than as twenty-six seconds of nothing.
    if (
      request.checks?.includes('black_frames') &&
      result.sample.blackRatio >= BLACK_FRAME.reviewFrameRatio.value &&
      !authoredBlack(request.atFrame)
    ) {
      contractIssues.push(`${request.reason} is black (frame ${request.atFrame}).`);
    }
  }
  if (request.kind === 'range' && result.kind === 'range') {
    const returnedFrames = new Set(result.samples.map((sample) => sample.frame));
    for (
      let expected = request.startFrame;
      expected < request.endFrame;
      expected += request.sampleEveryFrames
    ) {
      if (!returnedFrames.has(expected))
        contractIssues.push(`Range sample ${expected} is missing.`);
    }
    for (const sample of result.samples) {
      if (sample.frame < request.startFrame || sample.frame >= request.endFrame) {
        contractIssues.push(`Range sample ${sample.frame} is outside the requested window.`);
      }
    }
  }
  if (request.kind === 'comparison' && result.kind === 'comparison') {
    if (result.leftFrame !== request.leftFrame || result.rightFrame !== request.rightFrame) {
      contractIssues.push('Comparison result frames do not match the requested pair.');
    }
  }
  if (request.kind === 'scope' && result.kind === 'scope') {
    for (const sample of result.samples) {
      if (sample.frame < request.startFrame || sample.frame >= request.endFrame) {
        contractIssues.push(`Scope sample ${sample.frame} is outside the requested window.`);
      }
      if (!request.channels.includes(sample.channel as (typeof request.channels)[number])) {
        contractIssues.push(`Scope channel "${sample.channel}" was not requested.`);
      }
    }
  }
  if (request.kind === 'motion' && result.kind === 'motion') {
    const frames = new Set<number>();
    for (const sample of result.samples) {
      if (sample.frame < request.startFrame || sample.frame >= request.endFrame) {
        contractIssues.push(`Motion sample ${sample.frame} is outside the requested window.`);
      }
      if (frames.has(sample.frame))
        contractIssues.push(`Motion frame ${sample.frame} is duplicated.`);
      frames.add(sample.frame);
    }
    if (
      request.maxAccelerationPerFrame !== undefined &&
      result.samples.some((sample) => sample.value === undefined)
    ) {
      contractIssues.push('Motion acceleration evidence is missing numeric values.');
    }
    if (
      request.maxJitterPerFrame !== undefined &&
      result.samples.some((sample) => sample.point === undefined)
    ) {
      contractIssues.push('Motion jitter evidence is missing tracked points.');
    }
    if (
      request.requireInsideFrame &&
      result.samples.some((sample) => sample.bounds === undefined)
    ) {
      contractIssues.push('Motion bounds evidence is missing normalized bounds.');
    }
  }
  if (request.kind === 'audio' && result.kind === 'audio') {
    const samples = [...result.samples].sort(
      (left, right) => left.startFrame - right.startFrame || left.endFrame - right.endFrame,
    );
    for (const sample of samples) {
      if (
        sample.endFrame <= sample.startFrame ||
        sample.startFrame < request.startFrame ||
        sample.endFrame > request.endFrame
      ) {
        contractIssues.push(
          `Audio segment ${sample.startFrame}–${sample.endFrame} is outside the requested window.`,
        );
      }
    }
    if (
      samples[0]?.startFrame !== request.startFrame ||
      samples.at(-1)?.endFrame !== request.endFrame
    ) {
      contractIssues.push('Audio evidence does not cover the complete requested window.');
    }
    for (let index = 1; index < samples.length; index += 1) {
      if (samples[index - 1]!.endFrame !== samples[index]!.startFrame) {
        contractIssues.push('Audio evidence contains a gap or overlap between segments.');
      }
    }
  }
  if (contractIssues.length > 0) return contractIssues;
  if (request.kind === 'range' && result.kind === 'range')
    return rangeIssues(request, result, authoredBlack);
  if (request.kind === 'comparison' && result.kind === 'comparison') {
    return result.difference > request.maxDifference
      ? [`Frame difference ${result.difference} exceeds ${request.maxDifference}.`]
      : [];
  }
  if (request.kind === 'scope' && result.kind === 'scope') {
    return result.samples
      .filter((sample) => sample.min < request.legalMin || sample.max > request.legalMax)
      .map((sample) => `${sample.channel} exceeds legal scope at frame ${sample.frame}.`);
  }
  if (request.kind === 'motion' && result.kind === 'motion') return motionIssues(request, result);
  if (request.kind === 'audio' && result.kind === 'audio') {
    const issues: string[] = [];
    for (const sample of result.samples) {
      if (sample.peakDbfs > request.maxPeakDbfs) {
        issues.push(`Audio peak ${sample.peakDbfs} dBFS exceeds ${request.maxPeakDbfs} dBFS.`);
      }
      if (
        request.boundaryFrame !== undefined &&
        sample.boundaryJumpDb !== undefined &&
        sample.boundaryJumpDb !== null &&
        sample.boundaryJumpDb > request.maxBoundaryJumpDb
      ) {
        issues.push(describeBoundaryJump(request, request.boundaryFrame, sample));
      }
    }
    return issues;
  }
  if (request.kind === 'loudness' && result.kind === 'loudness') {
    const deviation = result.sample.integratedLufs - request.targetLufs;
    return Math.abs(deviation) > request.toleranceLu
      ? [
          `${request.channels} loudness ${result.sample.integratedLufs} LUFS misses the ` +
            `${request.targetLufs} LUFS target by ${deviation.toFixed(1)} LU ` +
            `(tolerance ${request.toleranceLu} LU).`,
        ]
      : [];
  }
  return [];
}

/** Validate lineage and judge only deterministic metrics requested by the caller. */
export function reviewTemporalEvidence(
  rawRequests: readonly unknown[],
  rawResults: readonly unknown[],
  /**
   * Frames the edit ITSELF takes to black — see {@link authoredBlackFrames}. Absent, every
   * black frame is judged a defect, which is what a caller without the project can know.
   */
  authoredBlack: AuthoredBlack = NOTHING_AUTHORED_BLACK,
): TemporalReviewReport {
  const requests = rawRequests.map((request) => TemporalEvidenceRequestSchema.parse(request));
  const results = rawResults.map((result) => TemporalEvidenceResultSchema.parse(result));
  const revisions = new Set(requests.map((request) => request.projectRevision));
  if (revisions.size !== 1)
    throw new Error('Temporal review requests must target one project revision.');
  const projectRevision = requests[0]?.projectRevision;
  if (projectRevision === undefined)
    throw new Error('Temporal review requires at least one request.');
  const resultById = new Map<string, TemporalEvidenceResult>();
  const requestIds = new Set<string>();
  for (const request of requests) {
    if (requestIds.has(request.requestId))
      throw new Error(`Duplicate temporal request "${request.requestId}".`);
    requestIds.add(request.requestId);
  }
  for (const result of results) {
    if (!requestIds.has(result.requestId))
      throw new Error(`Unexpected temporal result "${result.requestId}".`);
    if (resultById.has(result.requestId))
      throw new Error(`Duplicate temporal result "${result.requestId}".`);
    resultById.set(result.requestId, result);
  }
  const checks = requests.map((request): TemporalReviewCheck => {
    const result = resultById.get(request.requestId);
    if (!result)
      return {
        requestId: request.requestId,
        kind: request.kind,
        status: 'skipped',
        issues: [`Evidence was not returned for ${describeTemporalMoment(request)}.`],
      };
    if (result.projectRevision !== request.projectRevision) {
      return {
        requestId: request.requestId,
        kind: request.kind,
        status: 'fail',
        issues: [
          `Evidence revision ${result.projectRevision} does not match requested revision ${request.projectRevision}.`,
        ],
      };
    }
    const issues = issuesFor(request, result, authoredBlack);
    const atFrame =
      issues.length > 0 && request.kind === 'range' && result.kind === 'range'
        ? firstBlackFrame(result, authoredBlack)
        : undefined;
    return {
      requestId: request.requestId,
      kind: request.kind,
      status: issues.length === 0 ? 'pass' : 'fail',
      issues,
      ...(atFrame === undefined ? {} : { atFrame }),
    };
  });
  return {
    ok: checks.every((check) => check.status === 'pass'),
    projectRevision,
    checks: diagnoseWholeProgrammeBlack(requests, checks),
    evidenceRequestIds: requests.map((request) => request.requestId),
  };
}

/**
 * Where in the programme a request looks, in words a finding can carry.
 *
 * A check the review did NOT make has to say which moment went unchecked: a partial review
 * that names only request ids tells the editor nothing about what might still be wrong.
 *
 * @param request - The evidence request.
 * @returns e.g. `frame 0`, `frames 1480–1500`, `frames 899 and 900`.
 */
export function describeTemporalMoment(request: TemporalEvidenceRequest): string {
  switch (request.kind) {
    case 'frame':
      return `frame ${String(request.atFrame)}`;
    case 'comparison':
      return `frames ${String(request.leftFrame)} and ${String(request.rightFrame)}`;
    case 'speech_edges':
      return `the speech at ${String(request.edges.length)} cut(s)`;
    default:
      return `frames ${String(request.startFrame)}–${String(request.endFrame)}`;
  }
}

/** Opens every account of a review that looked at some requested moments and not others. */
export const PARTIAL_REVIEW_PREFIX = 'Partial review:';
/** How many unchecked moments an account names before it summarises the rest. */
const MAX_NAMED_UNCHECKED = 6;

/**
 * The honest account of a review over partial evidence (#99): how many of the requested
 * moments it checked, and which ones it did NOT, by place in the programme.
 *
 * Only for an acquisition that stopped early. Reviewing three of five moments is strictly
 * better than reviewing none, but only if the account never reads as a full review.
 *
 * @param requests - Every request the review planned.
 * @param report - The review over whatever evidence came back.
 * @param reason - Why the rest came back without evidence (the acquirer's `incomplete`).
 * @returns `undefined` when every request was checked; the account otherwise.
 */
export function describePartialTemporalReview(
  requests: readonly TemporalEvidenceRequest[],
  report: TemporalReviewReport,
  reason: string,
): string | undefined {
  const unchecked = report.checks.filter((check) => check.status === 'skipped');
  if (unchecked.length === 0) return undefined;
  const byId = new Map(requests.map((request) => [request.requestId, request]));
  const checked = report.checks.length - unchecked.length;
  const failed = report.checks.filter((check) => check.status === 'fail').length;
  const named = unchecked.slice(0, MAX_NAMED_UNCHECKED).map((check) => {
    // By place in the programme. The request id is not a place, and the editor reads this.
    const request = byId.get(check.requestId);
    return request ? describeTemporalMoment(request) : 'one moment';
  });
  const more =
    unchecked.length > MAX_NAMED_UNCHECKED
      ? `, and ${String(unchecked.length - MAX_NAMED_UNCHECKED)} more`
      : '';
  const verdict = failed === 0 ? ' and found nothing wrong there' : '';
  return (
    `${PARTIAL_REVIEW_PREFIX} checked ${String(checked)} of ${String(report.checks.length)} ` +
    `requested moments${verdict}; not checked: ${named.join(', ')}${more}. ${reason}`
  );
}

/** The earliest black frame a range sampled that the edit did not author, if any. */
function firstBlackFrame(
  result: Extract<TemporalEvidenceResult, { kind: 'range' }>,
  authoredBlack: AuthoredBlack,
): number | undefined {
  const frames = result.samples
    .filter(
      (sample) =>
        sample.blackRatio >= BLACK_FRAME.reviewFrameRatio.value && !authoredBlack(sample.frame),
    )
    .map((sample) => sample.frame);
  return frames.length === 0 ? undefined : Math.min(...frames);
}

/** Whether the edit itself puts black on screen at a sequence frame. */
export type AuthoredBlack = (frame: number) => boolean;

const NOTHING_AUTHORED_BLACK: AuthoredBlack = () => false;

/**
 * The engine's black level: a sampled pixel at or below this luma counts as black
 * (`engine/python/.../validation/temporal_evidence.py` `_BLACK_LUMA_THRESHOLD`). A picture
 * composited over black at this opacity or less cannot put a brighter pixel on screen, so it
 * is the opacity at which an authored fade REACHES black by the review's own measure. The
 * old 0.02 disagreed with the engine: the last frames of every fade rendered black while
 * still reading as "authored visible" (run `d8d2e445`, frames 1797–1799 at 0.110/0.074/0.037).
 */
const BLACK_LUMA = 0.1;

/**
 * Frames at which the timeline, as authored, shows no picture — so a black frame there is
 * the edit, not a defect in it.
 *
 * The review sampled black and called it a defect whatever put it there. Run `6cb12e30` was
 * briefed "fade to black with the music"; the model keyframed beach-sunset's opacity 1 → 0
 * over the last 1.5 s, the review reported "Program ending is black (frame 1799)" with the
 * instruction "Fix only these", and the model "fixed" it by ending the fade at opacity 0.35
 * — undoing what the editor asked for.
 *
 * Read off the same per-frame plan the export composites from (`editor-core` `framePlanAt`,
 * parity-pinned to the engine's `frame_plan.py`): a frame is authored black when there IS
 * picture on the timeline at that instant and either every picture layer is faded to nothing
 * by its own opacity keyframes or its own transition out, or the top one is inside a
 * dip-to-black transition. A frame
 * with no picture at all is never excused — that is a gap, the defect this check exists for.
 *
 * @param project - The reviewed project, at the revision the evidence was rendered from.
 * @returns A predicate over sequence frames (sampled at `frame / project.fps`, as the
 *   evidence renderer samples them).
 */
export function authoredBlackFrames(project: Project): AuthoredBlack {
  const cache = new Map<number, boolean>();
  const clips = new Map(
    project.timeline.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)),
  );
  return (frame) => {
    const known = cache.get(frame);
    if (known !== undefined) return known;
    const plan = framePlanAt(
      project.timeline,
      project.assets,
      frame / project.fps,
      project.resolution,
    );
    // Back to front, as the export composites them.
    const pictures = plan.layers.filter((layer) => layer.kind === 'picture' && !layer.matteOnly);
    const top = pictures.at(-1);
    const authored =
      top !== undefined &&
      // A dip-colour pass renders opaque (`transition_passes/dissolves.py#dip_color`), so the
      // top picture dipping through black hides everything under it, the outgoing shot's
      // under-layer included.
      (top.transitions.some((transition) => dipsToBlack(transition.kind)) ||
        pictures.every((layer) => {
          const clip = clips.get(layer.clipId ?? '');
          return fadedToBlack(layer, clip) || leavesTheScreen(layer, clip);
        }));
    cache.set(frame, authored);
    return authored;
  };
}

/**
 * Whether a picture layer is, by its own authored opacity, black or on its way to or from
 * black at this instant.
 *
 * At or below {@link BLACK_LUMA} it is black outright. Above it, the layer may still be inside
 * an opacity ramp the edit authored to end at black (a fade-out) or to start from it (a
 * fade-in): a frame the review measures black there is that fade's own tail, not a defect.
 * A fade that ends exactly at the sequence end reaches black on a frame that is never
 * rendered, so without the ramp its last rendered frames could never be excused.
 */
function fadedToBlack(
  layer: { readonly opacity: number; readonly localTime: number },
  clip: { readonly keyframes: readonly Keyframe[] } | undefined,
): boolean {
  if (layer.opacity <= BLACK_LUMA) return true;
  if (clip === undefined) return false;
  const ramp = clip.keyframes
    .filter((keyframe) => keyframe.property === 'opacity')
    .sort((a, b) => a.time - b.time);
  const next = ramp.find((keyframe) => keyframe.time > layer.localTime);
  const previous = ramp.filter((keyframe) => keyframe.time <= layer.localTime).at(-1);
  if (next === undefined || previous === undefined) return false;
  const fadingOut = next.value <= BLACK_LUMA && previous.value > next.value;
  const fadingIn = previous.value <= BLACK_LUMA && next.value > previous.value;
  return fadingOut || fadingIn;
}

/** Whether a picture layer is inside its own transition out, with no next shot to reveal. */
function leavesTheScreen(
  layer: { readonly transitions: readonly { readonly role: 'in' | 'out' }[] },
  clip: Clip | undefined,
): boolean {
  const exit = clip?.effects.find((effect) => effect.type === TRANSITION_OUT_EFFECT_TYPE);
  return (
    exit !== undefined &&
    exit.params.toClipId === undefined &&
    layer.transitions.some((transition) => transition.role === 'out')
  );
}

/** A catalogue transition that passes through solid black (Fade to Black, Dip to Black). */
function dipsToBlack(kind: string): boolean {
  const entry = getTransition(kind);
  if (entry === undefined || entry.renderKind !== 'dip-color') return false;
  const { red, green, blue } = entry.params as { red?: number; green?: number; blue?: number };
  return red === 0 && green === 0 && blue === 0;
}

/** The sentence every black range gets when the whole programme is black. */
const NO_PICTURE_DETAIL =
  'Every sampled moment of this programme is black. That is not a defect in the cuts — it ' +
  'is what a timeline with no picture under its overlays looks like. Put footage, a still ' +
  'or a stock clip on a video track.';

/**
 * Replace fifteen restatements of one fact with one fact.
 *
 * When a timeline carries only text overlays, EVERY sampled frame is black, so every
 * black-frame check fails and the run reports "Unexpected black frame(s): 0, 1, 2." once
 * per edit boundary. Run e30c1fe9 ended on fifteen such lines, which read as fifteen
 * broken cuts and sent the model looking for transitions to fix. The per-range reading is
 * right and the conclusion drawn from it is wrong: the defect is not at the boundaries,
 * it is that there is no film.
 *
 * Only fires when EVERY black-frame range failed. One black range among clean ones is a
 * real flash at a real cut and keeps its own precise frame numbers.
 */
function diagnoseWholeProgrammeBlack(
  requests: readonly TemporalEvidenceRequest[],
  checks: readonly TemporalReviewCheck[],
): TemporalReviewCheck[] {
  const blackRequested = new Set(
    requests
      .filter((request) => request.kind === 'range' && request.checks.includes('black_frames'))
      .map((request) => request.requestId),
  );
  if (blackRequested.size < 2) return [...checks];
  const judged = checks.filter((check) => blackRequested.has(check.requestId));
  const everyRangeBlack =
    judged.length === blackRequested.size &&
    judged.every((check) => check.issues.some((issue) => issue.startsWith('Unexpected black')));
  if (!everyRangeBlack) return [...checks];
  return checks.map((check) =>
    blackRequested.has(check.requestId)
      ? {
          ...check,
          issues: [
            NO_PICTURE_DETAIL,
            ...check.issues.filter((issue) => !issue.startsWith('Unexpected black')),
          ],
        }
      : check,
  );
}

export interface TemporalReviewPlanInput {
  readonly projectRevision: number;
  readonly command: EditorCommand;
  readonly facts: readonly EditorCommandFact[];
  readonly sequenceFps: number;
  readonly durationFrames: number;
}

export interface TemporalEditReviewPlanInput {
  readonly projectRevision: number;
  readonly edit: EditResult;
  readonly sequenceFps: number;
  readonly durationFrames: number;
  readonly maxRequests?: number;
}

const CRITICAL_TIME_FACTS = new Set([
  'newCutSeconds',
  'newStartSeconds',
  'newEndSeconds',
  'sequenceStartSeconds',
  'pictureCutSeconds',
  'soundCutSeconds',
  'switchSequenceSeconds',
]);

function representativeFrameRequests(
  projectRevision: number,
  durationFrames: number,
): TemporalEvidenceRequest[] {
  const lastFrame = durationFrames - 1;
  const representative = [...new Set([0, Math.floor(lastFrame / 2), lastFrame])];
  return representative.map((atFrame, index) => ({
    schemaVersion: TEMPORAL_EVIDENCE_VERSION,
    requestId: `representative_${index}_${atFrame}`,
    projectRevision,
    kind: 'frame',
    atFrame,
    metrics: ['luma', 'black_ratio', 'perceptual_hash'],
    // These three frames are the run's answer to "is there a film here at all", so they
    // assert on the black ratio they already measure rather than reporting it and stopping.
    checks: ['black_frames'],
    reason:
      index === 0
        ? 'Program opening'
        : index === representative.length - 1
          ? 'Program ending'
          : 'Program midpoint',
  }));
}

function assertPlanBounds(sequenceFps: number, durationFrames: number): void {
  if (!Number.isFinite(sequenceFps) || sequenceFps <= 0) {
    throw new Error('sequenceFps must be positive.');
  }
  if (!Number.isInteger(durationFrames) || durationFrames < 1) {
    throw new Error('durationFrames must be positive.');
  }
}

function boundedMotionWindows(startFrame: number, endFrame: number): readonly [number, number][] {
  const boundedEnd = Math.max(startFrame + 1, endFrame);
  if (boundedEnd - startFrame <= 300) return [[startFrame, boundedEnd]];
  const width = 100;
  const middle = Math.max(startFrame, Math.floor((startFrame + boundedEnd - width) / 2));
  return [
    [startFrame, startFrame + width],
    [middle, middle + width],
    [boundedEnd - width, boundedEnd],
  ];
}

/** An interior cut on one or more audio tracks, as the edit planner found it. */
interface AudioBoundary {
  readonly frame: number;
  readonly trackIds: Set<string>;
}

/**
 * The splice at `boundaryFrame`: its tracks, and the clips on them that end or start there
 * in the edited timeline, matched on the frame grid the boundary was found on.
 *
 * Read from the AFTER timeline because that is what is reviewed. A frame where a moved clip
 * used to be may have no clip edge left on it; the track still names what to measure.
 */
function spliceAt(
  after: Timeline,
  trackIds: ReadonlySet<string>,
  boundaryFrame: number,
  fps: number,
): z.infer<typeof AudioSpliceSchema> {
  const clips = after.tracks
    .filter((track) => trackIds.has(track.id))
    .flatMap((track) => track.clips);
  const onFrame = (seconds: number): boolean => Math.round(seconds * fps) === boundaryFrame;
  const ids = (edge: 'start' | 'end'): string[] =>
    clips
      .filter((clip) => onFrame(clip[edge]))
      .map((clip) => clip.id)
      .sort()
      .slice(0, MAX_SPLICE_IDS);
  return {
    trackIds: [...trackIds].sort().slice(0, MAX_SPLICE_IDS),
    fromClipIds: ids('end'),
    toClipIds: ids('start'),
  };
}

/** Plan review directly from the validated before/after edit, independent of route/model prose. */
export function planTemporalEvidenceForEdit(
  input: TemporalEditReviewPlanInput,
): TemporalEvidenceRequest[] {
  assertPlanBounds(input.sequenceFps, input.durationFrames);
  const diff = input.edit.diff;
  if (!diff) return [];
  const maxRequests = Math.max(1, Math.min(64, input.maxRequests ?? 48));
  const beforeTracks = new Map(diff.before.tracks.map((track) => [track.id, track]));
  const afterTracks = new Map(diff.after.tracks.map((track) => [track.id, track]));
  const trackIds = [...new Set([...beforeTracks.keys(), ...afterTracks.keys()])].sort();
  const visualFrames = new Set<number>();
  // Each audio window's centre, and — when a clip edge on an audio track makes it a cut — the
  // tracks that cut is made of. The engine judges those tracks over what else plays there.
  const audioFrames = new Map<number, AudioBoundary | undefined>();
  const addAudioFrame = (rawFrame: number, spliceTrackId?: string): void => {
    const centre = Math.max(0, Math.min(input.durationFrames - 1, rawFrame));
    const interior = rawFrame > 0 && rawFrame < input.durationFrames;
    const known = audioFrames.get(centre);
    if (spliceTrackId === undefined || !interior) {
      audioFrames.set(centre, known);
      return;
    }
    if (known === undefined) {
      audioFrames.set(centre, { frame: rawFrame, trackIds: new Set([spliceTrackId]) });
    } else {
      known.trackIds.add(spliceTrackId);
    }
  };
  const motionRequests: TemporalEvidenceRequest[] = [];
  let visualChanged = false;
  for (const trackId of trackIds) {
    const before = beforeTracks.get(trackId);
    const after = afterTracks.get(trackId);
    const trackType = after?.type ?? before?.type;
    if (
      JSON.stringify({ hidden: before?.hidden, muted: before?.muted }) !==
      JSON.stringify({ hidden: after?.hidden, muted: after?.muted })
    ) {
      if (trackType === 'audio') {
        addAudioFrame(0);
        addAudioFrame(input.durationFrames - 1);
      } else {
        visualFrames.add(0);
        visualFrames.add(input.durationFrames - 1);
        visualChanged = true;
      }
    }
    const beforeClips = new Map((before?.clips ?? []).map((clip) => [clip.id, clip]));
    const afterClips = new Map((after?.clips ?? []).map((clip) => [clip.id, clip]));
    const clipIds = [...new Set([...beforeClips.keys(), ...afterClips.keys()])].sort();
    for (const clipId of clipIds) {
      const left = beforeClips.get(clipId);
      const right = afterClips.get(clipId);
      if (JSON.stringify(left) === JSON.stringify(right)) continue;
      const beforeAudio = left?.effects.find((effect) => effect.type === 'audio_gain');
      const afterAudio = right?.effects.find((effect) => effect.type === 'audio_gain');
      const audioMixChanged = JSON.stringify(beforeAudio) !== JSON.stringify(afterAudio);
      const edgeFrames = [left?.start, left?.end, right?.start, right?.end]
        .filter((value): value is number => value !== undefined)
        .map((value) => Math.round(value * input.sequenceFps));
      const frames = edgeFrames.map((value) =>
        Math.max(0, Math.min(input.durationFrames - 1, value)),
      );
      if (audioMixChanged) {
        const clip = right ?? left;
        if (clip) {
          const startFrame = Math.max(
            0,
            Math.min(input.durationFrames - 1, Math.floor(clip.start * input.sequenceFps)),
          );
          const endFrame = Math.max(
            startFrame,
            Math.min(input.durationFrames - 1, Math.ceil(clip.end * input.sequenceFps) - 1),
          );
          addAudioFrame(startFrame);
          addAudioFrame(Math.floor((startFrame + endFrame) / 2));
          addAudioFrame(endFrame);
          const lane = (afterAudio?.keyframes ?? []).filter(
            (keyframe) => keyframe.property === 'gainDb',
          );
          if (lane.length > 0) {
            const quietest = lane.reduce((low, k) => (k.value < low.value ? k : low), lane[0]!);
            const loudest = lane.reduce((high, k) => (k.value > high.value ? k : high), lane[0]!);
            for (const keyframe of [quietest, loudest]) {
              addAudioFrame(
                Math.max(
                  startFrame,
                  Math.min(endFrame, Math.round((clip.start + keyframe.time) * input.sequenceFps)),
                ),
              );
            }
          }
        }
      }
      if (trackType === 'audio') {
        edgeFrames.forEach((edgeFrame) => addAudioFrame(edgeFrame, trackId));
      } else {
        visualChanged = true;
        frames.forEach((criticalFrame) => visualFrames.add(criticalFrame));
        if (right) {
          const beforeEffects = new Map((left?.effects ?? []).map((effect) => [effect.id, effect]));
          const beforeMasks = new Map(masksOf(left ?? {}).map((mask) => [mask.id, mask]));
          // Changed trackers, and (schema v22) changed box masks on the clip's mask stack —
          // the engine measures a mask's box motion from `Clip.masks`, keyed by mask id.
          const changedTargets: { readonly id: string; readonly kind: 'tracker' | 'mask' }[] = [
            ...right.effects
              .filter(
                (effect) =>
                  effect.type === 'object_track' &&
                  JSON.stringify(beforeEffects.get(effect.id)) !== JSON.stringify(effect),
              )
              .map((effect) => ({ id: effect.id, kind: 'tracker' as const })),
            ...masksOf(right)
              .filter(
                (mask) =>
                  (mask.kind === 'rectangle' || mask.kind === 'ellipse') &&
                  JSON.stringify(beforeMasks.get(mask.id)) !== JSON.stringify(mask),
              )
              .map((mask) => ({ id: mask.id, kind: 'mask' as const })),
          ];
          for (const { id: targetId, kind: targetKind } of changedTargets) {
            const clipStart = Math.max(
              0,
              Math.min(input.durationFrames - 1, Math.floor(right.start * input.sequenceFps)),
            );
            const clipEnd = Math.max(
              clipStart + 1,
              Math.min(input.durationFrames, Math.ceil(right.end * input.sequenceFps)),
            );
            boundedMotionWindows(clipStart, clipEnd).forEach(([startFrame, endFrame], index) => {
              motionRequests.push({
                schemaVersion: TEMPORAL_EVIDENCE_VERSION,
                requestId: `edit_${targetKind}_${targetId}_${index}`,
                projectRevision: input.projectRevision,
                kind: 'motion',
                startFrame,
                endFrame,
                targetId,
                targetKind,
                property: 'x',
                maxAccelerationPerFrame: 0.08,
                maxJitterPerFrame: 0.08,
                requireInsideFrame: true,
                reason: `Changed ${targetKind} motion`,
              });
            });
          }
        }
      }
    }
    const beforeLayers = new Map(
      (before ? effectLayersOf(before) : []).map((layer) => [layer.id, layer]),
    );
    const afterLayers = new Map(
      (after ? effectLayersOf(after) : []).map((layer) => [layer.id, layer]),
    );
    for (const layerId of [...new Set([...beforeLayers.keys(), ...afterLayers.keys()])].sort()) {
      const left = beforeLayers.get(layerId);
      const right = afterLayers.get(layerId);
      if (JSON.stringify(left) === JSON.stringify(right)) continue;
      visualChanged = true;
      [left?.start, left?.end, right?.start, right?.end]
        .filter((value): value is number => value !== undefined)
        .map((value) =>
          Math.max(0, Math.min(input.durationFrames - 1, Math.round(value * input.sequenceFps))),
        )
        .forEach((criticalFrame) => visualFrames.add(criticalFrame));
    }
  }
  const representativeRequests = visualChanged
    ? representativeFrameRequests(input.projectRevision, input.durationFrames)
    : [];
  const visualRequests: TemporalEvidenceRequest[] = [];
  for (const criticalFrame of [...visualFrames].sort((left, right) => left - right)) {
    const startFrame = Math.max(0, criticalFrame - 2);
    const endFrame = Math.min(input.durationFrames, criticalFrame + 3);
    if (endFrame <= startFrame) continue;
    visualRequests.push({
      schemaVersion: TEMPORAL_EVIDENCE_VERSION,
      requestId: `edit_range_${criticalFrame}`,
      projectRevision: input.projectRevision,
      kind: 'range',
      startFrame,
      endFrame,
      sampleEveryFrames: 1,
      checks: ['black_frames', 'flash_frames'],
      reason: 'Changed visual edit boundary',
    });
  }
  const audioRequests: TemporalEvidenceRequest[] = [];
  for (const [criticalFrame, cut] of [...audioFrames].sort(([left], [right]) => left - right)) {
    const startFrame = Math.max(0, criticalFrame - 2);
    const endFrame = Math.min(input.durationFrames, criticalFrame + 3);
    if (endFrame <= startFrame) continue;
    const boundaryFrame =
      cut !== undefined && cut.frame > startFrame && cut.frame < endFrame ? cut.frame : undefined;
    audioRequests.push({
      schemaVersion: TEMPORAL_EVIDENCE_VERSION,
      requestId: `edit_audio_${criticalFrame}`,
      projectRevision: input.projectRevision,
      kind: 'audio',
      startFrame,
      endFrame,
      channels: 'mix',
      maxPeakDbfs: AUDIO_PEAK_DBFS.review.value,
      maxBoundaryJumpDb: MAX_AUDIO_BOUNDARY_JUMP_DB,
      ...(boundaryFrame === undefined || cut === undefined
        ? {}
        : {
            boundaryFrame,
            splice: spliceAt(diff.after, cut.trackIds, boundaryFrame, input.sequenceFps),
          }),
      reason: boundaryFrame === undefined ? 'Changed audio level' : 'Changed audio edit boundary',
    });
  }
  const requests = representativeRequests.slice(0, maxRequests);
  let visualIndex = 0;
  let audioIndex = 0;
  let motionIndex = 0;
  while (
    requests.length < maxRequests &&
    (motionIndex < motionRequests.length ||
      visualIndex < visualRequests.length ||
      audioIndex < audioRequests.length)
  ) {
    const motion = motionRequests[motionIndex];
    if (motion && requests.length < maxRequests) {
      requests.push(motion);
      motionIndex += 1;
    }
    const visual = visualRequests[visualIndex];
    if (visual && requests.length < maxRequests) {
      requests.push(visual);
      visualIndex += 1;
    }
    const audio = audioRequests[audioIndex];
    if (audio && requests.length < maxRequests) {
      requests.push(audio);
      audioIndex += 1;
    }
  }
  return requests;
}

/** Choose bounded representative frames and command-fact windows, never arbitrary timestamps. */
export function planTemporalEvidence(input: TemporalReviewPlanInput): TemporalEvidenceRequest[] {
  assertPlanBounds(input.sequenceFps, input.durationFrames);
  const lastFrame = input.durationFrames - 1;
  const requests = representativeFrameRequests(input.projectRevision, input.durationFrames);
  const criticalFrames = [
    ...new Set(
      input.facts
        .filter((fact) => CRITICAL_TIME_FACTS.has(fact.name) && typeof fact.value === 'number')
        .map((fact) =>
          Math.max(0, Math.min(lastFrame, Math.round((fact.value as number) * input.sequenceFps))),
        ),
    ),
  ];
  for (const criticalFrame of criticalFrames) {
    const startFrame = Math.max(0, criticalFrame - 2);
    const endFrame = Math.min(input.durationFrames, criticalFrame + 3);
    if (endFrame <= startFrame) continue;
    requests.push({
      schemaVersion: TEMPORAL_EVIDENCE_VERSION,
      requestId: `critical_range_${criticalFrame}`,
      projectRevision: input.projectRevision,
      kind: 'range',
      startFrame,
      endFrame,
      sampleEveryFrames: 1,
      checks: ['black_frames', 'flash_frames'],
      reason: `Critical temporal window produced by ${input.command.type}`,
    });
  }
  if (input.command.type === 'j_cut_edit' || input.command.type === 'l_cut_edit') {
    const soundCut = input.facts.find((fact) => fact.name === 'soundCutSeconds');
    if (typeof soundCut?.value === 'number') {
      const rawCut = Math.round(soundCut.value * input.sequenceFps);
      const center = Math.max(0, Math.min(lastFrame, rawCut));
      const startFrame = Math.max(0, center - 2);
      const endFrame = Math.min(input.durationFrames, center + 3);
      const boundaryFrame = rawCut > startFrame && rawCut < endFrame ? rawCut : undefined;
      requests.push({
        schemaVersion: TEMPORAL_EVIDENCE_VERSION,
        requestId: `audio_cut_${center}`,
        projectRevision: input.projectRevision,
        kind: 'audio',
        startFrame,
        endFrame,
        channels: 'mix',
        maxPeakDbfs: AUDIO_PEAK_DBFS.review.value,
        maxBoundaryJumpDb: MAX_AUDIO_BOUNDARY_JUMP_DB,
        ...(boundaryFrame === undefined ? {} : { boundaryFrame }),
        reason: `Audio continuity across ${input.command.type}`,
      });
    }
  }
  return requests;
}
