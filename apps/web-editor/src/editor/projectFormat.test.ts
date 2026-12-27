import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_FORMAT,
  FRAME_SHAPES,
  FRAME_SIZES,
  frameProblem,
  loadLastFormat,
  matchFootage,
  resolutionFor,
  saveLastFormat,
  shapeOf,
  withShape,
} from './projectFormat.js';
import { orientationIdFor } from './orientation.js';

const KEY = 'framepilot.newProjectFormat';
beforeEach(() => localStorage.clear());

describe('project format', () => {
  it('lines the shapes up from tallest to widest', () => {
    expect(FRAME_SHAPES.map((shape) => shape.id)).toEqual(['9:16', '4:5', '1:1', '16:9', '21:9']);
  });

  it('gives every shape and size an exportable frame the monitor still knows by name', () => {
    for (const shape of FRAME_SHAPES) {
      for (const size of FRAME_SIZES) {
        const frame = resolutionFor(shape, size.shortEdge);
        expect(Math.min(frame.width, frame.height)).toBe(size.shortEdge);
        expect(frameProblem(frame)).toBeNull();
        expect(orientationIdFor(frame)).toBe(shape.id);
      }
    }
  });

  it('reads a slightly off frame as its shape, and an odd one as none', () => {
    expect(shapeOf({ width: 1920, height: 1088 })?.id).toBe('16:9');
    expect(shapeOf({ width: 1440, height: 1080 })).toBeNull();
  });

  it('goes back to 1080p when leaving a custom size', () => {
    const custom = { ...DEFAULT_PROJECT_FORMAT, resolution: { width: 1998, height: 900 } };
    expect(withShape(custom, '16:9').resolution).toEqual({ width: 1920, height: 1080 });
  });

  it('evens an unusual footage frame', () => {
    expect(matchFootage(DEFAULT_PROJECT_FORMAT, { width: 1441, height: 1079 })).toMatchObject({
      shape: 'custom',
      resolution: { width: 1442, height: 1080 },
    });
  });

  it('remembers a format, and survives a damaged or unusable one', () => {
    const format = withShape(DEFAULT_PROJECT_FORMAT, '21:9');
    saveLastFormat(format);
    expect(loadLastFormat()).toEqual(format);
    for (const bad of [
      '{',
      '{}',
      '{"resolution":{"width":3,"height":3},"fps":30}',
      '{"resolution":{"width":1920,"height":1080},"fps":7}',
    ]) {
      localStorage.setItem(KEY, bad);
      expect(loadLastFormat()).toEqual(DEFAULT_PROJECT_FORMAT);
    }
  });
});
