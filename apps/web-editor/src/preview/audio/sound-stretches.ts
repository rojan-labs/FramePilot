/**
 * Decoding part of a file's sound, sample for sample what `decodeAudioData` gives for that part.
 *
 * `decodeAudioData` only takes a whole file, and holds all of its sound at once: 275 MB for twelve
 * minutes, however little of it is wanted. Here the packets covering a stretch are read from the
 * file and decoded straight into the stretch's own buffer, so besides that buffer only one read
 * ({@link READ_BYTES}) and a few decoded packets are held.
 */
import { createLogger } from '@framepilot/shared-types';
import { FRAMES_PER_PACKET, readMp4Sound, type AacTrack } from '../demux/aac-track.js';
import { openByteRanges } from '../demux/http-range-reader.js';
import type { ByteRangeReader } from '../demux/mp4-demuxer.js';
import { exportStereoWeights, mixToStereo } from './clip-audio.js';

const log = createLogger('preview:sound-stretches');

/** A file whose sound can be decoded a stretch at a time, at the context's sample rate. */
export interface SoundStretches {
  /** 1 or 2: more are folded to the export's stereo. */
  readonly numberOfChannels: number;
  /** The whole sound's length in sample frames at the context's rate. */
  readonly length: number;
  /**
   * Decode the frames `[from, to)` of the sound into `target`, from its frame `at` on.
   *
   * @param wanted - Asked before each read; `false` abandons the decode.
   * @returns Whether it was decoded, not abandoned.
   * @throws Error when the file cannot be read, or its sound is not what its index says.
   */
  decodeInto(
    target: AudioBuffer,
    at: number,
    from: number,
    to: number,
    wanted: () => boolean,
  ): Promise<boolean>;
}

/**
 * Open a file's sound for decoding in stretches: `no-sound` when it has no sound track, nothing
 * when only `decodeAudioData` can decode it.
 *
 * @throws Error when the file cannot be read.
 */
export type OpenSoundStretches = (
  ctx: BaseAudioContext,
  url: string,
) => Promise<SoundStretches | 'no-sound' | undefined>;

/**
 * The most one read takes, and so holds, of the file. The video between two packets is read along
 * when both fit in one read: a preview copy has some after every packet, and a read each would
 * take thirty thousand for ten minutes.
 */
const READ_BYTES = 1024 * 1024;
/**
 * Packets decoded and discarded before a stretch: a packet's sound is overlapped with the one
 * before it, and with no other.
 */
const PRIMING_PACKETS = 1;
/** Packets given to the decoder ahead of its output. */
const MAX_QUEUED_PACKETS = 32;
const MICROSECONDS = 1_000_000;

export const openSoundStretches: OpenSoundStretches = async (ctx, url) => {
  if (typeof AudioDecoder === 'undefined') return undefined;
  const reader = await openByteRanges(url);
  return reader && soundStretchesOf(ctx, reader);
};

/** {@link openSoundStretches} for a file open for range reads. */
export async function soundStretchesOf(
  ctx: BaseAudioContext,
  reader: ByteRangeReader,
): Promise<SoundStretches | 'no-sound' | undefined> {
  const track = await readMp4Sound(reader);
  if (track === 'none') return 'no-sound';
  if (track === 'unsupported') return undefined;
  const { supported } = await AudioDecoder.isConfigSupported(track.config);
  if (!supported) return undefined;
  const { sampleRate, numberOfChannels } = track.config;
  log.debug('sound opened for decoding in stretches', {
    sampleRate,
    numberOfChannels,
    packets: track.sizes.length,
  });
  const shared = { numberOfChannels: Math.min(numberOfChannels, 2) };
  if (sampleRate === ctx.sampleRate) {
    return {
      ...shared,
      length: track.frameCount,
      decodeInto: (target, at, from, to, wanted) =>
        decodeFrames(reader, track, from, to, channelsOf(target), at, wanted),
    };
  }
  return {
    ...shared,
    // As Chromium's own conversion rounds it.
    length: Math.trunc(track.frameCount / (sampleRate / ctx.sampleRate)),
    decodeInto: (target, at, from, to, wanted) =>
      decodeConverted(ctx, reader, track, from, to, target, at, wanted),
  };
}

function channelsOf(buffer: AudioBuffer): Float32Array<ArrayBuffer>[] {
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
}

// --- decoding ------------------------------------------------------------------------------------

