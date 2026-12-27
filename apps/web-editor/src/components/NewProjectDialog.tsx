/**
 * New project: what it is called, the frame it is cut in, and (optionally) the footage to
 * start with.
 *
 * The left side is the project's own monitor. It takes the chosen shape as it is chosen and
 * shows the first piece of footage the way the editor will place it: whole, with bars where
 * the shapes differ. That is the question a format picker raises ("what will my clip look like
 * in this?"), answered before the project exists.
 *
 * Footage decides the shape until the person does: bringing in a horizontal clip switches an
 * untouched format to horizontal, and says so. After a deliberate choice it only offers.
 */
import {
  type ChangeEvent,
  type FormEvent,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@framepilot/ui';
import { CUSTOM_ORIENTATION_ID, type Resolution } from '../editor/orientation.js';
import {
  FOOTAGE_ACCEPT,
  addFootage,
  firstPicture,
  footageKey,
  nameFromFootage,
  selectFootage,
} from '../editor/footageDrop.js';
import {
  DEFAULT_SHORT_EDGE,
  FRAME_RATES,
  FRAME_SHAPES,
  FRAME_SIZES,
  type ProjectFormat,
  aspectOf,
  frameProblem,
  loadLastFormat,
  matchFootage,
  resolutionFor,
  saveLastFormat,
  sideProblem,
  withShape,
} from '../editor/projectFormat.js';
import { useModalFocusTrap } from './ai/useModalFocusTrap.js';
import { FrameGlyph } from './FrameGlyph.js';
import { aspectLabel } from './homeProjectFormat.js';
import type { NewProjectStart } from './HomeStart.js';
import { AudioLines, Film, ICON_SIZE, Image, Plus, X } from './icons.js';
import { Select } from './Select.js';
import { Tooltip } from './Tooltip.js';
import { useFileDrop } from './useFileDrop.js';
import './NewProjectDialog.css';

/** Everything the person decided, handed to the shell to create the project. */
export interface NewProjectSetup {
  readonly name: string;
  readonly resolution: Resolution;
  readonly fps: number;
  readonly files: readonly File[];
}

export interface NewProjectDialogProps {
  readonly open: boolean;
  /** What was already chosen on the way here (a shape, dropped footage). */
  readonly start?: NewProjectStart | undefined;
  readonly onConfirm: (setup: NewProjectSetup) => void;
  readonly onClose: () => void;
}

const DEFAULT_NAME = 'Untitled project';

/** Seconds into a clip its preview frame is taken: past a black or slate first frame. */
const PREVIEW_SECONDS = 0.5;

/** Shapes further apart than this show visible bars. */
const BARS_TOLERANCE = 0.02;

const rateOptions = FRAME_RATES.map((fps) => ({ value: String(fps), label: `${String(fps)} fps` }));

export function NewProjectDialog({
  open,
  start,
  onConfirm,
  onClose,
}: NewProjectDialogProps): JSX.Element | null {
  // Gate before the content so the focus trap's mount effect runs when the dialog
  // actually appears — a hook called above an `open` guard sees a null ref.
  if (!open) return null;
  return <NewProjectDialogContent start={start} onConfirm={onConfirm} onClose={onClose} />;
}

/** The first footage's picture, and its size once the browser has read it. */
function FootagePicture({
  file,
  onSize,
}: {
  readonly file: File;
  readonly onSize: (frame: Resolution) => void;
}): JSX.Element | null {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    setFailed(false);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  if (url === null || failed) return null;
  if (file.type.startsWith('image/')) {
    return (
      <img
        className="new-project-picture"
        src={url}
        alt=""
        onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) =>
          onSize({ width, height })
        }
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <video
      className="new-project-picture"
      src={`${url}#t=${String(PREVIEW_SECONDS)}`}
      muted
      playsInline
      preload="auto"
      tabIndex={-1}
      onLoadedMetadata={({ currentTarget: { videoWidth: width, videoHeight: height } }) => {
        if (width > 0 && height > 0) onSize({ width, height });
      }}
      onError={() => setFailed(true)}
    />
  );
}

const FOOTAGE_ICON = { audio: AudioLines, image: Image, video: Film } as const;

