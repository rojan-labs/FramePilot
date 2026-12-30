/**
 * Playback and transport behaviour of the layer compositor's engine: the parts a user feels as
 * "stuck" — pausing and resuming where you stopped, edits and seeks while playing, scrubbing, and
 * text that has not arrived yet. The decode worker, the GPU compositor and Web Audio are fakes;
 * the planning, caching and scheduling are the engine's own.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MaskLayerSchema, type Asset, type Timeline } from '@framepilot/timeline-schema';
import type { PreviewTextRasterRequest, PreviewTextRasterResult } from '@framepilot/shared-types';
import type { LayerEngineProject } from './layer-preview-engine.js';

// --- fakes -------------------------------------------------------------------------------------

interface DecodeCall {
  readonly assetId: string;
  readonly from: number;
  readonly to: number;
  resolve: () => void;
  fail: (error: Error) => void;
  settled: boolean;
  readonly startedAt: number;
}

const decoder = vi.hoisted(() => ({
  calls: [] as DecodeCall[],
  /** Answer decodes at once (true) or hold them until the test resolves them. */
  immediate: true,
  /** The size the fake decoder hands frames back at (a proxy of a portrait clip is upright). */
  size: { width: 64, height: 36 },
  /** When frame `n` of a source is shown, in microseconds. */
  timeUs: (n: number): number => Math.round(n * 33_333),
  /** Each source load and the quarter turns it asked the worker for. */
  loads: [] as { url: string; rotation: number }[],
  restarts: 0,
  released: 0,
}));

vi.mock('../decode/worker-client.js', () => {
  class DecodeWorkerRestartedError extends Error {}
  class DecodeWorkerClient {
    restart(reason: string) {
      decoder.restarts++;
      const waiting = decoder.calls.filter((call) => !call.settled);
      for (const call of waiting) call.fail(new DecodeWorkerRestartedError(reason));
    }
    async loadSource(_sourceId: string, url: string, options: { rotation?: number } = {}) {
      decoder.loads.push({ url, rotation: options.rotation ?? 0 });
      return {
        frameCount: 300,
        frameRate: 30,
        frameDurationUs: 33_333,
        frameTimesSec: null,
        presentationTimestampsUs: Array.from({ length: 300 }, (_, i) => decoder.timeUs(i)),
        fileBytes: new ArrayBuffer(0),
        streamed: false,
        soundReadable: true,
      };
    }
    decodePictures(
      assetId: string,
      from: number,
      to: number,
      onPicture?: (message: unknown) => void,
    ) {
      const { width, height } = decoder.size;
      const answer = {
        pictures: Array.from({ length: to - from + 1 }, (_, i) => ({
          chunkIndex: from + i,
          timestampUs: decoder.timeUs(from + i),
          picture: {
            kind: 'i420' as const,
            width,
            height,
            y: new Uint8Array(width * height),
            u: new Uint8Array((width * height) / 4),
            v: new Uint8Array((width * height) / 4),
            matrix: null,
            fullRange: null,
            byteLength: (width * height * 3) / 2,
          },
        })),
      };
      return new Promise((resolve, reject) => {
        const call: DecodeCall = {
          assetId,
          from,
          to,
          startedAt: performance.now(),
          settled: false,
          resolve: () => {
            call.settled = true;
            if (!onPicture) return resolve(answer);
            for (const picture of answer.pictures) onPicture(picture);
            resolve({ pictures: [] });
          },
          fail: (error) => {
            call.settled = true;
            reject(error);
          },
        };
        decoder.calls.push(call);
        if (decoder.immediate) call.resolve();
      });
    }
    releasePicture() {
      decoder.released++;
    }
    closeFrame() {}
    async unloadSource() {}
    dispose() {}
    debugTraffic() {
      return { silentForMs: null, sent: [], received: [], pending: [] };
    }
    async debugStages() {
      // The worker's own account: each unanswered decode sits in a decode step.
      return decoder.calls
        .filter((call) => !call.settled)
        .map((call) => ({
          sourceId: call.assetId,
          stage: 'await-output',
          ageMs: performance.now() - call.startedAt,
        }));
    }
    async decoderPoolStats() {
      return { liveDecoders: 0, peakLiveDecoders: 0 };
    }
  }
  return { DecodeWorkerClient, DecodeWorkerRestartedError };
});

