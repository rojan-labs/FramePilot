/** Controller-backed professional timeline editing tool. */
import { z } from 'zod/v4';
import { compileEditorCommand } from '@framepilot/editor-core';
import type { ToolSpec } from '../tool-registry.js';
import type { ToolContext } from '../tool-context.js';
import { rationalFrameRate } from '../frame-time.js';
import {
  TIMELINE_EDIT_INTENTS,
  TimelineEditObjectiveSchema,
} from '../controllers/timeline-controller.js';
import { validateProfessionalOperationBatch } from './professional-batch.js';
import { TIMELINE_SPECIALIST, runSpecialist, sliceOf } from '../specialists/index.js';

export const PROFESSIONAL_EDIT_INTENTS = TIMELINE_EDIT_INTENTS;

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema) as Record<string, unknown>;
  return parameters;
}

function buildProfessionalEdit(rawArgs: unknown, ctx: ToolContext) {
  const objective = TimelineEditObjectiveSchema.parse(rawArgs);
  if (!ctx.interaction) {
    throw new Error('professional_edit requires a live editor interaction snapshot.');
  }
  const resolution = runSpecialist(TIMELINE_SPECIALIST, {
    task: 'professional_edit',
    context: sliceOf(TIMELINE_SPECIALIST, ctx),
    constraints: {},
    inputs: objective,
  });
  const [failure] = resolution.errors;
  if (failure) {
    throw new Error(`professional_edit controller rejected ${failure.code}: ${failure.detail}`);
  }
  const operations = resolution.outputs.commands.flatMap((command) => {
    const result = compileEditorCommand({
      timeline: ctx.project.timeline,
      assets: ctx.project.assets,
      sequenceRate: rationalFrameRate(ctx.project.fps),
      angleGroups: ctx.project.angleGroups,
      frame: ctx.project.resolution,
      command,
    });
    if (result.status === 'rejected') {
      throw new Error(`professional_edit compiler rejected ${result.code}: ${result.detail}`);
    }
    return [...result.patch.operations];
  });
  return validateProfessionalOperationBatch(ctx, 'professional_edit', operations);
}

/** Domain-owned AI surface: model supplies editing intent, never primitive choreography. */
export const PROFESSIONAL_EDIT_TOOL: ToolSpec = {
  name: 'professional_edit',
  description:
    "Trim-level moves against the editor's selection, playhead and source monitor: roll, " +
    'slip, slide, ripple trim, lift, extract, insert, overwrite, replace, J-cut, L-cut, ' +
    "sound separation and camera switch. separate_sound puts each shot's sound on its own " +
    'clip under it, in sync, and mutes the picture; trim_clip then moves either edge of ' +
    'the sound. j_cut starts the incoming line before its picture, and l_cut runs the ' +
    'outgoing line on under the next picture; both separate the sound first if needed. ' +
    'These three take clipIds, so they need no selection. switch_angle cuts at the ' +
    'playhead to cameraAngleId in the same synced group and leaves the sound alone. ' +
    'Picture and sound stay in sync unless you send allow_desync.',
  version: '2',
  capabilities: ['timeline', 'professional-editing'],
  permissions: ['write'],
  cost: 'low',
  latency: 'fast',
  hostUiOnly: true,
  mutates: true,
  available: true,
  kind: 'mutate',
  parameters: jsonSchema(TimelineEditObjectiveSchema),
  parse: (rawArgs) => TimelineEditObjectiveSchema.parse(rawArgs),
  buildOps: (rawArgs, ctx) => buildProfessionalEdit(rawArgs, ctx),
};
