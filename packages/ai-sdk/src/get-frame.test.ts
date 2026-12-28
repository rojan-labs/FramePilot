/**
 * Tests for the `get_frame` vision path — the model LOOKING at its own edit.
 *
 * The failure this whole path exists to prevent is a model reasoning about how an edit
 * looks purely from numbers, so the tests are about the guarantees that make the picture
 * trustworthy:
 *
 *  - the frame is rendered from the run's WORKING copy, not a saved file;
 *  - a model that cannot see is never offered the tool at all;
 *  - the base64 blob never leaks into the text of the run history.
 */
import { describe, expect, it } from 'vitest';
import { frameBody, unwrapFrame } from './sidecar-executor.js';
import { supportsVision } from './providers/model-capabilities.js';
import { summarizeReadResult } from './orchestrator.js';
import { framesBlock } from './prompts.js';
import { getTool } from './tool-registry.js';
import type { Project } from '@framepilot/timeline-schema';

const project = { id: 'p1', name: 'Demo' } as unknown as Project;

/** A well-formed `/render/frame` response body. */
const engineResponse = {
  media_type: 'image/jpeg',
  base64: 'AAECAw==',
  width: 288,
  height: 512,
  time_seconds: 12.4,
  duration_seconds: 60,
};

describe('get_frame — the tool surface', () => {
  it('is registered, available, and declares the vision capability that gates it', () => {
    const tool = getTool('get_frame');
    expect(tool).toBeDefined();
    expect(tool?.available).toBe(true);
    expect(tool?.mutates).toBe(false);
    expect(tool?.capabilities).toContain('vision');
  });

  it('rejects a call with no time, and accepts the documented shape', () => {
    const tool = getTool('get_frame')!;
    expect(() => tool.parse({})).toThrow();
    expect(tool.parse({ timeSeconds: 12.4 })).toEqual({ timeSeconds: 12.4 });
    expect(tool.parse({ timeSeconds: 1, maxDimension: 768, burnCaptions: false })).toEqual({
      timeSeconds: 1,
      maxDimension: 768,
      burnCaptions: false,
    });
    // An image big enough to crowd the context out of the window is refused up front.
    expect(() => tool.parse({ timeSeconds: 1, maxDimension: 4096 })).toThrow();
  });
});

describe('get_frame — a source file as shot', () => {
  // Run 6cb12e30 could only see clips through the timeline — after placing them, through
  // their crop — and re-cropped the passenger shot onto a dark silhouette, because the
  // passenger sat in the part of the 16:9 frame it never saw.
  it('takes an asset and a source time instead of a timeline time', () => {
    const tool = getTool('get_frame')!;
    expect(tool.parse({ assetId: 'asset_passenger', sourceSeconds: 4 })).toEqual({
      assetId: 'asset_passenger',
      sourceSeconds: 4,
    });
    expect(tool.parse({ assetId: 'asset_passenger' })).toEqual({ assetId: 'asset_passenger' });
  });

  it('takes the edit or a source, never both, and a source time only with a source', () => {
    const tool = getTool('get_frame')!;
    expect(() => tool.parse({ timeSeconds: 1, assetId: 'a' })).toThrow(/exactly one/);
    expect(() => tool.parse({ timeSeconds: 1, sourceSeconds: 2 })).toThrow(/needs assetId/);
  });

  it('asks the engine for the source view, not a timeline moment', () => {
    const body = frameBody(project, { assetId: 'asset_passenger', sourceSeconds: 4 });
    expect(body).toMatchObject({ project, asset_id: 'asset_passenger', source_seconds: 4 });
    expect(body).not.toHaveProperty('time_seconds');
  });

  it('says it is the uncropped source, so the model never mistakes it for the edit', () => {
    const outcome = unwrapFrame(
      { assetId: 'asset_passenger', sourceSeconds: 4 },
      { ...engineResponse, width: 512, height: 288, time_seconds: 4, duration_seconds: 19 },
    );
    expect(outcome.summary).toBe(
      'Looked at asset_passenger as shot at 4.00s (the whole uncropped source frame)',
    );
    expect(outcome.data).toMatchObject({ assetId: 'asset_passenger', timeSeconds: 4 });
  });
});