const mattes = vi.hoisted(() => ({
  frameCount: 0,
  /** Each matte frame decoded, in order. */
  decoded: [] as number[],
}));

vi.mock('../decode/matte-decode-pool.js', () => ({
  MatteDecodeCancelled: class extends Error {},
  MatteDecodePool: class {
    async loadMatte() {
      return {
        width: 64,
        height: 36,
        format: 'gray8',
        frameCount: mattes.frameCount,
        intraOnly: true,
      };
    }
    async decodeMatte(_sourceId: string, frame: number) {
      mattes.decoded.push(frame);
      return {
        frame,
        width: 64,
        height: 36,
        format: 'gray8',
        data: new Uint8Array(64 * 36).fill(frame).buffer,
      };
    }
    async unloadSource() {}
    dispose() {}
  },
}));

const compositor = vi.hoisted(() => ({
  renders: [] as { layers: readonly unknown[] }[],
}));

vi.mock('./layer-compositor.js', () => ({
  LayerCompositor: class {
    setTelemetry() {}
    setLuts() {}
    dispose() {}
    render(size: { width: number; height: number }, layers: readonly unknown[]) {
      compositor.renders.push({ layers });
      return new ImageData(
        new Uint8ClampedArray(size.width * size.height * 4),
        size.width,
        size.height,
      );
    }
  },
}));

vi.mock('./raster/sws-host.js', () => ({ configureSwsUnscaledConverterFromHost: async () => {} }));

vi.mock('../masks/mask-stack.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../masks/mask-stack.js')>()),
  configureLegacyMaskArithmeticFromHost: async () => {},
}));

vi.mock('./text-raster.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./text-raster.js')>()),
  loadExportTextFont: async () => false,
}));

vi.mock('../audio/program-audio.js', () => ({
  ProgramAudio: class {
    heldBytes = 0;
    async retain() {}
    follow() {}
    segmentsFrom() {
      return [];
    }
    dispose() {}
  },
}));

const clock = vi.hoisted(() => ({
  nowUs: 0,
  scheduled: [] as number[],
  handovers: 0,
}));

vi.mock('../clock/audio-clock.js', () => ({
  AudioMasterClock: class {
    contextState = 'running';
    setGain() {}
    async start() {}
    clear() {}
    scheduleSegments(_segments: unknown, mediaStartUs: number) {
      clock.scheduled.push(mediaStartUs);
      clock.nowUs = mediaStartUs;
    }
    rescheduleContinuous() {
      clock.handovers++;
    }
    nowMediaUs() {
      return clock.nowUs;
    }
  },
}));

class FakeImageData {
  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}
}

class FakeAudioContext {
  state = 'running';
  onstatechange: (() => void) | null = null;
  async decodeAudioData(): Promise<AudioBuffer> {
    throw new Error('no audio');
  }
  async close() {}
}

let frameCallbacks: FrameRequestCallback[] = [];
/** Run one display refresh at `timeSec` on the audio clock. */
function refresh(timeSec: number): void {
  clock.nowUs = Math.round(timeSec * 1_000_000);
  const pending = frameCallbacks;
  frameCallbacks = [];
  for (const callback of pending) callback(0);
}

vi.stubGlobal('ImageData', FakeImageData);
vi.stubGlobal('AudioContext', FakeAudioContext);
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
  frameCallbacks.push(callback);
  return frameCallbacks.length;
});
vi.stubGlobal('cancelAnimationFrame', () => {
  frameCallbacks = [];
});

const { LayerPreviewEngine } = await import('./layer-preview-engine.js');
const { mediaSrc } = await import('../../editor/media.js');

// --- fixtures ----------------------------------------------------------------------------------

function canvas(): HTMLCanvasElement {
  const ctx = {
    canvas: { width: 64, height: 36 },
    save() {},
    restore() {},
    putImageData() {},
    drawImage() {},
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    filter: 'none',
  };
  return { getContext: () => ctx } as unknown as HTMLCanvasElement;
}

const videoAsset = (media: Record<string, unknown> = {}): Asset =>
  ({
    id: 'a',
    path: 'camera.mov',
    kind: 'video',
    durationSeconds: 10,
    media: { width: 64, height: 36, fps: 30, ...media },
  }) as unknown as Asset;

