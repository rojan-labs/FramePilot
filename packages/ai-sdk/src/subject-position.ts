/**
 * @framepilot/ai-sdk/subject-position — where the subject of a stretch of footage is.
 *
 * WHY: a 9:16 crop keeps less than a third of a 16:9 frame, and nothing in the run knew which
 * third held the subject. Finished cuts shipped a motorbike with the rider cropped off, because
 * every default crop was the centre one and the model had no fact that said otherwise.
 *
 * The engine looks at each source once, at a handful of moments (`analysis/subject_track.py`), and
 * the shot ledger carries what it saw. This module is the one place that turns those looks into an
 * answer about a stretch of the source, and into words. `subject-framing.ts` is what aims and
 * checks crops with it.
 *
 * "Nobody looked", "nothing was there" and "seen too rarely to say" all answer `undefined`: a
 * position is only ever a measured one.
 */
import type { Project } from '@framepilot/timeline-schema';
import type { LedgerSnapshot, SubjectBox, SubjectLook } from './ledger.js';

/** One continuous piece of a source, in source seconds: no cut inside it. */
interface Take {
  readonly start: number;
  readonly end: number;
}

interface SourceSubjects {
  readonly looks: readonly SubjectLook[];
  /** Empty when the source's shots are not known: it is then read as one take. */
  readonly takes: readonly Take[];
}

/** What was seen in each source that shows a subject, by asset id. Plain data: it keys caches. */
export type SubjectTracks = Readonly<Record<string, SourceSubjects>>;

