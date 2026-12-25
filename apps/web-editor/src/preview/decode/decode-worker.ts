/**
 * Decode worker for the WebCodecs preview (plan PREVIEW-WEBCODECS-COMPOSITOR.md).
 * Demux + `VideoDecoder` live here, off the main thread; presentation (canvas
 * draw, audio clock) stays on main; decoded `VideoFrame`s are transferred back
 * via `postMessage`.
 *
 * One `DecoderSession` per loaded source; sessions are independent so
 * multi-source EDLs decode without cross-source interference.
 *
 * ## Streaming continuation (the "0-lag" decode pipeline)
 *
 * The original spike reset + reconfigured + re-decoded from the nearest
 * keyframe + `flush()`ed on EVERY `decodeRange` call — even a playback
 * continuation contiguous with the previous window. That cost
 * `O(GOP + window)` decodes plus a full pipeline stall per 8-frame window;
 * tolerable on gop=15 proxies, catastrophic on real user footage (GOP 30–60,
 * 4K). This session instead keeps ONE decoder streaming: a contiguous
 * continuation just feeds the next chunks (no reset, no flush, no keyframe
 * prefix) — `O(window)` amortized, the same design every production NLE uses.
 * Only a true seek (non-contiguous range) reconfigures; `flush()` happens only
 * at end-of-table (a legitimate stream end) or as a stall fallback.
 *
 * All indices in the protocol are PRESENTATION indices ("the p-th frame as
 * displayed"); the session translates to decode order internally via the
 * demuxed table, so B-frame footage decodes correctly.
 */
import { copyI420, pictureTransfer, rotateI420, type DecodedPicture } from './decoded-picture.js';
import { DecoderPool, type PooledDecoderHolder } from './decoder-pool.js';
import { MatteDecodeSession } from './matte-decode-session.js';
import type { Ffv1Picture } from './ffv1/ffv1-decoder.js';
import {
  demuxAllVideoSamples,
  demuxSampleTableStreaming,
  type ByteRangeReader,
  type SampleLocation,
  nearestKeyframeIndexAtOrBefore,
  presentationIndexAtOrBefore,
  type DemuxedSampleTable,
} from '../demux/mp4-demuxer.js';

export interface LoadSourceRequest {
  type: 'load';
  requestId: number;
  sourceId: string;
  url: string;
  /**
   * The asset's clockwise display rotation (`Asset.media.rotation`). The worker turns `picture`
   * output by it when THIS file carries a display rotation of its own (a phone original), as
   * ffmpeg's autorotate does for the export; a proxy ffmpeg wrote is already upright and carries
   * none. Done here, off the main thread, where a 1080x1920 frame is millions of byte moves.
   */
  rotation?: number;
}

export interface DecodeRangeRequest {
  type: 'decodeRange';
  requestId: number;
  sourceId: string;
  /** Inclusive PRESENTATION-index range to have decoded output for. */
  fromChunkIndex: number;
  toChunkIndex: number;
  /**
   * `frame` (default): transfer each `VideoFrame`. `picture`: copy the planes out and transfer
   * those (`decoded-picture.ts`), which is what the layer compositor converts itself.
   */
  output?: 'frame' | 'picture';
}

export interface StatsRequest {
  type: 'stats';
  requestId: number;
  sourceId: string;
}

/** PX5.1: live `VideoDecoder`s across every source and matte (the pool is per worker). */
export interface PoolStatsRequest {
  type: 'poolStats';
  requestId: number;
}

/**
 * PX5.7: what every source's decode call is waiting on now. Answered from the worker's event
 * loop, so a call stuck on a browser promise (a `flush()` or `copyTo()` that never settles)
 * does not stop the answer; a worker that does not answer at all is a finding of its own.
 */
export interface StagesRequest {
  type: 'stages';
  requestId: number;
}

export interface UnloadSourceRequest {
  type: 'unload';
  requestId: number;
  sourceId: string;
}

/** BR5.1: open a matte artifact file (FFV1 in Matroska) as its own source. */
export interface LoadMatteRequest {
  type: 'loadMatte';
  requestId: number;
  sourceId: string;
  url: string;
  /** `frames.json`'s frame count. */
  expectedFrames: number;
}

export interface DecodeMatteRequest {
  type: 'decodeMatte';
  requestId: number;
  sourceId: string;
  /** Matte frame index (file order). */
  frame: number;
}

export type WorkerRequest =
  | LoadSourceRequest
  | DecodeRangeRequest
  | StatsRequest
  | PoolStatsRequest
  | StagesRequest
  | UnloadSourceRequest
  | LoadMatteRequest
  | DecodeMatteRequest;

