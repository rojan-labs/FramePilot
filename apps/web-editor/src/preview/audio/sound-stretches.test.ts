/**
 * Which packets a stretch of sound is decoded from, where their sound lands, and what is held
 * meanwhile. The decoder is a fake: a packet decodes to its own place in the track, and to noise
 * when the one before it was not decoded first. `audio-stretch-decode.spec.ts` compares the real
 * one with `decodeAudioData`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AacTrack, Mp4Sound } from '../demux/aac-track.js';
import { soundStretchesOf, type SoundStretches } from './sound-stretches.js';
import { UnfinishedStretch } from './unfinished-stretch.js';

const opened = vi.hoisted(() => ({ sound: 'none' as unknown }));
vi.mock('../demux/aac-track.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../demux/aac-track.js')>()),
  readMp4Sound: async () => opened.sound,
}));

const PACKET = 1024;
const DELAY = 2112;
const MEGABYTE = 1024 * 1024;
/** Packets of 300 bytes with 7000 of video after each, as in a preview copy. */
const PACKET_BYTES = 300;
const PACKET_STRIDE = 7300;

const decoder = {
  supported: true,
  outputRate: undefined as number | undefined,
  failAtPacket: undefined as number | undefined,
  live: 0,
  liveData: 0,
  mostLiveData: 0,
  mostQueued: 0,
  packets: [] as number[],
  framesPerPacket: PACKET,
};

class FakeAudioDecoder {
  static isConfigSupported = async () => ({ supported: decoder.supported });
  state = 'unconfigured';
  decodeQueueSize = 0;
  ondequeue: (() => void) | null = null;
  private rate = 0;
  private channels = 0;
  private previous = -1;
  private pending: Promise<void> = Promise.resolve();
  constructor(private readonly init: AudioDecoderInit) {
    decoder.live++;
  }
  configure(config: AudioDecoderConfig): void {
    this.state = 'configured';
    this.rate = config.sampleRate;
    this.channels = config.numberOfChannels;
  }
  decode(chunk: { timestamp: number; data: Uint8Array }): void {
    if (this.state === 'closed') throw new Error('InvalidStateError');
    const { framesPerPacket } = decoder;
    const packet = Math.round((chunk.timestamp * this.rate) / 1_000_000 / framesPerPacket);
    // An MP3's packets start with their own header, the AAC ones here with their number.
    if (framesPerPacket === PACKET) {
      expect(chunk.data.byteLength).toBe(PACKET_BYTES);
      expect(chunk.data[0]).toBe(packet % 251);
    } else expect(chunk.data[0]).toBe(0xff);
    decoder.packets.push(packet);
    decoder.mostQueued = Math.max(decoder.mostQueued, ++this.decodeQueueSize);
    this.pending = this.pending.then(() => {
      this.decodeQueueSize--;
      if (this.state === 'closed') return;
      if (packet === decoder.failAtPacket) {
        this.state = 'closed';
        decoder.live--;
        this.init.error(new DOMException('Decoding error', 'EncodingError'));
        return;
      }
      const primed = packet === 0 || this.previous === packet - 1;
      this.previous = packet;
      this.output(chunk.timestamp, packet * framesPerPacket, primed);
      this.ondequeue?.();
    });
  }
  private output(timestamp: number, start: number, primed: boolean): void {
    decoder.mostLiveData = Math.max(decoder.mostLiveData, ++decoder.liveData);
    this.init.output({
      timestamp,
      sampleRate: decoder.outputRate ?? this.rate,
      numberOfChannels: this.channels,
      numberOfFrames: decoder.framesPerPacket,
      copyTo: (out: Float32Array, options: AudioDataCopyToOptions) => {
        const { planeIndex, frameOffset = 0, frameCount = decoder.framesPerPacket } = options;
        for (let n = 0; n < frameCount; n += 1) {
          out[n] = primed ? (start + frameOffset + n) * (planeIndex + 1) : Number.NaN;
        }
      },
      close: () => decoder.liveData--,
    } as unknown as AudioData);
  }
  async flush(): Promise<void> {
    await this.pending;
  }
  close(): void {
    this.state = 'closed';
    decoder.live--;
  }
}