function footageIcon(file: File): JSX.Element {
  const kind = file.type.startsWith('audio/')
    ? 'audio'
    : file.type.startsWith('image/')
      ? 'image'
      : 'video';
  const Icon = FOOTAGE_ICON[kind];
  return <Icon size={ICON_SIZE.sm} aria-hidden="true" />;
}

function NewProjectDialogContent({
  start,
  onConfirm,
  onClose,
}: Omit<NewProjectDialogProps, 'open'>): JSX.Element {
  const [{ files: startFiles, problem: startProblem }] = useState(() =>
    selectFootage(start?.files ?? []),
  );
  const [name, setName] = useState(() => {
    const [first] = startFiles;
    return first ? nameFromFootage(first) || DEFAULT_NAME : DEFAULT_NAME;
  });
  const nameTouched = useRef(startFiles.length > 0);
  const [format, setFormat] = useState<ProjectFormat>(() =>
    start?.shape === undefined ? loadLastFormat() : withShape(loadLastFormat(), start.shape),
  );
  /** The person picked a frame themselves, so footage no longer changes it. */
  const [frameChosen, setFrameChosen] = useState(start?.shape !== undefined);
  // Custom sides are kept as typed, so a half-typed number is not snapped away.
  const [sides, setSides] = useState({
    width: String(format.resolution.width),
    height: String(format.resolution.height),
  });
  const [files, setFiles] = useState<readonly File[]>(startFiles);
  const [problem, setProblem] = useState<string | null>(startProblem);
  const [footageFrame, setFootageFrame] = useState<Resolution | null>(null);

  const dialogRef = useModalFocusTrap<HTMLDivElement>();
  const nameRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const shapesRef = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);

  useEffect(() => {
    // Focus and select the suggested name on the next tick, AFTER the trap has put focus
    // on the first control: typing replaces it, Enter accepts it.
    const timer = setTimeout(() => {
      nameRef.current?.focus();
      nameRef.current?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Escape on `document`: it used to live on the name input alone, so tabbing to Cancel or
  // Create left the dialog with no keyboard way out. An open dropdown takes its own Escape.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const custom = format.shape === CUSTOM_ORIENTATION_ID;
  const resolution = useMemo<Resolution>(
    () =>
      custom ? { width: Number(sides.width), height: Number(sides.height) } : format.resolution,
    [custom, sides, format.resolution],
  );
  const sizeProblem = custom ? frameProblem(resolution) : null;
  const shape = FRAME_SHAPES.find((candidate) => candidate.id === format.shape);
  const ready = name.trim() !== '' && sizeProblem === null;

  const applyFormat = useCallback((next: ProjectFormat): void => {
    setFormat(next);
    setSides({
      width: String(next.resolution.width),
      height: String(next.resolution.height),
    });
  }, []);

  const chooseShape = (id: string): void => {
    setFrameChosen(true);
    applyFormat(withShape(format, id));
  };

  const picture = firstPicture(files);
  const onFootageSize = useCallback(
    (frame: Resolution): void => {
      setFootageFrame(frame);
      if (!frameChosen) applyFormat(matchFootage(format, frame));
    },
    [applyFormat, format, frameChosen],
  );

  const takeFiles = useCallback((added: readonly File[]): void => {
    const selection = selectFootage(added);
    setProblem(selection.problem);
    if (selection.files.length === 0) return;
    setFiles((current) => addFootage(current, selection.files));
    if (!nameTouched.current) {
      nameTouched.current = true;
      setName(nameFromFootage(selection.files[0]!) || DEFAULT_NAME);
    }
  }, []);
  const drop = useFileDrop(takeFiles);

  const removeFile = (file: File): void => {
    if (file === picture) setFootageFrame(null);
    setFiles((current) => current.filter((candidate) => candidate !== file));
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>): void => {
    takeFiles(Array.from(event.target.files ?? []));
    event.target.value = '';
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    saveLastFormat({ ...format, resolution });
    onConfirm({ name: name.trim(), resolution, fps: format.fps, files });
    onClose();
  };

  /** Arrow keys move the choice, as in any radio group. */
  const onShapesKeyDown = (event: ReactKeyboardEvent): void => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const ids = [...FRAME_SHAPES.map((candidate) => candidate.id), CUSTOM_ORIENTATION_ID];
    const next = ids[(ids.indexOf(format.shape) + step + ids.length) % ids.length]!;
    chooseShape(next);
    shapesRef.current?.querySelector<HTMLElement>(`[data-shape="${next}"]`)?.focus();
  };

  const differs =
    footageFrame !== null &&
    sizeProblem === null &&
    Math.abs(aspectOf(footageFrame) / aspectOf(resolution) - 1) > BARS_TOLERANCE;
  const stageFrame = sizeProblem === null ? resolution : format.resolution;
  const shortEdge = Math.min(format.resolution.width, format.resolution.height);

  return (
    <div
      className="overlay-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // Only a click that began out here: selecting the name and letting go outside the
        // dialog must not throw the setup away.
        if (event.target === event.currentTarget && pressedBackdrop.current) onClose();
      }}
      {...drop.handlers}
    >
      <div
        ref={dialogRef}
        className="new-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="New project"
        tabIndex={-1}
        data-dropping={drop.dragging ? '' : undefined}
      >
        <div className="new-project-stage" aria-hidden="true">
          <div className="new-project-monitor">
            <span
              className="new-project-frame"
              data-wide={aspectOf(stageFrame) >= 1 ? '' : undefined}
              style={{ aspectRatio: `${stageFrame.width} / ${stageFrame.height}` }}
            >
              {picture ? (
                <FootagePicture key={footageKey(picture)} file={picture} onSize={onFootageSize} />
              ) : (
                <span className="new-project-frame-label">
                  <span className="new-project-frame-ratio tabular">
                    {shape?.label ?? aspectLabel(stageFrame.width, stageFrame.height)}
                  </span>
                  <span>{shape?.uses ?? 'Your own size'}</span>
                </span>
              )}
            </span>
          </div>
          <p className="new-project-readout tabular">
            {stageFrame.width} × {stageFrame.height}
            <span>{format.fps} fps</span>
          </p>
        </div>

        <form className="new-project-form" onSubmit={submit}>
          <header className="new-project-head">
            <h2>New project</h2>
            <Tooltip label="Close" shortcut="Esc" placement="left">
              <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
                <X size={ICON_SIZE.md} aria-hidden="true" />
              </button>
            </Tooltip>
          </header>

          <div className="new-project-body">
            <div className="new-project-field">
              <label htmlFor="new-project-name">Project name</label>
              <input
                id="new-project-name"
                className="new-project-input"
                ref={nameRef}
                type="text"
                placeholder="Lisbon trip, first cut"
                value={name}
                onChange={(event) => {
                  nameTouched.current = true;
                  setName(event.target.value);
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div className="new-project-field">
              <span id="new-project-shape-label" className="new-project-label">
                Shape
              </span>
              <div
                ref={shapesRef}
                className="new-project-shapes"
                role="radiogroup"
                aria-labelledby="new-project-shape-label"
                onKeyDown={onShapesKeyDown}
              >
                {FRAME_SHAPES.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    className="new-project-shape"
                    data-shape={option.id}
                    aria-checked={format.shape === option.id}
                    aria-label={`${option.name}, ${option.label}, for ${option.uses}`}
                    tabIndex={format.shape === option.id ? 0 : -1}
                    onClick={() => chooseShape(option.id)}
                  >
                    <span className="new-project-shape-stage">
                      <FrameGlyph frame={option.resolution} />
                    </span>
                    <span className="new-project-shape-name">{option.name}</span>
                    <span className="new-project-shape-ratio tabular">{option.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  role="radio"
                  className="new-project-shape"
                  data-shape={CUSTOM_ORIENTATION_ID}
                  aria-checked={custom}
                  aria-label="Custom size"
                  tabIndex={custom ? 0 : -1}
                  onClick={() => chooseShape(CUSTOM_ORIENTATION_ID)}
                >
                  <span className="new-project-shape-stage">
                    <span className="new-project-custom-glyph" aria-hidden="true" />
                  </span>
                  <span className="new-project-shape-name">Custom</span>
                  <span className="new-project-shape-ratio">W × H</span>
                </button>
              </div>
            </div>

            <div className="new-project-pair">
              {custom ? (
                <div
                  className="new-project-field"
                  role="group"
                  aria-labelledby="new-project-size-label"
                >
                  <span id="new-project-size-label" className="new-project-label">
                    Size in pixels
                  </span>
                  <div className="new-project-sides">
                    {(['width', 'height'] as const).map((side) => (
                      <input
                        key={side}
                        className="new-project-input tabular"
                        type="text"
                        inputMode="numeric"
                        aria-label={side === 'width' ? 'Width' : 'Height'}
                        aria-invalid={sideProblem(Number(sides[side])) !== null}
                        aria-describedby={
                          sizeProblem !== null ? 'new-project-size-problem' : undefined
                        }
                        placeholder={side === 'width' ? '1920' : '816'}
                        value={sides[side]}
                        onChange={(event) =>
                          setSides((current) => ({
                            ...current,
                            [side]: event.target.value.replace(/\D/g, ''),
                          }))
                        }
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <div className="new-project-field">
                  <span className="new-project-label" aria-hidden="true">
                    Size
                  </span>
                  <Select
                    className="new-project-select"
                    label="Size"
                    value={String(shortEdge)}
                    options={FRAME_SIZES.map((size) => {
                      const frame = resolutionFor(shape ?? FRAME_SHAPES[0]!, size.shortEdge);
                      return {
                        value: String(size.shortEdge),
                        label: size.label,
                        hint: `${String(frame.width)} × ${String(frame.height)}`,
                      };
                    })}
                    onChange={(value) => {
                      if (!shape) return;
                      const edge = Number(value) || DEFAULT_SHORT_EDGE;
                      applyFormat({ ...format, resolution: resolutionFor(shape, edge) });
                    }}
                  />
                </div>
              )}
              <div className="new-project-field">
                <span className="new-project-label" aria-hidden="true">
                  Frame rate
                </span>
                <Select
                  className="new-project-select"
                  label="Frame rate"
                  value={String(format.fps)}
                  options={rateOptions}
                  onChange={(value) => setFormat({ ...format, fps: Number(value) })}
                />
              </div>
            </div>
            {sizeProblem !== null && (
              <p id="new-project-size-problem" className="new-project-problem" role="alert">
                {sizeProblem}
              </p>
            )}

            <div className="new-project-field">
              <div className="new-project-label-row">
                <span className="new-project-label">Footage</span>
                {files.length > 0 && (
                  <button
                    type="button"
                    className="new-project-add"
                    onClick={() => fileRef.current?.click()}
                  >
                    <Plus size={ICON_SIZE.sm} aria-hidden="true" />
                    Add more
                  </button>
                )}
              </div>
              {files.length === 0 ? (
                <button
                  type="button"
                  className="new-project-drop"
                  onClick={() => fileRef.current?.click()}
                >
                  <span>{drop.dragging ? 'Drop to add it' : 'Drop footage or choose files'}</span>
                  <span className="new-project-drop-hint">Optional. You can add it later too.</span>
                </button>
              ) : (
                <ul className="new-project-files" aria-label="Footage to import">
                  {files.map((file) => (
                    <li key={footageKey(file)}>
                      {footageIcon(file)}
                      <span className="new-project-file-name">{file.name}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Leave out ${file.name}`}
                        onClick={() => removeFile(file)}
                      >
                        <X size={ICON_SIZE.sm} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <input
                ref={fileRef}
                type="file"
                accept={FOOTAGE_ACCEPT}
                multiple
                hidden
                aria-label="Choose footage"
                data-testid="new-project-footage-input"
                onChange={onPick}
              />
              {problem !== null && (
                <p className="new-project-problem" role="alert">
                  {problem}
                </p>
              )}
              {differs && picture && footageFrame && (
                <p className="new-project-match" role="status">
                  <span>
                    {footageFrame.width} × {footageFrame.height} footage will have bars in this
                    shape.
                  </span>
                  <button
                    type="button"
                    className="new-project-add"
                    onClick={() => applyFormat(matchFootage(format, footageFrame))}
                  >
                    Match footage
                  </button>
                </p>
              )}
            </div>
          </div>

          <footer className="new-project-foot">
            <Button variant="ghost" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={!ready}>
              Create project
            </Button>
          </footer>
        </form>
      </div>
    </div>
  );
}
