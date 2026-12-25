/**
 * Where an MP3's frames are and which of their sound is heard, over synthetic frame headers.
 * `audio-stretch-decode.spec.ts` holds the timing to `decodeAudioData` on real files.
 */
import { describe, expect, it } from 'vitest';
import { readMp3Sound } from './mp3-track.js';

/** A frame of `size` bytes that starts with `header`. */
const frame = (header: readonly number[], size: number): Buffer => {
  const bytes = Buffer.alloc(size);
  bytes.set(header);
  return bytes;
};
/** MPEG-1 at 44.1 kHz stereo: 128 kb/s without and with the padding byte, 64 and 320 kb/s. */
const F128 = frame([0xff, 0xfb, 0x90, 0x00], 417);
const F128_PADDED = frame([0xff, 0xfb, 0x92, 0x00], 418);
const F64 = frame([0xff, 0xfb, 0x50, 0x00], 208);
const F320 = frame([0xff, 0xfb, 0xe0, 0x00], 1044);
/** MPEG-2 at 22.05 kHz mono, 64 kb/s, and MPEG-2.5 at 11.025 kHz mono, 32 kb/s. */
const LSF = frame([0xff, 0xf3, 0x80, 0xc0], 208);
const LSF_LOW = frame([0xff, 0xe3, 0x40, 0xc0], 208);

/** An MPEG-1 stereo frame holding a tag instead of sound. */
function tagFrame({
  name = 'Info',
  frames = 0,
  bytes = 0,
  encoder = '',
  delay = 0,
  padding = 0,
}): Buffer {
  const frame = Buffer.from(F128);
  frame.write(name, 36, 'latin1');
  frame.writeUInt32BE(3, 40);
  frame.writeUInt32BE(frames, 44);
  frame.writeUInt32BE(bytes, 48);
  frame.write(encoder, 52, 'latin1');
  frame.writeUIntBE(delay * 4096 + padding, 73, 3);
  return frame;
}

/** An ID3v2 tag; its size is written seven bits to a byte. */
function id3v2(body: Buffer): Buffer {
  const head = Buffer.from('ID3\x04\0\0\0\0\0\0', 'latin1');
  for (let i = 0; i < 4; i += 1) head[9 - i] = (body.length >> (7 * i)) & 0x7f;
  return Buffer.concat([head, body]);
}
const ID3V2 = id3v2(Buffer.alloc(200));
const ID3V1 = Buffer.concat([Buffer.from('TAG'), Buffer.alloc(125)]);
function ape(body: Buffer): Buffer {
  const head = Buffer.alloc(32);
  head.write('APETAGEX', 0, 'latin1');
  head.writeUInt32LE(body.length, 12);
  return Buffer.concat([head, body]);
}
const APE = ape(Buffer.alloc(90));

function readerOf(...parts: Buffer[]) {
  const file = Buffer.concat(parts);
  const reads: [number, number][] = [];
  return {
    reads,
    size: file.length,
    read: async (start: number, end: number) => {
      reads.push([start, end]);
      return new Uint8Array(file.subarray(start, end)).buffer;
    },
  };
}
const soundOf = (...parts: Buffer[]) => readMp3Sound(readerOf(...parts));
const always = (): boolean => true;
const times = (count: number, bytes: Buffer): Buffer[] =>
  Array.from({ length: count }, () => bytes);