const clip = (id: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
  id,
  assetId: 'a',
  trackId: 'v1',
  start,
  end,
  sourceStart: start,
  sourceEnd: end,
  effects: [],
  keyframes: [],
  ...extra,
});

function timeline(extraTracks: unknown[] = []): Timeline {
  return {
    tracks: [{ id: 'v1', type: 'video', clips: [clip('c1', 0, 10)] }, ...extraTracks],
  } as unknown as Timeline;
}

function project(
  overrides: { asset?: Asset; timeline?: Timeline; url?: string } = {},
): LayerEngineProject {
  const asset = overrides.asset ?? videoAsset();
  return {
    timeline: overrides.timeline ?? timeline(),
    assets: [asset],
    mediaUrls: new Map([['a', overrides.url ?? mediaSrc(asset.path)]]),
    projectResolution: { width: 64, height: 36 },
    canvasSize: { width: 64, height: 36 },
    projectFps: 30,
    burnCaptions: true,
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  decoder.calls = [];
  decoder.loads = [];
  decoder.restarts = 0;
  decoder.released = 0;
  decoder.immediate = true;
  decoder.size = { width: 64, height: 36 };
  decoder.timeUs = (n) => Math.round(n * 33_333);
  compositor.renders = [];
  clock.nowUs = 0;
  clock.scheduled = [];
  clock.handovers = 0;
  frameCallbacks = [];
});

afterEach(() => {
  delete (window as unknown as { __fpTextRasterSource?: unknown }).__fpTextRasterSource;
});

// --- tests -------------------------------------------------------------------------------------

