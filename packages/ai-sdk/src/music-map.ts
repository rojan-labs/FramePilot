/**
 * @framepilot/ai-sdk/music-map — a track's beats, bars and sections, in the edit's own time.
 *
 * The engine measures a track in its own seconds (`analysis/music`, ADR 0212). A cut is made in
 * timeline seconds. This module is the one place the two meet: what `detect_beats` tells the
 * model ({@link musicMapReading}) and how the finished cuts sit on the music
 * (`kernel/beat-note.ts`) both read a track through the clips that play it, with the mapping
 * `map_time` uses, so nobody converts a beat by hand.
 *
 * ## Why the reading looks the way it does
 *
 * Every time is written out as a number to cut on. "Every 1.8 s from 7.22" is shorter, but the
 * model then has to add, and a slip there is a cut off the music. Listing every beat of a
 * three-minute track costs more than the whole reading, so the list covers what plays when that
 * is short, or the stretch the call asked for, and otherwise the reading says how to ask.
 */
import {
  buildTimelineMap,
  mapSourceTime,
  spanIsFrozen,
  spanSourceToSequence,
  type ClipSpan,
  type TimelineMap,
} from '@framepilot/editor-core';
import type { Project } from '@framepilot/timeline-schema';
import { z } from 'zod';

const finite = z.number().finite();

const MusicMapSchema = z.object({
  assetId: z.string(),
  duration: finite,
  tempoBpm: finite.positive().nullable(),
  beats: z.array(finite),
  beatsPerBar: finite.nullable(),
  downbeats: z.array(finite),
  sections: z.array(z.object({ start: finite, end: finite, levelDb: finite, level: z.string() })),
  loudestSection: finite.nullable(),
  hits: z.array(z.object({ time: finite, strength: finite })),
  finalHit: finite.nullable(),
  musicEnd: finite.nullable(),
});

/** One track's map, in seconds from the start of its file. */
export type MusicMap = z.infer<typeof MusicMapSchema>;

/** A stretch of time whose beats are wanted one by one. */
export interface BeatWindow {
  readonly start?: number | undefined;
  readonly end?: number | undefined;
}

/** Most times listed without being asked for: about a minute of bars. */
const MAX_UNASKED_TIMES = 40;
/** Most times listed for one asked-for stretch, so a whole hour cannot be dumped. */
const MAX_LISTED_TIMES = 240;
/** Clips of one track named before the rest become a count. */
const MAX_PLACES = 6;
/** Closer than this, the track's seconds and the timeline's are the same number. */
const SAME_TIME_SECONDS = 0.005;

/** Seconds to the hundredth, finer than a frame and as short as the number allows. */
export const musicSeconds = (value: number): string => String(Math.round(value * 100) / 100);

/** Read a `detect_beats` result, or `undefined` when it is not a music map. */
export function parseMusicMap(data: unknown): MusicMap | undefined {
  const parsed = MusicMapSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}

/** The part of the timeline that plays `assetId`. A frozen clip has no sound to place. */
export function musicOnTimeline(project: Project, assetId: string): TimelineMap {
  const map = buildTimelineMap(project.timeline);
  return {
    ...map,
    spans: map.spans.filter((span) => span.assetId === assetId && !spanIsFrozen(span)),
  };
}

/** Where moments of a track land on the timeline, in order. One used twice appears twice. */
export function timesOnTimeline(
  map: TimelineMap,
  assetId: string,
  times: readonly number[],
): number[] {
  return times
    .flatMap((time) => mapSourceTime(map, assetId, time).map((hit) => hit.sequenceTime))
    .sort((a, b) => a - b);
}

const range = (start: number, end: number): string => `${musicSeconds(start)}–${musicSeconds(end)}`;

const signedDb = (db: number): string => `${db > 0 ? '+' : ''}${String(Math.round(db))} dB`;

/** Where a stretch of the track plays within one clip, or `undefined` when it does not. */
function stretchInSpan(span: ClipSpan, start: number, end: number): string | undefined {
  const from = Math.max(start, span.sourceStart);
  const to = Math.min(end, span.sourceEnd);
  if (to - from <= SAME_TIME_SECONDS) return undefined;
  const [a, b] = [spanSourceToSequence(span, from), spanSourceToSequence(span, to)];
  return range(Math.min(a, b), Math.max(a, b));
}

function sectionLines(map: MusicMap, spans: readonly ClipSpan[], sameClock: boolean): string[] {
  return map.sections.map((section, index) => {
    const loudest = index === map.loudestSection ? ', the loudest' : '';
    const played = spans.flatMap((span) => stretchInSpan(span, section.start, section.end) ?? []);
    const plays = sameClock || spans.length === 0 ? '' : ` → ${played.join(' and ') || 'not used'}`;
    return `${range(section.start, section.end)} ${section.level} ${signedDb(section.levelDb)}${loudest}${plays}`;
  });
}

