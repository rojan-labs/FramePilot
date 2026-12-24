/** Color adjustment controls, grouped by the way editors scan them. */
import { type JSX, useState } from 'react';
import { maskedCorrections } from '@framepilot/editor-core';
import { Button } from '@framepilot/ui';
import { masksOf, type Clip } from '@framepilot/timeline-schema';
import type { UseEditor } from '../../../editor/useEditor.js';
import {
  type ColorGradeParams,
  baseGradeId,
  colorGradeParams,
  isIdentityGrade,
} from '../../../editor/selectors.js';
import { removeClipEffectPatch, setColorGradePatch } from '../../../editor/patch-builders.js';
import { ICON_SIZE, Trash2 } from '../../icons.js';
import { ScrubNumber } from '../../ScrubNumber.js';
import { Tooltip } from '../../Tooltip.js';
import { maskDisplayName } from '../masks/MaskList.js';

interface GradeControl {
  readonly key: keyof ColorGradeParams;
  readonly label: string;
  readonly min: number;
  readonly max: number;
}

const LIGHT_CONTROLS: readonly GradeControl[] = [
  { key: 'exposure', label: 'Exposure', min: -2, max: 2 },
  { key: 'contrast', label: 'Contrast', min: -1, max: 1 },
  { key: 'highlights', label: 'Highlights', min: -1, max: 1 },
  { key: 'shadows', label: 'Shadows', min: -1, max: 1 },
];

const COLOR_CONTROLS: readonly GradeControl[] = [
  { key: 'saturation', label: 'Saturation', min: -1, max: 1 },
  { key: 'temperature', label: 'Temperature', min: -1, max: 1 },
  { key: 'tint', label: 'Tint', min: -1, max: 1 },
];

/** What moving each axis up, then down, looks like. */
const AXIS_WORDS: Readonly<Record<keyof ColorGradeParams, readonly [string, string]>> = {
  exposure: ['brighter', 'darker'],
  contrast: ['more contrast', 'less contrast'],
  highlights: ['brighter highlights', 'darker highlights'],
  shadows: ['brighter shadows', 'darker shadows'],
  saturation: ['more saturated', 'less saturated'],
  temperature: ['warmer', 'cooler'],
  tint: ['greener', 'more magenta'],
};

/** A grade in a few words, `darker, warmer`: what tells one correction from another in a list. */
function gradeWords(grade: ColorGradeParams): string {
  const words = [...LIGHT_CONTROLS, ...COLOR_CONTROLS].flatMap(({ key }) =>
    grade[key] === 0 ? [] : [AXIS_WORDS[key][grade[key] > 0 ? 0 : 1]],
  );
  return words.length === 0 ? 'no change' : words.join(', ');
}

/** The names of the masks that limit a correction, and whether any of them is on. */
function limitOf(clip: Clip, gradeId: string): { readonly name: string; readonly on: boolean } {
  const limiting = masksOf(clip).flatMap((mask, index) =>
    mask.target.kind === 'effect' && mask.target.effectId === gradeId ? [{ mask, index }] : [],
  );
  return {
    name: limiting.map(({ mask, index }) => maskDisplayName(mask, index)).join(' + '),
    on: limiting.some(({ mask }) => mask.enabled),
  };
}

/**
 * The shot's grades in drawing order: the base over the whole shot, then each masked correction.
 * Choosing one points the controls below at it. Shown only when the shot has a correction.
 */