describe('readMp3Sound', () => {
  it('finds frames of differing sizes past an ID3v2 tag', async () => {
    const track = (await soundOf(ID3V2, F128, F128_PADDED, F64, F320, F128))!;
    expect(track.config).toEqual({ codec: 'mp3', sampleRate: 44_100, numberOfChannels: 2 });
    expect(Array.from(track.offsets)).toEqual([210, 627, 1045, 1253, 2297]);
    expect(Array.from(track.sizes)).toEqual([417, 418, 208, 1044, 417]);
    // Without a tag that says otherwise, everything the frames decode to is the file's sound.
    expect(track).toMatchObject({ framesPerPacket: 1152, firstFrame: 0, frameCount: 5 * 1152 });
  });

  it('counts 576 samples a frame for the lower sample rates', async () => {
    expect(await soundOf(LSF, LSF, LSF)).toMatchObject({
      config: { sampleRate: 22_050, numberOfChannels: 1 },
      framesPerPacket: 576,
      frameCount: 1728,
    });
    expect(await soundOf(LSF_LOW, LSF_LOW)).toMatchObject({
      config: { sampleRate: 11_025 },
      frameCount: 1152,
    });
  });

  it('drops what the encoder says it added, and the decoder’s own delay', async () => {
    const tag = { frames: 10, encoder: 'LAME3.100', delay: 576, padding: 1000 };
    const track = (await soundOf(tagFrame(tag), ...times(10, F128)))!;
    // The frame with the tag is not sound. 576 + 529 at the start; 1000 - 529 at the end.
    expect(track.offsets).toHaveLength(10);
    expect(track.offsets[0]).toBe(417);
    expect(track).toMatchObject({ firstFrame: 1105, frameCount: 11_520 - 1105 - 471 });
    // Less padding than the decoder's delay: there is nothing past the end to drop.
    expect(
      await soundOf(tagFrame({ ...tag, encoder: 'Lavc61.3', padding: 100 }), ...times(10, F128)),
    ).toMatchObject({ firstFrame: 1105, frameCount: 11_520 - 1105 });
  });

  it('keeps all the sound under a tag that does not say what was added', async () => {
    expect(await soundOf(tagFrame({ name: 'Xing', frames: 10 }), ...times(10, F128))).toMatchObject(
      { firstFrame: 0, frameCount: 11_520 },
    );
  });

  it('starts at the frames a frame may borrow its data from', async () => {
    const startFor = async (packet: number, ...frames: Buffer[]) =>
      (await soundOf(...frames))!.firstToDecode(packet);
    // 417 bytes hold 379 of sound data at least: 511 back is two frames, before two decoded whole.
    expect(await startFor(10, ...times(20, F128))).toBe(6);
    // 208 bytes hold 170, so those that are small count for less.
    expect(await startFor(10, ...times(20, F64))).toBe(4);
    expect(await startFor(10, ...times(6, F128), F64, F64, ...times(5, F128))).toBe(5);
    // The lower rates reach back 255 bytes, less than two frames of 193.
    expect(await startFor(10, ...times(20, LSF))).toBe(6);
    expect(await startFor(3, ...times(20, F128))).toBe(0);
  });

  it('takes the length from a tag that accounts for the whole file, and finds frames as asked', async () => {
    const long = { frames: 6000, encoder: 'LAME3.100', delay: 576, padding: 1000 };
    const bytes = 6001 * 417;
    for (const end of [[], [ID3V1], [APE, ID3V1]]) {
      const reader = readerOf(tagFrame({ ...long, bytes }), ...times(6000, F128), ...end);
      const track = (await readMp3Sound(reader))!;
      expect(track).toMatchObject({ firstFrame: 1105, frameCount: 6000 * 1152 - 1105 - 471 });
      expect(reader.reads.reduce((total, [from, to]) => total + to - from, 0)).toBeLessThan(3000);
      expect(await track.locate!(100, always)).toBe(true);
      // Those that start in its first megabyte.
      expect(track.offsets).toHaveLength(2515);
      expect(await track.locate!(6000, always)).toBe(true);
      expect([track.offsets.length, track.offsets[5999]]).toEqual([6000, 6000 * 417]);
    }
  });

  it('fails on reaching the end of a file with other than the frames its tag says', async () => {
    for (const [says, holds] of [
      [6000, 5000],
      [5000, 6000],
    ] as const) {
      const tag = tagFrame({ frames: says, bytes: (holds + 1) * 417 });
      const track = (await soundOf(tag, ...times(holds, F128)))!;
      expect(await track.locate!(4000, always)).toBe(true);
      await expect(track.locate!(says, always)).rejects.toThrow(`of ${says} packets`);
    }
  });

  it('counts the frames when the tag does not account for the file', async () => {
    const tag = { frames: 4, encoder: 'LAME3.100', delay: 576 };
    const cutShort = (await soundOf(tagFrame({ ...tag, bytes: 5 * 417 }), ...times(3, F128)))!;
    expect(cutShort.offsets).toHaveLength(3);
    expect(cutShort.frameCount).toBe(3 * 1152 - 1105);
    const joined = [tagFrame({ ...tag, bytes: 5 * 417 }), ...times(4, F128)];
    expect(await soundOf(...joined, ...joined)).toBeUndefined();
  });

  it('knows the tags at the end, and a last frame cut short, from damage', async () => {
    const two = { frameCount: 2304 };
    expect(await soundOf(F128, F128, ID3V1)).toMatchObject(two);
    expect(await soundOf(F128, F128, APE)).toMatchObject(two);
    expect(await soundOf(F128, F128, APE, ID3V1)).toMatchObject(two);
    expect(await soundOf(F128, F128, F128.subarray(0, 300))).toMatchObject(two);
    expect(await soundOf(F128, F128, Buffer.alloc(300, 'x'), F128)).toBeUndefined();
  });

  it('reads the file a block at a time, and only its start when it is not an MP3', async () => {
    const reader = readerOf(...times(6000, F128));
    const track = (await readMp3Sound(reader))!;
    expect(track.sizes).toHaveLength(6000);
    expect(track.offsets[5999]).toBe(5999 * 417);
    expect(Math.max(...reader.reads.map(([start, end]) => end - start))).toBeLessThanOrEqual(
      1024 * 1024,
    );
    const ogg = readerOf(Buffer.from('OggS'), Buffer.alloc(5_000_000));
    expect(await readMp3Sound(ogg)).toBeUndefined();
    expect(ogg.reads).toEqual([[0, 10]]);
  });

  it('leaves the rest to decodeAudioData', async () => {
    const cases: Record<string, Buffer[]> = {
      empty: [],
      'a tag and nothing else': [ID3V2],
      'Layer II': times(3, frame([0xff, 0xfd, 0x90, 0x00], 417)),
      'free format': times(3, frame([0xff, 0xfb, 0x00, 0x00], 417)),
      'a change of sample rate': [F128, frame([0xff, 0xfb, 0x94, 0x00], 384)],
      'a change from stereo to mono': [F128, frame([0xff, 0xfb, 0x90, 0xc0], 417)],
      'a VBRI tag': [tagFrame({ name: 'VBRI' }), F128, F128],
      // `decodeAudioData` takes such bytes, of a picture in the tag, for sound.
      'an APE tag with what looks like a frame': [
        F128,
        F128,
        ape(Buffer.concat([Buffer.alloc(33), F128.subarray(0, 40)])),
      ],
      // Which `decodeAudioData` follows, in 8-bit text or 16.
      'padding stated as iTunes does': [
        id3v2(Buffer.concat([Buffer.alloc(1_500_000), Buffer.from('iTunSMPB\0 00000210')])),
        ...times(3, F128),
      ],
      'the same in 16-bit text': [id3v2(Buffer.from('iTunSMPB', 'utf16le')), ...times(3, F128)],
      'more frames than the tag says': [
        tagFrame({ frames: 2, encoder: 'LAME3.100', delay: 576 }),
        ...times(4, F128),
      ],
      'nothing left once the padding is dropped': [
        tagFrame({ frames: 1, encoder: 'LAME3.100', delay: 1000, padding: 600 }),
        F128,
      ],
    };
    for (const [name, parts] of Object.entries(cases)) {
      expect(await soundOf(...parts), name).toBeUndefined();
    }
  });
});
