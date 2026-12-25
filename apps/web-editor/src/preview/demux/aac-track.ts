/**
 * The sound track of an MP4 or QuickTime file, for decoding part of it: where every AAC packet is
 * in the file, and which of the sound they decode to is the track's.
 *
 * Only AAC-LC whose timing is known here to match `decodeAudioData`: that is what the engine's
 * preview copies, phones and most cameras carry. Its packets hold {@link FRAMES_PER_PACKET} frames
 * each and depend on the packet before and no other. Anything else is left to `decodeAudioData`.
 */
import type { AudioSampleEntry, ISOFile, Track } from 'mp4box';
import { parseMp4Index, type ByteRangeReader } from './mp4-demuxer.js';

/** Sample frames an AAC-LC packet decodes to. */
export const FRAMES_PER_PACKET = 1024;

/** An AAC-LC track, one entry per packet in play order. */
export interface AacTrack {
  readonly config: AudioDecoderConfig & { readonly description: Uint8Array };
  /** Byte offset of each packet in the file. */
  readonly offsets: Float64Array;
  /** Bytes in each packet. */
  readonly sizes: Uint32Array;
  /** The decoded frame the track's sound starts at: what the encoder put before it is not heard. */
  readonly firstFrame: number;
  /** How many decoded frames from there are the track's sound. */
  readonly frameCount: number;
}

/** What an MP4's index says of its sound: an AAC-LC track, no sound track, or one of another kind. */
export type Mp4Sound = AacTrack | 'none' | 'unsupported';

const AUDIO_OBJECT_TYPE_LC = 2;
/** `AudioSpecificConfig` sampling frequencies, by index (ISO/IEC 14496-3 table 1.18). */
const SAMPLE_RATES = [
  96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000,
  7_350,
];
/** Channels by `AudioSpecificConfig` channel configuration (table 1.19); 0 is described elsewhere. */
const CHANNEL_COUNTS = [undefined, 1, 2, 3, 4, 5, 6, 8];
/** MPEG-4 descriptor tags (ISO/IEC 14496-1 table 1). */
const DECODER_CONFIG_TAG = 4;
const DECODER_SPECIFIC_INFO_TAG = 5;
/** Where iTunes writes the encoder's padding, in files that have no edit list for it. */
const ITUNES_GAPLESS_TAG = 'iTunSMPB';

/** Whether a file starting with these bytes is an MP4 or QuickTime file. */
function isIsoMedia(head: ArrayBuffer): boolean {
  return new TextDecoder('latin1').decode(head).slice(4, 8) === 'ftyp';
}

/**
 * Read the sound track's index through range reads; no sound is read.
 *
 * @throws Error when the file cannot be read or parsed.
 */
export async function readMp4Sound(reader: ByteRangeReader): Promise<Mp4Sound> {
  if (!isIsoMedia(await reader.read(0, Math.min(8, reader.size)))) return 'unsupported';
  const file = await parseMp4Index(reader);
  const info = file.getInfo();
  if (!info.hasMoov) return 'unsupported';
  const firstSound = file.moov.traks.find((trak) => trak.mdia.hdlr.handler === 'soun');
  if (!firstSound) return 'none';
  // `decodeAudioData` decodes the first sound track, whatever its kind.
  const track = info.audioTracks.find((candidate) => candidate.id === firstSound.tkhd.track_id);
  // A fragmented file's packets are listed through the file, and read here only from its index.
  if (!track || info.isFragmented || hasItunesPadding(file)) return 'unsupported';
  return aacTrackOf(file, track, info.timescale) ?? 'unsupported';
}

