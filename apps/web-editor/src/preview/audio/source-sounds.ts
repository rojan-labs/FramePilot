/**
 * The decoded sound the monitor holds: for footage and audio files alike, within one byte budget.
 *
 * `decodeAudioData` only decodes a whole file, so a file is read and decoded whole, the stretches
 * the programme plays around the playhead (`sound-window.ts`) are copied out of it, and the rest
 * is let go. When the playhead nears the end of what is held, or jumps out of it, the file is read
 * again: on the desktop that is a local disk read. One file at a time, nearest need first, so no
 * more than one whole file is ever in memory on top of the budget.
 *
 * While everything the timeline places fits the budget whole, everything is kept whole.
 */
import { createLogger } from '@framepilot/shared-types';
import { exportStereoWeights } from './clip-audio.js';
import {
  nearestFirst,
  soundWindowAt,
  spanContains,
  windowServes,
  type SoundNeed,
  type SoundWindow,
  type SourceSpan,
} from './sound-window.js';

const log = createLogger('preview:source-sounds');

/**
 * Decoded sound held for the programme: 11.6 minutes at 48 kHz stereo. The same figure as the
 * resampled-sound cache and the older engine's admission limit (`MAX_WEBCODECS_DECODED_AUDIO_BYTES`).
 */
export const DECODED_SOUND_BUDGET_BYTES = 256 * 1024 * 1024;

/** The export mixes in stereo, and a source with more channels is folded to it when decoded. */
const HELD_CHANNELS = 2;

/** A file the timeline takes sound from. */
export interface SoundSource {
  readonly url: string;
  /** How long it is expected to be, until it is decoded. */
  readonly seconds: number;
  /** Footage often has no sound track, which is not worth a warning; an audio file always has. */
  readonly kind: 'video' | 'audio';
}

/** A decoded stretch of a source. `endSec` is `Infinity` when it reaches the source's end. */
export interface SoundPiece extends SourceSpan {
  readonly buffer: AudioBuffer;
}

/** What is held of a source. */
export interface HeldSound {
  /** The file it was decoded from. */
  readonly url: string;
  /** The whole source's length. */
  readonly seconds: number;
  readonly pieces: readonly SoundPiece[];
}

interface SourceState extends SoundSource {
  /**
   * Why `url` is not worth reading: it holds no sound (final for that file), or it could not be
   * read (asked again when the project next changes).
   */
  unusable?: 'no-sound' | 'unreadable' | undefined;
  /** Bytes a second of its decoded sound takes, once known. */
  bytesPerSecond?: number;
  /** Kept when `url` changes, until the new file is decoded: a proxy carries the same sound. */
  held?: HeldSound;
}

export class SourceSounds {
  private readonly sources = new Map<string, SourceState>();
  private window: SoundWindow | undefined;
  /** What the last {@link follow} asked for, to plan again when a decode corrects an estimate. */
  private needs: readonly SoundNeed[] = [];
  private atSec = 0;
  private filling = false;
  private filled: Promise<void> = Promise.resolve();
  private disposed = false;

  /**
   * @param onChange - What is held changed: scheduled sound must be handed over, both to play
   *   what arrived and to let go of what was dropped (a scheduled node keeps its buffer alive).
   */
  constructor(
    private readonly context: () => BaseAudioContext | undefined,
    private readonly fetchBytes: (url: string) => Promise<ArrayBuffer>,
    private readonly onChange: () => void,
    private readonly budgetBytes: number,
  ) {}

  /** The files the timeline places, by asset id. What is held of any other is released. */
  setSources(sources: ReadonlyMap<string, SoundSource>): void {
    for (const assetId of [...this.sources.keys()]) {
      if (!sources.has(assetId)) this.sources.delete(assetId);
    }
    for (const [assetId, source] of sources) {
      const known = this.sources.get(assetId);
      const unusable =
        known?.url === source.url && known.unusable === 'no-sound' ? known.unusable : undefined;
      this.sources.set(assetId, { ...known, ...source, unusable });
    }
  }

  /**
   * Keep the sound a playhead at `atSec` needs now and next, and release what does not fit beside
   * it. Cheap when nothing has to change.
   *
   * @param needs - The clips the programme plays, in any order.
   */
  follow(needs: readonly SoundNeed[], atSec: number): void {
    if (this.disposed) return;
    this.needs = needs;
    this.atSec = atSec;
    this.plan();
    if (this.release()) this.onChange();
    if (!this.filling) this.filled = this.fill();
  }

