/**
 * The frames of an MP3, for decoding part of it: an MP3 has no index, so its frame headers are
 * walked once, from the first to the last.
 *
 * The sound is timed as `decodeAudioData` times it (`audio-stretch-decode.spec.ts`): the frame an
 * encoder writes its tag in is not sound; what the tag says was added is dropped, with the
 * decoder's own delay; without such a tag nothing is dropped. A file with anything unexpected
 * between its frames is left to `decodeAudioData`, which has its own way past it.
 */
import { MAX_READ_BYTES } from './http-range-reader.js';
import type { ByteRangeReader } from './mp4-demuxer.js';
import type { PacketTrack } from './packet-track.js';

const HEADER_BYTES = 4;
const CRC_BYTES = 2;
const LAYER_III = 1;
/** Versions as the header numbers them; 1 is reserved. */
const MPEG_1 = 3;
const MPEG_2 = 2;
const MPEG_VERSION_RESERVED = 1;
const SINGLE_CHANNEL = 3;
/** Kilobits a second by the header's index. 0 is a free format, 15 is not allowed. */
const MPEG_1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG_2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
/** MPEG-1's sample rates; MPEG-2 has half of each, MPEG-2.5 a quarter. */
const MPEG_1_SAMPLE_RATES = [44_100, 48_000, 32_000];

/** How far back a frame's data may start, in the sound data of the frames before it. */
const MPEG_1_RESERVOIR_BYTES = 511;
const MPEG_2_RESERVOIR_BYTES = 255;
/**
 * Frames before a stretch that must be decoded in full. A block's sound overlaps the one before it,
 * and the filter that follows remembers most of a block, itself overlapped with the one before
 * that; the lower sample rates have one block in a frame.
 */
const OVERLAPPING_FRAMES = 2;
/** What the decoder itself delays the sound by, on top of the encoder. */
const DECODER_DELAY = 529;

interface FrameHeader {
  readonly version: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  /** Bytes of the whole frame. */
  readonly size: number;
  /** Bytes before its sound data: the header, a checksum, and how the data is laid out. */
  readonly dataOffset: number;
}

/** The frame header at `at`, or nothing when there is none that can be followed. */
function frameHeaderAt(bytes: Uint8Array, at: number): FrameHeader | undefined {
  if (at + HEADER_BYTES > bytes.length) return undefined;
  const [sync, kind, rates, mode] = bytes.subarray(at, at + HEADER_BYTES) as unknown as [
    number,
    number,
    number,
    number,
  ];
  if (sync !== 0xff || kind >> 5 !== 0b111) return undefined;
  const version = (kind >> 3) & 0b11;
  if (version === MPEG_VERSION_RESERVED || ((kind >> 1) & 0b11) !== LAYER_III) return undefined;
  const isMpeg1 = version === MPEG_1;
  const bitrate = (isMpeg1 ? MPEG_1_BITRATES : MPEG_2_BITRATES)[rates >> 4];
  const mpeg1SampleRate = MPEG_1_SAMPLE_RATES[(rates >> 2) & 0b11];
  if (!bitrate || !mpeg1SampleRate) return undefined;
  const sampleRate = mpeg1SampleRate / (isMpeg1 ? 1 : version === MPEG_2 ? 2 : 4);
  const numberOfChannels = mode >> 6 === SINGLE_CHANNEL ? 1 : 2;
  const padding = (rates >> 1) & 1;
  const checksum = (kind & 1) === 0 ? CRC_BYTES : 0;
  return {
    version,
    sampleRate,
    numberOfChannels,
    size: Math.floor(((framesPerPacketOf(version) / 8) * bitrate * 1000) / sampleRate) + padding,
    dataOffset: HEADER_BYTES + checksum + sideInfoBytes(version, numberOfChannels),
  };
}

const framesPerPacketOf = (version: number): number => (version === MPEG_1 ? 1152 : 576);

function sideInfoBytes(version: number, numberOfChannels: number): number {
  if (version === MPEG_1) return numberOfChannels === 1 ? 17 : 32;
  return numberOfChannels === 1 ? 9 : 17;
}

/**
 * List an MP3's frames. The whole file passes through, {@link MAX_READ_BYTES} at a time.
 *
 * @returns Nothing when the file is not an MP3, or not one timed here as `decodeAudioData` does.
 * @throws Error when the file cannot be read.
 */