describe('LayerPreviewEngine mattes', () => {
  afterEach(() => {
    delete (window as unknown as { __fpMatteArtifactUrl?: unknown }).__fpMatteArtifactUrl;
  });

  /** A background removal of `count` source frames from `firstFrame`, served to the engine. */
  function matteOf(
    timeBase: readonly [number, number],
    firstFrame: number,
    count: number,
    ptsOf = (frame: number): number => frame * timeBase[0],
  ) {
    mattes.frameCount = count;
    const pts = Array.from({ length: count }, (_, i) => ptsOf(firstFrame + i));
    const framesJson = new TextEncoder().encode(
      JSON.stringify({ version: 1, timeBase: [1, timeBase[1]], originPts: 0, firstFrame, pts }),
    );
    (window as unknown as { __fpMatteArtifactUrl: unknown }).__fpMatteArtifactUrl = (
      key: string,
      name: string,
    ) => `mem://${key}/${name}`;
    const fetched = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        String(url).endsWith('frames.json')
          ? new Response(framesJson)
          : new Response(null, { status: 404 }),
      );
    const matte = MaskLayerSchema.parse({
      id: 'cut',
      kind: 'matte',
      decontaminate: false,
      artifact: {
        key: 'a'.repeat(64),
        files: [
          { name: 'matte.mkv', sha256: 'e'.repeat(64) },
          { name: 'frames.json', sha256: createHash('sha256').update(framesJson).digest('hex') },
        ],
        width: 64,
        height: 36,
        coverage: { sourceStart: 0, sourceEnd: 2 },
        packId: 'p',
        packVersion: '1',
        modelDigests: [],
      },
    });
    return { matte, fetched };
  }

  /** The alpha drawn for proxy frame 45 of a shot frozen there, and any "not removed" reports. */
  async function frozenOnProxyFrame45({ matte, fetched }: ReturnType<typeof matteOf>) {
    const processing: boolean[] = [];
    const engine = new LayerPreviewEngine(canvas(), {
      onMatteProcessingChange: (value) => processing.push(value),
    });
    await engine.setProject(
      project({
        asset: videoAsset({ proxyPath: 'proxy.mp4' }),
        url: mediaSrc('proxy.mp4'),
        timeline: {
          tracks: [
            {
              id: 'v1',
              type: 'video',
              clips: [clip('c1', 0, 1, { sourceStart: 1.5, speed: 0, masks: [matte] })],
            },
          ],
        } as unknown as Timeline,
      }),
    );
    await settle();
    await engine.seek(0.5);
    const layers = compositor.renders.at(-1)!.layers as {
      step: { frame: number };
      mattes?: { frames: Map<string, { alpha: Uint8Array } | null> };
    }[];
    expect(layers[0]!.step.frame).toBe(45);
    fetched.mockRestore();
    engine.dispose();
    return { alpha: layers[0]!.mattes?.frames.get('cut')?.alpha[0], processing };
  }

  it('cuts out a shot played from a proxy that runs at another frame rate', async () => {
    // 59.94 fps footage cut out from source frame 60. Proxy frame 45 is source frame 90.
    const drawn = await frozenOnProxyFrame45(matteOf([1001, 60000], 60, 60));
    expect(drawn).toEqual({ alpha: 30, processing: [] });
  });

  it('reads the times of a proxy whose frames are uneven, not its average rate', async () => {
    // Shown at 1.75 s although 45 frames at 30 fps are 1.5 s; the source has the same frames.
    decoder.timeUs = (n) => (n <= 30 ? n * 33_333 : 30 * 33_333 + (n - 30) * 50_000);
    const drawn = await frozenOnProxyFrame45(
      matteOf([1, 1_000_000], 20, 60, (frame) => decoder.timeUs(frame)),
    );
    expect(drawn).toEqual({ alpha: 25, processing: [] });
  });

  it('keeps an outgoing shot cut out through its transition, on the last matte frame (#161)', async () => {
    // The matte covers the 60 source frames the shot shows; the ramp shows frame 60 on.
    const { matte, fetched } = matteOf([1, 30], 0, 60);
    const transition = {
      id: 'c2__transition',
      type: 'transition',
      params: { kind: 'luma-fade', durationSeconds: 0.6, fromClipId: 'c1' },
      keyframes: [],
    };
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(
      project({
        timeline: {
          tracks: [
            {
              id: 'v1',
              type: 'video',
              clips: [
                clip('c1', 0, 2, { masks: [matte] }),
                clip('c2', 2, 4, { sourceStart: 6, sourceEnd: 8, effects: [transition] }),
              ],
            },
          ],
        } as unknown as Timeline,
      }),
    );
    // Loading the project presents its first frame, at the shot's own matte.
    await settle();
    mattes.decoded = [];
    await engine.seek(2.1);
    await engine.seek(2.3);
    const layers = compositor.renders.at(-1)!.layers as {
      step: { frame: number };
      mattes?: { frames: Map<string, { alpha: Uint8Array } | null> };
    }[];
    expect(layers.map((layer) => layer.step.frame)).toEqual([69, 189]);
    expect(layers[0]!.mattes?.frames.get('cut')?.alpha[0]).toBe(59);
    expect(layers[1]!.mattes).toBeUndefined();
    // Every frame of the ramp reads the same matte frame, decoded once.
    expect(mattes.decoded).toEqual([59]);
    fetched.mockRestore();
    engine.dispose();
  });
});

