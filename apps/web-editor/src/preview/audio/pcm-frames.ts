/** Reading part of an uncompressed file's sound: its bytes are its samples. */
import { MAX_READ_BYTES } from '../demux/http-range-reader.js';
import type { ByteRangeReader } from '../demux/mp4-demuxer.js';
import { SAMPLE_BYTES, type PcmEncoding, type WavTrack } from '../demux/wav-track.js';
import { exportStereoWeights, mixToStereo } from './clip-audio.js';

/**
 * Read frames `[from, to)` of the track's sound, at its own rate, into `target` from `at` on,
 * folded to the export's stereo when it has more channels.
 *
 * @param wanted - Asked before each read; `false` abandons the rest.
 * @returns Whether it was all read, not abandoned.
 * @throws Error when the file cannot be read.
 */
export async function readPcmFrames(
  reader: ByteRangeReader,
  track: WavTrack,
  from: number,
  to: number,
  target: readonly Float32Array<ArrayBuffer>[],
  at: number,
  wanted: () => boolean,
): Promise<boolean> {
  const { encoding, numberOfChannels, dataOffset } = track;
  const frameBytes = numberOfChannels * SAMPLE_BYTES[encoding];
  const framesPerRead = Math.floor(MAX_READ_BYTES / frameBytes);
  const weights = numberOfChannels > target.length ? exportStereoWeights(numberOfChannels) : null;
  for (let start = from; start < to; start += framesPerRead) {
    if (!wanted()) return false;
    const frames = Math.min(framesPerRead, to - start);
    const offset = dataOffset + start * frameBytes;
    const bytes = await reader.read(offset, offset + frames * frameBytes);
    if (bytes.byteLength !== frames * frameBytes) {
      throw new Error(`Read ${bytes.byteLength} of ${frames * frameBytes} bytes of sound.`);
    }
    const into = at + start - from;
    if (weights) {
      const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(frames));
      writeChannels(bytes, encoding, channels, 0);
      mixToStereo(weights, channels, frames, target, into);
    } else {
      writeChannels(bytes, encoding, target, into);
    }
  }
  return true;
}

/** Write interleaved samples into one array for each channel, from frame `at` on, as -1 to 1. */
function writeChannels(
  bytes: ArrayBuffer,
  encoding: PcmEncoding,
  channels: readonly Float32Array[],
  at: number,
): void {
  const { samples, zero, lowest, highest } = samplesOf(bytes, encoding);
  const frames = samples.length / channels.length;
  channels.forEach((channel, c) => {
    for (let n = 0; n < frames; n += 1) {
      const sample = samples[n * channels.length + c]! - zero;
      channel[at + n] = sample < 0 ? sample / lowest : sample / highest;
    }
  });
}

interface WrittenSamples {
  readonly samples: ArrayLike<number>;
  /** The value that is silence. */
  readonly zero: number;
  /** How far below it -1 is, and how far above it 1. */
  readonly lowest: number;
  readonly highest: number;
}

/**
 * The samples as written, and their scale: that of `decodeAudioData`, by which the highest value
 * is 1, though it is one step nearer to silence than the lowest.
 */
function samplesOf(bytes: ArrayBuffer, encoding: PcmEncoding): WrittenSamples {
  // Every platform the app runs on is little-endian, as the file is.
  switch (encoding) {
    case 'u8':
      return { samples: new Uint8Array(bytes), zero: 128, ...signedScale(8) };
    case 's16':
      return { samples: new Int16Array(bytes), zero: 0, ...signedScale(16) };
    case 's24':
      return { samples: int24s(new Uint8Array(bytes)), zero: 0, ...signedScale(32) };
    case 's32':
      return { samples: new Int32Array(bytes), zero: 0, ...signedScale(32) };
    case 'f32':
      return { samples: new Float32Array(bytes), zero: 0, lowest: 1, highest: 1 };
  }
}

const signedScale = (bits: number): Pick<WrittenSamples, 'lowest' | 'highest'> => ({
  lowest: 2 ** (bits - 1),
  highest: 2 ** (bits - 1) - 1,
});

/** 24-bit samples as the top of 32 bits, which is how the browser scales them too. */
function int24s(bytes: Uint8Array): Int32Array {
  const samples = new Int32Array(bytes.length / SAMPLE_BYTES.s24);
  for (let n = 0; n < samples.length; n += 1) {
    const at = n * SAMPLE_BYTES.s24;
    samples[n] = (bytes[at]! << 8) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 24);
  }
  return samples;
}
