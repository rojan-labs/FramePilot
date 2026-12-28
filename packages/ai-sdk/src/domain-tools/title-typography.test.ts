/**
 * Titles can be set in any bundled face, and restyled after they are placed.
 *
 * Run `6cb12e30` was briefed for Playfair Display, Inter and Caveat — all three in the
 * catalogue the export and the desktop preview draw a title's `fontFamily` from — and set
 * every title in the default face, because `add_text_layer` had no font argument. It faked
 * tracking with spaces, told the editor the default face was the only one, and later called
 * `adjust_effect` on a title's own effect id to enlarge it: "Effect layer not found".
 */
import { describe, expect, it } from 'vitest';
import {
  applyPatch,
  applyProjectPatch,
  invertPatch,
  type AnyOperation,
} from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { assembleEdit } from '../assemble.js';
import { getTool } from '../tool-registry.js';
import { operationsForCall } from '../tool-dispatch.js';
import { makeProject } from '../__fixtures__/project.js';
import {
  DEFAULT_TEXT_BOX_WIDTH_PERCENT,
  PLAIN_TEXT_OVERLAY_TYPOGRAPHY,
  TEXT_OVERLAY_STYLE_CATALOG,
  getTextOverlayStyle,
  parseTextOverlayTypography,
  textOverlayLineLayouts,
} from '@framepilot/timeline-schema/text-overlay-styles';
import { bundledFontFamily } from './tool-args.js';
import { lockupLineNote, lockupShapeNote, outlineNote } from '../lockup-lines.js';
import {
  drawnLockup,
  overflowingWords,
  typedTitleDrawnWidthPx,
  typedTitleFont,
  typedTitleOf,
} from '../overlay-fit.js';

function run(name: string, project: Project, args: Record<string, unknown>): Project {
  const tool = getTool(name);
  if (!tool || tool.kind !== 'mutate') throw new Error(`${name} is not a mutate tool`);
  const ops = tool.buildOps!(args, { project }) as AnyOperation[];
  const edit = assembleEdit(project, ops, name, 'agent');
  expect(edit.validation.valid).toBe(true);
  return applyProjectPatch(project, edit.patch);
}

const vertical = (): Project =>
  makeProject({
    resolution: { width: 1080, height: 1920 },
    timeline: {
      tracks: [
        { id: 'video_1', type: 'video', clips: [] },
        { id: 'titles', type: 'overlay', clips: [] },
      ],
    },
  } as never);

const textParams = (project: Project): Record<string, unknown> => {
  const clip = project.timeline.tracks.flatMap((track) => track.clips)[0]!;
  return clip.effects.find((effect) => effect.type === 'text')!.params;
};

const titleClipId = (project: Project): string =>
  project.timeline.tracks.flatMap((track) => track.clips)[0]!.id;

describe('add_text_layer sets the face', () => {
  it('offers the three families the brief named', () => {
    for (const family of ['Playfair Display', 'Inter', 'Caveat']) {
      expect(bundledFontFamily.options).toContain(family);
    }
  });

  it('writes fontFamily and fontWeight into the title the renderer reads', () => {
    const after = run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'Weekend',
      start: 0,
      end: 3,
      sizePercent: 8,
      fontFamily: 'Playfair Display',
      fontWeight: 700,
    });
    expect(textParams(after)).toMatchObject({
      text: 'Weekend',
      fontFamily: 'Playfair Display',
      fontWeight: 700,
      fontSizePercent: 8,
    });
  });

  it('refuses a family the catalogue does not bundle, rather than rendering a fallback', () => {
    const tool = getTool('add_text_layer')!;
    expect(() =>
      tool.parse!({
        trackId: 'titles',
        text: 'Weekend',
        start: 0,
        end: 3,
        fontFamily: 'Comic Sans MS',
      }),
    ).toThrow();
  });
});

