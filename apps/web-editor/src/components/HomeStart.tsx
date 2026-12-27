/**
 * The home screen's way into a new project: pick the shape it will be watched in, or bring the
 * footage first and let its shape decide. Both lead to the New project dialog with that choice
 * already made; **New project** opens it with the last format used.
 */
import { type ChangeEvent, type JSX, useRef } from 'react';
import { Button } from '@framepilot/ui';
import { FOOTAGE_ACCEPT } from '../editor/footageDrop.js';
import { FRAME_SHAPES } from '../editor/projectFormat.js';
import { FrameGlyph } from './FrameGlyph.js';
import { Plus, Upload } from './icons.js';

/** What the person already chose before the New project dialog opens. */
export interface NewProjectStart {
  /** A canvas preset id, e.g. "9:16". */
  readonly shape?: string;
  readonly files?: readonly File[];
}

export interface HomeStartProps {
  /** No project exists yet: this is the page, so it says so and carries the accent button. */
  readonly firstRun: boolean;
  /** The New project shortcut as shown on the button ("⌘N"). */
  readonly newHint: string;
  readonly onNew: (start?: NewProjectStart) => void;
  readonly onFiles: (files: readonly File[]) => void;
  /** Extra actions for the first run (Open, Show projects folder). */
  readonly children?: JSX.Element | undefined;
}

export function HomeStart({
  firstRun,
  newHint,
  onNew,
  onFiles,
  children,
}: HomeStartProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);

  const onPick = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = ''; // the same files can be picked again
    if (files.length > 0) onFiles(files);
  };

  return (
    <section
      className="home-start"
      data-first-run={firstRun ? '' : undefined}
      aria-label="Start a project"
    >
      <div className="home-start-head">
        {firstRun ? (
          <div className="home-start-copy">
            <h1 className="home-start-title">Start your first project</h1>
            <p className="home-start-body">
              Pick the shape your video will be watched in, or drop your footage here and the
              project takes its shape.
            </p>
          </div>
        ) : (
          <h2 className="home-start-title">Start something new</h2>
        )}
      </div>

      <ul className="home-shapes">
        {FRAME_SHAPES.map((shape) => (
          <li key={shape.id}>
            <button
              type="button"
              className="home-shape"
              aria-label={`Start a ${shape.name.toLowerCase()} project, ${shape.label}, for ${shape.uses}`}
              onClick={() => onNew({ shape: shape.id })}
            >
              <span className="home-shape-stage">
                <FrameGlyph frame={shape.resolution} />
              </span>
              <span className="home-shape-name">{shape.name}</span>
              <span className="home-shape-ratio tabular">{shape.label}</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="home-start-actions">
        <Button variant={firstRun ? 'primary' : 'secondary'} type="button" onClick={() => onNew()}>
          <Plus size={14} aria-hidden="true" />
          New project
          <kbd
            className={firstRun ? 'home-kbd home-kbd--on-accent' : 'home-kbd home-kbd--in-button'}
            aria-hidden="true"
          >
            {newHint}
          </kbd>
        </Button>
        <Button variant="ghost" type="button" onClick={() => inputRef.current?.click()}>
          <Upload size={14} aria-hidden="true" />
          Start from footage
        </Button>
        {children}
        <input
          ref={inputRef}
          type="file"
          accept={FOOTAGE_ACCEPT}
          multiple
          hidden
          aria-label="Choose footage"
          data-testid="home-footage-input"
          onChange={onPick}
        />
      </div>
    </section>
  );
}
