/**
 * The decoded sound the monitor holds: for footage and audio files alike, within one byte budget.
 *
 * Held are the stretches the programme plays around the playhead (`sound-window.ts`). When the
 * playhead nears the end of what is held, or jumps out of it, what is missing is read from the file
 * and decoded: only that, for the files `sound-stretches.ts` can decode in part, so what is in
 * memory on top of the budget is the stretch being decoded. `decodeAudioData` only decodes a whole
 * file; one it is left to is read and decoded whole, the stretches are copied out, and the rest is
 * let go.
 *
 * One file at a time, in the order the programme needs the sound: first what the next moments play
 * of every source, then the rest of the window, nearest source first. Going by file alone, a cut to
 * another source just after the playhead would wait, silent, for minutes of the first one.
 *
 * While everything the timeline places fits the budget whole, everything is kept whole.
 */
import { createLogger } from '@framepilot/shared-types';
import { exportStereoWeights, mixToStereo } from './clip-audio.js';
import type { OpenSoundStretches, SoundStretches } from './sound-stretches.js';
import {
  merged,
  nearestFirst,
  soundLeadsAt,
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
  /** Too large to read whole: its sound is decoded in stretches or not at all. */
  readonly tooLargeToReadWhole?: boolean | undefined;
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
  /** Decodes part of `url`; `null` when only the whole file can be, absent before it is opened. */
  stretches?: SoundStretches | null | undefined;
  /** Bytes a second of its decoded sound takes, once known. */
  bytesPerSecond?: number;
  /** Kept when `url` changes, until the new file is decoded: a proxy carries the same sound. */
  held?: HeldSound;
}

