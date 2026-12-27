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
    "Perform a professional roll, slip, ripple trim, slide, lift, extract, insert, overwrite, replace, J-cut, L-cut, sound separation, or camera switch against the live selection, playhead, and source monitor. separate_sound puts each shot's sound on its own clip under it, in sync, and mutes the picture; then trim_clip moves either edge of the sound. j_cut (the incoming line starts before its picture) and l_cut (the outgoing line runs on under the next picture) move the sound by frames, separating it first when the shots still play their own. These three take clipIds, so they need no selection. Use switch_angle with cameraAngleId to cut to another camera in the same synced group: it cuts at the playhead, lands on the same instant through the authored sync offsets, and leaves the sound alone. Linked picture/sound edits preserve sync by default; allow_desync must be explicit. Referents, source marks, and linked edit points are resolved from authoritative editor state; ambiguous or stale targets are rejected, as are cameras with no authored sync. Supply intent and frame counts only—FramePilot compiles the primitive operations.",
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
