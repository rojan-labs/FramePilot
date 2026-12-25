/**
 * The samples of a WAV file: where they are and how they are written, so that any stretch of them
 * can be read without a decoder.
 *
 * Only plain integer and float samples in a file whose sizes add up. Compressed formats, and files
 * a recorder never finished, are left to `decodeAudioData`.
 */
import type { ByteRangeReader } from './mp4-demuxer.js';

/** Unsigned, signed or float, and the bits of a sample; all little-endian. */
export type PcmEncoding = 'u8' | 's16' | 's24' | 's32' | 'f32';

export interface WavTrack {
  readonly encoding: PcmEncoding;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  /** Byte offset of the first frame in the file. */
  readonly dataOffset: number;
  readonly frameCount: number;
}

/** Bytes a sample takes. */
export const SAMPLE_BYTES: Readonly<Record<PcmEncoding, number>> = {
  u8: 1,
  s16: 2,
  s24: 3,
  s32: 4,
  f32: 4,
};

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;
/** What follows the format's tag in the GUID an extensible file names it by. */
const SUBFORMAT_GUID_TAIL = '000000001000800000aa00389b71';

const RIFF_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const FORMAT_BYTES = 16;
/** The longest `fmt ` chunk, of an extensible file. */
const EXTENSIBLE_FORMAT_BYTES = 40;
/** Chunks looked at before giving up: production files have about ten. */
const MAX_CHUNKS = 64;
/** The most the export's stereo fold is defined for. */
const MAX_CHANNELS = 8;

/**
 * Find a WAV file's samples from its chunk headers; no sound is read.
 *
 * @returns Nothing when the file is not a WAV, or not one that can be read in part.
 * @throws Error when the file cannot be read.
 */
export async function readWavSound(reader: ByteRangeReader): Promise<WavTrack | undefined> {
  const riff = await bytesAt(reader, 0, RIFF_HEADER_BYTES);
  if (textAt(riff, 0) !== 'RIFF' || textAt(riff, 8) !== 'WAVE') return undefined;
  let format: SampleFormat | undefined;
  let track: WavTrack | undefined;
  let offset = RIFF_HEADER_BYTES;
  for (let chunks = 0; offset + CHUNK_HEADER_BYTES <= reader.size; chunks += 1) {
    if (chunks === MAX_CHUNKS) return undefined;
    const chunk = await bytesAt(reader, offset, CHUNK_HEADER_BYTES + EXTENSIBLE_FORMAT_BYTES);
    const id = textAt(chunk, 0);
    const size = chunk.getUint32(4, true);
    const bodyOffset = offset + CHUNK_HEADER_BYTES;
    if (id === 'fmt ') {
      if (size < FORMAT_BYTES || chunk.byteLength < CHUNK_HEADER_BYTES + FORMAT_BYTES) {
        return undefined;
      }
      format = sampleFormatOf(new DataView(chunk.buffer, CHUNK_HEADER_BYTES), size);
      if (!format) return undefined;
    } else if (id === 'data') {
      if (!format || track) return undefined;
      const frameBytes = format.numberOfChannels * SAMPLE_BYTES[format.encoding];
      const whole = size > 0 && size % frameBytes === 0 && bodyOffset + size <= reader.size;
      if (!whole) return undefined;
      track = { ...format, dataOffset: bodyOffset, frameCount: size / frameBytes };
    }
    // A chunk of odd length is followed by a byte that is not counted in it.
    offset = bodyOffset + size + (size % 2);
  }
  return track;
}

type SampleFormat = Pick<WavTrack, 'encoding' | 'sampleRate' | 'numberOfChannels'>;

/** What a `fmt ` chunk of `size` bytes says, or nothing when it is not plain samples. */
function sampleFormatOf(body: DataView, size: number): SampleFormat | undefined {
  const numberOfChannels = body.getUint16(2, true);
  const sampleRate = body.getUint32(4, true);
  const frameBytes = body.getUint16(12, true);
  const bits = body.getUint16(14, true);
  let tag = body.getUint16(0, true);
  if (tag === FORMAT_EXTENSIBLE) {
    if (size < EXTENSIBLE_FORMAT_BYTES || body.byteLength < EXTENSIBLE_FORMAT_BYTES) {
      return undefined;
    }
    const validBits = body.getUint16(18, true);
    const guidTail = Array.from({ length: 14 }, (_, i) =>
      body
        .getUint8(26 + i)
        .toString(16)
        .padStart(2, '0'),
    ).join('');
    if (validBits !== bits || guidTail !== SUBFORMAT_GUID_TAIL) return undefined;
    tag = body.getUint16(24, true);
  }
  const encoding = encodingOf(tag, bits);
  if (!encoding || sampleRate === 0 || numberOfChannels === 0) return undefined;
  if (numberOfChannels > MAX_CHANNELS) return undefined;
  if (frameBytes !== numberOfChannels * SAMPLE_BYTES[encoding]) return undefined;
  return { encoding, sampleRate, numberOfChannels };
}

function encodingOf(tag: number, bits: number): PcmEncoding | undefined {
  if (tag === FORMAT_FLOAT) return bits === 32 ? 'f32' : undefined;
  if (tag !== FORMAT_PCM) return undefined;
  if (bits === 8) return 'u8';
  return bits === 16 || bits === 24 || bits === 32 ? `s${bits}` : undefined;
}

async function bytesAt(reader: ByteRangeReader, offset: number, length: number): Promise<DataView> {
  const end = Math.min(reader.size, offset + length);
  return new DataView(end > offset ? await reader.read(offset, end) : new ArrayBuffer(0));
}

/** The four-character code at `offset`; shorter past the end. */
function textAt(view: DataView, offset: number): string {
  const length = Math.max(0, Math.min(4, view.byteLength - offset));
  return length === 0
    ? ''
    : new TextDecoder('latin1').decode(new Uint8Array(view.buffer, offset, length));
}