describe('get_frame — many sources on one sheet', () => {
  // Run d8d2e445 was told to look at every clip before cutting, had 20 sources, looked at
  // 3 (one picture per call) and put 29 clips on blind centre crops.
  const sheetResponse = {
    media_type: 'image/jpeg',
    base64: 'AAECAw==',
    width: 1024,
    height: 600,
    time_seconds: 0,
    duration_seconds: 0,
    tiles: [
      {
        index: 1,
        asset_id: 'a_beach',
        name: 'beach.mov',
        source_seconds: 6.5,
        duration_seconds: 13,
      },
      { index: 2, asset_id: 'a_car', name: 'car.mov', source_seconds: 2, duration_seconds: 9 },
    ],
  };

  it('takes 1-12 sources, each with an optional source time', () => {
    const tool = getTool('get_frame')!;
    const args = { sources: [{ assetId: 'a_beach' }, { assetId: 'a_car', sourceSeconds: 2 }] };
    expect(tool.parse(args)).toEqual(args);
    expect(() => tool.parse({ sources: [] })).toThrow();
    const thirteen = Array.from({ length: 13 }, (_, i) => ({ assetId: `a${String(i)}` }));
    expect(() => tool.parse({ sources: thirteen })).toThrow();
    expect(() => tool.parse({ sources: thirteen.slice(0, 12) })).not.toThrow();
    expect(() => tool.parse({ sources: [{ assetId: '' }] })).toThrow();
    expect(() => tool.parse({ sources: [{ assetId: 'a', sourceSeconds: -1 }] })).toThrow();
    expect(() => tool.parse({ sources: [{ assetId: 'a', extra: 1 }] })).toThrow();
  });

  it('is exclusive with the edit and with a single source', () => {
    const tool = getTool('get_frame')!;
    const sources = [{ assetId: 'a_beach' }];
    expect(() => tool.parse({ sources, timeSeconds: 1 })).toThrow(/exactly one/);
    expect(() => tool.parse({ sources, assetId: 'a_car' })).toThrow(/exactly one/);
    expect(() => tool.parse({ sources, sourceSeconds: 1 })).toThrow(/needs assetId/);
  });

  it('sends the sources in order and leaves an omitted time to the engine', () => {
    const body = frameBody(project, {
      sources: [{ assetId: 'a_beach' }, { assetId: 'a_car', sourceSeconds: 2 }],
      maxDimension: 768,
    });
    expect(body).toEqual({
      project,
      sources: [{ asset_id: 'a_beach' }, { asset_id: 'a_car', source_seconds: 2 }],
      max_dimension: 768,
    });
  });

  it('attaches one image and lists the tiles in order so the model can refer back', () => {
    const outcome = unwrapFrame(
      { sources: [{ assetId: 'a_beach' }, { assetId: 'a_car' }] },
      sheetResponse,
    );
    expect(outcome.status).toBe('completed');
    expect(outcome.summary).toBe('Looked at 2 sources as shot on one sheet');
    expect(outcome.images).toHaveLength(1);
    expect(outcome.images?.[0]?.label).toBe(
      '2 sources as shot (uncropped, numbered tiles): 1 a_beach @6.5s, 2 a_car @2.0s',
    );
    const data = outcome.data as { tiles: unknown[] };
    expect(data.tiles).toEqual([
      { tile: 1, assetId: 'a_beach', name: 'beach.mov', sourceSeconds: 6.5, durationSeconds: 13 },
      { tile: 2, assetId: 'a_car', name: 'car.mov', sourceSeconds: 2, durationSeconds: 9 },
    ]);
    expect(JSON.stringify(outcome.data)).not.toContain('AAECAw==');
  });

  it('gives the model every tile of a full sheet, and names each file once', () => {
    const times = [82, 86, 90, 93, 96, 99, 102, 106, 109.25, 112, 113.5, 115];
    const outcome = unwrapFrame(
      { sources: times.map((sourceSeconds) => ({ assetId: 'asset_mickey', sourceSeconds })) },
      {
        ...sheetResponse,
        tiles: times.map((source_seconds, i) => ({
          index: i + 1,
          asset_id: 'asset_mickey',
          name: 'mickey.mp4',
          source_seconds,
          duration_seconds: 395.413,
        })),
      },
    );
    expect(summarizeReadResult('get_frame', outcome.data)).toBe(
      '12 sources as shot, uncropped, on one sheet; tile number and source time — ' +
        'mickey.mp4 (asset_mickey, 395.413s): 1 82s · 2 86s · 3 90s · 4 93s · 5 96s · 6 99s · ' +
        '7 102s · 8 106s · 9 109.25s · 10 112s · 11 113.5s · 12 115s',
    );
    // The caption in the history points at that list instead of repeating it.
    expect(outcome.images?.[0]?.historyCaption).toBe(
      'source sheet: mickey.mp4 82s to 115s; its result lists the tiles',
    );
  });

  it('keeps tile numbers right when files are interleaved, and names the one that failed', () => {
    const [beach, car] = sheetResponse.tiles;
    const outcome = unwrapFrame(
      { sources: [{ assetId: 'a_beach' }, { assetId: 'a_car' }, { assetId: 'a_beach' }] },
      {
        ...sheetResponse,
        tiles: [beach, { ...car, error: 'no picture' }, { ...beach, index: 3, source_seconds: 9 }],
      },
    );
    expect(outcome.images?.[0]?.historyCaption).toContain('beach.mov 6.5s to 9s;');
    expect(summarizeReadResult('get_frame', outcome.data)).toContain(
      '— beach.mov (a_beach, 13s): 1 6.5s · 3 9s; ' +
        'car.mov (a_car, 9s): 2 2s (could not be rendered: no picture)',
    );
  });

  it('names a tile the engine could not render instead of hiding it', () => {
    const outcome = unwrapFrame(
      { sources: [{ assetId: 'a_beach' }, { assetId: 'a_car' }] },
      {
        ...sheetResponse,
        tiles: [
          sheetResponse.tiles[0],
          { ...sheetResponse.tiles[1], error: 'Could not compile the timeline for a frame' },
        ],
      },
    );
    expect(outcome.summary).toBe(
      'Looked at 2 sources as shot on one sheet (1 could not be rendered: tile 2 a_car)',
    );
  });

  it('fails honestly when the engine returns a sheet with no tiles', () => {
    const outcome = unwrapFrame(
      { sources: [{ assetId: 'a_beach' }] },
      { ...sheetResponse, tiles: [] },
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.images).toBeUndefined();
  });
});

