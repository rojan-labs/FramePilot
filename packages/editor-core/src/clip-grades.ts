/**
 * What the `color_grade` effects on a clip mean (#159): one unmasked PRIMARY that grades the whole
 * shot, then an ordered, capped list of MASKED CORRECTIONS drawn over it.
 *
 * Nothing new is stored. A correction is a `color_grade` some mask on the clip limits, and its
 * place in the order is its mask's place in the mask list, so the list an editor already drags is
 * the order they get. The renderers (`frame-plan.ts`, `render/frame_plan.py`), the colour solvers,
 * the mask commands and the Inspector all read the roles from here.
 */
import { masksOf, type Clip, type Effect } from '@framepilot/timeline-schema';

/** The picture effect a grade is stored as. */
export const COLOR_GRADE_EFFECT_TYPE = 'color_grade';

/**
 * The most masked corrections one clip carries. Each is another grade-and-mix of the frame in the
 * export and two more passes over the picture on the monitor (ADR 0208), so the list is for a sky and
 * a few faces and not for a general stack.
 */
export const MAX_MASKED_CORRECTIONS = 4;

type Graded = Pick<Clip, 'effects' | 'masks'>;

/**
 * The clip's masked corrections, in the order they are drawn: from the bottom of the mask list up.
 *
 * A correction whose mask is switched off keeps its place: the grade then draws on the whole
 * frame, as every effect does without its mask, and switching it on again moves nothing.
 */
export function maskedCorrections(clip: Graded): Effect[] {
  const limited = new Set(
    [...masksOf(clip)]
      .reverse()
      .flatMap((mask) => (mask.target.kind === 'effect' ? [mask.target.effectId] : [])),
  );
  return [...limited].flatMap((effectId) =>
    clip.effects.filter(
      (effect) => effect.id === effectId && effect.type === COLOR_GRADE_EFFECT_TYPE,
    ),
  );
}

/**
 * The grades no mask limits, in the clip's order. One, on a clip edited today; an older project
 * can hold several, and together they are its primary.
 */
export function primaryGrades(clip: Graded): Effect[] {
  const corrections = new Set(maskedCorrections(clip));
  return clip.effects.filter(
    (effect) => effect.type === COLOR_GRADE_EFFECT_TYPE && !corrections.has(effect),
  );
}

/** Every grade on the clip in the order both renderers draw them. */
export function gradesInDrawOrder(clip: Graded): Effect[] {
  return [...primaryGrades(clip), ...maskedCorrections(clip)];
}

/**
 * The id a writer of the primary uses: its own, unless a mask limits the grade under that id.
 * Writing there would change only the masked part of the shot, and lose the correction.
 *
 * @param preferredId - The id the writer always uses.
 */
export function primaryGradeId(clip: Graded, preferredId: string): string {
  const corrections = new Set(maskedCorrections(clip).map((effect) => effect.id));
  let id = preferredId;
  for (let n = 2; corrections.has(id); n += 1) id = `${preferredId}_${String(n)}`;
  return id;
}

/** The id for a new masked correction: `<clip>__grade_<n>`, the smallest free `n` from 2. */
export function nextCorrectionId(clip: Pick<Clip, 'id' | 'effects'>): string {
  const taken = new Set(clip.effects.map((effect) => effect.id));
  let n = 2;
  while (taken.has(`${clip.id}__grade_${String(n)}`)) n += 1;
  return `${clip.id}__grade_${String(n)}`;
}

/** Why a clip takes no further masked correction, or `null` while there is room. */
export function correctionLimitReason(clip: Graded): string | null {
  if (maskedCorrections(clip).length < MAX_MASKED_CORRECTIONS) return null;
  return (
    `This shot already has ${String(MAX_MASKED_CORRECTIONS)} masked corrections, the most a ` +
    'shot can have. Change or remove one of them first.'
  );
}
