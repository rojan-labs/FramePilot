/**
 * @framepilot/mcp-server/session — the stateful editing session behind the MCP host.
 *
 * An external AI agent drives editing through this object. It is the boundary
 * that keeps every mutation inside FramePilot's five invariants (AGENTS.md §1):
 *
 *   tool call → typed Operation[] → assembled Patch → validatePatch → apply →
 *   atomic save
 *
 * The session never lets the agent mutate the project JSON directly: a mutating
 * tool only produces typed operations, which are assembled into a reviewable,
 * reversible patch and validated *before* being applied. Reads/actions/mutations
 * all run against a {@link ToolContext} scoped to the open project. File access is
 * sandboxed to the projects root via {@link resolveWithin}.
 */
import {
  type AnyOperation,
  type EditHistory,
  type HistoryEntry,
  type Patch,
  type TimelineDiff,
  type ValidationResult,
  canRedo,
  canUndo,
  DEFAULT_DURABLE_HISTORY_LIMITS,
  commitProjectPatch,
  fromPersistedHistory,
  redoProject,
  toPersistedHistory,
  undoProject,
} from '@framepilot/editor-core';
import {
  BUNDLED_SKILLS,
  NothingToChangeError,
  TOOL_REGISTRY,
  type ToolContext,
  assembleEdit,
  getTool,
  skillsByName,
  skillsOnOffer,
  withToolInputContract,
} from '@framepilot/ai-sdk';
import { TranscriptWordSchema, type Project } from '@framepilot/timeline-schema';
import {
  isProjectFileConflictError,
  readProjectFile,
  writeProjectFile,
} from '@framepilot/timeline-schema/file';
import {
  activePointerPath,
  isActivePointer,
  resolveProjectsRoot,
} from '@framepilot/shared-types/projects-root';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveMediaWithin, resolveWithin } from './safety.js';
import { servableOverMcp } from './tools.js';

/** The bundled skills an MCP client can act on; see `EditorSession#context`. */
const MCP_SKILLS = skillsByName(
  skillsOnOffer(
    BUNDLED_SKILLS,
    new Set(TOOL_REGISTRY.filter((tool) => !servableOverMcp(tool)).map((tool) => tool.name)),
  ),
);

/**
 * Host-only tools whose reason is not "live editor state": what the agent should do instead.
 * `add_sticker` needs the desktop app to copy the sticker file into the project; nothing here does.
 */
const HOST_ONLY_REASONS: Readonly<Record<string, string>> = {
  add_sticker:
    'Stickers are copied into the project by the FramePilot desktop app, and this connection cannot place one. Draw a callout or an icon with add_shape instead, or add the sticker in the app.',
};

/** Why a tool call could not be honoured — the tool boundary gate (PRD §8.3). */
export type SessionErrorCode =
  | 'unknown_tool'
  | 'unavailable_tool'
  | 'invalid_args'
  /** The timeline already meets the request. An answer, not a failure: `dispatch.ts` reports it so. */
  | 'nothing_to_change'
  | 'unsafe_path'
  | 'no_project'
  /** The tool needs a human at FramePilot's own UI, which this surface cannot provide. */
  | 'host_ui_only'
  /** The on-disk project file changed since it was loaded (lost-update guard). */
  | 'conflict';

/** A typed failure an agent can act on (mirrors ai-sdk `ToolInvocationError`). */
export class SessionError extends Error {
  public constructor(
    public readonly code: SessionErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'SessionError';
  }
}

/** Outcome of {@link EditorSession.runTool}, discriminated by the tool's kind. */
export type RunToolResult =
  | { readonly kind: 'read'; readonly data: unknown }
  /** A side-effecting request (render/export) the host performs — no patch. */
  | { readonly kind: 'action'; readonly name: string }
  /**
   * An ffmpeg-backed analysis (analyze_silence/detect_scenes/detect_beats) the host runs
   * against the media via the engine sidecar — no patch. `args` are the
   * schema-validated tool arguments to forward.
   */
  | { readonly kind: 'analysis'; readonly name: string; readonly args: Record<string, unknown> }
  | {
      readonly kind: 'mutate';
      /** False when the patch failed validation; the timeline is left untouched. */
      readonly applied: boolean;
      readonly patch: Patch;
      readonly validation: ValidationResult;
      /** Present only when applied (so the agent can show before/after). */
      readonly diff?: TimelineDiff;
    };