function track(sampleRate: number, numberOfChannels: number, seconds: number): AacTrack {
  const packets = Math.ceil((DELAY + seconds * sampleRate) / PACKET);
  return {
    config: { codec: 'mp4a.40.2', sampleRate, numberOfChannels, description: new Uint8Array(2) },
    offsets: Float64Array.from({ length: packets }, (_, i) => 5000 + i * PACKET_STRIDE),
    sizes: new Uint32Array(packets).fill(PACKET_BYTES),
    framesPerPacket: PACKET,
    firstToDecode: (packet) => Math.max(0, packet - 1),
    firstFrame: DELAY,
    frameCount: seconds * sampleRate,
  };
}

/** A file whose packets start with a byte that says which they are. */
function file(sound: Mp4Sound) {
  const offsets = typeof sound === 'string' ? [] : Array.from(sound.offsets);
  const reads: [number, number][] = [];
  return {
    reads,
    size: 1e9,
    read: async (start: number, end: number) => {
      reads.push([start, end]);
      const bytes = new Uint8Array(end - start);
      offsets.forEach((offset, packet) => {
        if (offset >= start && offset < end) bytes[offset - start] = packet % 251;
      });
      return bytes.buffer;
    },
  };
}

function bufferOf(channels: number, length: number, sampleRate: number): AudioBuffer {
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  return {
    numberOfChannels: channels,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: (channel: number) => data[channel]!,
    copyToChannel: (from: Float32Array, channel: number, at = 0) => data[channel]!.set(from, at),
  } as unknown as AudioBuffer;
}

/** Converts a float WAV's rate by interpolating, which is exact for sound that is a ramp. */
function contextAt(sampleRate: number) {
  const converted: number[] = [];
  const ctx = {
    sampleRate,
    createBuffer: bufferOf,
    decodeAudioData: async (wav: ArrayBuffer) => {
      const header = new DataView(wav);
      const channels = header.getUint16(22, true);
      const step = header.getUint32(24, true) / sampleRate;
      const samples = new Float32Array(wav, 44);
      const frames = samples.length / channels;
      converted.push(wav.byteLength);
      const out = bufferOf(channels, Math.trunc(frames / step), sampleRate);
      for (let c = 0; c < channels; c += 1) {
        const channel = out.getChannelData(c);
        for (let n = 0; n < out.length; n += 1) {
          const at = Math.floor(n * step);
          const here = samples[at * channels + c]!;
          const next = samples[Math.min(frames - 1, at + 1) * channels + c]!;
          channel[n] = here + (next - here) * (n * step - at);
        }
      }
      return out;
    },
  } as unknown as BaseAudioContext;
  return { ctx, converted };
}

async function open(sound: Mp4Sound, contextRate = 48_000) {
  opened.sound = sound;
  const reader = file(sound);
  const { ctx, converted } = contextAt(contextRate);
  const stretches = await soundStretchesOf(ctx, reader, false);
  return { ctx, stretches: stretches as SoundStretches, reads: reader.reads, converted };
}

const always = (): boolean => true;