export interface LoadedResponse {
  type: 'loaded';
  requestId: number;
  sourceId: string;
  frameCount: number;
  frameDurationUs: number;
  /** Exact presentation-order timestamps (µs) — the engine maps time↔frame
   * with these (VFR-correct), never by dividing by `frameDurationUs`. */
  presentationTimestampsUs: number[];
  /** Nominal frame rate from the first sample (`timescale / duration`), exact for CFR proxies. */
  frameRate: number;
  /** Variable-frame-rate sources: frame pts in seconds from the first frame; else `null`. */
  frameTimesSec: number[] | null;
  codec: string;
  /**
   * True when the source was opened by range reads: it is larger than `WHOLE_FILE_MAX_BYTES`, or
   * there was no room for it beside the files already held whole. `fileBytes` is then empty.
   */
  streamed: boolean;
  /**
   * Whether the file is small enough to be read whole for its sound, whichever way its picture was
   * opened. `decodeAudioData` takes nothing less than a file.
   */
  soundReadable: boolean;
  /** The fetched file bytes, TRANSFERRED back to the main thread once the
   * demux has copied what it needs (EncodedVideoChunk copies sample data at
   * construction). `WebCodecsPreviewEngine` uses them for `decodeAudioData`; the
   * layer engine reads a file for its sound when the playhead needs it (`audio/source-sounds.ts`). */
  fileBytes: ArrayBuffer;
}

export interface UnloadedResponse {
  type: 'unloaded';
  requestId: number;
  sourceId: string;
}

export interface DecodedFrameMessage {
  type: 'frame';
  requestId: number;
  sourceId: string;
  /** PRESENTATION index of this frame. */
  chunkIndex: number;
  frame: VideoFrame; // transferred
  decodeStartedAtMs: number;
}

/** A decoded frame as planes (`output: 'picture'`). */
export interface DecodedPictureMessage {
  type: 'picture';
  requestId: number;
  sourceId: string;
  /** PRESENTATION index of this frame. */
  chunkIndex: number;
  /** The frame's presentation timestamp (µs, 0-based). */
  timestampUs: number;
  picture: DecodedPicture;
}

export interface RangeDoneResponse {
  type: 'rangeDone';
  requestId: number;
  sourceId: string;
  decodeDurationMs: number;
  reconfigured: boolean;
}

export interface StatsResponse {
  type: 'stats';
  requestId: number;
  sourceId: string;
  /** Number of times this source's decoder was reset+reconfigured — with the
   * streaming session this counts TRUE SEEKS only, not playback windows. */
  reconfigureCount: number;
}

export interface PoolStatsResponse {
  type: 'poolStats';
  requestId: number;
  liveDecoders: number;
  peakLiveDecoders: number;
  capacity: number;
}

/** Where one source's decode call is, for a hang report (PX5.7). */
export interface WorkerStageReport {
  readonly sourceId: string;
  /** The step the running call awaits; `queued` = waiting behind another call of this source. */
  readonly stage: DecodeStage;
  readonly ageMs: number;
  /** The running call's presentation range. */
  readonly from: number;
  readonly to: number;
  /** Calls of this source waiting behind it. */
  readonly queuedCalls: number;
  readonly decoderState: string;
  readonly decodeQueueSize: number;
  readonly lastOutputPresentation: number;
  readonly feedCursor: number;
  readonly stashedFrames: number;
  /** Plane copies (`VideoFrame.copyTo`) started and not yet posted. */
  readonly pendingCopies: number;
}

/** The steps of one `decodeRange` call, in order (`fetch` only for a range-read source). */
export type DecodeStage = 'queued' | 'fetch' | 'feed' | 'await-output' | 'flush' | 'copy-planes';

export interface StagesResponse {
  type: 'stages';
  requestId: number;
  sessions: WorkerStageReport[];
}

export interface MatteLoadedResponse {
  type: 'matteLoaded';
  requestId: number;
  sourceId: string;
  width: number;
  height: number;
  format: Ffv1Picture['format'];
  frameCount: number;
  intraOnly: boolean;
}

export interface MatteFrameResponse {
  type: 'matteFrame';
  requestId: number;
  sourceId: string;
  frame: number;
  width: number;
  height: number;
  format: Ffv1Picture['format'];
  /** `gray8`: one byte per pixel; `gray16`: native-endian `Uint16Array` bytes; `rgb24`: RGB. */
  data: ArrayBuffer;
}