describe('a text overlay box stays inside the frame', () => {
  it("moves a style's wide box back into frame instead of letting its words start off it", () => {
    // Harness run 6: the accent-bar style's 76% box centred at x 30 spanned -8%…68%, so its
    // left-aligned "THE ROAD" began off the frame.
    const after = run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'THE ROAD',
      start: 0,
      end: 3,
      style: 'accent-bar',
      xPercent: 30,
    });
    const params = textParams(after);
    const half = (params['boxWidthPercent'] as number) / 2;
    expect(params['xPercent'] as number).toBeGreaterThanOrEqual(half);
    expect((params['xPercent'] as number) + half).toBeLessThanOrEqual(100);
  });

  it('keeps the default box in frame when no box width was given', () => {
    // Harness run 13: a left-aligned stamp at x 30 with no box width drew in the renderers'
    // default 80% box, -10%…70%, and "CAMP · 7:40 A.M." lost its first letter off the frame.
    const after = run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'CAMP · 7:40 A.M.',
      start: 0,
      end: 3,
      sizePercent: 1.8,
      align: 'left',
      xPercent: 30,
    });
    const params = textParams(after);
    expect(params['boxWidthPercent']).toBeUndefined();
    expect(params['xPercent']).toBe(DEFAULT_TEXT_BOX_WIDTH_PERCENT / 2);
  });
});

describe('set_text_style restyles a placed title', () => {
  const placed = (): Project =>
    run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'road',
      start: 0,
      end: 3,
      sizePercent: 6,
      boxWidthPercent: 80,
    });

  it('changes only what it is given, on the same clip', () => {
    const before = placed();
    const after = run('set_text_style', before, {
      clipId: titleClipId(before),
      sizePercent: 9,
      fontFamily: 'Inter',
      fontWeight: 800,
    });
    expect(textParams(after)).toMatchObject({
      text: 'road',
      fontSizePercent: 9,
      fontFamily: 'Inter',
      fontWeight: 800,
      boxWidthPercent: 80,
    });
    expect(after.timeline.tracks.flatMap((track) => track.clips)).toHaveLength(1);
  });

  it('re-fits a restyle the way a fresh title is fitted', () => {
    const before = placed();
    const after = run('set_text_style', before, {
      clipId: titleClipId(before),
      text: 'extraordinarily',
      sizePercent: 30,
    });
    const params = textParams(after);
    // A 30%-of-height word in an 80% box cannot fit a 1080-wide frame at that size.
    const widened = (params['boxWidthPercent'] as number) > 80;
    const shrunk = (params['fontSizePercent'] as number) < 30;
    expect(widened || shrunk).toBe(true);
  });

  it('applies a designed style the way the Text panel does, keeping where the overlay sits', () => {
    const start = placed();
    const before = run('set_text_style', start, {
      clipId: titleClipId(start),
      xPercent: 45,
      yPercent: 70,
    });
    const style = TEXT_OVERLAY_STYLE_CATALOG[0]!;
    const after = run('set_text_style', before, { clipId: titleClipId(before), style: style.id });
    const params = textParams(after);
    expect(params).toMatchObject({
      text: 'road',
      templateId: style.id,
      fontFamily: style.look.fontFamily,
      color: style.look.color,
      xPercent: 45,
      yPercent: 70,
    });
  });

  it('answers a restyle that changes nothing as done', () => {
    const before = placed();
    const tool = getTool('set_text_style')!;
    expect(
      () =>
        tool.kind === 'mutate' &&
        tool.buildOps({ clipId: titleClipId(before), sizePercent: 6 }, { project: before }),
    ).toThrow(/already has the sizePercent you gave, so nothing changed/);
  });

  it('says a call that names nothing to name something', () => {
    // Harness run 14 heard "name at least one of … color, background" for a call that named
    // both (at the values the clip already had). That sentence is for a call naming nothing.
    const before = placed();
    const tool = getTool('set_text_style')!;
    expect(
      () =>
        tool.kind === 'mutate' &&
        tool.buildOps({ clipId: titleClipId(before) }, { project: before }),
    ).toThrow(/Nothing to change on .*: name at least one of/);
  });

  it('refuses a clip that is not a title, naming the tool that is', () => {
    const project = makeProject();
    const clipId = project.timeline.tracks.flatMap((track) => track.clips)[0]!.id;
    const tool = getTool('set_text_style')!;
    expect(
      () => tool.kind === 'mutate' && tool.buildOps({ clipId, color: '#fff' }, { project }),
    ).toThrow(/not a text overlay/);
  });
});

