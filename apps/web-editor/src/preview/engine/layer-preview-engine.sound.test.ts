/**
 * How much decoded sound the monitor holds on a project with far more footage than fits, and that
 * the playhead always has its sound. The engine and its sound planner are real; the decode worker,
 * the GPU compositor and Web Audio are fakes whose buffers report a size without allocating it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset, Timeline } from '@framepilot/timeline-schema';
import type { AudioSegment } from '../clock/audio-clock.js';
import type { LayerEngineProject } from './layer-preview-engine.js';

const RATE = 48_000;
const MEGABYTE = 1024 * 1024;
const SOURCE_SECONDS = 400;

/** A buffer of a stated length; its samples are never read here, so none are allocated. */
class FakeBuffer {
  readonly duration: number;
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.duration = length / sampleRate;
  }
  getChannelData(): Float32Array {
    return new Float32Array(0);
  }
  copyToChannel(): void {}
}

const audio = vi.hoisted(() => ({
  nowUs: 0,
  segments: [] as unknown[],
  decodes: 0,
}));

/** How the decode worker says it opened each source. */
const opened = vi.hoisted(() => ({ streamed: false, soundReadable: true }));
/** Whether the sources' sound can be decoded a stretch at a time. */
const stretches = vi.hoisted(() => ({ supported: false }));

vi.mock('../audio/sound-stretches.js', () => ({
  openSoundStretches: async () =>
    stretches.supported
      ? {
          numberOfChannels: 2,
          length: SOURCE_SECONDS * RATE,
          decodeInto: async () => true,
        }
      : undefined,
}));

class FakeAudioContext {
  state = 'running';
  sampleRate = RATE;
  onstatechange: (() => void) | null = null;
  createBuffer(channels: number, length: number, rate: number): FakeBuffer {
    return new FakeBuffer(channels, length, rate);
  }
  async decodeAudioData(): Promise<FakeBuffer> {
    audio.decodes++;
    return new FakeBuffer(2, SOURCE_SECONDS * RATE, RATE);
  }
  async close() {}
}

vi.mock('../clock/audio-clock.js', () => ({
  AudioMasterClock: class {
    contextState = 'running';
    setGain() {}
    async start() {}
    clear() {
      audio.segments = [];
    }
    scheduleSegments(segments: unknown[], mediaStartUs: number) {
      audio.segments = segments;
      audio.nowUs = mediaStartUs;
    }
    rescheduleContinuous(segmentsFrom: (mediaStartUs: number) => unknown[]) {
      audio.segments = segmentsFrom(audio.nowUs);
    }
    nowMediaUs() {
      return audio.nowUs;
    }
  },
}));

vi.mock('../decode/worker-client.js', () => ({
  DecodeWorkerRestartedError: class extends Error {},
  DecodeWorkerClient: class {
    async loadSource() {
      return {
        frameCount: 1,
        frameRate: 30,
        frameDurationUs: 33_333,
        frameTimesSec: null,
        presentationTimestampsUs: [0],
        fileBytes: new ArrayBuffer(8),
        ...opened,
      };
    }
    async decodePictures() {
      return { pictures: [] };
    }
    releasePicture() {}
    closeFrame() {}
    async unloadSource() {}
    dispose() {}
  },
}));

vi.mock('../decode/matte-decode-pool.js', () => ({
  MatteDecodeCancelled: class extends Error {},
  MatteDecodePool: class {
    dispose() {}
  },
}));

vi.mock('./layer-compositor.js', () => ({
  LayerCompositor: class {
    setTelemetry() {}
    setLuts() {}
    dispose() {}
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

let frameCallbacks: FrameRequestCallback[] = [];
/** Run one display refresh at `timeSec` on the audio clock. */
function refresh(timeSec: number): void {
  audio.nowUs = Math.round(timeSec * 1_000_000);
  const pending = frameCallbacks;
  frameCallbacks = [];
  for (const callback of pending) callback(0);
}

vi.stubGlobal('AudioContext', FakeAudioContext);
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
  frameCallbacks.push(callback);
  return frameCallbacks.length;
});
vi.stubGlobal('cancelAnimationFrame', () => {
  frameCallbacks = [];
});

const { LayerPreviewEngine } = await import('./layer-preview-engine.js');

const CAMERAS = ['cam1', 'cam2', 'cam3', 'cam4', 'cam5', 'cam6'];
const CUT_SECONDS = 5;

/** Twenty minutes cut every five seconds between six cameras of 400 s (879 MB decoded). */
function sixCameraProject(): LayerEngineProject {
  const clips = Array.from({ length: 240 }, (_, i) => {
    const start = i * CUT_SECONDS;
    const sourceStart = Math.floor(i / CAMERAS.length) * CUT_SECONDS;
    return {
      id: `c${i}`,
      assetId: CAMERAS[i % CAMERAS.length]!,
      trackId: 'v1',
      start,
      end: start + CUT_SECONDS,
      sourceStart,
      sourceEnd: sourceStart + CUT_SECONDS,
      effects: [],
      keyframes: [],
    };
  });
  return {
    timeline: { tracks: [{ id: 'v1', type: 'video', clips }] } as unknown as Timeline,
    assets: CAMERAS.map(
      (id) =>
        ({
          id,
          path: `${id}.mp4`,
          kind: 'video',
          durationSeconds: SOURCE_SECONDS,
          media: { width: 64, height: 36, fps: 30 },
        }) as unknown as Asset,
    ),
    mediaUrls: new Map(CAMERAS.map((id) => [id, `fp-media://${id}.mp4`])),
    projectResolution: { width: 64, height: 36 },
    canvasSize: { width: 64, height: 36 },
    projectFps: 30,
  };
}

const canvas = (): HTMLCanvasElement =>
  ({ getContext: () => ({ canvas: { width: 64, height: 36 } }) }) as unknown as HTMLCanvasElement;

const scheduled = (): AudioSegment[] => audio.segments as AudioSegment[];

/** Megabytes of decoded sound the clock's scheduled segments keep alive. */
function scheduledMegabytes(): number {
  let bytes = 0;
  for (const buffer of new Set(scheduled().map((segment) => segment.buffer))) {
    bytes += buffer.length * buffer.numberOfChannels * 4;
  }
  return bytes / MEGABYTE;
}

/** The timeline second each scheduled segment starts at, up to `untilSec`. */
const startsUntil = (untilSec: number): number[] =>
  scheduled()
    .map((segment) => segment.mediaStartUs / 1_000_000)
    .filter((start) => start < untilSec);

/** Long enough for decodes to land and the coalesced handover to run. */
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(600);
};

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(8)));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  audio.nowUs = 0;
  audio.segments = [];
  audio.decodes = 0;
  opened.streamed = false;
  opened.soundReadable = true;
  stretches.supported = false;
  frameCallbacks = [];
});

