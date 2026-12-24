/**
 * Black bars baked into the footage, through the surfaces the model and the editor read:
 * the source list, `list_assets`, and the two checks (`picture-area.ts`).
 *
 * The source is a 1080x608 file whose picture is its middle 456 lines: 75% of the height, from
 * 12.5% to 87.5%. Fitted to the 1920x1080 frame its picture runs from line 135 to line 945.
 */
import { describe, expect, it } from 'vitest';
import type { Clip, Effect, Project, Track } from '@framepilot/timeline-schema';
import {
  CAPTION_ASSET_ID,
  TEXT_OVERLAY_ASSET_ID,
  applyOperation,
  type AnyOperation,
} from '@framepilot/editor-core';
import { makeProject } from './__fixtures__/project.js';
import { buildContext, summarizeSourceMedia } from './context-builder.js';
import { critique, type CheckId, type CriticCheck } from './critic.js';
import type { AssetDigest, LedgerSnapshot, PictureArea } from './ledger.js';
import { summarizeReadResult } from './orchestrator.js';
import { bakedPictureAreas } from './picture-area.js';
import { getTool } from './tool-registry.js';

const LETTERBOX: PictureArea = { x: 0, y: 0.125, width: 1, height: 0.75 };
const FULL: PictureArea = { x: 0, y: 0, width: 1, height: 1 };

const digest = (assetId: string, pictureArea: PictureArea | null | undefined): AssetDigest => ({
  assetId,
  contentHash: 'h1',
  durationS: 30,
  shotCount: 1,
  medianShotS: 30,
  shotSizeMix: {},
  settingMix: {},
  motionMix: {},
  people: [],
  hasSpeech: false,
  lowQualityShots: [],
  coverage: { measured: 1, labelled: 0, described: 0, total: 1 },
  ...(pictureArea === undefined ? {} : { pictureArea }),
});

const ledger = (areas: Record<string, PictureArea | null | undefined>): LedgerSnapshot => ({
  shots: [],
  digests: Object.entries(areas).map(([assetId, area]) => digest(assetId, area)),
  coverage: { measured: 1, labelled: 0, described: 0, total: 1 },
});

const clip = (over: Partial<Clip>): Clip => ({
  id: 'c1',
  assetId: 'film',
  trackId: 'v',
  start: 0,
  end: 4,
  sourceStart: 0,
  sourceEnd: 4,
  effects: [],
  keyframes: [],
  ...over,
});

const film = {
  id: 'film',
  path: 'media/film.mp4',
  kind: 'video',
  durationSeconds: 30,
  media: { width: 1080, height: 608 },
};

/** A 1920x1080 project over the film, with whatever tracks sit above its picture (front first). */
const cut = (clips: Clip[], above: Track[] = []): Project =>
  makeProject({
    assets: [film] as Project['assets'],
    timeline: { tracks: [...above, { id: 'v', type: 'video', clips }] as Track[] },
    transcript: [],
  });

const review = (
  project: Project,
  id: CheckId,
  areas: Record<string, PictureArea | null | undefined> = { film: LETTERBOX },
): CriticCheck | undefined => {
  const pictureAreas = bakedPictureAreas(ledger(areas));
  return critique(project, pictureAreas === undefined ? {} : { pictureAreas }).checks.find(
    (check) => check.id === id,
  );
};

const FILL = { x: 0.128, y: 0.1283, width: 0.744, height: 0.7434 };
const KEEP = { x: 0, y: 0.1283, width: 1, height: 0.7434 };

