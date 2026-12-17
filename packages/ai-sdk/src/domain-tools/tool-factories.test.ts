import { describe, expect, it } from 'vitest';
import { z } from 'zod/v4';
import { jsonSchema } from './tool-factories.js';

describe('jsonSchema', () => {
  const shapes = [z.object({ width: z.number() }).strict(), z.literal('none')] as const;

  it('advertises an exclusive union as anyOf, the shape a union has always had', () => {
    const advertised = jsonSchema(z.object({ edge: z.xor([...shapes]) }));
    const union = jsonSchema(z.object({ edge: z.union([...shapes]) }));
    expect(advertised).toEqual(union);
    expect(JSON.stringify(advertised)).not.toContain('oneOf');
  });

  it('writes a nullable scalar and a tuple the way zod 3.25 did', () => {
    const schema = z
      .object({
        folderId: z.string().nullable(),
        range: z.tuple([z.number().min(0), z.number()]),
      })
      .strict();
    expect(jsonSchema(schema)).toEqual({
      type: 'object',
      properties: {
        folderId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        range: { type: 'array', prefixItems: [{ type: 'number', minimum: 0 }, { type: 'number' }] },
      },
      required: ['folderId', 'range'],
      additionalProperties: false,
    });
  });

  it('keeps validating the tuple length and the null the schema no longer spells out', () => {
    const schema = z.object({
      folderId: z.string().nullable(),
      range: z.tuple([z.number(), z.number()]),
    });
    expect(schema.safeParse({ folderId: null, range: [0, 1] }).success).toBe(true);
    expect(schema.safeParse({ folderId: null, range: [0, 1, 2] }).success).toBe(false);
    expect(schema.safeParse({ folderId: null, range: [0] }).success).toBe(false);
  });

  it('still validates the exclusive union exactly', () => {
    const edge = z.xor([...shapes], { error: 'edge: a width or "none"' });
    const result = edge.safeParse({ width: 'wide' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('edge: a width or "none"');
  });
});
