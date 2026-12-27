/**
 * Audio tools — the clip's level, and the analyses that tell you where to cut.
 *
 * Silence and beat detection sit here rather than in a generic "analysis" bucket
 * because what they measure is sound: the questions they answer ("where are the
 * gaps", "where is the downbeat") are the ones the level and edit decisions in
 * this domain are made from. Transcription is the same argument — it is what the
 * dialogue track says.
 *
 * The resolver-backed `professional_audio`, which owns EQ, compression, ducking
 * and gain automation, lives in `professional-audio.ts`.
 */
import { NothingToChangeError } from '../tool-refusal.js';
import { z } from 'zod/v4';
import type { ToolSpec } from '../tool-registry.js';
import { adjustAudioKeeping, type Operation } from '@framepilot/editor-core';
import type { Clip } from '@framepilot/timeline-schema';
import { analysisTool, mutateTool } from './tool-factories.js';
import { filterString, numeric, seconds } from './tool-args.js';
import { describeNoFiller, fillerCutOps } from '../filler-words.js';
import { ListenToEditArgsSchema } from '../edit-listening.js';
import { MeasureLoudnessArgsSchema } from '../loudness-measurement.js';

const transcribeSchema = z
  .object({
    assetId: filterString(),
  })
  .strict();
const analyzeSilenceSchema = z
  .object({
    assetId: filterString(),
    noiseFloorDb: numeric(z.number()).optional(),
    minSilenceSeconds: seconds.optional(),
  })
  .strict();
// `hardSync` (ADR 0174) and `sensitivity` (ADR 0212) are retired. A model that learned them,
// from an older skill text or its own earlier turns in a resumed session, still sends them, and
// a strict schema would spend a turn on "unrecognized key". Dropped silently: nothing reads them.
const detectBeatsSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'object' || value === null) return value;
    const {
      hardSync: _hardSync,
      sensitivity: _sensitivity,
      ...rest
    } = value as Record<string, unknown>;
    return rest;
  },
  z
    .object({
      assetId: filterString(),
      start: seconds.optional(),
      end: seconds.optional(),
    })
    .strict(),
);

// `add_music` downloads ONE track found by `search_music` and puts it on its own
// music track. The download is a host side effect; the timeline change is the same
// reversible add_asset + add_layer + add_clip patch the Sounds panel builds by hand,
// so an agent-placed bed and a hand-placed one are indistinguishable afterwards —
// including the credit the project records (`Asset.source`, schema v20).
const addMusicSchema = z
  .object({
    remoteId: z.string().min(1),
    atSeconds: seconds.optional(),
    duckUnderTrackId: filterString(),
  })
  .strict();

/** One clip and the level it should play at. */
const clipGainSchema = z
  .object({ clipId: z.string().min(1), gainDb: numeric(z.number()) })
  .strict();

/**
 * Set a clip's level and nothing else about its sound.
 *
 * WHY: the `adjust_audio` operation rebuilds a clip's mix, so one that says only `gainDb`
 * removes a fade or a duck authored a moment earlier, and `measure_loudness` sends the model
 * here exactly when there is a duck to lose.
 */
function levelOp(clip: Clip | undefined, clipId: string, gainDb: number): Operation {
  return clip === undefined
    ? { type: 'adjust_audio', clipId, gainDb }
    : adjustAudioKeeping(clip, { gainDb });
}

