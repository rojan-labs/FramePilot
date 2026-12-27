/**
 * The layered monitor's sound: every clip the export mixes, played on the engine's own audio
 * clock with the export's mix.
 *
 * Before this the layered engine scheduled footage sound flat, at unity, whatever the clip said:
 * a muted clip still spoke, a faded clip did not fade, a ducked bed did not duck, a soloed track
 * did not silence the rest, and a reversed or ramped clip was silent. Audio clips played from a
 * separate set of `<audio>` elements on their own clocks, drifting against the picture by up to
 * half a second and ignoring speed. Now one planner ({@link soundingClips}, {@link sourceReadOf},
 * {@link clipMix}) decides what the export would play, and every clip is a scheduled buffer on
 * the same clock the picture follows. Which of the sources' sound is decoded at a time, and when,
 * is `source-sounds.ts`: only what the playhead is near, on a project with a lot of footage.
 *
 * Render-vs-preview (AGENTS.md invariant 4): this is playback of the export's own gain and time
 * maps; the render is still the engine's.
 */
import { createLogger } from '@framepilot/shared-types';
import { hasSpeedRamp } from '@framepilot/editor-core';
import type { Clip, Timeline, Track } from '@framepilot/timeline-schema';
import type { AudioSegment } from '../clock/audio-clock.js';
import { clipMix, sampleClipMix, AUTOMATION_GRID_SECONDS, type ClipMix } from './mix-envelope.js';
import {
  exportStereoWeights,
  resampleAlong,
  soundingClips,
  sourceReadOf,
  type SoundKind,
  type SourceRead,
} from './clip-audio.js';
import {
  bytesOf,
  DECODED_SOUND_BUDGET_BYTES,
  SourceSounds,
  type HeldSound,
  type SoundSource,
} from './source-sounds.js';
import { openSoundStretches, type OpenSoundStretches } from './sound-stretches.js';
import { spanContains, type SoundNeed } from './sound-window.js';
import type { SoundPiece } from './unfinished-stretch.js';
import {
  CHANNEL_STRIP_PROCESSOR,
  normalizeGainDb,
  stripSettingsOf,
  type ChannelStripOptions,
  type StripProgram,
} from './channel-strip.js';

const log = createLogger('preview:program-audio');

/** MoviePy's audio reader rate: an audio clip's time mirror lags one sample of it. */
const AUDIO_READER_FPS = 44_100;

/**
 * Budget for resampled (reversed or ramped) clip sound. A clip's resampled sound is as long as
 * the clip, so this bounds the cache, not what can play: the least recently used entry goes.
 */
const MAX_RESAMPLED_BYTES = 256 * 1024 * 1024;

/** The file an asset's sound is read from. */
export interface ProgramSource {
  readonly url: string;
  /** Its length, when the project knows it. */
  readonly seconds?: number | undefined;
  /** Footage only: its video frame rate. */
  readonly frameRate?: number | undefined;
  /** Too large to read whole: see {@link SoundSource.tooLargeToReadWhole}. */
  readonly tooLargeToReadWhole?: boolean | undefined;
}

/** What the planner needs from the engine at play time. */
export interface ProgramAudioInput {
  readonly timeline: Timeline;
  readonly kindOf: (clip: Clip, track: Track) => SoundKind;
  /** Tracks that are silent: persisted mutes folded through the monitor's solo. */
  readonly mutedTrackIds: ReadonlySet<string>;
  /** Where an asset's sound comes from; none when the monitor cannot read it (yet). */
  readonly source: (assetId: string) => ProgramSource | undefined;
}

/** A decoded stretch of a source as the export hears it: read at `inputGain`. */
interface HeardPiece {
  readonly buffer: AudioBuffer;
  /** Where in the source the buffer starts, in seconds. */
  readonly startSec: number;
  readonly inputGain: number;
  /** The file, so a relinked source never reuses another's derived audio. */
  readonly url: string;
}

/** Adds the channel-strip worklet to a context (`channel-strip-module.ts`). */
export type StripModuleLoader = (ctx: BaseAudioContext) => Promise<void>;

const loadStripModule: StripModuleLoader = async (ctx) => {
  const { loadChannelStripModule } = await import('./channel-strip-module.js');
  await loadChannelStripModule(ctx);
};

/** The clip's `audio_gain` params, where the channel strip is authored. */
function gainParams(clip: Clip): Readonly<Record<string, unknown>> {
  const effect = clip.effects.find((candidate) => candidate.type === 'audio_gain');
  return (effect?.params ?? {}) as Readonly<Record<string, unknown>>;
}

