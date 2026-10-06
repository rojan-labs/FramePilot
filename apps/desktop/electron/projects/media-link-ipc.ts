/**
 * IPC for media linked in place (ADR 0201): link on import, offline status, relink.
 *
 * Every path the renderer sends is untrusted. The source of a link is re-validated by
 * {@link linkMediaFile} (an existing video, audio or image file), status and relink resolve
 * asset paths through the read-only media resolver, and the file a relink uses is always the
 * one main's own dialog returned.
 */
import path from 'node:path';
import {
  createLogger,
  type MediaLinkResult,
  type MediaRelinkCandidate,
  type MediaRelinkResult,
  type MediaStatusResult,
} from '@framepilot/shared-types';
import { IpcChannels } from '../ipc/contract.js';
import {
  linkMediaFile,
  MediaLinkError,
  mediaStatus,
  relinkOfflineMedia,
  type MediaLinkIO,
  type RelinkDependencies,
} from './media-link.js';

const log = createLogger('desktop:media-link-ipc');

/** The slice of `ipcMain` this registers on, so tests can drive the handlers directly. */
export interface MediaLinkIpcMain {
  handle(channel: string, listener: (event: unknown, request: unknown) => unknown): void;
}

export interface MediaLinkIpcDependencies extends RelinkDependencies {
  readonly ipcMain: MediaLinkIpcMain;
  /** The sandbox root, created if needed. */
  readonly projectsRoot: () => Promise<string>;
  /** The open project's file, whose folder asset paths are relative to; `null` before a save. */
  readonly activeProjectPath: () => Promise<string | null>;
  readonly io: MediaLinkIO;
}

/** Asset paths are relative to the project file's folder; unsaved projects live in the root. */
async function projectBaseDir(
  dependencies: MediaLinkIpcDependencies,
  root: string,
): Promise<string> {
  const projectPath = await dependencies.activeProjectPath();
  return projectPath === null ? root : path.dirname(projectPath);
}

function candidate(input: unknown): MediaRelinkCandidate | null {
  if (typeof input !== 'object' || input === null) return null;
  const { path: assetPath, kind, durationSeconds } = input as Record<string, unknown>;
  if (typeof assetPath !== 'string' || assetPath === '') return null;
  if (kind !== 'video' && kind !== 'audio' && kind !== 'image') return null;
  return {
    path: assetPath,
    kind,
    ...(typeof durationSeconds === 'number' && Number.isFinite(durationSeconds)
      ? { durationSeconds }
      : {}),
  };
}

const failure = (error: unknown): string =>
  error instanceof MediaLinkError ? error.message : 'FramePilot could not reach that file.';

/** Register `mediaLink`, `mediaStatus` and `mediaRelink`. */
export function registerMediaLinkIpc(dependencies: MediaLinkIpcDependencies): void {
  const { ipcMain, io } = dependencies;

  ipcMain.handle(IpcChannels.mediaLink, async (_event, input): Promise<MediaLinkResult> => {
    const request = (input ?? {}) as { projectId?: unknown; sourcePath?: unknown };
    if (typeof request.projectId !== 'string') return { ok: false, error: 'No project is open.' };
    try {
      const placed = await linkMediaFile(
        await dependencies.projectsRoot(),
        request.projectId,
        request.sourcePath,
        io,
      );
      return { ok: true, ...placed };
    } catch (error) {
      if (!(error instanceof MediaLinkError)) {
        log.error('media link failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return { ok: false, error: failure(error) };
    }
  });

  ipcMain.handle(IpcChannels.mediaStatus, async (_event, input): Promise<MediaStatusResult> => {
    const assetPaths = (input as { assetPaths?: unknown } | null)?.assetPaths;
    if (!Array.isArray(assetPaths)) return { ok: false, error: 'Invalid media status request.' };
    try {
      const root = await dependencies.projectsRoot();
      const entries = await mediaStatus(
        await projectBaseDir(dependencies, root),
        root,
        assetPaths,
        io,
      );
      return { ok: true, entries };
    } catch (error) {
      log.error('media status failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { ok: false, error: 'FramePilot could not check the media files.' };
    }
  });

  ipcMain.handle(IpcChannels.mediaRelink, async (_event, input): Promise<MediaRelinkResult> => {
    const request = (input ?? {}) as { target?: unknown; others?: unknown };
    const target = candidate(request.target);
    if (target === null) return { ok: false, error: 'Choose an offline clip to relink.' };
    const others = Array.isArray(request.others)
      ? request.others
          .map(candidate)
          .filter((value): value is MediaRelinkCandidate => value !== null)
      : [];
    try {
      const root = await dependencies.projectsRoot();
      return await relinkOfflineMedia(
        await projectBaseDir(dependencies, root),
        root,
        target,
        others,
        io,
        dependencies,
      );
    } catch (error) {
      log.error('media relink failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { ok: false, error: 'The relink did not finish. The clip is still offline.' };
    }
  });
}
