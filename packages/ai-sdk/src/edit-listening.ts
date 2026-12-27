/**
 * `listen_to_edit`: what a stretch of the edit is heard to say, and whether its cuts lose words.
 *
 * The run hears its own cuts as it goes (`cut-listening.ts`). This is the same listening on
 * request, for any stretch, with the words of the whole mix around it: the way an editor plays a
 * passage back. Both are one call to the engine's evidence route.
 */
import { z } from 'zod/v4';
import type { Project } from '@framepilot/timeline-schema';
import { cutAnswers, cutQuestions, cutRequests } from './cut-listening.js';
import { seconds } from './domain-tools/tool-args.js';
import { heardClips, type SpeechEdge } from './heard-speech.js';
import { timelineFrames } from './loudness-measurement.js';
import type { SourcePauses } from './pauses.js';
import {
  TEMPORAL_EVIDENCE_VERSION,
  TemporalEvidenceBatchSchema,
  type TemporalEvidenceRequest,
} from './temporal-review.js';
import type { HostToolOutcome } from './tool-executor.js';

/** The engine's widest speech window (`MAX_SPEECH_WINDOW_FRAMES`: ten minutes at 60 fps). */
const MAX_SPEECH_WINDOW_FRAMES = 10 * 60 * 60;
const MIX_REQUEST_ID = 'mix';
/** A silence this long starts a new line in the reading. */
const LINE_GAP_SECONDS = 0.7;
const LINE_WORDS = 12;

export const ListenToEditArgsSchema = z
  .object({
    startSeconds: seconds.optional().describe('Timeline seconds; default the start.'),
    endSeconds: seconds.optional().describe('Timeline seconds; default the end.'),
  })
  .strict();

/** One call, resolved: what to ask the engine and how to read its answer. */
interface ListeningPlan {
  readonly requests: readonly TemporalEvidenceRequest[];
  readonly interpret: (data: unknown) => HostToolOutcome;
}

/**
 * Plan one call, or say why there is nothing to listen to.
 *
 * @param project - The working copy.
 * @param rawArgs - The call's arguments, unvalidated.
 * @param pauses - Where each recording's speech stops, when it was measured.
 */
export function planListening(
  project: Project,
  rawArgs: unknown,
  pauses?: SourcePauses,
): ListeningPlan | { readonly refusal: string } {
  const parsed = ListenToEditArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ');
    return { refusal: `Cannot listen to the edit: ${issues}` };
  }
  const frames = timelineFrames(project, parsed.data, 'listen to the edit');
  if ('refusal' in frames) return frames;
  if (frames.endFrame - frames.startFrame > MAX_SPEECH_WINDOW_FRAMES) {
    return {
      refusal:
        `Cannot listen to that much in one call: at most ` +
        `${String(Math.floor(MAX_SPEECH_WINDOW_FRAMES / project.fps))}s. Pass startSeconds and ` +
        'endSeconds, one part at a time.',
    };
  }
  const start = frames.startFrame / project.fps;
  const end = frames.endFrame / project.fps;
  const revision = project.timeline.revision ?? 0;
  const within = (edge: SpeechEdge): boolean => edge.at >= start && edge.at <= end;
  const asked = cutQuestions(project, pauses, within);
  const cuts = cutRequests([...asked.values()], revision);
  const mix: TemporalEvidenceRequest = {
    schemaVersion: TEMPORAL_EVIDENCE_VERSION,
    requestId: MIX_REQUEST_ID,
    projectRevision: revision,
    reason: 'Hear what the edit says',
    kind: 'speech',
    ...frames,
  };
  return {
    requests: [mix, ...cuts],
    interpret: (data) => {
      const batch = TemporalEvidenceBatchSchema.safeParse(data);
      const heard = batch.data?.results.find(({ requestId }) => requestId === MIX_REQUEST_ID);
      if (!batch.success || heard?.kind !== 'speech') {
        return {
          status: 'failed',
          summary:
            'Listening returned no usable answer, so nothing was heard. Say plainly that the ' +
            'edit was not listened to, and do not call listen_to_edit again in this run.',
        };
      }
      const answers = cutAnswers(cuts, batch.data);
      const edges = heardClips(project, pauses, undefined, answers)
        .flatMap((clip) => [
          { side: 'start' as const, edge: clip.start },
          { side: 'end' as const, edge: clip.end },
        ])
        .filter(({ edge }) => within(edge))
        .sort((a, b) => a.edge.at - b.edge.at);
      const lost = edges.filter(({ edge }) => edge.lost !== undefined);
      return {
        status: 'completed',
        summary:
          lost.length === 0
            ? 'Listened to the edit: no words lost at the cuts'
            : `Listened to the edit: ${String(lost.length)} cut(s) lose words`,
        data: {
          startSeconds: start,
          endSeconds: end,
          words: heard.words.length,
          cutsLosingWords: lost.length,
          reading: [
            ...cutLines(edges),
            ...spokenLines(
              heard.words,
              edges.map(({ edge }) => edge.at),
            ),
          ].join('\n'),
        },
      };
    },
  };
}

