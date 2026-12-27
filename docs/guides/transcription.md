# Transcription (ASR)

FramePilot's AI needs to "hear" footage before it can caption it, search it, cut fillers, or
propose a hook — that hearing comes from **speech-to-text (ASR)**, delivered by a **model**, not a
custom ML stack we own (plan `FRAMEPILOT-AI-PRODUCT-PLAN.md` H0.1). This guide covers setup for
the four shipped providers and the editor workflow.

## Providers

| Provider      | Default?    | Where it runs                                                                   | Cost                 | Setup                                           |
| ------------- | ----------- | ------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------- |
| `whisper-cli` | **Yes**     | Locally, via a `whisper-cli` (whisper.cpp) subprocess the Python engine invokes | Free                 | Install the binary + download the model (below) |
| `twelvelabs`  | No (opt-in) | Hosted — **your media is uploaded and indexed by TwelveLabs**                   | TwelveLabs API usage | Shared Media intelligence key in Settings       |
| `groq`        | No (opt-in) | Hosted — **your audio is sent to Groq's API**                                   | Groq API usage       | Dedicated ASR API key in Settings               |
| `nvidia`      | No (opt-in) | Hosted — **your audio is sent to NVIDIA's API**                                 | NVIDIA API usage     | Dedicated ASR API key in Settings               |

The local provider is the default so transcription works fully offline with no consent gate. The
hosted providers are opt-in and always disclosed in Settings.

## Local setup (`whisper-cli`, default)

