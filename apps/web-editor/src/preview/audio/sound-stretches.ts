/**
 * Decoding part of a file's sound, sample for sample what `decodeAudioData` gives for that part.
 *
 * `decodeAudioData` only takes a whole file, and holds all of its sound at once: 275 MB for twelve
 * minutes, however little of it is wanted. Here the packets covering a stretch are read from the
 * file and decoded straight into the stretch's own buffer, so besides that buffer only one read
 * ({@link MAX_READ_BYTES}) and a few decoded packets are held.
 *
 * That takes a file whose packets are known and whose timing `decodeAudioData` is known to share:
 * AAC in MP4 or QuickTime, MP3, and uncompressed WAV, which needs no decoder.
 */
import { createLogger } from '@framepilot/shared-types';
import { readMp4Sound } from '../demux/aac-track.js';
import { MAX_READ_BYTES, openByteRanges } from '../demux/http-range-reader.js';
import { readMp3Sound } from '../demux/mp3-track.js';
import type { ByteRangeReader } from '../demux/mp4-demuxer.js';
import type { PacketTrack } from '../demux/packet-track.js';
import { readWavSound } from '../demux/wav-track.js';
import { exportStereoWeights, mixToStereo } from './clip-audio.js';
import { readPcmFrames } from './pcm-frames.js';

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
  /**
   * Find where all of the sound is, for a file that does not say: a stretch is then decoded without
   * looking for it first. Only what is missing is read; absent when there is nothing to find.
   *
   * @param wanted - Asked before each read; `false` abandons it, keeping what was found.
   * @returns Whether all is found, not abandoned.
   * @throws Error when the file cannot be read, or its sound is not what it says.
   */
  readIndex?(wanted: () => boolean): Promise<boolean>;
}

/**
 * What a file can be opened as: `no-sound` when it has no sound track, `whole` when it was to be
 * kept whole and is quicker decoded so, and nothing when only `decodeAudioData` can decode it.
 */
export type OpenedSound = SoundStretches | 'no-sound' | 'whole' | undefined;

/**
 * Open a file's sound for decoding in stretches.
 *
 * @param keptWhole - All of the sound is going to be held. Footage is decoded in stretches all the
 *   same, since reading it whole would read its video. Any other file is not looked into: one
 *   `decodeAudioData` takes half a second for nine minutes of music, off the main thread, and has
 *   it all before anyone jumps; the same in pieces takes two seconds.
 * @throws Error when the file cannot be read.
 */
export type OpenSoundStretches = (
  ctx: BaseAudioContext,
  url: string,
  keptWhole: boolean,
) => Promise<OpenedSound>;

/** Packets given to the decoder ahead of its output. */
const MAX_QUEUED_PACKETS = 32;
const MICROSECONDS = 1_000_000;

/** A file's sound at its own sample rate. */
interface FileSound {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly frameCount: number;
  /**
   * Decode frames `[from, to)` into `target` from its frame `at` on, folded to the export's stereo
   * when they have more channels.
   *
   * @returns Whether it was decoded, not abandoned.
   */
  decode(
    from: number,
    to: number,
    target: readonly Float32Array<ArrayBuffer>[],
    at: number,
    wanted: () => boolean,
  ): Promise<boolean>;
  readonly readIndex?: SoundStretches['readIndex'];
}

export const openSoundStretches: OpenSoundStretches = async (ctx, url, keptWhole) => {
  const reader = await openByteRanges(url);
  return reader && soundStretchesOf(ctx, reader, keptWhole);
};

/** {@link openSoundStretches} for a file open for range reads. */
export async function soundStretchesOf(
  ctx: BaseAudioContext,
  reader: ByteRangeReader,
  keptWhole: boolean,
): Promise<OpenedSound> {
  const sound = await fileSoundOf(reader, keptWhole);
  if (typeof sound !== 'object') return sound;
  const { sampleRate, frameCount, readIndex } = sound;
  const shared = {
    numberOfChannels: Math.min(sound.numberOfChannels, 2),
    ...(readIndex && { readIndex }),
  };
  if (sampleRate === ctx.sampleRate) {
    return {
      ...shared,
      length: frameCount,
      decodeInto: (target, at, from, to, wanted) =>
        sound.decode(from, to, channelsOf(target), at, wanted),
    };
  }
  return {
    ...shared,
    // As Chromium's own conversion rounds it.
    length: Math.trunc(frameCount / (sampleRate / ctx.sampleRate)),
    decodeInto: (target, at, from, to, wanted) =>
      decodeConverted(ctx, sound, from, to, target, at, wanted),
  };
}