/** Sound to decode next: these stretches of a source. */
interface SoundRequest {
  readonly assetId: string;
  readonly spans: readonly SourceSpan[];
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
    private readonly openStretches: OpenSoundStretches,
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
      const sameFile = known?.url === source.url;
      const unusable = sameFile && known.unusable === 'no-sound' ? known.unusable : undefined;
      const stretches = sameFile && known.unusable !== 'unreadable' ? known.stretches : undefined;
      this.sources.set(assetId, { ...known, ...source, unusable, stretches });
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
    const seconds = this.lengthOf(source.stretches) ?? source.held?.seconds ?? source.seconds;
    const bytesPerSecond =
      source.bytesPerSecond ??
      (this.context()?.sampleRate ?? 0) * HELD_CHANNELS * Float32Array.BYTES_PER_ELEMENT;
    const held = spans.reduce(
      (total, span) => total + Math.max(0, Math.min(span.endSec, seconds) - span.startSec),
      0,
    );
    return held * bytesPerSecond;
  };

  /** The length, in seconds, of sound that can be decoded in stretches. */
  private lengthOf(stretches: SoundStretches | null | undefined): number | undefined {
    const ctx = this.context();
    return stretches && ctx ? stretches.length / ctx.sampleRate : undefined;
  }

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

  /**
   * The nearest source whose sound for the next moments is missing, or none. Asked again after
   * each decode, because the playhead has moved: the window keeps the order it was planned in.
   *
   * A file that can only be decoded whole takes seconds, so it waits for those that can be decoded
   * in part; when the playhead is on it, only for the others the playhead is on.
   */
  private nextLead(): SoundRequest | undefined {
    if (!this.window) return undefined;
    const due = soundLeadsAt(this.window, this.needs, this.atSec).filter(({ assetId, spans }) => {
      const source = this.sources.get(assetId);
      // Another file's sound for the asset still plays: its replacement can wait for the window.
      return source && !source.unusable && uncovered(source.held, spans).length > 0;
    });
    const inPart = due.filter(({ assetId }) => this.sources.get(assetId)?.stretches !== null);
    return (
      inPart.find(({ playing }) => playing) ??
      due.find(({ playing }) => playing) ??
      inPart[0] ??
      due[0]
    );
  }

  /** The nearest source the window asks for and does not have, or none. */
  private nextOfWindow(): SoundRequest | undefined {
    for (const [assetId, spans] of this.window?.spans ?? []) {
      const source = this.sources.get(assetId);
      if (source && !source.unusable && missingOf(source, spans).length > 0) {
        return { assetId, spans };
      }
    }
    return undefined;
  }

  // --- decoding ------------------------------------------------------------------------------

  private async fill(): Promise<void> {
    this.filling = true;
    try {
      while (!this.disposed) {
        const next = this.nextLead() ?? this.nextOfWindow();
        const ctx = this.context();
        if (!next || !ctx) return;
        const { assetId } = next;
        const { stretches, tooLargeToReadWhole, url } = this.sources.get(assetId)!;
        if (stretches === undefined) await this.open(ctx, assetId, url);
        else if (stretches) await this.decodeStretches(ctx, next, url, stretches);
        else if (!tooLargeToReadWhole) await this.decodeWhole(ctx, assetId, url);
        else this.giveUp(assetId, url, 'no-sound', new Error('Too large to be read whole.'));
      }
    } finally {
      this.filling = false;
    }
  }

  /** The asset, unless the project moved on meanwhile: to another file for it, or none. */
  private current(assetId: string, url: string): SourceState | undefined {
    const source = this.sources.get(assetId);
    return !this.disposed && source?.url === url ? source : undefined;
  }

  /** Find out whether `url` can be decoded in stretches, and what it holds if so. */
  private async open(ctx: BaseAudioContext, assetId: string, url: string): Promise<void> {
    let opened: Awaited<ReturnType<OpenSoundStretches>>;
    try {
      opened = await this.openStretches(ctx, url);
    } catch (err) {
      this.stretchesFailed(assetId, url, err);
      return;
    }
    const source = this.current(assetId, url);
    if (!source) return;
    if (opened === 'no-sound') {
      this.giveUp(assetId, url, 'no-sound', new Error('The file has no sound track.'));
      return;
    }
    source.stretches = opened ?? null;
    if (!opened) return;
    this.learned(source, this.lengthOf(opened) ?? 0, opened.numberOfChannels * ctx.sampleRate);
    this.plan();
  }

  /** Take on a source's real length and samples a second, which the window was only told. */
  private learned(source: SourceState, seconds: number, samplesPerSecond: number): void {
    // Longer than the project said: the window was fitted to too little.
    if (seconds > source.seconds + 1) this.window = undefined;
    source.bytesPerSecond = samplesPerSecond * Float32Array.BYTES_PER_ELEMENT;
  }

  /**
   * Decode what is asked of a source and not held. Between two spans, sound the next moments lack
   * goes first: what is decoded by then is held, and the rest is asked for again.
   */
  private async decodeStretches(
    ctx: BaseAudioContext,
    { assetId, spans }: SoundRequest,
    url: string,
    stretches: SoundStretches,
  ): Promise<void> {
    const started = performance.now();
    const asked = this.sources.get(assetId)!;
    const missing = withHeldAround(missingOf(asked, spans), asked);
    // What another file still plays for the asset is only given up for all of the new one's.
    const replacing = asked.held !== undefined && asked.held.url !== url;
    // A playhead that has moved away since needs other sound first.
    const wanted = (): boolean =>
      this.current(assetId, url) !== undefined &&
      (this.window?.spans.get(assetId) ?? []).some((span) =>
        missing.some((asked) => spansMeet(asked, span)),
      );
    const decoded: SoundPiece[] = [];
    try {
      for (const span of missing) {
        if (decoded.length > 0 && !replacing && this.nextLead()) break;
        const { held } = this.current(assetId, url) ?? {};
        const near = held?.url === url ? held.pieces : [];
        const piece = await decodedPiece(ctx, stretches, span, near, wanted);
        if (piece === 'abandoned') return;
        if (piece) decoded.push(piece);
      }
    } catch (err) {
      this.stretchesFailed(assetId, url, err);
      return;
    }
    const source = this.current(assetId, url);
    if (!source) return;
    const kept = (source.held?.url === url ? source.held.pieces : []).filter(
      (piece) => !decoded.some((taken) => spansMeet(taken, piece)),
    );
    source.held = {
      url,
      seconds: stretches.length / ctx.sampleRate,
      pieces: [...kept, ...decoded].sort((a, b) => a.startSec - b.startSec),
    };
    this.arrived(assetId, started);
  }

  /** Leave a file to `decodeAudioData`, which may still do; if that fails too, it says why. */
  private stretchesFailed(assetId: string, url: string, err: unknown): void {
    const source = this.current(assetId, url);
    if (!source) return;
    source.stretches = null;
    if (source.tooLargeToReadWhole) {
      this.giveUp(assetId, url, 'unreadable', err);
      return;
    }
    log.warn('sound could not be decoded in stretches; reading the whole file', {
      assetId,
      message: messageOf(err),
    });
  }

  /** Hold what the window asks of a source that was just decoded, and say so. */
  private arrived(assetId: string, started: number): void {
    this.release();
    log.debug('source sound decoded', {
      assetId,
      ms: Math.round(performance.now() - started),
      heldMegabytes: Math.round(this.heldBytes / (1024 * 1024)),
    });
    this.onChange();
  }

  private async decodeWhole(ctx: BaseAudioContext, assetId: string, url: string): Promise<void> {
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
    const source = this.current(assetId, url);
    if (!source) return;
    this.learned(source, buffer.duration, buffer.numberOfChannels * buffer.sampleRate);
    source.held = {
      url,
      seconds: buffer.duration,
      pieces: [{ startSec: 0, endSec: Infinity, buffer }],
    };
    this.plan();
    this.arrived(assetId, started);
  }

  private giveUp(
    assetId: string,
    url: string,
    unusable: 'no-sound' | 'unreadable',
    err: unknown,
  ): void {
    const source = this.current(assetId, url);
    if (!source) return;
    source.unusable = unusable;
    const details = {
      assetId,
      why: unusable,
      message: messageOf(err),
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

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function spansMeet(a: SourceSpan, b: SourceSpan): boolean {
  return a.startSec < b.endSec && b.startSec < a.endSec;
}

/**
 * `spans` grown over the held pieces they meet, so the new pieces replace those whole: a piece is
 * copied, not decoded, and what it holds outside `spans` is not lost.
 */
function withHeldAround(
  spans: readonly SourceSpan[],
  { held, url }: SourceState,
): readonly SourceSpan[] {
  const pieces = held?.url === url ? held.pieces : [];
  return merged(
    spans.map((span) => {
      const met = [span, ...pieces.filter((piece) => spansMeet(piece, span))];
      return {
        startSec: Math.min(...met.map(({ startSec }) => startSec)),
        endSec: Math.max(...met.map(({ endSec }) => endSec)),
      };
    }),
  );
}

/** The `spans` of a source that no held piece of its current file covers. */
function missingOf(source: SourceState, spans: readonly SourceSpan[]): readonly SourceSpan[] {
  return source.held?.url === source.url ? uncovered(source.held, spans) : spans;
}

/** The `spans` no held piece covers, whichever file it is from. */
function uncovered(
  held: HeldSound | undefined,
  spans: readonly SourceSpan[],
): readonly SourceSpan[] {
  if (!held) return spans;
  return spans.filter(
    ({ startSec, endSec }) =>
      startSec < held.seconds &&
      !held.pieces.some((piece) =>
        spanContains(piece, { startSec, endSec: Math.min(endSec, held.seconds) }),
      ),
  );
}

/**
 * `span` as one piece, on whole samples: a clip's sound in two buffers would restart its channel
 * strip between them. What `near` already holds of it is copied, and only the rest is decoded.
 *
 * @returns Nothing when `span` starts past the source's end.
 */
async function decodedPiece(
  ctx: BaseAudioContext,
  stretches: SoundStretches,
  span: SourceSpan,
  near: readonly SoundPiece[],
  wanted: () => boolean,
): Promise<SoundPiece | 'abandoned' | undefined> {
  const rate = ctx.sampleRate;
  const first = Math.max(0, Math.floor(span.startSec * rate));
  const last = Math.min(stretches.length, Math.ceil(span.endSec * rate));
  if (last <= first) return undefined;
  const buffer = ctx.createBuffer(stretches.numberOfChannels, last - first, rate);
  const gaps: { from: number; to: number }[] = [];
  let at = first;
  for (const piece of near) {
    const pieceFirst = Math.round(piece.startSec * rate);
    const from = Math.max(at, pieceFirst);
    const to = Math.min(last, pieceFirst + piece.buffer.length);
    if (to <= from) continue;
    if (from > at) gaps.push({ from: at, to: from });
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const held = piece.buffer
        .getChannelData(channel)
        .subarray(from - pieceFirst, to - pieceFirst);
      buffer.copyToChannel(held, channel, from - first);
    }
    at = to;
  }
  if (at < last) gaps.push({ from: at, to: last });
  for (const { from, to } of gaps) {
    if (!(await stretches.decodeInto(buffer, from - first, from, to, wanted))) return 'abandoned';
  }
  return {
    buffer,
    startSec: first / rate,
    endSec: last === stretches.length ? Infinity : last / rate,
  };
}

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
  mixToStereo(
    weights,
    Array.from({ length: channels }, (_, c) => decoded.getChannelData(c)),
    decoded.length,
    [stereo.getChannelData(0), stereo.getChannelData(1)],
  );
  return stereo;
}

/** Bytes of samples `buffer` holds. */
export function bytesOf(buffer: AudioBuffer): number {
  return buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
}
