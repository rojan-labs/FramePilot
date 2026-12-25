/** Where a WAV file's header says its samples are, over the header variants files really have. */
import { describe, expect, it } from 'vitest';
import { readWavSound } from './wav-track.js';

const chunk = (id: string, body: Buffer, statedSize = body.length): Buffer => {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(statedSize);
  return Buffer.concat([Buffer.from(id, 'latin1'), size, body]);
};

function format(tag: number, channels: number, sampleRate: number, bits: number): Buffer {
  const body = Buffer.alloc(16);
  const frameBytes = channels * Math.ceil(bits / 8);
  body.writeUInt16LE(tag, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(sampleRate, 4);
  body.writeUInt32LE(sampleRate * frameBytes, 8);
  body.writeUInt16LE(frameBytes, 12);
  body.writeUInt16LE(bits, 14);
  return body;
}

/** `WAVE_FORMAT_EXTENSIBLE`: the format's tag is the start of a GUID. */
function extensible(guid: string, bits: number, validBits: number): Buffer {
  const extension = Buffer.alloc(8);
  extension.writeUInt16LE(22, 0);
  extension.writeUInt16LE(validBits, 2);
  return Buffer.concat([format(0xfffe, 2, 48_000, bits), extension, Buffer.from(guid, 'hex')]);
}
const PCM_GUID = '0100000000001000800000aa00389b71';
const FLOAT_GUID = '0300000000001000800000aa00389b71';
const AMBISONIC_GUID = '010000002107d3118644c8c1ca000000';

const wav = (...chunks: Buffer[]): Buffer => {
  const body = Buffer.concat([Buffer.from('WAVE'), ...chunks]);
  return chunk('RIFF', body);
};

function readerOf(file: Buffer) {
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
const soundOf = (file: Buffer) => readWavSound(readerOf(file));

describe('readWavSound', () => {
  it('reads an ordinary file', async () => {
    const file = wav(chunk('fmt ', format(1, 2, 44_100, 16)), chunk('data', Buffer.alloc(400)));
    expect(await soundOf(file)).toEqual({
      encoding: 's16',
      sampleRate: 44_100,
      numberOfChannels: 2,
      dataOffset: 44,
      frameCount: 100,
    });
  });

  it('steps over chunks before the samples, and the byte that pads an odd one', async () => {
    const file = wav(
      chunk('JUNK', Buffer.alloc(28)),
      chunk('fmt ', format(1, 1, 48_000, 16)),
      Buffer.concat([chunk('LIST', Buffer.alloc(7)), Buffer.alloc(1)]),
      chunk('data', Buffer.alloc(20)),
      chunk('id3 ', Buffer.alloc(3)),
    );
    // 12 of RIFF header, 36 of JUNK, 24 of format, 16 of LIST with its padding, 8 of data header.
    expect(await soundOf(file)).toMatchObject({ dataOffset: 96, frameCount: 10 });
  });

  it('reads no sound while finding it', async () => {
    const file = wav(
      chunk('fmt ', format(1, 2, 48_000, 16)),
      chunk('data', Buffer.alloc(4_000_000)),
      chunk('LIST', Buffer.alloc(100)),
    );
    const reader = readerOf(file);
    await readWavSound(reader);
    expect(reader.reads.reduce((total, [start, end]) => total + end - start, 0)).toBeLessThan(300);
  });

  it.each([
    [1, 8, 'u8', 24],
    [1, 16, 's16', 12],
    [1, 24, 's24', 8],
    [1, 32, 's32', 6],
    [3, 32, 'f32', 6],
  ])('knows format %i of %i bits as %s', async (tag, bits, encoding, frameCount) => {
    const file = wav(chunk('fmt ', format(tag, 6, 48_000, bits)), chunk('data', Buffer.alloc(144)));
    expect(await soundOf(file)).toMatchObject({
      encoding,
      numberOfChannels: 6,
      frameCount,
    });
  });

  it('reads the extensible form of the same formats', async () => {
    const data = chunk('data', Buffer.alloc(240));
    expect(await soundOf(wav(chunk('fmt ', extensible(PCM_GUID, 24, 24)), data))).toMatchObject({
      encoding: 's24',
      dataOffset: 68,
      frameCount: 40,
    });
    expect(await soundOf(wav(chunk('fmt ', extensible(FLOAT_GUID, 32, 32)), data))).toMatchObject({
      encoding: 'f32',
    });
  });

  it('leaves the rest to decodeAudioData', async () => {
    const pcm = chunk('fmt ', format(1, 2, 48_000, 16));
    const data = chunk('data', Buffer.alloc(400));
    const cases: Record<string, Buffer> = {
      'not a WAV': Buffer.from('OggS'.padEnd(200, '\0')),
      empty: Buffer.alloc(0),
      ADPCM: wav(chunk('fmt ', format(2, 2, 48_000, 4)), data),
      '64-bit float': wav(chunk('fmt ', format(3, 2, 48_000, 64)), data),
      'an extensible format of another kind': wav(
        chunk('fmt ', extensible(AMBISONIC_GUID, 16, 16)),
        data,
      ),
      'fewer bits than their bytes': wav(chunk('fmt ', extensible(PCM_GUID, 32, 24)), data),
      'more channels than the mix folds': wav(chunk('fmt ', format(1, 10, 48_000, 16)), data),
      'a size never filled in': wav(pcm, chunk('data', Buffer.alloc(400), 0)),
      'a size for a stream': wav(pcm, chunk('data', Buffer.alloc(400), 0xffff_ffff)),
      'cut short': wav(pcm, chunk('data', Buffer.alloc(400), 800)),
      'part of a frame at the end': wav(pcm, chunk('data', Buffer.alloc(402))),
      'samples before the format': wav(data, pcm),
      'samples in two chunks': wav(pcm, data, data),
      'no samples': wav(pcm),
    };
    for (const [name, file] of Object.entries(cases)) {
      expect(await soundOf(file), name).toBeUndefined();
    }
  });

  it('gives up on a file that is chunks without end', async () => {
    const reader = readerOf(
      wav(
        chunk('fmt ', format(1, 2, 48_000, 16)),
        chunk('data', Buffer.alloc(400)),
        Buffer.alloc(80_000),
      ),
    );
    expect(await readWavSound(reader)).toBeUndefined();
    expect(reader.reads.length).toBeLessThan(100);
  });
});