describe('LayerPreviewEngine sound on a project with more footage than fits', () => {
  let engine: InstanceType<typeof LayerPreviewEngine>;
  afterEach(() => {
    engine.dispose();
    vi.useRealTimers();
  });

  it('holds at most 256 MB of decoded sound, with every cut ahead of the playhead in it', async () => {
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.play();
    expect(startsUntil(30)).toEqual([0, 5, 10, 15, 20, 25]);
    expect(scheduledMegabytes()).toBeGreaterThan(100);
    expect(scheduledMegabytes()).toBeLessThanOrEqual(256);
    expect(engine.debugStats().soundBytes! / MEGABYTE).toBeLessThanOrEqual(256);
  });

  it('plays footage on an audio track as sound, which hiding the track does not silence', async () => {
    const project = sixCameraProject();
    const tracks = project.timeline.tracks.map((track) => ({
      ...track,
      type: 'audio' as const,
      hidden: true,
    }));
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject({ ...project, timeline: { ...project.timeline, tracks } });
    await settle();
    await engine.play();
    expect(startsUntil(30)).toEqual([0, 5, 10, 15, 20, 25]);
  });

  it('plays the sound of footage whose picture is read a stretch at a time', async () => {
    opened.streamed = true;
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.play();
    expect(startsUntil(30)).toEqual([0, 5, 10, 15, 20, 25]);
  });

  it('plays the sound of footage too large to be read whole, a stretch at a time', async () => {
    opened.streamed = true;
    opened.soundReadable = false;
    stretches.supported = true;
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.play();
    expect(startsUntil(30)).toEqual([0, 5, 10, 15, 20, 25]);
    expect(audio.decodes).toBe(0);
    expect(scheduledMegabytes()).toBeLessThanOrEqual(256);
  });

  it('reads no footage too large to be read whole whose sound cannot be decoded in part', async () => {
    opened.streamed = true;
    opened.soundReadable = false;
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.play();
    expect(startsUntil(30)).toEqual([]);
    expect(audio.decodes).toBe(0);
  });

  it('brings the sound back at a place whose sound was not held', async () => {
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.play();
    await engine.seek(1150);
    await settle();
    expect(startsUntil(1180)).toEqual([1150, 1155, 1160, 1165, 1170, 1175]);
    expect(scheduledMegabytes()).toBeLessThanOrEqual(256);
    // And back at the start, which that seek let go of.
    await engine.seek(2);
    await settle();
    expect(startsUntil(30)).toEqual([2, 5, 10, 15, 20, 25]);
    expect(scheduledMegabytes()).toBeLessThanOrEqual(256);
  });

  it('decodes only where a drag of the playhead ends, playing or paused', async () => {
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    for (const playing of [false, true]) {
      if (playing) await engine.play();
      audio.decodes = 0;
      for (const place of [600, 900, 300, 700]) {
        void engine.seek(place);
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(audio.decodes).toBe(0);
      // Six cameras, each read once for the place the drag ended.
      void engine.seek(1150);
      await settle();
      expect(audio.decodes).toBe(6);
      void engine.seek(0);
      await settle();
    }
  });

  it('has a paused seek’s sound ready before play is pressed', async () => {
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.seek(1150);
    await settle();
    await engine.play();
    expect(startsUntil(1170)).toEqual([1150, 1155, 1160, 1165]);
  });

  it('keeps sound ahead of the playhead through playback of the whole edit', async () => {
    engine = new LayerPreviewEngine(canvas());
    await engine.setProject(sixCameraProject());
    await settle();
    await engine.play();
    const decodesAtStart = audio.decodes;
    for (let second = 0; second < 1190; second += 10) {
      refresh(second);
      await settle();
      expect(startsUntil(second + 10).some((start) => start >= second)).toBe(true);
      expect(scheduledMegabytes()).toBeLessThanOrEqual(256);
    }
    // One refill of the six cameras carries the second half; cuts do not decode again.
    expect(audio.decodes - decodesAtStart).toBeLessThanOrEqual(12);
  });
});