describe('what the model is told about a source', () => {
  it('names the baked bars on the source line, and nothing on a source without them', () => {
    const project = makeProject({
      assets: [
        film,
        { ...film, id: 'phone', path: 'media/phone.mp4' },
        { ...film, id: 'later', path: 'media/later.mp4' },
      ] as Project['assets'],
    });
    const areas = bakedPictureAreas(ledger({ film: LETTERBOX, phone: FULL, later: null }));

    expect(summarizeSourceMedia(project, areas).split('\n').slice(1)).toEqual([
      '- film film.mp4 · 30s · 1080×608 landscape — matches the sequence · ' +
        'picture fills 75% of the frame height (black bars top and bottom)',
      '- phone phone.mp4 · 30s · 1080×608 landscape — matches the sequence',
      '- later later.mp4 · 30s · 1080×608 landscape — matches the sequence',
    ]);
  });

  it('says pillarbox in its own words', () => {
    const areas = { film: { x: 0.125, y: 0, width: 0.75, height: 1 } };

    expect(summarizeSourceMedia(cut([]), areas)).toContain(
      '· picture fills 75% of the frame width (black bars left and right)',
    );
  });

  it('reaches the assembled context from the run ledger', () => {
    const text = buildContext({
      project: cut([clip({})]),
      userPrompt: 'tighten this',
      ledger: ledger({ film: LETTERBOX }),
    })
      .map((message) => message.content)
      .join('\n');

    expect(text).toContain('picture fills 75% of the frame height (black bars top and bottom)');
  });

  it('is on the same source in list_assets', () => {
    const tool = getTool('list_assets');
    const result = tool?.read?.({}, { project: cut([]), ledger: ledger({ film: LETTERBOX }) }) as {
      assets: { id: string; blackBars?: string }[];
    };

    expect(result.assets.map(({ id, blackBars }) => ({ id, blackBars }))).toEqual([
      {
        id: 'film',
        blackBars: 'picture fills 75% of the frame height (black bars top and bottom)',
      },
    ]);
    expect(summarizeReadResult('list_assets', result)).toContain(
      'film video 30s (film.mp4) · picture fills 75% of the frame height (black bars top and bottom)',
    );
  });
});

describe('the framing check on footage with baked bars', () => {
  it('says the clips show the bars, with the crop that fills the frame', () => {
    const found = review(cut([clip({}), clip({ id: 'c2', start: 4, end: 8 })]), 'reframe_coverage');

    expect(found?.status).toBe('warn');
    expect(found?.detail).toBe(
      '2 of 2 picture clips show black bars that are part of the footage: picture fills 75% of ' +
        'the frame height (black bars top and bottom). set_clip_crop {x: 0.128, y: 0.1283, ' +
        'width: 0.744, height: 0.7434} fills the frame; {x: 0, y: 0.1283, width: 1, height: ' +
        '0.7434} with allowLetterbox keeps the shape on purpose. Clips: c1, c2.',
    );
  });

  it('is settled by either crop it names, through the tool it names', () => {
    const project = cut([clip({})]);
    for (const args of [
      { clipId: 'c1', crop: FILL },
      { clipId: 'c1', crop: KEEP, allowLetterbox: true },
    ]) {
      const operations = getTool('set_clip_crop')?.buildOps?.(args, { project }) as AnyOperation[];
      const timeline = operations.reduce(
        (current, operation) => applyOperation(current, operation as never),
        project.timeline,
      );

      expect(review({ ...project, timeline }, 'reframe_coverage')?.status).toBe('pass');
    }
  });

  it('is settled by a zoom that pushes the bars out of frame, and not by one that does not', () => {
    const zoomed = (scale: number) =>
      cut([
        clip({
          keyframes: [
            { id: 'k', property: 'scale', time: 0, value: scale, easing: 'linear' },
          ] as Clip['keyframes'],
        }),
      ]);

    // 1080 / 810 lines of picture: 1.334 fills the frame.
    expect(review(zoomed(1.35), 'reframe_coverage')?.status).toBe('pass');
    expect(review(zoomed(1.2), 'reframe_coverage')?.status).toBe('warn');
  });

  it('leaves a clip nobody sees out of the count', () => {
    const plain = { ...film, id: 'plain', path: 'media/plain.mp4' };
    const project = cut(
      [clip({}), clip({ id: 'c2', start: 4, end: 8 })],
      [
        {
          id: 'v2',
          type: 'video',
          clips: [clip({ id: 'top', assetId: 'plain', trackId: 'v2', start: 0, end: 4 })],
        } as unknown as Track,
      ],
    );
    const found = review(
      { ...project, assets: [...project.assets, plain] as Project['assets'] },
      'reframe_coverage',
      { film: LETTERBOX, plain: FULL },
    );

    expect(found?.detail).toMatch(/^1 of 3 picture clips show black bars .* Clips: c2\.$/);
  });

  it('says nothing about a source that has no bars or was never measured', () => {
    for (const area of [FULL, null, undefined]) {
      expect(review(cut([clip({})]), 'reframe_coverage', { film: area })).toMatchObject({
        status: 'skipped',
        detail: 'No clip is reframed, and the frame is not portrait.',
      });
    }
  });

  it('keeps what the frame check already found, and adds to it', () => {
    const portrait = { ...cut([clip({})]), resolution: { width: 1080, height: 1920 } };
    const found = review(portrait, 'reframe_coverage');

    expect(found?.status).toBe('fail');
    expect(found?.detail).toMatch(
      /^1 of 1 picture clips use a landscape source .* 1 of 1 picture clips show black bars/,
    );
  });
});