/** Whether any part of the clip's sound needs all of it: see {@link SoundNeed.rate}. */
function readsWhole(clip: Clip): boolean {
  return (
    hasSpeedRamp(clip) ||
    (clip.speed ?? 1) < 0 ||
    (stripSettingsOf(gainParams(clip))?.normalize ?? false)
  );
}

export class ProgramAudio {
  private readonly sounds: SourceSounds;
  private readonly resampled = new Map<string, { assetId: string; buffer: AudioBuffer }>();
  private resampledBytes = 0;
  private readonly normalizeGains = new Map<string, number>();
  /** The context the strip worklet is running in; `null` once loading it has failed there. */
  private stripContext: BaseAudioContext | null | undefined;

  /**
   * @param onSoundChange - Sound arrived or was let go: while playing, ask for the segments again.
   */
  constructor(
    private readonly context: () => BaseAudioContext | undefined,
    onSoundChange: () => void = () => undefined,
    fetchBytes: (url: string) => Promise<ArrayBuffer> = defaultFetchBytes,
    private readonly loadStrip: StripModuleLoader = loadStripModule,
    budgetBytes: number = DECODED_SOUND_BUDGET_BYTES,
    openStretches: OpenSoundStretches = openSoundStretches,
  ) {
    this.sounds = new SourceSounds(context, fetchBytes, openStretches, onSoundChange, budgetBytes);
  }

  /** Bytes of decoded source sound held now. */
  get heldBytes(): number {
    return this.sounds.heldBytes;
  }

  /**
   * Take on a project (or a change to it): release the sound of files it no longer places, and
   * load what a playhead at `atSec` needs. Settles when that is decoded.
   */
  async retain(input: ProgramAudioInput, atSec: number): Promise<void> {
    const { timeline } = input;
    const sources = new Map<string, SoundSource>();
    const placements = timeline.tracks.flatMap((track) =>
      track.clips.map((clip) => ({ clip, track })),
    );
    for (const { clip, track } of placements) {
      const kind = input.kindOf(clip, track);
      const source = kind === 'other' ? undefined : input.source(clip.assetId);
      if (!source || kind === 'other') continue;
      const seconds =
        source.seconds ?? Math.max(sources.get(clip.assetId)?.seconds ?? 0, clip.sourceEnd);
      const { url, tooLargeToReadWhole } = source;
      sources.set(clip.assetId, { url, seconds, kind, tooLargeToReadWhole });
    }
    this.sounds.setSources(sources);
    const placed = new Set(timeline.tracks.flatMap((track) => track.clips.map((c) => c.assetId)));
    for (const [key, entry] of [...this.resampled]) {
      if (placed.has(entry.assetId)) continue;
      this.resampled.delete(key);
      this.resampledBytes -= bytesOf(entry.buffer);
    }
    const needsStrip = timeline.tracks.some((track) =>
      track.clips.some((clip) => stripSettingsOf(gainParams(clip)) !== null),
    );
    this.follow(input, atSec);
    await Promise.all([this.sounds.settled(), ...(needsStrip ? [this.ensureStrip()] : [])]);
  }

  /**
   * Keep decoded what a playhead at `atSec` plays now and next, within the budget. Call it as the
   * playhead moves; it does nothing while what is held still serves.
   */
  follow(input: ProgramAudioInput, atSec: number): void {
    const needs: SoundNeed[] = [];
    for (const { clip } of soundingClips(input.timeline, input.kindOf, input.mutedTrackIds)) {
      // A freeze has no sound, and neither has a muted clip.
      if (clip.speed === 0 && !hasSpeedRamp(clip)) continue;
      if (gainParams(clip).muted || !input.source(clip.assetId)) continue;
      const { assetId, start, end, sourceStart, sourceEnd } = clip;
      const rate = readsWhole(clip) ? null : (clip.speed ?? 1);
      needs.push({ assetId, start, end, sourceStart, sourceEnd, rate });
    }
    this.sounds.follow(needs, atSec);
  }

