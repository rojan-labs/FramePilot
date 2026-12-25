/**
 * How much compressed video the decode worker holds. The worker is real and driven by its messages;
 * the file server, the demuxer and `VideoDecoder` are fakes, so a "100 MB" file is only a stated size.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerRequest, WorkerResponse } from './decode-worker.js';

const MEGABYTE = 1024 * 1024;
const FRAME_COUNT = 1000;
const FRAME_US = 40_000;
const SAMPLE_BYTES = 10;

const media = vi.hoisted(() => ({ framesPerKeyframe: 50, unreadable: false }));

vi.mock('../demux/mp4-demuxer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../demux/mp4-demuxer.js')>();
  const table = () => ({
    config: { codec: 'avc1.640028' },
    frameDurationUs: FRAME_US,
    frameRate: 25,
    frameTimesSec: null,
    displayRotationCw: 0,
    ...actual.buildPresentationTables(
      Array.from({ length: FRAME_COUNT }, (_, i) => ({
        ctsUs: i * FRAME_US,
        isSync: i % media.framesPerKeyframe === 0,
      })),
    ),
  });
  const samples = () =>
    Array.from({ length: FRAME_COUNT }, (_, i) => ({
      offset: i * SAMPLE_BYTES,
      size: SAMPLE_BYTES,
      type: i % media.framesPerKeyframe === 0 ? ('key' as const) : ('delta' as const),
      timestamp: i * FRAME_US,
      duration: FRAME_US,
    }));
  return {
    ...actual,
    demuxAllVideoSamples: async () => {
      if (media.unreadable) throw new Error('not a video');
      return { ...table(), chunks: samples() };
    },
    demuxSampleTableStreaming: async () => ({ ...table(), samples: samples() }),
  };
});

/** Stated file sizes by URL, and what was asked of the file server after a file was opened. */
const files = new Map<string, number>();
let rangeReads: string[] = [];

async function fakeFetch(url: string, init?: { headers?: { Range?: string } }) {
  const range = /bytes=(\d+)-(\d+)/.exec(init?.headers?.Range ?? '');
  const size = files.get(url)!;
  if (range === null) {
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => new ArrayBuffer(8),
    };
  }
  const [start, end] = [Number(range[1]), Number(range[2])];
  const isProbe = start === 0 && end === 65_535;
  if (!isProbe) rangeReads.push(`${url} ${start}-${end}`);
  return {
    ok: true,
    status: 206,
    headers: new Headers({ 'Content-Range': `bytes ${start}-${end}/${size}` }),
    body: { cancel: async () => undefined },
    arrayBuffer: async () => new ArrayBuffer(end - start + 1),
  };
}

/** Decodes at once: every chunk comes out as a frame with its own timestamp. */
class FakeVideoDecoder {
  state = 'unconfigured';
  decodeQueueSize = 0;
  constructor(private readonly init: { output: (frame: unknown) => void }) {}
  configure(): void {
    this.state = 'configured';
  }
  reset(): void {
    this.state = 'unconfigured';
  }
  close(): void {
    this.state = 'closed';
  }
  async flush(): Promise<void> {}
  decode(chunk: { timestamp: number }): void {
    this.init.output({ timestamp: chunk.timestamp, close: () => undefined });
  }
}

let scope: {
  onmessage?: (event: { data: WorkerRequest }) => Promise<void>;
  postMessage: (message: WorkerResponse) => void;
};
let posted: WorkerResponse[] = [];
let nextRequestId = 1;

type Unsent<T> = T extends unknown ? Omit<T, 'requestId'> : never;

/** Send one request and return everything the worker answered it with. */
async function ask(request: Unsent<WorkerRequest>): Promise<WorkerResponse[]> {
  const requestId = nextRequestId++;
  await scope.onmessage!({ data: { ...request, requestId } as WorkerRequest });
  return posted.filter((message) => message.requestId === requestId);
}

/** Open a file of `megabytes` as `sourceId`. */
async function open(sourceId: string, megabytes: number, url = `fp-media://${sourceId}.mp4`) {
  files.set(url, megabytes * MEGABYTE);
  const [answer] = await ask({ type: 'load', sourceId, url });
  if (answer?.type !== 'loaded') throw new Error(`${sourceId}: ${JSON.stringify(answer)}`);
  return answer;
}

/** Decode one frame and return the presentation indices that came back, or the error. */
async function decode(sourceId: string, frame: number): Promise<number[] | string> {
  const answers = await ask({
    type: 'decodeRange',
    sourceId,
    fromChunkIndex: frame,
    toChunkIndex: frame,
  });
  const failure = answers.find((answer) => answer.type === 'error');
  if (failure?.type === 'error') return failure.message;
  return answers.flatMap((answer) => (answer.type === 'frame' ? [answer.chunkIndex] : []));
}