/** Snapshot of the open project returned to the agent after a change. */
export interface SessionState {
  readonly path: string;
  readonly project: Project;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyLength: number;
}

interface OpenProject {
  path: string;
  project: Project;
  history: EditHistory;
}

export class EditorSession {
  private open: OpenProject | null = null;

  /**
   * @param projectsRoot - The sandbox root every project path must resolve inside
   *   (typically `FRAMEPILOT_PROJECTS_ROOT`). Must exist on disk.
   */
  public constructor(private readonly projectsRoot: string) {}

  private require(): OpenProject {
    if (!this.open) {
      throw new SessionError('no_project', 'No project is open. Call open_project first.');
    }
    return this.open;
  }

  private snapshot(open: OpenProject): SessionState {
    return {
      path: open.path,
      project: open.project,
      canUndo: canUndo(open.history),
      canRedo: canRedo(open.history),
      historyLength: open.history.cursor,
    };
  }

  private context(open: OpenProject): ToolContext {
    // Bundled skills (ADR 0057) so `load_skill` serves the same playbooks over MCP
    // as it does in the desktop/web orchestrator — less any playbook whose every tool this
    // surface cannot serve (the masking one: all `hostUiOnly`), which would only send an MCP
    // client to tools it cannot call. Nor can it place a sticker (no materialiser copies one
    // into the project here), so `search_elements` offers shapes only and says why.
    return { project: open.project, skills: MCP_SKILLS, placesStickers: false };
  }

  /** Open a `project.fp.json` (sandbox-checked) and make it the active project. */
  public async openProject(path: string): Promise<SessionState> {
    return this.loadInto(resolveWithin(this.projectsRoot, path));
  }

  /**
   * Load an already-resolved, absolute project path into the session. Both callers
   * sandbox-check the path through {@link resolveWithin} first: {@link openProject}
   * checks an agent-supplied path, {@link openActiveProject} checks the app-authored
   * active-pointer target. Neither can escape the projects root.
   */
  private async loadInto(resolved: string): Promise<SessionState> {
    // A successful `readProjectFile` is also what arms the writer's lost-update guard:
    // it records the exact bytes it parsed as this process's publish baseline, so a save
    // that would overwrite someone else's newer edit is refused rather than silently
    // clobbering it. See `@framepilot/timeline-schema/file`.
    const project = await readProjectFile(resolved);
    // `history` is persisted as our own editor-core HistoryEntry objects (the
    // schema types it as unknown[]), so undo/redo survives a reload.
    const history = fromPersistedHistory(project.history as HistoryEntry[]);
    this.open = { path: resolved, project, history };
    return this.snapshot(this.open);
  }

  /**
   * Open the project the FramePilot desktop app currently has open, by reading the
   * active-project pointer the app maintains at `<projectsRoot>/.framepilot-active.json`.
   * This is what lets an external agent edit the user's open project without
   * guessing a path — and, crucially, edit the *right* project so the GUI reflects
   * the change live (the desktop file-watcher reloads the open file on external save).
   *
   * The pointer is **NOT** blindly trusted. It is a locally-writable file, so any
   * process that can write it could otherwise coerce the session into opening — and
   * then, via {@link saveProject}, OVERWRITING — an arbitrary absolute path. The
   * pointer's target is therefore resolved through {@link resolveWithin} against the
   * projects root, exactly like an agent-supplied path: it may name any project
   * inside the sandbox (relative or absolute) but cannot escape it. A project the
   * user opened from outside the root must be opened explicitly (and is sandbox-
   * rejected there too) — the sandbox is the single containment rule for every path.
   *
   * @throws {SessionError} `no_project` when no/corrupt pointer exists;
   *   `unsafe_path` when the pointer names a target outside the projects sandbox.
   */
  public async openActiveProject(): Promise<SessionState> {
    const pointer = await this.readActivePointer();
    if (!pointer) {
      throw new SessionError(
        'no_project',
        'No active project. Open a project in the FramePilot app, or call open_project with a path.',
      );
    }
    let target: string;
    try {
      target = resolveWithin(this.projectsRoot, pointer.path);
    } catch (cause) {
      // resolveWithin only throws PathTraversalError; surface it as a typed error so
      // a poisoned pointer cannot coerce the session outside the sandbox.
      throw new SessionError(
        'unsafe_path',
        `Active-project pointer escapes the projects sandbox: ${pointer.path}`,
        { cause },
      );
    }
    return this.loadInto(target);
  }