interface HeardEdge {
  readonly side: 'start' | 'end';
  readonly edge: SpeechEdge;
}

const hundredths = (value: number): string => String(Math.round(value * 100) / 100);

/** What was heard at the speech cuts, worst first. */
function cutLines(edges: readonly HeardEdge[]): string[] {
  const lines = edges
    .filter(({ edge }) => edge.lost !== undefined)
    .map(({ side, edge }) => {
      const { words, toKeep } = edge.lost!;
      const [verb, way] = side === 'end' ? ['stops', 'later'] : ['starts', 'earlier'];
      const near = side === 'end' ? 'ends on' : 'opens on';
      return (
        `${hundredths(edge.at)}s: the speech ${verb} before "${words.join(' ')}" is heard ` +
        `(it ${near} "${edge.answer!.heard.join(' ')}"). ${hundredths(toKeep)}s ${way} keeps it.`
      );
    });
  if (lines.length > 0) lines.unshift('Cuts that lose words:');
  // The words are whole, but the recording is still sounding: a cut heard as abrupt.
  const tight = edges.filter(({ edge }) => edge.question !== undefined && edge.lost === undefined);
  if (tight.length > 0) {
    const places = new Set(tight.map(({ edge }) => `${hundredths(edge.at)}s`));
    lines.push(`No pause at the cut, words whole: ${[...places].join(', ')}.`);
  }
  if (lines.length === 0) {
    lines.push(
      edges.length === 0
        ? 'No transcribed speech starts or stops here.'
        : `Speech starts and stops in pauses at all ${String(edges.length)} edges here.`,
    );
  }
  return lines;
}

/** The words heard, a phrase to a line, broken where the speech is cut. */
function spokenLines(
  words: readonly { readonly word: string; readonly start: number; readonly end: number }[],
  cuts: readonly number[],
): string[] {
  if (words.length === 0) return ['Heard: no words.'];
  const lines: { readonly at: number; readonly words: string[] }[] = [];
  let previous: (typeof words)[number] | undefined;
  for (const word of words) {
    const current = lines.at(-1);
    const middle = (word.start + word.end) / 2;
    const breaks =
      current === undefined ||
      previous === undefined ||
      current.words.length >= LINE_WORDS ||
      word.start - previous.end >= LINE_GAP_SECONDS ||
      cuts.some((cut) => cut > (previous!.start + previous!.end) / 2 && cut <= middle);
    if (breaks) lines.push({ at: word.start, words: [word.word] });
    else current.words.push(word.word);
    previous = word;
  }
  return [
    'Heard, in timeline seconds:',
    ...lines.map((line) => `${hundredths(line.at)} ${line.words.join(' ')}`),
  ];
}