beforeEach(() => {
  vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
  vi.stubGlobal(
    'EncodedAudioChunk',
    class {
      constructor(init: object) {
        Object.assign(this, init);
      }
    },
  );
  Object.assign(decoder, {
    supported: true,
    outputRate: undefined,
    failAtPacket: undefined,
    live: 0,
    liveData: 0,
    mostLiveData: 0,
    mostQueued: 0,
    packets: [],
    framesPerPacket: PACKET,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(decoder.live).toBe(0);
  expect(decoder.liveData).toBe(0);
});

describe('soundStretchesOf', () => {
  it('decodes a stretch in the middle, primed by one packet, to its exact place', async () => {
    const { stretches, reads } = await open(track(48_000, 2, 720));
    const target = bufferOf(2, 5000, 48_000);
    expect(await stretches.decodeInto(target, 100, 1_000_000, 1_004_000, always)).toBe(true);
    // Frame 1,000,000 of the sound is decoded frame 1,002,112: 640 frames into packet 978.
    expect(decoder.packets).toEqual([977, 978, 979, 980, 981, 982]);
    expect(reads).toEqual([[5000 + 977 * PACKET_STRIDE, 5000 + 982 * PACKET_STRIDE + 300]]);
    const [left, right] = [target.getChannelData(0), target.getChannelData(1)];
    expect([left[99], left[100], left[4099], left[4100]]).toEqual([0, 1_002_112, 1_006_111, 0]);
    expect(right[100]).toBe(2_004_224);
    expect(left.slice(100, 4100).every((sample, n) => sample === 1_002_112 + n)).toBe(true);
  });

  it('decodes the start from the first packet, and the end to the last frame', async () => {
    const { stretches } = await open(track(48_000, 1, 10));
    expect(stretches.length).toBe(480_000);
    const target = bufferOf(1, 480_000, 48_000);
    await stretches.decodeInto(target, 0, 0, 480_000, always);
    const samples = target.getChannelData(0);
    expect(samples.every((sample, n) => sample === DELAY + n)).toBe(true);
  });

  it('holds one read and a few decoded packets beside the stretch, however long it is', async () => {
    const { stretches, reads } = await open(track(48_000, 2, 720));
    const target = bufferOf(2, 600 * 48_000, 48_000);
    await stretches.decodeInto(target, 0, 0, 600 * 48_000, always);
    expect(Math.max(...reads.map(([start, end]) => end - start))).toBeLessThanOrEqual(MEGABYTE);
    // 205 MB of file in a read each megabyte, not one for each of 28,000 packets.
    expect(reads.length).toBeLessThan(210);
    expect(decoder.mostQueued).toBeLessThanOrEqual(32);
    expect(decoder.mostLiveData).toBe(1);
  });

  it('does not read the video between packets that are far apart', async () => {
    const sound = track(48_000, 2, 60);
    const apart = Array.from(
      sound.offsets,
      (offset, i) => offset + Math.floor(i / 25) * 3 * MEGABYTE,
    );
    const { stretches, reads } = await open({ ...sound, offsets: apart });
    await stretches.decodeInto(bufferOf(2, 48_000 * 10, 48_000), 0, 0, 48_000 * 10, always);
    const bytes = reads.reduce((total, [start, end]) => total + end - start, 0);
    expect(reads).toHaveLength(19);
    expect(bytes).toBeLessThan(4 * MEGABYTE);
  });

  it('folds more than two channels to the export’s stereo', async () => {
    const { stretches } = await open(track(48_000, 6, 10));
    expect(stretches.numberOfChannels).toBe(2);
    const target = bufferOf(2, 10, 48_000);
    await stretches.decodeInto(target, 0, 0, 10, always);
    // Channel c is c + 1 times the first: L + 0.707 C + 0.707 Ls, over 2.414.
    const left = (1 + 3 * Math.SQRT1_2 + 5 * Math.SQRT1_2) / (1 + 2 * Math.SQRT1_2);
    expect(target.getChannelData(0)[0]).toBeCloseTo(DELAY * left, 2);
  });

  it('converts another sample rate in blocks that meet on the same frames', async () => {
    const { stretches, converted } = await open(track(44_100, 2, 60));
    expect(stretches.length).toBe(60 * 48_000);
    const from = 123_457;
    const target = bufferOf(2, 25 * 48_000, 48_000);
    await stretches.decodeInto(target, 0, from, from + 25 * 48_000, always);
    const samples = target.getChannelData(0);
    let worst = 0;
    samples.forEach((sample, n) => {
      worst = Math.max(worst, Math.abs(sample - (DELAY + (from + n) * (44_100 / 48_000))));
    });
    // A quarter frame: float32 holds this ramp to 0.125.
    expect(worst).toBeLessThan(0.25);
    expect(converted).toHaveLength(3);
    // Ten seconds of stereo float and its margins, not the whole stretch.
    expect(Math.max(...converted)).toBeLessThan(10.1 * 44_100 * 8);
  });

  it('stops reading when the stretch is no longer wanted', async () => {
    const { stretches, reads } = await open(track(48_000, 2, 720));
    const target = bufferOf(2, 600 * 48_000, 48_000);
    const wanted = (): boolean => reads.length < 3;
    expect(await stretches.decodeInto(target, 0, 0, 600 * 48_000, wanted)).toBe(false);
    expect(reads).toHaveLength(3);
  });

  it('fails rather than leave a hole: a decode error, or sound that is not what the index says', async () => {
    const { stretches } = await open(track(48_000, 2, 60));
    const target = bufferOf(2, 480_000, 48_000);
    decoder.failAtPacket = 200;
    await expect(stretches.decodeInto(target, 0, 0, 480_000, always)).rejects.toThrow(
      'Decoding error',
    );
    decoder.failAtPacket = undefined;
    decoder.outputRate = 96_000;
    await expect(stretches.decodeInto(target, 0, 0, 480_000, always)).rejects.toThrow('96000 Hz');
  });

  it('tells a silent file from one only decodeAudioData can decode', async () => {
    expect((await open('none')).stretches).toBe('no-sound');
    expect((await open('unsupported')).stretches).toBeUndefined();
    decoder.supported = false;
    expect((await open(track(48_000, 2, 10))).stretches).toBeUndefined();
  });
});

/** A real file's bytes, and what is read of them. */
async function openBytes(bytes: Buffer, contextRate = 48_000) {
  opened.sound = 'unsupported';
  const reads: [number, number][] = [];
  const reader = {
    size: bytes.length,
    read: async (start: number, end: number) => {
      reads.push([start, end]);
      return new Uint8Array(bytes.subarray(start, end)).buffer;
    },
  };
  const { ctx } = contextAt(contextRate);
  const stretches = (await soundStretchesOf(ctx, reader, false)) as SoundStretches;
  reads.length = 0;
  return { stretches, reads };
}

/** An uncompressed file of `frames` frames, whose samples `write` puts after its 44 bytes of header. */
function wavOf(
  { tag = 1, channels = 1, bits = 16, sampleRate = 48_000 },
  frames: number,
  write: (samples: Buffer) => void,
): Buffer {
  const frameBytes = (channels * bits) / 8;
  const file = Buffer.alloc(44 + frames * frameBytes);
  file.write('RIFF', 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(tag, 20);
  file.writeUInt16LE(channels, 22);
  file.writeUInt32LE(sampleRate, 24);
  file.writeUInt32LE(sampleRate * frameBytes, 28);
  file.writeUInt16LE(frameBytes, 32);
  file.writeUInt16LE(bits, 34);
  file.write('data', 36);
  file.writeUInt32LE(frames * frameBytes, 40);
  write(file.subarray(44));
  return file;
}

describe('soundStretchesOf an uncompressed file', () => {
  it('reads the bytes of the stretch and no others', async () => {
    const file = wavOf({ channels: 2 }, 100_000, (samples) => {
      for (let n = 0; n < 200_000; n += 1) samples.writeInt16LE(n % 30_000, n * 2);
    });
    const { stretches, reads } = await openBytes(file);
    expect([stretches.numberOfChannels, stretches.length]).toEqual([2, 100_000]);
    const target = bufferOf(2, 12, 48_000);
    expect(await stretches.decodeInto(target, 1, 50_000, 50_010, always)).toBe(true);
    // Four bytes a frame, after 44 of header.
    expect(reads).toEqual([[200_044, 200_084]]);
    // Frame 50,000 is samples 100,000 and 100,001: 10,000 and 10,001 as written.
    const [left, right] = [target.getChannelData(0), target.getChannelData(1)];
    const written = [left[0], left[1], right[1], left[10], left[11]].map((x) => x! * 32_767);
    expect(written.map((sample) => Math.round(sample * 100) / 100)).toEqual([
      0, 10_000, 10_001, 10_018, 0,
    ]);
  });

  it.each([
    [{ bits: 8 }, [0, 64, 128, 255], [-1, -0.5, 0, 1]],
    [{ bits: 16 }, [0, 0x80, 0, 0xc0, 0xff, 0x7f], [-1, -0.5, 1]],
    [{ bits: 24 }, [0, 0, 0x80, 0, 0, 0x40, 0xff, 0xff, 0xff], [-1, 0.5, -(2 ** -23)]],
    [{ bits: 32 }, [0, 0, 0, 0x80, 0xff, 0xff, 0xff, 0x7f], [-1, 1]],
    [{ bits: 32, tag: 3 }, [0, 0, 0xc0, 0x3f, 0, 0, 0, 0xbf], [1.5, -0.5]],
  ])('gives %o the values its bytes stand for', async (format, bytes, expected) => {
    const file = wavOf(format, expected.length, (samples) => samples.set(bytes));
    const { stretches } = await openBytes(file);
    const target = bufferOf(1, expected.length, 48_000);
    await stretches.decodeInto(target, 0, 0, expected.length, always);
    expect([...target.getChannelData(0)]).toEqual(expected);
  });

  it('folds more than two channels to the export’s stereo', async () => {
    const file = wavOf({ channels: 6 }, 10, (samples) => {
      for (let n = 0; n < 10; n += 1) samples.writeInt16LE(16_384, n * 12 + 4);
    });
    const { stretches } = await openBytes(file);
    expect(stretches.numberOfChannels).toBe(2);
    const target = bufferOf(2, 10, 48_000);
    await stretches.decodeInto(target, 0, 0, 10, always);
    // Half scale in the centre alone: 0.707 of it in each side, over 2.414.
    expect(target.getChannelData(0)[9]).toBeCloseTo(0.146_447, 5);
    expect(target.getChannelData(1)[9]).toBeCloseTo(0.146_447, 5);
  });

  it('reads a long stretch a megabyte at a time, until it is no longer wanted', async () => {
    const file = wavOf({ channels: 2 }, 1_000_000, () => undefined);
    const { stretches, reads } = await openBytes(file);
    const target = bufferOf(2, 1_000_000, 48_000);
    expect(await stretches.decodeInto(target, 0, 0, 1_000_000, always)).toBe(true);
    expect(reads.map(([start, end]) => end - start)).toEqual([
      1_048_576, 1_048_576, 1_048_576, 854_272,
    ]);
    reads.length = 0;
    expect(await stretches.decodeInto(target, 0, 0, 1_000_000, () => reads.length < 2)).toBe(false);
    expect(reads).toHaveLength(2);
  });

  it('fails rather than leave a hole when the file gives less than was asked', async () => {
    const file = wavOf({ channels: 2 }, 1000, () => undefined);
    opened.sound = 'unsupported';
    let short = false;
    const reader = {
      size: file.length,
      read: async (start: number, end: number) =>
        new Uint8Array(file.subarray(start, short ? end - 8 : end)).buffer,
    };
    const stretches = (await soundStretchesOf(
      contextAt(48_000).ctx,
      reader,
      false,
    )) as SoundStretches;
    short = true;
    await expect(
      stretches.decodeInto(bufferOf(2, 1000, 48_000), 0, 0, 1000, always),
    ).rejects.toThrow('3992 of 4000 bytes');
  });

  it('converts another sample rate', async () => {
    const file = wavOf({ sampleRate: 24_000 }, 24_000, (samples) => {
      for (let n = 0; n < 24_000; n += 1) samples.writeInt16LE(n, n * 2);
    });
    const { stretches } = await openBytes(file);
    expect(stretches.length).toBe(48_000);
    const target = bufferOf(1, 100, 48_000);
    await stretches.decodeInto(target, 0, 10_001, 10_101, always);
    expect(target.getChannelData(0)[0]! * 32_767).toBeCloseTo(5000.5, 2);
  });

  it('gives a converted sound its last frame, however little of the end is asked for', async () => {
    const file = wavOf({}, 288_000, (samples) => {
      for (let n = 0; n < 288_000; n += 1) samples.writeInt16LE(-16_384, n * 2);
    });
    const { stretches } = await openBytes(file, 44_100);
    expect(stretches.length).toBe(264_600);
    const target = bufferOf(1, 100, 44_100);
    await stretches.decodeInto(target, 0, 264_500, 264_600, always);
    expect([...target.getChannelData(0).subarray(97)]).toEqual([-0.5, -0.5, -0.5]);
  });
});

describe('soundStretchesOf an MP3', () => {
  const FRAME_BYTES = 417;
  const mp3 = (): Buffer => {
    const file = Buffer.alloc(10_000 * FRAME_BYTES);
    for (let at = 0; at < file.length; at += FRAME_BYTES) file.set([0xff, 0xfb, 0x90, 0x00], at);
    return file;
  };

  it('decodes a stretch from the frames that hold it and the four before', async () => {
    decoder.framesPerPacket = 1152;
    const { stretches, reads } = await openBytes(mp3(), 44_100);
    expect(stretches.length).toBe(11_520_000);
    const target = bufferOf(2, 2000, 44_100);
    expect(await stretches.decodeInto(target, 0, 5_000_000, 5_002_000, always)).toBe(true);
    // Frame 5,000,000 of the sound is 320 into packet 4340.
    expect(decoder.packets).toEqual([4336, 4337, 4338, 4339, 4340, 4341, 4342]);
    expect(reads).toEqual([[4336 * FRAME_BYTES, 4343 * FRAME_BYTES]]);
    const samples = target.getChannelData(0);
    expect(samples.every((sample, n) => sample === 5_000_000 + n)).toBe(true);
  });

  /** A file whose tag says how many frames it holds, and in how many bytes. */
  const taggedMp3 = (frames: number, holds = frames): Buffer => {
    const file = Buffer.alloc((holds + 1) * FRAME_BYTES);
    for (let at = 0; at < file.length; at += FRAME_BYTES) file.set([0xff, 0xfb, 0x90, 0x00], at);
    file.write('Info', 36, 'latin1');
    file.writeUInt32BE(3, 40);
    file.writeUInt32BE(frames, 44);
    file.writeUInt32BE(file.length, 48);
    return file;
  };
  const megabytes = (reads: readonly [number, number][]): number =>
    reads.reduce((total, [start, end]) => total + end - start, 0) / MEGABYTE;

  it('finds only the frames up to the stretch in a long file, and the rest when asked', async () => {
    decoder.framesPerPacket = 1152;
    // 26 minutes, 25 MB.
    const file = taggedMp3(60_000);
    const reads: [number, number][] = [];
    const reader = {
      size: file.length,
      read: async (start: number, end: number) => {
        reads.push([start, end]);
        return new Uint8Array(file.subarray(start, end)).buffer;
      },
    };
    opened.sound = 'unsupported';
    const { ctx } = contextAt(44_100);
    const stretches = (await soundStretchesOf(ctx, reader, false)) as SoundStretches;
    expect(stretches.length).toBe(60_000 * 1152);
    expect(megabytes(reads)).toBeLessThan(0.01);
    // Eleven seconds from the start: 422 frames, in the first megabyte.
    await stretches.decodeInto(bufferOf(2, 485_100, 44_100), 0, 0, 485_100, always);
    expect(megabytes(reads)).toBeLessThan(1.2);
    expect(Math.max(...reads.map(([, end]) => end))).toBe(FRAME_BYTES + MEGABYTE);
    // A jump ahead walks on from there, to there.
    const target = bufferOf(2, 1000, 44_100);
    await stretches.decodeInto(target, 0, 11_520_000, 11_521_000, always);
    expect(target.getChannelData(0)[999]).toBe(11_520_999);
    expect(Math.max(...reads.map(([, end]) => end))).toBeLessThan(6 * MEGABYTE);
    // Put aside between two reads, and taken up again.
    let asked = 0;
    expect(await stretches.readIndex!(() => ++asked < 4)).toBe(false);
    reads.length = 0;
    expect(await stretches.readIndex!(always)).toBe(true);
    expect(reads.at(-1)![1]).toBe(file.length);
    expect(megabytes(reads)).toBeLessThan(17);
    reads.length = 0;
    expect(await stretches.readIndex!(always)).toBe(true);
    expect(reads).toEqual([]);
  });

  it('fails when a file holds fewer frames than its tag says', async () => {
    decoder.framesPerPacket = 1152;
    const { stretches } = await openBytes(taggedMp3(5000, 4000), 44_100);
    expect(stretches.length).toBe(5_760_000);
    const target = bufferOf(2, 1000, 44_100);
    await expect(stretches.decodeInto(target, 0, 5_700_000, 5_701_000, always)).rejects.toThrow(
      '4000 of 5000 packets',
    );
  });

  it('is not indexed when the whole file is to be kept', async () => {
    opened.sound = 'unsupported';
    for (const file of [mp3(), wavOf({}, 1000, () => undefined)]) {
      const reads: [number, number][] = [];
      const reader = {
        size: file.length,
        read: async (start: number, end: number) => {
          reads.push([start, end]);
          return new Uint8Array(file.subarray(start, end)).buffer;
        },
      };
      expect(await soundStretchesOf(contextAt(48_000).ctx, reader, true)).toBe('whole');
      expect(reads).toEqual([]);
    }
    // Footage is decoded in stretches all the same.
    opened.sound = track(48_000, 2, 10);
    const footage = await soundStretchesOf(contextAt(48_000).ctx, file(track(48_000, 2, 10)), true);
    expect(footage).toMatchObject({ length: 480_000 });
  });

  it('leaves it to decodeAudioData where the browser has no decoder for it', async () => {
    decoder.supported = false;
    expect((await openBytes(mp3())).stretches).toBeUndefined();
    vi.stubGlobal('AudioDecoder', undefined);
    expect((await openBytes(mp3())).stretches).toBeUndefined();
    // An uncompressed file needs none.
    expect((await openBytes(wavOf({}, 100, () => undefined))).stretches?.length).toBe(100);
  });
});

describe('UnfinishedStretch', () => {
  /** The stretch decoded a piece at a time, and the packets each piece decoded. */
  async function pieceByPiece(sampleRate: number, startSec: number, endSec: number) {
    const { ctx, stretches } = await open(track(sampleRate, 2, 60));
    const stretch = UnfinishedStretch.begin(ctx, stretches, { startSec, endSec })!;
    const packets: number[][] = [];
    while (!stretch.complete) {
      decoder.packets.length = 0;
      await stretch.decodePiece(always);
      packets.push([...decoder.packets]);
    }
    const piece = stretch.finished();
    const inOneGo = bufferOf(2, piece.buffer.length, 48_000);
    const from = Math.round(startSec * 48_000);
    await stretches.decodeInto(inOneGo, 0, from, from + inOneGo.length, always);
    return { piece, packets, inOneGo };
  }

  it('gives the samples of the stretch decoded in one go, and primes each piece', async () => {
    const { piece, packets, inOneGo } = await pieceByPiece(48_000, 1.5, 31.5);
    expect([piece.startSec, piece.endSec, piece.buffer.length]).toEqual([1.5, 31.5, 1_440_000]);
    // The first piece ends at frame 648,000 of the sound: decoded frame 650,112, in packet 634.
    expect(packets.map((run) => [run[0], run.at(-1)])).toEqual([
      [71, 634],
      [633, 1197],
      [1196, 1478],
    ]);
    const samples = piece.buffer.getChannelData(0);
    // Either side of the first join, 12 s in, and of the second.
    expect([...samples.subarray(575_999, 576_001)]).toEqual([650_111, 650_112]);
    expect([...samples.subarray(1_151_999, 1_152_001)]).toEqual([1_226_111, 1_226_112]);
    for (const channel of [0, 1]) {
      const expected = inOneGo.getChannelData(channel);
      expect(
        piece.buffer.getChannelData(channel).every((sample, n) => sample === expected[n]),
      ).toBe(true);
    }
  });

  it('joins pieces of another sample rate on the same frames', async () => {
    const { piece, inOneGo } = await pieceByPiece(44_100, 1.5, 31.5);
    const expected = inOneGo.getChannelData(0);
    const samples = piece.buffer.getChannelData(0);
    let worst = 0;
    samples.forEach((sample, n) => {
      worst = Math.max(worst, Math.abs(sample - expected[n]!));
    });
    // A quarter frame, as for the blocks of one decode: float32 holds this ramp to 0.125.
    expect(worst).toBeLessThan(0.25);
  });

  it('copies what is decoded already, keeps it when a piece is abandoned, and gives copies', async () => {
    const { ctx, stretches } = await open(track(48_000, 2, 60));
    const begin = (startSec: number, endSec: number) =>
      UnfinishedStretch.begin(ctx, stretches, { startSec, endSec })!;
    const lead = begin(5, 8);
    await lead.decodePiece(always);
    const stretch = begin(0, 30);
    for (const part of lead.decoded()) stretch.take(part);
    decoder.packets.length = 0;
    // Up to the copied part only, not through it.
    await stretch.decodePiece(always);
    expect(decoder.packets.at(-1)).toBe(236);
    expect(await stretch.decodePiece(() => false)).toBe(false);
    expect(stretch.decoded().map(({ from, to }) => [from, to])).toEqual([[0, 384_000]]);
    const [kept] = stretch.decodedWithin([{ startSec: 4, endSec: 20 }]);
    expect([kept!.startSec, kept!.endSec]).toEqual([4, 8]);
    const samples = kept!.buffer.getChannelData(0);
    expect(samples.every((sample, n) => sample === DELAY + 192_000 + n)).toBe(true);
  });
});