  /**
   * The export's mix from `startSec` on, as far as its sound is decoded, as buffer segments for
   * the audio clock.
   *
   * @param input - The timeline and where its sound comes from.
   * @param startSec - The timeline second playback starts at.
   */
  segmentsFrom(input: ProgramAudioInput, startSec: number): AudioSegment[] {
    const segments: AudioSegment[] = [];
    for (const { clip, kind } of soundingClips(input.timeline, input.kindOf, input.mutedTrackIds)) {
      if (Math.max(clip.start, startSec) >= clip.end) continue;
      const held = this.sounds.held(clip.assetId);
      if (!held) continue;
      const mix = clipMix(clip, input.timeline.tracks);
      if (mix.muted) continue;
      const frameRate = kind === 'video' ? input.source(clip.assetId)?.frameRate : undefined;
      const read = sourceReadOf(clip, held.seconds, 1 / (frameRate ?? AUDIO_READER_FPS));
      if (read.kind === 'silent') continue;
      for (const piece of piecesFor(clip, held)) {
        const segment = this.segmentOf(clip, mix, read, piece, held, startSec);
        if (segment) segments.push(segment);
      }
    }
    return segments.sort((a, b) => a.mediaStartUs - b.mediaStartUs);
  }

  /** What `piece` holds of the clip's sound from `startSec` on, or nothing. */
  private segmentOf(
    clip: Clip,
    mix: ClipMix,
    read: Exclude<SourceRead, { kind: 'silent' }>,
    piece: SoundPiece,
    held: HeldSound,
    startSec: number,
  ): AudioSegment | undefined {
    let segStart = Math.max(clip.start, startSec);
    let segEnd = clip.end;
    if (read.kind === 'rate') {
      const timelineAt = (sourceSec: number): number =>
        clip.start + (sourceSec - clip.sourceStart) / read.rate;
      if (piece.startSec > 0) segStart = Math.max(segStart, timelineAt(piece.startSec));
      segEnd = Math.min(segEnd, timelineAt(piece.endSec));
    }
    if (segStart >= segEnd) return undefined;
    const heard: HeardPiece = {
      buffer: piece.buffer,
      startSec: piece.startSec,
      inputGain: inputGainOf(piece.buffer),
      url: held.url,
    };
    const buffer =
      read.kind === 'rate' ? heard.buffer : this.resampledSound(clip, heard, read.sourceAt);
    if (!buffer) return undefined;
    const strip = this.stripFor(clip, { ...heard, buffer }, read);
    // The source's read level goes through the strip when there is one (its compressor and
    // normalize measure the level the export reads), and into the fader otherwise.
    const readGain = strip ? 1 : heard.inputGain;
    const local = segStart - clip.start;
    const gain = mix.varies
      ? {
          curve: scaled(
            sampleClipMix(mix, local, segEnd - clip.start, AUTOMATION_GRID_SECONDS),
            readGain,
          ),
        }
      : mix.gainAt(local) * readGain;
    const placed = { mediaStartUs: segStart * 1_000_000, gain, ...(strip ? { strip } : {}) };
    if (read.kind === 'mapped') {
      return { ...placed, buffer, offsetSec: local, durationSec: segEnd - segStart };
    }
    return {
      ...placed,
      buffer,
      // Never below zero by a rounding error: a source node refuses a negative offset.
      offsetSec: Math.max(0, clip.sourceStart + local * read.rate - piece.startSec),
      durationSec: (segEnd - segStart) * read.rate,
      ...(read.rate !== 1 ? { playbackRate: read.rate } : {}),
    };
  }

  /** Drop every decoded source and resampled buffer. */
  dispose(): void {
    this.sounds.dispose();
    this.resampled.clear();
    this.resampledBytes = 0;
    this.normalizeGains.clear();
  }