async function fileSoundOf(
  reader: ByteRangeReader,
  keptWhole: boolean,
): Promise<FileSound | Exclude<OpenedSound, SoundStretches>> {
  const mp4 = await readMp4Sound(reader);
  if (mp4 === 'none') return 'no-sound';
  if (mp4 !== 'unsupported') return packetSoundOf(reader, mp4);
  if (keptWhole) return 'whole';
  const wav = await readWavSound(reader);
  if (wav) {
    const { sampleRate, numberOfChannels, frameCount, encoding } = wav;
    log.debug('uncompressed sound opened', { sampleRate, numberOfChannels, encoding });
    return {
      sampleRate,
      numberOfChannels,
      frameCount,
      decode: (from, to, target, at, wanted) =>
        readPcmFrames(reader, wav, from, to, target, at, wanted),
    };
  }
  const mp3 = await readMp3Sound(reader);
  return mp3 && packetSoundOf(reader, mp3);
}

/** The sound of a track of packets, when the browser has a decoder for them. */
async function packetSoundOf(
  reader: ByteRangeReader,
  track: PacketTrack,
): Promise<FileSound | undefined> {
  if (typeof AudioDecoder === 'undefined') return undefined;
  const { supported } = await AudioDecoder.isConfigSupported(track.config);
  if (!supported) return undefined;
  const { codec, sampleRate, numberOfChannels } = track.config;
  const packets = Math.ceil((track.firstFrame + track.frameCount) / track.framesPerPacket);
  log.debug('sound opened for decoding in stretches', {
    codec,
    sampleRate,
    numberOfChannels,
    packets,
  });
  return {
    sampleRate,
    numberOfChannels,
    frameCount: track.frameCount,
    decode: (from, to, target, at, wanted) =>
      decodeFrames(reader, track, from, to, target, at, wanted),
    ...(track.locate && { readIndex: (wanted) => track.locate!(packets, wanted) }),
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

/**
 * The reads that cover packets `[first, last)`, in play order. The video between two packets is
 * read along when both fit in one read: a preview copy has some after every packet, and a read each
 * would take thirty thousand for ten minutes.
 */
function* packetRuns(track: PacketTrack, first: number, last: number): Generator<PacketRun> {
  let from = first;
  while (from < last) {
    const start = track.offsets[from]!;
    let end = start + track.sizes[from]!;
    let next = from + 1;
    while (next < last) {
      const nextEnd = track.offsets[next]! + track.sizes[next]!;
      if (track.offsets[next]! < end || nextEnd - start > MAX_READ_BYTES) break;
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
  track: PacketTrack,
  from: number,
  to: number,
  target: readonly Float32Array<ArrayBuffer>[],
  at: number,
  wanted: () => boolean,
): Promise<boolean> {
  if (to <= from) return true;
  const { framesPerPacket } = track;
  const { sampleRate, numberOfChannels } = track.config;
  const firstDecoded = track.firstFrame + from;
  const endDecoded = track.firstFrame + to;
  const endPacket = Math.ceil(endDecoded / framesPerPacket);
  if (track.locate && !(await track.locate(endPacket, wanted))) return false;
  const firstPacket = track.firstToDecode(Math.floor(firstDecoded / framesPerPacket));
  const packetUs = (framesPerPacket * MICROSECONDS) / sampleRate;
  const write = packetWriter(numberOfChannels, framesPerPacket, target);
  let written = 0;
  let failure: Error | undefined;
  let wake: () => void = () => undefined;
  const decoder = new AudioDecoder({
    output: (data) => {
      try {
        if (data.sampleRate !== sampleRate || data.numberOfChannels !== numberOfChannels) {
          throw new Error(`Decoded ${data.numberOfChannels} channels at ${data.sampleRate} Hz.`);
        }
        if (data.numberOfFrames !== framesPerPacket) {
          throw new Error(`A packet decoded to ${data.numberOfFrames} frames.`);
        }
        const packetStart = Math.round(data.timestamp / packetUs) * framesPerPacket;
        const first = Math.max(packetStart, firstDecoded);
        const end = Math.min(packetStart + framesPerPacket, endDecoded);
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
  framesPerPacket: number,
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
  const packet = Array.from({ length: channels }, () => new Float32Array(framesPerPacket));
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
 * {@link FileSound.decode} for sound of another rate than the context's; `from` and `to` are at the
 * context's. The browser converts it, as it does inside `decodeAudioData` for a whole file: a block
 * at a time, as an uncompressed file. A buffer left at its own rate would be interpolated linearly
 * by the node that plays it, which takes the treble off 44.1 kHz footage on a 48 kHz output.
 */
async function decodeConverted(
  ctx: BaseAudioContext,
  sound: FileSound,
  from: number,
  to: number,
  target: AudioBuffer,
  at: number,
  wanted: () => boolean,
): Promise<boolean> {
  const { sampleRate, frameCount } = sound;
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
    const sourceEnd = Math.min(frameCount, endUnit * unit);
    // Silence past the sound's end, as the converter takes it to be. Cut there instead, a block's
    // converted length can round down to one frame less than the file's has.
    const samples = out.map(() => new Float32Array(endUnit * unit - sourceStart));
    if (!(await sound.decode(sourceStart, sourceEnd, samples, 0, wanted))) return false;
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
