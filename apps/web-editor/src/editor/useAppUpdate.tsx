/**
 * The editor's one subscription to in-app updates (ADR 0222).
 *
 * The desktop main process owns the state; this listens once and hands it, with the actions,
 * to the top-bar button, Settings → About, the restart confirmation and the toasts. With no
 * update bridge (the browser build) the context stays null and every surface renders nothing.
 */
import {
  type JSX,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  RELEASE_NOTES_TIME_LIMIT_MS,
  createLogger,
  type AppUpdateBridge,
  type AppUpdatePhase,
  type AppUpdateState,
} from '@framepilot/shared-types';
import { useToastQueue } from '../components/Toasts.js';
import { RESTART_LABEL, type UpdateActionKind } from './appUpdate.js';
import { getBridge, type RendererBridge } from './bridge.js';

const log = createLogger('web-editor:app-update');

/** An actionable toast needs longer than a passing "Saved": it has to be read, then pressed. */
const UPDATE_TOAST_MS = 10_000;

const SAVE_FAILED_COPY =
  'Your project could not be saved, so FramePilot did not restart. Save it, then try again.';
const RESTART_FAILED_COPY = 'FramePilot could not restart to install the update. Try again.';

/** The app menu's "Check for Updates…"; a desktop build without that menu item omits it. */
type MenuAwareUpdateBridge = AppUpdateBridge & {
  onShowRequested?: (listener: () => void) => () => void;
};

/** The restart confirmation, shared by every surface that offers a restart. */
export interface RestartRequest {
  readonly open: boolean;
  /** Saving and asking the app to close. */
  readonly busy: boolean;
  readonly error: string | null;
}

const NO_RESTART: RestartRequest = { open: false, busy: false, error: null };

export interface AppUpdateController {
  readonly state: AppUpdateState;
  /** The notes of the version on offer may still arrive. */
  readonly notesPending: boolean;
  readonly restart: RestartRequest;
  readonly projectOpen: boolean;
  readonly exportRunning: boolean;
  /** Run what a surface's button says; `busy` does nothing. */
  readonly run: (kind: UpdateActionKind) => void;
  readonly openReleasePage: () => void;
  readonly confirmRestart: () => void;
  readonly cancelRestart: () => void;
}

const AppUpdateContext = createContext<AppUpdateController | null>(null);

/** The update controller, or null where updates do not exist (browser build, tests). */
export function useAppUpdate(): AppUpdateController | null {
  return useContext(AppUpdateContext);
}

/**
 * Whether any export is running, heard from the host rather than from the export dialog: an
 * export outlives the dialog when the editor goes back to the home screen.
 */
function useExportRunning(bridge: RendererBridge | null): boolean {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!bridge?.updates) return;
    const active = new Set<string>();
    return bridge.onExportProgress?.((message) => {
      const ended =
        message.result !== undefined ||
        message.status === 'completed' ||
        message.status === 'failed' ||
        message.status === 'cancelled';
      if (ended) active.delete(message.requestId);
      else active.add(message.requestId);
      setRunning(active.size > 0);
    });
  }, [bridge]);
  return running;
}

/** Subscribe once, and ignore a first read that a newer event has already overtaken. */
function useUpdateState(updates: MenuAwareUpdateBridge | undefined): AppUpdateState | null {
  const [state, setState] = useState<AppUpdateState | null>(null);
  useEffect(() => {
    if (!updates) return;
    let listening = true;
    let heardEvent = false;
    const stop = updates.onState((next) => {
      heardEvent = true;
      setState(next);
    });
    updates
      .getState()
      .then((first) => {
        if (listening && !heardEvent) setState(first);
      })
      .catch((error: unknown) => log.warn('reading the update state failed', String(error)));
    return () => {
      listening = false;
      stop();
    };
  }, [updates]);
  return state;
}

/**
 * Whether the notes of the version on offer may still be on their way. Timed from when the
 * version was first seen, not from opening a popover, so nobody waits for notes that failed.
 */