describe('supportsVision — who gets offered the tool', () => {
  it('recognises the multimodal families', () => {
    expect(supportsVision('anthropic', 'claude-sonnet-5')).toBe(true);
    expect(supportsVision('google', 'gemini-2.5-pro')).toBe(true);
    expect(supportsVision('openrouter', 'openai/gpt-4o-mini')).toBe(true);
    expect(supportsVision('nvidia', 'meta/llama-3.2-90b-vision-instruct')).toBe(true);
  });

  it('defaults to NO for a text-only or unknown model', () => {
    // The expensive failure: an image billed as input tokens, answered with a confident
    // description of a picture the model never received.
    expect(supportsVision('nvidia', 'meta/llama-3.1-70b-instruct')).toBe(false);
    expect(supportsVision('deepseek', 'deepseek-chat')).toBe(false);
    expect(supportsVision('ollama', 'some-model-nobody-has-heard-of')).toBe(false);
    expect(supportsVision('anthropic', undefined)).toBe(false);
  });

  it('offers it to the Claude Agent SDK, which now carries pictures as image blocks', () => {
    // The desktop's default provider: blind until 2026-09-24, so Opus edited footage it
    // had never seen. Its aliases and an unset model (the catalog default) are Claude too.
    expect(supportsVision('claude-agent-sdk', 'claude-opus-5-5')).toBe(true);
    expect(supportsVision('claude-agent-sdk', 'claude-sonnet-5')).toBe(true);
    expect(supportsVision('claude-agent-sdk', 'opus')).toBe(true);
    expect(supportsVision('claude-agent-sdk', undefined)).toBe(true);
    // Something that is not a Claude id is still not assumed to see.
    expect(supportsVision('claude-agent-sdk', 'deepseek-chat')).toBe(false);
  });
});