export interface ErrorResponse {
  type: 'error';
  requestId: number;
  message: string;
}

export type WorkerResponse =
  | LoadedResponse
  | UnloadedResponse
  | DecodedFrameMessage
  | DecodedPictureMessage
  | RangeDoneResponse
  | StatsResponse
  | PoolStatsResponse
  | StagesResponse
  | MatteLoadedResponse
  | MatteFrameResponse
  | ErrorResponse;

interface PostMessageTarget {
  postMessage(message: WorkerResponse, transfer: Transferable[]): void;
}

type Post = (message: WorkerResponse, transfer: Transferable[]) => void;

/** How many chunks past the strictly-needed decode-through bound we are
 * willing to feed to dislodge a decoder that is withholding output (some
 * hardware decoders buffer a few frames regardless of `optimizeForLatency`).
 * Each overfed chunk can add at most one stashed (held, unclosed) VideoFrame,
 * so this bounds the stash's pressure on Chromium's output-frame pool. */
const STALL_OVERFEED_MAX = 8;

/** How long to wait for decoder output before escalating (overfeed, then
 * flush). Generous vs. real decode times (~1–2 ms/frame HW) so it only fires
 * on a genuinely stalled pipeline, while still bounding worst-case latency. */
const OUTPUT_STALL_TIMEOUT_MS = 50;

/**
 * Files at or below this size may be read whole (PX2.6): every sample is then in memory and a seek
 * reads nothing. Larger files (unproxied camera originals) are opened by range reads, so nothing
 * near their size is ever held; their footage audio is not decoded into the monitor (see
 * `LoadedResponse.soundReadable`).
 */
export const WHOLE_FILE_MAX_BYTES = 256 * 1024 * 1024;
/**
 * What all the files held whole may add up to. A file that does not fit beside those already held
 * is opened by range reads, as a large one is, so memory stops growing with the number of sources.
 *
 * The same figure as one file's limit: that much compressed video was already accepted for a single
 * source, any file allowed whole fits when it is alone, and a project smaller than it is unaffected.
 *
 * First come, first held: a file stays whole until its source is unloaded or given another file,
 * and a source opened by range reads stays so until it is opened again. Nothing is swapped while
 * the monitor plays.
 */
export const WHOLE_FILES_BUDGET_BYTES = WHOLE_FILE_MAX_BYTES;
/** Samples a streamed source keeps, for as long as it has a decoder (`DecoderPool` caps those). */
const STREAMED_CHUNK_CACHE = 240;

/** The demuxed table a session decodes from: chunks in memory, or located in the file. */
type SessionTable = Omit<DemuxedSampleTable, 'chunks'> & { readonly chunkCount: number };

/** `fetch` range reads, verified to be honoured. */
function httpRangeReader(url: string, size: number): ByteRangeReader {
  return {
    size,
    async read(start: number, end: number): Promise<ArrayBuffer> {
      const response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
      if (response.status !== 206) {
        throw new Error(`Range read of ${url} returned ${response.status}, expected 206.`);
      }
      return response.arrayBuffer();
    },
  };
}

/** What opening a source finds out about it. */
interface LoadedSource {
  frameCount: number;
  frameDurationUs: number;
  presentationTimestampsUs: number[];
  frameRate: number;
  frameTimesSec: number[] | null;
  codec: string;
  fileBytes: ArrayBuffer;
  streamed: boolean;
  soundReadable: boolean;
  displayRotationCw: number;
}

class DecoderSession implements PooledDecoderHolder {
  /** Clockwise quarter turns `picture` output is given before it is posted (see the load request). */
  uprightTurns = 0;
  /** One decoder for the lifetime of this session — reused via reset() +
   * configure() across every seek, never replaced. Creating a fresh
   * VideoDecoder per seek leaked decoder instances and silently exhausted
   * Chrome's concurrent hardware-decoder limit (gate #5). */
  private decoder: VideoDecoder | undefined;
  private table: SessionTable | undefined;
  /** Whole-file mode: the file's size, counted in {@link wholeFileBytesHeld} from before it is read. */
  wholeFileBytes = 0;
  /** Whole-file mode: every chunk. */
  private chunks: readonly EncodedVideoChunk[] = [];
  /** Streaming mode: where each sample lives, and a small cache of fetched chunks. */
  private locations: readonly SampleLocation[] = [];
  private reader: ByteRangeReader | undefined;
  private readonly chunkCache = new Map<number, EncodedVideoChunk>();
  private reconfigureCount = 0;
  /** A decode call is running; the pool must not take this session's decoder. */
  busy = false;

