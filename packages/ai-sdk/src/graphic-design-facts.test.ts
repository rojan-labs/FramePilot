/**
 * What a film's graphics add up to, as the model is told it. Each fact from a timeline small
 * enough to read, then the whole block from the recorded film it was written for.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Project } from '@framepilot/timeline-schema';
import {
  cutOutClip,
  graphicsProject,
  shapeClip,
  skateGraphics,
  stickerAsset,
  stickerClip,
  textClip,
} from './__fixtures__/skate-graphics.js';
import { makeProject } from './__fixtures__/project.js';
import { critique, standingFindings } from './critic.js';
import {
  GRAPHIC_FACTS_MAX_CHARS,
  graphicDesignFacts,
  saturatedPrimary,
} from './graphic-design-facts.js';
import { buildStateBriefing } from './kernel/briefing.js';
import { initialWorkingState } from './kernel/working-state.js';

const factsOf = (project: Project, before?: Project): string =>
  graphicDesignFacts(project, before, 0.1) ?? '';
const facts = (...clips: Clip[]): string => factsOf(graphicsProject(clips));

/** A small caption-typography title in the middle of the frame, with no edge of any kind. */
const label = (id: string, look: Readonly<Record<string, unknown>> = {}): Clip =>
  textClip(id, 'Day one', 0, 2, {
    fontFamily: 'Inter',
    fontWeight: 400,
    color: '#f2e9dc',
    fontSizePercent: 8,
    boxWidthPercent: 60,
    typography: {},
    ...look,
  });