  /** Settles once everything the last {@link follow} asked for is held (or cannot be). */
  settled(): Promise<void> {
    return this.filled;
  }

  held(assetId: string): HeldSound | undefined {
    return this.sources.get(assetId)?.held;
  }

  /** Bytes of decoded sound held now. */
  get heldBytes(): number {
    let bytes = 0;
    for (const { held } of this.sources.values()) {
      for (const { buffer } of held?.pieces ?? []) bytes += bytesOf(buffer);
    }
    return bytes;
  }

  dispose(): void {
    this.disposed = true;
    this.sources.clear();
    this.window = undefined;
  }

  // --- planning ------------------------------------------------------------------------------

  /** Move the window if it no longer serves the playhead; it stays put while it does. */
  private plan(): void {
    const { needs, atSec, window } = this;
    if (this.fitsWhole()) {
      this.window = this.wholeWindow(needs, atSec);
    } else if (!window || window.untilSec === Infinity || !windowServes(window, needs, atSec)) {
      this.window = soundWindowAt(needs, atSec, this.budgetBytes, this.spanBytes);
    }
  }

  private readonly spanBytes = (assetId: string, spans: readonly SourceSpan[]): number => {
    const source = this.sources.get(assetId);
    if (!source || (source.unusable && !source.held)) return 0;
    const seconds = source.held?.seconds ?? source.seconds;
    const bytesPerSecond =
      source.bytesPerSecond ??
      (this.context()?.sampleRate ?? 0) * HELD_CHANNELS * Float32Array.BYTES_PER_ELEMENT;
    const held = spans.reduce(
      (total, span) => total + Math.max(0, Math.min(span.endSec, seconds) - span.startSec),
      0,
    );
    return held * bytesPerSecond;
  };

  private fitsWhole(): boolean {
    let bytes = 0;
    for (const assetId of this.sources.keys()) bytes += this.spanBytes(assetId, WHOLE);
    return bytes <= this.budgetBytes;
  }

  private wholeWindow(needs: readonly SoundNeed[], atSec: number): SoundWindow {
    const spans = new Map<string, readonly SourceSpan[]>();
    for (const { assetId } of nearestFirst(needs, atSec)) spans.set(assetId, WHOLE);
    for (const assetId of this.sources.keys()) spans.set(assetId, WHOLE);
    return { fromSec: 0, untilSec: Infinity, refillAtSec: Infinity, spans };
  }

  // --- holding -------------------------------------------------------------------------------

  /** Cut what is held down to the window. @returns Whether anything was let go. */
  private release(): boolean {
    let changed = false;
    for (const [assetId, source] of this.sources) {
      if (!source.held) continue;
      const pieces = this.cut(source.held.pieces, this.window?.spans.get(assetId) ?? []);
      if (
        pieces.length === source.held.pieces.length &&
        pieces.every((piece, i) => piece === source.held?.pieces[i])
      ) {
        continue;
      }
      source.held = { ...source.held, pieces };
      changed = true;
    }
    return changed;
  }

  /** The parts of `pieces` inside `spans`. */
  private cut(pieces: readonly SoundPiece[], spans: readonly SourceSpan[]): SoundPiece[] {
    const ctx = this.context();
    if (!ctx) return [];
    return pieces.flatMap((piece) =>
      spans.map((span) => partOf(ctx, piece, span)).filter((part) => part !== undefined),
    );
  }

  /** The nearest source the window asks for and does not have, or none. */
  private nextMissing(): string | undefined {
    for (const [assetId, spans] of this.window?.spans ?? []) {
      const source = this.sources.get(assetId);
      if (!source || source.unusable) continue;
      const { held } = source;
      if (!held || held.url !== source.url) return assetId;
      const missing = spans.some(
        ({ startSec, endSec }) =>
          startSec < held.seconds &&
          !held.pieces.some((piece) =>
            spanContains(piece, { startSec, endSec: Math.min(endSec, held.seconds) }),
          ),
      );
      if (missing) return assetId;
    }
    return undefined;
  }

  // --- decoding ------------------------------------------------------------------------------

  private async fill(): Promise<void> {
    this.filling = true;
    try {
      while (!this.disposed) {
        const assetId = this.nextMissing();
        const ctx = this.context();
        if (assetId === undefined || !ctx) return;
        await this.decode(ctx, assetId);
      }
    } finally {
      this.filling = false;
    }
  }

