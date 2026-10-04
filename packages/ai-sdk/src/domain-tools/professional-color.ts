/** Controller-backed professional primary color-correction tool. */
import { z } from 'zod/v4';
import { compileColorCommand } from '@framepilot/editor-core';
import { ColorObjectiveSchema, parseColorObjective } from '../controllers/color-controller.js';
import type { ToolContext } from '../tool-context.js';
import type { ToolSpec } from '../tool-registry.js';
import { validateProfessionalOperationBatch } from './professional-batch.js';
import { COLOR_SPECIALIST, runSpecialist, sliceOf } from '../specialists/index.js';

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema) as Record<string, unknown>;
  return parameters;
}

function buildProfessionalColor(rawArgs: unknown, ctx: ToolContext) {
  const objective = parseColorObjective(rawArgs);
  if (!ctx.interaction) {
    throw new Error('professional_color requires a live editor interaction snapshot.');
  }
  const resolution = runSpecialist(COLOR_SPECIALIST, {
    task: 'professional_color',
    context: sliceOf(COLOR_SPECIALIST, ctx),
    constraints: {},
    inputs: objective,
  });
  const [failure] = resolution.errors;
  if (failure) {
    throw new Error(`professional_color controller rejected ${failure.code}: ${failure.detail}`);
  }
  const operations = resolution.outputs.commands.flatMap((command) => {
    const result = compileColorCommand({
      timeline: ctx.project.timeline,
      assets: ctx.project.assets,
      command,
    });
    if (result.status === 'rejected') {
      throw new Error(`professional_color compiler rejected ${result.code}: ${result.detail}`);
    }
    return [...result.patch.operations];
  });
  return validateProfessionalOperationBatch(ctx, 'professional_color', operations);
}

/**
 * Model supplies bounded correction values; the shots are the ones it names (`clipIds`,
 * checked against the project) or else the editor's selection.
 */
export const PROFESSIONAL_COLOR_TOOL: ToolSpec = {
  name: 'professional_color',
  description:
    'Grade the clips named in clipIds (or, without it, the selected clip): apply ' +
    'explicit bounded primary corrections, or match the shot from two measure_color ' +
    'evidence handles. There is one correction per clip, and separate LUT and look ' +
    'layers are kept. A match derives conservative exposure, contrast, saturation, ' +
    'temperature and tint from the measurements; evidence that is stale, ' +
    'incomplete, for another clip or taken through another layer is refused. ' +
    'groupShots grades every shot from the same camera file at once ("match all of ' +
    'camera B"). preserveSkin holds faces where they are on a match: the ' +
    'white-balance part is scaled back until skin warmth stays inside tolerance, ' +
    'and a shot with too little skin to read says so.',
  version: '3',
  capabilities: ['color', 'professional-editing'],
  permissions: ['write'],
  cost: 'low',
  latency: 'fast',
  hostUiOnly: true,
  mutates: true,
  available: true,
  kind: 'mutate',
  parameters: jsonSchema(ColorObjectiveSchema),
  parse: (rawArgs) => parseColorObjective(rawArgs),
  buildOps: (rawArgs, ctx) => buildProfessionalColor(rawArgs, ctx),
};