describe('adjust_effect on a title', () => {
  it('points at set_text_style instead of "Effect layer not found"', () => {
    const before = run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'trip',
      start: 0,
      end: 3,
    });
    const clipId = titleClipId(before);
    const tool = getTool('adjust_effect')!;
    expect(
      () =>
        tool.kind === 'mutate' &&
        tool.buildOps(
          { layerId: `${clipId}__text`, params: { fontSizePercent: 9 } },
          { project: before },
        ),
    ).toThrow(new RegExp(`set_text_style \\(clipId "${clipId}"\\)`));
  });
});

describe('set_text_style re-fits into a tracked style (#135)', () => {
  it('shrinks a title whose new tracking would run it out of its box', () => {
    const placed = run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'WEEKEND TRIP',
      start: 0,
      end: 3,
      sizePercent: 7.5,
      boxWidthPercent: 92,
      fontFamily: 'Montserrat',
      fontWeight: 600,
    });
    expect(textParams(placed).fontSizePercent).toBe(7.5);
    const after = run('set_text_style', placed, {
      clipId: titleClipId(placed),
      style: 'tracked-caps',
      fontFamily: 'Montserrat',
      fontWeight: 600,
    });
    const params = textParams(after);
    const typed = typedTitleOf(params.typography, params.background)!;
    expect(typed.letterSpacing).toBe(0.24);
    expect(params.fontSizePercent).toBeLessThan(7.5);
    const font = typedTitleFont({ fontFamily: 'Montserrat', fontWeight: 600 }, typed);
    const fontPx = Math.floor((1920 * (params.fontSizePercent as number)) / 100);
    const boxPx = Math.floor((1080 * (params.boxWidthPercent as number)) / 100);
    expect(typedTitleDrawnWidthPx('WEEKEND', fontPx, font, typed)).toBeLessThanOrEqual(boxPx);
  });
});