  // -- Streaming state (valid while `streamActive`) --------------------------
  /** True while the decoder is mid-stream: configured, fed a contiguous run of
   * decode-order chunks since the last configure, and NOT flushed. Only then
   * can the next contiguous request skip the reseek. */
  private streamActive = false;
  /** Next decode-order chunk index to feed. */
  private feedCursor = 0;
  /** Highest presentation index observed from the decoder this stream. */
  private lastOutputPresentation = -1;
  /** Last presentation index the previous decodeRange call served — the next
   * call is a continuation iff its `from` is exactly this + 1. */
  private lastServedTo = -1;
  /** Decoded frames beyond the current request's range (stall-overfeed
   * products) held for the NEXT contiguous request. Keyed by presentation
   * index; closed on reseek/dispose so they can never leak. */
  private readonly stash = new Map<number, VideoFrame>();

  // -- Current-call fields read by the constructor-bound output callback -----
  private currentRequestId = 0;
  private currentDecodeStartedAtMs = 0;
  private currentFrom = 0;
  private currentTo = -1;
  private currentOutput: 'frame' | 'picture' = 'frame';
  /** Plane copies still in flight for the current call; awaited before `rangeDone`. */
  private pendingPosts: Promise<void>[] = [];

  /** Resolvers woken on every decoder output (progress signal for the
   * await-outputs loop). */
  private outputWaiters: (() => void)[] = [];

  /** Serializes decodeRange calls: the engine's pump and an external seek can
   * both be in flight; interleaving their feeds would corrupt the stream. */
  private queue: Promise<unknown> = Promise.resolve();

  // -- PX5.7: where the running call is, for a hang report (`debugStage`) -----
  private stage: DecodeStage = 'queued';
  private stageSinceMs = 0;
  private running = false;
  /** Calls accepted and not yet finished (the running one included). */
  private acceptedCalls = 0;
  private firstQueuedSinceMs = 0;
  /** `VideoFrame.copyTo` calls started and not settled. */
  private copiesInFlight = 0;

  constructor(
    private readonly sourceId: string,
    private readonly post: Post,
  ) {}

  async load(url: string): Promise<LoadedSource> {
    // Probe with a small range: a server that honours it reports the size; one that ignores it
    // (a plain static route) sends the whole file, which is then used as-is.
    const probe = await fetch(url, { headers: { Range: 'bytes=0-65535' } });
    if (!probe.ok) {
      throw new Error(`Failed to fetch ${url}: ${probe.status} ${probe.statusText}`);
    }
    const total = Number(/\/(\d+)$/.exec(probe.headers.get('Content-Range') ?? '')?.[1] ?? NaN);
    const sized = probe.status === 206 && Number.isFinite(total);
    const readableWhole = !sized || total <= WHOLE_FILE_MAX_BYTES;
    if (sized && (!readableWhole || wholeFileBytesHeld() + total > WHOLE_FILES_BUDGET_BYTES)) {
      await probe.body?.cancel();
      this.reader = httpRangeReader(url, total);
      const streamed = await demuxSampleTableStreaming(this.reader);
      this.locations = streamed.samples;
      this.table = { ...streamed, chunkCount: streamed.samples.length };
      return {
        frameCount: this.table.presentationTimestampsUs.length,
        frameDurationUs: this.table.frameDurationUs,
        presentationTimestampsUs: this.table.presentationTimestampsUs,
        frameRate: this.table.frameRate,
        frameTimesSec: this.table.frameTimesSec,
        codec: this.table.config.codec,
        fileBytes: new ArrayBuffer(0),
        streamed: true,
        soundReadable: readableWhole,
        displayRotationCw: streamed.displayRotationCw,
      };
    }
    // Taken before the read: the sources of a project open at once, and each must see the others.
    if (sized) this.wholeFileBytes = total;
    try {
      return await this.loadWhole(url, probe);
    } catch (err) {
      this.wholeFileBytes = 0;
      throw err;
    }
  }

