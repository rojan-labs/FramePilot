/**
 * Catalog transition passes inside the layer compositor (PX2.2).
 *
 * The 29 GLSL passes (`transitions/glsl-transitions.ts`) are the GPU twins of the export's
 * numpy passes and are pinned to them by `transitions/parity.test.ts`. They are written for a
 * y-up picture uploaded with `UNPACK_FLIP_Y`; the compositor keeps textures top-row-first, so the
 * entry point and the texture lookup are flipped once here rather than re-deriving 29 passes.
 *
 * What the export does with a pass result (`_apply_catalog_transition`): the incoming half
 * replaces the picture, its alpha the clip's own where the pass put it (`coverage`) times the
 * reveal; the outgoing half keeps the picture and multiplies its alpha by the complement. Colour is rounded to 8 bits; the mask is
 * truncated when it is composited.
 */
import {
  TRANSITION_FRAGMENT_PREAMBLE,
  TRANSITION_SOURCE_UV,
} from '../../transitions/glsl-transition-common.js';
import { GLSL_TRANSITIONS } from '../../transitions/glsl-transitions.js';
import type { TransitionRenderKind } from '@framepilot/timeline-schema/transition-params';

/** The layer compositor's texel convention: row 0 is the top of the picture. */
const FLIPPED_SOURCE_UV = 'vec2 sourceUv(vec2 uv) { return vec2(uv.x, 1.0 - uv.y); }';

/** The output pixel the layer's box starts at. Pass bodies read it, so it comes before them. */
const ORIGIN_UNIFORM = 'uniform ivec2 uOrigin;';

const EPILOGUE = `
uniform int uRole;
void main() {
  vec2 frag = (gl_FragCoord.xy - vec2(uOrigin)) / uResolution;
  vec2 uv = vec2(frag.x, 1.0 - frag.y);
  vec4 result = transition(uv, uProgress);
  vec4 current = texelAt(ivec2(gl_FragCoord.xy) - uOrigin);
  float revealed = clamp(result.a, 0.0, 1.0);
  if (uRole == 0) {
    fragColor = vec4(floor(clamp(result.rgb, 0.0, 1.0) * 255.0 + 0.5) / 255.0,
                     floor(coverage * revealed * 255.0 + 1e-3) / 255.0);
  } else {
    fragColor = vec4(current.rgb, floor(current.a * (1.0 - revealed) * 255.0 + 1e-3) / 255.0);
  }
}`;

/**
 * Passes whose numpy twin evaluates noise at integer array coordinates (`np.arange` columns and
 * rows, row 0 at the top) rather than at y-up pixel centres. The shared GLSL evaluates them at
 * `uv * uResolution`, half a pixel off and vertically mirrored, which re-rolls every noise cell;
 * here `gl_FragCoord` rows already run top-down, so its integer part is the array index.
 */
const ARRAY_INDEX_NOISE_KINDS: ReadonlySet<string> = new Set([
  'noise-dissolve',
  'pixel-dissolve',
  'warp',
]);

/**
 * The kinds whose pass reads the picture anywhere but at the pixel it draws (the engine's
 * `RESAMPLING_KINDS`), so it can draw outside the box the layer rests in.
 */
export const RESAMPLING_KINDS: ReadonlySet<TransitionRenderKind> = new Set([
  'mosaic',
  'slide',
  'zoom',
  'spin',
  'stretch',
  'shake',
  'blur-dissolve',
  'blur-directional',
  'blur-radial',
  'glitch',
  'rgb-split',
  'ripple',
  'warp',
  'liquid',
  'kaleidoscope',
  'perspective-3d',
  'page-turn',
]);

/** The fragment source of one catalog pass for the compositor, or `null` for an unknown kind. */
export function transitionPassSource(kind: TransitionRenderKind): string | null {
  const shared = GLSL_TRANSITIONS[kind];
  if (shared === undefined) return null;
  const body = ARRAY_INDEX_NOISE_KINDS.has(kind)
    ? shared.replaceAll('uv * uResolution', 'floor(gl_FragCoord.xy - vec2(uOrigin))')
    : shared;
  const preamble = TRANSITION_FRAGMENT_PREAMBLE.replace(
    TRANSITION_SOURCE_UV,
    FLIPPED_SOURCE_UV,
  ).replace('in vec2 vUv;\n', '');
  return `${preamble}\n${ORIGIN_UNIFORM}\n${body}\n${EPILOGUE}`;
}
