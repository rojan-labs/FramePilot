/**
 * What has been DONE to a clip or a track, in the words every model-facing surface uses.
 *
 * Three travel-reel runs (2026-12-24) put a 1.5–2 s fade-out on the music and each then told the
 * editor the piece had no fade-out; an interview run set the same voice chain fourteen times and
 * measured twelve, because nothing said what the chain was. The settings were in the project the
 * whole time. The rows the model plans from carried ids, times and picture words only.
 *
 * This module is the ONE place a treatment becomes words. The standing timeline view, the clip
 * reads (`get_timeline`, `get_clips`, `get_clip`) and the result of an edit to the sound
 * (`kernel/sound-note.ts`) all render from here, so they cannot disagree.
 *
 * Only what departs from the default is worded: an untreated clip has no words, and an untreated
 * project's prompt does not move by a byte.
 */
import {
  CLIP_BLUR_EFFECT_TYPE,
  COLOR_GRADE_EFFECT_TYPE,
  TRANSITION_EFFECT_TYPE,
  TRANSITION_OUT_EFFECT_TYPE,
  clipAnimation,
  maskedCorrections,
} from '@framepilot/editor-core';
import type { Clip, Effect, Track } from '@framepilot/timeline-schema';

/** Between two treatments of one clip, as between any two facts on a row. */
export const TREATMENT_SEPARATOR = ' · ';

/** Fewest clips (or listed rows) a shared treatment is stated once for instead of repeated. */
const MIN_CLIPS_TO_STATE_ONCE = 3;

/** The settings of a clip's sound, in the order they are read out. */
export const SOUND_FACET_KEYS = [
  'muted',
  'gain',
  'fadeIn',
  'fadeOut',
  'fadeCurve',
  'normalize',
  'duck',
  'eq',
  'compressor',
] as const;
type SoundFacetKey = (typeof SOUND_FACET_KEYS)[number];

/** One setting of a clip's sound: the noun and its value, apart so a change can name both. */
export interface SoundFacet {
  readonly key: SoundFacetKey;
  readonly label: string;
  /** Empty for a switch (muted, peak-normalized), which is on by being listed. */
  readonly value: string;
}