  private async loadWhole(url: string, probe: Response): Promise<LoadedSource> {
    let arrayBuffer: ArrayBuffer;
    if (probe.status === 206) {
      await probe.body?.cancel();
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
      }
      arrayBuffer = await response.arrayBuffer();
    } else {
      arrayBuffer = await probe.arrayBuffer();
    }
    // A server that ignores ranges leaves no other way to open the file; it counts all the same.
    if (this.wholeFileBytes === 0) this.wholeFileBytes = arrayBuffer.byteLength;
    const demuxed = await demuxAllVideoSamples(arrayBuffer);
    this.chunks = demuxed.chunks;
    this.table = { ...demuxed, chunkCount: demuxed.chunks.length };
    return {
      frameCount: this.table.presentationTimestampsUs.length,
      frameDurationUs: this.table.frameDurationUs,
      presentationTimestampsUs: this.table.presentationTimestampsUs,
      frameRate: this.table.frameRate,
      frameTimesSec: this.table.frameTimesSec,
      codec: this.table.config.codec,
      fileBytes: arrayBuffer,
      streamed: false,
      soundReadable: true,
      displayRotationCw: demuxed.displayRotationCw,
    };
  }

  decodeRange(
    requestId: number,
    fromPresentation: number,
    toPresentation: number,
    output: 'frame' | 'picture' = 'frame',
  ): Promise<{ decodeDurationMs: number; reconfigured: boolean }> {
    if (this.acceptedCalls === 0) this.firstQueuedSinceMs = performance.now();
    this.acceptedCalls++;
    const run = this.queue.then(async () => {
      this.busy = true;
      this.running = true;
      if (this.decoder) decoderPool.touch(this);
      try {
        return await this.decodeRangeSerialized(
          requestId,
          fromPresentation,
          toPresentation,
          output,
        );
      } finally {
        this.busy = false;
        this.running = false;
        this.acceptedCalls--;
        this.firstQueuedSinceMs = performance.now();
      }
    });
    // Keep the queue alive past a rejection so a failed call doesn't wedge
    // every subsequent one; the failure still propagates to THIS caller.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async decodeRangeSerialized(
    requestId: number,
    fromPresentation: number,
    toPresentation: number,
    output: 'frame' | 'picture',
  ): Promise<{ decodeDurationMs: number; reconfigured: boolean }> {
    const table = this.table;
    if (!table) throw new Error(`Source ${this.sourceId} not loaded.`);

    const startedAt = performance.now();
    this.currentRequestId = requestId;
    this.currentDecodeStartedAtMs = startedAt;
    this.currentFrom = fromPresentation;
    this.currentTo = toPresentation;
    this.currentOutput = output;
    this.pendingPosts = [];
    this.stage = 'feed';
    this.stageSinceMs = startedAt;

    const continuation =
      this.streamActive &&
      this.decoder !== undefined &&
      this.decoder.state === 'configured' &&
      fromPresentation === this.lastServedTo + 1;

    if (!continuation) {
      this.reseek(table, fromPresentation);
    }

    // Serve any stashed frames (produced by a previous call's stall-overfeed)
    // that fall in this range — posted FIRST so the main thread receives
    // frames in presentation order.
    for (let p = fromPresentation; p <= toPresentation; p++) {
      const stashed = this.stash.get(p);
      if (!stashed) continue;
      this.stash.delete(p);
      this.emit(stashed, p, requestId, startedAt);
    }

    await this.feedAndAwait(table, toPresentation);
    // Plane copies are asynchronous; every one must be posted before `rangeDone`.
    this.enterStage('copy-planes');
    await Promise.all(this.pendingPosts);
    this.pendingPosts = [];

    this.lastServedTo = toPresentation;
    return { decodeDurationMs: performance.now() - startedAt, reconfigured: !continuation };
  }

  /** Abandon the current stream (a true seek): drop stashed frames, reset and
   * reconfigure the decoder, and aim the feed cursor at the nearest keyframe
   * at-or-before the target presentation index. */
  private reseek(table: SessionTable, fromPresentation: number): void {
    this.closeStash();
    const keyframePresentation = nearestKeyframeIndexAtOrBefore(
      table.keyframePresentationIndices,
      fromPresentation,
    );
    const keyframeDecodeIndex = table.decodeIndexByPresentation[keyframePresentation];
    if (keyframeDecodeIndex === undefined) {
      throw new Error(`No decode index for keyframe presentation ${keyframePresentation}.`);
    }
    if (!this.decoder || this.decoder.state === 'closed') {
      decoderPool.admit(this);
      this.decoder = new VideoDecoder({
        output: (frame) => this.handleOutput(frame),
        error: (err) => {
          this.streamActive = false;
          this.wakeOutputWaiters();
          this.post(
            {
              type: 'error',
              requestId: this.currentRequestId,
              message: `decoder error: ${err.message}`,
            },
            [],
          );
        },
      });
    } else {
      this.decoder.reset();
    }
    this.decoder.configure(table.config);
    this.reconfigureCount++;
    this.feedCursor = keyframeDecodeIndex;
    this.lastOutputPresentation = -1;
    this.streamActive = true;
  }

  /**
   * Feed the decode-order chunks required for every presentation frame ≤
   * `toPresentation`, then await their outputs. Escalation if the decoder
   * withholds output: overfeed up to {@link STALL_OVERFEED_MAX} extra chunks
   * (products beyond the range are stashed for the next call), and as a last
   * resort `flush()` (which forcibly drains the pipeline but ends the stream —
   * the next call reseeks).
   */
  private async feedAndAwait(table: SessionTable, toPresentation: number): Promise<void> {
    const decoder = this.decoder;
    if (!decoder) throw new Error('feedAndAwait without a configured decoder.');
    const feedTarget = table.decodeThroughByPresentation[toPresentation];
    if (feedTarget === undefined) {
      throw new Error(
        `Presentation index ${toPresentation} out of range for source ${this.sourceId}.`,
      );
    }

    await this.feedThrough(table, feedTarget);

    let overfed = 0;
    let consecutiveStalledWaits = 0;
    while (this.lastOutputPresentation < toPresentation && this.streamActive) {
      // decodeQueueSize === 0 → every fed chunk was consumed, yet the target
      // frame hasn't come out: the decoder is withholding it pending more
      // input (hardware pipelining) — escalate immediately, no timeout wait.
      // Repeated timed-out waits with input still queued means the pipeline
      // is wedged — escalate the same way rather than waiting forever.
      const stalled = decoder.decodeQueueSize === 0 || consecutiveStalledWaits >= 3;
      if (stalled && this.feedCursor < table.chunkCount && overfed < STALL_OVERFEED_MAX) {
        await this.feedThrough(table, this.feedCursor); // dislodge with ONE more chunk
        overfed++;
        consecutiveStalledWaits = 0;
        continue;
      }
      if (stalled) {
        // End of table, or overfeed exhausted: drain by flushing. This is the
        // normal stream end at the last frames of a source, and the safety
        // net for a pathological decoder; either way the stream is over.
        this.streamActive = false;
        this.enterStage('flush');
        await decoder.flush();
        continue;
      }
      // Input still queued — decode is in progress; wait for the next output
      // (the timeout is only a safety net against a wedged pipeline).
      this.enterStage('await-output');
      const progressed = await this.awaitOutputProgress();
      consecutiveStalledWaits = progressed ? 0 : consecutiveStalledWaits + 1;
    }
  }

  /** Feed decode-order chunks `[feedCursor .. throughDecodeIndex]`. */
  private async feedThrough(table: SessionTable, throughDecodeIndex: number): Promise<void> {
    const last = Math.min(throughDecodeIndex, table.chunkCount - 1);
    this.enterStage(this.reader && this.feedCursor <= last ? 'fetch' : 'feed');
    if (this.reader && this.feedCursor <= last) await this.fetchChunks(this.feedCursor, last);
    this.enterStage('feed');
    const decoder = this.decoder;
    if (!decoder) return;
    while (this.feedCursor <= throughDecodeIndex && this.feedCursor < table.chunkCount) {
      const chunk = this.reader
        ? this.chunkCache.get(this.feedCursor)
        : this.chunks[this.feedCursor];
      if (!chunk) throw new Error(`Chunk ${this.feedCursor} missing for source ${this.sourceId}.`);
      decoder.decode(chunk);
      this.feedCursor++;
    }
  }

  /** Streaming mode: read samples `[first, last]` (decode order) in one byte range. */
  private async fetchChunks(first: number, last: number): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    let from = first;
    while (from <= last && this.chunkCache.has(from)) from++;
    if (from > last) return;
    const locations = this.locations.slice(from, last + 1);
    const start = Math.min(...locations.map((l) => l.offset));
    const end = Math.max(...locations.map((l) => l.offset + l.size));
    const bytes = new Uint8Array(await reader.read(start, end));
    locations.forEach((location, index) => {
      this.chunkCache.set(
        from + index,
        new EncodedVideoChunk({
          type: location.type,
          timestamp: location.timestamp,
          duration: location.duration,
          data: bytes.subarray(location.offset - start, location.offset - start + location.size),
        }),
      );
    });
    // Oldest read first, whichever way the playhead moves; never what this call is about to feed.
    for (const key of [...this.chunkCache.keys()]) {
      if (this.chunkCache.size <= STREAMED_CHUNK_CACHE) break;
      if (key < first || key > last) this.chunkCache.delete(key);
    }
  }

  /** Resolve on the next decoder output (true) or on the stall timeout
   * (false). The timeout only bounds the WAIT; it never abandons frames. */
  private awaitOutputProgress(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), OUTPUT_STALL_TIMEOUT_MS);
      this.outputWaiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private wakeOutputWaiters(): void {
    const waiters = this.outputWaiters;
    this.outputWaiters = [];
    for (const wake of waiters) wake();
  }

  private enterStage(stage: DecodeStage): void {
    if (this.stage === stage) return;
    this.stage = stage;
    this.stageSinceMs = performance.now();
  }

  /** PX5.7: where this source's decode call is, or `null` when it has none. */
  debugStage(): WorkerStageReport | null {
    if (this.acceptedCalls === 0) return null;
    const now = performance.now();
    return {
      sourceId: this.sourceId,
      stage: this.running ? this.stage : 'queued',
      ageMs: now - (this.running ? this.stageSinceMs : this.firstQueuedSinceMs),
      from: this.currentFrom,
      to: this.currentTo,
      queuedCalls: this.acceptedCalls - (this.running ? 1 : 0),
      decoderState: this.decoder?.state ?? 'none',
      decodeQueueSize: this.decoder?.decodeQueueSize ?? 0,
      lastOutputPresentation: this.lastOutputPresentation,
      feedCursor: this.feedCursor,
      stashedFrames: this.stash.size,
      pendingCopies: this.copiesInFlight,
    };
  }

  stats(): { reconfigureCount: number } {
    return { reconfigureCount: this.reconfigureCount };
  }

  /** Give the decoder back to the pool; the next request reseeks and creates a new one. */
  releaseDecoder(): void {
    this.closeStash();
    this.chunkCache.clear();
    this.streamActive = false;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = undefined;
  }

  dispose(): void {
    decoderPool.forget(this);
    this.closeStash();
    this.streamActive = false;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = undefined;
    this.wakeOutputWaiters();
  }

  private closeStash(): void {
    for (const frame of this.stash.values()) frame.close();
    this.stash.clear();
  }

  /** Hand one in-range frame to the main thread in the current call's output form. */
  private emit(
    frame: VideoFrame,
    presentation: number,
    requestId: number,
    startedAt: number,
  ): void {
    if (this.currentOutput === 'frame') {
      this.post(
        {
          type: 'frame',
          requestId,
          sourceId: this.sourceId,
          chunkIndex: presentation,
          frame,
          decodeStartedAtMs: startedAt,
        },
        [frame],
      );
      return;
    }
    const timestampUs = frame.timestamp;
    const post = async (): Promise<void> => {
      let picture: DecodedPicture;
      this.copiesInFlight++;
      try {
        const planes = await copyI420(frame);
        if (planes === null) {
          picture = {
            kind: 'frame',
            frame,
            width: frame.displayWidth,
            height: frame.displayHeight,
            byteLength: frame.displayWidth * frame.displayHeight * 4,
          };
        } else {
          frame.close();
          picture = this.uprightTurns === 0 ? planes : rotateI420(planes, this.uprightTurns);
        }
      } catch {
        picture = {
          kind: 'frame',
          frame,
          width: frame.displayWidth,
          height: frame.displayHeight,
          byteLength: frame.displayWidth * frame.displayHeight * 4,
        };
      } finally {
        this.copiesInFlight--;
      }
      this.post(
        {
          type: 'picture',
          requestId,
          sourceId: this.sourceId,
          chunkIndex: presentation,
          timestampUs,
          picture,
        },
        pictureTransfer(picture),
      );
    };
    this.pendingPosts.push(post());
  }

  private handleOutput(frame: VideoFrame): void {
    const table = this.table;
    if (!table) {
      frame.close();
      return;
    }
    // Chunk timestamps are copied verbatim onto output frames, so this lookup
    // is an exact match — the binary search just avoids a Map allocation.
    const presentation = presentationIndexAtOrBefore(
      table.presentationTimestampsUs,
      frame.timestamp,
    );
    this.lastOutputPresentation = presentation;
    if (presentation < this.currentFrom) {
      // Keyframe-prefix frame decoded only to reach the seek target — close
      // here rather than transfer it for main to immediately discard.
      frame.close();
    } else if (presentation <= this.currentTo) {
      this.emit(frame, presentation, this.currentRequestId, this.currentDecodeStartedAtMs);
    } else {
      // Beyond the current range (stall-overfeed product): hold for the next
      // contiguous request instead of discarding a decoded frame.
      this.stash.set(presentation, frame);
    }
    this.wakeOutputWaiters();
  }
}