/** Packets `[first, last)`, which one read of the file's bytes `[start, end)` covers. */
interface PacketRun {
  readonly first: number;
  readonly last: number;
  readonly start: number;
  readonly end: number;
}

/** The reads that cover packets `[first, last)`, in play order. */
function* packetRuns(track: AacTrack, first: number, last: number): Generator<PacketRun> {
  let from = first;
  while (from < last) {
    const start = track.offsets[from]!;
    let end = start + track.sizes[from]!;
    let next = from + 1;
    while (next < last) {
      const nextEnd = track.offsets[next]! + track.sizes[next]!;
      if (track.offsets[next]! < end || nextEnd - start > READ_BYTES) break;
      end = nextEnd;
      next += 1;
    }
    yield { first: from, last: next, start, end };
    from = next;
  }
}

/**
 * Decode frames `[from, to)` of the track's sound, at its own rate, into `target` from `at` on.
 *
 * @returns Whether it was decoded, not abandoned.
 */
async function decodeFrames(
  reader: ByteRangeReader,
  track: AacTrack,
  from: number,
  to: number,
  target: readonly Float32Array<ArrayBuffer>[],
  at: number,
  wanted: () => boolean,
): Promise<boolean> {
  if (to <= from) return true;
  const { sampleRate, numberOfChannels } = track.config;
  const firstDecoded = track.firstFrame + from;
  const endDecoded = track.firstFrame + to;
  const firstPacket = Math.max(0, Math.floor(firstDecoded / FRAMES_PER_PACKET) - PRIMING_PACKETS);
  const endPacket = Math.ceil(endDecoded / FRAMES_PER_PACKET);
  const packetUs = (FRAMES_PER_PACKET * MICROSECONDS) / sampleRate;
  const write = packetWriter(numberOfChannels, target);
  let written = 0;
  let failure: Error | undefined;
  let wake: () => void = () => undefined;
  const decoder = new AudioDecoder({
    output: (data) => {
      try {
        if (data.sampleRate !== sampleRate || data.numberOfChannels !== numberOfChannels) {
          throw new Error(`Decoded ${data.numberOfChannels} channels at ${data.sampleRate} Hz.`);
        }
        if (data.numberOfFrames !== FRAMES_PER_PACKET) {
          throw new Error(`A packet decoded to ${data.numberOfFrames} frames.`);
        }
        const packetStart = Math.round(data.timestamp / packetUs) * FRAMES_PER_PACKET;
        const first = Math.max(packetStart, firstDecoded);
        const end = Math.min(packetStart + FRAMES_PER_PACKET, endDecoded);
        if (end <= first) return;
        write(data, first - packetStart, end - first, at + first - firstDecoded);
        written += end - first;
      } catch (err) {
        failure ??= err instanceof Error ? err : new Error(String(err));
      } finally {
        data.close();
      }
    },
    error: (err) => {
      failure ??= err;
      wake();
    },
  });
  decoder.ondequeue = () => wake();
  try {
    decoder.configure(track.config);
    for (const run of packetRuns(track, firstPacket, endPacket)) {
      if (!wanted()) return false;
      const bytes = await reader.read(run.start, run.end);
      for (let packet = run.first; packet < run.last; packet += 1) {
        while (!failure && decoder.decodeQueueSize >= MAX_QUEUED_PACKETS) {
          await new Promise<void>((resolve) => (wake = resolve));
        }
        if (failure) throw failure;
        decoder.decode(
          new EncodedAudioChunk({
            type: 'key',
            // Its place in the track. The file's own times are not followed: `decodeAudioData`
            // plays packets back to back, whatever gap the file states between them.
            timestamp: Math.round(packet * packetUs),
            data: new Uint8Array(bytes, track.offsets[packet]! - run.start, track.sizes[packet]!),
          }),
        );
      }
    }
    await decoder.flush();
    if (failure) throw failure;
  } catch (err) {
    // The decoder's own report says more than the call that found it closed.
    throw failure ?? err;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  if (written !== to - from) {
    throw new Error(`Decoded ${written} of ${to - from} sample frames.`);
  }
  return true;
}

/** Copies part of a decoded packet into `target`, folded to the export's stereo when it is more. */
function packetWriter(
  channels: number,
  target: readonly Float32Array<ArrayBuffer>[],
): (data: AudioData, frameOffset: number, frameCount: number, at: number) => void {
  const weights = channels > target.length ? exportStereoWeights(channels) : null;
  const copy = (
    data: AudioData,
    into: readonly Float32Array<ArrayBuffer>[],
    frameOffset: number,
    frameCount: number,
    at: number,
  ): void =>
    into.forEach((samples, planeIndex) =>
      data.copyTo(samples.subarray(at, at + frameCount), {
        planeIndex,
        frameOffset,
        frameCount,
        format: 'f32-planar',
      }),
    );
  if (!weights) {
    return (data, frameOffset, frameCount, at) => copy(data, target, frameOffset, frameCount, at);
  }
  const packet = Array.from({ length: channels }, () => new Float32Array(FRAMES_PER_PACKET));
  return (data, frameOffset, frameCount, at) => {
    copy(data, packet, frameOffset, frameCount, 0);
    mixToStereo(weights, packet, frameCount, target, at);
  };
}

// --- sample rate ---------------------------------------------------------------------------------

/** How much sound is converted at a time. */
const CONVERT_SECONDS = 10;
/** Converted either side of a block and dropped, so the converter's filter never meets its edge. */
const CONVERT_MARGIN_FRAMES = 512;

/**
 * {@link decodeFrames} for a track of another rate than the context's; `from` and `to` are at the
 * context's. The browser converts it, as it does inside `decodeAudioData` for a whole file: a block
 * at a time, as an uncompressed file. A buffer left at its own rate would be interpolated linearly
 * by the node that plays it, which takes the treble off 44.1 kHz footage on a 48 kHz output.
 */
async function decodeConverted(
  ctx: BaseAudioContext,
  reader: ByteRangeReader,
  track: AacTrack,
  from: number,
  to: number,
  target: AudioBuffer,
  at: number,
  wanted: () => boolean,
): Promise<boolean> {
  const { sampleRate } = track.config;
  const divisor = greatestCommonDivisor(sampleRate, ctx.sampleRate);
  // The two rates meet on a whole frame every `unit` frames of the source; blocks start there.
  const unit = sampleRate / divisor;
  const convertedUnit = ctx.sampleRate / divisor;
  const marginUnits = Math.ceil(CONVERT_MARGIN_FRAMES / unit);
  const out = channelsOf(target);
  const blockFrames = CONVERT_SECONDS * ctx.sampleRate;
  for (let start = from; start < to; start += blockFrames) {
    const end = Math.min(to, start + blockFrames);
    const firstUnit = Math.max(0, Math.floor(start / convertedUnit) - marginUnits);
    const endUnit = Math.ceil(end / convertedUnit) + marginUnits;
    const sourceStart = firstUnit * unit;
    const sourceEnd = Math.min(track.frameCount, endUnit * unit);
    const samples = out.map(() => new Float32Array(sourceEnd - sourceStart));
    if (!(await decodeFrames(reader, track, sourceStart, sourceEnd, samples, 0, wanted))) {
      return false;
    }
    const converted = await ctx.decodeAudioData(floatWav(samples, sampleRate));
    const skip = start - firstUnit * convertedUnit;
    out.forEach((channel, c) =>
      channel.set(
        converted.getChannelData(c).subarray(skip, skip + end - start),
        at + start - from,
      ),
    );
  }
  return true;
}

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

const WAV_HEADER_BYTES = 44;
const WAV_FORMAT_FLOAT = 3;

/** `channels` as a 32-bit float WAV file, which decodes to exactly these samples. */
function floatWav(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const frames = channels[0]!.length;
  const frameBytes = channels.length * Float32Array.BYTES_PER_ELEMENT;
  const file = new ArrayBuffer(WAV_HEADER_BYTES + frames * frameBytes);
  const header = new DataView(file);
  const tag = (offset: number, text: string): void =>
    [...text].forEach((char, i) => header.setUint8(offset + i, char.charCodeAt(0)));
  tag(0, 'RIFF');
  header.setUint32(4, file.byteLength - 8, true);
  tag(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, WAV_FORMAT_FLOAT, true);
  header.setUint16(22, channels.length, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * frameBytes, true);
  header.setUint16(32, frameBytes, true);
  header.setUint16(34, Float32Array.BYTES_PER_ELEMENT * 8, true);
  tag(36, 'data');
  header.setUint32(40, frames * frameBytes, true);
  // Every platform the app runs on is little-endian, as the file is.
  const samples = new Float32Array(file, WAV_HEADER_BYTES);
  channels.forEach((channel, c) => {
    for (let n = 0; n < frames; n += 1) samples[n * channels.length + c] = channel[n]!;
  });
  return file;
}