describe('LayerPreviewEngine transport', () => {
  it('pauses where playback stopped and resumes from there', async () => {
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(project());
    await engine.play();
    refresh(3.2);
    engine.pause();
    expect(engine.currentTimeSec).toBeCloseTo(3.2, 6);
    await settle();
    await engine.play();
    // Resumed at the pause, not at 0 where the first play began.
    expect(clock.scheduled.at(-1)).toBe(3_200_000);
    engine.dispose();
  });

  it('keeps playing through a project change and hands the sound over', async () => {
    const playing = vi.fn();
    const engine = new LayerPreviewEngine(canvas(), { onPlayingChange: playing });
    await engine.setProject(project());
    await engine.play();
    refresh(1);
    await engine.setProject(project({ timeline: timeline() }));
    await engine.setProject(project({ timeline: timeline() }));
    expect(engine.isPlaying).toBe(true);
    expect(playing).not.toHaveBeenCalledWith(false);
    // Handed over once for both changes, after the coalescing delay.
    expect(clock.handovers).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(clock.handovers).toBe(1);
    engine.dispose();
  });

  it('continues playback from a seek made while playing', async () => {
    const playing = vi.fn();
    const times = vi.fn();
    const engine = new LayerPreviewEngine(canvas(), {
      onPlayingChange: playing,
      onTimeUpdate: times,
    });
    await engine.setProject(project());
    await engine.play();
    refresh(1);
    await engine.seek(6);
    expect(engine.isPlaying).toBe(true);
    expect(playing).not.toHaveBeenCalledWith(false);
    expect(clock.scheduled.at(-1)).toBe(6_000_000);
    expect(times).toHaveBeenLastCalledWith(6);
    engine.dispose();
  });

  it('serves a burst of paused seeks one at a time, latest wins', async () => {
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(project());
    decoder.calls = [];
    decoder.immediate = false;
    const done = [1, 2, 3, 4].map((t) => engine.seek(t));
    await settle();
    // Only the first seek is decoding; the ones behind it collapsed into the latest.
    expect(decoder.calls.map((call) => call.from)).toEqual([30]);
    decoder.calls[0]!.resolve();
    await settle();
    expect(decoder.calls.map((call) => call.from)).toEqual([30, 120]);
    decoder.calls[1]!.resolve();
    await Promise.all(done);
    expect(engine.currentTimeSec).toBe(4);
    engine.dispose();
  });

  it('does not let one stalled paused seek hold the ones behind it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const engine = new LayerPreviewEngine(canvas());
      await engine.setProject(project());
      decoder.calls = [];
      decoder.immediate = false;
      void engine.seek(2);
      await vi.advanceTimersByTimeAsync(10);
      expect(decoder.calls.map((call) => call.from)).toEqual([60]);
      // The decode for 2 s never answers; the user moves on.
      const later = engine.seek(5);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(decoder.calls.map((call) => call.from)).toEqual([60, 150]);
      decoder.calls[1]!.resolve();
      await vi.advanceTimersByTimeAsync(10);
      await later;
      expect(engine.currentTimeSec).toBe(5);
      engine.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts a decode worker that stopped answering and serves the seek it held', async () => {
    // The hang report measures age with performance.now(), so it is faked too.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const errors = vi.fn();
      const engine = new LayerPreviewEngine(canvas(), { onError: errors });
      await engine.setProject(project());
      decoder.calls = [];
      decoder.immediate = false;
      const seek = engine.seek(2);
      // The decode never answers: PX5.7 names it after 10 s, and the worker is replaced.
      await vi.advanceTimersByTimeAsync(10_500);
      expect(decoder.restarts).toBe(1);
      expect(decoder.calls.map((call) => call.from)).toEqual([60, 60]);
      decoder.calls[1]!.resolve();
      await vi.advanceTimersByTimeAsync(10);
      await seek;
      expect(engine.currentTimeSec).toBe(2);
      expect(errors).not.toHaveBeenCalled();
      engine.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does no planning or compositing on a refresh inside a frame already shown', async () => {
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(project());
    await engine.play();
    refresh(1);
    await settle();
    refresh(1.001);
    const renders = compositor.renders.length;
    const decodes = decoder.calls.length;
    refresh(1.002);
    refresh(1.003);
    expect(compositor.renders.length).toBe(renders);
    expect(decoder.calls.length).toBe(decodes);
    expect(engine.debugStats().ticks).toBeGreaterThanOrEqual(4);
    engine.dispose();
  });
});