describe('typography args override one field of the typography (#135)', () => {
  const add = (args: Record<string, unknown>): Project =>
    run('add_text_layer', vertical(), {
      trackId: 'titles',
      text: 'Weekend',
      start: 0,
      end: 3,
      ...args,
    });

  it("writes a brief's tracking over a style and keeps the rest of the style's typography", () => {
    const style = getTextOverlayStyle('tracked-caps')!;
    const params = textParams(add({ style: 'tracked-caps', letterSpacing: 0.1, lineHeight: 0.9 }));
    expect(params.typography).toEqual({
      ...style.look.typography,
      letterSpacing: 0.1,
      lineHeight: 0.9,
    });
    // What was written is a typography both renderers draw, not one they fall back from.
    expect(parseTextOverlayTypography(params.typography)).toEqual(params.typography);
  });

  it('starts a plain overlay from its own look, so one field changes that field alone', () => {
    const params = textParams(add({ fontFamily: 'Inter', letterSpacing: 0.2 }));
    expect(params.typography).toEqual({ ...PLAIN_TEXT_OVERLAY_TYPOGRAPHY, letterSpacing: 0.2 });
  });

  it('sets or removes the shadow, and sets outline, case and letter opacity', () => {
    const shadow = { color: '#000000b3', blur: 0.2, offsetX: 0, offsetY: 0.06 };
    const set = textParams(
      add({
        style: 'heading',
        shadow,
        outlineWidth: 0,
        textTransform: 'uppercase',
        textOpacity: 0.8,
      }),
    );
    expect(set.typography).toMatchObject({
      shadow,
      outlineWidth: 0,
      textTransform: 'uppercase',
      textOpacity: 0.8,
    });
    const removed = textParams(add({ style: 'tracked-caps', shadow: 'none' }));
    expect(removed.typography).not.toHaveProperty('shadow');
    expect(removed.typography).toMatchObject({ letterSpacing: 0.24 });
  });

  // Python twin: test_ai_tools.py test_add_text_layer_completes_half_an_outline.
  it.each([
    [{ outlineColor: '#ff2e4d' }, { outlineColor: '#ff2e4d', outlineWidth: 1 }],
    [{ outlineWidth: 2 }, { outlineColor: '#000000', outlineWidth: 2 }],
    // The style's own half stands.
    [
      { style: 'outline-caps', outlineWidth: 1 },
      { outlineColor: '#0b0b0f', outlineWidth: 1 },
    ],
    [
      { style: 'outline-caps', outlineColor: '#ff2e4d' },
      { outlineColor: '#ff2e4d', outlineWidth: 2 },
    ],
    // An explicit 0 is no outline, whatever colour came with it.
    [
      { outlineColor: '#ff2e4d', outlineWidth: 0 },
      { outlineColor: '#ff2e4d', outlineWidth: 0 },
    ],
  ])('completes half an outline: %j', (args, outline) => {
    expect(textParams(add(args)).typography).toMatchObject(outline);
  });

  it('adds no colour to an outline width of 0', () => {
    expect(textParams(add({ outlineWidth: 0 })).typography).not.toHaveProperty('outlineColor');
  });

  it('says the outline it completed, and nothing when both halves or neither were given', () => {
    const said = (args: Record<string, unknown>) =>
      outlineNote('add_text_layer', add(args), {
        trackId: 'titles',
        text: 'Weekend',
        start: 0,
        end: 3,
        ...args,
      });
    expect(said({ outlineColor: '#ff2e4d' })).toBe(
      ' Outlined in #ff2e4d, outlineWidth 1 (0 = none).',
    );
    expect(said({ outlineWidth: 2 })).toBe(' Outlined in #000000, outlineWidth 2 (0 = none).');
    expect(said({ outlineWidth: 0 })).toBe('');
    expect(said({ outlineColor: '#ff2e4d', outlineWidth: 1 })).toBe('');
    expect(said({ color: '#ffffff' })).toBe('');
  });

  it('draws italic from a family that ships one, and refuses it where none does', () => {
    const params = textParams(add({ fontFamily: 'Playfair Display', fontStyle: 'italic' }));
    expect(params.typography).toMatchObject({ fontStyle: 'italic' });
    expect(() => add({ fontFamily: 'Montserrat', fontStyle: 'italic' })).toThrow(
      /Montserrat ships no italic.*Playfair Display/,
    );
    // No family named: a typed overlay is drawn in Inter, which has no italic either.
    expect(() => add({ fontStyle: 'italic' })).toThrow(/Inter ships no italic/);
  });

  it('refuses values outside the bounds the renderers draw', () => {
    const tool = getTool('add_text_layer')!;
    const base = { trackId: 'titles', text: 'Weekend', start: 0, end: 3 };
    for (const bad of [
      { letterSpacing: -0.3 }, // below the -0.2 em both renderers clamp to
      { letterSpacing: 0.7 },
      { lineHeight: 0.5 },
      { lineHeight: 3.5 },
      { textOpacity: 1.2 },
      { outlineWidth: 9 },
      { fontStyle: 'oblique' },
      { textTransform: 'capitalize' },
      { shadow: { color: '#000', blur: 0.2, offsetX: 0, offsetY: 2 } },
      { shadow: 'soft' },
    ]) {
      expect(() => tool.parse!({ ...base, ...bad }), JSON.stringify(bad)).toThrow();
    }
  });

  describe('a refused shadow says what shape it takes', () => {
    // Run `v2-run-15`: `set_text_style` refused sixteen times on `shadow: Invalid input`,
    // the same two words for every wrong shape, so the model could not tell what to fix.
    const restyle = (shadow: unknown): string => {
      let project = vertical();
      project = run('add_text_layer', project, {
        trackId: 'titles',
        text: 'THEY',
        start: 0,
        end: 3,
      });
      try {
        operationsForCall(
          {
            id: 'c1',
            name: 'set_text_style',
            arguments: { clipId: titleClipId(project), fontFamily: 'Playfair Display', shadow },
          },
          { project },
        );
      } catch (cause) {
        return (cause as Error).message;
      }
      return 'applied';
    };
    const CONTRACT =
      'shadow: expected {color, blur, offsetX, offsetY} — color as #rrggbb or #rrggbbaa, ' +
      'blur 0–3 em, offsetX and offsetY each -0.5–0.5 em, no other keys — or "none"';

    it('names the bound an out-of-range offset broke', () => {
      const reason = restyle({ color: '#000000b3', blur: 0.4, offsetX: 0.9, offsetY: 0 });
      expect(reason).toContain(CONTRACT);
      expect(reason).toContain('offsetX: Too big: expected number to be <=0.5');
    });

    it('names the keys a partial shadow left out', () => {
      const reason = restyle({ color: '#000000b3' });
      expect(reason).toContain(CONTRACT);
      expect(reason).toMatch(/blur: .*offsetX: .*offsetY: /);
    });

    it('names a key the shadow does not take', () => {
      const reason = restyle({ color: '#000', blur: 0.4, offsetX: 0, offsetY: 0, spread: 1 });
      expect(reason).toContain(CONTRACT);
      expect(reason).toContain('Unrecognized key: "spread"');
    });

    it('quotes a word sent for the shadow, and null', () => {
      expect(restyle('soft')).toContain(`${CONTRACT} to drop the shadow — received "soft".`);
      expect(restyle(null)).toContain(`${CONTRACT} to drop the shadow — received null.`);
    });

    it('says when the shadow arrived as a string of its own JSON', () => {
      const reason = restyle(
        JSON.stringify({ color: '#000000b3', blur: 0.4, offsetX: 0, offsetY: 0.05 }),
      );
      expect(reason).toContain(CONTRACT);
      expect(reason).toContain('received a string holding JSON; send the object itself');
    });

    it('is the same sentence for the same wrong value, so the repeat guard keys on it', () => {
      expect(restyle({ color: '#000' })).toBe(restyle({ color: '#000' }));
    });

    it('still takes "none" and a shadow inside the bounds', () => {
      expect(restyle('none')).toBe('applied');
      expect(restyle({ color: '#000000b3', blur: 0.4, offsetX: 0, offsetY: 0.05 })).toBe('applied');
    });
  });

  it('fits the words with the tracking that was asked for', () => {
    // 0.6 em between the letters of "WEEKEND" at 7.5 % cannot fit 92 % of a 1080-wide frame.
    const params = textParams(
      add({
        text: 'WEEKEND',
        fontFamily: 'Montserrat',
        fontWeight: 600,
        sizePercent: 7.5,
        boxWidthPercent: 92,
        letterSpacing: 0.6,
      }),
    );
    expect(params.fontSizePercent).toBeLessThan(7.5);
    const typed = typedTitleOf(params.typography, params.background)!;
    const fontPx = Math.floor((1920 * (params.fontSizePercent as number)) / 100);
    const font = typedTitleFont({ fontFamily: 'Montserrat', fontWeight: 600 }, typed);
    expect(typedTitleDrawnWidthPx('WEEKEND', fontPx, font, typed)).toBeLessThanOrEqual(
      Math.floor(1080 * 0.92),
    );
  });

  it('restyles one typography field of a placed overlay, reversibly', () => {
    const placed = add({ style: 'tracked-caps' });
    const before = textParams(placed);
    const tool = getTool('set_text_style')!;
    const ops = tool.buildOps!(
      { clipId: titleClipId(placed), letterSpacing: 0.12 },
      {
        project: placed,
      },
    ) as AnyOperation[];
    const after = run('set_text_style', placed, {
      clipId: titleClipId(placed),
      letterSpacing: 0.12,
    });
    expect(textParams(after).typography).toEqual({
      ...(before.typography as object),
      letterSpacing: 0.12,
    });
    // Undo restores the style's own tracking.
    const patch = { patchId: 'p', createdBy: 'agent' as const, reason: 'r', operations: ops };
    const back = applyPatch(
      applyPatch(placed.timeline, patch as never),
      invertPatch(placed.timeline, patch as never),
    );
    expect(back).toEqual(placed.timeline);
  });

  it('says so when the typography asked for is already what the overlay has', () => {
    const placed = add({ style: 'tracked-caps' });
    expect(() =>
      run('set_text_style', placed, { clipId: titleClipId(placed), letterSpacing: 0.24 }),
    ).toThrow(/already has the letterSpacing you gave, so nothing changed/);
  });
});