const sessions = new Map<string, DecoderSession>();
const matteSessions = new Map<string, MatteDecodeSession>();

/** What the loaded sources hold whole now, the ones still being read included. */
function wholeFileBytesHeld(): number {
  let bytes = 0;
  for (const session of sessions.values()) bytes += session.wholeFileBytes;
  return bytes;
}

const decoderPool = new DecoderPool<PooledDecoderHolder>();

function post(message: WorkerResponse, transfer: Transferable[]): void {
  (self as unknown as PostMessageTarget).postMessage(message, transfer);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'load') {
      const session = new DecoderSession(request.sourceId, post);
      sessions.get(request.sourceId)?.dispose();
      sessions.set(request.sourceId, session);
      const {
        frameCount,
        frameDurationUs,
        presentationTimestampsUs,
        frameRate,
        frameTimesSec,
        codec,
        fileBytes,
        streamed,
        soundReadable,
        displayRotationCw,
      } = await session.load(request.url);
      // The file says whether it is stored turned; the asset says by how much (the amount the
      // export's autorotate and the frame plan's display size agree on).
      session.uprightTurns = displayRotationCw !== 0 ? (request.rotation ?? 0) : 0;
      post(
        {
          type: 'loaded',
          requestId: request.requestId,
          sourceId: request.sourceId,
          frameCount,
          frameDurationUs,
          presentationTimestampsUs,
          frameRate,
          frameTimesSec,
          codec,
          fileBytes,
          streamed,
          soundReadable,
        },
        [fileBytes],
      );
    } else if (request.type === 'loadMatte') {
      matteSessions.get(request.sourceId)?.dispose();
      const session = new MatteDecodeSession(decoderPool);
      matteSessions.set(request.sourceId, session);
      const info = await session.load(request.url, request.expectedFrames);
      post(
        { type: 'matteLoaded', requestId: request.requestId, sourceId: request.sourceId, ...info },
        [],
      );
    } else if (request.type === 'decodeMatte') {
      const session = matteSessions.get(request.sourceId);
      if (!session) throw new Error(`Matte source ${request.sourceId} not loaded.`);
      const picture = await session.decode(request.frame);
      const data = picture.data.buffer as ArrayBuffer;
      post(
        {
          type: 'matteFrame',
          requestId: request.requestId,
          sourceId: request.sourceId,
          frame: request.frame,
          width: picture.width,
          height: picture.height,
          format: picture.format,
          data,
        },
        [data],
      );
    } else if (request.type === 'unload') {
      sessions.get(request.sourceId)?.dispose();
      sessions.delete(request.sourceId);
      matteSessions.get(request.sourceId)?.dispose();
      matteSessions.delete(request.sourceId);
      post({ type: 'unloaded', requestId: request.requestId, sourceId: request.sourceId }, []);
    } else if (request.type === 'decodeRange') {
      const session = sessions.get(request.sourceId);
      if (!session) throw new Error(`Source ${request.sourceId} not loaded.`);
      const { decodeDurationMs, reconfigured } = await session.decodeRange(
        request.requestId,
        request.fromChunkIndex,
        request.toChunkIndex,
        request.output ?? 'frame',
      );
      post(
        {
          type: 'rangeDone',
          requestId: request.requestId,
          sourceId: request.sourceId,
          decodeDurationMs,
          reconfigured,
        },
        [],
      );
    } else if (request.type === 'poolStats') {
      post(
        {
          type: 'poolStats',
          requestId: request.requestId,
          liveDecoders: decoderPool.size,
          peakLiveDecoders: decoderPool.peakSize,
          capacity: decoderPool.maxSize,
        },
        [],
      );
    } else if (request.type === 'stages') {
      const reports: WorkerStageReport[] = [];
      for (const session of sessions.values()) {
        const report = session.debugStage();
        if (report !== null) reports.push(report);
      }
      post({ type: 'stages', requestId: request.requestId, sessions: reports }, []);
    } else if (request.type === 'stats') {
      const session = sessions.get(request.sourceId);
      if (!session) throw new Error(`Source ${request.sourceId} not loaded.`);
      const { reconfigureCount } = session.stats();
      post(
        {
          type: 'stats',
          requestId: request.requestId,
          sourceId: request.sourceId,
          reconfigureCount,
        },
        [],
      );
    }
  } catch (err) {
    post(
      {
        type: 'error',
        requestId: request.requestId,
        message: err instanceof Error ? err.message : String(err),
      },
      [],
    );
  }
};