export const AUDIO_TOOLS: readonly ToolSpec[] = [
  mutateTool(
    {
      name: 'adjust_audio',
      description:
        'Set the gain in dB (absolute: 0 is unchanged, -18 is a quiet bed) of one ' +
        'clip by clipId, of every clip on a track by trackId (a tiled music bed is one ' +
        'call), or of several clips at once with a gain each in clips, which levels one ' +
        'voice against another. Give exactly one of the three. To lower a bed only ' +
        'while someone speaks, use professional_audio duck_roles.',
      // NOT `derivedFanOut`: that flag is per tool, and it would exempt a one-clip call
      // from the per-turn blast-radius cap too (a repair turn of 200 single adjustments
      // sailed through it). A track-wide call counts one op per clip against the cap,
      // which a tiled bed (eighteen clips in s9-live-all music-bed-quiet) sits well under.
    },
    z
      .object({
        clipId: z.string().min(1).optional(),
        trackId: z.string().min(1).optional(),
        gainDb: numeric(z.number()).optional(),
        clips: z.array(clipGainSchema).min(1).optional(),
      })
      .strict()
      .refine((a) => a.clips !== undefined || a.gainDb !== undefined, {
        path: ['gainDb'],
        message: 'gainDb is required with clipId or trackId.',
      }),
    (a, ctx) => {
      const targets = [a.clipId, a.trackId, a.clips].filter((target) => target !== undefined);
      if (targets.length !== 1 || (a.clips !== undefined && a.gainDb !== undefined)) {
        // Naming the legal move matters: a model that reads "exactly one" as "one must be
        // non-meaningful" reaches for a sentinel and burns a call per guess (__none__,
        // none, x, string were all tried in one run).
        throw new Error(
          'adjust_audio takes exactly one of clipId, trackId or clips — clipId with gainDb for ' +
            'one clip, trackId with gainDb for every clip on a track, or clips with a gainDb ' +
            'each — and leave the other arguments out entirely (do not pass an empty string or ' +
            'a placeholder value).',
        );
      }
      if (a.trackId === undefined) {
        const byId = new Map(
          ctx.project.timeline.tracks.flatMap((t) => t.clips).map((clip) => [clip.id, clip]),
        );
        const gains = a.clips ?? [{ clipId: a.clipId!, gainDb: a.gainDb! }];
        return gains.map(({ clipId, gainDb }) => levelOp(byId.get(clipId), clipId, gainDb));
      }
      const track = ctx.project.timeline.tracks.find((t) => t.id === a.trackId);
      if (!track) {
        throw new Error(
          `Track not found: ${String(a.trackId)}. The tracks in this timeline are: ` +
            `${ctx.project.timeline.tracks.map((t) => t.id).join(', ')}.`,
        );
      }
      if (track.clips.length === 0) {
        throw new Error(`Track ${track.id} has no clips to adjust.`);
      }
      return track.clips.map((clip) => levelOp(clip, clip.id, a.gainDb!));
    },
  ),
  mutateTool(
    {
      name: 'remove_filler_words',
      description:
        'Cut the "um"s and "uh"s out of a recording in one call: every hesitation ' +
        'word in the transcript (um, uh, er, hmm and the like — pass words to use ' +
        'your own list) is ripple-deleted from the clips that play it, with ' +
        'padSeconds (default 0.04) of breath kept on each side so the neighbouring ' +
        'words are not touched. It leaves spoken filler in ("you know", "kind of", an ' +
        'opening "so") and lists each with the words around it: pass spokenFillers ' +
        'with the listed seconds of the ones to cut as well, or "all". Needs a ' +
        'transcript: run transcribe first. assetId limits it to one recording, ' +
        'trackId to one track. Reports how many fillers were cut and the seconds ' +
        'removed, or that the transcript holds none. Use remove_silences for dead ' +
        'air, this for spoken filler.',
      // One ripple_delete per filler word: the count is a fact about the transcript, not
      // the model's choice — the same reasoning as remove_silences and caption_the_edit.
      derivedFanOut: true,
    },
    z
      .object({
        assetId: z.string().min(1).optional(),
        trackId: z.string().min(1).optional(),
        words: z.array(z.string().min(1)).min(1).max(50).optional(),
        spokenFillers: z
          .union([
            z.literal('all'),
            z
              .array(numeric(z.number().min(0)))
              .min(1)
              .max(200),
          ])
          .optional(),
        padSeconds: numeric(z.number().min(0).max(0.5)).optional(),
      })
      .strict(),
    (a, ctx) => {
      if (ctx.project.transcript.length === 0) {
        throw new Error(
          'remove_filler_words: this project has no transcript yet, so there are no words ' +
            'to find. Run transcribe first.',
        );
      }
      const { ops, cuts } = fillerCutOps(ctx.project, a);
      if (cuts.length === 0) {
        const { message, editorReason } = describeNoFiller(ctx.project, a);
        throw new NothingToChangeError(message, editorReason);
      }
      // `ripple_delete`s only — timeline operations.
      return ops as Operation[];
    },
  ),
  analysisTool(
    {
      name: 'transcribe',
      description:
        'Transcribe an audio or video asset. Takes minutes on a long recording, is ' +
        'paid per audio-minute on hosted providers, and is cached per file. The ' +
        'words and their timestamps are written to the project for you; never ' +
        'supply transcript words yourself.',
    },
    transcribeSchema,
  ),
  analysisTool(
    {
      name: 'analyze_silence',
      description:
        "Find the silent ranges in an asset's audio: below noiseFloorDb (default " +
        '-30 dB) for at least minSilenceSeconds (default 0.5). On audio with no ' +
        'speech, quiet ambience counts, so answer "is there real silence" from the ' +
        'level, not the count. Takes seconds, is free, and is cached per file at ' +
        'the default settings. Returns the start, end and duration of each gap in ' +
        'source seconds. Does not edit the timeline.',
    },
    analyzeSilenceSchema,
  ),
  analysisTool(
    {
      name: 'measure_loudness',
      description:
        'Measure loudness the way a delivery spec states it: integrated LUFS, ' +
        'loudness range, true peak (dBTP) and sample peak — of the whole mix or of ' +
        'one role (dialogue, music or sfx, as labelled with set_track_flags), over ' +
        'the whole timeline or startSeconds–endSeconds. Where several clips speak it ' +
        'also reads the level of each voice and names the clips louder or quieter than ' +
        'the rest. Pass the targetLufs and maxTruePeakDbtp you are mixing to and it ' +
        'reports how far off each is and the move that closes the gap. Run it after mixing and again after each ' +
        'change; takes seconds to minutes. Measures; never edits.',
      capabilities: ['audio'],
      // Composes the working project's sound through the engine, like `measure_color`; the
      // standalone MCP surface has no route for it.
      hostUiOnly: true,
    },
    MeasureLoudnessArgsSchema,
  ),
  analysisTool(
    {
      name: 'listen_to_edit',
      description:
        'Play the edit back and hear what it says: the words of the finished mix with their ' +
        'timeline times, for the whole timeline or startSeconds–endSeconds. At each place ' +
        'speech starts or stops it says whether the words there are whole, and when a cut ' +
        'loses one, how far to move that edge to keep it. It hears the recording itself, so ' +
        'it catches what the word times of a transcript miss. Runs on this computer, about ' +
        'ten seconds a minute; sound that has not changed is not heard again. Never edits.',
      capabilities: ['audio'],
      // Composes and hears the working project through the engine, like `measure_loudness`.
      hostUiOnly: true,
    },
    ListenToEditArgsSchema,
  ),
  analysisTool(
    {
      name: 'detect_beats',
      description:
        'Map a piece of music: its tempo and whether the beat is steady, where bars ' +
        'start, its sections and how loud each is, the strongest hits, and where it ' +
        "ends. Pass the music asset's id. Times are timeline seconds once the music " +
        "is on the timeline, and the track's own seconds before that. start and end, " +
        'on that same clock, list every beat of a stretch. Free, takes seconds, ' +
        'measured once per file. Nothing snaps a cut: use the times as given. Does ' +
        'not edit the timeline.',
    },
    detectBeatsSchema,
  ),
  analysisTool(
    {
      name: 'add_music',
      description:
        'Put a track from search_music under the edit. Pass its remoteId; it lands ' +
        "on its own music track from atSeconds (default the start) for the track's " +
        'full length — so a sound effect lands at its moment for its own short ' +
        'length. duckUnderTrackId is the track carrying the sound the music must ' +
        'stay out of the way of: narration usually, but a video track counts when ' +
        'its own audio is what you mean. That track must have clips on it; a ' +
        'refusal names the tracks that do. The file is downloaded into the project, ' +
        'so it keeps working offline. If the track requires crediting, the project ' +
        'records the credit and says so. Undoing removes the track, its layer and ' +
        'the file reference in one step.',
      // Main-process only, like `search_music` — see the note there.
      hostUiOnly: true,
    },
    addMusicSchema,
  ),
  analysisTool(
    {
      name: 'remove_silences',
      description:
        'Cut the dead air out of a recording in one call: measures the silences in ' +
        'the asset that plays on the timeline and ripple-deletes them where that ' +
        'asset is placed, keeping keepSeconds of breath on each side so words never ' +
        'touch. Use it instead of analyze_silence followed by many delete_range ' +
        'calls. Takes seconds, is free, and the measurement is cached per file. ' +
        'assetId names the recording (default: the asset under the first picture ' +
        'clip). minSilenceSeconds (default 0.5) is the shortest pause that counts ' +
        'as dead air: 0.25–0.35 for short-form, 0.8–1.0 to leave long-form room to ' +
        'breathe. noiseFloorDb (default -30) is the level below which audio counts ' +
        'as silent: raise it (towards -25) when room tone or breath is loud enough ' +
        'to hide the gaps. trackId limits the cuts to one track. Returns how many ' +
        'cuts were made and the seconds removed. If nothing was long enough to cut ' +
        'it reports how many silences it measured and the longest one, so lower ' +
        'minSilenceSeconds towards that number rather than raising it.',
      // Runs in the TS executor (measure via the sidecar, cut in ai-sdk); it never reaches the
      // Python dispatcher, exactly like `add_music`.
      hostUiOnly: true,
      // One ripple_delete per measured silence — ~110 on a ten-minute podcast, and the
      // count is a fact about the recording, not something the model chose. Without this
      // the blast-radius bound is a ceiling on how long a recording may be de-ummed. Same
      // reasoning as `caption_the_edit`; see `ToolSpec.derivedFanOut`.
      derivedFanOut: true,
    },
    z
      .object({
        assetId: z.string().min(1).optional(),
        trackId: z.string().min(1).optional(),
        minSilenceSeconds: z.number().min(0.2).max(10).optional(),
        keepSeconds: z.number().min(0).max(2).optional(),
        noiseFloorDb: z.number().max(0).optional(),
      })
      .strict(),
  ),
];