/** Effects that are what the clip IS, or that have their own words below. */
const EFFECTS_WORDED_ELSEWHERE: ReadonlySet<string> = new Set([
  'audio_gain',
  'caption',
  'text',
  'shape',
  TRANSITION_EFFECT_TYPE,
  TRANSITION_OUT_EFFECT_TYPE,
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const trimmed = (value: number): string => String(Math.round(value * 100) / 100);
const signed = (value: number): string => `${value > 0 ? '+' : ''}${trimmed(value)}`;

function eqWords(eq: unknown): string {
  const bands = isRecord(eq) && Array.isArray(eq.bands) ? eq.bands.filter(isRecord) : [];
  return bands
    .map((band) => {
      const boost = finite(band.gainDb);
      return `${String(band.kind)} ${trimmed(finite(band.frequencyHz) ?? 0)} Hz${
        boost === undefined ? '' : ` ${signed(boost)} dB`
      }`;
    })
    .join(' + ');
}

function compressorWords(dynamics: unknown): string {
  if (!isRecord(dynamics)) return '';
  const makeup = finite(dynamics.makeupGainDb) ?? 0;
  return (
    `${trimmed(finite(dynamics.ratio) ?? 1)}:1 at ${trimmed(finite(dynamics.thresholdDb) ?? 0)} dB` +
    (makeup === 0 ? '' : ` with ${signed(makeup)} dB makeup`)
  );
}

/**
 * Every setting on a clip's sound that departs from the default, in {@link SOUND_FACET_KEYS}
 * order. Empty when the clip plays as recorded.
 *
 * @param clip - The clip whose `audio_gain` effect to read.
 */
export function soundFacets(clip: Pick<Clip, 'effects'>): SoundFacet[] {
  const effect = clip.effects?.find((candidate) => candidate.type === 'audio_gain');
  if (effect === undefined) return [];
  const params: Record<string, unknown> = effect.params ?? {};
  const facets: SoundFacet[] = [];
  const add = (key: SoundFacetKey, label: string, value = ''): void => {
    facets.push({ key, label, value });
  };
  if (params.muted === true) add('muted', 'sound muted');
  // A lane replaces the static level in the render, so it replaces it here.
  const lane = (effect.keyframes ?? []).filter((keyframe) => keyframe.property === 'gainDb');
  const gainDb = finite(params.gainDb) ?? 0;
  if (lane.length > 0) {
    const levels = lane.map((keyframe) => keyframe.value);
    add(
      'gain',
      'gain',
      `automated ${signed(Math.min(...levels))} to ${signed(Math.max(...levels))} dB ` +
        `over ${String(lane.length)} points`,
    );
  } else if (gainDb !== 0) add('gain', 'gain', `${signed(gainDb)} dB`);
  const fadeIn = finite(params.fadeInSeconds) ?? 0;
  const fadeOut = finite(params.fadeOutSeconds) ?? 0;
  if (fadeIn > 0) add('fadeIn', 'fade in', `${trimmed(fadeIn)}s`);
  if (fadeOut > 0) add('fadeOut', 'fade out', `${trimmed(fadeOut)}s`);
  const curve = params.fadeCurve;
  if ((fadeIn > 0 || fadeOut > 0) && typeof curve === 'string' && curve !== 'linear') {
    add('fadeCurve', `${curve} fades`);
  }
  if (params.normalize === true) add('normalize', 'peak-normalized');
  const duckTracks = Array.isArray(params.duckUnderTrackIds) ? params.duckUnderTrackIds : [];
  if (duckTracks.length > 0) {
    // -12 is the engine's own default for a duck with no stated amount.
    const amount = finite(params.duckAmountDb) ?? -12;
    add('duck', 'ducked', `${trimmed(amount)} dB under ${duckTracks.map(String).join('+')}`);
  }
  const eq = eqWords(params.eq);
  if (eq !== '') add('eq', 'EQ', eq);
  const compressor = compressorWords(params.dynamics);
  if (compressor !== '') add('compressor', 'compressor', compressor);
  return facets;
}

/** One facet as it is read: `fade out 1.5s`, `peak-normalized`. */
export const facetWords = (facet: SoundFacet): string =>
  facet.value === '' ? facet.label : `${facet.label} ${facet.value}`;

function speedWords(clip: Pick<Clip, 'speed' | 'speedRamp'>): string[] {
  const rates = (clip.speedRamp ?? []).map((point) => point.rate);
  if (rates.length > 0) {
    return [`speed ramp ${trimmed(Math.min(...rates))}–${trimmed(Math.max(...rates))}×`];
  }
  const speed = clip.speed ?? 1;
  if (speed === 1) return [];
  if (speed === 0) return ['frozen frame'];
  if (speed === -1) return ['reversed'];
  return [`${speed < 0 ? 'reversed ' : ''}${trimmed(Math.abs(speed))}× speed`];
}

function effectWords(clip: Clip): string[] {
  const words: string[] = [];
  // Said apart from the base grade: a run that read a masked darken as "graded" would take the
  // shot as already balanced, or grade over a correction it could not see.
  const corrections = new Set(maskedCorrections(clip));
  for (const effect of clip.effects) {
    if (EFFECTS_WORDED_ELSEWHERE.has(effect.type) || corrections.has(effect)) continue;
    if (effect.type === COLOR_GRADE_EFFECT_TYPE) words.push('graded');
    else if (effect.type === CLIP_BLUR_EFFECT_TYPE) {
      // An amount of 0 is how a blur is turned off.
      if (effect.params.amount !== 0) words.push('blur');
    } else if (effect.type === 'edge_style') words.push(`edge ${String(effect.params.kind)}`);
    else if (effect.type === 'lut') {
      words.push(`LUT ${String(effect.params.path).split(/[\\/]/).pop() ?? ''}`);
    } else words.push(effect.type.replace(/_/g, ' '));
  }
  const masked = `${String(corrections.size)} masked correction${corrections.size === 1 ? '' : 's'}`;
  return [...new Set(words), ...(corrections.size === 0 ? [] : [masked])];
}

/** A grade's offsets as they are read out, `exposure -0.6, highlights -0.1`; zeros say nothing. */
export function gradeParamWords(grade: Pick<Effect, 'params'>): string {
  const moved = Object.entries(grade.params).flatMap(([name, value]) => {
    const offset = finite(value) ?? 0;
    return offset === 0 ? [] : [`${name} ${signed(offset)}`];
  });
  return moved.length === 0 ? 'no change' : moved.join(', ');
}

/** The halves of a transition across a cut; a clip's own entrance or exit is its animation. */
function cutTransitionWords(clip: Clip): string[] {
  const half = (type: string, neighbour: 'fromClipId' | 'toClipId', side: 'in' | 'out') =>
    clip.effects
      .filter((effect) => effect.type === type && effect.params[neighbour] !== undefined)
      .map((effect) => {
        const seconds = finite(effect.params.durationSeconds);
        return `transition ${side} ${String(effect.params.kind)}${
          seconds === undefined ? '' : ` ${trimmed(seconds)}s`
        }`;
      });
  return [
    ...half(TRANSITION_EFFECT_TYPE, 'fromClipId', 'in'),
    ...half(TRANSITION_OUT_EFFECT_TYPE, 'toClipId', 'out'),
  ];
}

function animationWords(clip: Clip): string[] {
  const animation = clipAnimation(clip);
  const animated = new Set(clip.keyframes.map((keyframe) => keyframe.property));
  // A loop is stored as keyframes on the property it moves; it is worded by name instead.
  if (animation.loop !== null) animated.delete(animation.loop.property);
  return [
    animation.in === null ? '' : `in: ${animation.in.kind ?? 'transition'}`,
    animation.out === null ? '' : `out: ${animation.out.kind ?? 'transition'}`,
    animation.loop === null ? '' : `loop: ${animation.loop.preset}`,
    animated.size === 0 ? '' : `animated ${[...animated].join('+')}`,
  ].filter((words) => words !== '');
}

/**
 * Everything done to a clip that changes what a viewer sees or hears, one phrase each.
 *
 * Masks, and what a sticker or shape is, have their own row facts (`masking/mask-row-facts.ts`,
 * `element-row-facts.ts`).
 *
 * @param raw - Any clip of the timeline.
 * @returns The phrases, picture first and sound last; empty for an untreated clip.
 */
export function clipTreatments(raw: Clip): string[] {
  // The schema fills both lists, but this words whatever project a host hands a run, and
  // building a prompt must not fail on a clip that arrived without one.
  const clip: Clip = { ...raw, effects: raw.effects ?? [], keyframes: raw.keyframes ?? [] };
  return [
    ...speedWords(clip),
    ...(clip.crop === undefined ? [] : ['cropped']),
    ...effectWords(clip),
    ...(clip.blendMode === undefined || clip.blendMode === 'normal'
      ? []
      : [`blend ${clip.blendMode}`]),
    ...cutTransitionWords(clip),
    ...animationWords(clip),
    ...soundFacets(clip).map(facetWords),
  ];
}

/** The same phrases as one row suffix value, or `undefined` when there is nothing to say. */
export function treatmentSummary(clip: Clip): string | undefined {
  const words = clipTreatments(clip);
  return words.length === 0 ? undefined : words.join(TREATMENT_SEPARATOR);
}

/** The treatments of a list of clips, with what repeats said once. */
export interface CollapsedTreatments {
  /** Phrases every clip carries. */
  readonly shared: readonly string[];
  /** Per clip id, the suffix its row gets; absent when the row needs none. */
  readonly rows: ReadonlyMap<string, string>;
  /** Per clip id, everything done to it, with nothing lifted out or said on another row. */
  readonly own: ReadonlyMap<string, string>;
}

/**
 * Say each repeated treatment once: what every clip of `clips` carries is lifted out, and a run
 * of listed rows left with the same phrases states them on its first row only.
 *
 * WHY: a graded, reframed thirty-shot reel, or an interview cut into forty pieces with one voice
 * chain, would otherwise repeat the same sentence on every row of every turn.
 *
 * @param clips - Every clip of the layer, which decides what is shared.
 * @param listed - The rows actually printed, in print order; a run is counted over these.
 */
export function collapseTreatments(
  clips: readonly Clip[],
  listed: readonly Clip[] = clips,
): CollapsedTreatments {
  const words = new Map(clips.map((clip) => [clip.id, clipTreatments(clip)]));
  const [first, ...rest] = [...words.values()];
  const shared =
    clips.length < MIN_CLIPS_TO_STATE_ONCE || first === undefined
      ? []
      : first.filter((phrase) => rest.every((other) => other.includes(phrase)));
  const own = listed.map((clip) =>
    (words.get(clip.id) ?? [])
      .filter((phrase) => !shared.includes(phrase))
      .join(TREATMENT_SEPARATOR),
  );
  const rows = new Map<string, string>();
  for (let at = 0; at < listed.length;) {
    let end = at + 1;
    while (end < listed.length && own[end] === own[at]) end += 1;
    const phrases = own[at]!;
    if (phrases !== '') {
      if (end - at >= MIN_CLIPS_TO_STATE_ONCE) {
        rows.set(listed[at]!.id, `this and the next ${String(end - at - 1)}: ${phrases}`);
      } else for (let i = at; i < end; i += 1) rows.set(listed[i]!.id, phrases);
    }
    at = end;
  }
  return {
    shared,
    rows,
    own: new Map([...words].map(([id, phrases]) => [id, phrases.join(TREATMENT_SEPARATOR)])),
  };
}

/** The flags set on a track, in a fixed order: `locked`, `hidden`, `muted`. */
export function trackFlags(track: Pick<Track, 'locked' | 'hidden' | 'muted'>): string[] {
  return [
    ...(track.locked === true ? ['locked'] : []),
    ...(track.hidden === true ? ['hidden'] : []),
    ...(track.muted === true ? ['muted'] : []),
  ];
}

/** A track's mix role and flags, `role:dialogue,muted`; empty when it has neither. */
export function trackState(track: Pick<Track, 'role' | 'locked' | 'hidden' | 'muted'>): string {
  return [...(track.role == null ? [] : [`role:${track.role}`]), ...trackFlags(track)].join(',');
}

/** A track's type, role and flags as every one-line track listing prints them. */
export function trackBracket(
  track: Pick<Track, 'type' | 'role' | 'locked' | 'hidden' | 'muted'>,
): string {
  const state = trackState(track);
  return `[${track.type}${state === '' ? '' : ` ${state}`}]`;
}