describe('LayerPreviewEngine text during playback', () => {
  const captionTrack = {
    id: 'cap',
    type: 'caption',
    captionStyle: { templateId: 'karaoke' },
    clips: [
      {
        id: 'cue',
        assetId: '__caption__',
        trackId: 'cap',
        start: 0,
        end: 5,
        sourceStart: 0,
        sourceEnd: 5,
        effects: [],
        keyframes: [],
        captionCue: {
          text: 'hello there',
          words: [
            { word: 'hello', start: 0, end: 1 },
            { word: 'there', start: 1, end: 2 },
          ],
        },
      },
    ],
  };

  it('never holds the playback picture for a caption that has not arrived', async () => {
    const asked: PreviewTextRasterRequest[] = [];
    (window as unknown as { __fpTextRasterSource: unknown }).__fpTextRasterSource = (
      req: PreviewTextRasterRequest,
    ) => {
      asked.push(req);
      return new Promise<PreviewTextRasterResult>(() => {});
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const engine = new LayerPreviewEngine(canvas());
      void engine.setProject(project({ timeline: timeline([captionTrack]) }));
      await vi.advanceTimersByTimeAsync(100);
      // The paused frame waits for its caption (exact), so nothing is presented yet...
      expect(compositor.renders).toHaveLength(0);
      // ...but not forever: a sidecar that never answers leaves the frame shown without it.
      await vi.advanceTimersByTimeAsync(1_500);
      expect(compositor.renders).toHaveLength(1);
      // Playback is not held by the seek still waiting for that text.
      await engine.play();
      expect(engine.isPlaying).toBe(true);
      for (const t of [0, 0.034, 0.067, 0.1]) {
        refresh(t);
        await vi.advanceTimersByTimeAsync(1);
      }
      // Playback moves on: frames are composited without the caption, and counted.
      expect(compositor.renders.length).toBeGreaterThan(1);
      expect(engine.debugStats().textSkipped).toBeGreaterThan(0);
      // The cue's frames were asked for ahead of the playhead, as a window.
      expect(asked.some((req) => (req.frameTimes?.length ?? 0) > 1)).toBe(true);
      engine.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves a paused seek only once its late caption is drawn (a parity read waits for it)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      (window as unknown as { __fpTextRasterSource: unknown }).__fpTextRasterSource = (
        req: PreviewTextRasterRequest,
      ) =>
        new Promise<PreviewTextRasterResult>((resolve) =>
          setTimeout(
            () =>
              resolve({
                ok: true,
                width: 1,
                height: 1,
                rgba: new Uint8Array([Math.round((req.frameTime ?? 0) * 30), 0, 0, 255]),
                x: 0,
                y: 0,
                animated: true,
              }),
            2_000,
          ),
        );
      const engine = new LayerPreviewEngine(canvas());
      let opened = false;
      void engine.setProject(project({ timeline: timeline([captionTrack]) })).then(() => {
        opened = true;
      });
      // Shown without the caption at 1.5 s, but the seek is not done yet.
      await vi.advanceTimersByTimeAsync(1_600);
      expect(compositor.renders).toHaveLength(1);
      expect(opened).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(opened).toBe(true);
      const last = compositor.renders.at(-1)!.layers as { kind: string }[];
      expect(last.some((layer) => layer.kind === 'raster')).toBe(true);
      engine.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws a caption frame that has not arrived with the nearest one of its cue', async () => {
    const FPS = 30;
    (window as unknown as { __fpTextRasterSource: unknown }).__fpTextRasterSource = async (
      req: PreviewTextRasterRequest,
    ): Promise<PreviewTextRasterResult> => {
      const times = req.frameTimes ?? [req.frameTime ?? 0];
      // Only frames up to 0.5 s ever arrive (a slow window past that).
      const drawn = times.filter((t) => t <= 0.5);
      const raster = (t: number) => ({
        width: 1,
        height: 1,
        rgba: new Uint8Array([Math.round(t * FPS), 0, 0, 255]),
        x: 0,
        y: 0,
      });
      if (drawn.length === 0) return new Promise<PreviewTextRasterResult>(() => {});
      return {
        ok: true,
        ...raster(drawn[0]!),
        animated: true,
        ...(req.frameTimes
          ? { sequence: { index: drawn.map((_, i) => i), rasters: drawn.map(raster) } }
          : {}),
      };
    };
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(project({ timeline: timeline([captionTrack]) }));
    await engine.play();
    for (let frame = 0; frame <= 24; frame++) {
      refresh(frame / FPS);
      await settle();
    }
    const last = compositor.renders.at(-1)!.layers as {
      kind: string;
      image?: { data: Uint8ClampedArray };
    }[];
    const caption = last.find((layer) => layer.kind === 'raster');
    // Frame 24 never arrived: the cue's frame 15 (0.5 s) stands in, and the picture kept moving.
    expect(caption?.image?.data[0]).toBe(15);
    expect(engine.debugStats().textStale).toBeGreaterThan(0);
    engine.dispose();
  });

  it('asks for a typing text at its frames only while it types, and once for the rest (#152)', async () => {
    const asked: PreviewTextRasterRequest[] = [];
    (window as unknown as { __fpTextRasterSource: unknown }).__fpTextRasterSource = async (
      req: PreviewTextRasterRequest,
    ): Promise<PreviewTextRasterResult> => {
      asked.push(req);
      const raster = (t: number | undefined) => ({
        width: 1,
        height: 1,
        // The finished raster is 255; a typing frame says which frame of the project it is.
        rgba: new Uint8Array([t === undefined ? 255 : Math.round(t * 30), 0, 0, 255]),
        x: null,
        y: null,
      });
      const times = req.frameTimes;
      return {
        ok: true,
        ...raster(times?.[0] ?? req.frameTime),
        animated: req.frameTime !== undefined,
        ...(times
          ? { sequence: { index: times.map((_, i) => i), rasters: times.map((t) => raster(t)) } }
          : {}),
      };
    };
    const typing = {
      id: 'txt',
      type: 'overlay',
      clips: [
        clip('t1', 1, 5, {
          assetId: '__text__',
          trackId: 'txt',
          effects: [
            {
              id: 't1__text',
              type: 'text',
              params: {
                text: 'Hello',
                reveal: { kind: 'typewriter', durationSeconds: 1 },
              },
              keyframes: [],
            },
          ],
        }),
      ],
    };
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(project({ timeline: timeline([typing]) }));
    const shown = (): number | undefined => {
      const layers = compositor.renders.at(-1)!.layers as {
        source: { key: string; image?: { data: Uint8ClampedArray } };
      }[];
      return layers.find((layer) => layer.source.key.startsWith('text:'))?.source.image?.data[0];
    };
    // Paused part-way through: this very frame's raster. Paused past it: the finished text.
    await engine.seek(1.5);
    expect(shown()).toBe(45);
    await engine.seek(3);
    expect(shown()).toBe(255);
    await engine.seek(0.9);
    await engine.play();
    for (const t of [0.9, 1.1, 1.2]) {
      refresh(t);
      await settle();
    }
    expect(shown()).toBe(36);
    // The typing was fetched ahead of the playhead, in windows of its frames and no others.
    const frames = asked.flatMap((req) => req.frameTimes ?? []);
    expect(frames.length).toBeGreaterThan(1);
    expect(Math.min(...frames)).toBeCloseTo(1, 6);
    expect(Math.max(...frames)).toBeLessThan(2);
    // The finished text is one raster for the rest of the clip, asked for once.
    expect(asked.filter((req) => req.frameTime === undefined)).toHaveLength(1);
    engine.dispose();
  });
});

describe('LayerPreviewEngine source replacement', () => {
  it('shows nothing decoded from the old file once an asset moves to its proxy', async () => {
    const asset = videoAsset({ proxyPath: 'proxies/a.mp4' });
    const engine = new LayerPreviewEngine(canvas());
    await engine.setProject(project({ asset, url: mediaSrc('camera.mov') }));
    expect(engine.debugStats().cachedFrames).toBeGreaterThan(0);
    // A decode planned against the original is still out when the proxy lands.
    decoder.immediate = false;
    void engine.seek(2);
    await settle();
    const stale = decoder.calls.at(-1)!;
    decoder.immediate = true;
    await engine.setProject(project({ asset, url: mediaSrc('proxies/a.mp4') }));
    const cachedAfterSwap = engine.debugStats().cachedFrames;
    const released = decoder.released;
    stale.resolve();
    await settle();
    // The original's frame numbers are not the proxy's: its late pictures are released, and
    // what the cache holds now was decoded from the proxy.
    expect(decoder.released - released).toBe(stale.to - stale.from + 1);
    expect(engine.debugStats().cachedFrames).toBe(cachedAfterSwap);
    engine.dispose();
  });
});

describe('LayerPreviewEngine rotated footage', () => {
  it('gives the worker the asset’s rotation for its original and its proxy alike', async () => {
    const asset = videoAsset({ rotation: 90, proxyPath: 'proxies/a.mp4', width: 36, height: 64 });
    const viaProxy = new LayerPreviewEngine(canvas());
    await viaProxy.setProject(project({ asset, url: mediaSrc('proxies/a.mp4') }));
    viaProxy.dispose();
    const viaOriginal = new LayerPreviewEngine(canvas());
    await viaOriginal.setProject(project({ asset }));
    viaOriginal.dispose();
    // The worker applies it only to a file whose own display matrix is turned (an original);
    // a proxy ffmpeg autorotated carries none (see mp4-demuxer's displayRotationCw).
    expect(decoder.loads).toEqual([
      { url: mediaSrc('proxies/a.mp4'), rotation: 90 },
      { url: mediaSrc('camera.mov'), rotation: 90 },
    ]);
  });
});