function useNotesPending(state: AppUpdateState | null): boolean {
  const version = state?.version ?? null;
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null);
  useEffect(() => {
    if (version === null) return;
    const timer = setTimeout(() => setGaveUpOn(version), RELEASE_NOTES_TIME_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [version]);
  return version !== null && !state?.releaseNotes && gaveUpOn !== version;
}

export interface AppUpdateProviderProps {
  readonly children: ReactNode;
  readonly projectOpen: boolean;
  /** Write everything the open project still owes to disk. False when it could not. */
  readonly saveProject: () => Promise<boolean>;
  /** Open Settings on the update section. */
  readonly onOpenSettings: () => void;
}

export function AppUpdateProvider({
  children,
  projectOpen,
  saveProject,
  onOpenSettings,
}: AppUpdateProviderProps): JSX.Element {
  const [bridge] = useState(() => getBridge());
  const updates: MenuAwareUpdateBridge | undefined = bridge?.updates;
  const state = useUpdateState(updates);
  const notesPending = useNotesPending(state);
  const exportRunning = useExportRunning(bridge);
  const [restart, setRestart] = useState<RestartRequest>(NO_RESTART);
  const toasts = useToastQueue();
  const pushToast = toasts?.push;

  const stateRef = useRef(state);
  stateRef.current = state;
  const onOpenSettingsRef = useRef(onOpenSettings);
  onOpenSettingsRef.current = onOpenSettings;

  const send = useCallback((name: string, request: Promise<unknown> | undefined): void => {
    // The host reports a failure the editor should see through `state.error`; a rejected call
    // is a broken channel, which only the log can use.
    request?.catch((error: unknown) => log.warn(`update ${name} failed`, String(error)));
  }, []);

  const openReleasePage = useCallback(
    () => send('release page', updates?.openReleasePage()),
    [send, updates],
  );

  const run = useCallback(
    (kind: UpdateActionKind): void => {
      if (kind === 'busy') return;
      // A failed install starts again from the download: the host throws away a copy it could
      // not install, and answers "ready" at once when the copy it has is still good.
      const failedCheck = stateRef.current?.error?.during === 'check';
      const step = kind !== 'retry' ? kind : failedCheck ? 'check' : 'download';
      log.action('update action', { kind, step });
      if (step === 'check') send('check', updates?.check());
      else if (step === 'download') send('download', updates?.download());
      else if (step === 'open-page') openReleasePage();
      else setRestart({ ...NO_RESTART, open: true });
    },
    [openReleasePage, send, updates],
  );

  const cancelRestart = useCallback(() => setRestart(NO_RESTART), []);

  const confirmRestart = useCallback((): void => {
    setRestart({ open: true, busy: true, error: null });
    void (async () => {
      const saved = await saveProject().catch(() => false);
      if (!saved) {
        setRestart({ open: true, busy: false, error: SAVE_FAILED_COPY });
        return;
      }
      try {
        await updates?.restartToInstall();
        setRestart(NO_RESTART);
      } catch (error) {
        log.warn('restart to install failed', String(error));
        setRestart({ open: true, busy: false, error: RESTART_FAILED_COPY });
      }
    })();
  }, [saveProject, updates]);

  // The app menu's "Check for Updates…". A check would be pointless, or would disturb the
  // update already in hand, from any phase past "nothing newer is known".
  useEffect(
    () =>
      updates?.onShowRequested?.(() => {
        onOpenSettingsRef.current();
        const phase = stateRef.current?.phase;
        const canCheck =
          phase === undefined || phase === 'idle' || phase === 'up-to-date' || phase === 'error';
        if (canCheck || phase === 'available') send('check', updates.check());
      }),
    [send, updates],
  );

  const previousPhase = useRef<AppUpdatePhase | null>(null);
  useEffect(() => {
    const before = previousPhase.current;
    previousPhase.current = state?.phase ?? null;
    if (state?.phase !== 'ready' || before !== 'downloading') return;
    pushToast?.({
      tone: 'info',
      title: 'Update ready',
      message: `Restart FramePilot to install ${state.version ?? 'it'}.`,
      durationMs: UPDATE_TOAST_MS,
      action: { label: RESTART_LABEL, run: () => run('restart') },
    });
  }, [pushToast, run, state?.phase, state?.version]);

  const installResult = state?.installResult ?? null;
  const announced = useRef(false);
  useEffect(() => {
    if (installResult === null || announced.current || !pushToast) return;
    // Once per launch: an install only ever ends by starting the app again.
    announced.current = true;
    if (installResult.outcome === 'applied') {
      pushToast({
        tone: 'success',
        message: `Updated to ${installResult.to}`,
        durationMs: UPDATE_TOAST_MS,
        action: { label: "What's new", run: openReleasePage },
      });
    } else {
      pushToast({
        tone: 'error',
        title: 'The update did not install',
        message: `FramePilot is still on ${installResult.from}.`,
        durationMs: UPDATE_TOAST_MS,
        action: { label: 'Try again', run: () => onOpenSettingsRef.current() },
      });
    }
    send('acknowledge', updates?.acknowledgeInstallResult());
  }, [installResult, openReleasePage, pushToast, send, updates]);

  const controller = useMemo<AppUpdateController | null>(
    () =>
      state === null
        ? null
        : {
            state,
            notesPending,
            restart,
            projectOpen,
            exportRunning,
            run,
            openReleasePage,
            confirmRestart,
            cancelRestart,
          },
    [
      state,
      notesPending,
      restart,
      projectOpen,
      exportRunning,
      run,
      openReleasePage,
      confirmRestart,
      cancelRestart,
    ],
  );

  return <AppUpdateContext.Provider value={controller}>{children}</AppUpdateContext.Provider>;
}
