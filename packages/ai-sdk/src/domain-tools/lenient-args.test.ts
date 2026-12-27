/**
 * Arguments a model reaches for that mean exactly one thing, accepted rather than refused.
 *
 * Run `cc907070` lost turns to three of these: `trim_clip {clipId, end}` ("start: expected
 * number, received undefined"), `search_stock {kind: "footage"}` ("expected one of
 * photo|video"), and `professional_audio duck_roles {target: "playhead"}`. The last is
 * covered in `professional-audio.test.ts`; these are the first two.
 */
import { describe, expect, it } from 'vitest';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import { operationsForCall } from '../tool-dispatch.js';
import type { ToolContext } from '../tool-context.js';
import { overflowingWords } from '../overlay-fit.js';
import { getTool } from '../tool-registry.js';

function project(): Project {
  return parseProject({
    id: 'lenient',
    name: 'Lenient args',
    version: 1,
    fps: 30,
    resolution: { width: 1920, height: 1080 },
    assets: [{ id: 'a', path: 'a.mp4', kind: 'video', durationSeconds: 20 }],
    timeline: {
      tracks: [
        {
          id: 'v1',
          type: 'video',
          clips: [
            {
              id: 'clip_a',
              assetId: 'a',
              trackId: 'v1',
              start: 2,
              end: 6,
              sourceStart: 0,
              sourceEnd: 4,
              effects: [],
              keyframes: [],
            },
          ],
        },
      ],
    },
  });
}

const ctx = (): ToolContext => ({ project: project() }) as unknown as ToolContext;

describe('trim_clip fills in the edge that was left out', () => {
  it('reads the missing start from the clip', () => {
    const ops = operationsForCall(
      { id: 'c', name: 'trim_clip', arguments: { clipId: 'clip_a', end: 5 } },
      ctx(),
    );
    expect(ops).toEqual([{ type: 'trim_clip', clipId: 'clip_a', start: 2, end: 5 }]);
  });

  it('reads the missing end from the clip', () => {
    const ops = operationsForCall(
      { id: 'c', name: 'trim_clip', arguments: { clipId: 'clip_a', start: 3 } },
      ctx(),
    );
    expect(ops).toEqual([{ type: 'trim_clip', clipId: 'clip_a', start: 3, end: 6 }]);
  });

  it('still refuses a trim with no edge at all, and an unknown clip with one missing', () => {
    expect(() =>
      operationsForCall({ id: 'c', name: 'trim_clip', arguments: { clipId: 'clip_a' } }, ctx()),
    ).toThrow(/Give start, end, or both/);
    expect(() =>
      operationsForCall(
        { id: 'c', name: 'trim_clip', arguments: { clipId: 'nope', end: 5 } },
        ctx(),
      ),
    ).toThrow(/no clip "nope"/);
  });
});

describe('detect_beats tolerates its retired arguments', () => {
  it('drops hardSync and sensitivity instead of refusing the call over an unrecognized key', () => {
    const parsed = getTool('detect_beats')!.parse({
      assetId: 'a',
      hardSync: true,
      sensitivity: 2,
    }) as Record<string, unknown>;
    expect(parsed).toEqual({ assetId: 'a' });
    expect(() => getTool('detect_beats')!.parse({ assetId: 'a', wobble: 1 })).toThrow();
  });
});

describe('stock kind accepts the words a model reaches for', () => {
  const parse = (name: string, args: unknown) => getTool(name)!.parse(args) as { kind: string };

  it('maps footage/clip/videos to video and image/still/photos to photo', () => {
    expect(parse('search_stock', { query: 'chairlift', kind: 'footage' }).kind).toBe('video');
    expect(parse('search_stock', { query: 'chairlift', kind: 'Clips' }).kind).toBe('video');
    expect(parse('search_stock', { query: 'snow', kind: 'image' }).kind).toBe('photo');
    expect(parse('add_stock', { remoteId: '123', kind: 'still' }).kind).toBe('photo');
  });

  it('still refuses a kind that means neither', () => {
    expect(() => parse('search_stock', { query: 'x', kind: 'audio' })).toThrow();
  });
});

describe('a title that cannot fit its box is refused with the size that would', () => {
  it('FITS a title that would run out the frame, instead of refusing it', () => {
    // Run `4a8e`: "Breck, opening weekend" at a size where "weekend" needed 119% of the
    // frame in an 80% box, caught only by the safe-area check afterwards.
    //
    // This used to throw, naming the largest size that would fit — and run `160b7557`
    // showed the model does not act on that: five titles, refused once each, retried
    // none, and the export shipped with no titles at all. The fit is applied here now.
    const call = (sizePercent: number) =>
      operationsForCall(
        {
          id: 'c',
          name: 'add_text_layer',
          arguments: {
            trackId: 'titles',
            text: 'Breck, opening weekend',
            start: 0,
            end: 4,
            sizePercent,
            boxWidthPercent: 80,
          },
        },
        // Portrait, as the captured run was: the frame is narrow and the word is wide.
        {
          project: parseProject({ ...project(), resolution: { width: 1080, height: 1920 } }),
        } as unknown as ToolContext,
      );
    // The overlay lands either way; what changes is the style it lands with.
    const oversized = call(30);
    expect(oversized.some((op) => op.type === 'add_text_overlay')).toBe(true);
    const styled = oversized.find((op) => op.type === 'set_effect_params');
    const params = (styled as { params: Record<string, number> } | undefined)?.params;
    // Either the box was widened to keep the requested size, or the size came down —
    // never left at the 30 that would have run out the sides.
    const keptSize = params?.['fontSizePercent'] ?? 30;
    const box = params?.['boxWidthPercent'] ?? 80;
    expect(keptSize < 30 || box > 80).toBe(true);
    // Whatever it chose must actually fit.
    expect(
      overflowingWords(
        { text: 'Breck, opening weekend', fontSizePercent: keptSize, boxWidthPercent: box },
        { width: 1080, height: 1920 },
      ),
    ).toEqual([]);
    // A size that always fitted is left exactly alone.
    const small = call(8).find((op) => op.type === 'set_effect_params');
    expect((small as { params: Record<string, number> }).params['fontSizePercent']).toBe(8);
  });
});