1. Install whisper.cpp's CLI. On macOS:

   ```bash
   brew install whisper-cpp
   ```

   This installs a `whisper-cli` binary on `PATH`. If your install ships a differently named
   binary (`whisper-cpp`/`main`), the engine also looks for those, or you can point directly at
   it with `FRAMEPILOT_WHISPER_CLI=/path/to/whisper-cli`.

   **This PATH search only happens when the engine runs from source (dev).** The packaged
   desktop sidecar (a frozen PyInstaller build) never searches `PATH` for `whisper-cli` —
   it accepts only `FRAMEPILOT_WHISPER_CLI` (set by the desktop app once the
   `framepilot.local-whisper` Capability Pack is installed, or an explicit path) and refuses,
   naming the Capability Pack install path and the hosted-provider alternative, when neither
   is present. See [`docs/api/capability-packs.md`](../api/capability-packs.md#local-whisper-migration).

2. Download + verify the professional default model (`large-v3-turbo-q5_0`, ~548MiB) — an
   **explicit** step, never a silent download on first transcribe:

   ```bash
   framepilot setup-asr
   # or, from the desktop app / web editor, Settings → AI → Providers →
   # Whisper / Speech-to-text → "Set up"
   ```

   The model is SHA256-verified before it is installed and cached at `~/.framepilot/models`
   (override with `FRAMEPILOT_ASR_MODEL_DIR`) — outside any project directory, since models are
   large and shared across projects.

3. Check readiness at any time:

   ```bash
   framepilot asr-status
   # {"binaryAvailable": true, "model": "large-v3-turbo-q5_0", "modelPresent": true, ...}
   ```

If either the binary or the model is missing, `/transcribe` (and the `transcribe` AI tool's
upstream provider call) reports **honest-unavailable** with an actionable message — it never
fabricates a transcript.

**How long it may take.** Recognition time grows with the audio: `large-v3-turbo-q5_0` took
263 s for a 415 s voiceover on an M-series Mac. The audio decode is bounded by
`FRAMEPILOT_ASSET_MEDIA_TIMEOUT_SECONDS` (60 s); whisper-cli itself is bounded at 2 s per second
of audio, never below 5 minutes. The AI agent's `transcribe` call waits the larger of 15 minutes
and that bound plus 2 minutes, so it never gives up before the engine does.

## TwelveLabs setup (opt-in)

1. Add a TwelveLabs API key in Settings → AI → Speech-to-text, or reuse the key under
   Media intelligence — both fields write the same local credential.
2. Choose **TwelveLabs** as the transcription provider.
3. Transcribe normally. FramePilot uploads the selected file through TwelveLabs' media-asset API,
   waits for the upload to become ready, attaches it to the project's Marengo + Pegasus index,
   then reads TwelveLabs' native timed words from the indexed asset.

   **Audio-only files** (a voiceover, a song; cover art does not count as picture) are uploaded
   under a plain black picture. WHY: TwelveLabs' media-asset API accepts an audio file, but its
   index refuses to attach one — every audio container (MP3, WAV, M4A, even on an audio-only
   Marengo index) answers `404 resource_not_exists` — while the same sound under a picture indexes
   and transcribes normally (verified live, 2026-10-03). The engine encodes that carrier with
   ffmpeg (1 fps, 640×360, AAC) into a temporary folder, never beside your footage, and deletes it
   after the upload; the brain keeps the mapping keyed to the original file's hash. Background
   indexing never uploads audio-only assets — only an explicit transcription does.

There is no silent fallback. If indexing, authentication, or the network fails, the existing
transcript is preserved and the editor shows the real failure. **Try again** starts a fresh upload
after a terminal indexing failure; it does not keep polling the failed remote task. See
[twelvelabs-understanding.md](./twelvelabs-understanding.md) for indexing and privacy details.

## Other hosted setup (`groq` or `nvidia`, opt-in)

1. Get a speech-to-text key from Groq or NVIDIA.
2. In Settings → AI → Speech-to-text, choose the provider and paste its key into the dedicated
   ASR key field. This key is separate from every chat-provider credential.

Groq (`whisper-large-v3`) and NVIDIA (`nemotron-asr-streaming`) return **word-level timestamps
directly**, so no client-side token merging is needed — unlike the local path, which reconstructs
words from whisper.cpp's sub-word tokens.

## Transcribe in the editor

1. Open the **Transcript** tab in the right rail.
2. Choose the audio/video source when the project contains more than one.
3. Select **Transcribe**. The current project is saved first so the trusted desktop host can
   sandbox-resolve the media.
4. The Transcript rail and the header Transcription panel read the same shared job state. If
   **Automatically on import** already started speech-to-text, opening either surface shows the
   provider, elapsed time, and indeterminate progress instead of offering a duplicate Transcribe
   button.
5. On success, the panel reports the timed-word count. **Undo** restores the prior transcript;
   **Retranscribe** replaces it through another reversible patch.

An unavailable provider, missing local model, invalid asset, or empty ASR response is shown as an
error. None of these cases clears an existing transcript.

## How a transcript becomes a patch

1. The explicitly configured provider (local sidecar call, TwelveLabs indexed transcript, or a
   hosted audio client) produces
   `TranscriptWord[]` — real per-word `{ word, start, end }` timings, never interpolated.
2. The model-facing `transcribe` tool accepts only an asset id. The trusted host validates the
   provider result and turns it into a `set_transcript` operation — a normal, reversible
   [timeline operation](../guides/adding-a-timeline-operation.md), exactly like every other AI
   edit.
3. The operation goes through the same validate → preview → apply → undo pipeline as any other
   patch (AGENTS.md invariant 5) — the transcript is never written directly.

## Transcripts saved before word times were measured

Until 2026-10-03 the local provider took word times from whisper.cpp's estimate, which gives the
pause around a word to the word: on one noisy recording a full stop lasted 25 seconds. It has
measured them since. Projects saved before that keep the estimates, and word-level cuts, caption
timing and the checks on words at a cut all read them (#179).

- **In the editor.** The Transcription panel names the clips affected. **Transcribe again** runs
  them one after another through the provider in Settings, stops at the first failure, and keeps
  the old words of any clip it did not finish. It never starts on its own. Undo works per clip.
- **What it replaces.** The words and their times. Transcript words cannot be edited in the app, so
  no correction is lost there. Captions keep their own text and times; to give them the new times,
  generate them again, which replaces caption text you edited.
- **For the assistant.** The project view, `get_mapped_transcript` and the result of an edit say the
  times are estimates. A cut inside an estimated word is a warning; inside a measured word it still
  fails.

**How one is recognised** (`assetsWithEstimatedWordTimes`, `packages/editor-core`). No version is
stored, because a saved transcript already shows it. Only the local engine saves `confidence` and
`speaker` as `null`, so hosted transcripts are never judged. Measured starts fall on whisper's 20 ms
alignment step, estimated ones on any 10 ms: a transcript is old when at least 15% of its starts, and
at least three, are off that step, or when a word lasts longer than the current engine allows. On the
19 local transcripts available, 16 old and 3 current, this was right every time (25 to 75% off the
step before, but for one of two words that its length gave away; at most 6.7% after).

Two limits. Words with no clip recorded against them are not judged. If whisper-cli ever returns no
measured times at all, the engine falls back to estimates, and that new transcript is reported too.

## Word times are settled against the sound

Whisper times words about 0.2 s late and TwelveLabs about 0.8 s early, all through a recording. As a
transcript enters the project the engine measures the recording's pauses, moves the whole transcript by the
offset those pauses show, and keeps every word out of them (`audio/word_times.py`,
[ADR 0219](../adr/0219-word-times-are-settled-against-the-sound.md)). With fewer than ten pauses, as under
music, the transcript is not moved. A transcript already in a project changes only when you transcribe again.

## Sentences (local whisper.cpp)

A recording that starts mid-sentence can come back in lower case without a full stop. The engine first asks
whisper which language it hears. When that is certainly English, a short prompt makes it write sentences.
Other languages are not prompted, because an English prompt turned them into a translation.

## Repetition collapse (local whisper.cpp)

whisper.cpp can fall into a decoding loop on audio with no speech in it — wind, room tone,
handling noise — and emit the same phrase over and over with plausible per-word timings.
One captured project (run a53b7c1f, 2026-09-09) held a 2431-word transcript in which the
six-word phrase "I'll try to follow you later." repeated 396 times consecutively; the agent
read it and correctly called the transcript unusable.

`collapse_repeated_phrases` in `audio/asr.py` runs over the merged word list before the
timings are clamped, so a loop spanning several whisper segments is seen as one run. A
cycle of one to twelve words repeating five or more times in a row is treated as a loop:
the first two cycles are kept, the rest dropped, and one `warning` names the phrase and how
many words went. Words are only removed, never rewritten, so timings stay monotonic. Real
speech does not repeat an identical multi-word segment five times consecutively at
word-boundary precision; the accepted cost is a genuine single word said five or more times
("no no no no no") keeping only two copies. After a loop of several words, the pieces it leaves
behind are dropped too.

`drop_stacked_repeats` then removes repeats that vary too much to be a loop: ten or more words that
alignment put within half a second and that were all said just before.

## Model management internals

- Engine module: `framepilot_engine/audio/asr.py`.
- Sidecar routes: `GET /asr/status`, `POST /asr/setup`, `POST /transcribe` (`service.py`).
- CLI: `framepilot asr-status`, `framepilot setup-asr`.
- Audio prep: ffmpeg extracts mono 16kHz PCM WAV (whisper.cpp's expected input format).
- Word-level timing: whisper-cli is invoked with `-ml 1 -sow --dtw large.v3.turbo -ojf -l auto
-sns -np` (max segment length 1, split-on-word, DTW-based word timestamps, full JSON output,
  automatic language detection, non-speech-token suppression, and no console progress); the parser merges
  whisper.cpp's sub-word BPE tokens into whole words using the leading-space token-boundary
  convention (never a whitespace split of segment text with interpolated timings).
- Results are content-hash cached (`FRAMEPILOT_ASR_CACHE_DIR`, default alongside the model cache)
  so re-transcribing the same file + model is instant on a cache hit.

The model's published Hugging Face LFS SHA256 and byte size are pinned in the registry. A wrong
checksum fails setup closed. Override a checksum only for a deliberately mirrored model via
`FRAMEPILOT_ASR_<MODEL>_SHA256`.

No speech recognizer can promise literal 100% accuracy for every accent, lyric, mix, or recording.
FramePilot's contract is narrower and testable: it preserves the provider's real word offsets
(including leading silence such as a first word at `0.930s`), never interpolates multi-word timing,
never fabricates missing words, and never clears a good transcript after a failed retry.