describe('text overlay colours are ones the export draws', () => {
  // The engine parses #rrggbb[aa] only and draws anything else opaque white. The coffee-ad
  // run set its end card's plate as rgba(28,16,10,0.82) nine times and exported a white box
  // over white letters.
  const build = (name: string, project: Project, args: Record<string, unknown>) => {
    const tool = getTool(name);
    if (!tool || tool.kind !== 'mutate') throw new Error(`${name} is not a mutate tool`);
    return () => tool.buildOps!(args, { project });
  };
  const title = { trackId: 'titles', text: 'Your brand', start: 0, end: 3 };

  it('refuses a CSS colour function, saying the form it takes', () => {
    for (const args of [
      { background: 'rgba(28,16,10,0.82)' },
      { color: 'rgb(255,255,255)' },
      { outlineColor: 'hsl(0,0%,0%)' },
      { shadow: { color: 'rgba(0,0,0,0.7)', blur: 0.2, offsetX: 0, offsetY: 0.05 } },
    ]) {
      expect(build('add_text_layer', vertical(), { ...title, ...args })).toThrow(
        /#rrggbbaa for a see-through one/,
      );
    }
  });

  it('refuses it on a restyle too', () => {
    const before = run('add_text_layer', vertical(), title);
    expect(
      build('set_text_style', before, {
        clipId: titleClipId(before),
        background: 'rgba(28,16,10,0.82)',
      }),
    ).toThrow(/background is a colour as #rrggbb/);
  });

  it('writes hex, short hex and names as the hex the engine parses', () => {
    const after = run('add_text_layer', vertical(), {
      ...title,
      color: '#fff',
      background: '#1c100ad1',
      outlineColor: 'black',
      outlineWidth: 1,
    });
    expect(textParams(after)).toMatchObject({ color: '#ffffff', background: '#1c100ad1' });
    expect(textParams(after).typography).toMatchObject({ outlineColor: '#111111' });
  });

  it('takes none as no background', () => {
    const before = run('add_text_layer', vertical(), { ...title, background: '#000000' });
    const after = run('set_text_style', before, {
      clipId: titleClipId(before),
      background: 'none',
    });
    expect(textParams(after).background).toBeNull();
  });
});

describe('restyling a title set in lines (ADR 0197)', () => {
  // The travel run: "ICELAND / The Highlands on Foot" exported with a thin grey second line after
  // three restyles that each answered "Restyled".
  const landscape = (): Project =>
    ({ ...vertical(), resolution: { width: 1920, height: 1080 } }) as Project;
  const travel = (over: Record<string, unknown> = {}): Project =>
    run('add_text_layer', landscape(), {
      trackId: 'titles',
      text: 'ICELAND\nThe Highlands on Foot',
      start: 4,
      end: 8,
      style: 'cinematic',
      ...over,
    });
  const restyle = (before: Project, args: Record<string, unknown>): Project =>
    run('set_text_style', before, { clipId: titleClipId(before), ...args });
  const linesOf = (project: Project): readonly Record<string, unknown>[] =>
    parseTextOverlayTypography(textParams(project).typography)!.lines!;
  const drawn = (project: Project) =>
    textOverlayLineLayouts({ background: null, ...textParams(project) } as never)!.map(
      (line) => line.style,
    );
  const note = (project: Project, args: Record<string, unknown>): string =>
    lockupLineNote('set_text_style', project, { clipId: titleClipId(project), ...args });

  it('makes the second line white, heavy and opaque when the whole title is', () => {
    const args = { color: '#ffffff', fontWeight: 700, textOpacity: 1 };
    const before = travel();
    expect(drawn(before)[1]).toMatchObject({ textColor: '#f4f1eabf', fontWeight: 500 });
    const after = restyle(before, args);
    for (const line of drawn(after)) {
      expect(line).toMatchObject({ textColor: '#ffffff', fontWeight: 700, textOpacity: 1 });
    }
    // What was not named stays each line's own, and so do the proportions.
    expect(linesOf(after)[1]).toEqual({
      fontFamily: 'Raleway',
      scale: 0.37,
      letterSpacing: 0.22,
      spaceBefore: -0.36,
    });
    expect(note(after, args)).toBe('');
  });

  it('reaches every line from add_text_layer too', () => {
    expect(drawn(travel({ color: '#ffffff' })).map((line) => line.textColor)).toEqual([
      '#ffffff',
      '#ffffff',
    ]);
  });

  it('changes one line alone, its size in percent of the frame', () => {
    const before = travel();
    const after = restyle(before, {
      line: 2,
      color: 'white',
      fontWeight: 600,
      letterSpacing: 0.1,
      sizePercent: 3.9,
      shadow: 'none',
    });
    expect(linesOf(after)[0]).toEqual(linesOf(before)[0]);
    expect(linesOf(after)[1]).toEqual({
      fontFamily: 'Raleway',
      fontWeight: 600,
      color: '#FFFFFF',
      letterSpacing: 0.1,
      scale: 0.6,
      spaceBefore: -0.36,
      shadow: null,
    });
    const { typography: _before, ...base } = textParams(before);
    expect(textParams(after)).toMatchObject(base);
  });

  it('completes half an outline on one line, and says so', () => {
    const before = travel();
    const after = restyle(before, { line: 2, outlineColor: '#ff2e4d' });
    expect(linesOf(after)[0]).toEqual(linesOf(before)[0]);
    expect(linesOf(after)[1]).toMatchObject({ outlineColor: '#ff2e4d', outlineWidth: 1 });
    expect(
      outlineNote('set_text_style', after, {
        clipId: titleClipId(after),
        line: 2,
        outlineColor: '#ff2e4d',
      }),
    ).toBe(' Outlined in #ff2e4d, outlineWidth 1 (0 = none).');
  });

  it('replaces the words of the named line only', () => {
    expect(textParams(restyle(travel(), { line: 2, text: 'On foot' })).text).toBe(
      'ICELAND\nOn foot',
    );
    expect(textParams(restyle(travel(), { line: 2, text: 'ICE\nLAND' })).text).toBe('ICE\nLAND');
  });

  it('brings a line too big for the frame down by itself', () => {
    const before = travel();
    const after = restyle(before, { line: 2, sizePercent: 40 });
    expect(textParams(after).fontSizePercent).toBe(textParams(before).fontSizePercent);
    expect(overflowingWords(textParams(after), after.resolution)).toEqual([]);
    expect(note(after, { line: 2, sizePercent: 40 })).toMatch(
      /line 2 keeps its own size, .*% high/,
    );
  });

  it('measures each line in its own size, not the headline size', () => {
    // At the headline's 20% "Highlands" is wider than the frame; at the line's 8% it fits.
    const after = travel({ text: 'ICE\nThe Highlands', sizePercent: 20, boxWidthPercent: 90 });
    expect(textParams(after).fontSizePercent).toBe(20);
    expect(overflowingWords(textParams(after), after.resolution)).toEqual([]);
    const wide = travel({ text: 'ICE\nIncomprehensibilities', sizePercent: 30 });
    expect(textParams(wide).fontSizePercent as number).toBeLessThan(30);
    expect(overflowingWords(textParams(wide), wide.resolution)).toEqual([]);
  });

  it('says in one sentence what a line keeps', () => {
    const bigger = restyle(travel(), { sizePercent: 12 });
    expect(note(bigger, { sizePercent: 12 })).toBe(
      ' — line 2 keeps its own size, 4.4% high (`line` restyles one alone).',
    );
    const opaque = restyle(travel(), { textOpacity: 0.9 });
    expect(note(opaque, { textOpacity: 0.9 })).toContain(
      'line 2 keeps #f4f1eabf, itself see-through',
    );
    const oneFace = restyle(travel(), { line: 2, fontFamily: 'Bebas Neue' });
    const heavy = restyle(oneFace, { fontWeight: 800 });
    expect(note(heavy, { fontWeight: 800 })).toContain(
      'line 2 keeps weight 400, the nearest Bebas Neue ships',
    );
  });

  it('keeps letters chosen for a box of their own, and says so', () => {
    const before = travel({ style: 'accent-bar', text: 'THE ROAD\nDay one' });
    const after = restyle(before, { color: '#ffff00' });
    expect(drawn(after).map((line) => line.textColor)).toEqual(['#ffff00', '#0b0b0f']);
    expect(note(after, { color: '#ffff00' })).toContain(
      'line 2 keeps #0b0b0f, chosen for its own box',
    );
    const both = restyle(before, { color: '#ffff00', background: '#000000' });
    expect(drawn(both).map((line) => line.background?.color)).toEqual(['#000000', '#000000']);
  });

  it('gives a line of a plain overlay its own look without moving the lines apart', () => {
    const plain = travel({ style: undefined, sizePercent: 8 });
    const after = restyle(plain, { line: 2, color: '#ffd60a' });
    expect(drawn(after).map((line) => line.textColor)).toEqual([undefined, '#ffd60a']);
    expect(linesOf(after)[1]!.spaceBefore).toBeLessThan(0);
  });

  it('answers a line that is not there, and a look the line already has', () => {
    const before = travel();
    expect(() => restyle(before, { line: 3, color: '#ffffff' })).toThrow(
      /There is no line 3: the text has 2/,
    );
    expect(() => restyle(before, { line: 2, fontWeight: 500 })).toThrow(
      /already has the fontWeight you gave on line 2, so nothing changed/,
    );
  });

  const gapOf = (project: Project, index = 1): number =>
    (drawnLockup(textParams(project), project.resolution)!.lines[index]!.gapPx! / 1080) * 100;

  it('sets the space seen above one line, in percent of the frame', () => {
    const before = travel();
    const after = restyle(before, { line: 2, gapPercent: 2 });
    expect(gapOf(after)).toBeCloseTo(2, 0);
    const { spaceBefore: _was, ...look } = linesOf(before)[1]!;
    expect(linesOf(after)[1]).toMatchObject(look);
    expect(linesOf(after)[0]).toEqual(linesOf(before)[0]);
    // Both together: the gap is measured round the line at its new size.
    const both = restyle(before, { line: 2, gapPercent: 2, sizePercent: 5 });
    expect(gapOf(both)).toBeCloseTo(2, 0);
  });

  it('sets the space between all the lines when no line is named', () => {
    const before = travel({ style: 'wedding', text: 'THE WEDDING OF\nAnna & Luca\nMAY 2026' });
    const after = restyle(before, { gapPercent: 3 });
    expect(gapOf(after, 1)).toBeCloseTo(3, 0);
    expect(gapOf(after, 2)).toBeCloseTo(3, 0);
  });

  it('refuses a gap where no line is above', () => {
    const before = travel();
    expect(() => restyle(before, { line: 1, gapPercent: 2 })).toThrow(/no line above/);
    expect(() => restyle(travel({ text: 'ICELAND' }), { gapPercent: 2 })).toThrow(/no line above/);
  });

  it('sets single lines from add_text_layer, leaving the others the style', () => {
    const plain = travel();
    const placed = travel({
      lines: [{ line: 2, sizePercent: 3, gapPercent: 2.5, letterSpacing: 0.1, color: '#ffd60a' }],
    });
    expect(linesOf(placed)[0]).toEqual(linesOf(plain)[0]);
    expect(drawn(placed)[1]).toMatchObject({ textColor: '#ffd60a', letterSpacing: 0.1 });
    expect(gapOf(placed)).toBeCloseTo(2.5, 0);
    const { typography: _t, ...base } = textParams(plain);
    expect(textParams(placed)).toMatchObject(base);
  });

  it('says how wide and how far apart the lines are drawn', () => {
    const after = restyle(travel(), { line: 2, gapPercent: 2 });
    expect(lockupShapeNote('set_text_style', after, { clipId: titleClipId(after) })).toMatch(
      /^ Drawn: line 1 is 6\.5% high and \d+% of the frame wide; line 2 is 2\.3% high and \d+% of the frame wide, gap above (1\.9|2|2\.1)% of its height\.$/,
    );
    const single = travel({ text: 'ICELAND' });
    expect(lockupShapeNote('set_text_style', single, { clipId: titleClipId(single) })).toBe('');
  });

  it('undoes to the exact title it was', () => {
    const before = travel();
    const ops = operationsForCall(
      {
        id: 'c',
        name: 'set_text_style',
        arguments: { clipId: titleClipId(before), line: 2, color: '#ffffff' },
      },
      { project: before },
    );
    const { patch } = assembleEdit(before, ops as AnyOperation[], 'restyle', 'agent');
    const after = applyPatch(before.timeline, patch);
    expect(after).not.toEqual(before.timeline);
    expect(applyPatch(after, invertPatch(before.timeline, patch))).toEqual(before.timeline);
  });
});
