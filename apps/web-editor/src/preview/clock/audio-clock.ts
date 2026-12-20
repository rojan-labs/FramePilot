/**
 * Real `AudioContext`-driven audio-master clock (plan
 * PREVIEW-WEBCODECS-COMPOSITOR.md P0 gate #4). Browser-only glue over the
 * pure scheduling math in `audio-clock-math.ts` — jsdom has no Web Audio, so
 * this file is exercised by the Playwright spike harness in a real browser,
 * not vitest.
 *
 * Design point: video frame selection reads `nowMediaUs()` every
 * presentation tick and never keeps its own clock. Gapless cuts fall out of
 * each audible buffer's real project offset plus `AudioBufferSourceNode.start()`'s
 * sample-accurate scheduling — correct math here is what makes cut boundaries
 * click-free without deleting silent timeline spans.
 */
import {
  mediaTimeUsFromAnchor,
  scheduleSegmentsOnTimeline,
  type ScheduledSegment,
  type TimelineClockAnchor,
} from './audio-clock-math.js';

export interface AudioSegment {
  /** This segment's start position on the timeline's media clock, in microseconds. */
  mediaStartUs: number;
  /** The decoded audio to play for this segment (a whole source's audio track). */
  buffer: AudioBuffer;
  /** Offset into `buffer` (seconds) where this segment's audio starts. */
  offsetSec: number;
  /** How much of `buffer`, from `offsetSec`, to play (seconds of BUFFER time). */
  durationSec: number;
  /**
   * Buffer seconds per timeline second (a clip's constant speed, PX2.5). Default 1. The export's
   * `MultiplySpeed` resamples audio, so pitch follows speed here too.
   */
  playbackRate?: number;
  /**
   * The clip's mix over this segment (`preview/audio/mix-envelope.ts`): a constant, or a curve
   * spread evenly from the segment's start to its end in timeline time. Absent means unity.
   */
  gain?: number | { readonly curve: Float32Array };
  /**
   * The clip's channel strip (normalize, EQ, compression), built on the context this segment
   * plays in. Runs before the gain, as the export's filtergraph runs before its fader.
   */
  strip?: (ctx: BaseAudioContext) => AudioNode;
}

/** Seconds of lead time before the first segment starts, giving the browser's
 * audio thread time to pick up the scheduled `start()` calls. */
const DEFAULT_SCHEDULE_LEAD_SEC = 0.05;

/** Clamp a monitor gain into the sane range. Above 1 would clip the mix. */
const clampGain = (gain: number): number => {
  if (!Number.isFinite(gain)) return 1;
  return gain < 0 ? 0 : gain > 1 ? 1 : gain;
};