function GradeList({
  clip,
  selectedId,
  onSelect,
  onRemove,
}: {
  readonly clip: Clip;
  readonly selectedId: string;
  readonly onSelect: (gradeId: string) => void;
  readonly onRemove: (gradeId: string) => void;
}): JSX.Element {
  const row = (gradeId: string, name: string, words: string): JSX.Element => (
    <button
      type="button"
      className="grade-list-pick"
      aria-label={`Edit ${name}: ${words}`}
      aria-pressed={gradeId === selectedId}
      onClick={() => onSelect(gradeId)}
    >
      <span className="grade-list-name">{name}</span>
      <span className="grade-list-words">{words}</span>
    </button>
  );
  return (
    <ul className="grade-list" aria-label="Grades on this shot">
      <li>{row(baseGradeId(clip), 'Whole shot', gradeWords(colorGradeParams(clip)))}</li>
      {maskedCorrections(clip).map(({ id }) => {
        const { name, on } = limitOf(clip, id);
        const words = gradeWords(colorGradeParams(clip, id));
        return (
          <li key={id}>
            {row(id, name, on ? words : `${words}, on the whole shot while its mask is hidden`)}
            <Tooltip label="Remove correction">
              <button
                type="button"
                className="mask-list-toggle"
                aria-label={`Remove correction ${name}`}
                onClick={() => onRemove(id)}
              >
                <Trash2 size={ICON_SIZE.sm} aria-hidden="true" />
              </button>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

export function ColorPanel({
  editor,
  clip,
}: {
  readonly editor: UseEditor;
  readonly clip: Clip;
}): JSX.Element {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const corrections = maskedCorrections(clip);
  // A correction can leave under the panel (undo, the Mask tab): the controls go back to the base.
  const gradeId = corrections.some(({ id }) => id === pickedId) ? pickedId! : baseGradeId(clip);

  return (
    <div className="inspector-subpanel" aria-label="color grade">
      {corrections.length > 0 && (
        <GradeList
          clip={clip}
          selectedId={gradeId}
          onSelect={setPickedId}
          onRemove={(effectId) => {
            const patch = removeClipEffectPatch(editor.state.timeline, clip.id, effectId);
            if (patch) editor.applyPatch(patch);
          }}
        />
      )}
      <GradeControls key={gradeId} editor={editor} clip={clip} gradeId={gradeId} />
    </div>
  );
}

/** The sliders for one grade of the shot. */
function GradeControls({
  editor,
  clip,
  gradeId,
}: {
  readonly editor: UseEditor;
  readonly clip: Clip;
  readonly gradeId: string;
}): JSX.Element {
  const stored = colorGradeParams(clip, gradeId);
  const [grade, setGrade] = useState<ColorGradeParams>(stored);
  const set = (key: keyof ColorGradeParams, value: number): void =>
    setGrade((prev) => ({ ...prev, [key]: value }));

  const apply = (next: ColorGradeParams): void => {
    const patch = setColorGradePatch(editor.state.timeline, clip.id, { ...next }, gradeId);
    if (patch) editor.applyPatch(patch);
  };

  const renderControls = (controls: readonly GradeControl[]): JSX.Element[] =>
    controls.map((control) => (
      <ScrubNumber
        key={control.key}
        label={control.label}
        ariaLabel={control.label.toLowerCase()}
        value={grade[control.key]}
        min={control.min}
        max={control.max}
        step={0.05}
        defaultValue={0}
        onChange={(value) => set(control.key, value)}
      />
    ));

  return (
    <>
      <div className="inspector-control-cluster">
        <h4>Light</h4>
        {renderControls(LIGHT_CONTROLS)}
      </div>
      <div className="inspector-control-cluster">
        <h4>Color</h4>
        {renderControls(COLOR_CONTROLS)}
      </div>
      <div className="inspector-actions">
        <Button
          variant="secondary"
          type="button"
          onClick={() => apply(grade)}
          disabled={isIdentityGrade(grade) && isIdentityGrade(stored)}
        >
          Apply adjustments
        </Button>
        <Button
          variant="ghost"
          type="button"
          onClick={() => {
            setGrade(identityGrade());
            apply(identityGrade());
          }}
          disabled={isIdentityGrade(stored)}
        >
          Reset
        </Button>
      </div>
    </>
  );
}

export function identityGrade(): ColorGradeParams {
  return {
    exposure: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    shadows: 0,
    highlights: 0,
  };
}
