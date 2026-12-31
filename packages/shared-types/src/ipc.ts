/**
 * @framepilot/shared-types/ipc — the canonical desktop↔renderer IPC data contract.
 *
 * WHY this lives in shared-types and not in either app: the Electron main process
 * (`apps/desktop`) and the renderer (`apps/web-editor`) are independent deployables
 * and must not import each other. Before, the renderer (`editor/bridge.ts`) restated
 * these shapes by hand with no compile-time cross-check, so the two definitions
 * could silently drift. Hoisting the request/response shapes into a package both
 * apps depend on makes this the single source of truth — a drift now fails to
 * compile on one side (plan/PLAN.md Phase 8 hardening, ADR 0023).
 *
 * Only the *data shapes* live here. The channel-name registry (`IpcChannels`) is
 * a desktop concern and stays in `apps/desktop/electron/ipc/contract.ts`.
 *
 * The `project` field on transport types is `unknown` on purpose: it is validated
 * against the Zod schema at each boundary (AGENTS.md invariant 3), so this package
 * needs no dependency on `@framepilot/timeline-schema`.
 */
import type { AppUpdateBridge } from './app-update.js';

/** Lifecycle states of the Python render sidecar (mirrors PRD §9.2 split). */
export type SidecarPhase = 'stopped' | 'starting' | 'ready' | 'failed';

/** Status of the Python render sidecar, surfaced to the renderer for status UI. */
export interface SidecarStatus {
  phase: SidecarPhase;
  /** Base URL the main process uses to reach the engine (renderer never directly). */
  baseUrl: string | null;
  /** Human-readable detail when `phase === 'failed'`. */
  detail: string | null;
}

/** A recently-opened project entry persisted across sessions. */
export interface RecentProject {
  /** Absolute path to the `project.fp.json`. */
  path: string;
  /** Project display name captured at last open (for the recents menu). */
  name: string;
  /** Epoch milliseconds of the last open — caller-supplied (no ambient clock). */
  openedAt: number;
}

/** One page of the home screen's project list: which slice of the full list to return. */
export interface ProjectListRequest {
  /** Index of the first entry to return (0 for the first page). */
  offset: number;
  /** How many entries to return. Main caps this, so a large value is not an error. */
  limit: number;
}

/** A project in the projects folder, as the home screen lists it. */
export interface ProjectListEntry {
  /** Absolute path to the `.fp.json`; open it with `openProject` like a recent entry. */
  path: string;
  /** Display name: the recents entry's name, else the file's `name`, else its file name. */
  name: string;
  /**
   * Epoch milliseconds to show beside the entry: when it was last opened for a recent
   * project, when its file last changed for any other.
   */
  lastActiveAt: number;
  /** True when the entry came from the recently-opened list (those come first). */
  recent: boolean;
  /**
   * The project's frame, read from the head of its file, so the home screen can show each
   * project in its own shape (a 9:16 short reads differently from a 16:9 cut). Absent when
   * the head does not carry it.
   */
  frame?: ProjectListFrame;
  /**
   * A small cached poster for the project, an absolute path inside the projects folder
   * (load it through `fp-media://`). Absent when the project has no thumbnail to make one
   * from, or making one failed.
   */
  posterPath?: string;
}

/** A project's output frame: pixel size and frame rate. */
export interface ProjectListFrame {
  width: number;
  height: number;
  fps: number;
}

/**
 * A page of the project list. `total` counts every listed project, so the caller knows
 * when there is nothing more to load. A malformed request is refused, never guessed at.
 */
export type ProjectListResult =
  { ok: true; entries: ProjectListEntry[]; total: number } | { ok: false; error: string };

/**
 * Discriminated result of opening a project. The caller must handle the failure
 * case explicitly — a project that fails schema validation is never silently
 * coerced (AGENTS.md invariant 3). `project` is `unknown` until validated.
 */
export type ProjectOpenResult =
  | {
      ok: true;
      path: string;
      project: unknown;
      revision?: number;
      capabilityPacks?: CapabilityPackProjectResolutionWire;
      /** Matte masks whose files are missing, changed or damaged (BROKEN) or out of date (STALE). */
      mattes?: readonly MatteValidationIssueWire[];
    }
  | { ok: false; error: string };

/** Result of saving a project (to a path or the default folder). */
export type ProjectSaveResult =
  | { ok: true; path: string; revision?: number }
  | {
      ok: false;
      error: string;
      code?: 'revision_conflict';
      expectedRevision?: number;
      currentRevision?: number;
    };

export interface ProjectPatchCommitRequest {
  readonly projectId: string;
  readonly expectedRevision: number;
  readonly patch: unknown;
  /** Durable run that proposed the patch; used for lifecycle events and undo grouping. */
  readonly runId?: string;
}

export type ProjectPatchConflictKind =
  'disjoint_rebaseable' | 'overlapping_replan' | 'authority_required';

export type ProjectPatchCommitResult =
  | {
      readonly ok: true;
      readonly project: unknown;
      readonly revision: number;
      readonly rebased: boolean;
      /** The host had already committed this exact patch and returned its current snapshot. */
      readonly replayed?: boolean;
      readonly conflictKind?: Extract<ProjectPatchConflictKind, 'disjoint_rebaseable'>;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code: 'project_not_open' | 'revision_conflict' | 'invalid_patch';
      readonly conflictKind?: Exclude<ProjectPatchConflictKind, 'disjoint_rebaseable'>;
      readonly currentRevision?: number;
      readonly issues?: readonly unknown[];
    };

/**
 * A main→renderer **push** event fired when the open project's `project.fp.json`
 * changes on disk from *outside* the renderer — most importantly when an external
 * AI agent edits it through the MCP server. The renderer reloads from this so the
 * UI reflects those edits live, without re-opening the project.
 *
 * `project` is `unknown` until the renderer validates it against the Zod schema
 * (AGENTS.md invariant 3) — a malformed on-disk write is never coerced into the UI.
 */
export interface ProjectChangedEvent {
  /** Absolute path of the project file that changed. */
  path: string;
  /** The freshly-read project document (validated by the renderer before use). */
  project: unknown;
  /** Monotonic host-owned revision for optimistic concurrency. */
  revision?: number;
}

/** Result of revealing a file/folder in the OS file manager. */
export type RevealResult = { ok: true } | { ok: false; error: string };

/**
 * Quality-driven export settings (plan/system-mission Phase 7) — the same fields the
 * engine's `render/export_settings.py` `ExportSettings` validates. The output frame
 * follows the project's aspect ratio; the engine caps the resolution at what the sources
 * hold and reports the target actually used on the job.
 */
export interface ExportSettings {
  resolution?: '480p' | '720p' | '1080p' | '1440p' | '2160p' | 'source';
  fps?: 24 | 25 | 30 | 50 | 60 | 'source';
  quality?: 'low' | 'recommended' | 'high';
  /** Explicit video bitrate in kbit/s; overrides the quality ladder. */
  bitrateKbps?: number;
  videoCodec?: 'h264' | 'hevc';
  container?: 'mp4' | 'mov';
}

/**
 * Request to export (render) a saved project to a video file. The sidecar loads
 * the project from `projectPath` on disk, so the project MUST be saved first.
 */
export interface ExportRequest {
  /** Absolute path of the saved `project.fp.json` the sidecar should render. */
  projectPath: string;
  /** Resolution/fps/quality/codec/container; omit for 1080p, project fps, recommended, H.264, MP4. */
  settings?: ExportSettings;
  /** Burn caption-track text into the output (PRD §6.2, plan 3.3). */
  burnCaptions?: boolean;
  /** Master-bus broadband de-noise (ffmpeg afftdn, plan Phase 6). */
  denoise?: boolean;
  /** EQ preset: flat|warm|bright|voice-clarity (chained ffmpeg equalizer bands, plan H1.4). */
  eq?: string;
  /** Compression preset: voice (ffmpeg acompressor, plan H1.4). */
  compression?: string;
  /** Loudness preset: social|podcast|broadcast (ffmpeg loudnorm, plan Phase 6). */
  loudness?: string;
  /** Master-bus brick-wall limiter (ffmpeg alimiter, plan Phase 6). */
  limiter?: boolean;
  /** True for a fast low-res preview render; false (default) for a final export. */
  preview?: boolean;
}

/**
 * Result of an export. `outputPath` is the validated rendered file on success;
 * on failure `error` carries the render-job message (a broken file is reported,
 * never silently returned). `warnings` are plain sentences about a finished file
 * that may not look or sound as intended; the file is kept (ADR 0211).
 */
export type ExportResult =
  | { ok: true; outputPath: string; state: string; warnings?: readonly string[] }
  /** `error` is one plain sentence; `detail` is the encoder's own text, shown on demand. */
  | { ok: false; error: string; detail?: string };

/**
 * Queue-level status of a submitted (non-preview) render job (H1.3a/H1.3b).
 * Mirrors the sidecar's `JobStatus` enum (`render/queue.py`).
 */
export type ExportJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * One main→renderer push for an in-flight full (non-preview) export, scoped by
 * `requestId` (H1.3b). Mirrors the `aiStreamEvent` pattern: `exportVideoStart`
 * (invoke) returns the id immediately since the sidecar's `POST /render` is
 * itself now async (submit + poll, ADR 0050) — this event stream is how the
 * caller learns about `queued`/`running`/terminal transitions instead of
 * blocking on one opaque promise. `status` is set on every push; `result` is
 * set exactly once, on the terminal push, carrying the same `ExportResult`
 * shape the old synchronous `exportVideo` returned directly.
 */
export interface ExportProgressMessage {
  readonly requestId: string;
  readonly jobId?: string;
  readonly status?: ExportJobStatus;
  /** Render stage while running (preparing_assets / rendering_frames / encoding / validating_output). */
  readonly stage?: string;
  /** 0..1 while running (plan/system-mission P7.6). */
  readonly progress?: number;
  readonly result?: ExportResult;
}

/**
 * Request to save an already-exported video to a user-chosen location via a
 * native "Save As" dialog.
 *
 * WHY this exists: the render engine only ever writes inside the sandboxed
 * projects folder (`exports/<id>.<ext>`, PathTraversalError otherwise) — it can
 * never write directly to an arbitrary user-chosen path. `sourcePath` is that
 * sandboxed render output (`ExportResult.outputPath`); the main process shows
 * the dialog and copies the file to wherever the user picks.
 */
export interface ExportSaveAsRequest {
  /** The sandboxed render output to copy (`ExportResult.outputPath`). */
  sourcePath: string;
  /** Suggested file name shown in the dialog (e.g. `"my-clip.mp4"`). */
  suggestedName?: string;
}

/**
 * Result of a Save As. `error` is the literal `'cancelled'` when the user
 * dismisses the dialog without choosing a location — the original render is
 * untouched in the sandboxed exports folder either way.
 */
export type ExportSaveAsResult = { ok: true; path: string } | { ok: false; error: string };

/**
 * Request to copy an imported media file into the project's media folder.
 *
 * WHY this exists: the renderer imports media via a browser `blob:` object URL,
 * which does not resolve to a disk file — so the Python render engine (which
 * resolves each `asset.path` relative to the project file's folder) reports the
 * assets as unusable. The main process copies the bytes to a per-project
 * subfolder so BOTH the render engine and the `fp-media://` preview protocol
 * resolve the same on-disk file. `data` is the raw file bytes (an `ArrayBuffer`
 * survives structured-clone across the IPC boundary).
 */
export interface MediaImportRequest {
  /** The owning project's id; used to namespace the media subfolder. */
  projectId: string;
  /** Original file name (used, after sanitisation, as the on-disk name). */
  fileName: string;
  /** Raw file bytes to write to disk. */
  data: ArrayBuffer;
}

/**
 * Result of importing a media file. On success, `path` is the **relative** POSIX
 * path (`media/<projectId>/<file>`) to store in `asset.path`; it resolves under
 * the projects root for both the render engine and the preview protocol.
 */
export type MediaImportResult = { ok: true; path: string } | { ok: false; error: string };

/**
 * Bring a file the user picked or dropped into a project WITHOUT copying it (ADR 0201).
 *
 * The main process links the original into `media/<projectId>/` (a symlink), so import
 * costs nothing however large the file is, the way Premiere and Resolve reference media.
 * `sourcePath` comes from the OS (the file picker, or `webUtils.getPathForFile` on a drop);
 * main re-checks it is an existing video, audio or image file before linking.
 */
export interface MediaLinkRequest {
  /** The owning project's id; namespaces the media subfolder. */
  projectId: string;
  /** Absolute path of the file on disk. */
  sourcePath: string;
}

/**
 * How a linked import landed in the media folder.
 *
 * - `linked`: a symlink to the original (the normal case).
 * - `copied`: a copy, because the file is on removable media (an SD card or a disk image,
 *   gone when ejected) or the OS refused a link (Windows without developer mode).
 * - `in-place`: the file already lives inside the projects folder; its own path is used.
 */
export type MediaPlacement = 'linked' | 'copied' | 'in-place';

/** `path` is project-relative POSIX (`media/<projectId>/<file>`), stored in `asset.path`. */
export type MediaLinkResult =
  { ok: true; path: string; placement: MediaPlacement } | { ok: false; error: string };

/** Ask which of the open project's media files are reachable (ADR 0201). */
export interface MediaStatusRequest {
  /** `asset.path` values, as stored. */
  assetPaths: readonly string[];
}

/** One asset path's reachability. */
export interface MediaStatusEntry {
  /** The `asset.path` asked about. */
  path: string;
  /** False when the file is gone: the original moved, was renamed, or its drive is out. */
  online: boolean;
  /** Where the link points (the original's last known location); `null` for a copied file. */
  linkedTo: string | null;
}

export type MediaStatusResult =
  { ok: true; entries: MediaStatusEntry[] } | { ok: false; error: string };

/** An offline clip the relink may reconnect. */
export interface MediaRelinkCandidate {
  /** `asset.path`, as stored. */
  path: string;
  kind: 'video' | 'audio' | 'image';
  /** The clip's known length; a replacement must match it (images are not timed). */
  durationSeconds?: number;
}

