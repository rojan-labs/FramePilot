/** What a provider is sent for each tool: everything a model uses, nothing only a validator does. */
import { describe, expect, it } from 'vitest';
import { advertisedParameters } from './tool-advertisement.js';
import { withToolInputContract } from './tool-input-contract.js';
import { getTool, toolDescriptors, type ToolParameterSchema } from './tool-registry.js';

const schemaOf = (name: string, tools = toolDescriptors()) =>
  JSON.stringify(tools.find((tool) => tool.name === name)!.parameters);

describe('advertisedParameters', () => {
  it('drops the keywords only a validator reads, at every depth', () => {
    const contract = {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        at: { type: 'number', minimum: 0, description: 'Seconds.' },
        step: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: { type: 'object', properties: {}, additionalProperties: false },
        },
        either: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
      },
      required: ['id'],
      additionalProperties: false,
    } as unknown as ToolParameterSchema;
    expect(advertisedParameters(contract)).toEqual({
      type: 'object',
      properties: {
        id: { type: 'string' },
        at: { type: 'number', description: 'Seconds.' },
        step: { type: 'integer' },
        items: { type: 'array', maxItems: 8, items: { type: 'object', properties: {} } },
        either: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: ['id'],
    });
    // The contract the MCP server and the validator read is left whole.
    expect(contract).toHaveProperty('additionalProperties', false);
  });

  it('keeps real limits, defaults, enums, and a property that shares a keyword name', () => {
    const contract = {
      type: 'object',
      properties: {
        minimum: { type: 'number', minimum: 0.1, maximum: 10, default: 0 },
        open: { type: 'number', exclusiveMinimum: 0 },
        pair: { type: 'array', minItems: 2, items: { enum: ['minLength'] } },
        bag: { type: 'object', additionalProperties: { type: 'number' } },
      },
    } as unknown as ToolParameterSchema;
    expect(advertisedParameters(contract)).toEqual(contract);
  });

  it('reaches every tool a provider is sent, and no call is validated less strictly', () => {
    const block = JSON.stringify(toolDescriptors().map((tool) => tool.parameters));
    expect(block).not.toMatch(/"additionalProperties":false|"minLength"|"minItems":1[,}]/);
    expect(block).not.toMatch(/"minimum":0[,}]/);
    const trim = getTool('trim_clip')!;
    expect(JSON.stringify(withToolInputContract(trim).parameters)).toContain(
      '"additionalProperties":false',
    );
    expect(() => trim.parse({ clipId: '', start: -1, end: 2, extra: true })).toThrow();
  });
});

describe('the bundled font list', () => {
  it('is said once when the text tools are on offer', () => {
    const block = JSON.stringify(toolDescriptors());
    expect(block.split('"Playfair Display"')).toHaveLength(2);
    for (const name of ['put_text_behind_subject', 'measure_subject']) {
      expect(schemaOf(name)).toContain('A bundled font family; add_text_layer lists them.');
    }
  });

  it('stays on put_text_behind_subject when the text tools are not', () => {
    const masking = toolDescriptors((tool) => tool.name !== 'add_text_layer');
    expect(schemaOf('put_text_behind_subject', masking)).toContain('"Playfair Display"');
  });

  it('is still what a font is checked against', () => {
    expect(() =>
      getTool('put_text_behind_subject')!.parse({ clipId: 'c', style: { fontFamily: 'Nope' } }),
    ).toThrow();
  });
});
