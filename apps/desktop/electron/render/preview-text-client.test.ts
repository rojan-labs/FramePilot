import { describe, expect, it, vi } from 'vitest';
import { decodeCaptionFrames, previewTextRasterViaSidecar } from './preview-text-client.js';

const ok = (body: unknown): typeof globalThis.fetch =>
  vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as never;

describe('previewTextRasterViaSidecar', () => {
  it('forwards snake case and decodes the raster', async () => {
    const fetchFn = ok({ width: 1, height: 1, rgba_base64: 'AQIDBA==', x: 3, y: null });
    const result = await previewTextRasterViaSidecar(
      'http://e',
      { kind: 'caption', text: 'hi', frameWidth: 1280, frameHeight: 720 },
      fetchFn,
    );
    expect(result).toEqual({
      ok: true,
      width: 1,
      height: 1,
      rgba: new Uint8Array([1, 2, 3, 4]),
      x: 3,
      y: null,
      animated: false,
    });
    const [url, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(url).toBe('http://e/preview/text-raster');
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'caption',
      text: 'hi',
      frame_width: 1280,
      frame_height: 720,
    });
  });

  it('forwards a shape with its rotation flag and returns its bounds origin', async () => {
    const fetchFn = ok({ width: 1, height: 1, rgba_base64: 'AQIDBA==', x: 463, y: 258 });
    const params = { shape: 'rounded-rect', x: 50, y: 50, width: 48, height: 27 };
    const result = await previewTextRasterViaSidecar(
      'http://e',
      { kind: 'shape', params, rotates: true, frameWidth: 1280, frameHeight: 720 },
      fetchFn,
    );
    expect(result).toMatchObject({ ok: true, x: 463, y: 258 });
    const [, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'shape',
      params,
      rotates: true,
      frame_width: 1280,
      frame_height: 720,
    });
  });

  it('forwards a turning title’s rotation flag, so it gets the rotation-safe square (EL2b.4)', async () => {
    const fetchFn = ok({ width: 1, height: 1, rgba_base64: 'AQIDBA==' });
    const params = { text: 'Hi' };
    await previewTextRasterViaSidecar(
      'http://e',
      { kind: 'text', params, rotates: true, frameWidth: 1280, frameHeight: 720 },
      fetchFn,
    );
    const [, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'text',
      params,
      rotates: true,
      frame_width: 1280,
      frame_height: 720,
    });
    const refused = await previewTextRasterViaSidecar(
      'http://e',
      { kind: 'text', params, rotates: 'yes' as never, frameWidth: 10, frameHeight: 10 },
      fetchFn,
    );
    expect(refused.ok).toBe(false);
  });

  it('refuses a shape request with bad params without calling the engine', async () => {
    const fetchFn = ok({});
    for (const req of [
      { kind: 'shape', params: null, frameWidth: 10, frameHeight: 10 },
      { kind: 'shape', params: { shape: 'x'.repeat(20_000) }, frameWidth: 10, frameHeight: 10 },
      { kind: 'shape', params: {}, rotates: 'yes', frameWidth: 10, frameHeight: 10 },
    ]) {
      expect((await previewTextRasterViaSidecar('http://e', req, fetchFn)).ok).toBe(false);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses malformed requests without calling the engine', async () => {
    const fetchFn = ok({});
    for (const req of [
      { kind: 'svg', frameWidth: 1, frameHeight: 1 },
      { kind: 'text', params: {}, frameWidth: 0, frameHeight: 720 },
      { kind: 'text', params: null, frameWidth: 10, frameHeight: 10 },
      { kind: 'caption', text: 'x'.repeat(3000), frameWidth: 10, frameHeight: 10 },
    ]) {
      expect((await previewTextRasterViaSidecar('http://e', req, fetchFn)).ok).toBe(false);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('forwards a styled caption with its words and frame time, and decodes the frost', async () => {
    const fetchFn = ok({
      width: 2,
      height: 1,
      rgba_base64: 'AQIDBAUGBwg=',
      x: -4,
      y: 10,
      animated: true,
      backdrop_base64: 'AP8=',
      backdrop_sigma_px: 12.5,
    });
    const result = await previewTextRasterViaSidecar(
      'http://e',
      {
        kind: 'caption',
        text: 'top 1%',
        frameWidth: 288,
        frameHeight: 512,
        trackStyle: { fontFamily: 'Anton' },
        words: [{ word: 'top', start: 1, end: 1.3 }],
        clipStart: 1,
        clipEnd: 2.5,
        frameTime: 1.4,
      },
      fetchFn,
    );
    expect(result).toMatchObject({
      ok: true,
      x: -4,
      y: 10,
      animated: true,
      backdrop: new Uint8Array([0, 255]),
      backdropSigmaPx: 12.5,
    });
    const [, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'caption',
      text: 'top 1%',
      frame_width: 288,
      frame_height: 512,
      track_style: { fontFamily: 'Anton' },
      words: [{ word: 'top', start: 1, end: 1.3 }],
      clip_start: 1,
      clip_end: 2.5,
      frame_time: 1.4,
    });
  });

  it('refuses a styled caption without a span, with bad words, or a bloated style', async () => {
    const fetchFn = ok({});
    const base = { kind: 'caption', text: 'hi', frameWidth: 10, frameHeight: 10 };
    for (const req of [
      { ...base, trackStyle: { fontFamily: 'Inter' } },
      { ...base, trackStyle: {}, clipStart: 2, clipEnd: 1 },
      { ...base, trackStyle: {}, clipStart: 0, clipEnd: 1, words: [{ word: 1, start: 0, end: 1 }] },
      { ...base, trackStyle: { x: 'y'.repeat(20_000) }, clipStart: 0, clipEnd: 1 },
      { ...base, clipStyle: {}, clipStart: 0, clipEnd: 1, frameTime: Number.NaN },
    ]) {
      expect((await previewTextRasterViaSidecar('http://e', req, fetchFn)).ok).toBe(false);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a frost coverage of the wrong size', async () => {
    const fetchFn = ok({ width: 1, height: 1, rgba_base64: 'AQIDBA==', backdrop_base64: 'AP8=' });
    const req = { kind: 'caption', text: 'hi', frameWidth: 10, frameHeight: 10 };
    expect((await previewTextRasterViaSidecar('http://e', req, fetchFn)).ok).toBe(false);
  });

  it('reports an unavailable engine and a wrong-size raster', async () => {
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as never;
    const req = { kind: 'text', params: { text: 'a' }, frameWidth: 10, frameHeight: 10 };
    expect((await previewTextRasterViaSidecar('http://e', req, down)).ok).toBe(false);
    const short = ok({ width: 2, height: 2, rgba_base64: 'AQIDBA==' });
    expect((await previewTextRasterViaSidecar('http://e', req, short)).ok).toBe(false);
  });

  it('says which failures are worth asking again', async () => {
    const req = { kind: 'text', params: { text: 'a' }, frameWidth: 10, frameHeight: 10 };
    const status = (code: number): typeof globalThis.fetch =>
      vi.fn(async () => new Response('{}', { status: code })) as never;
    // 422 is the engine refusing this request; asking again gets the same answer.
    expect(await previewTextRasterViaSidecar('http://e', req, status(422))).toEqual({
      ok: false,
      error: 'Engine refused the text raster (422).',
    });
    // A failing or unreachable sidecar is transient.
    expect(await previewTextRasterViaSidecar('http://e', req, status(503))).toMatchObject({
      ok: false,
      transient: true,
    });
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as never;
    expect(await previewTextRasterViaSidecar('http://e', req, down)).toMatchObject({
      ok: false,
      transient: true,
    });
  });
});

/** The binary body `encode_caption_frames` writes, for the rasters given. */
function framesBody(header: Record<string, unknown>, payload: readonly number[]): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.length + payload.length);
  new DataView(out.buffer).setUint32(0, json.length, false);
  out.set(json, 4);
  out.set(payload, 4 + json.length);
  return out.buffer;
}

