import { describe, expect, it } from 'vitest';
import { shapesTextFromHealth } from './engine-text-shaping.js';

describe('shapesTextFromHealth', () => {
  it.each([
    ['an engine that shapes text', '{"status":"ok","shapesText":true}', 200, true],
    ['one without FriBiDi', '{"status":"ok","shapesText":false}', 200, false],
    ['one from before it was reported', '{"status":"ok"}', 200, false],
    ['an unreadable answer', 'not json', 200, false],
    ['an empty one', 'null', 200, false],
    ['an engine in trouble', '{"shapesText":true}', 500, false],
  ])('reads %s', async (_name, body, status, shapes) => {
    expect(await shapesTextFromHealth(new Response(body, { status }))).toBe(shapes);
  });
});