  /**
   * Ensure a project is open, falling back to the app's active project. Callers
   * that need an open project (save/undo/redo/history and every mutating/read tool)
   * use this so an agent can start editing without an explicit open_project call.
   */
  public async ensureOpenProject(): Promise<void> {
    if (this.open) return;
    await this.openActiveProject();
  }

  /** Read + validate the active-project pointer, or null when absent/corrupt. */
  private async readActivePointer() {
    try {
      const raw = await readFile(activePointerPath(this.projectsRoot), 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      return isActivePointer(parsed) ? parsed : null;
    } catch {
      // Missing file, unreadable, or malformed JSON — treat as "no active project".
      return null;
    }
  }

  /**
   * Save the active project atomically. Persists the current timeline and patch
   * history. Originals are never touched (invariant 1).
   *
   * @param path - Optional target inside the sandbox; defaults to the open path.
   */
  public async saveProject(path?: string): Promise<SessionState> {
    const open = this.require();
    // `open.path` is always set once a project is open, and resolveWithin returns
    // a non-empty path, so `target` is always a valid destination.
    const target = path ? resolveWithin(this.projectsRoot, path) : open.path;
    // Bound the persisted undo suffix exactly like the desktop and renderer save
    // paths do. Without the limits argument `toPersistedHistory` keeps EVERY applied
    // entry, which is how a project file reached 383 MB of history and made the
    // desktop app abort on open; the live in-session history stays complete.
    const toSave: Project = {
      ...open.project,
      history: toPersistedHistory(open.history, DEFAULT_DURABLE_HISTORY_LIMITS),
    };
    // The lost-update guard lives in the writer itself (`@framepilot/timeline-schema/file`),
    // not here. The session used to re-read the target and compare it to a baseline BEFORE
    // calling the writer, which left a wide window: the desktop app could publish its own
    // save in between the check and our rename, and we would overwrite it anyway. The
    // writer performs the same compare-and-swap immediately before its rename, and — unlike
    // a session-local baseline — it also protects the "save as" path once this process has
    // read that target, and the desktop process, which had no on-disk guard at all.
    try {
      await writeProjectFile(target, toSave);
    } catch (cause) {
      if (!isProjectFileConflictError(cause)) throw cause;
      // `dispatch.ts` renders a SessionError as `[code] message`, so the retry instructions
      // have to be IN the message or the agent never sees them.
      throw new SessionError(
        'conflict',
        `${cause.message} Call open_project (or open the active project) to reload the ` +
          `current file, re-apply your edits with the editing tools, then save again.`,
        { cause },
      );
    }
    open.path = target;
    open.project = toSave;
    return this.snapshot(open);
  }

  /**
   * Validate and run a registered tool against the open project.
   *
   * Mutating tools assemble a validated, reversible patch and apply it (recording
   * undo); a patch that fails validation is returned with `applied: false` and
   * leaves the timeline untouched. Read tools return data; action tools are
   * surfaced for the host to perform.
   *
   * @throws {SessionError} for unknown/unavailable tools, invalid args, or no open project.
   */
  public runTool(name: string, rawArgs: unknown): RunToolResult {
    const open = this.require();
    const registered = getTool(name);
    if (!registered) throw new SessionError('unknown_tool', `Unknown tool: ${name}`);
    if (!registered.available) {
      throw new SessionError(
        'unavailable_tool',
        `Tool "${name}" is registered but its engine is not available yet.`,
      );
    }
    // `hostUiOnly` tools depend on live editor interaction state — the selection, playhead, and
    // source-monitor snapshot a human is looking at. This surface has no such snapshot, so the
    // tool list omits them. Refuse them here too: hiding a tool from the advertised list is not
    // enforcement when any client can still name it directly.
    if (!servableOverMcp(registered)) {
      throw new SessionError(
        'host_ui_only',
        HOST_ONLY_REASONS[name] ??
          `Tool "${name}" requires live FramePilot editor interaction state and is not available over MCP.`,
      );
    }
    // The registry's Zod schema is only HALF the tool's input contract. The relational and
    // range rules that Zod cannot express — colour-grade parameter names/ranges, effect
    // parameter ranges, the keyframe property enum, `track_object`'s normalized region,
    // `adjust_audio` gain bounds, `map_time`'s mutually exclusive time domains, per-entry
    // `end > start` in `add_clips` — live in `withToolInputContract`, and the in-app path
    // resolves that wrapper AT the invocation boundary for exactly this reason
    // (`tool-dispatch.ts#operationsForCall`, `orchestrator.ts#runAgentCall`). Running the
    // bare registry entry here meant an external agent got a strictly weaker gate than the
    // app's own model for the same tool, on the surface where the caller is least trusted.
    //
    // `add_transition` is the sharpest case: the apply path CLAMPS an over-long transition
    // to what the cut can carry, so unwrapped MCP answered "applied 1.0s" for a 0.4s
    // transition. The wrapper refuses instead of clamping, so the agent is told the real
    // limit and retries with a duration that is honoured verbatim.
    //
    // Wrapped after the availability/`servableOverMcp` guards so those still read the
    // registry's own flags, mirroring the orchestrator's ordering.
    const tool = withToolInputContract(registered);
    const ctx = this.context(open);

    if (tool.kind === 'read') {
      return { kind: 'read', data: this.guardArgs(name, () => tool.read!(rawArgs, ctx)) };
    }
    if (tool.kind === 'action') {
      this.guardArgs(name, () => tool.parse(rawArgs));
      return { kind: 'action', name };
    }
    if (tool.kind === 'analysis') {
      // ffmpeg runs in the Python engine, not here: validate the args and hand
      // them back for the host to delegate to the sidecar (like an action).
      const args = this.guardArgs(name, () => tool.parse(rawArgs)) as Record<string, unknown>;
      return { kind: 'analysis', name, args };
    }

    // Mutating tool: build typed operations, then assemble + validate the patch.
    const operations = this.guardArgs(name, () => tool.buildOps!(rawArgs, ctx));
    // Any media path an agent introduces (e.g. add_asset for AI-generated media)
    // is untrusted — it must resolve inside the projects sandbox before it is
    // ever persisted into the project file (security: path containment).
    this.assertAssetPathsSandboxed(operations);
    const { patch, validation, diff } = assembleEdit(
      open.project,
      operations,
      `Edit via MCP: ${name}`,
    );
    if (!validation.valid) {
      return { kind: 'mutate', applied: false, patch, validation };
    }
    const step = commitProjectPatch(open.project, open.history, patch);
    open.project = step.project;
    open.history = step.history;
    // `diff` is always present once validation passed (assembleEdit computes it).
    return { kind: 'mutate', applied: true, patch, validation, diff: diff! };
  }

  /**
   * Commit trusted host-produced ASR words through the same reversible patch
   * path as every registry mutation. The external agent never supplies these
   * words; the sidecar response is schema-validated here before apply.
   */
  public applyHostTranscript(words: unknown): Extract<RunToolResult, { kind: 'mutate' }> {
    const open = this.require();
    const parsed = TranscriptWordSchema.array().min(1).parse(words);
    const { patch, validation, diff } = assembleEdit(
      open.project,
      [{ type: 'set_transcript', words: parsed }],
      'Transcribe media via MCP',
    );
    // set_transcript has no timeline references to check, so a schema-valid word
    // array can never fail validation; kept defensive, not reachable.
    /* v8 ignore start */
    if (!validation.valid) {
      return { kind: 'mutate', applied: false, patch, validation };
    }
    /* v8 ignore stop */
    const step = commitProjectPatch(open.project, open.history, patch);
    open.project = step.project;
    open.history = step.history;
    return { kind: 'mutate', applied: true, patch, validation, diff: diff! };
  }

  /** Undo the most recent applied edit (timeline and/or asset/folder bin). */
  public undo(): SessionState {
    const open = this.require();
    const step = undoProject(open.project, open.history);
    open.project = step.project;
    open.history = step.history;
    return this.snapshot(open);
  }

  /** Redo the most recently undone edit. */
  public redo(): SessionState {
    const open = this.require();
    const step = redoProject(open.project, open.history);
    open.project = step.project;
    open.history = step.history;
    return this.snapshot(open);
  }

  /**
   * Reject any operation that carries a media path escaping the projects sandbox. Paths are the
   * only untrusted, filesystem-bound fields an agent can inject through a mutating tool, so every
   * path-carrying operation is checked here before it reaches the project file (BR4.12 L5):
   * `add_asset`, `restore_assets` and `relink_asset` (see {@link operationMediaPaths}).
   *
   * @throws {SessionError} `unsafe_path` when a path resolves outside the sandbox.
   */
  private assertAssetPathsSandboxed(operations: readonly AnyOperation[]): void {
    for (const op of operations) {
      for (const mediaPath of operationMediaPaths(op)) {
        try {
          // The media resolver: a clip the desktop bin linked in place (ADR 0201) is a symlink
          // inside the root, and restoring or relinking to it must not read as an escape. A
          // link that leads anywhere but a media file is still refused.
          resolveMediaWithin(this.projectsRoot, mediaPath);
        } catch (cause) {
          // resolveMediaWithin only throws PathTraversalError, so any failure here is a
          // containment violation — surface it as a typed, agent-readable error.
          throw new SessionError(
            'unsafe_path',
            `${op.type} path escapes the projects sandbox: ${mediaPath}`,
            { cause },
          );
        }
      }
    }
  }

  /** The applied patch history (oldest first), for review/get_patch_history. */
  public history(): readonly Patch[] {
    const open = this.require();
    return open.history.entries.slice(0, open.history.cursor).map((e) => e.patch);
  }

  /** Current session state, or `null` when no project is open. */
  public state(): SessionState | null {
    return this.open ? this.snapshot(this.open) : null;
  }

  /** Wrap arg-validation/build failures (e.g. ZodError) as a typed SessionError. */
  private guardArgs<T>(name: string, fn: () => T): T {
    try {
      return fn();
    } catch (cause) {
      if (cause instanceof NothingToChangeError) {
        throw new SessionError('nothing_to_change', cause.message, { cause });
      }
      throw new SessionError(
        'invalid_args',
        `Invalid arguments for "${name}": ${describeArgFailure(cause)}`,
        { cause },
      );
    }
  }
}

/**
 * The actionable half of a rejected call, flattened into the message.
 *
 * `dispatch.ts` renders a `SessionError` as `[code] message`, so a reason carried only in
 * `cause` never reaches the agent that has to correct the call. That was tolerable while
 * the only failures here were schema shape errors the agent could re-derive from the
 * advertised JSON Schema; it is not tolerable now that the input contract refuses rather
 * than clamps. `add_transition`'s rejection names the exact duration the cut can carry —
 * dropping that sentence leaves the agent with "invalid arguments" and nothing to retry.
 *
 * Mirrors `describeArgValidationError` in `@framepilot/ai-sdk/tool-dispatch`, which does the
 * same flattening for the in-app path.
 */
function describeArgFailure(cause: unknown): string {
  const issues =
    typeof cause === 'object' && cause !== null
      ? (cause as { issues?: unknown }).issues
      : undefined;
  if (Array.isArray(issues)) {
    return (issues as { path?: readonly PropertyKey[]; message: string }[])
      .map((issue) => {
        const path = (issue.path ?? []).join('.');
        return path ? `${path}: ${issue.message}` : issue.message;
      })
      .join('; ');
  }
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Convenience constructor that resolves the sandbox root from the environment.
 *
 * Mirrors the desktop app: `FRAMEPILOT_PROJECTS_ROOT` wins, otherwise it defaults
 * to `~/Documents/FramePilot Projects` — the same folder the app saves projects
 * into — so an agent edits real projects out of the box without extra config.
 */
export const sessionFromEnv = (env: NodeJS.ProcessEnv = process.env): EditorSession => {
  const root = resolveProjectsRoot(env, path.join(os.homedir(), 'Documents'));
  return new EditorSession(root);
};

/**
 * Every media path an operation would write into the project file. A new path-carrying
 * operation must be added here, or the MCP sandbox check would let it through unchecked.
 */
export function operationMediaPaths(op: AnyOperation): readonly string[] {
  switch (op.type) {
    case 'add_asset':
      return [op.asset.path];
    case 'restore_assets':
      return op.assets.map((asset) => asset.path);
    case 'relink_asset':
      return [op.path];
    default:
      return [];
  }
}
