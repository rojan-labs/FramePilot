import { describe, expect, it } from 'vitest';
import { TRANSITION_RENDER_KINDS } from '@framepilot/timeline-schema/transition-params';
import { transitionPassSource } from './transition-pass.js';

describe('compositor transition passes', () => {
  it('evaluates array-index noise passes at integer top-down pixel indices, like numpy', () => {
    for (const kind of ['noise-dissolve', 'pixel-dissolve', 'warp'] as const) {
      const source = transitionPassSource(kind)!;
      expect(source).not.toContain('uv * uResolution');
      expect(source).toContain('floor(gl_FragCoord.xy - vec2(uOrigin))');
    }
  });

  it('leaves UV-grid passes on pixel centres', () => {
    expect(transitionPassSource('mosaic')).toContain('uv.x * uResolution.x');
  });

  it("puts the layer's own alpha where the pass sampled its colour", () => {
    for (const kind of TRANSITION_RENDER_KINDS) {
      const source = transitionPassSource(kind)!;
      expect(source, kind).toContain('vec2 sourceUv(vec2 uv) { return vec2(uv.x, 1.0 - uv.y); }');
      expect(source, kind).toContain('floor(coverage * revealed * 255.0');
    }
  });

  it('declares where the box starts before any pass reads it', () => {
    for (const kind of TRANSITION_RENDER_KINDS) {
      const source = transitionPassSource(kind)!;
      const declared = source.indexOf('uniform ivec2 uOrigin;');
      expect(declared, kind).toBeGreaterThan(-1);
      expect(source.slice(0, declared), kind).not.toMatch(/\buOrigin\b/);
    }
  });
});
