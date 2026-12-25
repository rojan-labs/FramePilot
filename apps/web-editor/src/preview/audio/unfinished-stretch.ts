/**
 * A stretch of a source's sound decoded a piece at a time, so that between two pieces something
 * more urgent can be decoded, and this taken up again where it was left.
 *
 * All pieces go into the one buffer the stretch will be held in: a clip's sound in two buffers
 * would restart its channel strip between them. They meet on whole frames, counted from the
 * source's start, and `decodeInto` primes each from the packet before it, as it does any stretch
 * from the middle of a file; so a join leaves no trace in the samples.
 *
 * The buffer is not to be played before it is complete: sound handed to a node may no longer be
 * written. What is needed sooner is copied out.
 */
import type { SoundStretches } from './sound-stretches.js';
import type { SourceSpan } from './sound-window.js';

/** A decoded stretch of a source. `endSec` is `Infinity` when it reaches the source's end. */
export interface SoundPiece extends SourceSpan {
  readonly buffer: AudioBuffer;
}

/**
 * The most decoded in one go, and so what a jump waits for before its own sound is decoded. On an
 * M1 Pro a second of sound takes 2.5 ms, 4.3 ms when its rate is converted: 30 and 52 ms for a
 * piece, then 28 and 47 ms for what plays at the new place (`soundLeadsAt`, 11 s with its handles).
 * That is a tenth of a second at most, and a fifth on a machine half as fast. No shorter: the 11 s
 * are to be one piece, and each piece costs a decoder and a packet decoded to prime it.
 */
const PIECE_SEC = 12;

/** Frames `[from, to)` of a source, which `buffer` holds from its frame `at` on. */
interface DecodedFrames {
  readonly from: number;
  readonly to: number;
  readonly buffer: AudioBuffer;
  readonly at: number;
}

/** What a held piece has decoded, for {@link UnfinishedStretch.take}. */
export function framesOf({ startSec, buffer }: SoundPiece): DecodedFrames {
  const from = Math.round(startSec * buffer.sampleRate);
  return { from, to: from + buffer.length, buffer, at: 0 };
}

export class UnfinishedStretch {
  /** Frames of the source still to decode, in order. */
  private missing: { from: number; to: number }[];

  private constructor(
    private readonly ctx: BaseAudioContext,
    private readonly sound: SoundStretches,
    private readonly buffer: AudioBuffer,
    private readonly first: number,
    private readonly last: number,
  ) {
    this.missing = [{ from: first, to: last }];
  }

  /** Begin `span` on whole frames: nothing when it starts past the source's end. */
  static begin(
    ctx: BaseAudioContext,
    sound: SoundStretches,
    span: SourceSpan,
  ): UnfinishedStretch | undefined {
    const first = Math.max(0, Math.floor(span.startSec * ctx.sampleRate));
    const last = Math.min(sound.length, Math.ceil(span.endSec * ctx.sampleRate));
    if (last <= first) return undefined;
    const buffer = ctx.createBuffer(sound.numberOfChannels, last - first, ctx.sampleRate);
    return new UnfinishedStretch(ctx, sound, buffer, first, last);
  }

  get complete(): boolean {
    return this.missing.length === 0;
  }

  /** Copy what is missing and `decoded` has, instead of decoding it. */
  take(decoded: DecodedFrames): void {
    this.missing = this.missing.flatMap((gap) => {
      const from = Math.max(gap.from, decoded.from);
      const to = Math.min(gap.to, decoded.to);
      if (to <= from) return [gap];
      const start = decoded.at + from - decoded.from;
      copyFrames(decoded.buffer, start, start + to - from, this.buffer, from - this.first);
      return [
        { from: gap.from, to: from },
        { from: to, to: gap.to },
      ].filter((left) => left.from < left.to);
    });
  }

  /**
   * Decode the next missing piece.
   *
   * @param wanted - Asked while decoding; `false` abandons the piece, not what was there before.
   * @returns Whether it was decoded, not abandoned.
   * @throws Error when the file cannot be read or decoded.
   */
  async decodePiece(wanted: () => boolean): Promise<boolean> {
    const gap = this.missing[0];
    if (!gap) return true;
    const { from } = gap;
    const to = Math.min(gap.to, from + PIECE_SEC * this.ctx.sampleRate);
    if (!(await this.sound.decodeInto(this.buffer, from - this.first, from, to, wanted))) {
      return false;
    }
    if (to === gap.to) this.missing.shift();
    else gap.from = to;
    return true;
  }

  /** The stretch, once {@link complete}. */
  finished(): SoundPiece {
    return this.pieceOf(this.buffer, this.first, this.last);
  }

  /** What is decoded so far. */
  decoded(): DecodedFrames[] {
    const parts: DecodedFrames[] = [];
    let from = this.first;
    for (const gap of [...this.missing, { from: this.last, to: this.last }]) {
      if (gap.from > from) {
        parts.push({ from, to: gap.from, buffer: this.buffer, at: from - this.first });
      }
      from = gap.to;
    }
    return parts;
  }

  /** Copies of what is decoded so far inside `spans`, to hold when the stretch is given up. */
  decodedWithin(spans: readonly SourceSpan[]): SoundPiece[] {
    const rate = this.ctx.sampleRate;
    return this.decoded().flatMap((part) =>
      spans.flatMap((span) => {
        const from = Math.max(part.from, Math.floor(span.startSec * rate));
        const to = Math.min(part.to, Math.ceil(span.endSec * rate));
        if (to <= from) return [];
        const copy = this.ctx.createBuffer(this.buffer.numberOfChannels, to - from, rate);
        copyFrames(this.buffer, from - this.first, to - this.first, copy, 0);
        return [this.pieceOf(copy, from, to)];
      }),
    );
  }

  private pieceOf(buffer: AudioBuffer, from: number, to: number): SoundPiece {
    const rate = this.ctx.sampleRate;
    return {
      buffer,
      startSec: from / rate,
      endSec: to === this.sound.length ? Infinity : to / rate,
    };
  }
}

/** Copy frames `[from, to)` of `source` into `target`, from its frame `at` on. */
function copyFrames(
  source: AudioBuffer,
  from: number,
  to: number,
  target: AudioBuffer,
  at: number,
): void {
  for (let channel = 0; channel < target.numberOfChannels; channel += 1) {
    target.copyToChannel(source.getChannelData(channel).subarray(from, to), channel, at);
  }
}