/**
 * Reconnect offline media (ADR 0201): main shows the file dialog for `target`, checks the
 * chosen file is the same clip (same length), and repoints the link in place — `asset.path`
 * does not change, so no edit is made and derived media (proxy, thumbnails) is reused. Every
 * clip in `others` whose file sits in the chosen folder, under the same name or the same
 * sub-path, is reconnected too, the way Premiere's "relink others automatically" works.
 */
export interface MediaRelinkRequest {
  projectId: string;
  target: MediaRelinkCandidate;
  others: readonly MediaRelinkCandidate[];
}

export type MediaRelinkResult =
  { ok: true; relinked: string[] } | { ok: false; cancelled?: true; error: string };

/** Speech-to-text engines selectable in Settings → AI → Speech-to-text. */
export type AsrProviderName = 'whisper-cli' | 'twelvelabs' | 'groq' | 'nvidia';

/**
 * Request a real transcription from the trusted desktop host.
 *
 * The renderer supplies only project/asset identity and the non-secret provider
 * choice. The host resolves the media path inside the project sandbox and owns
 * provider credentials and audio bytes.
 */
export interface TranscriptionRequest {
  readonly projectPath: string;
  readonly assetId: string;
  readonly provider: AsrProviderName;
}

/** One validated word timestamp returned by the configured ASR provider. */
export interface TranscriptionWord {
  readonly word: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Result of trusted-host transcription. An empty provider result is a failure,
 * never a successful transcript that can erase existing project words.
 */
export type TranscriptionResult =
  | {
      readonly ok: true;
      readonly assetId: string;
      readonly words: readonly TranscriptionWord[];
    }
  | { readonly ok: false; readonly error: string; readonly unavailable?: boolean };

/**
 * Request to derive engine media (waveform peaks + thumbnails) for an
 * already-on-disk media file, so the timeline can draw real waveforms and the
 * filmstrip can draw real frames instead of skeletons.
 *
 * WHY separate from {@link MediaImportRequest}: that one copies *bytes* onto disk
 * and returns a path; this one takes the resulting on-disk path and asks the
 * Python engine (via the sidecar `/asset-media` route) to derive read-only media
 * for it. Splitting the two keeps the byte-copy fast and lets media derivation
 * fail (engine down) without blocking the import.
 */
export interface ImportAssetRequest {
  /**
   * On-disk media path to derive media for. Resolved and sandboxed under the
   * projects root in the main process before it ever reaches the sidecar
   * (defense in depth — the engine sandboxes too).
   */
  inputPath: string;
  /** How many thumbnail frames to sample across the asset; engine default if omitted. */
  thumbnails?: number;
  /** Also derive a low-res preview proxy for video (H3); engine skips over-long sources. */
  proxy?: boolean;
  /**
   * Project whose brain should record this import (plan B0.4). With `assetId`,
   * the sidecar persists the probe (+ content hash) into the project's derived
   * `brain.sqlite`; omitted → no brain write. Best-effort either way: a brain
   * failure never blocks the import.
   */
  projectId?: string;
  /** The project asset id the imported media belongs to (see `projectId`). */
  assetId?: string;
}

/**
 * Result of deriving engine media for an imported asset. On success `media`
 * carries the read-only, engine-produced handles to attach to the `Asset`
 * (the same shape as `AssetMedia` in `@framepilot/timeline-schema`, restated as
 * a plain inline type so this package stays schema-dependency-free). Failure
 * (engine down, unreadable file) is non-fatal to import — the caller keeps the
 * asset without media (skeleton) and surfaces a non-blocking status.
 */
export type ImportAssetResult =
  | {
      ok: true;
      /**
       * The engine is still working; `media` holds what is ready so far. Send the same
       * request again to go on waiting: a long proxy takes minutes, no single call does, and
       * work nobody asks about any more is stopped. Absent once everything is done.
       */
      pending?: boolean;
      /** How much of the preview proxy is made, 0..1, while `pending`. */
      proxyProgress?: number;
      durationSeconds: number | null;
      kind: 'video' | 'audio' | 'image';
      media: {
        /**
         * Source pixel dimensions, when the engine probed them (schema v21).
         *
         * Both or neither — half a shape is not a shape. Declared here because this
         * type is the IPC contract, and omitting the pair is what silently discarded
         * it: the engine returns width/height and the desktop client forwards them,
         * but nothing downstream could see them, so `AssetMedia.width/height` stayed
         * empty for every imported asset. Schema v21 added those fields precisely to
         * stop landscape sources rendering pillarboxed in a portrait sequence, and
         * both safeguards that read them — `list_assets`' letterbox note and the
         * review's reframe check — were disarmed by their absence rather than by any
         * fault of their own.
         */
        width?: number;
        height?: number;
        /**
         * Display geometry (schema v22), only alongside width/height: non-square pixel
         * aspect ratio and clockwise quarter-turn rotation. Absent ≡ square and unrotated.
         * Mask geometry is stored in display-corrected pixels, so these decide its space.
         */
        pixelAspectRatio?: number;
        rotation?: 0 | 90 | 180 | 270;
        peaks?: number[];
        peaksPerSecond?: number;
        thumbnailPaths?: string[];
        proxyPath?: string;
      };
    }
  | { ok: false; error: string };

/** Input sent from renderer to the AI IPC handlers. */
export interface AiRequest {
  /** Serialised `Project` — validated in the main process before use. */
  project: unknown;
  userPrompt: string;
}

/** Result of an AI chat / plan request (free-form text). */
export type AiTextResult = { ok: true; text: string } | { ok: false; error: string };

/**
 * Result of an AI edit request. The `patch`, `validation`, and `diff` fields are
 * plain JSON — the renderer casts them to the ai-sdk `EditResult` type (the same
 * Zod-validated schema).
 */
export type AiEditResult =
  | { ok: true; patch: unknown; validation: unknown; diff?: unknown; text: string }
  | { ok: false; error: string };

/**
 * The full API surface bridged into the renderer as `window.framepilot`.
 *
 * This is the single source of truth for the bridge shape: the desktop preload
 * implements it and the renderer consumes it, both via `@framepilot/shared-types`,
 * so the implementation and the renderer's view of it cannot drift.
 */
/**
 * Lightweight metadata for one AI-sidebar conversation (Phase 11 M2, ADR 0033) —
 * enough to render the history list without loading the (possibly 20k-event) log.
 */
export interface ConversationSummary {
  readonly id: string;
  /** Project that owns this conversation; histories never cross this boundary. */
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly model: string;
  readonly mode: string;
  readonly pinned: boolean;
  readonly favorite: boolean;
  readonly unread: boolean;
  readonly eventCount: number;
}

/**
 * The persisted unit for one conversation: its summary (kept in a cheap index for
 * `list`) plus the full conversation document as opaque JSON `data`. The main
 * process never parses `data` — it stores the summary in the index and the data in
 * the conversation's own JSON file.
 */
export interface ConversationRecord {
  readonly summary: ConversationSummary;
  readonly data: unknown;
}

/** Result of a conversation save/delete (a reason on failure). */
export interface ConversationSaveResult {
  readonly ok: boolean;
  readonly error?: string;
}

/**
 * The streaming orchestrator modes the AI sidebar drives (Phase 11 M3, ADR 0033).
 * `auto` (ADR 0055) is the model-routed entry point: the main-process orchestrator
 * classifies the command and delegates to chat/agent internally.
 *
 * `planned-edit` was removed with the second mutating execution route it drove
 * (ADR 0126). A renderer that still asks for it is a version mismatch and is rejected at
 * the IPC boundary rather than silently run as something else; historic durable records
 * that carry the string are normalized on read (`run-contracts.ts`).
 */
export type AiStreamMode = 'auto' | 'chat' | 'plan' | 'edit' | 'agent';

/**
 * AI provider names the desktop can drive. Mirrors `ProviderName` in
 * `@framepilot/ai-sdk` (that package depends on this one, so the name list is
 * duplicated here rather than imported — the dependency must not invert).
 */
export type AiProviderName =
  | 'mock'
  | 'anthropic'
  | 'claude-agent-sdk'
  | 'openai-codex'
  | 'nvidia'
  | 'openrouter'
  | 'vercel-gateway'
  | 'groq'
  | 'google'
  | 'ollama'
  | 'deepseek'
  | 'openai-compatible';

/**
 * Every effort level a desktop login provider can offer, lightest first. Which of them a
 * given model takes is on {@link AiModelOption.reasoningEfforts}.
 */
export const AI_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** One of {@link AI_REASONING_EFFORTS}. */
export type AiReasoningEffort = (typeof AI_REASONING_EFFORTS)[number];

/**
 * Keep the levels this build knows, in {@link AI_REASONING_EFFORTS} order.
 *
 * Provider catalogs name levels of their own (Codex lists `ultra` on some models), and one
 * this build cannot store or send must not be offered.
 */
export function knownReasoningEfforts(levels: readonly unknown[]): readonly AiReasoningEffort[] {
  return AI_REASONING_EFFORTS.filter((effort) => levels.includes(effort));
}

/** A model returned by a signed-in provider's account-specific catalog. */
export interface AiModelOption {
  readonly id: string;
  readonly label: string;
  /**
   * The effort levels this model takes, lightest first. Empty means it takes none; absent
   * means the provider did not say.
   */
  readonly reasoningEfforts?: readonly AiReasoningEffort[];
}

/** Login providers whose model catalogs are loaded by the desktop main process. */
export type AiLoginProviderName = 'claude-agent-sdk' | 'openai-codex';

/**
 * A provider the user can select in the sidebar model picker (Phase 11 clarity
 * pass). `ready` is whether the provider is usable now (its API key is configured);
 * **the key itself never crosses the bridge** — only this boolean and display text.
 */
export interface AiProviderInfo {
  readonly name: AiProviderName;
  /** Human label, e.g. "Claude (Anthropic)". */
  readonly label: string;
  /** The model id that will be used, e.g. "claude-opus-4-8". */
  readonly model: string;
  /** Optional login-provider override; absent keeps provider/orchestrator defaults. */
  readonly reasoningEffort?: AiReasoningEffort;
  /** True when the provider can run now (mock is always ready; others need a key). */
  readonly ready: boolean;
  /**
   * The configured OpenAI-compatible base URL, for providers that expose one (Ollama,
   * NVIDIA). Non-secret, so — unlike keys — it IS read back to the UI so the field can
   * show the current value. Absent for providers with a fixed endpoint.
   */
  readonly baseUrl?: string;
}

/**
 * The renderer-visible AI configuration (Settings → AI). Carries **no secrets** —
 * only which provider is active and, per provider, the model id and a `ready` flag
 * (whether an API key is saved). Keys are written via {@link AiConfigUpdate} but
 * never read back across the bridge. On desktop this is persisted to a plaintext
 * `ai-config.json` in the app data dir; in the browser it lives in localStorage.
 */
export interface AiConfig {
  /** The provider AI runs use when the sidebar doesn't override it. */
  readonly activeProvider: AiProviderName;
  /** Every selectable provider with its model + ready (key-present) state. */
  readonly providers: readonly AiProviderInfo[];
  /**
   * NVIDIA API key(s) for **visual embeddings** (media intelligence), comma-separated.
   * NOT a chat provider slot — different product, different rotation semantics.
   *
   * Unlike chat keys, this value IS readable by the renderer (explicit user
   * requirement, plan MEDIA-INTELLIGENCE D5): the Settings input shows it in plain
   * text and the renderer/ai-sdk forwards it to the Python sidecar in request
   * bodies on the `/brain/visual/*` routes. Absent when no key is configured.
   */
  readonly nvidiaEmbeddings?: string;
  /**
   * TwelveLabs API key for **media understanding** (twelvelabs.io). When set, the
   * `/brain/visual/*` routes delegate video/image/audio understanding to
   * TwelveLabs' hosted index instead of the built-in NVIDIA-embed pipeline; unset
   * keeps the built-in one. Its own slot — NOT a chat provider key.
   *
   * Like {@link nvidiaEmbeddings} (and unlike chat keys), this value IS readable by
   * the renderer: the Settings input shows it and the renderer/ai-sdk forwards it to
   * the sidecar in `/brain/visual/*` request bodies. Absent when no key is configured.
   */
  readonly twelveLabs?: string;
  /** Provider used to write per-scene visual descriptions during media indexing. */
  readonly visualCaptionProvider?: AiProviderName;
  /**
   * Dedicated API key for **hosted speech-to-text** (Settings → AI → Speech-to-text),
   * used by the hosted ASR providers (groq/nvidia). Its own slot — NOT a chat provider
   * key: a hosted-ASR account is separate from the chat account (plan H0.1).
   *
   * Like {@link nvidiaEmbeddings} (and unlike chat keys), this value IS readable by
   * the renderer: the Settings input shows it and the renderer forwards it to the
   * transcription path. Absent when no key is configured.
   */
  readonly asrApiKey?: string;
  /**
   * Which speech-to-text provider `transcribe` uses (Settings → AI → Speech-to-text).
   * `whisper-cli` (local) is the default. Persisted here — not just in renderer
   * localStorage — so the desktop main process can honor the selection when the AI
   * agent transcribes, routing hosted providers (groq/nvidia) off-device instead of
   * always falling back to the local engine. Absent ⇒ `whisper-cli`.
   */
  readonly asrProvider?: AsrProviderName;
  /**
   * Model id passed to the hosted ASR provider (Settings → AI → Speech-to-text).
   * Applies to whichever hosted provider is active (groq/nvidia) — its own slot, like
   * {@link asrApiKey}. Absent ⇒ the provider's built-in default (e.g.
   * `nemotron-asr-streaming` for NVIDIA). Round-trips to the UI (non-secret).
   */
  readonly asrModel?: string;
  /**
   * Whether a Pexels API key is configured — **the key itself is never sent**.
   *
   * This is the first provider slot in the app to follow the chat-key custody
   * rule rather than the {@link twelveLabs}/{@link asrApiKey} one. Those two are
   * renderer-readable because the renderer *forwards* them: to the sidecar in a
   * `/brain/visual/*` body, and to the transcription path. Nothing forwards this
   * one — main holds it, main makes every request — so the renderer is given a
   * boolean and nothing to leak
   * (`plan/3rd-party-sourcing/photo-video/CONTRACTS.md` §2).
   */
  readonly pexelsReady?: boolean;
}

/**
 * A write to the AI configuration. Any subset may be provided. Setting a key to
 * `null` clears it; a string saves it. Keys flow renderer→main only (write-only).
 */
export interface AiConfigUpdate {
  /** Switch the active provider. */
  readonly activeProvider?: AiProviderName;
  /** Per-provider API key: a string saves it, `null` clears it. */
  readonly keys?: Partial<Record<AiProviderName, string | null>>;
  /** Per-provider model id override. */
  readonly models?: Partial<Record<AiProviderName, string>>;
  /** Login-provider reasoning override; `null` restores automatic behavior. */
  readonly reasoningEfforts?: Partial<Record<AiLoginProviderName, AiReasoningEffort | null>>;
  /**
   * Per-provider OpenAI-compatible base URL (Ollama, NVIDIA): a string saves it, `null`
   * clears it (revert to the provider default). Non-secret, so it round-trips to the UI.
   */
  readonly baseUrls?: Partial<Record<AiProviderName, string | null>>;
  /**
   * Comma-separated NVIDIA API key(s) for visual embeddings: a string saves it,
   * `null` (or empty) clears it. Unlike chat keys this slot round-trips to the UI —
   * see {@link AiConfig.nvidiaEmbeddings} for WHY.
   */
  readonly nvidiaEmbeddings?: string | null;
  /**
   * TwelveLabs media-understanding API key: a string saves it, `null` (or empty)
   * clears it. Unlike chat keys this slot round-trips to the UI — see
   * {@link AiConfig.twelveLabs} for WHY.
   */
  readonly twelveLabs?: string | null;
  /** Select the saved AI provider that captions indexed scenes. */
  readonly visualCaptionProvider?: AiProviderName;
  /**
   * Dedicated hosted speech-to-text API key: a string saves it, `null` (or empty)
   * clears it. Unlike chat keys this slot round-trips to the UI — see
   * {@link AiConfig.asrApiKey} for WHY.
   */
  readonly asrApiKey?: string | null;
  /** Select the speech-to-text provider `transcribe` uses (see {@link AiConfig.asrProvider}). */
  readonly asrProvider?: AsrProviderName;
  /**
   * Model id for the hosted ASR provider: a non-empty string saves it, `null`/empty
   * clears it (revert to the provider default). See {@link AiConfig.asrModel}.
   */
  readonly asrModel?: string | null;
  /**
   * Pexels API key for stock photo/video search: a non-empty string saves it,
   * `null` (or empty) clears it.
   *
   * Write-only in the strict sense — it goes renderer→main and never comes back.
   * {@link AiConfig.pexelsReady} is all the renderer ever learns about it.
   */
  readonly pexelsApiKey?: string | null;
}

/** A renderer-safe visual-index slice; caption credentials stay in desktop main. */
export interface VisualIndexRequest {
  readonly projectId: string;
  readonly projectPath?: string;
  readonly project?: Record<string, unknown>;
  readonly assetIds?: readonly string[];
  readonly nvidiaKeys?: string;
  /** TwelveLabs API key; when set, indexing is delegated to TwelveLabs. Never logged. */
  readonly twelveLabsKey?: string;
  readonly jobId?: string;
  readonly maxAssets?: number;
}

export interface VisualIndexItemResult {
  readonly assetId: string;
  readonly ok: boolean;
  readonly indexed: number;
  readonly captioned: number;
  readonly reason?: string | null | undefined;
  /**
   * Per-tier disposition for this asset — `ok`, `skipped: <why>` or `failed: <why>` for
   * each of the shot ledger's three provenance groups (ADR 0175). Absent on an engine
   * that predates the ledger, which is not the same fact as "no tier ran".
   */
  readonly tiers?: Record<string, string>;
}

export interface VisualIndexResult {
  readonly available: boolean;
  readonly reason?: string | null | undefined;
  readonly jobId?: string | null | undefined;
  readonly cursor: number;
  readonly total: number;
  readonly done: boolean;
  readonly indexed: number;
  readonly captioned: number;
  readonly captionsReason?: string | null | undefined;
  /** Per-tier disposition for the whole slice; see {@link VisualIndexItemResult.tiers}. */
  readonly tiers?: Record<string, string>;
  /** Shot-ledger coverage across the job's worklist, in SHOTS. */
  readonly coverage?: VisualTierCoverageResult | null | undefined;
  readonly items: VisualIndexItemResult[];
}

/**
 * Shot-ledger coverage as counts of shots, per tier, out of `total` (ADR 0175).
 *
 * The three tiers degrade independently: `measured` is the keyless ffmpeg floor,
 * `labelled` needs an embedding key or the local pack, `described` needs a vision
 * provider. Reporting one of them as "indexed" is the misreport this shape prevents.
 */
export interface VisualTierCoverageResult {
  readonly measured: number;
  readonly labelled: number;
  readonly described: number;
  readonly total: number;
}

/**
 * A prior conversation turn threaded into the model context for multi-turn coherence
 * (reliability R2 B1). Structurally matches `AiMessage` in `@framepilot/ai-sdk` but is
 * declared here to keep the dependency from inverting. Only user/assistant turns are
 * sent; main re-validates and bounds the window.
 */
export interface AiStreamHistoryMessage {
  readonly role: 'user' | 'assistant' | 'system' | 'tool';
  readonly content: string;
}

/** A timeline selection range in seconds that scopes the model context (R2 B3). */
export interface AiStreamSelection {
  readonly start: number;
  readonly end: number;
}

/** Versioned, ephemeral editor state captured when a streaming turn starts. */
export interface AiStreamInteractionContext {
  readonly schemaVersion: 2;
  readonly projectRevision: number;
  readonly timelineRevision: number;
  readonly sequenceId: string;
  readonly playhead: { readonly seconds: number; readonly frame: number };
  readonly selection: {
    readonly primaryClipId?: string;
    readonly clipIds: readonly string[];
    readonly trackIds: readonly string[];
    readonly effectLayerIds?: readonly string[];
    readonly keyframes?: readonly {
      readonly clipId: string;
      readonly property: string;
      readonly time: number;
    }[];
    readonly timeRange?: AiStreamSelection;
  };
  readonly visibleTimelineRange?: AiStreamSelection;
  readonly sourceMonitor?: {
    readonly assetId: string;
    /** Rational source-monitor timebase used to interpret its frame positions. */
    readonly rate: { readonly numerator: number; readonly denominator: number };
    readonly playhead: { readonly seconds: number; readonly frame: number };
    readonly markedRange?: { readonly startFrame: number; readonly endFrame: number };
  };
}

/**
 * Agent-run tuning forwarded to the agent loop (agent mode only). Mirrors the safe,
 * serialisable subset of `AgentOptions` in `@framepilot/ai-sdk`; `render` is
 * intentionally omitted (the in-loop preview render is a separate, gated surface).
 * Every field is bounded/allowlist-checked in main before use.
 */
export interface AiStreamAgentOptions {
  readonly maxSteps?: number;
  readonly maxOpsPerTurn?: number;
  readonly maxOpsPerRun?: number;
  /** Cost bound on the run in USD (goal.md D); defaults in the SDK. */
  readonly maxUsd?: number;
  /** Wall-clock bound on the run in minutes; defaults in the SDK. */
  readonly maxMinutes?: number;
  readonly autoRepair?: boolean;
  readonly planFirst?: boolean;
  readonly durationTargetSeconds?: number;
  readonly targetPlatform?: 'reels' | 'tiktok' | 'shorts' | 'linkedin' | 'x';
  /**
   * The plans this conversation's earlier runs ended with, one per request (the SDK's
   * `modelPlanRecordsFromEvents`). The SDK reads them only when the router says the message
   * continues an earlier request (AL5). Re-validated and bounded in main
   * (`parseModelPlanRecords`); anything malformed is dropped.
   */
  readonly priorPlans?: readonly AiStreamModelPlanRecord[];
  /**
   * Continue an interrupted run (the sidebar's Resume): the SDK's `ResumeCheckpoint`.
   * Carries the run's memory only, never its edits — the project already holds those.
   * Re-validated and bounded in main.
   */
  readonly resume?: AiStreamResumeCheckpoint;
}

/** An interrupted run's memory on the wire — mirrors the SDK's `ResumeCheckpoint`. */
export interface AiStreamResumeCheckpoint {
  readonly log: readonly string[];
  readonly stepsCompleted: number;
  readonly working?: unknown;
  readonly modelPlan?: unknown;
}

/** One earlier run's plan on the wire — mirrors the SDK's `ModelPlanRecord`. */
export interface AiStreamModelPlanRecord {
  readonly objectiveKey: string;
  readonly items: readonly {
    readonly task: string;
    readonly status: 'pending' | 'in_progress' | 'done' | 'blocked';
    readonly note?: string;
  }[];
}

/**
 * The user's cross-project editorial defaults (K5.1b/K6.1), threaded into the model
 * context in main so the desktop path inherits them like the browser path. Every field
 * is sanitised/bounded in main before use. Holds no secrets.
 */
export interface AiStreamUserMemory {
  readonly targetAudience?: string;
  readonly brandStyle?: string;
  readonly captionStyle?: string;
  readonly preferredPacing?: string;
  readonly favoriteExportPlatforms?: readonly string[];
}

/**
 * A request to start a streaming AI run in the main process. `project` is the
 * opaque project JSON (re-validated in main); the conversation/turn ids stamp the
 * emitted events. Carries no secrets — the API key stays in the main process.
 */
/**
 * One analyzed reference attachment as it crosses the IPC bridge (plan/system-mission
 * Phase 3). Structurally the ai-sdk `ReferenceProfile`; validated by its zod schema in the
 * main process before it reaches the context builder.
 */
/**
 * References one turn may carry.
 *
 * Lives here, beside the wire type, because BOTH ends must agree on it. The host throws
 * when a turn exceeds it (`parseReferences`), and the renderer derives the live set that
 * has to fit — so a renderer holding a different number does not produce a warning, it
 * produces a run that fails at the transport boundary with the composer already emptied
 * and Retry replaying the same doomed set forever.
 */
export const MAX_REFERENCES_PER_TURN = 8;

/** One reference attachment's file on disk (see `AiStreamRequest.referenceFiles`). */
export interface AiStreamReferenceFile {
  /** The {@link AiStreamReferenceProfile.id} this file belongs to. */
  readonly id: string;
  /** The imported copy, projects-root-relative (as the media import returned it). */
  readonly path: string;
}

export interface AiStreamReferenceProfile {
  readonly id: string;
  readonly role:
    | 'style'
    | 'pacing'
    | 'caption-style'
    | 'color'
    | 'brand-logo'
    | 'thumbnail'
    | 'b-roll'
    | 'character'
    | 'design';
  readonly kind: 'video' | 'image';
  readonly fileName: string;
  readonly contentHash: string;
  readonly analyzedAt: string;
  readonly constraints: readonly string[];
  readonly video?: Record<string, unknown> | undefined;
  readonly image?: Record<string, unknown> | undefined;
}

/**
 * `framepilot:preview:text-raster` — one text clip or unstyled caption rasterised by the engine's
 * own Pillow path, so the program monitor's glyphs are the export's (PX2.3).
 */
export interface PreviewTextRasterRequest {
  readonly kind: 'text' | 'caption' | 'shape';
  /** The text effect's params (kind `text`), or the shape effect's params (kind `shape`). */
  readonly params?: Readonly<Record<string, unknown>>;
  /**
   * Kinds `text` and `shape`: the clip animates `rotation`, so the engine draws the rotation-safe
   * square the export turns it inside (plan/elements EL2b.4).
   */
  readonly rotates?: boolean;
  /** The caption cue text (kind `caption`). */
  readonly text?: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  // A STYLED caption (kind `caption` with a track or clip style): the engine builds it through
  // the compiler's own caption layer and samples it at `frameTime`. A text overlay typing itself
  // in (kind `text`, `params.reveal`) is asked for the same way, by its span and `frameTime`.
  /** The caption track's default style, as the project stores it. */
  readonly trackStyle?: Readonly<Record<string, unknown>>;
  /** The cue's own style override. */
  readonly clipStyle?: Readonly<Record<string, unknown>>;
  /** The cue's timed words, in timeline seconds. */
  readonly words?: readonly {
    readonly word: string;
    readonly start: number;
    readonly end: number;
  }[];
  /** The cue's or the typing text's span on the timeline, in seconds. */
  readonly clipStart?: number;
  readonly clipEnd?: number;
  /** Timeline seconds of the frame to draw (motion and word states). */
  readonly frameTime?: number;
  /**
   * A styled caption or a typing text only: the timeline seconds of a window of frames to draw in ONE call (the
   * monitor's playback prefetch; at most {@link PREVIEW_CAPTION_MAX_FRAMES}). The result then
   * carries `sequence`, and its top-level raster is the first of these frames. A host that cannot
   * answer a window answers `frameTime` alone and leaves `sequence` out; the monitor then asks per
   * frame.
   */
  readonly frameTimes?: readonly number[];
}

/** Most frame times one styled-caption window may ask for (`MAX_CAPTION_FRAMES` in the engine). */
export const PREVIEW_CAPTION_MAX_FRAMES = 120;

/** One text, caption or shape raster as the engine drew it. */
export interface PreviewTextRasterImage {
  readonly width: number;
  readonly height: number;
  /** Straight RGBA as Pillow stores it, row-major, top row first. */
  readonly rgba: Uint8Array;
  /**
   * A caption's paste position, or a shape's untransformed top-left (the frame plan's
   * `shape` bounds); `null` for a text clip (the frame plan places it).
   */
  readonly x: number | null;
  readonly y: number | null;
  /**
   * A frosted-glass chip's coverage, `width` x `height` bytes: where the picture behind the
   * caption is replaced by its blur. Absent without a frost.
   */
  readonly backdrop?: Uint8Array;
  /** The frost's Gaussian standard deviation in output pixels (Pillow `GaussianBlur`). */
  readonly backdropSigmaPx?: number;
}

export type PreviewTextRasterResult =
  | (PreviewTextRasterImage & {
      ok: true;
      /** True when the raster (a styled caption's, a typing text's) changes with the frame time. */
      readonly animated?: boolean;
      /**
       * With `frameTimes`: each distinct raster once, and which one each requested time shows
       * (`rasters[index[i]]` is drawn at `frameTimes[i]`). `index` is shorter than `frameTimes`
       * when the engine's byte budget ran out; the frames past it were not drawn.
       */
      readonly sequence?: {
        readonly index: readonly number[];
        readonly rasters: readonly PreviewTextRasterImage[];
      };
    })
  | {
      ok: false;
      error: string;
      /**
       * True when the engine was unreachable, slow or failing (worth asking again soon); absent or
       * false when it refused this request as undrawable (asking again would be refused again).
       */
      readonly transient?: boolean;
    };

/** `framepilot:references:analyze` — measure one attached reference file once. */
export interface AnalyzeReferenceRequest {
  readonly projectId: string;
  /** Path returned by the media import (relative to the projects root, or absolute inside it). */
  readonly inputPath: string;
  readonly id: string;
  readonly fileName: string;
  readonly kind: 'video' | 'image';
  readonly role: AiStreamReferenceProfile['role'];
  readonly refresh?: boolean;
}

/**
 * Why a reference analysis did not happen, when the reason is not the file.
 *
 * `unlicensed` is the host refusing to run the work at all, and it is a different kind
 * of answer from "this file could not be measured": nothing about the attachment is
 * wrong, and retrying changes nothing until the app is activated. Without this flag the
 * renderer could only report the refusal as a failed analysis with a Re-analyze button
 * that is guaranteed to fail again.
 */
export type AnalyzeReferenceFailureReason = 'unlicensed';

export type AnalyzeReferenceResult =
  | { ok: true; profile: AiStreamReferenceProfile; cached: boolean }
  | { ok: false; error: string; reason?: AnalyzeReferenceFailureReason };

export interface AiStreamRequest {
  readonly mode: AiStreamMode;
  /** Legacy/browser compatibility document; desktop resolves authoritative state by id. */
  readonly project?: unknown;
  readonly projectId?: string;
  readonly projectRevision?: number;
  readonly userPrompt: string;
  readonly conversationId: string;
  readonly turnId: string;
  /** Durable run id when the desktop stream is attached to protocol-v1 authority. */
  readonly durableRunId?: string;
  /**
   * The provider to run this request with. When omitted, main uses its configured
   * default (`FRAMEPILOT_AI_PROVIDER`). Validated against an allowlist in main.
   */
  readonly provider?: AiProviderName;
  /**
   * Prior conversation turns for multi-turn coherence (R2 B1). Threaded into the
   * model context in main; bounded to the most-recent window. Validated in main.
   */
  readonly history?: readonly AiStreamHistoryMessage[];
  /** The current timeline selection, so context is scoped on a large project (R2 B3). */
  readonly selection?: AiStreamSelection;
  /** Live editor referents used by the deterministic target resolver. */
  readonly interaction?: AiStreamInteractionContext;
  /** The user's cross-project editorial defaults (K5.1b/K6.1). Sanitised in main. */
  readonly userMemory?: AiStreamUserMemory;
  /** Agent-mode tuning (plan/caps/auto-repair/duration). Ignored for non-agent modes. */
  /** Analyzed reference attachments for this turn (Phase 3). */
  readonly references?: readonly AiStreamReferenceProfile[];
  /**
   * Where each reference's file is (EQ18), so main can show an IMAGE reference to a model
   * that reads images. Kept apart from the profiles on purpose: a profile is what the model
   * reads and what the SDK validates, and a path is neither. Main honours an entry only
   * for a reference also listed in `references`, and only inside the projects root.
   */
  readonly referenceFiles?: readonly AiStreamReferenceFile[];
  /** Clips/assets the user pinned via the composer's "@" picker (P8.7); desktop parity P2.4. */
  readonly pinned?: readonly AiStreamPinnedEntity[];
  /** `edit` mode only: propose candidate takes instead of one edit (P13.1). */
  readonly variations?: boolean;
  readonly agentOptions?: AiStreamAgentOptions;
}

/** One entity pinned as extra model context — mirrors the SDK's `PinnedEntity`. */
export interface AiStreamPinnedEntity {
  readonly kind: 'clip' | 'asset';
  readonly id: string;
  readonly label: string;
}

/**
 * One main→renderer push for a streaming run, scoped by `requestId` so the
 * renderer only consumes its own run's events. Exactly one of `event` (an opaque
 * `AiEvent` JSON), `done`, or `error` is set. `event` is `unknown` because the
 * `AiEvent` type lives in `@framepilot/ai-sdk`, which depends on this package
 * (the dependency must not invert).
 */
export interface AiStreamEventMessage {
  readonly requestId: string;
  readonly event?: unknown;
  /** WAL sequence assigned before this event was published. */
  readonly durableSequence?: number;
  readonly done?: boolean;
  readonly error?: string;
}

/**
 * Durable orchestration protocol v1 transport projection. The validating Zod
 * schemas live in `@framepilot/ai-sdk`; these dependency-free shapes keep the
 * Electron preload and renderer statically synchronized with that boundary.
 */
export type DurableRunCommandKind =
  | 'approve_plan'
  | 'reject_plan'
  | 'answer'
  | 'steer'
  | 'cancel'
  | 'resume'
  | 'accept_patch'
  | 'reject_patch';

export interface DurableRunStartRequest {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly userPrompt: string;
  /**
   * Modes a renderer may START a durable run in. `planned-edit` was removed with the second
   * mutating execution route (ADR 0126) and is rejected at the IPC boundary; historic durable
   * records that still carry it are normalized to `agent` on read. Kept in lockstep with
   * `DURABLE_RUN_MODES` in `@framepilot/ai-sdk` by a compile-time check there (this package
   * cannot import from that one — the dependency runs the other way).
   */
  readonly mode: 'auto' | 'chat' | 'plan' | 'edit' | 'agent' | 'review';
  readonly selection?: unknown;
  readonly agentOptions?: unknown;
  readonly contextHandles?: readonly string[];
  readonly patchPolicy?: 'review' | 'auto_commit';
}

export interface DurableRunCommandRequest {
  readonly runId: string;
  readonly projectId: string;
  readonly expectedProjectRevision?: number | undefined;
  readonly kind: DurableRunCommandKind;
  readonly payload: unknown;
}

export interface DurableRunCommandEnvelope {
  readonly schemaVersion: 1;
  readonly commandId: string;
  readonly runId: string;
  readonly projectId: string;
  readonly expectedProjectRevision?: number | undefined;
  readonly issuedAt: number;
  readonly kind: 'start' | DurableRunCommandKind;
  readonly payload: unknown;
}

export interface DurableRunEvent {
  readonly schemaVersion: 1;
  readonly eventId: string;
  readonly runId: string;
  readonly projectId: string;
  readonly sequence: number;
  readonly causedByCommandId?: string | undefined;
  readonly causedByEffectId?: string | undefined;
  readonly projectRevision?: number | undefined;
  readonly occurredAt: number;
  readonly kind: string;
  readonly payload: unknown;
}

export type DurableRunStatus =
  | 'idle'
  | 'accepted'
  | 'thinking'
  | 'searching'
  | 'reading'
  | 'planning'
  | 'awaiting_approval'
  | 'awaiting_answer'
  | 'awaiting_input'
  | 'editing'
  | 'executing'
  | 'generating'
  | 'running_tool'
  | 'rendering'
  | 'reconciling'
  | 'verifying'
  | 'awaiting_review'
  | 'suspended'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DurableRunSnapshot {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly projectId: string;
  readonly status: DurableRunStatus;
  readonly outcome?: unknown | undefined;
  readonly baseProjectRevision: number;
  readonly currentProjectRevision: number;
  readonly lastSequence: number;
  readonly graphVersion: number;
  readonly tasks: readonly unknown[];
  readonly effects: readonly unknown[];
  readonly patchDecisions: readonly unknown[];
  /** Canonical causal ledger for recovery and development diagnostics. */
  readonly workingState?: unknown | undefined;
  readonly pendingGate?: unknown | undefined;
  readonly budgets: Readonly<Record<string, unknown>>;
  readonly contextHandles: readonly string[];
  readonly patchPolicy: 'review' | 'auto_commit';
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DurableRunAccepted {
  readonly command: DurableRunCommandEnvelope;
  readonly event: DurableRunEvent;
  readonly snapshot: DurableRunSnapshot;
}

export interface DurableRunSnapshotRequest {
  readonly runId: string;
  readonly projectId: string;
}

export interface DurableRunSubscribeRequest extends DurableRunSnapshotRequest {
  readonly afterSequence: number;
}

export interface DurableRunSubscription {
  readonly subscriptionId: string;
  readonly snapshot: DurableRunSnapshot | null;
  readonly events: readonly DurableRunEvent[];
  readonly hasMore: boolean;
}

export interface DurableRunEventMessage {
  readonly subscriptionId: string;
  readonly event?: DurableRunEvent;
  readonly resyncRequired?: { readonly afterSequence: number };
}

export interface DurableRunAckRequest {
  readonly subscriptionId: string;
  readonly sequence: number;
}

/**
 * The editor's reply to a question the MODEL asked mid-run (P12, `ask_user`).
 *
 * `toolCallId` addresses the exact `ask` event being answered, so a late reply to an
 * abandoned question can never satisfy a different one. `cancelled` means the editor
 * dismissed the question rather than answering — the run stops; it is never reported to
 * the model as if they had said something.
 */
export type AiStreamAnswerMessage =
  | { readonly toolCallId: string; readonly kind: 'answered'; readonly answer: string }
  | { readonly toolCallId: string; readonly kind: 'cancelled' };

/**
 * License gate (100%-paid app). The desktop requires a valid Dodo Payments license
 * key to run. `licensed` is the convenience boolean the renderer gate reads; the
 * license key + instance id NEVER cross the bridge — only this projection does.
 */
export type LicenseStatusKind = 'valid' | 'invalid' | 'needs_activation';

export interface LicenseStatus {
  readonly status: LicenseStatusKind;
  /** True only when the app should unlock (status === 'valid'). */
  readonly licensed: boolean;
  /**
   * Known expiry (ISO string) or null. Dodo's public license API does not report
   * one for subscription keys — validity follows the subscription — so this is
   * normally null and the gate relies on periodic revalidation.
   */
  readonly expiresAt: string | null;
  /** Masked key for display (e.g. "••••-••••-AB12"); never the full key. */
  readonly maskedKey?: string;
  /** Human message for the activation UI (error reason / info). */
  readonly message?: string;
  /** True when validity is being honoured from the offline-grace window. */
  readonly offlineGrace?: boolean;
}

/** A request to activate a license key. */
export interface LicenseActivateRequest {
  readonly licenseKey: string;
}

/** Renderer-safe immutable identity of one platform Capability Pack artifact. */
export interface CapabilityPackIdentityWire {
  readonly id: string;
  readonly version: string;
  readonly releaseDigest: string;
  readonly artifactDigest: string;
  readonly os: 'darwin' | 'win32';
  readonly arch: 'arm64' | 'x64';
}

export interface CapabilityPackStorageItemWire {
  readonly identity: CapabilityPackIdentityWire;
  readonly state: 'installed' | 'quarantined' | 'pending_removal';
  readonly installedBytes: number;
  readonly lastUsedAt: string;
  readonly pinnedProjectIds: readonly string[];
  readonly activeLeaseCount: number;
  readonly health: 'healthy' | 'unhealthy';
  readonly healthDetail?: string;
}

export interface CapabilityPackStorageSnapshotWire {
  readonly rootPath: string;
  readonly totalBytes: number;
  readonly installedBytes: number;
  readonly quarantinedBytes: number;
  readonly pendingRemovalBytes: number;
  readonly reclaimableBytes: number;
  readonly projectUsage: Readonly<Record<string, number>>;
  readonly items: readonly CapabilityPackStorageItemWire[];
}

/**
 * The local crash/event log's state, for Settings → Privacy.
 *
 * `logPath` is shown so the user can find, read or delete the file themselves — the records
 * never leave their machine, and a privacy control that cannot say where the data is asks for
 * trust it has not earned.
 */
export interface TelemetryPreferenceWire {
  readonly enabled: boolean;
  readonly logPath: string;
}

/** Facts main verified from the signed catalog and the renderer must show before approval. */
export interface CapabilityPackInstallProposalWire {
  readonly proposalId: string;
  readonly identity: CapabilityPackIdentityWire;
  readonly capabilities: readonly string[];
  readonly displayName: string;
  readonly description: string;
  readonly downloadBytes: number;
  readonly installedBytes: number;
  readonly licenses: readonly {
    readonly spdx: string;
    readonly name: string;
    readonly noticeUrl: string;
  }[];
  readonly privacy: {
    readonly execution: 'local' | 'cloud' | 'hybrid';
    readonly mediaLeavesDevice: boolean;
    readonly disclosure: string;
  };
  /**
   * False when the pack's program has no Developer ID / Authenticode signature and is
   * trusted through the digest the signed catalog pins instead (ADR 0206).
   */
  readonly codeSigned?: boolean;
}

/** One add-on the signed catalog offers this platform, with what is already installed. */
export interface CapabilityPackCatalogEntryWire {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  /** The version an install or update would get now. */
  readonly version: string;
  readonly channel: 'stable' | 'beta' | 'nightly';
  readonly capabilities: readonly string[];
  readonly downloadBytes: number;
  readonly installedBytes: number;
  readonly privacy: CapabilityPackInstallProposalWire['privacy'];
  readonly codeSigned: boolean;
  readonly status: 'available' | 'installed' | 'update_available';
  /** Installed copies of this pack, newest first; `identityKey` is what removal plans take. */
  readonly installed: readonly {
    readonly identity: CapabilityPackIdentityWire;
    readonly identityKey: string;
    readonly state: 'installed' | 'quarantined' | 'pending_removal';
    readonly installedBytes: number;
    readonly removable: boolean;
    readonly pinnedProjectCount: number;
  }[];
}

export type CapabilityPackCatalogResultWire =
  | {
      readonly ok: true;
      readonly entries: readonly CapabilityPackCatalogEntryWire[];
      readonly catalogGeneratedAt: string;
    }
  | { readonly ok: false; readonly code: string; readonly error: string };

export interface CapabilityPackInstallApprovalWire {
  readonly proposalId: string;
  readonly identity: CapabilityPackIdentityWire;
  readonly approvedSizeBytes: number;
  readonly approvedLicenseSpdx: readonly string[];
  readonly approvedMediaEgress: boolean;
  readonly approvedAt: string;
}

export type CapabilityPackActionResultWire =
  | { readonly ok: true; readonly storage: CapabilityPackStorageSnapshotWire }
  | { readonly ok: false; readonly code: string; readonly error: string };

export type CapabilityPackProposalResultWire =
  | { readonly ok: true; readonly proposal: CapabilityPackInstallProposalWire }
  | { readonly ok: false; readonly code: string; readonly error: string };

export type CapabilityPackInstallStartResultWire =
  | { readonly ok: true; readonly operationId: string }
  | { readonly ok: false; readonly code: string; readonly error: string };

/**
 * Renderer intent for one media-intelligence job (tracking, detection, or
 * segmentation).
 *
 * There is deliberately no media path and no project revision here: main
 * resolves the asset against the project it reads from disk, and stamps its own
 * authoritative revision, so the renderer cannot aim a worker at another file or
 * claim a project state that is no longer current.
 */
export type PackJobCapabilityWire =
  'tracking.point' | 'tracking.region' | 'tracking.planar' | 'subject.detect' | 'subject.segment';

export interface TrackingRequestIntentWire {
  readonly requestId: string;
  readonly assetId: string;
  readonly capability: PackJobCapabilityWire;
  readonly firstFrame: number;
  readonly lastFrameExclusive: number;
  readonly fps: number;
  /** Normalized point, box, corners, labels, or prompt — matching the capability. */
  readonly parameters: unknown;
}

/**
 * Track one mask through a clip (MK7.4). Deliberately has no media path, no frame range and no
 * geometry: main resolves the asset from the project it reads from disk and derives the mask's
 * bounds, vertices and source range from the mask ITSELF, so a renderer cannot ask for a track of
 * geometry the project does not contain.
 */
export interface MaskTrackIntentWire {
  readonly requestId: string;
  readonly clipId: string;
  readonly maskId: string;
  readonly method: 'position' | 'position-scale-rotation' | 'perspective' | 'point-cloud';
  readonly direction: 'forward' | 'backward' | 'one-frame' | 'to-clip-edge' | 'both';
  /** The source instant the mask's geometry belongs to — where the playhead is. */
  readonly referenceSourceTime: number;
  /** Extra texture the tracker should follow, display-corrected source pixels (MK7.4). */
  readonly featurePoints?: readonly { readonly x: number; readonly y: number }[];
  /**
   * Regions the tracker must ignore, display-corrected source pixels (MK7.4), each with the
   * source instant it was drawn at: the worker follows a box's content from that frame (MK7.7).
   */
  readonly exclusions?: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly sourceTime?: number;
  }[];
  /** Re-measure only around the mask's constraint frames instead of the whole direction. */
  readonly fromConstraints?: boolean;
}

/** What a finished mask track gives the renderer: the pin, and what to review. */
export type MaskTrackResultWire =
  | {
      readonly ok: true;
      readonly artifact: { readonly key: string; readonly sha256: string };
      readonly method: MaskTrackIntentWire['method'];
      readonly frames: number;
      readonly flagged: readonly { readonly start: number; readonly end: number }[];
      /** The worst model residual over the track, display-corrected source pixels. */
      readonly worstResidualPx: number;
      readonly engine: string;
      readonly projectRevision: number;
    }
  | {
      readonly ok: false;
      readonly code: 'pack_missing';
      readonly proposal: CapabilityPackProposalResultWire;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly error: string;
      readonly retryable: boolean;
    };

export interface TrackingSampleWire {
  readonly frame: number;
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly confidence: number;
  readonly occluded: boolean;
}

export interface DetectionWire {
  readonly frame: number;
  readonly label: 'face' | 'person' | 'object';
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly confidence: number;
}

/** COCO-style row-major binary-mask run lengths for one measured frame. */
export interface MaskSampleWire {
  readonly frame: number;
  readonly width: number;
  readonly height: number;
  readonly counts: readonly number[];
  readonly confidence: number;
}

/** The measurement payload shape matches the requested capability. */
export type PackMeasurementWire =
  | { readonly kind: 'tracking'; readonly samples: readonly TrackingSampleWire[] }
  | { readonly kind: 'detect'; readonly detections: readonly DetectionWire[] }
  | { readonly kind: 'segment'; readonly masks: readonly MaskSampleWire[] };

export type TrackingRunResultWire =
  | ({
      readonly ok: true;
      /** Exact pack identity that measured this result, for edit provenance. */
      readonly engine: string;
      readonly backend: string;
      readonly projectRevision: number;
    } & PackMeasurementWire)
  /** No healthy pack is installed. The user is offered the exact signed install. */
  | {
      readonly ok: false;
      readonly code: 'pack_missing';
      readonly proposal: CapabilityPackProposalResultWire;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly error: string;
      readonly retryable: boolean;
    };

export interface TrackingProgressWire {
  readonly requestId: string;
  readonly phase: string;
  readonly completed: number;
  readonly total: number;
}

// ---------------------------------------------------------------------------
// Generic pack status + background removal (plan/background-removal-ai/03, BR4)
// ---------------------------------------------------------------------------

/**
 * Whether this machine can use one capability right now. Generic: any capability id.
 * `missing` carries the signed install proposal (or the typed reason there is none).
 */
export type CapabilityPackStatusWire =
  | {
      readonly state: 'ready';
      readonly capability: string;
      readonly pack: CapabilityPackIdentityWire;
      readonly hardware?: CapabilityPackHardwareWire;
      /**
       * `subject.matte` only (plan 13): the Fast engine (minutes per clip) can run here. It is
       * Apple's Vision framework, so macOS only, and needs a pack that knows about it; without
       * it every job is a Best job and the UI must not offer the choice.
       */
      readonly fastMatte?: boolean;
    }
  | {
      readonly state: 'missing';
      readonly capability: string;
      readonly proposal: CapabilityPackProposalResultWire;
      readonly hardware?: CapabilityPackHardwareWire;
    }
  | {
      readonly state: 'unhealthy';
      readonly capability: string;
      readonly reason: string;
      readonly proposal?: CapabilityPackProposalResultWire;
      readonly hardware?: CapabilityPackHardwareWire;
    }
  | {
      readonly state: 'unsupported_platform';
      readonly capability: string;
      readonly hardware?: CapabilityPackHardwareWire;
    }
  /** This build has no pack catalog: "This build can't download packs". */
  | {
      readonly state: 'catalog_unconfigured';
      readonly capability: string;
      readonly hardware?: CapabilityPackHardwareWire;
    }
  | { readonly state: 'invalid'; readonly capability: string; readonly error: string };

/** The published minimum hardware for a capability's pack, and whether this machine meets it. */
export interface CapabilityPackHardwareWire {
  /** Plain-language requirement, e.g. "Apple Silicon Mac or Windows x64 PC with 16 GB of memory". */
  readonly requirement: string;
  readonly platformSupported: boolean;
  readonly minMemoryBytes: number;
  readonly memoryBytes: number;
  /** Platform supported and memory at or above the minimum. */
  readonly meets: boolean;
}

/** Pushed after an install finished its health check, or a removal completed. */
export interface CapabilityPackInstalledEventWire {
  readonly kind: 'installed' | 'removed';
  readonly identity: CapabilityPackIdentityWire;
}

/** What the mask records it asked for (mirrors `MattePromptRefSchema`). */
export type MattePromptRefWire =
  | {
      readonly kind: 'points';
      readonly sourceTime: number;
      readonly points: readonly {
        readonly x: number;
        readonly y: number;
        readonly label: 'include' | 'exclude';
      }[];
    }
  | {
      readonly kind: 'box';
      readonly sourceTime: number;
      readonly box: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    }
  | { readonly kind: 'brush' | 'lock'; readonly sourceTime: number; readonly sha256: string }
  | { readonly kind: 'candidate'; readonly candidateId: string };

/** Renderer intent for one background-removal job. No path, no pack, no handle. */
export interface MatteRunIntentWire {
  /** 1-64 letters, digits, `-` or `_`; also the cancel handle and the job id. */
  readonly requestId: string;
  readonly assetId: string;
  /** The clip being worked on, for the jobs panel ("Show clip") and priority. */
  readonly clipId?: string;
  /** Coverage in asset source seconds, handles included. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
  /** Empty asks main for the main subject; `needs_prompt` comes back when it cannot. */
  readonly prompts: readonly MattePromptRefWire[];
  readonly previousArtifactKey?: string;
  readonly foreground?: boolean;
  readonly previewHeight?: number;
  /** `fast` (minutes, macOS) or `best` (hours). Absent = the host's default for this machine. */
  readonly quality?: 'fast' | 'best';
  /** Recompute the previous artifact's flagged moments with Best; needs `previousArtifactKey`. */
  readonly refineFlagged?: boolean;
  readonly timelineRevision: number;
}

/** The digest-pinned artifact an `add_mask { kind: 'matte' }` op references. */
export interface MatteArtifactWire {
  readonly key: string;
  readonly files: readonly { readonly name: string; readonly sha256: string }[];
  readonly width: number;
  readonly height: number;
  readonly coverage: { readonly sourceStart: number; readonly sourceEnd: number };
  readonly packId: string;
  readonly packVersion: string;
  readonly modelDigests: readonly string[];
}

export type MatteRunResultWire =
  | {
      readonly ok: true;
      readonly artifact: MatteArtifactWire;
      readonly summary: {
        readonly verifiedFrames: number;
        readonly flaggedFrames: number;
        readonly lockedFrames: number;
        readonly selfCorrectionRounds: number;
      };
      readonly needsReview: readonly {
        readonly start: number;
        readonly end: number;
        readonly reason: string;
      }[];
      readonly executionProvider: 'coreml' | 'directml' | 'cpu';
      readonly cacheHit: boolean;
      readonly projectRevision: number;
    }
  | {
      readonly ok: false;
      readonly code: 'pack_missing';
      readonly proposal: CapabilityPackProposalResultWire;
    }
  | { readonly ok: false; readonly code: 'needs_prompt' }
  | {
      readonly ok: false;
      readonly code: string;
      readonly error: string;
      readonly retryable: boolean;
      readonly verificationCode?: string;
      /** `resource_exhausted`: the host watchdog limit the job crossed. */
      readonly resourceLimit?: 'memory' | 'stalled' | 'disk';
      /** `insufficient_disk`: bytes needed (estimate + 20% headroom) and bytes free. */
      readonly requiredBytes?: number;
      readonly freeBytes?: number;
    };

export interface MatteProgressWire {
  readonly requestId: string;
  readonly phase: string;
  readonly completed: number;
  readonly total: number;
  readonly round?: number;
  /** Time left in THIS phase. */
  readonly etaSeconds?: number;
  /** Whole-job frames done and in total (plan 13); absent from a pack that does not report them. */
  readonly overallCompleted?: number;
  readonly overallTotal?: number;
  /** Time left in the whole job, from the measured frame rate of this run. */
  readonly jobEtaSeconds?: number;
}

/** A brush fix or locked frame drawn on an artifact, as an 8-bit gray PNG at its size. */
export interface MatteSaveCorrectionWire {
  readonly artifactKey: string;
  readonly sourceTime: number;
  readonly kind: 'brush' | 'lock';
  readonly png: Uint8Array;
}

export type MatteSaveCorrectionResultWire =
  | {
      readonly ok: true;
      readonly reference: {
        readonly kind: 'brush' | 'lock';
        readonly sourceTime: number;
        readonly sha256: string;
      };
    }
  | { readonly ok: false; readonly code: string; readonly error: string };

/**
 * Hover highlight / click preview on one frame (BR6.11): what a click at `hoverPoint` would
 * select, or what `points` select, on the asset's frame at `sourceTime`. Nothing is written.
 */
export interface MatteSegmentFrameIntentWire {
  readonly requestId: string;
  readonly assetId: string;
  readonly sourceTime: number;
  readonly hoverPoint?: { readonly x: number; readonly y: number };
  readonly points?: readonly {
    readonly x: number;
    readonly y: number;
    readonly label: 'include' | 'exclude';
  }[];
  readonly previewHeight?: number;
}

export type MatteSegmentFrameResultWire =
  | {
      readonly ok: true;
      /** The frame's pts in the source stream (the worker's frame identity). */
      readonly pts: number;
      /** Preview-resolution mask, row-major 8-bit coverage (0 = not the object, 255 = object). */
      readonly width: number;
      readonly height: number;
      readonly mask: Uint8Array;
      /** The segmenter's own confidence, 0–1. */
      readonly score: number;
    }
  | {
      readonly ok: false;
      /**
       * `busy` (a background removal or export holds the model slot), `superseded` (a newer
       * request replaced this one), `pack_missing`, `invalid_output` (the worker's answer
       * failed host verification), and the matte job's failure codes.
       */
      readonly code: string;
      readonly error: string;
    };

/**
 * One matte mask the export would refuse, with the engine's own code, status and remedy
 * sentence (`render/mattes.py` `MATTE_REMEDIES`), so the Inspector and export say the same.
 */
export interface MatteValidationIssueWire {
  readonly clipId: string;
  readonly maskId: string;
  readonly artifactKey: string;
  readonly code: string;
  readonly status: 'broken' | 'stale';
  readonly remedy: string;
}

/** One pack inference job as the jobs panel shows it (BR4.9). */
export interface CapabilityPackJobWire {
  readonly id: string;
  readonly kind: 'matte' | 'tracking' | 'segment_frame';
  readonly label: string;
  readonly clipId?: string;
  readonly priority: 'interactive' | 'focused' | 'background';
  readonly state:
    | 'queued'
    | 'running'
    | 'preempted'
    | 'paused'
    | 'paused_export'
    | 'completed'
    | 'failed'
    | 'cancelled';
  readonly progress?: {
    readonly phase: string;
    readonly completed: number;
    readonly total: number;
    readonly round?: number;
    /** Time left in THIS phase (`completed`/`total` count one phase, not the whole job). */
    readonly etaSeconds?: number;
    /** Whole-job units done and in total; when present the panel draws the JOB's bar from them. */
    readonly overallCompleted?: number;
    readonly overallTotal?: number;
    readonly jobEtaSeconds?: number;
  };
  /** Queued again after the app restarted. */
  readonly resumed: boolean;
  readonly error?: string;
  /** When this run of the job began (epoch ms), so the panel can show how long it has taken. */
  readonly startedAt?: number;
  /**
   * Pause was asked of a RUNNING job. It only stops at its next checkpoint, which for a long
   * step can be far away; the panel must say "pausing", never pretend it already stopped.
   */
  readonly pausePending?: boolean;
}

export interface CapabilityPackJobActionWire {
  readonly jobId: string;
  readonly action: 'pause' | 'resume' | 'cancel';
}

/** A file main chose (native dialog) to relink one asset to; the renderer commits `relink_asset`. */
export type RelinkFileChoiceWire =
  | { readonly ok: true; readonly assetId: string; readonly path: string }
  | {
      readonly ok: false;
      readonly code: 'cancelled' | 'no_project' | 'missing_asset' | 'not_a_file';
      readonly error: string;
    };

/** STALE mattes after a relink or replace: decoded frames no longer match (BR4.14). */
export type MatteRecheckResultWire =
  | { readonly ok: true; readonly issues: readonly MatteValidationIssueWire[] }
  | { readonly ok: false; readonly code: string; readonly error: string };

/** The open project's background-removal storage (project-owned, MD-4). */
export type MatteStorageResultWire =
  | {
      readonly ok: true;
      readonly totalBytes: number;
      readonly referencedBytes: number;
      readonly unusedBytes: number;
      readonly stagingBytes: number;
      readonly artifacts: readonly {
        readonly key: string;
        readonly bytes: number;
        readonly referenced: boolean;
        readonly assetId?: string;
        readonly createdAt?: string;
      }[];
      readonly inputs: readonly {
        readonly sha256: string;
        readonly bytes: number;
        readonly referenced: boolean;
      }[];
    }
  | { readonly ok: false; readonly code: string; readonly error: string };

/** "Clean unused mattes": exactly the confirmed keys, re-checked against the saved project. */
export interface MatteCleanRequestWire {
  readonly approvedKeys: readonly string[];
  /** Digests the open session's undo history still references; they are never removed. */
  readonly protectedKeys?: readonly string[];
}

export type MatteCleanResultWire =
  | {
      readonly ok: true;
      readonly removedKeys: readonly string[];
      readonly keptKeys: readonly string[];
      readonly freedBytes: number;
    }
  | { readonly ok: false; readonly code: string; readonly error: string };

export interface CapabilityPackEvictionPlanWire {
  readonly planId: string;
  readonly requestedBytes: number;
  readonly reclaimableBytes: number;
  readonly sufficient: boolean;
  readonly candidates: readonly {
    readonly identity: CapabilityPackIdentityWire;
    readonly installedBytes: number;
    readonly affectedProjectIds: readonly string[];
    readonly activeLeaseCount: number;
  }[];
}

export type CapabilityPackEvictionPlanResultWire =
  | { readonly ok: true; readonly plan: CapabilityPackEvictionPlanWire }
  | { readonly ok: false; readonly code: string; readonly error: string };

export interface CapabilityPackEvictionApprovalWire {
  readonly planId: string;
  readonly approvedIdentityKeys: readonly string[];
}

export interface CapabilityPackProgressWire {
  readonly operationId: string;
  readonly identity: CapabilityPackIdentityWire;
  readonly phase:
    | 'awaiting_approval'
    | 'reserving_space'
    | 'downloading'
    | 'verifying'
    | 'extracting'
    | 'checking_executable'
    | 'health_checking'
    | 'committing'
    | 'installed'
    | 'cancelled'
    | 'failed';
  readonly completedBytes: number;
  readonly totalBytes: number;
  readonly detail?: string;
  readonly errorCode?: string;
}

export interface CapabilityPackRelocationProgressWire {
  readonly copiedBytes: number;
  readonly totalBytes: number;
  readonly currentRelativePath?: string;
}

export interface CapabilityPackProjectPinWire {
  readonly id: string;
  readonly version: string;
  readonly releaseDigest: string;
  readonly capabilities: readonly string[];
  readonly requiredFor: 'render' | 'edit' | 'analysis';
}

export interface CapabilityPackProjectDependencyWire {
  readonly pin: CapabilityPackProjectPinWire;
  readonly status: 'ready' | 'missing' | 'unhealthy';
  readonly identity?: CapabilityPackIdentityWire;
  readonly detail?: string;
}

export interface CapabilityPackProjectResolutionWire {
  readonly dependencies: readonly CapabilityPackProjectDependencyWire[];
  readonly renderBlocked: boolean;
  readonly editBlocked: boolean;
}

export type CapabilityPackRelocationResultWire =
  | {
      readonly ok: true;
      readonly storage: CapabilityPackStorageSnapshotWire;
      readonly previousRoot: string;
    }
  | { readonly ok: false; readonly code: string; readonly error: string };

// ---------------------------------------------------------------------------
// Third-party music sourcing (plan/3rd-party-sourcing)
// ---------------------------------------------------------------------------

/**
 * One search result as the RENDERER sees it.
 *
 * Note what is **not** here: `previewUrl` and `downloadUrl`. The renderer
 * addresses a track by `remoteId` and asks main to act on it, so there is no
 * provider host in the renderer to reach — which is what makes the CSP promise
 * structural rather than a convention someone can forget. A proposal to add a
 * provider origin to `connect-src` means something has gone wrong upstream of
 * this type (`plan/3rd-party-sourcing/README.md` §3).
 *
 * Mirrors `ProviderTrackWire` in `@framepilot/ai-sdk`; declared structurally
 * here so the renderer does not import the SDK for a wire shape.
 */
export interface MusicTrackWire {
  readonly remoteId: string;
  readonly provider: string;
  readonly title: string;
  readonly durationSeconds: number;
  /** Container hint, e.g. 'mp3'. Already sanitized by the adapter. */
  readonly format: string;
  /** Licence identifier verbatim from the provider, e.g. 'cc0' | 'by'. */
  readonly license: string;
  // These carry `| undefined` explicitly because the adapter's Zod schema
  // produces optional properties that way, and the repo runs
  // `exactOptionalPropertyTypes`. Widening here beats rebuilding the object
  // field-by-field at every boundary just to drop absent keys.
  readonly licenseUrl?: string | undefined;
  /**
   * Whether the licence obliges a credit. Both TRUE and FALSE are rendered as a
   * label — an unlabelled row would read as "unknown", which is the one thing a
   * licence badge must never mean.
   */
  readonly attributionRequired: boolean;
  /** Always true on the wire: non-commercial results are dropped at the adapter. */
  readonly commercialUse: boolean;
  readonly attribution?: string | undefined;
  readonly creator?: string | undefined;
  readonly creatorUrl?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

/**
 * Failure codes for the music surface. A closed union with one specific sentence
 * per arm — there is no generic "something went wrong", because a user told only
 * that cannot tell a typo from an outage from an empty catalogue.
 */
export type MusicErrorCodeWire =
  | 'unauthorized'
  | 'rate_limited'
  | 'provider_unavailable'
  /**
   * The id is not one this process handed out — the search results behind it are from a
   * previous run, or a different session.
   *
   * Its own arm because the only sentence it had was `provider_unavailable`'s, which says
   * "try again shortly" — advice that can never work here and that an agent will take
   * literally. Run 4c9b5f82 spent three of its seventeen model calls retrying a download
   * for a track id this process had never seen.
   */
  | 'unknown_track'
  | 'offline'
  | 'timeout'
  | 'cancelled'
  | 'non_commercial_only'
  | 'disk_full'
  | 'download_failed'
  | 'derive_failed';

export type MusicSearchResult =
  | {
      readonly ok: true;
      readonly tracks: readonly MusicTrackWire[];
      /**
       * The query that actually returned these tracks, when it is not the one that was
       * asked for. The catalogue matches keywords, so a whole mood sentence ("dark
       * cinematic tension build with beat drop") reliably returns nothing; the service
       * retries with the strongest words and says which ones worked, rather than
       * reporting a hit for a phrase that missed.
       */
      readonly matchedQuery?: string;
    }
  | { readonly ok: false; readonly error: MusicErrorCodeWire; readonly detail?: string };

/**
 * Audition bytes. Main fetches them; the renderer wraps them in a `blob:` URL,
 * which the existing `media-src ... blob:` policy already permits. This is the
 * whole reason no CSP change is needed to preview provider audio.
 */
export type MusicPreviewResult =
  | { readonly ok: true; readonly contentType: string; readonly data: ArrayBuffer }
  | { readonly ok: false; readonly error: MusicErrorCodeWire; readonly detail?: string };

/** Mirrors {@link CapabilityPackProgressWire}'s shape, for the same reasons. */
export interface MusicDownloadProgressWire {
  readonly operationId: string;
  readonly remoteId: string;
  readonly phase: 'downloading' | 'deriving' | 'installed' | 'cancelled' | 'failed';
  readonly completedBytes: number;
  readonly totalBytes: number;
  readonly errorCode?: MusicErrorCodeWire;
  readonly detail?: string;
}

/**
 * The materialized asset, ready for `add_asset`.
 *
 * `source` is the schema-v20 provenance record. It is built in MAIN, from what
 * the provider actually returned, rather than assembled in the renderer from a
 * search row — the renderer's copy of a track is display state, and a credit
 * obligation must not depend on it still being on screen.
 */
export interface MusicDownloadedAssetWire {
  /** Project-relative path, in the same media folder imported files land in. */
  readonly relativePath: string;
  readonly durationSeconds?: number;
  readonly kind: 'audio';
  readonly media?: {
    readonly proxyPath?: string | null;
    readonly peaks?: readonly number[] | null;
    readonly peaksPerSecond?: number | null;
    readonly thumbnailPaths?: readonly string[] | null;
  } | null;
  readonly source: {
    readonly provider: string;
    readonly remoteId: string;
    readonly license: string;
    readonly licenseUrl?: string;
    readonly attributionRequired: boolean;
    readonly attribution?: string;
    readonly creator?: string;
    readonly creatorUrl?: string;
    readonly sourceUrl?: string;
    readonly fetchedAt: string;
  };
  /** TRUE when this track was already in the project and nothing was fetched. */
  readonly deduped: boolean;
}

export type MusicDownloadResult =
  | { readonly ok: true; readonly asset: MusicDownloadedAssetWire }
  | { readonly ok: false; readonly error: MusicErrorCodeWire; readonly detail?: string };

export interface MusicDownloadRequest {
  /** Which project's media folder receives the file. */
  readonly projectId: string;
  readonly remoteId: string;
  /** Correlates progress events and cancellation with this request. */
  readonly operationId: string;
}

// ---------------------------------------------------------------------------
// Stock photo & video (plan/3rd-party-sourcing/photo-video)
// ---------------------------------------------------------------------------

/** Two media kinds, one provider, one panel. Never `audio` — Pexels serves none. */
export type StockMediaKindWire = 'photo' | 'video';

export type StockOrientationWire = 'landscape' | 'portrait' | 'square';

/**
 * One downloadable rendition as the RENDERER sees it: dimensions and bytes, no URL.
 *
 * The tile must be able to say "1920×1080 · 24 MB" so the user can size up a
 * download before committing to it. It must not be able to *fetch* it.
 */
export interface StockVariantWire {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly fps?: number | undefined;
  readonly contentType: string;
  readonly format: string;
  readonly approxBytes?: number | undefined;
}

/**
 * One search result as the RENDERER sees it.
 *
 * Note what is **not** here: `thumbnailUrl`, `previewUrl`, and every variant
 * `url`. The renderer addresses an item by `remoteId` (+ `variantId`) and asks
 * main to act on it, so there is no provider host in the renderer to reach —
 * which is what makes the CSP promise structural rather than a convention
 * (`plan/3rd-party-sourcing/photo-video/README.md` §4).
 *
 * Mirrors `StockItemWire` in `@framepilot/ai-sdk`; declared structurally here so
 * the renderer does not import the SDK for a wire shape.
 */
export interface StockItemWire {
  readonly remoteId: string;
  readonly provider: string;
  readonly kind: StockMediaKindWire;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  /** Videos only. A photo has no duration and is not given a fake one. */
  readonly durationSeconds?: number | undefined;
  /** Provider-supplied average colour — the tile placeholder while bytes load. */
  readonly avgColor?: string | undefined;
  readonly variants: readonly StockVariantWire[];
  /** TRUE when a hover-scrub rendition exists, without saying where it lives. */
  readonly hasPreview: boolean;
  readonly license: string;
  readonly licenseUrl?: string | undefined;
  /**
   * FALSE for Pexels: the content licence obliges the end user to credit nobody.
   * The API guidelines’ "prominent link to Pexels" binds the app, and the panel
   * discharges it. See `photo-video/README.md` §D4 for why this is not set TRUE
   * "to be safe" — a badge that cries wolf is what makes the real one ignorable.
   */
  readonly attributionRequired: boolean;
  readonly attribution?: string | undefined;
  readonly creator?: string | undefined;
  readonly creatorUrl?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

/**
 * Failure codes for the stock surface.
 *
 * `rate_limited` and `quota_exhausted` are separate arms because they need
 * different sentences and different remedies — wait an hour, versus wait until
 * next month — and the provider only reports the monthly figure.
 */
export type StockErrorCodeWire =
  | 'no_key'
  | 'unauthorized'
  | 'rate_limited'
  | 'quota_exhausted'
  | 'provider_unavailable'
  | 'offline'
  | 'timeout'
  | 'cancelled'
  | 'too_large'
  | 'disk_full'
  | 'download_failed'
  | 'derive_failed';

export type StockSearchResult =
  | {
      readonly ok: true;
      readonly items: readonly StockItemWire[];
      readonly page: number;
      readonly totalResults: number;
      readonly hasMore: boolean;
    }
  | { readonly ok: false; readonly error: StockErrorCodeWire; readonly detail?: string };

/**
 * Thumbnail or hover-preview bytes. Main fetches them; the renderer wraps them in
 * a `blob:` URL, which the existing `img-src`/`media-src ... blob:` policy already
 * permits. This is why previewing provider media needs no CSP change.
 */
export type StockBytesResult =
  | { readonly ok: true; readonly contentType: string; readonly data: ArrayBuffer }
  | { readonly ok: false; readonly error: StockErrorCodeWire; readonly detail?: string };

/** What one provider response told us about the quota. Facts only. */
export interface StockQuotaObservationWire {
  /** `X-Ratelimit-Limit` — the MONTHLY allowance. */
  readonly limit: number;
  readonly remaining: number;
  /** ISO-8601: when the monthly period rolls over. */
  readonly resetAt: string;
  /** ISO-8601: when *we* saw it. Every displayed number is "as of" this. */
  readonly observedAt: string;
}

/**
 * The quota as the UI must render it. The `kind` field is the honesty.
 *
 * `unmeasured` exists so the panel can say "not measured yet" instead of
 * rendering a guessed 20,000, and `hourly_limited` exists because Pexels enforces
 * ~200 requests/hour but reports only the monthly figure — so a 429 can arrive
 * while `monthly` still looks healthy, and both facts are true at once
 * (`photo-video/PEXELS-API.md` §3).
 */
export type StockQuotaSnapshot =
  | { readonly kind: 'no_key' }
  | { readonly kind: 'unmeasured' }
  | { readonly kind: 'measured'; readonly monthly: StockQuotaObservationWire }
  | {
      readonly kind: 'hourly_limited';
      readonly monthly?: StockQuotaObservationWire;
      readonly since: string;
      /** From `Retry-After` when the provider sends one. Never invented. */
      readonly retryAfterSeconds?: number;
    };

/** Mirrors {@link MusicDownloadProgressWire}, for the same reasons. */
export interface StockDownloadProgressWire {
  readonly operationId: string;
  readonly remoteId: string;
  readonly phase: 'downloading' | 'deriving' | 'installed' | 'cancelled' | 'failed';
  readonly completedBytes: number;
  readonly totalBytes: number;
  readonly errorCode?: StockErrorCodeWire;
  readonly detail?: string;
}

/**
 * The materialized asset, ready for `add_asset`.
 *
 * `source` is built in MAIN from what the provider actually returned, not
 * assembled in the renderer from a search tile — the renderer’s copy of an item
 * is display state, and provenance must not depend on it still being on screen.
 */
export interface StockDownloadedAssetWire {
  readonly relativePath: string;
  readonly durationSeconds?: number;
  readonly kind: 'video' | 'image';
  /** The rendition actually fetched, so the UI can report what it got. */
  readonly width?: number;
  readonly height?: number;
  /**
   * Engine-derived media, shaped exactly like `AssetMedia` (a compile-time lockstep in
   * `apps/desktop/electron/media/asset-media-client.ts` fails typecheck if it drifts).
   */
  readonly media?: {
    /**
     * Source pixel dimensions (schema v21). Both or neither — half a shape is not a shape.
     *
     * Declared here because omitting them is what discarded them: `materialize()` rebuilds
     * the media object field by field, so a field this type does not name cannot survive
     * the wire no matter what the engine probed. Stock media is overwhelmingly 16:9, so
     * every stock photo and video reached the project `unmeasured` — which is precisely the
     * landscape-in-a-portrait-sequence case `list_assets`' letterbox note and the review's
     * reframe check exist to catch, and both were disarmed by the absence.
     */
    readonly width?: number | null;
    readonly height?: number | null;
    /** Display geometry (schema v22); absent ≡ square and unrotated. */
    readonly pixelAspectRatio?: number | null;
    readonly rotation?: 0 | 90 | 180 | 270 | null;
    readonly proxyPath?: string | null;
    readonly peaks?: readonly number[] | null;
    readonly peaksPerSecond?: number | null;
    readonly thumbnailPaths?: readonly string[] | null;
  } | null;
  readonly source: {
    readonly provider: string;
    readonly remoteId: string;
    readonly license: string;
    readonly licenseUrl?: string;
    readonly attributionRequired: boolean;
    readonly attribution?: string;
    readonly creator?: string;
    readonly creatorUrl?: string;
    readonly sourceUrl?: string;
    readonly fetchedAt: string;
  };
  /** TRUE when this rendition was already in the project and nothing was fetched. */
  readonly deduped: boolean;
}

export type StockDownloadResult =
  | { readonly ok: true; readonly asset: StockDownloadedAssetWire }
  | { readonly ok: false; readonly error: StockErrorCodeWire; readonly detail?: string };

export interface StockSearchRequest {
  readonly text: string;
  readonly kind: StockMediaKindWire;
  readonly page?: number;
  readonly limit?: number;
  readonly orientation?: StockOrientationWire;
}

export interface StockDownloadRequest {
  readonly projectId: string;
  readonly remoteId: string;
  /**
   * The kind the renderer's tile shows. A Pexels photo and video can share a numeric id, and main
   * knows an id by the last search that returned it, so main refuses a download whose known item
   * is the other kind. Absent (the agent's host), the id alone decides, as before.
   */
  readonly kind?: StockMediaKindWire;
  /**
   * Which rendition to fetch. Absent ⇒ main chooses by the project’s own height,
   * which is the path the panel and the agent both take; naming one explicitly is
   * for a user who deliberately picked a size.
   */
  readonly variantId?: string;
  /** Project frame height, so main can size the download to the timeline. */
  readonly targetHeight?: number;
  readonly targetFps?: number;
  readonly operationId: string;
}

// --- Elements: stickers (plan/elements EL6a, 06 §2) ------------------------------------------

/** Why a sticker could not be put into the project; each has one user sentence (02 §8). */
export type ElementErrorCodeWire =
  'unknown_element' | 'library_missing' | 'integrity_failed' | 'disk_full' | 'io_failed';

/**
 * `framepilot:elements:thumbnail` (plan/elements EL6b): tiles of packaged stickers, which live in
 * the desktop installer's resources rather than the renderer's own files. Ids only; an empty
 * list asks only whether this build has the packaged set.
 */
export interface ElementThumbnailRequest {
  readonly elementIds: readonly string[];
}

/** One packaged sticker's tile, as WebP bytes the renderer turns into a `blob:` URL. */
export interface ElementThumbnailWire {
  readonly elementId: string;
  readonly webp: Uint8Array;
}

export type ElementThumbnailResult =
  | {
      readonly ok: true;
      /** This build ships the packaged set; without it the panel shows only curated stickers. */
      readonly packaged: boolean;
      /** The tiles found, in the order asked; an id that is not a packaged sticker is skipped. */
      readonly thumbs: readonly ElementThumbnailWire[];
    }
  | { readonly ok: false; readonly error: ElementErrorCodeWire };

/** Put the catalogue sticker `elementId` into the open project. Ids only, never a path. */
export interface ElementMaterializeRequest {
  readonly projectId: string;
  readonly elementId: string;
}

/** The asset a materialised sticker becomes: an ordinary `image` with element provenance. */
export interface ElementAssetWire {
  readonly id: string;
  /** Relative to the projects root, inside the project's media folder. */
  readonly path: string;
  readonly kind: 'image';
  readonly media: { readonly width: number | null; readonly height: number | null };
  /** The art's own size inside the file's transparent margin (the placement's `artFraction`). */
  readonly sharpSize: number | null;
  readonly source: {
    readonly provider: string;
    readonly remoteId: string;
    readonly license: string;
    readonly licenseUrl: string;
    readonly attributionRequired: boolean;
    readonly attribution: string;
    readonly creator: string;
    readonly sourceUrl: string;
    readonly fetchedAt: string;
  };
  /** TRUE when the project already had the file and nothing was copied. */
  readonly deduped: boolean;
}

export type ElementMaterializeResult =
  | { readonly ok: true; readonly asset: ElementAssetWire }
  | { readonly ok: false; readonly error: ElementErrorCodeWire; readonly detail?: string };

export interface FramePilotBridge {
  ping(): Promise<'pong'>;
  /**
   * Current license status (safe projection — no key/token). The gate calls this
   * on mount; it may revalidate against Dodo Payments in the main process.
   */
  licenseStatus(): Promise<LicenseStatus>;
  /** Activate a license key on this device; returns the new status. */
  licenseActivate(req: LicenseActivateRequest): Promise<LicenseStatus>;
  /** Remove the local license (deactivate); returns the new status. */
  licenseDeactivate(): Promise<LicenseStatus>;
  sidecarStatus(): Promise<SidecarStatus>;
  /** Read whether the local telemetry log is on, and where it is written. */
  telemetryPreference?(): Promise<TelemetryPreferenceWire>;
  /** Turn the local telemetry log on or off; returns the state now in force. */
  setTelemetryPreference?(enabled: boolean): Promise<TelemetryPreferenceWire>;
  /** Read installed/quarantined pack state from the main-process storage authority. */
  capabilityPackStorage?(): Promise<CapabilityPackStorageSnapshotWire>;
  /** Choose an empty folder in a native dialog and transactionally move pack storage. */
  capabilityPackRelocate?(): Promise<CapabilityPackRelocationResultWire>;
  /** Resolve one capability through the root-verified catalog; never accepts a renderer URL. */
  capabilityPackPropose?(capabilityId: string): Promise<CapabilityPackProposalResultWire>;
  /** Every add-on the root-verified catalog offers this platform, with install/update state. */
  capabilityPackCatalog?(): Promise<CapabilityPackCatalogResultWire>;
  /** Propose installing (or updating to) the newest compatible release of one pack. */
  capabilityPackProposePack?(packId: string): Promise<CapabilityPackProposalResultWire>;
  /** Resolve the active project's exact immutable dependency; main rereads the project authority. */
  capabilityPackProposeProjectDependency?(
    projectId: string,
    packId: string,
  ): Promise<CapabilityPackProposalResultWire>;
  /** Reconcile and report the active project's authoritative dependency state. */
  capabilityPackProjectStatus?(projectId: string): Promise<CapabilityPackProjectResolutionWire>;
  /** Whether any capability is ready, missing (with its proposal), unhealthy or unsupported. */
  capabilityPackStatus?(capability: string): Promise<CapabilityPackStatusWire>;
  /** Fires after any install finishes its health check or any removal completes. */
  onCapabilityPackInstalled?(
    handler: (event: CapabilityPackInstalledEventWire) => void,
  ): () => void;
  /** Run background removal on the active project's asset; main resolves media and pack. */
  capabilityPackMatte?(intent: MatteRunIntentWire): Promise<MatteRunResultWire>;
  /** Cancel an in-flight background-removal job by request id. */
  capabilityPackCancelMatte?(requestId: string): void;
  onCapabilityPackMatteProgress?(handler: (progress: MatteProgressWire) => void): () => void;
  /** Store a brush fix or locked frame as a project-owned input; returns its reference. */
  matteSaveCorrection?(correction: MatteSaveCorrectionWire): Promise<MatteSaveCorrectionResultWire>;
  /**
   * The object a click would select on one frame (hover highlight, BR6.11), from the Smart Mask
   * pack's warm worker. Read-only; a newer call supersedes an older one still in flight.
   */
  matteSegmentFrame?(intent: MatteSegmentFrameIntentWire): Promise<MatteSegmentFrameResultWire>;
  /** Bytes the open project's mattes and corrections use, and which are unreferenced. */
  matteStorage?(request?: {
    readonly protectedKeys?: readonly string[];
  }): Promise<MatteStorageResultWire>;
  /**
   * Write an opt-in diagnostic bundle (recent job outcomes and timings, queue, pack health) to a
   * file the editor chooses. Contains no paths, media, prompts or project ids; nothing uploads.
   */
  capabilityPackExportDiagnostics?(): Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly code: 'cancelled' | 'write_failed'; readonly error: string }
  >;
  /** Every running, queued, paused and recently finished pack job. */
  capabilityPackJobs?(): Promise<readonly CapabilityPackJobWire[]>;
  onCapabilityPackJobsChanged?(
    handler: (jobs: readonly CapabilityPackJobWire[]) => void,
  ): () => void;
  /** Pause, resume or cancel one job; resolves false when the job is not live. */
  capabilityPackJobAction?(action: CapabilityPackJobActionWire): Promise<boolean>;
  /** Pick the file to relink an asset to (missing or replaced media); main owns the dialog. */
  projectChooseRelinkFile?(assetId: string): Promise<RelinkFileChoiceWire>;
  /** Re-check the mattes on relinked assets; changed media comes back STALE with its remedy. */
  matteRecheckMedia?(request: {
    readonly assetIds: readonly string[];
  }): Promise<MatteRecheckResultWire>;
  /** Remove exactly the confirmed unused mattes; referenced ones are always kept. */
  matteCleanUnused?(request: MatteCleanRequestWire): Promise<MatteCleanResultWire>;
  /** Run one tracking job in an isolated signed pack worker; main resolves the media. */
  capabilityPackTrack?(intent: TrackingRequestIntentWire): Promise<TrackingRunResultWire>;
  /** Cancel an in-flight tracking job by request id. */
  capabilityPackCancelTrack?(requestId: string): void;
  /**
   * Track one mask and commit its transform-track artifact (MK7.4).
   *
   * Progress and cancellation ride the same channels as any other pack job, keyed by request id.
   */
  capabilityPackTrackMask?(intent: MaskTrackIntentWire): Promise<MaskTrackResultWire>;
  /** Bounded progress for an in-flight tracking job. */
  onCapabilityPackTrackProgress?(handler: (progress: TrackingProgressWire) => void): () => void;
  /** Install only the exact signed proposal the user explicitly approved. */
  capabilityPackInstall?(
    approval: CapabilityPackInstallApprovalWire,
  ): Promise<CapabilityPackInstallStartResultWire>;
  /** Cancel one main-owned install operation. */
  capabilityPackCancel?(operationId: string): void;
  /** Build a non-mutating explicit cleanup proposal. */
  capabilityPackPlanEviction?(
    requestedBytes: number,
  ): Promise<CapabilityPackEvictionPlanResultWire>;
  /** Plan removing exactly one installed pack; approve it with `capabilityPackExecuteEviction`. */
  capabilityPackPlanRemoval?(identityKey: string): Promise<CapabilityPackEvictionPlanResultWire>;
  /** Execute only an unexpired plan and exact identity list previously displayed. */
  capabilityPackExecuteEviction?(
    approval: CapabilityPackEvictionApprovalWire,
  ): Promise<CapabilityPackActionResultWire>;
  /** Subscribe to install progress; the returned function unsubscribes. */
  onCapabilityPackProgress?(listener: (message: CapabilityPackProgressWire) => void): () => void;
  /** Subscribe to storage-copy progress; the returned function unsubscribes. */
  onCapabilityPackRelocationProgress?(
    listener: (message: CapabilityPackRelocationProgressWire) => void,
  ): () => void;
  /**
   * Search a third-party music provider. Main holds the network; the renderer
   * never receives a provider URL (see {@link MusicTrackWire}).
   *
   * Optional, like every other desktop-only capability, so the browser build
   * type-checks and the Sounds tab is absent rather than present-and-broken.
   */
  musicSearch?(query: string, limit?: number): Promise<MusicSearchResult>;
  /** Fetch audition bytes for one track; the renderer wraps them in a `blob:` URL. */
  musicPreview?(remoteId: string): Promise<MusicPreviewResult>;
  /** Download one track into the project's media folder and derive its media. */
  musicDownload?(request: MusicDownloadRequest): Promise<MusicDownloadResult>;
  /** Cancel an in-flight download by operation id (fire-and-forget). */
  musicDownloadCancel?(operationId: string): void;
  /** Subscribe to download progress; the returned function unsubscribes. */
  onMusicDownloadProgress?(listener: (message: MusicDownloadProgressWire) => void): () => void;
  /**
   * Search a stock photo/video provider. Main holds the key and the network; the
   * renderer never receives a provider URL (see {@link StockItemWire}).
   *
   * Optional, like every other desktop-only capability, so the browser build
   * type-checks and the Stock tab is absent rather than present-and-broken.
   */
  stockSearch?(request: StockSearchRequest): Promise<StockSearchResult>;
  /** Grid-tile bytes for one item; the renderer wraps them in a `blob:` URL. */
  stockThumbnail?(remoteId: string): Promise<StockBytesResult>;
  /** Hover-scrub preview bytes for one video item. Photos reuse the thumbnail. */
  stockPreview?(remoteId: string): Promise<StockBytesResult>;
  /** Download one rendition into the project's media folder and derive its media. */
  stockDownload?(request: StockDownloadRequest): Promise<StockDownloadResult>;
  /**
   * Copy a catalogue sticker into the open project and return its asset (plan/elements EL6a).
   * Desktop only; the caller places it with `buildAddStickerOps`.
   */
  elementsMaterialize?(request: ElementMaterializeRequest): Promise<ElementMaterializeResult>;
  /** Packaged stickers' tiles, and whether this build has the packaged set (EL6b). Desktop only. */
  elementsThumbnail?(request: ElementThumbnailRequest): Promise<ElementThumbnailResult>;
  /** Cancel an in-flight download by operation id (fire-and-forget). */
  stockDownloadCancel?(operationId: string): void;
  /** Subscribe to download progress; the returned function unsubscribes. */
  onStockDownloadProgress?(listener: (message: StockDownloadProgressWire) => void): () => void;
  /** Read the last observed provider quota. Never triggers a provider request. */
  stockQuota?(): Promise<StockQuotaSnapshot>;
  /**
   * Subscribe to quota changes, pushed by main on every observation.
   *
   * Pushed rather than polled: there is no remote to poll. The quota only moves
   * when *we* make a request, so an interval would be both wasteful and staler
   * than the event it replaced.
   */
  onStockQuotaChanged?(listener: (snapshot: StockQuotaSnapshot) => void): () => void;
  openProject(path: string): Promise<ProjectOpenResult>;
  /** Show a native OS file picker and open the selected project. */
  openProjectDialog(): Promise<ProjectOpenResult>;
  saveProject(
    path: string,
    project: unknown,
    expectedRevision?: number,
  ): Promise<ProjectSaveResult>;
  /** Save a path-less project under the default projects folder (autosave). */
  saveProjectDefault(project: unknown, expectedRevision?: number): Promise<ProjectSaveResult>;
  /** Validate and commit one typed patch against the authoritative project revision. */
  commitProjectPatch?(request: ProjectPatchCommitRequest): Promise<ProjectPatchCommitResult>;
  /** Absolute path of the default projects folder (for surfacing in the UI). */
  projectsDir(): Promise<string>;
  /** Reveal `path` (or the projects folder when empty) in the OS file manager. */
  revealProject(path: string): Promise<RevealResult>;
  recentProjects(): Promise<RecentProject[]>;
  /**
   * One page of every project in the projects folder: recently opened first, then the rest
   * by last change. Optional because a desktop whose preload predates it (a dev app not yet
   * restarted) lacks it; the home screen then falls back to {@link recentProjects}.
   */
  listProjects?(request: ProjectListRequest): Promise<ProjectListResult>;
  /**
   * Render/export a saved project to a video file (delegates to the sidecar).
   * Used for preview renders (`req.preview`), which stay synchronous — for a
   * full export, prefer {@link exportVideoStart} so the UI can show live
   * progress and cancel (H1.3b).
   */
  exportVideo(req: ExportRequest): Promise<ExportResult>;
  /**
   * Start a full (non-preview) export asynchronously; resolves to a
   * `requestId` immediately (the sidecar's `/render` is itself async — submit
   * + poll, H1.3a). Progress (`queued` → `running` → terminal) arrives as
   * main→renderer pushes via {@link onExportProgress}, scoped to that id.
   */
  exportVideoStart(req: ExportRequest): Promise<string>;
  /** Cancel an in-flight export by id (fire-and-forget; tells the sidecar job to cancel). */
  exportVideoCancel(requestId: string): void;
  /** Subscribe to export progress pushes; the returned function unsubscribes. */
  onExportProgress(listener: (message: ExportProgressMessage) => void): () => void;
  /**
   * Save an already-exported video (the sandboxed render output) to a
   * user-chosen location via a native "Save As" dialog.
   */
  exportSaveAs(req: ExportSaveAsRequest): Promise<ExportSaveAsResult>;
  /** Copy an imported media file into the project's media folder, returning its
   * relative on-disk path (so render + preview share the same file). */
  importMedia(req: MediaImportRequest): Promise<MediaImportResult>;
  /** Derive engine media (waveform peaks + thumbnails) for an on-disk media file,
   * so the timeline draws real waveforms/frames. Non-fatal on engine failure. */
  importAsset(req: ImportAssetRequest): Promise<ImportAssetResult>;
  /**
   * The on-disk path of a picked or dropped `File` (Electron `webUtils.getPathForFile`);
   * `''` when it has none (a file made in memory). Optional: absent in the browser build.
   */
  pathForFile?(file: File): string;
  /** Link a file in place instead of copying it (ADR 0201). */
  linkMedia?(req: MediaLinkRequest): Promise<MediaLinkResult>;
  /** Which media files of the open project are reachable (ADR 0201). */
  mediaStatus?(req: MediaStatusRequest): Promise<MediaStatusResult>;
  /** Reconnect offline media through the native file dialog (ADR 0201). */
  relinkMedia?(req: MediaRelinkRequest): Promise<MediaRelinkResult>;
  /** Rasterise one text or caption layer through the engine (program monitor, PX2.3). */
  previewTextRaster?(req: PreviewTextRasterRequest): Promise<PreviewTextRasterResult>;
  /** Analyze one attached reference file (video/image) once, in the trusted host. */
  analyzeReference?(req: AnalyzeReferenceRequest): Promise<AnalyzeReferenceResult>;
  /** Run configured speech-to-text in the trusted host for one saved media asset. */
  transcribe(req: TranscriptionRequest): Promise<TranscriptionResult>;
  aiChat(req: AiRequest): Promise<AiTextResult>;
  aiPlan(req: AiRequest): Promise<AiTextResult>;
  aiEdit(req: AiRequest): Promise<AiEditResult>;
  /**
   * List the AI providers the desktop can run, with the model each would use and
   * whether it is ready (its key is configured). Drives the sidebar model picker.
   * No secret crosses the bridge — only names, labels, models, and a `ready` flag.
   */
  aiProviders(): Promise<AiProviderInfo[]>;
  /**
   * Read the AI configuration (active provider + per-provider model/ready state).
   * No secret crosses the bridge — API keys are write-only via {@link aiConfigSet}.
   */
  aiConfigGet(): Promise<AiConfig>;
  /**
   * Update the AI configuration (active provider, per-provider API key/model) and
   * return the new config. Keys flow renderer→main only; the file stays in main.
   */
  aiConfigSet(update: AiConfigUpdate): Promise<AiConfig>;
  /**
   * In-app updates (ADR 0222). Absent in the browser build and in a desktop build older than
   * the feature, so the editor hides its update UI when this is missing.
   */
  updates?: AppUpdateBridge;
  /** Load the selectable account-specific models for a desktop login provider. */
  aiModelCatalog?(provider: AiLoginProviderName): Promise<readonly AiModelOption[]>;
  /** Open ChatGPT authorization in the system browser; tokens remain in desktop main. */
  chatGptLoginStart?(): Promise<AiConfig>;
  /** Cancel the pending system-browser ChatGPT authorization attempt. */
  chatGptLoginCancel?(): Promise<void>;
  /** Remove encrypted ChatGPT credentials and return the updated safe config. */
  chatGptLogout?(): Promise<AiConfig>;
  /** Index through desktop so caption-provider credentials never enter the renderer. */
  visualIndex?(request: VisualIndexRequest): Promise<VisualIndexResult | undefined>;
  /**
   * Subscribe to live external changes to the open project file (e.g. an MCP
   * agent editing it). The listener receives the validated-on-disk project; the
   * returned function unsubscribes. A no-op returning a no-op outside Electron.
   */
  onProjectChanged(listener: (event: ProjectChangedEvent) => void): () => void;
  /** List AI-sidebar conversation summaries (most-recent-first is the caller's job). */
  conversationsList(): Promise<ConversationSummary[]>;
  /** Load one conversation's full JSON document by id, or `null` if absent/corrupt. */
  conversationsLoad(id: string): Promise<unknown | null>;
  /** Insert or replace one conversation (writes a sandboxed JSON file). */
  conversationsSave(record: ConversationRecord): Promise<ConversationSaveResult>;
  /** Delete one conversation by id. */
  conversationsDelete(id: string): Promise<ConversationSaveResult>;
  /**
   * Start a streaming AI run in the main process; resolves to a `requestId`. Events
   * arrive as main→renderer pushes via {@link FramePilotBridge.onAiStreamEvent},
   * scoped to that id. Fetch runs in main (no sandbox); no secret crosses the bridge.
   */
  aiStreamStart(request: AiStreamRequest): Promise<string>;
  /** Abort an in-flight streaming run by id — cancels the upstream fetch in main. */
  aiStreamAbort(requestId: string): void;
  /** Answer the model's pending question for `requestId` (P12). */
  aiStreamAnswer(requestId: string, answer: AiStreamAnswerMessage): void;
  /** Subscribe to streaming AI pushes; the returned function unsubscribes. */
  onAiStreamEvent(listener: (message: AiStreamEventMessage) => void): () => void;
  /** Start a protocol-v1 durable run in Electron main. */
  runStart?(request: DurableRunStartRequest): Promise<DurableRunAccepted>;
  /** Send a durable approval, answer, steering, cancellation, resume, or patch decision. */
  runCommand?(request: DurableRunCommandRequest): Promise<DurableRunAccepted>;
  /** Read the latest authoritative snapshot for a run/project pair. */
  runSnapshot?(request: DurableRunSnapshotRequest): Promise<DurableRunSnapshot | null>;
  /** Subscribe from an acknowledged sequence and receive snapshot + replay immediately. */
  runSubscribe?(request: DurableRunSubscribeRequest): Promise<DurableRunSubscription>;
  /** Release one sender-scoped durable-run subscription. */
  runUnsubscribe?(subscriptionId: string): void;
  /** Acknowledge the highest contiguous sequence; also renews the subscription lease. */
  runAck?(request: DurableRunAckRequest): void;
  /** Subscribe to future durable events; the returned function removes the listener. */
  onRunEvent?(listener: (message: DurableRunEventMessage) => void): () => void;
}