describe('adjust_audio names the legal move when both targets are given', () => {
  it('tells the model to leave the other arguments out entirely', () => {
    // A run spent five calls guessing a sentinel for the unwanted field — "__none__",
    // "none", "x", "string" — because the old message stated the constraint without
    // saying how to encode it.
    expect(() =>
      operationsForCall(
        {
          id: 'c',
          name: 'adjust_audio',
          arguments: { clipId: 'clip_a', trackId: 'v1', gainDb: -6 },
        },
        ctx(),
      ),
    ).toThrow(/leave the other arguments out entirely/);
  });
});

describe('a title that does not fit is FITTED, not refused', () => {
  // Run `df81d58e` (2026-09-08): "PRINCIPLES at sizePercent 18", then 16, then 15 — three
  // sentences for one rule. That was solved by naming the cause so the repeated-failure
  // guard could see one rule instead of three sentences. Run `160b7557` then showed the
  // guard was solving the wrong half: the model does not retry a fit refusal at all. It
  // asked for five titles, was refused once each, retried none, and the export shipped
  // with no titles. So the size is now brought into range instead of the call rejected.
  it('lands the overlay at a size that fits rather than rejecting the call', async () => {
    const { ARRANGEMENT_INDEPENDENT_CAUSES } = await import('../tool-refusal.js');
    const ops = operationsForCall(
      {
        id: 'c',
        name: 'add_text_layer',
        arguments: {
          trackId: 'titles',
          text: '8 PRINCIPLES',
          start: 6.3,
          end: 10.1,
          sizePercent: 18,
          boxWidthPercent: 70,
        },
      },
      {
        project: parseProject({ ...project(), resolution: { width: 1080, height: 1920 } }),
      } as unknown as ToolContext,
    );
    expect(ops.some((op) => op.type === 'add_text_overlay')).toBe(true);
    const params = (
      ops.find((op) => op.type === 'set_effect_params') as
        { params: Record<string, number> } | undefined
    )?.params;
    expect(
      overflowingWords(
        {
          text: '8 PRINCIPLES',
          fontSizePercent: params?.['fontSizePercent'] ?? 18,
          boxWidthPercent: params?.['boxWidthPercent'] ?? 70,
        },
        { width: 1080, height: 1920 },
      ),
    ).toEqual([]);
    // The cause stays registered for text no size can rescue, and stays
    // arrangement-independent: it is a property of the words, not of the timeline.
    expect(ARRANGEMENT_INDEPENDENT_CAUSES.has('text_does_not_fit')).toBe(true);
  });
});

describe('a structured argument sent as its JSON text', () => {
  // Harness run 18: `reframe_pan { from: "{\"x\":0.56,\"y\":0.5}", to: "…" }` was refused
  // "from: expected object, received string", and a turn went on re-sending it as an object.
  const reframe = getTool('reframe_pan')!;

  it('is read as the object it spells', () => {
    expect(
      reframe.parse({ clipId: 'clip_a', from: '{"x":0.56,"y":0.5}', to: '{"x":0.4}' }),
    ).toEqual({ clipId: 'clip_a', from: { x: 0.56, y: 0.5 }, to: { x: 0.4 } });
  });

  it('is still refused when the text is not JSON, or is JSON of another shape', () => {
    expect(() => reframe.parse({ clipId: 'clip_a', from: 'left', to: { x: 0.4 } })).toThrow(/from/);
    expect(() => reframe.parse({ clipId: 'clip_a', from: '[0.5]', to: { x: 0.4 } })).toThrow(
      /from/,
    );
  });

  it('is still refused, with the original reason, when something else is wrong too', () => {
    // The decoded object must pass the schema on its own: x out of range stays a refusal.
    expect(() => reframe.parse({ clipId: 'clip_a', from: '{"x":3}', to: { x: 0.4 } })).toThrow();
    expect(() => reframe.parse({ from: '{"x":0.5}', to: { x: 0.4 } })).toThrow(/clipId/);
  });
});

describe('an array sent as its JSON text is read even when its length rules misfire on the string', () => {
  // Desktop run `001be135`: both calls below were refused, because zod applied the array's
  // max-length rule to the JSON text as well ("Load at most 4 domains per call", "Too big:
  // expected string to have <=40 characters") and the decoder gave up on any non-type issue.
  it('loads the domains load_tools was sent as JSON text', () => {
    const loadTools = getTool('load_tools')!;
    expect(loadTools.parse({ domains: '["footage"]' })).toEqual({ domains: ['footage'] });
  });

  it('reads the plan update_plan was sent as JSON text', () => {
    const updatePlan = getTool('update_plan')!;
    const items = [
      { task: 'Voiceover as one uncut clip on the audio track from 0:00', status: 'in_progress' },
      { task: 'Transcribe the voiceover and break it into beats', status: 'pending' },
    ];
    expect(updatePlan.parse({ items: JSON.stringify(items) })).toEqual({ items });
  });

  it("names the decoded value's own problem, not the string it arrived as", () => {
    const updatePlan = getTool('update_plan')!;
    const items = [{ task: 'Cut the intro', status: 'done' }];
    expect(() => updatePlan.parse({ items: JSON.stringify(items) })).toThrow(/note/);
    expect(() => updatePlan.parse({ items: JSON.stringify(items) })).not.toThrow(/received string/);
  });
});
