/**
 * Says that some clips' word times are old estimates, with the one action that measures them
 * (#179). The Transcription panel shows it, because that is where a clip is transcribed.
 *
 * Transcribing again never happens on its own: it takes minutes, it replaces the words, and a
 * hosted provider bills for it. Nothing in the app edits transcript words, so no correction is
 * lost there; captions keep their own copy of the text, and the notice says so.
 */
import type { JSX } from 'react';
import type { Asset, Timeline } from '@framepilot/timeline-schema';
import { Button } from '@framepilot/ui';
import { assetDisplayName } from '../editor/selectors.js';
import type { TranscriptionJob } from '../editor/transcriptionJobs.js';
import { TranscribeError, TranscribeProgress } from './TranscribeProgress.js';

export interface EstimatedWordTimesNoticeProps {
  /** The affected clips. The notice renders nothing when there are none. */
  readonly assets: readonly Asset[];
  readonly timeline: Timeline;
  readonly jobs: ReadonlyMap<string, TranscriptionJob>;
  /** Transcribe every affected clip through the panel's own path. */
  readonly onTranscribeAgain: () => void;
}

/** Whether any caption carries its own words, which transcribing again does not touch. */
const hasMadeCaptions = (timeline: Timeline): boolean =>
  timeline.tracks.some((track) => track.clips.some((clip) => clip.captionCue != null));

export function EstimatedWordTimesNotice({
  assets,
  timeline,
  jobs,
  onTranscribeAgain,
}: EstimatedWordTimesNoticeProps): JSX.Element | null {
  const [first] = assets;
  if (first === undefined) return null;
  const where =
    assets.length === 1 ? assetDisplayName(first, first.id) : `${String(assets.length)} clips`;
  const running = [...jobs.values()].some((job) => job.kind === 'running');
  return (
    <div className="transcription-notice">
      <p>
        The word times in {where} are estimates from an older version of speech-to-text. They can be
        off, so a cut or caption timed to a word can miss. Transcribing again replaces the words and
        measures their times. Undo brings the old ones back.
        {hasMadeCaptions(timeline) &&
          ' Your captions keep their text and times. To give them the new times, generate them ' +
            'again, which replaces any caption text you edited.'}
      </p>
      {assets.map((asset) => {
        const job = jobs.get(asset.id);
        if (job?.kind === 'running') {
          return (
            <TranscribeProgress
              key={asset.id}
              label={assetDisplayName(asset, asset.id)}
              provider={job.provider}
              startedAt={job.startedAt}
            />
          );
        }
        if (job?.kind === 'error') {
          return (
            <TranscribeError key={asset.id} message={job.message} onRetry={onTranscribeAgain} />
          );
        }
        return null;
      })}
      <Button variant="secondary" type="button" disabled={running} onClick={onTranscribeAgain}>
        Transcribe again
      </Button>
    </div>
  );
}
