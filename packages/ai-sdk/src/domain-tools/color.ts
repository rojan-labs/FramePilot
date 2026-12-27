/**
 * Colour tools.
 *
 * Two tools, two execution kinds, one domain: you measure a shot through the real
 * render path, and you grade one. Keeping them together is the point of the split —
 * the measurement's contract and the grade's canonical effect id are one subject,
 * and they were three hundred lines apart when the file was grouped by kind.
 *
 * The resolver-backed `professional_color` lives in `professional-color.ts`; these
 * are the primitive surfaces it and the legacy paths share.
 */
import { z } from 'zod/v4';
import type { Effect, Project } from '@framepilot/timeline-schema';
import type { ToolSpec } from '../tool-registry.js';
import {
  CLIP_BLUR_EFFECT_TYPE,
  COLOR_GRADE_PARAMETER_CONTRACTS,
  MAX_CLIP_BLUR_AMOUNT,
  clipBlurEffectId,
  primaryGradeId,
} from '@framepilot/editor-core';
import { analysisTool, mutateTool } from './tool-factories.js';
import { id } from './tool-args.js';

const measureColorSchema = z.object({ clipId: z.string().trim().min(1).optional() }).strict();

/**
 * The grade's parameters and their real ranges, written out for the model.
 *
 * Derived from {@link COLOR_GRADE_PARAMETER_CONTRACTS} rather than typed out, because the
 * two things a model needs — the names and the bounds — are already enforced on both
 * sides of the boundary (`tool-input-contract.ts` and the sidecar's
 * `contract_overrides.py`) and a second hand-written copy would drift from them.
 *
 * The gap this closes: `apply_color_grade`'s description was "Apply a color grade to a
 * clip." and its `params` was an untyped record. Every name and bound was enforced and
 * none was advertised, so a model could only learn the contract by guessing and being
 * refused — while `discover_effects` sits in the same registry precisely because
 * "the ids and parameter names are not guessable". The `color-grading` playbook instructs
 * this tool and speaks of keeping corrections "within ±0.3", naming a range for parameters
 * it never names. Run `fc10301a` loaded that playbook and applied no grade at all.
 */
const GRADE_PARAMS = Object.entries(COLOR_GRADE_PARAMETER_CONTRACTS)
  .map(([name, { min, max }]) => `${name} (${String(min)}..${String(max)})`)
  .join(', ');

/**
 * The id this tool's whole-clip grade is stored under. An editor can mask the grade under the
 * usual id; that grade is a correction then, so the whole clip is graded beside it.
 */
function wholeClipGradeId(project: Project, clipId: string): string {
  const gradeId = id('grade', clipId);
  const clip = project.timeline.tracks
    .flatMap((track) => track.clips)
    .find((candidate) => candidate.id === clipId);
  return clip === undefined ? gradeId : primaryGradeId(clip, gradeId);
}

export const COLOR_TOOLS: readonly ToolSpec[] = [
  mutateTool(
    {
      name: 'apply_color_grade',
      description:
        'Grade one clip with numbers you supply. Use it only when the editor names a value; ' +
        'otherwise match_color, normalize_exposure and apply_look solve the numbers from ' +
        'what the shots measure and are right more often. Three kinds. `color_grade` (the ' +
        `default) takes signed offsets where 0 changes nothing — ${GRADE_PARAMS}. A value ` +
        'outside its range, or a name not on that list, is refused, and every parameter ' +
        'you leave out stays at 0, so a correction can name only the axis it fixes. ' +
        '`lut` takes params.path, a .cube file inside the project. `blur` softens the ' +
        `whole clip: params.amount 0..${String(MAX_CLIP_BLUR_AMOUNT)}, the radius as a ` +
        "fraction of the picture's smaller side (0.05–0.08 for a blurred-fill background; " +
        'the same call again replaces it, amount 0 turns it off). Position, scale and ' +
        'rotation are not grades: those are keyframes (add_keyframes, punch_in). Grading ' +
        'is per clip, so a whole-sequence look is one call per clip.',
    },
    z
      .object({
        clipId: z.string(),
        // `transform` is deliberately still ACCEPTED by this Zod enum and deliberately not
        // ADVERTISED: `tool-input-contract.ts#colorGradeParameters` already narrows the
        // published schema to `['color_grade','lut']`, so the model never sees the arm,
        // while `assertColorGrade` gets to answer a caller that sends it anyway with the
        // sentence that helps — position, scale and rotation are keyframes, not a grade.
        // Narrowing here instead would hand back Zod's generic "invalid_value" and throw
        // that explanation away.
        type: z.enum(['color_grade', 'lut', 'blur', 'transform']).optional(),
        params: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
    (a, ctx) => {
      const type = a.type ?? 'color_grade';
      const effect: Effect = {
        // A blur takes the id the Inspector's Blur control writes (`clip-blur.ts`), so the two
        // edit one effect and a second call replaces the first rather than stacking a blur on
        // a grade's id — which would have REPLACED the grade.
        id:
          type === CLIP_BLUR_EFFECT_TYPE
            ? clipBlurEffectId(a.clipId)
            : wholeClipGradeId(ctx.project, a.clipId),
        type,
        params: a.params ?? {},
        keyframes: [],
      };
      return [{ type: 'apply_color_grade', clipId: a.clipId, effect }];
    },
  ),
  analysisTool(
    {
      name: 'measure_color',
      description:
        'Read the colour of the cut as it renders. Without clipId, one call measures every ' +
        'shot on screen in order: brightness, how far its greys lean warm, cool, magenta or ' +
        'green, and the biggest steps between neighbours. With clipId, one shot in full (RGB, luma, ' +
        'saturation and skin), kept as a handle for professional_color match_reference. ' +
        'match_color, normalize_exposure and apply_look measure for themselves.',
      capabilities: ['color', 'vision'],
      hostUiOnly: true,
    },
    measureColorSchema,
  ),
];