describe('graphicDesignFacts', () => {
  it('sums up the recorded skate film', () => {
    const block = factsOf(skateGraphics());
    expect(block).toMatchInlineSnapshot(
      `"Graphics as built: 5 text overlays, one face throughout: Anton; the type is a fully saturated yellow (#ffe600, #ffe100) on 5 of 5; 4 of 5 text overlays fill the frame (over 85% of the width or 35% of the height); text edges: outline on 1 of 5, up to 16% of the type size; outline on 4 of 4 cut-outs, 8, 20 px wide; 10 drawn shapes (11.4 a minute), 5 stroke weights: 1, 1.2, 1.3, 1.4, 1.6; 2 3D emoji stickers (2.3 a minute); 5 colours across type and shapes: #ffe600, #ffe100, #fff4d6, #ffffff, #ffd400; 1 of 5 text overlays reach the 10% safe margin."`,
    );
    expect(block.length).toBeLessThanOrEqual(GRAPHIC_FACTS_MAX_CHARS);
  });

  it('says nothing about a film with no graphics', () => {
    expect(graphicDesignFacts(makeProject(), undefined, 0.1)).toBeUndefined();
    // A background removal with a bare edge is a picture, not a graphic.
    expect(facts(cutOutClip('hero', 0))).toBe('');
  });

  it('counts faces: one throughout, one family in several weights, several families', () => {
    expect(facts(label('a'))).toBe('Graphics as built: 1 text overlay, in Inter 400.');
    expect(facts(label('a'), label('b'))).toContain('2 text overlays, one face throughout: Inter');
    expect(facts(label('a'), label('b', { fontWeight: 800 }))).toContain(
      'one family in 2 weights: Inter 400, Inter 800',
    );
    expect(
      facts(label('a'), label('b', { fontFamily: 'Anton' }), label('c', { fontFamily: 'Lora' })),
    ).toContain('3 text overlays in 3 font families: Inter, Anton, Lora');
  });

  it('reads a lockup line by line, and no weight for a family with one file', () => {
    const lockup = label('a', {
      text: 'BIG\nsmall',
      fontFamily: 'Anton',
      fontWeight: 900,
      typography: { lines: [{}, { fontFamily: 'Inter', color: '#ff0000', scale: 0.3 }] },
    });
    const said = facts(lockup);
    expect(said).toContain('1 text overlay in 2 font families: Anton, Inter');
    expect(said).toContain('2 colours across type and shapes: #f2e9dc, #ff0000');
    // The headline is what "the type" means; its small red second line is not.
    expect(said).not.toContain('saturated');
    expect(facts(label('a', { fontFamily: 'Anton', fontWeight: 900 }))).toBe(
      'Graphics as built: 1 text overlay, in Anton.',
    );
  });

  it('names a full-strength primary, and leaves tints, shades and in-between hues alone', () => {
    expect(['#FFE600', '#ff0000', '#00ffff', '#ff00ff', '#00ff00'].map(saturatedPrimary)).toEqual([
      'yellow',
      'red',
      'cyan',
      'magenta',
      'green',
    ]);
    expect(
      ['#ffffff', '#000000', '#fff4d6', '#806600', '#ff8000', 'white'].map(saturatedPrimary),
    ).toEqual(Array(6).fill(undefined));
    expect(facts(label('a', { color: '#FF0000' }), label('b'))).toContain(
      'the type is a fully saturated red (#ff0000) on 1 of 2',
    );
  });

  it('counts the overlays that fill the frame, and says when all of them do', () => {
    const big = { fontFamily: 'Anton', fontSizePercent: 55, boxWidthPercent: 92, text: 'SNAP' };
    expect(facts(label('a', big), label('b'))).toContain('1 of 2 text overlays fills the frame');
    expect(facts(label('a', big), label('b', big))).toContain('all 2 text overlays fill the frame');
    expect(facts(label('a'))).not.toContain('fill');
  });

  it('counts outlines, boxes and shadows', () => {
    const shadow = { color: '#000000', blur: 0.1, offsetX: 0, offsetY: 0 };
    const said = facts(
      label('a', { typography: { outlineColor: '#111111', outlineWidth: 2, shadow } }),
      label('b', { background: '#000000' }),
      label('c'),
      label('d'),
    );
    expect(said).toContain(
      'text edges: outline on 1 of 4, up to 13% of the type size, a box on 1 of 4, a shadow on 1 of 4',
    );
  });

  it('counts outlined cut-outs with their widths', () => {
    expect(facts(cutOutClip('a', 0, 8), cutOutClip('b', 2, 20), cutOutClip('c', 4))).toBe(
      'Graphics as built: outline on 2 of 3 cut-outs, 8, 20 px wide.',
    );
  });

  it('counts shapes and their stroke weights, not frame-wide tints', () => {
    const tint = { width: 182, height: 104, fill: '#a6bbe2', stroke: null };
    expect(facts(shapeClip('tint', 0, tint))).toBe('');
    // Three seconds of film is too little for a rate.
    expect(facts(shapeClip('a', 0, {}), shapeClip('b', 2, { strokeWidth: 1.4 }))).toBe(
      'Graphics as built: 2 drawn shapes, 2 stroke weights: 1, 1.4.',
    );
    expect(facts(shapeClip('a', 0, {}), shapeClip('b', 29, {}))).toContain(
      '2 drawn shapes (4 a minute), 1 stroke weight: 1',
    );
  });

  it('counts stickers from the library, not pictures the editor imported', () => {
    const clips = [stickerClip('a', 'fire', 0), stickerClip('b', 'logo', 2)];
    const assets = [stickerAsset('fire'), stickerAsset('logo', 'pexels')];
    expect(factsOf(graphicsProject(clips, assets))).toBe('Graphics as built: 1 3D emoji sticker.');
  });

  it('counts overlays whose letters reach the safe margin', () => {
    expect(facts(label('a', { yPercent: 8 }), label('b'))).toContain(
      '1 of 2 text overlays reach the 10% safe margin',
    );
  });

  it('counts only what this run made or restyled', () => {
    const before = graphicsProject([label('old'), label('moved'), label('restyled')]);
    const moved = { ...label('moved'), start: 5, end: 7 };
    const after = graphicsProject([label('old'), moved, label('restyled', { fontWeight: 800 })]);
    expect(graphicDesignFacts(before, before, 0.1)).toBeUndefined();
    expect(factsOf(after, before)).toBe('Graphics as built: 1 text overlay, in Inter 800.');
  });

  it('holds the block to its size by dropping the last facts first', () => {
    const film = skateGraphics();
    const families = ['Inter', 'Anton', 'Lora', 'Knewave', 'Montserrat', 'Poppins', 'Oswald'];
    const crowded = graphicsProject(
      [
        ...film.timeline.tracks.flatMap((track) => track.clips),
        ...families.map((fontFamily, index) =>
          label(`x${String(index)}`, { fontFamily, color: ['#ff0000', '#00ffff'][index % 2] }),
        ),
      ],
      film.assets,
    );
    const block = factsOf(crowded);
    expect(block.length).toBeLessThanOrEqual(GRAPHIC_FACTS_MAX_CHARS);
    expect(block).toContain('font families');
    expect(block).not.toContain('safe margin');
  });
});

describe('the block in the run briefing', () => {
  const briefed = (project: Project): string =>
    buildStateBriefing(
      initialWorkingState({ runId: 'run_1', request: 'a hype film', projectRevision: 0 }),
      standingFindings(project),
    );

  it('stands under WHERE YOU STAND as a note, and is absent with no graphics', () => {
    const text = briefed(skateGraphics());
    expect(text.indexOf('- [note] Graphics as built: ')).toBeGreaterThan(
      text.indexOf('WHERE YOU STAND'),
    );
    expect(briefed(makeProject())).not.toContain('Graphics as built');
  });

  it('never enters the self-check the editor reads', () => {
    expect(JSON.stringify(critique(skateGraphics()))).not.toContain('Graphics as built');
  });

  it('names no clip and no tool', () => {
    expect(factsOf(skateGraphics())).not.toMatch(/\w_\w/);
  });
});