/** A rectangle by its sides, as 0..1 fractions of the source's upright frame. */
export interface Extent {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The subject at one moment, and everybody of comparable size with it (itself included). */
export interface SubjectMoment {
  readonly t: number;
  readonly main: Extent;
  readonly prominent: readonly Extent[];
}

/** Where the subject of a stretch of a source is. */
export interface SubjectPosition {
  /** Everything the main subject covers over the stretch. */
  readonly main: Extent;
  /** Everything all subjects cover over it. */
  readonly everyone: Extent;
  /** How many subjects are usually in the picture at once. */
  readonly count: number;
  /** The subject moment by moment, in source order; never empty. */
  readonly path: readonly SubjectMoment[];
  /** Whether it is somewhere else at the end, or on the way, than where it started. */
  readonly moves: boolean;
}

/** Looks a claim is read from: a stretch shorter than the gaps borrows the nearest ones. */
const LOOKS_WANTED = 3;
/** A subject seen once in a moving shot may be a road sign going by. */
const SEEN_AT_LEAST = 2;
/** Another subject at least this share of the largest one's size may be the one being followed. */
const COMPARABLE_AREA = 0.5;
/** How far, as a share of the frame, a subject's centre travels before it counts as moving. */
const MOVES_BY = 0.1;
/** A centre this far from the middle of the frame is off to that side. */
const OFF_CENTRE_BY = 0.08;

const tracksByLedger = new WeakMap<LedgerSnapshot, SubjectTracks | undefined>();

/**
 * The sources whose subject was seen, from the run's shot ledger.
 *
 * @param ledger - The run's snapshot, if it has one.
 * @returns What was seen in them by asset id, or `undefined` when no source shows a subject.
 */
export function subjectTracks(
  ledger: LedgerSnapshot | null | undefined,
): SubjectTracks | undefined {
  if (!ledger) return undefined;
  if (tracksByLedger.has(ledger)) return tracksByLedger.get(ledger);
  const tracks: Record<string, SourceSubjects> = {};
  for (const { assetId, subjectTrack } of ledger.digests) {
    const looks = subjectTrack?.available === true ? subjectTrack.looks : [];
    if (!looks.some((look) => look.subjects.length > 0)) continue;
    tracks[assetId] = {
      looks: [...looks].sort((a, b) => a.t - b.t),
      takes: takesOf(ledger, assetId),
    };
  }
  const found = Object.keys(tracks).length > 0 ? tracks : undefined;
  tracksByLedger.set(ledger, found);
  return found;
}

/** Whether the engine has looked for a subject in this source, whatever it found. */
export function subjectWasMeasured(
  ledger: LedgerSnapshot | null | undefined,
  assetId: string,
): boolean {
  return (
    ledger?.digests.find((digest) => digest.assetId === assetId)?.subjectTrack?.available === true
  );
}

/** A long take is stored as several shots; those pieces are one take here. */
function takesOf(ledger: LedgerSnapshot, assetId: string): readonly Take[] {
  const shots = ledger.shots
    .filter((shot) => shot.assetId === assetId)
    .sort((a, b) => a.shotIndex - b.shotIndex);
  const takes: Take[] = [];
  for (const shot of shots) {
    const last = takes.at(-1);
    if (shot.splitOf && last !== undefined) takes[takes.length - 1] = { ...last, end: shot.t1 };
    else takes.push({ start: shot.t0, end: shot.t1 });
  }
  return takes;
}

const extentOf = (box: SubjectBox): Extent => ({
  left: box.x,
  right: round(box.x + box.width),
  top: box.y,
  bottom: round(box.y + box.height),
});

/** Sides are sums of measured fractions; six places hides the float noise of adding them. */
const round = (value: number): number => Math.round(value * 1e6) / 1e6;

const union = (extents: readonly Extent[]): Extent => ({
  left: Math.min(...extents.map(({ left }) => left)),
  right: Math.max(...extents.map(({ right }) => right)),
  top: Math.min(...extents.map(({ top }) => top)),
  bottom: Math.max(...extents.map(({ bottom }) => bottom)),
});

export const centreX = ({ left, right }: Extent): number => (left + right) / 2;

const centreDistance = (a: Extent, b: Extent): number =>
  Math.hypot(centreX(a) - centreX(b), (a.top + a.bottom - b.top - b.bottom) / 2);

/** The looks that speak for a stretch: those inside it, then the nearest in the same take. */
function looksFor({ looks, takes }: SourceSubjects, start: number, end: number): SubjectLook[] {
  const inside = (look: SubjectLook): boolean => look.t >= start && look.t <= end;
  const shown = takes.filter((take) => take.start < end && take.end > start);
  const sameTake = (look: SubjectLook): boolean =>
    takes.length === 0 || shown.some((take) => look.t >= take.start && look.t < take.end);
  const gap = (look: SubjectLook): number => Math.max(start - look.t, look.t - end, 0);
  const considered = looks.filter(inside);
  const nearest = looks
    .filter((look) => !inside(look) && sameTake(look))
    .sort((a, b) => gap(a) - gap(b));
  while (considered.length < LOOKS_WANTED && nearest.length > 0) considered.push(nearest.shift()!);
  return considered.sort((a, b) => a.t - b.t);
}

/** The subject at each look, following one of several rather than hopping to whoever is larger. */
function follow(looks: readonly SubjectLook[]): SubjectMoment[] {
  const path: SubjectMoment[] = [];
  for (const { t, subjects } of looks) {
    const largest = Math.max(...subjects.map(({ area }) => area));
    const prominent = subjects
      .filter(({ area }) => area >= largest * COMPARABLE_AREA)
      .map(extentOf);
    const before = path.at(-1)?.main;
    const main =
      before === undefined
        ? extentOf(subjects.find(({ area }) => area === largest)!)
        : prominent.reduce((near, next) =>
            centreDistance(next, before) < centreDistance(near, before) ? next : near,
          );
    path.push({ t, main, prominent });
  }
  return path;
}

/**
 * Where the subject is while a stretch of a source plays.
 *
 * @param tracks - What was seen in the project's sources ({@link subjectTracks}).
 * @param assetId - The source.
 * @param start - Source seconds the stretch starts at.
 * @param end - Source seconds it ends at.
 * @returns Its position, or `undefined` when nothing was measured there or too little was seen to
 *   say: a subject has to be in most of the looks at the stretch.
 */
export function subjectIn(
  tracks: SubjectTracks | undefined,
  assetId: string,
  start: number,
  end: number,
): SubjectPosition | undefined {
  const source = tracks?.[assetId];
  if (source === undefined) return undefined;
  const considered = looksFor(source, start, end);
  const seen = considered.filter((look) => look.subjects.length > 0);
  if (seen.length < Math.min(SEEN_AT_LEAST, considered.length)) return undefined;
  if (seen.length === 0 || seen.length * 2 <= considered.length) return undefined;
  const inside = seen.filter((look) => look.t >= start && look.t <= end);
  const spoken = inside.length > 0 ? inside : seen;
  const path = follow(seen).filter((_, index) => spoken.includes(seen[index]!));
  const centres = path.map(({ main }) => centreX(main));
  const counts = spoken.map(({ subjects }) => subjects.length).sort((a, b) => a - b);
  return {
    main: union(path.map(({ main }) => main)),
    everyone: union(spoken.flatMap(({ subjects }) => subjects.map(extentOf))),
    count: counts[Math.floor(counts.length / 2)]!,
    path,
    moves: Math.max(...centres) - Math.min(...centres) >= MOVES_BY,
  };
}

// ── In words ────────────────────────────────────────────────────────────────────────

/** A stretch of the source's width: `0.54–0.70`. */
export const spanWords = (left: number, right: number): string =>
  `${left.toFixed(2)}–${right.toFixed(2)}`;

function sideWords(centre: number): string {
  if (centre < 0.5 - OFF_CENTRE_BY) return 'left of centre';
  return centre > 0.5 + OFF_CENTRE_BY ? 'right of centre' : 'centred';
}

/** `moves left to right`, or `moves about` when it ends near where it began. */
function movementWords(path: readonly SubjectMoment[]): string {
  const travelled = centreX(path.at(-1)!.main) - centreX(path[0]!.main);
  if (Math.abs(travelled) < MOVES_BY) return 'moves about';
  return travelled > 0 ? 'moves left to right' : 'moves right to left';
}

/**
 * A position with its numbers: `subject at x 0.54–0.70, right of centre, steady`.
 *
 * @param position - From {@link subjectIn}.
 * @returns The words, in fractions of the source's width.
 */
export function subjectWords(position: SubjectPosition): string {
  const { main, everyone, count, path, moves } = position;
  const others =
    count > 1
      ? `; ${String(count)} subjects over x ${spanWords(everyone.left, everyone.right)}`
      : '';
  if (!moves) {
    const side = sideWords(centreX(main));
    return `subject at x ${spanWords(main.left, main.right)}, ${side}, steady${others}`;
  }
  const words = movementWords(path);
  const first = path[0]!.main;
  const last = path.at(-1)!.main;
  const where =
    words === 'moves about'
      ? spanWords(main.left, main.right)
      : `${spanWords(first.left, first.right)} to ${spanWords(last.left, last.right)}`;
  return `subject ${words}, x ${where}${others}`;
}

/**
 * Where a whole source's subject is, for the lists that describe sources.
 *
 * @returns The words, or `undefined` when there is nothing to claim or the source is cut from
 *   several shots: one position would be true of none of them, and each clip's row says its own.
 */
export function subjectSourceWords(
  tracks: SubjectTracks | undefined,
  assetId: string,
): string | undefined {
  if ((tracks?.[assetId]?.takes.length ?? 0) > 1) return undefined;
  const position = subjectIn(tracks, assetId, 0, Number.POSITIVE_INFINITY);
  return position === undefined ? undefined : subjectWords(position);
}

/**
 * Add where each clip's subject is to the row facts the timeline summary renders. Words only, like
 * the other row facts: `list_assets` and `get_clip` carry the numbers.
 *
 * @param project - The project whose clips to read.
 * @param facts - The row facts so far, if any.
 * @param tracks - What was seen in its sources.
 * @returns `facts` itself when nothing was; otherwise a new map with the facts appended.
 */
export function withSubjectFacts(
  project: Project,
  facts: ReadonlyMap<string, string> | undefined,
  tracks: SubjectTracks | undefined,
): ReadonlyMap<string, string> | undefined {
  if (tracks === undefined) return facts;
  const merged = new Map(facts ?? []);
  for (const clip of project.timeline.tracks.flatMap((track) => track.clips)) {
    const position = subjectIn(tracks, clip.assetId, clip.sourceStart, clip.sourceEnd);
    if (position === undefined) continue;
    const { moves, path, main } = position;
    const fact = `subject ${moves ? movementWords(path) : sideWords(centreX(main))}`;
    const words = merged.get(clip.id);
    merged.set(clip.id, words === undefined || words === '' ? fact : `${words} · ${fact}`);
  }
  return merged;
}
