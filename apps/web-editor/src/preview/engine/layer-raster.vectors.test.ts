/**
 * The monitor covers the whole pixels the export covers: every layer's rectangle against the ones
 * the engine wrote (`pixel_rect`, `pnpm frame-plan:vectors`), at the project's size and at a
 * reduced one. The transitions' room, a mask on the frame and a track matte read these same steps.
 */
import { describe, expect, it } from 'vitest';
import { framePlanAt, type FramePlanLayer } from '@framepilot/editor-core';
import { ProjectSchema, type Project } from '@framepilot/timeline-schema';
import vectors from '../../../../../packages/editor-core/fixtures/frame-plan-offset-units.json';
import { pictureRasterStep, textRasterStep, type PixelSize } from './layer-raster.js';

/** `TITLE_RASTER` of `frame_plan_vectors.py`: a real title's size depends on installed fonts. */
const TITLE_RASTER = { width: 201, height: 77 };

/** `[x, y, width, height]` of the frame a layer's step covers. */
function coveredBy(layer: FramePlanLayer, project: Project, target: PixelSize): number[] | null {
  const clip = project.timeline.tracks
    .flatMap((track) => track.clips)
    .find((candidate) => candidate.id === layer.clipId);
  if (clip === undefined || layer.geometry === null) return null;
  if (layer.kind === 'picture') {
    const asset = project.assets.find((candidate) => candidate.id === clip.assetId)!;
    const step = pictureRasterStep(layer, clip, asset, target);
    if (step === null) return null;
    const decoded = step.decode.kind === 'scaled' ? step.decode : asset.media!;
    const { width, height } = step.resize ?? step.crop ?? decoded;
    return [step.x, step.y, width!, height!];
  }
  const raster = layer.shape ?? TITLE_RASTER;
  const centre =
    layer.shape === undefined
      ? { x: layer.geometry.anchorX, y: layer.geometry.anchorY }
      : { x: layer.shape.x + raster.width / 2, y: layer.shape.y + raster.height / 2 };
  const step = textRasterStep(layer, clip, raster, centre);
  if (step === null) return null;
  const { width, height } = step.resize ?? raster;
  return [step.x, step.y, width, height];
}

describe('every layer covers the pixels the export gives it', () => {
  for (const vector of vectors.cases) {
    const project = ProjectSchema.parse(vector.project);
    for (const [size, target] of [
      ['project', project.resolution],
      ['target', vector.target],
    ] as const) {
      it(`${vector.id} at ${target.width}x${target.height}`, () => {
        const covered = vector.samples.map((time) =>
          framePlanAt(project.timeline, project.assets, time, target, {
            sourceFps: vector.probe.fps,
            projectResolution: project.resolution,
          }).layers.map((layer) => coveredBy(layer, project, target)),
        );
        expect(covered.flat().length).toBeGreaterThan(0);
        expect(covered).toEqual(vector.rects[size]);
      });
    }
  }
});