/** What the pulse is, and what to use when there is none. */
function pulseLine(map: MusicMap): string {
  if (map.tempoBpm === null) {
    return (
      'No steady beat: the playing is free or too soft to follow, so there are no beats or bars. ' +
      'The hits and the section changes are what to cut to instead.'
    );
  }
  const interval = musicSeconds(60 / map.tempoBpm);
  const bars =
    map.beatsPerBar === null
      ? 'Which beat starts a bar is not clear.'
      : `${String(map.beatsPerBar)} beats to the bar.`;
  return (
    `Steady beat, ${String(map.tempoBpm)} BPM (a beat every ${interval} s). ${bars}` +
    (map.tempoBpm >= DOUBLE_TIME_BPM ? ' Slow music can read at double its felt tempo.' : '')
  );
}

/** From here up, half the tempo is still a tempo music is written in, so it may be the felt one. */
const DOUBLE_TIME_BPM = 140;

const asksForStretch = (window: BeatWindow): boolean =>
  window.start !== undefined || window.end !== undefined;

/** The beats or bar starts worth listing, or how to ask for them. */
function gridLines(
  map: MusicMap,
  onClock: (times: readonly number[]) => number[],
  window: BeatWindow,
): string[] {
  if (map.tempoBpm === null) return [];
  const beats = onClock(map.beats);
  if (beats.length === 0) return [];
  const bars = onClock(map.downbeats);
  if (asksForStretch(window)) {
    const from = window.start ?? 0;
    const to = window.end ?? Number.POSITIVE_INFINITY;
    const inside = beats.filter((time) => time >= from && time <= to);
    if (inside.length === 0) return ['No beat falls in that stretch.'];
    const barStarts = new Set(bars);
    const listed = inside
      .slice(0, MAX_LISTED_TIMES)
      .map((time) => `${barStarts.has(time) ? '|' : ''}${musicSeconds(time)}`);
    const rest = inside.length - listed.length;
    const more = rest > 0 ? ` … ${String(rest)} more, ask from a later start` : '';
    return [`Beats${bars.length > 0 ? ' (| starts a bar)' : ''}: ${listed.join(' ')}${more}`];
  }
  const [times, noun] = bars.length > 0 ? [bars, 'Bars start at'] : [beats, 'Beats at'];
  const askForBeats = 'call again with start and end for every beat of a stretch';
  if (times.length <= MAX_UNASKED_TIMES) {
    const tail = bars.length > 0 ? `; ${askForBeats}` : '';
    return [`${noun}: ${times.map(musicSeconds).join(' ')}${tail}.`];
  }
  return [
    `First ${bars.length > 0 ? 'bar' : 'beat'} ${musicSeconds(times[0]!)}, last ` +
      `${musicSeconds(times.at(-1)!)}; ${askForBeats}.`,
  ];
}

/** The clips that play the track, as `track seconds at timeline seconds`. */
function placesLine(spans: readonly ClipSpan[], sameClock: boolean): string {
  if (spans.length === 0) {
    return "Not on the timeline yet: times are the track's own seconds. Call again once it is placed to read them in timeline seconds.";
  }
  const shown = spans
    .slice(0, MAX_PLACES)
    .map(
      (span) =>
        `${range(span.sourceStart, span.sourceEnd)} at ${range(span.start, span.end)}` +
        (span.speed === 1 ? '' : ` (${String(span.speed)}× speed)`),
    );
  const rest = spans.length - shown.length;
  const plays = `On the timeline: plays ${shown.join(', ')}${rest > 0 ? ` and ${String(rest)} more` : ''}.`;
  return sameClock
    ? `${plays} The track and the timeline share the same seconds.`
    : `${plays} Times below are timeline seconds, except the sections: track seconds → timeline seconds.`;
}

/**
 * What the model reads from `detect_beats`.
 *
 * @param map - The measured track.
 * @param project - The project as it stands; decides whether times are in timeline seconds.
 * @param window - The stretch whose beats were asked for one by one, on the same clock.
 */
export function musicMapReading(map: MusicMap, project: Project, window: BeatWindow = {}): string {
  const placed = musicOnTimeline(project, map.assetId);
  const { spans } = placed;
  const sameClock =
    spans.length > 0 &&
    spans.every(
      (span) => span.speed === 1 && Math.abs(span.start - span.sourceStart) < SAME_TIME_SECONDS,
    );
  const onClock = (times: readonly number[]): number[] =>
    spans.length === 0 ? [...times] : timesOnTimeline(placed, map.assetId, times);
  const head = [pulseLine(map), placesLine(spans, sameClock), ...gridLines(map, onClock, window)];
  // A stretch is asked for by a run that has read the shape already.
  if (asksForStretch(window) && map.tempoBpm !== null) return head.join('\n');
  const listed = (times: readonly number[]): string => onClock(times).map(musicSeconds).join(' ');
  const hits = listed(map.hits.map((hit) => hit.time));
  const finalHit = map.finalHit === null ? '' : listed([map.finalHit]);
  const musicEnd = map.musicEnd === null ? '' : listed([map.musicEnd]);
  return [
    ...head,
    ...(map.sections.length === 0
      ? ['Nothing audible to map.']
      : [
          `Sections (level against the whole track): ${sectionLines(map, spans, sameClock).join('; ')}.`,
        ]),
    ...(hits === '' ? [] : [`Strongest hits: ${hits}.`]),
    ...(finalHit === ''
      ? []
      : [`Final hit ${finalHit}${musicEnd === '' ? '' : `, sound gone by ${musicEnd}`}.`]),
  ].join('\n');
}