function aacTrackOf(file: ISOFile, track: Track, movieTimescale: number): AacTrack | undefined {
  const samples = file.getTrackSamplesInfo(track.id);
  const first = samples[0];
  if (!first || samples.some((sample) => sample.description_index !== first.description_index)) {
    return undefined;
  }
  const description = decoderSpecificInfo(first.description as AudioSampleEntry);
  const format = description && parseAudioSpecificConfig(description);
  // Packet lengths are then in frames. Where they are not, the track is high-efficiency AAC stated
  // as plain AAC, or its times are rounded.
  if (!format || track.timescale !== format.sampleRate) return undefined;
  // `decodeAudioData` plays packets whole and back to back, whatever length the file states for
  // them, except the last, which it cuts to its length.
  const last = samples[samples.length - 1]!;
  const decoded =
    (samples.length - 1) * FRAMES_PER_PACKET + Math.min(FRAMES_PER_PACKET, last.duration);
  const heard = heardFrames(track, movieTimescale, decoded);
  if (!heard) return undefined;
  return {
    config: { codec: `mp4a.40.${AUDIO_OBJECT_TYPE_LC}`, ...format, description },
    offsets: Float64Array.from(samples, (sample) => sample.offset),
    sizes: Uint32Array.from(samples, (sample) => sample.size),
    ...heard,
  };
}

/**
 * The part of the `decoded` frames `decodeAudioData` returns: the edit list's one played stretch,
 * or all of them. Silence an edit list puts before the sound is not part of it.
 */
function heardFrames(
  track: Track,
  movieTimescale: number,
  decoded: number,
): Pick<AacTrack, 'firstFrame' | 'frameCount'> | undefined {
  const played = (track.edits ?? []).filter((edit) => edit.media_time !== -1);
  const edit = played[0];
  if (!edit) return { firstFrame: 0, frameCount: decoded };
  if (played.length > 1 || edit.media_rate_integer !== 1) return undefined;
  const available = decoded - edit.media_time;
  if (available <= 0) return undefined;
  const editFrames = Math.round((edit.segment_duration * track.timescale) / movieTimescale);
  return {
    firstFrame: edit.media_time,
    frameCount: editFrames > 0 ? Math.min(editFrames, available) : available,
  };
}

/** The `AudioSpecificConfig` bytes of a sample entry; QuickTime keeps them inside `wave`. */
function decoderSpecificInfo(entry: AudioSampleEntry): Uint8Array | undefined {
  type WithEsds = { esds?: { esd: { findDescriptor(tag: number): unknown } } };
  type Descriptor = { data?: Uint8Array; findDescriptor(tag: number): Descriptor | null };
  const { esds, wave } = entry as WithEsds & { wave?: WithEsds };
  const root = (esds ?? wave?.esds)?.esd as Descriptor | undefined;
  return (
    root?.findDescriptor(DECODER_CONFIG_TAG)?.findDescriptor(DECODER_SPECIFIC_INFO_TAG)?.data ??
    undefined
  );
}

/**
 * The format an `AudioSpecificConfig` states, or nothing when it is not plain AAC-LC of
 * {@link FRAMES_PER_PACKET}-frame packets.
 */
export function parseAudioSpecificConfig(
  bytes: Uint8Array,
): { readonly sampleRate: number; readonly numberOfChannels: number } | undefined {
  const [first, second] = bytes;
  if (first === undefined || second === undefined) return undefined;
  const bits = (first << 8) | second;
  const objectType = bits >> 11;
  const sampleRate = SAMPLE_RATES[(bits >> 7) & 0xf];
  const numberOfChannels = CHANNEL_COUNTS[(bits >> 3) & 0xf];
  const shortPackets = ((bits >> 2) & 1) === 1;
  if (objectType !== AUDIO_OBJECT_TYPE_LC || shortPackets) return undefined;
  if (sampleRate === undefined || numberOfChannels === undefined) return undefined;
  return { sampleRate, numberOfChannels };
}

/** Whether the file states its padding as iTunes does, which `decodeAudioData` also follows. */
function hasItunesPadding(file: ISOFile): boolean {
  type AnyBox = { type?: string; data?: Uint8Array; boxes?: readonly AnyBox[] };
  const holds = (box: AnyBox): boolean =>
    (box.data !== undefined &&
      new TextDecoder('latin1').decode(box.data).includes(ITUNES_GAPLESS_TAG)) ||
    (box.boxes ?? []).some(holds);
  const { boxes } = file.moov as AnyBox;
  return (boxes ?? []).some((box) => box.type === 'udta' && holds(box));
}