export class AudioMasterClock {
  private schedule: ScheduledSegment[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private anchor: TimelineClockAnchor = { mediaStartUs: 0, ctxStartSec: 0 };
  /**
   * Monitor volume bus. Every scheduled source connects HERE rather than to
   * `ctx.destination`, so the monitor's volume/mute control is one gain change
   * instead of a rescheduling pass — and so it applies to sources already
   * playing. This is *monitoring* gain only: it never reaches the project, the
   * patch stream, or the render (AGENTS.md invariant 5).
   */
  private readonly masterGain: GainNode;

  constructor(private readonly ctx: AudioContext) {
    this.masterGain = ctx.createGain();
    this.masterGain.connect(ctx.destination);
  }

  /**
   * Set the monitor gain (0 = silent, 1 = unity). Takes effect immediately on
   * sources that are already scheduled and playing, because they are wired
   * through this node rather than straight to the destination.
   */
  setGain(gain: number): void {
    this.masterGain.gain.value = clampGain(gain);
  }

  /** Resume the context (needs a user gesture in most browsers); throws if
   * it doesn't reach `running` — a silently-`suspended` context would freeze
   * `nowMediaUs()` and make the A/V-sync gate pass vacuously against a dead clock. */
  async start(): Promise<void> {
    if (this.ctx.state !== 'running') {
      await this.ctx.resume();
    }
    if (this.ctx.state !== ('running' as AudioContextState)) {
      throw new Error(
        `AudioContext did not reach "running" (state=${this.ctx.state}). It was likely blocked by the autoplay policy; resume() must be called from a user gesture.`,
      );
    }
  }

  /**
   * Stop and discard any currently scheduled segments, now or at context time `atSec` (a
   * handover: the old sound plays until the new sound starts).
   */
  clear(atSec?: number): void {
    for (const node of this.sources) {
      try {
        if (atSec === undefined) node.stop();
        else node.stop(atSec);
      } catch {
        // Already stopped/ended — AudioBufferSourceNode.stop() throws in that case.
      }
    }
    this.sources = [];
    this.schedule = [];
  }

  /**
   * Replace what is playing without a seam: the clock keeps its line (media time `nowMediaUs()`
   * at `ctx.currentTime`), the new segments take over one scheduling lead from now, and the old
   * ones stop exactly then. For a change while playing (an edit, a solo, a decoded soundtrack
   * arriving); a seek uses {@link scheduleSegments}.
   *
   * @param segmentsFrom - The segments from a media time on (it is called with the handover time).
   */
  rescheduleContinuous(
    segmentsFrom: (mediaStartUs: number) => readonly AudioSegment[],
    leadSec = DEFAULT_SCHEDULE_LEAD_SEC,
  ): void {
    const handoverCtxSec = this.ctx.currentTime + leadSec;
    const handoverUs = mediaTimeUsFromAnchor(this.anchor, handoverCtxSec);
    this.clear(handoverCtxSec);
    this.anchor = { mediaStartUs: handoverUs, ctxStartSec: handoverCtxSec, continuous: true };
    this.startSegments(segmentsFrom(handoverUs));
  }

  /**
   * Start one continuous project-timeline clock and schedule each audible
   * segment at its real project offset. `segments` may be empty: video-only
   * footage still needs a clock, and silent/image/gap spans must consume time.
   */
  scheduleSegments(
    segments: readonly AudioSegment[],
    mediaStartUs = segments[0]?.mediaStartUs ?? 0,
    leadSec = DEFAULT_SCHEDULE_LEAD_SEC,
  ): void {
    this.clear();
    const firstCtxStartSec = this.ctx.currentTime + leadSec;
    this.anchor = { mediaStartUs, ctxStartSec: firstCtxStartSec };
    this.startSegments(segments);
  }

  /** Schedule `segments` on the current anchor. */
  private startSegments(segments: readonly AudioSegment[]): void {
    this.schedule = scheduleSegmentsOnTimeline(
      segments.map((seg) => ({
        mediaStartUs: seg.mediaStartUs,
        durationUs: (seg.durationSec / (seg.playbackRate ?? 1)) * 1_000_000,
      })),
      this.anchor,
    );
    segments.forEach((seg, i) => {
      const scheduled = this.schedule[i];
      if (!scheduled) return;
      const node = this.ctx.createBufferSource();
      node.buffer = seg.buffer;
      if (seg.playbackRate !== undefined && seg.playbackRate !== 1) {
        node.playbackRate.value = seg.playbackRate;
      }
      const timelineSeconds = seg.durationSec / (seg.playbackRate ?? 1);
      let output: AudioNode = node;
      if (seg.strip) {
        const strip = seg.strip(this.ctx);
        output.connect(strip);
        output = strip;
      }
      const gain = this.gainFor(seg.gain, scheduled.ctxStartSec, timelineSeconds);
      if (gain) {
        output.connect(gain);
        output = gain;
      }
      output.connect(this.masterGain);
      node.start(scheduled.ctxStartSec, seg.offsetSec, seg.durationSec);
      this.sources.push(node);
    });
  }

  /** A gain node playing a segment's mix, or none when the mix is unity. */
  private gainFor(
    gain: AudioSegment['gain'],
    ctxStartSec: number,
    timelineSeconds: number,
  ): GainNode | null {
    if (gain === undefined || gain === 1) return null;
    const node = this.ctx.createGain();
    if (typeof gain === 'number') {
      node.gain.value = gain;
      return node;
    }
    node.gain.value = gain.curve[0] ?? 1;
    if (gain.curve.length >= 2 && timelineSeconds > 0) {
      node.gain.setValueCurveAtTime(gain.curve, ctxStartSec, timelineSeconds);
    }
    return node;
  }

  /** The media-clock time (microseconds) right now, derived from `ctx.currentTime`. */
  nowMediaUs(): number {
    return mediaTimeUsFromAnchor(this.anchor, this.ctx.currentTime);
  }

  get contextState(): AudioContextState {
    return this.ctx.state;
  }
}
