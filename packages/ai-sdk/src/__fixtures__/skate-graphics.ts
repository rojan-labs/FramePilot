/**
 * The graphics of the recorded skate film (run `skate-hype-11`), by hand: the look params as the
 * run left them, on a timeline with no footage but the cut-outs. Ids and media are invented.
 */
import { SHAPE_ASSET_ID, TEXT_OVERLAY_ASSET_ID } from '@framepilot/editor-core';
import type { Asset, Clip, Project } from '@framepilot/timeline-schema';
import { makeProject } from './project.js';

const clip = (id: string, assetId: string, start: number, end: number, rest: object = {}): Clip =>
  ({
    id,
    assetId,
    trackId: 'graphics',
    start,
    end,
    sourceStart: 0,
    sourceEnd: end - start,
    effects: [],
    keyframes: [],
    ...rest,
  }) as unknown as Clip;

/** A text overlay with the given look over its words. */
export const textClip = (
  id: string,
  text: string,
  start: number,
  end: number,
  look: Readonly<Record<string, unknown>> = {},
): Clip =>
  clip(id, TEXT_OVERLAY_ASSET_ID, start, end, {
    effects: [{ id: `${id}__text`, type: 'text', params: { text, ...look }, keyframes: [] }],
  });

/** A drawn shape: an outline unless `params` says otherwise. */
export const shapeClip = (
  id: string,
  start: number,
  params: Readonly<Record<string, unknown>>,
): Clip =>
  clip(id, SHAPE_ASSET_ID, start, start + 1, {
    effects: [
      {
        id: `${id}__shape`,
        type: 'shape',
        params: {
          shape: 'hand-drawn-circle',
          x: 50,
          y: 50,
          width: 40,
          height: 30,
          fill: null,
          stroke: '#ffd400',
          strokeWidth: 1,
          strokeStyle: 'solid',
          ...params,
        },
        keyframes: [],
      },
    ],
  });

/** A clip whose background was removed, outlined `widthPx` wide when given. */
export const cutOutClip = (id: string, start: number, widthPx?: number): Clip =>
  clip(id, 'skate', start, start + 1, {
    masks: [
      {
        id: `${id}__mask`,
        name: 'Background removal',
        color: '#f97316',
        kind: 'matte',
        artifact: {
          key: 'a'.repeat(64),
          files: [{ name: 'matte.mkv', sha256: 'b'.repeat(64) }],
          width: 1920,
          height: 1080,
          coverage: { sourceStart: 0, sourceEnd: 1 },
          packId: 'framepilot.smart-mask',
          packVersion: '1.1.0',
          modelDigests: [],
        },
      },
    ],
    effects:
      widthPx === undefined
        ? []
        : [
            {
              id: `${id}__edge`,
              type: 'edge_style',
              params: { kind: 'stroke', widthPx, red: 255, green: 255, blue: 255, opacity: 1 },
              keyframes: [],
            },
          ],
  });

/** A sticker of a library asset. */
export const stickerClip = (id: string, assetId: string, start: number): Clip =>
  clip(id, assetId, start, start + 1);

/** A library asset, from the emoji pack unless `provider` says otherwise. */
export const stickerAsset = (id: string, provider = 'fluent-emoji'): Asset =>
  ({
    id,
    path: `media/${id}.webp`,
    kind: 'image',
    media: { width: 318, height: 318 },
    source: {
      provider,
      remoteId: id,
      license: 'mit',
      attributionRequired: false,
      fetchedAt: '2026-12-29T00:00:00.000Z',
    },
  }) as unknown as Asset;

/** A 1080p project with each clip on a lane of its own. */
export function graphicsProject(clips: readonly Clip[], assets: readonly Asset[] = []): Project {
  return {
    ...makeProject({
      timeline: {
        tracks: clips.map((one) => ({
          id: `lane_${one.id}`,
          type: 'overlay',
          clips: [{ ...one, trackId: `lane_${one.id}` }],
        })),
      },
      assets: [...assets],
    } as never),
    resolution: { width: 1920, height: 1080 },
  };
}

const word = { fontFamily: 'Anton', color: '#ffe600', align: 'center', xPercent: 50 };
const outlined = { stroke: '#FFD400' };

/** What `skate-hype-11` put on its film. */
export function skateGraphics(): Project {
  return graphicsProject(
    [
      textClip('mickey', 'MICKEY', 1.2, 2.87, {
        ...word,
        color: '#FFE600',
        fontSizePercent: 49.9,
        boxWidthPercent: 92,
        yPercent: 35.6,
      }),
      textClip('snap', 'SNAP', 12.7, 14.33, {
        ...word,
        fontSizePercent: 57,
        boxWidthPercent: 96,
        yPercent: 42,
      }),
      textClip('send', 'SEND IT', 23.97, 25.17, {
        ...word,
        fontSizePercent: 46,
        boxWidthPercent: 96,
        yPercent: 60,
      }),
      textClip('again', 'AGAIN', 40.73, 42.33, {
        ...word,
        fontSizePercent: 54,
        boxWidthPercent: 96,
        yPercent: 58,
      }),
      textClip('end', 'MICKEY\nWELCOME TO THE TEAM', 47.87, 52.77, {
        ...word,
        color: '#ffe100',
        fontSizePercent: 25,
        boxWidthPercent: 52,
        xPercent: 28,
        yPercent: 54,
        typography: {
          outlineColor: '#000000',
          outlineWidth: 2.5,
          background: { radius: 0, paddingX: 1 / 6, paddingY: 1 / 6 },
          lines: [{}, { spaceBefore: -0.744, color: '#fff4d6', scale: 0.34 }],
        },
      }),
      shapeClip('wave', 1.63, { shape: 'wavy-line', stroke: '#FFFFFF', strokeWidth: 1.6 }),
      shapeClip('arrow_1', 3.9, { stroke: '#FFFFFF', strokeWidth: 1.2 }),
      shapeClip('star_1', 8.6, { stroke: '#ffe100', strokeWidth: 1 }),
      shapeClip('ring_1', 15, { ...outlined, strokeWidth: 1 }),
      shapeClip('ring_2', 21.97, { ...outlined, strokeWidth: 1.2 }),
      shapeClip('ring_3', 28.1, { ...outlined, strokeWidth: 1.2 }),
      shapeClip('star_2', 31.57, { stroke: '#ffe100', strokeWidth: 1.3 }),
      shapeClip('ring_4', 51.23, { ...outlined, strokeWidth: 1.3 }),
      shapeClip('arrow_2', 22.17, { stroke: '#FFFFFF', strokeWidth: 1.4 }),
      shapeClip('star_3', 31.77, { fill: '#ffe100', stroke: null, strokeWidth: 0.8 }),
      // The run tinted eight blown skies with frame-wide rectangles; one stands for them.
      shapeClip('sky', 2.87, {
        shape: 'rounded-rect',
        width: 182,
        height: 104,
        fill: '#a6bbe2',
        stroke: null,
        strokeWidth: 0.8,
      }),
      cutOutClip('hero_1', 1.2, 8),
      cutOutClip('hero_2', 12.3, 8),
      cutOutClip('hero_3', 23.97, 20),
      cutOutClip('hero_4', 40.73, 8),
      stickerClip('boom', 'collision', 18.77),
      stickerClip('flame', 'fire', 34.37),
    ],
    [stickerAsset('collision'), stickerAsset('fire')],
  );
}
