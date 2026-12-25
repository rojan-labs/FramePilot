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
 * another source just after the playhead would wait, silent, for minutes of the first one. The rest
 * is decoded in pieces (`unfinished-stretch.ts`) and put aside between two of them when a jump
 * needs other sound; what is decoded of it is kept, so jumping about never starts it over.
 *
 * While everything the timeline places fits the budget whole, everything is kept whole. An audio
 * file is then decoded whole too, in one go: decoding it in parts would save no memory, and once it
 * is in, no jump waits for sound or has to join it late.
 */
import { createLogger } from '@framepilot/shared-types';
import { exportStereoWeights, mixToStereo } from './clip-audio.js';
import type { OpenedSound, OpenSoundStretches, SoundStretches } from './sound-stretches.js';
import {
  merged,
  LEAD_SEC,
  nearestFirst,
  SOON_SEC,
  soundLeadsAt,
  soundWindowAt,
  spanContains,
  spansMeet,
  windowServes,
  type SoundLead,
  type SoundNeed,
  type SoundWindow,
  type SourceSpan,
} from './sound-window.js';
import { framesOf, UnfinishedStretch, type SoundPiece } from './unfinished-stretch.js';

const log = createLogger('preview:source-sounds');

/**
 * Decoded sound held for the programme: 11.6 minutes at 48 kHz stereo. The same figure as the
 * resampled-sound cache and the older engine's admission limit (`MAX_WEBCODECS_DECODED_AUDIO_BYTES`).
 */
export const DECODED_SOUND_BUDGET_BYTES = 256 * 1024 * 1024;

/**
 * The longest lead decoded while the rest is put aside: 23 MB, for a clip at up to five times its
 * speed. A longer one is a clip that needs all its sound at once, and may take the whole budget
 * over again beside the rest's buffer.
 */
const LONGEST_LEAD_BESIDE_REST_SEC = 60;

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
  /**
   * Decodes part of `url`; `null` when only the whole file can be, `whole` when it is quicker while
   * everything is kept whole, absent before it is opened.
   */
  stretches?: SoundStretches | 'whole' | null | undefined;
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

/** Stretches of a source being decoded, a piece at a time. */
interface DecodeJob {
  readonly assetId: string;
  readonly url: string;
  readonly stretches: SoundStretches;
  /** What was asked for and not held, in the window's own spans. */
  readonly asked: readonly SourceSpan[];
  /** Still to begin: `asked`, grown over the held pieces it meets. */
  readonly ahead: SourceSpan[];
  readonly started: number;
  open?: UnfinishedStretch | undefined;
  /** Decoded and not held yet. */
  finished: SoundPiece[];
}