  /**
   * The node factory for `clip`'s channel strip, or none when it has no strip. A strip the
   * monitor cannot run (the worklet failed to load) plays unprocessed; the load failure says so.
   */
  private stripFor(
    clip: Clip,
    heard: HeardPiece,
    read: SourceRead,
  ): ((ctx: BaseAudioContext) => AudioNode) | undefined {
    const settings = stripSettingsOf(gainParams(clip));
    if (!settings || !this.stripContext) return undefined;
    const { buffer, inputGain } = heard;
    const program: StripProgram = {
      inputGain,
      normalizeGainDb: settings.normalize ? this.normalizeFor(clip, heard, read) : 0,
      bands: settings.bands,
      dynamics: settings.dynamics,
    };
    const channels = buffer.numberOfChannels;
    const processorOptions: ChannelStripOptions = { program, channels };
    return (ctx) =>
      new AudioWorkletNode(ctx, CHANNEL_STRIP_PROCESSOR, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: channels,
        channelCountMode: 'explicit',
        outputChannelCount: [channels],
        processorOptions,
      });
  }

  /**
   * `peak_normalize_gain_db` over what the export measures: the clip's sound after its speed.
   * A forward clip is its source range; a resampled one is the buffer already built for it.
   */
  private normalizeFor(clip: Clip, heard: HeardPiece, read: SourceRead): number {
    const { buffer } = heard;
    const rate = buffer.sampleRate;
    const span = clip.end - clip.start;
    const sampleAt = (sourceSec: number): number =>
      Math.min(buffer.length, Math.max(0, Math.round((sourceSec - heard.startSec) * rate)));
    const from = read.kind === 'rate' ? sampleAt(clip.sourceStart) : 0;
    const to = read.kind === 'rate' ? sampleAt(clip.sourceStart + span * read.rate) : buffer.length;
    const key = JSON.stringify([
      heard.url,
      read.kind,
      clip.sourceStart,
      clip.sourceEnd,
      clip.end - clip.start,
      clip.speed ?? 1,
      clip.speedRamp ?? null,
    ]);
    const cached = this.normalizeGains.get(key);
    if (cached !== undefined) return cached;
    const channels: Float32Array[] = [];
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      channels.push(buffer.getChannelData(channel).subarray(from, Math.max(from, to)));
    }
    const gain = normalizeGainDb(channels, heard.inputGain);
    this.normalizeGains.set(key, gain);
    return gain;
  }

  private async ensureStrip(): Promise<void> {
    const ctx = this.context();
    if (!ctx || this.stripContext === ctx || this.stripContext === null) return;
    try {
      await this.loadStrip(ctx);
      this.stripContext = ctx;
    } catch (err) {
      this.stripContext = null;
      log.warn(
        'the channel strip cannot run in the monitor; EQ, compression and normalize are not heard',
        {
          message: err instanceof Error ? err.message : String(err),
        },
      );
    }
  }

  /** The whole clip's sound resampled along its time map, cached by what shapes it. */
  private resampledSound(
    clip: Clip,
    source: HeardPiece,
    sourceAt: (local: number) => number,
  ): AudioBuffer | undefined {
    const ctx = this.context();
    if (!ctx) return undefined;
    const key = JSON.stringify([
      source.url,
      clip.sourceStart,
      clip.sourceEnd,
      clip.end - clip.start,
      clip.speed ?? 1,
      clip.speedRamp ?? null,
    ]);
    const cached = this.resampled.get(key);
    if (cached) {
      this.resampled.delete(key);
      this.resampled.set(key, cached);
      return cached.buffer;
    }
    const { buffer: heard } = source;
    const frames = Math.max(1, Math.ceil((clip.end - clip.start) * heard.sampleRate));
    const buffer = ctx.createBuffer(heard.numberOfChannels, frames, heard.sampleRate);
    for (let channel = 0; channel < heard.numberOfChannels; channel += 1) {
      buffer.copyToChannel(
        resampleAlong(
          heard.getChannelData(channel),
          heard.sampleRate,
          clip.sourceStart - source.startSec,
          sourceAt,
          0,
          frames,
        ),
        channel,
      );
    }
    this.remember(key, clip.assetId, buffer);
    return buffer;
  }

  private remember(key: string, assetId: string, buffer: AudioBuffer): void {
    const bytes = bytesOf(buffer);
    for (const [oldest, entry] of this.resampled) {
      if (this.resampledBytes + bytes <= MAX_RESAMPLED_BYTES) break;
      this.resampled.delete(oldest);
      this.resampledBytes -= bytesOf(entry.buffer);
    }
    this.resampled.set(key, { assetId, buffer });
    this.resampledBytes += bytes;
  }
}

/** The held stretches a clip plays from: any for most, the one with all of it for some. */
function piecesFor(clip: Clip, held: HeldSound): readonly SoundPiece[] {
  if (!readsWhole(clip)) return held.pieces;
  const all = { startSec: clip.sourceStart, endSec: Math.min(clip.sourceEnd, held.seconds) };
  return held.pieces.filter((piece) => spanContains(piece, all)).slice(0, 1);
}

/** The level the export reads a source at: a mono file reaches the mix at -3 dB per channel. */
function inputGainOf(buffer: AudioBuffer): number {
  return buffer.numberOfChannels === 1 ? (exportStereoWeights(1)?.[0][0] ?? 1) : 1;
}

async function defaultFetchBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load audio ${url}: ${response.status}`);
  return response.arrayBuffer();
}

function scaled(curve: Float32Array, factor: number): Float32Array {
  if (factor === 1) return curve;
  for (let i = 0; i < curve.length; i += 1) curve[i] = curve[i]! * factor;
  return curve;
}