describe('frameBody — what goes to the engine', () => {
  it('sends the inline WORKING project, never a path', () => {
    // The frame is asked for to check an edit that has not been saved.
    const body = frameBody(project, { timeSeconds: 12.4 });
    expect(body.project).toBe(project);
    expect(body).not.toHaveProperty('project_path');
    expect(body.time_seconds).toBe(12.4);
  });

  it('omits the optional knobs entirely rather than sending nulls', () => {
    expect(frameBody(project, { timeSeconds: 0 })).not.toHaveProperty('max_dimension');
    const tuned = frameBody(project, { timeSeconds: 0, maxDimension: 768, burnCaptions: false });
    expect(tuned.max_dimension).toBe(768);
    expect(tuned.burn_captions).toBe(false);
  });
});

describe('unwrapFrame — how the picture reaches the model', () => {
  it('puts the image on the image channel and the FACTS in the data/log channel', () => {
    const outcome = unwrapFrame({ timeSeconds: 12.4 }, engineResponse);
    expect(outcome.status).toBe('completed');
    expect(outcome.images).toEqual([
      {
        mediaType: 'image/jpeg',
        base64: 'AAECAw==',
        label: 'the timeline at 12.40s',
        width: 288,
        height: 512,
        timelineSeconds: [12.4],
      },
    ]);
    // The blob must NEVER end up in `data` — `data` is rendered into the text of
    // the run history, where a base64 image is unreadable and enormous.
    expect(JSON.stringify(outcome.data)).not.toContain('AAECAw==');
    expect(outcome.data).toMatchObject({ timeSeconds: 12.4, clamped: false, width: 288 });
  });

  it('says plainly when the frame is not from the time that was asked for', () => {
    // Being shown a different moment than you asked about, silently, is worse than an
    // error: the model reports a problem at the wrong timestamp.
    const outcome = unwrapFrame({ timeSeconds: 99 }, { ...engineResponse, time_seconds: 59.9 });
    expect(outcome.summary).toContain('clamped from 99.00s');
    expect(outcome.data).toMatchObject({ clamped: true, requestedTimeSeconds: 99 });
  });

  it('fails honestly when the engine returns no usable image', () => {
    const empty = unwrapFrame({ timeSeconds: 1 }, { ...engineResponse, base64: '' });
    expect(empty.status).toBe('failed');
    expect(empty.images).toBeUndefined();
    // A media type no provider accepts is not an image we can send.
    const wrongType = unwrapFrame(
      { timeSeconds: 1 },
      { ...engineResponse, media_type: 'image/gif' },
    );
    expect(wrongType.status).toBe('failed');
    expect(wrongType.summary).toContain('image/gif');
  });
});

describe('framesBlock — telling the model which picture is which', () => {
  it('is empty when nothing is attached, so an ordinary turn is unchanged', () => {
    expect(framesBlock()).toBe('');
    expect(framesBlock([])).toBe('');
  });

  it('labels each attached frame in order', () => {
    // Image content carries no caption on any wire format here; without this the model
    // sees three pictures and guesses which is which.
    const block = framesBlock([
      { label: 'the timeline at 2.00s' },
      { label: 'the timeline at 41.50s' },
    ]);
    expect(block).toContain('are 2 images');
    expect(block).toContain('1. the timeline at 2.00s');
    expect(block).toContain('2. the timeline at 41.50s');
    expect(framesBlock([{ label: 'the timeline at 2.00s' }])).toContain('is 1 image');
  });

  it('falls back to a generic label when a frame has none', () => {
    expect(framesBlock([{}])).toContain('1. a frame of the timeline');
  });
});