describe('the placement check on text over baked bars', () => {
  const words = [
    { word: 'one', start: 0, end: 1 },
    { word: 'giant', start: 1, end: 2 },
  ];
  const captioned = (captionStyle?: Track['captionStyle'], over: Partial<Clip> = {}): Project => ({
    ...cut(
      [clip({ ...over })],
      [
        {
          id: 'cap',
          type: 'caption',
          ...(captionStyle === undefined ? {} : { captionStyle }),
          clips: [clip({ id: 'cue', assetId: CAPTION_ASSET_ID, trackId: 'cap', start: 0, end: 2 })],
        } as unknown as Track,
      ],
    ),
    transcript: words,
  });
  const titled = (yPercent: number): Project =>
    cut(
      [clip({})],
      [
        {
          id: 't',
          type: 'overlay',
          clips: [
            clip({
              id: 'title',
              assetId: TEXT_OVERLAY_ASSET_ID,
              trackId: 't',
              effects: [
                {
                  id: 'e',
                  type: 'text',
                  params: { text: 'THE LANDING', fontSizePercent: 8, xPercent: 50, yPercent },
                  keyframes: [],
                },
              ] as unknown as Effect[],
            }),
          ],
        } as unknown as Track,
      ],
    );

  it('reports captions left at their usual height, half in the bar', () => {
    const found = review(captioned(), 'safe_area');

    expect(found?.status).toBe('warn');
    expect(found?.detail).toBe(
      'Half on the picture and half on the black bar: 1 of 1 captions. The picture runs from ' +
        '13% to 88% of the frame height. Move the text wholly onto one side of that edge ' +
        '(yPercent with set_track_caption_style), or crop the footage to fill the frame.',
    );
  });

  it('accepts captions wholly on the picture, or wholly in the bar', () => {
    expect(review(captioned({ yPercent: 78 }), 'safe_area')?.status).toBe('skipped');
    expect(review(captioned({ yPercent: 94, safeArea: false }), 'safe_area')?.status).toBe(
      'skipped',
    );
  });

  it('accepts the usual height once the footage fills the frame', () => {
    expect(review(captioned(undefined, { crop: FILL }), 'safe_area')?.status).toBe('skipped');
  });

  it('still reports it when the bars were kept on purpose: the edge is still there', () => {
    expect(review(captioned(undefined, { crop: KEEP }), 'safe_area')?.status).toBe('warn');
  });

  it('names a text overlay across the edge, and accepts it on the picture', () => {
    expect(review(titled(87.5), 'safe_area')).toMatchObject({
      status: 'warn',
      detail:
        'Half on the picture and half on the black bar: 1 text overlay (title). The picture ' +
        'runs from 13% to 88% of the frame height. Move the text wholly onto one side of that ' +
        'edge (yPercent with set_text_style), or crop the footage to fill the frame.',
    });
    expect(review(titled(70), 'safe_area')?.status).toBe('pass');
  });

  it('is silent on the same text over footage without bars', () => {
    expect(review(captioned(), 'safe_area', { film: FULL })?.status).toBe('skipped');
    expect(review(titled(87.5), 'safe_area', { film: FULL })?.status).toBe('pass');
  });
});
