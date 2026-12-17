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

  it('still validates the exclusive union exactly', () => {
    const edge = z.xor([...shapes], { error: 'edge: a width or "none"' });
    const result = edge.safeParse({ width: 'wide' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('edge: a width or "none"');
  });
});
