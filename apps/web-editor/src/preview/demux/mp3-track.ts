/**
 * The frames of an MP3, for decoding part of it: an MP3 has no index, so its frame headers are
 * walked from the first, as far as they are needed.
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
  return {
    version,
    sampleRate,
    numberOfChannels,
    size: Math.floor(((framesPerPacketOf(version) / 8) * bitrate * 1000) / sampleRate) + padding,
  };
}

const framesPerPacketOf = (version: number): number => (version === MPEG_1 ? 1152 : 576);

function sideInfoBytes(version: number, numberOfChannels: number): number {
  if (version === MPEG_1) return numberOfChannels === 1 ? 17 : 32;
  return numberOfChannels === 1 ? 9 : 17;
}

/** The longest frame: 320 kb/s at 32 kHz, or 160 kb/s at 8 kHz, with the padding byte. */
const MAX_FRAME_BYTES = 1441;

/**
 * Open an MP3 for decoding in part. When its tag says how much sound it holds, and accounts for the
 * file's every byte, only its first frame is read, and {@link PacketTrack.locate} finds the rest;
 * otherwise they are counted first.
 *
 * @returns Nothing when the file is not an MP3, or not one timed here as `decodeAudioData` does.
 * @throws Error when the file cannot be read.
 */
export async function readMp3Sound(reader: ByteRangeReader): Promise<PacketTrack | undefined> {
  const start = await firstFrameOffset(reader);
  if (start === undefined) return undefined;
  const frame = await bytesAt(reader, start, MAX_FRAME_BYTES);
  const first = frameHeaderAt(frame, 0);
  if (!first || first.size > frame.length) return undefined;
  const tag = encoderTagOf(frame.subarray(0, first.size), first);
  if (tag === 'unsupported') return undefined;
  const walk = new FrameWalk(reader, first, tag ? start + first.size : start);
  let packets = tag?.frames ?? 0;
  if (!tag || !(await accountsForFile(reader, tag, start))) {
    await walk.to(Infinity, () => true);
    packets = walk.offsets.length;
    if (packets === 0 || !(await endsAt(reader, walk.end))) return undefined;
  }
  const framesPerPacket = framesPerPacketOf(first.version);
  const heard = heardFrames(tag, packets, framesPerPacket);
  if (!heard) return undefined;
  const { sampleRate, numberOfChannels } = first;
  return {
    config: { codec: 'mp3', sampleRate, numberOfChannels },
    offsets: walk.offsets,
    sizes: walk.sizes,
    framesPerPacket,
    ...heard,
    firstToDecode: (packet) => firstToDecode(packet, walk.sizes, first),
    async locate(count, wanted) {
      if (!(await walk.to(count, wanted))) return false;
      const found = walk.offsets.length;
      // Its sound was timed by the tag's word for how many there are.
      const isWrong = count >= packets && (found > packets || !(await endsAt(reader, walk.end)));
      if (found < count || isWrong) {
        throw new Error(`The file holds ${found} of ${packets} packets.`);
      }
      return true;
    },
  };
}

/** The frames of a file, found by going from each header to the next. */
class FrameWalk {
  readonly offsets: number[] = [];
  readonly sizes: number[] = [];

  /** @param end - Where the first frame of sound is; then, where the last one found ends. */
  constructor(
    private readonly reader: ByteRangeReader,
    private readonly stream: FrameHeader,
    public end: number,
  ) {}

  /**
   * Go on until `count` frames are found or no more follow, {@link MAX_READ_BYTES} at a time.
   *
   * @returns Whether it got there, not abandoned.
   */
  async to(count: number, wanted: () => boolean): Promise<boolean> {
    while (this.offsets.length < count && this.end < this.reader.size) {
      if (!wanted()) return false;
      const found = this.offsets.length;
      this.list(await bytesAt(this.reader, this.end, MAX_READ_BYTES));
      if (this.offsets.length === found) break;
    }
    return true;
  }

  /** List the frames that start in `block`, the bytes from {@link end} on. */
  private list(block: Uint8Array): void {
    const blockOffset = this.end;
    for (;;) {
      const header = frameHeaderAt(block, this.end - blockOffset);
      if (!header || this.end + header.size > this.reader.size) return;
      if (!isSameStream(header, this.stream)) return;
      this.offsets.push(this.end);
      this.sizes.push(header.size);
      this.end += header.size;
    }
  }
}

/** Back from `packet` to where decoding has to start for its sound to be right. */
function firstToDecode(packet: number, sizes: ArrayLike<number>, stream: FrameHeader): number {
  const { version, numberOfChannels } = stream;
  // As if every frame had a checksum: at worst one frame more is decoded.
  const overhead = HEADER_BYTES + CRC_BYTES + sideInfoBytes(version, numberOfChannels);
  let first = Math.max(0, packet - OVERLAPPING_FRAMES);
  let reservoir = version === MPEG_1 ? MPEG_1_RESERVOIR_BYTES : MPEG_2_RESERVOIR_BYTES;
  while (first > 0 && reservoir > 0) {
    first -= 1;
    reservoir -= Math.max(0, sizes[first]! - overhead);
  }
  return first;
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
  const cutShort = frameHeaderAt(head, 0);
  if (cutShort) return cutShort.size > left;
  if (left === ID3V1_BYTES && textOf(head, 0, 3) === 'TAG') return true;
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
  /** Frames the encoder wrote, and the bytes from this frame to their end; 0 when it does not say. */
  readonly frames: number;
  readonly bytes: number;
  /** Sample frames it added before and after the sound, when it says. */
  readonly added?: { readonly before: number; readonly after: number } | undefined;
}

/** Flags of the optional fields before the encoder's name, in order, and the bytes they take. */
const TAG_FRAMES = { flag: 1, size: 4 };
const TAG_BYTES = { flag: 2, size: 4 };
const TAG_SEEK_TABLE = { flag: 4, size: 100 };
const TAG_QUALITY = { flag: 8, size: 4 };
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
  if (at + 16 > frame.length) return 'unsupported';
  const flags = view.getUint32(at + 4);
  let encoderAt = at + 8;
  /** Step over a field, to where it is when it is there. */
  const take = ({ flag, size }: typeof TAG_FRAMES): number | undefined => {
    if ((flags & flag) === 0) return undefined;
    encoderAt += size;
    return encoderAt - size;
  };
  const framesAt = take(TAG_FRAMES);
  const bytesFieldAt = take(TAG_BYTES);
  take(TAG_SEEK_TABLE);
  take(TAG_QUALITY);
  const frames = framesAt === undefined ? 0 : view.getUint32(framesAt);
  const bytes = bytesFieldAt === undefined ? 0 : view.getUint32(bytesFieldAt);
  if (!ENCODERS.includes(textOf(frame, encoderAt, 4))) return { frames, bytes };
  if (encoderAt + ADDED_OFFSET + 3 > frame.length) return 'unsupported';
  const before = view.getUint16(encoderAt + ADDED_OFFSET) >> 4;
  const after = view.getUint16(encoderAt + ADDED_OFFSET + 1) & 0xfff;
  return { frames, bytes, added: { before, after } };
}

/** Whether the sound the tag of a frame at `start` tells of is all the file holds. */
async function accountsForFile(
  reader: ByteRangeReader,
  { frames, bytes }: EncoderTag,
  start: number,
): Promise<boolean> {
  if (frames === 0 || bytes === 0 || start + bytes > reader.size) return false;
  return endsAt(reader, start + bytes);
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