  private async decode(ctx: BaseAudioContext, assetId: string): Promise<void> {
    const { url } = this.sources.get(assetId)!;
    const started = performance.now();
    let bytes: ArrayBuffer;
    try {
      bytes = await this.fetchBytes(url);
    } catch (err) {
      this.giveUp(assetId, url, 'unreadable', err);
      return;
    }
    let buffer: AudioBuffer;
    try {
      buffer = foldedToStereo(ctx, await ctx.decodeAudioData(bytes));
    } catch (err) {
      this.giveUp(assetId, url, 'no-sound', err);
      return;
    }
    // The project may have moved on meanwhile: another file for the asset, or no use for it.
    const source = this.sources.get(assetId);
    if (this.disposed || source?.url !== url) return;
    // Longer than the project said: the window was fitted to too little.
    if (buffer.duration > source.seconds + 1) this.window = undefined;
    source.bytesPerSecond = bytesOf(buffer) / buffer.duration;
    source.held = {
      url,
      seconds: buffer.duration,
      pieces: [{ startSec: 0, endSec: Infinity, buffer }],
    };
    this.plan();
    this.release();
    log.debug('source sound decoded', {
      assetId,
      seconds: Math.round(buffer.duration),
      ms: Math.round(performance.now() - started),
      heldMegabytes: Math.round(this.heldBytes / (1024 * 1024)),
    });
    this.onChange();
  }

  private giveUp(
    assetId: string,
    url: string,
    unusable: 'no-sound' | 'unreadable',
    err: unknown,
  ): void {
    const source = this.sources.get(assetId);
    if (this.disposed || source?.url !== url) return;
    source.unusable = unusable;
    const details = {
      assetId,
      why: unusable,
      message: err instanceof Error ? err.message : String(err),
    };
    // It plays as silence in the monitor; the export will say why.
    if (unusable === 'no-sound' && source.kind === 'video') {
      log.debug('footage has no sound the monitor can decode', details);
    } else {
      log.warn('no sound for the monitor from a source', details);
    }
  }
}

const WHOLE: readonly SourceSpan[] = [{ startSec: 0, endSec: Infinity }];

/**
 * The part of `piece` inside `span`, on whole samples: the piece itself when that is all of it,
 * a copy when it is less (a view would keep the rest in memory), nothing when they do not meet.
 */
function partOf(
  ctx: BaseAudioContext,
  piece: SoundPiece,
  span: SourceSpan,
): SoundPiece | undefined {
  const { buffer } = piece;
  const rate = buffer.sampleRate;
  const first = Math.max(0, Math.floor((span.startSec - piece.startSec) * rate));
  const last = Math.min(buffer.length, Math.ceil((span.endSec - piece.startSec) * rate));
  if (last <= first) return undefined;
  if (first === 0 && last === buffer.length) return piece;
  const part = ctx.createBuffer(buffer.numberOfChannels, last - first, rate);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    part.copyToChannel(buffer.getChannelData(channel).subarray(first, last), channel);
  }
  return {
    buffer: part,
    startSec: piece.startSec + first / rate,
    endSec: last === buffer.length ? piece.endSec : piece.startSec + last / rate,
  };
}

/**
 * A source of more than two channels as the export's stereo (`exportStereoWeights`), so what is
 * held never costs more than stereo. Mono stays one channel, read at -3 dB where it is played.
 */
function foldedToStereo(ctx: BaseAudioContext, decoded: AudioBuffer): AudioBuffer {
  const channels = decoded.numberOfChannels;
  const weights = exportStereoWeights(channels);
  if (!weights || channels <= HELD_CHANNELS) return decoded;
  const stereo = ctx.createBuffer(HELD_CHANNELS, decoded.length, decoded.sampleRate);
  const sources = Array.from({ length: channels }, (_, c) => decoded.getChannelData(c));
  weights.forEach((row, side) => {
    const out = new Float32Array(decoded.length);
    row.forEach((weight, c) => {
      if (weight === 0) return;
      const source = sources[c]!;
      for (let n = 0; n < out.length; n += 1) out[n] = out[n]! + weight * source[n]!;
    });
    stereo.copyToChannel(out, side);
  });
  return stereo;
}

/** Bytes of samples `buffer` holds. */
export function bytesOf(buffer: AudioBuffer): number {
  return buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
}
