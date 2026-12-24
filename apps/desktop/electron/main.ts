/**
 * FramePilot Electron main process (plan/PLAN.md Phase 3.1).
 *
 * Thin glue that composes the unit-tested main-process modules:
 *  - {@link SidecarManager} owns the Python render engine's lifecycle.
 *  - {@link RecentFilesStore} / {@link RecoveryStore} persist recents + the last
 *    valid project for crash recovery.
 *  - The {@link IpcChannels} handlers are the only surface the renderer can call.
 *
 * Security posture (AGENTS.md §6): `contextIsolation: true`, `nodeIntegration:
 * false`, `sandbox: true`, IPC exclusively through the preload bridge.
 *
 * This file is intentionally not unit-tested — it requires an Electron runtime
 * and only wires the modules above (which are tested). Keep logic out of here.
 */
import { loadDotEnvFile } from './env.js';
import {
  appendFileSync,
  createReadStream,
  existsSync,
  watch as fsWatch,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { cpus, hostname, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BrowserWindow,
  app,
  dialog,
  ipcMain,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import { parseProject, type Project } from '@framepilot/timeline-schema';
import type { Patch } from '@framepilot/editor-core';
import { createLogger } from '@framepilot/shared-types';
import { ProcessRegistry, type PidFileIO } from './process-registry.js';
import {
  readProjectFile as readProjectFileFromDisk,
  serializeProject,
  writeProjectFile,
} from '@framepilot/timeline-schema/file';

const aiLog = createLogger('desktop:main');

/**
 * Every desktop read copies an older-format project aside before migrating it
 * (`<project>.v<N>.backup.fp.json`, ADR 0178): the next save publishes the new format, and
 * the user must have a way back that does not depend on the migration being right.
 */
const readProjectFile = (projectPath: string): Promise<Project> =>
  readProjectFileFromDisk(projectPath, { backupBeforeMigration: true });
import {
  createReferenceAnalyzer,
  createReferenceStillLoader,
  ReferenceProfileSchema,
  Orchestrator,
  MockProvider,
  createProviderFromConfig,
  withResilience,
  createSidecarExecutor,
  createVisualStatusDigester,
  createMemoryRecorder,
  createSessionContextDigester,
  summarizeFootageMap,
  createTemporalEvidenceAcquirer,
  createAsrProvider,
  transcribeWavInChunks,
  isAsrProviderName,
  runVisualIndexLoop,
  runSessionWarmup,
  listClaudeAgentSdkModels,
  VisualIndexClient,
  JsonValueSchema,
  toJsonValue,
  boundedKeySegment,
  idempotencyKeyFor,
  KEY_DIGEST_CHARS,
  MAX_IDENTITY_KEY_CHARS,
  type EffectRuntimeObserver,
  type RuntimeEffect,
  type EffectResult,
  type JsonValue,
  type HostToolOutcome,
  type HostToolExecutor,
  AUTOMATIC_TRACKING_TOOL_NAME,
  DETECT_SUBJECTS_TOOL_NAME,
  type ChunkTranscriber,
  type AsrResult,
  type AiProvider,
  type ModelTier,
  type ProviderConfig,
  type FetchLike,
  loadStickerCatalog,
} from '@framepilot/ai-sdk';
import { createAutomaticTrackingExecutor } from './ai/automatic-tracking-executor.js';
import { createMaskingExecutor, MASKING_EXECUTOR_TOOLS } from './ai/masking-executor.js';
import { createEngineCropColourSource } from './ai/crop-colour-client.js';
import { createCropReranker } from './ai/crop-reranker.js';
import { desktopAiMaskingDisabledTools } from './ai/ai-masking-switch.js';
import { recordAutoAcceptedMemory } from './ai/auto-accept-memory.js';
import {
  visualIndexCredentialsFor,
  type VisualIndexCredentials,
} from './ai/visual-index-credentials.js';
import {
  IpcChannels,
  type AiConfig,
  type AiConfigUpdate,
  type AiEditResult,
  type AiProviderInfo,
  type AiModelOption,
  type AiProviderName,
  type AiRequest,
  type AiTextResult,
  type AiStreamReferenceProfile,
  type AiStreamRequest,
  type DurableRunAccepted,
  type TrackingProgressWire,
  type MaskTrackResultWire,
  type TrackingRunResultWire,
  type DurableRunSnapshot,
  type DurableRunSubscription,
  type LicenseStatus,
  type LicenseActivateRequest,
  type ExportRequest,
  type ExportResult,
  type ExportSaveAsRequest,
  type ExportSaveAsResult,
  type MediaImportRequest,
  type MediaImportResult,
  type ImportAssetRequest,
  type ImportAssetResult,
  type MusicSearchResult,
  type MusicPreviewResult,
  type MusicDownloadResult,
  type MusicDownloadRequest,
  type StockSearchRequest,
  type StockSearchResult,
  type StockBytesResult,
  type StockDownloadRequest,
  type StockDownloadResult,
  type ElementMaterializeResult,
  type ElementThumbnailResult,
  type StockQuotaSnapshot,
  type AnalyzeReferenceRequest,
  type AnalyzeReferenceResult,
  type TranscriptionRequest,
  type TranscriptionResult,
  type ConversationSaveResult,
  type ConversationSummary,
  type ProjectChangedEvent,
  type ProjectOpenResult,
  type ProjectSaveResult,
  type ProjectPatchCommitRequest,
  type ProjectPatchCommitResult,
  type RevealResult,
  type VisualIndexRequest,
  type VisualIndexResult,
  type TelemetryPreferenceWire,
  type CapabilityPackActionResultWire,
  type CapabilityPackEvictionPlanResultWire,
  type CapabilityPackInstallStartResultWire,
  type CapabilityPackProposalResultWire,
  type CapabilityPackCatalogResultWire,
  type CapabilityPackStorageSnapshotWire,
  type CapabilityPackRelocationResultWire,
  type CapabilityPackProjectResolutionWire,
  type MatteValidationIssueWire,
} from './ipc/contract.js';
import { SidecarManager, type SidecarProcess } from './sidecar/manager.js';
import { resolveSidecarCommand, killProcessGroup } from './sidecar/spawn.js';
import { RecentFilesStore, type RecentFilesIO } from './projects/recent-files.js';
import { ConversationStore, type ConversationStoreIO } from './ai/conversation-store.js';
import { AiStreamHub, parseAiStreamRequest, prepareAiEventForTransport } from './ai/ai-stream.js';
import { shouldAutoCommitAiDiff } from './ai/patch-settlement.js';
import { decideCommitTarget } from './ai/commit-target.js';
import { describeUnresolvableAssets, unresolvableAddedAssets } from './ai/asset-paths.js';
import { InMemoryPatchCommitLedger } from '@framepilot/ai-sdk';
import { RunStore, FileRunStoreIO } from './ai/run-store.js';
import { RunCoordinator, RunGateway } from './ai/run-coordinator.js';
import { RunIpcHub } from './ai/run-ipc.js';
import { describeEffectResult, describeRuntimeEffect } from './ai/effect-record.js';
import { DurableRunControls } from './ai/durable-run-controls.js';
import { CapabilityPackDesktopService } from './capability-packs/service.js';
import {
  autoEnrolmentTiers as autoEnrolmentTiersFor,
  type VisualIndexTier,
  type VisualPackHandles,
  type VisualPackIdentities,
} from './capability-packs/visual-packs.js';
import { withVisualPackLease } from './capability-packs/visual-pack-lease.js';
import {
  loadCapabilityPackRootKeys,
  resolveCapabilityPackCatalogUrl,
  type PackagedCapabilityPackMetadata,
} from './capability-packs/config.js';
import { FileCapabilityPackLocation } from './capability-packs/location.js';
import { MaskTrackIntentSchema } from '@framepilot/capability-packs';
import { buildTrackingWorkerRequest } from './capability-packs/tracking-request.js';
import { runMaskTrackJob } from './capability-packs/mask-track-service.js';
import type { MaskTrackIntent } from './capability-packs/track-run.js';
import {
  registerJobIpc,
  registerMatteIpc,
  registerMatteStorageIpc,
  resumeMatteJobs,
} from './capability-packs/matte-ipc.js';
import {
  CapabilityPackJobScheduler,
  createQuitGuard,
  FileJobJournal,
  QUIT_PROMPT,
} from './capability-packs/job-scheduler.js';
import { validateProjectMattes } from './capability-packs/matte-validation.js';
import { registerRelinkIpc } from './capability-packs/matte-relink-ipc.js';
import {
  buildDiagnosticBundle,
  MatteReportLog,
  writeDiagnosticBundle,
} from './capability-packs/pack-diagnostics.js';
import {
  DesktopMatteMediaInspector,
  resolveMatteFfprobe,
} from './capability-packs/matte-media-inspector.js';
import type { CapabilityPackWorkerProgress } from '@framepilot/capability-packs';
import { AiConfigStore } from './ai/ai-config.js';
import { ChatGptOAuthService } from './ai/chatgpt-oauth.js';
import { LicenseStore, type LicenseCrypto } from './license/license-store.js';
import type { SecretCrypto } from './secret-crypto.js';
import { LicenseService } from './license/license-service.js';
import { RecoveryStore, type RecoveryIO } from './projects/recovery.js';
import { ActiveProjectStore, type ActiveProjectIO } from './projects/active-project.js';
import { ProjectFileWatcher } from './projects/project-watcher.js';
import { ProjectCommandService } from './projects/project-command-service.js';
import { mergeLiveProjectForHost } from './projects/project-transport.js';
import { defaultProjectPath, resolveProjectsDir } from './projects/projects-dir.js';
import { serveProjectList, type ProjectListIO } from './projects/project-list.js';
import { createProjectListIO } from './projects/project-list-io.js';
import { makeHomePoster } from './projects/home-poster.js';
import {
  importMediaFile,
  sweepUnreferencedAttachments,
  sweepUnreferencedAttachmentsOnce,
  writeToolImageAttachment,
} from './projects/media-import.js';
import { activePointerPath } from '@framepilot/shared-types/projects-root';
import { sandboxMediaPath, sandboxProjectPath } from './ipc/sandbox.js';
import {
  linkMediaFile,
  nodeMediaLinkIO,
  offlineAssetIds,
  readAssetBytes,
} from './projects/media-link.js';
import { registerMediaLinkIpc } from './projects/media-link-ipc.js';
import { createRemovableVolumeProbe } from './projects/volume-kind.js';
import {
  FP_MEDIA_SCHEME,
  buildCsp,
  mediaContentType,
  mediaCorsHeaders,
  parseByteRange,
  pathFromMediaUrl,
} from './security/media-protocol.js';
import { resolveMediaWithin, resolveWithin } from '@framepilot/shared-types/safety';
import { exportViaSidecar } from './render/export-client.js';
import { ExportHub } from './render/export-hub.js';
import { saveExportAs } from './render/export-save.js';
import { inspectMediaDurationViaSidecar, pollAssetViaSidecar } from './media/asset-media-client.js';
import { previewTextRasterViaSidecar } from './render/preview-text-client.js';
import { cacheDerivedMedia, sidecarDerive } from './media/derived-media-cache.js';
import { MusicService } from './media/music-service.js';
import { StockService, isStockKind } from './media/stock-service.js';
import {
  ElementsLibrary,
  bundledStickersRoot,
  materializeRequest,
  packagedStickersRoot,
  thumbnailRequestIds,
} from './media/elements-library.js';
import { createStickerHost } from './ai/sticker-host.js';

import { StockQuotaStore } from './media/stock-quota.js';
import {
  IdentityClient,
  LedgerClient,
  hostedTranscriptionUnavailable,
  silhouetteMasksToTrackSamples,
  localMusicAssetRefusal,
  sourcingFailureNote,
  unusableHostPayload,
} from '@framepilot/ai-sdk';
import {
  createAssetEnroller,
  enrolmentTargetFor,
  stockEnrolmentTargetFor,
} from './ai/asset-enrolment.js';
import { createStockHost } from './ai/stock-host.js';
import { LocalTelemetry } from './telemetry/telemetry.js';
import { TelemetryPreferenceStore } from './telemetry/telemetry-preference.js';
import { resolveUpdateChannel } from './updater/channel.js';
import { createAutoUpdaterProvider, type AutoUpdaterLike } from './updater/auto-updater.js';
import { resolveLicenseConfig, type PackagedLicenseMetadata } from './license/license-config.js';
import {
  notifyUpdateAvailable,
  readFeedUrl,
  releasePageFromFeedUrl,
} from './updater/update-notice.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_SERVER_URL = 'http://localhost:5173';
const DEFAULT_ENGINE_HOST = '127.0.0.1';
const DEFAULT_ENGINE_PORT = 8765;

// Repo `.env` fills gaps only; anything the parent process set (test launcher, CI, shell)
// wins. See electron/env.ts for why.
loadDotEnvFile(path.resolve(dirname, '../../../.env'));

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const parsePatchCommitRequest = (value: unknown): ProjectPatchCommitRequest & { patch: Patch } => {
  if (typeof value !== 'object' || !value) throw new TypeError('Patch commit request is required.');
  const request = value as Record<string, unknown>;
  const patch = request['patch'];
  if (
    typeof request['projectId'] !== 'string' ||
    (request['runId'] !== undefined &&
      (typeof request['runId'] !== 'string' || request['runId'].trim().length === 0)) ||
    !Number.isSafeInteger(request['expectedRevision']) ||
    (request['expectedRevision'] as number) < 0 ||
    typeof patch !== 'object' ||
    !patch
  ) {
    throw new TypeError('Patch commit request has invalid project/revision/patch fields.');
  }
  const envelope = patch as Record<string, unknown>;
  if (
    typeof envelope['patchId'] !== 'string' ||
    (envelope['createdBy'] !== 'user' && envelope['createdBy'] !== 'agent') ||
    typeof envelope['reason'] !== 'string' ||
    !Array.isArray(envelope['operations']) ||
    !envelope['operations'].every(
      (operation) =>
        typeof operation === 'object' &&
        operation !== null &&
        typeof (operation as Record<string, unknown>)['type'] === 'string',
    )
  ) {
    throw new TypeError('Patch envelope is malformed.');
  }
  return request as unknown as ProjectPatchCommitRequest & { patch: Patch };
};

/** Derive the engine host/port from `FRAMEPILOT_PYTHON_API_URL`, else defaults. */
function resolveEngineEndpoint(env: NodeJS.ProcessEnv): { host: string; port: number } {
  const configured = env.FRAMEPILOT_PYTHON_API_URL;
  if (configured) {
    try {
      const url = new URL(configured);
      return {
        host: url.hostname || DEFAULT_ENGINE_HOST,
        port: Number(url.port) || DEFAULT_ENGINE_PORT,
      };
    } catch {
      // Fall through to defaults on a malformed URL.
    }
  }
  return { host: DEFAULT_ENGINE_HOST, port: DEFAULT_ENGINE_PORT };
}

/**
 * Spawn the Python render sidecar: the bundled PyInstaller binary in packaged
 * builds, `uv run framepilot serve` from source in dev (sidecar/spawn.ts).
 */
let capabilityPackRuntimeEnvironment: Readonly<Record<string, string>> = {};

function spawnSidecar(host: string, port: number): SidecarProcess {
  const resolved = resolveSidecarCommand(host, port, {
    env: process.env,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    platform: process.platform,
    moduleDir: dirname,
    fileExists: existsSync,
    // The engine's sandbox root. Resolved from the SAME helper the app uses for
    // its own project files, so the two processes can never disagree about where
    // the user's projects live — and so the sidecar is never left with no root at
    // all, which disables every path-based route it serves.
    projectsRoot: resolveProjectsDir(process.env, app.getPath('documents')),
    parentPid: process.pid,
  });
  aiLog.action('sidecar:spawn', {
    source: resolved.source,
    command: resolved.command,
    env: Object.keys(resolved.env),
  });
  const child = spawn(resolved.command, [...resolved.args], {
    cwd: resolved.cwd,
    env: { ...process.env, ...resolved.env, ...capabilityPackRuntimeEnvironment },
    stdio: 'inherit',
    // Own process group, so stopping the sidecar also stops its ffmpeg/ffprobe
    // (`killProcessGroup`). The parent still waits on it; nothing is orphaned.
    //
    // This does NOT reach the render workers, and the comment here used to claim it did.
    // `subprocess_executor` spawns each render in a process that immediately calls
    // `os.setsid()` — it needs its own group so a per-job cancel can signal its ffmpeg
    // without touching the engine — which puts it permanently outside the group this
    // `detached` flag creates. `killProcessGroup(-sidecarPid)` cannot reach it, and its pid
    // is never registered, so `sweepOrphans` is blind to it too. Quit mid-export and ffmpeg
    // kept running and kept writing. The worker therefore stops ITSELF: it watches both its
    // owner pids and exits when either dies (`_start_worker_orphan_watchdog` in
    // `engine/python/framepilot_engine/render/queue.py`).
    detached: process.platform !== 'win32',
  });
  // Without this, a failed spawn (e.g. ENOENT because `uv` isn't on PATH for
  // a GUI-launched app) surfaces only as Node's 'error' event; unhandled,
  // that becomes an uncaught exception that crashes the whole main process.
  child.on('error', (error) => {
    aiLog.error('sidecar:spawn-error', {
      source: resolved.source,
      command: resolved.command,
      error,
    });
  });
  const registryId = processes.register({
    owner: 'sidecar',
    purpose: 'python engine (render, analysis, brain)',
    pid: child.pid,
    cancel: () => {
      const target = killProcessGroup(child.pid);
      aiLog.action('sidecar stop', { pid: child.pid, target });
    },
  });
  child.on('exit', () => processes.setState(registryId, 'terminated'));
  return {
    pid: child.pid,
    kill: () => processes.terminate(registryId),
    onExit: (listener) => {
      child.on('exit', (code) => listener(code));
    },
    onError: (listener) => {
      child.on('error', (error) => listener(error));
    },
  };
}

/** Health probe: the engine is ready when `GET /health` answers 2xx. */
async function probeHealth(baseUrl: string): Promise<boolean> {
  const response = await fetch(`${baseUrl}/health`);
  return response.ok;
}

/**
 * A process-unique temp path for an atomic write (temp file + rename). The pid alone
 * is NOT unique per write: two overlapping writes to the same target — e.g. rapid
 * conversation-index saves during an agent stream — would share one temp file, so the
 * first rename consumes it and the second fails with ENOENT. A monotonic counter gives
 * each in-flight write its own temp file; the final rename is still atomic (last wins).
 */
let atomicWriteSeq = 0;
function tempPathFor(target: string): string {
  atomicWriteSeq += 1;
  return `${target}.${process.pid}.${atomicWriteSeq}.tmp`;
}

/** Atomic JSON file IO under the app's user-data dir (temp file + rename). */
function userDataFileIO(fileName: string): RecentFilesIO & RecoveryIO {
  const filePath = path.join(app.getPath('userData'), fileName);
  return {
    read: async () => {
      try {
        return await readFile(filePath, 'utf-8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    write: async (contents: string) => {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = tempPathFor(filePath);
      await writeFile(tempPath, contents, 'utf-8');
      await rename(tempPath, filePath);
    },
    clear: async () => {
      await rm(filePath, { force: true });
    },
  };
}

/**
 * Atomic file IO for the AI-sidebar conversations directory under user-data
 * (`<userData>/conversations/`). The {@link ConversationStore} sanitizes ids before
 * they reach here, so joining `<id>.json` is safe; we still keep writes atomic
 * (temp + rename) like the project/recents stores.
 */
function conversationDirIO(): ConversationStoreIO {
  const dir = path.join(app.getPath('userData'), 'conversations');
  const fileFor = (name: string): string => path.join(dir, name);
  const readText = async (filePath: string): Promise<string | null> => {
    try {
      return await readFile(filePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  const writeText = async (filePath: string, contents: string): Promise<void> => {
    await mkdir(dir, { recursive: true });
    const tempPath = tempPathFor(filePath);
    await writeFile(tempPath, contents, 'utf-8');
    await rename(tempPath, filePath);
  };
  return {
    readIndex: () => readText(fileFor('index.json')),
    writeIndex: (contents) => writeText(fileFor('index.json'), contents),
    readConversation: (id) => readText(fileFor(`${id}.json`)),
    writeConversation: (id, contents) => writeText(fileFor(`${id}.json`), contents),
    deleteConversation: async (id) => {
      await rm(fileFor(`${id}.json`), { force: true });
    },
  };
}

const engine = resolveEngineEndpoint(process.env);
const sidecar = new SidecarManager({
  spawn: () => spawnSidecar(engine.host, engine.port),
  probe: probeHealth,
  host: engine.host,
  port: engine.port,
  startupTimeoutMs: Number(process.env.FRAMEPILOT_SIDECAR_TIMEOUT_MS) || 15_000,
  // P5.5: watching the child process is not enough. The engine runs as
  // `uv run framepilot serve`, so the server that answers is a GRANDCHILD — kill it and
  // the wrapper lives on, no exit event fires, and the manager would keep reporting
  // `ready` while every request failed. Found by a desktop e2e that SIGKILLed the real
  // engine, which the process-exit unit tests could never have caught.
  livenessIntervalMs: 5_000,
  // P5.5: an engine that dies under a running app restarts itself. Log every
  // transition — a silent recovery is indistinguishable from a silent outage when
  // someone is reading the log to explain why a render failed at 14:02.
  onStatusChange: (status) => {
    if (status.phase === 'failed') aiLog.error('sidecar failed', { detail: status.detail });
    else aiLog.action('sidecar phase', { phase: status.phase, detail: status.detail });
  },
});
/**
 * The pidfile is written SYNCHRONOUSLY (P5.3).
 *
 * Everything else in `userData` is async, and that is right for those: nothing depends on
 * a recents entry surviving a hard kill. This one does — its whole job is to be readable
 * by the NEXT launch after this process died without running a single quit handler, and
 * an async write scheduled at that moment never lands.
 */
function pidFileIO(): PidFileIO {
  const filePath = path.join(app.getPath('userData'), 'child-processes.json');
  return {
    read: () => {
      try {
        return readFileSync(filePath, 'utf-8');
      } catch {
        return null;
      }
    },
    write: (contents: string) => {
      mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileSync(filePath, contents);
    },
    clear: () => {
      try {
        rmSync(filePath, { force: true });
      } catch {
        // Nothing to clear.
      }
    },
  };
}

/**
 * Every OS child this app owns (P5.3). Registering is how a child becomes visible to
 * shutdown, so a new kind of process cannot silently opt out of being cleaned up.
 */
const processes = new ProcessRegistry({
  killGroup: (pid) => killProcessGroup(pid),
  pidFile: pidFileIO(),
});

const recentFiles = new RecentFilesStore(userDataFileIO('recent-projects.json'));
const recovery = new RecoveryStore(userDataFileIO('recovery-snapshot.json'));
const conversations = new ConversationStore(conversationDirIO());

/**
 * Atomic JSON IO for the active-project pointer. Unlike recents/recovery (which
 * live in `userData`), this writes to `<projectsRoot>/.framepilot-active.json`
 * so the separate MCP-server process can read which project the GUI has open.
 * The target dir is resolved lazily so we never touch disk before the first save.
 */
function activeProjectIO(): ActiveProjectIO {
  const filePath = async (): Promise<string> => activePointerPath(await ensureProjectsDir());
  return {
    read: async () => {
      try {
        return await readFile(await filePath(), 'utf-8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    write: async (contents: string) => {
      const target = await filePath();
      const tempPath = tempPathFor(target);
      await writeFile(tempPath, contents, 'utf-8');
      await rename(tempPath, target);
    },
    clear: async () => {
      await rm(await filePath(), { force: true });
    },
  };
}

const activeProject = new ActiveProjectStore(activeProjectIO());

/** Filesystem access for media linked in place (ADR 0201); one removability cache per session. */
const mediaLinkIO = nodeMediaLinkIO(createRemovableVolumeProbe());

/**
 * The renderer window, captured so the project watcher can push live external
 * changes into it (`webContents.send`). Reassigned whenever a window is created.
 */
let mainWindow: BrowserWindow | null = null;
const projectCommands = new ProjectCommandService(
  serializeProject,
  userDataFileIO('project-revisions.json'),
);

/**
 * Watches the open project file for **external** edits (e.g. an MCP agent) and
 * pushes the fresh, validated project to the renderer so the UI updates live
 * without re-opening (ADR 0030). Self-writes are suppressed via `markSelfWrite`
 * on every save below. The fs watch is on the *directory*, filtered to the file
 * name, because an atomic save (temp-write + rename) replaces the inode and a
 * per-file watch would go deaf after the first save.
 */
const projectWatcher = new ProjectFileWatcher({
  watch: (target, onChange) => {
    const dir = path.dirname(target);
    const name = path.basename(target);
    const watcher = fsWatch(dir, (_eventType, changed) => {
      // `changed` is null on some platforms — fall back to notifying.
      if (changed === null || changed === name) onChange();
    });
    // A transient watch error (e.g. the dir is briefly unavailable) must never
    // crash the main process; the next open re-establishes the watch.
    watcher.on('error', (error) =>
      aiLog.error('project watch error', { error: errorMessage(error) }),
    );
    return () => watcher.close();
  },
  read: readProjectFile,
  serialize: serializeProject,
  emit: ({ path: changedPath, project }) => {
    const { revision } = projectCommands.observe(project);
    mainWindow?.webContents.send(IpcChannels.projectChanged, {
      path: changedPath,
      project,
      revision,
    } satisfies ProjectChangedEvent);
  },
  onError: (error) => aiLog.error('project watch read failed', { error: errorMessage(error) }),
});

/** Engine base URL the main process uses to reach the render sidecar. */
const engineBaseUrl = `http://${engine.host}:${engine.port}`;

/**
 * Resolve and create the default projects folder. Created lazily (not at
 * startup) so a read-only environment that never autosaves never touches disk.
 */
async function ensureProjectsDir(): Promise<string> {
  const dir = resolveProjectsDir(process.env, app.getPath('documents'));
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Register the closed set of IPC handlers the renderer may invoke. */
/**
 * OS-keychain-backed encryption for every secret this process stores on disk — the license
 * record (anti-crack) and the AI provider credentials. `safeStorage` uses Keychain (macOS) /
 * DPAPI (Windows) / libsecret (Linux); where no keyring is available it reports unavailable and
 * each store degrades to plaintext rather than bricking. Ciphertext is base64 for JSON-safe
 * on-disk storage.
 *
 * Built once at module scope, with lazy methods: `isEncryptionAvailable()` is only meaningful
 * after the app is ready, and nothing calls into this object before then.
 */
const osSecretCrypto: SecretCrypto = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (token) => safeStorage.decryptString(Buffer.from(token, 'base64')),
};

function registerIpcHandlers(): void {
  // electron.net.fetch is the Electron-idiomatic HTTP client (honours proxy +
  // certificates); the global `fetch` in the main process can silently fail.
  // Declared up front so both the render-export and AI handlers can use it.
  const electronFetch = net.fetch.bind(net) as typeof globalThis.fetch;

  // Keep the project brain's full-text index in lockstep with every save
  // (plan B2.1): fire-and-forget — indexing is a derived-cache refresh, so a
  // down sidecar or FTS5-less build must never delay or fail the save itself.
  const indexProjectBrain = (projectId: string, projectPath: string): void => {
    void electronFetch(`${engineBaseUrl}/brain/index`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, project_path: projectPath }),
    })
      .then(async (response) => {
        const body = (await response.json()) as { available?: boolean; reason?: string };
        if (body.available === false) {
          aiLog.debug('brain index unavailable after save', { projectId, reason: body.reason });
        }
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        aiLog.debug('brain index request failed after save', { projectId, reason });
      });
  };

  // Session-start warmup (plan B5.6): on project open, fire-and-forget a quick
  // analysis pass over the bin so the brain is warm before the first AI request —
  // the first "find where I said X" no longer pays the full ffmpeg/probe cost
  // mid-conversation. Desktop-only (this is the main process); cancellable (opening
  // another project aborts the previous run so a stale warmup can't keep burning
  // ffmpeg); never awaited, so it never blocks the open. Already-analysed assets
  // are cache hits, so a re-open is cheap.
  let warmupController: AbortController | null = null;
  const warmSessionAnalysis = (projectId: string, projectPath: string): void => {
    warmupController?.abort();
    const controller = new AbortController();
    warmupController = controller;
    void runSessionWarmup({
      baseUrl: engineBaseUrl,
      projectId,
      projectPath,
      fetchFn: electronFetch,
      signal: controller.signal,
    })
      .then((result) => {
        aiLog.debug('session warmup settled', {
          projectId,
          status: result.status,
          analysed: result.analysed,
          total: result.total,
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        });
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        aiLog.debug('session warmup threw', { projectId, reason });
      });
  };

  // License gate (100%-paid app). The service holds the key + instance id in the
  // main process; only a safe status projection ever crosses the bridge. Enforcement
  // is active only when a Dodo product id is configured (else dev/unconfigured
  // builds run freely — see LicenseService). Dodo's activate/validate/deactivate
  // endpoints are public and authenticate with the license key itself, so no
  // merchant secret ships in the app.
  // Packaged builds read these from their own package.json, not the user's environment
  // (license-config.ts).
  const licenseConfig = resolveLicenseConfig({
    isPackaged: app.isPackaged,
    env: process.env,
    packaged: app.isPackaged ? readPackagedLicenseMetadata() : undefined,
  });
  if (app.isPackaged && licenseConfig.productId === undefined) {
    aiLog.warn('licensing is not enforced: this build carries no Dodo product id');
  }
  const licenseCrypto: LicenseCrypto = osSecretCrypto;
  const licenseService = new LicenseService({
    store: new LicenseStore(
      path.join(app.getPath('userData'), 'license.json'),
      undefined,
      undefined,
      undefined,
      licenseCrypto,
    ),
    productId: licenseConfig.productId,
    environment: licenseConfig.environment,
    // Recognisable in the customer's Dodo activation list when they need to free
    // a slot ("which machine is this?").
    deviceName: `FramePilot — ${hostname()}`,
    fetchFn: electronFetch,
    devBypass: licenseConfig.devBypass,
  });
  // Defense-in-depth guard for heavy/abusable handlers: even though the renderer
  // gate blocks the UI when unlicensed, a tampered renderer must not reach these.
  const requireLicense = (): void => {
    if (!licenseService.isLicensedCached()) {
      throw new Error('A valid FramePilot license is required.');
    }
  };

  const capabilityPackRootKeyPath =
    process.env.FRAMEPILOT_CAPABILITY_PACK_ROOT_KEYS_PATH ??
    (app.isPackaged
      ? path.join(process.resourcesPath, 'capability-pack-root-keys.json')
      : undefined);
  const capabilityPackLocation = new FileCapabilityPackLocation(
    path.join(app.getPath('userData'), 'capability-pack-location.json'),
    path.join(app.getPath('userData'), 'capability-packs'),
  );
  const capabilityPackCatalogUrl = resolveCapabilityPackCatalogUrl({
    packaged: app.isPackaged
      ? readPackagedMetadata<PackagedCapabilityPackMetadata>('framepilotCapabilityPacks')
      : undefined,
    env: process.env,
  });
  if (app.isPackaged && capabilityPackCatalogUrl === undefined) {
    aiLog.warn('no Capability Pack catalog is configured: this build can install no packs');
  }
  const capabilityPackRootKeys = loadCapabilityPackRootKeys(capabilityPackRootKeyPath).catch(
    (error: unknown) => {
      aiLog.error('capability pack root keys unavailable', { error: errorMessage(error) });
      return [];
    },
  );
  /** In-flight tracking jobs, so the renderer can cancel one by request id. */
  const trackingRuns = new Map<string, AbortController>();
  let capabilityPackService: Promise<CapabilityPackDesktopService>;
  /**
   * Handles for the installed local perception packs (ADR 0176), refreshed whenever the
   * pack store changes. A handle whose pack was since removed between two SEPARATE
   * requests is harmless: the engine checks the entrypoint exists and treats a missing one
   * as "no local pack". `visualPackIdentities` is the same resolution's identities, read
   * alongside the handles so a request that is ABOUT to use one can hold it open for the
   * length of its own run (`visual-pack-lease.ts`, R4.3) — the gap that comment used to
   * leave: a removal mid-flight, not a removal between requests.
   */
  let visualPackHandles: VisualPackHandles = {};
  let visualPackIdentities: VisualPackIdentities = {};
  const refreshVisualPackHandles = async (service: CapabilityPackDesktopService): Promise<void> => {
    try {
      const cacheRoot = path.join(app.getPath('userData'), 'capability-pack-cache');
      const [handles, identities] = await Promise.all([
        service.visualPackHandles(cacheRoot),
        service.visualPackIdentities(),
      ]);
      visualPackHandles = handles;
      visualPackIdentities = identities;
      aiLog.action('visual packs resolved', {
        embed: visualPackHandles.visualEmbedPack !== undefined,
        describe: visualPackHandles.visualDescribePack !== undefined,
      });
    } catch (error) {
      visualPackHandles = {};
      visualPackIdentities = {};
      aiLog.error('visual pack handles unavailable', { error: errorMessage(error) });
    }
  };
  /**
   * `electronFetch`, but a call whose body names a visual pack handle holds that pack's
   * lease for its own round trip (R4.3) — see `visual-pack-lease.ts` for why this cannot
   * simply wrap a local worker launch the way `tracking.ts` does.
   */
  const visualLeaseFetch: typeof fetch = withVisualPackLease(
    electronFetch,
    () => visualPackIdentities,
    async (identity) => (await capabilityPackService).acquireVisualPackLease(identity),
  );
  // ffprobe for stream facts; decoded frames go through the sidecar, which has ffmpeg
  // (BR4.13). A stopped sidecar makes lock and media checks fail closed.
  const matteMediaInspector = new DesktopMatteMediaInspector({
    ffprobe: resolveMatteFfprobe({
      env: process.env,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      platform: process.platform,
      fileExists: existsSync,
    }),
    sidecarBaseUrl: engineBaseUrl,
    fetch: electronFetch,
  });
  /** Recent matte job reports for the opt-in diagnostic bundle (BR4.11); memory only. */
  const matteReportLog = new MatteReportLog();
  const createCapabilityPackService = async (
    rootPath: string,
  ): Promise<CapabilityPackDesktopService> =>
    new CapabilityPackDesktopService({
      rootPath,
      ...(capabilityPackCatalogUrl === undefined ? {} : { catalogUrl: capabilityPackCatalogUrl }),
      trustedRootKeys: await capabilityPackRootKeys,
      appVersion: app.getVersion(),
      runtimeCacheRoot: path.join(app.getPath('userData'), 'capability-pack-cache'),
      matteMediaInspector,
      matteObserver: (report) => matteReportLog.record(report),
      onStoreChanged: (event) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IpcChannels.capabilityPackInstalled, event);
        }
      },
      fetch: electronFetch,
      onProgress: (progress) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IpcChannels.capabilityPackProgress, progress);
        }
      },
      onInstalled: async (identity) => {
        const service = await capabilityPackService;
        await refreshVisualPackHandles(service);
        if (identity.id !== 'framepilot.local-whisper') return;
        capabilityPackRuntimeEnvironment = await service.runtimeEnvironment();
        sidecar.stop();
        await sidecar.start();
      },
    });
  /**
   * Music sourcing lives entirely in main.
   *
   * The renderer's CSP cannot reach a provider host, and this does not change
   * it: main fetches, and audition bytes reach the renderer over IPC as a
   * `blob:` URL, which `media-src` already permits. The renderer is never handed
   * a provider URL, so the guarantee is structural rather than a convention.
   */
  const projectsRoot = resolveProjectsDir(process.env, app.getPath('documents'));
  /**
   * One memo per derive REQUEST shape, never one shared across both — see
   * `cacheDerivedMedia`. This is what makes the warm/serial pair the orchestrator
   * intends (acquire concurrently, commit in series) actually cost one derivation
   * instead of two.
   */
  //
  // The derivation is `sidecarDerive` rather than a closure written here because the
  // closure form silently dropped its `identity` argument: `DeriveAssetMedia` takes
  // `(absolutePath, identity?)`, a one-parameter arrow satisfies that signature, and
  // `/asset-media` — the only writer of the brain's asset row — writes nothing without
  // both ids. Every clip the agent sourced therefore derived its proxy and thumbnails
  // and never entered the brain, so the enrolment that followed measured nothing.
  const cachedDerive = (request: { thumbnails: number; proxy: boolean }) =>
    cacheDerivedMedia(sidecarDerive({ baseUrl: engineBaseUrl, request, fetchFn: electronFetch }), {
      projectsRoot,
    });

  const musicService = new MusicService({
    projectsRoot,
    fetchImpl: electronFetch,
    // Reuses the existing /asset-media route — no new engine surface. A failure is
    // non-fatal: a missing waveform is a degraded timeline row, a missing asset is a
    // lost download.
    deriveAssetMedia: cachedDerive({ thumbnails: 0, proxy: false }),
    onProgress: (progress) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IpcChannels.musicDownloadProgress, progress);
      }
    },
  });

  /**
   * Stock sourcing, alongside music and for the same structural reason: main
   * holds the key and the network, the renderer holds no provider URL.
   *
   * The quota store is separate from `ai-config.json` because it is observed
   * telemetry rather than configuration — it changes on the provider's schedule,
   * it is disposable, and a corrupt read must degrade to "not measured" rather
   * than take the AI settings down with it.
   */
  const stockQuota = new StockQuotaStore({
    filePath: path.join(app.getPath('userData'), 'stock-quota.json'),
    isKeyConfigured: () => aiConfig.resolvePexelsApiKey() !== undefined,
  });
  stockQuota.subscribe((snapshot) => {
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcChannels.stockQuotaChanged, snapshot);
    }
  });
  const stockService = new StockService({
    projectsRoot,
    resolveApiKey: () => aiConfig.resolvePexelsApiKey(),
    quota: stockQuota,
    fetchImpl: electronFetch,
    // Thumbnails and a proxy are requested here (unlike music, which asks for neither):
    // a stock clip in the bin without a filmstrip is the one that looks broken, and
    // without a proxy the editor previews the untouched 4K original.
    deriveAssetMedia: cachedDerive({ thumbnails: 5, proxy: true }),
    onProgress: (progress) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IpcChannels.stockDownloadProgress, progress);
      }
    },
  });

  // Stickers (plan/elements EL6a): catalogue ids in, verified files copied into the project.
  const elementsLibrary = new ElementsLibrary({
    projectsRoot,
    bundledRoot: () => bundledStickersRoot(dirname, app.isPackaged),
    // EL6b: the installer's packaged set, or the dev build's when `pnpm build:elements` made one.
    packagedRoot: () => {
      const root = packagedStickersRoot(dirname, app.isPackaged, process.resourcesPath);
      return existsSync(root) ? root : null;
    },
    catalog: loadStickerCatalog,
    // Counts only: whether it worked, the closed error code, and whether a copy was reused.
    onOutcome: (outcome) => appTelemetry?.recordEvent('element_materialize', { ...outcome }),
  });
  // EL6b: whether this build ships the packaged set, so the agent's search offers every sticker
  // add_sticker can place here. Asked once; an empty thumbnail request answers exactly that.
  let packagedStickers = false;
  void elementsLibrary.thumbnails([]).then((answer) => {
    packagedStickers = answer.ok && answer.packaged;
  });
  // Healing never stops a project opening: `heal` reports what it could not put back rather than
  // throwing, and this guard holds that even if a future change forgets to.
  const healElements = async (project: Parameters<ElementsLibrary['heal']>[0]): Promise<void> => {
    try {
      await elementsLibrary.heal(project);
    } catch (error) {
      aiLog.warn('elements: healing sticker files failed; the project opens without them', {
        error: String(error),
      });
    }
  };

  capabilityPackService = capabilityPackLocation
    .resolve()
    .then(({ activeRoot }) => createCapabilityPackService(activeRoot));
  void capabilityPackService
    .then(async (service) => {
      await refreshVisualPackHandles(service);
      capabilityPackRuntimeEnvironment = await service.runtimeEnvironment();
    })
    .catch((error: unknown) => {
      aiLog.error('capability pack runtime environment unavailable', {
        error: errorMessage(error),
      });
    })
    .finally(() => sidecar.start());
  /**
   * Quick matte file checks on open (BR4.7): missing, resized or unparseable artifacts come
   * back with the engine's own code and remedy. Hashing waits for export, which re-verifies.
   */
  const validateOpenedMattes = async (
    projectPath: string,
    project: Project,
  ): Promise<readonly MatteValidationIssueWire[]> => {
    try {
      return await validateProjectMattes(path.dirname(projectPath), project, { mode: 'quick' });
    } catch (error) {
      // Name only: fs messages carry project paths (BR4.11).
      aiLog.error('matte validation failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return [];
    }
  };
  const reconcileCapabilityPacks = async (
    project: Project,
  ): Promise<CapabilityPackProjectResolutionWire> => {
    try {
      return await (
        await capabilityPackService
      ).reconcileProject(project.id, project.capabilityPacks ?? []);
    } catch (error) {
      aiLog.error('capability pack project reconciliation failed', {
        projectId: project.id,
        error: errorMessage(error),
      });
      const dependencies = (project.capabilityPacks ?? []).map((pin) => ({
        pin,
        status: 'missing' as const,
        detail: 'Capability Pack storage is unavailable.',
      }));
      return {
        dependencies,
        renderBlocked: dependencies.some(({ pin }) => pin.requiredFor === 'render'),
        editBlocked: dependencies.some(({ pin }) => pin.requiredFor === 'edit'),
      };
    }
  };

  ipcMain.handle(IpcChannels.ping, () => 'pong');
  ipcMain.handle(IpcChannels.licenseStatus, (): Promise<LicenseStatus> =>
    licenseService.getStatus(),
  );
  ipcMain.handle(IpcChannels.licenseActivate, (_event, req: unknown): Promise<LicenseStatus> =>
    licenseService.activate((req as LicenseActivateRequest)?.licenseKey ?? ''),
  );
  ipcMain.handle(IpcChannels.licenseDeactivate, (): Promise<LicenseStatus> =>
    licenseService.deactivate(),
  );
  ipcMain.handle(IpcChannels.sidecarStatus, () => sidecar.status);
  ipcMain.handle(IpcChannels.telemetryPreference, (): TelemetryPreferenceWire => telemetryState());
  ipcMain.handle(
    IpcChannels.setTelemetryPreference,
    (_event, enabled: unknown): TelemetryPreferenceWire => {
      // The renderer sends a checkbox, so anything but a boolean is a bug upstream, not a
      // request: fall back to off rather than storing a truthy string as "on".
      const next = enabled === true;
      telemetryPreference?.setEnabled(next);
      appTelemetry?.setEnabled(next);
      // Recorded on the way out, so the log itself shows when recording began. Turning it OFF
      // writes nothing: `LocalTelemetry` is already closed by the line above, which is the
      // behaviour the setting promises.
      appTelemetry?.recordEvent('telemetry_enabled');
      aiLog.action('telemetry preference changed', { enabled: next });
      return telemetryState();
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackStorage,
    async (): Promise<CapabilityPackStorageSnapshotWire> =>
      await (await capabilityPackService).storage(),
  );
  ipcMain.handle(
    IpcChannels.capabilityPackRelocate,
    async (): Promise<CapabilityPackRelocationResultWire> => {
      requireLicense();
      const pickerOptions: OpenDialogOptions = {
        title: 'Move Capability Pack Storage',
        buttonLabel: 'Move Here',
        properties: ['openDirectory', 'createDirectory'],
      };
      const selected =
        mainWindow === null
          ? await dialog.showOpenDialog(pickerOptions)
          : await dialog.showOpenDialog(mainWindow, pickerOptions);
      const destinationRoot = selected.filePaths[0];
      if (selected.canceled || destinationRoot === undefined) {
        return { ok: false, code: 'cancelled', error: 'Storage move cancelled.' };
      }
      try {
        const current = await capabilityPackService;
        const previousRoot = current.storageRoot;
        let replacement: CapabilityPackDesktopService | undefined;
        await current.relocateStorage(
          destinationRoot,
          async (prepared) => {
            replacement = await createCapabilityPackService(prepared.destinationRoot);
            await replacement.storage();
            await capabilityPackLocation.commit(prepared.destinationRoot, prepared.sourceRoot);
            capabilityPackService = Promise.resolve(replacement);
            await refreshVisualPackHandles(replacement);
            capabilityPackRuntimeEnvironment = await replacement.runtimeEnvironment();
            sidecar.stop();
            await sidecar.start();
          },
          (progress) => {
            if (mainWindow !== null && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(IpcChannels.capabilityPackRelocationProgress, progress);
            }
          },
        );
        if (replacement === undefined)
          throw new Error('Capability Pack storage authority did not switch.');
        return { ok: true, storage: await replacement.storage(), previousRoot };
      } catch (error) {
        aiLog.error('capability pack relocation failed', { error: errorMessage(error) });
        return { ok: false, code: 'relocation_failed', error: errorMessage(error) };
      }
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackPropose,
    async (_event, capabilityId: unknown): Promise<CapabilityPackProposalResultWire> => {
      requireLicense();
      return await (await capabilityPackService).propose(capabilityId);
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackCatalog,
    async (): Promise<CapabilityPackCatalogResultWire> => {
      requireLicense();
      return await (await capabilityPackService).listCatalog();
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackProposePack,
    async (_event, packId: unknown): Promise<CapabilityPackProposalResultWire> => {
      requireLicense();
      return await (await capabilityPackService).proposePack(packId);
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackProposeProjectDependency,
    async (
      _event,
      projectId: unknown,
      packId: unknown,
    ): Promise<CapabilityPackProposalResultWire> => {
      requireLicense();
      if (typeof projectId !== 'string' || typeof packId !== 'string') {
        return {
          ok: false,
          code: 'catalog_invalid',
          error: 'Project dependency request is invalid.',
        };
      }
      const active = await activeProject.current();
      if (active === null || active.projectId !== projectId) {
        return { ok: false, code: 'approval_required', error: 'The project is no longer active.' };
      }
      try {
        const project = await readProjectFile(active.path);
        const pin = project.capabilityPacks?.find((candidate) => candidate.id === packId);
        if (pin === undefined) {
          return {
            ok: false,
            code: 'dependency_missing',
            error: 'The project no longer pins this pack.',
          };
        }
        return await (await capabilityPackService).proposeProjectDependency(project.id, pin);
      } catch (error) {
        return { ok: false, code: 'dependency_missing', error: errorMessage(error) };
      }
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackProjectStatus,
    async (_event, projectId: unknown): Promise<CapabilityPackProjectResolutionWire> => {
      if (typeof projectId !== 'string') {
        throw new Error('Project dependency request is invalid.');
      }
      const active = await activeProject.current();
      if (active === null || active.projectId !== projectId) {
        throw new Error('The project is no longer active.');
      }
      const project = await readProjectFile(active.path);
      return await reconcileCapabilityPacks(project);
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackTrack,
    async (event, intent: unknown): Promise<TrackingRunResultWire> => {
      requireLicense();
      const active = await activeProject.current();
      if (active === null) {
        return { ok: false, code: 'no_project', error: 'No project is open.', retryable: false };
      }
      // Main re-reads the project from disk: the renderer's view of the asset
      // list and the revision is never the authority for what gets tracked.
      const project = await readProjectFile(active.path);
      const revision = project.timeline.revision ?? 0;
      const built = buildTrackingWorkerRequest(
        project,
        revision,
        intent,
        path.dirname(active.path),
      );
      if (built.status === 'rejected') {
        return { ok: false, code: built.code, error: built.detail, retryable: false };
      }
      const requestId = built.request.requestId;
      const controller = new AbortController();
      trackingRuns.set(requestId, controller);
      try {
        const outcome = await (await capabilityPackService).tracking().run(built.request, {
          projectRevision: revision,
          mediaRoot: built.mediaRoot,
          signal: controller.signal,
          onProgress: (progress: CapabilityPackWorkerProgress) => {
            if (event.sender.isDestroyed()) return;
            event.sender.send(IpcChannels.capabilityPackTrackProgress, {
              requestId,
              phase: progress.phase,
              completed: progress.completed,
              total: progress.total,
            } satisfies TrackingProgressWire);
          },
        });
        if (outcome.status === 'pack_missing') {
          return { ok: false, code: 'pack_missing', proposal: outcome.proposal };
        }
        if (outcome.status === 'failed') {
          return {
            ok: false,
            code: outcome.code,
            error: outcome.detail,
            retryable: outcome.retryable,
          };
        }
        const result = outcome.result;
        // The measurement payload mirrors the requested capability: tracking
        // samples steer masks, detections are evidence, mask runs feed the
        // silhouette-follow conversion host-side.
        if ('samples' in result) {
          return {
            ok: true,
            kind: 'tracking',
            samples: result.samples,
            engine: `${outcome.identity.id}@${outcome.identity.version}`,
            backend: result.backend,
            projectRevision: revision,
          };
        }
        if ('detections' in result) {
          return {
            ok: true,
            kind: 'detect',
            detections: result.detections,
            engine: `${outcome.identity.id}@${outcome.identity.version}`,
            backend: result.backend,
            projectRevision: revision,
          };
        }
        if ('masks' in result) {
          // The Inspector's "Follow silhouette" steers a box mask, so the
          // bitmaps become per-frame silhouette bounds here — the same
          // conversion the agent executor uses — and travel as a track.
          const samples = silhouetteMasksToTrackSamples(result.masks);
          if (samples.length === 0) {
            return {
              ok: false,
              code: 'worker_failed',
              error: 'Segmentation found no subject inside the mask on any frame.',
              retryable: false,
            };
          }
          return {
            ok: true,
            kind: 'tracking',
            samples,
            engine: `${outcome.identity.id}@${outcome.identity.version}`,
            backend: result.backend,
            projectRevision: revision,
          };
        }
        return {
          ok: false,
          code: 'worker_failed',
          error: 'The worker returned a result that matches none of its capabilities.',
          retryable: false,
        };
      } finally {
        trackingRuns.delete(requestId);
      }
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackTrackMask,
    async (event, raw: unknown): Promise<MaskTrackResultWire> => {
      requireLicense();
      const active = await activeProject.current();
      if (active === null) {
        return { ok: false, code: 'no_project', error: 'No project is open.', retryable: false };
      }
      const parsed = MaskTrackIntentSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          ok: false,
          code: 'invalid_request',
          error: 'This tracking request is malformed.',
          retryable: false,
        };
      }
      const intent = parsed.data as MaskTrackIntent;
      // Main re-reads the project from disk: the renderer's view of the mask, the asset and the
      // revision is never the authority for what gets tracked. (The agent's `track_mask` runs
      // the same job against its run's working project — see `mask-track-service.ts`.)
      const project = await readProjectFile(active.path);
      const controller = new AbortController();
      trackingRuns.set(intent.requestId, controller);
      try {
        return await runMaskTrackJob({
          project,
          projectDir: path.dirname(active.path),
          intent,
          tracking: async () => (await capabilityPackService).tracking(),
          signal: controller.signal,
          onProgress: (progress) => {
            if (event.sender.isDestroyed()) return;
            event.sender.send(IpcChannels.capabilityPackTrackProgress, {
              requestId: intent.requestId,
              ...progress,
            } satisfies TrackingProgressWire);
          },
        });
      } finally {
        trackingRuns.delete(intent.requestId);
      }
    },
  );
  ipcMain.on(IpcChannels.capabilityPackCancelTrack, (_event, requestId: unknown) => {
    if (typeof requestId !== 'string') return;
    trackingRuns.get(requestId)?.abort();
  });
  // Background removal + generic pack status (plan/background-removal-ai/03, BR4.4, BR4.6).
  // One GPU inference job at a time, priorities, pause while exporting, resume after a restart
  // and a quit prompt (plan/background-removal-ai/03 "Job scheduler", BR4.9).
  const packJobScheduler = new CapabilityPackJobScheduler({
    journal: new FileJobJournal(path.join(app.getPath('userData'), 'capability-pack-jobs.json')),
    onChange: (jobs) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IpcChannels.capabilityPackJobsChanged, jobs);
      }
    },
  });
  app.on(
    'before-quit',
    createQuitGuard({
      hasActiveJobs: () => packJobScheduler.hasActiveJobs(),
      confirmQuit: async () => {
        const options = {
          type: 'warning' as const,
          message: QUIT_PROMPT.message,
          detail: QUIT_PROMPT.detail,
          buttons: [...QUIT_PROMPT.buttons],
          defaultId: 0,
          cancelId: 0,
        };
        const answer =
          mainWindow === null
            ? await dialog.showMessageBox(options)
            : await dialog.showMessageBox(mainWindow, options);
        return answer.response === 1;
      },
      quit: () => app.quit(),
    }),
  );
  const matteIpcDependencies = {
    ipcMain,
    requireLicense,
    scheduler: packJobScheduler,
    // The crash-recovery snapshot can restore a project, so Clean must keep what it references.
    referenceFiles: [path.join(app.getPath('userData'), 'recovery-snapshot.json')],
    capabilityStatus: async (capability: string) =>
      (await capabilityPackService).capabilityStatus(capability),
    matte: async () => (await capabilityPackService).matte(),
    activeProjectPath: async () => (await activeProject.current())?.path ?? null,
    readProject: (projectPath: string) => readProjectFile(projectPath),
    // Hover highlight (BR6.11): the pack's warm worker, only while no job or export holds the slot.
    segmentFrame: async () =>
      (await capabilityPackService).segmentFrame(() => packJobScheduler.slotFree()),
    projectStamp: async (projectPath: string) => {
      const info = await stat(projectPath);
      return `${String(info.size)}:${String(info.mtimeMs)}`;
    },
  };
  // The warm model is gigabytes: end it with the app, never leave it running.
  app.on('will-quit', () => {
    void capabilityPackService
      .then((service) => service.segmentFrame(() => false).close())
      .catch(() => undefined);
  });
  registerMatteIpc(matteIpcDependencies);
  registerMatteStorageIpc(matteIpcDependencies);
  // Opt-in diagnostic bundle: written only where the editor chooses, never uploaded.
  ipcMain.handle(IpcChannels.capabilityPackExportDiagnostics, async () => {
    const options: SaveDialogOptions = {
      title: 'Export diagnostic bundle',
      defaultPath: `framepilot-pack-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    };
    const picked =
      mainWindow === null
        ? await dialog.showSaveDialog(options)
        : await dialog.showSaveDialog(mainWindow, options);
    if (picked.canceled || picked.filePath === undefined) {
      return { ok: false as const, code: 'cancelled' as const, error: 'Export cancelled.' };
    }
    try {
      const storage = await (await capabilityPackService).storage().catch(() => undefined);
      const bundle = buildDiagnosticBundle({
        generatedAt: new Date().toISOString(),
        appVersion: app.getVersion(),
        platform: {
          os: process.platform,
          arch: process.arch,
          totalMemoryBytes: totalmem(),
          cpuCount: cpus().length,
        },
        ...(storage === undefined ? {} : { storage }),
        jobs: packJobScheduler.snapshot(),
        reports: matteReportLog.list(),
      });
      await writeDiagnosticBundle(picked.filePath, bundle);
      aiLog.action('pack diagnostics exported', { reports: matteReportLog.list().length });
      return { ok: true as const };
    } catch (error) {
      aiLog.error('pack diagnostics export failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return {
        ok: false as const,
        code: 'write_failed' as const,
        error: 'The diagnostic bundle could not be written there.',
      };
    }
  });
  registerJobIpc({
    ipcMain,
    scheduler: packJobScheduler,
    cancelMatte: (jobId) =>
      void matteIpcDependencies.matte().then((service) => service.cancel(jobId)),
  });
  // Journaled jobs load dormant at startup and resume only when the editor opens their project
  // (BR4.12 L6); each re-checks the licence when it actually runs. A job whose matte already
  // committed completes as a cache hit.
  void packJobScheduler.loadDormant();
  const resumeJobsForProject = (openedPath: string): void => {
    void capabilityPackService
      .then(() =>
        resumeMatteJobs({ ...matteIpcDependencies, scheduler: packJobScheduler }, openedPath),
      )
      .catch((error: unknown) =>
        // Error name only: restore reads project files, and their messages carry paths (BR4.12 L1).
        aiLog.error('pack job restore failed', {
          error: error instanceof Error ? error.name : 'unknown',
        }),
      );
  };
  // Relink or replace an asset's file, then re-check its mattes (BR4.14).
  registerRelinkIpc({
    ipcMain,
    requireLicense,
    activeProjectPath: matteIpcDependencies.activeProjectPath,
    readProject: matteIpcDependencies.readProject,
    inspector: async () => matteMediaInspector,
    chooseFile: async (assetName) => {
      const options: OpenDialogOptions = {
        title: `Relink "${assetName}"`,
        buttonLabel: 'Relink',
        properties: ['openFile'],
      };
      const picked =
        mainWindow === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(mainWindow, options);
      return picked.canceled ? undefined : picked.filePaths[0];
    },
    placeChosenFile: async (projectId, file) => {
      const root = await realpath(await ensureProjectsDir());
      const placed = await linkMediaFile(root, projectId, file, mediaLinkIO);
      return path.join(root, placed.path);
    },
  });
  ipcMain.handle(
    IpcChannels.capabilityPackInstall,
    async (_event, approval: unknown): Promise<CapabilityPackInstallStartResultWire> => {
      requireLicense();
      return (await capabilityPackService).startInstall(approval);
    },
  );
  ipcMain.on(IpcChannels.capabilityPackCancel, (_event, operationId: unknown) => {
    void capabilityPackService.then((service) => service.cancel(operationId));
  });
  ipcMain.handle(
    IpcChannels.capabilityPackPlanEviction,
    async (_event, requestedBytes: unknown): Promise<CapabilityPackEvictionPlanResultWire> => {
      requireLicense();
      return await (await capabilityPackService).planEviction(requestedBytes);
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackPlanRemoval,
    async (_event, identityKey: unknown): Promise<CapabilityPackEvictionPlanResultWire> => {
      requireLicense();
      return await (await capabilityPackService).planPackRemoval(identityKey);
    },
  );
  ipcMain.handle(
    IpcChannels.capabilityPackExecuteEviction,
    async (_event, approval: unknown): Promise<CapabilityPackActionResultWire> => {
      requireLicense();
      return await (await capabilityPackService).executeEviction(approval);
    },
  );
  // Music sourcing. Every argument is renderer-supplied and therefore untrusted:
  // narrowed here, then acted on by `remoteId` against tracks THIS process
  // fetched. The renderer cannot name a URL for main to go and get.
  ipcMain.handle(
    IpcChannels.musicSearch,
    async (_event, query: unknown, limit: unknown): Promise<MusicSearchResult> => {
      requireLicense();
      if (typeof query !== 'string') {
        return { ok: false, error: 'provider_unavailable', detail: 'invalid query' };
      }
      return await musicService.search(
        query,
        typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined,
      );
    },
  );
  ipcMain.handle(
    IpcChannels.musicPreview,
    async (_event, remoteId: unknown): Promise<MusicPreviewResult> => {
      requireLicense();
      if (typeof remoteId !== 'string') {
        return { ok: false, error: 'provider_unavailable', detail: 'invalid track id' };
      }
      return await musicService.preview(remoteId);
    },
  );
  ipcMain.handle(
    IpcChannels.musicDownload,
    async (_event, request: unknown): Promise<MusicDownloadResult> => {
      requireLicense();
      const req = request as MusicDownloadRequest | null;
      if (
        typeof req?.projectId !== 'string' ||
        typeof req.remoteId !== 'string' ||
        typeof req.operationId !== 'string'
      ) {
        return { ok: false, error: 'download_failed', detail: 'invalid download request' };
      }
      return await musicService.download(req);
    },
  );
  ipcMain.on(IpcChannels.musicDownloadCancel, (_event, operationId: unknown) => {
    if (typeof operationId !== 'string') return;
    musicService.cancelDownload(operationId);
  });

  // Stock sourcing. Every argument is renderer-supplied and therefore untrusted:
  // narrowed here, then acted on by `remoteId` against items THIS process
  // fetched. The renderer cannot name a URL for main to go and get.
  ipcMain.handle(
    IpcChannels.stockSearch,
    async (_event, request: unknown): Promise<StockSearchResult> => {
      requireLicense();
      const req = request as StockSearchRequest | null;
      if (typeof req?.text !== 'string' || !isStockKind(req.kind)) {
        return { ok: false, error: 'provider_unavailable', detail: 'invalid search request' };
      }
      return await stockService.search({
        text: req.text,
        kind: req.kind,
        ...(typeof req.page === 'number' && Number.isFinite(req.page) ? { page: req.page } : {}),
        ...(typeof req.limit === 'number' && Number.isFinite(req.limit)
          ? { limit: req.limit }
          : {}),
        ...(req.orientation === 'landscape' ||
        req.orientation === 'portrait' ||
        req.orientation === 'square'
          ? { orientation: req.orientation }
          : {}),
      });
    },
  );
  ipcMain.handle(
    IpcChannels.stockThumbnail,
    async (_event, remoteId: unknown): Promise<StockBytesResult> => {
      requireLicense();
      if (typeof remoteId !== 'string') {
        return { ok: false, error: 'provider_unavailable', detail: 'invalid item id' };
      }
      return await stockService.thumbnail(remoteId);
    },
  );
  ipcMain.handle(
    IpcChannels.stockPreview,
    async (_event, remoteId: unknown): Promise<StockBytesResult> => {
      requireLicense();
      if (typeof remoteId !== 'string') {
        return { ok: false, error: 'provider_unavailable', detail: 'invalid item id' };
      }
      return await stockService.preview(remoteId);
    },
  );
  ipcMain.handle(
    IpcChannels.stockDownload,
    async (_event, request: unknown): Promise<StockDownloadResult> => {
      requireLicense();
      const req = request as StockDownloadRequest | null;
      if (
        typeof req?.projectId !== 'string' ||
        typeof req.remoteId !== 'string' ||
        typeof req.operationId !== 'string' ||
        (req.kind !== undefined && !isStockKind(req.kind))
      ) {
        return { ok: false, error: 'download_failed', detail: 'invalid download request' };
      }
      return await downloadStockAsset(req);
    },
  );
  ipcMain.on(IpcChannels.stockDownloadCancel, (_event, operationId: unknown) => {
    if (typeof operationId !== 'string') return;
    stockService.cancelDownload(operationId);
  });
  ipcMain.handle(
    IpcChannels.elementsMaterialize,
    async (_event, request: unknown): Promise<ElementMaterializeResult> => {
      requireLicense();
      // Two strings, and a project id no longer than the cap before it reaches a path.
      const parsed = materializeRequest(request);
      if (!parsed.ok) return parsed;
      return await elementsLibrary.materialize(parsed.request);
    },
  );
  ipcMain.handle(
    IpcChannels.elementsThumbnail,
    async (_event, request: unknown): Promise<ElementThumbnailResult> => {
      requireLicense();
      // Ids only, strings only, one request's worth: the library skips anything that is not a
      // packaged id.
      const ids = thumbnailRequestIds(request);
      if (ids === null) return { ok: false, error: 'unknown_element' };
      return await elementsLibrary.thumbnails(ids);
    },
  );
  ipcMain.handle(IpcChannels.stockQuota, async (): Promise<StockQuotaSnapshot> => {
    requireLicense();
    // Reads the last observation. Never triggers a provider request — a Settings
    // panel that spent quota to display quota would be its own worst enemy.
    return stockQuota.snapshot();
  });

  ipcMain.handle(IpcChannels.projectRecent, () => recentFiles.list());

  // The home screen's project list: recents first, then every other project in the folder,
  // each with its frame and a cached poster. Sandboxed to the projects root; the only write
  // is the poster cache under `.framepilot-derived/home-posters`. It resolves the folder
  // WITHOUT creating it (`ensureProjectsDir` would mkdir), so a missing folder lists nothing.
  // One IO per root, kept across requests, so two listings never make the same poster twice.
  let projectListIO: { readonly root: string; readonly io: ProjectListIO } | null = null;
  ipcMain.handle(IpcChannels.projectList, (_event, request: unknown) => {
    const root = resolveProjectsDir(process.env, app.getPath('documents'));
    if (projectListIO?.root !== root) {
      projectListIO = { root, io: createProjectListIO(root, makeHomePoster) };
    }
    return serveProjectList(request, projectListIO.io, () => recentFiles.list());
  });

  ipcMain.handle(
    IpcChannels.projectOpen,
    async (_event, projectPath: unknown): Promise<ProjectOpenResult> => {
      // Sandbox the renderer-supplied path to the projects folder (audit 1.1).
      const guard = sandboxProjectPath(await ensureProjectsDir(), projectPath);
      if (!guard.ok) return guard;
      try {
        const project = await readProjectFile(guard.path);
        // A sticker file that went missing comes back from the library before anything reads it.
        await healElements(project);
        await recentFiles.add({ path: guard.path, name: project.name, openedAt: Date.now() });
        // Publish the open project so the MCP server edits this same file.
        await activeProject.record({
          path: guard.path,
          projectId: project.id,
          updatedAt: Date.now(),
        });
        // Follow this file for external (e.g. MCP-agent) edits, pushing them live.
        await projectWatcher.watch(guard.path);
        // Warm the brain in the background so the first AI request isn't cold (B5.6).
        warmSessionAnalysis(project.id, guard.path);
        const { revision } = projectCommands.observe(project);
        const capabilityPacks = await reconcileCapabilityPacks(project);
        const mattes = await validateOpenedMattes(guard.path, project);
        resumeJobsForProject(guard.path);
        return { ok: true, path: guard.path, project, revision, capabilityPacks, mattes };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  // Native file picker — the user explicitly picks the file, so no sandbox
  // restriction applies (the main process owns the dialog, not the renderer).
  ipcMain.handle(IpcChannels.projectOpenDialog, async (_event): Promise<ProjectOpenResult> => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Open Project',
      // Electron 43+ opens a dialog in Downloads unless told otherwise (the OS no longer
      // remembers the last folder), and projects live in the projects folder.
      defaultPath: await ensureProjectsDir(),
      filters: [{ name: 'FramePilot Project', extensions: ['fp.json', 'json'] }],
      properties: ['openFile'],
    });
    if (canceled || filePaths.length === 0) {
      return { ok: false, error: 'cancelled' };
    }
    const selectedPath = filePaths[0]!;
    try {
      const project = await readProjectFile(selectedPath);
      await healElements(project);
      await recentFiles.add({ path: selectedPath, name: project.name, openedAt: Date.now() });
      // A file picked from outside the projects folder is still recorded; the
      // MCP server sandbox-rejects it safely if it later tries to open it.
      await activeProject.record({
        path: selectedPath,
        projectId: project.id,
        updatedAt: Date.now(),
      });
      // A file picked from outside the projects folder is watched all the same;
      // the MCP server's sandbox is the only thing that gates *its* edits.
      await projectWatcher.watch(selectedPath);
      // Warm the brain in the background so the first AI request isn't cold (B5.6).
      warmSessionAnalysis(project.id, selectedPath);
      const { revision } = projectCommands.observe(project);
      const capabilityPacks = await reconcileCapabilityPacks(project);
      const mattes = await validateOpenedMattes(selectedPath, project);
      resumeJobsForProject(selectedPath);
      return { ok: true, path: selectedPath, project, revision, capabilityPacks, mattes };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle(
    IpcChannels.projectSave,
    async (
      _event,
      projectPath: unknown,
      payload: unknown,
      expectedRevision: unknown,
    ): Promise<ProjectSaveResult> => {
      const guard = sandboxProjectPath(await ensureProjectsDir(), projectPath);
      if (!guard.ok) return guard;
      try {
        // Validate before persisting — never write an unvalidated document
        // (AGENTS.md invariant 3). `parseProject` throws on a bad shape.
        const project = parseProject(payload);
        const expected =
          typeof expectedRevision === 'number' &&
          Number.isSafeInteger(expectedRevision) &&
          expectedRevision >= 0
            ? expectedRevision
            : undefined;
        if (expectedRevision !== undefined && expected === undefined) {
          return { ok: false, error: 'Expected project revision must be a safe integer.' };
        }
        const committed = await projectCommands.write(project, expected, async () => {
          // Declare our own write *before* it lands so the watcher recognises the
          // resulting fs event as a self-write and does not echo it to the renderer.
          projectWatcher.markSelfWrite(guard.path, project);
          await writeProjectFile(guard.path, project);
          await projectWatcher.watch(guard.path);
          // The freshly-saved, validated project becomes the recovery point.
          await recovery.snapshot({ path: guard.path, project, savedAt: Date.now() });
          // …and the active project the MCP server targets.
          await activeProject.record({
            path: guard.path,
            projectId: project.id,
            updatedAt: Date.now(),
          });
        });
        if (!committed.ok) {
          return {
            ok: false,
            error: `Project changed at revision ${committed.currentRevision}; expected ${committed.expectedRevision}.`,
            code: committed.code,
            expectedRevision: committed.expectedRevision,
            currentRevision: committed.currentRevision,
          };
        }
        indexProjectBrain(project.id, guard.path);
        // Keep the launch screen's recents label in step with a renamed project.
        // Skipped when this project is already the most recent entry under the
        // same name, so a routine autosave does not rewrite the recents file.
        const [mostRecent] = await recentFiles.list();
        if (mostRecent?.path !== guard.path || mostRecent.name !== project.name) {
          await recentFiles.add({ path: guard.path, name: project.name, openedAt: Date.now() });
        }
        await reconcileCapabilityPacks(project);
        return { ok: true, path: guard.path, revision: committed.revision };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  // Autosave a path-less project: derive a stable file name from the project id
  // and write it under the (sandboxed) default projects folder, so the user
  // never has to pick a location before the first save.
  ipcMain.handle(
    IpcChannels.projectSaveDefault,
    async (_event, payload: unknown, expectedRevision: unknown): Promise<ProjectSaveResult> => {
      try {
        const project = parseProject(payload);
        const dir = await ensureProjectsDir();
        const target = defaultProjectPath(dir, project.id);
        const expected =
          typeof expectedRevision === 'number' &&
          Number.isSafeInteger(expectedRevision) &&
          expectedRevision >= 0
            ? expectedRevision
            : undefined;
        if (expectedRevision !== undefined && expected === undefined) {
          return { ok: false, error: 'Expected project revision must be a safe integer.' };
        }
        const committed = await projectCommands.write(project, expected, async () => {
          projectWatcher.markSelfWrite(target, project);
          await writeProjectFile(target, project);
          await projectWatcher.watch(target);
          await recovery.snapshot({ path: target, project, savedAt: Date.now() });
          await recentFiles.add({ path: target, name: project.name, openedAt: Date.now() });
          await activeProject.record({
            path: target,
            projectId: project.id,
            updatedAt: Date.now(),
          });
        });
        if (!committed.ok) {
          return {
            ok: false,
            error: `Project changed at revision ${committed.currentRevision}; expected ${committed.expectedRevision}.`,
            code: committed.code,
            expectedRevision: committed.expectedRevision,
            currentRevision: committed.currentRevision,
          };
        }
        indexProjectBrain(project.id, target);
        await reconcileCapabilityPacks(project);
        return { ok: true, path: target, revision: committed.revision };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  ipcMain.handle(
    IpcChannels.projectCommitPatch,
    async (_event, payload: unknown): Promise<ProjectPatchCommitResult> => {
      try {
        const request = parsePatchCommitRequest(payload);
        const active = await activeProject.current();
        if (!active || active.projectId !== request.projectId) {
          return {
            ok: false,
            error: 'The requested project is not the active authoritative project.',
            code: 'project_not_open',
            conflictKind: 'authority_required',
          };
        }
        if (request.runId !== undefined) {
          const run = await runGatewayCoordinator.snapshot(request.runId);
          if (run === null || run.projectId !== request.projectId) {
            return {
              ok: false,
              error: 'The patch run is not authoritative for this project.',
              code: 'project_not_open',
              conflictKind: 'authority_required',
            };
          }
        }
        // `committed.project` may be a transport-compaction envelope rather than a
        // full Project (project-command-service.ts strips it to save IPC payload
        // size on same-revision commits), so capture the real committed Project
        // from the write callback for anything that needs to parse it below.
        let committedProject: Project | undefined;
        const committed = await projectCommands.commitPatch(
          request.projectId,
          request.expectedRevision,
          request.patch,
          async (project) => {
            committedProject = project;
            projectWatcher.markSelfWrite(active.path, project);
            await writeProjectFile(active.path, project);
            await projectWatcher.watch(active.path);
            await recovery.snapshot({ path: active.path, project, savedAt: Date.now() });
            await activeProject.record({
              path: active.path,
              projectId: project.id,
              updatedAt: Date.now(),
            });
          },
          request.runId,
        );
        if (!committed.ok) {
          if (request.runId !== undefined && committed.code === 'revision_conflict') {
            await runGatewayCoordinator.recordPatchLifecycle({
              runId: request.runId,
              projectId: request.projectId,
              patchId: request.patch.patchId,
              state: 'stale',
              ...(committed.currentRevision === undefined
                ? {}
                : { projectRevision: committed.currentRevision }),
              reason: 'The authoritative project changed and the patch overlaps newer edits.',
            });
          }
          const problem = committed.issues
            ?.filter((issue) => issue.severity === 'error')
            .map((issue) => issue.message)
            .join('; ');
          return {
            ok: false,
            error:
              problem ??
              (committed.code === 'revision_conflict'
                ? 'The project changed and this patch no longer applies cleanly.'
                : 'The patch could not be committed.'),
            code: committed.code,
            ...(committed.conflictKind === undefined
              ? {}
              : { conflictKind: committed.conflictKind }),
            ...(committed.currentRevision === undefined
              ? {}
              : { currentRevision: committed.currentRevision }),
            ...(committed.issues === undefined ? {} : { issues: committed.issues }),
          };
        }
        if (request.runId !== undefined) {
          await runGatewayCoordinator.recordPatchLifecycle({
            runId: request.runId,
            projectId: request.projectId,
            patchId: request.patch.patchId,
            state: committed.rebased ? 'rebased' : 'committed',
            projectRevision: committed.revision,
          });
        }
        indexProjectBrain(committed.project.id, active.path);
        // `committedProject` is set whenever the write callback ran (a fresh, non-
        // rebased, non-replayed commit) — that's the only case where `committed.project`
        // is the transport envelope instead of a full Project.
        await reconcileCapabilityPacks(
          parseProject(committedProject ?? (committed.project as Project)),
        );
        return {
          ok: true,
          project: committed.project,
          revision: committed.revision,
          rebased: committed.rebased,
          ...(committed.conflictKind === undefined ? {} : { conflictKind: committed.conflictKind }),
        };
      } catch (error) {
        return { ok: false, error: errorMessage(error), code: 'invalid_patch' };
      }
    },
  );

  ipcMain.handle(IpcChannels.projectsDir, () => ensureProjectsDir());

  // Reveal a saved file (or the projects folder when no path yet) in Finder/
  // Explorer. `showItemInFolder` selects the file; `openPath` opens the folder.
  ipcMain.handle(
    IpcChannels.projectReveal,
    async (_event, target: unknown): Promise<RevealResult> => {
      try {
        if (typeof target === 'string' && target.trim() !== '') {
          // Only reveal paths inside the projects folder (audit 1.1).
          const guard = sandboxProjectPath(await ensureProjectsDir(), target);
          if (!guard.ok) return guard;
          shell.showItemInFolder(guard.path);
        } else {
          const error = await shell.openPath(await ensureProjectsDir());
          if (error) {
            return { ok: false, error };
          }
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  // Export: the renderer hands us a saved project path; we delegate the actual
  // MoviePy/FFmpeg render to the Python sidecar and report the validated output.
  ipcMain.handle(IpcChannels.renderExport, async (_event, req: unknown): Promise<ExportResult> => {
    try {
      requireLicense();
      const request = req as ExportRequest;
      // The sidecar renders the project from disk — sandbox the path first (audit 1.1).
      const guard = sandboxProjectPath(await ensureProjectsDir(), request?.projectPath);
      if (!guard.ok) return guard;
      return await exportViaSidecar(
        engineBaseUrl,
        { ...request, projectPath: guard.path },
        electronFetch,
      );
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  // Async full export (H1.3b): the sidecar's `/render` is itself async (submit
  // + poll, H1.3a) — the hub mints a requestId, submits/polls in the
  // background, and pushes live status to the renderer instead of the handler
  // blocking on the whole render. Sandbox/license failures are reported over
  // the same progress channel (under a freshly minted id) so the renderer only
  // needs one code path to learn how its export finished.
  const exportHub = new ExportHub({
    progressChannel: IpcChannels.renderExportProgress,
    baseUrl: () => engineBaseUrl,
    fetchFn: electronFetch,
    // Pack inference pauses at its next window while any export runs (BR4.9).
    onActiveCountChange: (active) =>
      active > 0 ? packJobScheduler.beginExport() : packJobScheduler.endExport(),
  });
  ipcMain.handle(IpcChannels.renderExportStart, async (event, req: unknown): Promise<string> => {
    const requestId = exportHub.mintId();
    try {
      requireLicense();
      const request = req as ExportRequest;
      const guard = sandboxProjectPath(await ensureProjectsDir(), request?.projectPath);
      if (!guard.ok) {
        exportHub.reportImmediateFailure(event.sender, requestId, guard);
        return requestId;
      }
      return exportHub.start(event.sender, { ...request, projectPath: guard.path }, requestId);
    } catch (error) {
      exportHub.reportImmediateFailure(event.sender, requestId, {
        ok: false,
        error: errorMessage(error),
      });
      return requestId;
    }
  });
  ipcMain.on(IpcChannels.renderExportCancel, (event, requestId: unknown) =>
    exportHub.cancel(event.sender, requestId),
  );
  app.on('before-quit', () => exportHub.abortAll());

  // Save As: copy an already-exported render (sandboxed under exports/) to a
  // user-chosen location. A native dialog picks the destination — the render
  // engine itself never writes outside the projects sandbox (ipc/sandbox.ts).
  ipcMain.handle(
    IpcChannels.exportSaveAs,
    async (_event, req: unknown): Promise<ExportSaveAsResult> => {
      const { sourcePath, suggestedName } = (req ?? {}) as Partial<ExportSaveAsRequest>;
      const defaultPath = suggestedName
        ? path.join(app.getPath('downloads'), suggestedName)
        : undefined;
      return saveExportAs(
        await ensureProjectsDir(),
        sourcePath,
        defaultPath,
        (options) => dialog.showSaveDialog(options),
        copyFile,
      );
    },
  );

  // Import: copy renderer-supplied media bytes into the per-project media folder
  // so the render engine and the fp-media:// preview both resolve the same disk
  // file. The project id and file name are untrusted — the helper sanitises them
  // and re-checks containment against the projects root (audit 1.1).
  ipcMain.handle(
    IpcChannels.mediaImport,
    async (_event, req: unknown): Promise<MediaImportResult> => {
      try {
        const { projectId, fileName, data } = req as MediaImportRequest;
        const projectsRoot = await ensureProjectsDir();
        const path = await importMediaFile(projectsRoot, projectId, fileName, new Uint8Array(data));
        return { ok: true, path };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  // Derive engine media (waveform peaks + thumbnails) for an already-on-disk
  // media file via the sidecar, so the timeline draws real waveforms/filmstrip
  // frames. The renderer-supplied path is untrusted — sandbox it under the
  // projects root before the sidecar is hit (audit 1.1; the engine sandboxes too,
  // defense in depth). A sidecar/engine failure is reported as `{ ok: false }`
  // and is non-fatal upstream (the import still succeeds, without media).
  ipcMain.handle(
    IpcChannels.mediaImportAsset,
    async (_event, req: unknown): Promise<ImportAssetResult> => {
      try {
        const request = req as ImportAssetRequest;
        const guard = sandboxMediaPath(await ensureProjectsDir(), request?.inputPath);
        if (!guard.ok) return guard;
        // One bounded step; the renderer asks again while `pending`, which is also how the
        // engine learns the clip is still wanted.
        const derived = await pollAssetViaSidecar(
          engineBaseUrl,
          { ...request, inputPath: guard.path },
          electronFetch,
        );
        // The human import path's one enrolment hook (ADR 0175 / VU1.5). It is here, and
        // not in the renderer where it used to be, because this is where an acquired file
        // becomes a KNOWN asset: the call above is the only writer of the brain row the
        // shot ledger reads, so enrolling anywhere else can only ask the engine about an
        // asset it has never heard of.
        //
        // The conditions live in `enrolmentTargetFor` beside the enroller, where they can
        // be tested; there is nothing else in this handler worth a test.
        const target = enrolmentTargetFor(request, derived);
        if (target) enrolAcquiredAsset(target.projectId, target.assetId);
        return derived;
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  // Media linked in place (ADR 0201): import by reference, offline status, relink.
  registerMediaLinkIpc({
    ipcMain,
    io: mediaLinkIO,
    projectsRoot: ensureProjectsDir,
    activeProjectPath: async () => (await activeProject.current())?.path ?? null,
    chooseFile: async (title, defaultPath) => {
      const options: OpenDialogOptions = {
        title,
        buttonLabel: 'Relink',
        properties: ['openFile'],
        ...(defaultPath === undefined ? {} : { defaultPath }),
      };
      const picked =
        mainWindow === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(mainWindow, options);
      return picked.canceled ? undefined : picked.filePaths[0];
    },
    probeDuration: (absolutePath) =>
      inspectMediaDurationViaSidecar(engineBaseUrl, absolutePath, electronFetch),
  });

  // Reference analysis (plan/system-mission Phase 3) is host-owned for the same reasons
  // as transcription: the renderer names a file it just imported, main proves the path
  // sits inside the projects root, the sidecar measures it, and the renderer gets back a
  // typed profile it cannot have forged. Declared in the contract since Phase 3 but only
  // wired here once `main-channel-registration.test.ts` showed nothing served it.
  // Program monitor text (PX2.3): text, style params and a frame size only, no paths; the
  // client validates and bounds the request before the sidecar sees it.
  ipcMain.handle(IpcChannels.previewTextRaster, (_event, req: unknown) =>
    previewTextRasterViaSidecar(engineBaseUrl, req, electronFetch),
  );

  ipcMain.handle(
    IpcChannels.referencesAnalyze,
    async (_event, req: unknown): Promise<AnalyzeReferenceResult> => {
      try {
        // Not `requireLicense()`. That throws into the same `catch` a failed measurement
        // lands in, so the tile reported a licensing refusal as a failed ANALYSIS and
        // offered a Re-analyze button that could only fail again. The guard is unchanged
        // — an unlicensed build still runs nothing — but the refusal now says what it is,
        // and `reason` lets the renderer stop offering a retry that cannot work.
        if (!licenseService.isLicensedCached()) {
          return {
            ok: false,
            reason: 'unlicensed',
            error: 'Activate FramePilot to analyze references. The file was not measured.',
          };
        }
        const request = (req ?? {}) as Partial<AnalyzeReferenceRequest>;
        if (typeof request.inputPath !== 'string' || request.inputPath.trim() === '') {
          return { ok: false, error: 'Choose a video or image file to use as a reference.' };
        }
        if (request.kind !== 'video' && request.kind !== 'image') {
          return { ok: false, error: 'Only video and image references are analyzed.' };
        }
        if (typeof request.id !== 'string' || typeof request.fileName !== 'string') {
          return { ok: false, error: 'Invalid reference request.' };
        }
        const role = ReferenceProfileSchema.shape.role.safeParse(request.role);
        if (!role.success) return { ok: false, error: 'Invalid reference role.' };
        const projectsRoot = await ensureProjectsDir();
        const inputPath = resolveWithin(projectsRoot, request.inputPath);
        const analyze = createReferenceAnalyzer({ baseUrl: engineBaseUrl, fetchFn: electronFetch });
        const result = await analyze({
          id: request.id,
          inputPath,
          fileName: request.fileName,
          kind: request.kind,
          role: role.data,
          ...(request.refresh ? { refresh: true } : {}),
        });
        return {
          ok: true,
          profile: result.profile as unknown as AiStreamReferenceProfile,
          cached: result.cached,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        aiLog.warn('references:analyze failed', { error: message });
        return { ok: false, error: message };
      }
    },
  );

  // Transcription is host-owned: validate the provider and project/asset ids,
  // sandbox every on-disk path, keep hosted credentials in main, and never
  // report an empty provider response as a successful transcript.
  ipcMain.handle(
    IpcChannels.transcribe,
    async (_event, req: unknown): Promise<TranscriptionResult> => {
      try {
        requireLicense();
        const request = (req ?? {}) as Partial<TranscriptionRequest>;
        if (!request.provider || !isAsrProviderName(request.provider)) {
          return { ok: false, error: 'Unknown speech-to-text provider.' };
        }
        if (typeof request.assetId !== 'string' || request.assetId.trim() === '') {
          return { ok: false, error: 'Choose a media asset to transcribe.' };
        }

        const projectsRoot = await ensureProjectsDir();
        const projectGuard = sandboxProjectPath(projectsRoot, request.projectPath);
        if (!projectGuard.ok) return projectGuard;
        const project = await readProjectFile(projectGuard.path);
        const asset = project.assets.find((candidate) => candidate.id === request.assetId);
        if (!asset) {
          return { ok: false, error: `Asset "${request.assetId}" was not found in the project.` };
        }
        if (asset.kind !== 'audio' && asset.kind !== 'video') {
          return { ok: false, error: 'Only audio and video assets can be transcribed.' };
        }

        const result =
          request.provider === 'twelvelabs'
            ? await transcribeTwelveLabs(project, projectGuard.path, asset.id)
            : await (async (): Promise<AsrResult> => {
                const apiKey = aiConfig.resolveAsrApiKey();
                const asrModel = aiConfig.resolveAsrModel();
                const provider = createAsrProvider(
                  request.provider,
                  {
                    ...(apiKey !== undefined ? { apiKey } : {}),
                    ...(request.provider !== 'whisper-cli' && asrModel !== undefined
                      ? { model: asrModel }
                      : {}),
                    ...(request.provider === 'whisper-cli' ? { baseUrl: engineBaseUrl } : {}),
                  },
                  electronFetch,
                );
                if (provider.name === 'whisper-cli') {
                  return provider.transcribe({
                    projectPath: projectGuard.path,
                    assetId: asset.id,
                  });
                }
                if (provider.name === 'twelvelabs') {
                  return { available: false, reason: 'TwelveLabs routing failed.' };
                }
                return transcribeHostedMaybeChunked({
                  provider,
                  bytes: await readAssetBytes(projectsRoot, projectGuard.path, asset.path),
                  filename: path.basename(asset.path),
                  mimeType: mediaContentType(asset.path),
                  durationSeconds: asset.durationSeconds,
                  project,
                  assetId: asset.id,
                });
              })();

        if (!result.available) {
          return { ok: false, error: result.reason, unavailable: true };
        }
        if (result.words.length === 0) {
          return {
            ok: false,
            error:
              'The speech-to-text provider returned no words. The existing transcript was kept.',
          };
        }
        aiLog.action('transcription completed', {
          provider: request.provider,
          assetId: asset.id,
          words: result.words.length,
        });
        return { ok: true, assetId: asset.id, words: result.words };
      } catch (error) {
        aiLog.error('transcription failed', { error: errorMessage(error) });
        return { ok: false, error: errorMessage(error) };
      }
    },
  );

  // AI handlers run in the main process. Direct transports use `electronFetch` for the
  // system proxy and enterprise root certificates; LangChain adapters manage their own HTTP.
  // The provider is chosen per call: an explicit UI selection (validated) wins, else
  // the configured `FRAMEPILOT_AI_PROVIDER` default. A provider missing its key or login
  // still constructs (the provider throws at call time with an actionable message).
  // API keys + the active provider/model come from Settings → AI, persisted to a
  // plaintext `ai-config.json` in the app data dir (env vars remain a fallback). Login
  // credentials stay in their separate safeStorage file; the renderer sees readiness only.
  const userData = app.getPath('userData');
  const chatGptOAuth = new ChatGptOAuthService({
    credentialPath: path.join(userData, 'chatgpt-codex.credentials'),
    hostIdPath: path.join(userData, 'chatgpt-codex.host-id'),
    safeStorage,
    fetchFn: electronFetch,
    openExternal: (url) => shell.openExternal(url),
  });
  const aiConfig = new AiConfigStore(
    path.join(userData, 'ai-config.json'),
    {
      hasCredentials: () => chatGptOAuth.hasCredentials(),
      accessToken: () => chatGptOAuth.accessToken(),
      fetchFn: electronFetch as FetchLike,
    },
    osSecretCrypto,
  );
  // Analysis/action tools (analyze_silence, detect_scenes, detect_beats) execute
  // against the local render sidecar — truthful host execution, never fabricated
  // (plan AGENT-NATIVE-UX T3). Shared across providers; the sidecar is per-app.
  // Read per call: installed local perception packs (ADR 0176) resolve asynchronously from
  // the pack store whenever it changes, and the executor asks for credentials per tool call.
  const visualIndexCredentials = (): VisualIndexCredentials =>
    visualIndexCredentialsFor(aiConfig, visualPackHandles);
  // Hosted-ASR request window: clips longer than this are decoded to a mono-16k WAV
  // and split into ≤30s chunks before upload, so a minutes-long file is never POSTed
  // to the hosted API in one huge request (plan H0.1). ≤30s is sent whole.
  const HOSTED_ASR_CHUNK_SECONDS = 30;
  // Decode an asset's audio to a mono-16k PCM WAV via the engine so long clips can be
  // chunked before upload. Returns null (caller falls back to a single whole-file
  // request) when the engine can't prepare it — transcription still works for short files.
  const fetchPreparedWav = async (
    project: Project,
    assetId: string,
  ): Promise<Uint8Array | null> => {
    try {
      const response = await electronFetch(`${engineBaseUrl}/asr/prepare-audio`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project, asset_id: assetId }),
      });
      if (!response.ok) {
        aiLog.warn('asr prepare-audio non-ok; sending whole file', { status: response.status });
        return null;
      }
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      aiLog.warn('asr prepare-audio failed; sending whole file', { error: errorMessage(error) });
      return null;
    }
  };
  // Transcribe with a hosted provider, chunking into 30s windows when the clip is
  // longer than one window. The provider's own comma-separated key failover runs
  // inside each `transcribe` call (per chunk). Falls back to a single whole-file
  // request for short clips or when the engine can't prepare the audio.
  const transcribeHostedMaybeChunked = async (args: {
    provider: ChunkTranscriber;
    bytes: Uint8Array;
    filename: string;
    mimeType: string;
    durationSeconds: number | undefined;
    project: Project;
    assetId: string;
  }): Promise<AsrResult> => {
    if (args.durationSeconds !== undefined && args.durationSeconds > HOSTED_ASR_CHUNK_SECONDS) {
      const wav = await fetchPreparedWav(args.project, args.assetId);
      if (wav) {
        return transcribeWavInChunks(args.provider, wav, {
          chunkSeconds: HOSTED_ASR_CHUNK_SECONDS,
          filenameBase: args.filename,
        });
      }
    }
    return args.provider.transcribe({
      bytes: args.bytes,
      filename: args.filename,
      mimeType: args.mimeType,
    });
  };

  /**
   * Ensure one asset is indexed by TwelveLabs, then read its native word-level
   * transcript. This is shared by the manual and agent paths so provider choice,
   * indexing, errors, and timing behavior cannot drift between the two surfaces.
   */
  const transcribeTwelveLabs = async (
    project: Project,
    projectPath: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AsrResult> => {
    const apiKey = aiConfig.resolveTwelveLabsKey();
    if (!apiKey) {
      return {
        available: false,
        reason: 'Add a TwelveLabs API key in Settings → AI → Media intelligence.',
      };
    }
    const indexClient = new VisualIndexClient({ baseUrl: engineBaseUrl, fetchFn: electronFetch });
    const indexed = await runVisualIndexLoop({
      client: indexClient,
      request: {
        projectId: project.id,
        projectPath,
        assetIds: [assetId],
        twelveLabsKey: apiKey,
      },
      ...(signal ? { signal } : {}),
    });
    if (indexed.status !== 'done') {
      return {
        available: false,
        reason:
          indexed.last?.reason ??
          `TwelveLabs indexing did not complete (${indexed.status.replaceAll('-', ' ')}).`,
      };
    }
    const provider = createAsrProvider(
      'twelvelabs',
      { apiKey, baseUrl: engineBaseUrl },
      electronFetch,
    );
    if (provider.name !== 'twelvelabs') {
      return { available: false, reason: 'TwelveLabs transcription is unavailable.' };
    }
    return provider.transcribe({ projectPath, projectId: project.id, assetId }, signal);
  };
  // Route the AI agent's `transcribe` to the user-selected ASR provider. Local
  // whisper-cli runs in the Python sidecar (return null → sidecar `/transcribe`
  // route), but the hosted providers (groq/nvidia) run here: they hold the
  // off-device API key and read audio bytes from disk. WHY here and not the
  // sidecar — hosted ASR credentials and the raw audio never leave the trusted
  // host (plan H0.1 / invariant 11). This mirrors the IPC `transcribe` handler so
  // the agent path honors the same Provider choice the manual button does.
  const hostTranscribe = async (
    project: Project,
    assetId: string | undefined,
    signal?: AbortSignal,
  ): Promise<HostToolOutcome | null> => {
    const providerName = aiConfig.resolveAsrProvider();
    if (providerName === 'whisper-cli') return null;
    // Every one of these three is a WRONG-ARGUMENT refusal, and the answer this codebase
    // gives to those everywhere else is to say which arguments would be right rather than
    // only that this one was not (commit 629b822). On desktop these run INSTEAD of the
    // sidecar route's own checks, so a bare "not found" here is a dead end the browser
    // build never has.
    if (typeof assetId !== 'string' || assetId.trim() === '') {
      return {
        status: 'failed',
        summary:
          'transcribe needs an assetId. Call list_assets to see the project’s media and ' +
          'their ids, then transcribe one of the audio or video assets.',
      };
    }
    const asset = project.assets.find((candidate) => candidate.id === assetId);
    if (!asset) {
      return {
        status: 'failed',
        summary:
          `Asset "${assetId}" is not in this project, so there was nothing to transcribe. ` +
          'Call list_assets to see the ids that do exist and transcribe one of those.',
      };
    }
    if (asset.kind !== 'audio' && asset.kind !== 'video') {
      return {
        status: 'failed',
        summary:
          `Asset "${assetId}" is ${asset.kind === 'image' ? 'an image' : `a ${asset.kind} asset`}, ` +
          'and only audio and video carry speech. Call list_assets to find an audio or ' +
          'video asset and transcribe that one instead.',
      };
    }
    const active = await activeProject.current();
    if (!active || active.projectId !== project.id) {
      return {
        status: 'failed',
        // Nothing the model can call fixes this: the audio is read from the project open
        // on disk, and which project that is belongs to the editor. So it closes.
        summary:
          'Hosted speech-to-text reads the audio from the project open on disk, and this ' +
          'run’s project is not the open one. Do not call transcribe again for this run — ' +
          'read any words already stored with get_transcript, and tell the editor the ' +
          'project has to be open for speech-to-text to run.',
      };
    }
    try {
      const projectsRoot = await ensureProjectsDir();
      if (providerName === 'twelvelabs') {
        const result = await transcribeTwelveLabs(project, active.path, asset.id, signal);
        // `transcribeTwelveLabs` is shared with the manual button, so its `reason` is
        // written for the PERSON reading a failure card. Wrapped rather than rewritten:
        // the reason is the only evidence of what failed, and the model's move is appended
        // by the SDK producer both surfaces now share.
        if (!result.available) {
          return { status: 'failed', summary: hostedTranscriptionUnavailable(result.reason) };
        }
        if (result.words.length === 0) {
          // The SDK's own sentence, not a third copy of it. `hostTranscribe` returns
          // before the orchestrator's `transcribe` branch ever runs, so the dead end fixed
          // one layer down (goal.md C, run `369e8c82`) still shipped here — on the
          // product's primary surface — until both read from one producer. WHICH provider
          // came back empty is a log field: it is a diagnostic for us, not a different
          // instruction to the model.
          aiLog.warn('agent transcription returned no timed words', {
            provider: providerName,
            assetId: asset.id,
          });
          return { status: 'failed', summary: unusableHostPayload('transcribe') };
        }
        return {
          status: 'completed',
          summary: `Transcribed ${result.words.length} timed word${result.words.length === 1 ? '' : 's'}`,
          // Attributed here, where the asset is known: an unattributed transcript replaces
          // every other asset's words when it is applied.
          data: {
            assetId: asset.id,
            words: result.words.map((word) => ({ ...word, assetId: asset.id })),
          },
        };
      }
      const apiKey = aiConfig.resolveAsrApiKey();
      const asrModel = aiConfig.resolveAsrModel();
      const provider = createAsrProvider(
        providerName,
        {
          ...(apiKey !== undefined ? { apiKey } : {}),
          ...(asrModel !== undefined ? { model: asrModel } : {}),
        },
        electronFetch,
      );
      // whisper-cli is handled above; a hosted provider takes audio bytes in.
      if (provider.name === 'whisper-cli') return null;
      if (provider.name === 'twelvelabs') {
        // Unreachable in practice — the TwelveLabs branch returns above — but if the two
        // ever disagree the model must not be handed a three-word fragment.
        return {
          status: 'failed',
          summary: hostedTranscriptionUnavailable(
            'FramePilot routed this to the wrong speech-to-text provider.',
          ),
        };
      }
      const bytes = await readAssetBytes(projectsRoot, active.path, asset.path);
      const result = await transcribeHostedMaybeChunked({
        provider,
        bytes,
        filename: path.basename(asset.path),
        mimeType: mediaContentType(asset.path),
        durationSeconds: asset.durationSeconds,
        project,
        assetId: asset.id,
      });
      if (!result.available) {
        // Same wrap, same reason: the hosted providers' sentences are the ones the manual
        // button shows too.
        return { status: 'failed', summary: hostedTranscriptionUnavailable(result.reason) };
      }
      if (result.words.length === 0) {
        // Same producer, same reasoning as the TwelveLabs branch above.
        aiLog.warn('agent transcription returned no timed words', {
          provider: providerName,
          assetId: asset.id,
        });
        return { status: 'failed', summary: unusableHostPayload('transcribe') };
      }
      aiLog.action('agent transcription completed', {
        provider: providerName,
        assetId: asset.id,
        words: result.words.length,
      });
      const n = result.words.length;
      return {
        status: 'completed',
        summary: `Transcribed ${n} timed word${n === 1 ? '' : 's'}`,
        // The groq/nvidia/chunked adapters do not stamp `assetId` on their words; see above.
        data: {
          assetId: asset.id,
          words: result.words.map((word) => ({ ...word, assetId: asset.id })),
        },
      };
    } catch (error) {
      // The thrown message is passed through VERBATIM — it is the only account of what
      // broke and we do not get to invent one — but a bare exception text names no move,
      // so the shared wrapper supplies the move around it.
      return { status: 'failed', summary: hostedTranscriptionUnavailable(errorMessage(error)) };
    }
  };
  /**
   * `search_music` for the agent — the same main-process service the Sounds
   * panel uses, so a track the agent finds is a track a person could have found.
   */
  const hostMusicSearch = async (
    query: string,
    limit: number | undefined,
    signal?: AbortSignal,
  ): Promise<HostToolOutcome> => {
    if (query.trim() === '') {
      return { status: 'failed', summary: 'search_music needs something to search for.' };
    }
    // `supersedePrevious: false` — the agent's parallel searches are independent
    // questions, not revisions of one. See `music-service.ts#MusicSearchOptions`.
    const result = await musicService.search(query, limit, {
      supersedePrevious: false,
      ...(signal ? { signal } : {}),
    });
    if (!result.ok) {
      // The MODEL's sentence for this code, not the Sounds panel's. Both audiences need
      // the rate-limit-versus-outage distinction, but only one of them can act by waiting
      // and clicking; `sourcing-notes.ts` carries the account of what forwarding the
      // panel's wording (and, for `cancelled`, its empty string) cost run `f014f3ac`.
      return {
        status: 'failed',
        summary: sourcingFailureNote('search_music', result.error, result.detail),
      };
    }
    if (result.tracks.length === 0) {
      // Nothing matched is not a failure, but it is also NOT a success the model
      // should build on — `warning` is the arm that says "ran, nothing to do".
      // The service has already retried this with its strongest words, so "try a
      // broader word" would be advice the harness has taken on the model's behalf.
      return {
        status: 'warning',
        // Names the tool for the retry it is actually recommending. "Try a different one"
        // reads as advice to a person choosing in a panel; the model's move is another
        // search_music call, and saying so is what makes this a next action rather than a
        // sympathetic dead end.
        summary:
          `No tracks matched "${query}", including a retry on its strongest words. This ` +
          'library may not carry this mood — call search_music once with a different mood ' +
          'word, or continue without a music bed and tell the editor nothing matched.',
        data: { tracks: [] },
      };
    }
    // Name the query that actually matched. Reporting a hit for a phrase that missed
    // teaches the model that long mood sentences work, and the next one will not.
    // The narrowed form says the RULE, not the failed phrase back. Repeating a six-word
    // query verbatim is noise the model already holds, and stating what happened the same
    // way every time lets the run's fact store fold ten occurrences into one line instead
    // of ten. The captured run spent ten searches and ~76k tokens re-learning this.
    const matched =
      result.matchedQuery === undefined
        ? // Both arms end the sentence: the summary continues with another one, and
          // `…for "hiking" No tempo or structure…` reads as a single run-on line.
          `"${query}".`
        : `"${result.matchedQuery}" — this library matches short phrases, so only the ` +
          `opening words of a longer query are used. Search two or three words.`;
    // Say what these rows do NOT contain, at the moment the model is about to choose from
    // them. Openverse publishes no tempo, key or section structure — `genres` and
    // `category` come back null in practice — so a brief that says "evaluate multiple
    // tracks and select the strongest" is asking for a judgement the catalogue cannot
    // support. Run `fc10301a` was given eight titles and reported one as "a high-energy
    // cinematic drum track built for adventure"; it had heard nothing and measured
    // nothing. The tool description carries the same fact, and this repeats it where the
    // guess would otherwise happen.
    return {
      status: 'completed',
      summary:
        `Found ${result.tracks.length} track${result.tracks.length === 1 ? '' : 's'} for ${matched} ` +
        'No tempo or structure is published for any of them — to know a track’s rhythm, ' +
        'add_music it and run detect_beats.',
      data: { tracks: result.tracks },
    };
  };

  /**
   * `add_music` for the agent — download and materialize; the ORCHESTRATOR turns
   * the returned asset into operations. This function deliberately produces no
   * timeline change of its own (AGENTS.md invariant 5).
   */
  const hostAddMusic = async (
    project: Project,
    args: {
      readonly remoteId: string;
      readonly atSeconds?: number;
      readonly duckUnderTrackId?: string;
    },
    _signal?: AbortSignal,
  ): Promise<HostToolOutcome> => {
    const { remoteId, atSeconds, duckUnderTrackId } = args;
    if (remoteId.trim() === '') {
      return {
        status: 'failed',
        summary: 'add_music needs the remoteId of a track from search_music.',
      };
    }
    // The id `add_music` MINTS is a plausible thing for a later turn to hand back to it,
    // and it was not accepted — the id went to the network and came back `unknown_track`,
    // whose advice ("search again") is the one recovery that cannot work for a track
    // already on disk. See `localMusicAssetRefusal` for the full account.
    const localRefusal = localMusicAssetRefusal(project.assets, remoteId);
    if (localRefusal) return { status: 'failed', summary: localRefusal };
    const result = await musicService.download({
      projectId: project.id,
      remoteId,
      operationId: `agent_${remoteId}_${Date.now()}`,
    });
    if (!result.ok) {
      return {
        status: 'failed',
        summary: sourcingFailureNote('add_music', result.error, result.detail),
      };
    }
    const { asset } = result;
    return {
      status: 'completed',
      summary: `Downloaded "${asset.relativePath}".`,
      data: {
        asset: {
          id: `music_${asset.source.provider}_${asset.source.remoteId}`.replace(
            /[^a-zA-Z0-9_]/g,
            '_',
          ),
          path: asset.relativePath,
          kind: 'audio',
          ...(asset.durationSeconds === undefined
            ? {}
            : { durationSeconds: asset.durationSeconds }),
          ...(asset.media ? { media: asset.media } : {}),
          source: asset.source,
        },
        // Echoed back so the ORCHESTRATOR owns the placement decision; this
        // function still produces no timeline change of its own.
        ...(atSeconds === undefined ? {} : { atSeconds }),
        ...(duckUnderTrackId === undefined ? {} : { duckUnderTrackId }),
      },
    };
  };

  /**
   * `search_stock` for the agent — the same main-process service the Stock panel
   * uses, so the agent and the human see one catalogue and one cache.
   */
  const hostStockSearch = async (
    args: {
      readonly query: string;
      readonly kind: 'photo' | 'video';
      readonly limit?: number;
      readonly orientation?: 'landscape' | 'portrait' | 'square';
    },
    signal?: AbortSignal,
  ): Promise<HostToolOutcome> => {
    if (args.query.trim() === '') {
      return { status: 'failed', summary: 'search_stock needs something to search for.' };
    }
    // `supersedePrevious: false` — the agent fires up to four of these at once and means
    // every one of them. See `stock-service.ts#search` for the run that proved it.
    const result = await stockService.search(
      {
        text: args.query,
        kind: args.kind,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        ...(args.orientation === undefined ? {} : { orientation: args.orientation }),
      },
      { supersedePrevious: false, ...(signal ? { signal } : {}) },
    );
    if (!result.ok) {
      // The MODEL's sentence for this code — it keeps the hourly-vs-monthly distinction
      // the panel's wording carries, and adds the half the panel never needed: which of
      // the two is worth another call inside this run, and what to do when it is not.
      return {
        status: 'failed',
        summary: sourcingFailureNote('search_stock', result.error, result.detail),
      };
    }
    if (result.items.length === 0) {
      // Nothing matched is not a failure, but it is also NOT a success the model
      // should build on — `warning` is the arm that says "ran, nothing to do".
      return {
        status: 'warning',
        // Same fix as `search_music`'s empty result: name the call, not a mood.
        summary:
          `Nothing matched "${args.query}". Call search_stock once with a broader subject ` +
          'word; if that is empty too, build from the footage the project already holds ' +
          '(list_assets shows it) and tell the editor stock had nothing for this subject.',
        data: { items: [] },
      };
    }
    const quota = stockQuota.snapshot();
    return {
      status: 'completed',
      summary: `Found ${result.items.length} ${args.kind === 'video' ? 'clip' : 'photo'}${
        result.items.length === 1 ? '' : 's'
      } for "${args.query}".`,
      data: {
        items: result.items,
        // The one place the quota surface pays off inside the agent loop: a
        // multi-step run can see it is nearly out and stop speculating.
        ...(quota.kind === 'measured' ? { requestsLeftThisMonth: quota.monthly.remaining } : {}),
      },
    };
  };

  /**
   * Ends all background enrolment at quit. Held here, beside the enroller, because
   * `before-quit` is registered a long way below and both halves have to name the same
   * controller for the abort to reach anything.
   */
  const enrolmentShutdown = new AbortController();
  /**
   * The tiers an UNATTENDED import may fill (see the note at its call site, and
   * `capability-packs/visual-packs.ts` for why an installed local pack counts as consent).
   */
  const autoEnrolmentTiers = (): readonly VisualIndexTier[] =>
    autoEnrolmentTiersFor({
      hostedLabelsConfigured:
        aiConfig.resolveEmbeddingsKeys() !== undefined ||
        aiConfig.resolveTwelveLabsKey() !== undefined,
      handles: visualPackHandles,
    });

  // One client for the process, not one per run: its cache is keyed by asset content hash
  // and tier versions, and that cache is what makes the ledger free after the first read.
  // A fresh client per run would re-fetch every asset on every turn.
  //
  // Declared HERE, above the enroller, because the enroller is the only thing in the app
  // that knows when an asset's facts have changed — see the `invalidate` call below.
  const shotLedgerClient = new LedgerClient({ baseUrl: engineBaseUrl, fetchFn: electronFetch });

  const assetEnroller = createAssetEnroller({
    signal: enrolmentShutdown.signal,
    // ONE loop per batch, not one per asset. `/brain/visual/index` takes a list and paces
    // its own slices behind a per-project lock, so N single-asset loops could only queue
    // on that lock — each holding a slot in the sidecar's 40-slot threadpool while it
    // waited, starving the render/analysis/asset-media calls the same run depends on.
    enrol: async ({ projectId, assetIds, signal }) => {
      const result = await runVisualIndexLoop({
        client: new VisualIndexClient({ baseUrl: engineBaseUrl, fetchFn: visualLeaseFetch }),
        // Credentials still ride along, but they no longer decide WHETHER this runs:
        // they decide which tiers the engine can add on top of the keyless measurement
        // (ADR 0175).
        //
        // WHAT AUTOMATIC ENROLMENT IS ALLOWED TO SPEND. `tiers` is NOT left at the
        // engine's default of all three. On `main` this path was gated behind an
        // embeddings key, and deleting that gate — correct, because tier 0 needs no key —
        // also removed the only thing standing between an unattended import and a paid
        // vision call. `captionProvider` falls back to the ACTIVE chat provider, and tier 2
        // is one call per shot, so a user whose only key is for chat would have been billed
        // per shot on every import, with no prompt and no toggle.
        //
        // So: the keyless floor always, `labelled` only when the user has configured an
        // embeddings key — the same consent signal the deleted gate read — and `described`
        // never from an unattended import. Explicit indexing through the IPC surface is
        // unchanged and still fills every tier the credentials allow.
        request: {
          projectId,
          assetIds: [...assetIds],
          tiers: autoEnrolmentTiers(),
          ...visualIndexCredentials(),
        },
        signal,
      });
      aiLog.debug('asset enrolment settled', {
        projectId,
        assets: assetIds.length,
        status: result.status,
        // Which tiers actually reached the footage. "Enrolled" and "described" are
        // different facts and a log that conflates them cannot diagnose a blind run.
        ...(result.last?.tiers && Object.keys(result.last.tiers).length > 0
          ? { tiers: result.last.tiers }
          : {}),
      });
      // A batch that did not finish must not leave its ids remembered as enrolled: the
      // realistic failure is a sidecar that was still starting, and the asset would then
      // never be measured for the rest of the session. Throwing hands the ids back to the
      // enroller, which forgets them; the rejection itself is only logged.
      // ...and neither must a batch that finished having measured NOTHING. `done` is a
      // statement about the cursor, not about the footage: five jobs in the captured
      // project reported DONE at progress 1.0 in 14-20ms with zero shots written, and
      // those assets were then remembered as enrolled for the life of the `seen` set.
      // The engine no longer files an all-failed slice as done; this is the second lock
      // on the same door, on the side that decides whether to retry.
      const nothingIndexed =
        result.last !== undefined && result.last.failed > 0 && result.last.indexed === 0;
      if (result.status !== 'done' || nothingIndexed) {
        throw new Error(
          nothingIndexed
            ? `visual index indexed nothing: ${String(result.last?.failed)} asset(s) failed`
            : `visual index did not complete: ${result.status}`,
        );
      }
      // THE LEDGER CACHE HAS TO BE TOLD, and this is the only place that can tell it.
      //
      // `LedgerClient` caches per asset for the process lifetime, and it caches an asset
      // that returned NO rows exactly as it caches one that returned some — which is right,
      // because "this asset has no shots" is an answer worth keeping rather than re-asking
      // every turn. It is wrong for precisely one asset: the one being measured right now.
      // Enrolment is fire-and-forget and takes ~90s for a minute of video, so a run that
      // reads the ledger while a freshly acquired clip is still indexing caches it as empty
      // and then serves that empty answer forever — the clip stays invisible for the rest
      // of the session even though the engine measured it seconds later.
      //
      // `refresh`/`invalidate` exist for this and had no caller anywhere in the repo. This
      // is the signal the doc-comment on `LedgerSnapshotRequest.refresh` names: an asset
      // whose index job reported `done`. Cheap and self-limiting — it drops at most one
      // cache entry per asset per enrolment, and the next run re-reads only those.
      shotLedgerClient.invalidate(projectId, assetIds);
    },
  });

  /**
   * Enrol ONE acquired asset into the shot ledger, in the background.
   *
   * This is the only enrolment entry point in the app (ADR 0175 / VU1.5). It used to be
   * three: the renderer warmed human imports when a key was configured, `enrolStockAsset`
   * warmed agent downloads under the same key check, and the Stock and Sounds panels
   * warmed nothing at all. So on a default install nothing was ever indexed, and across
   * ten recorded golden runs the agent never called a footage surface.
   *
   * There is no key check. Tier 0 — scene cuts, exposure, warmth, motion, sharpness — is
   * one local ffmpeg pass; a key only buys the labelled and described tiers on top. There
   * is no sidecar-reachability check either: the client already degrades honestly, and a
   * second opinion about whether the engine is up could only disagree with it.
   *
   * Fire-and-forget, never awaited by the acquisition it follows.
   *
   * @param projectId - The project the asset belongs to.
   * @param assetId - The asset id used by BOTH the project document and the brain row.
   */
  const enrolAcquiredAsset = (projectId: string, assetId: string): void => {
    assetEnroller.request(projectId, assetId);
  };

  /**
   * Download a stock item and enrol it — the one path both the agent's `add_stock` and
   * the renderer's Stock panel take.
   *
   * The enrolment sits HERE rather than in either caller because the panel path had none
   * and the agent path had its own, so a clip acquired by hand was measurable and the
   * same clip acquired by the agent was not (or, after the key gate, neither was).
   */
  const downloadStockAsset = async (
    request: StockDownloadRequest,
  ): Promise<StockDownloadResult> => {
    const result = await stockService.download(request);
    // The decision and the id live in `stockEnrolmentTargetFor`, beside the import path's,
    // where both can be tested. A missing call site is what caused the original bug and is
    // invisible to any test of the enroller itself.
    const target = stockEnrolmentTargetFor(request, result);
    if (target) enrolAcquiredAsset(target.projectId, target.assetId);
    return result;
  };

  /**
   * `add_stock` for the agent. The decision it carries — what an absent
   * `atSeconds` means — lives in `ai/stock-host.ts` where it can be tested
   * against the orchestrator's matching rule.
   */
  const hostAddStock = createStockHost({
    unresolvableReason: (remoteId) => stockService.unresolvableReason(remoteId),
    knownItem: (remoteId) => stockService.knownItem(remoteId),
    download: downloadStockAsset,
  });

  /**
   * `add_sticker` for the agent: copy the catalogue sticker into the project and hand back its
   * asset (`ai/sticker-host.ts`); the orchestrator places it with the Stickers tab's builder.
   */
  const hostAddSticker = createStickerHost(elementsLibrary);

  const sidecarToolExecutor = createSidecarExecutor({
    baseUrl: engineBaseUrl,
    // Holds a visual pack's lease for the round trip of any call whose body names it
    // (R4.3) — `search_visual`/`describe_footage`/`map_footage`/`index_media` all ride
    // through this one executor, so wrapping it here covers every agent-driven call.
    fetchFn: visualLeaseFetch,
    visualIndexCredentials,
    hostTranscribe,
    hostMusicSearch,
    hostAddMusic,
    hostStockSearch,
    hostAddStock,
    hostAddSticker,
  });
  // The agent's route into the Capability Pack tracking worker. Same authority
  // the renderer IPC path uses — one hub, leases and install proposals included.
  const automaticTrackingExecutor = createAutomaticTrackingExecutor({
    tracking: async () => (await capabilityPackService).tracking(),
  });
  // The masking domain's measured tools (plan/background-removal-ai/11): the same matte
  // service, scheduler and mask-track job the Inspector runs, against the run's working project.
  const identityClient = new IdentityClient({ baseUrl: engineBaseUrl, fetchFn: electronFetch });
  const maskingExecutor = createMaskingExecutor({
    tracking: async () => (await capabilityPackService).tracking(),
    matte: async () => (await capabilityPackService).matte(),
    scheduler: packJobScheduler,
    activeProjectPath: async () => (await activeProject.current())?.path ?? null,
    evidence: {
      // Per-project opt-in, read from the project brain on every resolution (P15, MD-7): an
      // editor who withdraws consent mid-session is honoured on the very next call. No
      // `identities` source is supplied, because the shipped packs cannot produce one for a
      // detection crop (docs/api/ai-masking.md) — so identity questions go to the face picker
      // with or without consent, and consent gates nothing it should not.
      faceRecognitionConsent: async (project) => (await identityClient.state(project.id)).consent,
      // AM2.5: "the red car" among classed cars — Visual Embed (>= 1.1.0) scores each crop's
      // colour. Absent, outdated or failing, it answers nothing and the resolver asks.
      // AM2.7: the engine also measures each crop's colour (CIELAB, the export's decode), and a
      // pick needs both to agree; an engine that cannot measure leaves SigLIP to decide alone.
      rerank: createCropReranker({
        tracking: async () => (await capabilityPackService).tracking(),
        measure: createEngineCropColourSource({ baseUrl: engineBaseUrl, fetchFn: electronFetch }),
      }),
    },
  });
  // RD2.1 kill switch for the AI masking tools, read at RUNTIME on every call so support can
  // switch a shipped build off without a rebuild (`ai/ai-masking-switch.ts`). It reaches the
  // orchestrator as `disabledTools` below; the routing check here keeps a switched-off call
  // from reaching a pack worker by any other road.
  const aiMaskingOff = (): readonly string[] =>
    desktopAiMaskingDisabledTools({ env: process.env, packaged: app.isPackaged });
  const toolExecutor: HostToolExecutor = {
    async run(call, ctx, signal) {
      if (call.name === AUTOMATIC_TRACKING_TOOL_NAME || call.name === DETECT_SUBJECTS_TOOL_NAME) {
        return automaticTrackingExecutor.run(call, ctx, signal);
      }
      // Switched off, a masking call falls through to the sidecar executor, which answers
      // what it answers for any tool this surface has no route for.
      if (MASKING_EXECUTOR_TOOLS.has(call.name) && !aiMaskingOff().includes(call.name)) {
        return maskingExecutor.run(call, ctx, signal);
      }
      const outcome = await sidecarToolExecutor.run(call, ctx, signal);
      // `describe_footage` now writes what it described into the shot ledger. This client
      // caches each asset for the life of the app, so without dropping the entry the next
      // run would still read `described: null` for the asset it just paid to describe.
      const describedAsset = (call.arguments as { readonly assetId?: unknown }).assetId;
      if (
        call.name === 'describe_footage' &&
        outcome.status === 'completed' &&
        typeof describedAsset === 'string'
      ) {
        shotLedgerClient.invalidate(ctx.project.id, [describedAsset]);
      }
      return outcome;
    },
    // Forwarded, not re-derived: the sidecar executor owns the list of tools this surface
    // cannot route, and a wrapper that swallowed it would leave the desktop advertising
    // `render_preview` to a model that then calls it — eight times in one captured run.
    unroutableTools: () => sidecarToolExecutor.unroutableTools?.() ?? new Set<string>(),
  };
  const temporalEvidence = createTemporalEvidenceAcquirer({
    baseUrl: engineBaseUrl,
    fetchFn: electronFetch,
  });
  /**
   * Build the per-tier providers for one orchestrator, or `{}` when none are configured.
   *
   * A tier is an optimization, never a dependency: if its provider cannot be constructed —
   * a missing API key for the provider the tier names is the realistic case — the hub must
   * still come up and the tier simply falls back to the active provider. Degrading to a
   * working (if pricier) editor beats an editor that will not start (goal.md B).
   */
  const buildTierProviders = (
    name: AiProviderName,
  ): { tierProviders?: Partial<Record<ModelTier, AiProvider>> } => {
    let configs: Partial<Record<ModelTier, ProviderConfig>>;
    try {
      configs = aiConfig.resolveTierConfigs(name);
    } catch (error) {
      aiLog.warn('tier provider config is invalid — every tier uses the active provider', {
        error: errorMessage(error),
      });
      return {};
    }
    const tierProviders: Partial<Record<ModelTier, AiProvider>> = {};
    for (const [tier, config] of Object.entries(configs) as [ModelTier, ProviderConfig][]) {
      try {
        tierProviders[tier] = withResilience(createProviderFromConfig(config));
        aiLog.action('tier provider selected', {
          tier,
          provider: config.name,
          model: config.model,
        });
      } catch (error) {
        aiLog.warn('tier provider unavailable — falling back to the active provider', {
          tier,
          provider: config.name,
          error: errorMessage(error),
        });
      }
    }
    return Object.keys(tierProviders).length === 0 ? {} : { tierProviders };
  };

  const getOrchestrator = (
    requested?: AiProviderName,
    effectObserver?: EffectRuntimeObserver,
  ): Orchestrator => {
    const name: AiProviderName = requested ?? aiConfig.activeProvider();
    // Diagnostic: prove which provider each AI call actually uses (terminal-visible).
    const resolved = aiConfig.resolveConfig(name);
    aiLog.action('getOrchestrator — provider selected', {
      provider: name,
      model: resolved.model,
      baseUrl: resolved.baseUrl,
      hasKey: Boolean(resolved.apiKey),
    });
    // Wrap every provider in the shared reliability policy (retry/backoff/timeout)
    // so the desktop hub inherits the same resilience as the browser + MCP surfaces
    // (invariant 6, R1).
    const orchestratorOptions = {
      executor: toolExecutor,
      disabledTools: aiMaskingOff,
      ...(packagedStickers ? { packagedStickers } : {}),
      ...(effectObserver === undefined ? {} : { effectObserver }),
      ...(name === 'mock' ? {} : buildTierProviders(name)),
    };
    // Every hosted provider is a LangChain adapter behind one seam (ADR 0105). This used
    // to be a seven-branch chain constructing native adapter classes directly, each handed
    // `electronFetch` (Chromium's net stack, so system proxy and enterprise root CAs
    // applied). The LangChain clients bring their own HTTP, so that injection is gone —
    // recorded as a known consequence in ADR 0105, not an oversight.
    if (name !== 'mock') {
      return new Orchestrator(
        withResilience(createProviderFromConfig(aiConfig.resolveConfig(name))),
        orchestratorOptions,
      );
    }
    return new Orchestrator(withResilience(new MockProvider()), orchestratorOptions);
  };

  // Report the selectable providers + their model/ready state to the sidebar picker.
  // `ready` reflects whether the provider's API key is configured; the KEY ITSELF is
  // never returned — only names, labels, model ids, and the boolean. Mock is always ready.
  ipcMain.handle(IpcChannels.aiProviders, (): AiProviderInfo[] => [
    ...aiConfig.toAiConfig().providers,
  ]);
  ipcMain.handle(IpcChannels.aiConfigGet, (): AiConfig => aiConfig.toAiConfig());
  ipcMain.handle(IpcChannels.aiConfigSet, (_event, update: unknown): AiConfig =>
    aiConfig.applyUpdate((update ?? {}) as AiConfigUpdate),
  );
  ipcMain.handle(
    IpcChannels.aiModelCatalog,
    async (_event, provider: unknown): Promise<readonly AiModelOption[]> => {
      if (provider === 'openai-codex') return chatGptOAuth.listModels();
      if (provider === 'claude-agent-sdk') return listClaudeAgentSdkModels();
      throw new TypeError('Model catalogs are available only for desktop login providers.');
    },
  );
  ipcMain.handle(IpcChannels.chatGptLoginStart, async (): Promise<AiConfig> => {
    await chatGptOAuth.login();
    return aiConfig.toAiConfig();
  });
  ipcMain.handle(IpcChannels.chatGptLoginCancel, (): void => chatGptOAuth.cancelLogin());
  ipcMain.handle(IpcChannels.chatGptLogout, (): AiConfig => {
    chatGptOAuth.logout();
    return aiConfig.toAiConfig();
  });
  const desktopVisualIndex = new VisualIndexClient({
    baseUrl: engineBaseUrl,
    // Same lease-holding wrap as the agent path (R4.3): a manually triggered index run is
    // still an engine-started run once the request lands.
    fetchFn: visualLeaseFetch,
  });
  ipcMain.handle(
    IpcChannels.visualIndex,
    async (_event, request: VisualIndexRequest): Promise<VisualIndexResult | undefined> => {
      return desktopVisualIndex.index({ ...request, ...visualIndexCredentials() });
    },
  );

  ipcMain.handle(IpcChannels.aiChat, async (_event, req: unknown): Promise<AiTextResult> => {
    try {
      requireLicense();
      const { project, userPrompt } = req as AiRequest;
      const result = await getOrchestrator().chat({ project: parseProject(project), userPrompt });
      return { ok: true, text: result.text };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle(IpcChannels.aiPlan, async (_event, req: unknown): Promise<AiTextResult> => {
    try {
      requireLicense();
      const { project, userPrompt } = req as AiRequest;
      const result = await getOrchestrator().plan({ project: parseProject(project), userPrompt });
      return { ok: true, text: result.text };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle(IpcChannels.aiEdit, async (_event, req: unknown): Promise<AiEditResult> => {
    try {
      requireLicense();
      const { project, userPrompt } = req as AiRequest;
      const result = await getOrchestrator().edit({ project: parseProject(project), userPrompt });
      return {
        ok: true,
        patch: result.patch,
        validation: result.validation,
        diff: result.diff,
        text: result.text,
      };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });

  // AI-sidebar conversation persistence (Phase 11 M2, ADR 0033). A separate JSON
  // store under user-data; the store sanitizes ids (no path traversal).
  ipcMain.handle(IpcChannels.conversationsList, (): Promise<ConversationSummary[]> =>
    conversations.list(),
  );
  ipcMain.handle(IpcChannels.conversationsLoad, (_event, id: unknown): Promise<unknown | null> =>
    conversations.load(id),
  );
  /**
   * Reclaim attachment files this project's conversations no longer reference.
   *
   * WHERE the reachability rule is evaluated, and why it is here. An attachment is
   * imported into `media/<project>/attachments` and referenced only by conversations, so
   * the two moments its reachability can change are a conversation being written (a chip
   * removed, a message retried) and a conversation being deleted. Both are conversation
   * IPC, both already hold the store that answers the question, and neither needs a
   * channel of its own — the sweep is a consequence of a call the renderer already makes,
   * exactly like `StockService.sweepPartialDownloads`.
   *
   * Best-effort by construction: a sweep that throws must never fail the save or the
   * delete the user actually asked for.
   */
  const sweepAttachments = async (projectId: string, once: boolean): Promise<void> => {
    try {
      const projectsRoot = await ensureProjectsDir();
      const load = (): Promise<Set<string> | null> =>
        conversations.referencedAttachmentPaths(projectId);
      if (once) await sweepUnreferencedAttachmentsOnce(projectsRoot, projectId, load);
      else await sweepUnreferencedAttachments(projectsRoot, projectId, await load());
    } catch (error) {
      aiLog.warn('attachment sweep failed', { projectId, error: errorMessage(error) });
    }
  };

  ipcMain.handle(
    IpcChannels.conversationsSave,
    async (_event, record: unknown): Promise<ConversationSaveResult> => {
      const result = await conversations.save(record);
      // AFTER the write, so the conversation being saved is part of the reachable set
      // rather than a hole in it. Once per project per session: a save happens on every
      // keystroke's debounce, and the leak it reclaims accumulates over months.
      const projectId = (record as { summary?: { projectId?: unknown } } | null)?.summary
        ?.projectId;
      if (result.ok && typeof projectId === 'string') await sweepAttachments(projectId, true);
      return result;
    },
  );
  ipcMain.handle(
    IpcChannels.conversationsDelete,
    async (_event, id: unknown): Promise<ConversationSaveResult> => {
      // Read the owning project BEFORE the delete: afterwards the index entry that names
      // it is gone, and a sweep with no project has nothing to sweep.
      const projectId =
        typeof id === 'string'
          ? (await conversations.list()).find((summary) => summary.id === id)?.projectId
          : undefined;
      const result = await conversations.delete(id);
      // Always, not once per session: deleting a conversation is the one action that can
      // strand a large file, and it is rare enough to pay for a full pass every time.
      if (result.ok && projectId !== undefined) await sweepAttachments(projectId, false);
      return result;
    },
  );

  /**
   * Late binding for the durable run coordinator (context-management P5.1).
   *
   * The AI stream hub is constructed here and the run store several hundred lines below,
   * where the durable orchestration protocol is set up — and the hub needs to ASK the
   * store what the previous run learned. Reordering the two would move the durable-run
   * setup above the IPC surface that depends on nothing of it, for one lookup. A holder
   * assigned once at startup keeps both where they belong, and reads as `undefined` for
   * the window before assignment, which is honest: there is no previous run to inherit
   * from before the store exists.
   */
  const previousRunLedger: {
    read?: (conversationId: string, projectId: string) => Promise<unknown>;
  } = {};

  // Streaming AI sidebar (Phase 11 M3, ADR 0033). Fetch runs here (no sandbox); the
  // hub mints an unguessable requestId, scopes events + aborts to the owning sender,
  // re-validates the request, bounds the run with a timeout, and aborts on a destroyed
  // window. No secret crosses the bridge; only AiEvents do. (security review, M3 gate)
  const loadReferenceStill = createReferenceStillLoader({
    baseUrl: engineBaseUrl,
    fetchFn: electronFetch,
  });
  const aiStreamHub = new AiStreamHub(getOrchestrator, {
    eventChannel: IpcChannels.aiStreamEvent,
    temporalEvidence,
    // What the model SEES of what the editor attached and of what it looked at (EQ18). An
    // attached image is loaded by the engine from the imported copy — resolved inside the
    // projects root here, and sandboxed again by the engine — and a tool's picture is
    // written into the project's attachments so its card can show it by path.
    media: {
      referenceStill: async (file, signal) =>
        loadReferenceStill(
          {
            referenceId: file.referenceId,
            inputPath: resolveWithin(await ensureProjectsDir(), file.path),
            fileName: file.fileName,
          },
          signal,
        ),
      saveToolImage: async (projectId, mediaType, bytes) =>
        writeToolImageAttachment(await ensureProjectsDir(), projectId, mediaType, bytes),
    },
    // Tell every run what it can SEE. The SDK has had a context block for this since the
    // visual index landed, and nothing ever filled it — so runs asked about on-screen
    // content while carrying no idea whether the footage was indexed, and reasoned from
    // the timeline summary instead of searching. Reads the sidecar once per run and
    // degrades to no block when it cannot.
    // Which footage is OFFLINE (ADR 0201): a linked original that moved. Only main can see
    // the disk; the run is told so it never plans an export the engine cannot read.
    offlineMediaFor: async (project) => {
      const root = await ensureProjectsDir();
      const active = await activeProject.current();
      const baseDir = active?.path === undefined ? root : path.dirname(active.path);
      return offlineAssetIds(baseDir, root, project.assets, mediaLinkIO);
    },
    visualStatusFor: createVisualStatusDigester({
      baseUrl: engineBaseUrl,
      fetchFn: electronFetch,
    }),
    // The structure of what is IN the footage, in time order. `cachedOnly` is the whole
    // point: this runs before EVERY run, and a cache miss that reached for Pegasus would
    // stall the run on a slow generative round-trip and bill for it. A cold project
    // simply gets no map block until the understanding panel or a `map_footage` call
    // warms it.
    footageMapFor: async (project) =>
      summarizeFootageMap(
        await desktopVisualIndex.footageMap({
          projectId: project.id,
          // The live edit rides along so the chapter times come back in TIMELINE
          // seconds. Without it the engine has nothing to project through and falls
          // back to each asset's own source seconds — which `map_footage` documents as
          // timeline time, so every multi-asset run was reading boundaries that do not
          // exist on the timeline. Projection is arithmetic over clips already in
          // memory: `cachedOnly` still holds and nothing new is billed.
          project: project as unknown as Record<string, unknown>,
          cachedOnly: true,
          ...visualIndexCredentials(),
        }),
      ),
    // What the PICTURE is (ADR 0175 / VU2.1). The browser session has read this since the
    // ledger landed; the desktop app never did, so on the surface this product leads with,
    // the engine measured every imported asset into a shot ledger and not one run ever read
    // a row. Every picture surface downstream — clip-row words, the PICTURE digest, the
    // facts a tool result carries, `match_color`'s readings, the transition policy's
    // measured cuts — was therefore inert in the shipping app while its tests passed.
    //
    // Scoped to the assets the TIMELINE references, like the browser's: a run edits a
    // sequence, not a library, so the read grows with the edit. Fail-soft by construction
    // (`LedgerClient` never throws), and the client caches per asset content hash, so a
    // ten-turn run costs one read and a second run on the same project costs none.
    shotLedgerFor: async (project) => {
      // Only ids the BIN holds. A clip's `assetId` may be a synthetic id — a caption, a
      // title — which resolves to no rows and is then cached as an empty entry: noise
      // in the request, and a cache slot spent on an asset that can never have facts.
      const inBin = new Set(project.assets.map((asset) => asset.id));
      const assetIds = [
        ...new Set(
          project.timeline.tracks.flatMap((track) =>
            track.clips
              .map((clip) => clip.assetId)
              .filter((id): id is string => Boolean(id) && inBin.has(id)),
          ),
        ),
      ];
      if (assetIds.length === 0) return undefined;
      const snapshot = await shotLedgerClient.snapshot({ projectId: project.id, assetIds });
      return snapshot ?? undefined;
    },
    // The within-run half of the same read (VU8). The run acquired footage of its own and
    // the engine has since measured it; `refresh` drops exactly those cache entries so the
    // re-read costs one request for them and nothing for the assets the run already knows.
    refreshShotLedgerFor: async (project, assetIds) => {
      const inBin = new Set([...project.assets.map((asset) => asset.id), ...assetIds]);
      const wanted = [...new Set(assetIds.filter((id) => inBin.has(id)))];
      if (wanted.length === 0) return undefined;
      const snapshot = await shotLedgerClient.snapshot({
        projectId: project.id,
        assetIds: [...inBin],
        refresh: wanted,
      });
      return snapshot ?? undefined;
    },
    // The frame as the editor has it now. The orientation menu saves through
    // `projectSave` → `projectCommands.write` with no debounce (App.tsx), so a run that
    // asked for 16:9 reads it at its next turn.
    projectFrameFor: (projectId) => {
      const live = projectCommands.project(projectId);
      return live === undefined ? undefined : { resolution: live.resolution, fps: live.fps };
    },
    // What this project has LEARNED — the bin digest, the latest session note, and the
    // corrections/decisions tiers (which is where an answer the editor gave the model
    // lives). The digester has existed since the memory tiers landed and nothing called
    // it, so every run started amnesiac about its own project: in a captured session the
    // editor answered the model's own framing question, and the next run re-cut the
    // montage with no crop at all because that answer died with the run that asked.
    sessionContextFor: createSessionContextDigester({
      baseUrl: engineBaseUrl,
      fetchFn: electronFetch,
    }),
    // And what the last RUN learned (P5.1). `sessionContextFor` above is the NARRATIVE
    // tier — the corrections and decisions a human recorded. This is the typed ledger,
    // which is where what the run DISCOVERED about the footage lives, and nothing carried
    // it across the run boundary before: turn 1 could spend six turns reading the
    // transcript and turn 2 started knowing none of it.
    carriedForwardFor: (conversationId, projectId) =>
      previousRunLedger.read?.(conversationId, projectId) ?? Promise.resolve(undefined),
    // The other half of that memory: something has to WRITE what the editor tells a run,
    // or the digest above has nothing new to report. Fire-and-forget, like the review
    // decisions recorded on Accept/Reject.
    rememberDecision: (projectId, note) => {
      if (projectId === '') return;
      void createMemoryRecorder({ baseUrl: engineBaseUrl, fetchFn: electronFetch })({
        projectId,
        tier: 'decisions',
        title: note.title,
        body: note.body,
      });
    },
  });
  ipcMain.handle(IpcChannels.aiStreamStart, async (event, req: unknown): Promise<string> => {
    requireLicense();
    const request = parseAiStreamRequest(req);
    const suppliedProject =
      request.project === undefined ? undefined : parseProject(request.project);
    let project =
      request.projectId === undefined ? undefined : projectCommands.project(request.projectId);
    if (
      (project !== undefined &&
        request.projectId !== undefined &&
        project.id !== request.projectId) ||
      (suppliedProject !== undefined &&
        request.projectId !== undefined &&
        suppliedProject.id !== request.projectId)
    ) {
      throw new Error('The requested AI project is not open in the authoritative host.');
    }
    const hostProject = project ?? suppliedProject;
    if (!hostProject) {
      throw new Error('The requested AI project is not open in the authoritative host.');
    }
    const currentRevision = projectCommands.revision(hostProject.id) ?? 0;
    if (
      request.projectRevision !== undefined &&
      request.projectRevision !== 0 &&
      request.projectRevision !== currentRevision
    ) {
      throw new Error(
        `AI run project revision conflict: expected ${request.projectRevision}, current ${currentRevision}.`,
      );
    }
    // The renderer's editor store is the live working document. Autosave is deliberately
    // debounced, so the host may otherwise inspect a stale project immediately after an
    // import and tell the agent that the visible media bin is empty. The supplied document
    // has already passed schema validation; refresh authority only AFTER the optimistic
    // revision check so an old renderer cannot overwrite newer host work.
    if (suppliedProject !== undefined) {
      project = mergeLiveProjectForHost(suppliedProject, project);
      if (projectCommands.revision(project.id) === undefined) {
        projectCommands.observe(project);
      } else if (!projectCommands.refresh(project, currentRevision)) {
        throw new Error('AI run project revision conflict while refreshing the live editor state.');
      }
    } else {
      project = hostProject;
    }
    const hydratedRequest: AiStreamRequest = { ...request, project };
    if (request.durableRunId === undefined) {
      return aiStreamHub.start(event.sender, hydratedRequest);
    }
    const durableRunId = request.durableRunId;
    const durableSnapshot = await runIpcHub.snapshot(event.sender, {
      runId: durableRunId,
      projectId: project.id,
    });
    if (durableSnapshot === null) {
      throw new Error('The durable AI run could not be restored.');
    }
    // PRE-FLIGHT, not a per-patch check. Under `auto_commit` the host writes every edit
    // itself, so "is this the project the GUI has open?" decides whether ANY edit this run
    // proposes can land. Asking only at commit time (below, where the same rule guards the
    // mid-run race) let a doomed run spend model tokens and METERED stock/music quota for
    // minutes before its first patch was rejected. Refuse here instead — before a single
    // provider request is made — and say which project the app is actually on.
    // Resolved once for the run: both the pre-flight below and the per-patch asset check in
    // `beforePublish` need the sandbox root, and it cannot change under a running run.
    const projectsRoot = await ensureProjectsDir();
    if (shouldAutoCommitAiDiff(durableSnapshot.patchPolicy, undefined)) {
      const target = decideCommitTarget(await activeProject.current(), project.id);
      if (!target.ok) {
        aiLog.warn('AI run refused — project is not the authoritative one', {
          runId: durableRunId,
          projectId: project.id,
          code: target.code,
        });
        throw new Error(target.reason);
      }
    }
    // The run's own record of what the HOST did with each patch it proposed
    // (`@framepilot/ai-sdk` `kernel/commit-ledger.ts`). Before this, the verdict below was
    // stamped onto the outgoing event for the UI and the run was told nothing — so its
    // ledger recorded `succeeded` for edits this process had just refused to write.
    //
    // The contract is "rule on EVERY patch exactly once": the run WAITS on each verdict, so
    // a diff that leaves here without one would hang it. Every branch of the diff arm below
    // records, `deferred` included.
    const commitLedger = new InMemoryPatchCommitLedger();
    let autoExpectedRevision = currentRevision;
    let autoCommitted = false;
    let lifecycleWriteError: unknown;
    const lifecycleWrites: Promise<unknown>[] = [];
    const durableControls = await DurableRunControls.create(
      runGatewayCoordinator,
      durableRunId,
      project.id,
      () => aiStreamHub.abortDurable(durableRunId),
    );
    return aiStreamHub.start(event.sender, hydratedRequest, {
      durableRunId,
      commitLedger,
      controls: durableControls.controls,
      effectObserver: createDurableEffectObserver(durableRunId, project.id),
      onLifecycleEvent: (stageEvent) => {
        lifecycleWrites.push(
          runGatewayCoordinator
            .recordEditorLifecycle({
              runId: durableRunId,
              projectId: project.id,
              event: stageEvent,
            })
            .catch((error: unknown) => {
              lifecycleWriteError ??= error;
            }),
        );
      },
      beforePublish: async (aiEvent) => {
        const transportEvent = prepareAiEventForTransport(aiEvent);
        if (transportEvent.type === 'diff') {
          const patch = transportEvent.edit.patch;
          await runGatewayCoordinator.recordPatchLifecycle({
            runId: durableRunId,
            projectId: project.id,
            patchId: patch.patchId,
            state: 'proposed',
            projectRevision: projectCommands.revision(project.id) ?? currentRevision,
          });
          // Committed as it arrives, on validation alone. Perceptual review runs against the
          // committed result and reports findings; it does not decide whether the edit may be
          // written, which is what used to hold every edit behind a multi-minute render.
          if (shouldAutoCommitAiDiff(durableSnapshot.patchPolicy, transportEvent.verification)) {
            // The MID-RUN race: the pre-flight above proved the project was open when the
            // run started; the user can still switch away while it works. Same rule, same
            // module, so the two readings cannot drift.
            const target = decideCommitTarget(await activeProject.current(), project.id);
            if (!target.ok) {
              commitLedger.record(patch.patchId, { state: 'stale', reason: target.reason });
              const staleEvent = {
                ...transportEvent,
                commit: { state: 'stale' as const, reason: target.reason },
              };
              await runGatewayCoordinator.recordPatchLifecycle({
                runId: durableRunId,
                projectId: project.id,
                patchId: patch.patchId,
                state: 'stale',
                reason: staleEvent.commit.reason,
              });
              const durableEvent = await runGatewayCoordinator.recordStreamEvent({
                runId: durableRunId,
                projectId: project.id,
                event: toJsonValue(staleEvent),
              });
              aiStreamHub.failDurable(durableRunId);
              return { event: staleEvent, durableSequence: durableEvent.sequence };
            }
            // The existence proof the pure tool layer cannot give (PRD §18.2 — a tool
            // touches no filesystem). `add_asset`'s schema rejects the shapes a guessing
            // model produces, but `stock/pexels/8474616.mp4` is a well-formed relative
            // media path and was still a fabrication: a captured run proposed exactly that,
            // the patch validated, and the bin would have gained a reference to nothing.
            // Every real producer (`add_stock`, `add_music`, the user's import) has already
            // written its file by the time the patch arrives, so this refuses guesses
            // without ever refusing real work.
            const unresolvable = unresolvableAddedAssets(patch, target.path, projectsRoot, {
              exists: existsSync,
            });
            if (unresolvable.length > 0) {
              const reason = describeUnresolvableAssets(unresolvable);
              commitLedger.record(patch.patchId, { state: 'stale', reason });
              aiLog.warn('AI patch refused — references media that is not on disk', {
                runId: durableRunId,
                patchId: patch.patchId,
                assets: unresolvable.map((problem) => problem.assetPath),
              });
              await runGatewayCoordinator.recordPatchLifecycle({
                runId: durableRunId,
                projectId: project.id,
                patchId: patch.patchId,
                state: 'stale',
                reason,
              });
              const refusedEvent = {
                ...transportEvent,
                commit: { state: 'stale' as const, reason },
              };
              const durableEvent = await runGatewayCoordinator.recordStreamEvent({
                runId: durableRunId,
                projectId: project.id,
                event: toJsonValue(refusedEvent),
              });
              return { event: refusedEvent, durableSequence: durableEvent.sequence };
            }
            // Captured because `committed.project` below may be a transport-compaction
            // envelope rather than a full `Project` (project-command-service.ts strips it
            // on a same-revision, non-rebased commit) — the callback always receives the
            // real thing, which is what the memory follow-up write below needs.
            let committedProject: Project | undefined;
            const committed = await projectCommands.commitPatch(
              project.id,
              autoExpectedRevision,
              patch,
              async (nextProject) => {
                committedProject = nextProject;
                projectWatcher.markSelfWrite(target.path, nextProject);
                await writeProjectFile(target.path, nextProject);
                await projectWatcher.watch(target.path);
                await recovery.snapshot({
                  path: target.path,
                  project: nextProject,
                  savedAt: Date.now(),
                });
                await activeProject.record({
                  path: target.path,
                  projectId: nextProject.id,
                  updatedAt: Date.now(),
                });
              },
              durableRunId,
            );
            if (!committed.ok) {
              // The commit path already produced a cause; SAY it. The manual commit branch
              // above has always surfaced `issues`, and this one — the agent's — did not:
              // every authoritative refusal reached the run, and the creator, as the bare
              // sentence "The proposed edit failed authoritative validation", which names
              // nothing to fix. That is the same defect shape #72 found in the turn-cap
              // branch: a reason exists at the point of refusal and is discarded one line
              // later. Run `e8cb2636` lost a whole turn to a refusal the log could not
              // explain, and the cause was sitting in `committed.issues` unread.
              const problem = committed.issues
                ?.filter((issue) => issue.severity === 'error')
                .map((issue) => issue.message)
                .join('; ');
              const reason =
                committed.code === 'revision_conflict'
                  ? 'The project changed and this edit overlaps newer work. Replan from the current revision.'
                  : (problem ?? 'The proposed edit failed authoritative validation.');
              commitLedger.record(patch.patchId, { state: 'stale', reason });
              await runGatewayCoordinator.recordPatchLifecycle({
                runId: durableRunId,
                projectId: project.id,
                patchId: patch.patchId,
                state: 'stale',
                ...(committed.currentRevision === undefined
                  ? {}
                  : { projectRevision: committed.currentRevision }),
                reason,
              });
              const staleEvent = {
                ...transportEvent,
                commit: {
                  state: 'stale' as const,
                  ...(committed.currentRevision === undefined
                    ? {}
                    : { revision: committed.currentRevision }),
                  reason,
                },
              };
              const durableEvent = await runGatewayCoordinator.recordStreamEvent({
                runId: durableRunId,
                projectId: project.id,
                event: toJsonValue(staleEvent),
              });
              aiStreamHub.failDurable(durableRunId);
              return { event: staleEvent, durableSequence: durableEvent.sequence };
            }
            commitLedger.record(patch.patchId, {
              state: 'committed',
              revision: committed.revision,
            });
            autoExpectedRevision = committed.revision;
            autoCommitted = true;
            await runGatewayCoordinator.recordPatchLifecycle({
              runId: durableRunId,
              projectId: project.id,
              patchId: patch.patchId,
              state: committed.rebased ? 'rebased' : 'committed',
              projectRevision: committed.revision,
            });
            // D10: auto-commit has no separate human accept gesture — the run's patch
            // policy already decided this patch may be written, so the write above IS
            // the acceptance. Record it as a learning signal through the same Memory
            // Store API the manual (renderer-driven) accept path uses, honestly labelled
            // `auto_applied` rather than folded in as an indistinguishable human accept.
            // This is a second, patch-less, revision-bumping write — the same shape the
            // browser path already uses for a memory-only change that carries no
            // timeline `Patch` to replay (App.tsx's "full-document autosave" fallback).
            // A failure here must never undo or fail the edit itself, which already
            // landed: log it and fall back to the project/revision as committed.
            let finalProject: unknown = committed.project;
            let finalRevision = committed.revision;
            if (committedProject) {
              const withMemory = recordAutoAcceptedMemory(committedProject, patch);
              const memoryWrite = await projectCommands.write(
                withMemory,
                committed.revision,
                async () => {
                  projectWatcher.markSelfWrite(target.path, withMemory);
                  await writeProjectFile(target.path, withMemory);
                  await projectWatcher.watch(target.path);
                  await recovery.snapshot({
                    path: target.path,
                    project: withMemory,
                    savedAt: Date.now(),
                  });
                  await activeProject.record({
                    path: target.path,
                    projectId: withMemory.id,
                    updatedAt: Date.now(),
                  });
                },
              );
              if (memoryWrite.ok) {
                finalProject = withMemory;
                finalRevision = memoryWrite.revision;
                autoExpectedRevision = memoryWrite.revision;
              } else {
                aiLog.warn('AI memory write for an auto-applied accept failed; the edit stands', {
                  runId: durableRunId,
                  patchId: patch.patchId,
                  code: memoryWrite.code,
                });
              }
            }
            indexProjectBrain(committed.project.id, target.path);
            event.sender.send(IpcChannels.projectChanged, {
              path: target.path,
              project: finalProject,
              revision: finalRevision,
            } satisfies ProjectChangedEvent);
            const committedEvent = {
              ...transportEvent,
              commit: {
                state: 'committed' as const,
                revision: finalRevision,
                rebased: committed.rebased,
              },
            };
            const durableEvent = await runGatewayCoordinator.recordStreamEvent({
              runId: durableRunId,
              projectId: project.id,
              event: toJsonValue(committedEvent),
            });
            return { event: committedEvent, durableSequence: durableEvent.sequence };
          }
        }
        // EVERY diff leaves here with a verdict. The run waits on one (see the ledger's
        // `settled`), so a patch this arm declined to decide — a `review`-policy run, where
        // the renderer applies — must say `deferred` rather than nothing at all. Silence
        // would not read as approval; it would read as "not yet", forever.
        if (transportEvent.type === 'diff') {
          const patchId = transportEvent.edit.patch.patchId;
          if (commitLedger.outcomeFor(patchId) === undefined) {
            commitLedger.record(patchId, { state: 'deferred' });
          }
        }
        const durableEvent = await runGatewayCoordinator.recordStreamEvent({
          runId: durableRunId,
          projectId: project.id,
          event: toJsonValue(transportEvent),
        });
        return { event: transportEvent, durableSequence: durableEvent.sequence };
      },
      onSettled: async (settlement) => {
        await Promise.all(lifecycleWrites);
        durableControls.close();
        // A failed lifecycle write is an audit gap, not a reason to leave the run
        // alive. Throwing here skipped `complete`, and the hub only logs what
        // `onSettled` throws — so one failed `recordEditorLifecycle` left a finished
        // run non-terminal, to be picked up again by `reconcileInterruptedRuns` on
        // the next launch and presented to the user as interrupted work. Record the
        // gap and settle the run, which is the state that is actually true.
        if (lifecycleWriteError !== undefined) {
          aiLog.error('editor lifecycle write failed; settling the run regardless', {
            runId: durableRunId,
            error:
              lifecycleWriteError instanceof Error
                ? lifecycleWriteError.message
                : String(lifecycleWriteError),
          });
        }
        await runGatewayCoordinator.complete({
          runId: durableRunId,
          projectId: project.id,
          status: settlement.status,
          outcome: {
            kind:
              settlement.status === 'completed'
                ? autoCommitted
                  ? 'completed_with_changes'
                  : 'completed_no_changes'
                : settlement.kind === 'completed'
                  ? 'failed'
                  : settlement.kind,
            source: settlement.source,
            changed: autoCommitted,
            warnings: [],
            ...(settlement.reason === undefined ? {} : { reason: settlement.reason }),
          },
        });
      },
    });
  });
  ipcMain.on(IpcChannels.aiStreamAbort, (event, requestId: unknown) =>
    aiStreamHub.abort(event.sender, requestId),
  );
  ipcMain.on(IpcChannels.aiStreamAnswer, (event, requestId: unknown, answer: unknown) =>
    aiStreamHub.answer(event.sender, requestId, answer),
  );

  // Durable orchestration protocol v1. The run gateway is authoritative for
  // commands, snapshots, replay, and live publication; renderer state is only a
  // projection. Storage stays under Electron userData, separate from project media.
  const runStore = new RunStore(
    new FileRunStoreIO(path.join(app.getPath('userData'), 'orchestration')),
  );
  const runGatewayCoordinator = new RunCoordinator(runStore);
  // The store exists now, so the AI hub's previous-run lookup can be served (P5.1).
  previousRunLedger.read = (conversationId, projectId) =>
    runGatewayCoordinator.latestWorkingStateFor(conversationId, projectId);
  const runGateway = new RunGateway(runGatewayCoordinator);
  const runIpcHub = new RunIpcHub(runGateway, IpcChannels.runEvent);
  // Close out any run left "in progress" by a previous session that crashed, was
  // hard-killed, or quit before its durable settlement landed. Without this a
  // renderer that recovers such a run re-subscribes to a producer that no longer
  // exists and hangs on "Stop" forever. Fire-and-forget: the terminal event it
  // writes is published, so a recovery subscription started before OR after this
  // completes still receives it. A failure here must never block startup.
  void runGatewayCoordinator
    .reconcileInterruptedRuns()
    // Retention runs only AFTER reconciliation, so nothing still open can be deleted.
    // Without it the run log grows for the life of the install and every startup pays
    // to enumerate it; a failure here is housekeeping, never a reason to block launch.
    .then(() => runStore.prune())
    .catch((error: unknown) => {
      aiLog.warn('startup run reconciliation failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  // Readable head kept in a recorded key; the contract's cap is `MAX_IDENTITY_KEY_CHARS`
  // (`run-contracts.ts`'s `identityKeySchema`). 4 fewer than `MAX_IDENTITY_KEY_CHARS -
  // KEY_DIGEST_CHARS` on purpose: this is the last-resort safety net regardless of what
  // upstream producers' own sub-budgets chose, so it stays conservative rather than
  // exact.
  const RECORDED_KEY_CHARS = MAX_IDENTITY_KEY_CHARS - KEY_DIGEST_CHARS - 4;
  const createDurableEffectObserver = (runId: string, projectId: string): EffectRuntimeObserver => {
    const legacyIds = new WeakMap<object, string>();
    // The run contract caps a recorded key at 256 characters, and a snapshot that
    // breaches it fails to parse — which fails the run after its edits have applied.
    // Producers bound their own keys; this is the boundary that the cap is actually
    // enforced at, so it holds the line for every future producer too.
    const recordedKey = (key: string): string => boundedKeySegment(key, RECORDED_KEY_CHARS);
    const identity = (
      effect: RuntimeEffect,
    ): { effectId: string; taskId: string; idempotencyKey: string } => {
      if (
        effect.kind !== 'host_tool' &&
        effect.kind !== 'model' &&
        effect.kind !== 'model_stream'
      ) {
        return {
          effectId: effect.control.effectId,
          taskId: effect.control.taskId,
          idempotencyKey: recordedKey(effect.control.idempotencyKey),
        };
      }
      let effectId = legacyIds.get(effect);
      if (effectId === undefined) {
        effectId = effect.kind === 'host_tool' ? effect.call.id : randomUUID();
        legacyIds.set(effect, effectId);
      }
      return {
        effectId,
        taskId: 'compatibility-stream',
        idempotencyKey: recordedKey(idempotencyKeyFor(effect) ?? effectId),
      };
    };
    // `JsonValueSchema.parse` walks a recursive lazy union over EVERY node, so it must
    // only ever see a value that is already bounded — see `effect-record.ts` for the
    // 34 MB-per-tool-call blow-up that recording raw effects/results used to cause.
    const asJson = (value: JsonValue) => JsonValueSchema.parse(value);
    const record = async (
      effect: RuntimeEffect,
      phase: 'requested' | 'settled' | 'failed',
      value: JsonValue,
    ): Promise<void> => {
      const ids = identity(effect);
      await runGatewayCoordinator.recordRuntimeEffect({
        runId,
        projectId,
        ...ids,
        effectKind: effect.kind,
        phase,
        ...(phase === 'requested' ? { detail: asJson(value) } : { outcome: asJson(value) }),
      });
    };
    return {
      onRequested: (effect) => record(effect, 'requested', describeRuntimeEffect(effect)),
      onSettled: (effect, result: EffectResult) =>
        record(effect, 'settled', describeEffectResult(result)),
      onFailed: (effect, error) =>
        record(effect, 'failed', {
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
        }),
    };
  };
  ipcMain.handle(IpcChannels.runStart, (event, request: unknown): Promise<DurableRunAccepted> => {
    requireLicense();
    return runIpcHub.start(event.sender, request);
  });
  ipcMain.handle(IpcChannels.runCommand, (event, request: unknown): Promise<DurableRunAccepted> => {
    requireLicense();
    return runIpcHub.command(event.sender, request);
  });
  ipcMain.handle(
    IpcChannels.runSnapshot,
    (event, request: unknown): Promise<DurableRunSnapshot | null> => {
      requireLicense();
      return runIpcHub.snapshot(event.sender, request);
    },
  );
  ipcMain.handle(
    IpcChannels.runSubscribe,
    (event, request: unknown): Promise<DurableRunSubscription> => {
      requireLicense();
      return runIpcHub.subscribe(event.sender, request);
    },
  );
  ipcMain.on(IpcChannels.runUnsubscribe, (event, subscriptionId: unknown) =>
    runIpcHub.unsubscribe(event.sender, subscriptionId),
  );
  ipcMain.on(IpcChannels.runAck, (event, request: unknown) =>
    runIpcHub.acknowledge(event.sender, request),
  );
  app.on('before-quit', () => {
    aiStreamHub.abortAll();
    runIpcHub.close();
    // Background enrolment is an optimization; nothing waits on it, and letting it keep
    // calling a sidecar that is being shut down is how a quit turns into a hang.
    enrolmentShutdown.abort();
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    // Floor for the workspace shell's rail-clamp math (packages/ui/src/WorkspaceShell/
    // useRailLayout.ts's MIN_STAGE_WIDTH + both rails' min widths + splitter): below
    // this the layout has no more slack to give and the stage would get crushed.
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0e0e12',
    // Startup polish (H15): keep the window hidden until the renderer has
    // painted its first frame, so launch shows one composed dark frame —
    // never an empty window that later pops to content.
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // CommonJS preload (`preload.cjs`) — required because `sandbox: true`
      // cannot load an ES-module preload. See electron/preload.cts.
      preload: path.join(dirname, 'preload.cjs'),
    },
  });

  window.once('ready-to-show', () => window.show());

  // Diagnostic: if the preload bridge fails to load (e.g. an ESM/sandbox
  // mismatch), `window.framepilot` is never exposed and the renderer silently
  // falls back to its in-browser mock AI provider. Surface that failure loudly.
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    aiLog.error('preload failed to load', { preloadPath, error: errorMessage(error) });
  });

  // Renderer `<a target="_blank">` links (e.g. pricing, docs) have no default
  // destination in a sandboxed BrowserWindow — deny the in-app popup and hand
  // https links to the OS browser instead, so external links actually navigate
  // anywhere. Anything not https is denied outright (no window, no external open).
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (app.isPackaged) {
    void window.loadFile(path.join(dirname, '../renderer/index.html'));
  } else {
    // Vite serves pre-bundled deps as `immutable`, and Electron's HTTP cache persists them
    // across dev runs. After Vite re-optimizes, a cached dep still imports a chunk that no
    // longer exists, the module graph fails, and the window stays black. Only the HTTP
    // cache is cleared; localStorage/IndexedDB are untouched.
    void window.webContents.session
      .clearCache()
      .catch((error: unknown) => {
        aiLog.warn('dev http cache clear failed', { error: errorMessage(error) });
      })
      .then(() => window.loadURL(DEV_SERVER_URL));
  }

  // The watcher pushes live external changes to this window; clear the reference
  // when it closes so a stale `webContents.send` is never attempted.
  mainWindow = window;
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  return window;
}

// The custom media scheme must be registered as privileged BEFORE `app` is ready
// (Electron requirement) so it supports streaming/range requests for <video>.
protocol.registerSchemesAsPrivileged([
  {
    scheme: FP_MEDIA_SCHEME,
    // corsEnabled: the WebCodecs monitor fetch()es media cross-origin from the renderer.
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

/**
 * Harden the renderer session (Phase 8 audit finding 3.2):
 *  - serve a strict CSP header on every renderer response, and
 *  - register the `fp-media://` handler that resolves each request inside the
 *    projects sandbox before streaming the file (so the renderer can never read
 *    media outside the projects folder, and `file://` is no longer used).
 */
function hardenRendererSession(): void {
  const csp = buildCsp(engineBaseUrl, app.isPackaged ? undefined : DEV_SERVER_URL);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });

  const projectsRoot = resolveProjectsDir(process.env, app.getPath('documents'));
  // The renderer's own origin: the Vite server in dev, file:// (sent as `null`) when packaged.
  const rendererOrigins = app.isPackaged ? ['file://', 'null'] : [DEV_SERVER_URL];
  protocol.handle(FP_MEDIA_SCHEME, async (request) => {
    const cors = mediaCorsHeaders(request.headers.get('Origin'), rendererOrigins);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const requested = pathFromMediaUrl(request.url);
      // Containment: reject any media path outside the projects sandbox. Read-only, so a clip
      // linked in place (ADR 0201) is served too; nothing here ever writes.
      const safePath = resolveMediaWithin(projectsRoot, requested);
      const { size } = await stat(safePath);
      const contentType = mediaContentType(safePath);
      // Honour Range requests so the renderer's <video>/<audio> can stream and
      // seek instead of stalling after its initial buffer (~2s in). A ranged
      // request gets a 206 over just the requested byte slice; otherwise the
      // whole file streams with 200, both advertising `Accept-Ranges: bytes`.
      const range = parseByteRange(request.headers.get('Range'), size);
      if (range) {
        const { start, end } = range;
        const body = Readable.toWeb(
          createReadStream(safePath, { start, end }),
        ) as ReadableStream<Uint8Array>;
        return new Response(body, {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Accept-Ranges': 'bytes',
            ...cors,
          },
        });
      }
      const body = Readable.toWeb(createReadStream(safePath)) as ReadableStream<Uint8Array>;
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(size),
          'Accept-Ranges': 'bytes',
          ...cors,
        },
      });
    } catch (error) {
      aiLog.error('fp-media request denied', { error: errorMessage(error) });
      return new Response('Forbidden', { status: 403, headers: cors });
    }
  });
}

/**
 * The opt-in local telemetry, once {@link setupTelemetry} has run; services that count their own
 * events (sticker adds and failures) read it lazily. A no-op while telemetry is off.
 */
let appTelemetry: LocalTelemetry | null = null;

/** The user's stored choice, owned by {@link setupTelemetry} and read by its IPC handlers. */
let telemetryPreference: TelemetryPreferenceStore | null = null;

/** Where the local records are appended; shown to the user in Settings → Privacy. */
let telemetryLogPath = '';

/**
 * Wire opt-in, local-first crash telemetry (plan Phase 8). Off unless the user turned it on in
 * Settings → Privacy (or set `FRAMEPILOT_TELEMETRY=1` before ever choosing); when on, crash
 * records are appended as JSON lines to `telemetry.log` under the app's userData dir. No
 * network, ever.
 *
 * The process-level handlers are registered WHATEVER the switch says, and `LocalTelemetry`
 * decides per call whether to write. Registering them conditionally meant that turning
 * recording on only took effect at the next launch — the one moment a user enabling a crash log
 * is least likely to wait for, since they are usually enabling it to catch a crash they just
 * saw.
 */
function setupTelemetry(): void {
  const preference = new TelemetryPreferenceStore(
    path.join(app.getPath('userData'), 'telemetry-preference.json'),
    process.env,
  );
  telemetryLogPath = path.join(app.getPath('userData'), 'telemetry.log');
  const telemetry = new LocalTelemetry({
    enabled: preference.enabled(),
    now: () => Date.now(),
    sink: (line) => appendFileSync(telemetryLogPath, `${line}\n`),
  });
  appTelemetry = telemetry;
  telemetryPreference = preference;
  process.on('uncaughtException', (error) => telemetry.recordCrash(error));
  process.on('unhandledRejection', (reason) => telemetry.recordCrash(reason));
  app.on('render-process-gone', (_event, _wc, details) =>
    telemetry.recordEvent('render_process_gone', { reason: details.reason }),
  );
  telemetry.recordEvent('app_started');
}

/** The telemetry state the renderer may see: the switch and the file, never a record. */
function telemetryState(): TelemetryPreferenceWire {
  return { enabled: appTelemetry?.isEnabled() ?? false, logPath: telemetryLogPath };
}

/**
 * One block of the packaged `package.json`, where the release workflow bakes the settings a
 * double-clicked app cannot get from an environment it never inherits (`extraMetadata.*`).
 *
 * @param block - The top-level key, e.g. `framepilotLicense`.
 * @returns The block, or undefined in a dev build and on any read/parse failure.
 */
function readPackagedMetadata<T>(block: string): T | undefined {
  try {
    const raw = readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf-8');
    const manifest = JSON.parse(raw) as Record<string, T | undefined>;
    return manifest[block];
  } catch (error) {
    aiLog.error('could not read the packaged build settings', {
      block,
      error: errorMessage(error),
    });
    return undefined;
  }
}

/** The `framepilotLicense` block the release workflow writes into the packaged package.json. */
function readPackagedLicenseMetadata(): PackagedLicenseMetadata | undefined {
  return readPackagedMetadata<PackagedLicenseMetadata>('framepilotLicense');
}

/**
 * In packaged builds, check the update feed (configured in electron-builder.yml)
 * via electron-updater, and when a newer version exists offer the user its release
 * page. Dynamically imported so the dependency is only loaded in the packaged app,
 * never in dev/tests. Failures are logged, never fatal.
 */
async function checkForUpdates(): Promise<void> {
  if (!app.isPackaged) return;
  const channel = resolveUpdateChannel(process.env);
  try {
    const { autoUpdater } = await import('electron-updater');
    const provider = createAutoUpdaterProvider(autoUpdater as unknown as AutoUpdaterLike);
    const result = await provider.checkForUpdates(channel);
    aiLog.action('update check', {
      channel,
      updateAvailable: result.updateAvailable,
      version: result.updateAvailable ? result.version : undefined,
    });
    if (result.updateAvailable && result.version !== null) {
      await offerUpdateDownload(result.version);
    }
  } catch (error) {
    aiLog.error('update check failed', { error: errorMessage(error) });
  }
}

/** Prompt for `version` and open its release page, read from the packaged feed config. */
async function offerUpdateDownload(version: string): Promise<void> {
  const feedConfigPath = path.join(process.resourcesPath, 'app-update.yml');
  const feedUrl = readFeedUrl(readFileSync(feedConfigPath, 'utf-8'));
  const releasePage = feedUrl === null ? null : releasePageFromFeedUrl(feedUrl);
  if (releasePage === null) {
    aiLog.warn('update available but the feed is not a GitHub release page', { feedUrl });
    return;
  }
  const parent = BrowserWindow.getAllWindows()[0];
  const opened = await notifyUpdateAvailable(version, releasePage, {
    showMessageBox: (options) =>
      parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options),
    openExternal: (url) => shell.openExternal(url),
  });
  aiLog.action('update prompt answered', { version, opened });
}

void app.whenReady().then(async () => {
  aiLog.action('startup', {
    updateChannel: resolveUpdateChannel(process.env),
    // Report the provider this launch will actually USE, which is the one persisted by
    // Settings → AI in `ai-config.json`; `FRAMEPILOT_AI_PROVIDER` is only its fallback
    // (see `registerIpcHandlers`). Reading the env var alone made every desktop launch
    // announce `mock` — the env var is not set in the packaged app or in `desktop:dev` —
    // while the app went on to call the configured provider. The one line whose job is to
    // say what the AI layer is doing was the one line guaranteed to be wrong.
    aiProvider: new AiConfigStore(
      path.join(app.getPath('userData'), 'ai-config.json'),
      undefined,
      osSecretCrypto,
    ).activeProvider(),
  });

  setupTelemetry();
  // P5.3: anything the PREVIOUS run left behind — an engine and its ffmpeg children after
  // a crash or a force-quit — is killed before this launch spawns its own. Without it the
  // orphan keeps its port and its cores, and the new sidecar cannot bind. Only pids this
  // app recorded are touched, and each is checked for liveness first: a pid gets reused,
  // and killing a stranger's process because it inherited a number is the worse failure.
  const swept = processes.sweepOrphans();
  if (swept.length > 0) {
    aiLog.action('swept orphaned children from a previous run', {
      count: swept.length,
      owners: swept.map((child) => child.owner),
    });
  }
  hardenRendererSession();
  await projectCommands.restore();
  registerIpcHandlers();
  createWindow();
  // Capability Pack initialization starts the sidecar after resolving optional runtime paths.
  // Check for updates in the background (packaged builds only).
  void checkForUpdates();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  sidecar.stop();
  // The registry is the backstop, not a replacement for the owners above: anything they
  // forgot — or a child registered by code written after this handler — still dies here.
  processes.terminateAll();
  projectWatcher.stop();
  // A clean quit clears the recovery snapshot; a crash leaves it for next launch.
  void recovery.clear();
});