export class SourceSounds {
  private readonly sources = new Map<string, SourceState>();
  private window: SoundWindow | undefined;
  /** What the last {@link follow} asked for, to plan again when a decode corrects an estimate. */
  private needs: readonly SoundNeed[] = [];
  private atSec = 0;
  /** The rest of the window for one source, put aside while the next moments lack sound. */
  private rest: DecodeJob | undefined;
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
    this.rest = undefined;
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
  private lengthOf(stretches: SourceState['stretches']): number | undefined {
    const ctx = this.context();
    return isInPart(stretches) && ctx ? stretches.length / ctx.sampleRate : undefined;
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
   * The nearest source whose sound for the next `withinSec` is missing, or none. Asked again after
   * each decode, because the playhead has moved: the window keeps the order it was planned in.
   *
   * A file that can only be decoded whole takes seconds, so it waits for those that can be decoded
   * in part; when the playhead is on it, only for the others the playhead is on.
   */
  private nextLead(withinSec: number): SoundLead | undefined {
    if (!this.window) return undefined;
    const leads = soundLeadsAt(this.window, this.needs, this.atSec, withinSec);
    const due = leads.filter(({ assetId, spans }) => {
      const source = this.sources.get(assetId);
      // Another file's sound for the asset still plays: its replacement can wait for the window.
      return source && !source.unusable && uncovered(source.held, spans).length > 0;
    });
    const inPart = due.filter(({ assetId }) => {
      const stretches = this.sources.get(assetId)?.stretches;
      return stretches === undefined || isInPart(stretches);
    });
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
        const ctx = this.context();
        if (!ctx) return;
        if (this.rest && !this.isAskedFor(this.rest)) this.endRest();
        const lead = this.nextLead(LEAD_SEC);
        if (!lead && this.rest) {
          await this.decodeRest(ctx, this.rest);
          continue;
        }
        const next = lead ?? this.nextOfWindow();
        if (!next) return;
        const { assetId } = next;
        const { stretches, tooLargeToReadWhole, url } = this.sources.get(assetId)!;
        const outgrown = stretches === 'whole' && !this.fitsWhole();
        if (stretches === undefined || outgrown) await this.open(ctx, assetId, url);
        else if (isInPart(stretches) && lead) await this.decodeLead(ctx, lead, stretches);
        else if (isInPart(stretches)) {
          if (await this.readIndex(assetId, url, stretches)) {
            this.rest = this.jobFor(next, stretches);
          }
        } else if (!tooLargeToReadWhole) await this.decodeWhole(ctx, assetId, url);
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
    let opened: OpenedSound;
    try {
      opened = await this.openStretches(ctx, url, this.fitsWhole());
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
    if (!isInPart(opened)) return;
    this.learned(source, this.lengthOf(opened) ?? 0, opened.numberOfChannels * ctx.sampleRate);
    this.plan();
  }

  /**
   * Find where all of a source's sound is, once what plays next is decoded and before the rest is:
   * a jump then finds its sound at once, wherever it goes.
   *
   * @returns Whether to go on to the rest: not when the playhead needs other sound first.
   */
  private async readIndex(
    assetId: string,
    url: string,
    stretches: SoundStretches,
  ): Promise<boolean> {
    if (!stretches.readIndex) return true;
    try {
      return await stretches.readIndex(
        () => this.current(assetId, url) !== undefined && this.nextLead(SOON_SEC) === undefined,
      );
    } catch (err) {
      this.stretchesFailed(assetId, url, err);
      return false;
    }
  }

  /** Take on a source's real length and samples a second, which the window was only told. */
  private learned(source: SourceState, seconds: number, samplesPerSecond: number): void {
    // Longer than the project said: the window was fitted to too little.
    if (seconds > source.seconds + 1) this.window = undefined;
    source.bytesPerSecond = samplesPerSecond * Float32Array.BYTES_PER_ELEMENT;
  }

  /** What is asked of a source that can be decoded in stretches and is not held, as a job. */
  private jobFor(
    { assetId, spans }: SoundRequest,
    stretches: SoundStretches,
    most = Infinity,
  ): DecodeJob {
    const source = this.sources.get(assetId)!;
    const asked = missingOf(source, spans).slice(0, most);
    return {
      assetId,
      url: source.url,
      stretches,
      asked,
      ahead: [...withHeldAround(asked, source)],
      started: performance.now(),
      finished: [],
    };
  }

  /**
   * Decode sound the next moments lack: the first span of it, after which the next is asked for,
   * from where the playhead is by then.
   */
  private async decodeLead(
    ctx: BaseAudioContext,
    lead: SoundLead,
    stretches: SoundStretches,
  ): Promise<void> {
    // All the spans when another file's sound still plays for the asset: it goes when they are held.
    const most = this.playsOldFile(lead.assetId) ? Infinity : 1;
    if (lead.spans.some((span) => span.endSec - span.startSec > LONGEST_LEAD_BESIDE_REST_SEC)) {
      this.endRest();
    }
    const job = this.jobFor(lead, stretches, most);
    const elsewhere = (): boolean => {
      const due = this.nextLead(SOON_SEC);
      if (!due || this.playsOldFile(job.assetId)) return false;
      return due.assetId !== job.assetId || !anyMeet(due.spans, job.asked);
    };
    const outcome = await this.decodePieces(ctx, job, elsewhere);
    if (outcome === 'done') this.hold(job, job.finished);
    else if (outcome === 'put aside') this.holdDecoded(job);
  }

  /** Decode on at the rest of the window, until it is done or the playhead needs other sound. */
  private async decodeRest(ctx: BaseAudioContext, job: DecodeJob): Promise<void> {
    const outcome = await this.decodePieces(
      ctx,
      job,
      () => !this.isAskedFor(job) || this.nextLead(SOON_SEC) !== undefined,
    );
    if (outcome === 'abandoned') return;
    if (outcome === 'done') this.rest = undefined;
    else if (job.finished.length === 0 || this.playsOldFile(job.assetId)) return;
    this.hold(job, job.finished);
    job.finished = [];
  }

  /**
   * Decode a job a piece at a time, until it is done or there is something else to do first.
   *
   * @param yields - Asked after each piece: whether to put the job aside. It can be taken up again.
   */
  private async decodePieces(
    ctx: BaseAudioContext,
    job: DecodeJob,
    yields: () => boolean,
  ): Promise<'done' | 'put aside' | 'abandoned'> {
    const { assetId, url, stretches } = job;
    // A playhead that has moved away since needs other sound first.
    const wanted = (): boolean =>
      this.current(assetId, url) !== undefined &&
      anyMeet(this.window?.spans.get(assetId) ?? [], job.asked);
    try {
      while (job.open || job.ahead.length > 0) {
        job.open ??= UnfinishedStretch.begin(ctx, stretches, job.ahead.shift()!);
        if (!job.open) continue;
        this.takeDecoded(job.open, assetId, url);
        const decoding = !job.open.complete;
        if (decoding && !(await job.open.decodePiece(wanted))) return 'abandoned';
        if (job.open.complete) {
          job.finished.push(job.open.finished());
          job.open = undefined;
        }
        if (decoding && (job.open || job.ahead.length > 0) && yields()) return 'put aside';
      }
      return 'done';
    } catch (err) {
      this.stretchesFailed(assetId, url, err);
      return 'abandoned';
    }
  }

  /** Copy into `stretch` what is decoded of it already: held, or in the rest put aside. */
  private takeDecoded(stretch: UnfinishedStretch, assetId: string, url: string): void {
    const { held } = this.sources.get(assetId) ?? {};
    const pieces = held?.url === url ? held.pieces : [];
    for (const piece of pieces) stretch.take(framesOf(piece));
    const { rest } = this;
    if (rest?.assetId !== assetId || rest.url !== url || rest.open === stretch) return;
    for (const piece of rest.finished) stretch.take(framesOf(piece));
    for (const part of rest.open?.decoded() ?? []) stretch.take(part);
  }

  /** Whether the window still asks for exactly what `job` decodes, of the same file. */
  private isAskedFor({ assetId, url, stretches, asked }: DecodeJob): boolean {
    if (this.current(assetId, url)?.stretches !== stretches) return false;
    const spans = this.window?.spans.get(assetId) ?? [];
    return asked.every(({ startSec, endSec }) =>
      spans.some((span) => span.startSec === startSec && span.endSec === endSec),
    );
  }

  /** Give up the rest, and hold what the window still asks for of what is decoded of it. */
  private endRest(): void {
    const { rest } = this;
    this.rest = undefined;
    // Sound of the old file is not given up for a part of the new one's.
    if (rest && !this.playsOldFile(rest.assetId)) this.holdDecoded(rest);
  }

  private holdDecoded(job: DecodeJob): void {
    const spans = this.window?.spans.get(job.assetId) ?? [];
    const pieces = [...job.finished, ...(job.open?.decodedWithin(spans) ?? [])];
    if (pieces.length > 0) this.hold(job, pieces);
  }

  /** Whether what is held for the asset is from the file it had before. */
  private playsOldFile(assetId: string): boolean {
    const source = this.sources.get(assetId);
    return source?.held !== undefined && source.held.url !== source.url;
  }

  /** Hold `decoded` beside what is held of the file, in place of the pieces it covers. */
  private hold({ assetId, url, stretches, started }: DecodeJob, decoded: SoundPiece[]): void {
    const source = this.current(assetId, url);
    const sampleRate = this.context()?.sampleRate;
    if (!source || !sampleRate) return;
    const kept = (source.held?.url === url ? source.held.pieces : []).filter(
      (piece) => !anyMeet(decoded, [piece]),
    );
    source.held = {
      url,
      seconds: stretches.length / sampleRate,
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

/** Whether a source is open for decoding in part. */
function isInPart(stretches: OpenedSound | null): stretches is SoundStretches {
  return typeof stretches === 'object' && stretches !== null;
}

const WHOLE: readonly SourceSpan[] = [{ startSec: 0, endSec: Infinity }];

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function anyMeet(some: readonly SourceSpan[], others: readonly SourceSpan[]): boolean {
  return some.some((span) => others.some((other) => spansMeet(span, other)));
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