export async function readMp3Sound(reader: ByteRangeReader): Promise<PacketTrack | undefined> {
  const start = await firstFrameOffset(reader);
  if (start === undefined) return undefined;
  const offsets: number[] = [];
  const sizes: number[] = [];
  let first: FrameHeader | undefined;
  let tag: EncoderTag | undefined;
  let leastData = Infinity;
  let offset = start;
  while (offset < reader.size) {
    const block = new Uint8Array(
      await reader.read(offset, Math.min(reader.size, offset + MAX_READ_BYTES)),
    );
    const blockOffset = offset;
    let header = frameHeaderAt(block, 0);
    if (!header || offset + header.size > reader.size) break;
    while (header && offset + header.size <= reader.size) {
      const at = offset - blockOffset;
      if (!first) {
        // The first block holds the first frame whole: it is the largest read, or all there is.
        const found = encoderTagOf(block.subarray(0, header.size), header);
        if (found === 'unsupported') return undefined;
        tag = found;
      } else if (!isSameStream(header, first)) return undefined;
      if (first || !tag) {
        offsets.push(offset);
        sizes.push(header.size);
        leastData = Math.min(leastData, header.size - header.dataOffset);
      }
      first ??= header;
      offset += header.size;
      header = frameHeaderAt(block, at + header.size);
    }
  }
  if (!first || offsets.length === 0 || !(await endsAt(reader, offset))) return undefined;
  const framesPerPacket = framesPerPacketOf(first.version);
  const heard = heardFrames(tag, offsets.length, framesPerPacket);
  if (!heard) return undefined;
  const reservoir = first.version === MPEG_1 ? MPEG_1_RESERVOIR_BYTES : MPEG_2_RESERVOIR_BYTES;
  return {
    config: {
      codec: 'mp3',
      sampleRate: first.sampleRate,
      numberOfChannels: first.numberOfChannels,
    },
    offsets: Float64Array.from(offsets),
    sizes: Uint32Array.from(sizes),
    framesPerPacket,
    primingPackets: OVERLAPPING_FRAMES + Math.ceil(reservoir / Math.max(1, leastData)),
    ...heard,
  };
}

function isSameStream(a: FrameHeader, b: FrameHeader): boolean {
  return (
    a.version === b.version &&
    a.sampleRate === b.sampleRate &&
    a.numberOfChannels === b.numberOfChannels
  );
}

// --- either side of the frames -------------------------------------------------------------------

const ID3V2_HEADER_BYTES = 10;
/** Where iTunes writes the encoder's padding, which `decodeAudioData` also follows. */
const ITUNES_GAPLESS_TAG = 'iTunSMPB';
const ID3V2_FOOTER_FLAG = 0x10;
const ID3V1_BYTES = 128;
const APE_HEADER_BYTES = 32;

/**
 * Where the first frame is, past any ID3v2 tags; nothing when no frame is there, or a tag states
 * the timing in a way that is not followed here.
 */
async function firstFrameOffset(reader: ByteRangeReader): Promise<number | undefined> {
  let offset = 0;
  while (offset < reader.size) {
    const head = await bytesAt(reader, offset, ID3V2_HEADER_BYTES);
    if (textOf(head, 0, 3) !== 'ID3' || head.length < ID3V2_HEADER_BYTES) {
      return frameHeaderAt(head, 0) ? offset : undefined;
    }
    // Seven bits to a byte, so that a size never looks like the start of a frame.
    const size = head.subarray(6).reduce((total, byte) => total * 128 + (byte & 0x7f), 0);
    const footer = (head[5]! & ID3V2_FOOTER_FLAG) === 0 ? 0 : ID3V2_HEADER_BYTES;
    const end = offset + ID3V2_HEADER_BYTES + size + footer;
    if (await holdsText(reader, offset, end, ITUNES_GAPLESS_TAG)) return undefined;
    offset = end;
  }
  return undefined;
}

/** Whether bytes `[start, end)` hold `text`, in 8-bit or 16-bit characters. */
async function holdsText(
  reader: ByteRangeReader,
  start: number,
  end: number,
  text: string,
): Promise<boolean> {
  // Blocks overlap by the text's length, so that it is found across two.
  const overlap = text.length * 2;
  const last = Math.min(end, reader.size);
  for (let offset = start; offset < last; offset += MAX_READ_BYTES - overlap) {
    const block = await bytesAt(reader, offset, Math.min(last - offset, MAX_READ_BYTES));
    if (textOf(block, 0, block.length).replaceAll('\0', '').includes(text)) return true;
  }
  return false;
}

/**
 * Whether the sound ends at `offset`: nothing follows, or tags do, or a frame the file ends in the
 * middle of, which is not decoded.
 */
