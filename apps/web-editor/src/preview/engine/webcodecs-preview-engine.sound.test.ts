/**
 * Footage sound in the older monitor engine when the decode worker did not hand the file back: it
 * does that only for a file it held whole. The worker, the canvas and Web Audio are fakes.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ streamed: false, soundReadable: true, fileBytes: 0 }));

vi.mock('../decode/worker-client.js', () => ({
  DecodeWorkerClient: class {
    async loadSource() {
      return {
        frameCount: 1,
        frameRate: 30,
        frameDurationUs: 33_333,
        frameTimesSec: null,
        presentationTimestampsUs: [0],
        streamed: opened.streamed,
        soundReadable: opened.soundReadable,
        fileBytes: new ArrayBuffer(opened.fileBytes),
      };
    }
    async decodeRange() {
      return { frames: [] };
    }
    async unloadSource() {}
    dispose() {}
  },
}));

/** Size of each file handed to the sound decoder. */
let decoded: number[] = [];
let fetched: string[] = [];

vi.stubGlobal(
  'AudioContext',
  class {
    state = 'running';
    destination = {};
    createGain() {
      return { gain: { value: 1 }, connect: () => undefined };
    }
    async decodeAudioData(bytes: ArrayBuffer) {
      decoded.push(bytes.byteLength);
      return { duration: 1 };
    }
    async close() {}
  },
);

const { WebCodecsPreviewEngine } = await import('./webcodecs-preview-engine.js');

async function openOneClip(): Promise<void> {
  const canvas = { getContext: () => ({}), width: 64, height: 36 } as unknown as HTMLCanvasElement;
  const engine = new WebCodecsPreviewEngine(canvas);
  await engine.loadSegments([
    {
      kind: 'video',
      sourceId: 'a',
      url: 'fp-media://a.mp4',
      sourceStart: 0,
      sourceEnd: 1,
      projectStart: 0,
      projectEnd: 1,
    } as Parameters<typeof engine.loadSegments>[0][number],
  ]);
  engine.dispose();
}

beforeEach(() => {
  decoded = [];
  fetched = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return new Response(new Uint8Array(12));
  });
});

afterEach(() => {
  opened.streamed = false;
  opened.soundReadable = true;
  opened.fileBytes = 0;
});

it('decodes the bytes the worker handed back, without reading the file again', async () => {
  opened.fileBytes = 8;
  await openOneClip();
  expect(decoded).toEqual([8]);
  expect(fetched).toEqual([]);
});

it('reads the file for its sound when its picture is read a stretch at a time', async () => {
  opened.streamed = true;
  await openOneClip();
  expect(fetched).toEqual(['fp-media://a.mp4']);
  expect(decoded).toEqual([12]);
});

it('reads no sound from a file too large to be read whole', async () => {
  opened.streamed = true;
  opened.soundReadable = false;
  await openOneClip();
  expect(fetched).toEqual([]);
});