describe('caption frame windows', () => {
  const styled = {
    kind: 'caption',
    text: 'top',
    frameWidth: 288,
    frameHeight: 512,
    trackStyle: { templateId: 'karaoke' },
    words: [{ word: 'top', start: 1, end: 1.3 }],
    clipStart: 1,
    clipEnd: 2.5,
  } as const;
  const twoRasters = framesBody(
    {
      animated: true,
      index: [0, 1, 1],
      rasters: [
        { width: 1, height: 1, x: 3, y: 4, rgba: [0, 4], backdrop: null },
        { width: 1, height: 1, x: 5, y: 6, rgba: [4, 4], backdrop: [8, 1], backdrop_sigma_px: 2 },
      ],
    },
    [1, 2, 3, 4, 5, 6, 7, 8, 255],
  );

  it('asks for a window in one call and decodes each distinct raster once', async () => {
    const fetchFn = vi.fn(async () => new Response(twoRasters, { status: 200 })) as never;
    const result = await previewTextRasterViaSidecar(
      'http://e',
      { ...styled, frameTimes: [1, 1.0333, 1.0667] },
      fetchFn,
    );
    const [url, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(url).toBe('http://e/preview/caption-frames');
    expect(JSON.parse(String(init.body))).toEqual({
      text: 'top',
      frame_width: 288,
      frame_height: 512,
      track_style: { templateId: 'karaoke' },
      words: [{ word: 'top', start: 1, end: 1.3 }],
      clip_start: 1,
      clip_end: 2.5,
      frame_times: [1, 1.0333, 1.0667],
    });
    if (!result.ok) throw new Error(result.error);
    // The top-level raster is the window's first frame, so a single-frame caller still works.
    expect(result).toMatchObject({ width: 1, height: 1, x: 3, y: 4, animated: true });
    expect([...result.rgba]).toEqual([1, 2, 3, 4]);
    expect(result.sequence?.index).toEqual([0, 1, 1]);
    const second = result.sequence!.rasters[1]!;
    expect([...second.rgba]).toEqual([5, 6, 7, 8]);
    expect([...second.backdrop!]).toEqual([255]);
    expect(second.backdropSigmaPx).toBe(2);
  });

  it('asks for the frames of a text overlay typing itself in the same way (#152)', async () => {
    const fetchFn = vi.fn(async () => new Response(twoRasters, { status: 200 })) as never;
    const params = { text: 'Hi', reveal: { kind: 'typewriter', durationSeconds: 1 } };
    const typing = {
      kind: 'text',
      params,
      rotates: true,
      frameWidth: 640,
      frameHeight: 360,
      clipStart: 2,
      clipEnd: 6,
    } as const;
    const frameTimes = [2, 2.0333, 2.0667];
    const bodies = (): unknown[] =>
      (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls.map(
        ([url, init]) => [url, JSON.parse(String(init.body))],
      );
    const result = await previewTextRasterViaSidecar(
      'http://e',
      { ...typing, frameTimes, frameTime: 2 },
      fetchFn,
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.sequence?.index).toEqual([0, 1, 1]);
    const wire = { params, rotates: true, frame_width: 640, frame_height: 360 };
    expect(bodies()).toEqual([
      [
        'http://e/preview/caption-frames',
        { ...wire, clip_start: 2, clip_end: 6, frame_times: frameTimes },
      ],
    ]);
    for (const bad of [{ clipEnd: 2 }, { frameTimes: [] }, { frameTime: Number.NaN }]) {
      const refused = await previewTextRasterViaSidecar(
        'http://e',
        { ...typing, frameTimes, ...bad },
        fetchFn,
      );
      expect(refused.ok).toBe(false);
    }
    expect(bodies()).toHaveLength(1);
  });

  it('asks for one moment of a typing text, and its finished raster without one', async () => {
    const fetchFn = ok({ width: 1, height: 1, rgba_base64: 'AQIDBA==', animated: true });
    const params = { text: 'Hi', reveal: { kind: 'typewriter', durationSeconds: 1 } };
    const text = { kind: 'text', params, frameWidth: 640, frameHeight: 360 } as const;
    const moment = { clipStart: 2, clipEnd: 6, frameTime: 2.5 };
    await previewTextRasterViaSidecar('http://e', { ...text, ...moment }, fetchFn);
    await previewTextRasterViaSidecar('http://e', text, fetchFn);
    const sent = (
      fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }
    ).mock.calls.map(([, init]) => JSON.parse(String(init.body)) as unknown);
    const wire = { kind: 'text', params, frame_width: 640, frame_height: 360 };
    expect(sent).toEqual([{ ...wire, clip_start: 2, clip_end: 6, frame_time: 2.5 }, wire]);
  });

  it('refuses bad frame times without calling the engine', async () => {
    const fetchFn = vi.fn() as never;
    for (const frameTimes of [[], [Number.NaN], Array.from({ length: 121 }, () => 1)]) {
      const result = await previewTextRasterViaSidecar(
        'http://e',
        { ...styled, frameTimes },
        fetchFn,
      );
      expect(result.ok).toBe(false);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a body whose spans or index do not fit, as a whole', () => {
    const header = (rasters: unknown, index: unknown = [0]) => ({ animated: true, index, rasters });
    const raster = { width: 1, height: 1, x: 0, y: 0, rgba: [0, 4], backdrop: null };
    for (const body of [
      new ArrayBuffer(2),
      framesBody(header([{ ...raster, rgba: [2, 4] }]), [1, 2, 3, 4]),
      framesBody(header([{ ...raster, rgba: [0, 3] }]), [1, 2, 3, 4]),
      framesBody(header([{ ...raster, width: 0 }]), [1, 2, 3, 4]),
      framesBody(header([raster], [1]), [1, 2, 3, 4]),
      framesBody(header([raster], []), [1, 2, 3, 4]),
      framesBody(header([{ ...raster, backdrop: [4, 1] }]), [1, 2, 3, 4]),
      framesBody(header([]), []),
    ]) {
      expect(typeof decodeCaptionFrames(body)).toBe('string');
    }
    expect(typeof decodeCaptionFrames(framesBody(header([raster]), [1, 2, 3, 4]))).toBe('object');
  });
});
