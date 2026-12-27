/** Changing one thing about how a clip sounds without losing the rest. */
import type { Clip } from '@framepilot/timeline-schema';
import type { AdjustAudioOp } from './operations.js';

type Mix = Omit<AdjustAudioOp, 'type' | 'clipId'>;

/** The settings `adjust_audio` clears when it does not name them. */
const FADER_FIELDS = [
  'fadeInSeconds',
  'fadeOutSeconds',
  'fadeCurve',
  'muted',
  'normalize',
  'duckUnderTrackIds',
  'duckAmountDb',
] as const satisfies readonly (keyof Mix)[];

const gainOf = (clip: Clip): Clip['effects'][number] | undefined =>
  clip.effects.find((effect) => effect.type === 'audio_gain');

/**
 * `adjust_audio` for `clip` with everything it already has restated and `changes` on top.
 *
 * The EQ, the compressor and the gain lane are the operation's to carry: it keeps them when they
 * are not named.
 */
export function adjustAudioKeeping(clip: Clip, changes: Partial<Mix>): AdjustAudioOp {
  const params = gainOf(clip)?.params ?? {};
  const kept = Object.fromEntries(
    FADER_FIELDS.filter((field) => params[field] !== undefined).map((field) => [
      field,
      params[field],
    ]),
  );
  const gainDb = typeof params.gainDb === 'number' ? params.gainDb : 0;
  return { type: 'adjust_audio', clipId: clip.id, gainDb, ...kept, ...changes };
}

/** `adjust_audio` that gives the clip `toClipId` the whole mix of `clip`, or none when it has none. */
export function copyMixTo(clip: Clip, toClipId: string): AdjustAudioOp | undefined {
  const gain = gainOf(clip);
  if (gain === undefined) return undefined;
  const { eq, dynamics } = gain.params as Pick<Mix, 'eq' | 'dynamics'>;
  return {
    ...adjustAudioKeeping(clip, {}),
    clipId: toClipId,
    ...(eq === undefined ? {} : { eq }),
    ...(dynamics === undefined ? {} : { dynamics }),
    ...(gain.keyframes.length === 0
      ? {}
      : {
          automation: {
            property: 'gainDb',
            points: gain.keyframes
              .filter((keyframe) => keyframe.property === 'gainDb')
              .map(({ time, value, easing }) => ({
                timeSeconds: time,
                value: Number(value),
                easing,
              })),
          },
        }),
  };
}