beforeEach(async () => {
  files.clear();
  rangeReads = [];
  posted = [];
  media.framesPerKeyframe = 50;
  media.unreadable = false;
  scope = { postMessage: (message) => posted.push(message) };
  vi.stubGlobal('self', scope);
  vi.stubGlobal('fetch', fakeFetch);
  vi.stubGlobal('VideoDecoder', FakeVideoDecoder);
  vi.stubGlobal(
    'EncodedVideoChunk',
    class {
      readonly timestamp: number;
      constructor(init: { timestamp: number }) {
        this.timestamp = init.timestamp;
      }
    },
  );
  vi.resetModules();
  await import('./decode-worker.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('decode worker: files held whole', () => {
  it('holds every file of a small project whole', async () => {
    const opened = [];
    for (const [id, megabytes] of [
      ['a', 150],
      ['b', 60],
      ['c', 46],
    ] as const) {
      opened.push((await open(id, megabytes)).streamed);
    }
    expect(opened).toEqual([false, false, false]);
  });

  it('holds at most 256 MB of thirty files whole, though they are opened at once', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `s${i}`);
    // All at once, as the monitor opens a project.
    const answers = await Promise.all(ids.map((id) => open(id, 100)));
    const whole = answers.filter((answer) => !answer.streamed).map((answer) => answer.sourceId);
    expect(whole).toEqual(['s0', 's1']);
  });

  it('still opens a small file whole when it fits beside what is held', async () => {
    await open('a', 200);
    expect((await open('b', 100)).streamed).toBe(true);
    expect((await open('c', 50)).streamed).toBe(false);
  });

  it('keeps the first files whole, and gives their room to files opened after they close', async () => {
    await open('a', 200);
    expect((await open('b', 200)).streamed).toBe(true);
    await ask({ type: 'unload', sourceId: 'a' });
    expect((await open('c', 200)).streamed).toBe(false);
  });

  it('counts a source once when another file replaces its own', async () => {
    await open('a', 200);
    expect((await open('a', 150, 'fp-media://a-proxy.mp4')).streamed).toBe(false);
    expect((await open('b', 100)).streamed).toBe(false);
  });

  it('gives back the room of a file it could not open', async () => {
    media.unreadable = true;
    await expect(open('a', 200)).rejects.toThrow('not a video');
    media.unreadable = false;
    expect((await open('b', 200)).streamed).toBe(false);
  });

  it('says the sound is readable for every file of 256 MB or less, however it is opened', async () => {
    const whole = await open('a', 256);
    const overBudget = await open('b', 100);
    const tooLarge = await open('c', 257);
    expect([whole.streamed, whole.soundReadable]).toEqual([false, true]);
    expect([overBudget.streamed, overBudget.soundReadable]).toEqual([true, true]);
    expect([tooLarge.streamed, tooLarge.soundReadable]).toEqual([true, false]);
  });
});

describe('decode worker: a file read a stretch at a time', () => {
  /** A source the budget has no room for. */
  async function openStreamed(sourceId: string): Promise<void> {
    if (!files.has('fp-media://full.mp4')) await open('full', 256);
    expect((await open(sourceId, 100)).streamed).toBe(true);
  }

  it('shows a frame far into a group of pictures longer than it keeps', async () => {
    media.framesPerKeyframe = 1000;
    await openStreamed('a');
    expect(await decode('a', 239)).toEqual([239]);
    expect(await decode('a', 260)).toEqual([260]);
  });

  it('lets samples go when the playhead is moved backwards, as it does forwards', async () => {
    await openStreamed('a');
    for (const frame of [949, 899, 849, 799, 749, 699]) await decode('a', frame);
    rangeReads = [];
    // The latest group of pictures is still held; the first of the six is not.
    await decode('a', 699);
    expect(rangeReads).toEqual([]);
    await decode('a', 949);
    expect(rangeReads).toEqual(['fp-media://a.mp4 9000-9499']);
  });

  it('lets a source’s samples go with its decoder, so many sources do not add up', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (const id of ids) await openStreamed(id);
    // Six decoders live at once; the seventh source takes the first one's.
    for (const id of ids) await decode(id, 49);
    rangeReads = [];
    await decode('g', 49);
    expect(rangeReads).toEqual([]);
    await decode('a', 49);
    expect(rangeReads).toEqual(['fp-media://a.mp4 0-499']);
  });
});