async function endsAt(reader: ByteRangeReader, offset: number): Promise<boolean> {
  const left = reader.size - offset;
  if (left < HEADER_BYTES) return true;
  const head = await bytesAt(reader, offset, APE_HEADER_BYTES);
  if (frameHeaderAt(head, 0) || (left === ID3V1_BYTES && textOf(head, 0, 3) === 'TAG')) return true;
  if (textOf(head, 0, 8) !== 'APETAGEX' || head.length < APE_HEADER_BYTES) return false;
  const end = offset + APE_HEADER_BYTES + new DataView(head.buffer).getUint32(12, true);
  if (end > reader.size || end - offset > MAX_READ_BYTES) return false;
  // A picture in the tag may hold what looks like a frame, and `decodeAudioData` decodes it.
  const tag = await bytesAt(reader, offset, end - offset);
  return !tag.some((_, at) => frameHeaderAt(tag, at)) && endsAt(reader, end);
}

async function bytesAt(
  reader: ByteRangeReader,
  offset: number,
  length: number,
): Promise<Uint8Array> {
  return new Uint8Array(await reader.read(offset, Math.min(reader.size, offset + length)));
}

function textOf(bytes: Uint8Array, start: number, length: number): string {
  return new TextDecoder('latin1').decode(bytes.subarray(start, start + length));
}

// --- the encoder's tag ---------------------------------------------------------------------------

/** A first frame that holds no sound, but what the encoder has to say. */
interface EncoderTag {
  /** Frames the encoder wrote; 0 when it does not say. */
  readonly frames: number;
  /** Sample frames it added before and after the sound, when it says. */
  readonly added?: { readonly before: number; readonly after: number } | undefined;
}

const TAG_FRAMES_FLAG = 1;
/** The optional fields before the encoder's name: their flags and bytes. */
const TAG_FIELDS = [
  [TAG_FRAMES_FLAG, 4],
  [2, 4],
  [4, 100],
  [8, 4],
] as const;
/** The encoders whose word `decodeAudioData` takes for what was added. */
const ENCODERS = ['LAME', 'Lavf', 'Lavc'];
/** From the encoder's name to what it added: twelve bits before, twelve after. */
const ADDED_OFFSET = 21;
/** Where another encoder's tag is, whose timing is not known here. */
const VBRI_OFFSET = 36;

/** The tag in an MP3's first frame, if it holds one. */
function encoderTagOf(
  frame: Uint8Array,
  { version, numberOfChannels }: FrameHeader,
): EncoderTag | 'unsupported' | undefined {
  if (textOf(frame, VBRI_OFFSET, 4) === 'VBRI') return 'unsupported';
  // Not after the checksum, when there is one: its place counts from the header.
  const at = HEADER_BYTES + sideInfoBytes(version, numberOfChannels);
  const name = textOf(frame, at, 4);
  if (name !== 'Xing' && name !== 'Info') return undefined;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.length);
  if (at + 12 > frame.length) return 'unsupported';
  const flags = view.getUint32(at + 4);
  const frames = (flags & TAG_FRAMES_FLAG) === 0 ? 0 : view.getUint32(at + 8);
  const encoderAt = TAG_FIELDS.reduce(
    (offset, [flag, bytes]) => offset + ((flags & flag) === 0 ? 0 : bytes),
    at + 8,
  );
  if (!ENCODERS.includes(textOf(frame, encoderAt, 4))) return { frames };
  if (encoderAt + ADDED_OFFSET + 3 > frame.length) return 'unsupported';
  const before = view.getUint16(encoderAt + ADDED_OFFSET) >> 4;
  const after = view.getUint16(encoderAt + ADDED_OFFSET + 1) & 0xfff;
  return { frames, added: { before, after } };
}

/** The part of the sound of `packets` packets that is heard, or nothing when it is not known. */
function heardFrames(
  tag: EncoderTag | undefined,
  packets: number,
  framesPerPacket: number,
): Pick<PacketTrack, 'firstFrame' | 'frameCount'> | undefined {
  const decoded = packets * framesPerPacket;
  if (!tag?.added) return { firstFrame: 0, frameCount: decoded };
  // Files joined end to end keep the first one's tag. A file cut short has fewer frames than it says.
  if (tag.frames < packets) return undefined;
  const firstFrame = tag.added.before + DECODER_DELAY;
  const end = tag.frames * framesPerPacket - Math.max(0, tag.added.after - DECODER_DELAY);
  const frameCount = Math.min(decoded, end) - firstFrame;
  return frameCount > 0 ? { firstFrame, frameCount } : undefined;
}
